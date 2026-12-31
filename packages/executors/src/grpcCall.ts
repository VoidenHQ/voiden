import { access } from 'node:fs/promises'
import { basename } from 'node:path'
import { createSecureContext } from 'node:tls'
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import type { ClientCertificateConnectOptions } from './clientCertificates.js'

const CONNECT_TIMEOUT_MS = 10_000
const DEFAULT_TIMEOUT_MS = 300_000
/** A stream that never ends must not fill the memory before the timeout stops it. */
const MAX_STREAM_MESSAGES = 100_000

/** Same as the desktop app, plus base64 for `bytes` and "NaN"/"Infinity" for floats, which JSON cannot hold. */
const LOADER_OPTIONS: protoLoader.Options = {
  keepCase: true,
  longs: String,
  enums: String,
  bytes: String,
  defaults: true,
  oneofs: true,
  json: true,
}

/** Headers that describe an HTTP/1 connection or body. gRPC sets its own; HTTP/2 refuses some of them. */
const HTTP_ONLY_HEADERS = new Set([
  'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade',
  'host', 'te', 'content-type', 'content-length', 'accept-encoding',
])

/** How to reach the server: the caller works this out from its own proxy and TLS settings. */
export interface GrpcTransport {
  /** CA certificates to trust instead of the built-in ones. */
  ca?: Array<string | Buffer> | Buffer
  /** Accept any server certificate. */
  disableTlsVerification?: boolean
  /** HTTP proxy to tunnel through; `credentials` is `user:password`. */
  proxy?: { address: string; credentials?: string }
  /** Limit for the whole call in milliseconds (`0` = no limit). */
  timeoutMs?: number
}

export interface GrpcCallRequest extends GrpcTransport {
  protocol: 'grpc' | 'grpcs'
  url: string
  /** Absolute path of the .proto file. */
  protoFilePath: string
  package?: string
  service: string
  method: string
  /** The request message as JSON; an array of messages for client and bidirectional streaming. */
  body?: string
  metadata: Record<string, string>
  clientCertificate?: ClientCertificateConnectOptions
  signal?: AbortSignal
}

/** The status the call ended with. */
export interface GrpcStatus {
  code: number
  /** For example `NOT_FOUND`. */
  name: string
  message: string
}

export interface GrpcCallResult {
  /** `shop.v1.Shop/GetItem`, or what the request asked for when the proto file does not have it. */
  path: string
  connected: boolean
  durationMs: number
  /** Set when the call did not run to an answer: a mistake in the request, no connection, a timeout. */
  error?: string
  /** Missing when the server never answered. */
  grpcStatus?: GrpcStatus
  /** Response metadata, then trailers, then `grpc-status` and `grpc-message`. */
  headers: [string, string][]
  /** The decoded message, or a list of them when the method streams its response. */
  body?: unknown
}

/** `host:port` of a gRPC URL. The default ports are the desktop app's: 80, or 443 with TLS. */
export function grpcAddress(url: string): string {
  const { protocol, hostname, port } = new URL(url)
  return `${hostname}:${port || (protocol === 'grpcs:' ? '443' : '80')}`
}

/**
 * Parse a request message. Comments are allowed, as in a REST JSON body, and integers JavaScript
 * cannot hold exactly are kept as strings, which int64 fields accept.
 */
export function parseGrpcMessages(text: string): unknown {
  const token = /"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g
  return JSON.parse(text.replace(token, match => {
    if (match.startsWith('/')) return ' '
    return /^-?\d+$/.test(match) && !Number.isSafeInteger(Number(match)) ? `"${match}"` : match
  }))
}

type Method = protoLoader.MethodDefinition<object, object>

