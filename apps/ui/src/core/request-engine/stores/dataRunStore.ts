import { create } from "zustand";

/** One request's outcome in one row of a data run. */
export interface DataRunRequestResult {
  sectionIndex: number;
  label?: string;
  ok: boolean;
  status?: number;
  error?: string;
}

/**
 * What the response panel shows for one request of a row: the same shape as
 * a response store section, kept per row so every row stays viewable after
 * the next row's response replaces it in the response store.
 */
export interface DataRunSectionResponse {
  responseDoc: any;
  responseMarkdown: string | null;
  error: string | null;
  timestamp: number;
  sectionLabel?: string;
  sectionColorIndex?: number;
}

/** One row of a data run. */
export interface DataRunRow {
  index: number;
  name?: string;
  results: DataRunRequestResult[];
  /** The responses of this row's requests, by section index. */
  responses: Record<number, DataRunSectionResponse>;
}

/** The last Run All over a file's data rows. */
export interface DataRun {
  total: number;
  running: boolean;
  /** The rows run so far, in run order. */
  rows: DataRunRow[];
  /** The row the response panel shows; null follows the latest row. */
  viewRow: number | null;
}

interface DataRunStore {
  /** The last data run per tab, shown in the response panel. */
  runs: Record<string, DataRun>;
  start: (tabId: string, total: number) => void;
  /** A row starts running. */
  beginRow: (tabId: string, row: { index: number; name?: string }) => void;
  record: (
    tabId: string,
    row: { index: number; name?: string },
    result: DataRunRequestResult,
    response?: DataRunSectionResponse,
  ) => void;
  finish: (tabId: string) => void;
  clear: (tabId: string) => void;
  /** Show a row in the response panel; null follows the latest row. */
  setViewRow: (tabId: string, index: number | null) => void;
}

const withRow = (run: DataRun, row: { index: number; name?: string }, update: (r: DataRunRow) => DataRunRow): DataRun => {
  const rows = [...run.rows];
  const at = rows.findIndex((r) => r.index === row.index);
  if (at >= 0) rows[at] = update(rows[at]);
  else rows.push(update({ index: row.index, name: row.name, results: [], responses: {} }));
  return { ...run, rows };
};

export const useDataRunStore = create<DataRunStore>((set) => ({
  runs: {},
  start: (tabId, total) =>
    set((state) => ({ runs: { ...state.runs, [tabId]: { total, running: true, rows: [], viewRow: null } } })),
  beginRow: (tabId, row) =>
    set((state) => {
      const run = state.runs[tabId];
      if (!run) return state;
      return { runs: { ...state.runs, [tabId]: withRow(run, row, (r) => r) } };
    }),
  record: (tabId, row, result, response) =>
    set((state) => {
      const run = state.runs[tabId];
      if (!run) return state;
      return {
        runs: {
          ...state.runs,
          [tabId]: withRow(run, row, (r) => ({
            ...r,
            results: [...r.results, result],
            responses: response ? { ...r.responses, [result.sectionIndex]: response } : r.responses,
          })),
        },
      };
    }),
  finish: (tabId) =>
    set((state) => {
      const run = state.runs[tabId];
      if (!run) return state;
      return { runs: { ...state.runs, [tabId]: { ...run, running: false } } };
    }),
  clear: (tabId) =>
    set((state) => {
      if (!state.runs[tabId]) return state;
      const { [tabId]: _removed, ...rest } = state.runs;
      return { runs: rest };
    }),
  setViewRow: (tabId, index) =>
    set((state) => {
      const run = state.runs[tabId];
      if (!run) return state;
      return { runs: { ...state.runs, [tabId]: { ...run, viewRow: index } } };
    }),
}));

/** A row passed when every request in it succeeded. */
export function dataRunRowPassed(row: DataRunRow): boolean {
  return row.results.every((r) => r.ok);
}

/**
 * The row the response panel shows: the picked row, or while following, the
 * latest row that has a response (the row just started has none yet).
 */
export function displayedDataRow(run: DataRun): DataRunRow | undefined {
  if (run.viewRow !== null) {
    const picked = run.rows.find((r) => r.index === run.viewRow);
    if (picked) return picked;
  }
  for (let i = run.rows.length - 1; i >= 0; i--) {
    if (Object.keys(run.rows[i].responses).length > 0) return run.rows[i];
  }
  return undefined;
}
