/**
 * mqtt-publish block: a topic, a payload, QoS (0/1/2) and retain.
 *
 * Saved attrs: topic, payload, qos, retain.
 */

import React from 'react';
import { mergeAttributes, Node } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { parseBool, parseQos } from '../lib/connection.ts';
import { PUBLISH_NODE, type MqttQos } from '../lib/types.ts';
import { RunButton, useRunRequest, type UseSendRequest } from '../ui/runRequest.tsx';

export const createMqttPublishNode = (
  NodeViewWrapper: any,
  RequestBlockHeader: any,
  CodeEditor: any,
  useSendRequest?: UseSendRequest,
) => {
  const View = (props: any) => {
    const { node, editor, updateAttributes } = props;
    const isImported = !!node.attrs.importedFrom;
    const editable = editor.isEditable && !isImported;
    const topic: string = node.attrs.topic ?? '';
    const payload: string = node.attrs.payload ?? '';
    const qos: MqttQos = parseQos(node.attrs.qos, 0);
    const retain = parseBool(node.attrs.retain, false);
    const { canRun, run, onKeyDown } = useRunRequest(useSendRequest, editor);
    const stopKeys = { onKeyUp: (e: React.KeyboardEvent) => e.stopPropagation(), onPaste: (e: React.ClipboardEvent) => e.stopPropagation() };

    return (
      <NodeViewWrapper contentEditable={false}>
        <div className="vmq-block">
          <RequestBlockHeader
            title="PUBLISH"
            withBorder={false}
            editor={editor}
            importedDocumentId={node.attrs.importedFrom}
            blockType={PUBLISH_NODE}
            actions={canRun ? <RunButton onRun={run} /> : undefined}
          />
          <div className="vmq-row">
            <input
              className="vmq-input"
              value={topic}
              placeholder="Topic, e.g. sensors/room-1/temperature"
              aria-label="Publish topic"
              spellCheck={false}
              disabled={!editable}
              onChange={(e) => updateAttributes({ topic: e.target.value })}
              onKeyDown={onKeyDown}
              {...stopKeys}
            />
            <select
              className="vmq-select"
              value={qos}
              aria-label="QoS"
              title="Quality of Service"
              disabled={!editable}
              onChange={(e) => updateAttributes({ qos: parseQos(e.target.value, 0) })}
            >
              <option value="0">QoS 0</option>
              <option value="1">QoS 1</option>
              <option value="2">QoS 2</option>
            </select>
            <label className="vmq-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }} title="Broker keeps the message for new subscribers">
              <input
                type="checkbox"
                checked={retain}
                disabled={!editable}
                onChange={(e) => updateAttributes({ retain: e.target.checked })}
              />
              Retain
            </label>
          </div>
          <div className="vmq-row" onKeyDown={onKeyDown} onKeyUp={(e) => e.stopPropagation()}>
            <CodeEditor
              tiptapProps={{
                ...props,
                node: { ...node, attrs: { ...node.attrs, body: payload } },
                updateAttributes: (attrs: any) => {
                  if (attrs.body !== undefined) updateAttributes({ payload: attrs.body });
                },
              }}
              lang="json"
              readOnly={!editable}
            />
          </div>
        </div>
      </NodeViewWrapper>
    );
  };

  return Node.create({
    name: PUBLISH_NODE,
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,

    addAttributes() {
      return {
        topic: { default: '' },
        payload: { default: '' },
        qos: { default: 0 },
        retain: { default: false },
        importedFrom: { default: undefined },
      };
    },

    parseHTML() {
      return [{ tag: PUBLISH_NODE }];
    },

    renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, any> }) {
      return [PUBLISH_NODE, mergeAttributes(HTMLAttributes)];
    },

    addNodeView() {
      return ReactNodeViewRenderer(View);
    },
  });
};
