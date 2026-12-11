/**
 * Iteration data for data-driven runs.
 *
 * A data file holds one row per iteration: a CSV file with a header row, or
 * a JSON or YAML file holding a list of objects. A row's values are read as
 * `{{data.<column>}}` placeholders and are never mixed into the environment.
 *
 * The rows follow the same rules as the Stitch plugin's data sources:
 * - a `name` (or `__name__`) column or key labels the row; `name` is also a
 *   value (`{{data.name}}`), `__name__` is only the label;
 * - a JSON or YAML row with `"enabled": false` is skipped;
 * - a JSON or YAML row shaped `{ name, variables: { … } }` takes its values
 *   from `variables`.
 *
 * Every value is a string, because that is what `{{...}}` substitution deals
 * in. JSON and YAML values that aren't strings are written as JSON (`42`,
 * `true`, `null`, `{"a":1}`), so they can be dropped straight into a JSON body.
 *
 * This module only works on text, with no file system or CLI dependencies.
 * dataBlock.ts reads data files and finds a .void file's `data` block.
 */

import YAML from 'yaml'

/** One iteration's row of a data file. */
export interface IterationRow {
  /** The row's label, from its `name` or `__name__` column (or key). A `name` column is also one of `values`. */
  name?: string
  /** Column (CSV) or key (JSON, YAML) name → value, read as `{{data.<column>}}`. */
  values: Record<string, string>
}

export type IterationDataFormat = 'csv' | 'json' | 'yaml'

/**
 * The data format a file name's extension stands for: `.csv`, `.json`, or
 * `.yaml` / `.yml`. Returns undefined for any other extension.
 */
export function iterationDataFormat(fileName: string): IterationDataFormat | undefined {
  const ext = /\.([^./\\]+)$/.exec(fileName)?.[1].toLowerCase()
  if (ext === 'csv') return 'csv'
  if (ext === 'json') return 'json'
  if (ext === 'yaml' || ext === 'yml') return 'yaml'
  return undefined
}

/**
 * Parse a data file's content in the given format. Throws with a message
 * describing the problem (and, for CSV, its line) when the content is
 * malformed or holds no rows to iterate over.
 */
export function parseIterationData(content: string, format: IterationDataFormat): IterationRow[] {
  if (format === 'csv') return parseCsvIterationData(content)
  if (format === 'json') return parseJsonIterationData(content)
  return parseYamlIterationData(content)
}

const DATA_PREFIX = 'data.'

/**
 * Replace every `{{data.<column>}}` placeholder in `text` with that column's
 * value. Other placeholders are left for the environment. A column the row
 * doesn't have is left as written, so the request is blocked as an
 * unresolved variable instead of sending the placeholder.
 */
export function resolveDataVariables(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{([^}]+)\}\}/g, (match, reference: string) => {
    const name = reference.trim()
    if (!name.startsWith(DATA_PREFIX)) return match
    const column = name.slice(DATA_PREFIX.length)
    return Object.prototype.hasOwnProperty.call(values, column) ? values[column] : match
  })
}

/**
 * Parse JSON iteration data: an array with one object per row.
 */
export function parseJsonIterationData(content: string): IterationRow[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(stripBom(content))
  } catch (err: any) {
    throw new Error(`not valid JSON (${err?.message ?? String(err)})`)
  }
  return objectRows(parsed)
}

/**
 * Parse YAML iteration data: a list with one mapping per row, the YAML
 * equivalent of the JSON format.
 */
export function parseYamlIterationData(content: string): IterationRow[] {
  let parsed: unknown
  try {
    parsed = YAML.parse(stripBom(content))
  } catch (err: any) {
    if (err?.code === 'MULTIPLE_DOCS') {
      throw new Error('the file holds more than one YAML document; put every row in one list')
    }
    // The parser's message ends with a multi-line excerpt of the file; the
    // first line already says what is wrong and where.
    const message = String(err?.message ?? err).split('\n')[0].replace(/:$/, '')
    throw new Error(`not valid YAML (${message})`)
  }
  return objectRows(parsed)
}

/**
 * Parse CSV iteration data (RFC 4180): the first non-blank line names the
 * columns, every later line is one row. Fields may be wrapped in double
 * quotes to hold commas, quotes (doubled: `""`) or line breaks. Blank lines
 * and lines whose values are all empty (spreadsheets often export those as
 * `,,`) are skipped, a leading byte order mark is ignored, and column names
 * are trimmed; values are kept exactly as written. The first column named
 * `name` (in any case) or `__name__` holds the row's label; a `name` column
 * stays a value as well.
 */
export function parseCsvIterationData(content: string): IterationRow[] {
  const records = parseCsvRecords(stripBom(content))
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
  const nameColumn = columns.findIndex(name => name.toLowerCase() === 'name' || name === '__name__')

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
    const row: IterationRow = { values: {} }
    columns.forEach((column, index) => {
      if (index === nameColumn) setName(row, fields[index])
      if (column !== '__name__') row.values[column] = fields[index]
    })
    return row
  })
}

function stripBom(content: string): string {
  return content.replace(/^\uFEFF/, '')
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function toValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

function setName(row: IterationRow, label: unknown): void {
  const name = label === undefined || label === null ? '' : toValue(label).trim()
  if (name) row.name = name
}

/** Keys of a flat JSON or YAML row that describe the row rather than hold a value. */
const ROW_KEYS = new Set(['__name__', 'enabled'])

/** The rows of parsed JSON or YAML: a non-empty array of objects. */
function objectRows(parsed: unknown): IterationRow[] {
  if (!Array.isArray(parsed)) {
    throw new Error('expected an array of objects, one per iteration')
  }
  if (parsed.length === 0) {
    throw new Error('the array is empty, so there is nothing to iterate over')
  }

  const rows: IterationRow[] = []
  parsed.forEach((item: unknown, index) => {
    if (!isPlainObject(item)) {
      throw new Error(`item ${index + 1} is not an object`)
    }
    if (item.enabled === false) return

    // `{ name, variables: { … } }` keeps its values under `variables`;
    // any other object is the values itself, minus the row's own keys.
    const structured = isPlainObject(item.variables)
    const source = structured ? item.variables as Record<string, unknown> : item
    const row: IterationRow = { values: {} }
    setName(row, item.name ?? item.__name__)
    for (const [key, value] of Object.entries(source)) {
      if (!structured && ROW_KEYS.has(key)) continue
      row.values[key] = toValue(value)
    }
    rows.push(row)
  })

  if (rows.length === 0) {
    throw new Error('every item has "enabled": false, so there is nothing to iterate over')
  }
  return rows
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
