import { describe, it, expect } from 'vitest'
import {
  iterationDataFormat,
  parseIterationData,
  parseCsvIterationData,
  parseJsonIterationData,
  parseYamlIterationData,
  resolveDataVariables,
} from '../iterationData.js'

describe('parseCsvIterationData', () => {
  it('turns each line after the header into a row keyed by column name', () => {
    expect(parseCsvIterationData('username,password\nalice,secret1\nbob,secret2\n')).toEqual([
      { values: { username: 'alice', password: 'secret1' } },
      { values: { username: 'bob', password: 'secret2' } },
    ])
  })

  it('reads quoted values holding commas, doubled quotes and line breaks', () => {
    const csv = 'id,note\n"Doe, Jane","She said ""hi"""\n"multi","line one\nline two"\n'
    expect(parseCsvIterationData(csv)).toEqual([
      { values: { id: 'Doe, Jane', note: 'She said "hi"' } },
      { values: { id: 'multi', note: 'line one\nline two' } },
    ])
  })

  it('accepts CRLF and CR line breaks, and keeps a CRLF inside a quoted value', () => {
    expect(parseCsvIterationData('a,b\r\n1,2\r\n"x\r\ny",3\r4,5')).toEqual([
      { values: { a: '1', b: '2' } },
      { values: { a: 'x\r\ny', b: '3' } },
      { values: { a: '4', b: '5' } },
    ])
  })

  it('ignores a byte order mark and a missing final line break', () => {
    expect(parseCsvIterationData('\uFEFFid,email\n1,ada@example.com')).toEqual([{ values: { id: '1', email: 'ada@example.com' } }])
  })

  it('trims column names but keeps values exactly as written', () => {
    expect(parseCsvIterationData(' id , email \n 1 , ada@example.com \n')).toEqual([{ values: { id: ' 1 ', email: ' ada@example.com ' } }])
  })

  it('keeps empty values', () => {
    expect(parseCsvIterationData('a,b,c\n1,,3\n,,"x"\n')).toEqual([
      { values: { a: '1', b: '', c: '3' } },
      { values: { a: '', b: '', c: 'x' } },
    ])
  })

  it('skips blank lines and lines whose values are all empty, but not a quoted empty value', () => {
    expect(parseCsvIterationData('\nid,email\n\n1,ada@example.com\n,\n  \n2,grace@example.com\n,,\n')).toEqual([
      { values: { id: '1', email: 'ada@example.com' } },
      { values: { id: '2', email: 'grace@example.com' } },
    ])
    expect(parseCsvIterationData('note\n""\nsomething\n')).toEqual([{ values: { note: '' } }, { values: { note: 'something' } }])
  })

  it('treats a quote inside an unquoted value as a literal character', () => {
    expect(parseCsvIterationData('size\n5"10\n')).toEqual([{ values: { size: '5"10' } }])
  })

  it('reads a name column as the row label and keeps it as a value', () => {
    expect(parseCsvIterationData('name,email\nAda, ada@example.com\n , anon@example.com\n')).toEqual([
      { name: 'Ada', values: { name: 'Ada', email: ' ada@example.com' } },
      { values: { name: ' ', email: ' anon@example.com' } },
    ])
    expect(parseCsvIterationData('email,Name\nada@example.com,Ada\n')).toEqual([
      { name: 'Ada', values: { email: 'ada@example.com', Name: 'Ada' } },
    ])
    expect(parseCsvIterationData('__name__,email\nAda,ada@example.com\n')).toEqual([
      { name: 'Ada', values: { email: 'ada@example.com' } },
    ])
  })

  it('labels the row from the first name column only', () => {
    expect(parseCsvIterationData('name,__name__\nAda,x\n')).toEqual([{ name: 'Ada', values: { name: 'Ada' } }])
  })

  it('rejects an empty file', () => {
    expect(() => parseCsvIterationData('')).toThrow('the file is empty')
    expect(() => parseCsvIterationData('\n\n')).toThrow('the file is empty')
  })

  it('rejects a header row with no data rows', () => {
    expect(() => parseCsvIterationData('id,email\n')).toThrow('the file has a header row but no data rows')
  })

  it('rejects a header row with an unnamed or repeated column', () => {
    expect(() => parseCsvIterationData('id,,email\n1,2,3\n')).toThrow('column 2 of the header row (line 1) has no name')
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
      { values: { user: 'alice' } },
      { values: { user: 'bob', role: 'admin' } },
    ])
  })

  it('writes values that are not strings as JSON', () => {
    expect(parseJsonIterationData('[{"id":42,"active":true,"manager":null,"tags":["a","b"],"meta":{"x":1}}]')).toEqual([
      { values: { id: '42', active: 'true', manager: 'null', tags: '["a","b"]', meta: '{"x":1}' } },
    ])
  })

  it('reads name or __name__ as the row label, keeping name as a value', () => {
    expect(parseJsonIterationData('[{"name":"Ada","email":"ada@example.com"},{"__name__":"Grace","email":"grace@example.com"},{"name":7}]')).toEqual([
      { name: 'Ada', values: { name: 'Ada', email: 'ada@example.com' } },
      { name: 'Grace', values: { email: 'grace@example.com' } },
      { name: '7', values: { name: '7' } },
    ])
  })

  it('takes the values of a { name, variables } row from variables', () => {
    expect(parseJsonIterationData('[{"name":"Ada","variables":{"name":"Ada L.","id":1}}]')).toEqual([
      { name: 'Ada', values: { name: 'Ada L.', id: '1' } },
    ])
    // A variables key that isn't an object is an ordinary value.
    expect(parseJsonIterationData('[{"variables":"x","id":1}]')).toEqual([{ values: { variables: 'x', id: '1' } }])
  })

  it('skips rows with "enabled": false and drops the enabled key from the others', () => {
    expect(parseJsonIterationData('[{"id":1,"enabled":false},{"id":2,"enabled":true},{"id":3,"enabled":"false"},{"name":"x","enabled":false,"variables":{"id":4}}]')).toEqual([
      { values: { id: '2' } },
      { values: { id: '3' } },
    ])
  })

  it('ignores a byte order mark', () => {
    expect(parseJsonIterationData('\uFEFF[{"a":"1"}]')).toEqual([{ values: { a: '1' } }])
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

  it('rejects a file where every row is disabled', () => {
    expect(() => parseJsonIterationData('[{"a":1,"enabled":false}]')).toThrow('every item has "enabled": false')
  })
})

