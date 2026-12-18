/**
 * Pipeline hooks for voiden-history (core feature).
 *
 * pre-processing  (priority 50): captures the active tab's file path and project path,
 *   and starts looking up the commit the file is at while the request is in flight.
 * post-processing (priority 50): asks the adapter registry which plugin owns this
 *   request, delegates entry building to it, then persists the result.
 *   Falls back to inline REST-API logic if no adapter is registered yet.
 */

import { FileAttachmentMeta, HistoryEntry, HistoryGitInfo } from './types';
import { useHistoryStore } from './historyStore';
import { appendToHistory } from './historyManager';
import { historyAdapterRegistry } from './adapterRegistry';
import { captureFileRevision } from './fileRevision';
import { captureEnvironment } from './replayEnvironment';
import { stringifyJsonSafe } from '@/core/request-engine/parseJsonSafe';

/**
 * Entries are built with variables resolved. Before one is saved (and later exported, copied
 * or replayed), put `{{NAME}}` back wherever a variable's value appears, the echoed response included.
 */
async function restoreVariableNames(entry: HistoryEntry, requestState: any, filePath: string | null): Promise<HistoryEntry> {
  const names = new Set(
    Array.from(JSON.stringify(requestState).matchAll(/\{\{\s*([^{}$\s][^{}]*?)\s*\}\}/g), (m) => m[1]),
  );
  const replacements: [string, string][] = [];
  for (const name of names) {
    const placeholder = `{{${name}}}`;
    let value: unknown;
    try {
      value = await (window as any).electron?.env?.replaceVariables(placeholder, filePath ?? undefined);
    } catch {
      continue;
    }
    // shortcut: values under 6 chars stay as they are, since replacing "1" or "dev" would mangle the entry
    if (typeof value !== 'string' || value === placeholder || value.length < 6) continue;
    for (const form of new Set([value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1)])) {
      replacements.push([form, placeholder]);
    }
  }
  if (replacements.length === 0) return entry;
  replacements.sort((a, b) => b[0].length - a[0].length);

  const walk = (node: any): any => {
    if (typeof node === 'string') {
      return replacements.reduce((text, [value, placeholder]) => text.split(value).join(placeholder), node);
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v)]));
    }
    return node;
  };
  const { id, timestamp, ...rest } = entry;
  return { id, timestamp, ...walk(JSON.parse(JSON.stringify(rest))) };
}

/** Cached between pre-processing and post-processing within a single request */
let cachedFilePath: string | null = null;
let cachedProjectPath: string | null = null;
let cachedGitLookup: Promise<HistoryGitInfo | undefined> | null = null;

/**
 * Socket protocols (wss/ws/grpc/grpcs) save their own history via saveSessionToHistory
 * when the session ends, so the pipeline saves no entry for them.
 */
const savesOwnHistory = (protocolType: unknown): boolean =>
  protocolType === 'wss' || protocolType === 'ws' || protocolType === 'grpc' || protocolType === 'grpcs';

/**
 * The file's version: set on the editor for an old version, otherwise looked up from git.
 * Git is only asked when history is on, since the entry is the only thing that uses it.
 */
async function lookupGit(editorStorage: any, filePath: string): Promise<HistoryGitInfo | undefined> {
  try {
    const preset: HistoryGitInfo | undefined = editorStorage?.gitRevision;
    if (preset?.commit) return preset;
    const settings = await (window as any).electron?.userSettings?.get();
    return settings?.history?.enabled ? await captureFileRevision(filePath, editorStorage?.tabId) : undefined;
  } catch {
    return undefined;
  }
}

/** How long saving an entry waits for a git lookup that is still running once the response is in. */
export const GIT_LOOKUP_GRACE_MS = 1000;

/**
 * The response is shown only after post-processing, so a slow git (a first lookup in a large
 * repository) must not hold it up: past the grace period the entry is saved without the commit.
 */
