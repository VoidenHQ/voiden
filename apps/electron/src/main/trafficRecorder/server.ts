/**
 * Local recording proxy.
 *
 * Plain HTTP is forwarded and recorded directly. HTTPS is tunnelled blindly by
 * default; when `interceptHttps` is on, the CONNECT target gets a leaf
 * certificate minted by the local CA (see certs.ts) so the inner HTTP traffic
 * can be read and recorded, then forwarded upstream over HTTPS.
 *
 * Plain Node (no Electron) so it can be tested on real sockets outside the app.
 */

import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import tls from "node:tls";
import { randomUUID } from "node:crypto";
import {
  TRAFFIC_DEFAULT_PORT,
  TRAFFIC_MAX_BODY_BYTES,
  type RecordedExchange,
  type TrafficRecorderStartOptions,
  type TrafficRecorderStatus,
} from "../../shared/trafficRecorder";
import { createLeafCert, isCertifiableHost, loadOrCreateCA, type LeafCert, type LocalCA } from "./certs";

const MAX_EXCHANGES = 500;
const UPSTREAM_TIMEOUT_MS = 30_000;
const HOP_HEADERS = new Set(["proxy-connection", "proxy-authenticate", "proxy-authorization", "connection", "keep-alive", "transfer-encoding", "upgrade", "te"]);

/** Same pattern semantics as the request proxy settings: exact host or `*.suffix`. */
export function hostMatchesFilter(host: string, filter: string[]): boolean {
  if (!filter.length) return true;
  // Compare IPv6 literals without their URL brackets.
  const h = host.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  return filter.some((raw) => {
    const pattern = raw.trim().toLowerCase();
    if (!pattern) return false;
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(1);
      return h.endsWith(suffix) || h === suffix.slice(1);
    }
    return h === pattern;
  });
}

export function parseHostList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, ""))
    .filter(Boolean);
}

function parseAuthority(authority: string): { host: string; port: number } | null {
  const value = authority.trim();
  if (!value) return null;
  // IPv6 literal: [::1]:443
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end === -1) return null;
    const host = value.slice(1, end);
    const rest = value.slice(end + 1);
    const port = rest.startsWith(":") ? Number(rest.slice(1)) : 443;
    if (!Number.isInteger(port) || port <= 0) return null;
    return { host, port };
  }
  const idx = value.lastIndexOf(":");
  if (idx === -1) return { host: value, port: 443 };
  const host = value.slice(0, idx);
  const port = Number(value.slice(idx + 1));
  if (!host || !Number.isInteger(port) || port <= 0) return null;
  return { host, port };
}

function filterHeaders(headers: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (HOP_HEADERS.has(key.toLowerCase())) continue;
    out[key] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

function collectBody(chunks: Buffer[], truncated: boolean, total: number): { body: string; truncated: boolean } {
  return { body: Buffer.concat(chunks).toString("utf8"), truncated: truncated || total > TRAFFIC_MAX_BODY_BYTES };
}

function capture(req: IncomingMessage): {
  chunks: Buffer[];
  state: { size: number; truncated: boolean };
} {
  const state = { size: 0, truncated: false };
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => {
    if (state.size >= TRAFFIC_MAX_BODY_BYTES) {
      state.truncated = true;
      return;
    }
    const room = TRAFFIC_MAX_BODY_BYTES - state.size;
    chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
    state.size += Math.min(chunk.length, room);
    if (chunk.length > room) state.truncated = true;
  });
  return { chunks, state };
}

export interface TrafficRecorderEvents {
  onExchange?: (entry: RecordedExchange) => void;
  onStatus?: (status: TrafficRecorderStatus) => void;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorCode(err: unknown): string | undefined {
  return typeof err === "object" && err && "code" in err ? String((err as { code?: unknown }).code) : undefined;
}

const TRAFFIC_TARGET = Symbol("voidenTrafficTarget");

export class TrafficRecorder {
  private server: Server | null = null;
  private innerHttp: Server | null = null;
  private ca: LocalCA | null = null;
  private caDir: string;
  private options: Required<Pick<TrafficRecorderStartOptions, "port" | "filter" | "interceptHttps" | "upstreamRejectUnauthorized">> = {
    port: TRAFFIC_DEFAULT_PORT,
    filter: [],
    interceptHttps: false,
    upstreamRejectUnauthorized: true,
  };
  private exchanges: RecordedExchange[] = [];
  private leafCerts = new Map<string, LeafCert>();
  private sockets = new Set<net.Socket>();
  private lastError: string | null = null;
  private reportedCa: string | null = null;

