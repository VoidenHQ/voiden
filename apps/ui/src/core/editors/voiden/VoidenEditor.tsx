import { useCallback, useMemo, useState, useEffect, useRef, useLayoutEffect, memo } from "react";
import { AnyExtension, Editor, EditorContent, Extension, JSONContent, getSchema, useEditor } from "@tiptap/react";
import { TextSelection, NodeSelection } from "prosemirror-state";
import { getSavedCursor, placeInitialCursor, saveCursor } from "./utils/cursorMemory";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import { useVoidVariableData } from "@/core/runtimeVariables/hook/useVariableCapture.tsx";
import {
  buildUnifiedMatches,
  extractTextFromJson,
  getPmMatches,
  getCmMatchesByNode,
  type UnifiedMatch,
  type LinkedChunk,
} from "@/core/editors/voiden/search/unifiedSearch";
import { FindHighlightExtension, findHighlightPluginKey } from "@/core/editors/voiden/search/findHighlight";
import { useBlockContentStore } from "@/core/stores/blockContentStore";
import { unifiedSearchHighlight } from "@/core/editors/voiden/search/cmHighlightEffect";
import { findCmViewAtPos, findAllCmViews } from "@/core/editors/voiden/search/cmViewLookup";
import { SectionIndicatorExtension } from "./extensions/sectionIndicator";
import { voidenExtensions } from "./extensions";
import { preserveUnknownNodesInJSON, DocumentPreserver } from "./extensions/DocumentPreserver";
import { create } from "zustand";
import { useEditorEnhancementStore, emitPluginEvent } from "@/plugins";
import { parseMarkdown } from "./markdownConverter";
import UniqueID from "./extensions/uniqueId";
import { VoidenDragMenu } from "./components/VoidenDragMenu";
import { useFileEnvironment, useEnvironmentKeys, useEnvironments } from "@/core/environment/hooks";
import { environmentHighlighter, updateEnvironmentData, updateEnvironmentKeys } from "./extensions/environmentHighlighter";
import { ReqSuggestion } from "./extensions/VariableReqSuggesion";
import { ResSuggestion } from "./extensions/VariableResSuggestion";
import { InlineVarSuggestion, updateInlineEnvKeys, updateInlineProcessKeys } from "./extensions/InlineVarSuggestion";
import { useContentStore } from "@/core/stores/ContentStore";
import { saveFileUtil } from "@/core/file-system/hooks";
import { variableHighlighter, updateVariableData, updateVariableKeys } from "./extensions/variableHighlighter";
import { useSearchStore, type SearchCallbacks } from "@/core/stores/searchParamsStore";
import { useShallow } from "zustand/react/shallow";
import { usePanelStore } from "@/core/stores/panelStore";
import { useGetActiveDocument } from "@/core/documents/hooks";
import { useVoidVariables } from "@/core/runtimeVariables/hook/useVariableCapture";
import { useQueryClient } from "@tanstack/react-query";
import { matchesShortcut } from "@/core/shortcuts";

// Recursively sorts object keys so two JSON values that differ only in key
// order serialize identically.
const sortKeysDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === "object") {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce((acc: Record<string, unknown>, k) => {
        acc[k] = sortKeysDeep((value as Record<string, unknown>)[k]);
        return acc;
      }, {});
  }
  return value;
};

// Parses a JSON string and re-serializes it with sorted keys, for stable
// comparison regardless of the original key order. Returns the input
// unchanged if it isn't valid JSON.
const canonicalizeJSONString = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try {
    return JSON.stringify(sortKeysDeep(JSON.parse(value)));
  } catch {
    return value;
  }
};

// Remove uid attrs before JSON comparison. Generator-written files (postman-import,
// openapi-import, etc.) legitimately embed real uid values in parseMarkdown output, and
// the UniqueID extension backfills uids on load for nodes that lack them — so both sides
// of the dirty-check must be stripped, or any uid-bearing node marks the tab permanently dirty.
const stripUidAttrs = (node: unknown): unknown => {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(stripUidAttrs);
  const obj = node as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (key === "attrs") {
      const attrs = obj[key] as Record<string, unknown> | null | undefined;
      if (attrs && typeof attrs === "object" && !Array.isArray(attrs)) {
        const stripped: Record<string, unknown> = {};
        for (const ak of Object.keys(attrs)) {
          // Drop uid, and drop any key whose value is undefined — a live
          // ProseMirror node materializes every schema-declared attr (even
          // ones defaulting to undefined), while raw parsed-from-disk JSON
          // only has keys actually present in the source. Without this, a
          // node whose only extra attr is one of these defaults (e.g.
          // gqlquery's importedFrom) ends up with a non-empty `stripped`
          // full of invisible-when-serialized undefined values on the live
          // side while the parsed side has none — same rendered value, but
          // a different "is attrs empty" verdict, so the two sides diverge.
          if (ak === "uid" || attrs[ak] === undefined) continue;
          // gqlvariables.body is regenerated by the GraphQL plugin in
          // query-declaration key order, which usually differs from
          // whatever order the source file's JSON happened to use (e.g. a
          // Postman-imported file just carries over Postman's own order).
          // Canonicalize so a key-order-only difference — which can persist
          // even after reverting the query edit that triggered a regen —
          // never shows as a false unsaved change.
          if (ak === "body" && obj.type === "gqlvariables") {
            stripped[ak] = canonicalizeJSONString(attrs[ak]);
            continue;
          }
          stripped[ak] = attrs[ak];
        }
        // Omit attrs entirely when empty — consistently on both sides now
        // that phantom undefined-valued keys no longer count as "present".
        if (Object.keys(stripped).length > 0) result[key] = stripped;
      }
    } else if (key === "content" && Array.isArray(obj[key]) && (obj[key] as unknown[]).length === 0) {
      // Omit an empty content array entirely rather than keeping `[]`. A live
      // ProseMirror node always serializes `content: []` for an empty node
      // (e.g. a blank paragraph), while parsed-from-disk JSON for a node
      // that was never given any content simply never has the key — same
      // node, different "has content" verdict, so the two sides diverge.
      continue;
    } else {
      result[key] = stripUidAttrs(obj[key]);
    }
  }
  return result;
};

// The form of a document used for the unsaved-changes comparison: uids
// stripped (see stripUidAttrs), and empty paragraphs at the very end dropped.
// The editor appends an empty paragraph after a final block so there is
// somewhere to put the cursor, so a file that ends on a block (anything not
// last saved by the app) always gains one on open without the user editing.
const toComparableJSON = (doc: unknown): string => {
  const stripped = stripUidAttrs(doc) as { content?: unknown };
  if (stripped && Array.isArray(stripped.content)) {
    const content = [...stripped.content] as Array<Record<string, unknown>>;
    while (content.length > 0) {
      const last = content[content.length - 1];
      const isEmptyParagraph = last?.type === "paragraph" && Object.keys(last).length === 1;
      if (!isEmptyParagraph) break;
      content.pop();
    }
    return JSON.stringify({ ...stripped, content });
  }
  return JSON.stringify(stripped);
};

interface VoidenEditorStore {
  editor: Editor | null;
  setEditor: (editor: Editor | null) => void;
  extensions: AnyExtension[];
  registerExtension: (extension: Extension) => void;
  filePath: string | null;
  setFilePath: (filePath: string) => void;
}

export const useVoidenEditorStore = create<VoidenEditorStore>((set) => ({
  editor: null,
  setEditor: (editor: Editor | null) => set({ editor }),
  filePath: null,
  setFilePath: (filePath: string) => set({ filePath }),
  extensions: [...voidenExtensions],
  registerExtension: (extension: Extension) => set((state) => ({ extensions: [...state.extensions, extension] })),
}));

export const useVoidenExtensionsAndSchema = (requestFilePath?: string) => {
  // Get voiden-wrapper extensions from your enhancements store.
  const voidenExtensionsFromStore = useEditorEnhancementStore((state) => state.voidenExtensions);

  // Build the "base" extensions list (without UniqueID yet).
  const memoizedExtensions = useMemo(() => [...voidenExtensions, ...voidenExtensionsFromStore], [voidenExtensionsFromStore]);

  // Compute the schema based on your current extensions.
  const memoizedSchema = useMemo(() => getSchema(memoizedExtensions), [memoizedExtensions]);

  const { data: voidVariableData } = useVoidVariableData();
  const envData = useFileEnvironment(requestFilePath);
  const defaultNodeTypes = useMemo(
    () => [
      "doc",
      "bulletList",
      "orderedList",
      "listItem",
      "horizontalRule",
      "text",
      "image",
      "table",
      "tableRow",
      "tableCell",
      "tableHeader",
    ],
    [],
  );

  const customNodeTypes = useMemo(() => {
    return Object.keys(memoizedSchema.nodes).filter((nodeName) => !defaultNodeTypes.includes(nodeName));
  }, [memoizedSchema, defaultNodeTypes]);

  const uniqueIdExtension = useMemo(
    () =>
      UniqueID.configure({
        attributeName: "uid", // (optional) defaults to "id"
        types: customNodeTypes,
        // paragraph/heading/codeBlock/blockquote only become importable when
        // they sit directly in the document body, not when nested inside a
        // list item, another blockquote, table cell, etc.
        requireTopLevel: ["paragraph", "heading", "codeBlock", "blockquote"],
      }),
    [customNodeTypes],
  );

  // Now, instead of mutating the array, create a new array that conditionally includes the environment extension.
  const finalExtensions = useMemo(() => {
    const baseExtensions = [
      ...memoizedExtensions,
      uniqueIdExtension,
      ReqSuggestion,
      ResSuggestion,
      InlineVarSuggestion,
      environmentHighlighter(envData ?? {}),
      variableHighlighter(voidVariableData ?? {}),
      DocumentPreserver, // Preserves unknown nodes from disabled plugins
    ];
    return baseExtensions;
  }, [memoizedExtensions, uniqueIdExtension, envData, voidVariableData]);

  return { finalExtensions, memoizedSchema };
};

