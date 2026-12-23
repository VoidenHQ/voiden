import React, { forwardRef, startTransition, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { isSuggestionAcceptKey } from "@/core/editors/voiden/utils/suggestionKeys";
import type { MatchedFragment } from '@voiden/fuzzy-search';
import { highlightText } from "./MatchedFragment";
import { Editor, JSONContent, Node, NodeViewProps, Range, mergeAttributes } from "@tiptap/core";
import { EditorState, PluginKey } from "@tiptap/pm/state";
import Suggestion, { exitSuggestion } from "@tiptap/suggestion";
import tippy from "tippy.js";
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, ReactRenderer, useEditor } from "@tiptap/react";
import { ArrowRight, Plus, File, Folder, ChevronRight, Box, CheckSquare, Square } from "lucide-react";
import { cn } from "@/core/lib/utils";
import { getQueryClient } from "@/main";
import { useGetApyFiles } from "@/core/documents/hooks";
import { proseClasses, useVoidenExtensionsAndSchema } from "@/core/editors/voiden/VoidenEditor";
import { sanitizeDoc } from "@/core/editors/voiden/utils/sanitizeDoc";
import { FindHighlightExtension, findHighlightPluginKey } from "@/core/editors/voiden/search/findHighlight";
import { useSearchStore } from "@/core/stores/searchParamsStore";
import { useShallow } from "zustand/react/shallow";
import { LinkedFilePmNodePosContext } from "./linkedFileContext";
import { useBlockContentStore } from "@/core/stores/blockContentStore";
import * as Tooltip from "@radix-ui/react-tooltip";
import { useElectronEvent } from "@/core/providers";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getLinkableNodeTypes, getNodeDisplayName } from "@/plugins";
import { getBlocksForSection } from "@/core/editors/voiden/utils/expandLinkedBlocks";

/**
 * TYPES & INTERFACES
 */
export interface FileLinkItem {
  filePath: string;
  filename: string;
  isNew?: boolean;
  isExternal?: boolean;
  pmJSON?: JSONContent;
  pathFragments?: MatchedFragment[];
  filenameFragments?: MatchedFragment[];
}

export interface FileLinkListProps {
  items: FileLinkItem[];
  command: (item: FileLinkItem | { block: JSONContent; originalFile: string }) => void;
  query: string;
  range?: Range;
}

/**
 * PURE DATA TRANSFORMATION FUNCTIONS
 */

/**
 * Truncates a folder path intelligently for display.
 * Shows first segment + ... + last N segments to fit within maxLength.
 * Example: "projects/very/deeply/nested/folder/path" -> "projects/.../folder/path"
 */
function truncatePath(path: string, maxLength: number = 40): string {
  if (!path || path.length <= maxLength) return path;

  const segments = path.split("/");
  if (segments.length <= 2) return path; // Can't truncate meaningfully

  const first = segments[0];
  const ellipsis = "...";

  // Start with last segment and keep adding until we exceed maxLength
  const endSegments: string[] = [];
  let currentLength = first.length + ellipsis.length + 2; // +2 for slashes

  for (let i = segments.length - 1; i > 0; i--) {
    const segmentLength = segments[i].length + 1; // +1 for slash
    if (currentLength + segmentLength > maxLength && endSegments.length > 0) {
      break;
    }
    endSegments.unshift(segments[i]);
    currentLength += segmentLength;
  }

  // If we included all segments after first, no need for ellipsis
  if (endSegments.length === segments.length - 1) {
    return path;
  }

  return `${first}/${ellipsis}/${endSegments.join("/")}`;
}

export function extractVoidenBlocks(pmJSON: JSONContent): JSONContent[] {
  if (!pmJSON?.content || !Array.isArray(pmJSON.content)) return [];

  const linkableNodeTypes = getLinkableNodeTypes();

  const blocks = pmJSON.content.filter((node: JSONContent) => {
    // A linkedBlock is itself a pointer to an original source block — surface it
    // so importing "all blocks" can re-point at that original source (issue #265)
    // rather than silently dropping it.
    if (node.type === "linkedBlock") return !!node.attrs?.blockUid;
    if (!linkableNodeTypes.includes(node.type || '')) return false;
    // A block without a uid hasn't been through a live editor session yet
    // (e.g. a file never opened/saved since import support shipped for its
    // type), so there's nothing stable to link against — exclude it rather
    // than offering an option that silently no-ops on selection.
    return !!node.attrs?.uid;
  });

  return blocks;
}

/**
 * A section group containing a label and the blocks that belong to it.
 * Used to render grouped block lists in the @ import picker.
 */
export interface BlockSection {
  label: string;
  blocks: JSONContent[];
}

/**
 * Extracts section labels and indices from a .void file with request-separator nodes.
 * Used to present section-level import options in the @ picker for multi-section files.
 * Section 0 = content after the first separator (or the whole content if no separator).
 */
export function extractAllSections(pmJSON: JSONContent): Array<{ label: string; sectionUid: string; blocks: JSONContent[] }> {
  if (!pmJSON?.content || !Array.isArray(pmJSON.content)) return [];

  const linkableNodeTypes = getLinkableNodeTypes();
  const result: Array<{ label: string; sectionUid: string; blocks: JSONContent[] }> = [];
  let currentLabel = "Request";
  let currentUid: string | null = null;
  let currentBlocks: JSONContent[] = [];
  let isFirstNode = true;

  for (const node of pmJSON.content) {
    if (node.type === "request-separator") {
      if (!isFirstNode && currentUid) {
        result.push({ label: currentLabel, sectionUid: currentUid, blocks: currentBlocks });
      }
      currentBlocks = [];
      isFirstNode = false;
      currentLabel = node.attrs?.label || "Request";
      currentUid = node.attrs?.uid ?? null;
    } else {
      isFirstNode = false;
      if (node.type === "linkedBlock") {
        if (node.attrs?.blockUid) currentBlocks.push(node);
      } else if (node.type !== "linkedFile" && linkableNodeTypes.includes(node.type || '') && node.attrs?.uid) {
        currentBlocks.push(node);
      }
    }
  }

  if (currentUid) {
    result.push({ label: currentLabel, sectionUid: currentUid, blocks: currentBlocks });
  }

  return result;
}

/**
 * Groups blocks by request sections using request-separator nodes as dividers.
 * Returns an array of sections, each with a label and its child blocks.
 */
export function extractGroupedBlocks(pmJSON: JSONContent): BlockSection[] {
  if (!pmJSON?.content || !Array.isArray(pmJSON.content)) return [];

  const linkableNodeTypes = getLinkableNodeTypes();
  const sections: BlockSection[] = [];
  let currentLabel = "Request 1";
  let currentBlocks: JSONContent[] = [];
  let sectionCount = 1;

  for (const node of pmJSON.content) {
    if (node.type === "request-separator") {
      // Finish current section if it has blocks
      if (currentBlocks.length > 0) {
        sections.push({ label: currentLabel, blocks: currentBlocks });
      }
      sectionCount++;
      currentLabel = node.attrs?.label || `Request ${sectionCount}`;
      currentBlocks = [];
      continue;
    }

    if (node.type === "linkedBlock") {
      if (node.attrs?.blockUid) currentBlocks.push(node);
      continue;
    }
    if (!linkableNodeTypes.includes(node.type || '')) continue;
    if (!node.attrs?.uid) continue;

    currentBlocks.push(node);
  }

  // Push the last section
  if (currentBlocks.length > 0) {
    sections.push({ label: currentLabel, blocks: currentBlocks });
  }

  return sections;
}

