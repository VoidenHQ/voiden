import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { contractAssertions, contractNotes, loadContractSpec, summarizeContract, toContractResult } from '../contract.js'
import { exportToHtml } from '../report/html.js'
import { exportToJunit } from '../report/junit.js'
import { maskSecrets } from '../report/maskSecrets.js'
import type { ContractResult, RunEntry } from '../types.js'

let dir = ''
beforeAll(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'voiden-contract-')) })
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const spec = { openapi: '3.0.3', paths: { '/users': { get: {}, post: {}, parameters: [] }, '/users/{id}': { get: {} } } }
const save = (name: string, content: string) => {
  const file = path.join(dir, name)
  writeFileSync(file, content)
  return file
}

const broken = {
  spec: 'api.yaml',
  passed: false,
  errors: [{ type: 'schema', message: 'Type mismatch at response.body.id', path: 'response.body.id', expected: 'integer', actual: 'string' }],
  warnings: [
    { type: 'extra-field', message: 'Request header not defined in spec: x-a', path: 'request.headers.x-a' },
    { type: 'missing-field', message: 'The response has no body', path: 'response.body' },
  ],
  validatedAgainst: { method: 'GET', path: '/users/{id}' },
}
const entry = (contract?: ContractResult, success = true): RunEntry => ({
  file: 'a.void',
  result: { protocol: 'https', method: 'GET', url: 'https://a.test/users/1', success, status: 200, durationMs: 1, contract, reportEntries: contractAssertions(contract) },
})

describe('loadContractSpec', () => {
  it('reads YAML and JSON, with a BOM too', async () => {
    const json = await loadContractSpec(save('a.json', '\uFEFF' + JSON.stringify(spec)))
    expect(json).toEqual({ name: 'a.json', spec })
    const yaml = await loadContractSpec(save('a.yaml', 'openapi: 3.1.0\npaths:\n  /a:\n    get: {}\n'))
    expect(yaml.spec.paths['/a']).toEqual({ get: {} })
  })

  it.each([
    ['missing.yaml', undefined, /Could not read the --contract spec .*missing\.yaml/],
    ['broken.yaml', 'openapi: 3.0.0\npaths: {a: [', /is not valid YAML or JSON/],
    ['swagger.json', '{"swagger":"2.0","paths":{"/a":{"get":{}}}}', /not an OpenAPI 3 spec \(it is Swagger 2\.0\)/],
    ['other.yaml', 'just text', /not an OpenAPI 3 spec/],
    ['none.json', '{"openapi":"3.0.0","paths":{}}', /has no endpoints/],
  ])('rejects %s', async (name, content, message) => {
    const file = content === undefined ? path.join(dir, name) : save(name, content)
    await expect(loadContractSpec(file)).rejects.toThrow(message)
  })
})

describe('violations', () => {
  it('fail the request only when enforced', () => {
    expect(contractAssertions(toContractResult(broken, false))).toEqual([])
    expect(contractAssertions(toContractResult(broken, true))).toEqual([
      { type: 'assertion', message: 'Contract: Type mismatch at response.body.id', passed: false, expected: 'integer', actual: 'string', path: 'response.body.id' },
    ])
  })

  it('are notes otherwise, without the differences in what the request sent', () => {
    expect(contractNotes(toContractResult(broken, false))).toEqual([
      { level: 'violation', message: 'Type mismatch at response.body.id (expected integer, got string)' },
      { level: 'warning', message: 'The response has no body' },
    ])
    expect(contractNotes(toContractResult(broken, true))).toEqual([{ level: 'warning', message: 'The response has no body' }])
  })

  it('a request that is not in the spec is a warning, even when enforced', () => {
    const result = toContractResult({ ...broken, notInSpec: true, warnings: [] }, true)
    expect(result).toMatchObject({ status: 'not-in-spec', violations: [] })
    expect(result?.endpoint).toBeUndefined()
    expect(contractAssertions(result)).toEqual([])
  })

  it('a linked spec that cannot be loaded fails the request when enforced', () => {
    const result = toContractResult({ spec: 'gone.yaml', error: 'Could not load it' }, true)
    expect(contractAssertions(result)).toMatchObject([{ passed: false, message: 'Contract: Could not load it' }])
  })
})

describe('secrets', () => {
  it('hides the value a violation found in a secret field, however short', () => {
    const outcome = {
      ...broken,
      errors: [
        { message: 'String does not match pattern at response.body.users[0].password', path: 'response.body.users[0].password', expected: '^x', actual: 'abc12' },
        { message: 'Value not in enum at response.body.pin', path: 'response.body.pin', expected: [1], actual: 4321 },
        { message: 'Type mismatch at response.body.id', path: 'response.body.id', expected: 'integer', actual: 'string' },
      ],
    }
    for (const enforced of [false, true]) {
      const run = entry(toContractResult(outcome, enforced))
      run.result.secretNames = ['pin']
      const text = JSON.stringify(maskSecrets([run]))
      expect(text).not.toMatch(/abc12|4321/)
      expect(text).toContain('"actual":"string"')
    }
  })

  it('leaves the query and credentials of a spec URL out of its name', async () => {
    const server = http.createServer((req, res) => { res.statusCode = req.url === '/api.json?token=t0k' ? 200 : 404; res.end(JSON.stringify(spec)) })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    try {
      expect((await loadContractSpec(`${base}/api.json?token=t0k`)).name).toBe(`${base}/api.json`)
      const error = await loadContractSpec(`${base}/other.json?token=t0k`).catch((err) => err.message)
      expect(error).toMatch(/other\.json: HTTP 404/)
      expect(error).not.toContain('t0k')
    } finally {
      server.close()
    }
  })
})

