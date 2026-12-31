/**
 * useSendRestRequest Hook
 *
 * Handles sending HTTP/REST requests from the editor content
 */

import { sectionIdAt, useResponseRunsStore } from "../stores/responseRunsStore";
import { useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import { useGetActiveDocument } from "@/core/documents/hooks";
import { useActiveEnvironment } from "@/core/environment/hooks";
import { showResponsePanel as openResponsePanel } from "../utils/showResponsePanel";
import { useResponseStore } from "../stores/responseStore";
import { mapErrorToMessage } from "../utils/errorMessages";
import { requestOrchestrator, NotARequestError } from "../requestOrchestrator";
import { toast } from "@/core/components/ui/sonner";
import { useVoidenEditorStore } from "@/core/editors/voiden/VoidenEditor";
import { expandLinkedBlocksInDoc, expandLinkedFilesInDoc } from "@/core/editors/voiden/utils/expandLinkedBlocks";
import { dataRowContext, findDataBlockAttrs, loadDocumentDataRows, type DataRowContext } from "../dataRows";
import { useDataRunStore } from "../stores/dataRunStore";
import { UnresolvedVariablesError } from "../utils/collectUnresolvedVariables";
import { getTempOverrides } from "../tempValues";
import { getSectionLabelAndColorByIndex } from "@/core/editors/voiden/extensions/sectionIndicator";
import {
  getExecutableSectionIndices,
  isBatchResponseSuccess,
  splitDocumentIntoSections,
} from "../utils/batchExecution";

export const useSendRestRequest = (_editor: Editor) => {
  // Always use the main VoidenEditor, not the passed editor.
  // This is critical for imported/linked blocks whose editor prop
  // points to the linked block's sub-editor, not the main document.
  const editor = useVoidenEditorStore((state) => state.editor) ?? _editor;
  const { data: activeDocument } = useGetActiveDocument();
  const activeEnv = useActiveEnvironment();
  const abortControllerRef = useRef<AbortController | null>(null);
  const sectionIndexOverrideRef = useRef<number | undefined>(undefined);
  const queryClient = useQueryClient();

  const handleSendError = (
    error: unknown,
    meta?: { sectionLabel?: string; sectionColorIndex?: number }
  ) => {
    if (error instanceof UnresolvedVariablesError) {
      useResponseStore.getState().setError(activeDocument?.id || null, error.message, meta);
      return;
    }

    if (error instanceof Error && error.name === "AbortError") {
      return;
    }

    const friendlyMessage = mapErrorToMessage(error);
    useResponseStore.getState().setError(activeDocument?.id || null, friendlyMessage, meta);
  };

  const showResponsePanel = () => openResponsePanel(queryClient);

  const context = useQuery({
    queryKey: ["request", activeDocument?.id],
    queryFn: async () => {
      abortControllerRef.current = new AbortController();
      // Deferred until executeRequest confirms this section actually built a
      // request — an empty/documentation-only section should never open the
      // response panel.
      const onRequestBuilt = async () => {
        await showResponsePanel();
        if (activeDocument?.id) {
          useResponseStore.getState().setActiveResponseNodeForTab(activeDocument.id, "response-body");
        }
        useResponseStore.getState().setLoading(true, activeDocument?.id);
      };
      // Declared outside the try block (not just inside it) so the catch block
      // below can also read it, to attribute an error to the right section.
      let sectionIndex: number | undefined;
      try {
        const showScriptToastIfNeeded = (message: string) => {
          const isScriptCancel = message.includes("Request cancelled by pre-request script");
          const isScriptError =
            message.includes("Pre-request script error:") ||
            message.includes("Script validation failed") ||
            message.includes("Pre-request script blocked");

          if (isScriptCancel) {
            toast.error("Pre-request script cancelled request", {
              description: message,
              duration: 5000,
              closeButton: true,
            });
          } else if (isScriptError) {
            toast.error("Pre-request script error", {
              description: message,
              duration: 6000,
              closeButton: true,
            });
          }
        };

        // Determine which section to execute.
        // If an override was set (e.g., from a play button click via refetchFromElement),
        // use it directly. Otherwise detect from DOM or ProseMirror selection.
        sectionIndex = sectionIndexOverrideRef.current;
        sectionIndexOverrideRef.current = undefined; // Clear after reading

        if (sectionIndex === undefined) {
          const nodePos = editor.state.selection.$from.pos;
          sectionIndex = 0;
          editor.state.doc.forEach((child: any, offset: number) => {
            if (child.type.name === "request-separator" && offset < nodePos) {
              sectionIndex++;
            }
          });
        }
        // Fallback to ProseMirror selection
        const cursorPos = sectionIndex !== undefined ? undefined : editor.state.selection.$from.pos;
        console.log('[useSendRequest] sectionIndex:', sectionIndex, 'cursorPos:', cursorPos);

        // Record which section is actually executing so a failure raised before
        // any response comes back (e.g. an unresolved-variable error, thrown
        // during variable resolution — before a request is even built) gets
        // attributed to this section by handleSendError/setError, not section 0.
        useResponseStore.getState().setCurrentRequestSectionIndex(sectionIndex ?? null);
        // Compare keeps runs per request (by separator uid), not per position.
        if (activeDocument?.id) {
          useResponseRunsStore.getState().noteSection(activeDocument.id, sectionIndex ?? 0, sectionIdAt(editor.state.doc, sectionIndex ?? 0));
        }

        const filePath = activeDocument?.source ?? undefined;
        const variablesFrom = activeDocument?.variablesFrom;
        const tempOverrides = activeDocument?.id && sectionIndex !== undefined
          ? getTempOverrides(activeDocument.id, sectionIdAt(editor.state.doc, sectionIndex))
          : [];
        const response = await requestOrchestrator.executeRequest(
          editor,
          activeEnv,
          abortControllerRef.current.signal,
          sectionIndex !== undefined
            ? { sectionIndex, filePath, variablesFrom, tempOverrides }
            : { sectionPos: cursorPos, filePath, variablesFrom },
          onRequestBuilt
        );

        // sendRequestHybrid returns error responses instead of throwing.
        // Handle script-related errors here so user still sees toast.
        if (response?.error && typeof response.error === "string") {
          showScriptToastIfNeeded(response.error);
        }

        queryClient.invalidateQueries({ queryKey: ["void-variable-keys"] });
        queryClient.invalidateQueries({ queryKey: ["void-variable-data"] });
        return response;
      } catch (error) {
        if (error instanceof NotARequestError) {
          toast.info("Nothing to run", {
            description: "This section has no request blocks.",
            duration: 4000,
          });
          return;
        }

        const sectionMeta = sectionIndex !== undefined
          ? getSectionLabelAndColorByIndex(editor.state.doc, sectionIndex)
          : undefined;

        if (error instanceof UnresolvedVariablesError) {
          handleSendError(error, sectionMeta);
          return;
        }

        const rawMessage = error instanceof Error ? error.message : String(error);
        const isScriptCancel = rawMessage.includes("Request cancelled by pre-request script");
        const isScriptError =
          rawMessage.includes("Pre-request script error:") ||
          rawMessage.includes("Script validation failed") ||
          rawMessage.includes("Pre-request script blocked");

        if (isScriptCancel) {
          toast.error("Pre-request script cancelled request", {
            description: rawMessage,
            duration: 5000,
            closeButton: true,
          });
        } else if (isScriptError) {
          toast.error("Pre-request script error", {
            description: rawMessage,
            duration: 6000,
            closeButton: true,
          });
        }

        handleSendError(error, sectionMeta);

        if (error instanceof Error && error.name === "AbortError") {
          throw new Error("Request was cancelled");
        }

        throw error;
      }
    },
    enabled: false, // Manual trigger only
  });

  // Run all request sections sequentially
  const runAllRef = useRef(false);
  const runAll = async () => {
    if (!editor || runAllRef.current) return;
    runAllRef.current = true;

    const tabId = activeDocument?.id ?? null;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const { signal } = controller;
    let totalExecutable = 0;

    try {
      // Opened lazily the first time a section actually builds a request — if
      // every section in the file is documentation-only, the panel never opens.
      let panelOpened = false;
      const onRequestBuilt = async () => {
        if (panelOpened) return;
        panelOpened = true;
        await showResponsePanel();
      };

      // Count total request-bearing sections from the expanded document (linkedFile nodes
      // are inlined so their request-separator nodes are included in the count, while
      // documentation-only sections are excluded so Total stays fixed).
      let docForCounting = editor.getJSON();
      const hasLinkedFiles = docForCounting.content?.some((n: any) => n.type === "linkedFile");
      if (hasLinkedFiles) {
        try {
          docForCounting = (await expandLinkedFilesInDoc(docForCounting, (editor as any).schema)) as typeof docForCounting;
        } catch {
          toast.error("Could not load linked files. Fix any broken file links and try again.");
          return;
        }
      }

      const split = splitDocumentIntoSections(docForCounting);
      const executableSections = await getExecutableSectionIndices(split);

      // A data block runs every request once per row of its data file.
      let dataRows: Awaited<ReturnType<typeof loadDocumentDataRows>> = null;
      try {
        let docForData: any = docForCounting;
        if (!findDataBlockAttrs(docForData) && docForData.content?.some((n: any) => n.type === "linkedBlock")) {
          docForData = await expandLinkedBlocksInDoc(docForData);
        }
        dataRows = await loadDocumentDataRows(docForData, activeDocument?.source ?? undefined);
      } catch (err) {
        toast.error("Could not read the data file", {
          description: err instanceof Error ? err.message : String(err),
          duration: 6000,
          closeButton: true,
        });
        return;
      }
      const rowContexts: (DataRowContext | null)[] = dataRows
        ? dataRows.map((_, i) => dataRowContext(dataRows!, i + 1))
        : [null];
      totalExecutable = executableSections.size * rowContexts.length;

      useResponseStore.getState().setLoading(true, tabId);
      if (tabId && totalExecutable > 0) {
        useResponseStore.getState().startBatchProgress(tabId, totalExecutable);
      }
      if (tabId) {
        if (dataRows) useDataRunStore.getState().start(tabId, dataRows.length);
        else useDataRunStore.getState().clear(tabId);
      }

      // Each row's responses are kept for the response panel, which shows one
      // row at a time; the response store only holds the latest row's.
      const recordDataResult = (
        dataRow: DataRowContext | null,
        sectionIdx: number,
        result: { ok: boolean; status?: number; error?: string },
        failed?: { message: string; meta?: { sectionLabel?: string; sectionColorIndex?: number } },
      ) => {
        if (!tabId || !dataRow) return;
        const label = getSectionLabelAndColorByIndex(editor.state.doc, sectionIdx)?.sectionLabel;
        const stored = useResponseStore.getState().responses[tabId]?.[sectionIdx];
        const response = failed
          ? {
              responseDoc: null,
              responseMarkdown: null,
              error: stored?.error ?? failed.message,
              timestamp: Date.now(),
              sectionLabel: failed.meta?.sectionLabel,
              sectionColorIndex: failed.meta?.sectionColorIndex,
            }
          : stored ? { ...stored } : undefined;
        useDataRunStore.getState().record(tabId, dataRow, { sectionIndex: sectionIdx, label, ...result }, response);
      };

      rows: for (const dataRow of rowContexts) {
      if (tabId && dataRow) useDataRunStore.getState().beginRow(tabId, dataRow);
      for (let sectionIdx = split.startSection; sectionIdx < split.sectionCount; sectionIdx++) {
        if (signal.aborted) break rows;
        // Re-set currentRequestTabId/SectionIndex before each section so the
        // response handler finds the right tab, and so a failure raised before
        // any response comes back (e.g. an unresolved-variable error, thrown
        // during variable resolution — before a request is even built) gets
        // attributed to *this* section instead of always falling back to
        // section 0 (both get cleared after each response/error).
        useResponseStore.getState().setCurrentRequestTabId(tabId);
        useResponseStore.getState().setCurrentRequestSectionIndex(sectionIdx);
        try {
          const response = await requestOrchestrator.executeRequest(
            editor,
            activeEnv,
            signal,
            {
              sectionIndex: sectionIdx,
              filePath: activeDocument?.source ?? undefined,
              variablesFrom: activeDocument?.variablesFrom,
              dataRow,
              tempOverrides: tabId
                ? getTempOverrides(tabId, sectionIdAt(editor.state.doc, sectionIdx))
                : undefined,
            },
            onRequestBuilt
          );
          if (signal.aborted) break rows;
          const ok = isBatchResponseSuccess(response);
          if (tabId && executableSections.has(sectionIdx)) {
            useResponseStore.getState().recordBatchRequestResult(tabId, ok);
          }
          recordDataResult(dataRow, sectionIdx, {
            ok,
            status: typeof response?.statusCode === "number" ? response.statusCode : undefined,
            error: typeof response?.error === "string" ? response.error : undefined,
          });
        } catch (err) {
          if ((err instanceof Error && err.name === "AbortError") || signal.aborted) break rows;
          if (err instanceof NotARequestError) {
            // Section has no request blocks (e.g. documentation-only) — skip
            // it silently, leave no entry in the response panel. If the pre-count
            // thought it was a request, drop it from Total so Pending reaches 0.
            if (tabId && executableSections.has(sectionIdx)) {
              useResponseStore.getState().excludeBatchRequest(tabId);
            }
            continue;
          }
          // The section's request-separator label/color, so the error card
          // shows the real request name instead of falling back to "Request N".
          const sectionMeta = getSectionLabelAndColorByIndex(editor.state.doc, sectionIdx);
          const message = err instanceof Error ? err.message : String(err);
          if (err instanceof UnresolvedVariablesError) {
            // Record the error against *this* section (now correctly attributed,
            // see setCurrentRequestSectionIndex above) and move on — an
            // unresolved placeholder in one section shouldn't prevent every
            // later section in the file from running.
            handleSendError(err, sectionMeta);
            recordDataResult(dataRow, sectionIdx, { ok: false, error: message }, { message, meta: sectionMeta });
            if (tabId && executableSections.has(sectionIdx)) {
              useResponseStore.getState().recordBatchRequestResult(tabId, false);
            }
            continue;
          }
          // Continue to next section on individual failure
          console.warn(`[runAll] Section ${sectionIdx} failed:`, err);
          handleSendError(err, sectionMeta);
          recordDataResult(dataRow, sectionIdx, { ok: false, error: message }, { message, meta: sectionMeta });
          if (tabId && executableSections.has(sectionIdx)) {
            useResponseStore.getState().recordBatchRequestResult(tabId, false);
          }
        }
      }
      }
      queryClient.invalidateQueries({ queryKey: ["void-variable-keys"] });
      queryClient.invalidateQueries({ queryKey: ["void-variable-data"] });
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError") && !signal.aborted) {
        handleSendError(error);
      }
    } finally {
      if (tabId && totalExecutable > 0) {
        useResponseStore.getState().finishBatchProgress(tabId);
      }
      if (tabId) useDataRunStore.getState().finish(tabId);
      if (useResponseStore.getState().isLoading) {
        useResponseStore.getState().setLoading(false);
      }
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      runAllRef.current = false;
    }
  };

  return {
    ...context,
    runAll,
    cancelRequest: () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    },
    runSection: async (sectionIndex: number) => {
      if (!editor) return;
      const onRequestBuilt = async () => {
        await showResponsePanel();
        if (activeDocument?.id) {
          useResponseStore.getState().setActiveResponseNodeForTab(activeDocument.id, "response-body");
        }
        useResponseStore.getState().setLoading(true, activeDocument?.id);
        useResponseStore.getState().setCurrentRequestTabId(activeDocument?.id ?? null);
      };
      abortControllerRef.current = new AbortController();
      try {
        await requestOrchestrator.executeRequest(
          editor,
          activeEnv,
          abortControllerRef.current.signal,
          {
            sectionIndex,
            filePath: activeDocument?.source ?? undefined,
            variablesFrom: activeDocument?.variablesFrom,
            tempOverrides: activeDocument?.id
              ? getTempOverrides(activeDocument.id, sectionIdAt(editor.state.doc, sectionIndex))
              : undefined,
          },
          onRequestBuilt
        );
        queryClient.invalidateQueries({ queryKey: ["void-variable-keys"] });
        queryClient.invalidateQueries({ queryKey: ["void-variable-data"] });
      } catch (error) {
        if (error instanceof NotARequestError) {
          toast.info("Nothing to run", {
            description: "This section has no request blocks.",
            duration: 4000,
          });
          return;
        }
        if (!(error instanceof Error && error.name === "AbortError")) {
          handleSendError(error);
        }
      }
    },
    refetchFromElement: (element: HTMLElement) => {
      // Compute section index by walking up from the clicked element to find
      // its top-level ProseMirror ancestor, then counting separators before it.
      // This works for both regular nodes and imported/linked blocks because
      // the DOM tree always leads to the main editor's top-level children.
      try {
        const proseDom = editor.view.dom;
        let topLevelNode: HTMLElement | null = element;
        while (topLevelNode && topLevelNode.parentElement !== proseDom) {
          topLevelNode = topLevelNode.parentElement;
        }
        if (topLevelNode) {
          let idx = 0;
          let sibling = proseDom.firstElementChild;
          while (sibling && sibling !== topLevelNode) {
            const isSeparator =
              sibling.getAttribute('data-type') === 'request-separator' ||
              sibling.querySelector?.('[data-type="request-separator"]') !== null;
            if (isSeparator) idx++;
            sibling = sibling.nextElementSibling;
          }
          sectionIndexOverrideRef.current = idx;
        }
      } catch {
        // Ignore — section detection will fall back to cursor/DOM-based approach
      }
      context.refetch();
    },
  };
};
