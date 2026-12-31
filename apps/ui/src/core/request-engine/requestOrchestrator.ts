/**
 * Request Orchestrator
 *
 * Core system for orchestrating HTTP request execution through plugin pipeline
 * Manages plugin hooks for request building and response processing
 */

import { Editor } from "@tiptap/core";
import { sendRequestHybrid, prepareSecureRequestState, type PreparedSecureRequest, type PrepareOptions } from "./sendRequestHybrid";
import { getRuntimeVariablesMap } from "./getRequestFromJson";
import type { RequestBuildHandler, ResponseProcessHandler, ResponseSection } from "@voiden/sdk/ui";
import { requestLogger } from "@/core/lib/logger";
import { useResponseStore } from "./stores/responseStore";
import { getFirstSectionLabel } from "@/core/editors/voiden/extensions/sectionIndicator";
import { expandLinkedBlocksInDoc, expandLinkedFilesInDoc } from "@/core/editors/voiden/utils/expandLinkedBlocks";
import { injectInheritedBlocks } from "./utils/injectInheritedBlocks";
import { findDataBlockAttrs, loadPreviewDataRow, resolveDataVariables, type DataRowContext } from "./dataRows";
import { collectAskVariableNames } from "./askAtSend";
import { AskAtSendCancelledError, requestAskAtSendValues } from "./askAtSendStore";
import { applyTempOverrides, type TempOverride } from "./tempValues";

interface RequestOrchestrator {
  /** Registered request build handlers from plugins */
  requestHandlers: RequestBuildHandler[];

  /** Registered response process handlers from plugins */
  responseHandlers: ResponseProcessHandler[];

  /** Registered response sections from plugins */
  responseSections: ResponseSection[];

  /** Register a request build handler */
  registerRequestHandler: (handler: RequestBuildHandler) => void;

  /** Register a response process handler */
  registerResponseHandler: (handler: ResponseProcessHandler) => void;

  /** Register a response section */
  registerResponseSection: (section: ResponseSection) => void;

  /** Execute the full request pipeline */
  executeRequest: (editor: Editor, environment?: Record<string, string>, signal?: AbortSignal) => Promise<any>;

  /** Clear all registered handlers */
  clear: () => void;
}

/**
 * Thrown when no registered plugin (core or community) recognized any block
 * in the targeted section as the start of a request — e.g. a section that
 * only contains markdown documentation. Distinct from a request that was
 * built but failed to send, so callers can skip it instead of surfacing
 * a generic pipeline error.
 */
export class NotARequestError extends Error {
  constructor() {
    super("No request blocks found in this section");
    this.name = "NotARequestError";
  }
}

export interface BuiltRequest {
  /** The request object produced by the plugin handler chain */
  request: any;
  /** Section-scoped editor proxy whose getJSON() returns the expanded section */
  handlerEditor: Editor;
  resolvedSectionIndex?: number;
  resolvedColorIndex?: number;
  resolvedSectionLabel?: string;
}

export interface PreparedRequest extends PreparedSecureRequest {
  /** Enabled and disabled capture rows of the section (runtime-variables block) */
  captures: any[];
}

export interface RequestExecuteOptions {
  /** ProseMirror position of the request section to execute (for multi-request docs) */
  sectionPos?: number;
  /** Direct section index (0-based), used when DOM-based detection is available */
  sectionIndex?: number;
  /** Absolute path of the .void file being executed — used to resolve inherited configs */
  filePath?: string;
  /**
   * For an unsaved tab: the file whose folder .env values to use. Unlike filePath it does not
   * bring in that file's inherited blocks; a replayed request already contains them.
   */
  variablesFrom?: string;
  /**
   * The data row to resolve `{{data.<column>}}` with. Leave it out to use the
   * file's data block preview row (a single Send); pass null to run without
   * one. Run All passes each row in turn.
   */
  dataRow?: DataRowContext | null;
  /**
   * Temporary values edited in the UI for one send, applied on top of the
   * built request without changing the document or file.
   */
  tempOverrides?: TempOverride[];
}

