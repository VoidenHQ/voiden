import YAML, { isMap, isScalar, isSeq, type Document, type Node } from "yaml";

/**
 * Finds literal secrets in .void files before they are committed: common token
 * formats, literal values in auth blocks, and literal Authorization headers.
 * Kept free of Electron/React imports so it can be unit tested directly.
 */

export interface SecretFinding {
  file: string;
  /** 1-based line of the secret value. */
  line: number;
  /** 1-based column of the secret value. */
  column: number;
  label: string;
  /** Literal secret value to move into the private environment. */
  value: string;
  suggestedName: string;
  /** Offsets of the raw text to replace with the variable placeholder. */
  start: number;
  end: number;
  /** Text kept before the placeholder, e.g. "Bearer ". */
  prefix: string;
  /** True when the range is a whole YAML scalar and must stay valid YAML. */
  quoteAsYaml: boolean;
  /** Line context with the literal masked. */
  preview: string;
  fingerprint: string;
}

const SECRET_FIELD_NAMES = new Set([
  "token",
  "password",
  "client_secret",
  "clientsecret",
  "consumer_secret",
  "token_secret",
  "access_token",
  "refresh_token",
  "secret_key",
  "secretkey",
  "session_token",
  "hawk_key",
  "secret",
  "api_key",
  "apikey",
  "private_key",
]);

const AUTH_HEADER_NAMES = new Set(["authorization", "proxy-authorization"]);