describe('parseYamlIterationData', () => {
  it('reads a list of mappings with the same rules as JSON', () => {
    const yaml = [
      '- name: Ada',
      '  email: ada@example.com',
      '  id: 1',
      '- name: Grace',
      '  enabled: false',
      '  email: grace@example.com',
      '- name: Linus',
      '  variables:',
      '    email: linus@example.com',
      '    admin: true',
      '',
    ].join('\n')
    expect(parseYamlIterationData(yaml)).toEqual([
      { name: 'Ada', values: { name: 'Ada', email: 'ada@example.com', id: '1' } },
      { name: 'Linus', values: { email: 'linus@example.com', admin: 'true' } },
    ])
  })

  it('rejects invalid YAML with the line it fails on', () => {
    expect(() => parseYamlIterationData('- a: 1\n  b: [\n')).toThrow(/^not valid YAML \(.*line \d+, column \d+\)$/)
    expect(() => parseYamlIterationData('- a: 1\n---\n- a: 2\n')).toThrow('the file holds more than one YAML document')
  })

  it('rejects anything but a non-empty list of mappings', () => {
    expect(() => parseYamlIterationData('a: 1\n')).toThrow('expected an array of objects, one per iteration')
    expect(() => parseYamlIterationData('')).toThrow('expected an array of objects, one per iteration')
    expect(() => parseYamlIterationData('- a\n')).toThrow('item 1 is not an object')
  })
})

describe('iterationDataFormat', () => {
  it('picks the format from the extension, case-insensitively', () => {
    expect(iterationDataFormat('data/users.csv')).toBe('csv')
    expect(iterationDataFormat('users.JSON')).toBe('json')
    expect(iterationDataFormat('users.yaml')).toBe('yaml')
    expect(iterationDataFormat('C:\\data\\users.YML')).toBe('yaml')
  })

  it('returns undefined for any other file', () => {
    expect(iterationDataFormat('users.txt')).toBeUndefined()
    expect(iterationDataFormat('users')).toBeUndefined()
    expect(iterationDataFormat('data.csv/users')).toBeUndefined()
  })
})

describe('parseIterationData', () => {
  it('parses content in the given format', () => {
    expect(parseIterationData('id\n1\n', 'csv')).toEqual([{ values: { id: '1' } }])
    expect(parseIterationData('[{"id":1}]', 'json')).toEqual([{ values: { id: '1' } }])
    expect(parseIterationData('- id: 1\n', 'yaml')).toEqual([{ values: { id: '1' } }])
  })
})

describe('resolveDataVariables', () => {
  const values = { email: 'ada@example.com', 'first name': 'Ada', empty: '' }

  it('replaces {{data.<column>}} with the row value, allowing spaces inside the braces', () => {
    expect(resolveDataVariables('{"to":"{{data.email}}","who":"{{ data.first name }}","note":"{{data.empty}}"}', values))
      .toBe('{"to":"ada@example.com","who":"Ada","note":""}')
  })

  it('leaves environment, runtime and other placeholders for later', () => {
    expect(resolveDataVariables('{{email}} {{process.email}} {{$res.body.email}} {{database.email}}', values))
      .toBe('{{email}} {{process.email}} {{$res.body.email}} {{database.email}}')
  })

  it('leaves a column the row does not have as written', () => {
    expect(resolveDataVariables('{{data.emial}} {{data.toString}} {{data.}}', values)).toBe('{{data.emial}} {{data.toString}} {{data.}}')
  })
})