export const proseClasses = [
  // Base styles - generous spacing between blocks (Obsidian/Notion style)
  "space-y-3",

  // Headings - bold, clear hierarchy with tight tracking
  "prose-h1:font-bold prose-h1:tracking-tight",
  "prose-h2:font-bold prose-h2:tracking-tight",
  "prose-h3:font-semibold prose-h3:tracking-tight",
  "prose-h4:font-semibold prose-h4:tracking-tight",

  // Text elements - text-base sets the editor's monospace font
  "text-base prose-p:text-text",
  "prose-headings:text-text",
  "prose-strong:text-text prose-strong:font-bold",
  "prose-em:italic",

  // Lists - generous spacing for readability
  "prose-ul:text-text prose-ul:mb-3 prose-ul:list-disc prose-ul:pl-6",
  "prose-ol:text-text prose-ol:mb-3 prose-ol:list-decimal prose-ol:pl-6",
  "prose-li:my-1.5 prose-li:text-text",

  // Code - mono font stays for code blocks
  "prose-pre:bg-bg prose-pre:border prose-pre:border-border prose-pre:mb-3 prose-pre:px-4 prose-pre:py-3 prose-pre:rounded-md",
  "prose-code:text-accent prose-code:font-mono ",

  // Links
  "prose-a:text-accent prose-a:no-underline hover:prose-a:text-orange-400 prose-a:cursor-pointer",

  // Blockquotes - clear visual separation
  "prose-blockquote:border-accent/30 prose-blockquote:bg-bg prose-blockquote:mb-3 prose-blockquote:text-comment",

  // Tables - minimal, clean borders
  "[&_table]:w-full",
  "[&_table]:border-collapse",

  // Horizontal rules - clear section dividers
  "prose-hr:border-border prose-hr:my-8",

  // Figures
  "prose-figure:my-8",
  "prose-figcaption:text-comment prose-figcaption:text-sm",

  // Description lists
  "prose-dt:text-text prose-dt:font-semibold prose-dt:mb-1",
  "prose-dd:text-comment prose-dd:ml-4 prose-dd:mb-3",

  // Images
  "prose-img:rounded-md prose-img:border prose-img:border-border",

  // Custom elements
  "prose-kbd:bg-bg prose-kbd:text-comment prose-kbd:px-1.5 prose-kbd:py-0.5 prose-kbd:border prose-kbd:border-border prose-kbd:rounded",
  "prose-mark:bg-accent/20",

  // Small text
  "prose-small:text-comment",
].join(" ");

// Scaled-down variant for panels/sidebars — same colour overrides, smaller base font.
export const proseClassesSm = proseClasses.replace("text-base", "text-sm");

// Rendered-markdown preview variant — same colour/spacing overrides, but swaps
// the monospace editor font for the proportional UI font so a "Preview" pane
// reads like a document instead of looking identical to the raw source.
export const previewProseClasses = proseClasses.replace("text-base", "text-preview");

interface EditorStore {
  unsaved: Record<string, string>;
  setUnsaved: (tabId: string, content: string) => void;
  clearUnsaved: (tabId: string) => void;
  scrollPositions: Record<string, number>;
  setScrollPosition: (tabId: string, position: number) => void;
  getScrollPosition: (tabId: string) => number;
  clearScrollPosition: (tabId: string) => void;
  reloadFunctions: Record<string, () => Promise<void>>;
  registerReload: (tabId: string, reloadFn: () => Promise<void>) => void;
  unregisterReload: (tabId: string) => void;
  forceReloadFunctions: Record<string, () => Promise<void>>;
  registerForceReload: (tabId: string, fn: () => Promise<void>) => void;
  unregisterForceReload: (tabId: string) => void;
  focusedTabIds: Set<string>;
  setEditorFocused: (tabId: string) => void;
  setEditorBlurred: (tabId: string) => void;
}

export const useEditorStore = create<EditorStore>((set, get) => ({
  unsaved: {},
  setUnsaved: (tabId, content) => set((state) => ({ unsaved: { ...state.unsaved, [tabId]: content } })),
  clearUnsaved: (tabId) =>
    set((state) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { [tabId]: _, ...rest } = state.unsaved;
      return { unsaved: rest };
    }),
  scrollPositions: {},
  setScrollPosition: (tabId, position) =>
    set((state) => ({ scrollPositions: { ...state.scrollPositions, [tabId]: position } })),
  getScrollPosition: (tabId) => get().scrollPositions[tabId] ?? 0,
  clearScrollPosition: (tabId) =>
    set((state) => {
      const { [tabId]: _, ...rest } = state.scrollPositions;
      return { scrollPositions: rest };
    }),
  reloadFunctions: {},
  registerReload: (tabId, reloadFn) =>
    set((state) => ({ reloadFunctions: { ...state.reloadFunctions, [tabId]: reloadFn } })),
  unregisterReload: (tabId) =>
    set((state) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { [tabId]: _, ...rest } = state.reloadFunctions;
      return { reloadFunctions: rest };
    }),
  forceReloadFunctions: {},
  registerForceReload: (tabId, fn) =>
    set((state) => ({ forceReloadFunctions: { ...state.forceReloadFunctions, [tabId]: fn } })),
  unregisterForceReload: (tabId) =>
    set((state) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { [tabId]: _, ...rest } = state.forceReloadFunctions;
      return { forceReloadFunctions: rest };
    }),
  focusedTabIds: new Set(),
  setEditorFocused: (tabId) =>
    set((state) => { const s = new Set(state.focusedTabIds); s.add(tabId); return { focusedTabIds: s }; }),
  setEditorBlurred: (tabId) =>
    set((state) => { const s = new Set(state.focusedTabIds); s.delete(tabId); return { focusedTabIds: s }; }),
}));

// Helper function to reload a specific tab
export const reloadVoidenEditor = async (tabId: string) => {
  const reloadFn = useEditorStore.getState().reloadFunctions[tabId];
  if (reloadFn) {
    await reloadFn();
  }
};

// ── Self-save suppression ─────────────────────────────────────────────────────
// When Voiden writes a .void file to disk, the OS file watcher fires apy:changed
// for that path. Without suppression, the handler reloads the editor even when
// the user has already typed new content since the save (the unsaved debounce
// may not have fired yet, so isDirty looks false). We track each self-write and
// consume one "ignore token" per apy:changed event to prevent the bounce-back.
const selfSavedPathCounts = new Map<string, number>();

export const registerSelfSave = (path: string): void => {
  const norm = path.replace(/\\/g, "/");
  selfSavedPathCounts.set(norm, (selfSavedPathCounts.get(norm) ?? 0) + 1);
  // Safety valve: auto-clear after 5s if the watcher event never arrives
  setTimeout(() => {
    const n = selfSavedPathCounts.get(norm) ?? 0;
    if (n <= 1) selfSavedPathCounts.delete(norm);
    else selfSavedPathCounts.set(norm, n - 1);
  }, 5000);
};

export const consumeSelfSave = (path: string): boolean => {
  const norm = path.replace(/\\/g, "/");
  const n = selfSavedPathCounts.get(norm) ?? 0;
  if (n <= 0) return false;
  if (n === 1) selfSavedPathCounts.delete(norm);
  else selfSavedPathCounts.set(norm, n - 1);
  return true;
};

