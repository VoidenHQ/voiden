import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { executeSecureRequest } from '../secureRequest.js'

let server: Server | undefined
afterEach(async () => {
  server?.closeAllConnections()
  await new Promise<void>((res) => (server ? server.close(() => res()) : res()))
  server = undefined
})

const CONFIRM = { type: 'object', properties: { confirm: { type: 'boolean' } }, required: ['confirm'] }
const answerText = (answer: any) => [{ type: 'text', text: JSON.stringify(answer) }]

async function start(handle: (msg: any, res: ServerResponse) => void) {
  server = createServer(async (req, res) => {
    if (req.method !== 'POST') return void res.writeHead(405).end()
    handle(JSON.parse(Buffer.concat(await req.toArray()).toString()), res)
  })
  await new Promise<void>((res) => server!.listen(0, '127.0.0.1', res))
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/mcp`
}

const reply = (res: ServerResponse, body: any, headers = {}) =>
  void res.writeHead(200, { 'content-type': 'application/json', ...headers }).end(JSON.stringify({ jsonrpc: '2.0', ...body }))

/** 2026-07-28: the prompt comes back as the call's result, and the call is sent again with the answer. */
const modern = (requestedSchema: any) => (msg: any, res: ServerResponse) => {
  const result = (r: any) => reply(res, { id: msg.id, result: { resultType: 'complete', ...r } })
  if (msg.method === 'server/discover') {
    return result({ ttlMs: 0, cacheScope: 'private', supportedVersions: ['2026-07-28'], capabilities: { tools: {} } })
  }
  if (!msg.params._meta['io.modelcontextprotocol/clientCapabilities']?.elicitation?.form) {
    return reply(res, { id: msg.id, error: { code: -32021, message: 'Missing required client capability' } })
  }
  const answer = msg.params.inputResponses?.approve
  if (answer) return result({ content: answerText(answer) })
  result({
    resultType: 'input_required',
    requestState: 'state',
    inputRequests: { approve: { method: 'elicitation/create', params: { mode: 'form', message: 'Trash this file?', requestedSchema } } },
  })
}

/** 2025-era: the prompt is a request sent to the client while the call is still open. */
const older = (requestedSchema: any) => {
  let call: { id: any; res: ServerResponse } | undefined
  const event = (res: ServerResponse, body: any) => res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', ...body })}\n\n`)
  return (msg: any, res: ServerResponse) => {
    if (msg.method === 'initialize') {
      return reply(res, { id: msg.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'old', version: '1' } } })
    }
    if (msg.method === 'server/discover') return reply(res, { id: msg.id, error: { code: -32601, message: 'Method not found' } })
    if (msg.method === 'tools/call') {
      call = { id: msg.id, res }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      return void event(res, { id: 'ask', method: 'elicitation/create', params: { mode: 'form', message: 'Trash this file?', requestedSchema } })
    }
    res.writeHead(202).end()
    if (msg.id === 'ask' && call) {
      event(call.res, { id: call.id, result: { content: answerText(msg.result) } })
      call.res.end()
    }
  }
}

async function trash(url: string, onApproval?: string) {
  const result = await executeSecureRequest(
    {
      method: 'MCP', url, headers: [], queryParams: [], pathParams: [],
      protocolType: 'mcp', mcp: { operation: 'call_tool', toolName: 'trash', onApproval },
    } as any,
    { replaceVar: async (text: string) => text },
  )
  if (result.kind !== 'http') throw new Error('expected an http result')
  const body = JSON.parse(result.body!.toString())
  return { body, answer: body.content && JSON.parse(body.content[0].text) }
}

describe.each([['2026-07-28 server', modern], ['older server', older]])('approval prompt from a %s', (_name, serve) => {
  it('is declined when the block does not say', async () => {
    const { body, answer } = await trash(await start(serve(CONFIRM)))
    expect(answer).toEqual({ action: 'decline' })
    expect(body.approvals).toEqual([{ message: 'Trash this file?', action: 'decline' }])
  })

  it('is accepted when the block says accept', async () => {
    const { body, answer } = await trash(await start(serve(CONFIRM)), 'accept')
    expect(answer).toEqual({ action: 'accept', content: { confirm: true } })
    expect(body.approvals).toEqual([{ message: 'Trash this file?', action: 'accept', content: { confirm: true } }])
  })
})

describe('answering an approval prompt', () => {
  it('is declined for any value other than accept', async () => {
    expect((await trash(await start(modern(CONFIRM)), 'Accept all')).answer).toEqual({ action: 'decline' })
  })

  it('uses defaults and first options, and leaves out optional fields', async () => {
    const url = await start(modern({
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['once', 'always'] },
        titled: { type: 'string', oneOf: [{ const: 'a', title: 'A' }, { const: 'b', title: 'B' }] },
        remember: { type: 'boolean', default: false },
        note: { type: 'string' },
      },
      required: ['scope', 'titled'],
    }))
    expect((await trash(url, 'accept')).answer.content).toEqual({ scope: 'once', titled: 'a', remember: false })
  })

  it('declines when a required field needs a value only a person can give', async () => {
    const url = await start(modern({ type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] }))
    const { body, answer } = await trash(url, 'accept')
    expect(answer).toEqual({ action: 'decline' })
    expect(body.approvals).toEqual([{ message: 'Trash this file?', action: 'decline', reason: 'The server asks for "reason", which has no default.' }])
  })

  it('adds no approvals when nothing was asked', async () => {
    const url = await start((msg, res) => (msg.method === 'tools/call'
      ? reply(res, { id: msg.id, result: { resultType: 'complete', content: answerText('done') } })
      : modern(CONFIRM)(msg, res)))
    expect((await trash(url)).body).not.toHaveProperty('approvals')
  })
})
