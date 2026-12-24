#!/usr/bin/env node
/**
 * Type checks the UI and fails only on new errors.
 *
 *   node scripts/check-ui-types.mjs            compare with apps/ui/type-errors.json
 *   node scripts/check-ui-types.mjs --update   write the current counts to that file
 *
 * The UI has type errors from before CI ran this check. apps/ui/type-errors.json records how many
 * each file has; a file may not go above its number. Lower the numbers as errors are fixed, and
 * delete this script once the file is empty.
 *
 * The UI's types come partly from the packages, so build those first (see test.yml).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineFile = path.join(root, 'apps/ui/type-errors.json');
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');

const run = spawnSync(process.execPath, [tsc, '--noEmit', '--pretty', 'false', '-p', path.join(root, 'tsconfig.json')], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});

const byFile = {};
const other = [];
for (const line of run.stdout.split(/\r?\n/)) {
  const match = line.match(/^(.+?)\(\d+,\d+\): error TS\d+/);
  if (match) (byFile[match[1].replaceAll('\\', '/')] ??= []).push(line);
  else if (/^error TS\d+/.test(line)) other.push(line);
}
const total = Object.values(byFile).flat().length;

// A bad config or a crash must not look like "no errors".
if (other.length > 0 || run.error || (run.status !== 0 && total === 0)) {
  console.error(other.join('\n') || run.error?.message || run.stderr || `tsc exited with ${run.status}`);
  process.exit(1);
}

if (process.argv.includes('--update')) {
  const counts = Object.fromEntries(Object.keys(byFile).sort().map((file) => [file, byFile[file].length]));
  writeFileSync(baselineFile, `${JSON.stringify(counts, null, 2)}\n`);
  console.log(`Recorded ${total} type errors in ${Object.keys(counts).length} files.`);
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
const worse = Object.keys(byFile).filter((file) => byFile[file].length > (baseline[file] ?? 0));
if (worse.length > 0) {
  for (const file of worse) {
    console.error(`\n${file}: ${byFile[file].length} type errors, ${baseline[file] ?? 0} allowed`);
    console.error(byFile[file].join('\n'));
  }
  console.error('\nThis change adds type errors to the files above. The lists include older errors in the same files.');
  process.exit(1);
}

const better = Object.keys(baseline).some((file) => (byFile[file]?.length ?? 0) < baseline[file]);
console.log(`No new type errors (${total} known).`);
if (better) console.log('Some were fixed: run `yarn typecheck:ui --update` to lower the recorded numbers.');
