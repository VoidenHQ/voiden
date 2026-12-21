import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { executeSecureRequest } from '../secureRequest.js'

let server: Server | undefined
afterEach(async () => {
  server?.closeAllConnections()
  await new Promise<void>((res) => (server ? server.close(() => res()) : res()))
  server = undefined
})

type Route = (res: ServerResponse, base: string) => void
const json = (body: unknown): Route => (res) =>
  void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))

const DISCOVER = { resultType: 'complete', ttlMs: 0, cacheScope: 'private', supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }

/** `routes` answer GETs by path (404 otherwise). Like Google's servers, MCP
 *  connects without auth and only the tool call gets `mcpStatus`. */
async function start(mcpStatus: number, routes: Record<string, Route> = {}) {
  let base = ''
  const requested: string[] = []
  server = createServer((req, res) => {
    if (req.method === 'POST') {
      return void req.toArray().then((chunks) => {
        const msg = JSON.parse(Buffer.concat(chunks).toString())
        if (msg.method !== 'server/discover') return void res.writeHead(mcpStatus).end('missing authentication credential')
        json({ jsonrpc: '2.0', id: msg.id, result: DISCOVER })(res, base)
      })
    }
    requested.push(req.url!)
    const route = routes[req.url!]
    return route ? route(res, base) : void res.writeHead(404).end()
  })
  await new Promise<void>((res) => server!.listen(0, '127.0.0.1', res))
  base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`
  return { base, requested }
}

async function callTool(url: string) {
  const result = await executeSecureRequest(
    {
      method: 'MCP', url, headers: [], queryParams: [], pathParams: [],
      protocolType: 'mcp', mcp: { operation: 'call_tool', toolName: 'x' },
    } as any,
    { replaceVar: async (text: string) => text },
  )
  if (result.kind !== 'http') throw new Error('expected an http result')
  return { ...result, json: JSON.parse(result.body!.toString()) }
}

describe('status of a failed MCP call', () => {
  it('is 401 with the server message when the server needs auth', async () => {
    const { base } = await start(401)
    const result = await callTool(`${base}/mcp`)
    expect(result).toMatchObject({ ok: false, status: 401, statusText: 'Unauthorized' })
    expect(result.error).toContain('missing authentication credential')
    expect(result.json).toMatchObject({ operation: 'call_tool', authRequired: true, error: result.error })
  })

  it('is 502 with the server message for any other failure', async () => {
    const { base } = await start(500)
    const result = await callTool(`${base}/mcp`)
    expect(result).toMatchObject({ ok: false, status: 502, statusText: 'MCP request failed' })
    expect(result.error).toContain('missing authentication credential')
  })
})

describe('login page link on a 401', () => {
  const resource: Route = (res, base) => json({ authorization_servers: [base] })(res, base)
  const authServer: Route = (res, base) => json({ authorization_endpoint: `${base}/authorize` })(res, base)

  it('comes from metadata published under the MCP path', async () => {
    const { base } = await start(401, {
      '/.well-known/oauth-protected-resource/mcp/v1': resource,
      '/.well-known/oauth-authorization-server': authServer,
    })
    expect((await callTool(`${base}/mcp/v1`)).json.authorizeUrl).toBe(`${base}/authorize`)
  })

  it('still comes from root metadata when the path has none', async () => {
    const { base } = await start(401, {
      '/.well-known/oauth-protected-resource': resource,
      '/.well-known/oauth-authorization-server': authServer,
    })
    expect((await callTool(`${base}/mcp/v1`)).json.authorizeUrl).toBe(`${base}/authorize`)
  })

  it('prefers the path metadata when both exist', async () => {
    const { base } = await start(401, {
      '/.well-known/oauth-protected-resource/mcp/v1': resource,
      '/.well-known/oauth-protected-resource': json({ authorization_servers: ['http://127.0.0.1:1/wrong'] }),
      '/.well-known/oauth-authorization-server': authServer,
    })
    expect((await callTool(`${base}/mcp/v1`)).json.authorizeUrl).toBe(`${base}/authorize`)
  })

  it('looks once at the root for a server without a path', async () => {
    const { base, requested } = await start(401)
    await callTool(base)
    expect(requested).toEqual(['/.well-known/oauth-protected-resource'])
  })

  it('falls back to OpenID metadata for the authorization server', async () => {
    const { base } = await start(401, {
      '/.well-known/oauth-protected-resource/mcp': resource,
      '/.well-known/openid-configuration': authServer,
    })
    expect((await callTool(`${base}/mcp`)).json.authorizeUrl).toBe(`${base}/authorize`)
  })
})
