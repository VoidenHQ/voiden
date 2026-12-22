import { nameValuesInOldEntries } from './oldEntries';
import { FileAttachmentMeta, HistoryEntry, HistoryEntryWithFile, HistoryFile } from './types';

export interface AttachmentChange {
  key: string;
  name: string;
  status: 'modified' | 'missing';
  oldSize?: number;
  newSize?: number;
}

/** Re-hash each file attachment and return those that have changed since capture time */
export async function checkAttachmentChanges(entry: HistoryEntry): Promise<AttachmentChange[]> {
  const attachments = (entry.request.fileAttachments ?? []).filter(
    (a: FileAttachmentMeta) => a.path && a.hash,
  );
  if (attachments.length === 0) return [];

  const results = await Promise.allSettled(
    attachments.map(async (att: FileAttachmentMeta): Promise<AttachmentChange | null> => {
      try {
        const result = await electronAny()?.files?.hash?.(att.path!) ?? null;
        if (!result?.exists) {
          return { key: att.key, name: att.name, status: 'missing', oldSize: att.size };
        }
        if (result.hash !== att.hash) {
          return { key: att.key, name: att.name, status: 'modified', oldSize: att.size, newSize: result.size };
        }
        return null;
      } catch {
        return { key: att.key, name: att.name, status: 'missing', oldSize: att.size };
      }
    }),
  );

  return results
    .filter(
      (r): r is PromiseFulfilledResult<AttachmentChange> =>
        r.status === 'fulfilled' && r.value !== null,
    )
    .map((r) => r.value);
}

/** From 1.1.0 on, entries hold variable names instead of values. Files of an older version are updated when read. */
const HISTORY_VERSION = '1.1.0';

/**
 * Deterministic short hash of a string (FNV-1a, 32-bit), hex-encoded.
 * Not cryptographic — only used to disambiguate history filenames that
 * share a basename but live at different paths.
 */
function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Derive a safe, collision-resistant filename from a .void file path.
 *
 * Two distinct files with the same basename (e.g. `team-a/login.void` and
 * `team-b/login.void`) must never map to the same history file, so the
 * filename is keyed by the *full* normalized path — the basename is kept
 * only as a human-readable prefix.
 */
function getHistoryFileName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const basename = normalized.split('/').pop()?.replace(/\.void$/, '') || 'unknown';
  const sanitizedBasename = basename.replace(/[^a-zA-Z0-9-_]/g, '_');
  const identityHash = fnv1aHash(normalized.toLowerCase());
  return `${sanitizedBasename}-${identityHash}-history.json`;
}

/**
 * Legacy (pre-#525) filename derivation, kept only so readHistory can fall
 * back to it for backward compatibility. Do not use for new writes.
 */
function getLegacyHistoryFileName(filePath: string): string {
  const basename = filePath.split('/').pop()?.replace(/\.void$/, '') || 'unknown';
  const sanitized = basename.replace(/[^a-zA-Z0-9-_]/g, '_');
  return `${sanitized}-history.json`;
}

const electronAny = () => (window as any).electron;

/**
 * Per-file write lock — serialises concurrent read-modify-write cycles so that
 * two callers targeting the same history file never interleave their writes.
 */
const writeQueues = new Map<string, Promise<void>>();

function withWriteLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = writeQueues.get(key) ?? Promise.resolve();
  let unlock!: () => void;
  const current = new Promise<void>((r) => { unlock = r; });
  writeQueues.set(key, current);
  return prev.then(async () => {
    try {
      return await fn();
    } finally {
      unlock();
      if (writeQueues.get(key) === current) writeQueues.delete(key);
    }
  });
}

/** Clamp retention days to the valid range [1, 90]. Always applied before pruning. */
function clampRetentionDays(days: number): number {
  return Math.min(90, Math.max(1, days));
}

function getRetentionCutoff(retentionDays: number): number {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return todayStart - (retentionDays - 1) * 24 * 60 * 60 * 1000;
}

function pruneEntriesByRetention(entries: HistoryEntry[], retentionDays?: number): HistoryEntry[] {
  if (!retentionDays || retentionDays < 1) return entries;
  const clamped = clampRetentionDays(retentionDays);
  const cutoff = getRetentionCutoff(clamped);
  return entries.filter((e) => e.timestamp >= cutoff);
}

