/** Windows refuses a rename or mkdir for a moment while another process holds the path. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const refuse = vi.hoisted(() => ({ renameSync: 0, mkdirSync: 0, code: 'EPERM' }))

vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const flaky = (name: 'renameSync' | 'mkdirSync') => (...args: any[]) => {
    const target = String(args[name === 'renameSync' ? 1 : 0])
    if (refuse[name] > 0 && /cookies\.json(\.lock)?$/.test(target)) {
      refuse[name]--
      throw Object.assign(new Error('busy'), { code: refuse.code })
    }
    return (real[name] as any)(...args)
  }
  const mocked = { ...real, renameSync: flaky('renameSync'), mkdirSync: flaky('mkdirSync') }
  return { ...mocked, default: mocked }
})

const { FileJar } = await import('../cookies/fileStore.js')

const folders: string[] = []
const newJar = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voiden-busy-'))
  folders.push(root)
  return new FileJar(root, 'k')
}
const set = { op: 'set' as const, name: 'n', value: '1', domain: 'a.test' }

const realPlatform = process.platform
const runningOn = (platform: string) => Object.defineProperty(process, 'platform', { value: platform })
beforeEach(() => { runningOn('win32') })

afterEach(() => {
  runningOn(realPlatform)
  Object.assign(refuse, { renameSync: 0, mkdirSync: 0, code: 'EPERM' })
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true })
})

describe('a briefly busy cookie file on Windows', () => {
  it.each(['EPERM', 'EACCES', 'EBUSY'])('retries after %s', (code) => {
    const jar = newJar()
    Object.assign(refuse, { renameSync: 3, mkdirSync: 3, code })
    jar.apply([set])
    expect(jar.list()).toHaveLength(1)
  })

  it('gives up on a refusal that does not pass, leaving no lock or temporary file', () => {
    const jar = newJar()
    refuse.renameSync = Infinity
    expect(() => jar.apply([set])).toThrow('busy')
    expect(fs.readdirSync(path.join(jar.projectRoot, '.voiden'))).toEqual(['.gitignore'])
  })

  it('does not wait on other systems, where a refusal is permanent', () => {
    runningOn('linux')
    const jar = newJar()
    refuse.renameSync = 1
    expect(() => jar.apply([set])).toThrow('busy')
  })
})
