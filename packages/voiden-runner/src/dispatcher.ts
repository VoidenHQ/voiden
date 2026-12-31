import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import net from 'node:net'
import tls from 'node:tls'
import type { ClientCertificateConnectOptions, GrpcTransport } from '@voiden/executors'

/**
 * Network, proxy, and TLS configuration for `@voiden/runner` HTTP execution.
 *
 * Precedence follows standard CLI conventions:
 * explicit CLI flags (`insecure`, `proxy`, `noProxy`) override environment variables
 * (`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`, `NODE_TLS_REJECT_UNAUTHORIZED`,
 * `NODE_EXTRA_CA_CERTS`).
 *
 * @example
 * const network: CliNetworkOptions = {
 *   insecure: false,
 *   proxy: 'http://127.0.0.1:8080',
 *   noProxy: 'localhost,*.internal',
 * }
 */
export interface CliNetworkOptions {
  /** Disable TLS certificate validation (`--insecure`). */
  insecure?: boolean
  /** Explicit HTTP/HTTPS proxy URL (`--proxy`). Empty string disables proxy lookup from env. */
  proxy?: string
  /** Comma-separated host/domain patterns that bypass the proxy (`--no-proxy`). */
  noProxy?: string
  /** Path to extra PEM CA certificates (defaults to `NODE_EXTRA_CA_CERTS`). */
  extraCaCertsPath?: string
  /** Default HTTP timeout in milliseconds (`0` = no limit). */
  timeoutMs?: number
}

/** Resolved proxy target ready for Undici Agent / HTTP CONNECT tunneling. */
export interface ResolvedCliProxy {
  origin: string
  host: string
  port: number
  isHttps: boolean
  authHeader?: string
  proxyInfo: { name: string; host: string; port: number }
}

const UNDICI_GLOBAL_DISPATCHER_SYMBOL = Symbol.for('undici.globalDispatcher.1')
const DEFAULT_CLI_TIMEOUT_MS = 300_000

const extraCaCache = new Map<string, Buffer | null>()

/**
 * Ensure Node's built-in Undici `Agent` constructor is initialized so dispatchers
 * can be instantiated without an external `undici` npm dependency.
 *
 * Skips synthetic `fetch()` probing when `globalThis.fetch` has been mocked in tests.
 *
 * @example
 * await ensureUndiciAgent()
 */
export async function ensureUndiciAgent(): Promise<void> {
  if ((globalThis as any)[UNDICI_GLOBAL_DISPATCHER_SYMBOL]?.constructor) return
  if (typeof globalThis.fetch !== 'function') return
  // Avoid invoking Vitest/Jest mock spies when fetch is stubbed in unit tests.
  if (typeof (globalThis.fetch as any)?.mock === 'object') return

  try {
    await globalThis.fetch('data:text/plain,')
  } catch {
    // Initializing globalDispatcher does not require the fetch call itself to succeed.
  }
}

function getUndiciAgentClass(): (new (options?: Record<string, any>) => any) | undefined {
  const dispatcher = (globalThis as any)[UNDICI_GLOBAL_DISPATCHER_SYMBOL]
  return typeof dispatcher?.constructor === 'function' ? dispatcher.constructor : undefined
}

/**
 * Determine whether TLS certificate verification should be disabled based on CLI flags
 * and environment variables (`CLI --insecure` > `NODE_TLS_REJECT_UNAUTHORIZED=0`).
 *
 * @param network Optional CLI network overrides.
 * @param env Merged CLI environment map.
 * @returns `true` if certificate verification should be skipped.
 * @example
 * resolveCliTlsDisabled({ insecure: true }, {}) // => true
 */
export function resolveCliTlsDisabled(
  network?: CliNetworkOptions,
  env: Record<string, string> = {},
): boolean {
  if (typeof network?.insecure === 'boolean') {
    return network.insecure
  }
  const rejectUnauthorizedEnv = env.NODE_TLS_REJECT_UNAUTHORIZED ?? process.env.NODE_TLS_REJECT_UNAUTHORIZED
  return rejectUnauthorizedEnv === '0'
}

