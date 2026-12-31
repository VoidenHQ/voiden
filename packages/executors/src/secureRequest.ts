/**
 * executeSecureRequest — shared secure HTTP executor.
 *
 * Handles variable replacement, body building, and HTTP(S) execution.
 * For WS, gRPC, and GraphQL subscription protocols, returns a SecureHandoffResult
 * so the caller can handle these using their protocol-specific registries.
 *
 * Used by:
 *   • Electron IPC handler (send-secure-request) — adapter uses replaceVariablesSecure + undici Agent
 *   • voiden-runner CLI (cliElectron) — adapter uses replaceEnvVars + global fetch
 */

import { Buffer } from 'node:buffer'
import mimeTypes from 'mime-types'
import type { RestApiRequestState } from './pipeline/types.js'
import { executeWebSocket } from './websocket.js'
import { executeGrpc } from './grpc.js'
import { callGrpc, type GrpcStatus, type GrpcTransport } from './grpcCall.js'
import { executeMcpOperation } from './mcp.js'
import type { ClientCertificateConnectOptions, ResolvedClientCertificate } from './clientCertificates.js'
import { createCookieFetch, mergeCookieHeader } from './cookies/fetch.js'
import type { CookieJarAdapter } from './cookies/jar.js'
import { createSingleConnectionDispatcher, fetchWithDigest, fetchWithNtlm, prepareAuth, setHeader, signRequest } from './auth/index.js'
import {
  assertNoUnresolvedTemplates,
  UnresolvedVariablesError,
  validateResolvedStrings,
} from './unresolvedVariables.js'

/** The request's per-request TLS verification override, if it set one. */
export function tlsOverride(requestState: { metadata?: Record<string, any> }): { disableTlsVerification?: boolean } | undefined {
  const value = requestState.metadata?.disable_tls_verification
  return typeof value === 'boolean' ? { disableTlsVerification: value } : undefined
}

// ─── Adapter interface ────────────────────────────────────────────────────────

export interface SecureRequestAdapter {
  /** Replace {{variable}} references in a string. */
  replaceVar(text: string): Promise<string>
  /** Read a file from the filesystem (required for binary uploads and multipart file params). */
  readFile?(filePath: string): Promise<Buffer>
  /** Turn a path stored in a request into an absolute one (required to call a gRPC method from its .proto file). */
  resolveFilePath?(filePath: string): Promise<string>
  /** Proxy, CA certificates, TLS verification and timeout of a gRPC call. CLI only: the app makes its own calls. */
  getGrpcTransport?(url: string, options?: { disableTlsVerification?: boolean }): GrpcTransport
  /**
   * Return an undici-compatible dispatcher and optional proxy metadata for a URL.
   * Electron passes an Agent or ProxyAgent; CLI omits this for plain fetch.
   *
   * `options.disableTlsVerification` is the request's `disable_tls_verification`
   * option; when present it overrides the app-wide setting for this request.
   *
   * `options.singleConnection` asks for a dispatcher that keeps every request to the origin on
   * one connection. NTLM needs this: it authenticates the connection, and a normal pool opens a
   * new one for a request that follows another straight away.
   */
  getDispatcher?(
    url: string,
    clientCertificate?: ClientCertificateConnectOptions,
    options?: { disableTlsVerification?: boolean; singleConnection?: boolean; timeoutMs?: number },
  ): {
    dispatcher?: any
    proxyInfo?: any
    /** Real TLS details of the connection, read after the response arrives. */
    getTlsInfo?: () => any
    /** Optional cleanup hook called after the request finishes. */
    close?: () => Promise<void>
  }
  /** Optional abort signal to cancel the request externally. */
  signal?: AbortSignal
  /** Optional per-request timeout in milliseconds (`0` disables the default timeout). */
  timeoutMs?: number
  /**
   * Resolve the mTLS client certificate for a URL (see resolveClientCertificate).
   * `choice` is the request's `client_certificate` option: `auto`, `none` or a profile name.
   * Should throw ClientCertificateError when the configuration is broken so the
   * request fails with a clear message instead of going out without a certificate.
   */
  resolveClientCertificate?(url: string, choice?: string): Promise<ResolvedClientCertificate | null>
  /** Whether to follow HTTP redirects. Defaults to true. */
  followRedirects?: boolean
  /**
   * Stored cookies to send and update. Omit to turn the jar off. A request can also turn it off
   * with `metadata.cookie_jar: false`.
   */
  cookieJar?: CookieJarAdapter
  /**
   * true  = Electron renderer — WS/gRPC hands off to the UI plugin via wsId/grpcId.
   * false = CLI (voiden-runner) — WS/gRPC connection is handled inline and a
   *         connection report is returned as a regular response body.
   * Defaults to true (Electron behaviour) when omitted.
   */
  isElectron?: boolean
}

