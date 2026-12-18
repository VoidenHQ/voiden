import { describe, it, expect, afterEach } from 'vitest'
import { executeRequestPipeline } from '../pipeline/executor.js'
import { hookRegistry } from '../pipeline/HookRegistry.js'
import { PipelineStage } from '../pipeline/types.js'

afterEach(() => hookRegistry.unregisterExtension('test-capture'))

describe('post-processing hook context', () => {
  it("passes the adapter's replaceVariables, so plugins can resolve {{...}} without window.electron", async () => {
    let captured: any
    hookRegistry.registerHook('test-capture', PipelineStage.PostProcessing, ctx => { captured = ctx })

    const ipcAdapter = {
      request: {
        sendSecure: async () => ({ status: 200, statusText: 'OK', headers: [['content-type', 'application/json']], body: '{}' }),
      },
      env: { replaceVariables: async (text: string) => text.replace('{{data.code}}', '201') },
    }

    await executeRequestPipeline(
      { method: 'GET', url: 'http://localhost/x', headers: [], queryParams: [], pathParams: [] } as any,
      ipcAdapter,
      { getJSON: () => ({ type: 'doc', content: [] }) },
    )

    expect(typeof captured?.replaceVariables).toBe('function')
    await expect(captured.replaceVariables('{{data.code}}')).resolves.toBe('201')
  })
})
