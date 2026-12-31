/**
 * Voiden MQTT — main-process part.
 *
 * MQTT needs Node sockets (TCP/TLS/WebSocket), which the renderer doesn't have,
 * so the connection lives here. The renderer's onBuildRequest turns an
 * mqtt-connection + publish/subscribe section into a request with
 * `protocolType: "mqtt"`, and Voiden hands it to the executor registered below
 * (ctx.request.registerExecutor), the same pipeline REST, gRPC and WebSocket
 * requests go through.
 *
 * Renderer → main (invoke):  ext:voiden-mqtt:<channel>
 *   publish, disconnect, getSession
 * Main → renderer (events):  ext:voiden-mqtt:<event>
 *   status, message
 *
 * Each run opens a session that stays connected so new messages keep arriving
 * in the live log until the user disconnects, the plugin unloads, or the same
 * request runs again (which replaces its previous session).
 */

import type { ElectronExtensionContext, ElectronPlugin } from '@voiden/sdk/electron';
import mqtt, { type MqttClient } from 'mqtt';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import {
  PLUGIN_ID,
  PROTOCOL,
  type MqttLogMessage,
  type MqttQos,
  type MqttRunBody,
  type MqttSessionSnapshot,
  type MqttTopicSubscription,
} from './lib/types.ts';
import {
  detectTransport,
  parseBool,
  parseProtocolVersion,
  parseQos,
  redactSecret,
  redactUrl,
  unresolvedVariables,
  urlPassword,
} from './lib/connection.ts';

const CHANNELS = ['publish', 'disconnect', 'getSession'] as const;

const MAX_MESSAGES = 500;
const DEFAULT_COLLECT_MS = 1500;
const CONNECT_TIMEOUT_MS = 10_000;

interface ExecutorContext {
  projectPath?: string;
  requestFilePath?: string;
  resolveVariables(text: string): Promise<string>;
}

type ContextWithExecutors = ElectronExtensionContext & {
  request?: {
    registerExecutor(protocol: string, execute: (requestState: any, c: ExecutorContext) => Promise<any>): () => void;
  };
};

interface ResolvedConnection {
  url: string;
  clientId?: string;
  username?: string;
  password?: string;
  keepalive: number;
  clean: boolean;
  protocolVersion: 4 | 5;
  rejectUnauthorized: boolean;
  ca?: Buffer;
  cert?: Buffer;
  key?: Buffer;
  pfx?: Buffer;
  passphrase?: string;
}

interface Session {
  id: string;
  /** Same connection (URL + client id) from a previous run — replaced, not leaked. */
  key: string;
  snapshot: MqttSessionSnapshot;
  client?: MqttClient;
  closedByUser?: boolean;
}

class UserError extends Error {}

function isGenuinelyAbsolute(filePath: string): boolean {
  return process.platform === 'win32'
    ? /^([A-Za-z]:[/\\]|[/\\]{2})/.test(filePath)
    : isAbsolute(filePath);
}

async function readCertificateFile(pathTemplate: string, projectPath: string | undefined, label: string): Promise<Buffer> {
  const resolved = pathTemplate.trim();
  if (!resolved) throw new UserError(`The ${label} file path is empty.`);
  const readFrom = async (path: string) => {
    try {
      return await readFile(path);
    } catch (err: any) {
      const reason = err?.code === 'ENOENT' ? 'file not found' : err?.code ?? err?.message ?? 'unreadable';
      throw new UserError(`Cannot read the ${label} file "${resolved}" (${reason}).`);
    }
  };
  if (projectPath && !isGenuinelyAbsolute(resolved)) {
    return readFrom(resolve(projectPath, resolved));
  }
  try {
    return await readFrom(resolved);
  } catch (err: any) {
    if (projectPath && err instanceof UserError && err.message.includes('file not found')) {
      return readFrom(join(projectPath, resolved));
    }
    throw err;
  }
}

