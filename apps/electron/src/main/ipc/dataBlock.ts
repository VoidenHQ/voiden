import { ipcMain, type IpcMainInvokeEvent } from "electron";
import fs from "fs";
import path from "path";
import {
  dataColumns,
  loadIterationDataAsync,
  resolveDataSourcePath,
  type IterationRow,
} from "@voiden/executors";
import { getActiveProject } from "../state";

/** A data block's file, read for the renderer. */
export type DataBlockLoadResult =
  | { ok: true; path: string; total: number; columns: string[]; rows: IterationRow[] }
  | { ok: false; error: string };

/** The nearest ancestor of `filePath` with a .voiden folder, or null. */
function projectRootOf(filePath: string): string | null {
  let dir = path.dirname(filePath);
  while (true) {
    if (fs.existsSync(path.join(dir, ".voiden"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Reads and parses a `data` block's file (.csv, .json, .yaml) with the same
 * parser the runner uses (@voiden/executors). `source` is relative to the
 * project that owns `voidFilePath`, falling back to the active project.
 * `offset` and `limit` pick the rows sent back (a page of the block's
 * preview); the total row count and every column are always reported.
 */
export async function loadDataBlock(
  event: IpcMainInvokeEvent | undefined,
  voidFilePath: string | undefined,
  source: string,
  limit?: number,
  offset = 0,
): Promise<DataBlockLoadResult> {
  try {
    const projectRoot = (voidFilePath && projectRootOf(voidFilePath)) || (await getActiveProject(event));
    if (!projectRoot && !path.isAbsolute(source)) {
      return { ok: false, error: "Open a project to use a data file." };
    }
    const filePath = resolveDataSourcePath(source, projectRoot ?? "");
    const rows = await loadIterationDataAsync(filePath);
    return {
      ok: true,
      path: filePath,
      total: rows.length,
      columns: dataColumns(rows),
      rows: typeof limit === "number"
        ? rows.slice(Math.max(0, offset), Math.max(0, offset) + Math.max(0, limit))
        : rows.slice(Math.max(0, offset)),
    };
  } catch (err: any) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

export function registerDataBlockIpcHandlers() {
  ipcMain.handle("data-block:load", (event, voidFilePath: string | undefined, source: string, limit?: number, offset?: number) =>
    loadDataBlock(event, voidFilePath, source, limit, offset),
  );
}
