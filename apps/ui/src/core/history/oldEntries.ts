import type { HistoryEntry, HistoryEnvironment } from './types';
import { VariableNames } from './variableNames';
import { decodeBasicHeader, encodeBasicTemplate } from './basicAuthTemplate';

/** From this length on, a value is replaced even if nothing says it is private or used by the file. */
const DISTINCTIVE_LENGTH = 16;

const electron = () => (window as any).electron;

interface KnownValue { name: string; value: string }
interface KnownEnvironment { env?: HistoryEnvironment; values: KnownValue[] }

/** Lists the environments of one profile, with the names each defines. Children inherit from their parents. */
function listEnvironments(tree: any, prefix = '', inherited: string[] = []): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const [key, node] of Object.entries<any>(tree ?? {})) {
    const path = prefix ? `${prefix}.${key}` : key;
    const names = [...inherited, ...Object.keys(node?.variables ?? {})];
    found.set(path, names);
    listEnvironments(node?.children, path, names).forEach((value, child) => found.set(child, value));
  }
  return found;
}

/** Every value the project's variables have now, per environment, that is worth hiding in this file's entries. */
async function readKnownValues(filePath: string): Promise<KnownEnvironment[]> {
  const { env, variables, files } = electron();
  const current = await env.load();
  const fileText: string = (filePath && await Promise.resolve(files.read(filePath)).catch(() => null)) || '';
  const usedByFile = new Set(Array.from(fileText.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g), (m) => m[1]));
  const folderNames = Object.keys(filePath ? await env.forRequest(filePath) : {});

  const read = async (publicNames: string[], privateNames: string[], environment?: HistoryEnvironment): Promise<KnownEnvironment> => {
    const runtimeNames = [
      ...await variables.getKeys('__global__'),
      ...(environment ? await variables.getKeys(environment.name) : []),
    ].map((name) => `process.${name}`);
    const isPrivate = new Set([...privateNames, ...folderNames, ...runtimeNames]);
    const names = [...new Set([...isPrivate, ...publicNames])];
    if (names.length === 0) return { env: environment, values: [] };
    // One call for all names. The separator can't be part of a value.
    const resolved: string = await env.replaceVariables(
      names.map((name) => `{{${name}}}`).join('\0'), filePath || undefined,
      environment && { name: environment.name, profile: environment.profile },
    );
    const values = resolved.split('\0').map((value, i) => ({ name: names[i], value }));
    return {
      env: environment,
      values: values.filter(({ name, value }) => value !== `{{${name}}}`
        && (isPrivate.has(name) || usedByFile.has(name) || value.length >= DISTINCTIVE_LENGTH)),
    };
  };

  const known: KnownEnvironment[] = [];
  const seen = new Set<string>();
  const activeProfile = current?.activeProfile || 'default';
  for (const profile of await env.getProfiles() as string[]) {
    const trees = await env.getYamlTrees(profile === 'default' ? undefined : profile);
    const [publicEnvs, privateEnvs] = [listEnvironments(trees?.public), listEnvironments(trees?.private)];
    for (const name of new Set([...publicEnvs.keys(), ...privateEnvs.keys()])) {
      const label = profile === activeProfile ? current?.displayNames?.[name] : undefined;
      seen.add(`${profile}\0${name}`);
      known.push(await read(publicEnvs.get(name) ?? [], privateEnvs.get(name) ?? [], { name, profile, ...(label ? { label } : {}) }));
    }
  }
  // Environments that are not in the YAML files: plain .env files and nested projects.
  for (const [name, values] of Object.entries<any>(current?.data ?? {})) {
    if (!seen.has(`${activeProfile}\0${name}`)) {
      known.push(await read([], Object.keys(values), { name, profile: activeProfile }));
    }
  }
  known.push(await read([], []));
  return known;
}

function restoreEntry(entry: HistoryEntry, known: KnownEnvironment[]): HistoryEntry {
  const headers: any[] = [...(entry.request?.headers ?? []), ...((entry as any).requestState?.headers ?? [])];
  const basic = headers.map((h) => decodeBasicHeader(h.key, h.value)).filter((text) => text !== undefined);
  // Basic auth hides values in base64, so its text is searched as well.
  const requestText = JSON.stringify([entry.request, (entry as any).requestState, basic]);

  const matches = known.map(({ values }) => {
    const names = new VariableNames();
    values.forEach(({ name, value }) => names.add(name, value));
    return names.countIn(requestText);
  });
  const best = Math.max(0, ...matches);
  const bestIndex = matches.indexOf(best);
  // A tie means the values don't tell the environments apart.
  const env = best > 0 && matches.lastIndexOf(best) === bestIndex ? known[bestIndex].env : undefined;

  const names = new VariableNames();
  const ordered = best > 0 ? [known[bestIndex], ...known.filter((_, i) => i !== bestIndex)] : known;
  ordered.forEach(({ values }) => values.forEach(({ name, value }) => names.add(name, value)));
  for (const text of basic) {
    const colon = text!.indexOf(':');
    const [username, password] = [text!.slice(0, colon), text!.slice(colon + 1)].map((part) => names.restoreText(part));
    if (`${username}:${password}` !== text) {
      names.addText(encodeBasicTemplate(...splitAt(text!, colon)), encodeBasicTemplate(username, password));
    }
  }
  const restored = names.restore(entry);
  return env ? { ...restored, env } : restored;
}

const splitAt = (text: string, index: number): [string, string] => [text.slice(0, index), text.slice(index + 1)];

/**
 * Entries saved by older versions contain the values of variables. This puts the names in, as far
 * as the values are still known: one that has changed since (an expired token) can't be recognised.
 * Throws when the variables can't be read, so that the caller can leave the file for next time.
 */
export async function nameValuesInOldEntries(entries: HistoryEntry[], filePath: string): Promise<HistoryEntry[]> {
  if (entries.every((entry) => entry.env)) return entries;
  const known = await readKnownValues(filePath);
  return entries.map((entry) => (entry.env ? entry : restoreEntry(entry, known)));
}