async function findMethod(req: GrpcCallRequest): Promise<{ method: Method; path: string }> {
  try {
    await access(req.protoFilePath)
  } catch {
    throw new Error(`Proto file not found: ${req.protoFilePath}`)
  }

  const file = basename(req.protoFilePath)
  let definitions: protoLoader.PackageDefinition
  try {
    definitions = protoLoader.loadSync(req.protoFilePath, LOADER_OPTIONS)
  } catch (err: any) {
    throw new Error(`Could not read ${file}: ${err?.message ?? err}`)
  }

  // Messages and enums are listed next to the services; only those have a `format`.
  const services = Object.entries(definitions).filter(([, d]) => typeof (d as any).format !== 'string')
  const wanted = req.package && !req.service.startsWith(`${req.package}.`)
    ? `${req.package}.${req.service}`
    : req.service
  let matches = services.filter(([name]) => name === wanted)
  if (!matches.length && !req.package) matches = services.filter(([name]) => name.endsWith(`.${wanted}`))
  if (matches.length !== 1) {
    const names = services.map(([name]) => name).join(', ') || 'no services'
    throw new Error(matches.length
      ? `Service "${wanted}" is in more than one package of ${file} (${matches.map(([name]) => name).join(', ')}); set the package`
      : `Service "${wanted}" was not found in ${file} (it has ${names})`)
  }

  const [name, service] = matches[0] as [string, protoLoader.ServiceDefinition]
  if (!Object.prototype.hasOwnProperty.call(service, req.method)) {
    throw new Error(`Method "${req.method}" was not found in service ${name} (it has ${Object.keys(service).join(', ') || 'no methods'})`)
  }
  return { method: service[req.method] as Method, path: `${name}/${req.method}` }
}

/** The messages to send, encoded, so a mistake in one is reported before the server is contacted. */
function encodeMessages(method: Method, path: string, body: string | undefined): Buffer[] {
  let parsed: unknown
  if (body?.trim()) {
    try {
      parsed = parseGrpcMessages(body)
    } catch (err: any) {
      throw new Error(`The request message is not valid JSON: ${err?.message ?? err}`)
    }
  } else {
    parsed = method.requestStream ? [] : {}
  }

  if (Array.isArray(parsed) && !method.requestStream) {
    throw new Error(`${path} takes one message, but the request body is a list`)
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed]
  return messages.map((message, i) => {
    const which = messages.length > 1 ? `Request message ${i + 1}` : 'The request message'
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      throw new Error(`${which} must be a JSON object`)
    }
    try {
      return method.requestSerialize(message)
    } catch (err: any) {
      throw new Error(`${which} does not match the proto file: ${err?.message ?? err}`)
    }
  })
}

function toMetadata(headers: Record<string, string>): grpc.Metadata {
  const metadata = new grpc.Metadata()
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase()
    if (HTTP_ONLY_HEADERS.has(name)) continue
    try {
      metadata.add(name, name.endsWith('-bin') ? Buffer.from(value, 'base64') : value)
    } catch (err: any) {
      throw new Error(`Metadata "${key}" cannot be sent: ${err?.message ?? err}`)
    }
  }
  return metadata
}

function toHeaders(metadata: grpc.Metadata | undefined): [string, string][] {
  return Object.keys(metadata?.getMap() ?? {}).flatMap(key =>
    metadata!.get(key).map((value): [string, string] =>
      [key, typeof value === 'string' ? value : value.toString('base64')]))
}

function createClient(req: GrpcCallRequest): grpc.Client {
  const address = grpcAddress(req.url)
  // The proxy is the caller's decision, so grpc-js must not read http_proxy by itself.
  const options: grpc.ChannelOptions = { 'grpc.enable_http_proxy': 0 }
  if (req.proxy) {
    options['grpc.http_connect_target'] = `dns:${address}`
    options['grpc.default_authority'] = address
    if (req.proxy.credentials) options['grpc.http_connect_creds'] = req.proxy.credentials
  }
  const ca = [req.ca ?? [], req.clientCertificate?.ca ?? []].flat()
  const credentials = req.protocol === 'grpcs'
    ? grpc.credentials.createFromSecureContext(
        createSecureContext({ ...req.clientCertificate, ca: ca.length ? ca : undefined }),
        { rejectUnauthorized: !req.disableTlsVerification },
      )
    : grpc.credentials.createInsecure()
  return new grpc.Client(req.proxy?.address ?? address, credentials, options)
}

/** Wait until the channel is connected, or has failed to. */
function connect(channel: ReturnType<grpc.Client['getChannel']>, timeoutMs: number): Promise<'ready' | 'failed' | 'timeout'> {
  const deadline = Date.now() + timeoutMs
  return new Promise(resolve => {
    const check = () => {
      const state = channel.getConnectivityState(true)
      if (state === grpc.connectivityState.READY) return resolve('ready')
      if (state === grpc.connectivityState.TRANSIENT_FAILURE || state === grpc.connectivityState.SHUTDOWN) return resolve('failed')
      channel.watchConnectivityState(state, deadline, err => (err ? resolve('timeout') : check()))
    }
    check()
  })
}

