import { createHash, randomBytes } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { executeSecureRequest, type SecureHttpResult } from '../secureRequest.js'
import { signAwsV4 } from '../auth/awsSigV4.js'
import { buildHawkHeader } from '../auth/hawk.js'
import { computeNtlmV2 } from '../auth/ntlm.js'

// ─── helpers ──────────────────────────────────────────────────────────────────

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body: Buffer) => void
const servers: http.Server[] = []

async function startServer(handler: Handler): Promise<{ url: string; port: number; server: http.Server }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => handler(req, res, Buffer.concat(chunks)))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, port, server }
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(s => new Promise(resolve => { s.closeAllConnections?.(); s.close(resolve) })))
})

const variables: Record<string, string> = {}
const adapter = {
  replaceVar: async (text: string) => text.replace(/\{\{(\w+)\}\}/g, (match, key) => variables[key] ?? match),
}

const send = async (state: Record<string, any>): Promise<SecureHttpResult> => {
  const result = await executeSecureRequest(
    { headers: [], queryParams: [], pathParams: [], method: 'GET', ...state } as any,
    adapter,
  )
  if (result.kind !== 'http') throw new Error('expected an http result')
  return result
}

const json = (result: SecureHttpResult) => JSON.parse(result.body?.toString('utf8') ?? 'null')
const respond = (res: http.ServerResponse, status: number, payload: unknown = { ok: status < 400 }, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(payload))
}
const sentHeader = (result: SecureHttpResult, name: string) =>
  result.requestMeta.headers.find(h => h.key.toLowerCase() === name.toLowerCase())?.value

// ─── Digest ───────────────────────────────────────────────────────────────────

