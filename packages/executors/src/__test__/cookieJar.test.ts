import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { executeSecureRequest, type SecureHttpResult } from '../secureRequest.js'
import { MemoryJar, applyCookieOperations, matchCookies, storeResponseCookies } from '../cookies/jar.js'
import { COOKIES_FILE, FileJar, cookieEnvironmentKey, readCookieFile } from '../cookies/fileStore.js'

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void
const servers: http.Server[] = []
const folders: string[] = []

async function startServer(handler: Handler): Promise<{ url: string; port: number }> {
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => handler(req, res)) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, port }
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(s => new Promise(resolve => { s.closeAllConnections?.(); s.close(resolve) })))
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true })
})

const send = async (state: Record<string, any>, cookieJar?: MemoryJar | FileJar, followRedirects = true) =>
  executeSecureRequest(
    { headers: [], queryParams: [], pathParams: [], method: 'GET', ...state } as any,
    { replaceVar: async (text: string) => text, cookieJar, followRedirects },
  ) as Promise<SecureHttpResult>

/** Echoes the Cookie header; /login sets a session, /login302 sets it on a redirect. */
const app: Handler = (req, res) => {
  if (req.url === '/login') res.setHeader('Set-Cookie', ['sid=abc; Path=/; HttpOnly', 'theme=dark'])
  if (req.url === '/login302') {
    res.writeHead(302, { 'Set-Cookie': 'sid=redirected; Path=/', Location: '/me' })
    return res.end()
  }
  res.end(JSON.stringify({ method: req.method, cookie: req.headers.cookie ?? null, auth: req.headers.authorization ?? null }))
}

const echo = (result: SecureHttpResult) => JSON.parse(result.body!.toString())

describe('cookie jar with requests', () => {
  it('voiden test : sends the login cookies on the next request', async () => {
    const { url } = await startServer(app)
    const jar = new MemoryJar()
    await send({ url: `${url}/login` }, jar)
    expect(echo(await send({ url: `${url}/me` }, jar)).cookie).toBe('sid=abc; theme=dark')
  })

  it('voiden test : keeps a cookie set on a 302 and sends it to the redirect target', async () => {
    const { url } = await startServer(app)
    const jar = new MemoryJar()
    const result = await send({ url: `${url}/login302`, method: 'POST' }, jar)
    expect(echo(result)).toMatchObject({ method: 'GET', cookie: 'sid=redirected' })
  })

  it('voiden test : stores the cookie but does not follow when redirects are off', async () => {
    const { url } = await startServer(app)
    const jar = new MemoryJar()
    const result = await send({ url: `${url}/login302` }, jar, false)
    expect(result.status).toBe(302)
    expect(jar.list().map(c => c.value)).toEqual(['redirected'])
  })

  it('voiden test : a cookie written on the request wins over a stored one', async () => {
    const { url } = await startServer(app)
    const jar = new MemoryJar()
    await send({ url: `${url}/login` }, jar)
    const result = await send({ url: `${url}/me`, cookies: [{ key: 'sid', value: 'mine', enabled: true }] }, jar)
    expect(echo(result).cookie).toBe('sid=mine; theme=dark')
    expect(result.requestMeta.headers).toContainEqual({ key: 'Cookie', value: 'sid=mine; theme=dark' })
  })

  it('voiden test : cookie_jar false sends and stores nothing', async () => {
    const { url } = await startServer(app)
    const jar = new MemoryJar()
    await send({ url: `${url}/login` }, jar)
    expect(echo(await send({ url: `${url}/me`, metadata: { cookie_jar: false } }, jar)).cookie).toBeNull()
    const empty = new MemoryJar()
    await send({ url: `${url}/login`, metadata: { cookie_jar: false } }, empty)
    expect(empty.list()).toEqual([])
  })

  it('voiden test : a redirect to another host gets neither the credentials nor the cookies', async () => {
    const other = await startServer(app)
    const { url } = await startServer((_req, res) => {
      res.writeHead(302, { Location: `http://localhost:${other.port}/me` })
      res.end()
    })
    const jar = new MemoryJar()
    jar.apply([{ op: 'set', name: 'sid', value: 'abc', url }])
    const result = await send({
      url,
      headers: [{ key: 'Authorization', value: 'Bearer secret' }],
      cookies: [{ key: 'manual', value: '1', enabled: true }],
    }, jar)
    expect(echo(result)).toMatchObject({ cookie: null, auth: null })
  })

  it('voiden test : stops a redirect loop', async () => {
    const { url } = await startServer((_req, res) => { res.writeHead(302, { Location: '/' }); res.end() })
    await expect(send({ url }, new MemoryJar())).rejects.toThrow(/Too many redirects/)
  })

  it('voiden test : keeps the cookie from a Digest challenge for the retry', async () => {
    const { url } = await startServer((req, res) => {
      if (!req.headers.authorization) {
        res.writeHead(401, { 'WWW-Authenticate': 'Digest realm="r", nonce="n", qop="auth"', 'Set-Cookie': 'node=7' })
        return res.end()
      }
      app(req, res)
    })
    const result = await send({ url, auth: { type: 'digest-auth', config: { username: 'u', password: 'p' } } }, new MemoryJar())
    expect(echo(result).cookie).toBe('node=7')
  })
})

