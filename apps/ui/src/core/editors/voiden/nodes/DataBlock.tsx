/**
 * Data block (`type: data`)
 *
 * Attaches a .csv, .json or .yaml file to a .void file. Every request in the
 * file can then read the current row as `{{data.<column>}}`:
 * - Send runs once, with the preview row picked here.
 * - Run All runs every request once per row (the runner does the same).
 *
 * The file is only referenced (`source`, project-relative), never copied, so
 * editing it updates the block. Parsing happens in the main process with the
 * runner's parser, so the preview matches what a run will use.
 */

import React, { useEffect, useRef, useState } from "react";
import { Node, mergeAttributes } from "@tiptap/core";
import { NodeViewProps, NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, Copy, FileSpreadsheet, Loader, PlayCircle, RefreshCw, X } from "lucide-react";
import { RequestBlockHeader } from "./RequestBlockHeader";
import { useGetActiveDocument } from "@/core/documents/hooks";
import { useSendRequest } from "@/core/request-engine";
import {
  DATA_BLOCK_TYPE,
  DATA_PAGE_SIZE,
  loadDataRows,
  previewRowIndex,
} from "@/core/request-engine/dataRows";
import { useDataRunStore } from "@/core/request-engine/stores/dataRunStore";
import { updateInlineDataKeys } from "../extensions/InlineVarSuggestion";

const DATA_EXTENSIONS = [".csv", ".json", ".yaml", ".yml"];
const isDataFile = (p: string) => DATA_EXTENSIONS.some((ext) => p.toLowerCase().endsWith(ext));
/** Files inside hidden folders (.voiden/ history, .git/ and so on) aren't test data. */
const isInHiddenFolder = (p: string, root: string) =>
  (p.startsWith(root) ? p.slice(root.length) : p).split(/[\\/]/).slice(0, -1).some((part) => part.startsWith("."));

const DataBlockHelp = () => (
  <div className="space-y-2 text-xs">
    <p>
      Attach a <code>.csv</code>, <code>.json</code> or <code>.yaml</code> file. Every request in this file can read the
      current row as <code>{"{{data.<column>}}"}</code>.
    </p>
    <p>
      <strong>Send</strong> runs once with the preview row. <strong>Run all rows</strong> (or Run All) runs every
      request once per row, and the response panel lets you step through every row's responses.
      <code>voiden-runner run</code> does the same in CI.
    </p>
    <p>
      A <code>name</code> column labels the row. In JSON or YAML, a row with <code>enabled: false</code> is skipped.
    </p>
  </div>
);

/** Finds data files in the project, for the `@` picker. */
function useDataFileSearch(projectRoot: string | undefined, query: string | null) {
  return useQuery({
    queryKey: ["data-block:files", projectRoot, query],
    enabled: !!projectRoot && query !== null,
    queryFn: async () => {
      const list = window.electron?.files?.flatList;
      if (!list || !projectRoot) return [];
      const queries = query ? [query] : DATA_EXTENSIONS.slice(0, 3);
      const results = await Promise.all(queries.map((q) => list(projectRoot, null, q)));
      const seen = new Set<string>();
      return results
        .flat()
        .filter((f) => isDataFile(f.path) && !isInHiddenFolder(f.path, projectRoot) && !seen.has(f.path) && seen.add(f.path))
        .slice(0, 20);
    },
  });
}

