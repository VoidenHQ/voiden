/**
 * Run a .void file as it was at an old commit (#641).
 *
 * The old content is loaded into a headless editor (never mounted, never saved) and sent
 * through the normal request pipeline, the same way Run All sends the current file:
 * - the request blocks come from the commit; linked files, `.env` files and the
 *   environment come from today's working tree, so it is the old request against today's API;
 * - responses go to the commit view's own tab, so the current file's response panel,
 *   its saved runs and its content are left alone;
 * - each response is tagged with the commit in Compare and in History.
 */

import { Editor, getSchema, type JSONContent } from "@tiptap/core";
import type { QueryClient } from "@tanstack/react-query";
import { voidenExtensions } from "@/core/editors/voiden/extensions";
import { parseMarkdown } from "@/core/editors/voiden/markdownConverter";
import { sanitizeDoc } from "@/core/editors/voiden/utils/sanitizeDoc";
import { expandLinkedFilesInDoc } from "@/core/editors/voiden/utils/expandLinkedBlocks";
import { getSectionLabelAndColorByIndex } from "@/core/editors/voiden/extensions/sectionIndicator";
import { useEditorEnhancementStore } from "@/plugins";
import { requestOrchestrator, NotARequestError } from "@/core/request-engine/requestOrchestrator";
import { useResponseStore } from "@/core/request-engine/stores/responseStore";
import { runKey, sectionIdAt, useResponseRunsStore } from "@/core/request-engine/stores/responseRunsStore";
import { mapErrorToMessage } from "@/core/request-engine/utils/errorMessages";
import { UnresolvedVariablesError } from "@/core/request-engine/utils/collectUnresolvedVariables";
import { showResponsePanel } from "@/core/request-engine/utils/showResponsePanel";
import type { HistoryGitInfo } from "@/core/history/types";

export interface CommitRunTarget {
  /** Tab of the file-at-commit view; its response panel shows the results */
  tabId: string;
  /** The .void file's content at the commit */
  content: string;
  /** Absolute path of the file in the working tree */
  filePath: string;
  commit: string;
  shortHash: string;
}

/** Blocks that run code from the commit, so the user is asked first. */
const SCRIPT_BLOCKS = new Set(["pre-script", "post-script"]);
/** WebSocket and gRPC run as sessions with their own history; not supported for old versions yet. */
const SESSION_BLOCKS = new Set(["socket-request"]);

/** Which file and commit each tab last ran. */
const lastRunByTab = new Map<string, string>();

function walk(node: JSONContent | undefined, visit: (type: string) => void) {
  if (!node) return;
  if (node.type) visit(node.type);
  node.content?.forEach((child) => walk(child, visit));
}

function extensions() {
  return [...voidenExtensions, ...useEditorEnhancementStore.getState().voidenExtensions];
}

/** Parse the old content and say what's in it. Null when it can't be parsed. */
export function inspectOldVersion(content: string): { doc: JSONContent; hasScripts: boolean; hasSessions: boolean } | null {
  try {
    const doc = sanitizeDoc(parseMarkdown(content, getSchema(extensions())) as JSONContent) as JSONContent;
    let hasScripts = false;
    let hasSessions = false;
    walk(doc, (type) => {
      if (SCRIPT_BLOCKS.has(type)) hasScripts = true;
      if (SESSION_BLOCKS.has(type)) hasSessions = true;
    });
    // Without its socket-request block a WebSocket/gRPC section builds no request and is skipped.
    if (hasSessions) doc.content = doc.content?.filter((n) => !SESSION_BLOCKS.has(n.type ?? ""));
    return { doc, hasScripts, hasSessions };
  } catch (error) {
    console.error("[runAtCommit] Could not parse the old version", error);
    return null;
  }
}

/** Section indices to run, the same way Run All counts them (linked files inlined). */
async function sectionIndices(editor: Editor): Promise<number[]> {
  let doc = editor.getJSON();
  if (doc.content?.some((n) => n.type === "linkedFile")) {
    doc = (await expandLinkedFilesInDoc(doc, editor.schema)) as typeof doc;
  }
  const types = (doc.content ?? []).map((n) => n.type);
  const count = 1 + types.filter((t) => t === "request-separator").length;
  const start = types[0] === "request-separator" ? 1 : 0;
  return Array.from({ length: count - start }, (_, i) => start + i);
}

interface RunOptions {
  environment?: Record<string, string>;
  signal: AbortSignal;
  queryClient: QueryClient;
  /** Run the current file (saved on disk) in the old version's tab, for Compare */
  asCurrent?: boolean;
}

/**
 * Run every request in `doc`: the old version, or with `asCurrent` the current file.
 * Resolves once all sections finished (or `signal` aborted). Returns the section indices
 * that actually sent a request.
 */
