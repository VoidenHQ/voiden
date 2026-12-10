import { expandLinkedBlocksInDoc } from "@/core/editors/voiden/utils/expandLinkedBlocks";
import { getBlockOutlineMeta } from "@/plugins";

/**
 * Node types that represent a request or request-endpoint block across Voiden's
 * core/protocol plugins. Mirrors `getRequestFromJson.ts` and `voiden-runner`'s
 * `requestContainerRegistry`.
 */
const REQUEST_NODE_TYPES = new Set([
  "request",
  "api",
  "gqlquery",
  "socket-request",
  "method",
  "url",
  "smethod",
  "surl",
  "gqlurl",
  // voiden-mcp-client (no outline asSectionField, so list it here like cmdAll.tsx does)
  "mcp-connection",
  "mcpurl",
]);

const URL_CHILD_TYPES = new Set(["url", "surl", "gqlurl", "mcpurl"]);
const CONTAINER_NODE_TYPES = new Set(["request", "api", "socket-request", "mcp-connection"]);

export interface VoidenDocNode {
  type?: string | { name?: string };
  text?: string;
  content?: VoidenDocNode[] | string;
  attrs?: Record<string, unknown>;
}

export interface BatchResponseLike {
  statusCode?: number;
  error?: unknown;
  metadata?: {
    assertionResults?: { totalAssertions?: number; failedAssertions?: number };
    scriptAssertionResults?: { totalAssertions?: number; failedAssertions?: number };
    preScriptError?: unknown;
    postScriptError?: unknown;
  } | null;
}

export interface SplitDocumentSectionsResult {
  /** Index of the first active section (`1` when the document begins with `request-separator`, else `0`). */
  startSection: number;
  /** Total number of sections (`sections.length`). */
  sectionCount: number;
  /** Section node arrays indexed by sectionIndex (`0 .. sectionCount - 1`). */
  sections: VoidenDocNode[][];
}

/**
 * Splits a Voiden document JSON into section node arrays using `request-separator`
 * boundaries, matching `requestOrchestrator.executeRequest`'s section indexing.
 *
 * @param doc - Expanded Voiden document JSON.
 * @returns Section index bounds and per-section node lists.
 */
export function splitDocumentIntoSections(
  doc: { content?: VoidenDocNode[] } | null | undefined,
): SplitDocumentSectionsResult {
  const content = Array.isArray(doc?.content) ? doc.content : [];
  const sections: VoidenDocNode[][] = [[]];
  let firstNodeIsSeparator = false;

  content.forEach((child, idx) => {
    const typeName = getNodeTypeName(child);
    if (idx === 0 && typeName === "request-separator") {
      firstNodeIsSeparator = true;
    }
    if (typeName === "request-separator") {
      sections.push([]);
    } else {
      sections[sections.length - 1].push(child);
    }
  });

  return {
    startSection: firstNodeIsSeparator ? 1 : 0,
    sectionCount: sections.length,
    sections,
  };
}

function getNodeTypeName(node: VoidenDocNode | undefined | null): string {
  if (!node?.type) return "";
  return typeof node.type === "string" ? node.type : node.type.name ?? "";
}

function extractNodeText(node: VoidenDocNode | undefined | null): string {
  if (!node) return "";
  if (typeof node.text === "string") return node.text;
  if (typeof node.content === "string") return node.content;
  if (!Array.isArray(node.content)) return "";
  return node.content.map(extractNodeText).join("");
}

function hasUsableRequestContainer(node: VoidenDocNode): boolean {
  const children = Array.isArray(node.content) ? node.content : [];
  const urlNodes = children.filter((c) => URL_CHILD_TYPES.has(getNodeTypeName(c)));
  // Synthetic/legacy container nodes with no explicit URL child still count as request blocks.
  if (urlNodes.length === 0) return true;
  return urlNodes.some((u) => extractNodeText(u).trim().length > 0);
}

/**
 * Checks whether a node tree contains at least one request block (as opposed to
 * documentation-only blocks such as headings, paragraphs, code blocks, or quotes).
 *
 * @param nodes - Section content nodes.
 * @param hasPluginRequestMeta - Optional predicate checking plugin-registered outline metadata.
 * @returns `true` if the section contains an executable request block.
 */
