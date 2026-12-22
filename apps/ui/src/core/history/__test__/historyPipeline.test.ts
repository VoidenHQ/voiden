import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/core/editors/voiden/utils/expandLinkedBlocks', () => ({
  expandLinkedBlocksInDoc: vi.fn(async (doc: unknown) => doc),
}));

import { hookRegistry, PipelineStage } from '@/core/request-engine/pipeline';
import { prepareSecureRequestState } from '@/core/request-engine/sendRequestHybrid';
import { initHistoryContext, registerHistoryHooks, nameSessionValues } from '../pipelineHooks';
import { historyAdapterRegistry } from '../adapterRegistry';

const FILE = '/project/folder/a.void';

// Runs requests through the real pipeline, so history sees what the app really gives it:
// auth headers already built and {{process.*}} already filled in.
describe('history entries saved from the real pipeline', () => {
  let written: Map<string, string>;
  let envs: Record<string, Record<string, string>>;
  let folderEnv: Record<string, string>;
  let processVars: Record<string, unknown>;
  let activeEnv: string;

  const lookup = (text: string, file?: string) =>
    text.replace(/\{\{([^}]+)\}\}/g, (match, key: string) => {
      const value = { ...envs[activeEnv], ...(file ? folderEnv : {}) }[key.trim()];
      return value ?? match;
    });

  beforeEach(() => {
    written = new Map();
    envs = { staging: {}, prod: {} };
    folderEnv = {};
    processVars = {};
    activeEnv = 'staging';
    historyAdapterRegistry.clear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    (globalThis as any).window.electron = {
      files: {
        getDirectoryExist: async () => true,
        createDirectory: async () => {},
        read: async (p: string) => written.get(p) ?? null,
        write: async (p: string, c: string) => { written.set(p, c); },
        hash: async () => ({ exists: true, hash: 'h', size: 1 }),
      },
      utils: { pathJoin: async (...parts: string[]) => parts.join('/') },
      git: { updateGitignore: async () => {} },
      variables: { readMerged: async () => processVars },
      env: {
        replaceVariables: async (t: string, file?: string) => lookup(t, file),
        load: async () => ({ activeEnv, activeProfile: null, data: envs, displayNames: {} }),
      },
      userSettings: { get: async () => ({ history: { enabled: true, retention_days: 7 } }) },
    };
    initHistoryContext(async () => '/project', async () => {});
    registerHistoryHooks(hookRegistry);
  });

  afterEach(() => {
    hookRegistry.unregisterExtension('core-history');
    vi.restoreAllMocks();
  });

  const run = async (request: any, response: any = {}, whileSending: () => void = () => {}) => {
    const editor: any = { storage: { source: FILE, gitRevision: { commit: 'abc' } } };
    const { requestState, metadata } = await prepareSecureRequestState(
      { protocolType: 'rest', method: 'POST', url: 'https://a.test/', headers: [], params: [], ...request },
      editor,
      FILE,
    );
    whileSending();
    await hookRegistry.executeHooks(PipelineStage.PostProcessing, {
      requestState,
      responseState: { protocol: 'http', status: 200, headers: [], body: 'ok', ...response },
      metadata,
    });
    const saved = [...written.values()].join('\n');
    return { saved, entry: JSON.parse(saved).entries[0] };
  };
  const header = (value: string) => [{ key: 'X-Value', value, enabled: true }];

  it('keeps the names of runtime variables', async () => {
    processVars = { session: 'process-secret-1' };
    const { saved, entry } = await run({ headers: header('Bearer {{process.session}}') });
    expect(saved).not.toContain('process-secret-1');
    expect(entry.request.headers[0].value).toBe('Bearer {{process.session}}');
  });

  it('hides the value that was sent when the request itself changes the variable', async () => {
    processVars = { refresh: 'old-refresh-token' };
    const { saved } = await run(
      { body: '{"t":"{{process.refresh}}"}', content_type: 'application/json' },
      {},
      () => { processVars = { refresh: 'new-refresh-token' }; },
    );
    expect(saved).not.toContain('old-refresh-token');
  });

  it('saves Basic auth as its variable names', async () => {
    envs.staging = { USER: 'alice@corp', PASS: 'basic-secret-1' };
    const { saved, entry } = await run({
      auth: { enabled: true, type: 'basic-auth', config: { username: '{{USER}}', password: '{{PASS}}' } },
    });
    expect(saved).not.toContain(btoa('alice@corp:basic-secret-1'));
    const [, encoded] = entry.request.headers[0].value.split(' ');
    // The cURL importer decodes this into an auth block, so a replay resolves the names.
    expect(atob(encoded)).toBe('{{USER}}:{{PASS}}');
  });

  it('leaves Basic auth without variables alone', async () => {
    const { entry } = await run({
      auth: { enabled: true, type: 'basic-auth', config: { username: 'alice', password: 'typed-in' } },
    });
    expect(entry.request.headers[0].value).toBe(`Basic ${btoa('alice:typed-in')}`);
  });

  it('keeps the names of variables used for an OAuth 2 token', async () => {
    envs.staging = { ACCESS: 'oauth-secret-1' };
    const { saved, entry } = await run({
      auth: { enabled: true, type: 'oauth2', config: { accessToken: '{{ACCESS}}' } },
    });
    expect(saved).not.toContain('oauth-secret-1');
    expect(entry.request.headers[0].value).toBe('Bearer {{ACCESS}}');
  });

  it('does not save the environment value a folder .env overrides', async () => {
    envs.staging = { TOKEN: 'env-secret-value' };
    folderEnv = { TOKEN: 'folder-secret-value' };
    const { saved, entry } = await run({ headers: header('{{TOKEN}}') }, { body: 'folder-secret-value' });
    expect(saved).not.toMatch(/env-secret-value|folder-secret-value/);
    expect(entry.request.headers[0].value).toBe('{{TOKEN}}');
  });

  it('records the environment and values from when the request was sent', async () => {
    envs = { staging: { TOKEN: 'staging-secret' }, prod: { TOKEN: 'prod-secret' } };
    const { saved, entry } = await run(
      { headers: header('{{TOKEN}}') },
      { body: 'staging-secret' },
      () => { activeEnv = 'prod'; },
    );
    expect(entry.env.name).toBe('staging');
    expect(saved).not.toMatch(/staging-secret|prod-secret/);
  });

  it('does not change longer values that contain a variable value', async () => {
    envs.staging = { USER_ID: '100200' };
    const { entry } = await run(
      { url: 'https://a.test/{{USER_ID}}/1002003' },
      { body: { order: '1002003', owner: '100200' } },
    );
    expect(entry.request.url).toBe('https://a.test/{{USER_ID}}/1002003');
    expect(JSON.parse(entry.response.body)).toEqual({ order: '1002003', owner: '{{USER_ID}}' });
  });

  it('keeps a JSON response valid when a number equals a variable value', async () => {
    envs.staging = { USER_ID: '100200' };
    const { entry } = await run({ url: 'https://a.test/{{USER_ID}}' }, { body: { id: 100200, list: [100200] } });
    expect(JSON.parse(entry.response.body)).toEqual({ id: 100200, list: [100200] });
  });

  it('does not replace text inside a placeholder', async () => {
    envs.staging = { my_key_name: 'secret-value-1', OTHER: 'my_key_name' };
    const { entry } = await run({ headers: header('{{my_key_name}} {{OTHER}}') }, { body: 'secret-value-1 my_key_name' });
    expect(entry.request.headers[0].value).toBe('{{my_key_name}} {{OTHER}}');
    expect(entry.response.body).toBe('{{my_key_name}} {{OTHER}}');
  });

  it('hides values that are URL-encoded, JSON-escaped or next to an escape', async () => {
    envs.staging = { TOKEN: 'se/cret"12' };
    const { entry } = await run(
      { headers: header('{{TOKEN}}') },
      { body: `a%3D${encodeURIComponent('se/cret"12')} ${JSON.stringify('\nse/cret"12')}` },
    );
    expect(entry.response.body).toBe('a%3D{{TOKEN}} "\\n{{TOKEN}}"');
  });

  it('keeps attachment paths that contain a variable value', async () => {
    envs.staging = { FOLDER: 'uploads' };
    const { entry } = await run({
      url: 'https://a.test/{{FOLDER}}',
      content_type: 'multipart/form-data',
      body_params: [{ key: 'f', type: 'file', value: '/project/uploads/a.png', enabled: true }],
    });
    expect(entry.request.fileAttachments[0].path).toBe('/project/uploads/a.png');
  });

  describe('WebSocket and gRPC sessions, which are saved when they end', () => {
    const start = (request: any) => prepareSecureRequestState(
      { protocolType: 'wss', method: 'WSS', headers: [], params: [], ...request },
      { storage: { source: FILE } } as any,
      FILE,
    );
    const session = (url: string, value: string, messages: any[] = []): any => ({
      id: '1', timestamp: 1, meta: { label: `WSS ${url}`, url },
      requestState: { method: 'WSS', url, headers: [{ key: 'X-Value', value }] },
      responseState: { body: JSON.stringify(messages, null, 2) },
    });

    it('saves names, in messages too', async () => {
      envs.staging = { WS: 'wss://staging.test', TOKEN: 'ws-"secret"-1' };
      processVars = { session: 'ws-session-1' };
      await start({ url: '{{WS}}/chat', headers: header('{{TOKEN}} {{process.session}}') });
      const entry = await nameSessionValues(
        session('wss://staging.test/chat', 'ws-"secret"-1 ws-session-1', [
          { kind: 'sent', data: JSON.stringify({ token: 'ws-"secret"-1' }) },
        ]),
        FILE,
      );
      expect(entry.requestState).toMatchObject({ url: '{{WS}}/chat', headers: [{ key: 'X-Value', value: '{{TOKEN}} {{process.session}}' }] });
      expect((entry.responseState as any).body).not.toContain('secret');
      expect(JSON.parse((entry.responseState as any).body)).toHaveLength(1);
      expect(entry.env?.name).toBe('staging');
    });

    it('uses the values the session started with when two are open for one file', async () => {
      envs = { staging: { WS: 'wss://staging.test', TOKEN: 'staging-secret' }, prod: { WS: 'wss://prod.test', TOKEN: 'prod-secret' } };
      await start({ url: '{{WS}}/chat', headers: header('{{TOKEN}}') });
      activeEnv = 'prod';
      await start({ url: '{{WS}}/chat', headers: header('{{TOKEN}}') });
      const first = await nameSessionValues(session('wss://staging.test/chat', 'staging-secret'), FILE);
      expect(first.env?.name).toBe('staging');
      expect((first.requestState as any).headers[0].value).toBe('{{TOKEN}}');
    });

    it('covers Basic auth', async () => {
      envs.staging = { PASS: 'ws-basic-pass' };
      await start({ url: 'wss://a.test', auth: { enabled: true, type: 'basic-auth', config: { username: 'alice', password: '{{PASS}}' } } });
      const entry = await nameSessionValues(session('wss://a.test', `Basic ${btoa('alice:ws-basic-pass')}`), FILE);
      expect(atob((entry.requestState as any).headers[0].value.slice(6))).toBe('alice:{{PASS}}');
    });
  });

  it('resolves a replay with the variables of the file it came from', async () => {
    folderEnv = { FOLDER_ONLY: 'folder-secret-1' };
    const { requestState, metadata } = await prepareSecureRequestState(
      { protocolType: 'rest', method: 'GET', url: 'https://a.test/{{FOLDER_ONLY}}', headers: [], params: [] } as any,
      { storage: { source: null } } as any,
      FILE,
    );
    await hookRegistry.executeHooks(PipelineStage.PostProcessing, {
      requestState, responseState: { status: 200, headers: [], body: 'folder-secret-1' }, metadata,
    });
    const entry = JSON.parse([...written.values()][0]).entries[0];
    expect(entry.response.body).toBe('{{FOLDER_ONLY}}');
    expect(entry.variablesFrom).toBe(FILE); // so a replay of the replay still finds them
  });
});