/** Every `{{...}}` left in the resolved request, as a readable list. */
function assertResolved(values: string[], what: string): void {
  const missing = new Set<string>();
  for (const value of values) {
    for (const name of unresolvedVariables(value)) missing.add(name);
  }
  if (missing.size > 0) {
    const list = [...missing].map((m) => `{{${m}}}`).join(', ');
    throw new UserError(`Unresolved variable${missing.size > 1 ? 's' : ''} in the ${what}: ${list}. Add ${missing.size > 1 ? 'them' : 'it'} to your environment.`);
  }
}

function describeConnectError(err: unknown, secrets: Array<string | null | undefined>): string {
  const e = err as any;
  const code = e?.code;
  let message: string = e?.message || String(err);
  if (code === 'ECONNREFUSED') message = 'Could not connect: connection refused. Is the broker running, and are the host and port right?';
  else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') message = 'Could not find the broker host. Check the URL.';
  else if (code === 'ETIMEDOUT' || /timed? ?out/i.test(message)) message = `Timed out connecting to the broker after ${CONNECT_TIMEOUT_MS / 1000}s.`;
  else if (code === 'ECONNRESET') message = 'The broker closed the connection.';
  else if (e?.returnCode === 4 || /Bad user name or password|Not authorized/i.test(message)) message = 'The broker rejected the username or password.';
  else if (e?.returnCode === 5 || /Not authorized/i.test(message)) message = 'The broker refused the connection: not authorized.';
  return redactSecret(message, secrets);
}

