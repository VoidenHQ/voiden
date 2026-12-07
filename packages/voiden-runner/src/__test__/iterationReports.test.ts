import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { exportToCsv } from '../report/csv.js'
import { printIterationHeader, printRunSummary } from '../cliPrint.js'
import type { RunEntry, RunResult } from '../types.js'

const result = (success: boolean): RunResult => ({
  protocol: 'rest',
  method: 'GET',
  url: 'https://example.com/users',
  success,
  status: success ? 200 : 500,
  durationMs: 5,
})

describe('exportToCsv', () => {
  let dir: string

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'voiden-csv-'))
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const header = (path: string) => readFileSync(path, 'utf-8').split('\n')[0].split(',')

  it('adds an Iteration column after File for a --data run', () => {
    const path = exportToCsv([
      { file: 'a.void', iteration: 1, result: result(true) },
      { file: 'a.void', iteration: 2, result: result(false) },
    ], join(dir, 'iterated.csv'))

    const lines = readFileSync(path, 'utf-8').trim().split('\n')
    expect(header(path).slice(0, 3)).toEqual(['File', 'Iteration', 'Protocol'])
    expect(lines[1].split(',').slice(0, 3)).toEqual(['a.void', '1', 'rest'])
    expect(lines[2].split(',').slice(0, 3)).toEqual(['a.void', '2', 'rest'])
  })

  it('keeps the existing columns when the run had no data file', () => {
    const path = exportToCsv([{ file: 'a.void', result: result(true) }], join(dir, 'plain.csv'))
    expect(header(path).slice(0, 2)).toEqual(['File', 'Protocol'])
  })
})

describe('iteration output', () => {
  const ANSI = /\u001b\[[0-9;]*m/g

  const capture = (print: () => void): string => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
    print()
    return lines.join('\n').replace(ANSI, '')
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('prints a heading for each iteration, with the row label when there is one', () => {
    expect(capture(() => printIterationHeader(2, 5))).toBe('\n  Iteration 2/5')
    expect(capture(() => printIterationHeader(2, 5, 'Ada'))).toBe('\n  Iteration 2/5 · Ada')
  })

  it('adds an iterations line to the summary of a --data run', () => {
    const entries: RunEntry[] = [
      { file: 'a.void', iteration: 1, result: result(true) },
      { file: 'a.void', iteration: 2, result: result(false) },
    ]
    const output = capture(() => printRunSummary(entries, 10, { total: 2, passed: 1, failed: 1 }))
    expect(output).toContain('Summary  2 requests  ·  1 passed  ·  1 failed  ·  10ms total')
    expect(output).toContain('2 iterations  ·  1 passed  ·  1 failed')
  })

  it('leaves the summary unchanged without iterations', () => {
    const output = capture(() => printRunSummary([{ file: 'a.void', result: result(true) }], 10))
    expect(output).toContain('Summary  1 request  ·  1 passed  ·  0 failed  ·  10ms total')
    expect(output).not.toContain('iteration')
  })
})