/** Ensure .voiden/history directory exists, only creating what is missing */
async function ensureHistoryDir(projectPath: string): Promise<void> {
  try {
    // Keep runtime artifacts out of VCS for the active project when .gitignore exists.
    // .voiden/* already covers every history file. A line per file would rewrite
    // .gitignore on the first send from each file, and that write makes the
    // watcher reload the whole file tree.
    await electronAny()?.git?.updateGitignore?.(['.voiden/*', '.voiden/**'], projectPath);

    const voidenExists = await electronAny()?.files?.getDirectoryExist(projectPath, '.voiden');
    if (!voidenExists) {
      await electronAny()?.files?.createDirectory(projectPath, '.voiden');
    }
    const voidenPath = await electronAny()?.utils?.pathJoin(projectPath, '.voiden');
    if (voidenPath) {
      const historyExists = await electronAny()?.files?.getDirectoryExist(voidenPath, 'history');
      if (!historyExists) {
        await electronAny()?.files?.createDirectory(voidenPath, 'history');
      }
    }
  } catch {}
}

/** Entries within the retention period, with variable names in them. `changed` means the file needs saving. */
async function loadEntries(parsed: HistoryFile, filePath: string, retentionDays?: number) {
  const kept = pruneEntriesByRetention(parsed.entries ?? [], retentionDays);
  let history: HistoryFile = { version: parsed.version ?? '1.0.0', filePath, entries: kept };
  let changed = (parsed.entries?.length ?? 0) !== kept.length;
  if (history.version !== HISTORY_VERSION) {
    try {
      history = { version: HISTORY_VERSION, filePath, entries: await nameValuesInOldEntries(kept, filePath) };
      changed = true;
    } catch (e) {
      console.warn('[history] Could not update older entries, will try again:', e);
    }
  }
  return { history, changed };
}

/** Read history file for a given .void file path and optionally prune by retention days */
export function readHistory(projectPath: string, filePath: string, retentionDays?: number): Promise<HistoryFile> {
  return withWriteLock(`${projectPath}::${getHistoryFileName(filePath)}`, () => loadHistory(projectPath, filePath, retentionDays));
}

/** readHistory for callers that already hold the file's write lock. */
async function loadHistory(projectPath: string, filePath: string, retentionDays?: number): Promise<HistoryFile> {
  const fileName = getHistoryFileName(filePath);
  try {
    const historyPath = await electronAny()?.utils?.pathJoin(
      projectPath,
      '.voiden',
      'history',
      fileName,
    );
    if (historyPath) {
      let content = await electronAny()?.files?.read(historyPath);
      let migratedFromLegacy = false;

      // Backward-compat fallback: if the new hashed-name file doesn't exist yet,
      // check for a legacy <basename>-history.json. Only adopt it if its stored
      // filePath matches this file exactly — a legacy file whose filePath points
      // elsewhere was last written by a different, basename-colliding file (the
      // #520 bug) and must not be adopted here.
      if (!content) {
        const legacyFileName = getLegacyHistoryFileName(filePath);
        const legacyPath = await electronAny()?.utils?.pathJoin(
          projectPath,
          '.voiden',
          'history',
          legacyFileName,
        );
        if (legacyPath) {
          const legacyContent = await electronAny()?.files?.read(legacyPath);
          if (legacyContent) {
            try {
              const legacyParsed = JSON.parse(legacyContent) as HistoryFile;
              if (legacyParsed.filePath === filePath) {
                content = legacyContent;
                migratedFromLegacy = true;
              }
            } catch { /* corrupt legacy file — ignore, fall through to fresh history */ }
          }
        }
      }

      if (content) {
        const parsed = JSON.parse(content) as HistoryFile;
        const { history, changed } = await loadEntries(parsed, parsed.filePath ?? filePath, retentionDays);

        // Persist under the new name if the entries changed, or if this
        // was just migrated from the legacy file — either way, from this
        // point on the new-named file is authoritative and the legacy
        // fallback path is not consulted again for this file.
        if (migratedFromLegacy || changed) {
          await electronAny()?.files?.write(historyPath, JSON.stringify(history, null, 2));
        }

        return history;
      }
    }
  } catch {}
  return { version: HISTORY_VERSION, filePath, entries: [] };
}