const TOKEN_PATTERNS: Array<{
  label: string;
  suggestedName: string;
  re: RegExp;
}> = [
  {
    label: "GitHub token",
    suggestedName: "GITHUB_TOKEN",
    re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  },
  {
    label: "AWS access key ID",
    suggestedName: "AWS_ACCESS_KEY_ID",
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    label: "Stripe secret key",
    suggestedName: "STRIPE_SECRET_KEY",
    re: /\b(?:sk|rk)_live_[0-9A-Za-z]{4,}\b/g,
  },
  {
    label: "Slack token",
    suggestedName: "SLACK_TOKEN",
    re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  },
  {
    label: "Google API key",
    suggestedName: "GOOGLE_API_KEY",
    re: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    label: "GitLab token",
    suggestedName: "GITLAB_TOKEN",
    re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    label: "npm token",
    suggestedName: "NPM_TOKEN",
    re: /\bnpm_[A-Za-z0-9]{36}\b/g,
  },
  {
    label: "OpenAI API key",
    suggestedName: "OPENAI_API_KEY",
    re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    label: "JWT",
    suggestedName: "API_TOKEN",
    re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
];

type ScalarInfo = { value: string; start: number; end: number };
type YamlNode = Node | null | undefined;

const mapGet = (node: YamlNode, key: string): YamlNode => {
  if (!isMap(node)) return undefined;
  const pair = node.items.find((item) => {
    const itemKey = item?.key;
    return isScalar(itemKey) && String(itemKey.value) === key;
  });
  return pair?.value as YamlNode;
};

const scalarText = (node: YamlNode): string | null => {
  if (!isScalar(node)) return null;
  const value = node.value;
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return String(value);
  return null;
};

const toScalarInfo = (node: YamlNode, offset: number): ScalarInfo | null => {
  const value = scalarText(node);
  if (value === null || !isScalar(node) || !Array.isArray(node.range))
    return null;
  const [start, end] = node.range;
  return { value, start: offset + start, end: offset + end };
};

const collectScalars = (
  value: unknown,
  offset: number,
  out: ScalarInfo[],
): void => {
  const node = value as YamlNode;
  const info = toScalarInfo(node, offset);
  if (info) {
    out.push(info);
    return;
  }
  if (isMap(node)) {
    // Full ProseMirror cells: text node's `text`, or a collapsed `content` value.
    const text = toScalarInfo(mapGet(node, "text"), offset);
    if (text) {
      out.push(text);
      return;
    }
    const content = mapGet(node, "content");
    if (isSeq(content))
      content.items.forEach((child) => collectScalars(child, offset, out));
    return;
  }
  if (isSeq(node))
    node.items.forEach((child) => collectScalars(child, offset, out));
};

/** First scalar value inside a table cell (simplified or full ProseMirror form). */
const cellToScalar = (node: YamlNode, offset: number): ScalarInfo | null => {
  const direct = toScalarInfo(node, offset);
  if (direct) return direct;
  if (isMap(node)) {
    const text =
      toScalarInfo(mapGet(node, "text"), offset) ??
      toScalarInfo(mapGet(node, "content"), offset);
    if (text) return text;
  }
  const out: ScalarInfo[] = [];
  collectScalars(node, offset, out);
  return out[0] ?? null;
};

const extractRows = (tableNode: YamlNode, offset: number): ScalarInfo[][] => {
  const rows: ScalarInfo[][] = [];
  const simplifiedRows = mapGet(tableNode, "rows");
  if (isSeq(simplifiedRows)) {
    for (const rowEntry of simplifiedRows.items) {
      const cellsSeq = mapGet(rowEntry as YamlNode, "row");
      if (!isSeq(cellsSeq)) continue;
      const cells = cellsSeq.items
        .map((cell) => cellToScalar(cell as YamlNode, offset))
        .filter((cell): cell is ScalarInfo => cell !== null);
      if (cells.length > 0) rows.push(cells);
    }
    return rows;
  }

  const content = mapGet(tableNode, "content");
  if (!isSeq(content)) return rows;
  for (const rowNode of content.items) {
    if (scalarText(mapGet(rowNode as YamlNode, "type")) !== "tableRow")
      continue;
    const cellsSeq = mapGet(rowNode as YamlNode, "content");
    if (!isSeq(cellsSeq)) continue;
    const cells = cellsSeq.items
      .map((cell) => {
        const cellNode = cell as YamlNode;
        const cellType = scalarText(mapGet(cellNode, "type"));
        return cellType === "tableCell" || cellType === "tableHeader"
          ? cellToScalar(cellNode, offset)
          : null;
      })
      .filter((cell): cell is ScalarInfo => cell !== null);
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
};

const collectTables = (node: YamlNode, out: Node[]): void => {
  if (isMap(node)) {
    if (scalarText(mapGet(node, "type")) === "table") {
      out.push(node);
      return;
    }
    const content = mapGet(node, "content");
    if (isSeq(content))
      content.items.forEach((child) => collectTables(child as YamlNode, out));
  } else if (isSeq(node)) {
    node.items.forEach((child) => collectTables(child as YamlNode, out));
  }
};

const collectAllScalars = (
  node: YamlNode,
  offset: number,
  out: ScalarInfo[],
): void => {
  const info = toScalarInfo(node, offset);
  if (info) {
    out.push(info);
    return;
  }
  if (isMap(node)) {
    node.items.forEach((pair) =>
      collectAllScalars(pair?.value as YamlNode, offset, out),
    );
  } else if (isSeq(node)) {
    node.items.forEach((child) =>
      collectAllScalars(child as YamlNode, offset, out),
    );
  }
};

const isPlaceholder = (value: string): boolean => /\{\{[^{}]+\}\}/.test(value);

const shortHash = (value: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};

export const secretFingerprint = (
  file: string,
  finding: Pick<SecretFinding, "label" | "value">,
): string => `${file}|${finding.label}|${shortHash(finding.value)}`;

const positionAt = (
  content: string,
  offset: number,
): { line: number; column: number } => {
  let line = 1;
  let lastNewline = -1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content[i] === "\n") {
      line++;
      lastNewline = i;
    }
  }
  return { line, column: offset - lastNewline };
};

/** The line containing the literal, with the literal itself masked. */
const makePreview = (content: string, start: number, end: number): string => {
  const lineStart = content.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = content.indexOf("\n", start);
  const before = content.slice(lineStart, start);
  const after = end <= lineEnd ? content.slice(end, lineEnd) : "";
  return `${before}••••${after}`.trim();
};

