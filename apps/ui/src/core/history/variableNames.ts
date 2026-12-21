import type { HistoryEntry } from './types';
import { replaceProcessVariablesInText } from '@/core/request-engine/runtimeVariables';
import { encodeBasicTemplate } from './basicAuthTemplate';

/**
 * Keeps variable values out of history. A request reaches history with some variables already
 * filled in (auth headers, {{process.*}}) and the response may repeat any of them, so the values
 * are noted while the request is prepared and swapped back for their names before saving.
 */

/** Shorter values stay as they are: replacing "1" or "dev" would mangle the entry. */
const MIN_VALUE_LENGTH = 6;

/** From this length on, a value inside a longer word is no coincidence and is replaced there too. */
const DISTINCTIVE_LENGTH = 16;

const PLACEHOLDER = /\{\{\s*([^{}$\s][^{}]*?)\s*\}\}/g;

/** Describe files on disk or the format, not what was sent. Changing them breaks replay and display. */
const UNTOUCHED_KEYS = new Set(['fileAttachments', 'contentType', 'method', 'grpcMeta']);

/** Maps every string in plain objects and arrays. Files, buffers and other objects are left alone. */
function mapStrings(node: any, map: (text: string) => string): any {
  if (typeof node === 'string') return map(node);
  if (Array.isArray(node)) return node.map((item) => mapStrings(item, map));
  if (node && typeof node === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(node))) {
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, mapStrings(value, map)]));
  }
  return node;
}

export class VariableNames {
  private names = new Set<string>();
  /** Value → the text to save instead of it. */
  private values = new Map<string, string>();
  private basicAuth?: { username: string; password: string };

  /** Note a value directly. The first name given for a value is kept. */
  add(name: string, value: string): void {
    if (value.length >= MIN_VALUE_LENGTH) this.addText(value, `{{${name}}}`);
  }

  addText(value: string, replacement: string): void {
    if (!this.values.has(value)) this.values.set(value, replacement);
  }

  /** Note the variables used in `source` (a request, or its auth settings). */
  collect(source: unknown): void {
    mapStrings(source, (text) => {
      for (const match of text.matchAll(PLACEHOLDER)) this.names.add(match[1]);
      return text;
    });
  }

  /** Basic auth is sent as base64, so its variables can only be recognised by the whole header. */
  collectAuth(auth: any): void {
    this.collect(auth?.config);
    const { username = '', password = '' } = auth?.config ?? {};
    if (auth?.enabled && auth.type === 'basic-auth' && `${username}${password}`.includes('{{')) {
      this.basicAuth = { username, password };
    }
  }

  /** Notes the header Basic auth is sent as, with the variables as they are now. */
  async readBasicAuth(filePath: string | null): Promise<void> {
    if (!this.basicAuth) return;
    const { username, password } = this.basicAuth;
    const resolve = async (text: string) => replaceProcessVariablesInText(
      (await (window as any).electron?.env?.replaceVariables(text, filePath ?? undefined)) ?? text,
    );
    this.addText(encodeBasicTemplate(await resolve(username), await resolve(password)), encodeBasicTemplate(username, password));
  }

  /** Runtime variables change while a request runs, so this is called at each point they are used. */
  async readRuntimeValues(): Promise<void> {
    await this.read((name) => name.startsWith('process.'), replaceProcessVariablesInText);
  }

  async readEnvironmentValues(filePath: string | null): Promise<void> {
    await this.read(
      (name) => !name.startsWith('process.'),
      (text) => (window as any).electron?.env?.replaceVariables(text, filePath ?? undefined),
    );
  }

  private async read(wanted: (name: string) => boolean, resolve: (text: string) => Promise<unknown>): Promise<void> {
    await Promise.all([...this.names].filter(wanted).map(async (name) => {
      const placeholder = `{{${name}}}`;
      try {
        const value = await resolve(placeholder);
        if (typeof value === 'string' && value !== placeholder && value.length >= MIN_VALUE_LENGTH) {
          this.values.set(value, placeholder);
        }
      } catch {
        // Best effort: a variable that can't be resolved wasn't sent either.
      }
    }));
  }

