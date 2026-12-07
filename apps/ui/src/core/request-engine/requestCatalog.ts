/**
 * Request catalog: list the requests in any .void file of the project and
 * prepare one of them without opening it in an editor.
 *
 * Used by plugins that run requests from other files, such as the load-test
 * plugin's journeys. Built on the same parsing and section matching as
 * running an old version from Commit History (runAtCommit.ts).
 */

import { Editor, type JSONContent } from "@tiptap/core";
import { voidenExtensions } from "@/core/editors/voiden/extensions";
import { useEditorEnhancementStore } from "@/plugins";
import { inspectOldVersion, listRequests, matchRequest, type RequestInfo } from "@/core/git/runAtCommit";
import { requestOrchestrator, type PreparedRequest } from "./requestOrchestrator";
import type { PrepareOptions } from "./sendRequestHybrid";

export type { RequestInfo };

export interface CatalogFile {
  /** Absolute path */
  path: string;
  /** Path relative to the project root, with forward slashes */
  relativePath: string;
}

export interface RequestRef {
  /** Separator uid, "default" or "#N", as listRequests returns it */
  sectionId: string;
  sectionIndex: number;
  label?: string;
}

const extensions = () => [...voidenExtensions, ...useEditorEnhancementStore.getState().voidenExtensions];

function relative(source: string, projectPath: string): string {
  const s = source.replace(/\\/g, "/");
  const p = projectPath.replace(/\\/g, "/").replace(/\/+$/, "");
  return p && s.startsWith(p + "/") ? s.slice(p.length + 1) : s.split("/").pop() || s;
}

async function projectRoot(): Promise<string> {
  const projects = await window.electron?.state?.getProjects?.();
  return projects?.activeProject || "";
}

/** Absolute path of a project-relative (or already absolute) path. */
export async function resolveProjectPath(path: string): Promise<string> {
  if (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path)) return path;
  const root = (await projectRoot()).replace(/[\\/]+$/, "");
  return root ? `${root}/${path}` : path;
}

/** Every .void file in the active project. */
export async function listVoidFiles(): Promise<CatalogFile[]> {
  const files: any[] = (await (window.electron as any)?.files?.getVoidFiles?.()) || [];
  const root = await projectRoot();
  return files
    .map((f) => ({ path: f.source as string, relativePath: relative(f.source, root) }))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

async function readDoc(filePath: string): Promise<JSONContent> {
  const absolute = await resolveProjectPath(filePath);
  const content = await (window.electron as any)?.files?.read?.(absolute);
  if (content == null) throw new Error(`Could not read ${filePath}`);
  const inspected = inspectOldVersion(content);
  if (!inspected) throw new Error(`Could not parse ${filePath}`);
  return inspected.doc;
}

/** The requests in a .void file, in file order. */
export async function listFileRequests(filePath: string): Promise<RequestInfo[]> {
  return listRequests(await readDoc(filePath));
}

/**
 * Build one request of a file (by section id, falling back to its label or
 * position) through the normal plugin pipeline, without sending it.
 */
export async function prepareRequestFromFile(
  filePath: string,
  ref: RequestRef,
  environment?: Record<string, string>,
  options: PrepareOptions = {},
): Promise<PreparedRequest & { request: RequestInfo }> {
  const absolute = await resolveProjectPath(filePath);
  const doc = await readDoc(absolute);
  const match = matchRequest({ sectionId: ref.sectionId, sectionIndex: ref.sectionIndex, label: ref.label }, await listRequests(doc));
  if (!match) throw new Error(`The request "${ref.label || ref.sectionId}" is no longer in ${filePath}.`);

  // Same extensions as a mounted editor, so plugin blocks parse and build the same way.
  const editor = new Editor({ element: null, extensions: extensions(), content: doc, editable: false });
  Object.assign(editor.storage as unknown as Record<string, unknown>, { source: absolute });
  try {
    const prepared = await requestOrchestrator.prepareRequest(editor, environment, {
      sectionIndex: match.sectionIndex,
      filePath: absolute,
      ...options,
    });
    return { ...prepared, request: match };
  } finally {
    editor.destroy();
  }
}
