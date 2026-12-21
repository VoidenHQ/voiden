import { describe, it, expect, beforeEach } from 'vitest';
import { readHistory, readAllHistory, appendToHistory } from '../historyManager';

const FILE = '/project/folder/a.void';

describe('history saved before variable names were kept', () => {
  let files: Map<string, string>;
  let writes: number;
  let envs: Record<string, { public: any; private: any }>;
  let runtime: Record<string, Record<string, string>>;
  let folderEnv: Record<string, string>;

  const lookup = (name: string, env?: { name: string }, file?: string) => {
    if (name.startsWith('process.')) {
      return { ...runtime.__global__, ...runtime[env?.name ?? ''] }[name.slice(8)];
    }
    const at = envs.default;
    return {
      ...at.public[env?.name ?? '']?.variables,
      ...at.private[env?.name ?? '']?.variables,
      ...(file ? folderEnv : {}),
    }[name];
  };

  beforeEach(() => {
    files = new Map([[FILE, 'uses {{BASE}} and {{USER_ID}}']]);
    writes = 0;
    folderEnv = {};
    runtime = { __global__: {} };
    envs = {
      default: {
        public: {
          staging: { variables: { BASE: 'https://staging.test', USER_ID: '100200', REGION: 'eu-west-1' } },
          prod: { variables: { BASE: 'https://prod.test' } },
        },
        private: {
          staging: { variables: { PASS: 'staging-pass' } },
          prod: { variables: { PASS: 'prod-pass' } },
        },
      },
    };
    (globalThis as any).window.electron = {
      files: {
        getDirectoryExist: async () => true,
        createDirectory: async () => {},
        listDir: async () => [...files.keys()].filter((f) => f.includes('/history/')).map((f) => f.split('/').pop()),
        read: async (p: string) => files.get(p) ?? null,
        write: async (p: string, c: string) => { writes++; files.set(p, c); },
      },
      utils: { pathJoin: async (...parts: string[]) => parts.join('/') },
      git: { updateGitignore: async () => {} },
      variables: { getKeys: async (env?: string) => Object.keys(runtime[env ?? '__global__'] ?? {}) },
      env: {
        load: async () => ({ activeEnv: 'prod', activeProfile: null, data: { staging: {}, prod: {} }, displayNames: {} }),
        getProfiles: async () => ['default'],
        getYamlTrees: async (profile?: string) => envs[profile ?? 'default'],
        forRequest: async () => folderEnv,
        replaceVariables: async (t: string, file?: string, env?: { name: string }) =>
          t.replace(/\{\{([^}]+)\}\}/g, (m, name: string) => lookup(name, env, file) ?? m),
      },
    };
  });

  const old = (request: any, response: any = {}, extra: any = {}) => ({
    id: Math.random().toString(36).slice(2), timestamp: Date.now(),
    request: { method: 'GET', url: 'https://a.test', headers: [], ...request },
    response: { body: '', headers: [], ...response }, ...extra,
  });
  /** Saves entries the way an older version did, under the name the app uses for FILE. */
  const saveOld = async (...entries: any[]) => {
    await appendToHistory('/project', FILE, old({}) as any, 7);
    const path = [...files.keys()].find((f) => f.includes('/history/'))!;
    files.set(path, JSON.stringify({ version: '1.0.0', filePath: FILE, entries }));
    writes = 0;
    return path;
  };
  const auth = (value: string) => [{ key: 'Authorization', value }];

  it('swaps saved values for their names and records the environment they came from', async () => {
    const path = await saveOld(old({ url: 'https://staging.test/100200', headers: auth('Bearer staging-pass') }));
    const { entries } = await readHistory('/project', FILE, 7);
    expect(entries[0].request!.url).toBe('{{BASE}}/{{USER_ID}}');
    expect(entries[0].request!.headers![0].value).toBe('Bearer {{PASS}}');
    // Without this a replay would run against whichever environment is active.
    expect(entries[0].env).toMatchObject({ name: 'staging', profile: 'default' });
    expect(files.get(path)).not.toContain('staging-pass');
  });

  it('covers Basic auth, runtime variables and folder .env values', async () => {
    runtime.staging = { session: 'session-value' };
    folderEnv = { FOLDER_KEY: 'folder-secret' };
    const path = await saveOld(
      old({ url: 'https://staging.test', headers: [...auth(`Basic ${btoa('alice:staging-pass')}`), { key: 'S', value: 'session-value' }], body: 'folder-secret' },
        { body: `Basic ${btoa('alice:staging-pass')}` }),
    );
    const { entries } = await readHistory('/project', FILE, 7);
    expect(atob(entries[0].request!.headers![0].value.slice(6))).toBe('alice:{{PASS}}');
    expect(entries[0].request!.headers![1].value).toBe('{{process.session}}');
    expect(entries[0].request!.body).toBe('{{FOLDER_KEY}}');
    expect(files.get(path)).not.toContain(btoa('alice:staging-pass'));
  });

  it('leaves short public values alone unless the file uses them', async () => {
    await saveOld(old({ url: 'https://staging.test' }, { body: 'served from eu-west-1' }));
    const { entries } = await readHistory('/project', FILE, 7);
    expect(entries[0].response!.body).toBe('served from eu-west-1');
  });

  it('does not touch entries that already have names', async () => {
    const entry = old({ url: 'https://staging.test' }, {}, { env: { name: 'prod', profile: 'default' } });
    await saveOld(entry);
    expect((await readHistory('/project', FILE, 7)).entries[0]).toEqual(entry);
  });

  it('does it once per file', async () => {
    await saveOld(old({ url: 'https://staging.test' }));
    await readAllHistory('/project', 7);
    expect(writes).toBe(1);
    await readAllHistory('/project', 7);
    await readHistory('/project', FILE, 7);
    expect(writes).toBe(1);
  });

  it('keeps the entries and tries again later when the variables cannot be read', async () => {
    const path = await saveOld(old({ headers: auth('Bearer staging-pass') }));
    const { getProfiles } = (window as any).electron.env;
    (window as any).electron.env.getProfiles = async () => { throw new Error('busy'); };
    expect((await readHistory('/project', FILE, 7)).entries).toHaveLength(1);
    expect(JSON.parse(files.get(path)!).version).toBe('1.0.0');
    (window as any).electron.env.getProfiles = getProfiles;
    await readHistory('/project', FILE, 7);
    expect(files.get(path)).not.toContain('staging-pass');
  });

  it('does not lose an entry saved while old ones are being updated', async () => {
    await saveOld(old({ url: 'https://staging.test' }));
    await Promise.all([
      readAllHistory('/project', 7),
      appendToHistory('/project', FILE, old({ url: 'https://new.test' }) as any, 7),
      readHistory('/project', FILE, 7),
    ]);
    expect((await readHistory('/project', FILE, 7)).entries.map((e) => e.request!.url)).toEqual(['https://new.test', '{{BASE}}']);
  });
});
