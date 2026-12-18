import http from 'node:http'
import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { MemoryJar } from '@voiden/executors'
import { createCliScriptSendRequest } from '../cliElectron.js'

const servers: http.Server[] = []

// /login sets a session cookie; every other path echoes the Cookie header it received.
async function startServer(): Promise<string> {
  const server = http.createServer((req, res) => {
    if (req.url === '/login') {
      res.setHeader('Set-Cookie', 'sid=abc123; Path=/')
      res.end('logged in')
      return
    }
    res.end(`cookie:${req.headers.cookie ?? ''}`)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))))
})

describe('voiden.sendRequest() and the cookie jar', () => {
  it('stores a cookie from a login and sends it on the next sub-request', async () => {
    const base = await startServer()
    const jar = new MemoryJar()
    const send = createCliScriptSendRequest({}, {}, undefined, undefined, jar)

    await send(`${base}/login`)
    expect(jar.list().map(cookie => cookie.name)).toEqual(['sid'])

    const me = await send(`${base}/me`)
    expect(me.body).toBe('cookie:sid=abc123')
  })

  it('shares the jar with whoever else uses it, such as the request that follows the script', async () => {
    const base = await startServer()
    const jar = new MemoryJar()
    await createCliScriptSendRequest({}, {}, undefined, undefined, jar)(`${base}/login`)

    // A second helper on the same jar, as the main request would have, sees the login.
    const mainRequest = await createCliScriptSendRequest({}, {}, undefined, undefined, jar)(`${base}/me`)
    expect(mainRequest.body).toBe('cookie:sid=abc123')
  })

  it('sends and stores nothing when no jar is given', async () => {
    const base = await startServer()
    const send = createCliScriptSendRequest({}, {})

    await send(`${base}/login`)
    const me = await send(`${base}/me`)
    expect(me.body).toBe('cookie:')
  })

  it('sends no stored cookies to a different host', async () => {
    const base = await startServer()
    const jar = new MemoryJar()
    const send = createCliScriptSendRequest({}, {}, undefined, undefined, jar)
    await send(`${base}/login`)

    const other = base.replace('127.0.0.1', 'localhost')
    const me = await send(`${other}/me`)
    expect(me.body).toBe('cookie:')
  })
})
