/**
 * Renderer-side MQTT session state. Module-level (not React state) so the live
 * log keeps receiving messages while its viewer is unmounted (tab switched,
 * response panel closed) and so IPC listeners are attached once.
 */

import type { MqttLogMessage, MqttSessionSnapshot, MqttStatusEvent, MqttMessageEvent } from '../lib/types.ts';
import { CHANNEL_PREFIX } from '../lib/types.ts';

const channel = (name: string) => `${CHANNEL_PREFIX}${name}`;
const ipc = (): any => (typeof window !== 'undefined' ? (window as any).electron?.ipc : undefined);

const sessions = new Map<string, MqttSessionSnapshot>();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function update(sessionId: string, patch: (s: MqttSessionSnapshot) => MqttSessionSnapshot) {
  const current = sessions.get(sessionId);
  if (!current) return;
  sessions.set(sessionId, patch(current));
  emit();
}

export const mqttStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  get: (sessionId: string | null | undefined) => (sessionId ? sessions.get(sessionId) : undefined),
  all: () => Array.from(sessions.values()),
};

export function clearSessions(): void {
  sessions.clear();
  emit();
}

export async function invoke<T = any>(name: string, ...args: any[]): Promise<T> {
  const bridge = ipc();
  if (!bridge?.invoke) throw new Error('MQTT needs the Voiden desktop app');
  return bridge.invoke(channel(name), ...args);
}

export async function publishMessage(
  sessionId: string,
  topic: string,
  payload: string,
  qos: 0 | 1 | 2,
  retain: boolean,
): Promise<{ ok: boolean; error?: string; message?: MqttLogMessage }> {
  return invoke('publish', { sessionId, topic, payload, qos, retain });
}

export async function disconnectSession(sessionId: string): Promise<void> {
  await invoke('disconnect', { sessionId });
}

export async function refreshSession(sessionId: string): Promise<MqttSessionSnapshot | null> {
  try {
    const snapshot: MqttSessionSnapshot | null = await invoke('getSession', { sessionId });
    if (snapshot) {
      sessions.set(sessionId, snapshot);
      emit();
    }
    return snapshot;
  } catch {
    return null;
  }
}

const onStatus = (_e: unknown, event: MqttStatusEvent) => {
  update(event.sessionId, (s) => ({
    ...s,
    connected: event.connected,
    ...(event.error ? { error: event.error } : {}),
  }));
};

const onMessage = (_e: unknown, event: MqttMessageEvent) => {
  update(event.sessionId, (s) => {
    const messages = [...s.messages, event.message];
    if (messages.length > 500) messages.splice(0, messages.length - 500);
    return { ...s, messages };
  });
};

export function attachListeners(): () => void {
  const bridge = ipc();
  if (!bridge?.on) return () => {};
  bridge.on(channel('status'), onStatus);
  bridge.on(channel('message'), onMessage);
  return () => {
    bridge.removeListener?.(channel('status'), onStatus);
    bridge.removeListener?.(channel('message'), onMessage);
  };
}
