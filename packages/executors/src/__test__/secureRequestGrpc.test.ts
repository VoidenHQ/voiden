import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executeRequestPipeline, hookRegistry, PipelineStage } from '../index.js'
import { executeSecureRequest, type SecureHttpResult, type SecureRequestAdapter } from '../secureRequest.js'

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')

let server: grpc.Server
let url: string
let calls: any[] = []

beforeAll(async () => {
  const shop = (grpc.loadPackageDefinition(protoLoader.loadSync(join(FIXTURES, 'shop.proto'), { keepCase: true })) as any).shop.v1.Shop
  server = new grpc.Server()
  server.addService(shop.service, {
    GetItem(call: any, callback: any) {
      calls.push({ ...call.request, token: call.metadata.get('authorization')[0], agent: call.metadata.get('accept')[0] })
      if (call.request.id === 'missing') return callback({ code: grpc.status.NOT_FOUND, details: 'no such item' })
      callback(null, { id: call.request.id, name: 'Lamp' })
    },
  } as any)
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) => (e ? reject(e) : resolve(p))))
  url = `grpc://127.0.0.1:${port}`
})

afterAll(() => server.forceShutdown())

const adapter = (extra: Partial<SecureRequestAdapter> = {}): SecureRequestAdapter => ({
  isElectron: false,
  replaceVar: async text => text.replace('{{ID}}', '42').replace('{{TOKEN}}', 't0k'),
  resolveFilePath: async file => join(FIXTURES, file),
  ...extra,
})

const request = (grpcConfig: Record<string, any> = {}, body = '{"id":"{{ID}}"}') => ({
  method: 'GRPC',
  url,
  headers: [{ key: 'authorization', value: 'Bearer {{TOKEN}}', enabled: true }],
  queryParams: [],
  pathParams: [],
  body,
  grpc: { protoFilePath: 'shop.proto', package: 'shop.v1', service: 'Shop', method: 'GetItem', payload: body, ...grpcConfig },
}) as any

describe('a gRPC request in the runner (#727)', () => {
  it('calls the method with the resolved message and metadata', async () => {
    calls = []
    const result = await executeSecureRequest(request(), adapter()) as SecureHttpResult

    expect(calls).toEqual([{ id: '42', token: 'Bearer t0k', agent: undefined }])
    expect(result).toMatchObject({ kind: 'http', ok: true, status: 0, statusText: 'OK', grpcStatus: { code: 0 } })
    expect(JSON.parse(result.body!.toString())).toMatchObject({ id: '42', name: 'Lamp' })
    expect(result.requestMeta).toMatchObject({ method: 'shop.v1.Shop/GetItem', body: '{"id":"42"}' })
    expect(result.connectionCheckOnly).toBeUndefined()
  })

  it.each([
    ['no method is chosen', { method: undefined }],
    ['no proto file is chosen', { protoFilePath: undefined }],
    // Sockets plugin 1.1.10 and older do not pass the message on. Calling the method with an
    // empty one instead would be worse than not calling it.
    ['the plugin does not pass on the message', { payload: undefined }],
  ])('stays a labelled connection check when %s', async (_name, config) => {
    calls = []
    const result = await executeSecureRequest(request(config), adapter()) as SecureHttpResult

    expect(calls).toEqual([])
    expect(result.connectionCheckOnly).toBe('connection check only')
    expect(result.grpcStatus).toBeUndefined()
  })

  it('still hands the request to the UI in the app', async () => {
    expect((await executeSecureRequest(request(), adapter({ isElectron: true }))).kind).toBe('handoff')
  })

  it('fails with the reason when the call cannot be made', async () => {
    const result = await executeSecureRequest(request({ service: 'Store' }), adapter()) as SecureHttpResult
    expect(result).toMatchObject({ ok: false, status: 0 })
    expect(result.error).toContain('was not found in shop.proto')
  })

  it('asks for the transport with the client certificate and the TLS choice of the request', async () => {
    const seen: any[] = []
    await executeSecureRequest(
      { ...request(), metadata: { client_certificate: 'shop', disable_tls_verification: true } },
      adapter({
        resolveClientCertificate: async (target, choice) => { seen.push([target, choice]); return null },
        getGrpcTransport: (target, options) => { seen.push([target, options]); return {} },
      }),
    )
    expect(seen).toEqual([[url, 'shop'], [url, { disableTlsVerification: true }]])
  })
})

describe('the pipeline response of a gRPC call (#727)', () => {
  const run = async (body?: string) => {
    let seen: any
    hookRegistry.registerHook('test', PipelineStage.PostProcessing, (ctx: any) => { seen = ctx.responseState })
    const response = await executeRequestPipeline(request({}, body), {
      request: {
        sendSecure: async (state: any) => {
          const r = await executeSecureRequest(state, adapter()) as SecureHttpResult
          return { ...r, statusCode: r.status, statusMessage: r.statusText }
        },
      },
    }, undefined)
    return { response, seen }
  }

  it('gives assertions the decoded message, the headers and status 0', async () => {
    const { response, seen } = await run()

    expect(seen.status).toBe(0)
    expect(seen.body).toMatchObject({ id: '42', name: 'Lamp' })
    expect(seen.headers).toContainEqual({ key: 'grpc-status', value: '0' })
    expect(response).toMatchObject({ statusCode: 0, statusMessage: 'OK', grpcStatus: { code: 0 }, body: { name: 'Lamp' }, requestBody: '{"id":"42"}' })
    expect(response.bytesContent).toBeGreaterThan(0)
    expect(response.elapsedTime).toBeGreaterThan(0)
  })

  it('still runs the assertions when the server answers with an error status', async () => {
    const { response, seen } = await run('{"id":"missing"}')

    expect(seen).toMatchObject({ status: 5, statusText: 'NOT_FOUND', body: null, error: null })
    expect(response.error).toBeUndefined()
  })
})
