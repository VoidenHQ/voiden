/**
 * mqtt-log block: the live message log shown in the response panel after an
 * MQTT request runs. It carries only the session id; messages live in the
 * renderer store (ui/store.ts) and are fed by main-process events.
 *
 *   header    connected / disconnected / error pill, URL, subscribe topics
 *   log       incoming (in) and published (out) messages, newest last
 *   compose   publish another message while connected
 */

import React from 'react';
import { mergeAttributes, Node } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react';
import { ArrowDownLeft, ArrowUpRight, Copy, Send, Unplug } from 'lucide-react';
import type { MqttLogMessage, MqttSessionSnapshot } from '../lib/types.ts';
import { LOG_NODE } from '../lib/types.ts';
import { disconnectSession, mqttStore, publishMessage } from '../ui/store.ts';
import { parsePublishTopic } from '../lib/connection.ts';

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

/** Pretty-prints JSON payloads, leaves anything else as written. */
export function formatPayload(payload: string): { text: string; json: boolean } {
  const trimmed = (payload ?? '').trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return { text: JSON.stringify(JSON.parse(trimmed), null, 2), json: true };
    } catch {
      /* not JSON */
    }
  }
  return { text: payload ?? '', json: false };
}

function MessageRow({ message, onCopy }: { message: MqttLogMessage; onCopy: (text: string) => void }) {
  const { text } = formatPayload(message.payload);
  const isOut = message.direction === 'out';
  const tags = [`QoS ${message.qos}`, ...(message.retain ? ['retained'] : [])].join(' · ');
  return (
    <div className={`vmq-msg ${isOut ? 'vmq-msg-out' : 'vmq-msg-in'}`}>
      <div className="vmq-msg-dir" title={isOut ? 'Published' : 'Received'}>
        {isOut ? <ArrowUpRight size={11} /> : <ArrowDownLeft size={11} />}
      </div>
      <div className="vmq-msg-body">
        <div className="vmq-msg-meta">
          <span className="vmq-msg-topic">{message.topic}</span>
          <span className="vmq-msg-tags">{tags}</span>
          <span className="vmq-msg-time">{formatTime(message.ts)}</span>
          <span className="vmq-spacer" style={{ flex: 1 }} />
          <button type="button" className="vmq-btn" style={{ height: 20, padding: '0 5px' }} title="Copy payload"
            onClick={() => onCopy(message.payload)}>
            <Copy size={11} />
          </button>
        </div>
        <pre className="vmq-msg-payload">{text || <span className="vmq-muted"><em>(empty)</em></span>}</pre>
      </div>
    </div>
  );
}

