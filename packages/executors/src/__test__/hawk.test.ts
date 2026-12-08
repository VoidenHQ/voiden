import { describe, expect, it } from 'vitest'
import { buildHawkHeader, hawkPayloadHash } from '../auth/hawk.js'

const KEY = 'werxhqb98rpaxn39848xrunpaw3489ruxnpa98w4rxn'
const ID = 'dh37fgj492je'
const attr = (header: string, name: string): string | undefined => header.match(new RegExp(`\\b${name}="((?:[^"\\\\]|\\\\.)*)"`))?.[1]

describe('buildHawkHeader', () => {
  // The example in the Hawk project's README.
  it('voiden test : matches the Hawk README example', () => {
    const header = buildHawkHeader({
      id: ID, key: KEY, algorithm: 'sha256', method: 'GET',
      url: 'http://example.com:8000/resource/1?b=1&a=2',
      timestamp: 1353832234, nonce: 'j4h3g2', ext: 'some-app-ext-data',
    })
    expect(header).toBe(
      'Hawk id="dh37fgj492je", ts="1353832234", nonce="j4h3g2", ext="some-app-ext-data", mac="6R4rV5iE+NPoym+WwjeHzjAGXUtLNIxmo1vpMofpLAE="',
    )
  })

  // Expected values from an independent implementation of the spec, which also reproduces the
  // README example above.
  it('voiden test : sha1, the default https port and a mixed-case host', () => {
    const header = buildHawkHeader({
      id: ID, key: KEY, algorithm: 'sha1', method: 'post',
      url: 'https://Example.com/a/b?x=1', timestamp: 1353832234, nonce: 'abc123',
    })
    expect(attr(header, 'mac')).toBe('O19qYEbGy2ZJLO1N4k8PxDCec7k=')
    expect(header).not.toContain('ext=')
  })

  it('voiden test : ext containing a backslash and a newline is escaped in the MAC', () => {
    const header = buildHawkHeader({
      id: ID, key: KEY, method: 'GET', url: 'http://example.com/x',
      timestamp: 1353832234, nonce: 'n0nce1', ext: 'a\\b\nc',
    })
    expect(attr(header, 'mac')).toBe('DhM50KeUyod/490/SC8w/QajtY8yK+3JWio8uGtHJO8=')
  })

  it('voiden test : app and dlg are covered and sent', () => {
    const header = buildHawkHeader({
      id: ID, key: KEY, method: 'GET', url: 'http://example.com/x',
      timestamp: 1353832234, nonce: 'n0nce2', app: 'my-app', dlg: 'delegator',
    })
    expect(attr(header, 'mac')).toBe('/5lTVmr4i0QRAewvnfjMwSe9itfqnf7QYp5mRHge1QE=')
    expect(attr(header, 'app')).toBe('my-app')
    expect(attr(header, 'dlg')).toBe('delegator')
  })

  it('voiden test : a payload hash is computed from content type and body and sent', () => {
    expect(hawkPayloadHash('sha256', 'application/json; charset=utf-8', '{"a":1}')).toBe('qKG2AtsqLMhIdy7+OrxWG0bU8wTDncYSW0gmNukAKpI=')
    const header = buildHawkHeader({
      id: ID, key: KEY, method: 'POST', url: 'http://example.com/x',
      timestamp: 1353832234, nonce: 'n0nce3', payload: { contentType: 'application/json; charset=utf-8', body: '{"a":1}' },
    })
    expect(attr(header, 'hash')).toBe('qKG2AtsqLMhIdy7+OrxWG0bU8wTDncYSW0gmNukAKpI=')
    expect(attr(header, 'mac')).toBe('5aE8yJ/BVaJ141cza39WshS20YmabqXIFMT1H9tceVE=')
  })

  it('voiden test : generates a timestamp and nonce when none are given', () => {
    const header = buildHawkHeader({ id: ID, key: KEY, method: 'GET', url: 'http://example.com/x' })
    expect(Math.abs(Number(attr(header, 'ts')) - Date.now() / 1000)).toBeLessThan(5)
    expect(attr(header, 'nonce')).toMatch(/^[A-Za-z0-9]{6,}$/)
    const other = buildHawkHeader({ id: ID, key: KEY, method: 'GET', url: 'http://example.com/x' })
    expect(attr(other, 'nonce')).not.toBe(attr(header, 'nonce'))
  })

  it('voiden test : the header starts with the Hawk scheme and carries the key id', () => {
    const header = buildHawkHeader({ id: 'my "id"', key: KEY, method: 'GET', url: 'http://example.com/x', timestamp: 1, nonce: 'n' })
    expect(header.startsWith('Hawk id="my \\"id\\"", ts="1", nonce="n"')).toBe(true)
  })

  it('voiden test : rejects an unsupported algorithm with a clear message', () => {
    expect(() => buildHawkHeader({ id: ID, key: KEY, algorithm: 'md5', method: 'GET', url: 'http://example.com/x' })).toThrow(
      /unsupported algorithm "md5"/,
    )
  })
})
