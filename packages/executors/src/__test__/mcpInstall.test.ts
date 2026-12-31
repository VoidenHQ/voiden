/** Registering in .mcp.json must never lose the servers the user already has there. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getMcpStatus,
  installMcpIntegration,
  isClaudeMcpRegistered,
  registerClaudeMcpServer,
  unregisterClaudeMcpServer,
} from '../mcpInstall.js'

const BOM = '\uFEFF'
const github = { command: 'npx', args: ['-y', 'github-mcp'] }
const voiden = { command: 'voiden', args: ['mcp-stdio', '/project'] }
const withGithub = JSON.stringify({ mcpServers: { github }, other: 1 }, null, 2)

let root: string
let home: string
let project: string
let configPath: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'voiden-mcp-install-'))
  home = path.join(root, 'home')
  project = path.join(root, 'project')
  configPath = path.join(project, '.mcp.json')
  fs.mkdirSync(home)
  fs.mkdirSync(path.join(project, '.git'), { recursive: true })
  // os.homedir() reads HOME, or USERPROFILE on Windows.
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  expect(os.homedir()).toBe(home)
})

afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

const write = (content: string) => fs.writeFileSync(configPath, content, 'utf-8')
const readConfig = () => JSON.parse(fs.readFileSync(configPath, 'utf-8'))

const invalidJson: [string, string][] = [
  ['a trailing comma', '{ "mcpServers": { "github": { "command": "npx" }, } }'],
  ['a comment', '{\n  // my servers\n  "mcpServers": { "github": { "command": "npx" } }\n}'],
  ['a BOM and a trailing comma', `${BOM}{ "mcpServers": { "github": { "command": "npx" }, } }`],
]
const wrongShape: [string, string][] = [
  ['mcpServers as an array', '{ "mcpServers": [{ "name": "github" }] }'],
  ['mcpServers as a string', '{ "mcpServers": "github" }'],
  ['mcpServers as null', '{ "mcpServers": null }'],
  ['a top-level array', '[{ "name": "github" }]'],
  ['a top-level null', 'null'],
]

describe('registerClaudeMcpServer', () => {
  it('keeps the other servers and settings', () => {
    write(withGithub)
    registerClaudeMcpServer(project, voiden)
    expect(readConfig()).toEqual({ mcpServers: { github, 'voiden-mcp': voiden }, other: 1 })
  })

  it('keeps the other servers when the file starts with a BOM', () => {
    write(BOM + withGithub)
    registerClaudeMcpServer(project, voiden)
    expect(readConfig()).toEqual({ mcpServers: { github, 'voiden-mcp': voiden }, other: 1 })
  })

  it.each([
    ['missing', null],
    ['empty', ''],
    ['only whitespace', ' \n'],
    ['only a BOM', BOM],
    ['an object without mcpServers', '{}'],
  ])('creates the entry when the file is %s', (_name, content) => {
    if (content !== null) write(content)
    registerClaudeMcpServer(project, voiden)
    expect(readConfig()).toEqual({ mcpServers: { 'voiden-mcp': voiden } })
  })

  it.each(invalidJson)('says the JSON is invalid, and where, for %s', (_name, content) => {
    write(content)
    expect(() => registerClaudeMcpServer(project, voiden)).toThrow(
      `.mcp.json has invalid JSON. Fix it and try again: ${configPath}`,
    )
  })

  it.each(wrongShape)('names the file for %s', (_name, content) => {
    write(content)
    expect(() => registerClaudeMcpServer(project, voiden)).toThrow(`Fix it and try again: ${configPath}`)
  })
})

describe.each([...invalidJson, ...wrongShape])('an unusable .mcp.json: %s', (_name, content) => {
  let before: Buffer

  beforeEach(() => {
    write(content)
    before = fs.readFileSync(configPath)
  })

  const expectUnchanged = () => expect(fs.readFileSync(configPath).equals(before)).toBe(true)

  it('installs nothing at all', () => {
    expect(() => installMcpIntegration(project, { claude: true, codex: true }, '# skill', voiden)).toThrow(configPath)
    expectUnchanged()
    expect(fs.readdirSync(home)).toEqual([])
    expect(fs.readdirSync(project).sort()).toEqual(['.git', '.mcp.json'])
  })

  it('is left alone by unregister, and reported as not registered', () => {
    expect(() => unregisterClaudeMcpServer(project)).not.toThrow()
    expectUnchanged()
    expect(isClaudeMcpRegistered(project)).toBe(false)
    expect(getMcpStatus(project).claude.serverRegistered).toBe(false)
  })
})

describe('a registered .mcp.json that starts with a BOM', () => {
  beforeEach(() => write(BOM + JSON.stringify({ mcpServers: { github, 'voiden-mcp': voiden } })))

  it('is reported as registered', () => {
    expect(isClaudeMcpRegistered(project)).toBe(true)
  })

  it('can be unregistered, keeping the other servers', () => {
    unregisterClaudeMcpServer(project)
    expect(readConfig()).toEqual({ mcpServers: { github } })
  })
})
