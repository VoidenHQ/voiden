import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { exportToCsv } from '../report/csv.js'
import { exportToHtml } from '../report/html.js'
import { exportToJunit } from '../report/junit.js'
import { maskSecrets } from '../report/maskSecrets.js'
import { printRequestResult } from '../cliPrint.js'
import { apiKeyNames } from '../runner.js'
import { upsertResponseBlock } from '../resultBlock.js'
import { parseVoidFile } from '@voiden/executors'
import type { RunEntry, RunResult } from '../types.js'

const entry = (result: Partial<RunResult>): RunEntry => ({
  file: 'a.void',
  result: { protocol: 'rest', url: 'https://api.test/users', success: true, durationMs: 1, ...result } as RunResult,
})

const cases: Array<[name: string, secret: string, result: Partial<RunResult>]> = [
  ['bearer token', 'bearer-secret-1', { requestHeaders: { Authorization: 'Bearer bearer-secret-1' } }],
  ['basic credentials', 'YWxpY2U6aHVudGVyMg==', { requestHeaders: { authorization: 'Basic YWxpY2U6aHVudGVyMg==' } }],
  ['api key header', 'key-secret-3', { requestHeaders: { 'X-API-Key': 'key-secret-3' } }],
  ['request cookie', 'cookie-secret-4', { requestHeaders: { Cookie: 'session=cookie-secret-4; theme=dark' } }],
  ['set-cookie', 'cookie-secret-5', { responseHeaders: { 'set-cookie': 'sid=cookie-secret-5; HttpOnly' } }],
  ['query api key', 'query-secret-6', { url: 'https://api.test/x?page=2&api_key=query-secret-6' }],
  ['url password', 'url-secret-7', { url: 'https://bob:url-secret-7@api.test/x' }],
  ['json password', 'short7', { requestBody: '{ "password": "short7" }' }],
  ['json access_token', 'resp-secret-9', { body: '{"access_token":"resp-secret-9"}' }],
  ['camelCase token', 'resp-secret-10', { body: '{"refreshToken":"resp-secret-10"}' }],
  ['form body', 'form-secret-11', { requestBody: 'grant_type=client_credentials&client_secret=form-secret-11' }],
  ['token echoed under another key', 'echo-secret-12', {
    requestHeaders: { Authorization: 'Bearer echo-secret-12' }, body: '{"youSent":"echo-secret-12"}',
  }],
  ['token in an error message', 'error-secret-13', {
    success: false, error: 'GET https://api.test/?token=error-secret-13 failed',
  }],
  ['token in a failed assertion', 'assert-secret-14', {
    success: false,
    requestHeaders: { Authorization: 'Bearer assert-secret-14' },
    reportEntries: [{ type: 'assertion', message: 'auth header', passed: false, actual: 'Bearer assert-secret-14', expected: 'nope' }],
  }],
  ['xml password', 'xml-secret-16', { requestBody: '<login><user>alice</user><password>xml-secret-16</password></login>' }],
  ['namespaced xml password', 'xml-secret-17', { body: '<a:Password type="text">xml-secret-17</a:Password>' }],
  ['yaml password', 'yaml-secret-18', { requestBody: 'user: alice\npassword: yaml-secret-18\n' }],
  ['quoted yaml password', 'yaml-secret-19', { requestBody: 'db:\n  password: "yaml-secret-19"\n' }],
  ['multipart password', 'multi-secret-20', { requestBody: 'user: alice\npassword: multi-secret-20' }],
  ['raw multipart password', 'multi-secret-21', { body: '--x\r\nContent-Disposition: form-data; name="password"\r\n\r\nmulti-secret-21\r\n--x--' }],
  ['numeric json password', '98765432', { requestBody: '{"password": 98765432}' }],
  ['custom header named by an auth block', 'acme-secret-22', {
    secretNames: ['X-Acme'], requestHeaders: { 'X-Acme': 'acme-secret-22' },
  }],
]

