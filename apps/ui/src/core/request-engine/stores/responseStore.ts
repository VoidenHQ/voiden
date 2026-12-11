import { create } from 'zustand';
import { persist } from "zustand/middleware";
import { useResponseRunsStore } from "./responseRunsStore";
import { useDataRunStore } from "./dataRunStore";

export type ResponseNodeType =
  | "response-body"
  | "response-headers"
  | "request-headers"
  | "request-headers-security"
  | "request-body-sent"
  | "assertion-results"
  | "openapi-validation-results"
  | "script-assertion-results"
  | "";

interface SectionResponse {
  /** Response document (Voiden JSON) */
  responseDoc: any;

  /** Markdown representation of response */
  responseMarkdown: string | null;

  /** Error state for this section */
  error: string | null;

  /** Timestamp when the response was received */
  timestamp: number;

  /**
   * Section label/colorIndex, for when there's an error and no responseDoc
   * to read doc.attrs.sectionLabel/sectionColorIndex from (those are only
   * ever set on a successful response). Passed in by the caller at error
   * time — see getSectionLabelAndColorByIndex — so the response panel can
   * still show the real request name instead of falling back to "Request N".
   */
  sectionLabel?: string;
  sectionColorIndex?: number;
}

/** Legacy single-response format (for backward compat) */
interface TabResponse {
  responseDoc: any;
  responseMarkdown: string | null;
  error: string | null;
}

/**
 * Per-tab batch execution progress summary for sequential "Run All" runs.
 */
export interface BatchExecutionProgress {
  /** Fixed count of request-bearing sections determined before the run starts. */
  total: number;
  /** Number of counted requests completed so far (succeeded + failed). */
  executed: number;
  /** Number of requests that completed without error and without a 4xx/5xx status. */
  succeeded: number;
  /** Number of requests that threw an error or returned a 4xx/5xx HTTP status. */
  failed: number;
  /** Remaining counted requests yet to complete. */
  pending: number;
  /** Whether the batch run is currently in progress. */
  isRunning: boolean;
}

/**
 * Responses are stored per tab, per section index.
 * When a request from section N completes, it's stored at responses[tabId][sectionIndex].
 * This allows all section responses to be displayed stacked in the response panel.
 */
interface ResponseStore {
  /** Map of tab ID → section index → response data */
  responses: Record<string, Record<number, SectionResponse>>;

  /** Currently active tab ID for display */
  activeTabId: string | null;

  /** Tab ID of the currently executing request (to associate response with correct tab) */
  currentRequestTabId: string | null;

  /** Section index of the currently executing request */
  currentRequestSectionIndex: number | null;

  /** Loading state (global, since only one request can run at a time) */
  isLoading: boolean;

  /** Last active response node per request tab */
  activeResponseNodeByTab: Record<string, ResponseNodeType>;

  /** Response panel outer scrollTop per tab */
  responsePanelScrollByTab: Record<string, number>;

  /** Inner code-scroller positions per response node, grouped by tab */
  responseNodeScrollByTab: Record<string, Record<string, number>>;

  /** Response body editor height per tab */
  responseBodyHeightByTab: Record<string, number>;

  /** Batch execution ("Run All") progress per tab */
  batchProgressByTab: Record<string, BatchExecutionProgress>;

  /** Set response content for a specific tab and section */
  setResponse: (tabId: string, doc: any, markdown: string | null) => void;
  /** Hydrate response content for a tab without mutating loading/request state */
  hydrateResponse: (tabId: string, doc: any, markdown: string | null, timestamp?: number) => void;

  /** Get all section responses for a tab, sorted by section index */
  getResponsesForTab: (tabId: string) => Array<{ sectionIndex: number; response: SectionResponse }>;

  /** Get single response (latest or by section) — backward compat */
  getResponse: (tabId: string) => TabResponse | null;

  /** Clear response for a specific tab */
  clearResponse: (tabId: string) => void;

  /** Clear all responses */
  clearAllResponses: () => void;

  /** Set active tab ID */
  setActiveTabId: (tabId: string | null) => void;

  /** Set the tab ID for the current request */
  setCurrentRequestTabId: (tabId: string | null) => void;

