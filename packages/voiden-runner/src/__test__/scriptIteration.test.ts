import { describe, expect, it } from 'vitest'
import { scriptIteration } from '../runner.js'

describe('scriptIteration — the data row handed to scripts as voiden.iteration', () => {
  it('joins the row position with its values', () => {
    expect(scriptIteration({ index: 3, total: 10, name: 'alice' }, { user: '42', name: 'alice' })).toEqual({
      index: 3,
      total: 10,
      name: 'alice',
      data: { user: '42', name: 'alice' },
    })
  })

  it('leaves the name out for a row without one', () => {
    const it = scriptIteration({ index: 1, total: 2 }, { user: '1' })
    expect(it).toEqual({ index: 1, total: 2, data: { user: '1' } })
    expect('name' in it!).toBe(false)
  })

  it('is undefined when the run is not a data run', () => {
    expect(scriptIteration(undefined, undefined)).toBeUndefined()
    expect(scriptIteration(undefined, { user: '1' })).toBeUndefined()
  })

  it('uses empty data when the row has no values', () => {
    expect(scriptIteration({ index: 1, total: 1 }, undefined)).toEqual({ index: 1, total: 1, data: {} })
  })

  it('copies the values, so a script cannot change the run own row', () => {
    const data = { user: '1' }
    const it = scriptIteration({ index: 1, total: 1 }, data)!
    it.data.user = 'CHANGED'
    expect(data.user).toBe('1')
  })
})
