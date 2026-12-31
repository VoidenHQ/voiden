/**
 * mqtt-subscribe block: the topic filters to subscribe to, one per line, each
 * with an optional `:qos` suffix (`sensors/#:1`). Run with the Run button or
 * Cmd/Ctrl+Enter; new messages arrive in the live log in the response panel.
 *
 * Saved attrs: topics.
 */

import React from 'react';
import { mergeAttributes, Node } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { parseSubscribeTopics } from '../lib/connection.ts';
import { SUBSCRIBE_NODE } from '../lib/types.ts';
import { RunButton, useRunRequest, type UseSendRequest } from '../ui/runRequest.tsx';

export const createMqttSubscribeNode = (
  NodeViewWrapper: any,
  RequestBlockHeader: any,
  CodeEditor: any,
  useSendRequest?: UseSendRequest,
) => {
  const View = (props: any) => {
    const { node, editor, updateAttributes } = props;
    const isImported = !!node.attrs.importedFrom;
    const editable = editor.isEditable && !isImported;
    const topics: string = node.attrs.topics ?? '';
    const { canRun, run, onKeyDown } = useRunRequest(useSendRequest, editor);
    const count = parseSubscribeTopics(topics).length;

    return (
      <NodeViewWrapper contentEditable={false}>
        <div className="vmq-block">
          <RequestBlockHeader
            title={count > 0 ? `SUBSCRIBE · ${count} topic${count > 1 ? 's' : ''}` : 'SUBSCRIBE'}
            withBorder={false}
            editor={editor}
            importedDocumentId={node.attrs.importedFrom}
            blockType={SUBSCRIBE_NODE}
            actions={canRun ? <RunButton onRun={run} /> : undefined}
          />
          <div className="vmq-row" onKeyDown={onKeyDown} onKeyUp={(e) => e.stopPropagation()}>
            <CodeEditor
              tiptapProps={{
                ...props,
                node: { ...node, attrs: { ...node.attrs, body: topics } },
                updateAttributes: (attrs: any) => {
                  if (attrs.body !== undefined) updateAttributes({ topics: attrs.body });
                },
              }}
              lang="plaintext"
              readOnly={!editable}
            />
          </div>
          <div className="vmq-hint vmq-muted">
            One topic filter per line. Add <code>:1</code> or <code>:2</code> after a topic to set its QoS (default 0).
          </div>
        </div>
      </NodeViewWrapper>
    );
  };

  return Node.create({
    name: SUBSCRIBE_NODE,
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,

    addAttributes() {
      return {
        topics: { default: '' },
        importedFrom: { default: undefined },
      };
    },

    parseHTML() {
      return [{ tag: SUBSCRIBE_NODE }];
    },

    renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, any> }) {
      return [SUBSCRIBE_NODE, mergeAttributes(HTMLAttributes)];
    },

    addNodeView() {
      return ReactNodeViewRenderer(View);
    },
  });
};
