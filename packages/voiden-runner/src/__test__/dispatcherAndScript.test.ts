import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCliElectron, createCliScriptSendRequest, replaceCliVariables } from '../cliElectron.js'
import {
  isHostBypassed,
  resolveCliProxyForUrl,
  resolveCliTlsDisabled,
} from '../dispatcher.js'

const require = createRequire(import.meta.url)
const selfsigned = require(path.resolve(__dirname, '../../../../apps/electron/node_modules/selfsigned'))

const servers: Array<http.Server | https.Server> = []
const tempDirs: string[] = []

async function listenServer<T extends http.Server | https.Server>(server: T): Promise<{ server: T; port: number }> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  return { server, port: (server.address() as net.AddressInfo).port }
}

async function generateLocalhostCert(): Promise<{ cert: string; key: string }> {
  const generated = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
    keySize: 2048,
    extensions: [
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' },
        ],
      },
    ],
  })
  return { cert: generated.cert, key: generated.private }
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      server =>
        new Promise<void>(resolve => {
          server.closeAllConnections?.()
          server.close(() => resolve())
        }),
    ),
  )
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('CLI proxy and TLS precedence helpers', () => {
  it('applies --insecure > NODE_TLS_REJECT_UNAUTHORIZED=0 > secure default', () => {
    expect(resolveCliTlsDisabled(undefined, {})).toBe(false)
    expect(resolveCliTlsDisabled(undefined, { NODE_TLS_REJECT_UNAUTHORIZED: '0' })).toBe(true)
    expect(resolveCliTlsDisabled({ insecure: true }, { NODE_TLS_REJECT_UNAUTHORIZED: '1' })).toBe(true)
    expect(resolveCliTlsDisabled({ insecure: false }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' })).toBe(false)
  })

  it('matches NO_PROXY patterns accurately', () => {
    expect(isHostBypassed('api.internal', '443', 'localhost,*.internal')).toBe(true)
    expect(isHostBypassed('service.internal', '8080', '.internal')).toBe(true)
    expect(isHostBypassed('notinternal.com', '443', '*.internal')).toBe(false)
    expect(isHostBypassed('localhost', '3000', 'localhost:3000')).toBe(true)
    expect(isHostBypassed('localhost', '4000', 'localhost:3000')).toBe(false)
    expect(isHostBypassed('anything.com', '443', '*')).toBe(true)
  })

  it('applies CLI --proxy and --no-proxy over env vars', () => {
    const env = {
      HTTPS_PROXY: 'http://env-proxy:8080',
      HTTP_PROXY: 'http://env-http:8080',
      NO_PROXY: 'localhost',
    }
    expect(resolveCliProxyForUrl('https://api.example.com', undefined, env)).toMatchObject({
      host: 'env-proxy',
      port: 8080,
    })
    expect(
      resolveCliProxyForUrl('https://api.example.com', { proxy: 'http://u:p@cli-proxy:9090' }, env),
    ).toMatchObject({
      host: 'cli-proxy',
      port: 9090,
      authHeader: 'Basic dTpw',
    })
    expect(resolveCliProxyForUrl('https://api.example.com', { proxy: '' }, env)).toBeNull()
    expect(
      resolveCliProxyForUrl('https://api.internal', { noProxy: '*.internal' }, env),
    ).toBeNull()
  })
})

describe('replaceCliVariables', () => {
  it('resolves {{?name}} from the environment and leaves it unresolved when missing', () => {
    expect(replaceCliVariables('code={{?otp}}&x={{?missing}}', { otp: '123456' }, {})).toBe(
      'code=123456&x={{?missing}}',
    )
  })

  it('substitutes both {{ENV}} and {{process.VAR}} including nested and dotted keys', () => {
    const text = 'https://{{HOST}}/users/{{process.user.id}}?k={{process.api.key}}&f={{$faker.uuid}}'
    const env = { HOST: 'api.local' }
    const runtimeVars = {
      user: { id: 42 },
      'api.key': 'k-123',
    }

    expect(replaceCliVariables(text, env, runtimeVars)).toBe(
      'https://api.local/users/42?k=k-123&f={{$faker.uuid}}',
    )
  })
})

describe('createCliScriptSendRequest and createCliElectron transport parity', () => {
  it('resolves {{ENV}} + in-flight {{process.VAR}} overlays and returns Voiden response shape', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/fail') {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ code: 'bad_input' }))
        return
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'cli_sid=tok1; Path=/',
      })
      res.end(JSON.stringify({ auth: req.headers.authorization, path: req.url }))
    })
    const { port } = await listenServer(server)

    const sendRequest = createCliScriptSendRequest(
      { BASE_URL: `http://127.0.0.1:${port}` },
      { TOKEN: 'from-run' },
    )

    const okRes = await sendRequest(
      {
        url: '{{BASE_URL}}/items/{{process.ITEM_ID}}',
        headers: { Authorization: 'Bearer {{process.TOKEN}}' },
      },
      { ITEM_ID: 'abc', TOKEN: 'from-script-overlay' },
    )

    expect(okRes.ok).toBe(true)
    expect(okRes.status).toBe(200)
    expect(okRes.cookies.cli_sid).toEqual({ value: 'tok1', Path: '/' })
    expect(okRes.body).toEqual({
      auth: 'Bearer from-script-overlay',
      path: '/items/abc',
    })

    const errRes = await sendRequest('{{BASE_URL}}/fail')
    expect(errRes.ok).toBe(false)
    expect(errRes.status).toBe(400)
    expect(errRes.body).toEqual({ code: 'bad_input' })

    await expect(sendRequest('{{BASE_URL}}/{{UNRESOLVED_VAR}}')).rejects.toThrow(/UNRESOLVED_VAR/)
  })

  it('rejects untrusted self-signed certs by default and succeeds with --insecure or NODE_EXTRA_CA_CERTS', async () => {
    const { cert, key } = await generateLocalhostCert()
    const server = https.createServer({ cert, key }, (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ tls: 'ok' }))
    })
    const { port } = await listenServer(server)
    const targetUrl = `https://localhost:${port}/check`

    const strictSend = createCliScriptSendRequest({})
    await expect(strictSend(targetUrl)).rejects.toThrow(/self-signed certificate|fetch failed/i)

    const insecureSend = createCliScriptSendRequest({}, {}, undefined, { insecure: true })
    const insecureRes = await insecureSend(targetUrl)
    expect(insecureRes.ok).toBe(true)
    expect(insecureRes.body).toEqual({ tls: 'ok' })

    const dir = mkdtempSync(path.join(os.tmpdir(), 'voiden-runner-ca-'))
    tempDirs.push(dir)
    const caFile = path.join(dir, 'extra-ca.pem')
    writeFileSync(caFile, cert, 'utf8')

    const extraCaSend = createCliScriptSendRequest({ NODE_EXTRA_CA_CERTS: caFile })
    const extraCaRes = await extraCaSend(targetUrl)
    expect(extraCaRes.ok).toBe(true)
    expect(extraCaRes.body).toEqual({ tls: 'ok' })
  })

  it('routes HTTP and HTTPS requests through proxy with auth and honors --no-proxy', async () => {
    const { cert, key } = await generateLocalhostCert()
    const httpTarget = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ proto: 'http', url: req.url }))
    })
    const { port: httpPort } = await listenServer(httpTarget)

    const httpsTarget = https.createServer({ cert, key }, (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ proto: 'https', url: req.url }))
    })
    const { port: httpsPort } = await listenServer(httpsTarget)

    const seenProxyRequests: Array<{ type: 'http' | 'connect'; auth?: string; url: string }> = []
    const proxy = http.createServer((req, res) => {
      seenProxyRequests.push({
        type: 'http',
        auth: req.headers['proxy-authorization'],
        url: req.url ?? '',
      })
      const target = new URL(req.url!)
      const upstream = http.request(
        {
          host: target.hostname,
          port: target.port,
          path: target.pathname + target.search,
          method: req.method,
          headers: req.headers,
        },
        upRes => {
          res.writeHead(upRes.statusCode || 200, upRes.headers)
          upRes.pipe(res)
        },
      )
      req.pipe(upstream)
    })
    proxy.on('connect', (req, clientSocket, head) => {
      seenProxyRequests.push({
        type: 'connect',
        auth: req.headers['proxy-authorization'],
        url: req.url ?? '',
      })
      const [host, portStr] = String(req.url).split(':')
      const upstream = net.connect(Number(portStr), host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length > 0) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      upstream.on('error', () => clientSocket.destroy())
      clientSocket.on('error', () => upstream.destroy())
    })
    const { port: proxyPort } = await listenServer(proxy)

    const sendViaProxy = createCliScriptSendRequest(
      {},
      {},
      undefined,
      {
        proxy: `http://alice:s3cr3t@127.0.0.1:${proxyPort}`,
        insecure: true,
      },
    )

    const httpRes = await sendViaProxy(`http://127.0.0.1:${httpPort}/via-proxy?x=1`)
    expect(httpRes.body).toEqual({ proto: 'http', url: '/via-proxy?x=1' })

    const httpsRes = await sendViaProxy(`https://localhost:${httpsPort}/tunnel-ok`)
    expect(httpsRes.body).toEqual({ proto: 'https', url: '/tunnel-ok' })

    expect(seenProxyRequests).toEqual([
      {
        type: 'http',
        auth: `Basic ${Buffer.from('alice:s3cr3t').toString('base64')}`,
        url: `http://127.0.0.1:${httpPort}/via-proxy?x=1`,
      },
      {
        type: 'connect',
        auth: `Basic ${Buffer.from('alice:s3cr3t').toString('base64')}`,
        url: `localhost:${httpsPort}`,
      },
    ])

    // Bypass via --no-proxy should skip the proxy completely
    seenProxyRequests.length = 0
    const bypassedSend = createCliScriptSendRequest(
      {},
      {},
      undefined,
      {
        proxy: `http://127.0.0.1:${proxyPort}`,
        noProxy: 'localhost',
        insecure: true,
      },
    )
    const directRes = await bypassedSend(`https://localhost:${httpsPort}/direct`)
    expect(directRes.body).toEqual({ proto: 'https', url: '/direct' })
    expect(seenProxyRequests).toHaveLength(0)

    // Primary CLI request via createCliElectron.sendSecure also uses the proxy and resolves {{process.X}}
    const cliElectron = createCliElectron({}, { X: 'hello' }, undefined, {
      proxy: `http://127.0.0.1:${proxyPort}`,
    })
    const mainRes = await cliElectron.request.sendSecure({
      method: 'GET',
      url: `http://127.0.0.1:${httpPort}/{{process.X}}`,
      headers: [],
      queryParams: [],
      pathParams: [],
    })
    expect(mainRes.status).toBe(200)
    expect(JSON.parse(mainRes.body.toString('utf8'))).toEqual({ proto: 'http', url: '/hello' })
    expect(mainRes.requestMeta.proxy).toEqual({ name: 'cli-proxy', host: '127.0.0.1', port: proxyPort })
    expect(seenProxyRequests).toHaveLength(1)
  })

  it('honors .voiden/certificates.yaml client certificates in CLI script requests', async () => {
    const serverPems = await generateLocalhostCert()
    const clientPems = await generateLocalhostCert()
    const seenClientSubjects: Array<string | undefined> = []

    const server = https.createServer(
      {
        cert: serverPems.cert,
        key: serverPems.key,
        ca: clientPems.cert,
        requestCert: true,
        rejectUnauthorized: true,
      },
      (req, res) => {
        seenClientSubjects.push((req.socket as any).getPeerCertificate?.()?.subject?.CN)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ mtls: true }))
      },
    )
    const { port } = await listenServer(server)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'voiden-runner-mtls-'))
    tempDirs.push(dir)
    mkdirSync(path.join(dir, '.voiden'), { recursive: true })
    writeFileSync(path.join(dir, 'client.pem'), clientPems.cert, 'utf8')
    writeFileSync(path.join(dir, 'client.key'), clientPems.key, 'utf8')
    writeFileSync(path.join(dir, 'ca.pem'), serverPems.cert, 'utf8')
    writeFileSync(
      path.join(dir, '.voiden', 'certificates.yaml'),
      [
        'profiles:',
        '  local-mtls:',
        `    hosts: ["localhost:${port}"]`,
        '    cert: ./client.pem',
        '    key: ./client.key',
        '    ca: ./ca.pem',
        '',
      ].join('\n'),
      'utf8',
    )

    const sendRequest = createCliScriptSendRequest({}, {}, dir)
    const res = await sendRequest(`https://localhost:${port}/mtls`)
    expect(res.ok).toBe(true)
    expect(res.body).toEqual({ mtls: true })
    expect(seenClientSubjects).toEqual(['localhost'])
  })
})
