import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectTransport,
  parseBool,
  parseProtocolVersion,
  parsePublishTopic,
  parseQos,
  parseSubscribeTopics,
  redactSecret,
  redactUrl,
  unresolvedVariables,
  urlPassword,
} from '../src/lib/connection.ts';
import { readMqttRequest } from '../src/lib/docUtils.ts';

describe('detectTransport', () => {
  it('recognises mqtt, tls and websocket schemes', () => {
    assert.equal(detectTransport('mqtt://localhost:1883'), 'tcp');
    assert.equal(detectTransport('tcp://localhost:1883'), 'tcp');
    assert.equal(detectTransport('mqtts://broker.example:8883'), 'tls');
    assert.equal(detectTransport('ssl://broker.example:8883'), 'tls');
    assert.equal(detectTransport('ws://localhost:8083/mqtt'), 'ws');
    assert.equal(detectTransport('wss://broker.example/mqtt'), 'wss');
  });

  it('rejects unknown schemes, empty values and templates', () => {
    assert.equal(detectTransport('http://localhost:1883'), null);
    assert.equal(detectTransport(''), null);
    assert.equal(detectTransport('{{MQTT_URL}}'), null);
  });
});

describe('redactUrl / redactSecret', () => {
  it('masks the password in a URL', () => {
    assert.equal(redactUrl('mqtt://app:s3cret@localhost:1883'), 'mqtt://app:****@localhost:1883');
    assert.equal(redactUrl('mqtt://localhost:1883'), 'mqtt://localhost:1883');
    assert.equal(urlPassword('mqtt://app:s3cret@localhost:1883'), 's3cret');
  });

  it('removes secrets (plain and URL-encoded) from messages', () => {
    assert.equal(
      redactSecret('bad password p@ss;w0rd and p%40ss%3Bw0rd', ['p@ss;w0rd']),
      'bad password **** and ****',
    );
    assert.equal(
      redactSecret('cannot reach mqtt://bob:secret@broker', [null]),
      'cannot reach mqtt://bob:****@broker',
    );
  });
});

describe('parseSubscribeTopics', () => {
  it('parses one filter per line with an optional :qos suffix', () => {
    assert.deepEqual(parseSubscribeTopics('sensors/#\ndevices/+/status:1\n\nalerts:2\n\n// comment'), [
      { topic: 'sensors/#', qos: 0 },
      { topic: 'devices/+/status', qos: 1 },
      { topic: 'alerts', qos: 2 },
    ]);
  });

  it('keeps the first duplicate and ignores blank or malformed qos', () => {
    assert.deepEqual(parseSubscribeTopics('a:1\na:2'), [{ topic: 'a', qos: 1 }]);
    assert.deepEqual(parseSubscribeTopics('a:9'), [{ topic: 'a:9', qos: 0 }]);
  });

  it('parses a publish topic row', () => {
    assert.deepEqual(parsePublishTopic('sensors/a:2'), { topic: 'sensors/a', qos: 2 });
    assert.deepEqual(parsePublishTopic(' sensors/a '), { topic: 'sensors/a', qos: 0 });
    assert.equal(parsePublishTopic('  '), null);
  });
});

describe('unresolvedVariables', () => {
  it('lists names once and tolerates spacing', () => {
    assert.deepEqual(unresolvedVariables('mqtt://{{ USER }}:{{PASS}}@host/{{PASS}}'), ['USER', 'PASS']);
    assert.deepEqual(unresolvedVariables('mqtt://localhost:1883'), []);
  });
});

describe('readMqttRequest', () => {
  it('returns null for a section with no MQTT blocks', () => {
    assert.equal(readMqttRequest({ type: 'doc', content: [{ type: 'paragraph' }] }), null);
  });

  it('extracts the connection, publishes and topics', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'mqtt-connection', attrs: { url: ' mqtt://broker:1883 ', username: 'u', password: 'p', clean: false, protocolVersion: 5 } },
        { type: 'mqtt-subscribe', attrs: { topics: 'sensors/#:1\nalerts' } },
        { type: 'mqtt-publish', attrs: { topic: ' sensors/a ', payload: '{"t":1}', qos: 2, retain: true } },
        { type: 'mqtt-publish', attrs: { topic: '', payload: 'orphan' } },
      ],
    };
    const parts = readMqttRequest(doc);
    assert.ok(parts);
    assert.equal(parts!.connection.url, 'mqtt://broker:1883');
    assert.equal(parts!.connection.clean, false);
    assert.equal(parts!.connection.protocolVersion, 5);
    assert.deepEqual(parts!.topics, [
      { topic: 'sensors/#', qos: 1 },
      { topic: 'alerts', qos: 0 },
    ]);
    assert.deepEqual(parts!.publish, [
      { topic: 'sensors/a', payload: '{"t":1}', qos: 2, retain: true },
    ]);
  });
});