/** Applies `substitute` to every string field of a built request that can hold a `{{...}}` placeholder. */
function substituteRequestStrings(request: any, substitute: (text: string) => string): void {
  if (typeof request.url === 'string') request.url = substitute(request.url);
  if (typeof request.body === 'string') request.body = substitute(request.body);
  if (Array.isArray(request.headers)) {
    request.headers = request.headers.map((h: any) => ({ ...h, value: substitute(String(h.value ?? '')) }));
  }
  if (Array.isArray(request.params)) {
    request.params = request.params.map((p: any) => ({ ...p, value: substitute(String(p.value ?? '')) }));
  }
  if (Array.isArray(request.path_params)) {
    request.path_params = request.path_params.map((p: any) => ({ ...p, value: substitute(String(p.value ?? '')) }));
  }
  // Binary file path (restFile / fileLink) — file path can be a {{VAR}} reference
  if (typeof request.binary === 'string') {
    request.binary = substitute(request.binary);
  } else if (Array.isArray(request.binary)) {
    request.binary = request.binary.map((b: any) => typeof b === 'string' ? substitute(b) : b);
  }
  // Multipart body params — substitute values for both text and file entries
  if (Array.isArray(request.body_params)) {
    request.body_params = request.body_params.map((p: any) => ({
      ...p,
      value: typeof p.value === 'string' ? substitute(p.value) : p.value,
    }));
  }
}

/** Applies `substitute` to every string inside a plain object or array. */
function substituteDeep(value: any, substitute: (text: string) => string): any {
  if (typeof value === 'string') return substitute(value);
  if (Array.isArray(value)) return value.map((v) => substituteDeep(v, substitute));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substituteDeep(v, substitute)]));
  }
  return value;
}

/**
 * The data row a single Send uses: the preview row of the file's data block.
 * The block applies to the whole file, so it is looked up in the full
 * document (with linked blocks expanded), not just the request's section.
 */
async function previewDataRowFor(editor: Editor, filePath: string | undefined): Promise<DataRowContext | null> {
  let doc: any = editor.getJSON();
  if (!findDataBlockAttrs(doc) && doc.content?.some((n: any) => n.type === "linkedBlock")) {
    doc = await expandLinkedBlocksInDoc(doc);
  }
  return loadPreviewDataRow(doc, filePath);
}

class RequestOrchestratorImpl implements RequestOrchestrator {
  requestHandlers: RequestBuildHandler[] = [];
  responseHandlers: ResponseProcessHandler[] = [];
  responseSections: ResponseSection[] = [];

  /** Options for the currently executing request (available to handlers) */
  currentRequestOptions: RequestExecuteOptions = {};

  registerRequestHandler(handler: RequestBuildHandler) {
    requestLogger.info("Plugin registered request handler");
    this.requestHandlers.push(handler);
  }

  registerResponseHandler(handler: ResponseProcessHandler) {
    requestLogger.info("Plugin registered response handler");
    this.responseHandlers.push(handler);
  }

  registerResponseSection(section: ResponseSection) {
    requestLogger.info("Plugin registered response section:", section.name);
    this.responseSections.push(section);
  }