// ─── Result types ─────────────────────────────────────────────────────────────

/**
 * Caller must handle this protocol — it requires Electron-side registries (WS/gRPC/GQL)
 * or CLI stubs. Contains all resolved (variable-replaced) values so the caller can proceed.
 */
export interface SecureHandoffResult {
  kind: 'handoff'
  protocol: 'ws' | 'wss' | 'grpc' | 'grpcs' | 'graphql-subscription'
  resolvedUrl: string
  resolvedHeaders: Record<string, string>
  resolvedBody?: string
  /** Original request state (for gRPC metadata, operationType, etc.) */
  requestState: RestApiRequestState
}

/** Completed HTTP(S) response */
export interface SecureHttpResult {
  kind: 'http'
  ok: boolean
  status: number
  statusText: string
  headers: [string, string][]
  body: Buffer | null
  /** Why the request failed, when there is no real HTTP status to say so (MCP). */
  error?: string
  /**
   * Set when `ok`/`status` describe something other than a completed call. gRPC sets it to
   * `connection check only`: the channel reached the server, no method was invoked.
   */
  connectionCheckOnly?: string
  /** How a gRPC call ended. `status` is then its code, where 0 is success. */
  grpcStatus?: GrpcStatus
  protocol: string
  operationType?: string
  requestMeta: {
    method: string
    url: string
    headers: { key: string; value: string }[]
    httpVersion: string
    proxy?: any
    /** Name of the client certificate profile used for this request, if any. */
    clientCertificate?: string
    tlsInfo?: any
    body?: string | null
    bodyContentType?: string | null
  }
}

export type SecureRequestResult = SecureHandoffResult | SecureHttpResult

// ─── Internal utilities ───────────────────────────────────────────────────────

export function hasHttpHeader(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase()
  return Object.keys(headers).some(k => k.toLowerCase() === lower)
}

export function deleteHttpHeader(headers: Record<string, string>, name: string): void {
  const lower = name.toLowerCase()
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) delete headers[k]
  }
}

/** Headers the HTTP client adds itself when they are absent, so removing one means sending it empty. */
const CLIENT_FILLED_HEADERS = new Set(['user-agent', 'accept', 'accept-language', 'accept-encoding', 'sec-fetch-mode'])

export function addDefaultHttpHeaders(headers: Record<string, string>, url: string): void {
  const host = new URL(url).host
  if (!hasHttpHeader(headers, 'User-Agent'))       headers['User-Agent'] = 'Voiden/1.0 (Electron)'
  if (!hasHttpHeader(headers, 'Accept'))           headers['Accept'] = '*/*'
  if (!hasHttpHeader(headers, 'Accept-Encoding')) headers['Accept-Encoding'] = 'gzip, deflate, br'
  if (!hasHttpHeader(headers, 'Host'))             headers['Host'] = host
  if (!hasHttpHeader(headers, 'Connection'))       headers['Connection'] = 'close'
  if (!hasHttpHeader(headers, 'Accept-Language')) headers['Accept-Language'] = 'en-US,en;q=0.9'
  if (!hasHttpHeader(headers, 'Sec-Fetch-Mode'))  headers['Sec-Fetch-Mode'] = 'cors'
  if (!hasHttpHeader(headers, 'Sec-Fetch-Site'))  headers['Sec-Fetch-Site'] = 'cross-site'
  if (!hasHttpHeader(headers, 'Sec-Fetch-Dest'))  headers['Sec-Fetch-Dest'] = 'empty'
}

export function getFileMimeType(filePath: string): string {
  // mime-types covers the full mime-db registry (hundreds of extensions),
  // so new file types are handled automatically without another release.
  return mimeTypes.lookup(filePath) || 'application/octet-stream'
}

function validateResolvedOutgoing(
  url: string,
  headers: Record<string, string>,
  body?: string,
  extra: string[] = [],
): void {
  const parts: string[] = [url]
  if (body) parts.push(body)
  parts.push(...Object.keys(headers), ...Object.values(headers), ...extra)
  assertNoUnresolvedTemplates(parts)
}

type RequestField = {
  key: string
  value: string
  enabled?: boolean
  omitIfUnresolved?: boolean
}

