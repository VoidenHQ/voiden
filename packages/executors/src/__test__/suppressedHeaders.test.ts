import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { executeSecureRequest, type SecureHttpResult } from '../secureRequest.js'
import { MemoryJar } from '../cookies/jar.js'

const servers: http.Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(s => new Promise(resolve => { s.closeAllConnections?.(); s.close(resolve) })))
})

/** A server that answers with the headers it received. */
async function echo(): Promise<string> {
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end(JSON.stringify(req.headers))) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function receivedHeaders(state: Record<string, any>, cookieJar?: MemoryJar): Promise<Record<string, string>> {
  const result = await executeSecureRequest(
    { headers: [], queryParams: [], pathParams: [], method: 'GET', ...state } as any,
    { replaceVar: async (text: string) => text, cookieJar },
  ) as SecureHttpResult
  return JSON.parse(result.body!.toString())
}

describe('headers a script removed (metadata.suppressedHeaders)', () => {
  it('sends the default headers when nothing was removed', async () => {
    const got = await receivedHeaders({ url: await echo() })
    expect(got['user-agent']).toBe('Voiden/1.0 (Electron)')
    expect(got.accept).toBe('*/*')
  })

  it('leaves out a default header the script removed, whatever the case', async () => {
    const got = await receivedHeaders({ url: await echo(), metadata: { suppressedHeaders: ['user-agent', 'Accept-Language'] } })
    expect(got['user-agent']).toBe('')
    expect(got['accept-language']).toBe('')
    expect(got.accept).toBe('*/*')
    // Not filled in by the HTTP client, so really gone.
    const more = await receivedHeaders({ url: await echo(), metadata: { suppressedHeaders: ['sec-fetch-site', 'sec-fetch-dest'] } })
    expect(more['sec-fetch-site']).toBeUndefined()
    expect(more['sec-fetch-dest']).toBeUndefined()
  })

  it('keeps a header the request itself has, such as one added again after the removal', async () => {
    const got = await receivedHeaders({
      url: await echo(),
      headers: [{ key: 'User-Agent', value: 'mine/1' }],
      metadata: { suppressedHeaders: ['user-agent'] },
    })
    expect(got['user-agent']).toBe('mine/1')
  })

  it('does not count a disabled header as one the request has', async () => {
    const got = await receivedHeaders({
      url: await echo(),
      headers: [{ key: 'User-Agent', value: 'mine/1', enabled: false }],
      metadata: { suppressedHeaders: ['user-agent'] },
    })
    expect(got['user-agent']).toBe('')
  })

  it('leaves out the Content-Type taken from the body', async () => {
    const url = await echo()
    const plain = await receivedHeaders({ url, method: 'POST', body: '{"a":1}', contentType: 'application/json' })
    expect(plain['content-type']).toBe('application/json')
    const removed = await receivedHeaders({ url, method: 'POST', body: '{"a":1}', contentType: 'application/json', metadata: { suppressedHeaders: ['content-type'] } })
    expect(removed['content-type']).toBeUndefined()
  })

  it('leaves jar cookies alone: cookie_jar: false is how they are turned off', async () => {
    const url = await echo()
    const jar = new MemoryJar()
    await jar.setCookies(url, ['sid=abc; Path=/'])
    expect((await receivedHeaders({ url, metadata: { suppressedHeaders: ['cookie'] } }, jar)).cookie).toBe('sid=abc')
    expect((await receivedHeaders({ url, metadata: { cookie_jar: false } }, jar)).cookie).toBeUndefined()
  })
})