  constructor(private readonly events: TrafficRecorderEvents = {}, caDir: string) {
    this.caDir = caDir;
  }

  get running(): boolean {
    return this.server !== null;
  }

  getStatus(): TrafficRecorderStatus {
    const addr = this.server?.address() as AddressInfo | null | undefined;
    return {
      running: this.server !== null,
      host: "127.0.0.1",
      port: addr?.port ?? this.options.port,
      url: this.server ? `http://127.0.0.1:${addr?.port ?? this.options.port}` : null,
      filter: [...this.options.filter],
      interceptHttps: this.options.interceptHttps,
      caCert: this.ca?.cert ?? this.reportedCa,
      error: this.lastError,
      count: this.exchanges.length,
    };
  }

  getExchanges(): RecordedExchange[] {
    return [...this.exchanges];
  }

  clear(): void {
    this.exchanges = [];
  }

  remove(id: string): void {
    this.exchanges = this.exchanges.filter((entry) => entry.id !== id);
  }

  async getCA(): Promise<string | null> {
    const ca = await this.ensureCA();
    return ca.cert;
  }

  private async ensureCA(): Promise<LocalCA> {
    if (!this.ca) this.ca = await loadOrCreateCA(this.caDir);
    return this.ca;
  }

  private emitStatus(): void {
    this.events.onStatus?.(this.getStatus());
  }

  private addExchange(entry: RecordedExchange): void {
    this.exchanges.push(entry);
    if (this.exchanges.length > MAX_EXCHANGES) this.exchanges.splice(0, this.exchanges.length - MAX_EXCHANGES);
    this.events.onExchange?.(entry);
  }

  private track(socket: net.Socket): void {
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
    socket.on("error", () => { /* closed by peer — nothing to do */ });
  }

  async start(options: TrafficRecorderStartOptions = {}): Promise<TrafficRecorderStatus> {
    if (this.server) await this.stop();
    this.options = {
      port: options.port ?? TRAFFIC_DEFAULT_PORT,
      filter: (options.filter ?? []).map((f) => f.trim().toLowerCase()).filter(Boolean),
      interceptHttps: options.interceptHttps === true,
      upstreamRejectUnauthorized: options.upstreamRejectUnauthorized !== false,
    };
    this.lastError = null;

    // Create the CA eagerly so the panel can offer it for trust before recording HTTPS.
    try {
      const ca = await this.ensureCA();
      this.reportedCa = ca.cert;
    } catch (err) {
      this.lastError = `Could not create the local CA: ${errorMessage(err)}`;
      this.emitStatus();
      return this.getStatus();
    }

    const innerHttp = http.createServer((req, res) => {
      const target = (req.socket as unknown as Record<symbol, unknown>)[TRAFFIC_TARGET] as { host: string; port: number } | undefined;
      if (!target) {
        res.writeHead(502, { "Content-Type": "plain/text" });
        res.end("Unknown upstream");
        return;
      }
      const path = req.url || "/";
      const url = `https://${target.host.includes(":") ? `[${target.host}]` : target.host}:${target.port}${path}`;
      void this.forward(req, res, url, "https", target.host, target.port);
    });
    innerHttp.on("upgrade", (req, socket) => socket.destroy());
    this.innerHttp = innerHttp;

    const server = http.createServer((req, res) => {
      void this.handlePlainRequest(req, res);
    });
    server.on("connect", (req, clientSocket, head) => {
      void this.handleConnect(req, clientSocket as net.Socket, head);
    });
    server.on("upgrade", (req, clientSocket) => {
      clientSocket.destroy();
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
          server.off("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(this.options.port, "127.0.0.1");
      });
    } catch (err) {
      this.server = null;
      this.innerHttp = null;
      this.lastError =
        errorCode(err) === "EADDRINUSE"
          ? `Port ${this.options.port} is already used by another program.`
          : `Could not start the recorder: ${errorMessage(err)}`;
      this.emitStatus();
      return this.getStatus();
    }

    server.on("error", (err) => {
      this.lastError = `Recorder error: ${err.message}`;
      this.emitStatus();
    });
    this.server = server;
    this.emitStatus();
    return this.getStatus();
  }

