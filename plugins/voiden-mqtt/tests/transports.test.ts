import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import Aedes from 'aedes';
import { WebSocketServer, createWebSocketStream } from 'ws';
import createMqttMainPlugin from '../src/main-process.ts';

let tempDir: string | undefined;

function makeContext() {
  let executor: ((req: any, ctx: any) => Promise<any>) | undefined;
  const handlers = new Map<string, (...args: any[]) => any>();
  const events: Array<{ event: string; args: any[] }> = [];
  const ctx: any = {
    ipc: {
      handle: (channel: string, fn: any) => handlers.set(channel, fn),
      removeHandler: (channel: string) => handlers.delete(channel),
      send: (event: string, ...args: any[]) => events.push({ event, args }),
    },
    request: {
      registerExecutor: (_protocol: string, execute: any) => {
        executor = execute;
        return () => { executor = undefined; };
      },
    },
  };
  return {
    ctx,
    events,
    handlers,
    run: (req: any, resolver: (text: string) => Promise<string> = async (t) => t) =>
      executor!(req, { projectPath: tempDir ?? '/project', resolveVariables: resolver }),
  };
}

const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('MQTT transports', () => {
  let brokers: Array<{ close: () => void }> = [];
  let plugin: any;
  let fake: ReturnType<typeof makeContext>;

  before(async () => {
    fake = makeContext();
    plugin = createMqttMainPlugin(fake.ctx);
    await plugin.onload();
  });

  after(async () => {
    await plugin.onunload();
    for (const b of brokers) b.close();
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  const request = (connection: any, extra: any = {}) => ({
    protocolType: 'mqtt',
    url: connection.url,
    headers: [],
    mqtt: { connection, publish: extra.publish ?? [], topics: extra.topics ?? [], collectMs: extra.collectMs ?? 0 },
  });

  it('connects over WebSocket (ws://) and passes the path', async () => {
    const broker = await Aedes.createBroker();
    const server = http.createServer((_req, res) => res.end('not ws'));
    const wss = new WebSocketServer({ server, path: '/mqtt' });
    wss.on('connection', (socket) => broker.handle(createWebSocketStream(socket)));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    brokers.push({
      close: () => {
        wss.close();
        broker.close();
        server.close();
      },
    });

    const result = await fake.run(request({ url: `ws://127.0.0.1:${port}/mqtt`, clientId: 'ws-test' }));
    assert.equal(result.status, 200, result.error);
    assert.equal(JSON.parse(result.body).ok, true);
    // The session is connected and usable.
    const snapshot = await fake.handlers.get('getSession')!(null, { sessionId: JSON.parse(result.body).sessionId });
    assert.equal(snapshot.connected, true);
  });

  it('rejects a bad WebSocket path as a connection error, not a crash', async () => {
    const broker = await Aedes.createBroker();
    const server = http.createServer((_req, res) => { res.statusCode = 404; res.end('nope'); });
    const wss = new WebSocketServer({ server, path: '/mqtt' });
    wss.on('connection', (socket) => broker.handle(createWebSocketStream(socket)));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    brokers.push({ close: () => { wss.close(); broker.close(); server.close(); } });

    const result = await fake.run(request({ url: `ws://127.0.0.1:${port}/wrong`, clientId: 'ws-bad' }));
    assert.equal(result.status, 0);
    assert.ok(result.error && result.error.length > 0);
  });

  it('reports a missing certificate file clearly before connecting', async () => {
    const result = await fake.run(request({
      url: 'mqtts://127.0.0.1:8883',
      ca: './certs/missing-ca.pem',
    }));
    assert.equal(result.status, 0);
    assert.match(result.error, /CA certificate file/);
  });

  it('connects over TLS with a custom CA file (project-relative)', { skip: !hasOpenssl && 'openssl not available' }, async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'voiden-mqtt-tls-'));
    const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: tempDir!, stdio: 'ignore' });
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-subj', '/CN=voiden-mqtt-test-ca', '-days', '2');
    writeFileSync(join(tempDir, 'san.cnf'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=localhost');
    openssl('x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.pem', '-days', '2', '-extfile', 'san.cnf');

    const broker = await Aedes.createBroker();
    const server = tls.createServer({
      cert: readFileSync(join(tempDir, 'server.pem')),
      key: readFileSync(join(tempDir, 'server.key')),
    }, broker.handle);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    brokers.push({ close: () => { broker.close(); server.close(); } });

    // Relative to the project folder, resolved through the fake context.
    const resolved = await fake.run(
      request({ url: `mqtts://127.0.0.1:${port}`, ca: './ca.pem', clientId: 'tls-ok' }),
      async (t) => t,
    );
    assert.equal(resolved.status, 200, resolved.error);
    assert.equal(JSON.parse(resolved.body).ok, true);

    // Verification is on by default: no CA configured => self-signed server refused.
    const refused = await fake.run(request({ url: `mqtts://127.0.0.1:${port}`, clientId: 'tls-bad' }));
    assert.equal(refused.status, 0);
    assert.ok(refused.error && refused.error.length > 0);

    // rejectUnauthorized: false skips verification for this request.
    const insecure = await fake.run(request({ url: `mqtts://127.0.0.1:${port}`, rejectUnauthorized: false, clientId: 'tls-insecure' }));
    assert.equal(insecure.status, 200, insecure.error);
  });
});
