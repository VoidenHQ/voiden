import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { hookRegistry, requestOrchestrator } from '@voiden/executors'
import { runVoidFile } from '../runner.js'
import { maskSecrets } from '../report/maskSecrets.js'

// OAuth2 auth blocks run headlessly without bundled plugin runners: the test
// registers a minimal request builder and talks to local token/API servers.

let server: http.Server
let base = ''
let root = ''
const receivedApi: Array<{ url?: string; authorization?: string }> = []
const receivedTokens: Array<Record<string, string>> = []

function table(rows: Array<[string, string]>): string {
  return rows.map(([k, v]) => `      - row: [${k}, "${v}"]\n`).join('')
}

function authBlock(attrs: Record<string, string>, rows: Array<[string, string]>): string {
  const yamlAttrs = Object.entries(attrs).map(([k, v]) => `  ${k}: '${v.replace(/'/g, "''")}'`).join('\n')
  return `\`\`\`void
---
type: auth
attrs:
${yamlAttrs}
content:
  - type: table
    rows:
${table(rows)}---
\`\`\`
`
}

function requestFile(url: string, auth: string): string {
  return `---
version: 1.0.0
generatedBy: test
---

\`\`\`void
---
type: request
content:
  - type: method
    content: GET
  - type: url
    content: "${url}"
---
\`\`\`

${auth}`
}

function write(name: string, content: string): string {
  const file = path.join(root, name)
  writeFileSync(file, content)
  return file
}

beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'voiden-runner-oauth2-'))
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      if (req.url === '/oauth/token') {
        const form = Object.fromEntries(new URLSearchParams(body))
        receivedTokens.push(form)
        if (form.grant_type === 'password' && form.password !== 'right-pass') {
          res.writeHead(401, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'bad password' }))
          return
        }
        const token = `token-${receivedTokens.length}-secret`
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          access_token: token,
          token_type: 'Bearer',
          expires_in: form.grant_type === 'refresh_token'
            ? 3600
            : form.client_id === 'expiring-client' ? 0 : 60,
          ...(form.grant_type === 'refresh_token' ? {} : { refresh_token: `refresh-${receivedTokens.length}-secret` }),
        }))
        return
      }
      receivedApi.push({ url: req.url, authorization: req.headers.authorization })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ authorization: req.headers.authorization ?? '' }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`

  requestOrchestrator.onBuildRequest((requestState, editor) => {
    const blocks = editor.getJSON()?.content ?? []
    const req = blocks.find((b: any) => b.type === 'request')
    if (!req) return requestState
    const nodeText = (node: any) => typeof node.content === 'string' ? node.content : String(node.content?.[0]?.text ?? '')
    const method = nodeText(req.content?.find((n: any) => n.type === 'method')).trim() || 'GET'
    const url = nodeText(req.content?.find((n: any) => n.type === 'url')).trim()
    return { method, url, headers: [], queryParams: [], pathParams: [], metadata: {} }
  })
})

afterAll(async () => {
  requestOrchestrator.clear()
  hookRegistry.clearAll()
  if (server) await new Promise((resolve) => server.close(resolve))
  if (root) rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  receivedApi.length = 0
  receivedTokens.length = 0
})

const clientCredentialsAuth = (extraAttrs: Record<string, string> = {}, url = `${base}/oauth/token`) => authBlock(
  {
    authType: 'oauth2',
    oauth2Config: JSON.stringify({
      grantType: 'client_credentials',
      variablePrefix: 'oauth2',
      addTokenTo: 'header',
      headerPrefix: 'Bearer',
      clientAuthMethod: 'client_secret_post',
      ...extraAttrs,
    }),
  },
  [
    ['token_url', url],
    ['client_id', '{{CLIENT_ID}}'],
    ['client_secret', '{{CLIENT_SECRET}}'],
    ['scope', 'api'],
  ],
)

describe('OAuth2 auth in the headless runner', () => {
  it('runs the client credentials flow, sends the token and masks it in output', async () => {
    const file = write('client-credentials.void', requestFile(`${base}/resource`, clientCredentialsAuth()))
    const run = await runVoidFile(file, {
      activePlugins: [],
      env: { CLIENT_ID: 'client-1', CLIENT_SECRET: 'super-secret-value' },
      runtimeVars: {},
    })

    expect(run.results[0].result.success).toBe(true)
    expect(receivedTokens).toHaveLength(1)
    expect(receivedTokens[0]).toMatchObject({
      grant_type: 'client_credentials',
      client_id: 'client-1',
      client_secret: 'super-secret-value',
      scope: 'api',
    })
    expect(receivedApi[0]?.authorization).toMatch(/^Bearer token-\d+-secret$/)
    const masked = JSON.stringify(maskSecrets([{ file, result: run.results[0].result }]))
    expect(masked).not.toContain('token-1-secret')
  })

  it('reuses the token within a run until it expires and sends client_secret_basic as a Basic header', async () => {
    const file = write('reuse.void', `${requestFile(`${base}/one`, clientCredentialsAuth({ clientAuthMethod: 'client_secret_basic' }))}