  /**
   * Build a request through the plugin chain without sending it: resolves the
   * section, expands linked/inherited blocks, runs every registered request
   * handler and applies scenario env overrides. Throws NotARequestError when
   * the section holds no request.
   */
  async buildRequest(editor: Editor, environment?: Record<string, string>, options?: RequestExecuteOptions & Pick<PrepareOptions, 'keepEnvVariables'>): Promise<BuiltRequest> {
    this.currentRequestOptions = options || {};
    const variablesFile = options?.filePath ?? options?.variablesFrom;
    if (options?.keepEnvVariables) {
      environment = undefined;
    } else if (variablesFile && window.electron?.env?.forRequest) {
      // Resolve only the executing file's ancestor .env files, including when no
      // workspace environment has been selected.
      environment = await window.electron.env.forRequest(variablesFile);
    }

    // Step 1: Build request through plugin chain
    requestLogger.info(`Building request through ${this.requestHandlers.length} plugin handler(s)`);
    let request: any = {
      __sectionPos: options?.sectionPos,
      ...(environment && Object.keys(environment).length > 0 ? { __envOverride: environment } : {}),
    };

    // For multi-request documents, create a scoped editor proxy so all handlers
    // automatically get section-scoped JSON when they call editor.getJSON()
    let handlerEditor: Editor = editor;
    const sectionPos = options?.sectionPos;
    let resolvedSectionIndex: number | undefined;
    let resolvedColorIndex: number | undefined;
    let resolvedSectionLabel: string | undefined;
    const hasSectionInfo = options?.sectionIndex !== undefined || sectionPos !== undefined;

    // Pre-expand linkedFile nodes into their constituent blocks so they participate
    // in section splitting. Only done when sectionIndex is explicitly provided (i.e.
    // runAll), not for single-request execution by cursor position (sectionPos), as
    // that would shift separator indices relative to the original DOM positions.
    let preExpandedDocForSplit: any = null;
    if (options?.sectionIndex !== undefined) {
      try {
        const rawDoc = editor.getJSON();
        const hasLinkedFiles = rawDoc.content?.some((n: any) => n.type === "linkedFile");
        if (hasLinkedFiles) {
          preExpandedDocForSplit = await expandLinkedFilesInDoc(rawDoc, (editor as any).schema);
        }
      } catch (err) {
        requestLogger.warn("Failed to pre-expand linkedFile nodes:", err);
      }
    }

    // Cache for expanded JSON so we only expand linked blocks once
    let expandedJsonCache: any = null;

    {
      const originalGetJSON = preExpandedDocForSplit
        ? () => preExpandedDocForSplit
        : editor.getJSON.bind(editor);
      handlerEditor = Object.create(editor);

      // Use direct sectionIndex if provided (DOM-based), otherwise compute from position
      let sectionIndex = options?.sectionIndex ?? 0;
      if (hasSectionInfo) {
        if (options?.sectionIndex === undefined && sectionPos !== undefined) {
          editor.state.doc.forEach((child, offset) => {
            const nodeEnd = offset + 1 + child.nodeSize;
            if (child.type.name === "request-separator" && sectionPos >= nodeEnd) {
              sectionIndex++;
              resolvedColorIndex = typeof child.attrs.colorIndex === "number" ? child.attrs.colorIndex : undefined;
              resolvedSectionLabel = child.attrs.label || undefined;
            }
          });
        } else if (options?.sectionIndex !== undefined) {
          // Look up the colorIndex for the given sectionIndex
          let sepIdx = 0;
          editor.state.doc.forEach((child) => {
            if (child.type.name === "request-separator") {
              sepIdx++;
              if (sepIdx === sectionIndex) {
                resolvedColorIndex = typeof child.attrs.colorIndex === "number" ? child.attrs.colorIndex : undefined;
                resolvedSectionLabel = child.attrs.label || undefined;
              }
            }
          });
        }
        resolvedSectionIndex = sectionIndex;
      }

      handlerEditor.getJSON = () => {
        // If we've already expanded, return cached result
        if (expandedJsonCache) return expandedJsonCache;

        const fullJson = originalGetJSON();
        if (!fullJson.content) return fullJson;

        if (!hasSectionInfo) {
          // No section scoping needed, just return the full document
          return fullJson;
        }

        // Split content at request-separator nodes
        const sections: any[][] = [[]];
        for (const node of fullJson.content) {
          if (node.type === "request-separator") {
            sections.push([]);
          } else {
            sections[sections.length - 1].push(node);
          }
        }

        return { type: "doc", content: sections[sectionIndex] || [] };
      };
    }

    // Expand linked blocks once at the orchestrator level so plugins
    // receive fully-resolved documents without needing direct core imports
    try {
      const rawJson = handlerEditor.getJSON();
      let expandedJson = await expandLinkedBlocksInDoc(rawJson, { forceRefresh: true });
      // For the sectionPos path the doc was not pre-expanded, so any linkedFile blocks
      // within the scoped section still need to be inlined. For the sectionIndex path
      // pre-expansion already handled this — the check is a no-op.
      if (expandedJson.content?.some((n: any) => n.type === "linkedFile")) {
        expandedJson = await expandLinkedFilesInDoc(expandedJson, (editor as any).schema);
      }
      // Append blocks from ancestor .voiden-inherited.void files. These are appended
      // after the request's own blocks so local values always take precedence via
      // the existing importedFrom-aware merge logic in getTable and parseAuthNode.
      if (options?.filePath) {
        expandedJson = await injectInheritedBlocks(expandedJson, options.filePath, (editor as any).schema);
      }
      expandedJsonCache = expandedJson;
      // Override getJSON to return the expanded version
      handlerEditor.getJSON = () => expandedJsonCache;
    } catch (error) {
      requestLogger.error("Failed to expand linked blocks:", error);
      // Fall through with unexpanded JSON
    }

    for (const handler of this.requestHandlers) {
      try {
        const prevEnvOverride = request?.__envOverride;
        request = await handler(request, handlerEditor);
        // Preserve internal metadata across handler chain — handlers that return
        // a fresh object (e.g. voiden-rest-api) must not silently drop these.
        if (sectionPos !== undefined && request) {
          request.__sectionPos = sectionPos;
        }
        if (prevEnvOverride && request && !request.__envOverride) {
          request.__envOverride = prevEnvOverride;
        }
      } catch (error) {
        requestLogger.error("Error in plugin request handler:", error);
        throw error;
      }
    }

    // Temporary per-send values override the document's rows/body for this
    // send only, before env/data/process substitution resolves the result.
    applyTempOverrides(request, options?.tempOverrides);

    // Apply __envOverride substitutions to the built request before sending.
    // Scenario env vars ({{VAR}}) are resolved here so they work even when no
    // active environment is selected in the UI.
    if (request?.__envOverride && Object.keys(request.__envOverride).length > 0) {
      const env: Record<string, string> = request.__envOverride;
      substituteRequestStrings(request, (text: string): string =>
        text.replace(/\{\{([^}]+)\}\}/g, (match, varName) => {
          const key = varName.trim();
          return Object.prototype.hasOwnProperty.call(env, key) ? env[key] : match;
        }));
    }

