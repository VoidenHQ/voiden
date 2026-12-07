import { describe, expect, it } from 'vitest'
import { md4 } from '../auth/md4.js'

const hex = (s: string) => md4(Buffer.from(s, 'utf8')).toString('hex')

describe('md4', () => {
  // The test suite from RFC 1320, appendix A.5.
  it.each([
    ['', '31d6cfe0d16ae931b73c59d7e0c089c0'],
    ['a', 'bde52cb31de33e46245e05fbdbd6fb24'],
    ['abc', 'a448017aaf21d8525fc10ae87aa6729d'],
    ['message digest', 'd9130a8164549fe818874806e1c7014b'],
    ['abcdefghijklmnopqrstuvwxyz', 'd79e1c308aa5bbcdeea8ed63df412da9'],
    ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', '043f8582f241db351ce627e153e7f0e4'],
    ['12345678901234567890123456789012345678901234567890123456789012345678901234567890', 'e33b4ddc9c38f2199c3e7b164fcc0536'],
  ])('voiden test : matches the RFC 1320 vector for %j', (input, expected) => {
    expect(hex(input)).toBe(expected)
  })

  // Lengths either side of the 56 and 64 byte padding boundaries and across several blocks.
  // Expected values come from an independent MD4 written from the RFC's reference macros,
  // which itself reproduces every RFC 1320 vector above.
  it.each([
    [55, 'c889c81dd86c4d2e025778944ea02881'],
    [56, 'd5f9a9e9257077a5f08b0b92f348b0ad'],
    [57, '872097e6f78e3b53f890459d03bc6fb7'],
    [63, '7ea3da77432d44c323671097d1348fc8'],
    [64, '52f5076fabd22680234a3fa9f9dc5732'],
    [65, '330e377bf231f3cacfecc2c182fe7e5b'],
    [119, 'e65dd227ccef97fa1d34d70189120f76'],
    [120, 'b03ddbd470b47c013e0c7ab2ddd763db'],
    [1000, '5f1bf26a8067c9159b91f1440f7c9e8a'],
  ])('voiden test : matches the independent reference for %i bytes', (n, expected) => {
    expect(hex('a'.repeat(n as number))).toBe(expected)
  })

  it('voiden test : does not modify its input', () => {
    const input = Buffer.from('keep me', 'utf8')
    const copy = Buffer.from(input)
    md4(input)
    expect(input.equals(copy)).toBe(true)
  })
})
