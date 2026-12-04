import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  loadIterationData,
  parseCsvIterationData,
  parseJsonIterationData,
  summarizeIterations,
} from '../iterationData.js'
import type { RunEntry } from '../types.js'

describe('parseCsvIterationData', () => {
  it('turns each line after the header into a row keyed by column name', () => {
    expect(parseCsvIterationData('username,password\nalice,secret1\nbob,secret2\n')).toEqual([
      { username: 'alice', password: 'secret1' },
      { username: 'bob', password: 'secret2' },
    ])
  })

  it('reads quoted values holding commas, doubled quotes and line breaks', () => {
    const csv = 'name,note\n"Doe, Jane","She said ""hi"""\n"multi","line one\nline two"\n'
    expect(parseCsvIterationData(csv)).toEqual([
      { name: 'Doe, Jane', note: 'She said "hi"' },
      { name: 'multi', note: 'line one\nline two' },
    ])
  })

  it('accepts CRLF and CR line breaks, and keeps a CRLF inside a quoted value', () => {
    expect(parseCsvIterationData('a,b\r\n1,2\r\n"x\r\ny",3\r4,5')).toEqual([
      { a: '1', b: '2' },
      { a: 'x\r\ny', b: '3' },
      { a: '4', b: '5' },
    ])
  })

  it('ignores a byte order mark and a missing final line break', () => {
    expect(parseCsvIterationData('\uFEFFid,name\n1,Ada')).toEqual([{ id: '1', name: 'Ada' }])
  })

  it('trims column names but keeps values exactly as written', () => {
    expect(parseCsvIterationData(' id , name \n 1 , Ada \n')).toEqual([{ id: ' 1 ', name: ' Ada ' }])
  })

  it('keeps empty values', () => {
    expect(parseCsvIterationData('a,b,c\n1,,3\n,,"x"\n')).toEqual([
      { a: '1', b: '', c: '3' },
      { a: '', b: '', c: 'x' },
    ])
  })

  it('skips blank lines and lines whose values are all empty, but not a quoted empty value', () => {
    expect(parseCsvIterationData('\nid,name\n\n1,Ada\n,\n  \n2,Grace\n,,\n')).toEqual([
      { id: '1', name: 'Ada' },
      { id: '2', name: 'Grace' },
    ])
    expect(parseCsvIterationData('note\n""\nsomething\n')).toEqual([{ note: '' }, { note: 'something' }])
  })

  it('treats a quote inside an unquoted value as a literal character', () => {
    expect(parseCsvIterationData('size\n5"10\n')).toEqual([{ size: '5"10' }])
  })

  it('rejects an empty file', () => {
    expect(() => parseCsvIterationData('')).toThrow('the file is empty')
    expect(() => parseCsvIterationData('\n\n')).toThrow('the file is empty')
  })

  it('rejects a header row with no data rows', () => {
    expect(() => parseCsvIterationData('id,name\n')).toThrow('the file has a header row but no data rows')
  })

  it('rejects a header row with an unnamed or repeated column', () => {
    expect(() => parseCsvIterationData('id,,name\n1,2,3\n')).toThrow('column 2 of the header row (line 1) has no name')
    expect(() => parseCsvIterationData('id, id\n1,2\n')).toThrow('column "id" appears more than once in the header row')
  })

  it('rejects a row whose value count differs from the header, naming its line', () => {
    expect(() => parseCsvIterationData('a,b\n1,2\n3\n')).toThrow('line 3 has 1 value, but the header row has 2 columns')
    expect(() => parseCsvIterationData('a,b\n1,2,\n')).toThrow('line 2 has 3 values, but the header row has 2 columns')
    // Line numbers keep counting through a value that spans lines.
    expect(() => parseCsvIterationData('a,b\n"x\ny",1\n2\n')).toThrow('line 4 has 1 value')
    expect(() => parseCsvIterationData('a,b\r\n"x\r\ny",1\r\n2\r\n')).toThrow('line 4 has 1 value')
    expect(() => parseCsvIterationData('a,b\r"x\ry",1\r2\r')).toThrow('line 4 has 1 value')
  })

  it('rejects a quoted value that is never closed, naming the line it opens on', () => {
    expect(() => parseCsvIterationData('a,b\n1,2\n3,"open\nstill open\n')).toThrow('line 3: a quoted value is never closed')
  })

  it('rejects text after a closing quote', () => {
    expect(() => parseCsvIterationData('a\n"ab"c\n')).toThrow('line 2: unexpected "c" after a closing quote')
  })
})

describe('parseJsonIterationData', () => {
  it('reads an array of objects, one row per object', () => {
    expect(parseJsonIterationData('[{"user":"alice"},{"user":"bob","role":"admin"}]')).toEqual([
      { user: 'alice' },
      { user: 'bob', role: 'admin' },
    ])
  })

  it('writes values that are not strings as JSON', () => {
    expect(parseJsonIterationData('[{"id":42,"active":true,"manager":null,"tags":["a","b"],"meta":{"x":1}}]')).toEqual([
      { id: '42', active: 'true', manager: 'null', tags: '["a","b"]', meta: '{"x":1}' },
    ])
  })

  it('ignores a byte order mark', () => {
    expect(parseJsonIterationData('\uFEFF[{"a":"1"}]')).toEqual([{ a: '1' }])
  })

  it('rejects invalid JSON', () => {
    expect(() => parseJsonIterationData('[{"a":1},]')).toThrow(/^not valid JSON/)
  })

  it('rejects anything but a non-empty array of objects', () => {
    expect(() => parseJsonIterationData('{"a":1}')).toThrow('expected an array of objects, one per iteration')
    expect(() => parseJsonIterationData('[]')).toThrow('the array is empty')
    expect(() => parseJsonIterationData('[{"a":1},null]')).toThrow('item 2 is not an object')
    expect(() => parseJsonIterationData('[["a"]]')).toThrow('item 1 is not an object')
    expect(() => parseJsonIterationData('["a"]')).toThrow('item 1 is not an object')
  })
})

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
    expect(loadIterationData(write('users.csv', 'user\nalice\n'))).toEqual([{ user: 'alice' }])
    expect(loadIterationData(write('users.JSON', '[{"user":"bob"}]'))).toEqual([{ user: 'bob' }])
  })

  it('rejects other extensions', () => {
    const filePath = write('users.txt', 'user\nalice\n')
    expect(() => loadIterationData(filePath)).toThrow(`Unsupported data file "${filePath}": use a .csv or .json file`)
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
