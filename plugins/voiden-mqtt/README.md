# MQTT for Voiden

Test MQTT brokers from a `.void` file, the same way you test REST, gRPC or WebSocket requests: connect over TCP, TLS or WebSocket, publish and subscribe with QoS and retain options, and watch messages in a live log.

Resolves [VoidenHQ/voiden#729](https://github.com/VoidenHQ/voiden/issues/729).

## Use it

1. Type `/mqtt` in a `.void` file. You get an **MQTT** connection block, a **SUBSCRIBE** block and a **PUBLISH** block.
2. Put a broker URL in the MQTT block:
   - `mqtt://localhost:1883` (TCP)
   - `mqtts://broker.example.com:8883` (TLS)
   - `ws://localhost:8083/mqtt` or `wss://broker.example.com:8084/mqtt` (WebSocket)
   - credentials can go in the URL (`mqtt://app:{{MQTT_PASSWORD}}@localhost:1883`) or under **Options** (username, password, client id, keepalive, clean session, MQTT 3.1.1 or 5).
3. In **SUBSCRIBE**, list topic filters, one per line, with an optional QoS suffix: `sensors/#`, `devices/+/status:1`.
4. In **PUBLISH**, set the topic, the payload, QoS (0/1/2) and retain. Add as many publish blocks as you need with `/mqtt-publish`.
5. Press ▶ or Cmd/Ctrl+Enter. The response panel opens the live log:
   - every received (`in`) and sent (`out`) message with topic, QoS, retain flag, time and pretty-printed JSON payloads
   - the connection stays open: new messages keep arriving
   - the compose row publishes another message (`topic` or `topic:qos`) while connected
   - **Disconnect** closes the session

### Certificates

Under **Options**, set **CA file**, **Client cert** and **Client key** (PEM, or a single `.p12`/`.pfx` as the client cert), plus an optional passphrase. Paths are relative to the project folder and support `{{variables}}`. TLS verification is on by default; switch it off per request under **TLS verify** for self-signed test brokers.

### Variables and secrets

`{{variables}}` in the URL, credentials, certificate paths, topics and payloads are resolved in Voiden's main process when the request runs (active environment, folder `.env` files, runtime variables and secrets plugins like `{{vault.…}}`). Passwords are masked in errors, the response and history, and never sent to the page.

### Several requests

Separate requests with a request separator, like any other requests. Each request needs its own MQTT connection block; to reuse one, link it instead of retyping it. Run All runs them in order.

## Limits (v0.1)

- Desktop app only: the `mqtt` executor is registered by the plugin's main process; `voiden-runner` / the CLI does not run MQTT requests yet.
- One connection per request. Re-running a request with the same URL and client id replaces its previous connection.
- The live log keeps the last 500 messages per session.
- Payloads are shown as UTF-8 text; binary payloads are decoded best-effort.

## How it works

- `src/plugin.ts`: the blocks; `onBuildRequest` turns a section into `{ protocolType: "mqtt", url, mqtt: { connection, publish, topics } }`, and `onProcessResponse` renders the log in the response panel.
- `src/main-process.ts`: registers the `mqtt` executor (`ctx.request.registerExecutor`), resolves variables, connects with `mqtt.js`, subscribes, publishes and streams received messages to the renderer over IPC. Sessions are closed on unload.
- `src/nodes/`: the connection, publish, subscribe and log node views.
- `src/ui/store.ts`: the renderer session/message store.

## Develop

```bash
npm ci
npm test          # node --test: helpers, executor against a local aedes broker, WS/TLS transports
npm run build     # dist/voiden-mqtt.js + dist/voiden-mqtt-main.cjs
npm run package   # dist/voiden-mqtt.zip
```

Install the zip from Voiden: Extensions → ⋯ → Install from file.
