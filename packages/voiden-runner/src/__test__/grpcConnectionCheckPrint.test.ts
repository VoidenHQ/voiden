import { describe, expect, it } from 'vitest'
import { printRequestResult } from '../cliPrint.js'

// The printed line is what a CI reader sees, so these tests capture stdout and
// check the words themselves: the note must survive a refactor of the printer.

function capture(fn: () => void): string {
  const lines: string[] = []
  const original = console.log
  console.log = (...args: unknown[]) => { lines.push(args.join(' ')) }
  try { fn() } finally { console.log = original }
  return lines.join('\n')
}

const print = (result: Record<string, unknown>) => capture(() => printRequestResult(
  result as any, '/tmp/example.void', 1, 1, false, false, false,
))

describe('a gRPC run says the method was not called (#727)', () => {
  it('prints the note under a successful connection check', () => {
    const out = print({
      protocol: 'grpc',
      url: 'grpc://127.0.0.1:8080',
      success: true,
      status: 200,
      statusText: 'Connected (connection check only)',
      durationMs: 12,
      connected: true,
      connectionCheckOnly: 'connection check only',
    })

    expect(out).toContain('connection check only — the method was not called')
  })

  it('prints no such note for a request that calls something', () => {
    const out = print({
      protocol: 'rest',
      url: 'https://example.test',
      success: true,
      status: 200,
      durationMs: 5,
    })

    expect(out).not.toContain('the method was not called')
  })
})
