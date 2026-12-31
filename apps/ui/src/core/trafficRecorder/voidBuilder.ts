/**
 * Turn a recorded HTTP exchange into `.void` file content, with suggested
 * assertions and tokens/cookies moved to private environment variables.
 */

import YAML from "yaml";
import type { RecordedExchange } from "../../../../electron/src/shared/trafficRecorder";

interface JsonNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[] | string;
  text?: string;
  [key: string]: unknown;
}

interface SimplifiedRow {
  attrs?: Record<string, unknown>;
  row: Array<string | null>;
}

export interface BuiltVoidFile {
  markdown: string;
  privateVars: Record<string, string>;
}

export interface SecretReplacement {
  kind: "token" | "key" | "credentials" | "cookie";
  value: string;
  /** Preferred variable name before collision handling. */
  preferred: string;
}

function generateUUID(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function camelCase(value: string, fallback: string): string {
  const parts = value
    .replace(/^x[-_]?/i, "")
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);
  if (!parts.length) return fallback;
  const [first, ...rest] = parts;
  return (
    first.charAt(0).toLowerCase() +
    first.slice(1) +
    rest.map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join("")
  );
}

/** Which header values look like secrets worth moving out of the file. */
function classifyHeader(name: string): { kind: SecretReplacement["kind"]; preferred: string } | null {
  const lower = name.toLowerCase();
  if (lower === "authorization" || lower === "proxy-authorization") {
    return { kind: "token", preferred: "apiToken" };
  }
  if (lower === "cookie") return { kind: "cookie", preferred: "cookies" };
  if (/(token|secret|api[-_]?key|password|credential)/i.test(lower)) {
    const kind: SecretReplacement["kind"] = /key/i.test(lower) ? "key" : /password|credential/i.test(lower) ? "credentials" : "token";
    const preferred =
      kind === "key" ? "apiKey" : kind === "credentials" ? camelCase(lower, "credentials") : camelCase(lower, "apiToken");
    return { kind, preferred };
  }
  return null;
}

function classifyQueryParam(name: string): { kind: SecretReplacement["kind"]; preferred: string } | null {
  if (!/(token|secret|api[-_]?key|password|credential)/i.test(name)) return null;
  const kind: SecretReplacement["kind"] = /key/i.test(name) ? "key" : /password|credential/i.test(name) ? "credentials" : "token";
  return { kind, preferred: camelCase(name, kind === "key" ? "apiKey" : kind === "credentials" ? "credentials" : "apiToken") };
}

function pickVarName(
  existing: Record<string, string>,
  preferred: string,
  value: string,
  host: string,
  assigned: Record<string, { name: string; value: string }>,
): { name: string; isNew: boolean } {
  // Same value already assigned or already in the environment: reuse that name.
  for (const [name, existingValue] of Object.entries(existing)) {
    if (existingValue === value) return { name, isNew: false };
  }
  for (const entry of Object.values(assigned)) {
    if (entry.value === value) return { name: entry.name, isNew: false };
  }
  let name = preferred;
  const taken = (n: string) =>
    (existing[n] !== undefined && existing[n] !== value) || (assigned[n] !== undefined && assigned[n].value !== value);
  if (taken(name)) {
    const prefix = host.split(".").filter((p) => !/^(www|api)$/i.test(p))[0]?.replace(/[^a-z0-9]/gi, "").toLowerCase() || "host";
    name = `${prefix}${preferred.charAt(0).toUpperCase()}${preferred.slice(1)}`;
  }
  let counter = 1;
  const base = name;
  while (taken(name)) name = `${base}${++counter}`;
  return { name, isNew: true };
}

interface Sanitized {
  url: string;
  headers: [string, string][];
  privateVars: Record<string, string>;
}

/** Replace secrets in the URL and headers with `{{variables}}`, planning names against existing env. */
export function extractSecrets(
  exchange: Pick<RecordedExchange, "url" | "host" | "requestHeaders">,
  existing: Record<string, string> = {},
): Sanitized {
  const assigned: Record<string, { name: string; value: string }> = {};
  const privateVars: Record<string, string> = {};

  const register = (secret: SecretReplacement): string => {
    const { name, isNew } = pickVarName(existing, secret.preferred, secret.value, exchange.host, assigned);
    assigned[name] = { name, value: secret.value };
    if (isNew) privateVars[name] = secret.value;
    return name;
  };

  let url = exchange.url;
  try {
    const parsed = new URL(url);
    let changed = false;
    const params = [...parsed.searchParams.entries()].map(([key, value]) => {
      const cls = classifyQueryParam(key);
      if (!cls || !value) return [key, value] as [string, string];
      const name = register({ kind: cls.kind, value, preferred: cls.preferred });
      changed = true;
      return [key, `{{${name}}}`] as [string, string];
    });
    if (changed) {
      parsed.search = "";
      for (const [key, value] of params) parsed.searchParams.append(key, value);
      url = parsed.toString();
    }
  } catch {
    /* keep the raw URL if it is not a valid URL */
  }

  const headers: [string, string][] = [];
  for (const [key, value] of Object.entries(exchange.requestHeaders)) {
    const lower = key.toLowerCase();
    // Skip headers that are transport noise for a saved request.
    if (["host", "content-length", "connection", "accept-encoding", "transfer-encoding", "proxy-connection"].includes(lower)) continue;
    if (!value) continue;
    const cls = classifyHeader(key);
    if (!cls) {
      headers.push([key, value]);
      continue;
    }
    if (lower === "authorization" || lower === "proxy-authorization") {
      const match = value.match(/^([A-Za-z]+)\s+(.+)$/);
      if (match) {
        const isBasic = match[1].toLowerCase() === "basic";
        const name = register({ kind: isBasic ? "credentials" : cls.kind, value: match[2], preferred: isBasic ? "credentials" : cls.preferred });
        headers.push([key, `${match[1]} {{${name}}}`]);
      } else {
        const name = register({ kind: cls.kind, value, preferred: cls.preferred });
        headers.push([key, `{{${name}}}`]);
      }
      continue;
    }
    const name = register({ kind: cls.kind, value, preferred: cls.preferred });
    headers.push([key, `{{${name}}}`]);
  }

  return { url, headers, privateVars };
}

