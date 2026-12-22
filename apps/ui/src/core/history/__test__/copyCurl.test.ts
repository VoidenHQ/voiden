import { describe, it, expect, beforeEach } from 'vitest';
import { buildCopyCurl } from '../copyCurl';
import type { HistoryEntry } from '../types';

const entry = (request: any, env?: any): HistoryEntry =>
  ({ id: '1', timestamp: 1, env, request: { method: 'POST', headers: [], ...request } }) as HistoryEntry;
const build = (e: HistoryEntry) => buildCopyCurl(e, '/project', '/project/a.void');

describe('buildCopyCurl', () => {
  let envs: Record<string, Record<string, string>>;
  const active = 'prod';

  beforeEach(() => {
    envs = {
      staging: { BASE: 'https://staging.test', TOKEN: 'staging-token', JS: '{"a":"b c"}', USER: 'alice', PASS: 'p:w' },
      prod: { BASE: 'https://prod.test', TOKEN: 'prod-token' },
    };
    (globalThis as any).window = {
      electron: {
        env: {
          load: async () => ({ activeEnv: active, activeProfile: null, data: envs, displayNames: {} }),
          getYamlTrees: async () => ({ public: {}, private: {} }),
          replaceVariables: async (t: string, _file?: string, env?: { name: string }) =>
            t.replace(/\{\{(.+?)\}\}/g, (m, k) => envs[env?.name ?? active][k] ?? m),
        },
      },
    };
  });

  const staging = { name: 'staging', profile: 'default' };

  it("uses the entry's environment, not the active one", async () => {
    const { curl } = await build(entry({ url: '{{BASE}}/x', headers: [{ key: 'Authorization', value: 'Bearer {{TOKEN}}' }] }, staging));
    expect(curl).toContain('"https://staging.test/x"');
    expect(curl).toContain('Bearer staging-token');
    expect(curl).not.toContain('prod');
  });

  it('uses the active environment for an entry without one', async () => {
    const { curl } = await build(entry({ url: '{{BASE}}/x' }));
    expect(curl).toContain('"https://prod.test/x"');
  });

  it('leaves names in place, and says so, when the environment no longer exists', async () => {
    const { curl, missingEnvironment } = await build(entry({ url: '{{BASE}}/x' }, { name: 'gone', profile: 'default', label: 'Gone' }));
    expect(curl).toContain('"{{BASE}}/x"');
    expect(missingEnvironment).toBe('Gone');
  });

  it('escapes quotes in a value', async () => {
    const { curl } = await build(entry({ url: 'https://a.test', body: '{{JS}}' }, staging));
    expect(curl).toContain(String.raw`-d "{\"a\":\"b c\"}"`);
  });

  it('fills in Basic auth saved as variable names', async () => {
    const { curl } = await build(
      entry({ url: 'https://a.test', headers: [{ key: 'Authorization', value: `Basic ${btoa('{{USER}}:{{PASS}}')}` }] }, staging),
    );
    expect(curl).toContain(`Basic ${btoa('alice:p:w')}`);
  });
});
