/**
 * mqtt-connection block: the broker URL, like a request's URL bar, with a Run
 * button. Options (username, password, client id, TLS certificates, keepalive)
 * live behind a toggle in the block body. Help is behind the header's "?" icon.
 *
 * Saved attrs: url, clientId, username, password, keepalive, ca, cert, key,
 * passphrase, rejectUnauthorized, clean, protocolVersion.
 */

import React, { useState } from 'react';
import { mergeAttributes, Node } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { detectTransport, unresolvedVariables } from '../lib/connection.ts';
import { CONNECTION_NODE } from '../lib/types.ts';
import { RunButton, useRunRequest, type UseSendRequest } from '../ui/runRequest.tsx';

const PLACEHOLDER = 'mqtt://user:{{MQTT_PASSWORD}}@localhost:1883';
const TRANSPORT_LABELS: Record<string, string> = { tcp: 'MQTT', tls: 'MQTTS', ws: 'WS', wss: 'WSS' };

function TransportBadge({ url }: { url: string }) {
  const transport = detectTransport(url);
  if (transport) return <span className="vmq-badge">{TRANSPORT_LABELS[transport]}</span>;
  if (unresolvedVariables(url).length) {
    return (
      <span className="vmq-badge vmq-unknown" title="Resolved from your environment when it runs">
        {'{{env}}'}
      </span>
    );
  }
  return <span className="vmq-badge vmq-unknown">MQTT</span>;
}

const Field = ({
  label, value, placeholder, disabled, onChange, onKeyDown, onKeyUp, onPaste, type = 'text',
}: {
  label: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  onKeyUp?: (e: React.KeyboardEvent) => void;
  onPaste?: (e: React.ClipboardEvent) => void;
  type?: string;
}) => (
  <div className="vmq-row">
    <span className="vmq-label" style={{ width: 96, flex: 'none' }}>{label}</span>
    <input
      className="vmq-input"
      type={type}
      value={value}
      placeholder={placeholder}
      spellCheck={false}
      disabled={disabled}
      autoComplete="off"
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onPaste={onPaste}
    />
  </div>
);

