import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  splitDocumentIntoSections,
  sectionHasRequestBlock,
  getExecutableSectionIndices,
  isBatchResponseSuccess,
} from "@/core/request-engine/utils/batchExecution";
import { useResponseStore } from "@/core/request-engine/stores/responseStore";
import { BatchExecutionSummary } from "@/core/request-engine/components/BatchExecutionSummary";

describe("batchExecution utilities", () => {
  it("excludes documentation-only sections and empty-URL containers when counting executable sections", async () => {
    const doc = {
      type: "doc",
      content: [
        { type: "request-separator", attrs: { label: "Intro Docs" } },
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Overview" }] },
        { type: "paragraph", content: [{ type: "text", text: "Just documentation." }] },
        { type: "request-separator", attrs: { label: "Get Users" } },
        {
          type: "request",
          content: [
            { type: "method", content: [{ type: "text", text: "GET" }] },
            { type: "url", content: [{ type: "text", text: "https://api.example.com/users" }] },
          ],
        },
        { type: "request-separator", attrs: { label: "Notes" } },
        { type: "codeBlock", content: [{ type: "text", text: "console.log('example')" }] },
        { type: "request-separator", attrs: { label: "GraphQL Query" } },
        { type: "gqlquery", attrs: { uid: "gql-1" } },
        { type: "request-separator", attrs: { label: "WebSocket" } },
        {
          type: "socket-request",
          content: [
            { type: "smethod", content: [{ type: "text", text: "WSS" }] },
            { type: "surl", content: [{ type: "text", text: "wss://echo.example.com" }] },
          ],
        },
        { type: "request-separator", attrs: { label: "Draft Empty Request" } },
        {
          type: "request",
          content: [
            { type: "method", content: [{ type: "text", text: "GET" }] },
            { type: "url", content: [] },
          ],
        },
      ],
    };

    const split = splitDocumentIntoSections(doc);
    expect(split.startSection).toBe(1);
    expect(split.sectionCount).toBe(7);

    const executable = await getExecutableSectionIndices(split, () => false);
    expect(Array.from(executable)).toEqual([2, 4, 5]);
    expect(executable.size).toBe(3);
  });

  it("handles a single request with no separator and detects plugin asSectionField nodes", async () => {
    const doc = {
      type: "doc",
      content: [{ type: "custom-protocol-endpoint", attrs: { endpoint: "https://example.com" } }],
    };

    const split = splitDocumentIntoSections(doc);
    expect(split.startSection).toBe(0);
    expect(split.sectionCount).toBe(1);

    expect(sectionHasRequestBlock(split.sections[0], () => false)).toBe(false);
    const executable = await getExecutableSectionIndices(
      split,
      (nodeType) => nodeType === "custom-protocol-endpoint",
    );
    expect(Array.from(executable)).toEqual([0]);
  });

  it("treats 2xx/3xx as success and 4xx/5xx, statusCode 0, or error responses as failed", () => {
    expect(isBatchResponseSuccess({ statusCode: 200, error: null })).toBe(true);
    expect(isBatchResponseSuccess({ statusCode: 201 })).toBe(true);
    expect(isBatchResponseSuccess({ statusCode: 304 })).toBe(true);

    expect(isBatchResponseSuccess({ statusCode: 400 })).toBe(false);
    expect(isBatchResponseSuccess({ statusCode: 404 })).toBe(false);
    expect(isBatchResponseSuccess({ statusCode: 500 })).toBe(false);
    expect(isBatchResponseSuccess({ statusCode: 503 })).toBe(false);
    expect(isBatchResponseSuccess({ statusCode: 0, error: "ECONNREFUSED" })).toBe(false);
    expect(isBatchResponseSuccess({ statusCode: 200, error: "Post-script failed" })).toBe(false);
    expect(isBatchResponseSuccess(null)).toBe(false);
  });

  it("counts MCP connection sections as requests", () => {
    const mcp = [{ type: "mcp-connection", content: [{ type: "mcpurl", content: [{ type: "text", text: "http://x/mcp" }] }] }];
    const emptyMcp = [{ type: "mcp-connection", content: [{ type: "mcpurl", content: [] }] }];
    expect(sectionHasRequestBlock(mcp, () => false)).toBe(true);
    expect(sectionHasRequestBlock(emptyMcp, () => false)).toBe(false);
  });

  it("lets assertions decide when present", () => {
    const passing = { totalAssertions: 2, failedAssertions: 0 };
    const failing = { totalAssertions: 2, failedAssertions: 1 };
    expect(isBatchResponseSuccess({ statusCode: 404, metadata: { assertionResults: passing } })).toBe(true);
    expect(isBatchResponseSuccess({ statusCode: 200, metadata: { assertionResults: failing } })).toBe(false);
    expect(isBatchResponseSuccess({ statusCode: 0, error: "fetch failed", metadata: { assertionResults: passing } })).toBe(false);
    expect(isBatchResponseSuccess({ statusCode: 404, metadata: { assertionResults: { totalAssertions: 0 } } })).toBe(false);
  });

  it("counts script assertions and script errors", () => {
    const passing = { totalAssertions: 2, failedAssertions: 0 };
    const failing = { totalAssertions: 2, failedAssertions: 1 };
    expect(isBatchResponseSuccess({ statusCode: 500, metadata: { scriptAssertionResults: passing } })).toBe(true);
    expect(isBatchResponseSuccess({ statusCode: 200, metadata: { scriptAssertionResults: failing } })).toBe(false);
    expect(isBatchResponseSuccess({ statusCode: 200, metadata: { assertionResults: passing, scriptAssertionResults: failing } })).toBe(false);
    expect(isBatchResponseSuccess({ statusCode: 200, metadata: { assertionResults: failing, scriptAssertionResults: passing } })).toBe(false);
    expect(isBatchResponseSuccess({ statusCode: 200, metadata: { postScriptError: "boom" } })).toBe(false);
    expect(isBatchResponseSuccess({ statusCode: 200, metadata: { assertionResults: passing, postScriptError: "boom" } })).toBe(false);
  });
});