const VoidenEditorInner = ({
  tabId,
  content,
  source,
  variablesFrom,
  panelId,
  hasSearch,
  isActive = true,
}: {
  tabId: string;
  content: string;
  source: string;
  /** For an unsaved tab: the file whose folder .env values its variables use. */
  variablesFrom?: string;
  panelId: string;
  hasSearch: boolean;
  isActive?: boolean;
}) => {

  const editorRef = useRef<HTMLDivElement | null>(null);
  const updateTimerRef = useRef<number | null>(null);
  const autoSaveTimerRef = useRef<number | null>(null);
  const searchNavScrollRef = useRef(false);
  const setUnsaved = useEditorStore((state) => state.setUnsaved);
  const clearUnsaved = useEditorStore((state) => state.clearUnsaved);
  const setScrollPosition = useEditorStore((state) => state.setScrollPosition);
  const getScrollPosition = useEditorStore((state) => state.getScrollPosition);
  const variablesFile = source || variablesFrom;
  const { finalExtensions, memoizedSchema } = useVoidenExtensionsAndSchema(variablesFile);
  const { data: envData } = useEnvironments();
  const activeEnvData = useFileEnvironment(variablesFile);
  const { data: voidVariableData } = useVoidVariableData();
  const activeEnvKey = envData?.activeEnv ?? "default";
  const extensionsKey = useMemo(() => finalExtensions.map((ext) => ext.name).join(","), [finalExtensions]);
  const { data: activeDocument } = useGetActiveDocument();
  const { openRightPanel } = usePanelStore();

  // Track previous extensionsKey to detect when plugins change
  const prevExtensionsKeyRef = useRef<string | null>(null);

  // When plugins change, clear unsaved state to force reload from file.
  // Using useEffect instead of useMemo to avoid calling Zustand setState during render.
  useEffect(() => {
    const prevKey = prevExtensionsKeyRef.current;
    prevExtensionsKeyRef.current = extensionsKey;
    if (prevKey !== null && prevKey !== extensionsKey) {
      clearUnsaved(tabId);
    }
  }, [extensionsKey, tabId, clearUnsaved]);

  const initialUnsaved = useEditorStore.getState().unsaved[tabId];

  // Files over this size are parsed & mounted asynchronously so the main thread
  // is never blocked long enough to crash/freeze the app.
  const LARGE_FILE_THRESHOLD = 20_000; // 20 KB of raw markdown
  const isLargeContent = !initialUnsaved && content.length > LARGE_FILE_THRESHOLD;
  const [isLoadingContent, setIsLoadingContent] = useState(isLargeContent);

  useEffect(() => {
    if (!isActive) return;
    // Always update the store with the new content, or an empty string if undefined.
    useContentStore.getState().updateContent(content || "");
  }, [content, isActive]);

  // Find & Replace state — shared fields live in the store so all editor types stay in sync
  const { showFind, findTerm, replaceTerm, matchCase, matchWholeWord, useRegex, openPanelTick } = useSearchStore(useShallow((s) => ({
    showFind: s.isOpen,
    findTerm: s.term,
    replaceTerm: s.replaceTerm,
    matchCase: s.matchCase,
    matchWholeWord: s.matchWholeWord,
    useRegex: s.useRegex,
    openPanelTick: s.openPanelTick,
  })));
  const setShowFind = useSearchStore((s) => s.setIsOpen);
  const setFindTerm = useSearchStore((s) => s.setTerm);
  const setReplaceTerm = useSearchStore((s) => s.setReplaceTerm);
  const setUseMultiline = useSearchStore((s) => s.setUseMultiline);
  const setShowReplaceSection = useSearchStore((s) => s.setShowReplace);
  const setUnifiedSearchActive = useSearchStore((s) => s.setUnifiedSearchActive);
  const [matchPositions, setMatchPositions] = useState<UnifiedMatch[]>([]);
  const [currentMatch, setCurrentMatch] = useState(-1);
  const storeTargetMatchIndex = useSearchStore((s) => s.targetMatchIndex);

  // Auto-enable multiline when a literal newline is pasted/entered.
  useEffect(() => {
    if (findTerm.includes("\n") || replaceTerm.includes("\n")) setUseMultiline(true);
  }, [findTerm, replaceTerm]);

  // Open the find panel in response to an external request (e.g. clicking a
  // file-system search result). Store already has the correct term/options.
  const handledOpenTickRef = useRef(useSearchStore.getState().openPanelTick);
  useEffect(() => {
    if (openPanelTick === handledOpenTickRef.current) return;
    handledOpenTickRef.current = openPanelTick;
    if (!isActive || !hasSearch) return;
    setShowFind(true);
    setUnifiedSearchActive(true);
  }, [openPanelTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Platform-aware shortcuts for find and replace
  const isMac = typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/.test(navigator.platform);
  useEffect(() => {
    if (!isActive) return;

    const handleShortcut = (e: KeyboardEvent) => {
      // Allow unified search shortcuts even in CodeMirror editors
      // (but skip for standalone code file editors outside VoidenEditor)
      const target = e.target as HTMLElement;
      if (target?.closest('.txt-editor')) {
        return;
      }

      // Cmd/Ctrl+F: Open find (without replace)
      if (matchesShortcut("Find", e) && hasSearch) {
        e.preventDefault();
        setShowReplaceSection(false);
        useSearchStore.getState().requestOpenSearchPanel();
        setUnifiedSearchActive(true);
        return;
      }

      // Cmd/Ctrl+H: Open find and replace
      if (matchesShortcut("FindAndReplace", e) && hasSearch) {
        e.preventDefault();
        setShowReplaceSection(true);
        useSearchStore.getState().requestOpenSearchPanel();
        setUnifiedSearchActive(true);
        return;
      }

      // Cmd/Ctrl+G: Find next (only when find panel is open)
      if (matchesShortcut("FindNext", e) && showFind) {
        e.preventDefault();
        if (matchPositions.length > 0) {
          const nextIndex = (currentMatch + 1) % matchPositions.length;
          navigateToMatch(nextIndex, false);
        }
        return;
      }

      // Shift+Cmd/Ctrl+G: Find previous (only when find panel is open)
      if (matchesShortcut("FindPrev", e) && showFind) {
        e.preventDefault();
        if (matchPositions.length > 0) {
          const prevIndex = (currentMatch - 1 + matchPositions.length) % matchPositions.length;
          navigateToMatch(prevIndex, false);
        }
        return;
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [isMac, hasSearch, showFind, matchPositions, currentMatch, findTerm, matchCase, matchWholeWord, useRegex, isActive]);

  // Cmd+Enter to execute request is now handled by SendRequestButton component via useHotkeys
  // Removed duplicate keyboard handler to prevent double request execution

  useEffect(() => {
    if (!isActive) return;

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && showFind) {
        setShowFind(false);
        setShowReplaceSection(false);
        setFindTerm(""); // Clear search term
        setReplaceTerm(""); // Clear replace term
        setUnifiedSearchActive(false);
        clearCmHighlights();
      }
    };
    window.addEventListener("keydown", handleEscape);
    return () => {
      window.removeEventListener("keydown", handleEscape);
    };
  }, [showFind, isActive]);

  // Handle Cmd+S to save file and prevent duplicate saves
  useEffect(() => {
    if (!isActive) return;

    const handleSave = (e: KeyboardEvent) => {
      // Don't trigger if focus is in a CodeMirror editor
      const target = e.target as HTMLElement;
      if (target?.closest('.cm-editor, .txt-editor')) {
        return;
      }

      const key = e.key.toLowerCase();
      const mod = isMac ? e.metaKey : e.ctrlKey;

      if (mod && key === "s") {
        // Prevent the event from reaching the Electron menu system
        e.preventDefault();
        e.stopPropagation();

        // Trigger the save directly
        const currentEditor = useVoidenEditorStore.getState().editor;
        if (currentEditor) {
          const content = JSON.stringify(currentEditor.getJSON());
          saveFileUtil(source, content, panelId, tabId, currentEditor.schema).catch(console.error);
        }
      }
    };
    window.addEventListener("keydown", handleSave, true); // Use capture phase
    return () => {
      window.removeEventListener("keydown", handleSave, true);
    };
  }, [isMac, isActive, source, panelId, tabId]);



  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function sanitizeDoc(node: any): any {
    if (!node || typeof node !== "object") return node;

    // Fix invalid paragraph content set as number
    if (
      node.type === "paragraph" &&
      typeof node.content === "number"
    ) {
      node.content = [
        {
          type: "text",
          text: String(node.content)
        }
      ];
    }

    // Remove invalid text nodes
    if (node.type === "text" && (!node.text || (typeof node.text === 'string' && node.text.trim() === ""))) {
      return null;
    }

    // Recursively sanitize child nodes
    if (Array.isArray(node.content)) {
      node.content = node.content
        .map(sanitizeDoc)
        .filter(Boolean);
    }

    return node;
  }

  // Only initialize the editor if we have valid initial content.
  // (editor is used below in useEffect, so we want it defined before)
  // Move validation logic into a pure function
  const validateAndParseContent = useCallback(
    (content: string, unsavedContent: string | undefined) => {
      // If there is no unsaved content and the provided content is empty, return empty doc
      // with a separator so new files start with a consistent section header
      if (!unsavedContent && content.trim() === "") {
        return {
          type: "doc",
          content: [
            { type: "request-separator", attrs: { colorIndex: 0, label: "New Request" } },
            { type: "paragraph" },
          ],
        };
      }

      // Large files are loaded asynchronously in handleEditorCreate.
      // Return a minimal placeholder so TipTap mounts immediately without blocking.
      if (!unsavedContent && content.length > LARGE_FILE_THRESHOLD) {
        return { type: "doc", content: [{ type: "paragraph" }] };
      }

      try {
        const parsed = unsavedContent ? JSON.parse(unsavedContent) : parseMarkdown(content, memoizedSchema);
        // Validate the parsed content
        try {
          const cleaned = sanitizeDoc(parsed); // 🧼 clean it

          // CRITICAL: Preserve unknown nodes before validation
          // This wraps data from disabled plugins so it's not lost
          const preserved = preserveUnknownNodesInJSON(cleaned, memoizedSchema);

          memoizedSchema.nodeFromJSON(preserved);
          return preserved;
        } catch (e) {
          // Instead of crashing, return a safe fallback document
          return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: content }] }] };
        }
      } catch (err) {
        // Instead of crashing, return a safe fallback document
        return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: content }] }] };
      }
    },
    [memoizedSchema],
  );

  const initialContent = useMemo(() => validateAndParseContent(content, initialUnsaved), [content, initialUnsaved, validateAndParseContent]);

  // Stores the JSON string of the document as it exists on disk, so we can
  // detect when edits restore the document back to its saved state.
  // Updated whenever the `content` prop changes (e.g. after save + query re-fetch).
  const savedContentJSONRef = useRef<string | null>(null);

  // Builds the saved-content snapshot in the same shape as a live document.
  // A live node carries every schema default (e.g. method's `visible: true`,
  // `importedFrom: ""`) and drops attrs the schema doesn't declare (the
  // pluginId/pluginVersion stamps written on save); raw parsed-from-disk JSON
  // has neither. Compared as-is, the two differ for any file with plugin
  // blocks, so the first update event after opening marked the tab unsaved.
  // Round-tripping through the schema applies exactly what setContent applies.
  const toSavedSnapshot = useCallback(
    (sanitizedDoc: unknown): string => {
      let doc = sanitizedDoc;
      try {
        doc = memoizedSchema.nodeFromJSON(sanitizedDoc).toJSON();
      } catch {
        // Content the schema rejects: keep the raw shape, as before.
      }
      return toComparableJSON(doc);
    },
    [memoizedSchema],
  );

  useEffect(() => {
    // Large files: skip the upfront parse here — handleEditorCreate populates
    // savedContentJSONRef after the deferred setContent completes.
    if (!initialUnsaved && content.length > LARGE_FILE_THRESHOLD) return;
    try {
      const parsed = parseMarkdown(content, memoizedSchema);
      const sanitized = sanitizeDoc(parsed);
      savedContentJSONRef.current = toSavedSnapshot(sanitized);
    } catch {
      savedContentJSONRef.current = null;
    }
  }, [content, memoizedSchema, toSavedSnapshot]);

  const handleEditorCreate = useCallback(
    ({ editor }: { editor: Editor }) => {
      try {
        if (isActive) {
          useVoidenEditorStore.getState().setEditor(editor);
          useVoidenEditorStore.getState().setFilePath(source);
        }

        editor.storage.panelId = panelId;
        editor.storage.tabId = tabId;
        editor.storage.source = source;
        editor.storage.instanceId = crypto.randomUUID();

        const unsaved = useEditorStore.getState().unsaved[tabId];
        const savedScrollTop = useEditorStore.getState().getScrollPosition(tabId);
        // Read before any load transaction can overwrite it.
        const savedCursor = getSavedCursor(source ?? tabId);

        const applyContent = (santizedContent: any) => {
          if (editor.isDestroyed) return;
          try {
            if (unsaved) {
              const parsedUnsaved = JSON.parse(unsaved);
              if (JSON.stringify(parsedUnsaved) !== JSON.stringify(santizedContent)) {
                console.log('[VoidenEditor] setContent — applyContent: restoring unsaved draft', { tabId, source });
                editor.commands.setContent(parsedUnsaved, { emitUpdate: false });
              }
            } else {
              console.log('[VoidenEditor] setContent — applyContent: loading saved content', { tabId, source });
              editor.commands.setContent(santizedContent, { emitUpdate: false });
            }
          } catch {
            const fallbackContent = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: content }] }] };
            console.log('[VoidenEditor] setContent — applyContent: fallback (parse error)', { tabId, source });
            editor.commands.setContent(fallbackContent, { emitUpdate: false });
          }

          try {
            savedContentJSONRef.current = toSavedSnapshot(santizedContent);
          } catch {  }

          // Rebuild env/variable/faker highlight decorations.
          if (!editor.isDestroyed) {
            editor.view.dispatch(
              editor.view.state.tr
                .setMeta("forceHighlightUpdate", true)
                .setMeta("forceVariableHighlightUpdate", true)
            );
          }

          setIsLoadingContent(false);

          // Freshly opened: resume where the user left this file, or start at its end.
          if (!unsaved && savedScrollTop === 0) {
            requestAnimationFrame(() => {
              if (!editor.isDestroyed) {
                try {
                  placeInitialCursor(editor, savedCursor);
                } catch {
                  // Silently ignore — cursor will be placed by autofocus
                }
              }
            });
          }
        };

        const doLoad = () => {
          try {
            const savedContent = parseMarkdown(content, memoizedSchema);
            const santizedContent = sanitizeDoc(savedContent);
            const preserved = preserveUnknownNodesInJSON(santizedContent, memoizedSchema);
            applyContent(preserved);
          } catch {
            const fallbackContent = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: content }] }] };
            console.log('[VoidenEditor] setContent — doLoad: fallback (parse error)', { tabId, source });
            if (!editor.isDestroyed) editor.commands.setContent(fallbackContent, { emitUpdate: false });
            setIsLoadingContent(false);
          }
        };

        // For large files: parse once (pure JS, no DOM), then insert nodes in small
        // batches per animation frame so the main thread never blocks long enough
        // to freeze tab switching or other UI events.
        const doLoadChunked = () => {
          try {
            const savedContent = parseMarkdown(content, memoizedSchema);
            const santizedContent = sanitizeDoc(savedContent);
            const allNodes: any[] = santizedContent?.content ?? [];
            const CHUNK_SIZE = 150;

            if (allNodes.length <= CHUNK_SIZE) {
              applyContent(santizedContent);
              return;
            }

            // Mount the first chunk immediately so content appears right away.
            if (!editor.isDestroyed) {
              console.log('[VoidenEditor] setContent — doLoadChunked: first chunk', { tabId, source, totalNodes: allNodes.length });
              editor.commands.setContent({ type: "doc", content: allNodes.slice(0, CHUNK_SIZE) }, { emitUpdate: false });
            }

            let offset = CHUNK_SIZE;

            const loadNextChunk = () => {
              if (editor.isDestroyed) return;
              const chunk = allNodes.slice(offset, offset + CHUNK_SIZE);
              try {
                const { state } = editor;
                const pmNodes = chunk.map((n: any) => state.schema.nodeFromJSON(n));
                const tr = state.tr.insert(state.doc.content.size, pmNodes);
                editor.view.dispatch(tr);
              } catch { /* skip malformed nodes in this chunk */ }
              offset += CHUNK_SIZE;
              if (offset < allNodes.length) {
                requestAnimationFrame(loadNextChunk);
              } else {
                // All chunks inserted — finalise exactly like applyContent does.
                try { savedContentJSONRef.current = toSavedSnapshot(santizedContent); } catch { /* ignore */ }
                // Rebuild highlight decorations now that the full document is in place.
                if (!editor.isDestroyed) {
                  editor.view.dispatch(
                    editor.view.state.tr
                      .setMeta("forceHighlightUpdate", true)
                      .setMeta("forceVariableHighlightUpdate", true)
                  );
                }
                setIsLoadingContent(false);
                if (!unsaved && savedScrollTop === 0) {
                  requestAnimationFrame(() => {
                    if (editor.isDestroyed) return;
                    try { placeInitialCursor(editor, savedCursor); } catch { /* ignore */ }
                  });
                }
              }
            };

            requestAnimationFrame(loadNextChunk);
          } catch {
            const fallbackContent = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: content }] }] };
            console.log('[VoidenEditor] setContent — doLoadChunked: fallback (parse error)', { tabId, source });
            if (!editor.isDestroyed) editor.commands.setContent(fallbackContent, { emitUpdate: false });
            setIsLoadingContent(false);
          }
        };

        if (!unsaved && content.length > LARGE_FILE_THRESHOLD) {
          // Yield one tick so the placeholder editor paints before any work starts.
          setTimeout(doLoadChunked, 0);
        } else {
          doLoad();
        }

      } catch (e) {
        setIsLoadingContent(false);
        const fallbackContent = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: content }] }] };
        console.log('[VoidenEditor] setContent — handleEditorCreate outer catch: fallback', { tabId, source, error: e });
        if (!editor.isDestroyed) editor.commands.setContent(fallbackContent, { emitUpdate: false });
      }
    },
    [source, panelId, tabId, content, memoizedSchema, isActive, toSavedSnapshot],
  );

  const handleEditorUpdate = useCallback(
    ({ editor }: { editor: Editor }) => {
      // Debounce the expensive serialization to avoid running on every keystroke
      if (updateTimerRef.current !== null) clearTimeout(updateTimerRef.current);
      updateTimerRef.current = window.setTimeout(() => {
        updateTimerRef.current = null;
        const updatedContent = editor.getJSON();
        const contentString = JSON.stringify(updatedContent);
        // Strip uid attrs (and other normalization — see stripUidAttrs) before
        // comparing, since a live ProseMirror doc and the raw parsed-from-disk
        // JSON differ structurally in ways that don't reflect a real change.
        const strippedString = toComparableJSON(updatedContent);

        if (savedContentJSONRef.current && strippedString === savedContentJSONRef.current) {
          clearUnsaved(tabId);
        } else {
          setUnsaved(tabId, contentString);
        }

        // Auto-save to AppData for unsaved files (source is null)
        if (!source) {
          if (autoSaveTimerRef.current !== null) clearTimeout(autoSaveTimerRef.current);
          autoSaveTimerRef.current = window.setTimeout(() => {
            autoSaveTimerRef.current = null;
            if (window.electron?.autosave?.save) {
              window.electron.autosave.save(tabId, contentString)
                .then(() => emitPluginEvent('file:saved', { filePath: tabId, tabId }))
                .catch(console.error);
            }
          }, 1000);
        }
      }, 300);
    },
    [setUnsaved, clearUnsaved, tabId, source],
  );

  const editor = useEditor(
    {
      autofocus: content.length === 0 ? 'end' : false,
      content: initialContent,
      editorProps: {
        attributes: {
          class: `${proseClasses} outline-none px-5`,
        },
      },
      onCreate: handleEditorCreate,
      onUpdate: handleEditorUpdate,
      onFocus: () => useEditorStore.getState().setEditorFocused(tabId),
      onBlur: () => useEditorStore.getState().setEditorBlurred(tabId),
      extensions: [...finalExtensions, FindHighlightExtension, SectionIndicatorExtension],
      immediatelyRender: true,
      shouldRerenderOnTransaction: false,
    },
    [extensionsKey],
  );

  useEffect(() => {
    if (!editor || !isActive) return;
    useVoidenEditorStore.getState().setEditor(editor);
    useVoidenEditorStore.getState().setFilePath(source);
  }, [editor, isActive, source]);

  // Remember where the cursor is, so reopening this file resumes there.
  useEffect(() => {
    if (!editor) return;
    const key = source ?? tabId;
    let timer: number | null = null;
    const onSelection = () => {
      if (timer !== null) clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        if (editor.isDestroyed || !editor.isFocused) return;
        const { from, to } = editor.state.selection;
        saveCursor(key, { from, to });
      }, 400);
    };
    editor.on("selectionUpdate", onSelection);
    return () => {
      if (timer !== null) clearTimeout(timer);
      editor.off("selectionUpdate", onSelection);
    };
  }, [editor, source, tabId]);

  // Restore focus when this tab becomes active again. Cached tabs stay mounted
  // (VoidenEditor.tsx never unmounts on tab switch) so the ProseMirror
  // selection itself is never lost — but switching away blurs the DOM
  // (handleClickOutside) and nothing re-focuses it on the way back, so the
  // caret stays invisible and typing/clicking lands wherever the user clicks
  // next instead of resuming at the old position. Re-focusing at the existing
  // selection (no position arg — this does not move it) fixes both.
  useEffect(() => {
    if (!editor || !isActive || editor.isDestroyed || editor.isFocused) return;
    // Defer a frame so the visibility:hidden -> visible flip (PanelContent)
    // has already been applied before we try to focus the DOM node.
    const raf = requestAnimationFrame(() => {
      if (!editor.isDestroyed && isActive && !editor.isFocused) {
        editor.commands.focus(undefined, { scrollIntoView: false });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [editor, isActive]);

  useEffect(() => {
    if (!editor) return;
    return () => {
      const currentEditor = useVoidenEditorStore.getState().editor;
      if (currentEditor && currentEditor.storage.instanceId === editor.storage.instanceId) {
        useVoidenEditorStore.getState().setEditor(null);
      }
    };
  }, [editor]);

  // Clean up debounce timers and focus state on unmount
  useEffect(() => {
    return () => {
      if (updateTimerRef.current !== null) clearTimeout(updateTimerRef.current);
      if (autoSaveTimerRef.current !== null) clearTimeout(autoSaveTimerRef.current);
      useEditorStore.getState().setEditorBlurred(tabId);
    };
  }, [tabId]);

  // Separate effect for environment changes - debounced to avoid conflicts during modal unmount
  const [debouncedActiveEnvKey, setDebouncedActiveEnvKey] = useState(activeEnvKey);
  useEffect(() => {
    const timeoutId = setTimeout(() => {
      setDebouncedActiveEnvKey(activeEnvKey);
    }, 100);
    return () => clearTimeout(timeoutId);
  }, [activeEnvKey]);

  // Keep highlight maps in sync with full resolved values so hover preview can display them.
  useEffect(() => {
    if (!editor || !isActive) return;
    updateEnvironmentData(activeEnvData ?? {});
    editor.view.dispatch(editor.state.tr.setMeta("forceHighlightUpdate", true));
  }, [editor, debouncedActiveEnvKey, activeEnvData, isActive]);

  // Register reload function for this tab
  useEffect(() => {
    if (!editor || !source) return;

    const applyDiskContent = async () => {
      const freshContent = await window.electron?.files.read(source);
      if (!freshContent) return;
      clearUnsaved(tabId);
      const parsed = parseMarkdown(freshContent, memoizedSchema);
      const sanitized = sanitizeDoc(parsed);
      const preserved = preserveUnknownNodesInJSON(sanitized, memoizedSchema);
      // Preserve cursor position across the content replacement so typing
      // position is not lost when a background file-change reload fires.
      const savedSelection = editor.state.selection;
      console.log('[VoidenEditor] setContent — applyDiskContent: reloading from disk (file-watcher or forceReload)', { tabId, source });
      editor.commands.setContent(preserved, { emitUpdate: false });
      try {
        const docSize = editor.state.doc.content.size;
        const clamp = (pos: number) => Math.min(Math.max(1, pos), docSize - 1);
        editor.commands.setTextSelection({
          from: clamp(savedSelection.from),
          to: clamp(savedSelection.to),
        });
      } catch {
        // ignore — if the saved position is no longer valid just leave cursor where setContent placed it
      }
      // Rebuild highlight decorations after setContent. A full document replace
      // collapses all mapped decoration positions, and if the content is identical
      // doc.eq() returns true in the view.update hook — so the debounced rebuild
      // is never scheduled. Dispatching the force metas here guarantees highlights
      // are always correct after any programmatic content replacement.
      if (!editor.isDestroyed) {
        editor.view.dispatch(
          editor.view.state.tr
            .setMeta("forceHighlightUpdate", true)
            .setMeta("forceVariableHighlightUpdate", true)
        );
      }
    };

    const reloadFromFile = async () => {
      try {
        // If dirty, skip — the apy:changed handler will show a toast instead.
        if (useEditorStore.getState().unsaved[tabId]) return;
        await applyDiskContent();
      } catch (error) {
        console.error(`[VoidenEditor] Error reloading from file:`, error);
      }
    };

    const forceReloadFromFile = async () => {
      try {
        await applyDiskContent();
      } catch (error) {
        console.error(`[VoidenEditor] Error force-reloading from file:`, error);
      }
    };

    useEditorStore.getState().registerReload(tabId, reloadFromFile);
    useEditorStore.getState().registerForceReload(tabId, forceReloadFromFile);

    return () => {
      useEditorStore.getState().unregisterReload(tabId);
      useEditorStore.getState().unregisterForceReload(tabId);
    };
  }, [editor, source, tabId, clearUnsaved, memoizedSchema]);

  // Fallback: if full value maps are unavailable, keep validity highlighting via keys-only lists.
  const { data: envKeys } = useEnvironmentKeys(variablesFile);
  const { data: voidVariableKeys } = useVoidVariables();

  const queryClient = useQueryClient();

  const linkedContentResolver = useCallback((node: ProseMirrorNode): LinkedChunk[] | null => {
    if (node.type.name === "linkedBlock") {
      const block = useBlockContentStore.getState().getBlock(node.attrs.blockUid);
      if (!block) return null;
      return [{ text: extractTextFromJson(block), blockUid: node.attrs.blockUid }];
    }
    if (node.type.name === "linkedFile") {
      const cached = queryClient.getQueryData<JSONContent[]>([
        "voiden-wrapper:linkedFileContent",
        node.attrs.originalFile,
        node.attrs.sectionUid ?? null,
      ]);
      if (!cached) return null;
      const chunks: LinkedChunk[] = [];
      const collectChunks = (n: unknown) => {
        if (!n || typeof n !== "object") return;
        const obj = n as Record<string, unknown>;
        if (obj.type === "linkedBlock" && obj.attrs) {
          const uid = (obj.attrs as Record<string, unknown>).blockUid as string | undefined;
          if (uid) {
            const block = useBlockContentStore.getState().getBlock(uid);
            if (block) chunks.push({ text: extractTextFromJson(block), blockUid: uid });
          }
          return;
        }
        const text = extractTextFromJson({ ...obj, content: undefined });
        if (text) chunks.push({ text });
        if (Array.isArray(obj.content)) {
          for (const child of obj.content) collectChunks(child);
        }
      };
      for (const block of cached) collectChunks(block);
      return chunks.length > 0 ? chunks : null;
    }
    return null;
  }, [queryClient]);

  useEffect(() => {
    if (!editor || !isActive) return;

    const hasEnvValues = !!activeEnvData && Object.keys(activeEnvData).length > 0;
    const hasProcessValues = !!voidVariableData && Object.keys(voidVariableData).length > 0;

    if (!hasEnvValues) {
      updateEnvironmentKeys(envKeys ?? []);
      editor.view.dispatch(editor.state.tr.setMeta("forceHighlightUpdate", true));
    }
    if (!hasProcessValues) {
      updateVariableKeys(voidVariableKeys ?? []);
      editor.view.dispatch(editor.state.tr.setMeta("forceVariableHighlightUpdate", true));
    }
  }, [editor, envKeys, voidVariableKeys, activeEnvData, voidVariableData, isActive]);

  // Keep process/runtime variable values in sync for hover preview.
  useEffect(() => {
    if (!editor || !isActive) return;
    updateVariableData(voidVariableData ?? {});
    editor.view.dispatch(editor.state.tr.setMeta("forceVariableHighlightUpdate", true));
  }, [editor, voidVariableData, isActive]);

  // Feed env and runtime keys into the inline ghost-text suggestion.
  useEffect(() => {
    updateInlineEnvKeys(envKeys ?? []);
  }, [envKeys]);

  useEffect(() => {
    updateInlineProcessKeys(voidVariableKeys ?? []);
  }, [voidVariableKeys]);

  // When this tab becomes active, refresh environment keys, file-link existence
  // checks, and block-link content so stale data from when the tab was hidden
  // is immediately corrected.
  useEffect(() => {
    if (!isActive) return;
    queryClient.invalidateQueries({ queryKey: ["environment-keys"] });
    queryClient.invalidateQueries({ queryKey: ["file-environment"] });
    queryClient.invalidateQueries({ queryKey: ["file:exists"] });
    queryClient.invalidateQueries({ queryKey: ["voiden-wrapper:blockContent"] });
  }, [isActive, queryClient]);

  // Restore scroll position and keep tracking per-tab scroll.
  // currentTarget tracks where the user last intentionally scrolled to. Only wheel/touch
  // events mark a scroll as user-initiated; editor-internal scrolls (ProseMirror
  // scrollIntoView, async transaction effects) are immediately snapped back to currentTarget
  // so they never corrupt the saved position.
  useLayoutEffect(() => {
    if (!editor || !isActive) return;

    const scrollContainer = document.getElementById("code-editor-container") as HTMLElement | null;
    if (!scrollContainer) return;

    let currentTarget = getScrollPosition(tabId);
    let isUserScrolling = false;
    let userScrollTimeout: number | null = null;
    let scrollSaveTimer: number | null = null;

    const setUserScrolling = () => {
      isUserScrolling = true;
      if (userScrollTimeout !== null) clearTimeout(userScrollTimeout);
      userScrollTimeout = window.setTimeout(() => {
        isUserScrolling = false;
        userScrollTimeout = null;
      }, 1000);
    };

    const applySavedScroll = (containerElement: HTMLElement) => {
      if (isUserScrolling) return;
      const maxScrollTop = Math.max(0, containerElement.scrollHeight - containerElement.clientHeight);
      containerElement.scrollTop = Math.min(currentTarget, maxScrollTop);
    };

    const handleScroll = () => {
      if (isUserScrolling || searchNavScrollRef.current) {
        searchNavScrollRef.current = false;
        currentTarget = scrollContainer.scrollTop;
        // Throttle Zustand writes to every 200ms
        if (scrollSaveTimer === null) {
          scrollSaveTimer = window.setTimeout(() => {
            scrollSaveTimer = null;
            setScrollPosition(tabId, currentTarget);
          }, 200);
        }
      } else {
        // Editor-internal scroll (ProseMirror, async effects) — snap back to user's target
        applySavedScroll(scrollContainer);
      }
    };

    const handleUserInteraction = () => { setUserScrolling(); };

    scrollContainer.addEventListener('scroll', handleScroll, { passive: true });
    scrollContainer.addEventListener('wheel', handleUserInteraction, { passive: true, capture: true });
    scrollContainer.addEventListener('touchmove', handleUserInteraction, { passive: true, capture: true });
    scrollContainer.addEventListener('keydown', handleUserInteraction, { capture: true });
    scrollContainer.addEventListener('mousedown', handleUserInteraction, { capture: true });

    // Apply synchronously before the first paint so there is no visible jump.
    // useLayoutEffect runs after DOM mutations (display: block) but before paint.
    scrollContainer.style.scrollBehavior = "auto";
    applySavedScroll(scrollContainer);

    // Minimal cleanup set before RAF fires (handles early tab-switch before RAF runs)
    editor.storage.scrollCleanup = () => {
      scrollContainer.removeEventListener('scroll', handleScroll);
      scrollContainer.removeEventListener('wheel', handleUserInteraction, { capture: true });
      scrollContainer.removeEventListener('touchmove', handleUserInteraction, { capture: true });
      scrollContainer.removeEventListener('keydown', handleUserInteraction, { capture: true });
      scrollContainer.removeEventListener('mousedown', handleUserInteraction, { capture: true });
      if (userScrollTimeout !== null) clearTimeout(userScrollTimeout);
      if (scrollSaveTimer !== null) clearTimeout(scrollSaveTimer);
      setScrollPosition(tabId, currentTarget);
    };

    let rafId: number;
    rafId = requestAnimationFrame(() => {
      rafId = requestAnimationFrame(() => {
        scrollContainer.style.scrollBehavior = "auto";
        applySavedScroll(scrollContainer);

        const timeoutIds: number[] = [];
        timeoutIds.push(window.setTimeout(() => applySavedScroll(scrollContainer), 0));
        timeoutIds.push(window.setTimeout(() => applySavedScroll(scrollContainer), 60));
        timeoutIds.push(window.setTimeout(() => applySavedScroll(scrollContainer), 140));

        editor.storage.scrollCleanup = () => {
          scrollContainer.removeEventListener('scroll', handleScroll);
          scrollContainer.removeEventListener('wheel', handleUserInteraction, { capture: true });
          scrollContainer.removeEventListener('touchmove', handleUserInteraction, { capture: true });
          scrollContainer.removeEventListener('keydown', handleUserInteraction, { capture: true });
          scrollContainer.removeEventListener('mousedown', handleUserInteraction, { capture: true });
          if (userScrollTimeout !== null) clearTimeout(userScrollTimeout);
          if (scrollSaveTimer !== null) clearTimeout(scrollSaveTimer);
          timeoutIds.forEach((id) => window.clearTimeout(id));
          setScrollPosition(tabId, currentTarget);
        };
      });
    });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (editor.storage.scrollCleanup) {
        editor.storage.scrollCleanup();
      }
    };
  }, [editor, tabId, setScrollPosition, getScrollPosition, isActive]);

  // Helper to dispatch CM highlights for the current unified matches
  const dispatchCmHighlights = (matches: UnifiedMatch[], activeMatchIndex: number) => {
    if (!editor) return;
    const cmGroups = getCmMatchesByNode(matches);

    // Dispatch highlights to each CM instance that has matches
    for (const [pmNodePos, group] of cmGroups) {
      const cmView = findCmViewAtPos(editor.view, pmNodePos);
      if (!cmView) continue;
      // Find which group entry (if any) is the active match
      const currentIdx = group.findIndex((g) => g.index === activeMatchIndex);
      cmView.dispatch({
        effects: unifiedSearchHighlight.of({
          ranges: group.map((g) => ({ from: g.cmFrom, to: g.cmTo })),
          currentIndex: currentIdx,
        }),
      });
    }

    // Clear highlights from CM instances that have no matches
    const allCmViews = findAllCmViews(editor.view);
    for (const cmView of allCmViews) {
      const cmDom = cmView.dom.closest(".cm-editor") as HTMLElement;
      // Check if this CM view is in our groups (by checking its parent PM node)
      let hasMatches = false;
      for (const [pmNodePos] of cmGroups) {
        const domNode = editor.view.nodeDOM(pmNodePos) as HTMLElement | null;
        if (domNode && domNode.contains(cmDom)) {
          hasMatches = true;
          break;
        }
      }
      if (!hasMatches) {
        cmView.dispatch({
          effects: unifiedSearchHighlight.of({ ranges: [], currentIndex: -1 }),
        });
      }
    }
  };

  // Helper to clear all CM and PM highlights
  const clearCmHighlights = () => {
    if (!editor) return;
    editor.view.dispatch(
      editor.state.tr.setMeta(findHighlightPluginKey, { term: "" })
    );
    const allCmViews = findAllCmViews(editor.view);
    for (const cmView of allCmViews) {
      cmView.dispatch({
        effects: unifiedSearchHighlight.of({ ranges: [], currentIndex: -1 }),
      });
    }
  };

  // Helper to recalculate matchPositions and reapply highlights
  const recalcFindMatches = () => {
    if (!editor) return;
    // If search term is empty, clear highlights and matches
    if (!findTerm) {
      setMatchPositions([]);
      setCurrentMatch(-1);
      const clearTr = editor.state.tr.setMeta(findHighlightPluginKey, {
        term: "",
        matchCase,
        matchWholeWord,
        useRegex,
        currentMatch: -1,
      });
      editor.view.dispatch(clearTr);
      clearCmHighlights();
      return;
    }

    // Build unified matches across PM text, CM code blocks, and linked nodes
    const matches = buildUnifiedMatches(editor.state.doc, findTerm, {
      matchCase,
      matchWholeWord,
      useRegex,
    }, linkedContentResolver);

    setMatchPositions(matches);
    setCurrentMatch(-1);

    // Dispatch PM highlight plugin meta
    const tr = editor.state.tr.setMeta(findHighlightPluginKey, {
      term: findTerm,
      matchCase,
      matchWholeWord,
      useRegex,
      currentMatch: -1,
    });
    editor.view.dispatch(tr);

    // Dispatch highlights to CM instances
    dispatchCmHighlights(matches, -1);
  };

  // Unified effect to recalc as needed
  useEffect(() => {
    if (!showFind) return;
    recalcFindMatches();
  }, [editor, findTerm, matchCase, matchWholeWord, useRegex, showFind]);

  // Reapply highlights on document edits while search is active (without resetting selection)
  // Debounced to avoid dispatching a new transaction on every keystroke
  useEffect(() => {
    if (!editor || !findTerm || !showFind) return;
    let searchDebounceTimer: number | null = null;
    const onUpdate = () => {
      if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer);
      searchDebounceTimer = window.setTimeout(() => {
        searchDebounceTimer = null;
        const tr = editor.state.tr.setMeta(findHighlightPluginKey, {
          term: findTerm,
          matchCase,
          matchWholeWord,
          useRegex,
          currentMatch,
        });
        editor.view.dispatch(tr);
      }, 200);
    };
    editor.on("update", onUpdate);
    return () => {
      editor.off("update", onUpdate);
      if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer);
    };
  }, [editor, findTerm, matchCase, matchWholeWord, useRegex, currentMatch, showFind]);

  // Navigate to a specific match (PM or CM).
  // scroll=true: physically scroll + select (explicit next/prev/replace).
  // scroll=false: update highlights and currentMatch only, no scroll.
  const navigateToMatch = (matchIndex: number, shouldFocus: boolean = true, scroll: boolean = true) => {
    if (!editor || matchIndex < 0 || matchIndex >= matchPositions.length) return;
    const match = matchPositions[matchIndex];
    const { source } = match;

    if (scroll) {
      const scrollContainerEl = document.getElementById("code-editor-container") as HTMLElement | null;

      const scrollMatchIntoView = (domNode: HTMLElement) => {
        if (!scrollContainerEl) {
          domNode.scrollIntoView({ block: "nearest", behavior: "smooth" });
          return;
        }
        const containerRect = scrollContainerEl.getBoundingClientRect();
        const nodeRect = domNode.getBoundingClientRect();
        const relTop = nodeRect.top - containerRect.top + scrollContainerEl.scrollTop;
        const target = relTop - scrollContainerEl.clientHeight / 2 + nodeRect.height / 2;
        searchNavScrollRef.current = true;
        scrollContainerEl.scrollTop = Math.max(0, target);
      };

      if (source.type === "prosemirror") {
        editor.commands.setTextSelection({ from: source.from, to: source.to });
        const domInfo = editor.view.domAtPos(source.from);
        const node = domInfo.node instanceof HTMLElement ? domInfo.node : domInfo.node.parentElement;
        if (node) scrollMatchIntoView(node);
        if (shouldFocus) editor.commands.focus();
      } else if (source.type === "codemirror") {
        const cmView = findCmViewAtPos(editor.view, source.pmNodePos);
        if (cmView) {
          const domNode = editor.view.nodeDOM(source.pmNodePos) as HTMLElement | null;
          if (domNode) scrollMatchIntoView(domNode);
          if (shouldFocus) cmView.focus();
          cmView.dispatch({
            selection: { anchor: source.cmFrom, head: source.cmTo },
            scrollIntoView: true,
          });
        }
      } else if (source.type === "linked") {
        const domNode = editor.view.nodeDOM(source.pmNodePos) as HTMLElement | null;
        if (domNode) {
          const scrollToHighlight = (el: HTMLElement) => {
            if (!scrollContainerEl) {
              el.scrollIntoView({ block: "nearest", behavior: "smooth" });
              return;
            }
            const containerRect = scrollContainerEl.getBoundingClientRect();
            const nodeRect = el.getBoundingClientRect();
            if (nodeRect.top >= containerRect.top && nodeRect.bottom <= containerRect.bottom) return;
            scrollMatchIntoView(el);
          };
          const observer = new MutationObserver(() => {
            const el = domNode.querySelector<HTMLElement>(".find-current-match");
            if (el) {
              observer.disconnect();
              scrollToHighlight(el);
            }
          });
          observer.observe(domNode, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
          setTimeout(() => {
            observer.disconnect();
            const el = domNode.querySelector<HTMLElement>(".find-current-match");
            scrollToHighlight(el ?? domNode);
          }, 200);
        }
      }
    }

    setCurrentMatch(matchIndex);
    if (source.type === "linked") {
      const blockUid = source.blockUid ?? null;
      const localIndex = matchPositions
        .slice(0, matchIndex)
        .filter((m) => {
          if (m.source.type !== "linked") return false;
          if (m.source.pmNodePos !== source.pmNodePos) return false;
          return (m.source.blockUid ?? null) === blockUid;
        })
        .length;
      useSearchStore.getState().setCurrentLinkedPmNodePos(source.pmNodePos);
      useSearchStore.getState().setCurrentLinkedBlockUid(blockUid);
      useSearchStore.getState().setCurrentLinkedLocalIndex(localIndex);
    } else {
      useSearchStore.getState().setCurrentLinkedPmNodePos(null);
      useSearchStore.getState().setCurrentLinkedBlockUid(null);
      useSearchStore.getState().setCurrentLinkedLocalIndex(0);
    }

    // Update PM highlight to show current match
    const pmMatches = getPmMatches(matchPositions);
    const pmCurrentIdx = source.type === "prosemirror"
      ? pmMatches.findIndex((m) => m.index === match.index)
      : -1;
    const meta = { term: findTerm, matchCase, matchWholeWord, useRegex, currentMatch: pmCurrentIdx };
    editor.view.dispatch(editor.state.tr.setMeta(findHighlightPluginKey, meta));

    // Update CM highlights to show current match
    dispatchCmHighlights(matchPositions, match.index);
  };

  // Sync highlight state when options change or matches rebuild — no scroll.
  useEffect(() => {
    if (showFind && editor && findTerm && matchPositions.length > 0 && currentMatch < 0) {
      navigateToMatch(0, false, false);
    }
  }, [editor, showFind, findTerm, matchPositions]);

  // Sync highlight state when opening the find toolbar — no scroll.
  useEffect(() => {
    if (!showFind || !editor || matchPositions.length === 0) return;
    navigateToMatch(0, false, false);
  }, [showFind, editor]);

  // When a global search result is clicked, jump to the exact match.
  // Defined last so it fires after the default match-0 effects and wins.
  // Fires on both storeTargetMatchIndex change (click) and matchPositions change
  // (matches computed after panel opens) to handle the race either way.
  useEffect(() => {
    if (!isActive || storeTargetMatchIndex === null || matchPositions.length === 0 || !editor) return;
    const idx = Math.min(storeTargetMatchIndex, matchPositions.length - 1);
    useSearchStore.getState().setTargetMatchIndex(null);
    navigateToMatch(idx, false, true);
  }, [storeTargetMatchIndex, matchPositions, isActive, editor]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleFindPrevious = () => {
    if (matchPositions.length === 0 || !editor) return;
    const prevIndex = (currentMatch - 1 + matchPositions.length) % matchPositions.length;
    navigateToMatch(prevIndex, false);
  };

  const handleFindNext = () => {
    if (matchPositions.length === 0 || !editor) return;
    const nextIndex = (currentMatch + 1) % matchPositions.length;
    navigateToMatch(nextIndex, false);
  };

  const handleReplace = () => {
    if (matchPositions.length === 0 || currentMatch < 0 || !editor) return;
    const replaceIndex = currentMatch;
    const match = matchPositions[replaceIndex];
    const { source } = match;

    if (source.type === "prosemirror") {
      // PM replacement — goes through PM undo stack
      editor.commands.insertContentAt({ from: source.from, to: source.to }, replaceTerm);
    } else if (source.type === "codemirror") {
      // CM replacement — all through PM transaction for undo support
      const node = editor.state.doc.nodeAt(source.pmNodePos);
      if (node && typeof node.attrs.body === "string") {
        const body = node.attrs.body;
        const newBody =
          body.slice(0, source.cmFrom) + replaceTerm + body.slice(source.cmTo);
        const tr = editor.state.tr.setNodeMarkup(source.pmNodePos, undefined, {
          ...node.attrs,
          body: newBody,
        });
        editor.view.dispatch(tr);
      }
    }
    // linked matches are read-only — skip replace

    // Recompute unified matches after replacement
    const newMatches = buildUnifiedMatches(editor.state.doc, findTerm, {
      matchCase,
      matchWholeWord,
      useRegex,
    }, linkedContentResolver);
    setMatchPositions(newMatches);

    // Navigate to next match
    if (newMatches.length > 0) {
      const nextIndex = replaceIndex >= newMatches.length ? 0 : replaceIndex;
      // Defer navigation so state has settled
      setTimeout(() => navigateToMatch(nextIndex), 0);
    } else {
      setCurrentMatch(-1);
      clearCmHighlights();
    }

    // Refresh PM highlights
    const nextCurrent = newMatches.length > 0 ? (replaceIndex >= newMatches.length ? 0 : replaceIndex) : -1;
    const tr2 = editor.state.tr.setMeta(findHighlightPluginKey, {
      term: findTerm,
      matchCase,
      matchWholeWord,
      useRegex,
      currentMatch: nextCurrent,
    });
    editor.view.dispatch(tr2);
  };

  const handleReplaceAll = () => {
    if (!editor || matchPositions.length === 0) return;

    // Build a single PM transaction for all replacements (single undo step)
    let tr = editor.state.tr;

    // Separate PM and CM matches
    const pmMatches = matchPositions
      .filter((m) => m.source.type === "prosemirror")
      .map((m) => m.source as { type: "prosemirror"; from: number; to: number });
    const cmMatchesByNode = getCmMatchesByNode(matchPositions);

    // Replace CM matches first (setNodeMarkup doesn't shift PM text positions)
    for (const [pmNodePos, group] of cmMatchesByNode) {
      const node = tr.doc.nodeAt(pmNodePos);
      if (!node || typeof node.attrs.body !== "string") continue;
      // Apply all replacements in reverse offset order within this body
      let body = node.attrs.body;
      const sorted = [...group].sort((a, b) => b.cmFrom - a.cmFrom);
      for (const { cmFrom, cmTo } of sorted) {
        body = body.slice(0, cmFrom) + replaceTerm + body.slice(cmTo);
      }
      tr = tr.setNodeMarkup(pmNodePos, undefined, { ...node.attrs, body });
    }

    // Replace PM matches in reverse order to preserve offsets
    const sortedPm = [...pmMatches].sort((a, b) => b.from - a.from);
    for (const { from, to } of sortedPm) {
      tr = tr.replaceWith(from, to, editor.schema.text(replaceTerm));
    }

    editor.view.dispatch(tr);

    // Recompute unified matches
    const newMatches = buildUnifiedMatches(editor.state.doc, findTerm, {
      matchCase,
      matchWholeWord,
      useRegex,
    }, linkedContentResolver);
    setMatchPositions(newMatches);
    setCurrentMatch(-1);

    // Refresh highlights
    const tr2 = editor.state.tr.setMeta(findHighlightPluginKey, {
      term: findTerm,
      matchCase,
      matchWholeWord,
      useRegex,
      currentMatch: -1,
    });
    editor.view.dispatch(tr2);
    dispatchCmHighlights(newMatches, -1);

    // If no matches remain, collapse selection
    if (newMatches.length === 0) {
      const pos = editor.state.selection.to;
      editor.commands.setTextSelection({ from: pos, to: pos });
      editor.commands.focus();
    }
  };

  // Register callbacks with the persistent panel when this tab is active.
  // Use refs so the stable callbacks always call the latest handlers.
  const handleFindNextRef = useRef(handleFindNext);
  const handleFindPreviousRef = useRef(handleFindPrevious);
  const handleReplaceRef = useRef(handleReplace);
  const handleReplaceAllRef = useRef(handleReplaceAll);
  const matchPositionsRef = useRef(matchPositions);
  const currentMatchRef = useRef(currentMatch);
  handleFindNextRef.current = handleFindNext;
  handleFindPreviousRef.current = handleFindPrevious;
  handleReplaceRef.current = handleReplace;
  handleReplaceAllRef.current = handleReplaceAll;
  matchPositionsRef.current = matchPositions;
  currentMatchRef.current = currentMatch;

  useEffect(() => {
    if (!isActive) return;
    const { registerSearchCallbacks, unregisterSearchCallbacks } = useSearchStore.getState();
    const callbacks: SearchCallbacks = {
      onFindNext: () => handleFindNextRef.current(),
      onFindPrevious: () => handleFindPreviousRef.current(),
      onReplace: () => handleReplaceRef.current(),
      onReplaceAll: () => handleReplaceAllRef.current(),
      onClose: () => {
        useSearchStore.getState().setIsOpen(false);
        useSearchStore.getState().setShowReplace(false);
        useSearchStore.getState().setUnifiedSearchActive(false);
        clearCmHighlights();
      },
      getStatus: () => {
        const positions = matchPositionsRef.current;
        const current = currentMatchRef.current;
        const term = useSearchStore.getState().term;
        if (!term || positions.length === 0) return term ? "No results" : "";
        if (current >= 0) return `${current + 1} of ${positions.length}`;
        return `${positions.length} result${positions.length > 1 ? "s" : ""}`;
      },
    };
    registerSearchCallbacks(callbacks);
    return () => { unregisterSearchCallbacks(); };
  }, [isActive]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep status fresh in the panel when match state changes.
  useEffect(() => {
    if (!isActive || !showFind) return;
    useSearchStore.getState().bumpStatusTick();
  }, [matchPositions, currentMatch, isActive, showFind]);

  const handleClick = useCallback(() => {
    if (!editor || !isActive) return;
    const { state } = editor;
    const lastChild = state.doc.lastChild;
    if (lastChild && lastChild.type.name !== "paragraph") {
      editor.chain().insertContentAt(state.doc.content.size, { type: "paragraph" }, { updateSelection: true }).focus("end").run();
    } else {
      editor.commands.focus("end");
    }
  }, [editor, isActive]);

  useEffect(() => {
    if (!editor || !isActive) return;

    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (!editorRef.current || editorRef.current.contains(target)) return;
      const el = target as Element;
      if (el.closest('input, textarea, select, [contenteditable]')) return;
      editor.commands.blur();
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [editor, isActive]);

  // Listen for "scroll to section" events from the response panel
  useEffect(() => {
    if (!editor || !isActive) return;

    const handleScrollToSection = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      console.log('[VoidenEditor] scroll-to-section event received:', detail);
      const { sectionIndex } = detail;
      if (typeof sectionIndex !== "number") return;

      // Always scroll to the TOP of the section:
      // Section 0 → doc start, Section N → the Nth separator node
      let targetPos = 0;

      if (sectionIndex === 0) {
        targetPos = 1;
      } else {
        let currentSection = 0;
        editor.state.doc.forEach((child, offset) => {
          if (child.type.name === "request-separator") {
            currentSection++;
            if (currentSection === sectionIndex) {
              // Position AT the separator (top of section)
              targetPos = offset + 1;
            }
          }
        });
      }

      if (targetPos > 0) {
        const pos = Math.min(targetPos, editor.state.doc.content.size);
        // Set cursor near the target and scroll into view — also gives focus to the editor
        const $pos = editor.state.doc.resolve(pos);
        const selection = TextSelection.near($pos);
        editor.view.dispatch(editor.state.tr.setSelection(selection).scrollIntoView());
        editor.view.focus();
        e.stopImmediatePropagation();
      }
    };

    window.addEventListener("voiden:scroll-to-section", handleScrollToSection);
    return () => window.removeEventListener("voiden:scroll-to-section", handleScrollToSection);
  }, [editor, isActive]);

  // Listen for "scroll to block position" events from the block overview panel
  useEffect(() => {
    if (!editor || !isActive) return;

    const handleScrollToBlockPos = (e: Event) => {
      const { pos } = (e as CustomEvent).detail;
      if (typeof pos !== "number") return;

      const docSize = editor.state.doc.content.size;
      const clampedPos = Math.min(Math.max(0, pos), docSize - 1);
      // Atom nodes (linkedBlock, and other leaf custom blocks) have no
      // "inside" — their whole nodeSize is 1, so the +1-to-land-inside-the-
      // content trick every other (non-atom) block relies on below instead
      // lands one position PAST the atom, on whatever follows it. That's
      // what made clicking a linkedBlock in the overview panel jump
      // somewhere unrelated (sometimes the very top of the document) instead
      // of to that block — domAtPos/getBoundingClientRect were being asked
      // about the wrong node the whole time, not actually failing.
      const nodeAtPos = editor.state.doc.nodeAt(clampedPos);
      const isAtom = !!nodeAtPos?.type.isAtom;
      const safePos = isAtom ? clampedPos : Math.min(Math.max(1, pos + 1), docSize - 1);
      try {
        // Move cursor/selection — a NodeSelection is the semantically correct
        // selection type for a contentless atom (TextSelection.near() would
        // just snap to before/after it, same wrong-target problem as above).
        const selection = isAtom
          ? NodeSelection.create(editor.state.doc, safePos)
          : TextSelection.near(editor.state.doc.resolve(safePos));
        editor.view.dispatch(editor.state.tr.setSelection(selection));
        editor.view.focus();

        // Scroll the real container to the DOM node at this position
        const scrollContainer = document.getElementById("code-editor-container");
        if (scrollContainer) {
          // nodeDOM(pos) returns the exact DOM element ProseMirror renders
          // for the node AT that position — the right lookup for an atom,
          // where domAtPos's "which side of this boundary" resolution logic
          // doesn't apply. Falls back to domAtPos for the non-atom case,
          // unchanged from before.
          const domNode = isAtom
            ? editor.view.nodeDOM(safePos)
            : (() => {
                const { node } = editor.view.domAtPos(safePos);
                return node instanceof Element ? node : node.parentElement;
              })();
          if (domNode instanceof Element) {
            const containerRect = scrollContainer.getBoundingClientRect();
            const nodeRect = domNode.getBoundingClientRect();
            const targetScrollTop = scrollContainer.scrollTop + nodeRect.top - containerRect.top - 80;
            searchNavScrollRef.current = true;
            scrollContainer.scrollTop = Math.max(0, targetScrollTop);
          }
        }
      } catch { /* ignore invalid positions */ }
    };

    window.addEventListener("voiden:scroll-to-block-pos", handleScrollToBlockPos);
    return () => window.removeEventListener("voiden:scroll-to-block-pos", handleScrollToBlockPos);
  }, [editor, isActive]);

  if (!editor) return null;

  return (
    <div ref={editorRef} className="h-full w-full flex flex-col relative">

      {isLoadingContent && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-editor pointer-events-none select-none">
          <svg className="animate-spin h-5 w-5 text-accent" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
          </svg>
          <span className="text-xs text-comment font-mono animate-pulse">Loading file…</span>
        </div>
      )}
      <div
        className="w-full px-2 bg-editor"
        style={{
          maxWidth: 'var(--prose-max-width, 860px)',
          marginLeft: 'var(--content-align-ml, auto)',
          marginRight: 'var(--content-align-mr, auto)',
        }}
      >
        {isActive && <VoidenDragMenu editor={editor} />}
        <EditorContent editor={editor} />
      </div>
      <div className="h-full w-full flex-1 min-h-64 bg-editor" onClick={handleClick} />
    </div>
  );
};

export const VoidenEditor = memo(VoidenEditorInner);