describe('cookie rules', () => {
  const store = (header: string, url = 'https://api.example.com/v1/login') => storeResponseCookies([], url, [header])
  const names = (cookies: ReturnType<typeof store>, url: string) => matchCookies(cookies, url).map(c => c.name)

  it('voiden test : honors Domain, Path and Secure', () => {
    expect(names(store('a=1; Path=/'), 'https://other.example.com/')).toEqual([])
    expect(names(store('a=1; Domain=example.com; Path=/'), 'https://other.example.com/')).toEqual(['a'])
    expect(names(store('a=1; Path=/v1'), 'https://api.example.com/v2')).toEqual([])
    expect(names(store('a=1; Path=/; Secure'), 'http://api.example.com/')).toEqual([])
  })

  it('voiden test : drops expired cookies and rejects foreign or public-suffix domains', () => {
    expect(store('a=1; Max-Age=0')).toEqual([])
    expect(store('a=1; Expires=Thu, 01 Jan 1970 00:00:00 GMT')).toEqual([])
    expect(store('a=1; Domain=evil.test')).toEqual([])
    expect(store('a=1; Domain=com')).toEqual([])
    const kept = store('a=1; Path=/')
    expect(storeResponseCookies(kept, 'https://api.example.com/', ['a=1; Path=/; Max-Age=0'])).toEqual([])
  })

  it('voiden test : set and clear operations', () => {
    let cookies = applyCookieOperations([], [
      { op: 'set', name: 'a', value: '1' },
      { op: 'set', name: 'b', value: '2', domain: '.example.com' },
    ], 'https://api.example.com/x')
    expect(names(cookies, 'https://api.example.com/').sort()).toEqual(['a', 'b'])
    expect(names(cookies, 'https://www.example.com/')).toEqual(['b'])
    cookies = applyCookieOperations(cookies, [{ op: 'clear', name: 'a' }])
    expect(cookies.map(c => c.name)).toEqual(['b'])
    expect(applyCookieOperations(cookies, [{ op: 'clear' }])).toEqual([])
  })
})