describe("useResponseStore batch execution progress", () => {
  beforeEach(() => {
    useResponseStore.getState().clearAllResponses();
  });

  it("tracks fixed total, live counts, completion persistence, and per-tab isolation", () => {
    const store = useResponseStore.getState();
    store.startBatchProgress("tab-1", 3);

    expect(useResponseStore.getState().batchProgressByTab["tab-1"]).toEqual({
      total: 3,
      executed: 0,
      succeeded: 0,
      failed: 0,
      pending: 3,
      isRunning: true,
    });

    store.recordBatchRequestResult("tab-1", true);
    store.recordBatchRequestResult("tab-1", false);
    expect(useResponseStore.getState().batchProgressByTab["tab-1"]).toEqual({
      total: 3,
      executed: 2,
      succeeded: 1,
      failed: 1,
      pending: 1,
      isRunning: true,
    });
    expect(useResponseStore.getState().batchProgressByTab["tab-2"]).toBeUndefined();

    store.recordBatchRequestResult("tab-1", true);
    store.finishBatchProgress("tab-1");
    expect(useResponseStore.getState().batchProgressByTab["tab-1"]).toEqual({
      total: 3,
      executed: 3,
      succeeded: 2,
      failed: 1,
      pending: 0,
      isRunning: false,
    });

    // Running a subsequent single request on tab-1 clears stale batch summary
    store.setLoading(true, "tab-1");
    expect(useResponseStore.getState().batchProgressByTab["tab-1"]).toBeUndefined();
  });

  it("drops a pre-counted section that turns out not to be a request so the run ends Completed", () => {
    const store = useResponseStore.getState();
    store.startBatchProgress("tab-1", 3);
    store.recordBatchRequestResult("tab-1", true);
    store.excludeBatchRequest("tab-1");
    store.recordBatchRequestResult("tab-1", true);
    store.finishBatchProgress("tab-1");
    expect(useResponseStore.getState().batchProgressByTab["tab-1"]).toEqual({
      total: 2,
      executed: 2,
      succeeded: 2,
      failed: 0,
      pending: 0,
      isRunning: false,
    });
  });
});

describe("BatchExecutionSummary component", () => {
  const renderSummary = (progress: React.ComponentProps<typeof BatchExecutionSummary>["progress"], onDismiss?: () => void) =>
    renderToStaticMarkup(
      React.createElement(
        Tooltip.Provider,
        null,
        React.createElement(BatchExecutionSummary, { progress, onDismiss }),
      ),
    );

  it("renders real-time execution counters and hides dismiss while running", () => {
    const html = renderSummary(
      {
        total: 500,
        executed: 400,
        succeeded: 380,
        failed: 20,
        pending: 100,
        isRunning: true,
      },
      vi.fn(),
    );

    expect(html).toContain("400 / 500 Requests Executed");
    expect(html).toContain("80%");
    expect(html).toContain("Running");
    expect(html).toContain("Total:");
    expect(html).toContain("500");
    expect(html).toContain("Successful:");
    expect(html).toContain("380");
    expect(html).toContain("Failed:");
    expect(html).toContain("20");
    expect(html).toContain("Pending:");
    expect(html).toContain("100");
    expect(html).not.toContain("Dismiss execution summary");
  });

  it("keeps summary visible after completion with Completed status and dismiss button", () => {
    const html = renderSummary(
      {
        total: 10,
        executed: 10,
        succeeded: 8,
        failed: 2,
        pending: 0,
        isRunning: false,
      },
      vi.fn(),
    );

    expect(html).toContain("10 / 10 Requests Executed");
    expect(html).toContain("100%");
    expect(html).toContain("Completed");
    expect(html).toContain("Dismiss execution summary");
  });

  it("renders Stopped status when a run ends with pending requests remaining", () => {
    const html = renderSummary(
      {
        total: 10,
        executed: 3,
        succeeded: 2,
        failed: 1,
        pending: 7,
        isRunning: false,
      },
      vi.fn(),
    );

    expect(html).toContain("3 / 10 Requests Executed");
    expect(html).toContain("30%");
    expect(html).toContain("Stopped");
    expect(html).toContain("Dismiss execution summary");
  });
});