/** Append a new entry and prune old ones by retention days, then persist to disk */
export function appendToHistory(
  projectPath: string,
  filePath: string,
  entry: HistoryEntry,
  retentionDays: number,
): Promise<HistoryFile> {
  const lockKey = `${projectPath}::${getHistoryFileName(filePath)}`;
  return withWriteLock(lockKey, async () => {
    await ensureHistoryDir(projectPath);
    const history = await loadHistory(projectPath, filePath, retentionDays);

    history.entries.unshift(entry);
    history.entries = pruneEntriesByRetention(history.entries, retentionDays);

    const fileName = getHistoryFileName(filePath);
    const historyPath = await electronAny()?.utils?.pathJoin(
      projectPath,
      '.voiden',
      'history',
      fileName,
    );
    if (historyPath) {
      await electronAny()?.files?.write(historyPath, JSON.stringify(history, null, 2));
    }

    return history;
  });
}

/** Clear all history for a given .void file */
export async function clearHistory(projectPath: string, filePath: string): Promise<void> {
  await ensureHistoryDir(projectPath);
  const fileName = getHistoryFileName(filePath);
  const historyPath = await electronAny()?.utils?.pathJoin(
    projectPath,
    '.voiden',
    'history',
    fileName,
  );
  if (historyPath) {
    const empty: HistoryFile = { version: HISTORY_VERSION, filePath, entries: [] };
    await electronAny()?.files?.write(historyPath, JSON.stringify(empty, null, 2));
  }
}

/**
 * Read all history entries across every .void file in the project.
 * Returns a flat list sorted newest-first, each entry annotated with its source file path.
 */
export async function readAllHistory(projectPath: string, retentionDays?: number): Promise<HistoryEntryWithFile[]> {
  try {
    const historyDirPath = await electronAny()?.utils?.pathJoin(projectPath, '.voiden', 'history');
    if (!historyDirPath) return [];

    const fileNames: string[] = await electronAny()?.files?.listDir(historyDirPath) ?? [];
    const jsonFiles = fileNames.filter((name: string) => name.endsWith('.json'));

    const allEntries: HistoryEntryWithFile[] = [];

    await Promise.all(
      jsonFiles.map((fileName: string) => withWriteLock(`${projectPath}::${fileName}`, async () => {
        try {
          const filePath = await electronAny()?.utils?.pathJoin(historyDirPath, fileName);
          if (!filePath) return;
          const content = await electronAny()?.files?.read(filePath);
          if (!content) return;
          const parsed = JSON.parse(content) as HistoryFile;
          const { history, changed } = await loadEntries(parsed, parsed.filePath ?? '', retentionDays);

          // Persist if entries changed (same as readHistory does)
          if (changed) {
            await electronAny()?.files?.write(filePath, JSON.stringify(history, null, 2));
          }

          history.entries.forEach((e) => allEntries.push({ ...e, filePath: parsed.filePath ?? '' }));
        } catch { /* skip corrupt files */ }
      })),
    );

    return allEntries.sort((a, b) => b.timestamp - a.timestamp);
  } catch {
    return [];
  }
}

/** Clear all history files in the project (writes empty entry lists, preserving file structure) */
export async function clearAllHistory(projectPath: string): Promise<void> {
  try {
    const historyDirPath = await electronAny()?.utils?.pathJoin(projectPath, '.voiden', 'history');
    if (!historyDirPath) return;
    const fileNames: string[] = await electronAny()?.files?.listDir(historyDirPath) ?? [];
    const jsonFiles = fileNames.filter((name: string) => name.endsWith('.json'));
    await Promise.all(
      jsonFiles.map(async (fileName: string) => {
        try {
          const filePath = await electronAny()?.utils?.pathJoin(historyDirPath, fileName);
          if (!filePath) return;
          const content = await electronAny()?.files?.read(filePath);
          if (!content) return;
          const parsed = JSON.parse(content) as HistoryFile;
          const empty: HistoryFile = { version: HISTORY_VERSION, filePath: parsed.filePath ?? '', entries: [] };
          await electronAny()?.files?.write(filePath, JSON.stringify(empty, null, 2));
        } catch { /* skip corrupt files */ }
      }),
    );
  } catch { }
}

