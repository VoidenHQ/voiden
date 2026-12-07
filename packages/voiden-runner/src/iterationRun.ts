/**
 * The CLI side of data-driven runs (`run --data <file>`): reading the data
 * file and counting a run's results per iteration. Parsing is left to
 * iterationData.ts, which stays free of file system and CLI code.
 */

import { readFileSync } from 'fs'
import { iterationDataFormat, parseIterationData, type IterationRow } from './iterationData.js'
import type { RunEntry } from './types.js'

/** How many iterations ran, and how many of them passed or failed. */
export interface IterationSummary {
  total: number
  passed: number
  failed: number
}

/**
 * Read a .csv, .json or .yaml (.yml) data file into its rows. Throws with a
 * message naming the file when it can't be read, has an unsupported
 * extension, is malformed, or holds no rows.
 */
export function loadIterationData(filePath: string): IterationRow[] {
  const format = iterationDataFormat(filePath)
  if (!format) {
    throw new Error(`Unsupported data file "${filePath}": use a .csv, .json or .yaml file`)
  }

  let content: string
  try {
    content = readFileSync(filePath, 'utf-8')
  } catch (err: any) {
    throw new Error(err?.code === 'ENOENT'
      ? `Data file not found: ${filePath}`
      : `Could not read data file "${filePath}": ${err?.message ?? String(err)}`)
  }

  try {
    return parseIterationData(content, format)
  } catch (err: any) {
    throw new Error(`Invalid data file "${filePath}": ${err?.message ?? String(err)}`)
  }
}

/**
 * Count the iterations in a run's results. An iteration passes when every
 * request in it succeeded. Only iterations that ran are counted, so after
 * --bail stops a run the rows it never reached are left out.
 */
export function summarizeIterations(results: RunEntry[]): IterationSummary {
  const passedByIteration = new Map<number, boolean>()
  for (const { iteration, result } of results) {
    if (iteration === undefined) continue
    passedByIteration.set(iteration, (passedByIteration.get(iteration) ?? true) && result.success)
  }
  const passed = [...passedByIteration.values()].filter(Boolean).length
  return { total: passedByIteration.size, passed, failed: passedByIteration.size - passed }
}
