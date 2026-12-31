/**
 * Ask-at-send variables (`{{?name}}`).
 *
 * Pure helper for finding ask-at-send placeholders in a built request.
 * Values are substituted in the main process at send time (see apps/electron/src/main/env.ts).
 */

export const ASK_VARIABLE_REGEX = /\{\{\s*\?([^{}]+?)\s*\}\}/g;

/** True for a `{{?name}}` placeholder name (as returned by the regex), false for `$faker.*`. */
export function isAskVariableName(name: string): boolean {
  return name.length > 0 && !name.startsWith('$');
}

/** Collect every distinct ask-at-send variable name in the given value, in first-seen order. */
export function collectAskVariableNames(value: unknown): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown): void => {
    if (typeof node === "string") {
      for (const match of node.matchAll(ASK_VARIABLE_REGEX)) {
        const name = match[1].trim();
        if (isAskVariableName(name) && !seen.has(name)) {
          seen.add(name);
          names.push(name);
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node && typeof node === "object") {
      const proto = Object.getPrototypeOf(node);
      if (proto === Object.prototype || proto === null) {
        Object.values(node as Record<string, unknown>).forEach(walk);
      }
    }
  };
  walk(value);
  return names;
}
