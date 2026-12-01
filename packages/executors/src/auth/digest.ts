/**
 * HTTP Digest authentication (RFC 7616, which obsoletes RFC 2617).
 *
 * Digest is challenge/response: the first request goes out without credentials, the
 * server answers 401 with a `WWW-Authenticate: Digest ...` challenge, and the request
 * is repeated with an `Authorization: Digest ...` header computed from that challenge.
 * This file parses the challenge and builds the header; the retry lives in secureRequest.ts.
 */

import { createHash, randomBytes } from 'node:crypto'

export interface DigestChallenge {
  realm: string
  nonce: string
  opaque?: string
  /** As sent by the server, e.g. `MD5`, `SHA-256`, `MD5-sess`. Defaults to `MD5`. */
  algorithm: string
  /** Offered quality-of-protection values, e.g. ['auth', 'auth-int']. Empty for RFC 2069 servers. */
  qop: string[]
  stale: boolean
}

export interface DigestInput {
  challenge: DigestChallenge
  username: string
  password: string
  method: string
  /** Request-target as sent: path plus query, not the full URL. */
  uri: string
  /** Request body, only needed when `qop=auth-int` is the only option. */
  body?: string | Uint8Array
  /** Number of requests sent with this nonce, starting at 1. */
  nonceCount?: number
  clientNonce?: string
}

const HASH_NAMES: Record<string, string> = {
  'MD5': 'md5',
  'SHA-256': 'sha256',
  'SHA-512-256': 'sha512-256',
}

/** Schemes that can follow a Digest challenge in a combined `WWW-Authenticate` value. */
const NEXT_SCHEME = /,\s*(?:Basic|Bearer|Negotiate|NTLM|Digest)\s/i

/**
 * Read the Digest challenge out of a `WWW-Authenticate` header value. The header can hold
 * several challenges (`Basic realm="x", Digest realm="y", ...`), so only the Digest one is read.
 * Returns null when there is no usable Digest challenge.
 */
export function parseDigestChallenge(headerValue: string | null | undefined): DigestChallenge | null {
  if (!headerValue) return null
  const start = headerValue.search(/(?:^|[\s,])Digest\s/i)
  if (start < 0) return null

  let rest = headerValue.slice(start).replace(/^[\s,]*Digest\s+/i, '')
  const next = rest.search(NEXT_SCHEME)
  if (next >= 0) rest = rest.slice(0, next)

  const params: Record<string, string> = {}
  const paramPattern = /([A-Za-z][\w-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,"]+))/g
  let match: RegExpExecArray | null
  while ((match = paramPattern.exec(rest)) !== null) {
    const key = match[1].toLowerCase()
    if (key in params) continue // the first value wins
    params[key] = match[2] !== undefined ? match[2].replace(/\\(.)/g, '$1') : match[3]
  }

  if (!params.nonce) return null
  return {
    realm: params.realm ?? '',
    nonce: params.nonce,
    opaque: params.opaque,
    algorithm: params.algorithm || 'MD5',
    qop: params.qop ? params.qop.split(',').map(q => q.trim().toLowerCase()).filter(Boolean) : [],
    stale: (params.stale ?? '').toLowerCase() === 'true',
  }
}

const quote = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

function hashFor(algorithm: string): { hash: (data: string | Uint8Array) => string; session: boolean } {
  const upper = algorithm.toUpperCase()
  const session = upper.endsWith('-SESS')
  const base = session ? upper.slice(0, -'-SESS'.length) : upper
  const name = HASH_NAMES[base]
  if (!name) throw new Error(`Digest authentication: unsupported algorithm "${algorithm}"`)
  const hash = (data: string | Uint8Array): string => {
    try {
      return createHash(name).update(data).digest('hex')
    } catch {
      throw new Error(`Digest authentication: this runtime can't compute ${base}`)
    }
  }
  return { hash, session }
}

/** The `Authorization` header value that answers a Digest challenge. */
export function buildDigestAuthorization(input: DigestInput): string {
  const { challenge, username, password, method, uri } = input
  const { hash, session } = hashFor(challenge.algorithm)

  const nc = (input.nonceCount ?? 1).toString(16).padStart(8, '0')
  const cnonce = input.clientNonce ?? randomBytes(8).toString('hex')

  // Prefer plain `auth`; `auth-int` also covers the body, so it needs one we can hash.
  const qop = challenge.qop.includes('auth') ? 'auth' : challenge.qop.includes('auth-int') ? 'auth-int' : undefined
  if (challenge.qop.length > 0 && !qop) {
    throw new Error(`Digest authentication: unsupported qop "${challenge.qop.join(',')}"`)
  }

  let ha1 = hash(`${username}:${challenge.realm}:${password}`)
  if (session) ha1 = hash(`${ha1}:${challenge.nonce}:${cnonce}`)

  const ha2 = qop === 'auth-int'
    ? hash(`${method}:${uri}:${hash(input.body ?? '')}`)
    : hash(`${method}:${uri}`)

  const response = qop
    ? hash(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    : hash(`${ha1}:${challenge.nonce}:${ha2}`)

  const fields = [
    `username=${quote(username)}`,
    `realm=${quote(challenge.realm)}`,
    `nonce=${quote(challenge.nonce)}`,
    `uri=${quote(uri)}`,
  ]
  if (challenge.algorithm) fields.push(`algorithm=${challenge.algorithm}`)
  fields.push(`response=${quote(response)}`)
  if (challenge.opaque !== undefined) fields.push(`opaque=${quote(challenge.opaque)}`)
  if (qop) fields.push(`qop=${qop}`, `nc=${nc}`, `cnonce=${quote(cnonce)}`)

  return `Digest ${fields.join(', ')}`
}

/** Pull the request-target (path and query) out of a URL, as it goes on the wire. */
export function requestTarget(url: string): string {
  const parsed = new URL(url)
  return `${parsed.pathname}${parsed.search}`
}
