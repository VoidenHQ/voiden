import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// A plugin that encodes a value (Basic auth) has to substitute variables itself, the same way
// the request's own headers are substituted.

// Sending the request needs the bundled REST runner, which is only there once the plugins are built.
const haveRunner = existsSync(path.resolve(__dirname, '../../bundled-runners/voiden-rest-api-runner.js'))

let server: http.Server
let base = ''
let dir = ''
let activePlugins: string[] = []
let received = ''
let runVoidFile: typeof import('../runner.js').runVoidFile
const realHome = process.env.HOME

const PROBE = `
exports.default = (context) => ({
  onload() {
    context.pipeline.registerHook('request-compilation', ({ editor, addHeader }) => {
      const text = '{{HOST_NAME}} {{process.token}} {{data.user}} {{MISSING}}'
      addHeader('X-Probe', Buffer.from(editor.__cliReplaceVariables(text)).toString('base64'))
    })
  },
})
`

beforeAll(async () => {
  if (!haveRunner) return
  dir = mkdtempSync(path.join(os.tmpdir(), 'voiden-runner-pluginvars-'))
  process.env.HOME = dir
  // A cached runner under a core plugin's id replaces the bundled copy, with no catalogue lookup.
  const extension = path.join(dir, '.voiden', 'extensions', 'voiden-faker')
  mkdirSync(extension, { recursive: true })
  writeFileSync(path.join(extension, 'runner.js'), PROBE)
  writeFileSync(
    path.join(dir, '.voiden', 'plugins.json'),
    JSON.stringify({ installedPlugins: { 'voiden-faker': { name: 'voiden-faker', enabled: true, version: '999.0.0' } } }),
  )
  server = http.createServer((req, res) => {
    received = String(req.headers['x-probe'] ?? '')
    res.end('ok')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  ;({ runVoidFile } = await import('../runner.js'))
  const { loadEnabledPlugins } = await import('../plugins/loader.js')
  activePlugins = await loadEnabledPlugins(false)
})

afterAll(async () => {
  process.env.HOME = realHome
  if (dir) rmSync(dir, { recursive: true, force: true })
  if (server) await new Promise((resolve) => server.close(resolve))
})

describe.skipIf(!haveRunner)('variable substitution offered to plugins', () => {
  it('resolves env, runtime and data variables and leaves unknown ones', async () => {
    const file = path.join(dir, 'probe.void')
    writeFileSync(file, `---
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
    content: "${base}/"
---
\`\`\`
`)

    await runVoidFile(file, {
      env: { HOST_NAME: 'api' },
      runtimeVars: { token: 't0k' },
      data: { user: 'ana' },
      activePlugins,
    })

    expect(Buffer.from(received, 'base64').toString()).toBe('api t0k ana {{MISSING}}')
  })
})
