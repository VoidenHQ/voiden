/**
 * URL, variable and topic helpers shared by the renderer and the main process.
 * Pure functions, no Node or DOM APIs, so they're easy to unit test.
 */

import type { MqttQos, MqttTopicSubscription } from './types.ts';

export type MqttTransport = 'tcp' | 'tls' | 'ws' | 'wss';

const VARIABLE_RE = /\{\{\s*([^}]+?)\s*\}\}/g;

const TRANSPORTS: Record<string, MqttTransport> = {
  'mqtt:': 'tcp',
  'tcp:': 'tcp',
  'mqtts:': 'tls',
  'tls:': 'tls',
  'ssl:': 'tls',
  'ws:': 'ws',
  'wss:': 'wss',
};

/** The transport an MQTT URL uses, or null when the scheme isn't one we speak. */
export function detectTransport(url: string): MqttTransport | null {
  const trimmed = url.trim();
  if (!trimmed || trimmed.includes('{{')) return null;
  let protocol: string;
  try {
    protocol = new URL(trimmed).protocol.toLowerCase();
  } catch {
    return null;
  }
  return TRANSPORTS[protocol] ?? null;
}

/** `{{NAME}}` references left in a string, without braces. */
export function unresolvedVariables(text: string): string[] {
  const names = new Set<string>();
  for (const m of (text ?? '').matchAll(VARIABLE_RE)) names.add(m[1]);
  return [...names];
}

/** The password in a URL like `mqtt://user:pass@host:1883`, if there is one. */
export function urlPassword(url: string): string | null {
  try {
    const parsed = new URL(url.trim());
    return parsed.password ? decodeURIComponent(parsed.password) : null;
  } catch {
    return null;
  }
}

/** Masks the password in a URL so it can be shown and stored. */
export function redactUrl(url: string): string {
  const trimmed = (url ?? '').trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.password) parsed.password = '****';
    return parsed.toString();
  } catch {
    return trimmed.replace(/^([a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:)[^@\s]+@/i, '$1****@');
  }
}

/** Removes known secrets (passwords, resolved URL credentials) from a message. */
export function redactSecret(message: string, secrets: Array<string | null | undefined>): string {
  let out = message ?? '';
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (!secret) continue;
    forms.add(secret);
    forms.add(encodeURIComponent(secret));
  }
  for (const form of [...forms].sort((a, b) => b.length - a.length)) {
    if (form.length >= 2) out = out.split(form).join('****');
  }
  return out.replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:)[^@\s]+@/gi, '$1****@');
}

/** Coerces a value from a block attr or a text field to a valid MQTT QoS. */
export function parseQos(value: unknown, fallback: MqttQos = 0): MqttQos {
  const n = typeof value === 'number' ? value : parseInt(String(value ?? '').trim(), 10);
  return n === 0 || n === 1 || n === 2 ? n : fallback;
}

/**
 * Parses the subscribe block's text: one topic filter per line, with an
 * optional `:qos` suffix (e.g. `sensors/#:1`). Blank lines and `#` comments
 * are ignored. Duplicate topics keep the first one's QoS.
 */
export function parseSubscribeTopics(text: string): MqttTopicSubscription[] {
  const out: MqttTopicSubscription[] = [];
  const seen = new Set<string>();
  for (const rawLine of (text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;
    let topic = line;
    let qos: MqttQos = 0;
    const match = /^(.+?):([012])$/.exec(line);
    if (match) {
      topic = match[1].trim();
      qos = parseQos(match[2]);
    }
    if (!topic || seen.has(topic)) continue;
    seen.add(topic);
    out.push({ topic, qos });
  }
  return out;
}

/**
 * Parses a single topic/QoS row from the live log's publish form. Accepts
 * `topic` or `topic:qos`, the same shape as the subscribe block.
 */
export function parsePublishTopic(text: string): { topic: string; qos: MqttQos } | null {
  const line = (text ?? '').trim();
  if (!line) return null;
  const match = /^(.+?):([012])$/.exec(line);
  if (match) return { topic: match[1].trim(), qos: parseQos(match[2]) };
  return { topic: line, qos: 0 };
}

/** `true`/`false` text from a block attr, with a fallback when unset or empty. */
export function parseBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  const s = String(value ?? '').trim().toLowerCase();
  if (s === 'true') return true;
  if (s === 'false') return false;
  return fallback;
}

/** MQTT 3.1.1 / 5 protocol version attr, defaulting to 4 (3.1.1). */
export function parseProtocolVersion(value: unknown): 4 | 5 {
  return String(value ?? '').trim() === '5' ? 5 : 4;
}
