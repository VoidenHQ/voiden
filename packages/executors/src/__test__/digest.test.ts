import { describe, expect, it } from 'vitest'
import { buildDigestAuthorization, parseDigestChallenge, requestTarget } from '../auth/digest.js'

const field = (header: string, name: string): string | undefined => {
  const quoted = header.match(new RegExp(`${name}="((?:[^"\\\\]|\\\\.)*)"`))
  if (quoted) return quoted[1]
  return header.match(new RegExp(`${name}=([^\\s,]+)`))?.[1]
}

describe('parseDigestChallenge', () => {
  it('voiden test : reads a full challenge', () => {
    const c = parseDigestChallenge(
      'Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"',
    )
    expect(c).toEqual({
      realm: 'testrealm@host.com',
      nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093',
      opaque: '5ccc069c403ebaf9f0171e9517f40e41',
      algorithm: 'MD5',
      qop: ['auth', 'auth-int'],
      stale: false,
    })
  })

  it('voiden test : reads algorithm, unquoted values and stale', () => {
    const c = parseDigestChallenge('Digest realm=api, nonce=abc, algorithm=SHA-256, stale=TRUE')
    expect(c).toMatchObject({ realm: 'api', nonce: 'abc', algorithm: 'SHA-256', stale: true })
  })

  it('voiden test : picks the Digest challenge out of a combined header', () => {
    const c = parseDigestChallenge('Basic realm="basic-realm", Digest realm="digest-realm", nonce="n1", qop="auth"')
    expect(c?.realm).toBe('digest-realm')
    expect(c?.nonce).toBe('n1')
  })

  it('voiden test : does not read a later scheme\'s parameters as its own', () => {
    const c = parseDigestChallenge('Digest realm="d", nonce="n1", Basic realm="b"')
    expect(c?.realm).toBe('d')
  })

  it('voiden test : unescapes quoted values', () => {
    const c = parseDigestChallenge('Digest realm="a \\"quoted\\" realm", nonce="n"')
    expect(c?.realm).toBe('a "quoted" realm')
  })

  it.each([[null], [undefined], [''], ['Basic realm="x"'], ['Digest realm="no nonce"']])(
    'voiden test : returns null when there is nothing to answer (%j)',
    (value) => {
      expect(parseDigestChallenge(value as any)).toBeNull()
    },
  )
})

