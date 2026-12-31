import { describe, expect, it } from "vitest";
import { Schema } from "@tiptap/pm/model";
import { parseMarkdown } from "@/core/editors/voiden/markdownConverter";
import { buildVoidFile, extractSecrets, suggestFilename } from "../voidBuilder";
import type { RecordedExchange } from "../../../../../electron/src/shared/trafficRecorder";

function exchange(overrides: Partial<RecordedExchange> = {}): RecordedExchange {
  return {
    id: "e1",
    time: Date.UTC(2026, 0, 1),
    protocol: "https",
    method: "POST",
    url: "https://api.example.com/v1/users?page=2&api_key=secret-query-key",
    host: "api.example.com",
    requestHeaders: {
      authorization: "Bearer secret-token-123",
      "content-type": "application/json",
      cookie: "session=abc123; theme=dark",
      "x-trace": "abc",
      host: "api.example.com",
      "content-length": "27",
      "accept-encoding": "gzip",
    },
    requestBody: '{"name":"Ada"}',
    requestBodyTruncated: false,
    status: 201,
    responseHeaders: { "content-type": "application/json; charset=utf-8" },
    responseBody: '{"id":42,"name":"Ada","active":true}',
    responseBodyTruncated: false,
    durationMs: 120,
    encrypted: false,
    ...overrides,
  };
}

describe("suggestFilename", () => {
  it("uses the method and last path segments", () => {
    expect(suggestFilename({ method: "GET", url: "https://api.example.com/v1/users/42?x=1" })).toBe("get-users-42.void");
    expect(suggestFilename({ method: "POST", url: "https://api.example.com/" })).toBe("post-request.void");
    expect(suggestFilename({ method: "DELETE", url: "not a url" })).toBe("delete-request.void");
  });
});

describe("extractSecrets", () => {
  it("moves authorization, cookie and secret query params to private variables", () => {
    const result = extractSecrets(exchange(), {});
    expect(result.privateVars).toMatchObject({
      apiToken: "secret-token-123",
      cookies: "session=abc123; theme=dark",
    });
    expect(Object.values(result.privateVars)).toContain("secret-query-key");
    const headers = Object.fromEntries(result.headers);
    expect(headers.authorization).toBe("Bearer {{apiToken}}");
    expect(headers.cookie).toBe("{{cookies}}");
    expect(headers["x-trace"]).toBe("abc");
    // Transport-only headers are dropped.
    expect(headers.host).toBeUndefined();
    expect(headers["content-length"]).toBeUndefined();
    expect(headers["accept-encoding"]).toBeUndefined();
    expect(result.url).toContain("page=2");
    expect(result.url).not.toContain("secret-query-key");
    expect(result.url).toContain("api_key=%7B%7B");
  });

  it("reuses an existing environment variable with the same value", () => {
    const result = extractSecrets(exchange(), { MY_TOKEN: "secret-token-123", apiKey: "some-other-key" });
    const headers = Object.fromEntries(result.headers);
    expect(headers.authorization).toBe("Bearer {{MY_TOKEN}}");
    // The api_key query param must not overwrite the existing apiKey variable.
    expect(result.privateVars.MY_TOKEN).toBeUndefined();
    expect(result.privateVars.apiKey).toBeUndefined();
    expect(result.privateVars.exampleApiKey).toBe("secret-query-key");
    expect(result.privateVars.cookies).toBe("session=abc123; theme=dark");
  });

  it("suffixes a colliding preferred name with the host", () => {
    const result = extractSecrets(
      exchange({
        url: "https://other.example.com/v1",
        host: "other.example.com",
        requestHeaders: { authorization: "Bearer new-token", "content-type": "application/json" },
      }),
      { apiToken: "different" },
    );
    expect(result.privateVars.otherApiToken).toBe("new-token");
    expect(Object.fromEntries(result.headers).authorization).toBe("Bearer {{otherApiToken}}");
  });

  it("splits basic auth credentials into the credentials variable", () => {
    const result = extractSecrets(exchange({ url: "https://api.example.com/x", requestHeaders: { authorization: "Basic dXNlcjpwYXNz" } }), {});
    expect(result.privateVars.credentials).toBe("dXNlcjpwYXNz");
    expect(Object.fromEntries(result.headers).authorization).toBe("Basic {{credentials}}");
  });
});