describe('summarizeContract', () => {
  it('counts requests and lists the endpoints none of them tested', () => {
    const results = [
      entry(toContractResult(broken, false)),
      entry(toContractResult({ ...broken, passed: true, errors: [] }, false)),
      entry(toContractResult({ ...broken, notInSpec: true }, false)),
      entry(),
    ]
    expect(summarizeContract(results, { name: 'api.yaml', spec })).toEqual({
      spec: 'api.yaml', checked: 2, failed: 1, notChecked: 0, notInSpec: 1,
      coverage: { total: 3, covered: 1, uncovered: ['GET /users', 'POST /users'] },
    })
  })

  it('counts the endpoints of a path that is a $ref', () => {
    const spec = { paths: { '/a~b': { $ref: '#/components/pathItems/A~1x' } }, components: { pathItems: { 'A/x': { get: {} } } } }
    expect(summarizeContract([], { name: 'api.yaml', spec })?.coverage).toEqual({ total: 1, covered: 0, uncovered: ['GET /a~b'] })
  })

  it('has no coverage for linked specs, and is absent when nothing was checked', () => {
    expect(summarizeContract([entry(toContractResult(broken, false))])).toEqual({ checked: 1, failed: 1, notChecked: 0, notInSpec: 0 })
    expect(summarizeContract([entry()])).toBeUndefined()
  })
})

describe('reports', () => {
  const junit = (e: RunEntry) => readFileSync(exportToJunit([e], path.join(dir, 'r.xml')), 'utf-8')

  it('JUnit: a failure when enforced, otherwise output of a passing test', () => {
    const failing = junit(entry(toContractResult(broken, true), false))
    expect(failing).toContain('failures="1"')
    expect(failing).toContain('Contract: Type mismatch at response.body.id')
    const passing = junit(entry(toContractResult(broken, false)))
    expect(passing).toContain('failures="0"')
    expect(passing).toContain('<system-out>Contract violation: Type mismatch at response.body.id (expected integer, got string)')
    expect(junit(entry())).not.toContain('system-out')
  })

  it('HTML: violations and untested endpoints, escaped', () => {
    const results = [entry(toContractResult({ ...broken, spec: '<b>.yaml' }, false))]
    const html = readFileSync(exportToHtml(results, 1, path.join(dir, 'r.html'), summarizeContract(results, { name: '<b>.yaml', spec })), 'utf-8')
    expect(html).toContain('Type mismatch at response.body.id')
    expect(html).toContain('1 of 3 endpoints tested')
    expect(html).toContain('POST /users')
    expect(html).not.toContain('<b>.yaml')
  })
})

// Sends real requests, so it needs the bundled REST runner. A stand-in for the openapi-import
// plugin reports the outcome, so only what the runner does with it is tested here.
const haveRunner = existsSync(path.resolve(__dirname, '../../bundled-runners/voiden-rest-api-runner.js'))

describe.skipIf(!haveRunner)('a run with a contract', () => {
  const realHome = process.env.HOME
  let server: http.Server
  let runVoidFile: typeof import('../runner.js').runVoidFile
  let activePlugins: string[] = []
  let file = ''

  beforeAll(async () => {
    process.env.HOME = dir
    const extension = path.join(dir, '.voiden', 'extensions', 'voiden-faker')
    mkdirSync(extension, { recursive: true })
    writeFileSync(path.join(extension, 'runner.js'), `
exports.default = (context) => ({
  onload() {
    let contract
    context.pipeline.registerHook('pre-processing', ({ editor }) => { contract = editor.__cliContract })
    context.pipeline.registerHook('post-processing', ({ responseState }) => {
      if (contract.spec) responseState.metadata.openAPIValidation = { spec: contract.name, ...contract.spec.outcome }
    })
  },
})`)
    writeFileSync(path.join(dir, '.voiden', 'plugins.json'),
      JSON.stringify({ installedPlugins: { 'voiden-faker': { name: 'voiden-faker', enabled: true, version: '999.0.0' } } }))
    server = http.createServer((req, res) => {
      res.writeHead(req.url === '/500' ? 500 : 200, { 'content-type': 'application/json' })
      res.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    file = save('two.void', ['/200', '/500'].map((url, i) => `${i ? '```void\n---\ntype: request-separator\n---\n```\n\n' : ''}\`\`\`void
---
type: request
content:
  - type: method
    content: GET
  - type: url
    content: "${base}${url}"
---
\`\`\`
`).join('\n'))
    ;({ runVoidFile } = await import('../runner.js'))
    const { loadEnabledPlugins } = await import('../plugins/loader.js')
    activePlugins = await loadEnabledPlugins(false)
  })
  afterAll(async () => {
    process.env.HOME = realHome
    await new Promise((resolve) => server?.close(resolve))
  })

  const outcomes = async (outcome: object | undefined, failOnContract?: boolean) => {
    const contract = outcome && { name: 'api.yaml', spec: { outcome } }
    const { results } = await runVoidFile(file, { activePlugins, contract, failOnContract })
    return results.map(({ result }) => [result.success, result.contract?.status])
  }

  it('passes or fails each request', async () => {
    expect(await outcomes(undefined)).toEqual([[true, undefined], [false, undefined]])
    expect(await outcomes(broken)).toEqual([[true, 'failed'], [false, 'failed']])
    expect(await outcomes(broken, true)).toEqual([[false, 'failed'], [false, 'failed']])
  })

  it('a kept contract does not turn a 500 into a success', async () => {
    expect(await outcomes({ ...broken, passed: true, errors: [] }, true)).toEqual([[true, 'passed'], [false, 'passed']])
  })
})