    // {{data.<column>}} from the file's data block: the row Run All passes,
    // or the block's preview row for a single Send. A column the row doesn't
    // have stays as written and is blocked as unresolved before sending.
    const dataRow = request?.url
      ? (options?.dataRow !== undefined ? options.dataRow : await previewDataRowFor(editor, options?.filePath))
      : null;
    if (dataRow) {
      const substituteData = (text: string) => resolveDataVariables(text, dataRow.row);
      substituteRequestStrings(request, substituteData);
      // Auth settings are resolved later (sendRequestHybrid), against the environment only.
      if (request.auth) request.auth = substituteDeep(request.auth, substituteData);
      // Kept on the request for plugins, e.g. voiden.iteration in scripts.
      request.__dataRow = { index: dataRow.index, total: dataRow.total, name: dataRow.name, row: dataRow.row };
    }

    // No registered plugin recognized a request-shaped block in this section
    // (e.g. it's just markdown documentation) — every onBuildRequest handler
    // is expected to leave `request` unchanged when its marker block is absent,
    // so the absence of a url here is a generic, plugin-agnostic "not a request"
    // signal rather than a build failure.
    if (!request?.url) {
      // A section resolved via a linkedFile (sectionIndex path) that hits this
      // is ambiguous from the "Nothing to run" toast alone: it could genuinely
      // be a documentation-only section, or the linked section could have
      // failed to expand (see expandLinkedFilesInDoc's own logging for why).
      // Logging what actually reached the handlers here is the fastest way to
      // tell those two apart without re-instrumenting on the next report.
      if (hasSectionInfo) {
        requestLogger.warn(
          `No request block found for section ${resolvedSectionIndex}` +
          (resolvedSectionLabel ? ` ("${resolvedSectionLabel}")` : "") +
          `. Resolved content: ${JSON.stringify(handlerEditor.getJSON()?.content?.map((n: any) => n.type))}`,
        );
      }
      throw new NotARequestError();
    }