describe('secrets in reports', () => {
  let dir: string
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'voiden-mask-')) })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it.each(cases)('keeps the %s out of CSV, HTML and JUnit', (_name, secret, result) => {
    const results = [entry(result)]
    for (const file of [
      exportToCsv(results, join(dir, 'r.csv')),
      exportToHtml(results, 0, join(dir, 'r.html')),
      exportToJunit(results, join(dir, 'r.xml')),
    ]) {
      expect(readFileSync(file, 'utf-8'), file).not.toContain(secret)
    }
  })

  it('masks a token from one request when a later response repeats it', () => {
    const results = [
      entry({ body: '{"access_token":"shared-secret-15"}' }),
      entry({ body: '{"message":"logged in with shared-secret-15"}' }),
    ]
    expect(JSON.stringify(maskSecrets(results))).not.toContain('shared-secret-15')
  })

  it('does not change the results it is given', () => {
    const results = [entry({ requestHeaders: { Authorization: 'Bearer keep-me-12345' }, body: '{"token":"keep-me-too"}' })]
    const before = structuredClone(results)
    maskSecrets(results)
    expect(results).toEqual(before)
  })

  describe('terminal output', () => {
    const printed = (result: Partial<RunResult>, showSecrets?: boolean) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      try {
        printRequestResult(entry(result).result, 'a.void', 1, 1, true, true, true, showSecrets)
        return log.mock.calls.flat().join('\n')
      } finally {
        log.mockRestore()
      }
    }

    it.each(cases)('keeps the %s out of the terminal', (_name, secret, result) => {
      expect(printed(result)).not.toContain(secret)
    })

    it('prints the real value when secrets are explicitly requested', () => {
      expect(printed({ requestHeaders: { Authorization: 'Bearer on-purpose-123' } }, true)).toContain('on-purpose-123')
    })
  })

  it('learns the header name from an API key auth block in a .void file', () => {
    const blocks = parseVoidFile([
      '```void', '---', 'type: auth', 'attrs:', '  uid: "a"', '  authType: apiKey', 'content:',
      '  - type: table', '    rows:',
      '      - attrs: { disabled: false }', '        row: [key, "{{HEADER_NAME}}"]',
      '      - attrs: { disabled: false }', '        row: [value, whatever]',
      '---', '```', '',
    ].join('\n'))
    expect(apiKeyNames(blocks, { HEADER_NAME: 'X-Acme' }, {})).toEqual(['X-Acme'])
  })

  describe('results saved into a .void file', () => {
    const request = ['```void', '---', 'type: request', 'attrs:', '  uid: req-1', '---', '```', '']
    const saved = (result: Partial<RunResult>, extraBlocks: string[] = []) => {
      const file = join(dir, 'saved.void')
      writeFileSync(file, [...request, ...extraBlocks].join('\n'))
      upsertResponseBlock(file, 'req-1', entry(result).result)
      return readFileSync(file, 'utf-8')
    }

    it('masks the token in the request headers and where the response echoes it', () => {
      const text = saved({
        requestHeaders: { Authorization: 'Bearer saved-secret-30' },
        body: '{"youSent":"saved-secret-30"}',
      })
      expect(text).not.toContain('saved-secret-30')
      expect(text).toContain('Bearer ****')
    })

    it('masks an API key under a custom name, even when the caller sends no secretNames', () => {
      const auth = [
        '```void', '---', 'type: auth', 'attrs:', '  uid: auth-1', '  authType: apiKey', 'content:',
        '  - type: table', '    rows:',
        '      - attrs: { disabled: false }', '        row: [key, X-Acme]',
        '      - attrs: { disabled: false }', '        row: [value, "{{ACME}}"]',
        '---', '```', '',
      ]
      expect(saved({ requestHeaders: { 'X-Acme': 'saved-secret-31' } }, auth)).not.toContain('saved-secret-31')
    })

    it('masks a secret that straddles the point where a long body is cut', () => {
      const body = 'x'.repeat(19_990) + 'saved-secret-32'
      const text = saved({ requestHeaders: { Authorization: 'Bearer saved-secret-32' }, body })
      expect(text).not.toContain('saved-secr')
    })
  })

  it('leaves ordinary data readable', () => {
    const results = [entry({
      url: 'https://api.test/users?page=2&sort=name',
      requestHeaders: { 'Content-Type': 'application/json', Authorization: 'Bearer abcdef123456' },
      body: '{"name":"Alice","token_type":"Bearer","max_tokens":100,"author":"Bob"}',
    })]
    const [{ result }] = maskSecrets(results)
    expect(result.url).toBe(results[0].result.url)
    expect(result.body).toBe(results[0].result.body)
    expect(result.requestHeaders).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer ****' })
  })
})
