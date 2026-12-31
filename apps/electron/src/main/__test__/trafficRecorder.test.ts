import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { TrafficRecorder, hostMatchesFilter, parseHostList } from "../trafficRecorder/server";
import { loadOrCreateCA, createLeafCert } from "../trafficRecorder/certs";
import type { RecordedExchange } from "../../shared/trafficRecorder";

const servers: Array<http.Server | https.Server> = [];
const tempDirs: string[] = [];
const recorders: TrafficRecorder[] = [];

async function listen<T extends http.Server | https.Server>(server: T): Promise<{ server: T; port: number }> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { server, port: (server.address() as net.AddressInfo).port };
}

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "voiden-traffic-test-"));
  tempDirs.push(dir);
  return dir;
}

function makeRecorder(dir: string): { recorder: TrafficRecorder; exchanges: RecordedExchange[] } {
  const exchanges: RecordedExchange[] = [];
  const recorder = new TrafficRecorder({ onExchange: (e) => exchanges.push(e) }, dir);
  recorders.push(recorder);
  return { recorder, exchanges };
}

/** Send a plain HTTP request through the recorder as if it were the proxy. */
async function proxyRequest(proxyPort: number, url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: proxyPort, method: options.method ?? "GET", path: url, headers: options.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

/** Open a CONNECT tunnel through the recorder and issue one HTTPS request inside it. */
async function connectHttps(
  proxyPort: number,
  targetHost: string,
  targetPort: number,
  ca: string,
  request: { method?: string; path: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; body: string }> {
  const tls = await import("node:tls");
  return new Promise((resolve, reject) => {
    const sock = net.connect(proxyPort, "127.0.0.1", () => {
      sock.write(`CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n\r\n`);
    });
    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const idx = head.indexOf("\r\n\r\n");
      if (idx === -1) return;
      sock.off("data", onData);
      const responseHead = head.subarray(0, idx).toString();
      if (!responseHead.includes("200")) {
        sock.destroy();
        reject(new Error(`CONNECT failed: ${responseHead.split("\r\n")[0]}`));
        return;
      }
      const rest = head.subarray(idx + 4);
      if (rest.length) sock.unshift(rest);
      const tlsSock = tls.connect({ socket: sock, servername: targetHost, ca }, () => {
        const body = request.body ?? "";
        const headers = {
          Host: `${targetHost}:${targetPort}`,
          Connection: "close",
          ...(request.headers ?? {}),
          ...(body ? { "Content-Length": String(Buffer.byteLength(body)) } : {}),
        };
        const lines = [`${request.method ?? "GET"} ${request.path} HTTP/1.1`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), "", ""];
        tlsSock.write(lines.join("\r\n") + body);
      });
      const chunks: Buffer[] = [];
      let raw = "";
      tlsSock.on("data", (d: Buffer) => {
        chunks.push(d);
        raw = Buffer.concat(chunks).toString("utf8");
      });
      tlsSock.on("close", () => {
        const [head2, ...rest2] = raw.split("\r\n\r\n");
        const statusMatch = head2.match(/^HTTP\/\d\.\d (\d+)/);
        let body = rest2.join("\r\n\r\n");
        if (/transfer-encoding:\s*chunked/i.test(head2)) {
          // Decode chunked framing so assertions can read the payload.
          const decoded: string[] = [];
          let rest = body;
          while (rest.length) {
            const lineEnd = rest.indexOf("\r\n");
            if (lineEnd === -1) break;
            const size = parseInt(rest.slice(0, lineEnd), 16);
            if (!size) break;
            decoded.push(rest.slice(lineEnd + 2, lineEnd + 2 + size));
            rest = rest.slice(lineEnd + 2 + size + 2);
          }
          body = decoded.join("");
        }
        resolve({ status: statusMatch ? Number(statusMatch[1]) : 0, body });
      });
      tlsSock.on("error", reject);
    };
    sock.on("data", onData);
    sock.on("error", reject);
  });
}

async function waitFor(predicate: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timed out waiting for the recorder");
}

afterEach(async () => {
  for (const recorder of recorders.splice(0)) await recorder.stop();
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections?.(); s.close(() => r()); })));
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe("host filter", () => {
  it("matches exact hosts, wildcard suffixes and empty filters", () => {
    expect(hostMatchesFilter("api.example.com", [])).toBe(true);
    expect(hostMatchesFilter("api.example.com", ["api.example.com"])).toBe(true);
    expect(hostMatchesFilter("api.example.com", ["*.example.com"])).toBe(true);
    expect(hostMatchesFilter("example.com", ["*.example.com"])).toBe(true);
    expect(hostMatchesFilter("other.com", ["*.example.com", "api.example.com"])).toBe(false);
  });

  it("parses host lists with schemes, ports and commas", () => {
    expect(parseHostList("https://api.example.com:443/v1, *.foo.com\nbar.com")).toEqual(["api.example.com", "*.foo.com", "bar.com"]);
  });
});

