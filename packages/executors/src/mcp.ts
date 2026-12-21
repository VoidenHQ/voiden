import { Client, StreamableHTTPClientTransport, type PriorDiscovery } from '@modelcontextprotocol/client'
import { answerApprovals, type McpApproval } from './mcpApprovals.js'
import { getValidStoredTokens } from './mcpClientAuthStore.js'

const OPERATION_TIMEOUT_MS = 15_000

export type McpOperation =
  | 'list_tools' | 'call_tool' | 'list_resources' | 'read_resource' | 'list_prompts' | 'get_prompt'

export interface McpRequest {
  url: string
  headers: Record<string, string>
  operation: McpOperation
  toolName?: string
  toolArgs?: Record<string, any>
  resourceUri?: string
  promptName?: string
  promptArgs?: Record<string, any>
  /** How to answer a server's approval prompt. Anything but 'accept' declines. */
  onApproval?: string
}

export interface McpOperationResult {
  success: boolean
  result?: any
  error?: string
  durationMs: number
  /** Set when the failure was specifically a 401 — lets callers show "this
   *  server needs authorization" instead of a generic connection error. */
  authRequired?: boolean
  /** The approval prompts the server sent during the call, if any. */
  approvals?: McpApproval[]
  /** Best-effort: the URL a human should actually visit to log in, resolved
   *  by walking the same discovery chain a real MCP client does (RFC 9728
   *  protected-resource metadata -> RFC 8414 authorization-server metadata).
   *  Omitted if that walk itself fails — authRequired alone still tells the
   *  caller enough to show a clear message even with no URL to link to. */
  authorizeUrl?: string
}

/**
 * Best-effort discovery of the real /authorize URL for a 401 response,
 * mirroring what an OAuth-strict MCP client does before ever showing a user
 * a login page — see docs/mcp-tool-publish-guide.md's "What actually gets
 * called, endpoint by endpoint" for the same chain from the server side.
 * Every step is optional and wrapped so a discovery failure here never
 * overrides the caller's own authRequired:true — worst case, the user gets
 * "needs authorization" with no direct link instead of one.
 */
const DISCOVERY_TIMEOUT_MS = 5000

/** The value as an http(s) URL string, or undefined. The server supplies these, so nothing else is fetched or shown as a link. */
function httpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

/** The JSON at `path` on `base`'s origin, or undefined if it isn't there. */
async function fetchMetadata(path: string, base: string): Promise<any> {
  try {
    const res = await fetch(new URL(path, base), {
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      redirect: 'error',
    })
    return res.ok ? await res.json() : undefined
  } catch {
    return undefined
  }
}

async function discoverAuthorizeUrl(mcpUrl: string): Promise<string | undefined> {
  const root = '/.well-known/oauth-protected-resource'
  // RFC 9728: the metadata for https://host/mcp/v1 is at <root>/mcp/v1. Some
  // servers (Google's) publish it only there, others only at the root.
  const path = new URL(mcpUrl).pathname.replace(/\/+$/, '')
  const resourceMeta = (path && await fetchMetadata(root + path, mcpUrl)) || await fetchMetadata(root, mcpUrl)
  const authServer = httpUrl(resourceMeta?.authorization_servers?.[0])
  if (!authServer) return undefined

  const authServerMeta = await fetchMetadata('/.well-known/oauth-authorization-server', authServer)
    ?? await fetchMetadata('/.well-known/openid-configuration', authServer)
  // Without metadata there is no known login page to link to.
  return authServerMeta && (httpUrl(authServerMeta.authorization_endpoint) || authServer)
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ])
}

/** What an earlier call learned about a server, per server URL + credentials.
 *  In-memory only: lives as long as this process. */
interface KnownServer {
  /** Which protocol the server speaks: 2026-07-28 and later ("modern", no
   *  handshake or session) or the older initialize handshake ("legacy"). */
  prior: PriorDiscovery
  /** When to probe again, so a legacy server that gets upgraded is noticed. */
  expiresAt: number
  /** Legacy only: the Mcp-Session-Id the server assigned. Reused so
   *  consecutive operations share one session, like an agent's client does —
   *  a server that keeps per-session state otherwise sees every block run as
   *  a brand-new client. */
  sessionId?: string
  /** Legacy only: sent as MCP-Protocol-Version when reusing the session. */
  protocolVersion?: string
}

const KNOWN_SERVER_TTL_MS = 60 * 60 * 1000
const knownServers = new Map<string, KnownServer>()
/** First connections in progress. The editor lists tools, resources and
 *  prompts at once; the later ones wait and reuse what the first one learns. */
const pendingConnects = new Map<string, Promise<void>>()

function getKnownServer(key: string): KnownServer | undefined {
  const known = knownServers.get(key)
  if (known && known.expiresAt <= Date.now()) {
    knownServers.delete(key)
    return undefined
  }
  return known
}

/** Drops `known` unless another call already replaced it with a fresh answer. */
function forgetServer(key: string, known: KnownServer): void {
  if (knownServers.get(key) === known) knownServers.delete(key)
}

