import { mkdirSync, writeFileSync } from 'fs'
import { dirname } from 'path'

/**
 * Whether a run should write its runtime variables back to the saved file.
 *
 * Variables are saved when there are any. An empty map is saved too when the run loaded
 * a saved file: a script that unset or cleared every variable has to empty that file, or
 * the old values come back on the next run.
 */
export function shouldSaveRuntimeVars(vars: Record<string, unknown>, loadedSavedFile: boolean): boolean {
  return Object.keys(vars).length > 0 || loadedSavedFile
}

/** Write the runtime variables to `path`, creating its folder if needed. */
export function saveRuntimeVars(path: string, vars: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(vars, null, 2), 'utf-8')
}
