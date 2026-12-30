import { JSONContent } from "@tiptap/core";
import { getQueryClient } from "@/main";
import { parseMarkdown } from "@/core/editors/voiden/markdownConverter";
import { injectInheritedBlocks as injectSharedInheritedBlocks } from "@voiden/executors/inherited-config";

/**
 * Resolves and injects blocks from ancestor .voiden-inherited.void files into the
 * document JSON using the shared replacement rules in @voiden/executors — the same
 * rules the headless runner applies, so the app and CI behave identically.
 */
export async function injectInheritedBlocks(
  doc: JSONContent,
  filePath: string,
  schema: any,
): Promise<JSONContent> {
  if (!window.electron?.files?.resolveInheritedChain) return doc;
  const files = window.electron.files;

  const queryClient = getQueryClient();
  const projects = queryClient.getQueryData<{ activeProject: string }>(["projects"]);
  const workspaceRoot = projects?.activeProject;
  if (!workspaceRoot) return doc;

  let chain: string[];
  try {
    chain = await files.resolveInheritedChain(filePath, workspaceRoot);
  } catch {
    return doc;
  }
  if (!chain.length) return doc;

  return injectSharedInheritedBlocks(doc, {
    chain,
    readFile: (inheritedPath) => files.read(inheritedPath),
    parse: (markdown) => parseMarkdown(markdown, schema).content ?? [],
  });
}
