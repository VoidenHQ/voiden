#!/usr/bin/env node
// Packages dist/ into an installable .zip for
// Extensions → ⋯ → Install from file.
import { readFileSync, existsSync, mkdirSync, copyFileSync, rmSync, writeFileSync } from 'fs'
import { execSync } from 'child_process'
import { join, resolve } from 'path'

const manifest = JSON.parse(readFileSync('./manifest.json', 'utf8'))
const pluginId = manifest.id

if (!existsSync(`dist/${pluginId}.js`)) {
  console.error(`\n  Error: dist/${pluginId}.js not found. Run \`npm run build\` first.\n`)
  process.exit(1)
}

const staging = resolve('dist/__staging__')
rmSync(staging, { recursive: true, force: true })
mkdirSync(staging, { recursive: true })

copyFileSync(`dist/${pluginId}.js`, join(staging, `${pluginId}.js`))
copyFileSync('manifest.json', join(staging, 'manifest.json'))
if (existsSync('./changelog.json')) copyFileSync('./changelog.json', join(staging, 'changelog.json'))
if (existsSync('./src/skill.md')) copyFileSync('./src/skill.md', join(staging, 'skill.md'))
if (existsSync(`dist/${pluginId}-main.cjs`)) copyFileSync(`dist/${pluginId}-main.cjs`, join(staging, `${pluginId}-main.cjs`))

const outZip = resolve(`dist/${pluginId}.zip`)
rmSync(outZip, { force: true })
try {
  execSync(`zip -r "${outZip}" .`, { cwd: staging, stdio: 'inherit' })
} catch {
  console.error('\n  Error: zip command failed. Make sure zip is installed.\n')
  process.exit(1)
} finally {
  rmSync(staging, { recursive: true, force: true })
}

const sizeKb = (readFileSync(outZip).length / 1024).toFixed(1)
console.log(`\n  ✓ dist/${pluginId}.zip  (${sizeKb} kB)\n`)