const UNSUPPORTED_PROTOCOL_VERSION = -32022

/**
 * True when what we remembered about a server no longer holds, and the server
 * refused the request without running it: a legacy session it doesn't know
 * (404 per the MCP spec), or a protocol version it doesn't speak anymore.
 * Only these are safe to retry — anything else may have run the tool already.
 */
function isStaleServerInfoError(err: any, known: KnownServer): boolean {
  if (known.sessionId) return err?.status === 404
  if (known.prior.kind !== 'modern') return false
  return err?.code === UNSUPPORTED_PROTOCOL_VERSION || [400, 404, 405].includes(err?.status)
}

class StaleServerInfoError extends Error {}

/**
 * Runs one MCP operation against a Streamable-HTTP server: connect, make the
 * one call the block asked for, close. The first call finds out which protocol
 * the server speaks (server/discover, falling back to the older initialize
 * handshake); later calls to the same server with the same credentials reuse
 * that answer, plus the session if it is a legacy server.
 */
export async function executeMcpOperation(req: McpRequest): Promise<McpOperationResult> {
  const start = Date.now()
  try {
    return await runMcpOperation(req, start, true)
  } catch (err: any) {
    if (!(err instanceof StaleServerInfoError)) throw err
    return await runMcpOperation(req, start, false)
  }
}

function createTransport(url: string, headers: Record<string, string>, known?: KnownServer): StreamableHTTPClientTransport {
  return new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers },
    sessionId: known?.sessionId,
    protocolVersion: known?.sessionId ? known.protocolVersion : undefined,
  })
}

interface Connection {
  client: Client
  /** Set when the connection reused what an earlier call learned. */
  reused?: KnownServer
}

async function connect(url: string, headers: Record<string, string>, key: string): Promise<Connection> {
  let known = getKnownServer(key)
  const pending = known ? undefined : pendingConnects.get(key)
  if (pending) {
    await pending
    known = getKnownServer(key)
  }
  if (known) {
    const client = createClient()
    try {
      // A known legacy server without a session still does its handshake here.
      await withTimeout(client.connect(createTransport(url, headers, known), { prior: known.prior }), OPERATION_TIMEOUT_MS, 'MCP connect')
      return { client, reused: known }
    } catch (err: any) {
      await client.close().catch(() => {})
      if (err?.status === 401 || err?.status === 403) throw err
      // It may speak another protocol by now. Nothing has run yet, so find out again.
      forgetServer(key, known)
    }
  }

  const first = connectFirstTime(url, headers, key)
  const settled = first.then(() => {}, () => {})
  pendingConnects.set(key, settled)
  try {
    return { client: await first }
  } finally {
    if (pendingConnects.get(key) === settled) pendingConnects.delete(key)
  }
}

function createClient(): Client {
  return new Client({ name: 'voiden', version: '1.0.0' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } })
}

async function connectFirstTime(url: string, headers: Record<string, string>, key: string): Promise<Client> {
  let client = createClient()
  let transport = createTransport(url, headers)
  try {
    await withTimeout(client.connect(transport, { timeout: OPERATION_TIMEOUT_MS }), OPERATION_TIMEOUT_MS, 'MCP connect')
  } catch (err: any) {
    await client.close().catch(() => {})
    // Some older servers crash or hang on the unknown server/discover instead
    // of rejecting it, and would still answer the handshake. An auth failure
    // or a version refusal is a real answer, so it stands.
    if (err?.status === 401 || err?.status === 403 || err?.code === UNSUPPORTED_PROTOCOL_VERSION) throw err
    client = createClient()
    transport = createTransport(url, headers)
    try {
      await withTimeout(client.connect(transport, { prior: { kind: 'legacy' } }), OPERATION_TIMEOUT_MS, 'MCP connect')
    } catch (legacyErr) {
      await client.close().catch(() => {})
      throw legacyErr
    }
  }

  const discover = client.getDiscoverResult()
  knownServers.set(key, {
    prior: discover ? { kind: 'modern', discover } : { kind: 'legacy' },
    expiresAt: Date.now() + KNOWN_SERVER_TTL_MS,
    ...(discover ? {} : { sessionId: transport.sessionId, protocolVersion: client.getNegotiatedProtocolVersion() }),
  })
  return client
}

async function listAllPages(client: Client, key: 'tools' | 'resources' | 'prompts'): Promise<any> {
  const items: any[] = []
  const seen = new Set<string>()
  let first: any
  let cursor: string | undefined
  do {
    const page: any = await client.request({ method: `${key}/list`, ...(cursor ? { params: { cursor } } : {}) })
    first ??= page
    items.push(...(page[key] ?? []))
    cursor = page.nextCursor
    // A server that repeats a cursor would otherwise be asked forever.
    if (cursor && seen.has(cursor)) break
    if (cursor) seen.add(cursor)
  } while (cursor)
  const { nextCursor: _, ...result } = first
  return { ...result, [key]: items }
}

