import { create } from "zustand";

/** What a commit-file tab shows: the commit's changes to the file, or the whole file as it was. */
export type CommitFileMode = "changes" | "file";

/**
 * Kept outside the tab's meta: opening a tab that's already open reuses it as is, so
 * "Open Changes" and "Open File at This Commit" switch the same tab through here.
 */
export const useCommitFileModeStore = create<{
  modes: Record<string, CommitFileMode>;
  setMode: (tabId: string, mode: CommitFileMode) => void;
}>((set) => ({
  modes: {},
  setMode: (tabId, mode) => set((s) => ({ modes: { ...s.modes, [tabId]: mode } })),
}));

/** One tab per file per commit, whichever way it was opened. */
export const commitFileTabId = (commitHash: string, filePath: string) => `commit-file-${commitHash}-${filePath}`;