describe('saved cookies', () => {
  it('voiden test : a jar that cannot be saved does not fail the request', async () => {
    const { url } = await startServer(app)
    const broken = {
      getCookies: () => { throw new Error('unreadable') },
      setCookies: () => { throw new Error('read-only') },
    } as unknown as MemoryJar
    expect((await send({ url: `${url}/login` }, broken)).status).toBe(200)
  })

  it('voiden test : keeps the saved cookies out of git', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cookies-'))
    folders.push(root)
    fs.mkdirSync(path.join(root, '.voiden'))
    fs.writeFileSync(path.join(root, '.voiden', '.gitignore'), 'history')
    const jar = new FileJar(root, 'k')
    jar.setCookies('http://localhost/', ['a=1'])
    jar.setCookies('http://localhost/', ['b=2'])
    expect(fs.readFileSync(path.join(root, '.voiden', '.gitignore'), 'utf8')).toBe('history\ncookies.json*\n')
  })

  it('voiden test : cleans up a typed domain and rejects a bad date', () => {
    for (const domain of ['https://api.example.com', 'api.example.com:3000/path', '  API.Example.com ']) {
      const cookies = applyCookieOperations([], [{ op: 'set', name: 'n', value: 'v', domain }])
      expect(matchCookies(cookies, 'http://api.example.com/').map(c => c.name)).toEqual(['n'])
    }
    expect(() => applyCookieOperations([], [{ op: 'set', name: 'n', value: 'v', domain: 'a.com', expires: 'soon' }]))
      .toThrow(/"soon" is not a date/)
  })

  it('voiden test : keeps environments apart on disk', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cookies-'))
    folders.push(root)
    const dev = new FileJar(root, cookieEnvironmentKey(root, undefined, 'dev'))
    const prod = new FileJar(root, cookieEnvironmentKey(root, 'default', 'prod'))
    dev.setCookies('http://localhost/', ['sid=dev; Path=/'])
    expect(prod.getCookies('http://localhost/')).toEqual([])
    expect(new FileJar(root, 'default::dev').getCookies('http://localhost/')).toEqual([{ name: 'sid', value: 'dev' }])
    expect(readCookieFile(root).enabled).toBe(true)
    expect(fs.existsSync(path.join(root, COOKIES_FILE))).toBe(true)
  })

  it('voiden test : an env file path becomes a project-relative key', () => {
    expect(cookieEnvironmentKey('/p', null, '/p/.env.dev')).toBe('default::.env.dev')
  })
})

describe('Domain naming the request host itself', () => {
  it.each(['http://127.0.0.1:4000/login', 'http://192.168.1.5/login', 'http://myserver/login'])('is kept for %s', (url) => {
    const host = new URL(url).hostname
    const stored = storeResponseCookies([], url, [`pref=blue; Domain=${host}; Max-Age=3600`])
    expect(stored).toMatchObject([{ name: 'pref', value: 'blue', domain: host, hostOnly: true }])
  })

  it('still rejects a public suffix or another host', () => {
    expect(storeResponseCookies([], 'http://a.example.com/', ['a=1; Domain=com'])).toEqual([])
    expect(storeResponseCookies([], 'http://127.0.0.1/', ['a=1; Domain=192.168.1.5'])).toEqual([])
  })
})

describe('cookies saved by an earlier build for a domain that cannot cover subdomains', () => {
  const legacy = (domain: string, hostOnly: boolean) => ({ name: 'sid', value: '1', domain, path: '/', expires: null, hostOnly })
  const jarWith = (cookies: object[]) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-cookies-'))
    fs.mkdirSync(path.join(root, '.voiden'))
    fs.writeFileSync(path.join(root, COOKIES_FILE), JSON.stringify({ version: 1, enabled: true, environments: { 'default::': cookies } }))
    return new FileJar(root, 'default::')
  }

  it.each(['github.io', 'co.uk', 'com', 'localhost', '127.0.0.1', 'myserver'])('reads %s as host-only', domain => {
    expect(jarWith([legacy(domain, false)]).list()[0].hostOnly).toBe(true)
  })

  it('no longer sends such a cookie to a subdomain', () => {
    const jar = jarWith([legacy('github.io', false)])
    expect(jar.getCookies('https://alice.github.io/')).toEqual([])
    expect(jar.getCookies('https://github.io/')).toEqual([{ name: 'sid', value: '1' }])
  })

  it('leaves a cookie that can cover subdomains alone', () => {
    const jar = jarWith([legacy('example.com', false), legacy('alice.github.io', false), legacy('github.io', true)])
    expect(jar.list().map(c => c.hostOnly)).toEqual([false, false, true])
  })
})