  /** The forms a value can take in an entry, and one pattern that finds them all. */
  private search(): { forms: Map<string, string>; pattern: RegExp } | undefined {
    const forms = new Map<string, string>();
    const escape = (text: string) => JSON.stringify(text).slice(1, -1);
    for (const [value, name] of this.values) {
      // Escaped twice: a JSON message inside the JSON log of a WebSocket session.
      for (const form of [value, encodeURIComponent(value), escape(value), escape(escape(value))]) {
        if (!forms.has(form)) forms.set(form, name);
      }
    }
    if (forms.size === 0) return undefined;

    // One pass, longest value first. Existing placeholders match first, so nothing inside them changes.
    const pattern = new RegExp(
      ['\\{\\{[^{}]*\\}\\}', ...[...forms.keys()].sort((a, b) => b.length - a.length).map(toPattern)].join('|'),
      'g',
    );
    return { forms, pattern };
  }

  /** How many different names have their value in `text`. */
  countIn(text: string): number {
    const search = this.search();
    if (!search) return 0;
    return new Set((text.match(search.pattern) ?? []).map((match) => search.forms.get(match)).filter(Boolean)).size;
  }

  restoreText(text: string): string {
    const search = this.search();
    return search ? text.replace(search.pattern, (match) => search.forms.get(match) ?? match) : text;
  }

  /** Put the names back wherever a value appears in the entry. */
  restore(entry: HistoryEntry): HistoryEntry {
    const search = this.search();
    if (!search) return entry;
    const { forms, pattern } = search;
    const replaceIn = (text: string, isResponse: boolean) =>
      text.replace(pattern, (match, offset: number) => {
        const name = forms.get(match);
        if (name === undefined) return match;
        return isResponse && isJsonValue(text, match, offset) ? match : name;
      });
    const walk = (node: any, isResponse: boolean): any => {
      if (typeof node === 'string') return replaceIn(node, isResponse);
      if (Array.isArray(node)) return node.map((item) => walk(item, isResponse));
      if (node && typeof node === 'object') {
        return Object.fromEntries(Object.entries(node).map(([key, value]) =>
          [key, UNTOUCHED_KEYS.has(key) ? value : walk(value, isResponse || key === 'response' || key === 'responseState')]));
      }
      return node;
    };
    const { id, timestamp, ...rest } = entry;
    return { id, timestamp, ...walk(JSON.parse(JSON.stringify(rest)), false) };
  }
}

/** Matches `value`, but a short one or a number only as a whole word: 100200 is not part of 1002003. */
function toPattern(value: string): string {
  const literal = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (value.length >= DISTINCTIVE_LENGTH && !/^\d+$/.test(value)) return literal;
  // The end of an escape such as %3D or \n does not count as part of the word.
  const before = /^\w/.test(value) ? '(?:(?<!\\w)|(?<=%[0-9A-Fa-f]{2})|(?<=\\\\(?:[bfnrt]|u[0-9A-Fa-f]{4})))' : '';
  const after = /\w$/.test(value) ? '(?!\\w)' : '';
  return `${before}${literal}${after}`;
}

/** A number or object standing as a JSON value. A name in its place would make the response invalid JSON. */
function isJsonValue(text: string, match: string, offset: number): boolean {
  if (!/^[-\d{[]/.test(match)) return false;
  try {
    JSON.parse(match);
  } catch {
    return false;
  }
  return /[:[,]\s*$/.test(text.slice(Math.max(0, offset - 200), offset))
    && /^\s*[,\]}]/.test(text.slice(offset + match.length, offset + match.length + 200));
}

// Private-use characters: they can't be confused with a placeholder or with normal text.
const OPEN = '';
const CLOSE = '';

/**
 * Entry builders resolve variables themselves. Hidden placeholders pass through them unchanged,
 * so the request is saved exactly as it was written.
 */
export const hidePlaceholders = <T>(requestState: T): T =>
  mapStrings(requestState, (text) => text.replace(/\{\{([^{}]+)\}\}/g, `${OPEN}$1${CLOSE}`));

export const showPlaceholders = <T>(entry: T): T =>
  mapStrings(entry, (text) => text.split(OPEN).join('{{').split(CLOSE).join('}}'));
