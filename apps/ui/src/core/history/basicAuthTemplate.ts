import { Buffer } from 'buffer';
import type { HistoryEntry } from './types';

/**
 * A Basic header hides its variables inside base64, so it is saved as the base64 of
 * `{{USER}}:{{PASS}}`. The cURL importer decodes that into an auth block with the names in it.
 */
export const encodeBasicTemplate = (username: string, password: string): string =>
  `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

/** The `user:password` text of a Basic auth header, or undefined for any other header. */
export function decodeBasicHeader(key: string, value: string): string | undefined {
  if (key?.trim().toLowerCase() !== 'authorization') return undefined;
  const encoded = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(value)?.[1];
  const text = encoded ? Buffer.from(encoded, 'base64').toString('utf8') : '';
  return text.includes(':') ? text : undefined;
}

/** The same, but only for a header saved by encodeBasicTemplate: one with variable names in it. */
export function decodeBasicTemplate(key: string, value: string): string | undefined {
  const text = decodeBasicHeader(key, value);
  return text && /\{\{[^{}]+\}\}/.test(text) ? text : undefined;
}

const cell = (text: string) => ({
  type: 'tableCell',
  attrs: { colspan: 1, rowspan: 1, colwidth: null },
  content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }],
});

/**
 * For exporting to a .void file, where variables inside base64 would never be filled in:
 * takes a saved Basic template out of the headers and returns it as an `auth` block.
 */
export function takeBasicAuthNode<T extends HistoryEntry>(entry: T): { entry: T; authNode?: any } {
  const template = entry.request?.headers
    ?.map((h) => decodeBasicTemplate(h.key, h.value))
    .find((text) => text !== undefined);
  if (template === undefined) return { entry };

  const withoutHeader = (request: any) =>
    request?.headers
      ? { ...request, headers: request.headers.filter((h: any) => decodeBasicTemplate(h.key, h.value) === undefined) }
      : request;
  const colon = template.indexOf(':');
  const rows = [['username', template.slice(0, colon)], ['password', template.slice(colon + 1)]];
  return {
    entry: {
      ...entry,
      request: withoutHeader(entry.request),
      ...((entry as any).requestState ? { requestState: withoutHeader((entry as any).requestState) } : {}),
    },
    authNode: {
      type: 'auth',
      attrs: { authType: 'basic' },
      content: [{
        type: 'table',
        content: rows.map((row) => ({ type: 'tableRow', attrs: { disabled: false }, content: row.map(cell) })),
      }],
    },
  };
}
