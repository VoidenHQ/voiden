/** Shared types and constants for the MQTT block plugin. */

export const PLUGIN_ID = 'voiden-mqtt';
export const PROTOCOL = 'mqtt';
export const CHANNEL_PREFIX = `ext:${PLUGIN_ID}:`;

export const CONNECTION_NODE = 'mqtt-connection';
export const PUBLISH_NODE = 'mqtt-publish';
export const SUBSCRIBE_NODE = 'mqtt-subscribe';
export const LOG_NODE = 'mqtt-log';

export const MISSING_CONNECTION = 'mqtt://missing-connection';

export type MqttQos = 0 | 1 | 2;

export interface MqttConnectionAttrs {
  url: string;
  clientId?: string;
  username?: string;
  password?: string;
  keepalive?: string;
  /** Certificate files, project-relative, with {{variables}} allowed. */
  ca?: string;
  cert?: string;
  key?: string;
  passphrase?: string;
  rejectUnauthorized?: boolean;
  clean?: boolean;
  protocolVersion?: 4 | 5;
}

export interface MqttPublishAttrs {
  topic: string;
  payload: string;
  qos: MqttQos;
  retain: boolean;
}

export interface MqttSubscribeAttrs {
  /** One topic per line: `sensors/#` or `sensors/#:1` for QoS 1. */
  topics: string;
}

export interface MqttTopicSubscription {
  topic: string;
  qos: MqttQos;
}

export interface MqttLogMessage {
  id: string;
  ts: number;
  /** `in` = received on a subscription, `out` = published by this request. */
  direction: 'in' | 'out';
  topic: string;
  payload: string;
  qos: MqttQos;
  retain: boolean;
}

export interface MqttSessionSnapshot {
  sessionId: string;
  /** Connection URL with the password masked. */
  url: string;
  connected: boolean;
  error?: string;
  topics: MqttTopicSubscription[];
  messages: MqttLogMessage[];
  startedAt: number;
}

/** The JSON body returned by the `mqtt` executor. */
export interface MqttRunBody {
  ok: boolean;
  sessionId?: string;
  url: string;
  connected: boolean;
  topics: MqttTopicSubscription[];
  published: number;
  error?: string;
}

export type MqttStatusEvent = {
  sessionId: string;
  connected: boolean;
  error?: string;
};

export type MqttMessageEvent = {
  sessionId: string;
  message: MqttLogMessage;
};
