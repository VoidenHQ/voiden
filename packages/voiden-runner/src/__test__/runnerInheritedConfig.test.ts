import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { requestOrchestrator } from '@voiden/executors'
import { runVoidFile } from '../runner.js'

// Exercises runVoidFile with a tiny in-test request handler, so the test needs no bundled plugin runner.
let server: http.Server
let base = ''
let root = ''
const received: Array<{ url?: string; headers: http.IncomingHttpHeaders }> = []

const block = (type: string, attrs: string, body = '') => `\`\`\`void
---
type: ${type}
${attrs}${body}---
\`\`\`
`

const headersTable = (rows: Array<[string, string]>) => block('headers-table', 'content:\n  - type: table\n    rows:\n', rows
  .map(([k, v]) => `      - row: [${k}, ${v}]\n`)
  .join(''))

const request = (url: string, extra = '') => block('request', `content:\n  - type: method\n    content: GET\n  - type: url\n    content: "${url}"\n`) + extra

function cellText(cell: any): string {
  return String(cell?.content?.[0]?.content?.[0]?.text ?? '')
}

function rowsOf(blocks: any[], type: string): Array<{ key: string; value: string }> {
  return blocks.filter((b) => b.type === type).flatMap((b) => b.content ?? []).flatMap((t: any) => t.content ?? [])
    .map((row: any) => [cellText(row.content?.[0]), cellText(row.content?.[1])] as const)
    .filter(([key]) => key)
    .map(([key, value]) => ({ key, value }))
}

beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'voiden-runner-inherited-'))
  server = http.createServer((req, res) => {
    received.push({ url: req.url, headers: req.headers })
    res.setHeader('content-type', 'application/json')
    res.end('{}')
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
    const headers = rowsOf(blocks, 'headers-table').map((r) => ({ ...r, enabled: true }))
    // Mirrors plugins that read the first auth block (voiden-advanced-auth).
    const auth = blocks.find((b: any) => b.type === 'auth')
    if (auth?.attrs?.authType === 'bearer') {
      const token = rowsOf([auth], 'auth').find((r) => r.key === 'token')?.value
      if (token) headers.push({ key: 'Authorization', value: `Bearer ${token}`, enabled: true })
    }
    return { method, url, headers, queryParams: [], pathParams: [], metadata: {} }
  })
})

afterAll(async () => {
  requestOrchestrator.clear()
  if (server) await new Promise((resolve) => server.close(resolve))
  if (root) rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  received.length = 0
})

describe('inherited settings in the runner', () => {
  it('applies ancestor .voiden-inherited.void blocks, closest ancestor first, local blocks winning', async () => {
    const apiDir = path.join(root, 'api')
    const usersDir = path.join(apiDir, 'users')
    mkdirSync(usersDir, { recursive: true })
    writeFileSync(path.join(root, '.voiden-inherited.void'), headersTable([['X-Root', 'root']]))
    writeFileSync(path.join(apiDir, '.voiden-inherited.void'), headersTable([['X-Api', 'api']]))

    const child = path.join(usersDir, 'list.void')
    writeFileSync(child, request(base + '/users'))

    const localChild = path.join(usersDir, 'local.void')
    writeFileSync(localChild, request(base + '/users/local', headersTable([['X-Local', 'local']])))

    const run = await runVoidFile(child, { activePlugins: [], projectRoot: root })
    expect(run.results[0].result.success).toBe(true)
    expect(received[0].headers['x-api']).toBe('api')
    // api/ claims headers-table before root does, so root's headers-table is not added
    expect(received[0].headers['x-root']).toBeUndefined()

    const localRun = await runVoidFile(localChild, { activePlugins: [], projectRoot: root })
    expect(localRun.results[0].result.success).toBe(true)
    expect(received[1].headers['x-local']).toBe('local')
    expect(received[1].headers['x-api']).toBeUndefined()
  })

  it('uses root inherited blocks when no closer ancestor overrides them', async () => {
    const dir = path.join(root, 'simple')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(root, '.voiden-inherited.void'), headersTable([['X-Root-2', 'yes']]))
    const file = path.join(dir, 'request.void')
    writeFileSync(file, request(base + '/simple'))

    await runVoidFile(file, { activePlugins: [], projectRoot: root })
    expect(received[0].headers['x-root-2']).toBe('yes')
  })

  it('applies an inherited auth block when the local auth is inherit/none', async () => {
    const dir = path.join(root, 'auth')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(root, '.voiden-inherited.void'), block('auth', 'attrs:\n  authType: bearer\ncontent:\n  - type: table\n    rows:\n      - row: [token, root-token]\n'))
    for (const [name, authType] of [['inherit.void', 'inherit'], ['none.void', 'none']] as const) {
      writeFileSync(path.join(dir, name), request(base + `/auth/${authType}`, block('auth', `attrs:\n  authType: ${authType}\n`)))
    }
    writeFileSync(path.join(dir, 'local.void'), request(base + '/auth/local',
      block('auth', 'attrs:\n  authType: bearer\ncontent:\n  - type: table\n    rows:\n      - row: [token, local-token]\n')))

    await runVoidFile(path.join(dir, 'inherit.void'), { activePlugins: [], projectRoot: root })
    await runVoidFile(path.join(dir, 'none.void'), { activePlugins: [], projectRoot: root })
    await runVoidFile(path.join(dir, 'local.void'), { activePlugins: [], projectRoot: root })

    expect(received[0].headers.authorization).toBe('Bearer root-token')
    expect(received[1].headers.authorization).toBe('Bearer root-token')
    expect(received[2].headers.authorization).toBe('Bearer local-token')
  })
})

describe('runner discovery skips inherited config files', () => {
  it('does not treat .voiden-inherited.void as a request to run', async () => {
    const { collectVoidFiles, resolveFiles } = await import('../discovery.js')
    const dir = path.join(root, 'discover')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, '.voiden-inherited.void'), headersTable([['X-Test', '1']]))
    writeFileSync(path.join(dir, 'one.void'), request(base + '/one'))

    const files = await collectVoidFiles(dir)
    expect(files.map((f) => path.basename(f))).toEqual(['one.void'])
    const resolved = await resolveFiles([path.join(dir, '*')])
    expect(resolved.map((f) => path.basename(f))).toEqual(['one.void'])
  })
})
