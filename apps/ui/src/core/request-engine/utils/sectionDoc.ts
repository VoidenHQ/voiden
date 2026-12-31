import type { Editor } from "@tiptap/core";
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