describe("buildVoidFile", () => {
  it("builds request, headers, JSON body and suggested assertions with secrets as variables", () => {
    const { markdown, privateVars } = buildVoidFile(exchange(), { existingEnv: {} });
    expect(privateVars.apiToken).toBe("secret-token-123");
    expect(markdown).toContain("type: request");
    expect(markdown).toContain("method: POST");
    expect(markdown).toContain("Bearer {{apiToken}}");
    expect(markdown).toContain("type: headers-table");
    expect(markdown).toContain("type: json_body");
    expect(markdown).toContain('"name": "Ada"');
    expect(markdown).toContain("type: assertions-table");
    expect(markdown).toContain("status");
    expect(markdown).toContain('"201"');
    expect(markdown).toContain("headers.content-type");
    expect(markdown).toContain("body.id");
    expect(markdown).toContain("body.active");
    // The raw bearer token must not appear anywhere in the file.
    expect(markdown).not.toContain("secret-token-123");
    expect(markdown).not.toContain("secret-query-key");
  });

  it("leaves secrets inline when private env is turned off", () => {
    const { markdown, privateVars } = buildVoidFile(exchange(), { usePrivateEnv: false });
    expect(privateVars).toEqual({});
    expect(markdown).toContain("Bearer secret-token-123");
    expect(markdown).toContain("secret-query-key");
    expect(markdown).not.toContain("{{apiToken}}");
  });

  it("turns an x-www-form-urlencoded body into a url-table", () => {
    const { markdown } = buildVoidFile(
      exchange({
        url: "https://api.example.com/login",
        requestHeaders: { "content-type": "application/x-www-form-urlencoded" },
        requestBody: "username=ada&password=hunter2",
        responseBody: "ok",
        status: 200,
      }),
    );
    expect(markdown).toContain("type: url-table");
    expect(markdown).toContain("username");
    expect(markdown).toContain("ada");
  });

  it("makes an XML body xml_body and skips the JSON body assertions", () => {
    const { markdown } = buildVoidFile(
      exchange({
        url: "https://api.example.com/item",
        requestHeaders: { "content-type": "application/xml" },
        requestBody: "<item><id>1</id></item>",
        responseBody: "<item><id>1</id></item>",
        status: 200,
      }),
    );
    expect(markdown).toContain("type: xml_body");
    expect(markdown).toContain("<item><id>1</id></item>");
    expect(markdown).toContain("type: assertions-table");
    expect(markdown).not.toContain("body.id");
  });

  it("honours an encrypted exchange with no body", () => {
    const { markdown } = buildVoidFile(
      exchange({
        method: "CONNECT",
        url: "https://localhost:8443",
        requestHeaders: {},
        requestBody: "",
        responseBody: "",
        status: 200,
        encrypted: true,
      }),
    );
    expect(markdown).toContain("type: request");
    expect(markdown).toContain("CONNECT");
    expect(markdown).not.toContain("type: json_body");
    expect(markdown).not.toContain("type: headers-table");
  });

  it("emits a .void file that parses back into the expected blocks", () => {
    const schema = new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: { group: "block", content: "text*", toDOM: () => ["p", 0] },
        text: { group: "inline" },
        request: {
          group: "block",
          content: "(method | url)*",
          attrs: { uid: { default: "" } },
          toDOM: () => ["div", { class: "request" }, 0],
        },
        method: { group: "block", content: "text*", attrs: { uid: { default: "" }, method: { default: "GET" } }, toDOM: () => ["div", 0] },
        url: { group: "block", content: "text*", attrs: { uid: { default: "" } }, toDOM: () => ["div", 0] },
        "headers-table": { group: "block", content: "table*", attrs: { uid: { default: "" }, importedFrom: { default: "" } }, toDOM: () => ["div", 0] },
        json_body: { group: "block", content: "text*", attrs: { uid: { default: "" }, body: { default: "" } }, toDOM: () => ["div", 0] },
        "assertions-table": { group: "block", content: "table*", attrs: { uid: { default: "" } }, toDOM: () => ["div", 0] },
        table: { group: "block", content: "tableRow+", toDOM: () => ["table", 0] },
        tableRow: { content: "(tableCell | tableHeader)+", attrs: { disabled: { default: false } }, toDOM: () => ["tr", 0] },
        tableCell: { content: "paragraph+", attrs: { colspan: { default: 1 }, rowspan: { default: 1 }, colwidth: { default: null } }, toDOM: () => ["td", 0] },
        tableHeader: { content: "paragraph+", toDOM: () => ["th", 0] },
        codeBlock: { group: "block", content: "text*", attrs: { language: { default: "" } }, toDOM: () => ["pre", 0] },
        heading: { group: "block", content: "inline*", attrs: { level: { default: 1 } }, toDOM: () => ["h1", 0] },
      },
      marks: {},
    });

    const { markdown } = buildVoidFile(exchange());
    const parsed = parseMarkdown(markdown, schema);
    const types = parsed.content.map((n: { type: string }) => n.type);
    expect(types).toContain("request");
    expect(types).toContain("headers-table");
    expect(types).toContain("json_body");
    expect(types).toContain("assertions-table");
  });
});
