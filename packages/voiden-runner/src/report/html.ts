import { writeFileSync, mkdirSync } from 'fs'
import { dirname } from 'path'
import type { RunResult } from '../types.js'
import { buildHtml } from './mail.js'
import { resolveReportPath } from './outputPath.js'

/**
 * Write the standalone HTML report (the same document the email report sends)
 * to a file.
 *
 * @param results     Per-request results, tagged with the file they came from.
 * @param totalMs     Total run duration in ms (0 hides the duration stat).
 * @param outputPath  File path, or an existing directory (a timestamped
 *                    `voiden-report-<ts>.html` is created inside it).
 * @returns The absolute path that was written.
 */
export function exportToHtml(
  results: Array<{ file: string; result: RunResult }>,
  totalMs: number,
  outputPath: string,
): string {
  outputPath = resolveReportPath(outputPath, 'html')
  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, buildHtml(results, totalMs, {}, { standalone: true }), 'utf-8')
  return outputPath
}
