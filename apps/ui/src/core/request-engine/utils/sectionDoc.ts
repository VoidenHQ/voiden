import type { Editor, JSONContent } from "@tiptap/core";
import { expandLinkedFilesInDoc } from "@/core/editors/voiden/utils/expandLinkedBlocks";

/**
 * The document that section indexes refer to when a request runs: the requests of linked
 * files count as sections too, so it is the editor's document with those files filled in.
 */
export async function getSectionDoc(editor: Editor): Promise<Editor["state"]["doc"]> {
  const json = editor.getJSON();
  if (!json.content?.some((n) => n.type === "linkedFile")) return editor.state.doc;
  return editor.schema.nodeFromJSON(await expandLinkedFilesInDoc(json, editor.schema));
}

const isSeparator = (node: JSONContent) => node.type === "request-separator";

/** How many separators these top-level blocks hold, with linked files filled in. */
async function countSeparators(editor: Editor, content: JSONContent[]): Promise<number> {
  const doc = await expandLinkedFilesInDoc({ type: "doc", content }, editor.schema);
  return (doc.content ?? []).filter(isSeparator).length;
}

/** The index to run the request at `pos` by. On a linked file, that is its first request. */
export async function sectionIndexAt(editor: Editor, pos: number): Promise<number> {
  const before: JSONContent[] = [];
  editor.state.doc.forEach((child, offset) => {
    if (offset < pos) before.push(child.toJSON());
  });
  return countSeparators(editor, before);
}

/**
 * The index to run the request that `element` (e.g. its play button) belongs to. A linked
 * file is shown in an editor of its own, so this adds up the requests above it in each one.
 */
export async function sectionIndexOfElement(editor: Editor, element: HTMLElement): Promise<number> {
  let index = 0;
  for (let el: HTMLElement | null = element; el; ) {
    const dom: (HTMLElement & { editor?: Editor }) | null = el.closest(".ProseMirror");
    const shownIn = dom?.editor;
    if (!shownIn) break;
    const { doc } = shownIn.state;
    let pos = 0;
    doc.forEach((_, offset) => {
      if (shownIn.view.nodeDOM(offset)?.contains(el)) pos = offset;
    });
    index += await sectionIndexAt(shownIn, pos);
    if (dom === editor.view.dom) return index;
    // A separator at the top of a linked file isn't used: the file that links it has its own.
    if (pos > 0 && doc.firstChild?.type.name === "request-separator") index--;
    el = dom.parentElement;
  }
  throw new Error("The element is not in the editor");
}

/** Position of a section's first block, or of the linked file it comes from. */
export async function sectionBlockPos(editor: Editor, sectionIndex: number): Promise<number | null> {
  if (sectionIndex <= 0) return 0;
  const { doc } = editor.state;
  const blocks: { json: JSONContent; offset: number; end: number }[] = [];
  doc.forEach((child, offset) => void blocks.push({ json: child.toJSON(), offset, end: offset + child.nodeSize }));
  let seen = 0;
  for (const { json, offset, end } of blocks) {
    if (!isSeparator(json) && json.type !== "linkedFile") continue;
    seen += await countSeparators(editor, [json]);
    if (seen >= sectionIndex) return isSeparator(json) && end < doc.content.size ? end : offset;
  }
  return null;
}