/** A Digest server that checks the answer with its own MD5 arithmetic (RFC 2617, qop=auth). */
function digestServer(options: { password: string; staleOnce?: boolean }) {
  const seen: { authorization?: string; body: string }[] = []
  let nonceCounter = 0
  let sentStale = false
  const newNonce = () => `nonce-${++nonceCounter}-${randomBytes(4).toString('hex')}`
  let currentNonce = newNonce()
  const md5 = (s: string) => createHash('md5').update(s).digest('hex')
  const handler: Handler = (req, res, body) => {
    const authorization = req.headers.authorization
    seen.push({ authorization, body: body.toString('utf8') })
    const challenge = (extra = '') =>
      respond(res, 401, { error: 'auth' }, {
        'www-authenticate': `Digest realm="test-realm", qop="auth", nonce="${currentNonce}", opaque="op-1"${extra}`,
      })
    if (!authorization?.startsWith('Digest ')) return challenge()
    const fields = Object.fromEntries([...authorization.matchAll(/(\w+)=(?:"([^"]*)"|([^\s,]+))/g)].map(m => [m[1], m[2] ?? m[3]]))
    if (options.staleOnce && !sentStale) {
      sentStale = true
      currentNonce = newNonce()
      return challenge(', stale=TRUE')
    }
    const ha1 = md5(`${fields.username}:test-realm:${options.password}`)
    const ha2 = md5(`${req.method}:${req.url}`)
    const expected = md5(`${ha1}:${currentNonce}:${fields.nc}:${fields.cnonce}:${fields.qop}:${ha2}`)
    if (fields.nonce !== currentNonce || fields.response !== expected || fields.uri !== req.url) return challenge()
    respond(res, 200, { ok: true, user: fields.username, body: body.toString('utf8'), method: req.method })
  }
  return { handler, seen }
}

describe('executeSecureRequest: Digest', () => {
  const digestAuth = (username: string, password: string) => ({
    enabled: true, type: 'digest-auth', config: { username, password, realm: '', algorithm: 'MD5' },
  })

  it('voiden test : answers the challenge and the server accepts it', async () => {
    const { handler, seen } = digestServer({ password: 'Circle Of Life' })
    const { url } = await startServer(handler)
    const result = await send({ url: `${url}/dir/index.html?x=1`, auth: digestAuth('Mufasa', 'Circle Of Life') })
    expect(result.status).toBe(200)
    expect(json(result)).toMatchObject({ ok: true, user: 'Mufasa' })
    expect(seen).toHaveLength(2) // one unauthenticated probe, one answer
    expect(seen[0].authorization).toBeUndefined()
    expect(sentHeader(result, 'authorization')).toMatch(/^Digest username="Mufasa", realm="test-realm"/)
  })

  it('voiden test : a wrong password ends in 401 after a single retry, not a loop', async () => {
    const { handler, seen } = digestServer({ password: 'right' })
    const { url } = await startServer(handler)
    const result = await send({ url: `${url}/x`, auth: digestAuth('u', 'wrong') })
    expect(result.status).toBe(401)
    expect(seen).toHaveLength(2)
  })

  it('voiden test : sends the body with the answered request (POST)', async () => {
    const { handler, seen } = digestServer({ password: 'p' })
    const { url } = await startServer(handler)
    const result = await send({ method: 'POST', url: `${url}/submit`, body: '{"a":1}', contentType: 'application/json', auth: digestAuth('u', 'p') })
    expect(result.status).toBe(200)
    expect(json(result)).toMatchObject({ method: 'POST', body: '{"a":1}' })
    expect(seen.map(s => s.body)).toEqual(['{"a":1}', '{"a":1}'])
  })

  it('voiden test : answers a stale nonce once more with the fresh one', async () => {
    const { handler, seen } = digestServer({ password: 'p', staleOnce: true })
    const { url } = await startServer(handler)
    const result = await send({ url: `${url}/x`, auth: digestAuth('u', 'p') })
    expect(result.status).toBe(200)
    expect(seen).toHaveLength(3)
  })

  it('voiden test : resolves {{variables}} in the credentials', async () => {
    variables.digestPassword = 'from-a-variable'
    try {
      const { handler } = digestServer({ password: 'from-a-variable' })
      const { url } = await startServer(handler)
      const result = await send({ url: `${url}/x`, auth: digestAuth('u', '{{digestPassword}}') })
      expect(result.status).toBe(200)
    } finally {
      delete variables.digestPassword
    }
  })

  it('voiden test : a server that never challenges is left alone', async () => {
    const { url } = await startServer((_req, res) => respond(res, 200, { open: true }))
    const result = await send({ url, auth: digestAuth('u', 'p') })
    expect(result.status).toBe(200)
    expect(sentHeader(result, 'authorization')).toBeUndefined()
  })

  it('voiden test : needs a username', async () => {
    const { url } = await startServer((_req, res) => respond(res, 401))
    await expect(send({ url, auth: digestAuth('', 'p') })).rejects.toThrow(/username is required/)
  })

  it('voiden test : an Authorization header from elsewhere does not leak into the first request', async () => {
    const { handler, seen } = digestServer({ password: 'p' })
    const { url } = await startServer(handler)
    await send({ url, headers: [{ key: 'Authorization', value: 'Bearer stale-token', enabled: true }], auth: digestAuth('u', 'p') })
    expect(seen[0].authorization).toBeUndefined()
  })
})

// ─── AWS Signature V4 ─────────────────────────────────────────────────────────

describe('executeSecureRequest: AWS Signature V4', () => {
  const aws = (extra: Record<string, string> = {}) => ({
    enabled: true, type: 'aws-signature',
    config: { accessKey: 'AKIDEXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'execute-api', ...extra },
  })

  /** Re-signs the request exactly as received and compares: what was signed is what was sent. */
  const resignAsReceived = (req: http.IncomingMessage, body: Buffer, port: number, extra: Record<string, string> = {}) => {
    const amzDate = String(req.headers['x-amz-date'])
    const date = new Date(Date.UTC(+amzDate.slice(0, 4), +amzDate.slice(4, 6) - 1, +amzDate.slice(6, 8), +amzDate.slice(9, 11), +amzDate.slice(11, 13), +amzDate.slice(13, 15)))
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v
    return signAwsV4({
      method: req.method!, url: `http://127.0.0.1:${port}${req.url}`, headers, body: body.toString('utf8'),
      accessKey: 'AKIDEXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1', service: 'execute-api', date, ...extra,
    })
  }

  it('voiden test : signs a GET with a query string, and the signature matches what was sent', async () => {
    let verified: { got: string; expected: string } | undefined
    const { url, port } = await startServer((req, res, body) => {
      verified = { got: String(req.headers.authorization), expected: resignAsReceived(req, body, port).Authorization }
      respond(res, 200)
    })
    const result = await send({ url: `${url}/items/42?b=2&a=1` , auth: aws() })
    expect(result.status).toBe(200)
    expect(verified!.got).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/execute-api\/aws4_request, SignedHeaders=host;x-amz-date, Signature=[0-9a-f]{64}$/)
    expect(verified!.got).toBe(verified!.expected)
  })

  it('voiden test : signs a JSON POST body and its content type', async () => {
    let verified: { got: string; expected: string; signedHeaders: string } | undefined
    const { url, port } = await startServer((req, res, body) => {
      const got = String(req.headers.authorization)
      verified = { got, expected: resignAsReceived(req, body, port).Authorization, signedHeaders: got.match(/SignedHeaders=([^,]+)/)![1] }
      respond(res, 200)
    })
    await send({ method: 'POST', url: `${url}/graphql`, body: '{"query":"{ hello }"}', contentType: 'application/json', headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }], auth: aws() })
    expect(verified!.signedHeaders).toBe('content-type;host;x-amz-date')
    expect(verified!.got).toBe(verified!.expected)
  })

  it('voiden test : the signature covers the body (a different body gives a different signature)', async () => {
    const seen: string[] = []
    const { url } = await startServer((req, res) => { seen.push(String(req.headers.authorization)); respond(res, 200) })
    const base = { method: 'POST', url: `${url}/x`, contentType: 'application/json', headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }], auth: aws() }
    await send({ ...base, body: '{"a":1}' })
    await send({ ...base, body: '{"a":2}' })
    const signature = (s: string) => s.match(/Signature=([0-9a-f]+)$/)![1]
    expect(signature(seen[0])).not.toBe(signature(seen[1]))
  })

  it('voiden test : a multipart body is sent as UNSIGNED-PAYLOAD', async () => {
    let received: Record<string, any> = {}
    const { url } = await startServer((req, res) => { received = { ...req.headers }; respond(res, 200) })
    await send({
      method: 'POST', url: `${url}/upload`, contentType: 'multipart/form-data',
      bodyParams: [{ key: 'field', value: 'value', type: 'text', enabled: true }], auth: aws(),
    })
    expect(received['x-amz-content-sha256']).toBe('UNSIGNED-PAYLOAD')
    expect(String(received.authorization)).toContain('x-amz-content-sha256')
  })

  it('voiden test : sends the session token and signs it', async () => {
    let received: Record<string, any> = {}
    const { url } = await startServer((req, res) => { received = { ...req.headers }; respond(res, 200) })
    await send({ url: `${url}/x`, auth: aws({ session_token: 'TOKEN123' }) })
    expect(received['x-amz-security-token']).toBe('TOKEN123')
    expect(String(received.authorization)).toContain('x-amz-security-token')
  })

  it('voiden test : accepts the auth block\'s own field names (access_key, secret_key)', async () => {
    let received = ''
    const { url } = await startServer((req, res) => { received = String(req.headers.authorization); respond(res, 200) })
    await send({ url, auth: { enabled: true, type: 'aws-signature', config: { access_key: 'AKID2', secret_key: 'secret', region: 'eu-west-1', service: 'es' } } })
    expect(received).toContain('Credential=AKID2/')
    expect(received).toContain('/eu-west-1/es/aws4_request')
  })

  it('voiden test : replaces an Authorization header that was already on the request', async () => {
    let received = ''
    const { url } = await startServer((req, res) => { received = String(req.headers.authorization); respond(res, 200) })
    await send({ url, headers: [{ key: 'authorization', value: 'Bearer old', enabled: true }], auth: aws() })
    expect(received.startsWith('AWS4-HMAC-SHA256')).toBe(true)
  })

  it('voiden test : needs both keys', async () => {
    const { url } = await startServer((_req, res) => respond(res, 200))
    await expect(send({ url, auth: aws({ secretKey: '' }) })).rejects.toThrow(/access key and a secret key/)
  })
})

