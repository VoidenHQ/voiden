import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  INHERITED_CONFIG_FILENAME,
  injectInheritedBlocks,
  markInheritedBlock,
  prioritizeEffectiveAuth,
  selectEffectiveAuthBlock,
  type InheritableBlock,
} from '../inheritedConfig.js'
import { inheritedChainDirs, resolveInheritedChain } from '../inheritedChain.js'

type Block = InheritableBlock
const block = (type: string, attrs?: Record<string, any>, content?: any[]): Block => ({ type, attrs, content })

const header = (key: string, value: string): Block => block('headers-table', undefined, [
  {
    type: 'table',
    content: [
      {
        type: 'tableRow',
        attrs: { disabled: false },
        content: [
          { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: key }] }] },
          { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] },
        ],
      },
    ],
  },
])

const auth = (authType: string, token = ''): Block => block('auth', { authType }, [
  {
    type: 'table',
    content: token
      ? [{ type: 'tableRow', content: [
          { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'token' }] }] },
          { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: token }] }] },
        ] }]
      : [],
  },
])

describe('injectInheritedBlocks', () => {
  const files: Record<string, Block[]> = {
    '/ws/.voiden-inherited.void': [
      header('X-Root', 'root'),
      block('query-table'),
      block('request-separator'),
      auth('bearer', 'root-token'),
    ],
    '/ws/api/.voiden-inherited.void': [
      header('X-Api', 'api'),
    ],
  }

  const inject = (doc: Block[], chain: string[]) =>
    injectInheritedBlocks(
      { content: doc },
      {
        chain,
        readFile: (path) => path,
        parse: (path) => files[path] ?? [],
      },
    )

  it('uses replacement semantics: child wins, then closest ancestor wins', async () => {
    const result = await inject([header('X-Local', 'local')], [
      '/ws/.voiden-inherited.void',
      '/ws/api/.voiden-inherited.void',
    ])

    expect(result.content).toHaveLength(3)
    expect(result.content[0]).toEqual(header('X-Local', 'local'))
    // headers-table is owned by the child, so neither inherited one is added
    expect(result.content.filter((b) => b.type === 'headers-table')).toHaveLength(1)
    // query-table comes from the closest ancestor that has it
    expect(result.content[1]).toMatchObject({ type: 'query-table', attrs: { importedFrom: '/ws/.voiden-inherited.void' } })
  })

  it('gives a closer ancestor the block type before a farther one', async () => {
    const result = await inject([], [
      '/ws/.voiden-inherited.void',
      '/ws/api/.voiden-inherited.void',
    ])

    // api/ has headers-table, root also has it but api/ claims it first
    expect(result.content.find((b) => b.type === 'headers-table')).toMatchObject({
      attrs: { importedFrom: '/ws/api/.voiden-inherited.void' },
    })
    // root's query-table and auth are still inherited
    expect(result.content.find((b) => b.type === 'query-table')).toMatchObject({
      attrs: { importedFrom: '/ws/.voiden-inherited.void' },
    })
    expect(result.content.find((b) => b.type === 'auth')).toMatchObject({
      attrs: { authType: 'bearer', importedFrom: '/ws/.voiden-inherited.void' },
    })
  })

  it('never inherits request separators or link pointers', async () => {
    const result = await inject([], ['/ws/.voiden-inherited.void'])
    expect(result.content?.some((b) => b.type === 'request-separator')).toBe(false)
  })

  it('lets an auth block set to inherit or none defer to an inherited auth', async () => {
    for (const placeholder of [auth('inherit'), auth('none'), auth(undefined as any)]) {
      const result = await inject([placeholder], ['/ws/.voiden-inherited.void'])
      const effective = selectEffectiveAuthBlock(result.content ?? [])
      expect(effective?.attrs).toMatchObject({
        authType: 'bearer',
        importedFrom: '/ws/.voiden-inherited.void',
      })
    }

    const localWins = await inject([auth('bearer', 'local')], ['/ws/.voiden-inherited.void'])
    expect(localWins.content?.filter((b) => b.type === 'auth')).toEqual([auth('bearer', 'local')])
  })

  it('marks inherited descendants with importedFrom too', async () => {
    const marked = markInheritedBlock(block('request', {}, [block('method', {}, [{ type: 'text', text: 'GET' } as any])]), '/ws/.voiden-inherited.void')
    expect((marked.content as any[])[0].attrs.importedFrom).toBe('/ws/.voiden-inherited.void')
  })

  it('leaves the document unchanged when there is no chain, no file, or parse error', async () => {
    const doc = { content: [block('request')] }
    expect(await injectInheritedBlocks(doc, { chain: [], readFile: () => null, parse: () => [] })).toBe(doc)
    expect(await injectInheritedBlocks(doc, { chain: ['a'], readFile: () => null, parse: () => [] })).toBe(doc)
    expect(await injectInheritedBlocks(doc, {
      chain: ['a'],
      readFile: () => 'x',
      parse: () => { throw new Error('bad') },
    })).toBe(doc)
  })
})