function newId(): string {
  return `mqtt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function createMqttMainPlugin(ctx: ContextWithExecutors): ElectronPlugin {
  const sessions = new Map<string, Session>();
  let unregisterExecutor: (() => void) | undefined;

  const emitStatus = (session: Session) => {
    ctx.ipc.send('status', {
      sessionId: session.id,
      connected: session.snapshot.connected,
      ...(session.snapshot.error ? { error: session.snapshot.error } : {}),
    });
  };

  const appendMessage = (session: Session, message: MqttLogMessage, live: boolean) => {
    session.snapshot.messages.push(message);
    if (session.snapshot.messages.length > MAX_MESSAGES) {
      session.snapshot.messages.splice(0, session.snapshot.messages.length - MAX_MESSAGES);
    }
    if (live) ctx.ipc.send('message', { sessionId: session.id, message });
  };

  const closeSession = (session: Session, reason?: string) => {
    const client = session.client;
    session.client = undefined;
    session.snapshot.connected = false;
    if (reason && !session.snapshot.error) session.snapshot.error = reason;
    if (client) {
      try {
        client.end(true);
      } catch {
        /* already closed */
      }
    }
  };

  const resolveConnection = async (raw: any, ectx: ExecutorContext): Promise<{ connection: ResolvedConnection; secrets: Array<string | null | undefined>; displayUrl: string }> => {
    const rv = ectx.resolveVariables.bind(ectx);
    const resolveOptional = async (value: unknown): Promise<string | undefined> => {
      const text = String(value ?? '');
      if (!text.trim()) return undefined;
      return rv(text);
    };

    if (!raw?.url || !String(raw.url).trim() || String(raw.url).trim() === 'mqtt://missing-connection') {
      throw new UserError('Add an MQTT block (type /mqtt) with a broker URL to this request.');
    }

    // Resolve the URL, then move any credentials in its userinfo into options:
    // the password can contain characters (`@`, `:`, `/`) that would otherwise
    // need URL-encoding, and mqtt.js accepts them as plain options.
    const resolvedUrl = (await rv(String(raw.url).trim())).trim();
    let connectUrl = resolvedUrl;
    let embeddedUser: string | undefined;
    let embeddedPassword: string | null = null;
    if (!resolvedUrl.includes('{{')) {
      try {
        const parsed = new URL(resolvedUrl);
        if (parsed.username || parsed.password) {
          embeddedUser = parsed.username ? decodeURIComponent(parsed.username) : undefined;
          embeddedPassword = parsed.password ? decodeURIComponent(parsed.password) : null;
          parsed.username = '';
          parsed.password = '';
          connectUrl = parsed.toString();
        }
      } catch {
        /* detectTransport below reports the malformed URL */
      }
    }

    const username = (await resolveOptional(raw.username)) || embeddedUser;
    const password = (await resolveOptional(raw.password)) || (embeddedPassword ?? undefined);
    const clientId = await resolveOptional(raw.clientId);
    const passphrase = await resolveOptional(raw.passphrase);
    const caPath = await resolveOptional(raw.ca);
    const certPath = await resolveOptional(raw.cert);
    const keyPath = await resolveOptional(raw.key);

    assertResolved(
      [connectUrl, username ?? '', password ?? '', clientId ?? '', passphrase ?? '', caPath ?? '', certPath ?? '', keyPath ?? ''],
      'MQTT connection',
    );
    const transport = detectTransport(connectUrl);
    if (!transport) {
      throw new UserError('Unknown broker URL. Use mqtt://, mqtts://, ws:// or wss:// (for example mqtt://localhost:1883).');
    }

    const tls = transport === 'tls' || transport === 'wss';
    const connection: ResolvedConnection = {
      url: connectUrl,
      clientId: clientId?.trim() || undefined,
      username: username || undefined,
      password: password || undefined,
      keepalive: Math.max(1, Math.min(parseInt(String(raw.keepalive ?? '').trim(), 10) || 60, 86400)),
      clean: raw.clean === undefined ? true : parseBool(raw.clean, true),
      protocolVersion: parseProtocolVersion(raw.protocolVersion),
      rejectUnauthorized: raw.rejectUnauthorized === undefined ? true : parseBool(raw.rejectUnauthorized, true),
    };

    if (tls) {
      if (caPath) connection.ca = await readCertificateFile(caPath, ectx.projectPath, 'CA certificate');
      if (certPath && keyPath) {
        const cert = await readCertificateFile(certPath, ectx.projectPath, 'client certificate');
        const key = await readCertificateFile(keyPath, ectx.projectPath, 'client key');
        // A single .p12/.pfx client certificate has both cert and key in one file.
        if (/\.(p12|pfx)$/i.test(certPath.trim())) connection.pfx = cert;
        else {
          connection.cert = cert;
          connection.key = key;
        }
      } else if (certPath) {
        connection.cert = await readCertificateFile(certPath, ectx.projectPath, 'client certificate');
      } else if (keyPath) {
        connection.key = await readCertificateFile(keyPath, ectx.projectPath, 'client key');
      }
      if (passphrase) connection.passphrase = passphrase;
    }

    return { connection, secrets: [password, embeddedPassword, urlPassword(resolvedUrl)], displayUrl: redactUrl(resolvedUrl) };
  };

  const connect = (connection: ResolvedConnection): Promise<MqttClient> =>
    new Promise((resolvePromise, rejectPromise) => {
      const options: mqtt.IClientOptions = {
        clientId: connection.clientId,
        username: connection.username,
        password: connection.password,
        keepalive: connection.keepalive,
        clean: connection.clean,
        protocolVersion: connection.protocolVersion,
        reconnectPeriod: 0,
        connectTimeout: CONNECT_TIMEOUT_MS,
        manualConnect: false,
        rejectUnauthorized: connection.rejectUnauthorized,
      };
      if (connection.ca) options.ca = connection.ca;
      // mqtt passes pfx/passphrase through to tls.connect (mqtt's own types omit them).
      if (connection.pfx) (options as any).pfx = connection.pfx;
      if (connection.cert) options.cert = connection.cert;
      if (connection.key) options.key = connection.key;
      if (connection.passphrase) (options as any).passphrase = connection.passphrase;

      let client: MqttClient;
      try {
        client = mqtt.connect(connection.url, options);
      } catch (err) {
        rejectPromise(err);
        return;
      }

      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { client.end(true); } catch { /* ignore */ }
        rejectPromise(new UserError(`Timed out connecting to the broker after ${CONNECT_TIMEOUT_MS / 1000}s.`));
      }, CONNECT_TIMEOUT_MS + 500);

      client.once('connect', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise(client);
      });
      client.once('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { client.end(true); } catch { /* ignore */ }
        rejectPromise(err);
      });
    });

  const subscribe = (client: MqttClient, topics: MqttTopicSubscription[]): Promise<void> =>
    new Promise((resolvePromise, rejectPromise) => {
      if (!topics.length) {
        resolvePromise();
        return;
      }
      const map: Record<string, { qos: MqttQos }> = {};
      for (const t of topics) map[t.topic] = { qos: t.qos };
      client.subscribe(map, (err) => {
        if (err) rejectPromise(err);
        else resolvePromise();
      });
    });

  const publishOne = (client: MqttClient, message: { topic: string; payload: string; qos: MqttQos; retain: boolean }): Promise<void> =>
    new Promise((resolvePromise, rejectPromise) => {
      client.publish(
        message.topic,
        message.payload,
        { qos: message.qos, retain: message.retain },
        (err) => (err ? rejectPromise(err) : resolvePromise()),
      );
    });

  /** The executor for `protocolType: "mqtt"` requests. */
  const execute = async (requestState: any, ectx: ExecutorContext) => {
    const rawConnection = requestState?.mqtt?.connection ?? {};
    const rawPublish: any[] = Array.isArray(requestState?.mqtt?.publish) ? requestState.mqtt.publish : [];
    const rawTopics: MqttTopicSubscription[] = Array.isArray(requestState?.mqtt?.topics) ? requestState.mqtt.topics : [];
    const collectMs = Math.max(0, Math.min(parseInt(String(requestState?.mqtt?.collectMs ?? ''), 10) || DEFAULT_COLLECT_MS, 30_000));
    const requestMeta = {
      method: 'MQTT',
      url: redactUrl(String(rawConnection.url ?? '')),
      headers: [] as Array<{ key: string; value: string }>,
    };

    let connection: ResolvedConnection | undefined;
    let secrets: Array<string | null | undefined> = [];
    let session: Session | undefined;
    try {
      const resolved = await resolveConnection(rawConnection, ectx);
      connection = resolved.connection;
      secrets = resolved.secrets;
      requestMeta.url = resolved.displayUrl;

      const rv = ectx.resolveVariables.bind(ectx);
      const rawTopicsResolved = await Promise.all(
        rawTopics.map(async (t) => ({ topic: (await rv(String(t?.topic ?? ''))).trim(), qos: parseQos(t?.qos, 0) })),
      );
      assertResolved(rawTopicsResolved.map((t) => t.topic), 'subscription topics');
      const publish = await Promise.all(
        rawPublish.map(async (p) => ({
          topic: (await rv(String(p?.topic ?? ''))).trim(),
          payload: await rv(String(p?.payload ?? '')),
          qos: parseQos(p?.qos, 0),
          retain: parseBool(p?.retain, false),
        })),
      );
      assertResolved(publish.flatMap((p) => [p.topic, p.payload]), 'publish block');
      const topics = rawTopicsResolved.filter((t) => t.topic.length > 0);

      // Re-running the same connection replaces its previous session instead of leaking a socket.
      const key = `${connection.url}\u0000${connection.clientId ?? ''}`;
      for (const existing of sessions.values()) {
        if (existing.key === key) {
          closeSession(existing, 'Replaced by a new run of this request');
          emitStatus(existing);
          sessions.delete(existing.id);
        }
      }

      const client = await connect(connection);
      const startedAt = Date.now();
      session = {
        id: newId(),
        key,
        snapshot: {
          sessionId: '',
          url: redactUrl(connection.url),
          connected: true,
          topics,
          messages: [],
          startedAt,
        },
        client,
      };
      session.snapshot.sessionId = session.id;
      sessions.set(session.id, session);

      client.on('message', (topic: string, payload: Buffer, packet: any) => {
        appendMessage(
          session!,
          {
            id: newId(),
            ts: Date.now(),
            direction: 'in',
            topic,
            payload: payload.toString('utf8'),
            qos: parseQos(packet?.qos, 0),
            retain: Boolean(packet?.retain),
          },
          true,
        );
      });
      client.on('error', (err) => {
        if (!session || session.closedByUser) return;
        session.snapshot.error = describeConnectError(err, secrets);
        emitStatus(session);
      });
      client.on('close', () => {
        if (!session) return;
        session.snapshot.connected = false;
        if (session.client === client) session.client = undefined;
        if (!session.snapshot.error && !session.closedByUser) session.snapshot.error = 'Connection closed by the broker';
        emitStatus(session);
      });

      await subscribe(client, topics);

      for (const message of publish) {
        await publishOne(client, message);
        appendMessage(
          session,
          { id: newId(), ts: Date.now(), direction: 'out', topic: message.topic, payload: message.payload, qos: message.qos, retain: message.retain },
          false,
        );
      }

      // Give retained messages and immediate replies a moment to arrive before the
      // response renders — the log keeps receiving new ones after this too.
      if (collectMs > 0) await new Promise((r) => setTimeout(r, collectMs));

      const body: MqttRunBody = {
        ok: true,
        sessionId: session.id,
        url: session.snapshot.url,
        connected: session.snapshot.connected,
        topics,
        published: publish.length,
      };

      return {
        status: 200,
        statusText: 'Connected',
        headers: [['content-type', 'application/json']],
        body: JSON.stringify(body),
        protocol: PROTOCOL,
        requestMeta,
      };
    } catch (err) {
      if (session) {
        closeSession(session, describeConnectError(err, secrets));
        sessions.delete(session.id);
      }
      const message = err instanceof UserError
        ? redactSecret(err.message, secrets)
        : describeConnectError(err, secrets);
      return {
        ok: false,
        status: 0,
        statusText: message,
        error: message,
        protocol: PROTOCOL,
        protocolType: PROTOCOL,
        requestMeta,
      };
    }
  };

  const getSession = (sessionId: unknown): Session | undefined => {
    if (typeof sessionId !== 'string') return undefined;
    return sessions.get(sessionId);
  };

  return {
    onload() {
      if (typeof ctx.request?.registerExecutor === 'function') {
        unregisterExecutor = ctx.request.registerExecutor(PROTOCOL, execute);
      } else {
        console.warn(`[${PLUGIN_ID}] This Voiden version cannot run plugin protocols; update Voiden to run MQTT requests.`);
      }

      ctx.ipc.handle('publish', async (_event: unknown, args: { sessionId?: string; topic?: string; payload?: string; qos?: number; retain?: boolean } = {}) => {
        const session = getSession(args.sessionId);
        if (!session || !session.client) {
          return { ok: false, error: 'Not connected. Run the MQTT request again to reconnect.' };
        }
        const topic = String(args.topic ?? '').trim();
        if (!topic) return { ok: false, error: 'Enter a topic to publish to.' };
        const payload = String(args.payload ?? '');
        const qos = parseQos(args.qos, 0);
        const retain = Boolean(args.retain);
        try {
          await publishOne(session.client, { topic, payload, qos, retain });
          const message: MqttLogMessage = { id: newId(), ts: Date.now(), direction: 'out', topic, payload, qos, retain };
          appendMessage(session, message, true);
          return { ok: true, message };
        } catch (err: any) {
          return { ok: false, error: err?.message || String(err) };
        }
      });

      ctx.ipc.handle('disconnect', async (_event: unknown, args: { sessionId?: string } = {}) => {
        const session = getSession(args.sessionId);
        if (!session) return { ok: false, error: 'Unknown session.' };
        session.closedByUser = true;
        closeSession(session);
        emitStatus(session);
        return { ok: true };
      });

      ctx.ipc.handle('getSession', async (_event: unknown, args: { sessionId?: string } = {}) => {
        const session = getSession(args.sessionId);
        if (!session) return null;
        const snapshot: MqttSessionSnapshot = JSON.parse(JSON.stringify(session.snapshot));
        return snapshot;
      });
    },

    async onunload() {
      for (const channel of CHANNELS) {
        try { ctx.ipc.removeHandler(channel); } catch { /* already removed */ }
      }
      unregisterExecutor?.();
      for (const session of sessions.values()) {
        session.closedByUser = true;
        closeSession(session);
      }
      sessions.clear();
    },
  };
}