interface Exchange {
  messages: object[]
  head?: grpc.Metadata
  status: grpc.StatusObject
  tooMany: boolean
}

/**
 * Send the messages and collect the answer. On the wire the four kinds of call are the same, so all
 * of them go through the bidirectional one.
 */
function exchange(client: grpc.Client, method: Method, messages: Buffer[], metadata: grpc.Metadata, deadline: number, signal?: AbortSignal): Promise<Exchange> {
  return new Promise(resolve => {
    const received: object[] = []
    let head: grpc.Metadata | undefined
    let tooMany = false

    const call = client.makeBidiStreamRequest(method.path, (m: Buffer) => m, method.responseDeserialize, metadata, { deadline })
    const cancel = () => call.cancel()
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) cancel()

    call.on('metadata', value => { head = value })
    call.on('data', (message: object) => {
      if (received.length < MAX_STREAM_MESSAGES) received.push(message)
      else { tooMany = true; cancel() }
    })
    call.on('error', () => { /* `status` follows, with the same details */ })
    call.on('status', status => {
      const finish = () => {
        signal?.removeEventListener('abort', cancel)
        resolve({ messages: received, head, status, tooMany })
      }
      // Messages can still be queued in the stream when the status arrives.
      if (call.readableEnded) finish()
      else call.once('end', finish)
    })

    for (const message of messages) call.write(message)
    call.end()
  })
}

/**
 * Call a gRPC method: unary, or streaming in either direction. Never throws; a call that could not
 * be made has `error`, and one the server refused has a `grpcStatus` other than 0.
 */
export async function callGrpc(req: GrpcCallRequest): Promise<GrpcCallResult> {
  const start = Date.now()
  let path = [req.package, req.service].filter(Boolean).join('.') + `/${req.method}`
  const failed = (error: string, connected = false): GrpcCallResult =>
    ({ path, connected, durationMs: Date.now() - start, error, headers: [] })

  let client: grpc.Client | undefined
  try {
    const found = await findMethod(req)
    path = found.path
    const { method } = found
    const messages = encodeMessages(method, path, req.body)
    const metadata = toMetadata(req.metadata)
    client = createClient(req)

    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const deadline = timeoutMs > 0 ? start + timeoutMs : Infinity
    const connectMs = Math.min(CONNECT_TIMEOUT_MS, timeoutMs > 0 ? timeoutMs : Infinity)
    const connection = await connect(client.getChannel(), connectMs)
    if (connection === 'timeout') return failed(`Connection timed out after ${connectMs}ms`)

    // After a failed connection the call fails too, and its status is what says why.
    const { messages: received, head, status, tooMany } = await exchange(client, method, messages, metadata, deadline, req.signal)
    if (connection === 'failed' && status.code === grpc.status.UNAVAILABLE) return failed(status.details.replace(/\s*Resolution note:\s*$/, ''))

    const grpcStatus: GrpcStatus = { code: status.code, name: grpc.status[status.code] ?? 'UNKNOWN', message: status.code ? status.details : '' }
    let error: string | undefined
    if (tooMany) error = `The stream sent more than ${MAX_STREAM_MESSAGES} messages, so it was stopped`
    else if (req.signal?.aborted) error = 'Request aborted'
    else if (status.code === grpc.status.DEADLINE_EXCEEDED && Date.now() >= deadline) error = `Request timed out after ${timeoutMs}ms`
    else if (status.code === grpc.status.OK && !method.responseStream && received.length !== 1) {
      error = `The server sent ${received.length} messages, but ${path} returns one`
    }

    const headers: [string, string][] = [
      ...toHeaders(head),
      ...toHeaders(status.metadata).filter(([key]) => key !== 'grpc-status' && key !== 'grpc-message'),
      ['grpc-status', String(grpcStatus.code)],
      ...(grpcStatus.message ? [['grpc-message', grpcStatus.message] as [string, string]] : []),
    ]
    return {
      path,
      connected: true,
      durationMs: Date.now() - start,
      ...(error ? { error } : {}),
      grpcStatus,
      headers,
      ...(method.responseStream ? { body: received } : received.length ? { body: received[0] } : {}),
    }
  } catch (err: any) {
    return failed(err?.message ?? String(err))
  } finally {
    client?.close()
  }
}
