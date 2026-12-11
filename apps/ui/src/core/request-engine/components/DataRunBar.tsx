/**
 * The data run bar of the response panel: after Run All over a file's data
 * rows, it says how the run is going and picks which row's responses the
 * panel shows. While the run goes on, the panel follows the latest row
 * until another row is picked.
 */

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Loader2, Radio, X } from "lucide-react";
import { Tip } from "@/core/components/ui/Tip";
import { dataRunRowPassed, displayedDataRow, useDataRunStore, type DataRunRow } from "../stores/dataRunStore";

const rowTitle = (row: DataRunRow) => `Row ${row.index}${row.name ? ` · ${row.name}` : ""}`;

const RowStatus = ({ row, running }: { row: DataRunRow; running: boolean }) => {
  if (running && row.results.length === 0) return <Loader2 size={11} className="animate-spin text-comment flex-shrink-0" />;
  return dataRunRowPassed(row)
    ? <Check size={11} className="flex-shrink-0" style={{ color: "var(--success, #4ade80)" }} />
    : <X size={11} className="flex-shrink-0" style={{ color: "var(--error, #f87171)" }} />;
};

/** The first failed request of a row, as status or error text. */
const rowDetail = (row: DataRunRow) => {
  const failed = row.results.find((r) => !r.ok);
  if (!failed) return row.results.map((r) => r.status).filter(Boolean).join(", ");
  return failed.status ? String(failed.status) : failed.error ? "error" : "failed";
};

export function DataRunBar({ tabId }: { tabId: string }) {
  const run = useDataRunStore((s) => s.runs[tabId]);
  const setViewRow = useDataRunStore((s) => s.setViewRow);
  const clear = useDataRunStore((s) => s.clear);
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (listRef.current && !listRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  if (!run) return null;

  const shown = displayedDataRow(run);
  const shownAt = shown ? run.rows.indexOf(shown) : -1;
  // A row that has started counts as done only once it has a result per request.
  const finished = run.rows.filter((r) => r.results.length > 0);
  const passed = finished.filter(dataRunRowPassed).length;
  const failed = finished.length - passed;
  const current = run.rows[run.rows.length - 1];
  const following = run.viewRow === null;

  const go = (at: number) => {
    const row = run.rows[at];
    if (row) setViewRow(tabId, row.index);
  };

  return (
    <div className="border-b border-border bg-bg px-3 py-1.5 flex-shrink-0 text-xs flex items-center gap-2 min-w-0" data-testid="data-run-bar">
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        {run.running ? (
          <>
            <Loader2 size={12} className="animate-spin text-comment flex-shrink-0" />
            <Tip label={`Running row ${current?.index ?? 1} of ${run.total}`} side="bottom">
              <span className="whitespace-nowrap font-mono">{current?.index ?? 1}/{run.total}</span>
            </Tip>
          </>
        ) : (
          <Tip label={`Ran ${finished.length} of ${run.total} row${run.total === 1 ? "" : "s"}`} side="bottom">
            <span className="whitespace-nowrap font-mono">{finished.length}/{run.total} rows</span>
          </Tip>
        )}
        <span className="flex-shrink-0 whitespace-nowrap" style={{ color: "var(--success, #4ade80)" }}>{passed} ✓</span>
        {failed > 0 && <span className="flex-shrink-0 whitespace-nowrap" style={{ color: "var(--error, #f87171)" }}>{failed} ✗</span>}
      </div>

      <div className="flex items-center gap-1 flex-shrink-0">
        <Tip label="Previous row" side="bottom">
          <button
            type="button"
            className="p-0.5 rounded text-comment hover:text-text disabled:opacity-30"
            disabled={shownAt <= 0}
            onClick={() => go(shownAt - 1)}
          >
            <ChevronLeft size={14} />
          </button>
        </Tip>

        <div className="relative" ref={listRef}>
          <button
            type="button"
            className="flex items-center gap-1 px-1.5 py-0.5 rounded border border-border hover:bg-active max-w-[12rem]"
            onClick={() => setOpen((v) => !v)}
            disabled={!shown}
          >
            {shown && <RowStatus row={shown} running={run.running} />}
            <span className="truncate">{shown ? rowTitle(shown) : "Waiting for the first response"}</span>
            <ChevronDown size={12} className="text-comment flex-shrink-0" />
          </button>
          {open && (
            <div
              className="absolute right-0 top-full mt-1 z-50 w-64 max-h-72 overflow-y-auto rounded border border-border bg-bg shadow-lg py-1"
              role="listbox"
            >
              {run.rows.map((row, at) => (
                <button
                  type="button"
                  key={row.index}
                  role="option"
                  aria-selected={at === shownAt}
                  className="w-full flex items-center gap-2 px-2 py-1 text-left hover:bg-active"
                  style={at === shownAt ? { backgroundColor: "var(--ui-line)" } : undefined}
                  onClick={() => {
                    go(at);
                    setOpen(false);
                  }}
                >
                  <RowStatus row={row} running={run.running} />
                  <span className="truncate flex-1">{rowTitle(row)}</span>
                  <span className="text-comment font-mono flex-shrink-0">{rowDetail(row)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <Tip label="Next row" side="bottom">
          <button
            type="button"
            className="p-0.5 rounded text-comment hover:text-text disabled:opacity-30"
            disabled={shownAt < 0 || shownAt >= run.rows.length - 1}
            onClick={() => go(shownAt + 1)}
          >
            <ChevronRight size={14} />
          </button>
        </Tip>

        {run.running && !following && (
          <Tip label="Follow the row that is running" side="bottom">
            <button
              type="button"
              className="flex items-center gap-1 px-1.5 py-0.5 rounded text-comment hover:text-text"
              onClick={() => setViewRow(tabId, null)}
            >
              <Radio size={12} />
              Live
            </button>
          </Tip>
        )}

        {!run.running && (
          <Tip label="Dismiss data run" side="bottom">
            <button
              type="button"
              aria-label="Dismiss data run"
              className="p-0.5 text-comment hover:text-text rounded"
              onClick={() => clear(tabId)}
            >
              <X size={12} />
            </button>
          </Tip>
        )}
      </div>
    </div>
  );
}
