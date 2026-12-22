import { describe, it, expect, beforeEach, vi } from "vitest";
import { Editor } from "@tiptap/core";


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

import { prepareSecureRequestState } from "@/core/request-engine/sendRequestHybrid";

const createMockEditor = () =>
  ({
    getJSON: vi.fn(() => ({ type: "doc", content: [] })),
    schema: { nodes: {}, marks: {} },
  }) as unknown as Editor;

describe("prepareSecureRequestState data row", () => {
  it("puts the data row's values in metadata, so post-processing hooks (assertions) can read {{data.<column>}}", async () => {
    const request = {
      protocolType: "rest",
      method: "POST",
      url: "https://api.example.com/signup",
      headers: [],
      params: [],
      path_params: [],
      auth: { enabled: false },
      __dataRow: { index: 2, total: 3, name: "taken", row: { expected_status: "409" } },
    };

    const prepared = await prepareSecureRequestState(request, createMockEditor());

    expect(prepared.metadata.dataRow).toEqual({ expected_status: "409" });
  });
});