    return { request, handlerEditor, resolvedSectionIndex, resolvedColorIndex, resolvedSectionLabel };
  }

  /**
   * Build a request and run the UI side of the send pipeline (Pre-processing,
   * Request compilation and Pre-send hooks), returning the state that
   * window.electron.request.sendSecure accepts. Nothing is sent, and no
   * response handlers, history or runtime-variable capture run.
   *
   * For callers that send one request many times (the load-test plugin):
   * prepare once, then call sendSecure repeatedly.
   */
  async prepareRequest(
    editor: Editor,
    environment?: Record<string, string>,
    options?: RequestExecuteOptions & PrepareOptions,
  ): Promise<PreparedRequest> {
    const { request, handlerEditor } = await this.buildRequest(editor, environment, options);
    // Capture rows of this section ({{$res.body.token}} → token), so callers that
    // send repeatedly can evaluate them per response (see evaluateCaptures).
    let captures: any[] = [];
    try {
      captures = (await getRuntimeVariablesMap(handlerEditor.getJSON() as any, undefined)) || [];
    } catch (error) {
      requestLogger.warn("Could not read capture rows:", error);
    }
    const prepared = await prepareSecureRequestState(request, handlerEditor, options?.filePath ?? options?.variablesFrom, {
      keepProcessVariables: options?.keepProcessVariables,
    });
    return { ...prepared, captures };
  }

  async executeRequest(editor: Editor, environment?: Record<string, string>, signal?: AbortSignal, options?: RequestExecuteOptions, onRequestBuilt?: () => void): Promise<any> {
    requestLogger.info("Starting request execution");
    const { request, handlerEditor, resolvedSectionIndex, resolvedColorIndex, resolvedSectionLabel } =
      await this.buildRequest(editor, environment, options);

    // Ask-at-send variables: ask once per send for every distinct {{?name}},
    // remember the values for this session, and never write them to the file.
    const askNames = collectAskVariableNames(request);
    if (askNames.length > 0) {
      const asked = await requestAskAtSendValues(askNames);
      if (!asked) throw new AskAtSendCancelledError();
      await window.electron?.env?.setAskVariables?.(asked);
    }

    // Only now do we know this section is an actual request — let the caller
    // open the response panel. Deferred to here (instead of before building)
    // so empty/documentation-only sections never flash the panel open.
    onRequestBuilt?.();

    // Step 2: Send request through core pipeline
    // Pass handlerEditor (section-scoped) so pipeline hooks get scoped getJSON()
    import('@/plugins').then(({ emitPluginEvent }) => emitPluginEvent('request:sent', { request })).catch(() => {});
    const response = await sendRequestHybrid(request, handlerEditor, signal, window.electron, options?.filePath ?? options?.variablesFrom);

    if (!response) {
      throw new Error("No response received from request pipeline");
    }

    if (request.__dataRow) {
      const { index, total, name } = request.__dataRow;
      (response as any).__dataRow = { index, total, name };
    }

    // Attach section info so response handlers can link back to the originating section
    if (resolvedSectionIndex !== undefined) {
      response.__sectionIndex = resolvedSectionIndex;
      // First section (index 0) has no separator, default its color to 0
      response.__sectionColorIndex = resolvedColorIndex ?? 0;
      if (resolvedSectionLabel) {
        response.__sectionLabel = resolvedSectionLabel;
      } else if (resolvedSectionIndex === 0) {
        // First section has no separator — get label from the editor's store
        // A headless editor (an old version run from Commit History) has no view to read.
        let dom: HTMLElement | null = null;
        try { dom = editor.view?.dom ?? null; } catch { /* not mounted */ }
        const label = getFirstSectionLabel(dom);
        if (label && label !== "Request 1") {
          response.__sectionLabel = label;
        }
      }
    }

    // Step 3: Process response through plugin chain
    requestLogger.info(`Processing response through ${this.responseHandlers.length} plugin handler(s)`);
    let handlerError: unknown = null;
    for (const handler of this.responseHandlers) {
      try {
        await handler(response);
      } catch (error) {
        requestLogger.error("Error in plugin response handler:", error);
        handlerError = error;
        // Don't throw - let other handlers execute
      }
    }

    // A handler throwing before it renders anything (e.g. onProcessResponse in
    // voiden-rest-api) leaves isLoading stuck true forever — onRequestBuilt already
    // flipped it on, and nothing else clears it. Surface the error instead of leaving
    // the UI on an infinite spinner with no feedback at all.
    if (handlerError && useResponseStore.getState().isLoading) {
      const tabId = useResponseStore.getState().currentRequestTabId;
      const message = handlerError instanceof Error ? handlerError.message : String(handlerError);
      useResponseStore.getState().setError(tabId, `Failed to display response: ${message}`);
    }

    import('@/plugins').then(({ emitPluginEvent }) => emitPluginEvent('response:received', { response })).catch(() => {});
    requestLogger.info("Request execution complete");
    return response;
  }

  clear() {
    requestLogger.info("Clearing all plugin handlers");
    this.requestHandlers = [];
    this.responseHandlers = [];
    this.responseSections = [];
  }

  /** Get all registered response sections sorted by order */
  getResponseSections(): ResponseSection[] {
    return [...this.responseSections].sort((a, b) => (a.order || 0) - (b.order || 0));
  }
}

// Global singleton instance
export const requestOrchestrator = new RequestOrchestratorImpl();
