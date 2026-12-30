/**
 * Response Panel Container
 *
 * Displays HTTP responses as a read-only Voiden viewer with response nodes.
 * Keep-alive: ResponseViewer instances stay mounted (display:none) when switching tabs
 * so the TipTap editor is never destroyed/recreated on tab switch.
 * Layout: Sticky top bar with status | Scrollable middle content | Bottom bar (handled elsewhere)
 */

import { useResponseStore } from "../stores/responseStore";
import { useShallow } from "zustand/react/shallow";
import type { ResponseNodeType } from "../stores/responseStore";
import { SendRequestButton } from "./SendRequestButton";
import { ResponseViewer, type ResponseViewerHandle } from "./ResponseViewer";
import { useMemo, useEffect, useCallback, useState, useRef, useSyncExternalStore } from "react";
import { usePluginStore, type ResponsePanelSection } from "@/plugins";
import { Search, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, GitCommitHorizontal } from "lucide-react";
import { useGetPanelTabs } from "@/core/layout/hooks";
import { parseMarkdown } from "@/core/editors/voiden/markdownConverter";
import { getSchema } from "@tiptap/core";
import { voidenExtensions } from "@/core/editors/voiden/extensions";
import { escapeRegExp } from "@/core/editors/voiden/search/unifiedSearch";
import { getSectionBorderColor } from "@/core/editors/voiden/extensions/sectionIndicator";
import { Tip } from "@/core/components/ui/Tip";
import { SearchPanelView } from "@/core/editors/code/lib/components/SearchPanelView";
import { NoGlobalSearchContext } from "@/core/editors/code/lib/components/CodeEditor";
import { SectionHeaderActions } from "./SectionHeaderActions";
import { BatchExecutionSummary } from "./BatchExecutionSummary";
import { DataRunBar } from "./DataRunBar";
import { displayedDataRow, useDataRunStore } from "../stores/dataRunStore";
import { ResponseDiffView } from "./ResponseDiffView";
import { runKey, useResponseRunsStore } from "../stores/responseRunsStore";

/** The URL shows on hover over a section's status and name, keeping the header short. */
const UrlHover = ({ url, children }: { url?: string; children: React.ReactNode }) =>
  url ? (
    <Tip label={<span className="font-mono break-all">{url}</span>} side="bottom" align="start">
      <span className="flex min-w-0 items-center gap-2 overflow-hidden cursor-default">{children}</span>
    </Tip>
  ) : (
    <span className="flex min-w-0 items-center gap-2 overflow-hidden">{children}</span>
  );

