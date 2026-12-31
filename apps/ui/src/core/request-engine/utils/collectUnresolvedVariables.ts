export class UnresolvedVariablesError extends Error {
  readonly unresolved: string[];

  constructor(message: string, unresolved: string[]) {
    super(message);
    this.name = "UnresolvedVariablesError";
    this.unresolved = unresolved;
  }
}

/**
 * For values that get encoded before the request leaves the UI (Basic auth, OAuth 1.0
 * signature): the main process can't see a `{{reference}}` inside the encoded text, so it
 * has to be caught here. Same skip rules and wording as @voiden/executors.
 */
export function assertNoUnresolvedReferences(...values: unknown[]): void {
  const names = new Set<string>();
  for (const value of values) {
    for (const match of String(value ?? "").matchAll(/\{\{([^}]+)\}\}/g)) {
      const name = match[1].trim();
      if (name && !/^\$(req|res|faker)(\.|$)/.test(name)) names.add(name);
    }
  }
  if (names.size === 0) return;

  const unresolved = [...names].sort((a, b) => a.localeCompare(b));
  const describe = (kind: string, list: string[], advice: string) =>
    list.length
      ? [`Cannot send request: unresolved ${kind}: ${list.map((name) => `\`${name}\``).join(", ")}. ${advice}`]
      : [];
  const message = [
    ...describe(
      "environment variable(s)",
      unresolved.filter((name) => !name.startsWith("process.") && !name.startsWith("data.")),
      "Add them to your active environment or fix the spelling.",
    ),
    ...describe(
      "runtime variable(s)",
      unresolved.filter((name) => name.startsWith("process.")),
      "Capture them in a prior request, set them in .voiden/.process.env.json, or fix the spelling.",
    ),
    ...describe(
      "data column(s)",
      unresolved.filter((name) => name.startsWith("data.")),
      "Attach a data file in a data block that has these columns, or fix the spelling.",
    ),
  ].join("\n");

  throw new UnresolvedVariablesError(message, unresolved);
}
