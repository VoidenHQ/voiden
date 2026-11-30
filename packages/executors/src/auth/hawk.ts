/**
 * Hawk authentication (Hawk 1.x, header scheme).
 *
 * Hawk signs the request line, host and port with a shared key. The header carries the key
 * id, a timestamp, a nonce and a MAC over a normalized string of those and the request.
 * The body is only covered when a payload hash is asked for.
 *
 * https://github.com/mozilla/hawk
 */

import { createHash, createHmac, randomBytes } from 'node:crypto'

export type HawkAlgorithm = 'sha256' | 'sha1'

export interface HawkInput {
  id: string
  key: string
  algorithm?: string
  method: string
  /** The final URL, query string included. */
  url: string
  /** Unix time in seconds. Defaults to now. */
  timestamp?: number
  nonce?: string
  /** Application-specific data that the MAC covers. */
  ext?: string
  app?: string
  dlg?: string
  /** Cover the body with a payload hash. */
  payload?: { contentType: string; body: string }
}

const ALGORITHMS: Record<string, HawkAlgorithm> = { sha256: 'sha256', sha1: 'sha1' }

function resolveAlgorithm(algorithm: string | undefined): HawkAlgorithm {
  const resolved = ALGORITHMS[(algorithm || 'sha256').trim().toLowerCase()]
  if (!resolved) throw new Error(`Hawk authentication: unsupported algorithm "${algorithm}" (use sha256 or sha1)`)
  return resolved
}

/** A short random alphanumeric nonce. */
const randomNonce = (): string => randomBytes(6).toString('base64').replace(/[^A-Za-z0-9]/g, 'x')

/** Hawk's payload hash: the content type (no parameters, lower case) and the body, hashed. */
export function hawkPayloadHash(algorithm: HawkAlgorithm, contentType: string, body: string): string {
  const type = contentType.split(';')[0].trim().toLowerCase()
  return createHash(algorithm).update(`hawk.1.payload\n${type}\n${body}\n`).digest('base64')
}

const escapeHeaderAttribute = (value: string): string => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')

/** The `Authorization` header value for a request. */
export function buildHawkHeader(input: HawkInput): string {
  const algorithm = resolveAlgorithm(input.algorithm)
  const url = new URL(input.url)
  const ts = String(input.timestamp ?? Math.floor(Date.now() / 1000))
  const nonce = input.nonce ?? randomNonce()
  const port = url.port || (url.protocol === 'https:' ? '443' : '80')
  const hash = input.payload ? hawkPayloadHash(algorithm, input.payload.contentType, input.payload.body) : ''

  let normalized = [
    'hawk.1.header',
    ts,
    nonce,
    input.method.toUpperCase(),
    `${url.pathname}${url.search}`,
    url.hostname.toLowerCase(),
    port,
    hash,
  ].join('\n') + '\n'
  normalized += (input.ext ?? '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n') + '\n'
  if (input.app) normalized += `${input.app}\n${input.dlg ?? ''}\n`

  const mac = createHmac(algorithm, input.key).update(normalized).digest('base64')

  let header = `Hawk id="${escapeHeaderAttribute(input.id)}", ts="${ts}", nonce="${nonce}"`
  if (hash) header += `, hash="${hash}"`
  if (input.ext) header += `, ext="${escapeHeaderAttribute(input.ext)}"`
  header += `, mac="${mac}"`
  if (input.app) {
    header += `, app="${escapeHeaderAttribute(input.app)}"`
    if (input.dlg) header += `, dlg="${escapeHeaderAttribute(input.dlg)}"`
  }
  return header
}
