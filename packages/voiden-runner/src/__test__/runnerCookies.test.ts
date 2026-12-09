import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MemoryJar } from '@voiden/executors'

// These run whole .void files through the real REST and scripting runners, so they need the
// bundled runners (`yarn build`). Without them the tests are skipped.
const bundled = path.resolve(__dirname, '../../bundled-runners')
const haveRunners = ['voiden-rest-api-runner.js', 'voiden-scripting-runner.js'].every((f) => existsSync(path.join(bundled, f)))

let base = ''
let server: http.Server
let dir = ''
let activePlugins: string[] = []
// Loaded in beforeAll, after HOME points at an empty folder: the runner reads ~/.voiden when it is imported.
let runVoidFile: typeof import('../runner.js').runVoidFile
const realHome = process.env.HOME

// /login sets a session cookie; /me echoes the Cookie header it received.
beforeAll(async () => {
  if (!haveRunners) return
  dir = mkdtempSync(path.join(os.tmpdir(), 'voiden-runner-cookies-'))
  // An empty home, so a runner cached in ~/.voiden/extensions cannot stand in for the bundled one.
  process.env.HOME = dir
  server = http.createServer((req, res) => {
    if (req.url === '/login') {
      res.setHeader('Set-Cookie', 'sid=abc123; Path=/')
      res.end('ok')
      return
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ cookie: req.headers.cookie ?? '' }))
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

// A request whose pre-request script logs in with voiden.sendRequest(), then checks what the
// main request carried.
function voidFile(name: string, { jarOff = false } = {}): string {
  const file = path.join(dir, name)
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
    content: "${base}/me"
---
\`\`\`

\`\`\`void
---
type: pre_script
attrs:
  language: javascript
  body: |-
    await voiden.sendRequest("${base}/login");
---
\`\`\`

\`\`\`void
---
type: post_script
attrs:
  language: javascript
  body: |-
    voiden.log("cookie:" + voiden.response.body.cookie);
---
\`\`\`
${jarOff ? `
\`\`\`void
---
type: options-table
content:
  - type: table
    rows:
      - attrs:
          disabled: false
        row:
          - cookie_jar
          - "false"
---
\`\`\`
` : ''}`)
  return file
}

const cookieSeenByMainRequest = (run: Awaited<ReturnType<typeof import('../runner.js').runVoidFile>>): string | undefined =>
  run.results[0].result.reportEntries?.map((e) => e.message).find((m) => m.startsWith('cookie:'))

describe.skipIf(!haveRunners)('voiden.sendRequest() cookies through the runner', () => {
  it('passes the login cookie to the main request and keeps it in the jar', async () => {
    const jar = new MemoryJar()
    const run = await runVoidFile(voidFile('on.void'), { activePlugins, runtimeVars: {}, cookieJar: jar })
    expect(cookieSeenByMainRequest(run)).toBe('cookie:sid=abc123')
    expect(jar.list().map((c) => c.name)).toEqual(['sid'])
  })

  it('uses a jar of its own for the run when none is given', async () => {
    const run = await runVoidFile(voidFile('default.void'), { activePlugins, runtimeVars: {} })
    expect(cookieSeenByMainRequest(run)).toBe('cookie:sid=abc123')
  })

  it('uses no cookies when the request has cookie_jar: false', async () => {
    const jar = new MemoryJar()
    const run = await runVoidFile(voidFile('off.void', { jarOff: true }), { activePlugins, runtimeVars: {}, cookieJar: jar })
    expect(cookieSeenByMainRequest(run)).toBe('cookie:')
    expect(jar.list()).toEqual([])
  })

  it('uses no cookies when the jar is off for the run (--no-cookies, or the project switch)', async () => {
    const run = await runVoidFile(voidFile('none.void'), { activePlugins, runtimeVars: {}, cookieJar: false })
    expect(cookieSeenByMainRequest(run)).toBe('cookie:')
  })
})
