/**
 * `voiden-runner export openapi` — reads every .void file under a folder and
 * serializes the OpenAPI 3.1 document built by @voiden/executors' exportOpenApi.
 *
 * Kept apart from index.ts (the commander wiring) so the file reading and
 * serialization can be tested without spawning the CLI.
 */

import { readFileSync, statSync } from 'fs'
import { dirname, relative, resolve } from 'path'
import YAML from 'yaml'
import { exportOpenApi, type OpenApiExportWarning } from '@voiden/executors'
import { collectVoidFiles } from './discovery.js'
import { createLinkedBlockResolver } from './runner.js'

export type OpenApiFormat = 'yaml' | 'json'

export interface ExportOpenApiOptions {
  format?: OpenApiFormat
  title?: string
  version?: string
  /** Root that linked-block paths (e.g. /shared/auth.void) resolve against — defaults to the exported folder. */
  projectRoot?: string
}

export interface ExportOpenApiFromPathResult {
  text: string
  fileCount: number
  operationCount: number
  warnings: OpenApiExportWarning[]
}

/** The output format for a given --format flag or output file name. */
export function openApiFormatFor(format: string | undefined, outputPath: string | undefined): OpenApiFormat {
  if (format) {
    const f = format.toLowerCase()
    if (f === 'json' || f === 'yaml' || f === 'yml') return f === 'json' ? 'json' : 'yaml'
    throw new Error(`Unknown format "${format}" — use yaml or json`)
  }
  return outputPath?.toLowerCase().endsWith('.json') ? 'json' : 'yaml'
}

export async function exportOpenApiFromPath(inputPath: string, options: ExportOpenApiOptions = {}): Promise<ExportOpenApiFromPathResult> {
  const abs = resolve(inputPath)
  const root = statSync(abs).isDirectory() ? abs : dirname(abs)
  const filePaths = await collectVoidFiles(abs)

  const files = filePaths.map((p) => ({
    path: relative(root, p).replace(/\\/g, '/'),
    content: readFileSync(p, 'utf-8'),
  }))

  const { document, warnings } = await exportOpenApi(files, {
    title: options.title,
    version: options.version,
    resolver: createLinkedBlockResolver(options.projectRoot ?? root),
  })

  const operationCount = Object.values(document.paths as Record<string, Record<string, unknown>>)
    .reduce((n, ops) => n + Object.keys(ops).length, 0)

  const text = options.format === 'json'
    ? JSON.stringify(document, null, 2) + '\n'
    : YAML.stringify(document, { lineWidth: 0 })

  return { text, fileCount: files.length, operationCount, warnings }
}