/**
 * Read extra CA certificates referenced by `extraCaCertsPath` or `NODE_EXTRA_CA_CERTS`
 * and combine them with Node's built-in root certificates.
 *
 * @param network Optional CLI network overrides.
 * @param env Merged CLI environment map.
 * @returns Combined CA bundle suitable for Node TLS `ca`, or `undefined` when not configured.
 * @example
 * const ca = resolveCliExtraCa(undefined, { NODE_EXTRA_CA_CERTS: '/path/to/ca.pem' })
 */
export function resolveCliExtraCa(
  network?: CliNetworkOptions,
  env: Record<string, string> = {},
): Array<string | Buffer> | undefined {
  const caPath = (
    network?.extraCaCertsPath ??
    env.NODE_EXTRA_CA_CERTS ??
    process.env.NODE_EXTRA_CA_CERTS ??
    ''
  ).trim()

  if (!caPath) return undefined

  let pem = extraCaCache.get(caPath)
  if (pem === undefined) {
    try {
      pem = readFileSync(caPath)
    } catch {
      pem = null
    }
    extraCaCache.set(caPath, pem)
  }

  if (!pem) return undefined
  return [...tls.rootCertificates, pem]
}

function defaultPortForProtocol(protocol: string): string {
  return protocol === 'http:' || protocol === 'ws:' ? '80' : '443'
}

/**
 * Check whether `hostname` + `port` matches a comma-separated `NO_PROXY` / `--no-proxy` pattern list.
 *
 * @param hostname Target hostname (case-insensitive).
 * @param port Target port string.
 * @param noProxyRaw Comma-separated bypass entries (`*`, `host`, `host:port`, `.domain`, `*.domain`).
 * @returns `true` when the request should bypass the proxy.
 * @example
 * isHostBypassed('api.internal', '443', 'localhost,*.internal') // => true
 */
export function isHostBypassed(hostname: string, port: string, noProxyRaw?: string): boolean {
  if (!noProxyRaw || !noProxyRaw.trim()) return false
  const cleanHost = hostname.toLowerCase().replace(/^\[|\]$/g, '')

  for (const rawPattern of noProxyRaw.split(',')) {
    const pattern = rawPattern.trim().toLowerCase()
    if (!pattern) continue
    if (pattern === '*') return true

    let patternHost = pattern
    let patternPort: string | undefined
    const portMatch = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(pattern)
    if (portMatch) {
      patternHost = portMatch[1]
      patternPort = portMatch[2]
    }
    patternHost = patternHost.replace(/^\[|\]$/g, '')

    if (patternPort !== undefined && patternPort !== port) continue

    if (patternHost.startsWith('*.')) {
      const bare = patternHost.slice(2)
      if (cleanHost === bare || cleanHost.endsWith(`.${bare}`)) return true
    } else if (patternHost.startsWith('.')) {
      const bare = patternHost.slice(1)
      if (cleanHost === bare || cleanHost.endsWith(`.${bare}`)) return true
    } else if (cleanHost === patternHost) {
      return true
    }
  }

  return false
}

function parseProxyUrl(rawProxyUrl: string): ResolvedCliProxy | null {
  const trimmed = rawProxyUrl.trim()
  if (!trimmed) return null

  const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(normalized)
  } catch {
    return null
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null

  const isHttps = parsed.protocol === 'https:'
  const port = parsed.port ? Number(parsed.port) : (isHttps ? 443 : 80)
  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  const origin = `${parsed.protocol}//${parsed.host}`
  const authHeader = parsed.username || parsed.password
    ? `Basic ${Buffer.from(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`).toString('base64')}`
    : undefined

  return {
    origin,
    host,
    port,
    isHttps,
    authHeader,
    proxyInfo: { name: 'cli-proxy', host, port },
  }
}

/**
 * Resolve the effective proxy for `targetUrl`, applying `--proxy` / `--no-proxy` flags
 * over `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, and `NO_PROXY` environment variables.
 *
 * @param targetUrl Target request URL.
 * @param network Optional CLI network overrides.
 * @param env Merged CLI environment map.
 * @returns Resolved proxy config or `null` when direct connection should be used.
 * @example
 * resolveCliProxyForUrl('https://api.example.com', { proxy: 'http://localhost:8080' }, {})
 */