function LogView({ sessionId }: { sessionId: string }) {
  const get = () => mqttStore.get(sessionId);
  const snapshot: MqttSessionSnapshot | undefined = React.useSyncExternalStore(mqttStore.subscribe, get, get);
  const [topic, setTopic] = React.useState('');
  const [payload, setPayload] = React.useState('');
  const [retain, setRetain] = React.useState(false);
  const [publishing, setPublishing] = React.useState(false);
  const [composeError, setComposeError] = React.useState('');
  const [copied, setCopied] = React.useState(false);
  const listRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [snapshot?.messages.length]);

  const copy = React.useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard unavailable */ }
  }, []);

  if (!snapshot) {
    return (
      <div className="vmq-block">
        <div className="vmq-hint vmq-muted">Session ended. Run the MQTT request again to connect.</div>
      </div>
    );
  }

  const messages = snapshot.messages;
  const state = snapshot.connected ? 'connected' : snapshot.error ? 'error' : 'disconnected';

  const send = async () => {
    setComposeError('');
    const parsed = parsePublishTopic(topic);
    if (!parsed) { setComposeError('Enter a topic to publish to.'); return; }
    setPublishing(true);
    try {
      const res = await publishMessage(sessionId, parsed.topic, payload, parsed.qos, retain);
      if (!res?.ok) setComposeError(res?.error || 'Publish failed.');
      else {
        setPayload('');
      }
    } catch (err: any) {
      setComposeError(err?.message || String(err));
    } finally {
      setPublishing(false);
    }
  };

  return (
    <NodeViewWrapper contentEditable={false} className="mqtt-log" style={{ margin: '4px 0' }}>
      <div className="vmq-block">
        <div className="vmq-head">
          <span className={`vmq-pill ${state === 'connected' ? '' : state === 'error' ? 'vmq-pill-off' : 'vmq-pill-off'}`}>
            {state === 'connected' ? 'Connected' : state === 'error' ? 'Error' : 'Disconnected'}
          </span>
          <span className="vmq-label vmq-mono" title={snapshot.url}>{snapshot.url}</span>
          {snapshot.topics.length > 0 && (
            <span className="vmq-label" title={snapshot.topics.map((t) => t.topic).join(', ')}>
              · {snapshot.topics.map((t) => `${t.topic} (QoS ${t.qos})`).join(', ')}
            </span>
          )}
          <span className="vmq-spacer" />
          <span className="vmq-label vmq-small">{messages.length} message{messages.length === 1 ? '' : 's'}{copied ? ' · copied' : ''}</span>
          {snapshot.connected && (
            <button
              type="button"
              className="vmq-btn"
              title="Disconnect from the broker"
              onClick={(e) => { e.stopPropagation(); void disconnectSession(sessionId); }}
            >
              <Unplug size={12} /> Disconnect
            </button>
          )}
        </div>

        {snapshot.error && <div className="vmq-hint vmq-err">{snapshot.error}</div>}

        <div className="vmq-log" ref={listRef}>
          {messages.length === 0 && (
            <div className="vmq-hint vmq-muted">
              {snapshot.topics.length > 0 ? 'Waiting for messages on the subscribed topics…' : 'No messages yet. Subscribe or publish above.'}
            </div>
          )}
          {messages.map((m) => <MessageRow key={m.id} message={m} onCopy={copy} />)}
        </div>

        {snapshot.connected && (
          <div className="vmq-compose">
            <input
              className="vmq-input"
              value={topic}
              placeholder="topic to publish (topic:qos)"
              spellCheck={false}
              aria-label="Publish topic"
              onChange={(e) => setTopic(e.target.value)}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
            />
            <input
              className="vmq-input"
              value={payload}
              placeholder="payload"
              spellCheck={false}
              aria-label="Publish payload"
              onChange={(e) => setPayload(e.target.value)}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
            />
            <label className="vmq-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
              <input type="checkbox" checked={retain} onChange={(e) => setRetain(e.target.checked)} /> Retain
            </label>
            <button type="button" className="vmq-btn vmq-btn-primary" disabled={publishing} onClick={() => void send()}>
              <Send size={12} /> {publishing ? 'Sending…' : 'Publish'}
            </button>
            {composeError && <span className="vmq-err">{composeError}</span>}
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

function LogNodeView(props: any) {
  const sessionId = String(props.node.attrs.sessionId ?? '');
  const error = String(props.node.attrs.error ?? '');
  if (!sessionId) {
    return (
      <NodeViewWrapper contentEditable={false}>
        <div className="vmq-block">
          <div className={`vmq-hint ${error ? 'vmq-err' : 'vmq-muted'}`}>{error || 'No MQTT session for this response.'}</div>
        </div>
      </NodeViewWrapper>
    );
  }
  return <LogView sessionId={sessionId} />;
}

export const createMqttLogNode = () => {
  return Node.create({
    name: LOG_NODE,
    group: 'block',
    atom: true,
    selectable: false,
    draggable: false,

    addAttributes() {
      return {
        sessionId: { default: null },
        url: { default: null },
        topics: { default: null },
        error: { default: null },
      };
    },

    parseHTML() {
      return [{ tag: `div[data-type="${LOG_NODE}"]` }];
    },

    renderHTML({ HTMLAttributes }: any) {
      return ['div', { 'data-type': LOG_NODE, ...mergeAttributes(HTMLAttributes) }];
    },

    addNodeView() {
      return ReactNodeViewRenderer(LogNodeView, { stopEvent: () => true, ignoreMutation: () => true } as any);
    },
  });
};
