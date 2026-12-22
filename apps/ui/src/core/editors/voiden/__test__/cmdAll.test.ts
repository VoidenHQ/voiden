import { describe, it, expect, afterEach } from "vitest";
import { Editor, Node } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Text from "@tiptap/extension-text";
import Paragraph from "@tiptap/extension-paragraph";
import { cmdAll } from "../extensions/cmdAll";

/**
 * Regression test for #681: after a shortcut such as Ctrl+S, typing a plain
 * "a" was treated as Ctrl+A. cmdAll remembered a Control/Meta keydown in a
 * flag and only cleared it on the matching keyup or on blur, so a missed
 * keyup left the flag set and the next "a" ran the select-all handling.
 */

const UrlNode = Node.create({
  name: "url",
  content: "text*",
  group: "block",
  parseHTML() {
    return [{ tag: "url-node" }];
  },
  renderHTML() {
    return ["url-node", 0];
  },
});

let editor: Editor | null = null;

const createEditor = () => {
  editor = new Editor({
    extensions: [Document, Paragraph, Text, UrlNode, cmdAll],
    content: {
      type: "doc",
      content: [{ type: "url", content: [{ type: "text", text: "https://example.com" }] }],
    },
  });
  editor.commands.setTextSelection(5);
  return editor;
};

const keydown = (ed: Editor, init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  ed.view.dom.dispatchEvent(event);
  return event;
};

afterEach(() => {
  editor?.destroy();
  editor = null;
});

describe("cmdAll", () => {
  it("selects the URL text on Ctrl+A", () => {
    const ed = createEditor();
    keydown(ed, { key: "Control", ctrlKey: true });
    const event = keydown(ed, { key: "a", ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(ed.state.selection.empty).toBe(false);
  });

  it("does not treat a plain 'a' as Ctrl+A when the Control keyup was missed", () => {
    const ed = createEditor();
    // Control pressed (e.g. for Ctrl+S); its keyup never reaches the editor.
    keydown(ed, { key: "Control", ctrlKey: true });
    const event = keydown(ed, { key: "a" });
    expect(event.defaultPrevented).toBe(false);
    expect(ed.state.selection.empty).toBe(true);
  });
});
