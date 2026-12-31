import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { callGrpc, parseGrpcMessages, type GrpcCallRequest } from '../grpcCall.js'

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
const SHOP = join(FIXTURES, 'shop.proto')
const NO_PACKAGE = join(FIXTURES, 'nopackage.proto')

let server: grpc.Server
let url: string
let lastMetadata: grpc.Metadata
let lastRequests: any[]
let cancelled = 0

const load = (path: string) =>
  grpc.loadPackageDefinition(protoLoader.loadSync(path, { keepCase: true, longs: String, enums: String })) as any

function item(id: string) {
  return { id, name: `Item ${id}`, price: { currency: 'EUR', units: '5' } }
}

const shop = {
  GetItem(call: any, callback: any) {
    lastMetadata = call.metadata
    lastRequests = [call.request]
    const { id } = call.request
    if (id === 'missing') {
      const trailers = new grpc.Metadata()
      trailers.set('reason', 'gone')
      return callback({ code: grpc.status.NOT_FOUND, details: 'no item "missing"', metadata: trailers })
    }
    if (id === 'down') return callback({ code: grpc.status.UNAVAILABLE, details: 'maintenance' })
    if (id === 'slow') { call.on('cancelled', () => { cancelled++ }); return }
    const head = new grpc.Metadata()
    head.set('x-served-by', 'test')
    head.set('sig-bin', Buffer.from([0, 255]))
    call.sendMetadata(head)
    const trailers = new grpc.Metadata()
    trailers.set('x-cost', '3')
    callback(null, item(id), trailers)
  },
  async ListItems(call: any) {
    const { id, count } = call.request
    for (let i = 1; i <= count; i++) {
      if (!call.write(item(String(i)))) await new Promise(resolve => call.once('drain', resolve))
    }
    if (id === 'fail') return call.emit('error', { code: grpc.status.ABORTED, details: 'stopped half way' })
    if (id === 'open') { call.on('cancelled', () => { cancelled++ }); return }
    call.end()
  },
  SumItems(call: any, callback: any) {
    const ids: string[] = []
    call.on('data', (m: any) => ids.push(m.id))
    call.on('end', () => callback(null, item(ids.join('+'))))
  },
  Chat(call: any) {
    call.on('data', (m: any) => call.write(item(m.id)))
    call.on('end', () => call.end())
  },
  Echo(call: any, callback: any) {
    lastRequests = [call.request]
    callback(null, call.request)
  },
}

beforeAll(async () => {
  server = new grpc.Server()
  server.addService(load(SHOP).shop.v1.Shop.service, shop as any)
  server.addService(load(NO_PACKAGE).Pinger.service, { Ping: (_: any, callback: any) => callback(null, {}) })
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) => (e ? reject(e) : resolve(p))))
  url = `grpc://127.0.0.1:${port}`
})

afterAll(() => server.forceShutdown())

const call = (method: string, body: unknown, extra: Partial<GrpcCallRequest> = {}) => callGrpc({
  protocol: 'grpc',
  url,
  protoFilePath: SHOP,
  package: 'shop.v1',
  service: 'Shop',
  method,
  body: typeof body === 'string' ? body : JSON.stringify(body),
  metadata: {},
  ...extra,
})

