/** Quote a value for /bin/sh so it stays one literal word. */
export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