async function resolveRequestField(
  field: RequestField,
  replaceVar: (text: string) => Promise<string>,
): Promise<{ key: string; value: string } | null> {
  if (field.enabled === false) return null

  const key = await replaceVar(String(field.key ?? ''))
  const value = await replaceVar(String(field.value ?? ''))
  const validation = validateResolvedStrings([key, value])

  if (!validation.ok) {
    if (field.omitIfUnresolved === true) return null
    throw new UnresolvedVariablesError(validation.message, validation.unresolved)
  }

  return { key, value }
}

/** A jar that cannot be read or saved must not fail the request itself. */
function tolerant(jar: CookieJarAdapter): CookieJarAdapter {
  const warn = (error: any) => console.warn(`Cookie jar unavailable: ${error?.message ?? error}`)
  return {
    getCookies: async (url, context) => {
      try { return await jar.getCookies(url, context) } catch (error) { warn(error); return [] }
    },
    setCookies: async (url, headers) => {
      try { await jar.setCookies(url, headers) } catch (error) { warn(error) }
    },
  }
}

function createRequestAbortControl(
  externalSignal?: AbortSignal,
  timeoutMs?: number,
): { signal?: AbortSignal; cleanup: () => void } {
  const hasTimeout = typeof timeoutMs === 'number' && timeoutMs > 0
  if (!externalSignal && !hasTimeout) {
    return { signal: undefined, cleanup: () => {} }
  }
  if (externalSignal && !hasTimeout) {
    return { signal: externalSignal, cleanup: () => {} }
  }

  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined

  const onExternalAbort = () => {
    controller.abort((externalSignal as any)?.reason ?? new Error('Request aborted'))
  }

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort()
      return { signal: controller.signal, cleanup: () => {} }
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }

  if (hasTimeout) {
    timer = setTimeout(() => {
      const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms`)
      timeoutErr.name = 'TimeoutError'
      controller.abort(timeoutErr)
    }, timeoutMs)
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer !== undefined) clearTimeout(timer)
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
    },
  }
}

// ─── Main executor ────────────────────────────────────────────────────────────

export async function executeSecureRequest(
  requestState: RestApiRequestState,
  adapter: SecureRequestAdapter,
): Promise<SecureRequestResult> {
  const rv = (text: string) => adapter.replaceVar(text)

  // ── 1. Replace variables in URL ───────────────────────────────────────────
  let url = await rv(requestState.url)

  // ── 2. Replace variables in headers ──────────────────────────────────────
  const headers: Record<string, string> = {}
  for (const h of requestState.headers ?? []) {
    const resolved = await resolveRequestField(h, rv)
    if (resolved?.key) headers[resolved.key] = resolved.value
  }

  // Cookies remain separate rows until this point so an optional unresolved
  // cookie can be omitted without affecting the other Cookie header values.
  const cookieParts: string[] = []
  for (const cookie of requestState.cookies ?? []) {
    const resolved = await resolveRequestField(cookie, rv)
    if (resolved?.key) cookieParts.push(`${resolved.key}=${resolved.value}`)
  }
  if (cookieParts.length > 0) {
    const existingCookieHeader = Object.keys(headers).find(key => key.toLowerCase() === 'cookie')
    if (existingCookieHeader) {
      headers[existingCookieHeader] = [headers[existingCookieHeader], ...cookieParts].filter(Boolean).join('; ')
    } else {
      headers.Cookie = cookieParts.join('; ')
    }
  }

  // ── 3. Replace variables in query params → append to URL ─────────────────
  const queryParts: string[] = []
  for (const p of requestState.queryParams ?? []) {
    const resolved = await resolveRequestField(p, rv)
    if (resolved?.key) queryParts.push(`${encodeURIComponent(resolved.key)}=${encodeURIComponent(resolved.value)}`)
  }
  if (queryParts.length > 0) {
    url += url.includes('?') ? `&${queryParts.join('&')}` : `?${queryParts.join('&')}`
  }

  // ── 4. Replace variables in path params ──────────────────────────────────
  // Validated like query params, so an undefined {{var}} stops the request
  // instead of being sent URL-encoded as %7B%7Bvar%7D%7D.
  for (const p of requestState.pathParams ?? []) {
    const resolved = await resolveRequestField(p, rv)
    if (resolved) url = url.replace(`{${p.key}}`, encodeURIComponent(resolved.value))
  }

  // ── 5. Replace variables in body text ────────────────────────────────────
  const body = requestState.body ? await rv(requestState.body) : undefined

  // ── 6. Ensure URL has a protocol prefix ──────────────────────────────────
  if (!url.match(/^(https?|wss?|grpcs?):\/\//i)) url = `http://${url}`

  validateResolvedOutgoing(url, headers, body)

  // ── 7. Protocol detection — hand off WS / gRPC / GQL-sub to caller ───────
  const proto = new URL(url).protocol

  if (proto === 'ws:' || proto === 'wss:') {
    const wsProtocol = proto === 'wss:' ? 'wss' : 'ws'
    if (adapter.isElectron !== false) {
      return { kind: 'handoff', protocol: wsProtocol, resolvedUrl: url, resolvedHeaders: headers, resolvedBody: body, requestState }
    }
    // CLI: connect and return a connection report as a regular response body
    const headersList = Object.entries(headers).map(([key, value]) => ({ key, value, enabled: true }))
    const result = await executeWebSocket({ protocol: wsProtocol, url, headers: headersList })
    const report = {
      connected: result.connected ?? false,
      protocol: result.protocol,
      url,
      durationMs: result.durationMs,
      ...(result.error ? { error: result.error } : {}),
    }
    const reportBuf = Buffer.from(JSON.stringify(report, null, 2))
    const metaHeaders = headersList.map(h => ({ key: h.key, value: h.value }))
    return {
      kind: 'http',
      ok: result.connected ?? false,
      status: result.connected ? 101 : 0,
      statusText: result.connected ? 'Switching Protocols' : (result.error ?? 'Connection Failed'),
      headers: [['content-type', 'application/json']] as [string, string][],
      body: reportBuf,
      protocol: wsProtocol,
      requestMeta: { method: wsProtocol.toUpperCase(), url, headers: metaHeaders, httpVersion: 'WS' },
    }
  }

  if (proto === 'grpc:' || proto === 'grpcs:') {
    const grpcProtocol = proto === 'grpcs:' ? 'grpcs' : 'grpc'
    if (adapter.isElectron !== false) {
      return { kind: 'handoff', protocol: grpcProtocol, resolvedUrl: url, resolvedHeaders: headers, resolvedBody: body, requestState }
    }
    const grpc = requestState.grpc ?? {}

    // CLI: call the method when the request says which one. `payload` is set by a sockets plugin
    // that passes the message on in `body`; an older one leaves it out, and calling the method with
    // an empty message instead would be worse than only checking the connection.
    if (grpc['protoFilePath'] && grpc['service'] && grpc['method'] && grpc['payload'] !== undefined) {
      const clientCertificate = await adapter.resolveClientCertificate?.(url, requestState.metadata?.client_certificate)
      const protoFilePath = String(grpc['protoFilePath'])
      const result = await callGrpc({
        ...adapter.getGrpcTransport?.(url, tlsOverride(requestState)),
        protocol: grpcProtocol,
        url,
        protoFilePath: await adapter.resolveFilePath?.(protoFilePath) ?? protoFilePath,
        package: grpc['package'],
        service: grpc['service'],
        method: grpc['method'],
        body,
        metadata: headers,
        clientCertificate: clientCertificate?.connect,
        signal: adapter.signal,
      })
      const { grpcStatus } = result
      return {
        kind: 'http',
        ok: !result.error && grpcStatus?.code === 0,
        status: grpcStatus?.code ?? 0,
        statusText: grpcStatus?.name ?? result.error ?? 'Connection Failed',
        headers: [['content-type', 'application/json'], ...result.headers.filter(([key]) => key !== 'content-type')],
        body: result.body === undefined ? null : Buffer.from(JSON.stringify(result.body, null, 2)),
        ...(result.error ? { error: result.error } : {}),
        ...(grpcStatus ? { grpcStatus } : {}),
        protocol: grpcProtocol,
        requestMeta: {
          method: result.path,
          url,
          headers: Object.entries(headers).map(([key, value]) => ({ key, value })),
          httpVersion: 'gRPC',
          ...(clientCertificate ? { clientCertificate: clientCertificate.profile } : {}),
          body,
        },
      }
    }

    // CLI: connect and return a connection report as a regular response body
    const result = await executeGrpc({
      protocol: grpcProtocol,
      url,
      metadata: headers,
      body,
      protoFilePath: grpc['protoFilePath'],
      service: grpc['service'],
      method: grpc['method'],
      package: grpc['package'],
      callType: grpc['callType'],
    })
    const report = {
      connected: result.connected ?? false,
      protocol: result.protocol,
      url,
      durationMs: result.durationMs,
      ...(result.connectionCheckOnly ? { connectionCheckOnly: result.connectionCheckOnly } : {}),
      ...(grpc['service'] ? { service: grpc['service'] } : {}),
      ...(grpc['method'] ? { method: grpc['method'] } : {}),
      ...(result.error ? { error: result.error } : {}),
    }
    const reportBuf = Buffer.from(JSON.stringify(report, null, 2))
    const metaHeaders = Object.entries(headers).map(([key, value]) => ({ key, value }))
    return {
      kind: 'http',
      ok: result.connected ?? false,
      status: result.connected ? 200 : 0,
      // The status describes the channel, not the method: say so, since a bare
      // "Connected" reads as a passing call in a CI report (#727).
      statusText: result.connected
        ? `Connected (${result.connectionCheckOnly ?? 'connection check only'})`
        : (result.error ?? 'Connection Failed'),
      headers: [['content-type', 'application/json']] as [string, string][],
      body: reportBuf,
      protocol: grpcProtocol,
      requestMeta: { method: 'GRPC', url, headers: metaHeaders, httpVersion: 'gRPC' },
      connectionCheckOnly: result.connectionCheckOnly,
    }
  }

  if (requestState.protocolType === 'graphql' && requestState.operationType === 'subscription') {
    return {
      kind: 'handoff',
      protocol: 'graphql-subscription',
      resolvedUrl: url, resolvedHeaders: headers, resolvedBody: body, requestState,
    }
  }

  // MCP (Streamable HTTP) — not reducible to a single fetch() like GraphQL is,
  // since a spec-compliant server requires an initialize handshake before any
  // operation. Unlike WS/gRPC above, there's no persistent connection to keep
  // alive across IPC calls (connect → one call → close), so this returns a
  // plain kind:'http' result directly instead of a kind:'handoff' — no
  // Electron-side registry needed, identical behaviour for app and CLI.
  if (requestState.protocolType === 'mcp') {
    const mcp = (requestState as any).mcp ?? {}
    // toolName/resourceUri/promptName are plain strings; toolArgs/promptArgs
    // are JSON objects the user authored in the operation block's code
    // editor — either can contain {{...}} placeholders (env, runtime,
    // faker, tool-param binds) same as any other request field. rv() only
    // operates on strings, so object args need a recursive walk rather than
    // the single call url/headers get above.
    const resolveDeep = async (value: any): Promise<any> => {
      if (typeof value === 'string') return rv(value)
      if (Array.isArray(value)) return Promise.all(value.map(resolveDeep))
      if (value && typeof value === 'object') {
        const entries = await Promise.all(
          Object.entries(value).map(async ([k, v]) => [k, await resolveDeep(v)] as const),
        )
        return Object.fromEntries(entries)
      }
      return value
    }

    const result = await executeMcpOperation({
      url,
      headers,
      operation: mcp.operation,
      toolName: await resolveDeep(mcp.toolName),
      toolArgs: await resolveDeep(mcp.toolArgs),
      resourceUri: await resolveDeep(mcp.resourceUri),
      promptName: await resolveDeep(mcp.promptName),
      promptArgs: await resolveDeep(mcp.promptArgs),
      onApproval: mcp.onApproval,
    })

    const responseBody = {
      operation: mcp.operation,
      ...(result.success
        ? result.result
        : { error: result.error, authRequired: result.authRequired, authorizeUrl: result.authorizeUrl }),
      ...(result.approvals ? { approvals: result.approvals } : {}),
    }
    const metaHeaders = Object.entries(headers).map(([key, value]) => ({ key, value }))

    return {
      kind: 'http',
      ok: result.success,
      // Never 0 on failure: the pipeline reads 0 as a network error and drops
      // the body, which holds the server's message.
      status: result.success ? 200 : result.authRequired ? 401 : 502,
      // Short, generic text only — this feeds the response panel's top-bar
      // status chrome, which expects an HTTP-style label ("OK", "Not Found"),
      // not the full (often multi-line, JSON-bearing) MCP error message. The
      // full error is already carried in the JSON body (responseBody.error
      // above), which the mcp-response block renders in full.
      statusText: result.success ? 'OK' : result.authRequired ? 'Unauthorized' : 'MCP request failed',
      error: result.success ? undefined : result.error,
      headers: [['content-type', 'application/json']],
      body: Buffer.from(JSON.stringify(responseBody, null, 2)),
      protocol: 'mcp',
      requestMeta: { method: 'MCP', url, headers: metaHeaders, httpVersion: 'MCP/Streamable-HTTP' },
    }
  }

  // ── 8. Build fetch options ────────────────────────────────────────────────
  const followRedirects = adapter.followRedirects ?? true
  // fetch only normalizes the case of GET/POST/PUT/DELETE/HEAD/OPTIONS, so a
  // method typed as "patch" would go out as-is and most servers reject it.
  const method = (requestState.method || 'GET').trim().toUpperCase()
  const fetchOptions: any = {
    method,
    headers,
    redirect: followRedirects ? 'follow' : 'manual',
  }

  // ── 9. Build request body ─────────────────────────────────────────────────
  const resolvedBodyParamSummaries: Array<{ key: string; value: string; type?: string }> = []
  if (requestState.binary) {
    if (Array.isArray(requestState.binary)) {
      // Multiple binary files → send as multipart/form-data, one entry per file
      if (!adapter.readFile) throw new Error('Multi-file binary upload requires adapter.readFile')
      const formData = new FormData()
      for (const filePath of requestState.binary as string[]) {
        const fileBuffer = await adapter.readFile(filePath)
        const fileName = filePath.split('/').pop() ?? 'file'
        const blob = new Blob([fileBuffer], { type: getFileMimeType(filePath) })
        formData.append(fileName, blob, fileName)
      }
      fetchOptions.body = formData
      deleteHttpHeader(headers, 'Content-Type')
    } else if (typeof requestState.binary === 'string') {
      const resolvedBinaryPath = await rv(requestState.binary)
      validateResolvedOutgoing(url, headers, body, [resolvedBinaryPath])
      if (!adapter.readFile) throw new Error(`Binary file upload requires adapter.readFile (path: ${resolvedBinaryPath})`)
      const fileBuffer = await adapter.readFile(resolvedBinaryPath)
      fetchOptions.body = fileBuffer
      if (!hasHttpHeader(headers, 'Content-Type')) headers['Content-Type'] = getFileMimeType(resolvedBinaryPath)
    } else {
      const bin = requestState.binary as any
      if (typeof bin.arrayBuffer === 'function') fetchOptions.body = Buffer.from(await bin.arrayBuffer())
      else if (bin && 'buffer' in bin) fetchOptions.body = Buffer.from(bin.buffer)
      else fetchOptions.body = bin
    }
  } else if (requestState.bodyParams?.length) {
    const bodyParams = requestState.bodyParams as any[]

    if (requestState.contentType === 'multipart/form-data') {
      const formData = new FormData()
      for (const p of bodyParams) {
        const resolved = await resolveRequestField(p, rv)
        if (!resolved) continue
        if (p.type === 'file' && resolved.value) {
          if (!adapter.readFile) throw new Error('Multipart file upload requires adapter.readFile')
          const filePath = resolved.value
          const fileBuffer = await adapter.readFile(filePath)
          const fileName = filePath.split('/').pop() ?? 'file'
          const blob = new Blob([fileBuffer], { type: getFileMimeType(filePath) })
          formData.append(resolved.key, blob, fileName)
          resolvedBodyParamSummaries.push({ key: resolved.key, value: filePath, type: 'file' })
        } else if (p.type === 'text') {
          formData.append(resolved.key, resolved.value)
          resolvedBodyParamSummaries.push({ key: resolved.key, value: resolved.value, type: 'text' })
        }
      }
      fetchOptions.body = formData
      deleteHttpHeader(headers, 'Content-Type') // Let FormData set Content-Type with boundary
    } else if (requestState.contentType === 'application/x-www-form-urlencoded') {
      const params = new URLSearchParams()
      for (const p of bodyParams) {
        if (p.type !== 'text') continue
        const resolved = await resolveRequestField(p, rv)
        if (!resolved) continue
        params.append(resolved.key, resolved.value)
        resolvedBodyParamSummaries.push({ key: resolved.key, value: resolved.value, type: 'text' })
      }
      fetchOptions.body = params.toString()
      if (!hasHttpHeader(headers, 'Content-Type')) headers['Content-Type'] = 'application/x-www-form-urlencoded'
    }

    validateResolvedOutgoing(
      url,
      headers,
      body,
      resolvedBodyParamSummaries.flatMap(param => [param.key, param.value]),
    )
  } else if (method !== 'GET' && body) {
    fetchOptions.body = body
    if (requestState.contentType && !hasHttpHeader(headers, 'Content-Type')) {
      headers['Content-Type'] = requestState.contentType
    }
  }

  // ── 10. Apply dispatcher (proxy / TLS agent) ──────────────────────────────
  // Advanced auth: the config's {{variables}} are resolved here, as for every other field.
  const advancedAuth = await prepareAuth(requestState.auth, rv)
  const singleConnection = advancedAuth?.type === 'ntlm'

  let proxyInfo: any
  let clientCertificateProfile: string | undefined
  let getTlsInfo: (() => any) | undefined
  let closeAdapterDispatcher: (() => Promise<void>) | undefined
  const effectiveTimeoutMs =
    typeof adapter.timeoutMs === 'number'
      ? adapter.timeoutMs
      : typeof requestState.metadata?.timeout === 'number'
        ? requestState.metadata.timeout
        : undefined
  if (adapter.getDispatcher) {
    const clientCertificate = adapter.resolveClientCertificate
      ? await adapter.resolveClientCertificate(url, requestState.metadata?.client_certificate)
      : null
    clientCertificateProfile = clientCertificate?.profile
    // Only include defined override flags so callers and existing tests keep the
    // exact `{ disableTlsVerification }` / `undefined` shape when no timeout/singleConnection is set.
    const rawOptions: { disableTlsVerification?: boolean; singleConnection?: boolean; timeoutMs?: number } = {
      ...(tlsOverride(requestState) ?? {}),
      ...(singleConnection ? { singleConnection: true } : {}),
      ...(effectiveTimeoutMs !== undefined ? { timeoutMs: effectiveTimeoutMs } : {}),
    }
    const dispatcherOptions = Object.keys(rawOptions).length > 0 ? rawOptions : undefined
    const { dispatcher, proxyInfo: pi, getTlsInfo: gt, close } = adapter.getDispatcher(url, clientCertificate?.connect, dispatcherOptions)
    if (dispatcher) fetchOptions.dispatcher = dispatcher
    proxyInfo = pi
    getTlsInfo = gt
    closeAdapterDispatcher = close
  }
  // No dispatcher from the caller (the headless runner): NTLM still needs its one connection.
  const ownDispatcher = singleConnection && !fetchOptions.dispatcher ? createSingleConnectionDispatcher() : undefined
  if (ownDispatcher) fetchOptions.dispatcher = ownDispatcher.dispatcher
  const abortControl = createRequestAbortControl(adapter.signal, effectiveTimeoutMs)
  if (abortControl.signal) fetchOptions.signal = abortControl.signal

  // ── 11. Add default HTTP headers ──────────────────────────────────────────
  addDefaultHttpHeaders(headers, url)
  fetchOptions.headers = headers

  // ── 11a. Cookie jar ────────────────────────────────────────────────────────
  // Before signing: AWS Signature covers the headers, Cookie included.
  const cookieJar = requestState.metadata?.cookie_jar === false || !adapter.cookieJar
    ? undefined
    : tolerant(adapter.cookieJar)
  let cookieFetch: ReturnType<typeof createCookieFetch> | undefined
  if (cookieJar) {
    const cookieKey = Object.keys(headers).find(key => key.toLowerCase() === 'cookie')
    const manualCookie = cookieKey ? headers[cookieKey] : undefined
    const merged = mergeCookieHeader(manualCookie, await cookieJar.getCookies(url))
    deleteHttpHeader(headers, 'Cookie')
    if (merged) headers.Cookie = merged
    cookieFetch = createCookieFetch({ jar: cookieJar, followRedirects, manualCookie })
  }

  // ── 11a-2. Headers a script removed ────────────────────────────────────────
  // A script's headers.remove(name) takes the header out of the request's own list. The ones
  // added above (defaults, Content-Type from the body) are not in that list, so the script
  // records the names and they are dropped here. A header the request itself still has (for
  // instance one the script added again after removing it) is kept. Cookie-jar cookies are not
  // covered: they are controlled with `cookie_jar: false`.
  const suppressed = requestState.metadata?.suppressedHeaders
  if (Array.isArray(suppressed) && suppressed.length > 0) {
    const own = new Set(
      (requestState.headers ?? [])
        .filter(h => h.enabled !== false)
        .map(h => String(h.key ?? '').trim().toLowerCase()),
    )
    for (const name of suppressed) {
      const lower = String(name).trim().toLowerCase()
      if (!lower || lower === 'cookie' || own.has(lower)) continue
      deleteHttpHeader(headers, lower)
      // The HTTP client fills these in when they are missing, so say "none" explicitly: an empty
      // value, and a string body sent as bytes so no Content-Type is guessed.
      if (CLIENT_FILLED_HEADERS.has(lower)) headers[lower] = ''
      if (lower === 'content-type' && typeof fetchOptions.body === 'string') fetchOptions.body = Buffer.from(fetchOptions.body)
    }
  }

  // ── 11b. Advanced auth ─────────────────────────────────────────────────────
  // AWS Signature and Hawk sign the finished request, so they run now that the URL, headers and
  // body are final. Digest and NTLM answer a challenge from the server and wrap the send below.
  // The default headers ask the server to close the connection after each response. NTLM
  // authenticates the connection, so for NTLM it has to stay open.
  if (advancedAuth?.type === 'ntlm') setHeader(headers, 'Connection', 'keep-alive')
  if (advancedAuth) {
    // A body that can't be hashed up front (multipart, streams) is signed as UNSIGNED-PAYLOAD.
    const sentBody = fetchOptions.body
    const signableBody = sentBody === undefined || typeof sentBody === 'string' || sentBody instanceof Uint8Array
      ? sentBody
      : null
    signRequest(advancedAuth, { method, url, headers, body: signableBody, contentType: requestState.contentType })
  }

  // ── 12. Execute HTTP request ──────────────────────────────────────────────
  const challengeContext = { url, init: fetchOptions, headers, config: advancedAuth?.config ?? {}, fetch: cookieFetch }
  let response: Response
  let buffer: ArrayBuffer | null
  try {
    response = advancedAuth?.type === 'digest-auth'
      ? await fetchWithDigest(challengeContext)
      : advancedAuth?.type === 'ntlm'
        ? await fetchWithNtlm(challengeContext)
        : cookieFetch
          ? await cookieFetch(url, fetchOptions)
          : await fetch(url, fetchOptions as RequestInit)
    buffer = response.body ? await response.arrayBuffer() : null
  } finally {
    abortControl.cleanup()
    await ownDispatcher?.close().catch(() => {})
    await closeAdapterDispatcher?.().catch(() => {})
  }

  // ── 13. Build request metadata for display ────────────────────────────────
  const requestMetaHeaders = Object.entries(headers).map(([k, v]) => ({ key: k, value: v as string }))
  const isHttps = new URL(url).protocol === 'https:'
  // Real details when the adapter captured them (the app does); otherwise only
  // that the URL was HTTPS, never made-up protocol or cipher values.
  const captured = isHttps ? getTlsInfo?.() : undefined
  const tlsInfo = isHttps
    ? captured
      ? {
          ...captured,
          ...(captured.clientCertificate && clientCertificateProfile
            ? { clientCertificate: { ...captured.clientCertificate, name: clientCertificateProfile } }
            : {}),
        }
      : { isSecure: true }
    : undefined
  const responseProtocol = requestState.protocolType === 'graphql' ? 'graphql' : 'rest'

  let requestBodySent: string | null = null
  let requestBodyContentType: string | null = null

  if (body && typeof body === 'string') {
    requestBodySent = body
    requestBodyContentType = requestState.contentType ?? headers['Content-Type'] ?? null
  } else if (requestState.bodyParams?.length) {
    if (requestState.contentType === 'multipart/form-data') {
      requestBodySent = resolvedBodyParamSummaries
        .map(p => p.type === 'file'
          ? `${p.key}: [file] ${String(p.value).split('/').pop()}`
          : `${p.key}: ${p.value}`)
        .join('\n')
      requestBodyContentType = 'multipart/form-data'
    } else if (requestState.contentType === 'application/x-www-form-urlencoded') {
      requestBodySent = resolvedBodyParamSummaries
        .filter(p => p.type === 'text')
        .map(p => `${p.key}=${p.value}`)
        .join('&')
      requestBodyContentType = 'application/x-www-form-urlencoded'
    }
  }

  return {
    kind: 'http',
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    headers: [...response.headers.entries()] as [string, string][],
    body: buffer ? Buffer.from(buffer) : null,
    protocol: responseProtocol,
    operationType: requestState.operationType,
    requestMeta: {
      method: fetchOptions.method,
      url,
      headers: requestMetaHeaders,
      httpVersion: (response as any).httpVersion ?? 'HTTP/1.1',
      proxy: proxyInfo,
      clientCertificate: clientCertificateProfile,
      tlsInfo,
      body: requestBodySent,
      bodyContentType: requestBodyContentType,
    },
  }
}
