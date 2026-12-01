/**
 * NTLM authentication (NTLMv2), message layer.
 *
 * NTLM is a three-message handshake that authenticates the TCP connection:
 *
 *   1. client -> server   Authorization: NTLM <Negotiate>
 *   2. server -> client   401, WWW-Authenticate: NTLM <Challenge>
 *   3. client -> server   Authorization: NTLM <Authenticate>   (same connection)
 *
 * This file builds and reads the messages. Sending them, and keeping the connection, is the
 * caller's job (secureRequest.ts). Only NTLMv2 is implemented; NTLMv1 is long broken and
 * current servers don't need it. No signing or sealing is negotiated, which HTTP doesn't use.
 *
 * Spec: [MS-NLMP] https://learn.microsoft.com/openspecs/windows_protocols/ms-nlmp
 */

import { Buffer } from 'node:buffer'
import { createHmac, randomBytes } from 'node:crypto'
import { md4 } from './md4.js'

const SIGNATURE = Buffer.from('NTLMSSP\0', 'ascii')

const FLAG = {
  NEGOTIATE_UNICODE: 0x00000001,
  NEGOTIATE_OEM: 0x00000002,
  REQUEST_TARGET: 0x00000004,
  NEGOTIATE_SIGN: 0x00000010,
  NEGOTIATE_SEAL: 0x00000020,
  NEGOTIATE_NTLM: 0x00000200,
  NEGOTIATE_ALWAYS_SIGN: 0x00008000,
  NEGOTIATE_EXTENDED_SESSIONSECURITY: 0x00080000,
  NEGOTIATE_TARGET_INFO: 0x00800000,
  NEGOTIATE_VERSION: 0x02000000,
  NEGOTIATE_128: 0x20000000,
  NEGOTIATE_KEY_EXCH: 0x40000000,
  NEGOTIATE_56: 0x80000000,
} as const

// AV pair ids inside the Challenge's target info.
const AV_EOL = 0
const AV_TIMESTAMP = 7

/** What the Negotiate message asks the server for. */
const NEGOTIATE_FLAGS =
  (FLAG.NEGOTIATE_UNICODE | FLAG.NEGOTIATE_OEM | FLAG.REQUEST_TARGET | FLAG.NEGOTIATE_NTLM |
    FLAG.NEGOTIATE_ALWAYS_SIGN | FLAG.NEGOTIATE_EXTENDED_SESSIONSECURITY | FLAG.NEGOTIATE_TARGET_INFO |
    FLAG.NEGOTIATE_128 | FLAG.NEGOTIATE_56) >>> 0

/** Flags that promise features this client doesn't implement, so they are left out of the reply. */
const UNSUPPORTED_FLAGS = (FLAG.NEGOTIATE_SIGN | FLAG.NEGOTIATE_SEAL | FLAG.NEGOTIATE_KEY_EXCH | FLAG.NEGOTIATE_VERSION) >>> 0

export interface NtlmChallenge {
  flags: number
  serverChallenge: Buffer
  /** The server's target info (AV pairs), passed back inside the NTLMv2 response. */
  targetInfo: Buffer
  /** MsvAvTimestamp from the target info, when the server sent one. */
  timestamp?: Buffer
}

export interface NtlmCredentials {
  username: string
  password: string
  domain?: string
  workstation?: string
}

const utf16 = (value: string): Buffer => Buffer.from(value, 'utf16le')
const hmacMd5 = (key: Uint8Array, ...parts: Uint8Array[]): Buffer => {
  const h = createHmac('md5', key)
  for (const part of parts) h.update(part)
  return h.digest()
}

/** A security buffer: length, allocated length and offset of a field in the payload. */
function securityBuffer(length: number, offset: number): Buffer {
  const out = Buffer.alloc(8)
  out.writeUInt16LE(length, 0)
  out.writeUInt16LE(length, 2)
  out.writeUInt32LE(offset, 4)
  return out
}

/** Message 1: asks the server to start the handshake. */
export function createNegotiateMessage(): Buffer {
  const message = Buffer.alloc(32)
  SIGNATURE.copy(message, 0)
  message.writeUInt32LE(1, 8)
  message.writeUInt32LE(NEGOTIATE_FLAGS, 12)
  // No domain or workstation in this message: empty fields pointing at the end of the header.
  securityBuffer(0, 32).copy(message, 16)
  securityBuffer(0, 32).copy(message, 24)
  return message
}

/** Pull the NTLM token out of a `WWW-Authenticate` value. Returns null when there isn't one. */
export function extractNtlmToken(headerValue: string | null | undefined): Buffer | null {
  if (!headerValue) return null
  const match = headerValue.match(/(?:^|[\s,])NTLM\s+([A-Za-z0-9+/=]+)/i)
  return match ? Buffer.from(match[1], 'base64') : null
}

