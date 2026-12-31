import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import Aedes from 'aedes';
import mqtt from 'mqtt';
import createMqttMainPlugin from '../src/main-process.ts';

/** A minimal fake ElectronExtensionContext for the main-process plugin. */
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
      registerExecutor: (protocol: string, execute: any) => {
        assert.equal(protocol, 'mqtt');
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
      executor!(req, { projectPath: '/project', resolveVariables: resolver }),
  };
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('MQTT executor', () => {
  let broker: Aedes;
  let server: net.Server;
  let port: number;
  let plugin: any;
  let fake: ReturnType<typeof makeContext>;

  before(async () => {
    broker = await Aedes.createBroker();
    broker.authenticate = (client: any, username: any, password: any, cb: any) => {
      if (username?.toString() === 'app' && password?.toString() === 's3cret') return cb(null, true);
      const err = new Error('Bad user name or password');
      (err as any).returnCode = 4;
      cb(err, false);
    };
    server = net.createServer(broker.handle);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;

    fake = makeContext();
    plugin = createMqttMainPlugin(fake.ctx);
    await plugin.onload();
  });

  after(async () => {
    await plugin.onunload();
    broker.close();
    server.close();
  });

  const request = (url: string, extra: any = {}) => ({
    protocolType: 'mqtt',
    url,
    headers: [],
    params: [],
    mqtt: {
      connection: { url, username: 'app', password: 's3cret', ...(extra.connection ?? {}) },
      publish: extra.publish ?? [],
      topics: extra.topics ?? [],
      collectMs: extra.collectMs ?? 100,
    },
  });

  it('connects, subscribes, publishes with QoS/retain and reports messages', async () => {
    const result = await fake.run(
      request(`mqtt://127.0.0.1:${port}`, {
        topics: [{ topic: 'sensors/#', qos: 1 }],
        publish: [{ topic: 'sensors/temp', payload: '{"c":21.5}', qos: 1, retain: true }],
      }),
    );
    assert.equal(result.status, 200);
    const body = JSON.parse(result.body);
    assert.equal(body.ok, true);
    assert.equal(body.connected, true);
    assert.equal(body.published, 1);
    assert.deepEqual(body.topics, [{ topic: 'sensors/#', qos: 1 }]);
    assert.ok(body.sessionId);
    // Password masked in the reported URL.
    assert.equal(body.url, `mqtt://127.0.0.1:${port}`);

    // The published message arrived on our own subscription (loop-back) and was logged.
    await waitFor(() => fake.events.some((e) => e.event === 'message' && e.args[0].sessionId === body.sessionId));
    const snapshot = await fake.handlers.get('getSession')!(null, { sessionId: body.sessionId });
    assert.ok(snapshot);
    assert.equal(snapshot.connected, true);
    const incoming = snapshot.messages.filter((m: any) => m.direction === 'in' && m.topic === 'sensors/temp');
    assert.equal(incoming.length, 1);
    assert.equal(incoming[0].payload, '{"c":21.5}');
    assert.equal(incoming[0].qos, 1);
  });

  it('keeps the session open and forwards new messages as they arrive', async () => {
    const result = await fake.run(
      request(`mqtt://127.0.0.1:${port}`, {
        topics: [{ topic: 'live/#', qos: 0 }],
        collectMs: 50,
      }),
    );
    const { sessionId } = JSON.parse(result.body);
    const external = await mqtt.connectAsync(`mqtt://127.0.0.1:${port}`, {
      clientId: 'external-publisher',
      username: 'app',
      password: 's3cret',
      reconnectPeriod: 0,
    });
    try {
      await external.publishAsync('live/update', 'hello', { qos: 1 });
      await waitFor(() => fake.events.some((e) => e.event === 'message' && e.args[0].sessionId === sessionId));
      const message = fake.events.find((e) => e.event === 'message' && e.args[0].sessionId === sessionId)!.args[0].message;
      assert.equal(message.topic, 'live/update');
      assert.equal(message.payload, 'hello');
      assert.equal(message.direction, 'in');

      // Publishing from the renderer while connected is logged and delivered.
      const published = await fake.handlers.get('publish')!(null, {
        sessionId,
        topic: 'live/out',
        payload: 'from-ui',
        qos: 1,
        retain: false,
      });
      assert.equal(published.ok, true);
      assert.equal(published.message.direction, 'out');
    } finally {
      await external.endAsync();
    }

    // Disconnect from the UI closes the session and reports it.
    await fake.handlers.get('disconnect')!(null, { sessionId });
    const snapshot = await fake.handlers.get('getSession')!(null, { sessionId });
    assert.equal(snapshot.connected, false);
  });

  it('rejects a bad username or password without leaking the password', async () => {
    const result = await fake.run(
      request(`mqtt://127.0.0.1:${port}`, { connection: { password: 'wrong-pass' } }),
    );
    assert.equal(result.status, 0);
    assert.match(result.error, /username or password/i);
    assert.ok(!result.error.includes('wrong-pass'));
    assert.ok(!result.error.includes('s3cret'));
  });

  it('reports a refused connection clearly', async () => {
    // Port 1 is never listening.
    const result = await fake.run(request('mqtt://127.0.0.1:1', { collectMs: 0 }));
    assert.equal(result.status, 0);
    assert.match(result.error, /connection refused/i);
  });

  it('rejects unknown schemes and missing URLs before connecting', async () => {
    const badScheme = await fake.run(request('http://127.0.0.1:1883'));
    assert.equal(badScheme.status, 0);
    assert.match(badScheme.error, /mqtt:\/\/, mqtts:\/\/, ws:\/\/ or wss:\/\//);

    const empty = await fake.run(request('mqtt://missing-connection'));
    assert.equal(empty.status, 0);
    assert.match(empty.error, /Add an MQTT block/);
  });

  it('blocks unresolved variables in the URL and credentials', async () => {
    const result = await fake.run(request('mqtt://{{MQTT_HOST}}:1883'));
    assert.equal(result.status, 0);
    assert.match(result.error, /Unresolved variable.*\{\{MQTT_HOST\}\}/);
  });

  it('resolves {{variables}} through the executor context', async () => {
    const result = await fake.run(
      request(`mqtt://{{MQTT_HOST}}:{{MQTT_PORT}}`, {
        connection: { password: '{{MQTT_PASS}}', username: '{{MQTT_USER}}' },
        topics: [{ topic: '{{MQTT_TOPIC}}/#', qos: 0 }],
        publish: [{ topic: '{{MQTT_TOPIC}}/one', payload: 'from-{{WHO}}', qos: 0, retain: false }],
        collectMs: 150,
      }),
      async (text: string) => text
        .replaceAll('{{MQTT_HOST}}', '127.0.0.1')
        .replaceAll('{{MQTT_PORT}}', String(port))
        .replaceAll('{{MQTT_USER}}', 'app')
        .replaceAll('{{MQTT_PASS}}', 's3cret')
        .replaceAll('{{MQTT_TOPIC}}', 'resolved')
        .replaceAll('{{WHO}}', 'ctx'),
    );
    assert.equal(result.status, 200);
    const body = JSON.parse(result.body);
    assert.equal(body.ok, true);
    assert.deepEqual(body.topics, [{ topic: 'resolved/#', qos: 0 }]);
    const snapshot = await fake.handlers.get('getSession')!(null, { sessionId: body.sessionId });
    const sent = snapshot.messages.find((m: any) => m.direction === 'out' && m.topic === 'resolved/one');
    assert.ok(sent);
    assert.equal(sent.payload, 'from-ctx');
  });

  it('replaces the previous session when the same connection runs again', async () => {
    const first = JSON.parse((await fake.run(request(`mqtt://127.0.0.1:${port}`, { collectMs: 0 }))).body);
    const second = JSON.parse((await fake.run(request(`mqtt://127.0.0.1:${port}`, { collectMs: 0 }))).body);
    assert.notEqual(first.sessionId, second.sessionId);
    const old = await fake.handlers.get('getSession')!(null, { sessionId: first.sessionId });
    assert.equal(old, null);
    const fresh = await fake.handlers.get('getSession')!(null, { sessionId: second.sessionId });
    assert.equal(fresh.connected, true);
  });
});
