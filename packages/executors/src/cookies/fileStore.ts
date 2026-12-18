/**
 * Saved cookies: `<project>/.voiden/cookies.json`, one list per environment.
 *
 * Session tokens live here, so the file stays inside `.voiden/`, which git ignores.
 * Every change re-reads the file and writes it back synchronously under a lock, so requests (and
 * the app and command line) running at the same time do not overwrite each other's cookies.
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  applyCookieOperations, canCoverSubdomains, isExpired, matchCookies, normalizeDomain, storeResponseCookies,
  type CookieJarAdapter, type CookieOperation, type CookiePair, type SameSiteContext, type StoredCookie,
} from './jar.js'

export const COOKIES_FILE = path.join('.voiden', 'cookies.json')

export interface CookieFile {
  version: 1
  /** The project-wide off switch. */
  enabled: boolean
  environments: Record<string, StoredCookie[]>
}

/**
 * The name of the list cookies are kept under. `environment` is a named environment ("dev",
 * "staging.eu") or an env file path; a path inside the project is stored relative to it.
 */
export function cookieEnvironmentKey(projectRoot: string, profile?: string | null, environment?: string | null): string {
  let name = environment ?? ''
  if (name && path.isAbsolute(name)) name = path.relative(projectRoot, name).split(path.sep).join('/')
  return `${profile || 'default'}::${name}`
}

/** The file can be edited by hand, so anything that is not a cookie is left out. */
function readEnvironments(value: unknown): CookieFile['environments'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).map(([key, list]) => [
    key,
    (Array.isArray(list) ? list : [])
      .filter(c => typeof c?.name === 'string' && typeof c?.domain === 'string')
      .map(c => ({
        ...c,
        value: String(c.value ?? ''),
        path: typeof c.path === 'string' ? c.path : '/',
        expires: c.expires ?? null,
        // Earlier builds saved a public suffix, IP or localhost as covering subdomains, which no
        // browser allows, so such a cookie is read as the host-only cookie it always should have been.
        hostOnly: c.hostOnly === false && !canCoverSubdomains(normalizeDomain(c.domain)) ? true : c.hostOnly,
      })),
  ]))
}

export function readCookieFile(projectRoot: string): CookieFile {
  const empty: CookieFile = { version: 1, enabled: true, environments: {} }
  const filePath = path.join(projectRoot, COOKIES_FILE)
  let text: string
  try {
    text = fs.readFileSync(filePath, 'utf8')
  } catch (error: any) {
    if (error?.code === 'ENOENT') return empty
    throw error
  }
  try {
    const data = JSON.parse(text)
    return {
      version: 1,
      enabled: data?.enabled !== false,
      environments: readEnvironments(data?.environments),
    }
  } catch {
    return empty
  }
}

/**
 * The app ignores `.voiden/` in the project's .gitignore, but a project only ever used from the
 * command line has no such rule, so the folder gets its own.
 */
function keepOutOfGit(folder: string): void {
  const ignoreFile = path.join(folder, '.gitignore')
  let current: string | undefined
  try {
    current = fs.readFileSync(ignoreFile, 'utf8')
  } catch (error: any) {
    if (error?.code !== 'ENOENT') return
  }
  const lines = (current ?? '').split(/\r?\n/)
  if (lines.includes('cookies.json*')) return
  // A file created here ignores itself, so it adds nothing to `git status`.
  const added = current === undefined ? '.gitignore\ncookies.json*\n' : `${current.endsWith('\n') ? '' : '\n'}cookies.json*\n`
  fs.writeFileSync(ignoreFile, (current ?? '') + added)
}

const STALE_LOCK_MS = 5000
/** How long to wait out a refusal before treating it as a real permission problem. */
const BUSY_RETRY_MS = 1000
/** Windows answers these while an antivirus or another process holds a path for a moment. */
const BUSY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function retryWhileBusy(action: () => void): void {
  const deadline = Date.now() + BUSY_RETRY_MS
  for (;;) {
    try {
      return action()
    } catch (error: any) {
      // Elsewhere these mean what they say, and waiting would only slow the request.
      if (process.platform !== 'win32' || !BUSY_CODES.has(error?.code) || Date.now() > deadline) throw error
      pause(10)
    }
  }
}

export function writeCookieFile(projectRoot: string, data: CookieFile): void {
  const filePath = path.join(projectRoot, COOKIES_FILE)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  keepOutOfGit(path.dirname(filePath))
  const temporary = `${filePath}.${process.pid}.tmp`
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
  try {
    retryWhileBusy(() => fs.renameSync(temporary, filePath))
  } catch (error) {
    fs.rmSync(temporary, { force: true })
    throw error
  }
}

/**
 * Run a read-then-write while holding a lock, so the app and the command line writing at the same
 * moment do not drop each other's cookies.
 */
function withLock(projectRoot: string, change: () => void): void {
  const lock = path.join(projectRoot, `${COOKIES_FILE}.lock`)
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  keepOutOfGit(path.dirname(lock))
  for (;;) {
    try {
      retryWhileBusy(() => fs.mkdirSync(lock))
      break
    } catch (error: any) {
      if (error?.code !== 'EEXIST') throw error
    }
    try {
      // Left behind by a process that died mid-write.
      if (Date.now() - fs.statSync(lock).mtimeMs > STALE_LOCK_MS) fs.rmdirSync(lock)
      else pause(5)
    } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error
    }
  }
  try {
    change()
  } finally {
    fs.rmSync(lock, { recursive: true, force: true })
  }
}

/** The project-wide off switch. */
export function setCookieJarEnabled(projectRoot: string, enabled: boolean): void {
  withLock(projectRoot, () => writeCookieFile(projectRoot, { ...readCookieFile(projectRoot), enabled }))
}

/** The saved jar of one project environment. */
export class FileJar implements CookieJarAdapter {
  constructor(readonly projectRoot: string, readonly environmentKey: string) {}

  list(): StoredCookie[] {
    return (readCookieFile(this.projectRoot).environments[this.environmentKey] ?? []).filter(c => !isExpired(c))
  }

  getCookies(url: string, context?: SameSiteContext): CookiePair[] {
    return matchCookies(this.list(), url, context).map(({ name, value }) => ({ name, value }))
  }

  setCookies(url: string, setCookieHeaders: string[]): void {
    if (setCookieHeaders.length === 0) return
    this.update(cookies => storeResponseCookies(cookies, url, setCookieHeaders))
  }

  apply(operations: CookieOperation[], defaultUrl?: string): void {
    if (operations.length === 0) return
    this.update(cookies => applyCookieOperations(cookies, operations, defaultUrl))
  }

  replace(cookies: StoredCookie[]): void {
    this.update(() => cookies)
  }

  private update(change: (cookies: StoredCookie[]) => StoredCookie[]): void {
    withLock(this.projectRoot, () => {
      const data = readCookieFile(this.projectRoot)
      const next = change(data.environments[this.environmentKey] ?? [])
      if (next.length > 0) data.environments[this.environmentKey] = next
      else delete data.environments[this.environmentKey]
      writeCookieFile(this.projectRoot, data)
    })
  }
}