describe("TrafficRecorder over HTTP", () => {
  it("records method, headers, body and response, and passes the traffic through", async () => {
    const dir = await tempDir();
    const target = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ received: Buffer.concat(chunks).toString("utf8") || null, url: req.url, auth: req.headers.authorization ?? null }));
      });
    });
    const { port: targetPort } = await listen(target);
    const { recorder, exchanges } = makeRecorder(dir);
    const status = await recorder.start({ port: 0, filter: [] });
    expect(status.running).toBe(true);
    const proxyPort = status.port;

    const res = await proxyRequest(proxyPort, `http://127.0.0.1:${targetPort}/users?page=2`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer secret-token" },
      body: '{"name":"Ada"}',
    });
    expect(res.status).toBe(201);
    expect(JSON.parse(res.body)).toEqual({ received: '{"name":"Ada"}', url: "/users?page=2", auth: "Bearer secret-token" });

    await waitFor(() => exchanges.length === 1);
    const entry = exchanges[0];
    expect(entry.method).toBe("POST");
    expect(entry.url).toBe(`http://127.0.0.1:${targetPort}/users?page=2`);
    expect(entry.status).toBe(201);
    expect(entry.requestHeaders.authorization).toBe("Bearer secret-token");
    expect(entry.requestHeaders.host).toBeUndefined();
    expect(entry.requestBody).toBe('{"name":"Ada"}');
    expect(JSON.parse(entry.responseBody)).toMatchObject({ received: '{"name":"Ada"}', url: "/users?page=2" });
    expect(entry.encrypted).toBe(false);
  });

  it("passes unmatched hosts through without recording them", async () => {
    const dir = await tempDir();
    const target = http.createServer((_req, res) => res.end("ok"));
    const { port: targetPort } = await listen(target);
    const { recorder, exchanges } = makeRecorder(dir);
    const status = await recorder.start({ port: 0, filter: ["recorded.example.com"] });
    expect(status.running).toBe(true);
    const res = await proxyRequest(status.port, `http://127.0.0.1:${targetPort}/ignored`);
    expect(res.status).toBe(200);
    expect(res.body).toBe("ok");
    // Give any (erroneous) event a chance to fire.
    await new Promise((r) => setTimeout(r, 50));
    expect(exchanges).toHaveLength(0);
  });

  it("records a failed upstream as a 502 entry with an error and still answers the client", async () => {
    const dir = await tempDir();
    const { recorder, exchanges } = makeRecorder(dir);
    const status = await recorder.start({ port: 0, filter: [] });
    const res = await proxyRequest(status.port, "http://127.0.0.1:1/nothing-listens-here");
    expect(res.status).toBe(502);
    await waitFor(() => exchanges.length === 1);
    expect(exchanges[0].status).toBe(502);
    expect(exchanges[0].error).toBeTruthy();
  });

  it("keeps bodies truncated at the configured cap", async () => {
    const dir = await tempDir();
    const large = "x".repeat(100 * 1024);
    const target = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => res.end(large));
    });
    const { port: targetPort } = await listen(target);
    const { recorder, exchanges } = makeRecorder(dir);
    const status = await recorder.start({ port: 0, filter: [] });
    const res = await proxyRequest(status.port, `http://127.0.0.1:${targetPort}/big`);
    expect(res.body).toHaveLength(large.length);
    await waitFor(() => exchanges.length === 1);
    expect(exchanges[0].responseBody.length).toBeLessThanOrEqual(64 * 1024);
    expect(exchanges[0].responseBodyTruncated).toBe(true);
  });

  it("refuses to start on a port that is already taken", async () => {
    const dir = await tempDir();
    const blocker = http.createServer();
    const { port } = await listen(blocker);
    const { recorder } = makeRecorder(dir);
    const status = await recorder.start({ port, filter: [] });
    expect(status.running).toBe(false);
    expect(status.error).toMatch(/already used/);
  });
});