  /**
   * Set the section index of the currently executing request, so that a
   * failure raised before any response comes back (e.g. UnresolvedVariablesError,
   * thrown during variable resolution — before a request is even built) gets
   * attributed to the right section by setError() instead of always falling
   * back to section 0. Callers must set this immediately before invoking
   * requestOrchestrator.executeRequest for a given section.
   */
  setCurrentRequestSectionIndex: (index: number | null) => void;

  /** Set loading state and optionally the requesting tab ID */
  setLoading: (loading: boolean, tabId?: string | null) => void;

  /**
   * Set error state for a specific tab. Optional `meta` carries the failing
   * section's label/colorIndex (from getSectionLabelAndColorByIndex) — an
   * error can happen before any responseDoc exists, so this is the only way
   * the response panel can show the real request name instead of "Request N".
   */
  setError: (tabId: string | null, error: string | null, meta?: { sectionLabel?: string; sectionColorIndex?: number }) => void;

  /** Get current active response (convenience getter) */
  getCurrentResponse: () => TabResponse | null;

  /** Persist currently expanded response node per tab */
  setActiveResponseNodeForTab: (tabId: string, nodeType: ResponseNodeType) => void;

  /** Read persisted response node for a tab */
  getActiveResponseNodeForTab: (tabId: string) => ResponseNodeType | null;

  /** Persist outer response panel scrollTop per tab */
  setResponsePanelScrollForTab: (tabId: string, scrollTop: number) => void;

  /** Read outer response panel scrollTop per tab */
  getResponsePanelScrollForTab: (tabId: string) => number;

  /** Persist inner response-node scrollTop per tab+nodeKey */
  setResponseNodeScrollForTab: (tabId: string, nodeKey: string, scrollTop: number) => void;

  /** Read inner response-node scroll map for a tab */
  getResponseNodeScrollsForTab: (tabId: string) => Record<string, number>;

  /** Persist response body editor height per tab */
  setResponseBodyHeightForTab: (tabId: string, height: number) => void;

  /** Read response body editor height for a tab */
  getResponseBodyHeightForTab: (tabId: string) => number | null;

  /** Initialize batch execution progress counters for a tab before Run All begins. */
  startBatchProgress: (tabId: string, total: number) => void;

  /** Record a single request completion (success or failure) for an active batch run. */
  recordBatchRequestResult: (tabId: string, succeeded: boolean) => void;

  /** Remove a pre-counted section from the batch total when execution finds it isn't a request. */
  excludeBatchRequest: (tabId: string) => void;

  /** Mark an active batch run as finished while keeping its summary counters visible. */
  finishBatchProgress: (tabId: string) => void;

  /** Clear batch execution progress counters for a tab. */
  clearBatchProgress: (tabId: string) => void;
}

/**
 * Extract section index from a response document.
 * Falls back to 0 if not found.
 */
function extractSectionIndex(doc: any): number {
  // Check doc-level attrs
  if (doc?.attrs?.sectionIndex !== undefined) {
    return doc.attrs.sectionIndex;
  }
  // Check inside content for response-doc node
  if (doc?.content) {
    for (const node of doc.content) {
      if (node.type === "response-doc" && node.attrs?.sectionIndex !== undefined) {
        return node.attrs.sectionIndex;
      }
    }
  }
  return 0;
}

/**
 * Get the "latest" response for a tab — the most recently updated section.
 * Used for backward-compat APIs that expect a single response.
 */
function getLatestResponse(sections: Record<number, SectionResponse>): SectionResponse | null {
  const keys = Object.keys(sections).map(Number);
  if (keys.length === 0) return null;
  // Return the response with the highest section index (or just the first)
  const lastKey = Math.max(...keys);
  return sections[lastKey] || null;
}

