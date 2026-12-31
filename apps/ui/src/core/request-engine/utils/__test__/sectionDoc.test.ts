import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schema } from "@tiptap/pm/model";

const request = { type: "request" };
const separator = (uid: string | null) => ({ type: "request-separator", attrs: { uid } });
const link = (originalFile: string, sectionUid: string | null = null) => ({ type: "linkedFile", attrs: { originalFile, sectionUid } });

const files: Record<string, any[]> = {
  "target.void": [request, separator("second"), request],
  "outer.void": [separator("top"), request, separator("outer-2"), link("target.void")],
};
vi.mock("@/main", () => ({ getQueryClient: () => ({ getQueryData: () => ({ activeProject: "/p" }) }) }));
vi.mock("@/core/stores/blockContentStore", () => ({ useBlockContentStore: { getState: () => ({ blocks: {} }) } }));
vi.mock("@/core/editors/voiden/markdownConverter", () => ({ parseMarkdown: (file: string) => ({ type: "doc", content: files[file] }) }));

const { getSectionDoc, sectionIndexAt, sectionBlockPos } = await import("../sectionDoc");
const { sectionIdAt } = await import("../../stores/responseRunsStore");

const imported = { importedFrom: { default: null } };
const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    text: {},
    request: { group: "block", attrs: imported },
    "request-separator": { group: "block", attrs: { uid: { default: null }, ...imported } },
    linkedFile: { group: "block", attrs: { originalFile: {}, sectionUid: { default: null } } },
  },
});
const editorWith = (...content: any[]): any => {
  const doc = schema.nodeFromJSON({ type: "doc", content });
  return { schema, state: { doc }, getJSON: () => doc.toJSON() };
};
const idsOf = async (editor: any, count: number) => {
  const doc = await getSectionDoc(editor);
  return Array.from({ length: count }, (_, i) => sectionIdAt(doc, i));
};

beforeEach(() => {
  vi.stubGlobal("window", {
    electron: {
      utils: { pathJoin: async (_: string, file: string) => file },
      voiden: { getBlockContent: async (file: string) => file },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("section ids with linked files", () => {
  it("counts every request of a linked file", async () => {
    const editor = editorWith(link("target.void"), separator("own"), request);
    expect(await idsOf(editor, 3)).toEqual(["default", "second", "own"]);
  });

  it("counts the requests of files linked by the linked file", async () => {
    const editor = editorWith(separator("a"), link("outer.void"), separator("own"), request);
    expect(await idsOf(editor, 5)).toEqual(["default", "a", "outer-2", "second", "own"]);
  });

  it("counts one linked section as one request", async () => {
    const editor = editorWith(link("target.void", "second"), separator("own"), request);
    expect(await idsOf(editor, 2)).toEqual(["default", "own"]);
  });

  it("falls back to the position for a separator without a uid", async () => {
    const editor = editorWith(link("target.void"), separator(null), request);
    expect(await idsOf(editor, 3)).toEqual(["default", "second", "#2"]);
  });

  it("uses the editor's own document when nothing is linked", async () => {
    const editor = editorWith(request, separator("b"), request);
    expect(await getSectionDoc(editor)).toBe(editor.state.doc);
  });
});

describe("finding a request's section with linked files", () => {
  // Offsets: every block here is 1 long.
  const editor = editorWith(link("target.void"), separator("own"), request, separator("last"), request);

  it("counts the linked requests above a position", async () => {
    expect(await sectionIndexAt(editor, 0)).toBe(0);
    expect(await sectionIndexAt(editor, 2)).toBe(2);
    expect(await sectionIndexAt(editor, 4)).toBe(3);
  });

  it("counts as before when nothing is linked", async () => {
    const plain = editorWith(separator("a"), request, separator("b"), request);
    expect(await sectionIndexAt(plain, 1)).toBe(1);
    expect(await sectionIndexAt(plain, 3)).toBe(2);
  });

  it("finds the block of each section, and the link for a linked request", async () => {
    expect(await Promise.all([0, 1, 2, 3, 4].map((i) => sectionBlockPos(editor, i)))).toEqual([0, 0, 2, 4, null]);
  });
});
