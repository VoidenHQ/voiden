import { describe, expect, it } from 'vitest'
import { signAwsV4 } from '../auth/awsSigV4.js'

const ACCESS_KEY = 'AKIDEXAMPLE'
const SECRET_KEY = 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY'
const DATE = new Date('2015-08-30T12:36:00Z')

const sign = (overrides: Partial<Parameters<typeof signAwsV4>[0]>) =>
  signAwsV4({
    method: 'GET',
    url: 'https://example.amazonaws.com/',
    headers: {},
    accessKey: ACCESS_KEY,
    secretKey: SECRET_KEY,
    region: 'us-east-1',
    service: 'service',
    date: DATE,
    ...overrides,
  })

const signature = (headers: Record<string, string>) => headers.Authorization.match(/Signature=([0-9a-f]+)$/)?.[1]
const signedHeaders = (headers: Record<string, string>) => headers.Authorization.match(/SignedHeaders=([^,]+)/)?.[1]

describe('signAwsV4: the official AWS Signature V4 test suite', () => {
  it('voiden test : get-vanilla', () => {
    const headers = sign({})
    expect(headers['X-Amz-Date']).toBe('20150830T123600Z')
    expect(headers.Authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
    )
    expect(headers['X-Amz-Content-Sha256']).toBeUndefined()
  })

  it('voiden test : post-vanilla', () => {
    expect(signature(sign({ method: 'POST' }))).toBe('5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b')
  })

  it('voiden test : post-x-www-form-urlencoded signs content-type and the body hash', () => {
    const headers = sign({
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'Param1=value1',
    })
    expect(signedHeaders(headers)).toBe('content-type;host;x-amz-date')
    expect(signature(headers)).toBe('ff11897932ad3f4e8b18135d722051e5ac45fc38421b1da7b9d196a0fe09473a')
  })
})

// Expected values from an independent Python implementation written from the AWS documentation,
// which reproduces the three official vectors above.
describe('signAwsV4: cross-checked against the independent implementation', () => {
  it('voiden test : sorts query parameters', () => {
    expect(signature(sign({ url: 'https://example.amazonaws.com/?Param2=value2&Param1=value1' }))).toBe(
      'b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500',
    )
  })

  it('voiden test : session token is signed and sent', () => {
    const headers = sign({ sessionToken: 'FwoGZXIvYXdzEXAMPLETOKEN' })
    expect(headers['X-Amz-Security-Token']).toBe('FwoGZXIvYXdzEXAMPLETOKEN')
    expect(signedHeaders(headers)).toBe('host;x-amz-date;x-amz-security-token')
    expect(signature(headers)).toBe('fbb52cf6cc8f9c93c706993399e391e084c25a2708f7e61cf0b915c4dd44562a')
  })

  it('voiden test : encodes the path a second time for most services', () => {
    expect(signature(sign({ url: 'https://example.amazonaws.com/example%20space/a%2Fb' }))).toBe(
      'e211059338b8dab479c52c2296f9889ab56fb210be139adb6442400ebb17ed50',
    )
  })

  it('voiden test : S3 signs the path once and sends x-amz-content-sha256', () => {
    const headers = sign({ url: 'https://examplebucket.s3.amazonaws.com/my%20file.txt?versionId=abc', service: 's3' })
    expect(headers['X-Amz-Content-Sha256']).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(signedHeaders(headers)).toBe('host;x-amz-content-sha256;x-amz-date')
    expect(signature(headers)).toBe('5c9bb737a6293c434ba9ea1d0a6b25541997d495a516c8cc8d3c459dc1260e05')
  })

  it('voiden test : a body that cannot be hashed is sent as UNSIGNED-PAYLOAD', () => {
    const headers = sign({
      method: 'POST',
      url: 'https://example.amazonaws.com/upload',
      headers: { 'Content-Type': 'multipart/form-data; boundary=x' },
      body: null,
      region: 'eu-west-1',
      service: 'execute-api',
    })
    expect(headers['X-Amz-Content-Sha256']).toBe('UNSIGNED-PAYLOAD')
    expect(signedHeaders(headers)).toBe('content-type;host;x-amz-content-sha256;x-amz-date')
    expect(signature(headers)).toBe('c7bd14805ab72f2e3f35cbb03c170dbe200aa7e4c20991b28c7596361d9ba6e2')
  })

  it('voiden test : signs the port, x-amz-* headers and collapses header whitespace', () => {
    const headers = sign({
      method: 'PUT',
      url: 'https://localhost:8443/items/1',
      headers: { 'Content-Type': 'application/json', 'X-Amz-Target': 'Svc.Do', 'X-Amz-Meta-Tag': '  a   b ', Accept: '*/*' },
      body: '{"a":1}',
      service: 'execute-api',
    })
    expect(signedHeaders(headers)).toBe('content-type;host;x-amz-date;x-amz-meta-tag;x-amz-target')
    expect(signature(headers)).toBe('3153c5132089508910172dac989f24c7c11e76411bc8c89313863bc6af8d76eb')
  })
})

describe('signAwsV4: behaviour', () => {
  it('voiden test : is deterministic for a fixed time and changes with the secret', () => {
    expect(sign({}).Authorization).toBe(sign({}).Authorization)
    expect(sign({ secretKey: 'other' }).Authorization).not.toBe(sign({}).Authorization)
  })

  it('voiden test : the credential scope carries region and service', () => {
    const { Authorization } = sign({ region: 'ap-south-1', service: 'execute-api' })
    expect(Authorization).toContain('Credential=AKIDEXAMPLE/20150830/ap-south-1/execute-api/aws4_request')
  })

  it('voiden test : uses the current time when none is given', () => {
    const before = Date.now()
    const headers = signAwsV4({
      method: 'GET', url: 'https://example.amazonaws.com/', headers: {},
      accessKey: ACCESS_KEY, secretKey: SECRET_KEY, region: 'us-east-1', service: 'service',
    })
    const stamp = headers['X-Amz-Date']
    expect(stamp).toMatch(/^\d{8}T\d{6}Z$/)
    const signedAt = Date.UTC(+stamp.slice(0, 4), +stamp.slice(4, 6) - 1, +stamp.slice(6, 8), +stamp.slice(9, 11), +stamp.slice(11, 13), +stamp.slice(13, 15))
    expect(Math.abs(signedAt - before)).toBeLessThan(5000)
  })
})