/** Suggested filename for a recorded call: `get-users.void`. */
export function suggestFilename(exchange: Pick<RecordedExchange, "method" | "url">): string {
  let slug = "";
  try {
    const path = new URL(exchange.url).pathname;
    slug = path
      .split("/")
      .filter(Boolean)
      .map((seg) => seg.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, ""))
      .filter(Boolean)
      .slice(-2)
      .join("-");
  } catch {
    /* fall through to the method-only name */
  }
  const base = `${exchange.method.toLowerCase()}${slug ? `-${slug}` : "-request"}`;
  return `${base.slice(0, 80)}.void`;
}

function tableBlock(type: string, rows: Array<Array<string | null>>): JsonNode {
  return {
    type,
    attrs: { uid: generateUUID() },
    content: [
      {
        type: "table",
        content: rows.map((row) => ({
          type: "tableRow",
          attrs: { disabled: false },
          content: row.map((cell) => ({
            type: "tableCell",
            attrs: { colspan: 1, rowspan: 1, colwidth: null },
            content: [{ type: "paragraph", content: cell === null || cell === undefined || cell === "" ? [] : [{ type: "text", text: String(cell) }] }],
          })),
        })),
      },
    ],
  };
}

function collectBodyRows(exchange: RecordedExchange, headers: [string, string][]): { rows: [string, string][]; contentType: string } {
  const contentType = headers.find(([k]) => k.toLowerCase() === "content-type")?.[1]?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!exchange.requestBody.trim() || exchange.requestBodyTruncated) return { rows: [], contentType };
  if (contentType === "application/x-www-form-urlencoded" || (!contentType && /^[^=&]+=[^=]*/.test(exchange.requestBody.trim()))) {
    const params = new URLSearchParams(exchange.requestBody);
    return { rows: [...params.entries()], contentType };
  }
  return { rows: [], contentType };
}

function toRequestBodyBlock(exchange: RecordedExchange, headers: [string, string][]): JsonNode | null {
  if (!exchange.requestBody.trim() || exchange.requestBodyTruncated) return null;
  const { rows, contentType } = collectBodyRows(exchange, headers);
  if (rows.length) return tableBlock("url-table", rows);
  const trimmed = exchange.requestBody;
  if (contentType.includes("xml") || (!contentType && trimmed.trimStart().startsWith("<"))) {
    return { type: "xml_body", attrs: { uid: generateUUID(), body: trimmed } };
  }
  let body = trimmed;
  if (contentType.includes("json") || /^[[{]/.test(trimmed.trim())) {
    try { body = JSON.stringify(JSON.parse(trimmed), null, 2); } catch { /* keep as-is */ }
  }
  return { type: "json_body", attrs: { uid: generateUUID(), body } };
}

function jsonPathKey(key: string): string {
  return /^[a-zA-Z0-9_-]+$/.test(key) ? `body.${key}` : `body["${key.replace(/"/g, '\\"')}"]`;
}

function suggestedAssertions(exchange: RecordedExchange): Array<[string, string, string, string | null]> {
  const rows: Array<[string, string, string, string | null]> = [];
  if (exchange.status !== null) {
    rows.push([`Status is ${exchange.status}`, "status", "equals", String(exchange.status)]);
  }
  const contentType = Object.entries(exchange.responseHeaders).find(([k]) => k.toLowerCase() === "content-type")?.[1];
  if (contentType) {
    rows.push(["Content type", "headers.content-type", "contains", contentType.split(";")[0].trim()]);
  }
  if (exchange.responseBodyTruncated) return rows;
  const trimmed = exchange.responseBody.trim();
  if (!trimmed || !/^[[{]/.test(trimmed)) return rows;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed).slice(0, 5)) {
        const field = jsonPathKey(key);
        if (value === null || value === undefined) {
          rows.push([`Has ${key}`, field, "exists", null]);
        } else if (typeof value === "object") {
          rows.push([`Has ${key}`, field, "exists", null]);
        } else {
          const text = String(value);
          rows.push([`${key} is ${key}`, field, "equals", text.length > 80 ? text.slice(0, 80) : text]);
        }
      }
    }
  } catch {
    /* not JSON — status/content-type assertions are still useful */
  }
  return rows;
}