export async function runVoidAtCommit(
  target: CommitRunTarget,
  doc: JSONContent,
  { environment, signal, queryClient, asCurrent = false }: RunOptions,
): Promise<number[]> {
  const { tabId, filePath, commit, shortHash } = target;

  const editor = new Editor({ element: null, extensions: extensions(), content: doc, editable: false });
  // Read by the pipeline the same way as on a mounted editor: the real path resolves
  // .env files, inherited blocks and history. gitRevision tags an old version's history
  // entry; a current-file run is looked up from git like any other run.
  const gitRevision: HistoryGitInfo | undefined = asCurrent ? undefined : { commit, shortHash, dirty: false, oldVersion: true };
  Object.assign(editor.storage as unknown as Record<string, unknown>, { tabId, source: filePath, gitRevision });

  const runs = useResponseRunsStore.getState();
  // A whole-commit tab runs whichever file is selected; runs of another file don't compare.
  const key = `${filePath}@${commit}`;
  if (lastRunByTab.get(tabId) !== key) {
    runs.resetTabRuns(tabId);
    lastRunByTab.set(tabId, key);
  }
  runs.setTabCommit(tabId, asCurrent ? null : shortHash);
  const responses = useResponseStore.getState();

  const sentSections: number[] = [];
  let currentSection = 0;
  let panelOpened = false;
  const onRequestBuilt = async () => {
    sentSections.push(currentSection);
    if (!panelOpened) {
      panelOpened = true;
      await showResponsePanel(queryClient);
      responses.setActiveResponseNodeForTab(tabId, "response-body");
    }
  };

  const fail = (error: unknown, sectionIndex: number) => {
    const meta = getSectionLabelAndColorByIndex(editor.state.doc, sectionIndex);
    const message = error instanceof UnresolvedVariablesError ? error.message : mapErrorToMessage(error);
    useResponseStore.getState().setCurrentRequestSectionIndex(sectionIndex);
    useResponseStore.getState().setError(tabId, message, meta);
  };

  try {
    const indices = await sectionIndices(editor);
    useResponseStore.getState().setLoading(true, tabId);
    for (const sectionIndex of indices) {
      if (signal.aborted) break;
      currentSection = sectionIndex;
      const sectionId = sectionIdAt(editor.state.doc, sectionIndex);
      runs.noteSection(tabId, sectionIndex, sectionId);
      // The current file's saved runs of this request, for Compare. Done before sending so
      // the old version's response is the newest run when it lands.
      if (!asCurrent) await runs.borrowFileRuns(tabId, sectionId, filePath);
      useResponseStore.getState().setCurrentRequestTabId(tabId);
      useResponseStore.getState().setCurrentRequestSectionIndex(sectionIndex);
      try {
        await requestOrchestrator.executeRequest(editor, environment, signal, { sectionIndex, filePath }, onRequestBuilt);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") break;
        if (error instanceof NotARequestError) continue;
        console.warn(`[runAtCommit] Section ${sectionIndex} failed:`, error);
        fail(error, sectionIndex);
      }
    }
  } finally {
    const state = useResponseStore.getState();
    if (state.isLoading && (state.currentRequestTabId === tabId || state.currentRequestTabId === null)) {
      state.setLoading(false);
    }
    // Later runs in this tab are the old version again unless said otherwise.
    runs.setTabCommit(tabId, shortHash);
    queryClient.invalidateQueries({ queryKey: ["void-variable-keys"] });
    queryClient.invalidateQueries({ queryKey: ["void-variable-data"] });
    editor.destroy();
  }
  return sentSections;
}

/**
 * Run the old version, then the current file as saved on disk, in the old version's tab,
 * and open Compare on each request that both sent: A is the old version, B the current file.
 * Returns what happened, so the caller can say so.
 */
export async function runAndCompareWithCurrent(
  target: CommitRunTarget,
  oldDoc: JSONContent,
  opts: Omit<RunOptions, "asCurrent">,
): Promise<{ oldSent: number; currentSent: number; currentProblem: CurrentFileProblem | null }> {
  const oldSections = await runVoidAtCommit(target, oldDoc, opts);
  if (opts.signal.aborted) return { oldSent: oldSections.length, currentSent: 0, currentProblem: null };

  const loaded = await loadCurrentFile(target.filePath);
  if ("problem" in loaded) {
    console.warn("[runAtCommit] Can't run the current file:", loaded.problem);
    return { oldSent: oldSections.length, currentSent: 0, currentProblem: loaded.problem };
  }

  // The response panel shows one response per section; keep the old version's there and let
  // Compare show both, by restoring them after the current file has run.
  const before = { ...(useResponseStore.getState().responses[target.tabId] ?? {}) };
  const currentSections = await runVoidAtCommit(target, loaded.doc, { ...opts, asCurrent: true });
  useResponseStore.setState((s) => ({ responses: { ...s.responses, [target.tabId]: { ...(s.responses[target.tabId] ?? {}), ...before } } }));

  const runsStore = useResponseRunsStore.getState();
  for (const sectionIndex of oldSections.filter((i) => currentSections.includes(i))) {
    runsStore.toggleCompare(runKey(target.tabId, sectionIndex), true);
  }
  return { oldSent: oldSections.length, currentSent: currentSections.length, currentProblem: null };
}

/** Why the current file couldn't be run alongside an old version. */
export interface CurrentFileProblem {
  kind: "missing" | "unreadable" | "unparsable";
  /** The absolute path that was tried */
  path: string;
  detail?: string;
}

/** The current file as saved on disk, parsed like the old version. */
async function loadCurrentFile(path: string): Promise<{ doc: JSONContent } | { problem: CurrentFileProblem }> {
  let content: string | null;
  try {
    content = (await window.electron?.files.read(path)) ?? null;
  } catch (error) {
    return { problem: { kind: "unreadable", path, detail: error instanceof Error ? error.message : String(error) } };
  }
  if (content === null) return { problem: { kind: "missing", path } };
  const parsed = inspectOldVersion(content);
  if (!parsed) return { problem: { kind: "unparsable", path, detail: "See the console for the parse error." } };
  return { doc: parsed.doc };
}