export function resolveCliProxyForUrl(
  targetUrl: string,
  network?: CliNetworkOptions,
  env: Record<string, string> = {},
): ResolvedCliProxy | null {
  let parsedTarget: URL
  try {
    parsedTarget = new URL(targetUrl)
  } catch {
    return null
  }

  const noProxy = network?.noProxy !== undefined
    ? network.noProxy
    : (env.NO_PROXY ?? env.no_proxy ?? process.env.NO_PROXY ?? process.env.no_proxy)

  const targetPort = parsedTarget.port || defaultPortForProtocol(parsedTarget.protocol)
  if (isHostBypassed(parsedTarget.hostname, targetPort, noProxy)) {
    return null
  }

  let rawProxy: string | undefined
  if (network?.proxy !== undefined) {
    rawProxy = network.proxy
  } else if (parsedTarget.protocol === 'https:' || parsedTarget.protocol === 'wss:') {
    rawProxy =
      env.HTTPS_PROXY || env.https_proxy ||
      env.ALL_PROXY || env.all_proxy ||
      env.HTTP_PROXY || env.http_proxy ||
      process.env.HTTPS_PROXY || process.env.https_proxy ||
      process.env.ALL_PROXY || process.env.all_proxy ||
      process.env.HTTP_PROXY || process.env.http_proxy
  } else {
    rawProxy =
      env.HTTP_PROXY || env.http_proxy ||
      env.ALL_PROXY || env.all_proxy ||
      process.env.HTTP_PROXY || process.env.http_proxy ||
      process.env.ALL_PROXY || process.env.all_proxy
  }

  if (!rawProxy || !rawProxy.trim()) return null
  return parseProxyUrl(rawProxy)
}

/**
 * Proxy, CA certificates, TLS verification and timeout for a gRPC call, from the same flags and
 * environment variables as HTTP requests: `grpcs://` follows the HTTPS settings, `grpc://` the HTTP ones.
 *
 * @throws when the proxy itself is `https://`, which gRPC cannot tunnel through.
 * @example
 * resolveCliGrpcTransport('grpcs://api.example.com', { proxy: 'http://localhost:8080' }, {})
 */
export function resolveCliGrpcTransport(
  targetUrl: string,
  network?: CliNetworkOptions,
  env: Record<string, string> = {},
  options?: { disableTlsVerification?: boolean },
): GrpcTransport {
  const proxy = resolveCliProxyForUrl(targetUrl.replace(/^grpc(s?):/i, 'http$1:'), network, env)
  if (proxy?.isHttps) {
    throw new Error(`gRPC requests need an http:// proxy, but ${proxy.origin} is https://`)
  }
  const ca = resolveCliExtraCa(network, env)
  const credentials = proxy?.authHeader && Buffer.from(proxy.authHeader.slice('Basic '.length), 'base64').toString()

  return {
    ...(ca ? { ca } : {}),
    disableTlsVerification: options?.disableTlsVerification ?? resolveCliTlsDisabled(network, env),
    ...(proxy ? { proxy: { address: `${proxy.host.includes(':') ? `[${proxy.host}]` : proxy.host}:${proxy.port}`, ...(credentials ? { credentials } : {}) } } : {}),
    timeoutMs: network?.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS,
  }
}

function mergeCaCertificates(
  extraCa: Array<string | Buffer> | undefined,
  certCa: Buffer | undefined,
): Array<string | Buffer> | Buffer | undefined {
  if (certCa && extraCa) return [...extraCa, certCa]
  return certCa ?? extraCa
}

function withProxyAuthorization(headers: any, authHeader?: string): any {
  if (!authHeader) return headers
  if (Array.isArray(headers)) {
    const hasProxyAuth = headers.some(
      (entry, index) => index % 2 === 0 && String(entry).toLowerCase() === 'proxy-authorization',
    )
    return hasProxyAuth ? headers : [...headers, 'proxy-authorization', authHeader]
  }
  const copy: Record<string, any> = { ...(headers ?? {}) }
  const hasExisting = Object.keys(copy).some(k => k.toLowerCase() === 'proxy-authorization')
  if (!hasExisting) copy['proxy-authorization'] = authHeader
  return copy
}

