/** Plain-language reasons for the network error codes users hit most. */
const NETWORK_ERROR_HINTS: Record<string, string> = {
  ECONNREFUSED: "connection refused (is the server running?)",
  ENOTFOUND: "host not found",
  EAI_AGAIN: "DNS lookup failed",
  ETIMEDOUT: "connection timed out",
  ECONNRESET: "connection reset by the server",
  EHOSTUNREACH: "host unreachable",
  ENETUNREACH: "network unreachable",
};

/**
 * The message shown for a request that got no response. Node's fetch() throws
 * a generic "fetch failed" and puts the reason on `error.cause`; for a host
 * that resolves to several addresses (localhost → ::1 and 127.0.0.1) the cause
 * is an AggregateError with an empty message, and the real errors are in
 * `cause.errors`.
 */
export function describeRequestError(error: any): string {
  const base = error?.message || "Request failed";
  const cause = error?.cause;
  if (!cause) return base;
  const inner = Array.isArray(cause.errors) && cause.errors.length > 0 ? cause.errors[0] : cause;
  const code: string | undefined = inner?.code ?? cause.code;
  const hint = code ? NETWORK_ERROR_HINTS[code] : undefined;
  const detail = hint
    ? `${hint} [${code}${inner?.address ? ` ${inner.address}${inner.port ? `:${inner.port}` : ""}` : ""}]`
    : (inner?.message || cause.message || code);
  return detail ? `${base}: ${detail}` : base;
}