const authFieldSuggestion = (field: string, authType: string): string => {
  const normalized = field.trim().toLowerCase();
  const map: Record<string, string> = {
    token: "AUTH_TOKEN",
    password: "AUTH_PASSWORD",
    value: "API_KEY",
    client_secret: "CLIENT_SECRET",
    consumer_secret: "CONSUMER_SECRET",
    token_secret: "TOKEN_SECRET",
    access_token: "ACCESS_TOKEN",
    refresh_token: "REFRESH_TOKEN",
    secret_key: "SECRET_KEY",
    session_token: "SESSION_TOKEN",
    hawk_key: "HAWK_KEY",
    key: authType.toLowerCase() === "hawk" ? "HAWK_KEY" : "SECRET_KEY",
  };
  return (
    map[normalized] ??
    (normalized.replace(/[^a-z0-9]+/gi, "_").toUpperCase() || "SECRET")
  );
};

const authFieldIsSecret = (field: string, authType: string): boolean => {
  const normalized = field.trim().toLowerCase();
  if (SECRET_FIELD_NAMES.has(normalized)) return true;
  if (normalized === "value") return authType.toLowerCase() === "apikey";
  if (normalized === "key") return authType.toLowerCase() === "hawk";
  return false;
};

const splitHeaderValue = (
  value: string,
): { prefix: string; secret: string } => {
  const trimmed = value.trim();
  const match = trimmed.match(/^([A-Za-z][A-Za-z0-9_-]*\s+)(.+)$/);
  if (match) return { prefix: match[1], secret: match[2].trim() };
  return { prefix: "", secret: trimmed };
};

export function detectHardcodedSecrets(
  content: string,
  file = "",
): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const structuredRanges: Array<{ start: number; end: number }> = [];
  const yamlScalars: ScalarInfo[] = [];

  const addFinding = (input: {
    start: number;
    end: number;
    label: string;
    value: string;
    suggestedName: string;
    prefix?: string;
    quoteAsYaml?: boolean;
  }) => {
    const value = input.value.trim();
    if (!value || isPlaceholder(value)) return;
    const pos = positionAt(content, input.start);
    findings.push({
      file,
      line: pos.line,
      column: pos.column,
      label: input.label,
      value,
      suggestedName: input.suggestedName,
      start: input.start,
      end: input.end,
      prefix: input.prefix ?? "",
      quoteAsYaml: !!input.quoteAsYaml,
      preview: makePreview(content, input.start, input.end),
      fingerprint: secretFingerprint(file, { label: input.label, value }),
    });
    structuredRanges.push({ start: input.start, end: input.end });
  };

  const fenceRe = /^```void\r?\n([\s\S]*?)^```/gm;
  let fence: RegExpExecArray | null;
  while ((fence = fenceRe.exec(content))) {
    const blockText = fence[1];
    const blockStart = fence.index + fence[0].indexOf("\n") + 1;
    const docMatch = /^(---\r?\n)([\s\S]*?)(\r?\n---)/.exec(blockText);
    if (!docMatch) continue;
    const yamlText = docMatch[2];
    const yamlStart = blockStart + docMatch[1].length;
    let doc: Document.Parsed | null = null;
    try {
      doc = YAML.parseDocument(yamlText);
    } catch {
      continue;
    }
    if (!doc || doc.errors.length > 0) continue;
    const root = doc.contents;
    if (!isMap(root)) continue;
    collectAllScalars(root, yamlStart, yamlScalars);
    const type = scalarText(mapGet(root, "type"));
    const attrs = mapGet(root, "attrs");

    if (type === "auth") {
      const authType = scalarText(mapGet(attrs, "authType")) ?? "";
      const tables: Node[] = [];
      collectTables(root, tables);
      for (const table of tables) {
        for (const cells of extractRows(table, yamlStart)) {
          if (cells.length < 2) continue;
          const field = cells[0].value.trim();
          const valueCell = cells[1];
          if (!authFieldIsSecret(field, authType)) continue;
          addFinding({
            start: valueCell.start,
            end: valueCell.end,
            label: `Auth (${authType || "auth"}): ${field}`,
            value: valueCell.value,
            suggestedName: authFieldSuggestion(field, authType),
            quoteAsYaml: true,
          });
        }
      }
      continue;
    }

    if (type === "headers-table") {
      const tables: Node[] = [];
      collectTables(root, tables);
      for (const table of tables) {
        for (const cells of extractRows(table, yamlStart)) {
          if (cells.length < 2) continue;
          const header = cells[0].value.trim();
          if (!AUTH_HEADER_NAMES.has(header.toLowerCase())) continue;
          const valueCell = cells[1];
          const { prefix, secret } = splitHeaderValue(valueCell.value);
          if (
            !secret ||
            /^(bearer|basic|digest|token)$/i.test(secret) ||
            isPlaceholder(valueCell.value)
          )
            continue;
          addFinding({
            start: valueCell.start,
            end: valueCell.end,
            label: `${header} header`,
            value: secret,
            suggestedName:
              header.toLowerCase() === "proxy-authorization"
                ? "PROXY_AUTH"
                : "AUTH_TOKEN",
            prefix,
            quoteAsYaml: true,
          });
        }
      }
    }
  }

  for (const pattern of TOKEN_PATTERNS) {
    pattern.re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.re.exec(content))) {
      const matched = match[0];
      const start = match.index;
      const end = start + matched.length;
      if (
        structuredRanges.some((range) => start < range.end && end > range.start)
      )
        continue;
      const wholeScalar = yamlScalars.find(
        (scalar) =>
          start >= scalar.start &&
          end <= scalar.end &&
          scalar.value.trim() === matched,
      );
      if (wholeScalar) {
        addFinding({
          start: wholeScalar.start,
          end: wholeScalar.end,
          label: pattern.label,
          value: matched,
          suggestedName: pattern.suggestedName,
          quoteAsYaml: true,
        });
        continue;
      }
      addFinding({
        start,
        end,
        label: pattern.label,
        value: matched,
        suggestedName: pattern.suggestedName,
        quoteAsYaml: false,
      });
    }
  }

  return findings.sort((a, b) => a.start - b.start);
}