/**
 * Lists through the client on a modern server. On a legacy one the request is
 * sent directly: a client that reused a session never saw the server's
 * capabilities, and the SDK's list methods then return an empty list without
 * asking the server. Either way every page is read.
 */
async function list(client: Client, legacy: boolean, operation: 'list_tools' | 'list_resources' | 'list_prompts'): Promise<any> {
  switch (operation) {
    case 'list_tools':
      return legacy ? listAllPages(client, 'tools') : client.listTools()
    case 'list_resources':
      return legacy ? listAllPages(client, 'resources') : client.listResources()
    case 'list_prompts':
      return legacy ? listAllPages(client, 'prompts') : client.listPrompts()
  }
}

/** Adds a flat, sorted array of names (URIs for resources), so an assertion can
 *  check for one without knowing its position in the server's list. */
function withNames(result: any, operation: 'list_tools' | 'list_resources' | 'list_prompts'): any {
  const names = (items: any[] | undefined, key: string) => (items ?? []).map((item) => item[key]).sort()
  switch (operation) {
    case 'list_tools':
      return { ...result, toolNames: names(result.tools, 'name') }
    case 'list_resources':
      return { ...result, resourceUris: names(result.resources, 'uri') }
    case 'list_prompts':
      return { ...result, promptNames: names(result.prompts, 'name') }
  }
}

/** With `retryStale`, throws StaleServerInfoError instead of returning that failure. */
async function runMcpOperation(req: McpRequest, start: number, retryStale: boolean): Promise<McpOperationResult> {
  // Transparently attach a token from a completed "Authorize" flow (run by
  // the voiden-mcp-client plugin's main-process part, which writes
  // ~/.voiden/mcp-client-oauth.json) — but never here does it try to CREATE one: no
  // authProvider is passed to the transport below, so a missing/expired
  // token surfaces as the existing 401 -> authRequired path instead of
  // silently trying to pop a browser mid tool-call. A block's own explicit
  // Authorization header (a static key, or a manually-pasted token) always
  // wins over an auto-attached one, since the user set it on purpose.
  const hasExplicitAuthHeader = Object.keys(req.headers).some((k) => k.toLowerCase() === 'authorization')
  const headers = { ...req.headers }
  if (!hasExplicitAuthHeader) {
    const storedTokens = getValidStoredTokens(req.url)
    if (storedTokens) headers['Authorization'] = `${storedTokens.token_type || 'Bearer'} ${storedTokens.access_token}`
  }

  const authHeader = Object.entries(headers).find(([k]) => k.toLowerCase() === 'authorization')?.[1] ?? ''
  const serverKey = `${req.url}\n${authHeader}`
  let connection: Connection | undefined
  let approvals: McpApproval[] = []

  try {
    connection = await connect(req.url, headers, serverKey)
    const { client } = connection
    approvals = answerApprovals(client, req.onApproval)
    const legacy = client.getDiscoverResult() === undefined

    let result: any
    switch (req.operation) {
      case 'list_tools':
      case 'list_resources':
      case 'list_prompts':
        result = withNames(await withTimeout(list(client, legacy, req.operation), OPERATION_TIMEOUT_MS, req.operation), req.operation)
        break
      case 'call_tool':
        result = await withTimeout(
          client.callTool({ name: req.toolName || '', arguments: req.toolArgs || {} }),
          OPERATION_TIMEOUT_MS, 'call_tool',
        )
        break
      case 'read_resource':
        result = await withTimeout(
          client.readResource({ uri: req.resourceUri || '' }),
          OPERATION_TIMEOUT_MS, 'read_resource',
        )
        break
      case 'get_prompt':
        result = await withTimeout(
          client.getPrompt({ name: req.promptName || '', arguments: req.promptArgs || {} }),
          OPERATION_TIMEOUT_MS, 'get_prompt',
        )
        break
      default:
        throw new Error(`Unknown MCP operation: ${req.operation}`)
    }

    // A tool-level failure (isError:true in a callTool result) is a normal,
    // successful RPC whose payload happens to describe an error — not a thrown
    // exception. Only transport/protocol-level failures land in the catch below.
    return { success: true, result, ...(approvals.length ? { approvals } : {}), durationMs: Date.now() - start }
  } catch (err: any) {
    if (connection?.reused && isStaleServerInfoError(err, connection.reused)) {
      forgetServer(serverKey, connection.reused)
      if (retryStale) throw new StaleServerInfoError(err?.message)
    }
    // The SDK puts the raw HTTP status on the error. No authProvider is ever
    // passed to the transport, so a 401 always arrives here as-is.
    const authRequired = err?.status === 401
    return {
      success: false,
      error: err?.message || String(err),
      authRequired,
      authorizeUrl: authRequired ? await discoverAuthorizeUrl(req.url) : undefined,
      ...(approvals.length ? { approvals } : {}),
      durationMs: Date.now() - start,
    }
  } finally {
    try { await connection?.client.close() } catch { /* best-effort cleanup */ }
  }
}
