/**
 * Types shared by the traffic recorder (Electron main + preload) and the
 * renderer screen/export code. Pure types + constants so the renderer can
 * import them without pulling in Node-only code.
 */

export const TRAFFIC_DEFAULT_PORT = 8899;
/** Request/response bodies are kept up to this size in memory and in the recording. */
export const TRAFFIC_MAX_BODY_BYTES = 64 * 1024;

export interface RecordedExchange {
  id: string;
  time: number;
  protocol: "http" | "https";
  method: string;
  url: string;
  host: string;
  requestHeaders: Record<string, string>;
  requestBody: string;
  requestBodyTruncated: boolean;
  status: number | null;
  responseHeaders: Record<string, string>;
  responseBody: string;
  responseBodyTruncated: boolean;
  durationMs: number;
  /** HTTPS CONNECT tunnelled without decryption (path/headers not visible). */
  encrypted: boolean;
  error?: string;
}

export interface TrafficRecorderStatus {
  running: boolean;
  host: string;
  port: number;
  url: string | null;
  filter: string[];
  interceptHttps: boolean;
  /** PEM of the local CA minted for HTTPS decryption. Never auto-installed. */
  caCert: string | null;
  error: string | null;
  count: number;
}

export interface TrafficRecorderStartOptions {
  port?: number;
  filter?: string[];
  interceptHttps?: boolean;
  /** Verify the upstream server's certificate while decrypting HTTPS. Default true. */
  upstreamRejectUnauthorized?: boolean;
}
