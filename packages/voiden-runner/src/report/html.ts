import { writeFileSync, mkdirSync } from 'fs'
import { dirname } from 'path'
import type { RunEntry } from '../types.js'
import { buildHtml } from './mail.js'
import type { ContractSummary } from '../contract.js'
import { resolveReportPath } from './outputPath.js'

/**
 * Write the standalone HTML report (the same document the email report sends)
 * to a file.
 *
 * @param results     Per-request results, tagged with the file they came from.
 * @param totalMs     Total run duration in ms (0 hides the duration stat).
 * @param outputPath  File path, or an existing directory (a timestamped
 *                    `voiden-report-<ts>.html` is created inside it).
 * @param contract    Contract totals and uncovered endpoints, when the run checked a spec.
 * @returns The absolute path that was written.
 */
export function exportToHtml(
  results: RunEntry[],
  totalMs: number,
  outputPath: string,
  contract?: ContractSummary,
): string {
  outputPath = resolveReportPath(outputPath, 'html')
  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, buildHtml(results, totalMs, {}, { standalone: true, contract }), 'utf-8')
  return outputPath
}
