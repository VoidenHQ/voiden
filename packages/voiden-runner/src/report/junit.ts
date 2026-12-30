import { writeFileSync, mkdirSync } from 'fs'
import { dirname, isAbsolute, relative, sep } from 'path'
import type { RunEntry, RunResult } from '../types.js'
import { resolveReportPath } from './outputPath.js'
import { fmtValue } from './format.js'
import { contractNotes } from '../contract.js'
import { maskSecrets } from './maskSecrets.js'

// --- XML helpers ---

// Anything outside the XML 1.0 `Char` production: control characters other than
// TAB/LF/CR, lone surrogates, and U+FFFE/U+FFFF. A parser rejects the whole
// document on one of these, so they are dropped rather than escaped.
const INVALID_XML_CHARS = /[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu

function escapeText(s: string): string {
  return s
    .replace(INVALID_XML_CHARS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // Parsers normalise a literal CR / CRLF to LF, so keep CR as a reference.
    .replace(/\r/g, '&#13;')
}

// Attribute values are additionally whitespace-normalised by parsers (LF and
// TAB become spaces), so keep those as character references too.
function escapeAttr(s: string): string {
  return escapeText(s).replace(/\n/g, '&#10;').replace(/\t/g, '&#9;')
}

function seconds(ms: number): string {
  return ((Number.isFinite(ms) && ms > 0 ? ms : 0) / 1000).toFixed(3)
}

// --- Result -> test case ---

interface Assertion {
  message: string
  passed: boolean
  expected?: unknown
  actual?: unknown
  operator?: string
}

type Outcome =
  | { kind: 'pass' }
  | { kind: 'failure'; message: string; text: string }
  | { kind: 'error'; message: string; text: string }

interface TestCase {
  name: string
  classname: string
  durationMs: number
  outcome: Outcome
  /** Contract notes that don't fail the test case. */
  notes: string[]
}

function collectAssertions(result: RunResult): Assertion[] {
  const fromEntries: Assertion[] = []
  for (const e of result.reportEntries ?? []) {
    if (e.type === 'assertion') {
      fromEntries.push({ message: e.message, passed: e.passed, expected: e.expected, actual: e.actual, operator: e.operator })
    }
  }
  if (fromEntries.length > 0) return fromEntries

  // Legacy field — only consulted when reportEntries carries no assertions, so
  // a result that happens to populate both is not double-counted.
  return (result.assertions ?? []).map(a => ({
    message: a.message,
    passed: a.passed,
    expected: a.expectedValue,
    actual: a.actualValue,
    operator: a.operator,
  }))
}

function describeFailure(a: Assertion): string {
  const parts: string[] = []
  if (a.expected !== undefined) parts.push(`expected ${a.operator ?? '=='} ${fmtValue(a.expected)}`)
  if (a.actual !== undefined) parts.push(`actual ${fmtValue(a.actual)}`)
  return parts.length ? `${a.message} (${parts.join(', ')})` : a.message
}

function classify(result: RunResult): Outcome {
  const assertions = collectAssertions(result)
  const failed = assertions.filter(a => !a.passed)
  const failedLines = failed.map(a => `- ${describeFailure(a)}`)

  // A test case is a failure OR an error, never both; an error wins because it
  // means the request itself did not complete as intended.
  if (result.error) {
    return { kind: 'error', message: result.error, text: [result.error, ...failedLines].join('\n') }
  }

  // The runner derives `success` from the HTTP status alone, so a non-2xx/3xx
  // response is `success: false` even when every assertion passed. Without
  // this branch such a request would show green here but red everywhere else.
  if (!result.success && failed.length === 0) {
    const message = result.status !== undefined
      ? `HTTP ${result.status}${result.statusText ? ` ${result.statusText}` : ''}`
      : 'Request failed'
    return { kind: 'error', message, text: message }
  }

  if (failed.length > 0) {
    return { kind: 'failure', message: `${failed.length} assertion(s) failed`, text: failedLines.join('\n') }
  }

  return { kind: 'pass' }
}

/** Path relative to the working directory when the file is inside it, so names match across machines and CI runners. */
function displayPath(file: string): string {
  const rel = relative(process.cwd(), file)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : file
}

const MAX_ROW_NAME_CHARS = 100

// Counts what a reader sees as one character (a joined emoji is one), not code points.
const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : undefined
const toChars = (text: string): string[] =>
  segmenter ? Array.from(segmenter.segment(text), part => part.segment) : Array.from(text)

/**
 * A data row's name as it appears in a test name: one line, at most 100 characters (an emoji is
 * never cut in half). Empty after cleaning means "no name".
 */
function shortRowName(name?: string): string {
  const oneLine = (name ?? '').replace(INVALID_XML_CHARS, '').replace(/\s+/g, ' ').trim()
  const chars = toChars(oneLine)
  return chars.length > MAX_ROW_NAME_CHARS ? chars.slice(0, MAX_ROW_NAME_CHARS).join('') + '…' : oneLine
}

/**
 * The row names that more than one row of the same file shares (or that are cut to the same
 * text). Those keep the row number in the test name, so the report still shows which row failed.
 */
function sharedRowNames(results: RunEntry[]): Map<string, Set<string>> {
  const rowsByName = new Map<string, Map<string, Set<number>>>()
  for (const { file, iteration, iterationName } of results) {
    const name = shortRowName(iterationName)
    if (!iteration || !name) continue
    const key = displayPath(file)
    const names = rowsByName.get(key) ?? new Map<string, Set<number>>()
    names.set(name, (names.get(name) ?? new Set<number>()).add(iteration))
    rowsByName.set(key, names)
  }
  const shared = new Map<string, Set<string>>()
  for (const [file, names] of rowsByName) {
    shared.set(file, new Set([...names].filter(([, rows]) => rows.size > 1).map(([name]) => name)))
  }
  return shared
}

function toTestCase(
  file: string,
  result: RunResult,
  iteration?: number,
  sectionLabel?: string,
  iterationName?: string,
  sharedNames?: Set<string>,
): TestCase {
  const label = result.method || result.protocol.toUpperCase()
  // A data row with a `name` column is shown by that name, so a CI dashboard reads
  // "GET /users (alice)" and not "(iteration 6)". Rows without one keep the number.
  const rowName = shortRowName(iterationName)
  // A name several rows share also gets the row number, so the failing row can be found.
  const named = sharedNames?.has(rowName) ? `${rowName}, iteration ${iteration}` : rowName
  const suffix = iteration ? (rowName ? ` (${named})` : ` (iteration ${iteration})`) : ''
  const prefix = sectionLabel ? `${sectionLabel} - ` : ''
  return {
    // Characters XML cannot hold are dropped here, not when the file is written, so two names
    // that differ only in such characters are seen as equal and made unique by makeNamesUnique.
    name: (prefix + `${label} ${result.url}`.trim() + suffix).replace(INVALID_XML_CHARS, ''),
    classname: file,
    durationMs: result.durationMs,
    outcome: classify(result),
    notes: contractNotes(result.contract).map(({ level, message }) => `Contract ${level}: ${message}`),
  }
}

/**
 * Make every test name in one suite unique. GitLab (and others) keep only the first test with a
 * given name, so a failing repeat would be hidden. The first request keeps its name; a repeat gets
 * " #2", " #3", ... and skips any number whose name another request already has.
 */
function makeNamesUnique(cases: TestCase[]): void {
  const taken = new Set(cases.map(c => c.name))
  const seen = new Set<string>()
  const repeats = new Map<string, number>()
  for (const tc of cases) {
    if (!seen.has(tc.name)) {
      seen.add(tc.name)
      continue
    }
    const base = tc.name
    let n = repeats.get(base) ?? 1
    let candidate: string
    do {
      n++
      candidate = `${base} #${n}`
    } while (taken.has(candidate))
    repeats.set(base, n)
    taken.add(candidate)
    seen.add(candidate)
    tc.name = candidate
  }
}

// --- Rendering ---

function renderTestCase(tc: TestCase): string {
  const attrs = `name="${escapeAttr(tc.name)}" classname="${escapeAttr(tc.classname)}" time="${seconds(tc.durationMs)}"`
  const { outcome, notes } = tc
  if (outcome.kind === 'pass' && notes.length === 0) return `    <testcase ${attrs}/>`
  return [
    `    <testcase ${attrs}>`,
    ...(outcome.kind === 'pass' ? [] : [`      <${outcome.kind} message="${escapeAttr(outcome.message)}">${escapeText(outcome.text)}</${outcome.kind}>`]),
    ...(notes.length ? [`      <system-out>${escapeText(notes.join('\n'))}</system-out>`] : []),
    `    </testcase>`,
  ].join('\n')
}

interface Totals { tests: number; failures: number; errors: number; durationMs: number }

function totalsOf(cases: TestCase[]): Totals {
  return {
    tests: cases.length,
    failures: cases.filter(c => c.outcome.kind === 'failure').length,
    errors: cases.filter(c => c.outcome.kind === 'error').length,
    durationMs: cases.reduce((sum, c) => sum + (Number.isFinite(c.durationMs) && c.durationMs > 0 ? c.durationMs : 0), 0),
  }
}

function totalsAttrs(t: Totals): string {
  return `tests="${t.tests}" failures="${t.failures}" errors="${t.errors}" time="${seconds(t.durationMs)}"`
}

/**
 * Write a JUnit XML report: one `<testsuite>` per .void file (first-seen order),
 * one `<testcase>` per request. Request/response bodies and headers are
 * deliberately never written.
 *
 * @param results     Per-request results, tagged with the file they came from.
 * @param outputPath  File path, or an existing directory (a timestamped
 *                    `voiden-report-<ts>.xml` is created inside it).
 * @returns The absolute path that was written.
 */
export function exportToJunit(
  results: RunEntry[],
  outputPath: string,
): string {
  results = maskSecrets(results)
  outputPath = resolveReportPath(outputPath, 'xml')

  const shared = sharedRowNames(results)
  const suites = new Map<string, TestCase[]>()
  for (const { file: rawFile, label, result, iteration, iterationName } of results) {
    const file = displayPath(rawFile)
    const tc = toTestCase(file, result, iteration, label, iterationName, shared.get(file))
    const cases = suites.get(file)
    if (cases) cases.push(tc)
    else suites.set(file, [tc])
  }

  for (const cases of suites.values()) makeNamesUnique(cases)

  const all = [...suites.values()].flat()
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites ${totalsAttrs(totalsOf(all))}>`,
  ]
  for (const [file, cases] of suites) {
    lines.push(`  <testsuite name="${escapeAttr(file)}" ${totalsAttrs(totalsOf(cases))}>`)
    for (const tc of cases) lines.push(renderTestCase(tc))
    lines.push('  </testsuite>')
  }
  lines.push('</testsuites>')

  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, lines.join('\n') + '\n', 'utf-8')
  return outputPath
}