describe('selectEffectiveAuthBlock', () => {
  it('prefers a local concrete auth block over an imported one', () => {
    const local = block('auth', { authType: 'bearer', token: 'local' })
    const imported = block('auth', { authType: 'basic', importedFrom: '/x' })
    expect(selectEffectiveAuthBlock([imported, local])).toBe(local)
  })

  it('uses the imported auth when the local one is inherit/none/missing', () => {
    const imported = block('auth', { authType: 'bearer', importedFrom: '/x' })
    for (const local of [block('auth', { authType: 'inherit' }), block('auth', { authType: 'none' }), block('auth', {})]) {
      expect(selectEffectiveAuthBlock([local, imported])).toBe(imported)
    }
  })

  it('prioritizes an inherited auth block over a local placeholder', () => {
    const placeholder = block('auth', { authType: 'inherit' })
    const imported = block('auth', { authType: 'bearer', importedFrom: '/x' })
    const request = block('request')
    const ordered = prioritizeEffectiveAuth([request, placeholder, imported])
    expect(ordered[0]).toBe(request)
    expect(ordered[1]).toBe(imported)
    expect(ordered[2]).toBe(placeholder)
  })

  it('leaves a concrete local auth block in place', () => {
    const local = block('auth', { authType: 'bearer' })
    const imported = block('auth', { authType: 'basic', importedFrom: '/x' })
    expect(prioritizeEffectiveAuth([local, imported])).toEqual([local, imported])
  })

  it('returns the placeholder when there is nothing to inherit', () => {
    expect(selectEffectiveAuthBlock([block('auth', { authType: 'inherit' })])).toMatchObject({ attrs: { authType: 'inherit' } })
  })
})

describe('resolveInheritedChain', () => {
  let root: string

  const setup = () => {
    root = mkdtempSync(join(tmpdir(), 'voiden-inherited-'))
    mkdirSync(join(root, 'api', 'users'), { recursive: true })
    writeFileSync(join(root, INHERITED_CONFIG_FILENAME), 'root')
    writeFileSync(join(root, 'api', INHERITED_CONFIG_FILENAME), 'api')
    return root
  }

  it('returns existing inherited files from workspace root to the request folder', () => {
    setup()
    try {
      const file = join(root, 'api', 'users', 'get.void')
      expect(resolveInheritedChain(file, root)).toEqual([
        join(root, INHERITED_CONFIG_FILENAME),
        join(root, 'api', INHERITED_CONFIG_FILENAME),
      ])
      expect(inheritedChainDirs(file, root)).toEqual([
        root,
        join(root, 'api'),
        join(root, 'api', 'users'),
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns nothing for a request outside the workspace', () => {
    setup()
    const outside = mkdtempSync(join(tmpdir(), 'voiden-outside-'))
    try {
      expect(resolveInheritedChain(join(outside, 'x.void'), root)).toEqual([])
      expect(resolveInheritedChain(join(root, '..', 'outside.void'), root)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('follows a symlinked inherited file', () => {
    setup()
    try {
      symlinkSync(join(root, INHERITED_CONFIG_FILENAME), join(root, 'api', 'users', INHERITED_CONFIG_FILENAME))
      const file = join(root, 'api', 'users', 'get.void')
      expect(resolveInheritedChain(file, root)).toHaveLength(3)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
