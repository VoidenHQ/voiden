/**
 * Reading a request's MQTT blocks from editor JSON.
 *
 * Voiden builds one request per section (blocks between request separators),
 * with linked blocks already expanded. A section is an MQTT request when it
 * has an mqtt-connection block (published messages, subscriptions and the
 * connection itself all live there).
 */

import type {
  MqttConnectionAttrs,
  MqttPublishAttrs,
  MqttSubscribeAttrs,
  MqttTopicSubscription,
} from './types.ts';
import { CONNECTION_NODE, PUBLISH_NODE, SUBSCRIBE_NODE } from './types.ts';
import { parseBool, parseProtocolVersion, parseQos, parseSubscribeTopics } from './connection.ts';

function findFirst(nodes: any[] | undefined, type: string): any | undefined {
  if (!Array.isArray(nodes)) return undefined;
  for (const node of nodes) {
    if (node?.type === type) return node;
    const inner = findFirst(node?.content, type);
    if (inner) return inner;
  }
  return undefined;
}

function findAll(nodes: any[] | undefined, type: string): any[] {
  const out: any[] = [];
  if (!Array.isArray(nodes)) return out;
  for (const node of nodes) {
    if (node?.type === type) out.push(node);
    out.push(...findAll(node?.content, type));
  }
  return out;
}

export interface MqttRequestParts {
  connection: MqttConnectionAttrs;
  publish: MqttPublishAttrs[];
  subscribe: MqttSubscribeAttrs;
  topics: MqttTopicSubscription[];
}

/** The MQTT request parts of a section, or null when the section has no MQTT blocks. */
export function readMqttRequest(sectionJson: any): MqttRequestParts | null {
  const content = sectionJson?.content;
  const connectionNode = findFirst(content, CONNECTION_NODE);
  const publishNodes = findAll(content, PUBLISH_NODE);
  const subscribeNode = findFirst(content, SUBSCRIBE_NODE);
  if (!connectionNode && publishNodes.length === 0 && !subscribeNode) return null;

  const rawUrl = connectionNode?.attrs?.url ?? '';
  const connection: MqttConnectionAttrs = {
    url: typeof rawUrl === 'string' ? rawUrl.trim() : '',
    clientId: connectionNode?.attrs?.clientId ?? '',
    username: connectionNode?.attrs?.username ?? '',
    password: connectionNode?.attrs?.password ?? '',
    keepalive: connectionNode?.attrs?.keepalive ?? '',
    ca: connectionNode?.attrs?.ca ?? '',
    cert: connectionNode?.attrs?.cert ?? '',
    key: connectionNode?.attrs?.key ?? '',
    passphrase: connectionNode?.attrs?.passphrase ?? '',
    rejectUnauthorized: parseBool(connectionNode?.attrs?.rejectUnauthorized, true),
    clean: parseBool(connectionNode?.attrs?.clean, true),
    protocolVersion: parseProtocolVersion(connectionNode?.attrs?.protocolVersion),
  };

  const publish: MqttPublishAttrs[] = publishNodes
    .map((node) => ({
      topic: String(node?.attrs?.topic ?? '').trim(),
      payload: String(node?.attrs?.payload ?? ''),
      qos: parseQos(node?.attrs?.qos, 0),
      retain: parseBool(node?.attrs?.retain, false),
    }))
    .filter((p) => p.topic.length > 0);

  const topicsText = String(subscribeNode?.attrs?.topics ?? '');
  return {
    connection,
    publish,
    subscribe: { topics: topicsText },
    topics: parseSubscribeTopics(topicsText),
  };
}

/** Whether the request (section) at the cursor already has a top-level block of `type`. */
export function sectionHasNode(editor: any, type: string): boolean {
  const doc = editor?.state?.doc;
  if (!doc) return false;
  const cursorPos = editor.state.selection.$from.pos;
  let section = 0;
  let cursorSection = 0;
  const found = new Set<number>();
  doc.forEach((child: any, offset: number) => {
    if (child.type.name === 'request-separator') {
      if (cursorPos >= offset + 1 + child.nodeSize) cursorSection = section + 1;
      section++;
    } else if (child.type.name === type) {
      found.add(section);
    }
  });
  return found.has(cursorSection);
}
