import { describe, it, expect } from "vitest";
import { Schema } from "@tiptap/pm/model";
import { findDescriptionCells, isLongDescription } from "../descriptionCollapse";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    "headers-table": { content: "table", group: "block" },
    "query-table": { content: "table", group: "block" },
    "multipart-table": { content: "table", group: "block" },
    "url-table": { content: "table", group: "block" },
    "path-table": { content: "table", group: "block" },
    "options-table": { content: "table", group: "block" },
    "cookies-table": { content: "table", group: "block" },
    "runtime-variables": { content: "table", group: "block" },
    table: { content: "tableRow+" },
    tableRow: { content: "tableCell+" },
    tableCell: { content: "paragraph+" },
    paragraph: { content: "inline*", group: "block" },
    hardBreak: { inline: true, group: "inline" },
    text: { group: "inline" },
  },
});

const p = (t: string) => schema.node("paragraph", null, t ? [schema.text(t)] : []);
const cell = (...ps: string[]) => schema.node("tableCell", null, ps.map(p));
const row = (desc: string[]) => schema.node("tableRow", null, [cell("Key"), cell("Value"), cell(...desc)]);
const table = (wrapper: string, rows: any[]) => schema.node(wrapper, null, [schema.node("table", null, rows)]);

describe("description collapse", () => {
  it("finds the third cell of each headers-table row", () => {
    const doc = schema.node("doc", null, [table("headers-table", [row(["a"]), row(["b"])])]);
    const cells = findDescriptionCells(doc);
    expect(cells.map((c) => c.node.textContent)).toEqual(["a", "b"]);
    for (const c of cells) expect(doc.nodeAt(c.pos)).toBe(c.node);
  });

  it("also covers the other tables that have a Description column", () => {
    for (const name of ["query-table", "multipart-table", "url-table", "path-table", "options-table", "runtime-variables"]) {
      const doc = schema.node("doc", null, [table(name, [row(["a"])])]);
      expect(findDescriptionCells(doc).map((c) => c.node.textContent)).toEqual(["a"]);
    }
  });

  it("ignores tables without a Description column", () => {
    const doc = schema.node("doc", null, [table("cookies-table", [row(["a"])])]);
    expect(findDescriptionCells(doc)).toEqual([]);
  });

  it("ignores rows without a description cell", () => {
    const short = schema.node("tableRow", null, [cell("Key"), cell("Value")]);
    const doc = schema.node("doc", null, [table("headers-table", [short])]);
    expect(findDescriptionCells(doc)).toEqual([]);
  });

  it("treats short text as not long", () => {
    expect(isLongDescription(cell("short"))).toBe(false);
    expect(isLongDescription(cell("a", "b", "c", "d"))).toBe(false);
  });

  it("treats more than four lines or very long text as long", () => {
    expect(isLongDescription(cell("a", "b", "c", "d", "e"))).toBe(true);
    expect(isLongDescription(cell("x".repeat(300)))).toBe(true);
    const withBreaks = schema.node("tableCell", null, [
      schema.node("paragraph", null, [schema.text("a"), schema.node("hardBreak"), schema.text("b"), schema.node("hardBreak"), schema.text("c"), schema.node("hardBreak"), schema.text("d"), schema.node("hardBreak"), schema.text("e")]),
    ]);
    expect(isLongDescription(withBreaks)).toBe(true);
  });
});
