import { Buffer } from 'node:buffer'
import type { RestApiRequestState } from './pipeline/types.js'
import { executeSecureRequest, hasHttpHeader, type SecureHttpResult, type SecureRequestAdapter } from './secureRequest.js'

/** Single header, query parameter, or path parameter entry accepted by script requests. */
export interface ScriptKeyValueItem {
  key: string
  value: string
  enabled?: boolean
}

/** Collection shape accepted for `headers`, `queryParams`, and `pathParams` in `voiden.sendRequest()`. */
export type ScriptHeadersInput =
  | Record<string, string>
  | ScriptKeyValueItem
  | ScriptKeyValueItem[]

/**
 * Request configuration accepted by `voiden.sendRequest()`.
 *
 * @example
 * const req: ScriptSendRequestOptions = {
 *   url: '{{BASE_URL}}/oauth/token',
 *   method: 'POST',
 *   headers: { Authorization: 'Basic abc' },
 *   body: { grant_type: 'client_credentials' },
 *   timeout: 5000,
 * }
 */
export interface ScriptSendRequestOptions {
  url: string
  method?: string
  headers?: ScriptHeadersInput
  queryParams?: ScriptHeadersInput
  pathParams?: ScriptHeadersInput
  body?: any
  contentType?: string
  /** Per-request timeout in milliseconds (0 = no limit). Overrides settings default when set. */
  timeout?: number
  /** Whether HTTP redirects (3xx) should be followed automatically. */
  followRedirects?: boolean
  /** Optional `.voiden/certificates.yaml` profile name, `'auto'`, or `'none'`. */
  clientCertificate?: string
  /** Per-request TLS certificate verification override (`true` disables verification). */
  disableTlsVerification?: boolean
}

/** Parsed cookie entry returned on `ScriptResponse.cookies`. */
export interface ScriptResponseCookie {
  value: string
  [key: string]: string | boolean
}

/**
 * Response object returned by `voiden.sendRequest()`, matching `voiden.response`
 * with an additional `ok` boolean (`status >= 200 && status < 300`).
 */
export interface ScriptResponse {
  ok: boolean
  status: number
  statusText: string
  headers: Record<string, string>
  cookies: Record<string, ScriptResponseCookie>
  body: any
  time: number
  size: number
}

/**
 * Normalize a headers/params collection (`Record`, single `{ key, value }`, or array)
 * into Voiden pipeline `{ key, value, enabled }` items.
 *
 * @param input Key-value collection in object, single-entry, or array form.
 * @returns Normalized array with non-empty keys.
 * @example
 * normalizeScriptKeyValueList({ 'X-Trace': '123' })
 * // => [{ key: 'X-Trace', value: '123', enabled: true }]
 */
export function normalizeScriptKeyValueList(input?: ScriptHeadersInput): ScriptKeyValueItem[] {
  if (!input) return []

  if (
    typeof input === 'object' &&
    !Array.isArray(input) &&
    Object.prototype.hasOwnProperty.call(input, 'key') &&
    Object.prototype.hasOwnProperty.call(input, 'value')
  ) {
    const item = input as ScriptKeyValueItem
    const key = String(item.key ?? '').trim()
    if (!key) return []
    return [{
      key,
      value: String(item.value ?? ''),
      enabled: item.enabled !== false,
    }]
  }

  if (Array.isArray(input)) {
    return input
      .filter((item): item is ScriptKeyValueItem => Boolean(item && typeof item === 'object'))
      .map(item => ({
        key: String(item.key ?? '').trim(),
        value: String(item.value ?? ''),
        enabled: item.enabled !== false,
      }))
      .filter(item => item.key.length > 0)
  }

  if (typeof input === 'object') {
    return Object.entries(input)
      .map(([key, value]) => ({
        key: String(key ?? '').trim(),
        value: value === undefined || value === null ? '' : String(value),
        enabled: true,
      }))
      .filter(item => item.key.length > 0)
  }

  return []
}

function parseCookieAttribute(attributeString: string): [string, string | boolean] {
  const equalIndex = attributeString.indexOf('=')
  if (equalIndex === -1) return [attributeString, true]
  return [attributeString.slice(0, equalIndex).trim(), attributeString.slice(equalIndex + 1).trim()]
}

