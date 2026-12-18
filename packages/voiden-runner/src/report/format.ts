/**
 * Assertion values can be large (a whole response body) or sensitive, so the reports render them
 * compactly and cap them. Shared by the JUnit and HTML reports.
 */
export const MAX_VALUE_CHARS = 200

/**
 * A value as JSON, cut to MAX_VALUE_CHARS with "... (truncated)" added.
 *
 * The cut is made on the raw text. A report that escapes its output (HTML, XML) must escape the
 * result of this function, not the other way round, or an escaped character such as `&amp;` could
 * be cut in half.
 */
export function fmtValue(v: unknown): string {
  let s: string
  try {
    s = JSON.stringify(v) ?? String(v)
  } catch {
    s = String(v)
  }
  if (s.length <= MAX_VALUE_CHARS) return s

  let end = MAX_VALUE_CHARS
  // Do not leave the first half of an emoji (a surrogate pair) at the cut.
  const last = s.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end--
  return `${s.slice(0, end)}... (truncated)`
}
