/**
 * AWS Signature Version 4 (header-based signing).
 *
 * Builds the headers that sign a request for an AWS service. The signature covers the
 * method, path, query string, a set of headers and a hash of the body, so it has to be
 * computed last, once the final URL, headers and body are known.
 *
 * https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv4-create-signed-request.html
 */

import { Buffer } from 'node:buffer'
import { createHash, createHmac } from 'node:crypto'

export interface AwsSigV4Input {
  method: string
  /** The final URL, query string included. */
  url: string
  /** The request's headers as they will be sent (used for content-type and x-amz-* headers). */
  headers: Record<string, string>
  /**
   * The request body. `undefined` or `''` is an empty body. `null` means the body can't be
   * hashed up front (multipart, streams), so the payload is sent as UNSIGNED-PAYLOAD.
   */
  body?: string | Uint8Array | null
  accessKey: string
  secretKey: string
  sessionToken?: string
  region: string
  service: string
  /** Signing time. Defaults to now. */
  date?: Date
  /** Send `x-amz-content-sha256`. S3 requires it. Defaults to true for s3 and unsigned payloads. */
  contentSha256Header?: boolean
}

const sha256Hex = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex')
const hmac = (key: string | Uint8Array, data: string): Buffer => createHmac('sha256', key).update(data).digest()

/** RFC 3986 percent-encoding: everything except A-Z a-z 0-9 - _ . ~ is encoded. */
const encodeRfc3986 = (value: string): string =>
  encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** `20150830T123600Z` */
const toAmzDate = (date: Date): string => date.toISOString().replace(/[:-]|\.\d{3}/g, '')

/**
 * The canonical URI. Most services sign the path as it is on the wire, percent-encoded a second
 * time (so a literal `%20` becomes `%2520`). S3 is the exception and signs it once.
 */
function canonicalUri(pathname: string, service: string): string {
  const path = pathname || '/'
  if (service === 's3') {
    return path.split('/').map(segment => encodeRfc3986(safeDecode(segment))).join('/')
  }
  return path.replace(/\/{2,}/g, '/').split('/').map(encodeRfc3986).join('/')
}

function canonicalQuery(searchParams: URLSearchParams): string {
  return [...searchParams.entries()]
    .map(([key, value]) => [encodeRfc3986(key), encodeRfc3986(value)] as const)
    .sort(([k1, v1], [k2, v2]) => (k1 < k2 ? -1 : k1 > k2 ? 1 : v1 < v2 ? -1 : v1 > v2 ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('&')
}

const normalizeHeaderValue = (value: string): string => value.trim().replace(/\s+/g, ' ')

/**
 * Sign a request. Returns the headers to add to it: `X-Amz-Date` and `Authorization`, plus
 * `X-Amz-Content-Sha256` and `X-Amz-Security-Token` when they apply.
 */
export function signAwsV4(input: AwsSigV4Input): Record<string, string> {
  const { accessKey, secretKey, sessionToken, region, service } = input
  const url = new URL(input.url)
  const date = input.date ?? new Date()
  const amzDate = toAmzDate(date)
  const dateStamp = amzDate.slice(0, 8)

  const unsignedPayload = input.body === null
  const payloadHash = unsignedPayload ? 'UNSIGNED-PAYLOAD' : sha256Hex(input.body ?? '')
  const sendContentSha = input.contentSha256Header ?? (service === 's3' || unsignedPayload)

  // The headers the signature covers: host and x-amz-date always, then content-type, content-md5
  // and any x-amz-* header already on the request.
  const toSign: Record<string, string> = { host: url.host, 'x-amz-date': amzDate }
  for (const [name, value] of Object.entries(input.headers)) {
    const lower = name.toLowerCase()
    if (lower === 'content-type' || lower === 'content-md5' || (lower.startsWith('x-amz-') && !(lower in toSign))) {
      toSign[lower] = normalizeHeaderValue(value)
    }
  }
  if (sessionToken) toSign['x-amz-security-token'] = sessionToken
  if (sendContentSha) toSign['x-amz-content-sha256'] = payloadHash

  const names = Object.keys(toSign).sort()
  const canonicalHeaders = names.map(name => `${name}:${toSign[name]}\n`).join('')
  const signedHeaders = names.join(';')

  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri(url.pathname, service),
    canonicalQuery(url.searchParams),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const scope = `${dateStamp}/${region}/${service}/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')

  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, dateStamp), region), service), 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex')

  const headers: Record<string, string> = {
    'X-Amz-Date': amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  }
  if (sessionToken) headers['X-Amz-Security-Token'] = sessionToken
  if (sendContentSha) headers['X-Amz-Content-Sha256'] = payloadHash
  return headers
}