function connectThroughProxy(
  proxy: ResolvedCliProxy,
  proxyTlsOptions: Record<string, any> | undefined,
  targetTlsOptions: Record<string, any>,
) {
  return (opts: any, callback: (err: Error | null, socket: any) => void) => {
    const rawHost = String(opts.hostname || '').replace(/^\[|\]$/g, '')
    const port = opts.port || defaultPortForProtocol(String(opts.protocol || 'https:'))
    const authorityHost = rawHost.includes(':') ? `[${rawHost}]` : rawHost
    const authority = `${authorityHost}:${port}`

    const socket = proxy.isHttps
      ? tls.connect({
          host: proxy.host,
          port: proxy.port,
          servername: isIP(proxy.host) ? undefined : proxy.host,
          ...(proxyTlsOptions ?? {}),
        })
      : net.connect(proxy.port, proxy.host)

    let settled = false
    const fail = (err: Error, sockToDestroy?: any) => {
      if (settled) return
      settled = true
      ;(sockToDestroy ?? socket).destroy()
      callback(err, null)
    }

    socket.once('error', err => fail(err))

    const onConnected = () => {
      const lines = [
        `CONNECT ${authority} HTTP/1.1`,
        `Host: ${authority}`,
      ]
      if (proxy.authHeader) lines.push(`Proxy-Authorization: ${proxy.authHeader}`)
      lines.push('', '')
      socket.write(lines.join('\r\n'))
    }

    if (proxy.isHttps) socket.once('secureConnect', onConnected)
    else socket.once('connect', onConnected)

    let headBuffer = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      headBuffer = Buffer.concat([headBuffer, chunk])
      const headerEnd = headBuffer.indexOf('\r\n\r\n')
      if (headerEnd === -1) return

      socket.off('data', onData)
      socket.off('error', fail)

      const headerBlock = headBuffer.subarray(0, headerEnd).toString('latin1')
      const statusLine = headerBlock.split('\r\n')[0] ?? ''
      if (!/^HTTP\/1\.[01]\s+2\d\d\b/.test(statusLine)) {
        return fail(new Error(`Proxy CONNECT failed (${statusLine || 'invalid response'})`))
      }

      const trailing = headBuffer.subarray(headerEnd + 4)
      if (trailing.length > 0) socket.unshift(trailing)

      if (String(opts.protocol) !== 'https:') {
        settled = true
        return callback(null, socket)
      }

      const servername = opts.servername || (isIP(rawHost) ? undefined : rawHost)
      const tlsSocket = tls.connect({
        socket,
        servername,
        ...targetTlsOptions,
      })
      tlsSocket.once('error', err => fail(err, tlsSocket))
      tlsSocket.once('secureConnect', () => {
        tlsSocket.off('error', fail)
        if (!settled) {
          settled = true
          callback(null, tlsSocket)
        }
      })
    }

    socket.on('data', onData)
  }
}

/**
 * Build an Undici-compatible dispatcher and metadata for `@voiden/runner`, applying CLI
 * proxy flags, env vars (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `NODE_TLS_REJECT_UNAUTHORIZED`,
 * `NODE_EXTRA_CA_CERTS`), timeouts, and mTLS client certificates.
 *
 * Call `await ensureUndiciAgent()` before invoking synchronously if no `fetch()` has run yet.
 *
 * @param targetUrl Request URL.
 * @param network CLI network/proxy/TLS options.
 * @param env Merged CLI environment map.
 * @param clientCertificate Optional mTLS cert/key/pfx/ca options from `.voiden/certificates.yaml`.
 * @param options Per-request overrides (`disableTlsVerification`, `singleConnection`, `timeoutMs`).
 * @returns Dispatcher, optional `proxyInfo`, `getTlsInfo`, and `close()` cleanup hook.
 * @example
 * await ensureUndiciAgent()
 * const { dispatcher, close } = createCliDispatcher('https://api.example.com', { insecure: true }, env)
 */