async function settleGitLookup(
  lookup: Promise<HistoryGitInfo | undefined> | null,
): Promise<HistoryGitInfo | undefined> {
  if (!lookup) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const grace = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), GIT_LOOKUP_GRACE_MS);
  });
  try {
    return await Promise.race([lookup, grace]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Injected during core init — provides access to the project path getter
 * and the importCurl function without needing the plugin context in React components.
 */
export let getProjectPathFn: (() => Promise<string | null>) | null = null;
export let importCurlFn: ((title: string, curl: string) => Promise<void>) | null = null;
export let importVoidMarkdownFn: ((title: string, markdown: string) => Promise<void>) | null = null;

export function initHistoryContext(
  getProjectPath: () => Promise<string | null>,
  importCurl: (title: string, curl: string) => Promise<void>,
  importVoidMarkdown?: (title: string, markdown: string) => Promise<void>,
) {
  getProjectPathFn = getProjectPath;
  importCurlFn = importCurl;
  if (importVoidMarkdown) importVoidMarkdownFn = importVoidMarkdown;
}

/**
 * Stage 1 hook (pre-processing, priority 50).
 * Captures the current tab's source file path and project root path.
 */
export async function preProcessingHistoryHook(_context: any): Promise<void> {
  cachedFilePath = null;
  cachedProjectPath = null;
  cachedGitLookup = null;

  try {
    // editor.storage.source is set when the editor mounts and is always
    // available here — unlike currentRequestTabId which is set inside the
    // onRequestBuilt callback that fires *after* pre-processing completes.
    const source: string | null = _context?.editor?.storage?.source ?? null;
    cachedFilePath = source;
    // Started now, not after the response: git runs alongside the request, and edits made
    // while a slow request is in flight don't count as this run's changes. An old version
    // opened from Commit History says which commit it is (#641).
    if (source && !savesOwnHistory(_context?.requestState?.protocolType)) {
      cachedGitLookup = lookupGit(_context?.editor?.storage, source);
    }

    if (getProjectPathFn) {
      cachedProjectPath = await getProjectPathFn();
    }
  } catch {
    // Swallow errors — history is best-effort
  }
}

/**
 * Stage 8 hook (post-processing, priority 50).
 *
 * Delegates entry building to the registered HistoryAdapter for this request.
 * If no adapter claims the request, falls back to the inline REST-API logic so
 * that history keeps working even if the REST-API plugin hasn't registered yet.
 */
export async function postProcessingHistoryHook(context: any): Promise<void> {
  const filePath = cachedFilePath;
  const projectPath = cachedProjectPath;
  const gitLookup = cachedGitLookup;

  cachedFilePath = null;
  cachedProjectPath = null;
  cachedGitLookup = null;

  // Unsaved tabs have no file path yet — still record them (under an empty path)
  // so every executed request shows up in global history.
  if (!projectPath) return;

  const { requestState, responseState } = context;
  if (!requestState || !responseState) return;

  // Skip the REST pipeline entry for socket protocols to avoid duplicates.
  if (savesOwnHistory(requestState.protocolType)) return;

  try {
    // Respect user settings — history is opt-in (disabled unless explicitly enabled)
    const settings = await (window as any).electron?.userSettings?.get();
    if (!settings?.history?.enabled) return;
    const retentionDays = Math.min(90, Math.max(1, settings?.history?.retention_days ?? 2));

    const adapter = historyAdapterRegistry.findForContext(context);

    let entry: HistoryEntry;

    if (adapter) {
      // ── Adapter path: plugin owns serialisation ───────────────────────────
      // Inject projectPath so the adapter can resolve project-relative file paths
      const pluginEntry = await adapter.captureEntry({ ...context, _projectPath: projectPath });

      entry = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        timestamp: Date.now(),
        pluginId: adapter.pluginId,
        meta: pluginEntry.meta,
        requestState: pluginEntry.requestState,
        responseState: pluginEntry.responseState,
        // Adapter may also populate legacy fields for cURL export / search
        ...((pluginEntry as any).request  ? { request:  (pluginEntry as any).request  } : {}),
        ...((pluginEntry as any).response ? { response: (pluginEntry as any).response } : {}),
      };
    } else {
      // ── Fallback path: inline REST-API logic (no adapter registered yet) ──
      entry = await buildFallbackEntry(requestState, responseState, projectPath);
    }

    entry = await restoreVariableNames(entry, requestState, filePath);
    const env = await captureEnvironment();
    if (env) entry.env = env;

    const git = await settleGitLookup(gitLookup);
    if (git) entry.git = git;

    const updated = await appendToHistory(projectPath, filePath ?? '', entry, retentionDays);
    const store = useHistoryStore.getState();
    if (filePath) store.setEntries(filePath, updated.entries);
    // Prepend to global history view so it refreshes without manual reload
    const entryWithFile = { ...entry, filePath: filePath ?? '' };
    store.setAllEntries([entryWithFile, ...store.allEntries.filter((e) => e.id !== entryWithFile.id)]);
  } catch (e) {
    console.error('[history] Failed to save history entry:', e);
  }
}

// ─── Fallback (inline) entry builder ─────────────────────────────────────────
// Kept so that history still works if the REST-API plugin hasn't loaded yet.

async function buildFallbackEntry(requestState: any, responseState: any, projectPath: string | null): Promise<HistoryEntry> {
  const replaceVars = async (text: string): Promise<string> => {
    try {
      return await (window as any).electron?.env?.replaceVariables(text) ?? text;
    } catch {
      return text;
    }
  };

  const rawHeaders = ((requestState.headers ?? []) as any[]).filter((h: any) => h.enabled !== false && h.key);

  // ── Multipart file-attachment metadata ───────────────────────────────────
  // For multipart/form-data requests, capture file metadata instead of raw bytes.
  const isMultipart = ((requestState.content_type ?? requestState.contentType) ?? '').toLowerCase().includes('multipart');
  let fileAttachments: FileAttachmentMeta[] | undefined;

  const bodyParamsList: any[] = Array.isArray(requestState.bodyParams)
    ? requestState.bodyParams
    : Array.isArray(requestState.body_params) ? requestState.body_params : [];

  if (isMultipart && bodyParamsList.length > 0) {
    const fileParams = bodyParamsList.filter((p: any) => p.enabled !== false && p.type === 'file' && p.key);
    if (fileParams.length > 0) {
      fileAttachments = await Promise.all(
        fileParams.map(async (p: any): Promise<FileAttachmentMeta> => {
          const rawPath: string = typeof p.value === 'string'
            ? p.value.replace(/^@/, '')
            : '';

          let absolutePath = rawPath;
          let hashResult: { exists: boolean; hash?: string; size?: number } | null = null;
          if (rawPath) {
            try {
              hashResult = await (window as any).electron?.files?.hash?.(rawPath) ?? null;
              if (!hashResult?.exists && projectPath) {
                const joined = await (window as any).electron?.utils?.pathJoin?.(
                  projectPath,
                  rawPath.replace(/^[\\/]/, ''),
                );
                if (joined) {
                  const joinedResult = await (window as any).electron?.files?.hash?.(joined) ?? null;
                  if (joinedResult?.exists) {
                    absolutePath = joined;
                    hashResult = joinedResult;
                  }
                }
              }
            } catch { /* best-effort */ }
          }

          const meta: FileAttachmentMeta = {
            key: p.key,
            name: rawPath.split(/[/\\]/).pop() ?? rawPath,
            path: absolutePath || undefined,
            mimeType: p.contentType ?? p.mimeType ?? undefined,
          };
          if (hashResult?.exists) {
            meta.hash = hashResult.hash;
            meta.size = hashResult.size;
          }
          return meta;
        }),
      );
    }
  }

  let rawBodyStr: string | undefined;
  if (typeof requestState.body === 'string' && requestState.body) {
    rawBodyStr = requestState.body;
  } else if (requestState.body !== null && requestState.body !== undefined && typeof requestState.body === 'object') {
    try { rawBodyStr = JSON.stringify(requestState.body); } catch { rawBodyStr = undefined; }
  } else if (bodyParamsList.length > 0) {
    const enabledParams = bodyParamsList.filter((p: any) => p.enabled !== false && p.key);
    if (isMultipart) {
      rawBodyStr = enabledParams
        .map((p: any) => p.type === 'file'
          ? `${p.key}=@${(typeof p.value === 'string' ? p.value.replace(/^@/, '') : '').split('/').pop() ?? '(file)'}`
          : `${p.key}=${p.value ?? ''}`)
        .join(' | ');
    } else {
      rawBodyStr = enabledParams
        .map((p: any) => `${p.key}=${p.value ?? ''}`)
        .join('&');
    }
  }

  const [resolvedUrl, resolvedBody, resolvedHeaders] = await Promise.all([
    replaceVars(requestState.url ?? ''),
    rawBodyStr !== undefined ? replaceVars(rawBodyStr) : Promise.resolve(undefined),
    Promise.all(rawHeaders.map(async (h: any) => ({
      key:   await replaceVars(h.key),
      value: await replaceVars(h.value ?? ''),
    }))),
  ]);

  let responseBody: string | undefined;
  if (responseState.body !== null && responseState.body !== undefined) {
    try {
      const raw = typeof responseState.body === 'string'
        ? responseState.body
        : stringifyJsonSafe(responseState.body, 2);
      responseBody = raw.length > 102400 ? raw.slice(0, 102400) + '\n… (truncated)' : raw;
    } catch { /* skip */ }
  }

  return {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    timestamp: Date.now(),
    request: {
      method: requestState.method ?? 'GET',
      url: resolvedUrl,
      headers: resolvedHeaders,
      body: resolvedBody,
      contentType: requestState.content_type ?? requestState.contentType ?? undefined,
      ...(fileAttachments?.length ? { fileAttachments } : {}),
    },
    response: {
      status: responseState.status,
      statusText: responseState.statusText,
      contentType: responseState.contentType ?? null,
      timing: responseState.timing ? { duration: responseState.timing.duration } : undefined,
      bytesContent: responseState.bytesContent,
      error: responseState.error ?? null,
      body: responseBody,
      headers: responseState.headers ?? [],
    },
  };
}
