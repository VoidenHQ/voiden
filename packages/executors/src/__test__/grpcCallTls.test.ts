import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { callGrpc, type GrpcCallRequest } from '../grpcCall.js'

const PROTO = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/nopackage.proto')

const haveOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

describe.skipIf(!haveOpenssl)('gRPC calls over TLS (#727)', () => {
  let dir = ''
  const servers: grpc.Server[] = []
  let tlsUrl = ''
  let mtlsUrl = ''
  const pem = (name: string) => readFileSync(join(dir, name))

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'voiden-grpc-tls-'))
    const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' })
    writeFileSync(join(dir, 'san.cnf'), 'subjectAltName=DNS:localhost')
    for (const ca of ['ca', 'other']) {
      openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${ca}.key`, '-out', `${ca}.pem`, '-subj', `/CN=voiden-${ca}`, '-days', '2')
    }
    for (const name of ['server', 'client']) {
      openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${name}`)
      openssl('x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', `${name}.pem`, '-days', '2', '-extfile', 'san.cnf')
    }
    openssl('pkcs8', '-topk8', '-v2', 'aes-256-cbc', '-in', 'client.key', '-out', 'client-enc.key', '-passout', 'pass:s3cret')

    const pinger = (grpc.loadPackageDefinition(protoLoader.loadSync(PROTO)) as any).Pinger
    const start = async (requireClient: boolean) => {
      const server = new grpc.Server()
      servers.push(server)
      server.addService(pinger.service, { Ping: (_: any, callback: any) => callback(null, {}) })
      const credentials = grpc.ServerCredentials.createSsl(pem('ca.pem'), [{ private_key: pem('server.key'), cert_chain: pem('server.pem') }], requireClient)
      const port = await new Promise<number>((resolve, reject) =>
        server.bindAsync('127.0.0.1:0', credentials, (e, p) => (e ? reject(e) : resolve(p))))
      return `grpcs://localhost:${port}`
    }
    tlsUrl = await start(false)
    mtlsUrl = await start(true)
  })

  afterAll(() => {
    servers.forEach(server => server.forceShutdown())
    rmSync(dir, { recursive: true, force: true })
  })

  const ping = (url: string, extra: Partial<GrpcCallRequest> = {}) =>
    callGrpc({ protocol: 'grpcs', url, protoFilePath: PROTO, service: 'Pinger', method: 'Ping', metadata: {}, ...extra })

  it('refuses a certificate it does not trust, and says that is the reason', async () => {
    const result = await ping(tlsUrl)
    expect(result.connected).toBe(false)
    expect(result.error).toMatch(/certificate/)
    expect(result.error).not.toContain('Resolution note')
  })

  it('accepts it with the CA, or with verification off', async () => {
    expect((await ping(tlsUrl, { ca: pem('ca.pem') })).grpcStatus?.code).toBe(0)
    expect((await ping(tlsUrl, { disableTlsVerification: true })).grpcStatus?.code).toBe(0)
  })

  it('refuses a trusted certificate for another host', async () => {
    const result = await ping(tlsUrl.replace('localhost', '127.0.0.1'), { ca: pem('ca.pem') })
    expect(result.connected).toBe(false)
    expect(result.error).toMatch(/127\.0\.0\.1/)
  })

  it('presents a client certificate, also one with an encrypted key', async () => {
    const ca = pem('ca.pem')
    const cert = pem('client.pem')
    expect((await ping(mtlsUrl, { ca, clientCertificate: { cert, key: pem('client.key') } })).grpcStatus?.code).toBe(0)
    expect((await ping(mtlsUrl, { ca, clientCertificate: { cert, key: pem('client-enc.key'), passphrase: 's3cret' } })).grpcStatus?.code).toBe(0)
    const without = await ping(mtlsUrl, { ca })
    expect(without.grpcStatus?.code).not.toBe(0)
  })

  it('trusts the CA of the client certificate next to the extra ones', async () => {
    const result = await ping(mtlsUrl, {
      ca: [pem('other.pem')],
      clientCertificate: { cert: pem('client.pem'), key: pem('client.key'), ca: pem('ca.pem') },
    })
    expect(result.grpcStatus?.code).toBe(0)
  })
})