describe('a unary gRPC call (#727)', () => {
  it('calls the method and returns the decoded answer', async () => {
    const result = await call('GetItem', { id: '7' })

    expect(result.error).toBeUndefined()
    expect(result.connected).toBe(true)
    expect(result.grpcStatus).toEqual({ code: 0, name: 'OK', message: '' })
    expect(result.body).toEqual({ id: '7', name: 'Item 7', price: { currency: 'EUR', units: '5' } })
    expect(result.path).toBe('shop.v1.Shop/GetItem')
    expect(lastRequests).toEqual([{ id: '7' }])
  })

  it('sends metadata, and decodes a -bin value from base64', async () => {
    await call('GetItem', { id: '1' }, { metadata: { Authorization: 'Bearer t', 'trace-bin': 'AP8=' } })

    expect(lastMetadata.get('authorization')).toEqual(['Bearer t'])
    expect(lastMetadata.get('trace-bin')).toEqual([Buffer.from([0, 255])])
  })

  it('leaves out headers that only mean something to HTTP/1', async () => {
    const result = await call('GetItem', { id: '1' }, {
      metadata: { Connection: 'keep-alive', Host: 'x', 'Content-Type': 'application/json', 'Content-Length': '3', 'Transfer-Encoding': 'chunked', TE: 'gzip', 'x-ok': '1' },
    })

    expect(result.grpcStatus?.code).toBe(0)
    expect(lastMetadata.get('x-ok')).toEqual(['1'])
  })

  it('names the metadata key that gRPC does not accept', async () => {
    const result = await call('GetItem', { id: '1' }, { metadata: { 'bad key': '1' } })

    expect(result.error).toContain('bad key')
    expect(result.grpcStatus).toBeUndefined()
  })

  it('returns response metadata, trailers and the status as headers', async () => {
    const headers = Object.fromEntries((await call('GetItem', { id: '1' })).headers)

    expect(headers).toMatchObject({ 'x-served-by': 'test', 'sig-bin': 'AP8=', 'x-cost': '3', 'grpc-status': '0' })
  })

  it('reports an error status with its message, not as a transport error', async () => {
    const result = await call('GetItem', { id: 'missing' })

    expect(result.connected).toBe(true)
    expect(result.error).toBeUndefined()
    expect(result.grpcStatus).toEqual({ code: 5, name: 'NOT_FOUND', message: 'no item "missing"' })
    expect(Object.fromEntries(result.headers)).toMatchObject({
      'grpc-status': '5', 'grpc-message': 'no item "missing"', reason: 'gone',
    })
  })

  it('keeps a server that answers UNAVAILABLE apart from a server that is not there', async () => {
    const answered = await call('GetItem', { id: 'down' })
    expect(answered.grpcStatus).toEqual({ code: 14, name: 'UNAVAILABLE', message: 'maintenance' })
    expect(answered.error).toBeUndefined()

    const absent = await call('GetItem', { id: '1' }, { url: 'grpc://127.0.0.1:1' })
    expect(absent.connected).toBe(false)
    expect(absent.grpcStatus).toBeUndefined()
    expect(absent.error).toContain('ECONNREFUSED')
  })

  it('fails when the server does not have the method', async () => {
    const result = await call('Ping', '', { protoFilePath: NO_PACKAGE, package: '', service: 'Pinger' })
    expect(result.grpcStatus?.code).toBe(0)

    server.unregister('/Pinger/Ping')
    const gone = await call('Ping', '', { protoFilePath: NO_PACKAGE, package: '', service: 'Pinger' })
    expect(gone.grpcStatus?.name).toBe('UNIMPLEMENTED')
  })

  it('stops at the timeout and cancels the call on the server', async () => {
    cancelled = 0
    const result = await call('GetItem', { id: 'slow' }, { timeoutMs: 200 })

    expect(result.error).toBe('Request timed out after 200ms')
    expect(result.grpcStatus?.name).toBe('DEADLINE_EXCEEDED')
    await expect.poll(() => cancelled).toBe(1)
  })

  it('stops when the run is aborted', async () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 100)
    const result = await call('GetItem', { id: 'slow' }, { signal: controller.signal })

    expect(result.error).toBe('Request aborted')
  })

  it('round-trips every kind of field without losing digits', async () => {
    const result = await call('Echo', `{
      // comments are allowed, as in a REST JSON body
      "big": 9007199254740993, "raw": "AP8=", "color": "RED", "tags": ["a", "http://x"], /* note */
      "stock": {"x": 2}, "company": "Acme", "at": {"seconds": 1}, "ratio": 1.5, "on": true, "snake_name": "s"
    }`)

    expect(result.body).toMatchObject({
      big: '9007199254740993', raw: 'AP8=', color: 'RED', tags: ['a', 'http://x'], stock: { x: 2 },
      company: 'Acme', owner: 'company', at: { seconds: '1', nanos: 0 }, ratio: 1.5, on: true, snake_name: 's',
    })
  })
})