// ─── Hawk ─────────────────────────────────────────────────────────────────────

describe('executeSecureRequest: Hawk', () => {
  const KEY = 'werxhqb98rpaxn39848xrunpaw3489ruxnpa98w4rxn'
  const hawk = (extra: Record<string, string> = {}) => ({
    enabled: true, type: 'hawk', config: { hawk_id: 'dh37fgj492je', hawk_key: KEY, algorithm: 'sha256', ...extra },
  })
  const attr = (header: string, name: string) => header.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1]

  /** Recomputes the MAC from the request as received. */
  const expectedMac = (req: http.IncomingMessage, port: number, header: string, body?: Buffer) =>
    attr(
      buildHawkHeader({
        id: 'dh37fgj492je', key: KEY, method: req.method!, url: `http://127.0.0.1:${port}${req.url}`,
        timestamp: Number(attr(header, 'ts')), nonce: attr(header, 'nonce'), ext: attr(header, 'ext'),
        payload: body ? { contentType: String(req.headers['content-type']), body: body.toString('utf8') } : undefined,
      }),
      'mac',
    )

  it('voiden test : signs the request and the MAC matches the request as received', async () => {
    let verified: { header: string; expected: string | undefined } | undefined
    const { url, port } = await startServer((req, res) => {
      const header = String(req.headers.authorization)
      verified = { header, expected: expectedMac(req, port, header) }
      respond(res, 200)
    })
    const result = await send({ url: `${url}/resource/1?b=1&a=2`, auth: hawk({ ext: 'some-app-ext-data' }) })
    expect(result.status).toBe(200)
    expect(verified!.header).toMatch(/^Hawk id="dh37fgj492je", ts="\d+", nonce="\w+", ext="some-app-ext-data", mac="[A-Za-z0-9+/=]+"$/)
    expect(attr(verified!.header, 'mac')).toBe(verified!.expected)
  })

  it('voiden test : covers the body with a payload hash when asked', async () => {
    let verified: { header: string; expected: string | undefined } | undefined
    const { url, port } = await startServer((req, res, body) => {
      const header = String(req.headers.authorization)
      verified = { header, expected: expectedMac(req, port, header, body) }
      respond(res, 200)
    })
    await send({
      method: 'POST', url: `${url}/x`, body: '{"a":1}', contentType: 'application/json',
      headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }],
      auth: hawk({ include_payload_hash: 'true' }),
    })
    expect(attr(verified!.header, 'hash')).toBeTruthy()
    expect(attr(verified!.header, 'mac')).toBe(verified!.expected)
  })

  it('voiden test : each request gets its own nonce', async () => {
    const nonces: string[] = []
    const { url } = await startServer((req, res) => { nonces.push(attr(String(req.headers.authorization), 'nonce')!); respond(res, 200) })
    await send({ url, auth: hawk() })
    await send({ url, auth: hawk() })
    expect(new Set(nonces).size).toBe(2)
  })

  it('voiden test : needs an id and a key', async () => {
    const { url } = await startServer((_req, res) => respond(res, 200))
    await expect(send({ url, auth: hawk({ hawk_key: '' }) })).rejects.toThrow(/key id and a key are required/)
  })
})

