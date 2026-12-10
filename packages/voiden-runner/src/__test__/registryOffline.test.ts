import { EventEmitter } from 'events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ home: '' }))

vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => state.home }))
// No network: every request fails the way an unreachable host does.
vi.mock('https', () => ({
  get: () => {
    const req: any = new EventEmitter()
    req.setTimeout = () => req
    req.destroy = () => req
    setImmediate(() => req.emit('error', Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })))
    return req
  },
}))

const entry = (id: string) => ({ type: 'core', id, name: id, version: '1.0.0', repo: `x/${id}`, hasRunner: true })

describe('getRegistry without a network', () => {
  let bundled: string
  let getRegistry: typeof import('../plugins/registryCache.js').getRegistry

  beforeEach(async () => {
    state.home = mkdtempSync(join(tmpdir(), 'voiden-home-'))
    bundled = mkdtempSync(join(tmpdir(), 'voiden-bundled-'))
    vi.resetModules()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    ;(await import('../plugins/bundledRunners.js')).setBundledRunnersDirs([bundled])
    ;({ getRegistry } = await import('../plugins/registryCache.js'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(state.home, { recursive: true, force: true })
    rmSync(bundled, { recursive: true, force: true })
  })

  const cachePath = () => join(state.home, '.voiden', 'registry-cache.json')

  it('uses the bundled snapshot on a first run, without caching it as a real fetch', async () => {
    writeFileSync(join(bundled, 'registry.json'), JSON.stringify([entry('bundled')]))
    expect((await getRegistry()).map((p) => p.id)).toEqual(['bundled'])
    expect(existsSync(cachePath())).toBe(false)
  })

  it('prefers a stale downloaded copy over the snapshot', async () => {
    writeFileSync(join(bundled, 'registry.json'), JSON.stringify([entry('bundled')]))
    mkdirSync(join(state.home, '.voiden'))
    writeFileSync(cachePath(), JSON.stringify({ fetchedAt: 0, entries: [entry('downloaded')] }))
    expect((await getRegistry()).map((p) => p.id)).toEqual(['downloaded'])
  })

  it('still reports the error when there is nothing to fall back to', async () => {
    await expect(getRegistry()).rejects.toThrow('ENOTFOUND')
  })
})