describe('buildDigestAuthorization', () => {
  // RFC 2617 section 3.5.
  it('voiden test : matches the RFC 2617 example (MD5, qop=auth)', () => {
    const header = buildDigestAuthorization({
      challenge: {
        realm: 'testrealm@host.com',
        nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093',
        opaque: '5ccc069c403ebaf9f0171e9517f40e41',
        algorithm: 'MD5',
        qop: ['auth', 'auth-int'],
        stale: false,
      },
      username: 'Mufasa',
      password: 'Circle Of Life',
      method: 'GET',
      uri: '/dir/index.html',
      nonceCount: 1,
      clientNonce: '0a4f113b',
    })
    expect(field(header, 'response')).toBe('6629fae49393a05397450978507c4ef1')
    expect(field(header, 'nc')).toBe('00000001')
    expect(field(header, 'cnonce')).toBe('0a4f113b')
    expect(field(header, 'qop')).toBe('auth')
    expect(field(header, 'opaque')).toBe('5ccc069c403ebaf9f0171e9517f40e41')
    expect(header.startsWith('Digest ')).toBe(true)
  })

  // Inputs shaped like the RFC 7616 examples (SHA-256 and MD5 with qop=auth). The expected
  // responses were computed by an independent implementation of the RFC's formulas (Python
  // hashlib), which also reproduces the RFC 2617 vector above, so they cross-check this code.
  const sample = {
    realm: 'http-auth@example.org',
    nonce: '7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v',
    opaque: 'FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS',
    stale: false,
  }
  const sampleCommon = {
    username: 'Mufasa',
    password: 'Circle of Life',
    method: 'GET',
    uri: '/dir/index.html',
    nonceCount: 1,
    clientNonce: 'f2/wE4q74E6zIJEtWaHKaf5wOxn+xQC4qxjKQ0qTJ9c=',
  }
  const responseFor = (algorithm: string, qop: string[], extra: object = {}) =>
    field(buildDigestAuthorization({ ...sampleCommon, ...extra, challenge: { ...sample, algorithm, qop } }), 'response')

  it.each([
    ['MD5', ['auth'], 'b9db082242d46d4ceb7d7d2c33ee69d9'],
    ['SHA-256', ['auth'], '6f40568f70b3ef7b014e5458e6a6d2fa6cde3f62e54378ccbb05487f56f274d2'],
    ['MD5-sess', ['auth'], '032ec5d1419b0d95697197717e6e3af9'],
    ['SHA-256-sess', ['auth'], '49b01ae2aee841867727bd0184a97a2bc416d9356c356f29504f3b28d8ffd94d'],
    ['MD5', [], '7b2cc3b30e75b4777ea31027084363fd'],
    ['SHA-256', ['auth-int'], 'ec56072b03c5cc220a83debaab4558412250dd1a02bdb8b1d9209d6a76a23ac2'],
  ])('voiden test : %s with qop %j matches the independent implementation', (algorithm, qop, expected) => {
    expect(responseFor(algorithm as string, qop as string[])).toBe(expected)
  })

  it('voiden test : auth-int hashes the body into the response (POST, body "hello")', () => {
    expect(responseFor('MD5', ['auth-int'], { method: 'POST', body: 'hello' })).toBe('924587dd8c943e188ddcd3bc89b14249')
  })

  it('voiden test : names the algorithm in the header only as the server sent it', () => {
    const header = buildDigestAuthorization({ ...sampleCommon, challenge: { ...sample, algorithm: 'SHA-256', qop: ['auth'] } })
    expect(field(header, 'algorithm')).toBe('SHA-256')
  })

  it('voiden test : answers an RFC 2069 challenge (no qop) without nc and cnonce', () => {
    const header = buildDigestAuthorization({
      challenge: { realm: 'r', nonce: 'n', algorithm: 'MD5', qop: [], stale: false },
      username: 'u', password: 'p', method: 'GET', uri: '/x',
    })
    expect(header).not.toMatch(/\bqop=/)
    expect(header).not.toMatch(/\bnc=/)
    expect(header).not.toMatch(/cnonce=/)
    expect(field(header, 'response')).toMatch(/^[0-9a-f]{32}$/)
  })

  it('voiden test : -sess algorithms hash the client nonce into HA1', () => {
    const base = { username: 'u', password: 'p', method: 'GET', uri: '/x', nonceCount: 1, clientNonce: 'cn' }
    const plain = buildDigestAuthorization({ ...base, challenge: { realm: 'r', nonce: 'n', algorithm: 'MD5', qop: ['auth'], stale: false } })
    const sess = buildDigestAuthorization({ ...base, challenge: { realm: 'r', nonce: 'n', algorithm: 'MD5-sess', qop: ['auth'], stale: false } })
    expect(field(plain, 'response')).not.toBe(field(sess, 'response'))
    expect(field(sess, 'algorithm')).toBe('MD5-sess')
  })

  it('voiden test : auth-int covers the request body', () => {
    const base = {
      challenge: { realm: 'r', nonce: 'n', algorithm: 'MD5', qop: ['auth-int'], stale: false },
      username: 'u', password: 'p', method: 'POST', uri: '/x', nonceCount: 1, clientNonce: 'cn',
    }
    const a = buildDigestAuthorization({ ...base, body: 'one' })
    const b = buildDigestAuthorization({ ...base, body: 'two' })
    expect(field(a, 'qop')).toBe('auth-int')
    expect(field(a, 'response')).not.toBe(field(b, 'response'))
  })

  it('voiden test : counts requests on the same nonce in hex', () => {
    const header = buildDigestAuthorization({
      challenge: { realm: 'r', nonce: 'n', algorithm: 'MD5', qop: ['auth'], stale: false },
      username: 'u', password: 'p', method: 'GET', uri: '/x', nonceCount: 26, clientNonce: 'cn',
    })
    expect(field(header, 'nc')).toBe('0000001a')
  })

  it('voiden test : escapes quotes and backslashes in the username', () => {
    const header = buildDigestAuthorization({
      challenge: { realm: 'r', nonce: 'n', algorithm: 'MD5', qop: ['auth'], stale: false },
      username: 'a"b\\c', password: 'p', method: 'GET', uri: '/x',
    })
    expect(header).toContain('username="a\\"b\\\\c"')
  })

  it('voiden test : rejects an algorithm it cannot compute, with a clear message', () => {
    expect(() =>
      buildDigestAuthorization({
        challenge: { realm: 'r', nonce: 'n', algorithm: 'SHA-3', qop: [], stale: false },
        username: 'u', password: 'p', method: 'GET', uri: '/x',
      }),
    ).toThrow(/unsupported algorithm "SHA-3"/)
  })

  it('voiden test : rejects a qop it cannot satisfy', () => {
    expect(() =>
      buildDigestAuthorization({
        challenge: { realm: 'r', nonce: 'n', algorithm: 'MD5', qop: ['auth-conf'], stale: false },
        username: 'u', password: 'p', method: 'GET', uri: '/x',
      }),
    ).toThrow(/unsupported qop/)
  })
})

describe('requestTarget', () => {
  it('voiden test : keeps path and query, drops origin and fragment', () => {
    expect(requestTarget('https://example.com:8443/a/b?x=1&y=2#frag')).toBe('/a/b?x=1&y=2')
    expect(requestTarget('http://example.com')).toBe('/')
  })
})
