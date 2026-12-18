import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  executeScriptRequest,
  normalizeScriptKeyValueList,
  normalizeScriptRequest,
  parseSetCookieHeaders,
  toScriptResponse,
} from '../scriptRequest.js'
import { executeSecureRequest, type SecureRequestAdapter } from '../secureRequest.js'
import { UnresolvedVariablesError } from '../unresolvedVariables.js'

const servers: http.Server[] = []

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: Buffer) => void,
): Promise<{ url: string; port: number; server: http.Server }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => handler(req, res, Buffer.concat(chunks)))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, port, server }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    servers.splice(0).map(s => new Promise<void>(resolve => {
      s.closeAllConnections?.()
      s.close(() => resolve())
    })),
  )
})

describe('normalizeScriptKeyValueList', () => {
  it('handles object maps, single {key, value}, and arrays while skipping blank keys', () => {
    expect(normalizeScriptKeyValueList({ Authorization: 'Bearer abc', '': 'skip' })).toEqual([
      { key: 'Authorization', value: 'Bearer abc', enabled: true },
    ])
    expect(normalizeScriptKeyValueList({ key: 'X-One', value: '1', enabled: false })).toEqual([
      { key: 'X-One', value: '1', enabled: false },
    ])
    expect(
      normalizeScriptKeyValueList([
        { key: 'A', value: '1' },
        { key: ' ', value: 'ignored' },
        { key: 'B', value: '2', enabled: false },
      ]),
    ).toEqual([
      { key: 'A', value: '1', enabled: true },
      { key: 'B', value: '2', enabled: false },
    ])
  })
})

describe('normalizeScriptRequest', () => {
  it('normalizes URL string shorthand to GET request state', () => {
    expect(normalizeScriptRequest('https://api.example.com/users')).toEqual({
      method: 'GET',
      url: 'https://api.example.com/users',
      headers: [],
      queryParams: [],
      pathParams: [],
      body: undefined,
      contentType: undefined,
      metadata: {},
    })
  })

  it('auto-stringifies object bodies and defaults Content-Type to application/json', () => {
    const state = normalizeScriptRequest(
      {
        url: 'https://api.example.com/users/{id}',
        method: 'post',
        headers: { 'X-Custom': 'yes' },
        queryParams: { active: 'true' },
        pathParams: [{ key: 'id', value: '42' }],
        body: { name: 'Ada' },
        timeout: 2500,
        followRedirects: false,
        clientCertificate: 'payments',
        disableTlsVerification: true,
      },
      '/project/test.void',
    )

    expect(state.method).toBe('POST')
    expect(state.body).toBe('{"name":"Ada"}')
    expect(state.contentType).toBe('application/json')
    expect(state.metadata).toEqual({
      requestFilePath: '/project/test.void',
      follow_redirects: false,
      timeout: 2500,
      client_certificate: 'payments',
      disable_tls_verification: true,
    })
  })

  it('does not override an explicit Content-Type header when body is an object', () => {
    const state = normalizeScriptRequest({
      url: 'https://api.example.com/data',
      method: 'PUT',
      headers: { 'content-type': 'application/merge-patch+json' },
      body: { enabled: true },
    })

    expect(state.contentType).toBeUndefined()
  })

  it('rejects empty or missing URLs', () => {
    expect(() => normalizeScriptRequest('')).toThrow(/non-empty url/i)
    expect(() => normalizeScriptRequest({ url: '   ' })).toThrow(/non-empty url/i)
  })
})

describe('parseSetCookieHeaders & toScriptResponse', () => {
  it('parses Set-Cookie headers including values containing "=" and keeps last duplicate', () => {
    const cookies = parseSetCookieHeaders([
      ['set-cookie', 'session=old; Path=/; HttpOnly'],
      ['Set-Cookie', 'token=abc==; Secure; Path=/api'],
      ['set-cookie', 'session=new; SameSite=Lax'],
    ])

    expect(cookies).toEqual({
      session: { value: 'new', SameSite: 'Lax' },
      token: { value: 'abc==', Secure: true, Path: '/api' },
    })
  })

  it('sets ok from 2xx status codes, auto-parses JSON bodies, and joins set-cookie headers', () => {
    const res201 = toScriptResponse(
      {
        kind: 'http',
        ok: true,
        status: 201,
        statusText: 'Created',
        headers: [
          ['content-type', 'application/json; charset=utf-8'],
          ['set-cookie', 'a=1; HttpOnly'],
          ['set-cookie', 'b=2'],
        ],
        body: Buffer.from(JSON.stringify({ id: 99 })),
        protocol: 'rest',
        requestMeta: { method: 'POST', url: 'https://example.com', headers: [], httpVersion: 'HTTP/1.1' },
      },
      12.6,
    )

    expect(res201).toEqual({
      ok: true,
      status: 201,
      statusText: 'Created',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'set-cookie': 'a=1; HttpOnly\nb=2',
      },
      cookies: {
        a: { value: '1', HttpOnly: true },
        b: { value: '2' },
      },
      body: { id: 99 },
      time: 13,
      size: 9,
    })

    const res404 = toScriptResponse(
      {
        kind: 'http',
        ok: false,
        status: 404,
        statusText: 'Not Found',
        headers: [['content-type', 'text/plain']],
        body: Buffer.from('missing'),
        protocol: 'rest',
        requestMeta: { method: 'GET', url: 'https://example.com', headers: [], httpVersion: 'HTTP/1.1' },
      },
      5,
    )
    expect(res404.ok).toBe(false)
    expect(res404.body).toBe('missing')

    const resEmpty = toScriptResponse(
      {
        kind: 'http',
        ok: true,
        status: 204,
        statusText: 'No Content',
        headers: [],
        body: null,
        protocol: 'rest',
        requestMeta: { method: 'DELETE', url: 'https://example.com', headers: [], httpVersion: 'HTTP/1.1' },
      },
      2,
    )
    expect(resEmpty.ok).toBe(true)
    expect(resEmpty.body).toBeNull()
    expect(resEmpty.size).toBe(0)
  })
})

