import { describe, it, expect, beforeEach, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { UnresolvedVariablesError } from "@/core/request-engine/utils/collectUnresolvedVariables";

const sendSecure = vi.fn().mockResolvedValue({
  status: 200,
  statusText: "OK",
  headers: [["content-type", "application/json"]],
  body: Buffer.from(JSON.stringify({ ok: true })),
  requestMeta: { url: "https://api.example.com" },
});

const mockElectron = {
  request: { sendSecure },
  variables: {
    readMerged: vi.fn().mockResolvedValue({}),
  },
  env: {
    replaceVariables: vi.fn(async (value: string) => value),
  },
  state: {
    get: vi.fn().mockResolvedValue({ activeDirectory: "" }),
  },
};

if (typeof window !== "undefined") {
  (window as any).electron = mockElectron;
}

vi.mock("@/core/request-engine/pipeline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/core/request-engine/pipeline")>();
  return {
    ...actual,
    hookRegistry: {
      ...actual.hookRegistry,
      executeHooks: vi.fn().mockResolvedValue(undefined),
    },
  };
});

vi.mock("@/core/editors/voiden/utils/expandLinkedBlocks", () => ({
  expandLinkedBlocksInDoc: vi.fn(async (doc: unknown) => doc),
}));

vi.mock("@/core/request-engine/getRequestFromJson", () => ({
  getRuntimeVariablesMap: vi.fn().mockResolvedValue([]),
}));

import { sendRequestHybrid } from "@/core/request-engine/sendRequestHybrid";

const createMockEditor = () =>
  ({
    getJSON: vi.fn(() => ({ type: "doc", content: [] })),
    schema: { nodes: {}, marks: {} },
  }) as unknown as Editor;

function restRequest(overrides: Record<string, unknown> = {}) {
  return {
    protocolType: "rest",
    method: "GET",
    headers: [],
    params: [],
    path_params: [],
    auth: { enabled: false },
    ...overrides,
  };
}

const KNOWN: Record<string, string> = { USER: "admin", PASS: "s3cret" };

const send = (request: Record<string, unknown>) =>
  sendRequestHybrid(restRequest({ url: "https://api.example.com", ...request }), createMockEditor(), undefined, mockElectron);

const basic = (username: string, password: string, enabled = true) => ({
  auth: { enabled, type: "basic-auth", config: { username, password } },
});

const sentAuthorization = () =>
  sendSecure.mock.calls[0][0].headers.find((h: { key: string }) => h.key === "Authorization")?.value;

// Base64 and URL encoding hide {{…}} from the main process's unresolved check,
// so encoded credentials have to be checked before they are encoded.
describe("unresolved references in encoded auth", () => {
  beforeEach(() => {
    sendSecure.mockClear();
    mockElectron.variables.readMerged.mockResolvedValue({});
    mockElectron.env.replaceVariables.mockImplementation(async (value: string) =>
      value.replace(/\{\{([^}]+)\}\}/g, (match, name) => KNOWN[name] ?? match),
    );
  });

  it("blocks Basic auth with a missing environment variable", async () => {
    const attempt = send(basic("{{USER}}", "{{NOT_DEFINED}}"));

    await expect(attempt).rejects.toThrow(UnresolvedVariablesError);
    await expect(attempt).rejects.toThrow("Cannot send request: unresolved environment variable(s): `NOT_DEFINED`.");
    expect(sendSecure).not.toHaveBeenCalled();
  });

  it("blocks Basic auth with a missing secret provider reference in the username", async () => {
    await expect(send(basic("{{keychain.absent}}", "{{PASS}}"))).rejects.toThrow("`keychain.absent`");
    expect(sendSecure).not.toHaveBeenCalled();
  });

  it("reports a missing runtime variable as a runtime variable", async () => {
    await expect(send(basic("{{USER}}", "{{process.token}}"))).rejects.toThrow(
      "unresolved runtime variable(s): `process.token`",
    );
  });

  it("blocks Basic auth on GraphQL requests too", async () => {
    await expect(send({ protocolType: "graphql", ...basic("admin", "{{NOT_DEFINED}}") })).rejects.toThrow(
      UnresolvedVariablesError,
    );
    expect(sendSecure).not.toHaveBeenCalled();
  });

  it("encodes resolved Basic auth credentials", async () => {
    await send(basic("{{USER}}", "{{PASS}}"));

    expect(sentAuthorization()).toBe(`Basic ${Buffer.from("admin:s3cret").toString("base64")}`);
  });

  it("does not block faker references, matching the main process check", async () => {
    await send(basic("{{$faker.internet.username()}}", "{{PASS}}"));

    expect(sendSecure).toHaveBeenCalledTimes(1);
  });

  it("ignores disabled Basic auth", async () => {
    await send(basic("{{NOT_DEFINED}}", "x", false));

    expect(sendSecure).toHaveBeenCalledTimes(1);
  });

  it("blocks OAuth 1.0 with a missing secret in the signature", async () => {
    const attempt = send({
      auth: { enabled: true, type: "oauth1", config: { consumerKey: "k", consumerSecret: "{{NOT_DEFINED}}" } },
    });

    await expect(attempt).rejects.toThrow("`NOT_DEFINED`");
    expect(sendSecure).not.toHaveBeenCalled();
  });
});