describe("TrafficRecorder over HTTPS", () => {
  it("marks CONNECT traffic as encrypted when decryption is off", async () => {
    const dir = await tempDir();
    const https = await import("node:https");
    const tls = await import("node:tls");
    // A throwaway self-signed server; the client doesn't verify it here.
    const selfsigned = (await import("selfsigned")).default ?? (await import("selfsigned"));
    const generated = await selfsigned.generate([{ name: "commonName", value: "localhost" }], { keyType: "ec", curve: "P-256", algorithm: "sha256" });
    const target = https.createServer({ key: generated.private, cert: generated.cert }, (_req, res) => res.end("hello"));
    const { port: targetPort } = await listen(target);
    const { recorder, exchanges } = makeRecorder(dir);
    const status = await recorder.start({ port: 0, filter: [] });
    expect(status.interceptHttps).toBe(false);

    // Use a plain CONNECT + TLS client that ignores cert verification.
    await new Promise<void>((resolve, reject) => {
      const sock = net.connect(status.port, "127.0.0.1", () => {
        sock.write(`CONNECT localhost:${targetPort} HTTP/1.1\r\nHost: localhost:${targetPort}\r\n\r\n`);
      });
      let head = Buffer.alloc(0);
      const onData = (chunk: Buffer) => {
        head = Buffer.concat([head, chunk]);
        const idx = head.indexOf("\r\n\r\n");
        if (idx === -1) return;
        sock.off("data", onData);
        const rest = head.subarray(idx + 4);
        if (rest.length) sock.unshift(rest);
        const tlsSock = tls.connect({ socket: sock, servername: "localhost", rejectUnauthorized: false }, () => {
          tlsSock.write(`GET /inner HTTP/1.1\r\nHost: localhost:${targetPort}\r\nConnection: close\r\n\r\n`);
        });
        tlsSock.on("data", () => {});
        tlsSock.on("close", () => resolve());
        tlsSock.on("error", reject);
      };
      sock.on("data", onData);
      sock.on("error", reject);
    });

    await waitFor(() => exchanges.length === 1);
    expect(exchanges[0].encrypted).toBe(true);
    expect(exchanges[0].method).toBe("CONNECT");
  });

  it("decrypts and records HTTPS traffic when the CA is trusted", async () => {
    const dir = await tempDir();
    const https = await import("node:https");
    const ca = await loadOrCreateCA(dir);
    const leaf = await createLeafCert(ca, "localhost");
    const target = https.createServer({ key: leaf.key, cert: leaf.cert }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ path: req.url, body: Buffer.concat(chunks).toString() }));
      });
    });
    const { port: targetPort } = await listen(target);

    const { recorder, exchanges } = makeRecorder(dir);
    const status = await recorder.start({ port: 0, filter: [], interceptHttps: true, upstreamRejectUnauthorized: false });
    expect(status.running).toBe(true);
    expect(status.caCert).toBe(ca.cert);

    const res = await connectHttps(status.port, "localhost", targetPort, ca.cert, {
      method: "POST",
      path: "/secret",
      headers: { Authorization: "Bearer abc", "Content-Type": "application/json" },
      body: '{"a":1}',
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ path: "/secret", body: '{"a":1}' });

    await waitFor(() => exchanges.length === 1);
    const entry = exchanges[0];
    expect(entry.protocol).toBe("https");
    expect(entry.encrypted).toBe(false);
    expect(entry.method).toBe("POST");
    expect(entry.url).toBe(`https://localhost:${targetPort}/secret`);
    expect(entry.requestHeaders.authorization).toBe("Bearer abc");
    expect(entry.requestBody).toBe('{"a":1}');
    expect(entry.status).toBe(200);
    expect(entry.responseBody).toContain('"path":"/secret"');
  });

  it("does not intercept HTTPS hosts outside the filter", async () => {
    const dir = await tempDir();
    const https = await import("node:https");
    const tls = await import("node:tls");
    const selfsigned = (await import("selfsigned")).default ?? (await import("selfsigned"));
    const generated = await selfsigned.generate([{ name: "commonName", value: "localhost" }], { keyType: "ec", curve: "P-256", algorithm: "sha256" });
    const target = https.createServer({ key: generated.private, cert: generated.cert }, (_req, res) => res.end("ok"));
    const { port: targetPort } = await listen(target);
    const { recorder, exchanges } = makeRecorder(dir);
    const status = await recorder.start({ port: 0, filter: ["only.example.com"], interceptHttps: true });

    // The tunnel is blind, so the client sees the real server's certificate (not our CA).
    await new Promise<void>((resolve, reject) => {
      const sock = net.connect(status.port, "127.0.0.1", () => {
        sock.write(`CONNECT localhost:${targetPort} HTTP/1.1\r\nHost: localhost:${targetPort}\r\n\r\n`);
      });
      let head = Buffer.alloc(0);
      const onData = (chunk: Buffer) => {
        head = Buffer.concat([head, chunk]);
        const idx = head.indexOf("\r\n\r\n");
        if (idx === -1) return;
        sock.off("data", onData);
        const rest = head.subarray(idx + 4);
        if (rest.length) sock.unshift(rest);
        const tlsSock = tls.connect({ socket: sock, servername: "localhost", rejectUnauthorized: false }, () => {
          tlsSock.write(`GET /x HTTP/1.1\r\nHost: localhost:${targetPort}\r\nConnection: close\r\n\r\n`);
        });
        tlsSock.on("data", () => {});
        tlsSock.on("close", () => resolve());
        tlsSock.on("error", reject);
      };
      sock.on("data", onData);
      sock.on("error", reject);
    });
    await new Promise((r) => setTimeout(r, 50));
    // Nothing is recorded at all because the host is outside the filter.
    expect(exchanges).toHaveLength(0);
  });
});
