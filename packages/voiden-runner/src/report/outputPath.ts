import { statSync, existsSync } from 'fs'
import { join, resolve } from 'path'

/**
 * Resolve a user-supplied report path to an absolute file path.
 * If `input` is an existing directory, a timestamped
 * `voiden-report-<ts>.<ext>` file inside it is returned — same rule as the CSV
 * exporter, so `--csv .`, `--junit .` and `--html .` behave identically.
 */
export function resolveReportPath(input: string, ext: string): string {
  const abs = resolve(input)
  if (existsSync(abs) && statSync(abs).isDirectory()) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    return join(abs, `voiden-report-${ts}.${ext}`)
  }
  return abs
}