/** Remove specific entry IDs from their respective history files */
export async function removeEntriesFromHistory(
  projectPath: string,
  filePathToIds: Map<string, string[]>,
): Promise<void> {
  await Promise.all(
    Array.from(filePathToIds.entries()).map(([voidFilePath, idsToRemove]) =>
      withWriteLock(`${projectPath}::${getHistoryFileName(voidFilePath)}`, async () => {
      try {
        const idSet = new Set(idsToRemove);
        const history = await loadHistory(projectPath, voidFilePath);
        history.entries = history.entries.filter((e) => !idSet.has(e.id));
        const historyPath = await electronAny()?.utils?.pathJoin(
          projectPath,
          '.voiden',
          'history',
          getHistoryFileName(voidFilePath),
        );
        if (historyPath) {
          await electronAny()?.files?.write(historyPath, JSON.stringify(history, null, 2));
        }
      } catch { }
    })),
  );
}

/**
 * Read all history entries for a specific plugin source across the whole project.
 * Useful for plugins that want to retrieve only their own saved sessions.
 */
export async function readHistoryBySource(
  projectPath: string,
  source: string,
  retentionDays?: number,
): Promise<HistoryEntryWithFile[]> {
  const all = await readAllHistory(projectPath, retentionDays);
  return all.filter((e) => e.source === source);
}

/** Build a minimal cURL command from a history entry for replay */
export function buildCurlFromEntry(entry: HistoryEntry, projectPath?: string): string {
  const parts: string[] = ['curl'];

  const method = (entry.request.method || 'GET').toUpperCase();
  parts.push(`-X ${method}`);
  parts.push(`"${entry.request.url}"`);

  // Determine effective content type
  const contentType = entry.request.contentType;
  const hasContentTypeHeader = entry.request.headers?.some(
    (h) => h.key.toLowerCase() === 'content-type',
  ) ?? false;
  const effectiveContentType = (
    entry.request.headers?.find((h) => h.key.toLowerCase() === 'content-type')?.value ??
    contentType ??
    ''
  ).toLowerCase();
  const isMultipart = effectiveContentType.includes('multipart');

  // Output explicit headers (skip Content-Type for multipart — curl sets it with correct boundary)
  if (entry.request.headers && entry.request.headers.length > 0) {
    for (const h of entry.request.headers) {
      if (!h.key || !h.value) continue;
      if (isMultipart && h.key.toLowerCase() === 'content-type') continue;
      const escaped = h.value.replace(/"/g, '\\"');
      parts.push(`-H "${h.key}: ${escaped}"`);
    }
  }

  // Inject Content-Type from body-node field if absent in headers (non-multipart only)
  if (contentType && !hasContentTypeHeader && !isMultipart) {
    parts.push(`-H "Content-Type: ${contentType}"`);
  }

  if (isMultipart) {
    const fileKeys = new Set((entry.request.fileAttachments ?? []).map((a) => a.key));
    for (const att of (entry.request.fileAttachments ?? [])) {
      let filePath = att.path ?? att.name;
      // If path is not absolute, resolve it relative to the project root so
      // the generated -F flag works regardless of the shell's working directory.
      if (projectPath && filePath) {
        // A path is truly absolute only if it begins with the projectPath prefix or is a
        // Windows drive-letter path. A leading "/" alone is insufficient — fileLink nodes
        // store project-relative paths like "/README.md" that start with "/" but are NOT
        // filesystem-absolute.
        const isAbsolute = filePath.startsWith(projectPath) || /^[A-Za-z]:[/\\]/.test(filePath);
        if (!isAbsolute) {
          filePath = projectPath.replace(/[/\\]+$/, '') + '/' + filePath.replace(/^[/\\]+/, '');
        }
      }
      parts.push(`-F "${att.key}=@${filePath}"`);
    }

    // Also output text (non-file) fields from the pipe-separated body summary
    if (entry.request.body) {
      for (const field of entry.request.body.split(' | ')) {
        const eqIdx = field.indexOf('=');
        if (eqIdx === -1) continue;
        const key = field.slice(0, eqIdx).trim();
        if (fileKeys.has(key)) continue; // already added as -F file
        const val = field.slice(eqIdx + 1).trim();
        if (val.startsWith('@')) continue; // file reference — skip (handled above)
        parts.push(`-F "${key}=${val}"`);
      }
    }
  } else if (entry.request.body) {
    const escaped = entry.request.body.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    parts.push(`-d "${escaped}"`);
  }

  return parts.join(' \\\n  ');
}