// ─── NTLM ─────────────────────────────────────────────────────────────────────

describe('executeSecureRequest: NTLM', () => {
  const ntlm = (username: string, password: string, extra: Record<string, string> = {}) => ({
    enabled: true, type: 'ntlm', config: { username, password, domain: 'CORP', workstation: 'WS01', ...extra },
  })

  /** Reads the fields of an Authenticate (type 3) message from its security buffers. */
  const parseType3 = (msg: Buffer) => {
    const field = (slot: number) => {
      const len = msg.readUInt16LE(12 + slot * 8)
      const offset = msg.readUInt32LE(16 + slot * 8)
      return msg.subarray(offset, offset + len)
    }
    return {
      type: msg.readUInt32LE(8),
      lm: field(0), nt: field(1),
      domain: field(2).toString('utf16le'), user: field(3).toString('utf16le'), workstation: field(4).toString('utf16le'),
    }
  }

  /**
   * An NTLM server: tracks each connection through the handshake and checks the NTLMv2 proof
   * with the real password. A message arriving on a different connection from its challenge is
   * refused, as a real server would.
   */
  function ntlmServer(password: string) {
    const serverChallenge = randomBytes(8)
    const targetInfo = Buffer.concat([
      Buffer.from([0x02, 0x00, 0x08, 0x00]), Buffer.from('CORP', 'utf16le'), Buffer.alloc(4),
    ])
    const state = new WeakMap<object, 'challenged'>()
    const log: { socketId: number; kind: string; bodyLength: number }[] = []
    const socketIds = new WeakMap<object, number>()
    let nextId = 1
    const handler: Handler = (req, res, body) => {
      if (!socketIds.has(req.socket)) socketIds.set(req.socket, nextId++)
      const socketId = socketIds.get(req.socket)!
      const header = req.headers.authorization
      const token = header?.startsWith('NTLM ') ? Buffer.from(header.slice(5), 'base64') : null
      const type = token && token.subarray(0, 8).toString('ascii') === 'NTLMSSP\0' ? token.readUInt32LE(8) : 0

      if (type === 1) {
        log.push({ socketId, kind: 'negotiate', bodyLength: body.length })
        state.set(req.socket, 'challenged')
        const challenge = Buffer.alloc(48 + targetInfo.length)
        challenge.write('NTLMSSP\0', 0, 'ascii')
        challenge.writeUInt32LE(2, 8)
        challenge.writeUInt32LE(0xe2898215, 20)
        serverChallenge.copy(challenge, 24)
        challenge.writeUInt16LE(targetInfo.length, 40)
        challenge.writeUInt16LE(targetInfo.length, 42)
        challenge.writeUInt32LE(48, 44)
        targetInfo.copy(challenge, 48)
        return respond(res, 401, { step: 'challenge' }, { 'www-authenticate': `NTLM ${challenge.toString('base64')}` })
      }

      if (type === 3) {
        const parsed = parseType3(token!)
        log.push({ socketId, kind: 'authenticate', bodyLength: body.length })
        if (state.get(req.socket) !== 'challenged') return respond(res, 401, { error: 'authenticate on a different connection' }, { 'www-authenticate': 'NTLM' })
        // Recompute the proof from the blob the client sent.
        const blob = parsed.nt.subarray(16)
        const clientChallenge = blob.subarray(16, 24)
        const expected = computeNtlmV2({
          username: parsed.user, password, domain: parsed.domain, serverChallenge, clientChallenge,
          time: blob.subarray(8, 16), targetInfo: blob.subarray(28, blob.length - 4),
        })
        if (!expected.ntProofStr.equals(parsed.nt.subarray(0, 16))) {
          return respond(res, 401, { error: 'bad credentials' }, { 'www-authenticate': 'NTLM' })
        }
        return respond(res, 200, { ok: true, user: parsed.user, domain: parsed.domain, workstation: parsed.workstation, body: body.toString('utf8'), method: req.method })
      }

      log.push({ socketId, kind: 'anonymous', bodyLength: body.length })
      respond(res, 401, { error: 'auth' }, { 'www-authenticate': 'NTLM' })
    }
    return { handler, log }
  }

  it('voiden test : completes the three-message handshake on one connection', async () => {
    const { handler, log } = ntlmServer('Secret!pw')
    const { url } = await startServer(handler)
    const result = await send({ url: `${url}/protected`, auth: ntlm('alice', 'Secret!pw') })
    expect(result.status).toBe(200)
    expect(json(result)).toMatchObject({ ok: true, user: 'alice', domain: 'CORP', workstation: 'WS01' })
    expect(log.map(l => l.kind)).toEqual(['negotiate', 'authenticate'])
    expect(new Set(log.map(l => l.socketId)).size).toBe(1) // same connection
    expect(sentHeader(result, 'authorization')).toMatch(/^NTLM /)
  })

  it('voiden test : a wrong password is refused', async () => {
    const { handler } = ntlmServer('right')
    const { url } = await startServer(handler)
    const result = await send({ url, auth: ntlm('alice', 'wrong') })
    expect(result.status).toBe(401)
  })

  it('voiden test : sends the body once, with the last message (POST)', async () => {
    const { handler, log } = ntlmServer('pw')
    const { url } = await startServer(handler)
    const result = await send({ method: 'POST', url: `${url}/submit`, body: '{"a":1}', contentType: 'application/json', auth: ntlm('bob', 'pw') })
    expect(result.status).toBe(200)
    expect(json(result)).toMatchObject({ method: 'POST', body: '{"a":1}' })
    expect(log.find(l => l.kind === 'negotiate')!.bodyLength).toBe(0)
    expect(log.find(l => l.kind === 'authenticate')!.bodyLength).toBe(7)
  })

  it('voiden test : resolves {{variables}} in the credentials', async () => {
    variables.ntlmPassword = 'p@ss'
    try {
      const { handler } = ntlmServer('p@ss')
      const { url } = await startServer(handler)
      const result = await send({ url, auth: ntlm('carol', '{{ntlmPassword}}') })
      expect(result.status).toBe(200)
    } finally {
      delete variables.ntlmPassword
    }
  })

  it('voiden test : non-ASCII credentials work', async () => {
    const { handler } = ntlmServer('Päss wörd')
    const { url } = await startServer(handler)
    const result = await send({ url, auth: ntlm('Usér', 'Päss wörd') })
    expect(result.status).toBe(200)
    expect(json(result).user).toBe('Usér')
  })

  it('voiden test : a server that does not use NTLM is left alone', async () => {
    const { url } = await startServer((_req, res) => respond(res, 200, { open: true }))
    const result = await send({ url, auth: ntlm('u', 'p') })
    expect(result.status).toBe(200)
    expect(sentHeader(result, 'authorization')).toBeUndefined()
  })

  it('voiden test : a 401 that offers something other than NTLM is shown as it is', async () => {
    const { url } = await startServer((_req, res) => respond(res, 401, { error: 'basic only' }, { 'www-authenticate': 'Basic realm="x"' }))
    const result = await send({ url, auth: ntlm('u', 'p') })
    expect(result.status).toBe(401)
  })

  it('voiden test : needs a username', async () => {
    const { url } = await startServer((_req, res) => respond(res, 401))
    await expect(send({ url, auth: ntlm('', 'p') })).rejects.toThrow(/username is required/)
  })
})

// ─── all types ────────────────────────────────────────────────────────────────

describe('executeSecureRequest: auth that is not handled here', () => {
  it.each([['bearer-token'], ['basic-auth'], ['oauth2'], ['api-key'], ['oauth1']])(
    'voiden test : %s is left to the app and adds nothing',
    async type => {
      let received: string | undefined = 'unset'
      const { url } = await startServer((req, res) => { received = req.headers.authorization; respond(res, 200) })
      await send({ url, auth: { enabled: true, type, config: { token: 'x' } } })
      expect(received).toBeUndefined()
    },
  )

  it('voiden test : disabled auth is ignored', async () => {
    let received: string | undefined = 'unset'
    const { url } = await startServer((req, res) => { received = req.headers.authorization; respond(res, 200) })
    await send({ url, auth: { enabled: false, type: 'aws-signature', config: { accessKey: 'a', secretKey: 'b' } } })
    expect(received).toBeUndefined()
  })

  it('voiden test : a request without auth is unchanged', async () => {
    const { url } = await startServer((_req, res) => respond(res, 200, { plain: true }))
    expect(json(await send({ url }))).toEqual({ plain: true })
  })
})
