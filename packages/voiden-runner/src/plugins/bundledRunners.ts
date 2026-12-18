/**
 * Locates the bundled-runners/ directory shipped inside the @voiden/runner
 * package itself (built by scripts/build-runners.mjs from plugins whose
 * plugin-registry entry has `bundled: true`). Two candidates: monorepo dev
 * layout vs. the npm-installed package layout. Hosts that ship the runners
 * somewhere else (the Electron app's `voiden` CLI, which keeps them in its
 * resources/ dir) register that location first via setBundledRunnersDirs().
 */

import { join, dirname } from 'path'
import { existsSync, readFileSync } from 'fs'
import { fileURLToPath } from 'url'

let extraBundledRunnersDirs: string[] = []

/** Extra bundled-runners/ locations to check first (e.g. the packaged app's resources dir). */
export function setBundledRunnersDirs(dirs: string[]): void {
  extraBundledRunnersDirs = dirs
}

export function getBundledRunnersDir(): string | null {
  // fileURLToPath, not URL.pathname — pathname yields "/C:/..." on Windows.
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    ...extraBundledRunnersDirs,
    join(here, '../../../../packages/voiden-runner/bundled-runners'),
    join(here, '../../bundled-runners'),
  ]
  for (const dir of candidates) {
    if (existsSync(dir)) return dir
  }
  return null
}

/** Parses a JSON file from bundled-runners/; undefined when it is missing or unreadable. */
export function readBundledJson<T>(file: string): T | undefined {
  const dir = getBundledRunnersDir()
  if (!dir) return undefined
  try {
    return JSON.parse(readFileSync(join(dir, file), 'utf-8'))
  } catch {
    return undefined
  }
}
