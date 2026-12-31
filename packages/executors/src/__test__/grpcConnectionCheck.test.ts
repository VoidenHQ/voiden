import { describe, expect, it } from 'vitest'
import { executeGrpc, GRPC_CONNECTION_CHECK_ONLY } from '../grpc.js'

// The URL below cannot reach READY state, so the test needs no gRPC server and
// runs offline. The assertion compares against the literal words, not only the
// exported constant: an executor that sets nothing would satisfy `undefined`
// against an `undefined` constant, which is the state this test must catch.

describe('executeGrpc labels every result as a connection check (#727)', () => {
  it('says a timed-out check is only a connection check', async () => {
    const result = await executeGrpc({
      protocol: 'grpc',
      url: 'grpc://127.0.0.1:1',
      metadata: {},
    })

    expect(result.success).toBe(false)
    expect(result.connectionCheckOnly).toBe('connection check only')
  }, 20_000)

  it('exports the wording the CLI prints, so the two cannot drift', () => {
    expect(GRPC_CONNECTION_CHECK_ONLY).toBe('connection check only')
  })
})
