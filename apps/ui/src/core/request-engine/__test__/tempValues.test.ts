/* eslint-disable @typescript-eslint/no-explicit-any -- tests walk untyped ProseMirror JSON */
import { afterEach, describe, expect, it } from "vitest";
import { Editor, Node } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";

import { CustomTable } from "@/core/editors/voiden/nodes/CustomTable";
import { CustomTableRow } from "@/core/editors/voiden/nodes/CustomTableRow";
import { requestOrchestrator } from "@/core/request-engine/requestOrchestrator";
import { collectAskVariableNames } from "@/core/request-engine/askAtSend";
import {
  applyTempOverrides,
  collectEditableValues,
  getTempOverrides,
  saveOverridesToDocument,
  tempOverrideId,
  useTempValuesStore,
} from "@/core/request-engine/tempValues";

const wrapper = (name: string) =>
  Node.create({
    name,
    group: "block",
    content: "table",
    parseHTML: () => [{ tag: name }],
    renderHTML: () => [name, 0],
  });

const HeadersTable = wrapper("headers-table");
const QueryTable = wrapper("query-table");
const URLTable = wrapper("url-table");
const RequestSeparator = Node.create({
  name: "request-separator",
  group: "block",
  atom: true,
  addAttributes() {
    return { uid: { default: null }, label: { default: null }, colorIndex: { default: 0 } };
  },
  parseHTML: () => [{ tag: "div[data-request-separator]" }],
  renderHTML: () => ["div", { "data-request-separator": "" }],
});
const JsonBody = Node.create({
  name: "json_body",
  group: "block",
  atom: true,
  addAttributes() {
    return { uid: { default: null }, body: { default: "" } };
  },
  parseHTML: () => [{ tag: "json-body" }],
  renderHTML: () => ["json-body"],
});

const cell = (text: string) => ({
  type: "tableCell",
  attrs: { colspan: 1, rowspan: 1, colwidth: null },
  content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
});

const table = (rows: Array<{ key: string; value: string; disabled?: boolean }>) => ({
  type: "table",
  content: rows.map((r) => ({
    type: "tableRow",
    attrs: { disabled: r.disabled ?? false, omitIfUnresolved: false },
    content: [cell(r.key), cell(r.value)],
  })),
});

const docContent = [
  {
    type: "headers-table",
    attrs: { importedFrom: "" },
    content: [table([
      { key: "X-Test", value: "from-file" },
      { key: "X-Off", value: "disabled-row", disabled: true },
    ])],
  },
  {
    type: "query-table",
    attrs: { importedFrom: "" },
    content: [table([
      { key: "page", value: "1" },
      { key: "tag", value: "a" },
      { key: "tag", value: "b" },
      { key: "tag", value: "disabled", disabled: true },
    ])],
  },
  {
    type: "url-table",
    attrs: { importedFrom: "" },
    content: [table([{ key: "name", value: "alice" }])],
  },
  {
    type: "json_body",
    attrs: { uid: "body-1", body: '{"name":"alice"}' },
  },
  { type: "request-separator", attrs: { uid: "sep-1", label: "Second", colorIndex: 1 } },
  {
    type: "headers-table",
    attrs: { importedFrom: "" },
    content: [table([{ key: "X-Second", value: "second" }])],
  },
];