export function sectionHasRequestBlock(
  nodes: VoidenDocNode[] | undefined,
  hasPluginRequestMeta: (nodeType: string) => boolean = (nodeType) =>
    Boolean(getBlockOutlineMeta(nodeType)?.asSectionField),
): boolean {
  if (!Array.isArray(nodes) || nodes.length === 0) return false;

  for (const node of nodes) {
    const typeName = getNodeTypeName(node);
    if (!typeName || typeName === "request-separator") continue;

    if (CONTAINER_NODE_TYPES.has(typeName)) {
      if (hasUsableRequestContainer(node)) return true;
      continue;
    }

    if (REQUEST_NODE_TYPES.has(typeName) || hasPluginRequestMeta(typeName)) {
      return true;
    }

    if (Array.isArray(node.content) && sectionHasRequestBlock(node.content, hasPluginRequestMeta)) {
      return true;
    }
  }

  return false;
}

function containsLinkedBlock(nodes: VoidenDocNode[] | undefined): boolean {
  if (!Array.isArray(nodes)) return false;
  for (const node of nodes) {
    if (getNodeTypeName(node) === "linkedBlock") return true;
    if (Array.isArray(node.content) && containsLinkedBlock(node.content)) return true;
  }
  return false;
}

/**
 * Computes the set of section indices that contain executable requests before
 * `runAll` begins, excluding documentation-only sections so `Total` stays fixed.
 *
 * @param split - Output from `splitDocumentIntoSections`.
 * @param hasPluginRequestMeta - Optional plugin metadata predicate (injectable for tests).
 * @returns Set of 0-based section indices containing requests.
 */
export async function getExecutableSectionIndices(
  split: SplitDocumentSectionsResult,
  hasPluginRequestMeta?: (nodeType: string) => boolean,
): Promise<Set<number>> {
  const executable = new Set<number>();

  for (let idx = split.startSection; idx < split.sectionCount; idx++) {
    const sectionNodes = split.sections[idx] || [];
    if (sectionHasRequestBlock(sectionNodes, hasPluginRequestMeta)) {
      executable.add(idx);
      continue;
    }

    if (containsLinkedBlock(sectionNodes)) {
      try {
        const expanded = await expandLinkedBlocksInDoc(
          { type: "doc", content: sectionNodes as never[] },
          { forceRefresh: false },
        );
        if (sectionHasRequestBlock(expanded?.content as VoidenDocNode[] | undefined, hasPluginRequestMeta)) {
          executable.add(idx);
        }
      } catch {
        // Ignore broken linked block references during pre-counting; execution will surface errors if any.
      }
    }
  }

  return executable;
}

/**
 * Determines whether a completed `executeRequest` response counts as succeeded
 * in batch execution progress. Null responses, returned `error` strings and
 * scripts that threw are failed. When the request has assertions (assertion
 * blocks or `voiden.assert()` in scripts) they decide (an expected 404 with
 * passing assertions succeeds), matching the CLI runner; otherwise HTTP 4xx/5xx
 * and statusCode `0` are failed.
 *
 * @param response - Response returned by `requestOrchestrator.executeRequest`.
 * @returns `true` if the request succeeded, `false` otherwise.
 */
export function isBatchResponseSuccess(response: BatchResponseLike | null | undefined): boolean {
  if (!response) return false;
  if (typeof response.error === "string" && response.error.trim().length > 0) return false;
  if (response.error) return false;
  const { metadata } = response;
  if (metadata?.preScriptError || metadata?.postScriptError) return false;
  const assertions = [metadata?.assertionResults, metadata?.scriptAssertionResults];
  if (assertions.some((a) => (a?.totalAssertions ?? 0) > 0)) {
    return assertions.every((a) => (a?.failedAssertions ?? 0) === 0);
  }
  if (typeof response.statusCode === "number") {
    return response.statusCode > 0 && response.statusCode < 400;
  }
  return true;
}