describe('a domain that is a public suffix', () => {
  const set = (domain: string, extra: Record<string, unknown> = {}) =>
    applyCookieOperations([], [{ op: 'set', name: 'test', value: '1', domain, ...extra }])

  // Browsers refuse a Domain that is a public suffix, so such a cookie cannot cover subdomains.
  // The cookie list says "Includes subdomains" for hostOnly: false, which would then be untrue.
  it.each(['github.io', '.github.io', 'co.uk', 'com'])('is stored for %s only, not for its subdomains', (domain) => {
    const [cookie] = set(domain)
    expect(cookie.hostOnly).toBe(true)
  })

  it('overrides an explicit hostOnly: false, which it cannot honour', () => {
    expect(set('github.io', { hostOnly: false })[0].hostOnly).toBe(true)
  })

  it('does not send the cookie to a subdomain', () => {
    const cookies = set('github.io', { hostOnly: false })
    expect(matchCookies(cookies, 'https://alice.github.io/')).toEqual([])
    expect(matchCookies(cookies, 'https://github.io/').map(c => c.name)).toEqual(['test'])
  })

  it.each(['localhost', '127.0.0.1', 'myserver'])('keeps a host with no registrable part (%s) host-only too', (domain) => {
    expect(set(domain)[0].hostOnly).toBe(true)
  })

  it.each(['example.com', 'alice.github.io', 'a.example.co.uk'])('still covers subdomains of %s', (domain) => {
    expect(set(domain)[0].hostOnly).toBe(false)
    expect(set(domain, { hostOnly: false })[0].hostOnly).toBe(false)
  })

  it('still lets an exact host be limited to itself', () => {
    expect(set('example.com', { hostOnly: true })[0].hostOnly).toBe(true)
  })
})

describe('values that cannot go in a Cookie header', () => {
  const set = (name: string, value: string) =>
    applyCookieOperations([], [{ op: 'set', name, value, domain: 'a.test' }])

  it.each(['✓', 'a\nb', 'a\r\nX-Evil: 1', 'a\0b', 'a; admin=1'])('rejects the value %j when it is set', (value) => {
    expect(() => set('n', value)).toThrow(/Cannot set cookie "n"/)
  })

  it.each(['a=b', 'a;b', 'a\nb', '中'])('rejects the name %j when it is set', (name) => {
    expect(() => set(name, '1')).toThrow(/Cannot set cookie/)
  })

  it('still allows ordinary punctuation, spaces and Latin-1', () => {
    expect(set('sp ace', 'a,b "q" = héllo')).toHaveLength(1)
  })

  it('skips a stored one instead of failing the request', () => {
    const base = { domain: 'a.test', path: '/', expires: null, secure: false, httpOnly: false, hostOnly: true }
    const matched = matchCookies([{ ...base, name: 'bad', value: '✓' }, { ...base, name: 'ok', value: '1' }], 'http://a.test/')
    expect(matched.map(c => c.name)).toEqual(['ok'])
  })
})

describe('a very large Max-Age', () => {
  it('keeps the cookie, and the others in the same response', () => {
    const stored = storeResponseCookies([], 'http://a.test/', ['a=1; Max-Age=99999999999999999999', 'b=2'])
    expect(stored.map(c => c.name).sort()).toEqual(['a', 'b'])
    expect(stored.find(c => c.name === 'a')!.expires).toMatch(/^9999-/)
  })
})

describe('a damaged or hand-edited cookie file', () => {
  const jarWith = (text: string) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voiden-cookies-'))
    folders.push(root)
    fs.mkdirSync(path.join(root, '.voiden'))
    fs.writeFileSync(path.join(root, COOKIES_FILE), text)
    return new FileJar(root, 'k')
  }

  it.each([
    '{"environments":[]}',
    '{"environments":{"k":"x"}}',
    '{"environments":{"k":{}}}',
    '{"environments":{"k":[null, 3, {"name":"nodomain"}]}}',
  ])('reads %s as empty and can still be written', (text) => {
    const jar = jarWith(text)
    expect(jar.list()).toEqual([])
    jar.apply([{ op: 'set', name: 'n', value: '1', domain: 'a.test' }])
    expect(jar.list().map(c => c.name)).toEqual(['n'])
  })

  it('fills in what a hand-written entry leaves out', () => {
    const jar = jarWith('{"environments":{"k":[{"name":"a","value":5,"domain":"a.test"}]}}')
    expect(jar.list()).toMatchObject([{ name: 'a', value: '5', path: '/', expires: null }])
  })

  it('ignores a lock left behind by a process that died', () => {
    const jar = jarWith('{}')
    const lock = path.join(jar.projectRoot, `${COOKIES_FILE}.lock`)
    fs.mkdirSync(lock)
    fs.utimesSync(lock, new Date(0), new Date(0))
    jar.apply([{ op: 'set', name: 'n', value: '1', domain: 'a.test' }])
    expect(jar.list()).toHaveLength(1)
    expect(fs.existsSync(lock)).toBe(false)
  })
})
