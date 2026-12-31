import * as grpc from '@grpc/grpc-js'
import { afterEach, describe, expect, it } from 'vitest'
import { executeGrpc } from '../grpc.js'

// A real gRPC server, so the READY branch runs. The server answers the channel
// handshake and has no service registered — which is the point: the executor
// must still say the method was never called.
const servers: grpc.Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(s => new Promise<void>(resolve => s.tryShutdown(() => resolve()))))
})

async function startServer(): Promise<string> {
  const server = new grpc.Server()
  servers.push(server)
  const port = await new Promise<number>((resolve, reject) => {
    server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (err, boundPort) => {
      if (err) reject(err)
      else resolve(boundPort)
    })
  })
  return `grpc://127.0.0.1:${port}`
}

describe('a reachable gRPC server is still only a connection check (#727)', () => {
  it('labels the READY result, so a green line is not read as a passing call', async () => {
    const url = await startServer()

    const result = await executeGrpc({ protocol: 'grpc', url, metadata: {} })

    expect(result.connected).toBe(true)
    expect(result.success).toBe(true)
    expect(result.connectionCheckOnly).toBe('connection check only')
  }, 20_000)
})
