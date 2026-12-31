import { describe, expect, it } from 'vitest'
import { captureRuntimeVars } from '../runtimeVars.js'

function capture(body: unknown, value: string) {
  const vars: Record<string, any> = {}
  captureRuntimeVars(
    [{ key: 'captured', value, enabled: true }],
    { url: 'https://api.test', method: 'GET' } as any,
    { status: 200, statusText: 'OK', body: JSON.stringify(body), durationMs: 1, size: 1 } as any,
    vars,
  )
  return vars.captured
}

describe('capturing from a JSON array', () => {
  it('reads an item from an array of strings or numbers', () => {
    expect(capture(['a', 'b'], '{{$res.body.0}}')).toBe('a')
    expect(capture({ tags: ['x', 'y'] }, '{{$res.body.tags.1}}')).toBe('y')
    expect(capture([1, 2], '{{$res.body.0}}')).toBe(1)
  })

  it('leaves the variable unset when the path is not in the array', () => {
    expect(capture(['a'], '{{$res.body.name}}')).toBeUndefined()
  })

  it('still reads key/value arrays by key', () => {
    expect(capture([{ key: 'token', value: 'abc' }], '{{$res.body.token}}')).toBe('abc')
  })
})
