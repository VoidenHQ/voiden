/**
 * Iteration data for data-driven runs (`run --data <file>`).
 *
 * A data file holds one row per iteration: a CSV file with a header row, or
 * a JSON file holding an array of objects (the same shape Postman and Newman
 * use for iteration data). The run repeats every .void file once per row,
 * with that row's columns available as `{{column}}` variables.
 *
 * Every value is a string, because that is what `{{...}}` substitution and
 * `voiden.env.get()` deal in. JSON values that aren't strings are written as
 * JSON (`42`, `true`, `null`, `{"a":1}`), so they can be dropped straight
 * into a JSON body.
 */

import { readFileSync } from 'fs'
import { extname } from 'path'
import type { RunEntry } from './types.js'

/** One data row: column (CSV) or key (JSON) name → value. */
export type IterationRow = Record<string, string>

/** How many iterations ran, and how many of them passed or failed. */
export interface IterationSummary {
  total: number
  passed: number
  failed: number
}

/**
 * Read a .csv or .json data file into its rows. Throws with a message naming
 * the file when it can't be read, has an unsupported extension, is malformed,
 * or holds no rows.
 */
export function loadIterationData(filePath: string): IterationRow[] {
  const ext = extname(filePath).toLowerCase()
  if (ext !== '.csv' && ext !== '.json') {
    throw new Error(`Unsupported data file "${filePath}": use a .csv or .json file`)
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
    return ext === '.csv' ? parseCsvIterationData(content) : parseJsonIterationData(content)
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

/**
 * Parse JSON iteration data: an array with one object per row.
 */
export function parseJsonIterationData(content: string): IterationRow[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(content.replace(/^\uFEFF/, ''))
  } catch (err: any) {
    throw new Error(`not valid JSON (${err?.message ?? String(err)})`)
  }

  if (!Array.isArray(parsed)) {
    throw new Error('expected an array of objects, one per iteration')
  }
  if (parsed.length === 0) {
    throw new Error('the array is empty, so there is nothing to iterate over')
  }

  return parsed.map((item, index) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`item ${index + 1} is not an object`)
    }
    const row: IterationRow = {}
    for (const [key, value] of Object.entries(item)) {
      row[key] = typeof value === 'string' ? value : JSON.stringify(value)
    }
    return row
  })
}

/**
 * Parse CSV iteration data (RFC 4180): the first non-blank line names the
 * columns, every later line is one row. Fields may be wrapped in double
 * quotes to hold commas, quotes (doubled: `""`) or line breaks. Blank lines
 * and lines whose values are all empty (spreadsheets often export those as
 * `,,`) are skipped, a leading byte order mark is ignored, and column names
 * are trimmed; values are kept exactly as written.
 */
export function parseCsvIterationData(content: string): IterationRow[] {
  const records = parseCsvRecords(content.replace(/^\uFEFF/, ''))
    .filter(record => record.quoted || record.fields.some(value => value.trim() !== ''))

  if (records.length === 0) {
    throw new Error('the file is empty, expected a header row followed by one row per iteration')
  }

  const [header, ...rows] = records
  const columns = header.fields.map(name => name.trim())
  const seen = new Set<string>()
  columns.forEach((name, index) => {
    if (!name) throw new Error(`column ${index + 1} of the header row (line ${header.line}) has no name`)
    if (seen.has(name)) throw new Error(`column "${name}" appears more than once in the header row`)
    seen.add(name)
  })

  if (rows.length === 0) {
    throw new Error('the file has a header row but no data rows')
  }

  return rows.map(({ fields, line }) => {
    if (fields.length !== columns.length) {
      throw new Error(
        `line ${line} has ${fields.length} value${fields.length !== 1 ? 's' : ''}, ` +
        `but the header row has ${columns.length} column${columns.length !== 1 ? 's' : ''}`,
      )
    }
    const row: IterationRow = {}
    columns.forEach((name, index) => { row[name] = fields[index] })
    return row
  })
}

interface CsvRecord {
  fields: string[]
  /** 1-based line the record starts on, for error messages. */
  line: number
  /** Whether any field was quoted, so a `""` row isn't mistaken for a blank line. */
  quoted: boolean
}

function parseCsvRecords(text: string): CsvRecord[] {
  const records: CsvRecord[] = []
  let fields: string[] = []
  let field = ''
  let quoted = false
  let inQuotes = false
  let afterClosingQuote = false
  let line = 1
  let recordLine = 1
  let quoteLine = 1

  const endField = () => {
    fields.push(field)
    field = ''
    afterClosingQuote = false
  }
  const endRecord = () => {
    endField()
    records.push({ fields, line: recordLine, quoted })
    fields = []
    quoted = false
  }

  for (let i = 0; i < text.length; i++) {
    const char = text[i]

    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
          afterClosingQuote = true
        }
      } else {
        if (char === '\n' || (char === '\r' && text[i + 1] !== '\n')) line++
        field += char
      }
      continue
    }

    if (char === ',') {
      endField()
    } else if (char === '\n' || char === '\r') {
      // "\r\n" is one line break: let the "\n" end the record.
      if (char === '\r' && text[i + 1] === '\n') continue
      endRecord()
      line++
      recordLine = line
    } else if (afterClosingQuote) {
      throw new Error(`line ${line}: unexpected "${char}" after a closing quote; quotes inside a quoted value must be doubled ("")`)
    } else if (char === '"' && field === '') {
      inQuotes = true
      quoted = true
      quoteLine = line
    } else {
      field += char
    }
  }

  if (inQuotes) {
    throw new Error(`line ${quoteLine}: a quoted value is never closed`)
  }
  // The last record, unless the file ended with a line break.
  if (field !== '' || fields.length > 0 || quoted) endRecord()

  return records
}
