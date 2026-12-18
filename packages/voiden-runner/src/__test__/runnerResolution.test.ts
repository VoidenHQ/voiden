import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ home: '' }))
vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => state.home }))

const ID = 'voiden-scripting'

describe('choosing between a downloaded and a bundled runner', () => {
  let bundled: string
  let registry: typeof import('../plugins/registry.js')

  const cachePath = () => join(state.home, '.voiden', 'extensions', ID, 'runner.js')
  const bundledPath = () => join(bundled, `${ID}-runner.js`)

  function setup({ bundledVersion, cachedVersion }: { bundledVersion?: string; cachedVersion?: string | null }) {
    writeFileSync(bundledPath(), 'module.exports = {}')
    if (bundledVersion) writeFileSync(join(bundled, 'versions.json'), JSON.stringify({ [ID]: bundledVersion }))
    if (cachedVersion !== undefined) {
      mkdirSync(join(state.home, '.voiden', 'extensions', ID), { recursive: true })
      writeFileSync(cachePath(), 'module.exports = {}')
      const record = { name: ID, enabled: true, installedAt: '2026-01-01T00:00:00.000Z', uninstalled: false, ...(cachedVersion ? { version: cachedVersion } : {}) }
      writeFileSync(join(state.home, '.voiden', 'plugins.json'), JSON.stringify({ installedPlugins: { [ID]: record } }))
    }
  }

  beforeEach(async () => {
    state.home = mkdtempSync(join(tmpdir(), 'voiden-home-'))
    bundled = mkdtempSync(join(tmpdir(), 'voiden-bundled-'))
    vi.resetModules()
    ;(await import('../plugins/bundledRunners.js')).setBundledRunnersDirs([bundled])
    registry = await import('../plugins/registry.js')
  })

  afterEach(() => {
    rmSync(state.home, { recursive: true, force: true })
    rmSync(bundled, { recursive: true, force: true })
  })

  it('uses the bundled runner when the download is older', () => {
    setup({ bundledVersion: '1.2.0', cachedVersion: '1.1.11' })
    expect(registry.getCoreRunnerImportUrl(ID)).toBe(pathToFileURL(bundledPath()).href)
    expect(registry.getCoreRunnerVersion(ID)).toBe('1.2.0')
  })

  it('uses the download when it is newer, so plugin update still works', () => {
    setup({ bundledVersion: '1.2.0', cachedVersion: '1.3.0' })
    expect(registry.getCoreRunnerImportUrl(ID)).toBe(pathToFileURL(cachePath()).href)
    expect(registry.getCoreRunnerVersion(ID)).toBe('1.3.0')
  })

  it('uses the download when both are the same version', () => {
    setup({ bundledVersion: '1.2.0', cachedVersion: '1.2.0' })
    expect(registry.getCoreRunnerImportUrl(ID)).toBe(pathToFileURL(cachePath()).href)
  })

  it('uses the bundled runner when the download has no recorded version', () => {
    setup({ bundledVersion: '1.2.0', cachedVersion: null })
    expect(registry.getCoreRunnerImportUrl(ID)).toBe(pathToFileURL(bundledPath()).href)
  })

  it('uses the bundled runner when nothing was downloaded', () => {
    setup({ bundledVersion: '1.2.0' })
    expect(registry.getCoreRunnerImportUrl(ID)).toBe(pathToFileURL(bundledPath()).href)
    expect(registry.getCoreRunnerVersion(ID)).toBe('1.2.0')
  })
})