export function createCliDispatcher(
  targetUrl: string,
  network?: CliNetworkOptions,
  env: Record<string, string> = {},
  clientCertificate?: ClientCertificateConnectOptions,
  options?: { disableTlsVerification?: boolean; singleConnection?: boolean; timeoutMs?: number },
): {
  dispatcher?: any
  proxyInfo?: { name: string; host: string; port: number }
  getTlsInfo: () => any
  close?: () => Promise<void>
} {
  const disableTls = typeof options?.disableTlsVerification === 'boolean'
    ? options.disableTlsVerification
    : resolveCliTlsDisabled(network, env)

  const extraCa = resolveCliExtraCa(network, env)
  const mergedCa = mergeCaCertificates(extraCa, clientCertificate?.ca)

  const targetTls: Record<string, any> = {
    ...(clientCertificate ?? {}),
    ...(mergedCa !== undefined ? { ca: mergedCa } : {}),
    ...(disableTls ? { rejectUnauthorized: false } : {}),
  }

  const resolvedTimeoutMs = typeof options?.timeoutMs === 'number'
    ? options.timeoutMs
    : (network?.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS)
  const timeoutMs = resolvedTimeoutMs > 0 ? resolvedTimeoutMs : 0
  const connectionLimit = options?.singleConnection ? { connections: 1 } : {}

  const proxy = resolveCliProxyForUrl(targetUrl, network, env)
  const AgentClass = getUndiciAgentClass()
  if (!AgentClass) {
    return {
      dispatcher: undefined,
      proxyInfo: proxy?.proxyInfo,
      getTlsInfo: () => undefined,
    }
  }

  if (!proxy) {
    const hasTargetTls = Object.keys(targetTls).length > 0
    const agent = new AgentClass({
      ...(hasTargetTls ? { connect: targetTls } : {}),
      ...connectionLimit,
      bodyTimeout: timeoutMs,
      headersTimeout: timeoutMs,
    })
    return {
      dispatcher: agent,
      getTlsInfo: () => undefined,
      close: () => agent.close(),
    }
  }

  const proxyTlsOptions = proxy.isHttps
    ? {
        ...(extraCa ? { ca: extraCa } : {}),
        ...(disableTls ? { rejectUnauthorized: false } : {}),
      }
    : undefined

  let directAgent: any
  let httpProxyAgent: any
  let httpsTunnelAgent: any

  const getDirectAgent = () => {
    if (!directAgent) {
      const hasTls = Object.keys(targetTls).length > 0
      directAgent = new AgentClass({
        ...(hasTls ? { connect: targetTls } : {}),
        ...connectionLimit,
        bodyTimeout: timeoutMs,
        headersTimeout: timeoutMs,
      })
    }
    return directAgent
  }

  const getHttpProxyAgent = () => {
    if (!httpProxyAgent) {
      httpProxyAgent = new AgentClass({
        ...(proxyTlsOptions && Object.keys(proxyTlsOptions).length > 0 ? { connect: proxyTlsOptions } : {}),
        ...connectionLimit,
        bodyTimeout: timeoutMs,
        headersTimeout: timeoutMs,
      })
    }
    return httpProxyAgent
  }

  const getHttpsTunnelAgent = () => {
    if (!httpsTunnelAgent) {
      httpsTunnelAgent = new AgentClass({
        connect: connectThroughProxy(proxy, proxyTlsOptions, targetTls),
        ...connectionLimit,
        bodyTimeout: timeoutMs,
        headersTimeout: timeoutMs,
      })
    }
    return httpsTunnelAgent
  }

  // Evaluate each hop dynamically in dispatch() so HTTP -> HTTPS redirects and
  // NO_PROXY exclusions across redirects continue to behave accurately.
  const proxyDispatcher = {
    dispatch(opts: any, handler: any) {
      const hopOrigin = String(opts.origin || targetUrl)
      const hopUrl = opts.path ? new URL(String(opts.path), hopOrigin).toString() : hopOrigin
      const hopProxy = resolveCliProxyForUrl(hopUrl, network, env)

      if (!hopProxy) {
        return getDirectAgent().dispatch(opts, handler)
      }

      let protocol = 'http:'
      try {
        protocol = new URL(hopOrigin).protocol
      } catch {
        // default http:
      }

      if (protocol === 'https:') {
        return getHttpsTunnelAgent().dispatch(opts, handler)
      }

      const headers = withProxyAuthorization(opts.headers, hopProxy.authHeader)
      return getHttpProxyAgent().dispatch(
        { ...opts, origin: hopProxy.origin, path: hopUrl, headers },
        handler,
      )
    },
    async close() {
      await Promise.all([
        directAgent?.close?.(),
        httpProxyAgent?.close?.(),
        httpsTunnelAgent?.close?.(),
      ])
    },
  }

  return {
    dispatcher: proxyDispatcher,
    proxyInfo: proxy.proxyInfo,
    getTlsInfo: () => undefined,
    close: () => proxyDispatcher.close(),
  }
}
