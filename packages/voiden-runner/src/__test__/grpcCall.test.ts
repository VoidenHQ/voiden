import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { hookRegistry, PipelineStage, requestOrchestrator } from '@voiden/executors'
import { createCliElectron } from '../cliElectron.js'
import { resolveCliGrpcTransport } from '../dispatcher.js'
import { printRequestResult } from '../cliPrint.js'
import { runVoidFile } from '../runner.js'

const PROTO = `syntax = "proto3";
package demo;
service Greeter {
  rpc Hello (Name) returns (Greeting);
  rpc Count (Name) returns (stream Greeting);
}
message Name { string name = 1; }
message Greeting { string text = 1; }
`

let dir = ''
let server: grpc.Server
let port = 0
let names: string[] = []

const block = (type: string, attrs: object, content?: unknown) =>
  '```void\n---\n' + JSON.stringify({ type, attrs, ...(content ? { content } : {}) }) + '\n---\n```\n'

function voidFile(name: string, ...sections: string[]): string {
  const file = path.join(dir, name)
  writeFileSync(file, `---\nversion: 2.0.0\ngeneratedBy: test\n---\n\n${sections.join('\n' + block('request-separator', {}) + '\n')}`)
  return file
}

const socket = (method: string, body: string, url = `grpc://127.0.0.1:${port}`) =>
  block('socket-request', {}, [
    { type: 'surl', content: url },
    { type: 'proto', attrs: { filePath: 'protos/demo.proto', packageName: 'demo', selectedService: 'Greeter', selectedMethod: method } },
  ]) + block('json_body', { body })

let assertions: Array<(state: any) => boolean> = []

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'voiden-grpc-'))
  mkdirSync(path.join(dir, 'protos'))
  writeFileSync(path.join(dir, 'protos/demo.proto'), PROTO)
  const demo = (grpc.loadPackageDefinition(protoLoader.loadSync(path.join(dir, 'protos/demo.proto'))) as any).demo
  server = new grpc.Server()
  server.addService(demo.Greeter.service, {
    Hello(call: any, callback: any) {
      names.push(call.request.name)
      if (call.request.name === 'nobody') return callback({ code: grpc.status.NOT_FOUND, details: 'nobody is not here' })
      callback(null, { text: `Hello ${call.request.name}` })
    },
    Count(call: any) {
      for (const n of [1, 2, 3]) call.write({ text: `${call.request.name} ${n}` })
      call.end()
    },
  } as any)
  port = await new Promise<number>((resolve, reject) =>
    server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) => (e ? reject(e) : resolve(p))))

  // What the sockets plugin builds from the blocks.
  requestOrchestrator.onBuildRequest(async (request: any, editor: any) => {
    const blocks: any[] = editor.getJSON().content
    const content = blocks.find(b => b.type === 'socket-request').content
    const { filePath, packageName, selectedService, selectedMethod } = content.find((n: any) => n.type === 'proto').attrs
    const body = blocks.find(b => b.type === 'json_body')?.attrs.body ?? ''
    return {
      ...request, method: 'GRPC', url: content.find((n: any) => n.type === 'surl').content, headers: [], queryParams: [], pathParams: [], body,
      grpc: { protoFilePath: filePath, package: packageName, service: selectedService, method: selectedMethod, payload: body },
    }
  })
  hookRegistry.registerHook('test', PipelineStage.PostProcessing, (ctx: any) => {
    if (!assertions.length) return
    ctx.responseState.metadata.reportEntries = assertions.map(check => ({ type: 'assertion', message: 'check', passed: check(ctx.responseState) }))
  })
})

beforeEach(() => { assertions = []; names = [] })
afterEach(() => vi.restoreAllMocks())
afterAll(() => {
  server.forceShutdown()
  rmSync(dir, { recursive: true, force: true })
})

const run = async (file: string, options: object = {}) =>
  (await runVoidFile(file, { projectRoot: dir, activePlugins: [], network: { noProxy: '*' }, ...options })).results.map(r => r.result)

