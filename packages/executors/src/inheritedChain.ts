/**
 * File-system side of `.voiden-inherited.void` resolution.
 *
 * Kept separate from inheritedConfig.ts so the app renderer can import the
 * pure injection rules without pulling Node.js fs/path into its bundle.
 */

import { statSync } from 'node:fs'
import path from 'node:path'
import { INHERITED_CONFIG_FILENAME } from './inheritedConfig.js'

/**
 * Ancestor directories from workspaceRoot down to the request's folder,
 * including both ends. Empty when the request is outside the workspace.
 */
export function inheritedChainDirs(filePath: string, workspaceRoot: string): string[] {
  const root = path.resolve(workspaceRoot)
  const fileDir = path.dirname(path.resolve(filePath))
  const relative = path.relative(root, fileDir)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return []

  const dirs: string[] = []
  let current = fileDir
  while (true) {
    dirs.push(current)
    if (path.resolve(current) === root) break
    const parent = path.dirname(current)
    if (parent === current) return [] // unreachable when the path is inside root
    current = parent
  }
  dirs.reverse()
  return dirs
}

/**
 * Paths of existing `.voiden-inherited.void` files from workspaceRoot down to
 * the request's folder. The workspace-root file comes first (lowest precedence).
 */
export function resolveInheritedChain(filePath: string, workspaceRoot: string): string[] {
  const chain: string[] = []
  for (const dir of inheritedChainDirs(filePath, workspaceRoot)) {
    const candidate = path.join(dir, INHERITED_CONFIG_FILENAME)
    try {
      // A symlink to a file counts (stat follows links); a directory with the
      // inherited filename does not.
      if (statSync(candidate).isFile()) chain.push(candidate)
    } catch {
      // file doesn't exist in this dir — skip
    }
  }
  return chain
}
