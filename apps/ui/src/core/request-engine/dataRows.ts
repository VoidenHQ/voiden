/**
 * Data-driven runs in the app: a .void file's `data` block attaches a .csv,
 * .json or .yaml file, and its rows are read as `{{data.<column>}}`.
 *
 * Parsing happens in the main process with the runner's parser
 * (@voiden/executors), so a file behaves the same in the app and in CI.
 * - Send runs once, with the block's preview row.
 * - Run All runs every request in the file once per row.
 */

import type { JSONContent } from "@tiptap/core";

/** The node type of the data block. */
export const DATA_BLOCK_TYPE = "data";

/** How many rows one page of the block's preview table shows. */
export const DATA_PAGE_SIZE = 10;

/** One row of a data file. */
export interface DataRow {
  name?: string;
  values: Record<string, string>;
}

/** The row a request runs with, and where it sits in its data file. */
export interface DataRowContext {
  /** The row's values, read as `{{data.<column>}}`. */
  row: Record<string, string>;
  /** The row's label, from its `name` column, if it has one. */
  name?: string;
  /** 1-based position of the row in the data file. */
  index: number;
  /** How many rows the data file has. */
  total: number;
}

/** A data block's settings. */
export interface DataBlockAttrs {
  source?: string;
  previewRow?: number;
}

/** The first top-level data block's settings in a document, or undefined. */
export function findDataBlockAttrs(doc: JSONContent | null | undefined): DataBlockAttrs | undefined {
  const node = doc?.content?.find((n) => n?.type === DATA_BLOCK_TYPE);
  if (!node) return undefined;
  const source = typeof node.attrs?.source === "string" && node.attrs.source.trim() ? node.attrs.source.trim() : undefined;
  const previewRow = Number.isInteger(node.attrs?.previewRow) && node.attrs!.previewRow > 0 ? node.attrs!.previewRow : undefined;
  return { source, previewRow };
}

export type DataLoadResult =
  | { ok: true; total: number; columns: string[]; rows: DataRow[] }
  | { ok: false; error: string };

/** Reads a data block's file; `offset` and `limit` pick the rows returned (a preview page). */
export async function loadDataRows(voidFilePath: string | undefined, source: string, limit?: number, offset?: number): Promise<DataLoadResult> {
  const api = window.electron?.dataBlock;
  if (!api) return { ok: false, error: "Data files can't be read here." };
  return api.load(voidFilePath, source, limit, offset);
}

/** The 1-based row a single Send uses: `previewRow` when it is in range, otherwise the first row. */
export function previewRowIndex(previewRow: number | undefined, total: number): number {
  return previewRow && previewRow >= 1 && previewRow <= total ? previewRow : 1;
}

/** The row context for the 1-based `index` of `rows` (`total` defaults to rows.length). */
export function dataRowContext(rows: DataRow[], index: number, total = rows.length): DataRowContext {
  const row = rows[index - 1];
  return { row: row?.values ?? {}, name: row?.name, index, total };
}

/**
 * Every row of a document's data block, or null when the document has no
 * data block with a file attached. Throws with the parser's message when the
 * file can't be read.
 */
export async function loadDocumentDataRows(doc: JSONContent | null | undefined, voidFilePath: string | undefined): Promise<DataRow[] | null> {
  const source = findDataBlockAttrs(doc)?.source;
  if (!source) return null;
  const result = await loadDataRows(voidFilePath, source);
  if (!result.ok) throw new Error(result.error);
  return result.rows;
}

/**
 * The row a single Send runs with: the data block's preview row, or null when
 * the document has no data block with a file attached. Throws with the
 * parser's message when the file can't be read.
 */
export async function loadPreviewDataRow(doc: JSONContent | null | undefined, voidFilePath: string | undefined): Promise<DataRowContext | null> {
  const attrs = findDataBlockAttrs(doc);
  if (!attrs?.source) return null;
  // Read just the preview row; fall back to the first row if it is out of range.
  const index = Math.max(attrs.previewRow ?? 1, 1);
  let result = await loadDataRows(voidFilePath, attrs.source, 1, index - 1);
  if (!result.ok) throw new Error(result.error);
  let resolved = index;
  if (previewRowIndex(index, result.total) !== index) {
    resolved = 1;
    result = await loadDataRows(voidFilePath, attrs.source, 1, 0);
    if (!result.ok) throw new Error(result.error);
  }
  return { ...dataRowContext(result.rows, 1, result.total), index: resolved };
}

const DATA_PREFIX = "data.";

/**
 * Replaces every `{{data.<column>}}` with the row's value. Other placeholders
 * are left for the environment, and a column the row doesn't have is left as
 * written, so the request is blocked as unresolved instead of sending it.
 * Same rules as resolveDataVariables in @voiden/executors.
 */
export function resolveDataVariables(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{([^}]+)\}\}/g, (match, reference: string) => {
    const name = reference.trim();
    if (!name.startsWith(DATA_PREFIX)) return match;
    const column = name.slice(DATA_PREFIX.length);
    return Object.prototype.hasOwnProperty.call(values, column) ? values[column] : match;
  });
}

/** A short label for a row, like "Row 2/5 · Ada". */
export function dataRowLabel(ctx: Pick<DataRowContext, "index" | "total" | "name">): string {
  return `Row ${ctx.index}/${ctx.total}` + (ctx.name ? ` · ${ctx.name}` : "");
}