export const createMqttConnectionNode = (
  NodeViewWrapper: any,
  RequestBlockHeader: any,
  useSendRequest?: UseSendRequest,
) => {
  const View = (props: any) => {
    const { node, editor, updateAttributes } = props;
    const isImported = !!node.attrs.importedFrom;
    const editable = editor.isEditable && !isImported;
    const url: string = node.attrs.url ?? '';
    const { canRun, run, onKeyDown } = useRunRequest(useSendRequest, editor);
    const [showOptions, setShowOptions] = useState(false);

    const stopKeys = { onKeyUp: (e: React.KeyboardEvent) => e.stopPropagation(), onPaste: (e: React.ClipboardEvent) => e.stopPropagation() };

    return (
      <NodeViewWrapper contentEditable={false}>
        <div className="vmq-block">
          <RequestBlockHeader
            title="MQTT"
            withBorder={false}
            editor={editor}
            importedDocumentId={node.attrs.importedFrom}
            blockType={CONNECTION_NODE}
          />
          <div className="vmq-row">
            <TransportBadge url={url} />
            <input
              className="vmq-input"
              value={url}
              placeholder={PLACEHOLDER}
              spellCheck={false}
              disabled={!editable}
              onChange={(e) => updateAttributes({ url: e.target.value })}
              onKeyDown={onKeyDown}
              {...stopKeys}
            />
            <button
              type="button"
              className="vmq-btn"
              title={showOptions ? 'Hide connection options' : 'Show connection options'}
              onClick={() => setShowOptions((v) => !v)}
            >
              {showOptions ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              Options
            </button>
            {canRun && <RunButton onRun={run} />}
          </div>

          {showOptions && (
            <>
              <Field label="Username" value={node.attrs.username ?? ''} placeholder="{{MQTT_USER}}" disabled={!editable}
                onChange={(v) => updateAttributes({ username: v })} onKeyDown={onKeyDown} {...stopKeys} />
              <Field label="Password" value={node.attrs.password ?? ''} placeholder="{{MQTT_PASSWORD}}" disabled={!editable} type="password"
                onChange={(v) => updateAttributes({ password: v })} onKeyDown={onKeyDown} {...stopKeys} />
              <Field label="Client ID" value={node.attrs.clientId ?? ''} placeholder="auto" disabled={!editable}
                onChange={(v) => updateAttributes({ clientId: v })} onKeyDown={onKeyDown} {...stopKeys} />
              <Field label="Keepalive" value={String(node.attrs.keepalive ?? '')} placeholder="60 (seconds)" disabled={!editable}
                onChange={(v) => updateAttributes({ keepalive: v })} onKeyDown={onKeyDown} {...stopKeys} />
              <div className="vmq-row">
                <span className="vmq-label" style={{ width: 96, flex: 'none' }}>Protocol</span>
                <select
                  className="vmq-select"
                  value={String(node.attrs.protocolVersion ?? 4)}
                  disabled={!editable}
                  onChange={(e) => updateAttributes({ protocolVersion: parseInt(e.target.value, 10) })}
                >
                  <option value="4">MQTT 3.1.1</option>
                  <option value="5">MQTT 5</option>
                </select>
              </div>
              <Field label="CA file" value={node.attrs.ca ?? ''} placeholder="./certs/ca.pem" disabled={!editable}
                onChange={(v) => updateAttributes({ ca: v })} onKeyDown={onKeyDown} {...stopKeys} />
              <Field label="Client cert" value={node.attrs.cert ?? ''} placeholder="./certs/client.pem or .p12" disabled={!editable}
                onChange={(v) => updateAttributes({ cert: v })} onKeyDown={onKeyDown} {...stopKeys} />
              <Field label="Client key" value={node.attrs.key ?? ''} placeholder="./certs/client.key" disabled={!editable}
                onChange={(v) => updateAttributes({ key: v })} onKeyDown={onKeyDown} {...stopKeys} />
              <Field label="Passphrase" value={node.attrs.passphrase ?? ''} placeholder="{{CERT_PASSPHRASE}}" disabled={!editable} type="password"
                onChange={(v) => updateAttributes({ passphrase: v })} onKeyDown={onKeyDown} {...stopKeys} />
              <div className="vmq-row">
                <span className="vmq-label" style={{ width: 96, flex: 'none' }}>TLS verify</span>
                <select
                  className="vmq-select"
                  value={String(node.attrs.rejectUnauthorized ?? true)}
                  disabled={!editable}
                  onChange={(e) => updateAttributes({ rejectUnauthorized: e.target.value === 'true' })}
                >
                  <option value="true">Verify server certificate</option>
                  <option value="false">Skip verification (insecure)</option>
                </select>
              </div>
              <div className="vmq-row">
                <span className="vmq-label" style={{ width: 96, flex: 'none' }}>Session</span>
                <select
                  className="vmq-select"
                  value={String(node.attrs.clean ?? true)}
                  disabled={!editable}
                  onChange={(e) => updateAttributes({ clean: e.target.value === 'true' })}
                >
                  <option value="true">Clean session</option>
                  <option value="false">Keep session</option>
                </select>
              </div>
            </>
          )}
        </div>
      </NodeViewWrapper>
    );
  };

  return Node.create({
    name: CONNECTION_NODE,
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,

    addAttributes() {
      return {
        url: { default: '' },
        username: { default: '' },
        password: { default: '' },
        clientId: { default: '' },
        keepalive: { default: '' },
        ca: { default: '' },
        cert: { default: '' },
        key: { default: '' },
        passphrase: { default: '' },
        rejectUnauthorized: { default: true },
        clean: { default: true },
        protocolVersion: { default: 4 },
        importedFrom: { default: undefined },
      };
    },

    parseHTML() {
      return [{ tag: CONNECTION_NODE }];
    },

    renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, any> }) {
      return [CONNECTION_NODE, mergeAttributes(HTMLAttributes)];
    },

    addNodeView() {
      return ReactNodeViewRenderer(View);
    },
  });
};
