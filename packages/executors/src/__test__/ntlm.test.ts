import { describe, expect, it } from 'vitest'
import {
  computeNtlmV2, createAuthenticateMessage, createNegotiateMessage, extractNtlmToken, fileTime, ntowfv2, parseChallengeMessage,
} from '../auth/ntlm.js'

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
const fromHex = (s: string) => Buffer.from(s, 'hex')

describe('NTLMv2 crypto: the MS-NLMP section 4.2.4 test values', () => {
  // User = "User", Domain = "Domain", Password = "Password", ServerChallenge = 0123456789abcdef,
  // ClientChallenge = aaaaaaaaaaaaaaaa, Time = 0, ServerName = Domain/Server AV pairs.
  const serverName = fromHex('02000c0044006f006d00610069006e0001000c0053006500720076006500720000000000')
  const input = {
    username: 'User', password: 'Password', domain: 'Domain',
    serverChallenge: fromHex('0123456789abcdef'),
    clientChallenge: Buffer.alloc(8, 0xaa),
    time: Buffer.alloc(8),
    targetInfo: serverName.subarray(0, serverName.length - 4), // the spec's ServerName without the trailing EOL pair
  }

  it('voiden test : NTOWFv2', () => {
    expect(hex(ntowfv2('Password', 'User', 'Domain'))).toBe('0c868a403bfd7a93a3001ef22ef02e3f')
  })

  it('voiden test : NTProofStr and the LMv2 response', () => {
    // The spec's example target info is the two AV pairs plus the terminating EOL pair.
    const result = computeNtlmV2({ ...input, targetInfo: serverName })
    expect(hex(result.ntProofStr)).toBe('68cd0ab851e51c96aabc927bebef6a1c')
    expect(hex(result.lmResponse)).toBe('86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa')
    expect(hex(result.ntResponse).startsWith('68cd0ab851e51c96aabc927bebef6a1c0101000000000000')).toBe(true)
  })

  it('voiden test : the LM response is left empty when the server sent a timestamp', () => {
    const result = computeNtlmV2({ ...input, targetInfo: serverName, serverSentTimestamp: true })
    expect(result.lmResponse.equals(Buffer.alloc(24))).toBe(true)
  })

  it('voiden test : uppercases the user name but not the domain when deriving the key', () => {
    expect(hex(ntowfv2('Password', 'user', 'Domain'))).toBe(hex(ntowfv2('Password', 'USER', 'Domain')))
    expect(hex(ntowfv2('Password', 'User', 'domain'))).not.toBe(hex(ntowfv2('Password', 'User', 'DOMAIN')))
  })

  it('voiden test : fileTime converts to 100ns ticks since 1601', () => {
    expect(fileTime(new Date('1601-01-01T00:00:00Z')).readBigUInt64LE()).toBe(0n)
    expect(fileTime(new Date('1970-01-01T00:00:00Z')).readBigUInt64LE()).toBe(116444736000000000n)
  })
})

describe('NTLM messages', () => {
  it('voiden test : the Negotiate message has the NTLMSSP signature, type 1 and Unicode + NTLM flags', () => {
    const message = createNegotiateMessage()
    expect(message.subarray(0, 8).toString('ascii')).toBe('NTLMSSP\0')
    expect(message.readUInt32LE(8)).toBe(1)
    const flags = message.readUInt32LE(12)
    expect(flags & 0x1).toBe(0x1) // unicode
    expect(flags & 0x200).toBe(0x200) // NTLM
    expect(flags & 0x800000).toBe(0x800000) // target info
    expect(message.length).toBe(32)
  })

  it('voiden test : extracts the NTLM token from a combined WWW-Authenticate value', () => {
    const token = Buffer.from('hello-token')
    expect(extractNtlmToken(`Negotiate, NTLM ${token.toString('base64')}`)?.equals(token)).toBe(true)
    expect(extractNtlmToken(`NTLM ${token.toString('base64')}`)?.equals(token)).toBe(true)
    expect(extractNtlmToken('NTLM')).toBeNull()
    expect(extractNtlmToken('Basic realm="x"')).toBeNull()
    expect(extractNtlmToken(null)).toBeNull()
  })

  it('voiden test : rejects a challenge that is not a type 2 NTLM message', () => {
    expect(() => parseChallengeMessage(Buffer.from('not an ntlm message at all, but long enough'))).toThrow(/invalid challenge/)
    const wrongType = createNegotiateMessage() // type 1, not 2
    expect(() => parseChallengeMessage(Buffer.concat([wrongType, Buffer.alloc(32)]))).toThrow(/invalid challenge/)
  })

  it('voiden test : rejects a truncated challenge', () => {
    const full = fromHex('4e544c4d53535000020000000000000030000000158289e20123456789abcdef0000000000000000300030003000000002000c0044006f006d00610069006e0001000c005300650072007600650072000700080000006dc64717da0100000000')
    expect(() => parseChallengeMessage(full.subarray(0, full.length - 10))).toThrow(/truncated/)
  })

  it('voiden test : reads the server challenge, flags, target info and timestamp', () => {
    const challenge = parseChallengeMessage(fromHex('4e544c4d53535000020000000000000030000000158289e20123456789abcdef0000000000000000300030003000000002000c0044006f006d00610069006e0001000c005300650072007600650072000700080000006dc64717da0100000000'))
    expect(hex(challenge.serverChallenge)).toBe('0123456789abcdef')
    expect(challenge.flags >>> 0).toBe(0xe2898215)
    expect(challenge.timestamp).toBeDefined()
    expect(challenge.timestamp!.readBigUInt64LE()).toBe((1700000000000n + 11644473600000n) * 10000n)
    expect(parseChallengeMessage(fromHex('4e544c4d53535000020000000000000030000000158289e20123456789abcdef0000000000000000240024003000000002000c0044006f006d00610069006e0001000c0053006500720076006500720000000000')).timestamp).toBeUndefined()
  })
})

