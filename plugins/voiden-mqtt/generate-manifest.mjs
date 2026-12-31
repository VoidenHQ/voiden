#!/usr/bin/env node
// Copies the validated manifest into dist/ (with any local icon inlined as a
// data URL), matching the other core plugins' release layout.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'fs'
import { resolve } from 'path'

const manifest = JSON.parse(readFileSync('./manifest.json', 'utf8'))
if (!manifest.id || !manifest.version) {
  console.error('manifest.json needs at least "id" and "version"')
  process.exit(1)
}
const out = { ...manifest }

if (out.icon && !out.icon.startsWith('http') && !out.icon.startsWith('data:')) {
  const iconPath = resolve(out.icon)
  if (existsSync(iconPath)) {
    const ext = iconPath.split('.').pop().toLowerCase()
    const mime = ext === 'svg' ? 'image/svg+xml' : (ext === 'jpg' || ext === 'jpeg') ? 'image/jpeg' : `image/${ext}`
    out.icon = `data:${mime};base64,` + readFileSync(iconPath).toString('base64')
  } else {
    console.warn(`Warning: icon file not found at ${iconPath}`)
  }
}

mkdirSync('dist', { recursive: true })
writeFileSync('dist/manifest.json', JSON.stringify(out, null, 2))
console.log(`Manifest ready: ${out.id} v${out.version} → dist/manifest.json`)
