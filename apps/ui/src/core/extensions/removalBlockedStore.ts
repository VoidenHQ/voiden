import { create } from "zustand";

/** What the main process returns when a plugin refuses to be removed or disabled right now. */
export interface RemovalBlock {
  extensionId: string;
  count: number;
  /** What is still active, e.g. "scheduled APIs". */
  label?: string;
  action: "remove" | "disable";
}

interface RemovalBlockedState {
  block: RemovalBlock | null;
  show: (block: RemovalBlock) => void;
  dismiss: () => void;
}

export const useRemovalBlockedStore = create<RemovalBlockedState>((set) => ({
  block: null,
  show: (block) => set({ block }),
  dismiss: () => set({ block: null }),
}));

/** True (and opens the dialog) when `result` is a "blocked" answer from the main process. */
export function showIfRemovalBlocked(
  result: any,
  extensionId: string,
  action: RemovalBlock["action"],
): boolean {
  if (!result?.blocked) return false;
  useRemovalBlockedStore.getState().show({ extensionId, count: result.count, label: result.label, action });
  return true;
}
