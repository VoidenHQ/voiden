import { execFile } from "node:child_process";
import * as path from "node:path";

/** Which version of a file a request ran from, so its history entry can say which commit it was (#641). */
export interface FileRevision {
  /** Full hash of the last commit that changed the file */
  commit: string;
  /** The same commit, abbreviated the way git shows it */
  shortHash: string;
  /** First line of that commit's message */
  subject: string;
  /** True when the file has changes that are not committed yet (staged or not) */
  dirty: boolean;
}

// Stops a stuck git (a network drive, a hung credential helper) instead of leaving it running.
const GIT_TIMEOUT_MS = 10_000;

const git = (cwd: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    // --literal-pathspecs: a file named like `:(glob)*` is still just that file.
    execFile("git", ["--literal-pathspecs", ...args], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
  });

/**
 * Finding the last commit that changed a file walks history, which can take a while in a
 * large repository. For a given HEAD the answer never changes, so it is kept per HEAD + file.
 */
const MAX_CACHED = 500;
type LastChange = Omit<FileRevision, "dirty">;
const lastChangeCache = new Map<string, LastChange | null>();

async function lastChange(cwd: string, name: string, head: string, filePath: string): Promise<LastChange | null> {
  const key = `${head}\0${filePath}`;
  const cached = lastChangeCache.get(key);
  if (cached !== undefined) return cached;
  // --no-show-signature: with log.showSignature set, signature checks would be printed before the commit.
  const out = await git(cwd, ["log", "-1", "--no-show-signature", "--format=%H%x00%h%x00%s", head, "--", name]);
  const [commit, shortHash = "", subject = ""] = out.trim().split("\0");
  const change = commit ? { commit, shortHash, subject } : null;
  if (lastChangeCache.size >= MAX_CACHED) lastChangeCache.delete(lastChangeCache.keys().next().value!);
  lastChangeCache.set(key, change);
  return change;
}

/**
 * The last commit that changed `filePath` (an absolute path) and whether the file differs from it,
 * in the file's own repository. That commit is the file's version: the file at HEAD is identical
 * to it, so it stays the same while unrelated commits land. Null when the file is not in a Git
 * repository, is ignored, or has never been committed.
 */
export async function readFileRevision(filePath: string): Promise<FileRevision | null> {
  if (typeof filePath !== "string" || !path.isAbsolute(filePath)) return null;
  const cwd = path.dirname(filePath);
  const name = path.basename(filePath);
  try {
    const [head, status] = await Promise.all([
      git(cwd, ["rev-parse", "--verify", "HEAD"]),
      // --no-optional-locks: don't take index.lock, which would race Source Control's own git calls.
      git(cwd, ["--no-optional-locks", "status", "--porcelain", "--", name]),
    ]);
    const change = await lastChange(cwd, name, head.trim(), filePath);
    return change && { ...change, dirty: status.trim() !== "" };
  } catch {
    // Not a repository, no commits yet, or git is missing.
    return null;
  }
}
