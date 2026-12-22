import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@voiden/executors', () => ({
  requestOrchestrator: { clear: vi.fn() },
  hookRegistry: { clearAll: vi.fn() },
}))

vi.mock('../headlessContext.js', () => ({
  createHeadlessPluginContext: vi.fn(),
}))

vi.mock('../blockSchemaRegistry.js', () => ({
  clearSchemas: vi.fn(),
}))

vi.mock('../requestContainerRegistry.js', () => ({
  clearRequestContainers: vi.fn(),
}))

vi.mock('../toolRegistry.js', () => ({
  clearToolProviders: vi.fn(),
}))

vi.mock('../mcpToolCapability.js', () => ({
  clearMcpToolCapabilityProvider: vi.fn(),
}))

vi.mock('../plugins/registry.js', () => ({
  getCorePlugins: vi.fn(async () => [{ name: 'voiden-mcp-client' }]),
  hasCoreRunner: vi.fn(() => false),
  getCoreRunnerImportUrl: vi.fn(),
  getCoreRunnerPath: vi.fn(),
}))

vi.mock('../plugins/community.js', () => ({
  fetchCommunityPlugins: vi.fn(async () => []),
  findCommunityPlugin: vi.fn(),
  hasCommunityRunner: vi.fn(() => false),
  getCommunityRunnerImportUrl: vi.fn(),
}))

vi.mock('../plugins/store.js', () => ({
  readStore: vi.fn(() => ({ installedPlugins: {} })),
  setPluginVersion: vi.fn(),
}))

import { loadEnabledPlugins } from '../plugins/loader.js'

describe('loadEnabledPlugins', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('writes missing-runner warnings to stderr (console.warn) and never stdout (console.log)', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const loaded = await loadEnabledPlugins(true, new Set())

    expect(loaded).toEqual([])
    expect(logSpy).not.toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(warnSpy.mock.calls[0][0]).toContain('[plugins] "voiden-mcp-client" not installed')
  })

  it('writes skipped-plugin diagnostics to stderr when verbose', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await loadEnabledPlugins(true, new Set(['voiden-mcp-client']))

    expect(logSpy).not.toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(warnSpy.mock.calls[0][0]).toContain('Skipping plugin (--no-scripts): voiden-mcp-client')
  })
})