/** Read message 2, the server's challenge. */
export function parseChallengeMessage(message: Uint8Array): NtlmChallenge {
  const buf = Buffer.from(message)
  if (buf.length < 32 || !buf.subarray(0, 8).equals(SIGNATURE) || buf.readUInt32LE(8) !== 2) {
    throw new Error('NTLM authentication: the server sent an invalid challenge message')
  }
  const flags = buf.readUInt32LE(20)
  const serverChallenge = Buffer.from(buf.subarray(24, 32))

  let targetInfo = Buffer.alloc(0)
  if ((flags & FLAG.NEGOTIATE_TARGET_INFO) !== 0 && buf.length >= 48) {
    const length = buf.readUInt16LE(40)
    const offset = buf.readUInt32LE(44)
    if (offset + length > buf.length) throw new Error('NTLM authentication: the challenge message is truncated')
    targetInfo = Buffer.from(buf.subarray(offset, offset + length))
  }

  // Walk the AV pairs for a timestamp: [id: u16][length: u16][value].
  let timestamp: Buffer | undefined
  for (let pos = 0; pos + 4 <= targetInfo.length; ) {
    const id = targetInfo.readUInt16LE(pos)
    const length = targetInfo.readUInt16LE(pos + 2)
    if (id === AV_EOL) break
    if (id === AV_TIMESTAMP && length === 8) timestamp = Buffer.from(targetInfo.subarray(pos + 4, pos + 12))
    pos += 4 + length
  }

  return { flags, serverChallenge, targetInfo, timestamp }
}

/** NTOWFv2: the NTLMv2 key, an HMAC-MD5 of the user and domain under the MD4 of the password. */
export function ntowfv2(password: string, username: string, domain: string): Buffer {
  return hmacMd5(md4(utf16(password)), utf16(username.toUpperCase() + domain))
}

/** Windows FILETIME (100 ns ticks since 1601) as 8 little-endian bytes. */
export function fileTime(date: Date = new Date()): Buffer {
  const ticks = (BigInt(date.getTime()) + 11644473600000n) * 10000n
  const out = Buffer.alloc(8)
  out.writeBigUInt64LE(ticks)
  return out
}

export interface NtlmV2Input {
  username: string
  password: string
  domain: string
  serverChallenge: Uint8Array
  clientChallenge: Uint8Array
  /** FILETIME for the response blob. */
  time: Uint8Array
  targetInfo: Uint8Array
  /** True when the server's target info carried a timestamp (the LM response is then left empty). */
  serverSentTimestamp?: boolean
}

export interface NtlmV2Response {
  ntowfv2: Buffer
  ntProofStr: Buffer
  ntResponse: Buffer
  lmResponse: Buffer
}

/** The NTLMv2 responses (MS-NLMP 3.3.2). */
export function computeNtlmV2(input: NtlmV2Input): NtlmV2Response {
  const key = ntowfv2(input.password, input.username, input.domain)

  const temp = Buffer.concat([
    Buffer.from([0x01, 0x01, 0, 0, 0, 0, 0, 0]), // response version, hi version, reserved
    Buffer.from(input.time),
    Buffer.from(input.clientChallenge),
    Buffer.alloc(4),
    Buffer.from(input.targetInfo),
    Buffer.alloc(4),
  ])
  const ntProofStr = hmacMd5(key, input.serverChallenge, temp)
  const ntResponse = Buffer.concat([ntProofStr, temp])

  const lmResponse = input.serverSentTimestamp
    ? Buffer.alloc(24)
    : Buffer.concat([hmacMd5(key, input.serverChallenge, input.clientChallenge), Buffer.from(input.clientChallenge)])

  return { ntowfv2: key, ntProofStr, ntResponse, lmResponse }
}

/** Message 3: the client's answer to the challenge. */
export function createAuthenticateMessage(
  challenge: NtlmChallenge,
  credentials: NtlmCredentials,
  random: { clientChallenge?: Uint8Array; now?: Date } = {},
): Buffer {
  const domain = credentials.domain ?? ''
  const workstation = credentials.workstation ?? ''
  const unicode = (challenge.flags & FLAG.NEGOTIATE_UNICODE) !== 0
  const encode = (value: string): Buffer => (unicode ? utf16(value) : Buffer.from(value, 'latin1'))

  const { ntResponse, lmResponse } = computeNtlmV2({
    username: credentials.username,
    password: credentials.password,
    domain,
    serverChallenge: challenge.serverChallenge,
    clientChallenge: random.clientChallenge ?? randomBytes(8),
    time: challenge.timestamp ?? fileTime(random.now),
    targetInfo: challenge.targetInfo,
    serverSentTimestamp: challenge.timestamp !== undefined,
  })

  const fields = [encode(domain), encode(credentials.username), encode(workstation), lmResponse, ntResponse, Buffer.alloc(0)]
  const HEADER_LENGTH = 64
  const header = Buffer.alloc(HEADER_LENGTH)
  SIGNATURE.copy(header, 0)
  header.writeUInt32LE(3, 8)

  // Header order: LM response, NT response, domain, user, workstation, session key.
  const order = [3, 4, 0, 1, 2, 5]
  let offset = HEADER_LENGTH
  const offsets: number[] = []
  for (const field of fields) {
    offsets.push(offset)
    offset += field.length
  }
  order.forEach((fieldIndex, slot) => {
    securityBuffer(fields[fieldIndex].length, offsets[fieldIndex]).copy(header, 12 + slot * 8)
  })

  const flags = (challenge.flags & ~UNSUPPORTED_FLAGS) >>> 0
  header.writeUInt32LE(flags, 60)

  return Buffer.concat([header, ...fields])
}
