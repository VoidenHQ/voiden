/**
 * MD4 (RFC 1320).
 *
 * NTLM hashes the password with MD4, and neither OpenSSL 3's default provider nor
 * Electron's BoringSSL offers it, so `createHash('md4')` is not an option.
 * MD4 is only used here because the NTLM protocol demands it.
 */

import { Buffer } from 'node:buffer'

const rotl = (x: number, n: number): number => (x << n) | (x >>> (32 - n))

const F = (x: number, y: number, z: number): number => (x & y) | (~x & z)
const G = (x: number, y: number, z: number): number => (x & y) | (x & z) | (y & z)
const H = (x: number, y: number, z: number): number => x ^ y ^ z

const ROUND2_K = 0x5a827999
const ROUND3_K = 0x6ed9eba1

const ROUND2_ORDER = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15]
const ROUND3_ORDER = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15]
const SHIFTS_1 = [3, 7, 11, 19]
const SHIFTS_2 = [3, 5, 9, 13]
const SHIFTS_3 = [3, 9, 11, 15]

export function md4(input: Uint8Array): Buffer {
  const length = input.length
  // Pad: 0x80, zeros up to 56 mod 64, then the bit length as a 64-bit little-endian number.
  const paddedLength = (((length + 8) >> 6) + 1) << 6
  const padded = Buffer.alloc(paddedLength)
  padded.set(input)
  padded[length] = 0x80
  padded.writeUInt32LE((length << 3) >>> 0, paddedLength - 8)
  padded.writeUInt32LE(Math.floor(length / 0x20000000) >>> 0, paddedLength - 4)

  let a0 = 0x67452301
  let b0 = 0xefcdab89 | 0
  let c0 = 0x98badcfe | 0
  let d0 = 0x10325476

  const X = new Array<number>(16)
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) X[i] = padded.readInt32LE(offset + i * 4)

    let a = a0
    let b = b0
    let c = c0
    let d = d0

    // Each step updates the first variable, then the four rotate: (a, b, c, d) -> (d, new, b, c).
    for (let i = 0; i < 16; i++) {
      const t = rotl((a + F(b, c, d) + X[i]) | 0, SHIFTS_1[i % 4])
      a = d; d = c; c = b; b = t
    }
    for (let i = 0; i < 16; i++) {
      const t = rotl((a + G(b, c, d) + X[ROUND2_ORDER[i]] + ROUND2_K) | 0, SHIFTS_2[i % 4])
      a = d; d = c; c = b; b = t
    }
    for (let i = 0; i < 16; i++) {
      const t = rotl((a + H(b, c, d) + X[ROUND3_ORDER[i]] + ROUND3_K) | 0, SHIFTS_3[i % 4])
      a = d; d = c; c = b; b = t
    }

    a0 = (a0 + a) | 0
    b0 = (b0 + b) | 0
    c0 = (c0 + c) | 0
    d0 = (d0 + d) | 0
  }

  const out = Buffer.alloc(16)
  out.writeInt32LE(a0, 0)
  out.writeInt32LE(b0, 4)
  out.writeInt32LE(c0, 8)
  out.writeInt32LE(d0, 12)
  return out
}
