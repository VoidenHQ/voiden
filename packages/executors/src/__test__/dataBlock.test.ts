import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  dataColumns,
  dataRowContext,
  findDataBlock,
  loadIterationDataAsync,
  previewRowIndex,
  resolveDataSourcePath,
} from '../dataBlock.js'
import { formatUnresolvedVariablesError } from '../unresolvedVariables.js'
import { parseVoidFile } from '../voidParser.js'

const voidFile = (attrs: string) => `# Users

\`\`\`void
---
type: data
attrs:
${attrs}
---
\`\`\`
`

describe('findDataBlock', () => {
  it('reads source and previewRow from a parsed .void file', () => {
    const blocks = parseVoidFile(voidFile('  uid: d1\n  source: data/users.csv\n  previewRow: 2'))
    expect(findDataBlock(blocks)).toEqual({ source: 'data/users.csv', previewRow: 2 })
  })

  it('treats an empty source or an invalid previewRow as unset', () => {
    const blocks = parseVoidFile(voidFile('  uid: d1\n  source: "  "\n  previewRow: 0'))
    expect(findDataBlock(blocks)).toEqual({ source: undefined, previewRow: undefined })
  })

  it('returns undefined when the file has no data block', () => {
    expect(findDataBlock([{ type: 'endpoint' }])).toBeUndefined()
  })
})

describe('data block helpers', () => {
  it('resolves a project-relative source and keeps an absolute one', () => {
    expect(resolveDataSourcePath('data/users.csv', '/project')).toBe('/project/data/users.csv')
    expect(resolveDataSourcePath('/abs/users.csv', '/project')).toBe('/abs/users.csv')
  })

  it('lists every column in first-seen order', () => {
    expect(dataColumns([{ values: { a: '1' } }, { values: { b: '2', a: '3' } }])).toEqual(['a', 'b'])
  })

  it('falls back to the first row when previewRow is out of range', () => {
    expect(previewRowIndex(2, 3)).toBe(2)
    expect(previewRowIndex(4, 3)).toBe(1)
    expect(previewRowIndex(undefined, 3)).toBe(1)
  })

  it('builds a row context with its position', () => {
    expect(dataRowContext([{ values: { a: '1' } }, { name: 'B', values: { a: '2' } }], 2))
      .toEqual({ row: { a: '2' }, name: 'B', index: 2, total: 2 })
  })

  it('reads a data file asynchronously with the same rules', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'voiden-data-block-'))
    const file = join(dir, 'users.csv')
    writeFileSync(file, 'name,email\nAda,ada@example.com\n')
    expect(await loadIterationDataAsync(file)).toEqual([{ name: 'Ada', values: { name: 'Ada', email: 'ada@example.com' } }])
    await expect(loadIterationDataAsync(join(dir, 'missing.csv'))).rejects.toThrow('Data file not found')
  })
})

describe('unresolved data columns', () => {
  it('get their own message, apart from environment variables', () => {
    const message = formatUnresolvedVariablesError(['data.emial', 'HOST'])
    expect(message).toContain('unresolved data column(s): `data.emial`')
    expect(message).toContain('unresolved environment variable(s): `HOST`')
    expect(message).not.toContain('`data.emial`. Add them to your active environment')
  })
})

describe('unresolved ask-at-send variables', () => {
  it('get their own message naming the variable and the runner flag', () => {
    const message = formatUnresolvedVariablesError(['?otp'])
    expect(message).toContain('unresolved ask-at-send variable(s): `otp`')
    expect(message).toContain('--env-var otp=<value>')
    expect(message).not.toContain('`?otp`. Add them to your active environment')
  })
})