describe('streaming gRPC calls (#727)', () => {
  it('collects every message of a server stream, in order', async () => {
    const result = await call('ListItems', { id: 'x', count: 2000 })

    expect(result.grpcStatus?.code).toBe(0)
    expect((result.body as any[]).map(m => m.id)).toEqual(Array.from({ length: 2000 }, (_, i) => String(i + 1)))
  })

  it('returns an empty list for a stream with no messages', async () => {
    expect((await call('ListItems', { count: 0 })).body).toEqual([])
  })

  it('keeps the messages received before the stream failed', async () => {
    const result = await call('ListItems', { id: 'fail', count: 3 })

    expect(result.grpcStatus).toEqual({ code: 10, name: 'ABORTED', message: 'stopped half way' })
    expect(result.body).toHaveLength(3)
  })

  it('keeps the messages received before the timeout', async () => {
    const result = await call('ListItems', { id: 'open', count: 2 }, { timeoutMs: 300 })

    expect(result.error).toBe('Request timed out after 300ms')
    expect(result.body).toHaveLength(2)
  })

  it('sends a JSON array as separate messages in a client stream', async () => {
    const result = await call('SumItems', [{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    expect(result.body).toMatchObject({ id: 'a+b+c' })
  })

  it('sends a single object as one message, and an empty body as none', async () => {
    expect((await call('SumItems', { id: 'a' })).body).toMatchObject({ id: 'a' })
    expect((await call('SumItems', '')).body).toMatchObject({ id: '' })
  })

  it('exchanges messages in both directions', async () => {
    const result = await call('Chat', [{ id: 'a' }, { id: 'b' }])
    expect((result.body as any[]).map(m => m.id)).toEqual(['a', 'b'])
  })
})

describe('mistakes are reported before anything is sent (#727)', () => {
  const cases: Array<[string, Partial<GrpcCallRequest> & { body?: string }, RegExp]> = [
    ['a missing proto file', { protoFilePath: join(FIXTURES, 'nope.proto') }, /Proto file not found: .*nope\.proto/],
    ['an unknown service', { service: 'Store' }, /Service "shop\.v1\.Store" was not found in shop\.proto.*shop\.v1\.Shop/],
    ['an unknown method', { method: 'Drop' }, /Method "Drop" was not found in service shop\.v1\.Shop.*GetItem/],
    ['an inherited property name as method', { method: 'constructor' }, /Method "constructor" was not found/],
    ['a wrong package', { package: 'shop.v2' }, /Service "shop\.v2\.Shop" was not found/],
    ['invalid JSON', { body: '{"id": }' }, /not valid JSON/],
    ['a list for a single request', { body: '[{"id":"1"}]' }, /takes one message/],
    ['a value that is not an object', { body: '"hi"' }, /JSON object/],
    ['a field of the wrong type', { method: 'Echo', body: '{"tags": "a"}' }, /tags/],
  ]
  it.each(cases)('%s', async (_name, { body, method, ...extra }, message) => {
    lastRequests = []
    const result = await call(method ?? 'GetItem', body ?? '{}', extra)

    expect(result.error).toMatch(message)
    expect(result.grpcStatus).toBeUndefined()
    expect(lastRequests).toEqual([])
  })
})

describe('finding the service (#727)', () => {
  it.each([
    ['no package saved', undefined, 'Shop'],
    ['a full service name', undefined, 'shop.v1.Shop'],
    ['a full service name and a package', 'shop.v1', 'shop.v1.Shop'],
  ])('works with %s', async (_name, pkg, service) => {
    const result = await call('GetItem', { id: '1' }, { package: pkg, service })
    expect(result.grpcStatus?.code).toBe(0)
  })
})

describe('parseGrpcMessages', () => {
  it('keeps long numbers exact without touching strings, decimals or exponents', () => {
    expect(parseGrpcMessages('{"a":-12345678901234567890,"b":"12345678901234567890","c":0.12345678901234567,"d":1e20,"e":["\\"9007199254740993"]}'))
      .toEqual({ a: '-12345678901234567890', b: '12345678901234567890', c: 0.12345678901234567, d: 1e20, e: ['"9007199254740993'] })
  })
})