// Full Authenticate messages, byte for byte, against an independent client written from MS-NLMP in
// Python (it reproduces the test values above). The credentials include non-ASCII characters.
describe('createAuthenticateMessage: cross-checked against the independent implementation', () => {
  const credentials = { username: 'Us\u00e9r', password: 'P\u00e4ss w0rd!', domain: 'DOM', workstation: 'WKS1' }
  const random = { clientChallenge: Buffer.alloc(8, 0xaa), now: new Date(1700000123456) }
  const cases = {
    'with a server timestamp (Unicode)': { type2: '4e544c4d53535000020000000000000030000000158289e20123456789abcdef0000000000000000300030003000000002000c0044006f006d00610069006e0001000c005300650072007600650072000700080000006dc64717da0100000000',
    type3: '4e544c4d53535000030000001800180056000000600060006e00000006000600400000000800080046000000080008004e00000000000000ce000000058289a044004f004d0055007300e900720057004b005300310000000000000000000000000000000000000000000000000069854e3210f7344b222389d1013a9c56010100000000000000006dc64717da01aaaaaaaaaaaaaaaa0000000002000c0044006f006d00610069006e0001000c005300650072007600650072000700080000006dc64717da010000000000000000' },
    'without a server timestamp (Unicode)': { type2: '4e544c4d53535000020000000000000030000000158289e20123456789abcdef0000000000000000240024003000000002000c0044006f006d00610069006e0001000c0053006500720076006500720000000000',
    type3: '4e544c4d53535000030000001800180056000000540054006e00000006000600400000000800080046000000080008004e00000000000000c2000000058289a044004f004d0055007300e900720057004b0053003100055a1eac437a678ce25b3c351f84312aaaaaaaaaaaaaaaaa15ebfc5176449b0341a1b3b34ce869e6010100000000000000e402104817da01aaaaaaaaaaaaaaaa0000000002000c0044006f006d00610069006e0001000c005300650072007600650072000000000000000000' },
    'OEM encoding (no Unicode flag)': { type2: '4e544c4d53535000020000000000000030000000148289e20123456789abcdef0000000000000000240024003000000002000c0044006f006d00610069006e0001000c0053006500720076006500720000000000',
    type3: '4e544c4d5353500003000000180018004b000000540054006300000003000300400000000400040043000000040004004700000000000000b7000000048289a0444f4d5573e972574b5331055a1eac437a678ce25b3c351f84312aaaaaaaaaaaaaaaaa15ebfc5176449b0341a1b3b34ce869e6010100000000000000e402104817da01aaaaaaaaaaaaaaaa0000000002000c0044006f006d00610069006e0001000c005300650072007600650072000000000000000000' },
  }
  it.each(Object.entries(cases))('voiden test : %s', (_name, vector) => {
    const message = createAuthenticateMessage(parseChallengeMessage(fromHex(vector.type2)), credentials, random)
    expect(hex(message)).toBe(vector.type3)
  })

  it('voiden test : never claims signing, sealing or key exchange', () => {
    const message = createAuthenticateMessage(
      parseChallengeMessage(fromHex('4e544c4d53535000020000000000000030000000158289e20123456789abcdef0000000000000000300030003000000002000c0044006f006d00610069006e0001000c005300650072007600650072000700080000006dc64717da0100000000')), credentials, random,
    )
    const flags = message.readUInt32LE(60)
    expect(flags & 0x10).toBe(0)
    expect(flags & 0x20).toBe(0)
    expect(flags & 0x40000000).toBe(0)
  })

  it('voiden test : uses a fresh random client challenge when none is given', () => {
    const challenge = parseChallengeMessage(fromHex('4e544c4d53535000020000000000000030000000158289e20123456789abcdef0000000000000000240024003000000002000c0044006f006d00610069006e0001000c0053006500720076006500720000000000'))
    const a = createAuthenticateMessage(challenge, credentials)
    const b = createAuthenticateMessage(challenge, credentials)
    expect(hex(a)).not.toBe(hex(b))
  })
})
