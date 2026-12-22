import path from "node:path";

/**
 * Whether `name` (a plugin, theme or tab id used as a file or folder name) is a
 * single path segment: no separators, no NUL, and not "." or "..". IDs reach
 * the main process from extension zips and from the renderer, and joining an
 * id like "../../x" onto a folder would read, write or delete outside it.
 */
export function isSafePathSegment(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name !== "." &&
    name !== ".." &&
    !/[/\\\0]/.test(name)
  );
}

/** path.join(dir, name + suffix), or an error if name is not a single safe segment. */
export function joinSafeSegment(dir: string, name: unknown, suffix = ""): string {
  if (!isSafePathSegment(name)) throw new Error(`Invalid id: ${JSON.stringify(String(name)).slice(0, 80)}`);
  const full = path.join(dir, `${name}${suffix}`);
  const rel = path.relative(dir, full);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`Invalid id: ${JSON.stringify(name).slice(0, 80)}`);
  return full;
}
