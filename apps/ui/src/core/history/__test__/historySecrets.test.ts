import { describe, it, expect, beforeEach } from 'vitest';
import { initHistoryContext, preProcessingHistoryHook, postProcessingHistoryHook } from '../pipelineHooks';
import { historyAdapterRegistry } from '../adapterRegistry';

const SECRET = 'real_secret_token_12345';
const vars: Record<string, string> = { MY_TOKEN: SECRET, 'process.session': 'session/secret+value' };
const resolve = (text: string) => text.replace(/\{\{(.+?)\}\}/g, (m, k) => vars[k] ?? m);

describe('history does not persist resolved variable values', () => {
  let written: Map<string, string>;

  beforeEach(() => {
    written = new Map();
    historyAdapterRegistry.clear();
    (globalThis as any).window = {
      electron: {
        files: {
          getDirectoryExist: async () => true,
          createDirectory: async () => {},
          read: async (p: string) => written.get(p) ?? null,
          write: async (p: string, c: string) => { written.set(p, c); },
        },
        utils: { pathJoin: async (...parts: string[]) => parts.join('/') },
        git: { updateGitignore: async () => {} },
        variables: { readMerged: async () => ({ session: vars['process.session'] }) },
        env: {
          replaceVariables: async (t: string) => resolve(t),
          load: async () => ({ activeEnv: 'staging', activeProfile: null, data: {}, displayNames: {} }),
        },
        userSettings: { get: async () => ({ history: { enabled: true, retention_days: 7 } }) },
      },
    };
    initHistoryContext(async () => '/project', async () => {});
  });

  const run = async () => {
    const context = {
      editor: { storage: { source: '/project/get-user.void', gitRevision: { commit: 'abc' } } },
      requestState: {
        method: 'POST',
        url: 'https://example.com/get?s={{process.session}}',
        headers: [{ key: 'Authorization', value: 'Bearer {{MY_TOKEN}}' }],
        body: '{"token":"{{MY_TOKEN}}"}',
      },
      responseState: {
        protocol: 'http',
        status: 200,
        headers: [{ key: 'x-echo', value: SECRET }],
        body: { youSent: `Bearer ${SECRET}`, query: encodeURIComponent(vars['process.session']) },
      },
    };
    await preProcessingHistoryHook(context);
    await postProcessingHistoryHook(context);
    return [...written.values()].join('\n');
  };

  it('built-in entry builder', async () => {
    const saved = await run();
    expect(saved).not.toContain(SECRET);
    expect(saved).not.toContain('session/secret+value');
    expect(saved).not.toContain(encodeURIComponent('session/secret+value'));
    const entry = JSON.parse(saved).entries[0];
    expect(entry.request.headers[0].value).toBe('Bearer {{MY_TOKEN}}');
    expect(entry.request.body).toBe('{"token":"{{MY_TOKEN}}"}');
    expect(entry.response.headers[0].value).toBe('{{MY_TOKEN}}');
  });

  it('saves the name of the active environment, and no values from it', async () => {
    const saved = await run();
    expect(JSON.parse(saved).entries[0].env).toEqual({ name: 'staging', profile: 'default' });
  });

  it('plugin adapter that resolves variables itself', async () => {
    historyAdapterRegistry.register({
      pluginId: 'fake',
      canHandle: () => true,
      captureEntry: async (ctx: any) => {
        const state = {
          method: 'POST',
          url: resolve(ctx.requestState.url),
          headers: [{ key: 'Authorization', value: resolve(ctx.requestState.headers[0].value) }],
        };
        return {
          meta: { label: `POST ${state.url}` },
          requestState: state,
          responseState: { body: JSON.stringify(ctx.responseState.body) },
          request: state,
        };
      },
    } as any);
    const saved = await run();
    expect(saved).not.toContain(SECRET);
    expect(saved).not.toContain('session/secret+value');
    expect(JSON.parse(saved).entries[0].requestState.headers[0].value).toBe('Bearer {{MY_TOKEN}}');
  });
});
