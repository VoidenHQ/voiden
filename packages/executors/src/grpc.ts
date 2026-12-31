import * as grpc from '@grpc/grpc-js'
import type { GrpcRequest, RunResult } from './types.js'

const CONNECT_TIMEOUT_MS = 10_000

/**
 * Says in the result that the method was never called. A channel that reaches READY
 * proves the server answers, not that `service/method` exists or accepts the request,
 * so a run of this executor must not read as a passing call (#727).
 */
export const GRPC_CONNECTION_CHECK_ONLY = 'connection check only'

/**
 * Check gRPC connectivity.
 * Does not make a real RPC call — just verifies the channel can reach READY state.
 * Every result carries {@link GRPC_CONNECTION_CHECK_ONLY} so the caller can label it.
 */
export function executeGrpc(req: GrpcRequest, _env: Record<string, string> = {}): Promise<RunResult> {
  const start = Date.now()
  const host = req.url.replace(/^grpcs?:\/\//, '')

  return new Promise(resolve => {
    const credentials = req.protocol === 'grpcs'
      ? grpc.credentials.createSsl()
      : grpc.credentials.createInsecure()

    let channel: grpc.Channel
    try {
      channel = new grpc.Channel(host, credentials, {
        'grpc.enable_retries': 0,
        'grpc.initial_reconnect_backoff_ms': 100,
        'grpc.max_reconnect_backoff_ms': 500,
      })
    } catch (err: any) {
      resolve({
        protocol: req.protocol,
        url: req.url,
        success: false,
        durationMs: Date.now() - start,
        connected: false,
        error: err?.message || String(err),
        connectionCheckOnly: GRPC_CONNECTION_CHECK_ONLY,
      })
      return
    }

    channel.getConnectivityState(true)

    let settled = false
    const done = (result: RunResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { channel.close() } catch {}
      resolve(result)
    }

    const deadline = new Date(Date.now() + CONNECT_TIMEOUT_MS)

    const checkState = () => {
      const state = channel.getConnectivityState(false)

      if (state === grpc.connectivityState.READY) {
        done({ protocol: req.protocol, url: req.url, success: true, durationMs: Date.now() - start, connected: true, connectionCheckOnly: GRPC_CONNECTION_CHECK_ONLY })
        return
      }

      if (state === grpc.connectivityState.TRANSIENT_FAILURE || state === grpc.connectivityState.SHUTDOWN) {
        done({
          protocol: req.protocol,
          url: req.url,
          success: false,
          durationMs: Date.now() - start,
          connected: false,
          error: `Channel in ${grpc.connectivityState[state]} state`,
          connectionCheckOnly: GRPC_CONNECTION_CHECK_ONLY,
        })
        return
      }

      channel.watchConnectivityState(state, deadline, (err) => {
        if (err) {
          done({
            protocol: req.protocol,
            url: req.url,
            success: false,
            durationMs: Date.now() - start,
            connected: false,
            error: `Connection timed out after ${CONNECT_TIMEOUT_MS}ms`,
            connectionCheckOnly: GRPC_CONNECTION_CHECK_ONLY,
          })
        } else {
          checkState()
        }
      })
    }

    const timer = setTimeout(() => {
      done({
        protocol: req.protocol,
        url: req.url,
        success: false,
        durationMs: Date.now() - start,
        connected: false,
        error: `Connection timed out after ${CONNECT_TIMEOUT_MS}ms`,
        connectionCheckOnly: GRPC_CONNECTION_CHECK_ONLY,
      })
    }, CONNECT_TIMEOUT_MS + 500)

    checkState()
  })
}