function parseSingleSetCookie(cookieString: string): { name: string; attributes: ScriptResponseCookie } | null {
  const parts = cookieString.split(';').map(part => part.trim())
  if (parts.length === 0) return null
  const firstEqualsIndex = parts[0].indexOf('=')
  if (firstEqualsIndex <= 0) return null

  const cookieName = parts[0].slice(0, firstEqualsIndex).trim()
  if (!cookieName) return null
  const cookieValue = parts[0].slice(firstEqualsIndex + 1).trim()

  const attributes: ScriptResponseCookie = { value: cookieValue }
  for (let i = 1; i < parts.length; i++) {
    if (!parts[i]) continue
    const [attrName, attrValue] = parseCookieAttribute(parts[i])
    if (attrName) attributes[attrName] = attrValue
  }
  return { name: cookieName, attributes }
}

/**
 * Parse raw HTTP `[name, value]` response header tuples into a structured `cookies` map.
 * Matches `@voiden/sdk/shared`'s `parseCookies` behavior (last `Set-Cookie` wins per name).
 *
 * @param headers Raw response header pairs.
 * @returns Cookie map keyed by cookie name.
 * @example
 * parseSetCookieHeaders([['set-cookie', 'sid=abc; Path=/; HttpOnly']])
 * // => { sid: { value: 'abc', Path: '/', HttpOnly: true } }
 */
export function parseSetCookieHeaders(headers: Array<[string, string]> | undefined): Record<string, ScriptResponseCookie> {
  const cookies: Record<string, ScriptResponseCookie> = {}
  if (!Array.isArray(headers)) return cookies

  for (const [rawKey, rawValue] of headers) {
    if (typeof rawKey !== 'string' || rawKey.toLowerCase() !== 'set-cookie') continue
    const parsed = parseSingleSetCookie(String(rawValue ?? ''))
    if (parsed) cookies[parsed.name] = parsed.attributes
  }
  return cookies
}

/**
 * Convert a string URL or `ScriptSendRequestOptions` object into a pipeline `RestApiRequestState`.
 *
 * @param input Target URL string or structured request options.
 * @param requestFilePath Optional active `.void` file path (for folder-level `.env` resolution).
 * @returns Normalized `RestApiRequestState` ready for `executeSecureRequest()`.
 * @throws Error when URL is missing or empty.
 * @example
 * normalizeScriptRequest({ url: 'https://api.example.com/users', method: 'POST', body: { name: 'Ada' } })
 */
export function normalizeScriptRequest(
  input: string | ScriptSendRequestOptions,
  requestFilePath?: string,
): RestApiRequestState {
  if (typeof input !== 'string' && (!input || typeof input !== 'object')) {
    throw new Error('voiden.sendRequest() requires a URL string or request options object.')
  }

  const options: ScriptSendRequestOptions = typeof input === 'string' ? { url: input } : input
  const rawUrl = typeof options.url === 'string' ? options.url.trim() : ''
  if (!rawUrl) {
    throw new Error('voiden.sendRequest() requires a non-empty url.')
  }

  const method = String(options.method || 'GET').trim().toUpperCase() || 'GET'
  const headers = normalizeScriptKeyValueList(options.headers)
  const queryParams = normalizeScriptKeyValueList(options.queryParams)
  const pathParams = normalizeScriptKeyValueList(options.pathParams)

  let body: string | undefined
  let contentType = options.contentType
  if (options.body !== undefined && options.body !== null) {
    if (typeof options.body === 'string') {
      body = options.body
    } else if (Buffer.isBuffer(options.body) || options.body instanceof Uint8Array) {
      body = Buffer.from(options.body).toString('utf-8')
    } else if (typeof options.body === 'object') {
      body = JSON.stringify(options.body)
      if (!contentType) {
        const headerMap = Object.fromEntries(headers.map(h => [h.key, h.value]))
        if (!hasHttpHeader(headerMap, 'Content-Type')) {
          contentType = 'application/json'
        }
      }
    } else {
      body = String(options.body)
    }
  }

  const metadata: Record<string, any> = {}
  if (requestFilePath) metadata.requestFilePath = requestFilePath
  if (typeof options.followRedirects === 'boolean') metadata.follow_redirects = options.followRedirects
  if (typeof options.timeout === 'number') metadata.timeout = options.timeout
  if (options.clientCertificate !== undefined) metadata.client_certificate = options.clientCertificate
  if (typeof options.disableTlsVerification === 'boolean') {
    metadata.disable_tls_verification = options.disableTlsVerification
  }

  return {
    method,
    url: rawUrl,
    headers,
    queryParams,
    pathParams,
    body,
    contentType,
    metadata,
  }
}

