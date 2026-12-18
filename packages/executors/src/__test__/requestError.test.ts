import { describe, it, expect } from 'vitest'
import { describeRequestError } from '../requestError.js'

describe('describeRequestError', () => {
  it('explains a refused localhost connection (AggregateError cause)', () => {
    const cause = Object.assign(new AggregateError([
      Object.assign(new Error('connect ECONNREFUSED ::1:4999'), { code: 'ECONNREFUSED', address: '::1', port: 4999 }),
    ], ''), { code: 'ECONNREFUSED' })
    const err = Object.assign(new TypeError('fetch failed'), { cause })
    expect(describeRequestError(err)).toBe('fetch failed: connection refused (is the server running?) [ECONNREFUSED ::1:4999]')
  })

  it('falls back to the cause message for unknown codes', () => {
    const err = Object.assign(new TypeError('fetch failed'), { cause: new Error('certificate has expired') })
    expect(describeRequestError(err)).toBe('fetch failed: certificate has expired')
  })

  it('handles errors without a cause', () => {
    expect(describeRequestError(new Error('boom'))).toBe('boom')
    expect(describeRequestError(undefined)).toBe('Request failed')
  })
})
