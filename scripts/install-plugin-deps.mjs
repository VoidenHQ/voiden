#!/usr/bin/env node
/**
 * Installs one plugin's own dependencies. Used by cleanup.sh and cleanup.bat.
 *
 *   node scripts/install-plugin-deps.mjs <plugin dir>
 *
 * Installs exactly what the plugin's package-lock.json records, so a release doesn't pick up a
 * dependency version nobody has seen. Only a plugin whose lockfile is missing or out of date is
 * installed without it, with a warning. Any other failure (a package that doesn't match its
 * recorded hash, for example) exits 1 and is never retried without the lockfile.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] ?? '');
if (!process.argv[2] || !existsSync(path.join(dir, 'package.json'))) {
  console.error('Usage: node scripts/install-plugin-deps.mjs <plugin dir>');
  process.exit(1);
}

// One command string with a shell: npm is a .cmd file on Windows. Nothing here comes from input.
const npm = (args) => {
  const result = spawnSync(`npm ${args} --no-audit --no-fund --loglevel=error`, {
    cwd: dir,
    shell: true,
    encoding: 'utf8',
  });
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() };
};
// npm's code for "no lockfile" and "lockfile doesn't match package.json".
const lockfileUnusable = (result) => !result.ok && /\bEUSAGE\b/.test(result.output);

let result = npm('ci');
// Lockfiles written with --legacy-peer-deps leave out peer dependencies, which `npm ci` rejects.
if (lockfileUnusable(result)) result = npm('ci --legacy-peer-deps');

if (lockfileUnusable(result)) {
  const reason = existsSync(path.join(dir, 'package-lock.json')) ? 'package-lock.json is out of date' : 'no package-lock.json';
  const message = `${path.basename(dir)}: ${reason}, installing unlocked dependency versions`;
  // GitHub only reads ::warning:: at the start of a line.
  console.log(process.env.GITHUB_ACTIONS ? `\n::warning::${message}` : `(${message})`);
  result = npm('install --no-package-lock');
}

if (!result.ok) {
  // A partial install would look finished to the next run.
  rmSync(path.join(dir, 'node_modules'), { recursive: true, force: true });
  console.error(result.output);
  process.exit(1);
}