describe("temporary values", () => {
  let editor: Editor | undefined;

  afterEach(() => {
    editor?.destroy();
    useTempValuesStore.setState({ byTab: {} });
  });

  const buildEditor = () =>
    new Editor({
      extensions: [Document, Paragraph, Text, HeadersTable, QueryTable, URLTable, JsonBody, RequestSeparator, CustomTable, CustomTableRow, TableCell, TableHeader],
      content: { type: "doc", content: docContent },
    });

  it("collects editable header, query, body params and body for the current section only", () => {
    editor = buildEditor();
    const values = collectEditableValues(editor.getJSON() as any, 0);
    const byId = Object.fromEntries(values.map((v) => [v.id, v]));

    expect(byId[tempOverrideId({ kind: "header", key: "X-Test", nodeType: "headers-table" })].value).toBe("from-file");
    // Disabled rows aren't sent, so they are not offered for override.
    expect(byId[tempOverrideId({ kind: "header", key: "X-Off", nodeType: "headers-table" })]).toBeUndefined();
    expect(byId[tempOverrideId({ kind: "param", key: "page", nodeType: "query-table" })].value).toBe("1");
    // Rows sharing a key get separate ids/occurrences; disabled duplicates are skipped.
    const tagValues = values.filter((v) => v.kind === "param" && v.key === "tag");
    expect(tagValues.map((v) => [v.value, v.occurrence])).toEqual([["a", 0], ["b", 1]]);
    expect(new Set(tagValues.map((v) => v.id)).size).toBe(2);
    expect(byId[tempOverrideId({ kind: "bodyParam", key: "name", nodeType: "url-table" })].value).toBe("alice");
    expect(byId[tempOverrideId({ kind: "body", key: "body-1", nodeType: "json_body" })].value).toBe('{"name":"alice"}');
    // Section 1's header does not leak into section 0.
    expect(values.some((v) => v.key === "X-Second")).toBe(false);
  });

  it("applies overrides to the built request without touching the document", async () => {
    editor = buildEditor();
    const original = JSON.stringify(editor.getJSON());
    const handler = (req: any, ed: any) => {
      const json = ed.getJSON();
      const headerRows = json.content.filter((n: any) => n.type === "headers-table");
      const h = headerRows[0].content[0].content.map((row: any) => ({
        key: row.content[0].content[0]?.content?.[0]?.text ?? "",
        value: row.content[1].content[0]?.content?.[0]?.text ?? "",
        enabled: !row.attrs?.disabled,
      }));
      const bodyNode = json.content.find((n: any) => n.type === "json_body");
      return { ...req, url: "https://example.com", headers: h, params: [], body: bodyNode?.attrs?.body };
    };
    requestOrchestrator.registerRequestHandler(handler);
    try {
      const { request } = await requestOrchestrator.buildRequest(editor, undefined, {
        sectionIndex: 0,
        tempOverrides: [
          { kind: "header", key: "x-test", value: "temp-value", nodeType: "headers-table" },
          { kind: "header", key: "X-New", value: "added", nodeType: "headers-table" },
          { kind: "body", key: "body-1", value: '{"name":"bob"}', nodeType: "json_body" },
        ],
      });

      const h = request.headers as Array<{ key: string; value: string }>;
      expect(h.find((row) => row.key === "X-Test")?.value).toBe("temp-value");
      expect(h.find((row) => row.key === "X-New")?.value).toBe("added");
      expect(request.body).toBe('{"name":"bob"}');
      // The document itself is untouched until Save to file.
      expect(JSON.stringify(editor.getJSON())).toBe(original);
    } finally {
      requestOrchestrator.clear();
    }
  });

  it("does not persist overrides: a second build without them uses the file values", async () => {
    editor = buildEditor();
    const handler = (req: any, ed: any) => {
      const json = ed.getJSON();
      const headerRows = json.content.filter((n: any) => n.type === "headers-table");
      const h = headerRows[0].content[0].content.map((row: any) => ({
        key: row.content[0].content[0]?.content?.[0]?.text ?? "",
        value: row.content[1].content[0]?.content?.[0]?.text ?? "",
        enabled: true,
      }));
      return { ...req, url: "https://example.com", headers: h };
    };
    requestOrchestrator.registerRequestHandler(handler);
    try {
      await requestOrchestrator.buildRequest(editor, undefined, {
        sectionIndex: 0,
        tempOverrides: [{ kind: "header", key: "X-Test", value: "temp", nodeType: "headers-table" }],
      });
      const { request } = await requestOrchestrator.buildRequest(editor, undefined, { sectionIndex: 0 });
      expect((request.headers as any[]).find((row) => row.key === "X-Test")?.value).toBe("from-file");
    } finally {
      requestOrchestrator.clear();
    }
  });

  it("saveOverridesToDocument writes values into the editor document", () => {
    editor = buildEditor();
    const changed = saveOverridesToDocument(editor, 0, [
      { kind: "header", key: "X-Test", value: "saved-header", nodeType: "headers-table" },
      { kind: "body", key: "body-1", value: '{"name":"saved"}', nodeType: "json_body" },
    ]);
    expect(changed).toBe(true);

    const json = editor.getJSON() as any;
    const headerTable = json.content.find((n: any) => n.type === "headers-table");
    const firstRow = headerTable.content[0].content[0];
    expect(firstRow.content[1].content[0].content[0].text).toBe("saved-header");
    const body = json.content.find((n: any) => n.type === "json_body");
    expect(body.attrs.body).toBe('{"name":"saved"}');
    // Other sections and rows are untouched.
    expect(headerTable.content[0].content[1].content[1].content[0].content[0].text).toBe("disabled-row");
    const secondSection = json.content.find((n: any, i: number) => i > 4 && n.type === "headers-table");
    expect(secondSection.content[0].content[0].content[1].content[0].content[0].text).toBe("second");
  });

  it("stores overrides per tab and section, and discard clears only that section", () => {
    const store = useTempValuesStore.getState();
    store.setOverride("tab-1", "sec-1", { kind: "header", key: "A", value: "1", nodeType: "headers-table" });
    store.setOverride("tab-1", "sec-1", { kind: "param", key: "q", value: "x", nodeType: "query-table" });
    store.setOverride("tab-1", "sec-2", { kind: "header", key: "B", value: "2", nodeType: "headers-table" });

    expect(getTempOverrides("tab-1", "sec-1")).toHaveLength(2);
    useTempValuesStore.getState().clearSection("tab-1", "sec-1");
    expect(getTempOverrides("tab-1", "sec-1")).toEqual([]);
    expect(getTempOverrides("tab-1", "sec-2")).toHaveLength(1);
  });

  it("applyTempOverrides updates matching rows in place, case-insensitively for headers", () => {
    const request = {
      headers: [{ key: "content-type", value: "text/plain", enabled: true }],
      params: [{ key: "page", value: "1", enabled: true }],
    };
    applyTempOverrides(request, [
      { kind: "header", key: "Content-Type", value: "application/json", nodeType: "headers-table" },
      { kind: "param", key: "page", value: "2", nodeType: "query-table" },
      { kind: "param", key: "sort", value: "asc", nodeType: "query-table" },
    ]);
    expect(request.headers).toHaveLength(1);
    expect(request.headers[0]).toMatchObject({ key: "content-type", value: "application/json", enabled: true });
    expect(request.params).toEqual([
      { key: "page", value: "2", enabled: true },
      { key: "sort", value: "asc", enabled: true, omitIfUnresolved: false },
    ]);
  });

  it("keeps duplicate-key rows separate when applying overrides and saving to the document", () => {
    editor = buildEditor();
    const edited = collectEditableValues(editor.getJSON(), 0).find(
      (v) => v.kind === "param" && v.key === "tag" && v.occurrence === 1,
    );
    expect(edited?.value).toBe("b");

    const request = {
      params: [
        { key: "tag", value: "a", enabled: true },
        { key: "tag", value: "b", enabled: true },
      ],
    };
    applyTempOverrides(request, [{ kind: "param", key: "tag", value: "temp-b", nodeType: "query-table", occurrence: 1 }]);
    expect(request.params).toEqual([
      { key: "tag", value: "a", enabled: true },
      { key: "tag", value: "temp-b", enabled: true },
    ]);
  });

  it("saveOverridesToDocument updates only the edited duplicate row", () => {
    editor = buildEditor();
    const edited = collectEditableValues(editor.getJSON(), 0).find(
      (v) => v.kind === "param" && v.key === "tag" && v.occurrence === 0,
    );
    expect(edited).toBeTruthy();
    const changed = saveOverridesToDocument(editor, 0, [
      { kind: "param", key: "tag", value: "saved-a", nodeType: "query-table", occurrence: 1 },
    ]);
    expect(changed).toBe(true);
    const json = editor.getJSON() as any;
    const rows = json.content.find((n: any) => n.type === "query-table").content[0].content;
    expect(rows[1].content[0].content[0].content[0].text).toBe("tag");
    expect(rows[1].content[1].content[0].content[0].text).toBe("a");
    expect(rows[2].content[0].content[0].content[0].text).toBe("tag");
    expect(rows[2].content[1].content[0].content[0].text).toBe("saved-a");
    expect(rows[3].content[1].content[0].content[0].text).toBe("disabled");
  });

  it("temporary values containing {{?name}} still ask for the ask-at-send variable", async () => {
    const handler = () => ({
      url: "https://example.com/{{?otp}}",
      headers: [],
      params: [],
      path_params: [],
      body: "",
    });
    requestOrchestrator.registerRequestHandler(handler);
    try {
      const { request } = await requestOrchestrator.buildRequest(buildEditor(), undefined, {
        sectionIndex: 0,
        tempOverrides: [{ kind: "header", key: "Authorization", value: "Bearer {{?token}}", nodeType: "headers-table" }],
      });
      expect(collectAskVariableNames(request)).toEqual(["otp", "token"]);
    } finally {
      requestOrchestrator.clear();
    }
  });
});