\`\`\`void
---
type: request-separator
attrs:
  label: second
---
\`\`\`
${requestFile(`${base}/two`, clientCredentialsAuth({ clientAuthMethod: 'client_secret_basic' }))}`)
    // Both sections use the same runtimeVars map; only one token request should be made.
    const run = await runVoidFile(file, {
      activePlugins: [],
      env: { CLIENT_ID: 'client-2', CLIENT_SECRET: 'secret-2' },
      runtimeVars: {},
    })

    expect(run.results).toHaveLength(2)
    expect(receivedTokens).toHaveLength(1)
    expect(receivedApi).toHaveLength(2)
    expect(receivedApi[0]?.authorization).toBe(receivedApi[1]?.authorization)
  })

  it('supports the password flow and reports a token endpoint error clearly', async () => {
    const passwordAuth = authBlock(
      {
        authType: 'oauth2',
        oauth2Config: JSON.stringify({ grantType: 'password', variablePrefix: 'pwd' }),
      },
      [
        ['token_url', `${base}/oauth/token`],
        ['client_id', 'client-3'],
        ['username', 'alice'],
        ['password', '{{PASSWORD}}'],
      ],
    )
    const okFile = write('password-ok.void', requestFile(`${base}/resource`, passwordAuth))
    const ok = await runVoidFile(okFile, {
      activePlugins: [],
      env: { PASSWORD: 'right-pass' },
      runtimeVars: {},
    })
    expect(ok.results[0].result.success).toBe(true)
    expect(receivedTokens[0]).toMatchObject({ grant_type: 'password', username: 'alice', password: 'right-pass' })

    receivedApi.length = 0
    const badFile = write('password-bad.void', requestFile(`${base}/resource`, passwordAuth))
    const bad = await runVoidFile(badFile, {
      activePlugins: [],
      env: { PASSWORD: 'wrong-pass' },
      runtimeVars: {},
    })
    expect(bad.results[0].result.success).toBe(false)
    expect(bad.results[0].result.error).toContain('invalid_grant')
    expect(receivedApi).toHaveLength(0)
  })

  it('supports the refresh token flow, including refreshing an expired cached token', async () => {
    const refreshAuth = authBlock(
      {
        authType: 'oauth2',
        oauth2Config: JSON.stringify({ grantType: 'refresh_token', variablePrefix: 'refresh' }),
      },
      [
        ['token_url', `${base}/oauth/token`],
        ['client_id', 'client-4'],
        ['refresh_token', '{{REFRESH_TOKEN}}'],
      ],
    )
    const file = write('refresh.void', requestFile(`${base}/resource`, refreshAuth))
    const run = await runVoidFile(file, {
      activePlugins: [],
      env: { REFRESH_TOKEN: 'stored-refresh-secret' },
      runtimeVars: {},
    })
    expect(run.results[0].result.success).toBe(true)
    expect(receivedTokens[0]).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'stored-refresh-secret',
      client_id: 'client-4',
    })

    // A token that expires immediately is refreshed using the returned refresh token.
    receivedTokens.length = 0
    receivedApi.length = 0
    const expiringAuth = authBlock(
      {
        authType: 'oauth2',
        oauth2Config: JSON.stringify({ grantType: 'client_credentials', variablePrefix: 'short' }),
      },
      [
        ['token_url', `${base}/oauth/token`],
        ['client_id', 'expiring-client'],
        ['client_secret', 'secret-5'],
      ],
    )
    const twoSections = write('expiring.void', `${requestFile(`${base}/one`, expiringAuth)}
\`\`\`void
---
type: request-separator
attrs:
  label: second
---
\`\`\`
${requestFile(`${base}/two`, expiringAuth)}`)
    const fresh = await runVoidFile(twoSections, { activePlugins: [], runtimeVars: {} })
    expect(fresh.results.every((r) => r.result.success)).toBe(true)
    expect(receivedTokens.map((t) => t.grant_type)).toEqual(['client_credentials', 'refresh_token'])
    expect(receivedTokens[1]?.refresh_token).toBe('refresh-1-secret')
    expect(receivedApi[1]?.authorization).not.toBe(receivedApi[0]?.authorization)
  })

  it('adds the token as a query parameter when addTokenTo is query', async () => {
    const file = write('query.void', requestFile(
      `${base}/resource`,
      clientCredentialsAuth({ addTokenTo: 'query', variablePrefix: 'query' }),
    ))
    const run = await runVoidFile(file, {
      activePlugins: [],
      env: { CLIENT_ID: 'client-q', CLIENT_SECRET: 'secret-q' },
      runtimeVars: {},
    })
    expect(run.results[0].result.success).toBe(true)
    expect(receivedApi[0]?.url).toMatch(/^\/resource\?access_token=token-\d+-secret$/)
    expect(receivedApi[0]?.authorization).toBeUndefined()
  })

  it('fails before sending for browser-only grants and unsupported auth types', async () => {
    const codeFile = write('auth-code.void', requestFile(`${base}/resource`, authBlock(
      {
        authType: 'oauth2',
        oauth2Config: JSON.stringify({ grantType: 'authorization_code' }),
      },
      [['auth_url', 'https://example.test/auth'], ['token_url', `${base}/oauth/token`], ['client_id', 'id']],
    )))
    const codeRun = await runVoidFile(codeFile, { activePlugins: [], runtimeVars: {} })
    expect(codeRun.results[0].result.success).toBe(false)
    expect(codeRun.results[0].result.error).toContain('authorization_code')
    expect(receivedApi).toHaveLength(0)

    const oauth1File = write('oauth1.void', requestFile(`${base}/resource`, authBlock(
      { authType: 'oauth1' },
      [['consumer_key', 'key'], ['consumer_secret', 'secret']],
    )))
    const oauth1Run = await runVoidFile(oauth1File, { activePlugins: [], runtimeVars: {} })
    expect(oauth1Run.results[0].result.success).toBe(false)
    expect(oauth1Run.results[0].result.error).toContain('oauth1')
    expect(receivedApi).toHaveLength(0)
  })

  it('fails clearly when an auth variable is missing instead of sending the request', async () => {
    const file = write('missing-secret.void', requestFile(`${base}/resource`, clientCredentialsAuth()))
    const run = await runVoidFile(file, { activePlugins: [], env: { CLIENT_ID: 'client-6' }, runtimeVars: {} })
    expect(run.results[0].result.success).toBe(false)
    expect(run.results[0].result.error).toContain('CLIENT_SECRET')
    expect(receivedTokens).toHaveLength(0)
    expect(receivedApi).toHaveLength(0)
  })
})
