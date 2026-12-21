import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Runs a whole .void file through the real MCP client runner, so it needs the
// bundled runners (`yarn build`). Without them the test is skipped.
const haveRunner = existsSync(path.resolve(__dirname, '../../bundled-runners/voiden-mcp-client-runner.js'))

let server: http.Server
let dir = ''
let file = ''
let activePlugins: string[] = []
// Loaded in beforeAll, after HOME points at an empty folder: the runner reads ~/.voiden when it is imported.
let runVoidFile: typeof import('../runner.js').runVoidFile
const realHome = process.env.HOME

beforeAll(async () => {
  if (!haveRunner) return
  dir = mkdtempSync(path.join(os.tmpdir(), 'voiden-runner-mcp-'))
  process.env.HOME = dir
  // Like Google's servers: connecting needs no auth, calling a tool does.
  server = http.createServer(async (req, res) => {
    const msg = JSON.parse(Buffer.concat(await req.toArray()).toString() || '{}')
    if (msg.method !== 'server/discover') return void res.writeHead(401).end('missing authentication credential')
    const result = { resultType: 'complete', ttlMs: 0, cacheScope: 'private', supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  file = path.join(dir, 'call.void')
  writeFileSync(file, `---
version: 1.0.0
generatedBy: test
---

\`\`\`void
---
type: mcp-connection
content:
  - type: mcpurl
    content: "http://127.0.0.1:${(server.address() as net.AddressInfo).port}/mcp"
  - type: mcpoperation
    attrs:
      capabilityType: tool
      toolName: x
      args: "{}"
---
\`\`\`
`)
  ;({ runVoidFile } = await import('../runner.js'))
  const { loadEnabledPlugins } = await import('../plugins/loader.js')
  activePlugins = await loadEnabledPlugins(false)
})

afterAll(async () => {
  process.env.HOME = realHome
  if (dir) rmSync(dir, { recursive: true, force: true })
  if (server) await new Promise((resolve) => server.close(resolve))
})

describe.skipIf(!haveRunner)('a failed MCP call through the runner', () => {
  // Any non-zero MCP status passes unless the result carries an error, so this
  // also guards against a 401 being reported as a success.
  it('fails with a 401 and the server message', async () => {
    const { results } = await runVoidFile(file, { activePlugins, runtimeVars: {} })
    expect(results[0].result).toMatchObject({ success: false, status: 401 })
    expect(results[0].result.error).toContain('missing authentication credential')
  })
})
