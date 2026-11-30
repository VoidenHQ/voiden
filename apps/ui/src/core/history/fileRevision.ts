/**
 * Looks up which Git version of a .void file a request ran from, for its history entry (#641).
 */

import type { HistoryGitInfo } from './types';

/**
 * True when the request may have been sent from edits that aren't saved to disk yet.
 * `tabId` is the tab that sent it; without one (a plugin saving a session), any open
 * tab of the file counts.
 */
async function hasUnsavedEdits(filePath: string, tabId?: string): Promise<boolean> {
  const { useEditorStore } = await import('@/core/editors/voiden/VoidenEditor');
  const { unsaved } = useEditorStore.getState();
  if (tabId) return !!unsaved[tabId];
  const tabs = await window.electron?.state.getPanelTabs('main');
  return (tabs?.tabs ?? []).some((t: any) => t.type === 'document' && t.source === filePath && !!unsaved[t.id]);
}

/**
 * The last commit that changed `filePath`, and whether the request may differ from it. Unsaved
 * edits count as uncommitted changes, because requests are sent from the editor's content, not
 * from the file on disk. Undefined when the file isn't committed in a Git repository. Never throws.
 */
export async function captureFileRevision(filePath: string, tabId?: string): Promise<HistoryGitInfo | undefined> {
  try {
    const [revision, unsaved] = await Promise.all([
      window.electron?.git?.fileRevision?.(filePath),
      hasUnsavedEdits(filePath, tabId).catch(() => false),
    ]);
    if (!revision?.commit) return undefined;
    const { commit, shortHash, subject, dirty } = revision;
    return { commit, shortHash, ...(subject ? { subject } : {}), dirty: dirty || unsaved };
  } catch {
    return undefined;
  }
}
