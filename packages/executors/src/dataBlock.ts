/**
 * The `data` block of a .void file, shared by the app and the runner.
 *
 * A `data` block attaches a .csv, .json or .yaml file to its .void file, and
 * every request in the file then runs once per row, reading the row's values
 * as `{{data.<column>}}` (see iterationData.ts):
 *
 * ```void
 * ---
 * type: data
 * attrs:
 *   uid: …
 *   source: data/users.csv   # project-relative
 *   previewRow: 1            # row used for a single Send
 * ---
 * ```
 *
 * The block applies to the whole file. This module finds it in a parsed file
 * and reads its data file; the app and the runner each decide how to run the
 * rows.
 */

import { readFileSync } from 'fs'
import { readFile } from 'fs/promises'
import { isAbsolute, resolve } from 'path'
import type { Block } from './voidParser.js'
import { iterationDataFormat, parseIterationData, type IterationRow } from './iterationData.js'

/** The node type of the data block in a .void file. */
export const DATA_BLOCK_TYPE = 'data'

/** A data block's settings, as saved in its `attrs`. */
export interface DataBlockAttrs {
  /** The data file, relative to the project root (an absolute path also works). */
  source?: string
  /** The 1-based row a single Send runs with. Defaults to the first row. */
  previewRow?: number
}

/** The row a single request runs with, and where it sits in its data file. */
export interface DataRowContext {
  /** The row's values, read as `{{data.<column>}}`. */
  row: Record<string, string>
  /** The row's label, from its `name` column, if it has one. */
  name?: string
  /** 1-based position of the row in the data file. */
  index: number
  /** How many rows the data file has. */
  total: number
}

/**
 * The settings of the first top-level `data` block in a file's blocks, or
 * undefined when the file has none. Pass blocks after linked blocks are
 * resolved, so a data block linked from another file counts too.
 */
export function findDataBlock(blocks: Block[]): DataBlockAttrs | undefined {
  const block = blocks.find(b => b?.type === DATA_BLOCK_TYPE)
  if (!block) return undefined
  const attrs = (block.attrs ?? {}) as Record<string, unknown>
  const source = typeof attrs.source === 'string' && attrs.source.trim() ? attrs.source.trim() : undefined
  const previewRow = typeof attrs.previewRow === 'number' && Number.isInteger(attrs.previewRow) && attrs.previewRow > 0
    ? attrs.previewRow
    : undefined
  return { source, previewRow }
}

/** The data file's absolute path: `source` is relative to the project root unless it is already absolute. */
export function resolveDataSourcePath(source: string, projectRoot: string): string {
  return isAbsolute(source) ? source : resolve(projectRoot, source)
}

function parseDataFile(filePath: string, content: string): IterationRow[] {
  try {
    return parseIterationData(content, dataFileFormat(filePath))
  } catch (err: any) {
    throw new Error(`Invalid data file "${filePath}": ${err?.message ?? String(err)}`)
  }
}

function dataFileFormat(filePath: string) {
  const format = iterationDataFormat(filePath)
  if (!format) throw new Error(`Unsupported data file "${filePath}": use a .csv, .json or .yaml file`)
  return format
}

function readError(filePath: string, err: any): Error {
  return new Error(err?.code === 'ENOENT'
    ? `Data file not found: ${filePath}`
    : `Could not read data file "${filePath}": ${err?.message ?? String(err)}`)
}

/**
 * Read a .csv, .json or .yaml (.yml) data file into its rows. Throws with a
 * message naming the file when it can't be read, has an unsupported
 * extension, is malformed, or holds no rows.
 */
export function loadIterationData(filePath: string): IterationRow[] {
  dataFileFormat(filePath)
  let content: string
  try {
    content = readFileSync(filePath, 'utf-8')
  } catch (err) {
    throw readError(filePath, err)
  }
  return parseDataFile(filePath, content)
}

/** Like {@link loadIterationData}, without blocking while the file is read. */
export async function loadIterationDataAsync(filePath: string): Promise<IterationRow[]> {
  dataFileFormat(filePath)
  let content: string
  try {
    content = await readFile(filePath, 'utf-8')
  } catch (err) {
    throw readError(filePath, err)
  }
  return parseDataFile(filePath, content)
}

/** Every column the rows use, in the order they first appear. */
export function dataColumns(rows: IterationRow[]): string[] {
  const columns = new Set<string>()
  for (const row of rows) for (const key of Object.keys(row.values)) columns.add(key)
  return [...columns]
}

/** The 1-based row a single Send uses: `previewRow` when it is in range, otherwise the first row. */
export function previewRowIndex(previewRow: number | undefined, total: number): number {
  return previewRow && previewRow >= 1 && previewRow <= total ? previewRow : 1
}

/** The row context for the 1-based `index` of `rows`. */
export function dataRowContext(rows: IterationRow[], index: number): DataRowContext {
  const row = rows[index - 1]
  return { row: row.values, name: row.name, index, total: rows.length }
}
