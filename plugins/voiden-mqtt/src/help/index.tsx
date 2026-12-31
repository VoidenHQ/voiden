/**
 * Help content for the MQTT blocks, shown from the "?" icon in each block's
 * header (registered with context.registerBlockHelp).
 */

import React from 'react';

const Code = ({ children }: { children: React.ReactNode }) => (
  <code className="bg-accent/10 px-1 rounded text-text">{children}</code>
);

export const MqttConnectionHelp = () => (
  <div className="space-y-4">
    <section>
      <h3 className="font-semibold mb-2 text-text">MQTT Connection</h3>
      <p className="text-sm text-comment">
        The broker URL for this request. Every MQTT request needs its own connection block; to reuse one, link it from
        another request or file.
      </p>
    </section>

    <section>
      <h4 className="font-semibold mb-2 text-text">Broker URLs</h4>
      <ul className="list-disc list-inside space-y-1 text-sm text-comment">
        <li>
          <Code>mqtt://host:1883</Code> (TCP) or <Code>mqtts://host:8883</Code> (TLS)
        </li>
        <li>
          <Code>ws://host:8083/mqtt</Code> or <Code>wss://host:8084/mqtt</Code> (WebSocket)
        </li>
      </ul>
    </section>

    <section>
      <h4 className="font-semibold mb-2 text-text">Keep passwords out of the file</h4>
      <p className="text-sm text-comment">
        Use a variable like <Code>{'{{MQTT_PASSWORD}}'}</Code> from your environment. It's filled in when the request
        runs.
      </p>
      <pre className="bg-accent/10 p-2 rounded text-xs overflow-x-auto text-text mt-2">
        {'mqtt://app:{{MQTT_PASSWORD}}@localhost:1883'}
      </pre>
    </section>

    <section>
      <h4 className="font-semibold mb-2 text-text">Certificates</h4>
      <p className="text-sm text-comment">
        Under Options, set <Code>CA file</Code>, <Code>Client cert</Code> and <Code>Client key</Code> (PEM, or a single
        <Code>.p12/.pfx</Code> for the client cert). Paths are relative to the project folder and support{' '}
        <Code>{'{{variables}}'}</Code>.
      </p>
    </section>
  </div>
);

export const MqttPublishHelp = () => (
  <div className="space-y-4">
    <section>
      <h3 className="font-semibold mb-2 text-text">Publish</h3>
      <p className="text-sm text-comment">
        A message this request publishes when it runs. Topic and payload may use <Code>{'{{variables}}'}</Code>.
      </p>
    </section>
    <section>
      <h4 className="font-semibold mb-2 text-text">Options</h4>
      <ul className="list-disc list-inside space-y-1 text-sm text-comment">
        <li>
          <Code>QoS</Code> 0 (at most once), 1 (at least once), or 2 (exactly once)
        </li>
        <li>
          <Code>Retain</Code> keeps the message on the broker for new subscribers
        </li>
        <li>Add as many publish blocks as you need in one request.</li>
      </ul>
    </section>
  </div>
);

export const MqttSubscribeHelp = () => (
  <div className="space-y-4">
    <section>
      <h3 className="font-semibold mb-2 text-text">Subscribe</h3>
      <p className="text-sm text-comment">
        Topic filters to subscribe to. New messages appear in the live log in the response panel while the request
        stays connected.
      </p>
    </section>
    <section>
      <h4 className="font-semibold mb-2 text-text">Topics</h4>
      <ul className="list-disc list-inside space-y-1 text-sm text-comment">
        <li>One filter per line, e.g. <Code>sensors/#</Code> or <Code>devices/+/status</Code></li>
        <li>Add <Code>:1</Code> or <Code>:2</Code> after a topic to set its QoS</li>
        <li>Use the live log's publish box to send more messages while connected</li>
      </ul>
    </section>
  </div>
);
