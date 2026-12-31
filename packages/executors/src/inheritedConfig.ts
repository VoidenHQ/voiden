/**
 * Shared rules for `.voiden-inherited.void` blocks (used by the app and the headless runner).
 *
 * Kept free of Node.js / TipTap imports so both sides can import this file from
 * anywhere — the app passes blocks parsed from markdown with its TipTap schema,
 * the runner passes blocks from parseVoidFile.
 */

/** The filename inherited configuration is stored in, at any ancestor folder. */
export const INHERITED_CONFIG_FILENAME = '.voiden-inherited.void'

/** Block types that are request-instance-specific and must not bleed across from inherited files. */
export const NON_INHERITABLE_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'request-separator',
  'linkedBlock',
  'linkedFile',
])

export interface InheritableBlock {
  type?: string
  attrs?: Record<string, any>
  content?: any
}

export interface InjectInheritedBlocksOptions<T extends InheritableBlock = InheritableBlock> {
  /** Inherited config paths from workspace root to the request's folder (root-first, lowest precedence first). */
  chain: readonly string[]
  /** Read an inherited file; return null when it is absent or unreadable. */
  readFile: (path: string) => Promise<string | null | undefined> | string | null | undefined
  /** Parse an inherited file's markdown into its top-level blocks. */
  parse: (markdown: string) => Promise<readonly T[] | null | undefined> | readonly T[] | null | undefined
}

/** Marks a block and every descendant with the inherited file it came from. */
export function markInheritedBlock<T extends InheritableBlock>(block: T, importedFrom: string): T {
  const markChild = (child: any) =>
    child && typeof child === 'object' ? markInheritedBlock(child as InheritableBlock, importedFrom) : child
  return {
    ...block,
    attrs: { ...(block.attrs ?? {}), importedFrom },
    ...(Array.isArray(block.content) ? { content: block.content.map(markChild) } : {}),
  }
}

/**
 * The auth block a request actually uses, applying the inheritance rules:
 * a local auth block wins unless its authType is "inherit" or "none", in which
 * case the closest imported auth block with a real type wins.
 */
export function selectEffectiveAuthBlock<T extends InheritableBlock>(blocks: readonly T[]): T | undefined {
  const auths = blocks.filter((block) => block?.type === 'auth')
  const localAuth = auths.find((node) => !node.attrs?.importedFrom)
  const localAuthType = localAuth?.attrs?.authType
  const useInherited = !localAuthType || localAuthType === 'inherit' || localAuthType === 'none'
  if (!useInherited) return localAuth
  return (
    auths.find(
      (node) =>
        Boolean(node.attrs?.importedFrom) &&
        node.attrs?.authType !== 'inherit' &&
        node.attrs?.authType !== 'none',
    ) ?? localAuth
  )
}

/**
 * Appends blocks from ancestor `.voiden-inherited.void` files using REPLACEMENT semantics:
 *
 * - A block type already present in the child is never overridden — the child wins completely.
 * - Among ancestors, the closest one wins: a closer ancestor claims a block type first.
 * - Auth nodes with authType "inherit" or "none" defer to an ancestor, so they do not
 *   count as the child owning the "auth" block type.
 * - Non-inheritable block types (request separators, linked blocks/files) are skipped.
 * - Inherited blocks and their descendants are marked with `attrs.importedFrom`.
 */
export async function injectInheritedBlocks<T extends InheritableBlock, D extends { content?: T[] }>(
  doc: D,
  options: InjectInheritedBlocksOptions<T>,
): Promise<D> {
  if (!options.chain.length) return doc

  const localBlockTypes = new Set(
    (doc.content ?? [])
      .filter((block) => {
        if (block?.type === 'auth') {
          const authType = block.attrs?.authType
          return Boolean(authType) && authType !== 'inherit' && authType !== 'none'
        }
        return true
      })
      .map((block) => block?.type)
      .filter(Boolean) as string[],
  )

  const inheritedBlocks: T[] = []
  const claimedTypes = new Set<string>()

  // Iterate closest ancestor first so it gets first claim on each block type.
  for (const inheritedPath of [...options.chain].reverse()) {
    let markdown: string | null | undefined
    try {
      markdown = await options.readFile(inheritedPath)
    } catch {
      continue
    }
    if (!markdown) continue

    let blocks: readonly T[] | null | undefined
    try {
      blocks = await options.parse(markdown)
    } catch {
      continue
    }
    if (!blocks?.length) continue

    for (const block of blocks) {
      if (
        block?.type &&
        !NON_INHERITABLE_BLOCK_TYPES.has(block.type) &&
        !localBlockTypes.has(block.type) &&
        !claimedTypes.has(block.type)
      ) {
        inheritedBlocks.push(markInheritedBlock(block, inheritedPath))
        claimedTypes.add(block.type)
      }
    }
  }

  if (!inheritedBlocks.length) return doc

  return { ...doc, content: [...(doc.content ?? []), ...inheritedBlocks] }
}

/**
 * Puts the effective auth block first among auth blocks so consumers that read
 * the first `auth` block (rather than using selectEffectiveAuthBlock) apply the
 * inherited auth when a local placeholder defers to it.
 */
export function prioritizeEffectiveAuth<T extends InheritableBlock>(blocks: readonly T[]): T[] {
  const effective = selectEffectiveAuthBlock(blocks)
  if (!effective?.attrs?.importedFrom) return [...blocks]
  const firstAuthIndex = blocks.findIndex((block) => block?.type === 'auth')
  const effectiveIndex = blocks.indexOf(effective)
  if (firstAuthIndex === -1 || effectiveIndex === firstAuthIndex) return [...blocks]
  const ordered = [...blocks]
  ordered.splice(effectiveIndex, 1)
  ordered.splice(firstAuthIndex, 0, effective)
  return ordered
}