/**
 * Stable identity for a block in the @ picker's multi-select set. Regular
 * blocks key off attrs.uid; a linkedBlock (itself a pointer, see issue #265)
 * has no uid of its own so it keys off the blockUid it points to instead.
 */
function getBlockKey(block: JSONContent | undefined | null): string | undefined {
  return block?.attrs?.uid ?? block?.attrs?.blockUid;
}

/**
 * Builds the attrs for a linkedBlock node being inserted from the @ picker.
 *
 * If the selected block is itself a linkedBlock (i.e. it was already linked
 * in from a third file), preserve its existing blockUid/originalFile so the
 * new node points straight at the ultimate original source rather than at
 * the intermediate file it was found in — see issue #265.
 */
function buildLinkedBlockAttrs(
  block: JSONContent,
  originalFile: string | undefined,
  activeProject: string | undefined,
): { blockUid: string; originalFile: string | undefined; type: string } | null {
  if (block.type === "linkedBlock") {
    const blockUid = block.attrs?.blockUid;
    if (!blockUid) return null;
    return { blockUid, originalFile: block.attrs?.originalFile, type: block.attrs?.type || "" };
  }

  const blockUid = block.attrs?.uid;
  if (!blockUid) return null;

  let relativeFilePath = originalFile;
  const normalizedOriginal = originalFile?.replace(/\\/g, "/");
  const normalizedProject = activeProject?.replace(/\\/g, "/");
  if (normalizedProject && normalizedOriginal?.startsWith(normalizedProject)) {
    relativeFilePath = normalizedOriginal.replace(normalizedProject, "");
  }
  useBlockContentStore.getState().setBlock(blockUid, block);
  return { blockUid, originalFile: relativeFilePath, type: block.type?.name || "" };
}

/**
 * Resolves the target of a "whole file" or "whole section" import from the @ picker.
 *
 * If the targeted content is nothing but a single linkedFile passthrough, point the
 * new linkedFile directly at that linkedFile's original source instead of nesting
 * through the intermediate file — same "direct connection" principle as
 * buildLinkedBlockAttrs above (see issue #265). Mixed content (its own blocks plus
 * maybe a nested linkedFile) has no single equivalent source, so it keeps pointing
 * at the intermediate file; recursive linkedFile resolution handles that at render time.
 */
function resolveLinkedFileImportTarget(
  pmJSON: JSONContent | undefined,
  filePath: string,
  sectionUid?: string,
): { filePath: string; sectionUid?: string } {
  if (!pmJSON?.content || !Array.isArray(pmJSON.content)) return { filePath, sectionUid };

  const blocks = sectionUid
    ? getBlocksForSection(pmJSON.content, sectionUid)
    : pmJSON.content[0]?.type === "request-separator"
      ? pmJSON.content.slice(1)
      : pmJSON.content;

  if (blocks.length === 1 && blocks[0].type === "linkedFile") {
    const inner = blocks[0];
    return {
      filePath: inner.attrs?.originalFile || filePath,
      sectionUid: inner.attrs?.sectionUid ?? undefined,
    };
  }

  return { filePath, sectionUid };
}

const getActiveProject = () => {
  const queryClient = getQueryClient();
  const projects = queryClient.getQueryData<{
    projects: { path: string; name: string }[];
    activeProject: string;
  }>(["projects"]);
  return projects?.activeProject;
};
// Recursively extract file links from a file tree.
export function getFileLinks(node: JSONContent, activeProject: string): FileLinkItem[] {
  let fileLinks: FileLinkItem[] = [];
  if (node.type === "file") {
    // Normalize path separators to forward slashes for consistent handling across platforms
    const normalizedPath = node.path.replace(/\\/g, "/");
    const normalizedActiveProject = activeProject.replace(/\\/g, "/");
    const relativePath = normalizedPath.replace(normalizedActiveProject, "");
    const filename = normalizedPath.split("/").pop();
    if (filename) fileLinks.push({ filePath: relativePath, filename });
  } else if (node.type === "folder" && Array.isArray(node.children)) {
    node.children.forEach((child: JSONContent) => {
      fileLinks = fileLinks.concat(getFileLinks(child, activeProject));
    });
  }
  return fileLinks;
}

/**
 * SIDE-EFFECT / DOMAIN FUNCTIONS
 */

// Opens a file using the Electron IPC mechanism.
export async function openFile(filePath: string, filename: string) {
  const queryClient = getQueryClient();
  try {
    await window.electron?.ipc.invoke("fileLink:open", filePath, filename);
  } catch (err) {

  } finally {
    queryClient.invalidateQueries({ queryKey: ["panel:tabs", "main"] });
    queryClient.invalidateQueries({ queryKey: ["tab:content", "main", filename] });
  }
}

// Compute an absolute path from the file node and active project.
export async function computeAbsolutePath(nodeAttrs: FileLinkItem) {
  const { filePath, isExternal } = nodeAttrs;
  let absolutePath = filePath;
  if (!isExternal) {
    const queryClient = getQueryClient();
    const projects = queryClient.getQueryData<{
      projects: { path: string; name: string }[];
      activeProject: string;
    }>(["projects"]);
    const activeProject = projects?.activeProject;
    if (!activeProject) {

      return;
    }
    absolutePath = (await window.electron?.utils.pathJoin(activeProject, filePath)) ?? "";
  }
  return absolutePath;
}

/**
 * UI COMPONENTS
 */

// Read-only preview of a block. Uses `inert` to prevent any element inside
// (CodeMirror, contentEditable, etc.) from ever receiving focus.
export function BlockPreviewEditor({ block, pmNodePos: ownPmNodePos, blockUid }: { block: JSONContent; pmNodePos?: number; blockUid?: string }) {
  const { finalExtensions } = useVoidenExtensionsAndSchema();
  const { term, matchCase, matchWholeWord, useRegex, currentLinkedPmNodePos, currentLinkedBlockUid, currentLinkedLocalIndex } = useSearchStore(useShallow((s) => ({
    term: s.term,
    matchCase: s.matchCase,
    matchWholeWord: s.matchWholeWord,
    useRegex: s.useRegex,
    currentLinkedPmNodePos: s.currentLinkedPmNodePos,
    currentLinkedBlockUid: s.currentLinkedBlockUid,
    currentLinkedLocalIndex: s.currentLinkedLocalIndex,
  })));
  const parentFilePmNodePos = useContext(LinkedFilePmNodePosContext);
  const effectivePmNodePos = parentFilePmNodePos ?? ownPmNodePos;
  const isCurrent = effectivePmNodePos !== undefined && currentLinkedPmNodePos === effectivePmNodePos
    && (blockUid !== undefined ? currentLinkedBlockUid === blockUid : currentLinkedBlockUid === null);

  const previewExtensions = useMemo(
    () => [...finalExtensions.filter(ext => ext?.name !== 'seamlessNavigation'), FindHighlightExtension],
    [finalExtensions]
  );
  // Keyed by extension name, not the array reference — finalExtensions gets a
  // new array on every voidVariableData/envData change (e.g. after any request
  // runs, since running invalidates those query caches), which would otherwise
  // tear down and recreate this whole read-only editor on every single run —
  // visible as the entire imported block flickering. Mirrors the same fix on
  // the main editor (see extensionsKey in VoidenEditor.tsx).
  const previewExtensionsKey = useMemo(() => previewExtensions.map((ext) => ext.name).join(","), [previewExtensions]);

  const editor = useEditor(
    {
      content: block ? sanitizeDoc({ type: "doc", content: [block] }) : "",
      extensions: previewExtensions,
      editorProps: { attributes: { class: proseClasses } },
      editable: false,
    },
    [block, previewExtensionsKey],
  );

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(
      editor.state.tr.setMeta(findHighlightPluginKey, {
        term,
        matchCase,
        matchWholeWord,
        useRegex,
        currentMatch: isCurrent ? currentLinkedLocalIndex : -1,
      }),
    );
  }, [editor, term, matchCase, matchWholeWord, useRegex, isCurrent, currentLinkedLocalIndex]);

  useEffect(() => {
    return () => {
      editor?.destroy();
    };
  }, [editor]);

  return (
    <div className="block-preview w-full pointer-events-none select-none" inert="">
      <EditorContent editor={editor} />
    </div>
  );
}

