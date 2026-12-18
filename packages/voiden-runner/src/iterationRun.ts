/**
 * The CLI side of data-driven runs (a file's `data` block, or `run --data
 * <file>`): counting a run's results per iteration. Reading and parsing data
 * files lives in @voiden/executors, shared with the app.
 */

import { readFileSync } from 'fs'
import {
  findDataBlock,
  loadIterationData,
  parseVoidFile,
  resolveDataSourcePath,
  resolveLinkedBlocks,
  resolveLinkedFiles,
  type IterationRow,
} from '@voiden/executors'
import { createLinkedBlockResolver } from './runner.js'
import type { RunEntry } from './types.js'

// Reading a data file is shared with the app (and the `data` block); the runner re-exports it.
export { loadIterationData }

/** One run of one file: once, or once for a row of data. */
export interface RunStep {
  file: string
  /** The file's 0-based position in the run's file list. */
  fileIndex: number
  /** The data row this run uses, if any. */
  row?: IterationRow
  /** 1-based row number, when the run uses data. */
  iteration?: number
  /** How many rows the data has, when the run uses data. */
  iterationTotal?: number
  /** Set when the file's data block can't be read; the step is reported as a failure. */
  error?: string
}

/**
 * The rows of a .void file's `data` block, or undefined when the file has none
 * (or the block has no file attached yet). The block's `source` is relative
 * to `projectRoot`. Throws when the data file can't be read or parsed.
 */
export async function readFileDataRows(file: string, projectRoot: string): Promise<IterationRow[] | undefined> {
  const resolver = createLinkedBlockResolver(projectRoot)
  let blocks = parseVoidFile(readFileSync(file, 'utf-8'))
  blocks = await resolveLinkedFiles(blocks, resolver)
  blocks = await resolveLinkedBlocks(blocks, resolver)
  const source = findDataBlock(blocks)?.source
  return source ? loadIterationData(resolveDataSourcePath(source, projectRoot)) : undefined
}

/**
 * The order a run goes in. With `--data` rows, every file runs once per row,
 * row by row, and the files' own `data` blocks are ignored. Otherwise each
 * file runs once per row of its own `data` block, or once if it has none.
 */
export async function planRunSteps(
  files: string[],
  overrideRows: IterationRow[] | undefined,
  projectRoot: string,
): Promise<RunStep[]> {
  const steps: RunStep[] = []
  if (overrideRows) {
    overrideRows.forEach((row, r) => files.forEach((file, fileIndex) => {
      steps.push({ file, fileIndex, row, iteration: r + 1, iterationTotal: overrideRows.length })
    }))
    return steps
  }
  for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
    const file = files[fileIndex]
    let rows: IterationRow[] | undefined
    try {
      rows = await readFileDataRows(file, projectRoot)
    } catch (err: any) {
      steps.push({ file, fileIndex, error: err?.message ?? String(err) })
      continue
    }
    if (!rows) {
      steps.push({ file, fileIndex })
      continue
    }
    rows.forEach((row, r) => steps.push({ file, fileIndex, row, iteration: r + 1, iterationTotal: rows!.length }))
  }
  return steps
}

/** How many iterations ran, and how many of them passed or failed. */
export interface IterationSummary {
  total: number
  passed: number
  failed: number
}

/**
 * Count the iterations in a run's results. An iteration passes when every
 * request in it succeeded. Only iterations that ran are counted, so after
 * --bail stops a run the rows it never reached are left out.
 *
 * With `--data` one iteration spans every file. With `perFile`, used when
 * files run over their own `data` blocks, each file's rows count separately.
 */
export function summarizeIterations(results: RunEntry[], perFile = false): IterationSummary {
  const passedByIteration = new Map<string, boolean>()
  for (const { file, iteration, result } of results) {
    if (iteration === undefined) continue
    const key = perFile ? `${file}\n${iteration}` : String(iteration)
    passedByIteration.set(key, (passedByIteration.get(key) ?? true) && result.success)
  }
  const passed = [...passedByIteration.values()].filter(Boolean).length
  return { total: passedByIteration.size, passed, failed: passedByIteration.size - passed }
}
