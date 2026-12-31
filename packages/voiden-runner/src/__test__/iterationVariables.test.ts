import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { RestApiRequestState } from '@voiden/sdk'
import { createCliElectron, type CookieRow } from '../cliElectron.js'

// What the local server received for each request the CLI adapter sent.
const received: Array<{ url?: string; headers: http.IncomingHttpHeaders; body: string }> = []
let server: http.Server
let baseUrl: string

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      received.push({ url: req.url, headers: req.headers, body })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  server.closeAllConnections?.()
  await new Promise<void>(resolve => server.close(() => resolve()))
})

beforeEach(() => {
  received.length = 0
})

const getUser = (url: string): RestApiRequestState => ({
  method: 'GET',
  url,
  headers: [],
  queryParams: [],
  pathParams: [],
})

// The CLI adapter for one data row, with no project root, network options or cookie jar.
const cliElectronForRow = (
  env: Record<string, string>,
  runtimeVars: Record<string, any>,
  data: Record<string, string>,
  cookies: CookieRow[] = [],
) => createCliElectron(env, runtimeVars, undefined, undefined, undefined, cookies, data)

describe('{{data.<column>}} in requests sent by the CLI adapter', () => {
  it('resolves row values in the URL, headers, cookies, query params and body, apart from env and runtime variables of the same name', async () => {
    const cliElectron = cliElectronForRow(
      { BASE_URL: baseUrl, email: 'env@example.com' },
      { email: 'runtime@example.com' },
      { id: '7', email: 'row@example.com' },
      [{ key: 'row_id', value: '{{data.id}}', enabled: true, omitIfUnresolved: false }],
    )

    const response = await cliElectron.request.sendSecure({
      method: 'POST',
      url: '{{BASE_URL}}/users/{{data.id}}',
      headers: [
        { key: 'X-Row-Email', value: '{{data.email}}' },
        { key: 'X-Env-Email', value: '{{email}}' },
        { key: 'X-Runtime-Email', value: '{{process.email}}' },
      ],
      queryParams: [{ key: 'who', value: '{{ data.email }}' }],
      pathParams: [],
      body: '{"email":"{{data.email}}"}',
      contentType: 'application/json',
    })

    expect(response.status).toBe(200)
    expect(received).toHaveLength(1)
    expect(received[0].url).toBe('/users/7?who=row%40example.com')
    expect(received[0].headers).toMatchObject({
      'x-row-email': 'row@example.com',
      'x-env-email': 'env@example.com',
      'x-runtime-email': 'runtime@example.com',
      cookie: 'row_id=7',
    })
    expect(received[0].body).toBe('{"email":"row@example.com"}')
  })

  it('resolves row values apart from env values in env.replaceVariables', async () => {
    const cliElectron = cliElectronForRow({ token: 'env-token' }, {}, { token: 'row-token' })

    await expect(cliElectron.env.replaceVariables('{{data.token}} {{token}}')).resolves.toBe('row-token env-token')
  })

  it('resolves {{?name}} from --env-var env values and fails clearly when missing', async () => {
    const cliElectron = cliElectronForRow({ BASE_URL: baseUrl, otp: '123456' }, {}, {})
    const ok = await cliElectron.request.sendSecure(getUser('{{BASE_URL}}/otp/{{?otp}}'))
    expect(ok.status).toBe(200)
    expect(received[0].url).toBe('/otp/123456')

    received.length = 0
    const missing = await cliElectronForRow({ BASE_URL: baseUrl }, {}, {}).request.sendSecure(getUser('{{BASE_URL}}/otp/{{?otp}}'))
    expect(missing.error).toContain('unresolved ask-at-send variable(s): `otp`')
    expect(missing.error).toContain('--env-var otp=<value>')
    expect(received).toHaveLength(0)
  })

  it('does not send a request using a column the row does not have', async () => {
    const cliElectron = cliElectronForRow({ BASE_URL: baseUrl }, {}, { id: '7' })

    const response = await cliElectron.request.sendSecure(getUser('{{BASE_URL}}/users/{{data.userId}}'))

    expect(response.error).toContain('data.userId')
    expect(received).toHaveLength(0)
  })

  it('leaves {{data.<column>}} unresolved when the run has no data row', async () => {
    const cliElectron = createCliElectron({ BASE_URL: baseUrl, id: '7' })

    const response = await cliElectron.request.sendSecure(getUser('{{BASE_URL}}/users/{{data.id}}'))

    expect(response.error).toContain('data.id')
    expect(received).toHaveLength(0)
  })
})
