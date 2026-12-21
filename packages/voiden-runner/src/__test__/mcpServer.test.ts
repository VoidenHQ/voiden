import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { z } from 'zod'
import { z as z3 } from 'zod/v3'
import { createMcpHttpServing, type McpHttpServing, type McpServerDefinition } from '../mcpServer.js'

const text = (value: string, isError = false) => ({ content: [{ type: 'text', text: value }], ...(isError ? { isError } : {}) })

/** `save` stores a runtime variable and `read` needs it — the shape of two chained /tool blocks. */
const definition: McpServerDefinition = {
  name: 'test',
  version: '1.0.0',
  register: (server, { runtimeVars, selectedEnv }) => {
    server.registerTool('save', { description: 'save', inputSchema: { value: z.string() } }, async ({ value }: any) => {
      runtimeVars.saved = value
      return text('saved')
    })
    server.registerTool('read', { description: 'read', inputSchema: {} }, async (args: any) =>
      runtimeVars.saved ? text(`${runtimeVars.saved} ${JSON.stringify(args)}`) : text('unresolved runtime variable(s): `process.saved`', true))
    server.registerTool('select', { description: 'select', inputSchema: {} }, async () => {
      selectedEnv.profile = 'default'
      selectedEnv.vars = { HOST: 'x' }
      return text('selected')
    })
    // As the installed voiden-mcp-tool plugin does it: its own zod 3.
    server.registerTool('zod3', {
      description: 'zod3',
      inputSchema: {
        id: z3.number().int().describe('Order id'),
        note: z3.string().optional(),
        extra: z3.record(z3.any()).optional(),
        tags: z3.array(z3.any()).optional(),
      },
    }, async (args: any) => text(JSON.stringify(args)))
    server.registerTool('ownStateId', { description: 'own', inputSchema: { stateId: z.string() } }, async ({ stateId }: any) => text(`mine: ${stateId}`))
  },
}

let server: Server | undefined
let serving: McpHttpServing | undefined
const clients: Client[] = []
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()))
  server?.closeAllConnections()
  server?.close()
  serving?.close()
})

async function start(clientIdFrom?: (auth?: string) => string) {
  serving = createMcpHttpServing(definition)
  server = createServer((req, res) => {
    if (clientIdFrom) (req as any).auth = { token: 't', scopes: [], clientId: clientIdFrom(req.headers.authorization) }
    void serving!.handle(req, res)
  })
  await new Promise<void>((res) => server!.listen(0, '127.0.0.1', res))
  return new URL(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/mcp`)
}

async function connect(url: URL, era: 'old' | 'new', authorization?: string) {
  const client = new Client({ name: 't', version: '1' }, { versionNegotiation: { mode: era === 'new' ? { pin: '2026-07-28' } : 'legacy' } })
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: authorization ? { authorization } : {} } })
  await client.connect(transport)
  clients.push(client)
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result: any = await client.callTool({ name, arguments: args })
    const texts = result.content.map((c: any) => c.text) as string[]
    return { texts, isError: result.isError === true, metaStateId: result._meta?.stateId, stateId: /^stateId: (\S+)/m.exec(texts.at(-1)!)?.[1] }
  }
  return { client, transport, call }
}

describe('2026-07-28 clients', () => {
  it('carry a saved value over by passing the stateId', async () => {
    const { call, transport } = await connect(await start(), 'new')
    const { stateId } = await call('save', { value: 'order-1' })
    expect(stateId).toBeTruthy()

    const read = await call('read', { stateId })
    expect(read.texts[0]).toBe('order-1 {}') // the tool itself never sees stateId
    expect(read.stateId).toBe(stateId)
    expect(transport.sessionId).toBeUndefined()
  })

  it('get the stateId as its own field too, so it can be captured without parsing text', async () => {
    const { call } = await connect(await start(), 'new')
    const saved = await call('save', { value: 'order-1' })
    expect(saved.metaStateId).toBe(saved.stateId)
    expect((await call('read', { stateId: saved.metaStateId })).metaStateId).toBe(saved.stateId)
    expect((await call('zod3', { id: 1 })).metaStateId).toBeUndefined()
  })

  it('are told about the stateId when they leave it out', async () => {
    const { call } = await connect(await start(), 'new')
    await call('save', { value: 'order-1' })
    const read = await call('read')
    expect(read.isError).toBe(true)
    expect(read.texts.at(-1)).toContain('repeat this call with the stateId')
  })

  it('keep a selected environment', async () => {
    const { call } = await connect(await start(), 'new')
    expect((await call('select')).stateId).toBeTruthy()
  })

  it('get no stateId when nothing was saved', async () => {
    const { call } = await connect(await start(), 'new')
    expect((await call('zod3', { id: 1 })).texts).toEqual(['{"id":1}'])
  })

  it('get an error for a stateId the server never made', async () => {
    const { call } = await connect(await start(), 'new')
    const read = await call('read', { stateId: 'made-up' })
    expect(read.isError).toBe(true)
    expect(read.texts[0]).toContain('Unknown or expired stateId')
  })

  it("cannot use another authenticated client's stateId", async () => {
    const url = await start((auth) => auth ?? 'none')
    const a = await connect(url, 'new', 'Bearer a')
    const b = await connect(url, 'new', 'Bearer b')
    const { stateId } = await a.call('save', { value: 'secret' })
    expect((await b.call('read', { stateId })).texts[0]).toContain('Unknown or expired')
    expect((await a.call('read', { stateId })).texts[0]).toContain('secret')
  })

  it("leave a tool's own stateId parameter alone", async () => {
    const { call } = await connect(await start(), 'new')
    expect((await call('ownStateId', { stateId: 'x' })).texts).toEqual(['mine: x'])
  })
})

describe('older clients', () => {
  it('carry values over by session, with no stateId anywhere', async () => {
    const { client, call, transport } = await connect(await start(), 'old')
    expect(transport.sessionId).toBeTruthy()
    expect((await call('save', { value: 'order-1' })).texts).toEqual(['saved'])
    expect((await call('read')).texts).toEqual(['order-1 {}'])
    const read = (await client.listTools()).tools.find((t) => t.name === 'read')!
    expect(read.inputSchema.properties ?? {}).toEqual({})
  })

  it('do not see each other, and lose the session when they end it', async () => {
    const url = await start()
    const a = await connect(url, 'old')
    const b = await connect(url, 'old')
    await a.call('save', { value: 'secret' })
    expect((await b.call('read')).isError).toBe(true)

    const sessionId = a.transport.sessionId!
    await a.transport.terminateSession()
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': sessionId },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read', arguments: {} } }),
    })
    expect(await res.text()).toContain('unresolved runtime variable')
  })
})

describe.each(['old', 'new'] as const)('zod 3 tools (%s client)', (era) => {
  it('are listed with their types and still validated', async () => {
    const { client, call } = await connect(await start(), era)
    const { inputSchema } = (await client.listTools()).tools.find((t) => t.name === 'zod3')!
    expect(inputSchema.properties).toMatchObject({
      id: { type: 'integer', description: 'Order id' },
      note: { type: 'string' },
      extra: { type: 'object' },
      tags: { type: 'array' },
    })
    expect(inputSchema.required).toEqual(['id'])
    expect((await call('zod3', { id: 7, extra: { a: 1 }, tags: ['x'] })).texts[0]).toBe('{"id":7,"extra":{"a":1},"tags":["x"]}')
    expect((await call('zod3', { id: 'seven' })).isError).toBe(true)
  })
})
