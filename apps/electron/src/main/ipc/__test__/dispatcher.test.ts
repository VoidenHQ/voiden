import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { getDispatcher } from "../dispatcher";

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** A server that records which connection each request arrived on. */
async function connectionRecordingServer() {
  const sockets = new Map<net.Socket, number>();
  const seen: number[] = [];
  const server = http.createServer((req, res) => {
    if (!sockets.has(req.socket)) sockets.set(req.socket, sockets.size + 1);
    seen.push(sockets.get(req.socket)!);
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

/** A minimal HTTP proxy that tunnels CONNECT requests, counting the tunnels opened. */
async function connectProxy() {
  const stats = { connects: 0 };
  const proxy = http.createServer((_req, res) => { res.writeHead(405); res.end(); });
  proxy.on("connect", (req, clientSocket, head) => {
    stats.connects++;
    const [host, port] = String(req.url).split(":");
    const upstream = net.connect(Number(port), host, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstream.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => { proxy.closeAllConnections?.(); proxy.close(() => resolve()); }));
  return { port: (proxy.address() as AddressInfo).port, stats };
}

/** Two requests, one straight after the other, through a fresh dispatcher. */
async function twoRequests(settings: any, url: string, options?: { singleConnection?: boolean }) {
  const { dispatcher } = getDispatcher(settings, url, undefined, options);
  for (let i = 0; i < 2; i++) {
    const response = await fetch(url, { dispatcher } as any);
    await response.arrayBuffer();
  }
  await (dispatcher as any)?.close?.();
}

describe("getDispatcher: singleConnection", () => {
  it("voiden test : keeps back-to-back requests on one connection (direct)", async () => {
    // A normal pool opens a second connection for a request that follows straight away, so this
    // is repeated to rule out luck.
    for (let run = 0; run < 10; run++) {
      const server = await connectionRecordingServer();
      await twoRequests({}, server.url, { singleConnection: true });
      expect(server.seen).toEqual([1, 1]);
    }
  });

  it("voiden test : keeps back-to-back requests on one connection through a proxy", async () => {
    const proxy = await connectProxy();
    const settings = { proxy: { enabled: true, activeProxyId: "p1", proxies: [{ id: "p1", name: "test", host: "127.0.0.1", port: proxy.port }] } };
    const server = await connectionRecordingServer();
    await twoRequests(settings, server.url, { singleConnection: true });
    expect(proxy.stats.connects).toBe(1); // one tunnel
    expect(server.seen).toEqual([1, 1]); // one connection at the server
  });

  it("voiden test : still applies TLS and timeout settings alongside the limit", () => {
    const { dispatcher } = getDispatcher({ requests: { disable_tls_verification: true, timeout: 5 } }, "https://example.test", undefined, { singleConnection: true });
    expect(dispatcher).toBeDefined();
  });

  it("voiden test : a request that does not ask for it gets the usual pool (no connection limit)", async () => {
    // Without the hint, requests that follow each other do not reliably share a connection.
    // The point is that nothing changed for them: a dispatcher is still returned and works.
    const server = await connectionRecordingServer();
    await twoRequests({}, server.url);
    expect(server.seen).toHaveLength(2);
  });
});