describe('running a gRPC request (#727)', () => {
  it('passes with the answer of the method', async () => {
    const [result] = await run(voidFile('ok.void', socket('Hello', '{"name":"{{WHO}}"}')), { env: { WHO: 'Ana' } })

    expect(names).toEqual(['Ana'])
    expect(result).toMatchObject({ success: true, status: 0, statusText: 'OK', protocol: 'grpc', method: 'demo.Greeter/Hello', requestBody: '{"name":"Ana"}' })
    expect(JSON.parse(result.body!)).toEqual({ text: 'Hello Ana' })
    expect(result.responseHeaders).toMatchObject({ 'grpc-status': '0' })
    expect(result.connectionCheckOnly).toBeUndefined()
  })

  it('calls the method when the whole URL is a variable', async () => {
    const file = voidFile('variable.void', socket('Hello', '{"name":"Ana"}', '{{HOST}}'))
    const [result] = await run(file, { env: { HOST: `grpc://127.0.0.1:${port}` } })

    expect(result).toMatchObject({ success: true, status: 0, statusText: 'OK', protocol: 'grpc' })
    expect(JSON.parse(result.body!)).toEqual({ text: 'Hello Ana' })
  })

  it.each(['{{HOST}}', undefined])('labels a connection check and shows its report (URL %s)', async url => {
    const file = voidFile('check.void', socket('', '', url))
    const [result] = await run(file, { env: { HOST: `grpc://127.0.0.1:${port}` } })

    expect(result).toMatchObject({ success: true, status: 200, connectionCheckOnly: 'connection check only' })
    expect(JSON.parse(result.body!)).toMatchObject({ connected: true, connectionCheckOnly: 'connection check only' })
    expect(result.responseHeaders).toEqual({ 'content-type': 'application/json' })
  })

  it('fails on an error status and says why', async () => {
    const [result] = await run(voidFile('missing.void', socket('Hello', '{"name":"nobody"}')))
    expect(result).toMatchObject({ success: false, status: 5, statusText: 'NOT_FOUND', error: 'NOT_FOUND: nobody is not here' })
  })

  it('passes on an error status that the assertions expect', async () => {
    assertions = [state => state.status === 5]
    const [result] = await run(voidFile('expected.void', socket('Hello', '{"name":"nobody"}')))
    expect(result.success).toBe(true)
    expect(result.error).toBeUndefined()
  })

  it('fails on status 0 when an assertion fails', async () => {
    assertions = [state => state.body.text === 'Bye']
    const [result] = await run(voidFile('wrong.void', socket('Hello', '{"name":"Ana"}')))
    expect(result).toMatchObject({ success: false, status: 0 })
    expect(result.error).toBeUndefined()
  })

  it('returns a server stream as a list', async () => {
    const [result] = await run(voidFile('stream.void', socket('Count', '{"name":"n"}')))
    expect(JSON.parse(result.body!)).toEqual([{ text: 'n 1' }, { text: 'n 2' }, { text: 'n 3' }])
  })

  it('captures values, status 0 included, for the next request', async () => {
    const capture = block('runtime-variables', {}, [{ type: 'table', rows: [
      { attrs: { disabled: false }, row: ['greeting', '{{$res.body.text}}'] },
      { attrs: { disabled: false }, row: ['code', '{{$res.status}}'] },
    ] }])
    const results = await run(voidFile('chain.void',
      socket('Hello', '{"name":"Ana"}') + capture,
      socket('Hello', '{"name":"{{process.greeting}}/{{process.code}}"}')))

    expect(names).toEqual(['Ana', 'Hello Ana/0'])
    expect(results.map(r => r.success)).toEqual([true, true])
  })

  it('fails when nothing listens, without a gRPC status', async () => {
    const [result] = await run(voidFile('down.void', socket('Hello', '{}', 'grpc://127.0.0.1:1')))
    expect(result.success).toBe(false)
    expect(result.status).toBeUndefined()
    expect(result.error).toContain('ECONNREFUSED')
  })

  it('prints the method and the status, without the connection check note', async () => {
    const [result] = await run(voidFile('print.void', socket('Hello', '{"name":"Ana"}')))
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args) => { lines.push(args.join(' ')) })
    printRequestResult(result, 'print.void', 1, 1, false, false, false)

    const output = lines.join('\n')
    expect(output).toContain('demo.Greeter/Hello')
    expect(output).toContain('0 OK')
    expect(output).not.toContain('not called')
  })

  it('tunnels through the proxy of --proxy, with its password', async () => {
    const seen: Array<[string | undefined, string | undefined]> = []
    const proxy = http.createServer()
    proxy.on('connect', (req, client, head) => {
      seen.push([req.url, req.headers['proxy-authorization']])
      const upstream = net.connect(port, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 OK\r\n\r\n')
        upstream.write(head)
        upstream.pipe(client).pipe(upstream)
      })
      upstream.on('error', () => client.destroy())
      client.on('error', () => upstream.destroy())
    })
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
    const [result] = await run(voidFile('proxy.void', socket('Hello', '{"name":"Ana"}', `grpc://greeter.test:${port}`)), {
      network: { proxy: `http://me:p%40ss@127.0.0.1:${(proxy.address() as net.AddressInfo).port}` },
    })
    proxy.close()

    expect(result.success).toBe(true)
    expect(seen).toEqual([[`greeter.test:${port}`, `Basic ${Buffer.from('me:p@ss').toString('base64')}`]])
  })

  it('stops at the timeout of the run', async () => {
    const { request } = createCliElectron({}, {}, dir, { timeoutMs: 1, noProxy: '*' })
    const response = await request.sendSecure({
      method: 'GRPC', url: `grpc://127.0.0.1:${port}`, headers: [], queryParams: [], pathParams: [], body: '{}',
      grpc: { protoFilePath: '/protos/demo.proto', package: 'demo', service: 'Greeter', method: 'Hello', payload: '{}' },
    } as any)
    expect(response.error).toMatch(/timed out after 1ms/)
  })
})

describe('resolveCliGrpcTransport', () => {
  it('uses the HTTPS proxy settings for grpcs and the HTTP ones for grpc', () => {
    const env = { HTTPS_PROXY: 'http://secure:1', HTTP_PROXY: 'http://plain:2', NO_PROXY: 'skip.test' }
    expect(resolveCliGrpcTransport('grpcs://a.test', undefined, env).proxy).toEqual({ address: 'secure:1' })
    expect(resolveCliGrpcTransport('grpc://a.test', undefined, env).proxy).toEqual({ address: 'plain:2' })
    expect(resolveCliGrpcTransport('grpc://skip.test:50051', undefined, env).proxy).toBeUndefined()
  })

  it('follows --insecure, and lets the request override it', () => {
    expect(resolveCliGrpcTransport('grpcs://a.test', { insecure: true }, {}).disableTlsVerification).toBe(true)
    expect(resolveCliGrpcTransport('grpcs://a.test', { insecure: true }, {}, { disableTlsVerification: false }).disableTlsVerification).toBe(false)
  })

  it('refuses an https:// proxy instead of silently connecting directly', () => {
    expect(() => resolveCliGrpcTransport('grpcs://a.test', { proxy: 'https://p.test' }, {})).toThrow(/http:\/\/ proxy/)
  })
})