const FileLinkTippyContent = forwardRef((props: FileLinkListProps & { editor?: Editor }, ref) => {
  const { command, editor: parentEditor, range } = props;
  const [selectedFile, setSelectedFile] = useState<FileLinkItem | null>(null);
  const { data: voidenFiles } = useGetApyFiles();
  const [listSelectedIndex, setListSelectedIndex] = useState(0);
  const [isBlockMode, setIsBlockMode] = useState(false);
  const [multiSelectedItems, setMultiSelectedItems] = useState<(FileLinkItem | JSONContent)[]>([]);

  // Block-mode ("→ or Space see blocks") lets a Markdown/.void file resolve to a
  // linkedBlock/linkedFile — those are block-level nodes buildBodyParams (the REST
  // multipart-table reader) never scans for, so picking a block here inside a
  // multipart-table file cell silently drops the row from the outgoing request
  // instead of attaching the file. A plain file (e.g. .csv) has no parseable
  // blocks so it can never take this path — only Markdown/.void ever hit it.
  // Disable block mode entirely inside any table cell so an "attach file" @-mention
  // there always resolves to a plain fileLink, never a block/section import.
  const isInsideTableCell = useMemo(() => {
    if (!parentEditor || !range) return false;
    try {
      const $pos = parentEditor.state.doc.resolve(range.from);
      for (let depth = $pos.depth; depth > 0; depth--) {
        if ($pos.node(depth).type.name === "tableCell") return true;
      }
    } catch {
      return false;
    }
    return false;
  }, [parentEditor, range]);

  // Accumulated file corpus — grows as server returns results for each query.
  // Never shrinks so previously found files remain filterable client-side.
  const queryClient = useQueryClient();
  const activeDir = queryClient.getQueryData<{ activeDirectory: string }>(["app:state"])?.activeDirectory;
  const activeProject = (queryClient.getQueryData<{ activeProject: string }>(["projects"]) as any)?.activeProject || "";

  const [scoredLinks, setScoredLinks] = useState<FileLinkItem[]>([]);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);

  // Server fetch — keyed on debounced query; scoring runs once per response
  // using the query the IPC was issued for, producing the ranked list directly.
  const [debouncedQuery, setDebouncedQuery] = useState(props.query);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(props.query), 150);
    return () => clearTimeout(t);
  }, [props.query]);

  // Session id per picker instance — main-process cache reloads on change.
  // Close the session on unmount so the server can release its cached paths.
  const sessionIdRef = useRef<string>(crypto.randomUUID());
  useEffect(() => {
    const sessionId = sessionIdRef.current;
    return () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window.electron?.files as any)?.flatListCloseSession?.(sessionId);
    };
  }, []);

  useEffect(() => {
    if (!activeDir) return;
    let cancelled = false;
    setIsLoadingFiles(true);
    const currentSource = parentEditor?.storage?.source as string | undefined;
    const currentRelPath = currentSource
      ? (currentSource.startsWith(activeProject) ? currentSource.slice(activeProject.length).replace(/^[/\\]/, "") : currentSource)
      : undefined;
    const slashIdx = currentRelPath ? currentRelPath.lastIndexOf("/") : -1;
    const currentDir = slashIdx > 0 ? currentRelPath!.slice(0, slashIdx) : undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window.electron?.files as any)
        ?.flatList?.(activeDir, sessionIdRef.current, debouncedQuery || undefined, currentDir)
        .then((list: {
          name: string;
          path: string;
          pathFragments?: MatchedFragment[];
          filenameFragments?: MatchedFragment[];
        }[]) => {
        if (cancelled || !list) return;
          setIsLoadingFiles(false);
          // Server returns already-scored-and-sorted results with fragments attached.
          const ranked: FileLinkItem[] = list.map((f) => {
            const rel = f.path.startsWith(activeProject)
                ? f.path.slice(activeProject.length).replace(/^[/\\]/, "")
                : f.path;
            return {
              filePath: rel,
              filename: f.name,
              pathFragments: f.pathFragments,
              filenameFragments: f.filenameFragments,
            };
          });
          startTransition(() => setScoredLinks(ranked));
        });
    return () => {
      cancelled = true;
    };
  }, [activeDir, debouncedQuery, activeProject]);

  // Strip the current file from suggestions — cheap filter, no rescoring.
  const allFileLinks = useMemo((): FileLinkItem[] => {
    const currentSource = parentEditor?.storage?.source as string | undefined;
    const currentRelPath = currentSource
      ? (currentSource.startsWith(activeProject)
          ? currentSource.slice(activeProject.length).replace(/^[/\\]/, "")
          : currentSource)
      : null;
    return currentRelPath ? scoredLinks.filter((f) => f.filePath !== currentRelPath) : scoredLinks;
  }, [scoredLinks, parentEditor, activeProject]);
  
  // Use refs map to track all items
  const itemRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const scrollContainer = useRef<HTMLDivElement>(null);
  const blockScrollContainer = useRef<HTMLDivElement>(null);

  // Reset list selection, multi-selection, and mode when query changes
  useEffect(() => {
    setListSelectedIndex(0);
    setMultiSelectedItems([]);
    setIsBlockMode(false);
    setSelectedFile(null);
  }, [props.query]);

  // Grouped sections for block mode rendering
  const groupedSections = useMemo(() => {
    if (!isBlockMode || !selectedFile?.pmJSON) return [];
    try {
      return extractGroupedBlocks(selectedFile.pmJSON);
    } catch {
      return [];
    }
  }, [isBlockMode, selectedFile]);

  // Flat list of selectable items for keyboard navigation
  // Each entry is a "whole file" import option, a linked-section option, a section header, or a block
  type FlatBlockItem = { kind: "file"; flatIndex: number }
                     | { kind: "linked-section"; sectionUid: string; label: string; flatIndex: number }
                     | { kind: "section"; section: BlockSection; flatIndex: number }
                     | { kind: "block"; block: JSONContent; sectionLabel: string; flatIndex: number };

  const flatBlockItems = useMemo((): FlatBlockItem[] => {
    const items: FlatBlockItem[] = [];
    const hasSeparators = selectedFile?.pmJSON?.content?.some(
      (n: any) => n.type === "request-separator"
    ) ?? false;

    if (hasSeparators) {
      // Multi-section file: show each section as an importable header + its individual blocks.
      // Whole-section import is safe even when the section embeds a linkedFile — nested
      // linkedFile resolution is now recursive (see expandLinkedBlocks.ts), so the
      // reference resolves fully instead of staying unexpanded (issue #265).
      const allSections = extractAllSections(selectedFile!.pmJSON!);
      for (const sec of allSections) {
        items.push({ kind: "linked-section", sectionUid: sec.sectionUid, label: sec.label, flatIndex: items.length });
        for (const block of sec.blocks) {
          items.push({ kind: "block", block, sectionLabel: sec.label, flatIndex: items.length });
        }
      }
    } else {
      // No separators: offer whole-file import. Safe even if the file embeds a
      // linkedFile, since nested linkedFile resolution is now recursive (issue #265).
      items.push({ kind: "file", flatIndex: 0 });
      const singleSection = groupedSections.length === 1;
      for (const section of groupedSections) {
        const displaySection = singleSection ? { ...section, label: "Request" } : section;
        items.push({ kind: "section", section: displaySection, flatIndex: items.length });
        for (const block of section.blocks) {
          items.push({ kind: "block", block, sectionLabel: displaySection.label, flatIndex: items.length });
        }
      }
    }
    return items;
  }, [groupedSections, selectedFile]);

  const currentItems = useMemo(() => {
    if (isBlockMode) {
      if (!selectedFile?.pmJSON) return [];
      try {
        return extractVoidenBlocks(selectedFile.pmJSON);
      } catch {
        return [];
      }
    } else {
      return allFileLinks;
    }
  }, [isBlockMode, allFileLinks, selectedFile]);

  const filteredItems = useMemo(() => {
    // allFileLinks is already client-filtered; block mode shows all blocks as-is.
    return currentItems;
  }, [currentItems]);

  const selectedBlock = useMemo(() => {
    if (isBlockMode && selectedFile && filteredItems.length > 0) {
      const item = filteredItems[listSelectedIndex] as JSONContent;
      return item;
    }
    return null;
  }, [isBlockMode, selectedFile, filteredItems, listSelectedIndex]);

  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }: { event: KeyboardEvent }) => {
      // Arrow Up/Down navigation — use flatBlockItems length in block mode
      const navLength = isBlockMode ? flatBlockItems.length : filteredItems.length;
      if (event.key === "ArrowUp") {
        if (navLength <= 0) return false;
        setListSelectedIndex((prev) => (prev - 1 + navLength) % navLength);
        return true;
      }
      if (event.key === "ArrowDown") {
        if (navLength <= 0) return false;
        setListSelectedIndex((prev) => (prev + 1) % navLength);
        return true;
      }

      // Arrow Left: Go back to file mode (if currently in block mode suggestions)
      if (event.key === "ArrowLeft") {
        if (!isBlockMode) return false;
        setIsBlockMode(false);
        setSelectedFile(null);
        setListSelectedIndex(0);
        return true;
      }

      // Arrow Right or Space: Expand to block mode (if in file mode)
      if ((event.key === "ArrowRight" || event.key === " ") && !isBlockMode && !isInsideTableCell) {
        const currentItem = filteredItems[listSelectedIndex] as FileLinkItem;
        if (!currentItem || currentItem.isNew || !voidenFiles) {
          return false; // allow editor to handle the arrow key normally
        }

        // Find the file with pmJSON data
        // Try matching by filename since paths might be in different formats (relative vs absolute)
        const fileWithData = voidenFiles.find((f: any) => {
          const normalizedItemPath = currentItem.filePath.replace(/\\/g, "/");
          const normalizedFilePath = f.filePath?.replace(/\\/g, "/") || "";

          return (
            f.filename === currentItem.filename ||
            normalizedFilePath === normalizedItemPath ||
            normalizedFilePath.endsWith(normalizedItemPath)
          );
        });

        if (fileWithData) {
          setSelectedFile(fileWithData);
          setIsBlockMode(true);
          setListSelectedIndex(0);
          return true; // consume event since we're transitioning to block mode
        }

        return false; // file not found with blocks, let editor handle arrow key
      }

      // Shift+Enter: Multi-selection
      if (event.key === "Enter" && event.shiftKey && !event.repeat) {
        if (isBlockMode) {
          const flatItem = flatBlockItems[listSelectedIndex];
          if (!flatItem) return true;

          // For section headers, toggle all blocks in the section
          if (flatItem.kind === "section") {
            const sectionBlocks = flatItem.section.blocks;
            const allSelected = sectionBlocks.every((block) =>
              multiSelectedItems.some((sel) => getBlockKey(sel as JSONContent) === getBlockKey(block))
            );
            if (allSelected) {
              const sectionUids = new Set(sectionBlocks.map((b) => getBlockKey(b)));
              setMultiSelectedItems((prev) =>
                prev.filter((item) => !sectionUids.has(getBlockKey(item as JSONContent)))
              );
            } else {
              setMultiSelectedItems((prev) => {
                const existingUids = new Set(prev.map((item) => getBlockKey(item as JSONContent)));
                const newBlocks = sectionBlocks.filter((b) => !existingUids.has(getBlockKey(b)));
                return [...prev, ...newBlocks];
              });
            }
            return true;
          }

          // For individual blocks
          const blockItem = flatItem.block;
          const isSelected = multiSelectedItems.some((item) => {
            return getBlockKey(item as JSONContent) === getBlockKey(blockItem);
          });

          if (isSelected) {
            setMultiSelectedItems((prev) =>
              prev.filter((item) => {
                return getBlockKey(item as JSONContent) !== getBlockKey(blockItem);
              }),
            );
          } else {
            setMultiSelectedItems((prev) => [...prev, blockItem]);
          }
        } else {
          const fileItem = filteredItems[listSelectedIndex] as FileLinkItem | undefined;
          // Nothing highlighted, or the "create new file" row: nothing to toggle.
          if (!fileItem || fileItem.isNew) return true;
          const isSelected = multiSelectedItems.some((item) => {
            const linkItem = item as FileLinkItem;
            return linkItem.filePath === fileItem.filePath;
          });

          if (isSelected) {
            setMultiSelectedItems((prev) =>
              prev.filter((item) => {
                const linkItem = item as FileLinkItem;
                return linkItem.filePath !== fileItem.filePath;
              }),
            );
          } else {
            setMultiSelectedItems((prev) => [...prev, fileItem]);
          }
        }
        return true;
      }

      // Enter or Tab: Insert selected item(s)
      if (isSuggestionAcceptKey(event)) {
        if (multiSelectedItems.length > 0) {
          if (isBlockMode && selectedFile) {
            const blocksToInsert = multiSelectedItems.map((item) => ({
              block: item as JSONContent,
              originalFile: selectedFile.filePath
            }));
            command(blocksToInsert as any);
          } else {
            command(multiSelectedItems as any);
          }
          setMultiSelectedItems([]);
        } else if (isBlockMode && selectedFile) {
          // Check if we're selecting the whole-file import, a section header, or a block
          const flatItem = flatBlockItems[listSelectedIndex];
          if (flatItem?.kind === "file") {
            const target = resolveLinkedFileImportTarget(selectedFile.pmJSON, selectedFile.filePath);
            command({ importFile: target.filePath } as any);
          } else if (flatItem?.kind === "linked-section") {
            const target = resolveLinkedFileImportTarget(selectedFile.pmJSON, selectedFile.filePath, flatItem.sectionUid);
            command({ importFile: target.filePath, sectionUid: target.sectionUid, sectionLabel: flatItem.label } as any);
          } else if (flatItem?.kind === "section") {
            // Insert all blocks in the section
            const blocksToInsert = flatItem.section.blocks.map((block) => ({
              block,
              originalFile: selectedFile.filePath,
            }));
            command(blocksToInsert as any);
          } else if (flatItem?.kind === "block") {
            command({ block: flatItem.block, originalFile: selectedFile.filePath });
          }
        } else {
          const selectedItem = filteredItems[listSelectedIndex];
          command(selectedItem as FileLinkItem);
        }
        return true;
      }
      return false;
    },
  }));

  useEffect(() => {
    const activeItem = itemRefs.current.get(listSelectedIndex);
    const container = isBlockMode ? blockScrollContainer.current : scrollContainer.current;

    if (activeItem && container) {
      const itemRect = activeItem.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();

      if (itemRect.bottom > containerRect.bottom) {
        // Item's bottom is below the container's visible bottom — scroll down exactly enough
        container.scrollTop += itemRect.bottom - containerRect.bottom;
      } else if (itemRect.top < containerRect.top) {
        // Item's top is above the container's visible top — scroll up exactly enough
        container.scrollTop -= containerRect.top - itemRect.top;
      }
    }
  }, [listSelectedIndex, isBlockMode]);

  // Helper to set item ref
  const setItemRef = (index: number) => (el: HTMLDivElement | null) => {
    if (el) {
      itemRefs.current.set(index, el);
    } else {
      itemRefs.current.delete(index);
    }
  };

  // Get the currently selected flat item for preview
  const selectedFlatItem = flatBlockItems[listSelectedIndex] || null;
  const previewBlock = selectedFlatItem?.kind === "block"
    ? selectedFlatItem.block
    : selectedFlatItem?.kind === "section"
      ? selectedFlatItem.section.blocks[0] || null
      : null;

  // Helper: insert a section (all its blocks)
  const insertSection = (section: BlockSection) => {
    const blocksToInsert = section.blocks.map((block) => ({
      block,
      originalFile: selectedFile!.filePath,
    }));
    command(blocksToInsert as any);
  };

  // Helper: insert a single block
  const insertBlock = (block: JSONContent) => {
    command({ block, originalFile: selectedFile!.filePath });
  };

  // RENDERING: Block mode with preview panel
  if (isBlockMode && selectedFile) {
    return (
      <div
        className="w-[720px] bg-panel border border-border rounded-lg shadow-lg text-text text-sm"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => parentEditor?.view.focus()}
      >
        {/* Header */}
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-bg">
          <File className="text-accent" size={16} />
          <span className="font-medium text-text">{selectedFile.filename}</span>
          <ChevronRight className="text-comment" size={14} />
          <span className="text-comment text-xs">Blocks</span>
        </div>

        {/* Content */}
        <div className="flex h-full max-h-[400px]">
          {/* Block List */}
          <div
            ref={blockScrollContainer}
            className="flex-none w-48 border-r border-border overflow-y-auto"
          >
            {flatBlockItems.length > 0 ? (
              flatBlockItems.map((flatItem, index) => {
                if (flatItem.kind === "file") {
                  const isSelected = index === listSelectedIndex;
                  return (
                    <div
                      key="import-file"
                      ref={setItemRef(index)}
                      onClick={() => {
                        setListSelectedIndex(index);
                        if (isSelected) {
                          const target = resolveLinkedFileImportTarget(selectedFile!.pmJSON, selectedFile!.filePath);
                          command({ importFile: target.filePath } as any);
                        }
                      }}
                      className={cn(
                        "px-3 py-2 cursor-pointer transition-colors border-l-2 border-transparent border-b border-border",
                        "hover:bg-active/50",
                        isSelected && "bg-active border-l-accent",
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <ArrowRight className="text-accent flex-shrink-0" size={13} />
                        <span className="text-xs font-semibold text-accent">Import entire file</span>
                      </div>
                    </div>
                  );
                }

                if (flatItem.kind === "linked-section") {
                  const isSelected = index === listSelectedIndex;
                  return (
                    <div
                      key={`linked-section-${flatItem.sectionUid}`}
                      ref={setItemRef(index)}
                      onClick={() => {
                        setListSelectedIndex(index);
                        if (isSelected) {
                          const target = resolveLinkedFileImportTarget(selectedFile!.pmJSON, selectedFile!.filePath, flatItem.sectionUid);
                          command({ importFile: target.filePath, sectionUid: target.sectionUid, sectionLabel: flatItem.label } as any);
                        }
                      }}
                      className={cn(
                        "px-3 py-2 cursor-pointer transition-colors border-l-2 border-transparent",
                        "hover:bg-active/50",
                        isSelected && "bg-active border-l-accent",
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <ArrowRight className="text-accent flex-shrink-0" size={13} />
                        <span className="text-xs font-semibold text-accent truncate">{flatItem.label}</span>
                      </div>
                    </div>
                  );
                }

                if (flatItem.kind === "section") {
                  const section = flatItem.section;
                  const isSelected = index === listSelectedIndex;
                  return (
                    <div
                      key={`section-${section.label}-${index}`}
                      ref={setItemRef(index)}
                      onClick={() => {
                        setListSelectedIndex(index);
                        if (isSelected) {
                          insertSection(section);
                        }
                      }}
                      className={cn(
                        "px-3 py-2 cursor-pointer transition-colors border-l-2 border-transparent",
                        "hover:bg-active/50",
                        isSelected && "bg-active border-l-accent",
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-semibold tracking-wide uppercase text-accent opacity-70 truncate">
                          {section.label}
                        </span>
                        <span className="text-[9px] text-comment ml-auto flex-shrink-0">
                          {section.blocks.length}
                        </span>
                      </div>
                    </div>
                  );
                }

                const blockItem = flatItem.block;
                const isSelected = index === listSelectedIndex;
                const isMultiSelected = multiSelectedItems.some((sel) => {
                  return getBlockKey(sel as JSONContent) === getBlockKey(blockItem);
                });

                return (
                  <div
                    key={getBlockKey(blockItem) || `${blockItem.type}-${index}`}
                    ref={setItemRef(index)}
                    onClick={() => {
                      setListSelectedIndex(index);
                      if (isSelected) {
                        if (multiSelectedItems.length > 0) {
                          const blocksToInsert = multiSelectedItems.map((item) => ({
                            block: item as JSONContent,
                            originalFile: selectedFile.filePath,
                          }));
                          command(blocksToInsert as any);
                          setMultiSelectedItems([]);
                        } else {
                          insertBlock(blockItem);
                        }
                      }
                    }}
                    className={cn(
                      "cursor-pointer transition-colors border-l-2 border-transparent",
                      "hover:bg-active/50",
                      "pl-6 pr-3 py-2",
                      isSelected && "bg-active border-l-accent",
                      isMultiSelected && "ring-2 ring-inset ring-orange-500",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <Box className="text-comment flex-shrink-0" size={14} />
                      <span className="truncate text-sm">
                        {blockItem.attrs?.title ||
                         (blockItem.type === "linkedBlock"
                           ? getNodeDisplayName(blockItem.attrs?.type) || blockItem.attrs?.type
                           : blockItem.type && getNodeDisplayName(blockItem.type)) ||
                         blockItem.type ||
                         "Unnamed"}
                      </span>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="px-3 py-2 text-comment text-xs">
                {!selectedFile ? 'Finding file...' : !selectedFile.pmJSON ? 'Loading file...' : 'No blocks found'}
              </div>
            )}
          </div>

          {/* Preview Panel */}
          <div className="flex-1 p-3 overflow-y-auto bg-bg/30">
            {previewBlock ? (
              <BlockPreviewEditor block={previewBlock} />
            ) : (
              <div className="text-comment text-xs">Select a block to preview</div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-3 py-2 text-xs bg-bg border-t border-border flex justify-between items-center">
          <span
            className="text-comment hover:text-text cursor-pointer transition-colors"
            onClick={() => {
              setIsBlockMode(false);
              setSelectedFile(null);
              setListSelectedIndex(0);
              setMultiSelectedItems([]);
            }}
          >
            ← back to files
          </span>
        </div>
      </div>
    );
  }

  const addNewItem: FileLinkItem = { filePath: "", filename: "Add new file", isNew: true };

  // RENDERING: File mode (default)
  return (
    <div
      className="w-[480px] bg-panel border border-border rounded-lg shadow-lg text-text text-sm flex flex-col"
      style={{ maxHeight: "min(var(--popper-max-height, 420px), 420px)" }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => parentEditor?.view.focus()}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border bg-bg flex-shrink-0">
        <div className="flex items-center gap-2">
          <Folder className="text-accent" size={16} />
          <span className="font-medium text-text">Link File or Block</span>
        </div>
        {!isBlockMode && (
          <button
            onClick={() => command(addNewItem)}
            className="flex items-center gap-1 text-[10px] bg-button-primary hover:bg-button-primary-hover text-bg rounded px-2 py-0.5 font-medium transition-colors cursor-pointer"
          >
            <Plus size={14} />
            <span>Add new file</span>
          </button>
        )}
      </div>

      {/* File List */}
      <div
        ref={scrollContainer}
        className="flex-1 min-h-0 overflow-y-auto"
        style={{ maxHeight: "min(320px, 100%)" }}
      >
        {filteredItems.length > 0 ? (
          filteredItems.slice(0, 50).map((item: JSONContent | FileLinkItem, index: number) => {
            const fileItem = item as FileLinkItem;
            const isMultiSelected = multiSelectedItems.some((sel) => {
              const linkItem = sel as FileLinkItem;
              return linkItem.filePath === fileItem.filePath;
            });

            // Normalize path separators to forward slashes for consistent handling across platforms
            const normalizedFilePath = fileItem.filePath.replace(/\\/g, "/");
            const normalizedActiveProject = (getActiveProject() || "").replace(/\\/g, "/");
            const relativePath = normalizedFilePath.replace(normalizedActiveProject, "").replace(/^\/+/, "");
            const folderPath = relativePath.includes("/")
              ? relativePath.substring(0, relativePath.lastIndexOf("/"))
              : "";

            return (
              <div
                key={fileItem.filePath + index}
                ref={setItemRef(index)}
                onClick={() => {
                  command(fileItem);
                }}
                className={cn(
                  "px-3 py-2.5 w-full cursor-pointer transition-colors border-l-2 border-transparent",
                  "hover:bg-active/50",
                  index === listSelectedIndex && "bg-active border-l-accent",
                  isMultiSelected && "ring-2 ring-inset ring-orange-500",
                )}
              >
                <div className="flex items-start gap-2">
                  <div className="flex-shrink-0 mt-0.5">
                    <File className="text-comment" size={14} />
                  </div>
                  <div className="flex flex-col min-w-0 flex-1">
                    <span className="truncate font-medium">{highlightText(fileItem.filename, fileItem.filenameFragments)}</span>
                    {folderPath && (
                      <Tooltip.Root delayDuration={300} disableHoverableContent>
                        <Tooltip.Trigger asChild>
                          <span className="truncate text-xs text-comment cursor-default">
                            {fileItem.pathFragments?.length
                              ? highlightText(folderPath, fileItem.pathFragments)
                              : truncatePath(folderPath, 50)}
                          </span>
                        </Tooltip.Trigger>
                        {folderPath.length > 50 && (
                          <Tooltip.Portal>
                            <Tooltip.Content
                              side="bottom"
                              align="start"
                              className="px-2 py-1 bg-panel text-xs border border-border text-text rounded max-w-[400px] break-all z-50"
                            >
                              {folderPath}
                              <Tooltip.Arrow className="fill-panel" />
                            </Tooltip.Content>
                          </Tooltip.Portal>
                        )}
                      </Tooltip.Root>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        ) : (
          !isBlockMode && (
            isLoadingFiles ? (
              <div className="flex flex-col gap-3 items-center justify-center py-8">
                <svg className="animate-spin h-5 w-5 text-accent" viewBox="0 0 24 24" fill="none">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"/>
                </svg>
                Loading ...
              </div>
            ) : (
              <div className="px-3 py-2 text-comment text-xs">No files found</div>
            )
          )
        )}
        {!isBlockMode && filteredItems.length > 50 && (
          <div className="px-3 py-1.5 text-xs text-comment border-t border-border">
            {filteredItems.length - 50} more — type to filter
          </div>
        )}
        {/* Loading indicator for background deep search */}
        {!isBlockMode && filteredItems.length > 0 && isLoadingFiles && (
          <div className="flex items-center gap-2 px-3 py-2 text-xs text-comment border-t border-border">
            <svg className="animate-spin h-3 w-3 text-accent flex-shrink-0" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"/>
            </svg>
            Searching deeper…
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="px-3 py-2 text-xs bg-bg border-t border-border flex justify-between items-center flex-shrink-0">
        <span className="text-comment">↵ link file{!isInsideTableCell && " • → or Space see blocks"}</span>
        <span className="text-comment">Shift+↵ multi-select</span>
      </div>
    </div>
  );
});

FileLinkTippyContent.displayName = "FileLinkTippyContent";

export const useFileExists = (absolutePath: string) => {
  return useQuery({
    queryKey: ["file:exists", absolutePath],
    queryFn: async () => {
      // Calls the exposed IPC method from your preload
      return window.electron.fileLink.exists(absolutePath);
    },
  });
};

/**
 * NODE VIEW COMPONENT FOR FILE LINKS
 */
const FileLinkNodeView = ({ node, editor, getPos }: NodeViewProps) => {
  const { filePath, filename, isExternal } = node.attrs;
  const [absolutePath, setAbsolutePath] = useState<string | undefined>(undefined);
  const queryClient = useQueryClient();

  useElectronEvent<{ path: string }>("file:delete", (data) => {
    // You can perform any custom actions here. For instance, if your node holds file details,
    // you might trigger a re-check for the file's existence or update your local state.

    queryClient.invalidateQueries({
      queryKey: ["file:exists"],
      // Alternatively, if you only want to invalidate queries for the specific path:
      // queryKey: ["file:exists", data.path]
    });
    // Optionally, you could force a refetch or update a local state variable.
  });
  // Compute the absolute path when dependencies change.
  useEffect(() => {
    async function getPath() {
      if (isExternal) {
        setAbsolutePath(filePath);
      } else {
        const absPath = await computeAbsolutePath({ filePath, filename, isExternal });
        setAbsolutePath(absPath);
      }
    }
    getPath();
  }, [filePath, filename, isExternal]);

  const { data: fileExists } = useFileExists(absolutePath || "");

  const handleClick = async (event: React.MouseEvent) => {
    event.preventDefault();
    if (!fileExists) {

      return;
    }
    let absolutePath: string | undefined;
    if (isExternal) {
      absolutePath = filePath;
    } else {
      absolutePath = await computeAbsolutePath({ filePath, filename, isExternal });
    }
    if (absolutePath) {
      openFile(absolutePath, filename);
    }
  };

  // In a Binary File block each attached file gets its own remove button.
  const canRemove = (() => {
    if (!editor.isEditable) return false;
    try {
      const pos = getPos();
      return typeof pos === "number" && editor.state.doc.resolve(pos).parent.type.name === "restFile";
    } catch {
      return false;
    }
  })();

  const handleRemove = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const pos = getPos();
    if (typeof pos !== "number") return;
    editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
  };

  // Render the file link with a tooltip if the file doesn't exist.
  const fileLinkElement = (
    <NodeViewWrapper className="inline-block">
      <span
        contentEditable={false}
        className={cn("px-1 hover:bg-alt/40 cursor-pointer rounded-sm", fileExists ? "bg-alt/20" : "bg-red-700/80 hover:bg-red-500")}
        onClick={handleClick}
      >
        @{filename}
        {canRemove && (
          <button
            type="button"
            aria-label={`Remove ${filename}`}
            title={`Remove ${filename}`}
            className="ml-1 px-0.5 text-comment hover:text-text"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleRemove}
          >
            ×
          </button>
        )}
      </span>
    </NodeViewWrapper>
  );

  if (!fileExists) {
    return (
      <Tooltip.Root disableHoverableContent>
        <Tooltip.Trigger asChild>{fileLinkElement}</Tooltip.Trigger>
        <Tooltip.Content side="top" className="px-2 py-1 bg-panel text-sm border border-border text-text">
          File not found: {filename}
          <Tooltip.Arrow className="fill-panel" />
        </Tooltip.Content>
      </Tooltip.Root>
    );
  }

  return fileLinkElement;
};

/**
 * SUGGESTION & NODE DEFINITION FOR FILELINK
 */
export const FileLinkPluginKey = new PluginKey("fileLink");

let activeFileLinkPopup: any | undefined;

// Mirrors isTableCellAutocompleteOpen/isSlashMenuOpen — lets the global
// table-cell Enter handler know this suggestion popup owns Enter while open.
export const isFileLinkSuggestionOpen = () => !!activeFileLinkPopup?.state?.isVisible;

/** The editor the open @ picker belongs to, so it can be closed from outside that editor. */
let activeFileLinkEditor: any | undefined;

/**
 * Close the @ picker from outside its editor: on a tab switch, or Esc once focus has left the
 * editor. The editor's own Esc only reaches it while the editor has focus, so without this the
 * menu stays on screen over whatever tab is shown next.
 */
export const closeFileLinkSuggestion = () => {
  const popup = activeFileLinkPopup;
  const editor = activeFileLinkEditor;
  if (!popup) return;
  if (editor && !editor.isDestroyed) {
    // Ends the suggestion, which runs onExit and destroys the popup.
    exitSuggestion(editor.view, FileLinkPluginKey);
  }
  if (activeFileLinkPopup === popup) {
    popup.destroy?.();
    activeFileLinkPopup = undefined;
    activeFileLinkEditor = undefined;
  }
};

export type FileLinkOptions = {
  HTMLAttributes: Record<string, any>;
  renderText: (props: { options: FileLinkOptions; node: JSONContent }) => string;
  renderHTML: (props: { options: FileLinkOptions; node: JSONContent }) => any;
  suggestion: {
    char: string;
    pluginKey: PluginKey;
    allowSpaces: boolean;
    allow: (props: { state: EditorState; range: Range }) => boolean;
    command: (props: { editor: Editor; range: Range; props: FileLinkItem & { isNew?: boolean; block?: JSONContent; originalFile?: string } }) => void;
    items: (props: { query: string }) => FileLinkItem[];
  };
};

export const FileLink = Node.create<FileLinkOptions>({
  name: "fileLink",
  group: "inline",
  inline: true,
  selectable: true,
  atom: true,

  // DEFAULT OPTIONS & RENDERING LOGIC
  addOptions() {
    return {
      HTMLAttributes: {},
      renderText: ({ node }) => `@${node.attrs?.filename || ""}`,
      renderHTML: ({ options, node }) => [
        "span",
        mergeAttributes(
          {
            "data-type": "fileLink",
            "data-file-path": node.attrs?.filePath || "",
            class: "bg-red-500",
          },
          options.HTMLAttributes,
        ),
        `@${node.attrs?.filename || ""}`,
      ],
      suggestion: {
        char: "@",
        pluginKey: FileLinkPluginKey,
        allowSpaces: false,
        // allow: ({ state, range }) => {
        //   const $from = state.doc.resolve(range.from);
        //   const type = state.schema.nodes["fileLink"];
        //   return !!$from.parent.type.contentMatch.matchType(type);
        // },
        allow: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          const disallowedAncestors = ["blockquote", "bulletList", "orderedList", "codeBlock", "fileLink"];
        
          // Walk up the tree and check all parent nodes
          for (let depth = $from.depth; depth > 0; depth--) {
            const ancestor = $from.node(depth);
            if (disallowedAncestors.includes(ancestor.type.name)) {
              return false;
            }
          }
        
          // Prevent inside disallowed marks too (e.g., link)
          if ($from.marks().some((mark) => ["link"].includes(mark.type.name))) {
            return false;
          }
        
          // Still ensure the current node can accept a fileLink
          const type = state.schema.nodes["fileLink"];
          return !!$from.parent.type.contentMatch.matchType(type);
        },
        command: async ({ editor, range, props }) => {
          const queryClient = getQueryClient();
          const projects = queryClient.getQueryData<{
            projects: { path: string; name: string }[];
            activeProject: string;
          }>(["projects"]);
          const activeProject = projects?.activeProject;

          // If props is an array (multiple items)
          if (Array.isArray(props)) {
            const nodes: any[] = [];

            props.forEach((item) => {
              if (item.block) {
                const linkedBlockAttrs = buildLinkedBlockAttrs(item.block, item.originalFile, activeProject);
                if (!linkedBlockAttrs) {

                  return;
                }
                // Insert a linked block.
                nodes.push({ type: "linkedBlock", attrs: linkedBlockAttrs });
              } else if (item.isNew) {
                // For multi-selection, new file creation is not supported

              } else {
                // Insert an existing file link.
                nodes.push({ type: "fileLink", attrs: item });
              }
              // Append a space after each inserted node.
              nodes.push({ type: "text", text: " " });
            });

            editor.chain().focus().deleteRange(range).insertContent(nodes, { updateSelection: true }).run();
            return;
          }

          // Fallback: Single item insertion as before.
          if (props.block) {
            const linkedBlockAttrs = buildLinkedBlockAttrs(props.block, props.originalFile, activeProject);
            if (!linkedBlockAttrs) {

              return;
            }
            editor
              .chain()
              .focus()
              .deleteRange(range)
              .insertContent([
                { type: "linkedBlock", attrs: linkedBlockAttrs },
                { type: "paragraph" },
              ], { updateSelection: true })
              .run();
          } else if (props.isNew) {
            const filePaths = await window.electron?.dialog.openFile({ properties: ["openFile"] });
            if (filePaths?.length) {
              const filePath = filePaths[0];
              const filename = filePath.split(/[\\/]/).pop();
              let isExternal = false;
              let storedFilePath = filePath;

              // Normalize path separators for cross-platform compatibility
              const normalizedFilePath = filePath.replace(/\\/g, "/");
              const normalizedProject = activeProject?.replace(/\\/g, "/");
              if (normalizedProject && !normalizedFilePath.startsWith(normalizedProject)) {
                isExternal = true;
              } else if (normalizedProject) {
                storedFilePath = normalizedFilePath.slice(normalizedProject.length).replace(/^[/\\]/, "");
              }

              if (filename) {
                editor
                  .chain()
                  .focus()
                  .insertContentAt(range, [
                    { type: "fileLink", attrs: { filePath: storedFilePath, filename, isExternal } },
                    { type: "text", text: " " },
                  ])
                  .run();
              }
            }
          } else if ((props as any).importFile) {
            // Import .void file as a linkedFile block. May be whole-file or section-specific.
            const rawPath = (props as any).importFile as string;
            const normalizedRaw = rawPath.replace(/\\/g, "/");
            const normalizedProject = activeProject?.replace(/\\/g, "/");
            let relativeFilePath = normalizedRaw;
            if (normalizedProject && normalizedRaw.startsWith(normalizedProject)) {
              relativeFilePath = normalizedRaw.replace(normalizedProject, "");
            }
            const sectionUid = (props as any).sectionUid as string | undefined;
            const label = (props as any).sectionLabel
              ?? relativeFilePath.split("/").pop()?.replace(/\.void$/i, "") ?? "";
            editor
              .chain()
              .focus()
              .deleteRange(range)
              .insertContent([
                {
                  type: "request-separator",
                  attrs: { uid: crypto.randomUUID(), colorIndex: 0, label },
                },
                {
                  type: "linkedFile",
                  attrs: { uid: crypto.randomUUID(), originalFile: relativeFilePath, sectionUid: sectionUid ?? null },
                },
                { type: "paragraph" },
              ], { updateSelection: true })
              .run();
          } else {
            editor
              .chain()
              .focus()
              .insertContentAt(range, [
                { type: "fileLink", attrs: props },
                { type: "text", text: " " },
              ])
              .run();
          }
        },
        // Return empty immediately so TipTap opens the popup without waiting.
        // FileLinkTippyContent handles the actual file list via its own query.
        items: () => [],
      },
    };
  },

  // ATTRIBUTES SETUP
  addAttributes() {
    return {
      filePath: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-file-path"),
        renderHTML: (attributes) => (attributes.filePath ? { "data-file-path": attributes.filePath } : {}),
      },
      filename: {
        default: null,
        parseHTML: (element) => {
          const text = element.textContent;
          return text ? text.replace(/^@/, "") : null;
        },
        renderHTML: () => ({}),
      },
      isExternal: {
        default: false,
        parseHTML: (element) => element.getAttribute("data-is-external") === "true",
        renderHTML: (attributes) => (attributes.isExternal ? { "data-is-external": "true" } : {}),
      },
    };
  },

  // PARSING & RENDERING
  parseHTML() {
    return [{ tag: 'span[data-type="fileLink"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const mergedAttributes = mergeAttributes(
      { "data-type": "fileLink", "data-file-path": node.attrs.filePath },
      this.options.HTMLAttributes,
      HTMLAttributes,
    );
    const html = this.options.renderHTML({ options: { ...this.options, HTMLAttributes: mergedAttributes }, node });
    return typeof html === "string" ? ["span", mergedAttributes, html] : html;
  },

  renderText({ node }) {
    return this.options.renderText({ options: this.options, node });
  },

  // PROSE MIRROR PLUGINS & NODE VIEW
  addProseMirrorPlugins() {
    return [
      Suggestion({
        editor: this.editor,
        ...this.options.suggestion,
        render: () => {
          let reactRenderer: ReactRenderer | undefined;
          let popup: any;
          return {
            onStart: (props) => {
              const getSafeReferenceClientRect = () => {
                const rect = props.clientRect?.();
                if (rect && (rect.width > 0 || rect.height > 0 || rect.top > 0 || rect.left > 0)) {
                  return rect;
                }
                const selection = window.getSelection();
                if (selection?.rangeCount) {
                  const selectionRect = selection.getRangeAt(0).getBoundingClientRect();
                  if (selectionRect && (selectionRect.width > 0 || selectionRect.height > 0)) {
                    return selectionRect;
                  }
                }
                return props.editor.view.dom.getBoundingClientRect();
              };

              reactRenderer = new ReactRenderer(FileLinkTippyContent, { props, editor: props.editor });
              popup = tippy(document.body, {
                getReferenceClientRect: getSafeReferenceClientRect,
                appendTo: () => document.body,
                content: reactRenderer.element,
                showOnCreate: true,
                interactive: true,
                trigger: "manual",
                placement: "bottom-start",
                popperOptions: {
                  modifiers: [
                    {
                      name: "flip",
                      options: {
                        fallbackPlacements: ["top-start", "right-start", "left-start"],
                        boundary: "viewport",
                        padding: 8,
                      },
                    },
                    {
                      name: "preventOverflow",
                      options: {
                        boundary: "viewport",
                        padding: 8,
                      },
                    },
                    {
                      // Compute available height in the chosen placement direction and
                      // expose it as a CSS variable so the menu can self-constrain.
                      name: "constrainHeight",
                      enabled: true,
                      phase: "beforeWrite" as const,
                      requires: ["preventOverflow"],
                      fn({ state }: { state: any }) {
                        const placement = state.placement.split("-")[0];
                        const PADDING = 8;
                        let maxH: number;
                        if (placement === "bottom") {
                          maxH = window.innerHeight - state.rects.reference.y - state.rects.reference.height - PADDING;
                        } else if (placement === "top") {
                          maxH = state.rects.reference.y - PADDING;
                        } else {
                          return;
                        }
                        if (maxH > 0) {
                          state.elements.popper.style.setProperty("--popper-max-height", `${maxH}px`);
                        }
                      },
                    },
                  ],
                },
                // Prevent the tippy container from becoming a focus target —
                // focus must stay in the TipTap editor for keyboard nav to work.
                onCreate(instance) {
                  instance.popper.removeAttribute("tabindex");
                  instance.popper.style.outline = "none";
                },
                onMount(instance) {
                  // Force Popper to recalculate with actual rendered content height.
                  // showOnCreate fires before React commits the full DOM, so flip/overflow
                  // calculations use a near-zero height without this update.
                  requestAnimationFrame(() => instance.popperInstance?.update());
                },
              });
              activeFileLinkPopup = popup;
              activeFileLinkEditor = props.editor;
            },
            onUpdate(props) {
              reactRenderer?.updateProps(props);
              if (popup) {
                const getSafeReferenceClientRect = () => {
                  const rect = props.clientRect?.();
                  if (rect && (rect.width > 0 || rect.height > 0 || rect.top > 0 || rect.left > 0)) {
                    return rect;
                  }
                  const selection = window.getSelection();
                  if (selection?.rangeCount) {
                    const selectionRect = selection.getRangeAt(0).getBoundingClientRect();
                    if (selectionRect && (selectionRect.width > 0 || selectionRect.height > 0)) {
                      return selectionRect;
                    }
                  }
                  return props.editor.view.dom.getBoundingClientRect();
                };
                popup.setProps({ getReferenceClientRect: getSafeReferenceClientRect });
              }
            },
            onKeyDown(props) {
              if (props.event.key === "Escape") {
                popup?.hide();
                return true;
              }
              return reactRenderer?.ref?.onKeyDown(props) ?? false;
            },
            onExit() {
              popup?.destroy();
              reactRenderer?.destroy();
              if (activeFileLinkPopup === popup) {
                activeFileLinkPopup = undefined;
                activeFileLinkEditor = undefined;
              }
            },
          };
        },
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(FileLinkNodeView);
  },
});

export default FileLink;
