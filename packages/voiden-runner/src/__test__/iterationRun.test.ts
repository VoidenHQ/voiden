import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { loadIterationData, planRunSteps, summarizeIterations } from '../iterationRun.js'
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

describe('planRunSteps', () => {
  let dir: string

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'voiden-plan-'))
    writeFileSync(join(dir, 'users.csv'), 'name,email\nAda,ada@example.com\nBob,bob@example.com\n')
    writeFileSync(join(dir, 'other.csv'), 'email\nx@example.com\n')
    writeFileSync(join(dir, 'with-data.void'), dataVoid('users.csv'))
    writeFileSync(join(dir, 'bad-data.void'), dataVoid('missing.csv'))
    writeFileSync(join(dir, 'plain.void'), '# No data block\n')
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function dataVoid(source: string): string {
    return ['# Users', '', '```void', '---', 'type: data', 'attrs:', '  uid: d1', `  source: ${source}`, '---', '```', ''].join('\n')
  }

  it('runs a file once per row of its own data block, and other files once', async () => {
    const files = [join(dir, 'with-data.void'), join(dir, 'plain.void')]
    const steps = await planRunSteps(files, undefined, dir)
    expect(steps.map(s => [s.fileIndex, s.iteration, s.iterationTotal, s.row?.name])).toEqual([
      [0, 1, 2, 'Ada'],
      [0, 2, 2, 'Bob'],
      [1, undefined, undefined, undefined],
    ])
    expect(steps[1].row?.values).toEqual({ name: 'Bob', email: 'bob@example.com' })
  })

  it('lets --data rows replace every file\'s own data block', async () => {
    const files = [join(dir, 'with-data.void'), join(dir, 'plain.void')]
    const override = loadIterationData(join(dir, 'other.csv'))
    const steps = await planRunSteps(files, override, dir)
    expect(steps.map(s => [s.fileIndex, s.iteration, s.row?.values.email])).toEqual([
      [0, 1, 'x@example.com'],
      [1, 1, 'x@example.com'],
    ])
  })

  it('reports a data block whose file is missing as a failed step', async () => {
    const steps = await planRunSteps([join(dir, 'bad-data.void')], undefined, dir)
    expect(steps).toHaveLength(1)
    expect(steps[0].error).toContain('Data file not found')
  })
})

describe('summarizeIterations per file', () => {
  const entry = (file: string, iteration: number, success: boolean): RunEntry => ({
    file,
    iteration,
    result: { protocol: 'rest', url: 'http://x', success, durationMs: 1 },
  })

  it('counts each file\'s rows separately', () => {
    const results = [entry('a.void', 1, true), entry('a.void', 2, false), entry('b.void', 1, true)]
    expect(summarizeIterations(results, true)).toEqual({ total: 3, passed: 2, failed: 1 })
    expect(summarizeIterations(results)).toEqual({ total: 2, passed: 1, failed: 1 })
  })
})
