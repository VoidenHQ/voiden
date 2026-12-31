#!/usr/bin/env node
// Builds src/main-process.ts into dist/<id>-main.cjs, which Voiden require()s
// in the Electron main process. mqtt and its dependencies are bundled in;
// electron, Node built-ins and the SDK are provided by the host.
import { build } from 'esbuild'
import { existsSync, readFileSync } from 'fs'

const manifest = JSON.parse(readFileSync('./manifest.json', 'utf8'))
const pluginId = manifest.id
const entry = './src/main-process.ts'

if (!existsSync(entry)) {
  console.log('No main-process.ts found — skipping')
  process.exit(0)
}

await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: `dist/${pluginId}-main.cjs`,
  external: ['electron', 'node:*', '@voiden/sdk'],
  minify: true,
  logLevel: 'info',
})
console.log(`Built dist/${pluginId}-main.cjs`)
