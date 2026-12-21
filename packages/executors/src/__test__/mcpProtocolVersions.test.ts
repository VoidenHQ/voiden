import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { executeMcpOperation } from '../mcp.js'

const MODERN = '2026-07-28'

interface Seen { httpMethod: string; rpc?: string; headers: IncomingMessage['headers']; params?: any }

let server: Server | undefined
afterEach(async () => {
  server?.closeAllConnections()
  await new Promise<void>((res) => (server ? server.close(() => res()) : res()))
  server = undefined
})

/** Hand-written servers rather than the SDK's, so these check what is really
 *  sent on the wire, not that the SDK agrees with itself. */
async function start(handle: (msg: any, req: IncomingMessage, res: ServerResponse) => void) {
  const seen: Seen[] = []
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const msg = body ? JSON.parse(body) : undefined
      seen.push({ httpMethod: req.method!, rpc: msg?.method, headers: req.headers, params: msg?.params })
      if (req.method !== 'POST') return void res.writeHead(405).end()
      handle(msg, req, res)
    })
  })
  await new Promise<void>((res) => server!.listen(0, '127.0.0.1', res))
  const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/mcp`
  return { url, seen, calls: () => seen.filter((s) => s.httpMethod === 'POST').map((s) => s.rpc) }
}

function reply(res: ServerResponse, id: any, body: { result?: any; error?: any }, status = 200, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify({ jsonrpc: '2.0', id, ...body }))
}

const TOOLS = [{ name: 'echo', inputSchema: { type: 'object', properties: {} } }]

/** Only speaks 2026-07-28: no initialize, every request must carry the new headers and _meta. */
function modernOnly(msg: any, req: IncomingMessage, res: ServerResponse) {
  const complete = (result: any) => reply(res, msg.id, { result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...result } })
  if (req.headers['mcp-protocol-version'] !== MODERN || req.headers['mcp-method'] !== msg.method
    || msg.params?._meta?.['io.modelcontextprotocol/protocolVersion'] !== MODERN) {
    return reply(res, msg.id ?? null, { error: { code: -32022, message: 'Unsupported protocol version', data: { supported: [MODERN], requested: 'x' } } }, 400)
  }
  if (msg.method === 'server/discover') return complete({ supportedVersions: [MODERN], capabilities: { tools: {} } })
  if (msg.method === 'tools/list') return complete({ tools: TOOLS })
  if (msg.method === 'tools/call') return complete({ content: [{ type: 'text', text: 'hi' }] })
  return reply(res, msg.id, { error: { code: -32601, message: 'Method not found' } }, 404)
}

/** 2025-era server with sessions. `onUnknown` is how it treats server/discover. */
function legacy(sessions: Set<string>, onUnknown: (msg: any, res: ServerResponse) => void) {
  let next = 1
  return (msg: any, req: IncomingMessage, res: ServerResponse) => {
    if (msg.method === 'initialize') {
      const id = `s${next++}`
      sessions.add(id)
      return reply(res, msg.id, { result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'old', version: '1' } } }, 200, { 'mcp-session-id': id })
    }
    if (msg.method === 'server/discover') return onUnknown(msg, res)
    if (!sessions.has(String(req.headers['mcp-session-id']))) return reply(res, msg.id ?? null, { error: { code: -32001, message: 'Session not found' } }, 404)
    if (msg.id === undefined) return void res.writeHead(202).end()
    if (msg.method === 'tools/list') return reply(res, msg.id, { result: { tools: TOOLS } })
    if (msg.method === 'tools/call') return reply(res, msg.id, { result: { content: [{ type: 'text', text: String(req.headers['mcp-session-id']) }] } })
    return reply(res, msg.id, { error: { code: -32601, message: 'Method not found' } })
  }
}
const reject400 = (msg: any, res: ServerResponse) => reply(res, null, { error: { code: -32000, message: 'Bad Request: Server not initialized' } }, 400)

const op = (url: string, operation: any, extra = {}) => executeMcpOperation({ url, headers: {}, operation, ...extra })

describe('server that only speaks 2026-07-28', () => {
  it('runs without a handshake or session, and sends the new headers', async () => {
    const s = await start(modernOnly)
    const listed = await op(s.url, 'list_tools')
    const called = await op(s.url, 'call_tool', { toolName: 'echo' })

    expect(listed.result.tools[0].name).toBe('echo')
    expect(called.result.content[0].text).toBe('hi')
    // Probed once, not once per call.
    expect(s.calls()).toEqual(['server/discover', 'tools/list', 'tools/call'])
    const call = s.seen.at(-1)!
    expect(call.headers['mcp-name']).toBe('echo')
    expect(s.seen.some((r) => r.headers['mcp-session-id'])).toBe(false)
  })
})

describe('server that only speaks the older protocol', () => {
  it('falls back to initialize and keeps one session across calls', async () => {
    const s = await start(legacy(new Set(), reject400))
    const first = await op(s.url, 'call_tool', { toolName: 'echo' })
    const second = await op(s.url, 'call_tool', { toolName: 'echo' })

    expect(first.result.content[0].text).toBe('s1')
    expect(second.result.content[0].text).toBe('s1')
    expect(s.calls().filter((m) => m === 'initialize')).toHaveLength(1)
    expect(s.seen.at(-1)!.headers['mcp-protocol-version']).toBe('2025-06-18')
  })

  it('still asks the server for its tools when reusing a session', async () => {
    const s = await start(legacy(new Set(), reject400))
    await op(s.url, 'list_tools')
    expect((await op(s.url, 'list_tools')).result.tools).toHaveLength(1)
  })

  it('starts a new session when the server forgot the old one', async () => {
    const sessions = new Set<string>()
    const s = await start(legacy(sessions, reject400))
    await op(s.url, 'call_tool', { toolName: 'echo' })
    sessions.clear()
    const after = await op(s.url, 'call_tool', { toolName: 'echo' })
    expect(after.success).toBe(true)
    expect(after.result.content[0].text).toBe('s2')
  })

  it('works when the server crashes on server/discover', async () => {
    const s = await start(legacy(new Set(), (_msg, res) => void res.writeHead(500).end('boom')))
    expect((await op(s.url, 'list_tools')).result.tools).toHaveLength(1)
  })

  it('shares one session between calls made at the same time', async () => {
    const s = await start(legacy(new Set(), reject400))
    const results = await Promise.all([op(s.url, 'list_tools'), op(s.url, 'list_resources'), op(s.url, 'list_prompts')])
    expect(results.map((r) => r.success)).toEqual([true, false, false])
    expect(s.calls().filter((m) => m === 'initialize')).toHaveLength(1)
  })
})

describe('server that changes protocol while the app is open', () => {
  it('moves from old to new', async () => {
    let handler = legacy(new Set(), reject400)
    const s = await start((...a) => handler(...a))
    await op(s.url, 'list_tools')
    handler = (msg, req, res) => (req.headers['mcp-session-id'] ? reply(res, msg.id, { error: { code: -32001, message: 'gone' } }, 404) : modernOnly(msg, req, res))
    expect((await op(s.url, 'call_tool', { toolName: 'echo' })).result.content[0].text).toBe('hi')
  })

  it('moves from new to old', async () => {
    let handler: any = modernOnly
    const s = await start((...a) => handler(...a))
    await op(s.url, 'list_tools')
    handler = legacy(new Set(), reject400)
    expect((await op(s.url, 'call_tool', { toolName: 'echo' })).result.content[0].text).toBe('s1')
  })
})

describe('failures', () => {
  it('reports a 401 as needing authorization, without trying the handshake', async () => {
    const s = await start((_msg, _req, res) => void res.writeHead(401).end())
    const result = await op(s.url, 'list_tools')
    expect(result).toMatchObject({ success: false, authRequired: true })
    expect(s.calls()).toEqual(['server/discover'])
  })

  it('never repeats a tool call that failed on the server', async () => {
    let calls = 0
    const s = await start((msg, req, res) => {
      if (msg.method !== 'tools/call') return modernOnly(msg, req, res)
      calls++
      res.writeHead(500).end('boom')
    })
    await op(s.url, 'list_tools')
    expect((await op(s.url, 'call_tool', { toolName: 'echo' })).success).toBe(false)
    expect(calls).toBe(1)
  })
})

describe('names in list results', () => {
  const listServer = (key: string, items: any[]) => (msg: any, _req: IncomingMessage, res: ServerResponse) => {
    const complete = (result: any) => reply(res, msg.id, { result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...result } })
    if (msg.method === 'server/discover') return complete({ supportedVersions: [MODERN], capabilities: { [key]: {} } })
    return complete({ [key]: items })
  }

  it('adds sorted tool names, keeping the server order in tools', async () => {
    const s = await start(listServer('tools', ['b_tool', 'a_tool'].map((name) => ({ name, inputSchema: { type: 'object' } }))))
    const { result } = await op(s.url, 'list_tools')
    expect(result.toolNames).toEqual(['a_tool', 'b_tool'])
    expect(result.tools.map((t: any) => t.name)).toEqual(['b_tool', 'a_tool'])
  })

  it('adds sorted resource URIs', async () => {
    const s = await start(listServer('resources', ['file:///b', 'file:///a'].map((uri) => ({ uri, name: uri }))))
    expect((await op(s.url, 'list_resources')).result.resourceUris).toEqual(['file:///a', 'file:///b'])
  })

  it('adds sorted prompt names', async () => {
    const s = await start(listServer('prompts', [{ name: 'b' }, { name: 'a' }]))
    expect((await op(s.url, 'list_prompts')).result.promptNames).toEqual(['a', 'b'])
  })

  it('adds tool names from an older server too', async () => {
    const s = await start(legacy(new Set(), reject400))
    expect((await op(s.url, 'list_tools')).result.toolNames).toEqual(['echo'])
  })

  /** An older server that hands out one tool per page; `next` is the cursor it returns for a page. */
  const paged = (next: (cursor: string | undefined) => string | undefined) => {
    const base = legacy(new Set(), reject400)
    return (msg: any, req: IncomingMessage, res: ServerResponse) => {
      if (msg.method !== 'tools/list') return base(msg, req, res)
      const cursor = msg.params?.cursor
      reply(res, msg.id, { result: { tools: [{ name: cursor ?? 'first', inputSchema: { type: 'object' } }], nextCursor: next(cursor) } })
    }
  }

  it('reads every page of a list from an older server', async () => {
    const s = await start(paged((cursor) => (cursor === undefined ? 'second' : cursor === 'second' ? 'third' : undefined)))
    const { result } = await op(s.url, 'list_tools')
    expect(result.toolNames).toEqual(['first', 'second', 'third'])
    expect(result.nextCursor).toBeUndefined()
  })

  it('stops when an older server keeps returning the same cursor', async () => {
    const s = await start(paged(() => 'again'))
    expect((await op(s.url, 'list_tools')).result.toolNames).toEqual(['again', 'first'])
  })
})