export const useResponseStore = create<ResponseStore>()(
  persist(
    (set, get) => ({
      responses: {},
      activeTabId: null,
      currentRequestTabId: null,
      currentRequestSectionIndex: null,
      isLoading: false,
      activeResponseNodeByTab: {},
      responsePanelScrollByTab: {},
      responseNodeScrollByTab: {},
      responseBodyHeightByTab: {},
      batchProgressByTab: {},

      setResponse: (tabId, doc, markdown) => {
        const sectionIndex = extractSectionIndex(doc);
        // Keep a snapshot for the response panel's Compare mode.
        useResponseRunsStore.getState().record(tabId, sectionIndex, doc, "live");
        set((state) => ({
          responses: {
            ...state.responses,
            [tabId]: {
              ...(state.responses[tabId] || {}),
              [sectionIndex]: {
                responseDoc: doc,
                responseMarkdown: markdown,
                error: null,
                timestamp: Date.now(),
              },
            },
          },
          isLoading: false,
          currentRequestTabId: null,
          currentRequestSectionIndex: null,
        }));
      },

      hydrateResponse: (tabId, doc, markdown, timestamp) => {
        const sectionIndex = extractSectionIndex(doc);
        useResponseRunsStore.getState().record(tabId, sectionIndex, doc, "file");
        set((state) => ({
          responses: {
            ...state.responses,
            [tabId]: {
              ...(state.responses[tabId] || {}),
              [sectionIndex]: {
                responseDoc: doc,
                responseMarkdown: markdown,
                error: null,
                timestamp: timestamp ?? Date.now(),
              },
            },
          },
        }));
      },

      getResponsesForTab: (tabId) => {
        const state = get();
        const sections = state.responses[tabId];
        if (!sections) return [];
        return Object.entries(sections)
          .map(([key, response]) => ({
            sectionIndex: Number(key),
            response,
          }))
          .sort((a, b) => a.sectionIndex - b.sectionIndex);
      },

      getResponse: (tabId) => {
        const state = get();
        const sections = state.responses[tabId];
        if (!sections) return null;
        return getLatestResponse(sections);
      },

      clearResponse: (tabId) => set((state) => {
        useDataRunStore.getState().clear(tabId);
        const newResponses = { ...state.responses };
        delete newResponses[tabId];
        const newBatch = { ...state.batchProgressByTab };
        delete newBatch[tabId];
        return { responses: newResponses, batchProgressByTab: newBatch };
      }),

      clearAllResponses: () => set({
        responses: {},
        batchProgressByTab: {},
        isLoading: false,
        currentRequestTabId: null,
        currentRequestSectionIndex: null,
      }),

      setActiveTabId: (tabId) => set({ activeTabId: tabId }),

      setCurrentRequestTabId: (tabId) => set({ currentRequestTabId: tabId }),

      setCurrentRequestSectionIndex: (index) => set({ currentRequestSectionIndex: index }),

      setLoading: (loading, tabId) => set((state) => {
        if (!loading || !tabId) {
          return {
            isLoading: loading,
            currentRequestTabId: loading ? (tabId ?? null) : null,
          };
        }
        // Starting a fresh single-request run clears any stale batch summary for this tab.
        const newBatch = { ...state.batchProgressByTab };
        delete newBatch[tabId];
        // ...and the last data run, whose rows the panel would show instead.
        useDataRunStore.getState().clear(tabId);
        return {
          isLoading: true,
          currentRequestTabId: tabId,
          // Clear stale section responses for this tab when a new run starts,
          // so re-running a subset of requests doesn't show leftover old sections.
          responses: { ...state.responses, [tabId]: {} },
          batchProgressByTab: newBatch,
        };
      }),

      setError: (tabId, error, meta) => {
        if (!tabId) {
          set({ isLoading: false, currentRequestTabId: null, currentRequestSectionIndex: null });
          return;
        }

        // Store error in the currently executing section, or section 0
        const sectionIndex = get().currentRequestSectionIndex ?? 0;
        set((state) => ({
          responses: {
            ...state.responses,
            [tabId]: {
              ...(state.responses[tabId] || {}),
              [sectionIndex]: {
                ...(state.responses[tabId]?.[sectionIndex] || { responseDoc: null, responseMarkdown: null }),
                error,
                ...(meta?.sectionLabel !== undefined ? { sectionLabel: meta.sectionLabel } : {}),
                ...(meta?.sectionColorIndex !== undefined ? { sectionColorIndex: meta.sectionColorIndex } : {}),
              },
            },
          },
          isLoading: false,
          currentRequestTabId: null,
          currentRequestSectionIndex: null,
        }));
      },

      getCurrentResponse: () => {
        const state = get();
        if (!state.activeTabId) return null;
        const sections = state.responses[state.activeTabId];
        if (!sections) return null;
        return getLatestResponse(sections);
      },

      setActiveResponseNodeForTab: (tabId, nodeType) =>
        set((state) => ({
          activeResponseNodeByTab: {
            ...state.activeResponseNodeByTab,
            [tabId]: nodeType,
          },
        })),

      getActiveResponseNodeForTab: (tabId) => {
        const state = get();
        return state.activeResponseNodeByTab[tabId] ?? null;
      },

      setResponsePanelScrollForTab: (tabId, scrollTop) =>
        set((state) => ({
          responsePanelScrollByTab: {
            ...state.responsePanelScrollByTab,
            [tabId]: scrollTop,
          },
        })),

      getResponsePanelScrollForTab: (tabId) => {
        const state = get();
        return state.responsePanelScrollByTab[tabId] ?? 0;
      },

      setResponseNodeScrollForTab: (tabId, nodeKey, scrollTop) =>
        set((state) => ({
          responseNodeScrollByTab: {
            ...state.responseNodeScrollByTab,
            [tabId]: {
              ...(state.responseNodeScrollByTab[tabId] || {}),
              [nodeKey]: scrollTop,
            },
          },
        })),

      getResponseNodeScrollsForTab: (tabId) => {
        const state = get();
        return state.responseNodeScrollByTab[tabId] || {};
      },

      setResponseBodyHeightForTab: (tabId, height) =>
        set((state) => ({
          responseBodyHeightByTab: {
            ...state.responseBodyHeightByTab,
            [tabId]: height,
          },
        })),

      getResponseBodyHeightForTab: (tabId) => {
        const state = get();
        return state.responseBodyHeightByTab[tabId] ?? null;
      },

      startBatchProgress: (tabId, total) =>
        set((state) => {
          const safeTotal = Math.max(0, total);
          return {
            batchProgressByTab: {
              ...state.batchProgressByTab,
              [tabId]: {
                total: safeTotal,
                executed: 0,
                succeeded: 0,
                failed: 0,
                pending: safeTotal,
                isRunning: true,
              },
            },
          };
        }),

      recordBatchRequestResult: (tabId, succeeded) =>
        set((state) => {
          const current = state.batchProgressByTab[tabId];
          if (!current) return state;
          const nextExecuted = Math.min(current.total, current.executed + 1);
          const nextSucceeded = current.succeeded + (succeeded ? 1 : 0);
          const nextFailed = current.failed + (succeeded ? 0 : 1);
          const nextPending = Math.max(0, current.total - nextExecuted);
          return {
            batchProgressByTab: {
              ...state.batchProgressByTab,
              [tabId]: {
                ...current,
                executed: nextExecuted,
                succeeded: nextSucceeded,
                failed: nextFailed,
                pending: nextPending,
              },
            },
          };
        }),

      excludeBatchRequest: (tabId) =>
        set((state) => {
          const current = state.batchProgressByTab[tabId];
          if (!current || current.total <= 0) return state;
          const nextTotal = current.total - 1;
          return {
            batchProgressByTab: {
              ...state.batchProgressByTab,
              [tabId]: {
                ...current,
                total: nextTotal,
                executed: Math.min(current.executed, nextTotal),
                pending: Math.max(0, nextTotal - current.executed),
              },
            },
          };
        }),

      finishBatchProgress: (tabId) =>
        set((state) => {
          const current = state.batchProgressByTab[tabId];
          if (!current || !current.isRunning) return state;
          return {
            batchProgressByTab: {
              ...state.batchProgressByTab,
              [tabId]: {
                ...current,
                isRunning: false,
              },
            },
          };
        }),

      clearBatchProgress: (tabId) =>
        set((state) => {
          if (!state.batchProgressByTab[tabId]) return state;
          const next = { ...state.batchProgressByTab };
          delete next[tabId];
          return { batchProgressByTab: next };
        }),
    }),
    {
      name: "response-store-v3",
      partialize: (state) => ({
        activeResponseNodeByTab: state.activeResponseNodeByTab,
        responsePanelScrollByTab: state.responsePanelScrollByTab,
        responseNodeScrollByTab: state.responseNodeScrollByTab,
        responseBodyHeightByTab: state.responseBodyHeightByTab,
      }),
    },
  ),
);