const FilePicker = ({
  projectRoot,
  onPick,
  disabled,
}: {
  projectRoot: string | undefined;
  onPick: (absolutePath: string) => void;
  disabled: boolean;
}) => {
  const [value, setValue] = useState("");
  const [active, setActive] = useState(0);
  const query = value.startsWith("@") ? value.slice(1).trim() : null;
  const { data: files = [], isFetching } = useDataFileSearch(projectRoot, query);

  useEffect(() => setActive(0), [query]);

  const browse = async () => {
    const picked = await window.electron?.dialog?.openFile({
      defaultPath: projectRoot,
      properties: ["openFile"],
      filters: [{ name: "Data files", extensions: ["csv", "json", "yaml", "yml"] }],
    });
    if (picked?.[0]) onPick(picked[0]);
  };

  return (
    <div className="p-3 space-y-2" contentEditable={false}>
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={value}
          disabled={disabled}
          placeholder="Type @ to attach a .csv, .json or .yaml file"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (query === null || files.length === 0) return;
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(files.length - 1, i + 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
            if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); onPick(files[active].path); }
            if (e.key === "Escape") setValue("");
          }}
          className="flex-1 bg-transparent text-xs px-2 py-1 rounded border outline-none"
          style={{ borderColor: "var(--ui-line)", color: "var(--editor-fg)" }}
        />
        <button
          type="button"
          disabled={disabled}
          onClick={browse}
          className="text-xs px-2 py-1 rounded border hover:bg-active"
          style={{ borderColor: "var(--ui-line)" }}
        >
          Browse…
        </button>
      </div>
      {query !== null && (
        <div className="rounded border text-xs max-h-56 overflow-auto" style={{ borderColor: "var(--ui-line)" }}>
          {isFetching && files.length === 0 && <div className="px-2 py-1.5 text-comment">Searching…</div>}
          {!isFetching && files.length === 0 && <div className="px-2 py-1.5 text-comment">No .csv, .json or .yaml files found</div>}
          {files.map((file, i) => (
            <button
              type="button"
              key={file.path}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => onPick(file.path)}
              className="w-full text-left px-2 py-1.5 flex items-center gap-2"
              style={{ backgroundColor: i === active ? "var(--ui-line)" : undefined }}
            >
              <FileSpreadsheet size={12} className="shrink-0" />
              <span className="font-medium">{file.name}</span>
              <span className="text-comment truncate">
                {projectRoot && file.path.startsWith(projectRoot) ? file.path.slice(projectRoot.length + 1) : file.path}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

// The editor styles every table cell for the request tables (`.ProseMirror td`
// sets width: 100%, padding, height and word-break), which would stretch the
// first column and wrap values here, so the data table sets its own. The table
// uses a fixed layout, so the columns (# included) share its width equally and
// a long value is cut off with its full text in the tooltip.
const CELL_STYLE: React.CSSProperties = {
  width: "auto",
  height: "auto",
  padding: "4px 8px",
  fontSize: "inherit",
  wordBreak: "normal",
  borderBottom: "none",
};

const ColumnChip = ({ column }: { column: string }) => {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={`Copy {{data.${column}}}`}
      onClick={async () => {
        await navigator.clipboard.writeText(`{{data.${column}}}`);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
      className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded hover:opacity-80"
      style={{ backgroundColor: "var(--ui-line)", color: "var(--syntax-tag)" }}
    >
      {copied ? <Check size={10} /> : <Copy size={10} />}
      {column}
    </button>
  );
};

const DataBlockView = (props: NodeViewProps) => {
  const { node, updateAttributes, editor, deleteNode } = props;
  const source: string | undefined = node.attrs.source || undefined;
  const isEditable = editor.isEditable && !node.attrs.importedFrom;
  const { data: activeDocument } = useGetActiveDocument();
  const voidFilePath: string | undefined = activeDocument?.source ?? undefined;
  const [projectRoot, setProjectRoot] = useState<string | undefined>();
  const { runAll, cancelRequest } = useSendRequest(editor);
  const tabId: string | undefined = activeDocument?.id;
  // The run's rows and responses show in the response panel; the block only
  // starts and stops it.
  const isRunning = useDataRunStore((s) => Boolean(tabId && s.runs[tabId]?.running));

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const root = (voidFilePath && (await window.electron?.path?.findProjectRoot(voidFilePath)))
        || (await window.electron?.directories?.getActive());
      if (!cancelled) setProjectRoot(root ?? undefined);
    })();
    return () => { cancelled = true; };
  }, [voidFilePath]);

  // The preview shows one page of rows at a time, starting on the page with the Send row.
  const [page, setPage] = useState(() => Math.floor(Math.max((node.attrs.previewRow ?? 1) - 1, 0) / DATA_PAGE_SIZE));
  useEffect(() => setPage(0), [source]);
  const offset = page * DATA_PAGE_SIZE;

  const preview = useQuery({
    queryKey: ["data-block:preview", voidFilePath, source, page],
    enabled: !!source,
    refetchOnWindowFocus: true,
    // Keep the current page on screen while the next one loads.
    placeholderData: (previous) => previous,
    queryFn: () => loadDataRows(voidFilePath, source!, DATA_PAGE_SIZE, offset),
  });

  const attach = async (absolutePath: string) => {
    const relative = projectRoot && absolutePath.startsWith(projectRoot)
      ? (await window.electron?.path?.toRelative(projectRoot, absolutePath)) ?? absolutePath
      : absolutePath;
    updateAttributes({ source: relative, previewRow: 1 });
  };

  const result = preview.data;
  const total = result?.ok ? result.total : 0;
  const selectedRow = previewRowIndex(node.attrs.previewRow ?? undefined, total);

  // Keep the saved preview row in range when the file shrinks.
  const lastTotal = useRef(0);
  useEffect(() => {
    if (!result?.ok || !isEditable) return;
    if (lastTotal.current !== result.total && node.attrs.previewRow && node.attrs.previewRow > result.total) {
      updateAttributes({ previewRow: 1 });
    }
    lastTotal.current = result.total;
  }, [result, isEditable]); // eslint-disable-line react-hooks/exhaustive-deps

  // Offer the columns when typing {{data. in this file.
  useEffect(() => {
    if (result?.ok) updateInlineDataKeys(result.columns);
  }, [result]);
  useEffect(() => () => updateInlineDataKeys([]), []);

  const pageCount = Math.max(1, Math.ceil(total / DATA_PAGE_SIZE));
  // A separate label column only when the label isn't already one of the
  // columns (`__name__`, or a JSON row's `name` beside its `variables`).
  const showLabel = Boolean(result?.ok && !result.columns.includes("name") && result.rows.some((r) => r.name));
  // Back to the last page when the file shrinks below the current one.
  useEffect(() => {
    if (result?.ok && page > pageCount - 1) setPage(pageCount - 1);
  }, [result, page, pageCount]);
  const firstShown = total === 0 ? 0 : offset + 1;
  const lastShown = Math.min(offset + DATA_PAGE_SIZE, total);
  const selectedName = result?.ok ? result.rows[selectedRow - 1 - offset]?.name : undefined;

  const [rowInput, setRowInput] = useState(String(selectedRow));
  useEffect(() => setRowInput(String(selectedRow)), [selectedRow]);
  const commitRowInput = () => {
    const n = Number(rowInput);
    if (Number.isInteger(n) && n >= 1 && n <= total) {
      updateAttributes({ previewRow: n });
      setPage(Math.floor((n - 1) / DATA_PAGE_SIZE));
    } else {
      setRowInput(String(selectedRow));
    }
  };

  const header = (
    <RequestBlockHeader
      withBorder
      title="Data"
      editor={editor}
      importedDocumentId={node.attrs.importedFrom}
      helpContent={<DataBlockHelp />}
      actions={
        source ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              title="Reload the data file"
              onClick={() => preview.refetch()}
              className="p-1 rounded opacity-60 hover:opacity-100"
            >
              <RefreshCw size={11} className={preview.isFetching ? "animate-spin" : undefined} />
            </button>
            {isEditable && (
              <button
                type="button"
                title="Detach the data file"
                onClick={() => updateAttributes({ source: null, previewRow: null })}
                className="p-1 rounded opacity-60 hover:opacity-100"
              >
                <X size={11} />
              </button>
            )}
          </div>
        ) : isEditable ? (
          <button
            type="button"
            title="Remove block"
            onClick={() => deleteNode()}
            className="p-1 rounded opacity-60 hover:opacity-100"
          >
            <X size={11} />
          </button>
        ) : undefined
      }
    />
  );

  return (
    <NodeViewWrapper spellCheck="false" className="my-2" data-type={DATA_BLOCK_TYPE}>
      <div className="rounded border overflow-hidden" style={{ borderColor: "var(--ui-line)" }}>
        {header}
        {!source ? (
          <FilePicker projectRoot={projectRoot} onPick={attach} disabled={!isEditable} />
        ) : (
          <div className="p-3 space-y-3 text-xs" contentEditable={false}>
            <div className="flex items-center gap-2 flex-wrap">
              <FileSpreadsheet size={13} />
              <span className="font-medium">{source}</span>
              {result?.ok && (
                <span className="text-comment">
                  {result.total} row{result.total === 1 ? "" : "s"} · {result.columns.length} column{result.columns.length === 1 ? "" : "s"}
                </span>
              )}
              {preview.isLoading && <Loader size={12} className="animate-spin" />}
            </div>

            {result && !result.ok && (
              <div className="rounded px-2 py-1.5" style={{ color: "var(--icon-error)", backgroundColor: "var(--ui-line)" }}>
                {result.error}
              </div>
            )}

            {result?.ok && (
              <>
                <div className="flex items-center gap-1 flex-wrap">
                  {result.columns.map((column) => <ColumnChip key={column} column={column} />)}
                </div>

                <div className="overflow-x-auto rounded border" style={{ borderColor: "var(--ui-line)" }}>
                  <table className="text-[11px] border-collapse whitespace-nowrap" style={{ width: "100%", tableLayout: "fixed" }}>
                    <thead>
                      <tr style={{ backgroundColor: "var(--block-header-bg)" }}>
                        <th className="text-left font-medium text-comment" style={CELL_STYLE}>#</th>
                        {showLabel && <th className="text-left font-medium text-comment" style={CELL_STYLE}>label</th>}
                        {result.columns.map((c) => (
                          <th key={c} className="text-left font-medium truncate" title={c} style={{ ...CELL_STYLE, color: "var(--syntax-tag)" }}>{c}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.map((row, i) => (
                        <tr
                          key={offset + i}
                          onClick={() => isEditable && updateAttributes({ previewRow: offset + i + 1 })}
                          className={isEditable ? "cursor-pointer" : undefined}
                          title={isEditable ? "Use this row for Send" : undefined}
                          style={{
                            borderTop: "1px solid var(--ui-line)",
                            backgroundColor: offset + i + 1 === selectedRow ? "var(--ui-line)" : undefined,
                          }}
                        >
                          <td className="text-comment" style={CELL_STYLE}>{offset + i + 1}</td>
                          {showLabel && <td style={CELL_STYLE}>{row.name ?? ""}</td>}
                          {result.columns.map((c) => (
                            <td key={c} className="truncate" style={CELL_STYLE} title={row.values[c]}>{row.values[c] ?? ""}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {pageCount > 1 && (
                  <div className="flex items-center justify-end gap-1">
                    <span className="text-comment mr-1">
                      Rows {firstShown}–{lastShown} of {total}
                    </span>
                    <button
                      type="button"
                      title="Previous page"
                      disabled={page === 0}
                      onClick={() => setPage((p) => Math.max(0, p - 1))}
                      className="p-0.5 rounded border hover:bg-active disabled:opacity-30 disabled:cursor-not-allowed"
                      style={{ borderColor: "var(--ui-line)" }}
                    >
                      <ChevronLeft size={12} />
                    </button>
                    <span className="text-comment px-1">
                      {page + 1} / {pageCount}
                    </span>
                    <button
                      type="button"
                      title="Next page"
                      disabled={page >= pageCount - 1}
                      onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                      className="p-0.5 rounded border hover:bg-active disabled:opacity-30 disabled:cursor-not-allowed"
                      style={{ borderColor: "var(--ui-line)" }}
                    >
                      <ChevronRight size={12} />
                    </button>
                  </div>
                )}

                <div className="flex items-center gap-2 flex-wrap">
                  <label className="flex items-center gap-1.5">
                    <span className="text-comment">Send uses row</span>
                    <input
                      type="number"
                      min={1}
                      max={total}
                      value={rowInput}
                      disabled={!isEditable}
                      onChange={(e) => setRowInput(e.target.value)}
                      onBlur={commitRowInput}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") commitRowInput();
                      }}
                      className="w-14 bg-transparent text-xs px-1 py-0.5 rounded border"
                      style={{ borderColor: "var(--ui-line)", color: "var(--editor-fg)" }}
                    />
                    <span className="text-comment">of {total}{selectedName ? ` · ${selectedName}` : ""}</span>
                  </label>
                  <div className="flex-1" />
                  <button
                    type="button"
                    onClick={() => (isRunning ? cancelRequest() : runAll())}
                    className="flex items-center gap-1 px-2 py-1 rounded border hover:bg-active"
                    style={{ borderColor: "var(--ui-line)", color: "var(--icon-success)" }}
                  >
                    {isRunning ? <Loader size={12} className="animate-spin" /> : <PlayCircle size={12} />}
                    <span className="font-medium">{isRunning ? "Stop" : `Run all ${result.total} row${result.total === 1 ? "" : "s"}`}</span>
                  </button>
                </div>
              </>
            )}

          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
};

export const DataBlock = Node.create({
  name: DATA_BLOCK_TYPE,
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      uid: { default: null },
      source: { default: null },
      previewRow: { default: null },
      importedFrom: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: `div[data-type="${DATA_BLOCK_TYPE}"]` }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": DATA_BLOCK_TYPE })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(DataBlockView);
  },
});
