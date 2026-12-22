import { Buffer } from 'buffer';
import { buildCurlFromEntry } from './historyManager';
import { decodeBasicTemplate } from './basicAuthTemplate';
import { environmentExists } from './replayEnvironment';
import type { HistoryEntry } from './types';

/**
 * A cURL command with the variables filled in, so it runs in a terminal. Values come from the
 * environment the entry ran in, without making it the active one. If that environment no longer
 * exists the names are left in: values from another environment could point the command at the wrong server.
 *
 * Values are filled in before the command is built, so that quotes in them get escaped.
 */
export async function buildCopyCurl(
  entry: HistoryEntry,
  projectPath: string | undefined,
  filePath: string | undefined,
  build: (entry: HistoryEntry, projectPath?: string) => string = buildCurlFromEntry,
): Promise<{ curl: string; missingEnvironment?: string }> {
  const { env } = entry;
  if (env && !(await environmentExists(env))) {
    return { curl: build(entry, projectPath), missingEnvironment: env.label || env.name };
  }

  const resolve = async (text: string): Promise<string> =>
    text.includes('{{')
      ? (await (window as any).electron?.env?.replaceVariables(text, filePath, env && { name: env.name, profile: env.profile })) ?? text
      : text;

  const walk = async (node: any): Promise<any> => {
    if (typeof node === 'string') return resolve(node);
    if (Array.isArray(node)) return Promise.all(node.map(walk));
    if (!node || typeof node !== 'object') return node;
    if (typeof node.key === 'string' && typeof node.value === 'string') {
      const basic = decodeBasicTemplate(node.key, node.value);
      if (basic !== undefined) {
        return { ...node, value: `Basic ${Buffer.from(await resolve(basic)).toString('base64')}` };
      }
    }
    return Object.fromEntries(await Promise.all(
      Object.entries(node).map(async ([key, value]) => [key, key === 'fileAttachments' ? value : await walk(value)]),
    ));
  };

  const resolved: any = { ...entry, request: await walk(entry.request) };
  if (entry.requestState) resolved.requestState = await walk(entry.requestState);
  return { curl: build(resolved, projectPath) };
}
