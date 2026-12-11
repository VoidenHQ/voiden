import { describe, it, expect } from "vitest";
import { Editor, Node } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { isCodeEditorBlock } from "../extensions/seamlessNavigation";

/**
 * Regression test: arrow keys skipped blocks such as the pre-request script
 * because only a fixed list of block names was treated as enterable. Any atom
 * block that draws its own CodeMirror editor must now count, whatever its name.
 */
const makeBlock = (name: string, withEditor: boolean) =>
  Node.create({
    name,
    group: "block",
    atom: true,
    parseHTML: () => [{ tag: name }],
    renderHTML: () => [name],
    addNodeView: () => () => {
      const dom = document.createElement("div");
      if (withEditor) {
        const content = document.createElement("div");
        content.className = "cm-content";
        (content as any).cmView = { view: { focus() {} } };
        dom.appendChild(content);
      }
      return { dom };
    },
  });

function setup(extra: Node[], html: string) {
  return new Editor({ extensions: [Document, Paragraph, Text, ...extra], content: html });
}

const firstBlock = (editor: Editor, name: string) => {
  let found: { node: any; pos: number } | null = null;
  editor.state.doc.forEach((node, pos) => {
    if (node.type.name === name) found = { node, pos };
  });
  return found!;
};

describe("isCodeEditorBlock", () => {
  it("accepts a plugin block that is not on the old fixed list but embeds CodeMirror", () => {
    const editor = setup([makeBlock("pre_script", true)], "<p>a</p><pre_script></pre_script><p>b</p>");
    const { node, pos } = firstBlock(editor, "pre_script");
    expect(isCodeEditorBlock(editor.view, node, pos)).toBe(true);
    editor.destroy();
  });

  it("rejects an atom block with no embedded editor", () => {
    const editor = setup([makeBlock("plain_atom", false)], "<p>a</p><plain_atom></plain_atom><p>b</p>");
    const { node, pos } = firstBlock(editor, "plain_atom");
    expect(isCodeEditorBlock(editor.view, node, pos)).toBe(false);
    editor.destroy();
  });

  it("still accepts the known block names", () => {
    const editor = setup([makeBlock("json_body", false)], "<p>a</p><json_body></json_body><p>b</p>");
    const { node, pos } = firstBlock(editor, "json_body");
    expect(isCodeEditorBlock(editor.view, node, pos)).toBe(true);
    editor.destroy();
  });

  it("rejects text nodes and missing nodes", () => {
    expect(isCodeEditorBlock(null, null, null)).toBe(false);
  });
});