  async stop(): Promise<TrafficRecorderStatus> {
    const server = this.server;
    this.server = null;
    this.innerHttp = null;
    for (const socket of this.sockets) {
      try { socket.destroy(); } catch { /* already gone */ }
    }
    this.sockets.clear();
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
    this.lastError = null;
    this.emitStatus();
    return this.getStatus();
  }

  private async handlePlainRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let target: URL;
    try {
      target = new URL(req.url || "/");
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("The recorder expects an HTTP proxy request (absolute URL).");
      return;
    }
    const host = target.hostname;
    const port = Number(target.port) || 80;
    const absoluteUrl = target.toString();
    if (!hostMatchesFilter(host, this.options.filter)) {
      // Pass through unrecorded.
      await this.forward(req, res, absoluteUrl, "http", host, port, false);
      return;
    }
    await this.forward(req, res, absoluteUrl, "http", host, port, true);
  }

  private async handleConnect(req: IncomingMessage, clientSocket: net.Socket, head: Buffer): Promise<void> {
    this.track(clientSocket);
    const authority = parseAuthority(req.url || "");
    if (!authority) {
      clientSocket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const shouldRecord = hostMatchesFilter(authority.host, this.options.filter);
    const hostForUrl = authority.host.includes(":") ? `[${authority.host}]` : authority.host;
    const url = `https://${hostForUrl}:${authority.port}`;

    if (!shouldRecord || !this.options.interceptHttps || !isCertifiableHost(authority.host)) {
      // Blind tunnel: other hosts pass through, matched HTTPS hosts get an
      // "encrypted" marker so the panel can explain why no details are shown.
      await this.tunnel(clientSocket, authority.host, authority.port, head, (info) => {
        if (!shouldRecord) return;
        this.addExchange({
          id: randomUUID(),
          time: Date.now(),
          protocol: "https",
          method: "CONNECT",
          url,
          host: authority.host,
          requestHeaders: {},
          requestBody: "",
          requestBodyTruncated: false,
          status: info?.status ?? null,
          responseHeaders: {},
          responseBody: "",
          responseBodyTruncated: false,
          durationMs: info?.durationMs ?? 0,
          encrypted: true,
          error: info?.error,
        });
      });
      return;
    }

    // Decrypting MITM: mint/reuse a leaf for the target host, then terminate TLS.
    let leaf: LeafCert;
    try {
      leaf = await this.leafFor(authority.host);
    } catch {
      clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      return;
    }
    if (clientSocket.destroyed) return;
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head && head.length) clientSocket.unshift(head);

    let tlsSocket: tls.TLSSocket;
    try {
      tlsSocket = new tls.TLSSocket(clientSocket, { isServer: true, key: leaf.key, cert: leaf.cert });
    } catch {
      clientSocket.destroy();
      return;
    }
    this.track(tlsSocket);
    (tlsSocket as unknown as Record<symbol, unknown>)[TRAFFIC_TARGET] = authority;
    tlsSocket.on("secure", () => {
      const inner = this.innerHttp;
      if (inner && !tlsSocket.destroyed) inner.emit("connection", tlsSocket);
    });
    tlsSocket.on("error", () => {
      try { tlsSocket.destroy(); } catch { /* already closed */ }
    });
  }

  private async leafFor(host: string): Promise<LeafCert> {
    const cached = this.leafCerts.get(host);
    if (cached) return cached;
    const ca = await this.ensureCA();
    const leaf = await createLeafCert(ca, host);
    this.leafCerts.set(host, leaf);
    return leaf;
  }

