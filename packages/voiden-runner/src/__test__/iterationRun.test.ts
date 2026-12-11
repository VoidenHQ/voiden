import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { loadIterationData, summarizeIterations } from '../iterationRun.js'
import type { RunEntry } from '../types.js'

describe('loadIterationData', () => {
  let dir: string

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'voiden-data-'))
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const write = (name: string, content: string): string => {
    const filePath = join(dir, name)
    writeFileSync(filePath, content, 'utf-8')
    return filePath
  }

  it('picks the format from the extension, case-insensitively', () => {
    expect(loadIterationData(write('users.csv', 'user\nalice\n'))).toEqual([{ values: { user: 'alice' } }])
    expect(loadIterationData(write('users.JSON', '[{"user":"bob"}]'))).toEqual([{ values: { user: 'bob' } }])
    expect(loadIterationData(write('users.yaml', '- user: carol\n'))).toEqual([{ values: { user: 'carol' } }])
    expect(loadIterationData(write('users.yml', '- user: dave\n'))).toEqual([{ values: { user: 'dave' } }])
  })

  it('rejects other extensions', () => {
    const filePath = write('users.txt', 'user\nalice\n')
    expect(() => loadIterationData(filePath)).toThrow(`Unsupported data file "${filePath}": use a .csv, .json or .yaml file`)
  })

  it('reports a missing file', () => {
    const filePath = join(dir, 'missing.csv')
    expect(() => loadIterationData(filePath)).toThrow(`Data file not found: ${filePath}`)
  })

  it('names the file when its content is invalid', () => {
    const filePath = write('bad.json', '{}')
    expect(() => loadIterationData(filePath)).toThrow(`Invalid data file "${filePath}": expected an array of objects`)
  })
})

describe('summarizeIterations', () => {
  const entry = (iteration: number | undefined, success: boolean): RunEntry => ({
    file: 'a.void',
    iteration,
    result: { protocol: 'rest', url: 'https://example.com', success, durationMs: 1 },
  })

  it('fails an iteration when any of its requests failed', () => {
    expect(summarizeIterations([
      entry(1, true), entry(1, true),
      entry(2, true), entry(2, false),
      entry(3, false), entry(3, true),
    ])).toEqual({ total: 3, passed: 1, failed: 2 })
  })

  it('counts nothing for results that were not part of a data run', () => {
    expect(summarizeIterations([entry(undefined, true), entry(undefined, false)])).toEqual({ total: 0, passed: 0, failed: 0 })
  })
})
