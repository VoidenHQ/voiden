/**
 * Voiden MQTT — renderer part.
 *
 * An MQTT request is a section with an mqtt-connection block (the broker URL
 * and options) plus optional mqtt-publish and mqtt-subscribe blocks. It runs
 * through Voiden's normal request pipeline, like REST, gRPC or WebSocket:
 *
 *   onBuildRequest     section → { protocolType: "mqtt", url, mqtt: {...} }
 *   (main process)     the plugin's executor for "mqtt" connects, subscribes,
 *                      publishes and returns the session id (main-process.ts)
 *   onProcessResponse  session id → mqtt-log block in the response panel,
 *                      fed live by main's `message` events (ui/store.ts)
 */

import type { CorePluginContext } from '@voiden/sdk/ui';
import manifest from '../manifest.json';
import { CONNECTION_NODE, LOG_NODE, MISSING_CONNECTION, PROTOCOL, PUBLISH_NODE, SUBSCRIBE_NODE } from './lib/types.ts';
import { readMqttRequest, sectionHasNode } from './lib/docUtils.ts';
import { ensureStyles, removeStyles } from './ui/styles.ts';
import { attachListeners, clearSessions, mqttStore, refreshSession } from './ui/store.ts';
import { MqttConnectionHelp, MqttPublishHelp, MqttSubscribeHelp } from './help/index.tsx';

type PluginContext = CorePluginContext & {
  registerBlockHelp?: (help: Record<string, React.ComponentType>) => void;
  registerBlockOutlineMeta?: (meta: Record<string, {
    label: string;
    icon?: string;
    docsUrl?: string;
    asSectionField?: (attrs: Record<string, any>, textContent: string) => { field: 'methodText' | 'urlText'; value: string } | null;
  }>) => void;
};