/** Format relative time: "just now", "2m ago", "1h ago", etc. */
function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 5000) return "just now";
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}h ago`;
  return `${Math.floor(diff / 86400_000)}d ago`;
}

function formatAbsoluteTime(ts: number): string {
  return new Date(ts).toLocaleString();
}

/** Hook that ticks every 10s to keep relative timestamps updating */
function useNow(intervalMs = 10_000) {
  return useSyncExternalStore(
    (cb) => { const id = setInterval(cb, intervalMs); return () => clearInterval(id); },
    () => Math.floor(Date.now() / intervalMs),
  );
}
import { unifiedSearchHighlight } from "@/core/editors/voiden/search/cmHighlightEffect";
import type { EditorView as CMEditorView } from "@codemirror/view";

const MAX_CACHED_RESPONSE_VIEWERS = 8;

/** Check if a tab has any section responses */
function hasAnyResponse(tabSections: Record<number, any> | undefined): boolean {
  if (!tabSections) return false;
  // s?.error alone (no responseDoc) is a real result to show — an unresolved-
  // variable error, for instance. Missing this meant the tab never entered
  // cachedResponseTabIds at all, so it never rendered in the stacked list no
  // matter how correct showContent/isMultiSection were computed elsewhere —
  // an all-error tab (e.g. every section in a Run All failing before ever
  // producing a response) stayed a genuinely empty panel.
  return Object.values(tabSections).some((s: any) => s?.responseDoc || s?.error);
}

/**
 * Generic hook that subscribes to all plugin-registered response panel sections
 * and returns those that currently have results for the active tab.
 * No plugin IDs are hardcoded here — plugins register via context.registerResponsePanelSection().
 */
function useRegisteredResponsePanelSections(activeTabId: string | undefined): ResponsePanelSection[] {
  const sections = usePluginStore((state) => state.responsePanelSections);
  const [visible, setVisible] = useState<ResponsePanelSection[]>([]);

  useEffect(() => {
    const recheck = () => {
      setVisible(sections.filter((s) => s.hasResults(activeTabId)));
    };
    recheck();
    const unsubs = sections.map((s) => s.subscribe(recheck));
    return () => unsubs.forEach((u) => u());
  }, [sections, activeTabId]);

  return visible;
}

export function ResponsePanelContainer() {
  useNow(); // tick every 10s to update relative timestamps

  // Get the active tab from the main panel
  const { data: panelData } = useGetPanelTabs("main");
  const activeTabId = panelData?.activeTabId;
  const activeTab = panelData?.tabs?.find((tab) => tab.id === activeTabId);
  const isVoidFile = activeTab?.title?.endsWith(".void") ?? false;
  const activeFilePath = (activeTab as any)?.source || undefined;
  // File-at-commit tabs can run the file as it was (#641); their responses are that version's.
  const oldVersion = useMemo(() => {
    const meta = (activeTab as any)?.meta;
    return activeTab?.type === "diff" && !meta?.isWorkingDirectory && typeof meta?.compareBranch === "string" && /^[0-9a-f]{7,40}$/i.test(meta.compareBranch)
      ? { shortHash: meta.compareBranch.slice(0, 7) }
      : null;
  }, [activeTab]);

  // All plugin-registered response panel sections with results for the active tab
  const pluginResponseSections = useRegisteredResponsePanelSections(activeTabId);

  // Narrow selector: only subscribe to the two fields that affect rendering.
  // Action methods and getters are read from the store singleton to avoid
  // triggering re-renders on every scroll-position or tab-ID write.
  const { isLoading, responses: storeResponses, batchProgressByTab } = useResponseStore(
    useShallow((s) => ({
      isLoading: s.isLoading,
      responses: s.responses,
      batchProgressByTab: s.batchProgressByTab,
    }))
  );
  // After Run All over a data block, each tab shows one row's responses at a
  // time (the data run bar picks it); the response store only keeps the
  // latest row's.
  const dataRuns = useDataRunStore((s) => s.runs);
  const responses = useMemo(() => {
    let merged = storeResponses;
    for (const [tabId, run] of Object.entries(dataRuns)) {
      const row = displayedDataRow(run);
      if (!row) continue;
      if (merged === storeResponses) merged = { ...storeResponses };
      merged[tabId] = row.responses;
    }
    return merged;
  }, [storeResponses, dataRuns]);
  const activeBatchProgress = activeTabId ? batchProgressByTab[activeTabId] : undefined;
  const compareOpen = useResponseRunsStore((s) => s.compareOpen);
  // Subscribed so a section's Compare follows its request (runKey reads this map).
  const sectionIds = useResponseRunsStore((s) => s.sectionIds);
  const {
    setActiveTabId,
    hydrateResponse,
    clearBatchProgress,
    getActiveResponseNodeForTab,
    setActiveResponseNodeForTab,
    getResponsePanelScrollForTab,
    setResponsePanelScrollForTab,
    getResponseNodeScrollsForTab,
    setResponseNodeScrollForTab,
  } = useResponseStore.getState();

  // Keep-alive: ordered list of tab IDs that have a mounted ResponseViewer
  const [cachedResponseTabIds, setCachedResponseTabIds] = useState<string[]>([]);

  // Collapsed state for stacked section responses (keyed by "tabId:sectionIndex")
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());
  // Refs to each ResponseViewer instance, keyed by "tabId:sectionIndex"
  const viewerRefs = useRef<Map<string, ResponseViewerHandle>>(new Map());
  const toggleSectionCollapse = useCallback((tabId: string, sectionIndex: number | string) => {
    const key = `${tabId}:${sectionIndex}`;
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const collapseAllSections = useCallback((tabId: string, sectionIndices: number[]) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      for (const idx of sectionIndices) next.add(`${tabId}:${idx}`);
      return next;
    });
  }, []);
  const expandAllSections = useCallback((tabId: string, sectionIndices: number[]) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      for (const idx of sectionIndices) next.delete(`${tabId}:${idx}`);
      return next;
    });
  }, []);

  // Stable per-tab onActiveNodeChange callbacks — avoids recreating TipTap editors on re-render
  const nodeChangeCallbacksRef = useRef<Record<string, (nodeType: ResponseNodeType) => void>>({});
  const panelScrollCallbacksRef = useRef<Record<string, (scrollTop: number) => void>>({});
  const nodeScrollCallbacksRef = useRef<Record<string, (nodeKey: string, scrollTop: number) => void>>({});
  const hydratedFromFileTabIdsRef = useRef<Set<string>>(new Set());
  const getNodeChangeCallback = useCallback(
    (tabId: string) => {
      if (!nodeChangeCallbacksRef.current[tabId]) {
        nodeChangeCallbacksRef.current[tabId] = (nodeType: ResponseNodeType) =>
          setActiveResponseNodeForTab(tabId, nodeType);
      }
      return nodeChangeCallbacksRef.current[tabId];
    },
    [setActiveResponseNodeForTab],
  );
  const getPanelScrollCallback = useCallback(
    (tabId: string) => {
      if (!panelScrollCallbacksRef.current[tabId]) {
        panelScrollCallbacksRef.current[tabId] = (scrollTop: number) =>
          setResponsePanelScrollForTab(tabId, scrollTop);
      }
      return panelScrollCallbacksRef.current[tabId];
    },
    [setResponsePanelScrollForTab],
  );
  const getNodeScrollCallback = useCallback(
    (tabId: string) => {
      if (!nodeScrollCallbacksRef.current[tabId]) {
        nodeScrollCallbacksRef.current[tabId] = (nodeKey: string, scrollTop: number) =>
          setResponseNodeScrollForTab(tabId, nodeKey, scrollTop);
      }
      return nodeScrollCallbacksRef.current[tabId];
    },
    [setResponseNodeScrollForTab],
  );

  // Update the active tab ID in response store when the panel tab changes
  useEffect(() => {
    if (activeTabId) setActiveTabId(activeTabId);
  }, [activeTabId, setActiveTabId]);

  useEffect(() => {
    closeResponseFind();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId]);

  // Hydrate response panel from the tab content once on first open/load.
  // Guarded per-tab so switching tabs does not re-fetch/re-parse repeatedly.
  useEffect(() => {
    if (!activeTabId || !activeTab || activeTab.type !== "document") return;
    if (hasAnyResponse(responses[activeTabId])) return;
    if (hydratedFromFileTabIdsRef.current.has(activeTabId)) return;

    hydratedFromFileTabIdsRef.current.add(activeTabId);

    let cancelled = false;
    void (async () => {
      try {
        const tabContent = await window.electron?.tab?.getContent(activeTab as any);
        if (cancelled || tabContent?.type !== "document") return;
        const markdown = tabContent?.content;
        if (typeof markdown !== "string" || !markdown.trim()) return;

        const schema = getSchema(voidenExtensions);
        const parsed = parseMarkdown(markdown, schema) as any;
        const nodes = Array.isArray(parsed?.content) ? parsed.content : [];
        const responseDoc = nodes.find((node: any) => node?.type === "response-doc") ?? null;
        if (!responseDoc) return;

        hydrateResponse(activeTabId, responseDoc, null);
      } catch {
        // Best-effort hydration; ignore parse/read errors.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeTabId, activeTab, responses, hydrateResponse]);

  // When the active tab receives a response, add it to the keep-alive cache (LRU, max 8)
  useEffect(() => {
    if (!activeTabId || !hasAnyResponse(responses[activeTabId])) return;
    setCachedResponseTabIds((prev) => {
      const without = prev.filter((id) => id !== activeTabId);
      const next = [...without, activeTabId];
      return next.length > MAX_CACHED_RESPONSE_VIEWERS
        ? next.slice(next.length - MAX_CACHED_RESPONSE_VIEWERS)
        : next;
    });
  }, [activeTabId, responses]);

  // Link each open file tab to its path, so Compare's past runs are saved per file
  // (in the app's local storage, not the project) and come back after a restart.
  useEffect(() => {
    const { linkTab } = useResponseRunsStore.getState();
    (panelData?.tabs || []).forEach((tab: any) => {
      if (tab?.type === "document" && typeof tab.source === "string" && tab.source) void linkTab(tab.id, tab.source);
    });
  }, [panelData?.tabs]);

  // Evict cached viewers whose tabs have been closed
  useEffect(() => {
    const openTabIds = new Set((panelData?.tabs || []).map((tab: any) => tab.id));
    setCachedResponseTabIds((prev) => {
      const next = prev.filter((id) => openTabIds.has(id));
      return next.length === prev.length ? prev : next;
    });

    // Drop stale callback refs for tabs that are no longer open.
    Object.keys(nodeChangeCallbacksRef.current).forEach((tabId) => {
      if (!openTabIds.has(tabId)) delete nodeChangeCallbacksRef.current[tabId];
    });
    Object.keys(panelScrollCallbacksRef.current).forEach((tabId) => {
      if (!openTabIds.has(tabId)) delete panelScrollCallbacksRef.current[tabId];
    });
    Object.keys(nodeScrollCallbacksRef.current).forEach((tabId) => {
      if (!openTabIds.has(tabId)) delete nodeScrollCallbacksRef.current[tabId];
    });
  }, [panelData?.tabs]);

  // Active tab's response data — now supports multiple sections per tab
  const tabSections = activeTabId ? responses[activeTabId] : null;
  const sectionResponses = useMemo(() => {
    if (!tabSections) return [];
    return Object.entries(tabSections)
      .map(([key, response]) => ({
        sectionIndex: Number(key),
        response,
      }))
      .sort((a, b) => a.sectionIndex - b.sectionIndex);
  }, [tabSections]);

  // Auto-expand the section that just received a new response.
  // Track response doc references to detect which section changed.
  const prevSectionDocsRef = useRef<Record<string, Record<number, any>>>({});
  useEffect(() => {
    if (!activeTabId || !tabSections) return;

    const prevDocs = prevSectionDocsRef.current[activeTabId] || {};
    const currentKeys = Object.keys(tabSections).map(Number);

    // Find which section just received a new/updated response
    let changedKey: number | null = null;
    for (const key of currentKeys) {
      const currentDoc = tabSections[key]?.responseDoc;
      const prevDoc = prevDocs[key];
      if (currentDoc && currentDoc !== prevDoc) {
        changedKey = key;
      }
    }

    // For regular sections, collapse all others and expand only the changed one
    if (changedKey !== null && currentKeys.length > 1) {
      setCollapsedSections((prev) => {
        const next = new Set(prev);
        for (const key of currentKeys) {
          const collapseKey = `${activeTabId}:${key}`;
          if (key === changedKey) {
            next.delete(collapseKey); // expand
          } else {
            next.add(collapseKey); // collapse
          }
        }
        // Also collapse any plugin response sections when focusing on a new request
        for (const section of pluginResponseSections) {
          next.add(`${activeTabId}:plugin:${section.id}`);
        }
        return next;
      });
    } else if (changedKey !== null) {
      // Single section — just make sure it's expanded
      setCollapsedSections((prev) => {
        const collapseKey = `${activeTabId}:${changedKey}`;
        if (!prev.has(collapseKey)) return prev;
        const next = new Set(prev);
        next.delete(collapseKey);
        return next;
      });
    }

    // Snapshot current docs for next comparison
    const snapshot: Record<number, any> = {};
    for (const key of currentKeys) {
      snapshot[key] = tabSections[key]?.responseDoc;
    }
    prevSectionDocsRef.current[activeTabId] = snapshot;
  }, [activeTabId, tabSections]);

  // Latest response — most recently updated section
  const latestResponse = useMemo(() => {
    if (sectionResponses.length === 0) return null;
    return sectionResponses[sectionResponses.length - 1].response;
  }, [sectionResponses]);

  const responseDoc = latestResponse?.responseDoc ?? null;
  const error = latestResponse?.error ?? null;

  // Extract status info from response document attrs for top bar
  const statusInfo = useMemo(() => {
    if (!responseDoc?.attrs) return null;
    return {
      statusCode: responseDoc.attrs.statusCode,
      statusMessage: responseDoc.attrs.statusMessage,
      elapsedTime: responseDoc.attrs.elapsedTime,
      wsId: responseDoc.attrs.wsId,
      grpcId: responseDoc.attrs.grpcId,
      url: responseDoc.attrs.url,
      requestMeta: responseDoc.attrs.requestMeta,
      protocol: responseDoc.attrs.protocol,
      sectionIndex: responseDoc.attrs.sectionIndex,
      sectionColorIndex: responseDoc.attrs.sectionColorIndex,
      sectionLabel: responseDoc.attrs.sectionLabel,
    };
  }, [responseDoc]);

  const isWssOrGrpc = statusInfo && (statusInfo.protocol === "wss" || statusInfo.protocol === "grpc");

  // Track live WSS connection state for the top bar status tag
  const [wsConnectedIds, setWsConnectedIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    const electron = (window as any).electron;
    const listen = electron?.request?.listenSecure ?? electron?.request?.listen;
    if (!listen) return;
    const offOpen = listen('ws-open', (_e: any, d: any) => {
      if (d?.wsId) setWsConnectedIds((s) => { const n = new Set(s); n.add(d.wsId); return n; });
    });
    const offClose = listen('ws-close', (_e: any, d: any) => {
      if (d?.wsId) setWsConnectedIds((s) => { const n = new Set(s); n.delete(d.wsId); return n; });
    });
    const offError = listen('ws-error', (_e: any, d: any) => {
      if (d?.wsId && d?.code !== 'CLEANUP_WARNING') setWsConnectedIds((s) => { const n = new Set(s); n.delete(d.wsId); return n; });
    });
    return () => { offOpen?.(); offClose?.(); offError?.(); };
  }, []);
  const isSuccess =
    statusInfo && typeof statusInfo.statusCode === "number" && statusInfo.statusCode >= 200 && statusInfo.statusCode < 300;
  const isError =
    statusInfo &&
    ((typeof statusInfo.statusCode === "number" && statusInfo.statusCode >= 400) ||
      (isWssOrGrpc && !isSuccess));

  const hasPluginResults = pluginResponseSections.length > 0;
  // Whether this tab has more than one request-separator section. `latestResponse`
  // is keyed off the highest sectionIndex only, so on a multi-section Run All, an
  // error on ANY single section (not necessarily the last-touched one) must not be
  // allowed to hide every other section's already-successful response, or take over
  // the whole panel with the single-response error overlay below.
  const isMultiSection = sectionResponses.length > 1;
  const anySectionHasContentOrError = sectionResponses.some(
    (s) => s.response.responseDoc || s.response.error
  );
  // Plugin sections (e.g. stitch results) are shown regardless of the HTTP loading state —
  // isLoading only reflects individual request execution, not the plugin's own state.
  const showContent = hasPluginResults || (!isLoading && (
    isMultiSection ? anySectionHasContentOrError : (!error && !!responseDoc)
  ));
  const showEmpty = !isLoading && !hasPluginResults && (
    isMultiSection ? !anySectionHasContentOrError : (!error && !responseDoc)
  );
  // The full-panel "Unable to Complete Request" overlay only makes sense when the
  // whole panel legitimately IS that one failed request. For a multi-section file,
  // each section renders its own inline error in the stacked list below instead —
  // see the sections.map() error branch.
  const showError = !isLoading && !!error && !isMultiSection;
  // Only show the "Executing request…" spinner when plugin sections aren't occupying the panel.
  const showLoadingSpinner = isLoading && !hasPluginResults;

  const containerRef = useRef<HTMLDivElement>(null);

  // --- Unified find for response panel ---
  const [showResponseFind, setShowResponseFind] = useState(false);
  const [responseFindTerm, setResponseFindTerm] = useState("");
  const [responseMatchCase, setResponseMatchCase] = useState(false);
  const [responseMatchWholeWord, setResponseMatchWholeWord] = useState(false);
  const [responseUseRegex, setResponseUseRegex] = useState(false);
  const [responseMultiline, setResponseMultiline] = useState(false);
  const [responseCurrentMatch, setResponseCurrentMatch] = useState(-1);
  const responseFindInputRef = useRef<HTMLTextAreaElement>(null);

  type ResponseMatch = { cmView: CMEditorView; from: number; to: number };
  const [responseMatches, setResponseMatches] = useState<ResponseMatch[]>([]);

  // Collect all visible CM views in the response panel
  const getResponseCmViews = useCallback((): CMEditorView[] => {
    const el = containerRef.current;
    if (!el) return [];
    const views: CMEditorView[] = [];
    const cmEditors = el.querySelectorAll('.cm-editor');
    for (const cmEl of cmEditors) {
      const htmlEl = cmEl as HTMLElement & { cmView?: CMEditorView };
      if (htmlEl.offsetParent === null) continue;
      if (htmlEl.cmView) views.push(htmlEl.cmView);
    }
    return views;
  }, []);

  // Build matches across all CM views in the response panel
  const recalcResponseMatches = useCallback(() => {
    if (!responseFindTerm) {
      setResponseMatches([]);
      setResponseCurrentMatch(-1);
      // Clear all highlights
      for (const cmView of getResponseCmViews()) {
        cmView.dispatch({
          effects: unifiedSearchHighlight.of({ ranges: [], currentIndex: -1 }),
        });
      }
      return;
    }

    let rawPattern = responseUseRegex ? responseFindTerm : escapeRegExp(responseFindTerm);
    if (responseMatchWholeWord) rawPattern = `\\b${rawPattern}\\b`;
    const flags = (responseMatchCase ? "g" : "gi") + (responseMultiline ? "m" : "");
    let regex: RegExp;
    try {
      regex = new RegExp(rawPattern, flags);
    } catch {
      setResponseMatches([]);
      setResponseCurrentMatch(-1);
      return;
    }

    const allMatches: ResponseMatch[] = [];
    const cmViews = getResponseCmViews();

    for (const cmView of cmViews) {
      const text = cmView.state.doc.toString();
      regex.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(text)) !== null) {
        allMatches.push({ cmView, from: m.index, to: m.index + m[0].length });
        if (m.index === regex.lastIndex) regex.lastIndex++;
      }
    }

    setResponseMatches(allMatches);
    setResponseCurrentMatch(allMatches.length > 0 ? 0 : -1);

    // Dispatch highlights per CM view
    const grouped = new Map<CMEditorView, Array<{ from: number; to: number; globalIdx: number }>>();
    allMatches.forEach((match, idx) => {
      let group = grouped.get(match.cmView);
      if (!group) { group = []; grouped.set(match.cmView, group); }
      group.push({ from: match.from, to: match.to, globalIdx: idx });
    });

    for (const cmView of cmViews) {
      const group = grouped.get(cmView);
      if (!group) {
        cmView.dispatch({ effects: unifiedSearchHighlight.of({ ranges: [], currentIndex: -1 }) });
      } else {
        const currentGlobalIdx = allMatches.length > 0 ? 0 : -1;
        const localCurrentIdx = group.findIndex(g => g.globalIdx === currentGlobalIdx);
        cmView.dispatch({
          effects: unifiedSearchHighlight.of({
            ranges: group.map(g => ({ from: g.from, to: g.to })),
            currentIndex: localCurrentIdx,
          }),
        });
      }
    }
  }, [responseFindTerm, responseMatchCase, responseMatchWholeWord, responseUseRegex, responseMultiline, getResponseCmViews]);

  useEffect(() => {
    recalcResponseMatches();
  }, [responseFindTerm, responseMatchCase, responseMatchWholeWord, responseUseRegex, responseMultiline]);

  const navigateResponseMatch = useCallback((matchIndex: number) => {
    if (matchIndex < 0 || matchIndex >= responseMatches.length) return;
    const match = responseMatches[matchIndex];
    setResponseCurrentMatch(matchIndex);

    // Select in the CM view (don't focus — keep focus in find input)
    match.cmView.dispatch({
      selection: { anchor: match.from, head: match.to },
      scrollIntoView: true,
    });

    // Scroll the CM editor's parent into view
    const cmDom = match.cmView.dom.closest('.cm-editor') as HTMLElement | null;
    if (cmDom) cmDom.scrollIntoView({ block: "nearest", behavior: "smooth" });

    // Update highlights to show current match
    const cmViews = getResponseCmViews();
    const grouped = new Map<CMEditorView, Array<{ from: number; to: number; globalIdx: number }>>();
    responseMatches.forEach((m, idx) => {
      let group = grouped.get(m.cmView);
      if (!group) { group = []; grouped.set(m.cmView, group); }
      group.push({ from: m.from, to: m.to, globalIdx: idx });
    });

    for (const cmView of cmViews) {
      const group = grouped.get(cmView);
      if (!group) {
        cmView.dispatch({ effects: unifiedSearchHighlight.of({ ranges: [], currentIndex: -1 }) });
      } else {
        const localCurrentIdx = group.findIndex(g => g.globalIdx === matchIndex);
        cmView.dispatch({
          effects: unifiedSearchHighlight.of({
            ranges: group.map(g => ({ from: g.from, to: g.to })),
            currentIndex: localCurrentIdx,
          }),
        });
      }
    }
  }, [responseMatches, getResponseCmViews]);

  const closeResponseFind = useCallback(() => {
    setShowResponseFind(false);
    setResponseFindTerm("");
    setResponseMatches([]);
    setResponseCurrentMatch(-1);
    for (const cmView of getResponseCmViews()) {
      cmView.dispatch({
        effects: unifiedSearchHighlight.of({ ranges: [], currentIndex: -1 }),
      });
    }
  }, [getResponseCmViews]);

  // Intercept Cmd+F / Ctrl+F to open unified find in response panel
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'f') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setShowResponseFind(true);
        setTimeout(() => responseFindInputRef.current?.focus(), 50);
      }
      if (e.key === 'Escape' && showResponseFind) {
        e.stopPropagation();
        e.stopImmediatePropagation();
        closeResponseFind();
      }
    };

    // Use capture phase so we intercept before CodeMirror's own Mod-f handler
    el.addEventListener('keydown', handleKeyDown, true);
    return () => el.removeEventListener('keydown', handleKeyDown, true);
  }, [showResponseFind, closeResponseFind]);

  return (
    <NoGlobalSearchContext.Provider value={true}>
    <div
      ref={containerRef}
      className="h-full bg-bg flex flex-col response-panel-root"
      tabIndex={-1}
    >
      {/* Sticky top bar — only rendered when there is something to show */}
      {(isLoading || showError || (showContent && statusInfo && (statusInfo.protocol === "wss" || statusInfo.protocol === "ws") && statusInfo.wsId)) && <div className="flex items-center h-10 border-b border-border px-3 flex-shrink-0 bg-bg gap-3 font-mono text-sm">
        {/* Loading indicator */}
        {isLoading && (
          <span className="text-comment text-xs">Loading...</span>
        )}

        {/* Error */}
        {showError && (
          <>
            <div className="size-2 rounded-full bg-red-500" />
            <span className="text-red-500 font-semibold text-xs">Failed</span>
          </>
        )}

        {/* WSS connection status */}
        {showContent && statusInfo && (statusInfo.protocol === "wss" || statusInfo.protocol === "ws") && statusInfo.wsId && (
          <div className="flex items-center space-x-2 flex-shrink-0">
            <div className={`size-2 rounded-full ${wsConnectedIds.has(statusInfo.wsId) ? 'bg-green-500' : 'bg-border'}`} />
            <span className="font-bold font-mono text-xs">
              {wsConnectedIds.has(statusInfo.wsId) ? 'Connected' : 'Disconnected'}
            </span>
          </div>
        )}
      </div>}

      {/* An old version opened from Commit History (#641): say where these responses came from */}
      {oldVersion && activeTabId && hasAnyResponse(responses[activeTabId]) && (
        <div className="px-3 py-1 border-b border-border bg-accent/10 text-[11px] text-comment flex items-center gap-1.5 flex-shrink-0 min-w-0">
          <GitCommitHorizontal size={12} className="text-accent flex-shrink-0" />
          <span className="truncate">
            Old version at <span className="font-mono text-accent">{oldVersion.shortHash}</span>, sent to today&apos;s API with the current environment.
            Open <span className="text-text">Compare</span> to see it next to the current file.
          </span>
        </div>
      )}

      {/* Hidden — mounts SendRequestButton for Cmd+Enter hotkey registration */}
      {isVoidFile && <div className="hidden"><SendRequestButton /></div>}

      {/* Find bar */}
      {showResponseFind && (
        <div className="px-2 py-1 border-b border-border bg-panel flex-shrink-0">
          <SearchPanelView
            findValue={responseFindTerm}
            replaceValue=""
            matchCase={responseMatchCase}
            matchWholeWord={responseMatchWholeWord}
            useRegex={responseUseRegex}
            multiline={responseMultiline}
            showReplace={false}
            navDisabled={responseMatches.length === 0}
            replaceDisabled={true}
            autoFocus
            findInputRef={responseFindInputRef}
            status={
              responseFindTerm && responseMatches.length > 0
                ? `${responseCurrentMatch + 1} of ${responseMatches.length}`
                : responseFindTerm
                  ? "No results"
                  : undefined
            }
            onFindChange={setResponseFindTerm}
            onReplaceChange={() => {}}
            onToggleMatchCase={() => setResponseMatchCase(v => !v)}
            onToggleMatchWholeWord={() => setResponseMatchWholeWord(v => !v)}
            onToggleRegex={() => setResponseUseRegex(v => !v)}
            onToggleMultiline={() => setResponseMultiline(v => !v)}
            onFindNext={() => {
              if (responseMatches.length > 0)
                navigateResponseMatch((responseCurrentMatch + 1) % responseMatches.length);
            }}
            onFindPrevious={() => {
              if (responseMatches.length > 0)
                navigateResponseMatch((responseCurrentMatch - 1 + responseMatches.length) % responseMatches.length);
            }}
            onClose={closeResponseFind}
            onReplace={() => {}}
            onReplaceAll={() => {}}
          />
        </div>
      )}

      {/* Batch execution summary ("Run All") — stays visible during and after completion */}
      {activeTabId && activeBatchProgress && (
        <BatchExecutionSummary
          progress={activeBatchProgress}
          onDismiss={() => clearBatchProgress(activeTabId)}
        />
      )}

      {/* Data run ("Run All" over a data block) — picks the row shown below */}
      {activeTabId && dataRuns[activeTabId] && <DataRunBar tabId={activeTabId} />}

      {/* Content area */}
      <div className="flex-1 min-h-0 relative overflow-x-hidden">
        {/* Loading indicator — only when plugin sections are not occupying the panel */}
        {showLoadingSpinner && (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="flex flex-col items-center gap-3">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-text" />
              <div className="text-comment text-sm">Executing request...</div>
            </div>
          </div>
        )}

        {/* Error message */}
        {showError && (
          <div className="absolute inset-0 flex items-center justify-center px-8 py-8 overflow-auto">
            <div className="max-w-2xl w-full">
              <div className="bg-editor border border-red-500/20 rounded-lg p-6">
                <div className="flex items-start gap-4">
                  <div className="flex-shrink-0">
                    <svg className="w-8 h-8 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                      />
                    </svg>
                  </div>
                  <div className="flex-1 min-w-0">
                    <h3 className="text-lg font-semibold text-red-500 mb-3">Unable to Complete Request</h3>
                    <div className="text-text text-sm space-y-2 whitespace-pre-wrap font-mono">{error}</div>
                    <div className="mt-6 pt-4 border-t border-border">
                      <p className="text-xs text-comment mb-2 font-semibold">Troubleshooting tips:</p>
                      <ul className="text-xs text-comment space-y-1 list-disc list-inside">
                        <li>Verify the URL is correct and accessible</li>
                        <li>Check your network connection</li>
                        {statusInfo?.protocol !== "grpc" && statusInfo?.protocol !== "wss" && (
                          <li>Ensure the HTTP method is appropriate for the endpoint</li>
                        )}
                        <li>Review headers and authentication settings</li>
                      </ul>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Empty state — when no response or stitch results */}
        {showEmpty && (
          <div className="absolute  ml-2 inset-0 flex items-center justify-center px-4">
            <div className="text-comment text-center">
              Press{" "}
              <kbd className="px-1 py-0.5 bg-active rounded text-xs">
                {navigator?.userAgent?.toLowerCase().includes("mac") ? "⌘↵" : "Ctrl+Enter"}
              </kbd>{" "}
              to execute a request and see the response here.
            </div>
          </div>
        )}

        {/* Stitch results now appear as response panel sections (no longer overlay) */}
        {/* Stacked response viewers — one per section, scrollable */}
        <div
          className="h-full min-h-0 min-w-0 overflow-hidden bg-editor"
          style={{
            visibility: showContent ? "visible" : "hidden",
            pointerEvents: showContent ? "auto" : "none",
          }}
        >
          {Array.from(new Set([
            ...cachedResponseTabIds,
            ...(activeTabId && hasPluginResults ? [activeTabId] : []),
          ])).map((tabId) => {
            const tabIsActive = tabId === activeTabId;
            const tabSectionData = responses[tabId];

            const sections = Object.entries(tabSectionData || {})
              .map(([key, resp]) => ({ sectionIndex: Number(key), response: resp }))
              // Include error-only sections (no responseDoc) too — otherwise a
              // section that failed with e.g. an unresolved-variable error just
              // silently disappears from the stacked list instead of showing
              // its own error inline. See the error branch in sections.map() below.
              .filter((s) => s.response?.responseDoc || s.response?.error)
              .sort((a, b) => a.sectionIndex - b.sectionIndex);

            return (
              <div
                key={tabId}
                className="h-full min-h-0 min-w-0"
                style={{ display: tabIsActive ? "block" : "none" }}
              >
                {sections.length === 1 && !(tabIsActive && hasPluginResults) ? (() => {
                  const singleDoc = sections[0].response.responseDoc;
                  const singleStatus = singleDoc?.attrs?.statusCode;
                  const singleStatusMsg = singleDoc?.attrs?.statusMessage;
                  const singleLabel = singleDoc?.attrs?.sectionLabel;
                  const singleColorIndex = singleDoc?.attrs?.sectionColorIndex ?? 0;
                  const singleUrl = singleDoc?.attrs?.url;
                  const singleElapsed = singleDoc?.attrs?.elapsedTime;
                  const singleTimestamp = sections[0].response.timestamp;
                  const singleBorderColor = getSectionBorderColor(singleColorIndex);
                  // A lone request (no request separator) has no section, so no section line either
                  const singleHasSection = sections[0].sectionIndex > 0 || Boolean(singleLabel);

                  return (
                    // Single response
                    <div className="h-full min-h-0 min-w-0 flex flex-col" style={singleHasSection ? { borderLeft: `3px solid ${singleBorderColor}` } : undefined}>
                      {/* Section header with status + search */}
                      <div
                        className="flex min-w-0 items-center gap-2 overflow-hidden px-3 py-1.5 border-b border-border bg-bg flex-shrink-0"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                          <UrlHover url={singleUrl}>
                          <div
                            className="size-2 rounded-full flex-shrink-0"
                            style={{
                              backgroundColor: singleStatus >= 200 && singleStatus < 300
                                ? "var(--success, #4ade80)"
                                : singleStatus >= 400
                                  ? "var(--error, #f87171)"
                                  : "var(--warning, #facc15)",
                            }}
                          />
                          <span className="font-mono text-xs font-bold flex-shrink-0 whitespace-nowrap">
                            {singleStatus} {singleStatusMsg}
                          </span>
                          {singleElapsed != null && (
                            <span className="text-comment text-xs font-mono flex-shrink-0">
                              {singleElapsed < 1000 ? `${Math.round(singleElapsed)}ms` : `${(singleElapsed / 1000).toFixed(1)}s`}
                            </span>
                          )}
                          {/* No label without a request separator — a lone request has no section name */}
                          {singleLabel && (
                            <span
                              className="text-xs font-semibold uppercase flex-shrink-0"
                              style={{ color: singleBorderColor, letterSpacing: "0.5px" }}
                            >
                              {singleLabel}
                            </span>
                          )}
                          </UrlHover>
                          <span className="flex-1" />
                          {singleTimestamp && (
                            <Tip label={formatAbsoluteTime(singleTimestamp)} side="bottom">
                              <span className="text-comment text-[10px] flex-shrink-0 opacity-60 cursor-default">
                                {formatRelativeTime(singleTimestamp)}
                              </span>
                            </Tip>
                          )}
                        </div>
                        <div className="flex flex-shrink-0 items-center gap-2">
                          <SectionHeaderActions tabId={tabId} sectionIndex={sections[0].sectionIndex} size={13} showJump={false} />
                          <Tip label="Find (⌘F)" side="bottom">
                            <button
                              className="p-1 text-comment hover:text-text transition-colors rounded flex-shrink-0"
                              onClick={() => {
                                setShowResponseFind(true);
                                setTimeout(() => responseFindInputRef.current?.focus(), 50);
                              }}
                            >
                              <Search size={14} />
                            </button>
                          </Tip>
                          <Tip label="Expand all nodes" side="bottom">
                            <button
                              className="p-1 text-comment hover:text-text transition-colors rounded flex-shrink-0"
                              onClick={() => viewerRefs.current.get(`${tabId}:0`)?.expandAll()}
                            >
                              <ChevronsUpDown size={13} />
                            </button>
                          </Tip>
                          <Tip label="Collapse all nodes" side="bottom">
                            <button
                              className="p-1 text-comment hover:text-text transition-colors rounded flex-shrink-0"
                              onClick={() => viewerRefs.current.get(`${tabId}:0`)?.collapseAll()}
                            >
                              <ChevronsDownUp size={13} />
                            </button>
                          </Tip>
                        </div>
                      </div>
                      {compareOpen[runKey(tabId, sections[0].sectionIndex, sectionIds)] && (
                        <div className="flex-1 min-h-0 min-w-0 overflow-hidden">
                          <ResponseDiffView runKey={runKey(tabId, sections[0].sectionIndex, sectionIds)} fill />
                        </div>
                      )}
                      {/* Kept mounted (just hidden) while comparing, so its scroll and node state survive. */}
                      <div
                        className="flex-1 min-h-0 min-w-0 ml-2 overflow-hidden"
                        style={compareOpen[runKey(tabId, sections[0].sectionIndex, sectionIds)] ? { display: "none" } : undefined}
                      >
                        <ResponseViewer
                          ref={(handle) => {
                            if (handle) viewerRefs.current.set(`${tabId}:0`, handle);
                            else viewerRefs.current.delete(`${tabId}:0`);
                          }}
                          tabId={tabId}
                          sectionIndex={sections[0].sectionIndex}
                          content={sections[0].response.responseDoc}
                          preferredActiveNode={getActiveResponseNodeForTab(tabId)}
                          onActiveNodeChange={getNodeChangeCallback(tabId)}
                          panelScrollTop={getResponsePanelScrollForTab(tabId)}
                          onPanelScrollChange={getPanelScrollCallback(tabId)}
                          nodeScrollPositions={getResponseNodeScrollsForTab(tabId)}
                          onNodeScrollChange={getNodeScrollCallback(tabId)}
                          isActive={tabIsActive}
                        />
                      </div>
                    </div>
                  );
                })() : (
                  // Multiple responses — sticky toolbar + scrollable sections
                  <div className="h-full min-h-0 min-w-0 flex flex-col">
                    {/* Sticky toolbar — search then expand/collapse all requests */}
                    {sections.length > 1 && (
                      <div className="flex items-center justify-end gap-1 px-2 py-1 border-b border-border bg-bg flex-shrink-0">
                        <Tip label="Find (⌘F)" side="bottom">
                          <button
                            className="p-1.5 text-comment hover:text-text transition-colors rounded"
                            onClick={() => {
                              setShowResponseFind(true);
                              setTimeout(() => responseFindInputRef.current?.focus(), 50);
                            }}
                          >
                            <Search size={13} />
                          </button>
                        </Tip>
                        <Tip label="Expand all requests" side="bottom">
                          <button
                            className="p-1.5 text-comment hover:text-text transition-colors rounded"
                            onClick={() => activeTabId && expandAllSections(activeTabId, sections.map((s) => s.sectionIndex))}
                          >
                            <ChevronsUpDown size={13} />
                          </button>
                        </Tip>
                        <Tip label="Collapse all requests" side="bottom">
                          <button
                            className="p-1.5 text-comment hover:text-text transition-colors rounded"
                            onClick={() => activeTabId && collapseAllSections(activeTabId, sections.map((s) => s.sectionIndex))}
                          >
                            <ChevronsDownUp size={13} />
                          </button>
                        </Tip>
                      </div>
                    )}
                    <div className="flex-1 min-h-0 overflow-y-auto">
                      {tabIsActive && pluginResponseSections.map((section) => {
                        const collapseKey = `${tabId}:plugin:${section.id}`;
                        const SectionComponent = section.component;
                        return (
                          <div
                            key={section.id}
                            className="min-w-0"
                            style={{ borderLeft: "3px solid var(--accent, #7c3aed)" }}
                          >
                            <div
                              className="flex min-w-0 items-center gap-2 overflow-hidden px-3 py-1.5 border-b border-border bg-bg cursor-pointer hover:bg-active transition-colors select-none"
                              onClick={() => toggleSectionCollapse(tabId, `plugin:${section.id}`)}
                            >
                              {collapsedSections.has(collapseKey)
                                ? <ChevronRight size={14} className="text-comment flex-shrink-0" />
                                : <ChevronDown size={14} className="text-comment flex-shrink-0" />
                              }
                              <div className="size-2 rounded-full flex-shrink-0 bg-success" />
                              <span className="font-mono text-xs font-bold">{section.label}</span>
                              <span
                                className="text-xs font-semibold uppercase flex-shrink-0"
                                style={{ color: "var(--accent, #7c3aed)", letterSpacing: "0.5px" }}
                              >
                                RESULTS
                              </span>
                            </div>
                            {!collapsedSections.has(collapseKey) && (
                              <div className="ml-2 min-w-0 bg-editor">
                                <SectionComponent tabId={tabId} embedded />
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {sections.map(({ sectionIndex, response }) => {
                        const doc = response.responseDoc;
                        // response.sectionColorIndex/sectionLabel (set by getSectionLabelAndColorByIndex
                        // at error time) cover the case where there's no responseDoc to read
                        // doc.attrs.* from at all — e.g. an unresolved-variable error.
                        const colorIndex = doc?.attrs?.sectionColorIndex ?? response.sectionColorIndex ?? sectionIndex;
                        const label = doc?.attrs?.sectionLabel ?? response.sectionLabel;
                        const status = doc?.attrs?.statusCode;
                        const statusMsg = doc?.attrs?.statusMessage;
                        const elapsed = doc?.attrs?.elapsedTime;
                        const timestamp = response.timestamp;
                        const borderColor = getSectionBorderColor(colorIndex);

                        const isCollapsed = collapsedSections.has(`${tabId}:${sectionIndex}`);

                        // Section failed before a response document existed at all (e.g. an
                        // unresolved-variable error) — no status/label/url to show, since those
                        // all come from a successful response's attrs. Render a compact,
                        // section-scoped error card instead of the normal status header, rather
                        // than crashing/blanking on a null doc or (the bug this fixes) letting
                        // the full-panel overlay elsewhere hide every other section to show this
                        // one error.
                        if (!doc && response.error) {
                          return (
                            <div
                              key={sectionIndex}
                              className="min-w-0"
                              style={{ borderLeft: `3px solid ${borderColor}` }}
                            >
                              <div
                                className="flex min-w-0 items-center gap-2 overflow-hidden px-3 py-1.5 border-b border-border bg-bg cursor-pointer hover:bg-active transition-colors select-none"
                                onClick={() => toggleSectionCollapse(tabId, sectionIndex)}
                              >
                                {isCollapsed
                                  ? <ChevronRight size={14} className="text-comment flex-shrink-0" />
                                  : <ChevronDown size={14} className="text-comment flex-shrink-0" />
                                }
                                <div className="size-2 rounded-full flex-shrink-0" style={{ backgroundColor: "var(--error, #f87171)" }} />
                                <span className="font-mono text-xs font-bold text-red-500">Error</span>
                                <span
                                  className="text-xs font-semibold uppercase flex-shrink-0"
                                  style={{ color: borderColor, letterSpacing: "0.5px" }}
                                >
                                  {label || `Request ${sectionIndex + 1}`}
                                </span>
                                {timestamp && (
                                  <Tip label={formatAbsoluteTime(timestamp)} side="bottom">
                                    <span className="text-comment text-[10px] flex-shrink-0 opacity-60 cursor-default ml-auto">
                                      {formatRelativeTime(timestamp)}
                                    </span>
                                  </Tip>
                                )}
                                <span className={timestamp ? "flex flex-shrink-0 items-center gap-2" : "flex flex-shrink-0 items-center gap-2 ml-auto"}>
                                  <SectionHeaderActions tabId={tabId} sectionIndex={sectionIndex} showJump={sections.length > 1} />
                                </span>
                              </div>
                              {!isCollapsed && (
                                <div className="ml-2 px-3 py-3">
                                  <div className="flex items-start gap-3">
                                    <svg className="w-5 h-5 text-red-500 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                                    </svg>
                                    <div className="flex-1 min-w-0">
                                      <h4 className="text-sm font-semibold text-red-500 mb-1">Unable to Complete Request</h4>
                                      <div className="text-text text-xs whitespace-pre-wrap font-mono">{response.error}</div>
                                    </div>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        }

                        return (
                          <div
                            key={sectionIndex}
                            className="min-w-0"
                            style={{ borderLeft: `3px solid ${borderColor}` }}
                          >
                            {/* Section header — clickable to collapse/expand */}
                            <div
                              className="flex min-w-0 items-center gap-2 overflow-hidden px-3 py-1.5 border-b border-border bg-bg cursor-pointer hover:bg-active transition-colors select-none"
                              onClick={() => toggleSectionCollapse(tabId, sectionIndex)}
                            >
                              <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                                {isCollapsed
                                  ? <ChevronRight size={14} className="text-comment flex-shrink-0" />
                                  : <ChevronDown size={14} className="text-comment flex-shrink-0" />
                                }
                                <UrlHover url={doc?.attrs?.url}>
                                <div
                                  className="size-2 rounded-full flex-shrink-0"
                                  style={{
                                    backgroundColor: status >= 200 && status < 300
                                      ? "var(--success, #4ade80)"
                                      : status >= 400
                                        ? "var(--error, #f87171)"
                                        : "var(--warning, #facc15)",
                                  }}
                                />
                                <span className="font-mono text-xs font-bold flex-shrink-0 whitespace-nowrap">
                                  {status} {statusMsg}
                                </span>
                                {elapsed != null && (
                                  <span className="text-comment text-xs font-mono flex-shrink-0">
                                    {elapsed < 1000 ? `${Math.round(elapsed)}ms` : `${(elapsed / 1000).toFixed(1)}s`}
                                  </span>
                                )}
                                <span
                                  className="text-xs font-semibold uppercase flex-shrink-0"
                                  style={{ color: borderColor, letterSpacing: "0.5px" }}
                                >
                                  {label || "Request"}
                                </span>
                                </UrlHover>
                                <span className="flex-1" />
                                {timestamp && (
                                  <Tip label={formatAbsoluteTime(timestamp)} side="bottom">
                                    <span className="text-comment text-[10px] flex-shrink-0 opacity-60 cursor-default">
                                      {formatRelativeTime(timestamp)}
                                    </span>
                                  </Tip>
                                )}
                              </div>
                              {/* These act on this section's ResponseViewer instance, which
                                  only exists while the section is expanded (see the
                                  conditional render below) — visible-but-inert while
                                  collapsed was the bug: the ref lookup would silently miss,
                                  so search/expand-all/collapse-all did nothing. */}
                              <div className="flex flex-shrink-0 items-center gap-2">
                                <SectionHeaderActions tabId={tabId} sectionIndex={sectionIndex} showJump={sections.length > 1} />
                              {!isCollapsed && (
                                <>
                                  <Tip label="Find in this response" side="bottom">
                                    <button
                                      className="p-1 text-comment hover:text-text transition-colors rounded flex-shrink-0"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setShowResponseFind(true);
                                        setTimeout(() => responseFindInputRef.current?.focus(), 50);
                                      }}
                                    >
                                      <Search size={12} />
                                    </button>
                                  </Tip>
                                  <Tip label="Expand all nodes" side="bottom">
                                    <button
                                      className="p-1 text-comment hover:text-text transition-colors rounded flex-shrink-0"
                                      onClick={(e) => { e.stopPropagation(); viewerRefs.current.get(`${tabId}:${sectionIndex}`)?.expandAll(); }}
                                    >
                                      <ChevronsUpDown size={12} />
                                    </button>
                                  </Tip>
                                  <Tip label="Collapse all nodes" side="bottom">
                                    <button
                                      className="p-1 text-comment hover:text-text transition-colors rounded flex-shrink-0"
                                      onClick={(e) => { e.stopPropagation(); viewerRefs.current.get(`${tabId}:${sectionIndex}`)?.collapseAll(); }}
                                    >
                                      <ChevronsDownUp size={12} />
                                    </button>
                                  </Tip>
                                </>
                              )}
                              </div>
                            </div>
                            {/* Response content — hidden when collapsed */}
                            {!isCollapsed && compareOpen[runKey(tabId, sectionIndex, sectionIds)] && (
                              <ResponseDiffView runKey={runKey(tabId, sectionIndex, sectionIds)} />
                            )}
                            {!isCollapsed && (
                              <div
                                className="flex-1 min-h-0 min-w-0 ml-2 overflow-hidden"
                                style={compareOpen[runKey(tabId, sectionIndex, sectionIds)] ? { display: "none" } : undefined}
                              >
                                <ResponseViewer
                                  ref={(handle) => {
                                    if (handle) viewerRefs.current.set(`${tabId}:${sectionIndex}`, handle);
                                    else viewerRefs.current.delete(`${tabId}:${sectionIndex}`);
                                  }}
                                  tabId={tabId}
                                  sectionIndex={sectionIndex}
                                  content={doc}
                                  preferredActiveNode={getActiveResponseNodeForTab(tabId)}
                                  onActiveNodeChange={getNodeChangeCallback(tabId)}
                                  isActive={tabIsActive}
                                />
                              </div>

                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
    </NoGlobalSearchContext.Provider>
  );
}
