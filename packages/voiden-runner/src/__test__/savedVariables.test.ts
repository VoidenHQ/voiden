import { mkdtempSync, readFileSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { saveRuntimeVars, shouldSaveRuntimeVars } from '../savedVariables.js'

describe('saving runtime variables between runs', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'voiden-vars-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('saves when there are variables', () => {
    expect(shouldSaveRuntimeVars({ a: '1' }, false)).toBe(true)
    expect(shouldSaveRuntimeVars({ a: '1' }, true)).toBe(true)
  })

  it('saves an empty map when a saved file was loaded, so unset/clear of the last variable lasts', () => {
    expect(shouldSaveRuntimeVars({}, true)).toBe(true)
    const file = join(dir, '.voiden', '.process.env.json')
    saveRuntimeVars(file, { a: '1' })
    saveRuntimeVars(file, {})
    expect(JSON.parse(readFileSync(file, 'utf-8'))).toEqual({})
  })

  it('does not create a file when nothing was loaded and nothing was set', () => {
    expect(shouldSaveRuntimeVars({}, false)).toBe(false)
    expect(existsSync(join(dir, '.voiden', '.process.env.json'))).toBe(false)
  })
})
