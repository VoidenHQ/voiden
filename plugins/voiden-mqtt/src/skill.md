# MQTT

Adds three blocks for testing MQTT brokers from a `.void` file. A section with these blocks is a request like any other: Run or Cmd/Ctrl+Enter connects, subscribes, publishes, and opens the live message log in the response panel.

- `mqtt-connection` (inserted with `/mqtt`, together with an empty `mqtt-subscribe` and `mqtt-publish` block): the broker URL and connection options.
  - `url`: `mqtt://host:1883` (TCP), `mqtts://host:8883` (TLS), `ws://host:8083/mqtt` or `wss://host:8084/mqtt` (WebSocket). `{{variables}}` work here.
  - `username`, `password`, `clientId`, `keepalive` (seconds, default 60), `clean` (default `true`), `protocolVersion` (`4` = MQTT 3.1.1, default; `5` = MQTT 5), `rejectUnauthorized` (default `true`).
  - TLS: `ca`, `cert`, `key`, `passphrase` — project-relative file paths, with `{{variables}}` allowed. Use `cert: ./certs/client.p12` for a PFX/P12 client certificate (no `key`).
  - One `mqtt-connection` per request.
- `mqtt-publish` (inserted with `/mqtt-publish`; several allowed): `topic`, `payload`, `qos` (`0`, `1`, `2`), `retain` (`true`/`false`). `topic` and `payload` may use `{{variables}}`.
- `mqtt-subscribe` (inserted with `/mqtt-subscribe`): `topics`, one filter per line with an optional `:qos` suffix, e.g.
  ```
  sensors/#
  devices/+/status:1
  ```
  Default QoS is 0.

In the file they are saved as YAML blocks:

```void
---
type: mqtt-connection
attrs:
  url: mqtt://app:{{MQTT_PASSWORD}}@localhost:1883
  clientId: voiden-test
---
```

```void
---
type: mqtt-subscribe
attrs:
  topics: |
    sensors/#:1
    alerts:2
---
```

```void
---
type: mqtt-publish
attrs:
  topic: sensors/room-1/temperature
  payload: '{"c":21.5}'
  qos: 1
  retain: true
---
```

Never put a broker password in a `.void` file. Use a `{{VARIABLE}}` from the environment (or a secrets provider such as `{{vault.…}}`); it is resolved in the main process when the request runs, and the password is masked in error messages and history.

After a run the response panel shows the live log: each received (`in`) and sent (`out`) message with topic, QoS, retain flag, time and payload. The log stays connected until you press Disconnect, run the request again (which replaces the old connection), or unload the plugin. While connected you can publish more messages from the log's compose row (`topic` or `topic:qos`).

## Limitations

- Not run by `voiden-runner` / the CLI: only the desktop app registers the `mqtt` executor.
- One connection per request; re-running the same URL and client id replaces the previous connection.
- The log keeps the last 500 messages per session.
- Message payloads are shown as UTF-8 text; binary payloads are decoded best-effort.