  private tunnel(
    clientSocket: net.Socket,
    host: string,
    port: number,
    head: Buffer,
    done: (info?: { status: number | null; durationMs: number; error?: string }) => void,
  ): Promise<void> {
    const started = Date.now();
    return new Promise((resolve) => {
      const upstream = net.connect(port, host);
      let finished = false;
      const finish = (info?: { status: number | null; durationMs: number; error?: string }) => {
        if (finished) return;
        finished = true;
        done(info);
        resolve();
      };
      upstream.once("connect", () => {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head && head.length) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
        // Record the tunnel as soon as it opens: it stays open, so waiting for
        // close would hide long-lived connections from the panel.
        finish({ status: null, durationMs: Date.now() - started });
      });
      upstream.once("error", (err) => {
        const message = (err as NodeJS.ErrnoException).code === "ECONNREFUSED" ? "Connection refused" : err.message;
        if (!clientSocket.destroyed) {
          try { clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); } catch { /* closed */ }
        }
        clientSocket.destroy();
        finish({ status: 502, durationMs: Date.now() - started, error: message });
      });
      upstream.once("close", () => {
        clientSocket.destroy();
      });
      clientSocket.once("close", () => {
        upstream.destroy();
      });
    });
  }

  private async forward(
    req: IncomingMessage,
    res: ServerResponse,
    url: string,
    scheme: "http" | "https",
    host: string,
    port: number,
    record: boolean = true,
  ): Promise<void> {
    const started = Date.now();
    const method = (req.method || "GET").toUpperCase();
    const requestHeaders = filterHeaders(req.headers);
    // Drop the proxy-only Host override so the upstream gets its own authority.
    delete requestHeaders.host;
    const reqCapture = capture(req);
    // `new URL()` keeps IPv6 literals bracketed; sockets want them bare.
    const connectHost = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    const isIp = /^(\d{1,3}\.){3}\d{1,3}$/.test(connectHost) || connectHost.includes(":");

    const options: https.RequestOptions = {
      method,
      headers: { ...requestHeaders, host: port === (scheme === "https" ? 443 : 80) ? connectHost : `${connectHost}:${port}` },
      timeout: UPSTREAM_TIMEOUT_MS,
      rejectUnauthorized: scheme === "https" ? this.options.upstreamRejectUnauthorized : undefined,
      servername: scheme === "https" && !isIp ? connectHost : undefined,
    };
    const parsed = new URL(url);
    options.hostname = connectHost;
    options.port = port;
    options.path = parsed.pathname + parsed.search;

    const transport = scheme === "https" ? https : http;
    const upstreamReq = transport.request(options, (upstreamRes) => {
      const status = upstreamRes.statusCode ?? 0;
      const responseHeaders = filterHeaders(upstreamRes.headers);
      // Copy status and headers, keeping content-length/type as the upstream sent them.
      const outHeaders: http.OutgoingHttpHeaders = { ...responseHeaders };
      const rawLength = upstreamRes.headers["content-length"];
      if (rawLength !== undefined) outHeaders["content-length"] = rawLength;
      try {
        res.writeHead(status, outHeaders);
      } catch {
        res.writeHead(status, { "Content-Type": "text/plain" });
      }
      upstreamRes.pipe(res);
      upstreamRes.on("error", () => res.destroy());
      const resCapture = capture(upstreamRes);
      if (record) {
        upstreamRes.on("end", () => {
          const requestBody = collectBody(reqCapture.chunks, reqCapture.state.truncated, reqCapture.state.size);
          const responseBody = collectBody(resCapture.chunks, resCapture.state.truncated, resCapture.state.size);
          this.addExchange({
            id: randomUUID(),
            time: started,
            protocol: scheme,
            method,
            url,
            host,
            requestHeaders,
            requestBody: requestBody.body,
            requestBodyTruncated: requestBody.truncated,
            status,
            responseHeaders,
            responseBody: responseBody.body,
            responseBodyTruncated: responseBody.truncated,
            durationMs: Date.now() - started,
            encrypted: false,
          });
        });
      }
    });

    upstreamReq.on("timeout", () => {
      upstreamReq.destroy(new Error("Upstream timed out"));
    });
    upstreamReq.on("error", (err) => {
      const message = (err as NodeJS.ErrnoException).code === "ECONNREFUSED" ? "Connection refused" : err.message;
      if (record) {
        const requestBody = collectBody(reqCapture.chunks, reqCapture.state.truncated, reqCapture.state.size);
        this.addExchange({
          id: randomUUID(),
          time: started,
          protocol: scheme,
          method,
          url,
          host,
          requestHeaders,
          requestBody: requestBody.body,
          requestBodyTruncated: requestBody.truncated,
          status: 502,
          responseHeaders: {},
          responseBody: "",
          responseBodyTruncated: false,
          durationMs: Date.now() - started,
          encrypted: false,
          error: message,
        });
      }
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: message }));
      } else {
        res.destroy();
      }
    });

    req.pipe(upstreamReq);
  }
}