describe('executeScriptRequest', () => {
  it('executes HTTP requests end-to-end with variable substitution and JSON response parsing', async () => {
    const srv = await startServer((req, res, body) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'sid=xyz; Path=/; HttpOnly',
      })
      res.end(
        JSON.stringify({
          method: req.method,
          url: req.url,
          auth: req.headers.authorization,
          sent: JSON.parse(body.toString('utf8')),
        }),
      )
    })

    const vars: Record<string, string> = {
      BASE: srv.url,
      'process.TOKEN': 'secret-token',
    }
    const adapter: SecureRequestAdapter = {
      replaceVar: async text => text.replace(/\{\{([^}]+)\}\}/g, (m, k) => vars[k.trim()] ?? m),
    }

    const res = await executeScriptRequest(
      {
        url: '{{BASE}}/users/{id}',
        method: 'POST',
        pathParams: { id: '7' },
        queryParams: { role: 'admin' },
        headers: { Authorization: 'Bearer {{process.TOKEN}}' },
        body: { active: true },
      },
      adapter,
    )

    expect(res.ok).toBe(true)
    expect(res.status).toBe(200)
    expect(res.cookies.sid).toEqual({ value: 'xyz', Path: '/', HttpOnly: true })
    expect(res.body).toEqual({
      method: 'POST',
      url: '/users/7?role=admin',
      auth: 'Bearer secret-token',
      sent: { active: true },
    })
  })

  it('resolves 4xx and 5xx HTTP responses cleanly without rejecting', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(422, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'validation_failed' }))
    })

    const adapter: SecureRequestAdapter = { replaceVar: async text => text }
    const res = await executeScriptRequest(srv.url, adapter)

    expect(res.ok).toBe(false)
    expect(res.status).toBe(422)
    expect(res.body).toEqual({ error: 'validation_failed' })
  })

  it('rejects unresolved variables, network errors, timeouts, and non-HTTP handoffs', async () => {
    const adapter: SecureRequestAdapter = { replaceVar: async text => text }

    await expect(executeScriptRequest('http://127.0.0.1:80/{{MISSING}}', adapter)).rejects.toThrow(
      UnresolvedVariablesError,
    )

    await expect(
      executeScriptRequest('ws://127.0.0.1:9999/socket', { ...adapter, isElectron: true }),
    ).rejects.toThrow(/only supports HTTP\/HTTPS/i)

    const closed = await startServer(() => {})
    const closedUrl = closed.url
    await new Promise<void>(resolve => closed.server.close(() => resolve()))
    await expect(executeScriptRequest(closedUrl, adapter)).rejects.toThrow(/fetch failed|ECONNREFUSED/i)

    const slow = await startServer((_req, res) => {
      setTimeout(() => {
        if (!res.writableEnded) res.end('late')
      }, 500)
    })
    await expect(
      executeScriptRequest({ url: slow.url, timeout: 40 }, adapter),
    ).rejects.toThrow(/timed out/i)
  })

  it('forwards timeoutMs to adapter.getDispatcher only when configured', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers(),
      arrayBuffer: async () => new ArrayBuffer(0),
    })
    vi.stubGlobal('fetch', mockFetch)

    const getDispatcher = vi.fn().mockReturnValue({})
    await executeSecureRequest(
      {
        method: 'GET',
        url: 'https://example.com',
        headers: [],
        queryParams: [],
        pathParams: [],
      },
      { replaceVar: async t => t, getDispatcher },
    )
    expect(getDispatcher).toHaveBeenLastCalledWith('https://example.com', undefined, undefined)

    await executeScriptRequest(
      { url: 'https://example.com', timeout: 1234, disableTlsVerification: true },
      { replaceVar: async t => t, getDispatcher },
    )
    expect(getDispatcher).toHaveBeenLastCalledWith(
      'https://example.com',
      undefined,
      { disableTlsVerification: true, timeoutMs: 1234 },
    )
  })
})
