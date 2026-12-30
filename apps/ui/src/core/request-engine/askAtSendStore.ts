import { create } from "zustand";

/**
 * Ask-at-send prompt state (`{{?name}}`).
 *
 * Values are remembered for this app session only, to prefill the next prompt.
 * They are never written to the .void file or to an environment.
 */
export interface AskAtSendRequest {
  names: string[];
  prefill: Record<string, string>;
  resolve: (values: Record<string, string> | null) => void;
}

/** Thrown when the user cancels the ask-at-send dialog; callers abort the send quietly. */
export class AskAtSendCancelledError extends Error {
  constructor() {
    super("Request was cancelled");
    // Reuses the app's existing AbortError handling, which aborts quietly.
    this.name = "AbortError";
  }
}

interface AskAtSendState {
  request: AskAtSendRequest | null;
  lastValues: Record<string, string>;
  rememberValues: (values: Record<string, string>) => void;
}

export const useAskAtSendStore = create<AskAtSendState>((set) => ({
  request: null,
  lastValues: {},
  rememberValues: (values) =>
    set((state) => ({ lastValues: { ...state.lastValues, ...values } })),
}));

/** Ask the user for the given variable names once for this send. Resolves null on cancel. */
export function requestAskAtSendValues(names: string[]): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    const prefill = { ...useAskAtSendStore.getState().lastValues };
    useAskAtSendStore.setState({ request: { names, prefill, resolve } });
  });
}

export function resolveAskAtSendDialog(values: Record<string, string> | null): void {
  const { request } = useAskAtSendStore.getState();
  if (!request) return;
  useAskAtSendStore.setState({ request: null });
  if (values) useAskAtSendStore.getState().rememberValues(values);
  request.resolve(values);
}