/** Replace one finding's literal with `{{VAR}}`, keeping quoted YAML scalars valid. */
export function replaceSecretWithVariable(
  content: string,
  finding: SecretFinding,
  varName: string,
): string {
  const placeholder = `{{${varName}}}`;
  const replacement = finding.quoteAsYaml
    ? YAML.stringify(`${finding.prefix}${placeholder}`, {
        defaultStringType: "QUOTE_DOUBLE",
        lineWidth: 0,
      }).trim()
    : `${finding.prefix}${placeholder}`;
  return (
    content.slice(0, finding.start) + replacement + content.slice(finding.end)
  );
}

/** A variable name that does not overwrite a different value already in the environment. */
export function uniqueEnvName(
  existing: Record<string, string>,
  preferred: string,
  value: string,
): string {
  const base =
    preferred.replace(/[^A-Za-z0-9_]/g, "_").replace(/^(\d)/, "_$1") ||
    "SECRET";
  let name = base;
  let counter = 2;
  while (existing[name] !== undefined && existing[name] !== value) {
    name = `${base}_${counter++}`;
  }
  return name;
}

const IGNORED_STORAGE_KEY = "voiden:ignored-secret-findings:v1";

export function loadIgnoredSecrets(): Set<string> {
  try {
    const raw =
      typeof localStorage === "undefined"
        ? null
        : localStorage.getItem(IGNORED_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === "string")
        : [],
    );
  } catch {
    return new Set();
  }
}

export function saveIgnoredSecrets(ignored: Set<string>): void {
  try {
    if (typeof localStorage !== "undefined")
      localStorage.setItem(IGNORED_STORAGE_KEY, JSON.stringify([...ignored]));
  } catch {
    // storage unavailable; ignore applies only while the dialog is open
  }
}