/**
 * Parse a `Buffer` response body into a JSON value (if parseable) or UTF-8 string.
 */
function parseScriptResponseBody(bodyBuffer: Buffer | null, contentType: string): any {
  if (bodyBuffer === null) return null
  if (bodyBuffer.byteLength === 0) return ''

  const text = bodyBuffer.toString('utf-8')
  const lowerCt = contentType.toLowerCase()
  const looksJson = lowerCt.includes('json')
  const trimmed = text.trimStart()

  if (looksJson || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(text)
      if (looksJson || (parsed !== null && typeof parsed === 'object')) {
        return parsed
      }
    } catch {
      // Keep raw UTF-8 text when body is not valid JSON
    }
  }

  return text
}

/**
 * Convert an executor `SecureHttpResult` into the script-facing `ScriptResponse` shape.
 *
 * @param result Completed HTTP result from `executeSecureRequest()`.
 * @param elapsedMs Total request duration in milliseconds.
 * @returns Normalized `ScriptResponse` matching `voiden.response` plus `ok`.
 * @example
 * const scriptRes = toScriptResponse(httpResult, 42)
 */
export function toScriptResponse(result: SecureHttpResult, elapsedMs: number): ScriptResponse {
  const headers: Record<string, string> = {}
  const setCookieValues: string[] = []
  let contentType = ''

  for (const [key, value] of result.headers ?? []) {
    if (key.toLowerCase() === 'set-cookie') {
      setCookieValues.push(value)
    } else {
      headers[key] = value
      if (key.toLowerCase() === 'content-type') contentType = value
    }
  }

  if (setCookieValues.length > 0) {
    headers['set-cookie'] = setCookieValues.join('\n')
  }

  const cookies = parseSetCookieHeaders(result.headers)
  const size = result.body ? result.body.byteLength : 0
  const body = parseScriptResponseBody(result.body, contentType)

  return {
    ok: result.status >= 200 && result.status < 300,
    status: result.status,
    statusText: result.statusText,
    headers,
    cookies,
    body,
    time: Math.max(0, Math.round(elapsedMs)),
    size,
  }
}

function unwrapNetworkError(error: unknown): Error {
  if (!(error instanceof Error)) {
    return new Error(String(error || 'Request failed'))
  }
  const cause = (error as Error & { cause?: any }).cause
  if (cause?.message && !error.message.includes(cause.message)) {
    return new Error(`${error.message}: ${cause.message}`, { cause })
  }
  return error
}

/**
 * Execute an HTTP/HTTPS sub-request issued from a pre/post script via `voiden.sendRequest()`.
 *
 * Applies variable replacement (`{{ENV}}`, `{{process.VAR}}`), unresolved-template validation,
 * TLS/client-certificate resolution, proxy dispatch, and per-request timeouts using the caller's adapter.
 *
 * @param input Target URL string or request options object.
 * @param adapter Execution adapter providing variable replacement, proxy/TLS dispatcher, and cert resolution.
 * @param requestFilePath Optional path of the owning `.void` file for folder `.env` scoping.
 * @returns Script-facing response object; HTTP 4xx/5xx resolve cleanly, transport/template/cert errors reject.
 * @throws Error on invalid request options, unresolved variables, certificate errors, or network/TLS/timeout failures.
 * @example
 * const res = await executeScriptRequest({ url: '{{API}}/health' }, adapter)
 */
export async function executeScriptRequest(
  input: string | ScriptSendRequestOptions,
  adapter: SecureRequestAdapter,
  requestFilePath?: string,
): Promise<ScriptResponse> {
  const requestState = normalizeScriptRequest(input, requestFilePath)
  const start = performance.now()

  let result
  try {
    result = await executeSecureRequest(requestState, adapter)
  } catch (error) {
    throw unwrapNetworkError(error)
  }

  if (result.kind !== 'http') {
    throw new Error(`voiden.sendRequest() only supports HTTP/HTTPS requests (got protocol "${result.protocol}").`)
  }

  return toScriptResponse(result, performance.now() - start)
}