export default function createMqttPlugin(context: PluginContext) {
  const ctx = context as any;
  let detach: (() => void) | null = null;

  return {
    onload: async () => {
      ensureStyles();
      detach = attachListeners();

      const { NodeViewWrapper, RequestBlockHeader, CodeEditor } = ctx.ui.components;
      const useSendRequest = ctx.ui.hooks?.useSendRestRequest;
      const { createMqttConnectionNode } = await import('./nodes/MqttConnectionNode');
      const { createMqttPublishNode } = await import('./nodes/MqttPublishNode');
      const { createMqttSubscribeNode } = await import('./nodes/MqttSubscribeNode');
      const { createMqttLogNode } = await import('./nodes/MqttLogNode');

      context.registerVoidenExtension(createMqttConnectionNode(NodeViewWrapper, RequestBlockHeader, useSendRequest));
      context.registerVoidenExtension(createMqttPublishNode(NodeViewWrapper, RequestBlockHeader, CodeEditor, useSendRequest));
      context.registerVoidenExtension(createMqttSubscribeNode(NodeViewWrapper, RequestBlockHeader, CodeEditor, useSendRequest));
      context.registerVoidenExtension(createMqttLogNode());

      context.registerLinkableNodeTypes([CONNECTION_NODE, PUBLISH_NODE, SUBSCRIBE_NODE]);

      // Registered block owners get scoped Cmd+A / paste behaviour.
      for (const blockType of manifest.capabilities.blocks.owns) {
        context.paste.registerBlockOwner({ blockType, allowExtensions: false } as any);
      }

      context.registerBlockHelp?.({
        [CONNECTION_NODE]: MqttConnectionHelp,
        [PUBLISH_NODE]: MqttPublishHelp,
        [SUBSCRIBE_NODE]: MqttSubscribeHelp,
      });

      context.registerBlockOutlineMeta?.({
        [CONNECTION_NODE]: {
          label: 'MQTT',
          icon: 'RadioTower',
          // Marks the section as a request for Run All (core checks asSectionField),
          // and gives the overview panel its method/URL line.
          asSectionField: (attrs) => {
            const url = String(attrs?.url ?? '').trim();
            return url ? { field: 'urlText', value: `MQTT ${url}` } : { field: 'methodText', value: 'MQTT' };
          },
        },
        [PUBLISH_NODE]: { label: 'Publish', icon: 'Send' },
        [SUBSCRIBE_NODE]: { label: 'Subscribe', icon: 'Radio' },
      });

      context.onBuildRequest(async (request: any, editor: any) => {
        const sectionJson = editor.getJSON();
        // Each request uses only its own MQTT blocks, never another request's.
        const parts = readMqttRequest(sectionJson);
        if (!parts) return request; // not an MQTT section

        const helpers = ctx.helpers?.requestUtils;
        const url = parts.connection.url || MISSING_CONNECTION;
        const base = helpers?.createNewRequestObject
          ? helpers.createNewRequestObject({ method: 'MQTT', url })
          : { ...request, method: 'MQTT', url, headers: [], params: [], path_params: [] };

        return {
          ...base,
          protocolType: PROTOCOL,
          url,
          headers: [],
          params: [],
          queryParams: [],
          path_params: [],
          pathParams: [],
          mqtt: {
            connection: parts.connection,
            publish: parts.publish,
            topics: parts.topics,
            collectMs: 1500,
          },
        };
      });

      // Every plugin renders its own response doc; openVoidenTab is also what
      // clears the response panel's loading state.
      context.onProcessResponse(async (response: any) => {
        if (response.protocol !== PROTOCOL && response.protocolType !== PROTOCOL) return;

        const statusCode = Number(response.statusCode ?? response.status ?? 0);
        const failed = statusCode === 0 || !!response.error;

        let sessionId: string | null = null;
        try {
          const parsed = typeof response.body === 'string' ? JSON.parse(response.body) : response.body;
          if (parsed?.sessionId) sessionId = String(parsed.sessionId);
        } catch {
          // not JSON — treated as a failure below
        }

        if (sessionId) await refreshSession(sessionId);

        const errorText = failed ? String(response.error || response.statusMessage || response.statusText || '') : '';
        const subscriptionTopics = sessionId ? mqttStore.get(sessionId)?.topics ?? [] : [];

        const responseDoc: any = {
          type: 'doc',
          attrs: {
            statusCode,
            statusMessage: response.statusMessage ?? response.statusText ?? '',
            elapsedTime: response.elapsedTime ?? 0,
            url: response.requestMeta?.url ?? response.url,
            requestMeta: response.requestMeta,
            protocol: PROTOCOL,
          },
          content: [
            {
              type: LOG_NODE,
              attrs: {
                sessionId,
                url: response.requestMeta?.url ?? response.url ?? null,
                topics: subscriptionTopics,
                error: failed ? (errorText || 'Could not connect to the MQTT broker.') : null,
              },
            },
          ],
        };
        if (response.__sectionIndex !== undefined) responseDoc.attrs.sectionIndex = response.__sectionIndex;
        if (response.__sectionColorIndex !== undefined) responseDoc.attrs.sectionColorIndex = response.__sectionColorIndex;
        if (response.__sectionLabel) responseDoc.attrs.sectionLabel = response.__sectionLabel;

        await context.openVoidenTab(failed ? 'MQTT error' : 'MQTT log', responseDoc, { readOnly: true });
      });

      context.addVoidenSlashGroup({
        name: 'mqtt',
        title: 'MQTT',
        commands: [
          {
            name: 'mqtt-connection',
            label: 'MQTT Request',
            description: 'Connect to an MQTT broker, publish and subscribe to topics, and watch messages live',
            slash: '/mqtt',
            aliases: ['mqtt', 'broker', 'mosquitto', 'publish', 'subscribe'],
            icon: 'RadioTower',
            // One MQTT connection per request: greyed out once the section has one.
            singleton: true,
            compareKeys: [CONNECTION_NODE],
            action: (editor: any) => {
              if (!editor || sectionHasNode(editor, CONNECTION_NODE)) return;
              const blocks: any[] = [{ type: CONNECTION_NODE, attrs: { url: '' } }];
              if (!sectionHasNode(editor, SUBSCRIBE_NODE)) blocks.push({ type: SUBSCRIBE_NODE, attrs: { topics: '' } });
              if (!sectionHasNode(editor, PUBLISH_NODE)) blocks.push({ type: PUBLISH_NODE, attrs: { topic: '', payload: '', qos: 0, retain: false } });
              blocks.push({ type: 'paragraph' });
              editor.chain().focus().insertContent(blocks).run();
            },
          },
          {
            name: 'mqtt-publish',
            label: 'MQTT Publish',
            description: 'Publish a message to a topic with QoS and retain options',
            slash: '/mqtt-publish',
            aliases: ['publish'],
            icon: 'Send',
            singleton: false,
            action: (editor: any) => {
              if (!editor) return;
              editor
                ?.chain()
                .focus()
                .insertContent([{ type: PUBLISH_NODE, attrs: { topic: '', payload: '', qos: 0, retain: false } }, { type: 'paragraph' }])
                .run();
            },
          },
          {
            name: 'mqtt-subscribe',
            label: 'MQTT Subscribe',
            description: 'Subscribe to topic filters and show incoming messages in the live log',
            slash: '/mqtt-subscribe',
            aliases: ['subscribe'],
            icon: 'Radio',
            singleton: true,
            compareKeys: [SUBSCRIBE_NODE],
            action: (editor: any) => {
              if (!editor || sectionHasNode(editor, SUBSCRIBE_NODE)) return;
              editor?.chain().focus().insertContent([{ type: SUBSCRIBE_NODE, attrs: { topics: '' } }, { type: 'paragraph' }]).run();
            },
          },
        ],
      });
    },

    onunload: async () => {
      detach?.();
      detach = null;
      removeStyles();
      clearSessions();
    },

    metadata: manifest,
  };
}