function simplifyBlock(block: JsonNode): JsonNode {
  const nodeJson: JsonNode = { ...block };
  if (Array.isArray(nodeJson.content)) {
    const children = nodeJson.content as JsonNode[];
    nodeJson.content = children.map((child) => (child?.type === "table" ? simplifyTableNode(child) : collapseTextContent(child)));
  }
  return collapseTextContent(nodeJson);
}

function collapseTextContent(node: JsonNode): JsonNode {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node.content)) {
    const children = node.content as JsonNode[];
    if (children.length === 1 && children[0].type === "text" && typeof children[0].text === "string") {
      node.content = children[0].text;
    } else {
      node.content = children.map((child) => collapseTextContent(child));
    }
  }
  return node;
}

function simplifyTableNode(tableJson: JsonNode): JsonNode {
  const simplified: { type: string; rows: SimplifiedRow[] } = { type: "table", rows: [] };
  if (!Array.isArray(tableJson.content)) return simplified as unknown as JsonNode;
  for (const rowNode of tableJson.content as JsonNode[]) {
    if (rowNode.type !== "tableRow") continue;
    const simpleRow: SimplifiedRow = { row: [] };
    if (rowNode.attrs && Object.keys(rowNode.attrs).length > 0) simpleRow.attrs = rowNode.attrs;
    for (const cellNode of (Array.isArray(rowNode.content) ? rowNode.content : []) as JsonNode[]) {
      if (cellNode.type !== "tableCell" && cellNode.type !== "tableHeader") continue;
      const para = Array.isArray(cellNode.content) ? (cellNode.content as JsonNode[])[0] : undefined;
      const items = Array.isArray(para?.content) ? (para.content as JsonNode[]) : [];
      if (items.length === 1 && items[0].type === "text") {
        simpleRow.row.push(items[0].text ?? null);
      } else {
        // An empty cell must be `null`, not `""` — the editor discards the whole
        // block when a table cell's text node is an empty string.
        simpleRow.row.push(items.length === 0 ? null : items.filter((n) => n.type === "text").map((n) => n.text ?? "").join(""));
      }
    }
    simplified.rows.push(simpleRow);
  }
  return simplified as unknown as JsonNode;
}

function renderBlock(block: JsonNode): string {
  const yaml = YAML.stringify(simplifyBlock(block), { lineWidth: 0, defaultKeyType: "PLAIN" });
  return "```void\n---\n" + yaml + "---\n```\n\n";
}

export function buildVoidFile(
  exchange: RecordedExchange,
  options: { existingEnv?: Record<string, string>; usePrivateEnv?: boolean; appVersion?: string } = {},
): BuiltVoidFile {
  const usePrivateEnv = options.usePrivateEnv !== false;
  const sanitized: Sanitized = usePrivateEnv
    ? extractSecrets(exchange, options.existingEnv ?? {})
    : { url: exchange.url, headers: Object.entries(exchange.requestHeaders).map(([k, v]) => [k, v]), privateVars: {} };
  // When not moving secrets, still drop transport headers.
  const headers = usePrivateEnv
    ? sanitized.headers
    : sanitized.headers.filter(([k]) => !["host", "content-length", "connection", "accept-encoding", "transfer-encoding", "proxy-connection"].includes(k.toLowerCase()));

  const blocks: JsonNode[] = [
    {
      type: "request",
      attrs: { uid: generateUUID() },
      content: [
        { type: "method", attrs: { uid: generateUUID(), method: exchange.method, visible: true }, content: [{ type: "text", text: exchange.method }] },
        { type: "url", attrs: { uid: generateUUID() }, content: [{ type: "text", text: sanitized.url }] },
      ],
    },
  ];

  if (headers.length) blocks.push(tableBlock("headers-table", headers));

  const bodyBlock = toRequestBodyBlock(exchange, headers);
  if (bodyBlock) blocks.push(bodyBlock);

  const assertions = suggestedAssertions(exchange);
  if (assertions.length) blocks.push(tableBlock("assertions-table", assertions));

  let title = `${exchange.method} ${sanitized.url}`;
  try {
    const u = new URL(sanitized.url);
    title = `${exchange.method} ${u.pathname === "/" ? "/" : u.pathname}`;
  } catch {
    /* keep full title */
  }

  const frontmatter = `---\n${YAML.stringify({
    version: options.appVersion ?? "0.20.1",
    generatedBy: "Voiden app",
    note: "This file is auto-generated by the Voiden app",
    generatedAt: new Date(exchange.time).toISOString(),
  })}---\n\n`;
  const markdown = frontmatter + `# ${title}\n\n` + blocks.map(renderBlock).join("");
  return { markdown, privateVars: sanitized.privateVars };
}
