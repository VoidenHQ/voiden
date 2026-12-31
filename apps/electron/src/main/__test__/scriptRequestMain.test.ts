import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileJar, cookieEnvironmentKey, setCookieJarEnabled } from '@voiden/executors';

const require = createRequire(import.meta.url);
const selfsigned = require(path.resolve(__dirname, '../../../node_modules/selfsigned'));

let activeProjectPath: string | undefined;
let activeEnvPath: string | undefined;
let activeProfileName: string | undefined;
let currentSettings: any = {
  requests: { disable_tls_verification: false, follow_redirects: true, timeout: 30 },
  proxy: { enabled: false, proxies: [] },
};

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), getVersion: () => '2.4.1', isPackaged: false },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  protocol: { handle: vi.fn() },
}));

vi.mock('../settings', () => ({
  getSettings: () => currentSettings,
}));

vi.mock('../state', () => ({
  getActiveProject: vi.fn(async () => activeProjectPath),
  getAppState: vi.fn(() => ({
    directories: activeProjectPath
      ? {
          [activeProjectPath]: {
            activeEnv: activeEnvPath,
            activeProfile: activeProfileName,
          },
        }
      : {},
  })),
}));

import { clearSessionAskVariables, replaceVariablesSecure, setSessionAskVariables, substituteVariablesInText } from '../env';
import { getDispatcher } from '../ipc/dispatcher';
import { sendScriptRequestFromMain } from '../ipc/request';
import { clearVariableProviders, registerVariableProvider } from '../variableProviders';

const servers: Array<http.Server | https.Server> = [];
const tempDirs: string[] = [];

async function listenServer<T extends http.Server | https.Server>(server: T): Promise<{ server: T; port: number }> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { server, port: (server.address() as net.AddressInfo).port };
}

async function createTempProject(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'voiden-electron-script-req-'));
  tempDirs.push(dir);
  await fs.mkdir(path.join(dir, '.voiden'), { recursive: true });
  return dir;
}

async function generateLocalhostCert(): Promise<{ cert: string; key: string }> {
  const generated = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
    keySize: 2048,
    extensions: [
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' },
        ],
      },
    ],
  });
  return { cert: generated.cert, key: generated.private };
}

beforeEach(() => {
  activeProjectPath = undefined;
  activeEnvPath = undefined;
  activeProfileName = undefined;
  currentSettings = {
    requests: { disable_tls_verification: false, follow_redirects: true, timeout: 30 },
    proxy: { enabled: false, proxies: [] },
  };
  clearVariableProviders();
  clearSessionAskVariables();
});

afterEach(async () => {
  clearVariableProviders();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections?.();
          server.close(() => resolve());
        }),
    ),
  );
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe('ask-at-send variables', () => {
  it('substitutes {{?name}} from the session map and leaves missing names as written', () => {
    setSessionAskVariables({ otp: '123456' });
    expect(
      substituteVariablesInText('code={{?otp}} missing={{?other}}', { askVars: { otp: '123456' } }),
    ).toBe('code=123456 missing={{?other}}');
  });

  it('replaceVariablesSecure reads session ask-at-send values without touching the project', async () => {
    const project = await createTempProject();
    activeProjectPath = project;
    setSessionAskVariables({ otp: '654321' });
    expect(await replaceVariablesSecure('code={{?otp}}', project)).toBe('code=654321');
  });
});

describe('Electron substitution of saved runtime variables', () => {
  const resolve = async (stored: unknown, text: string, env?: string) => {
    const project = await createTempProject();
    activeProjectPath = project;
    activeEnvPath = env;
    await fs.writeFile(path.join(project, '.voiden', '.process.env.json'), JSON.stringify(stored), 'utf8');
    return replaceVariablesSecure(text, project);
  };

  it('still finds captured values when a script left a variable at the top level', async () => {
    const stored = { __global__: { order: 'o1' }, dev: { token: 't1' }, fromScript: 's1' };
    expect(await resolve(stored, '{{process.order}} {{process.token}} {{process.fromScript}}', 'dev')).toBe('o1 t1 s1');
  });

  it('prefers the scoped value over a leftover top-level one', async () => {
    expect(await resolve({ id: 'old', __global__: { id: 'new' } }, '{{process.id}}')).toBe('new');
    expect(await resolve({ id: 'old', __global__: { id: 'global' }, dev: { id: 'dev' } }, '{{process.id}}', 'dev')).toBe('dev');
  });

  it('still reads the old flat format', async () => {
    expect(await resolve({ id: 'flat' }, '{{process.id}}')).toBe('flat');
  });
});

describe('Electron env substitution with processVarsOverlay', () => {
  it('merges in-flight processVarsOverlay over persisted .process.env.json alongside env and folder .env', async () => {
    const project = await createTempProject();
    activeProjectPath = project;
    activeEnvPath = 'dev';

    await fs.writeFile(
      path.join(project, '.voiden', 'env-public.yaml'),
      'dev:\n  variables:\n    BASE: https://env.example\n',
      'utf8',
    );
    await fs.mkdir(path.join(project, 'sub'), { recursive: true });
    await fs.writeFile(path.join(project, 'sub', '.env'), 'FOLDER_VAR=from-folder\n', 'utf8');
    await fs.writeFile(
      path.join(project, '.voiden', '.process.env.json'),
      JSON.stringify({
        __global__: { PERSISTED: 'global-val', OVERRIDDEN: 'stale' },
        dev: { OVERRIDDEN: 'disk-val' },
      }),
      'utf8',
    );
    registerVariableProvider('vault-plugin', 'vault', (key) => `v:${key}`);

    const reqFile = path.join(project, 'sub', 'test.void');
    await fs.writeFile(reqFile, '', 'utf8');

    const resolved = await replaceVariablesSecure(
      '{{BASE}}|{{FOLDER_VAR}}|{{process.PERSISTED}}|{{process.OVERRIDDEN}}|{{process.FRESH}}|{{vault.secret}}|{{$faker.word}}',
      project,
      reqFile,
      undefined,
      { OVERRIDDEN: 'script-val', FRESH: 'new-val' },
    );

    expect(resolved).toBe('https://env.example|from-folder|global-val|script-val|new-val|v:secret|{{$faker.word}}');
  });

  it('substitutes in-flight overlay variables even when no project is active', () => {
    expect(
      substituteVariablesInText('Bearer {{process.TOKEN}}', { processVars: { TOKEN: 'in-memory' } }),
    ).toBe('Bearer in-memory');
  });
});

describe('getDispatcher timeoutMs override', () => {
  it('respects explicit timeoutMs overrides including 0', () => {
    const withDefault = getDispatcher({ requests: { timeout: 120 } }, 'https://example.com');
    expect(withDefault.dispatcher).toBeDefined();

    const withOverride = getDispatcher({ requests: { timeout: 120 } }, 'https://example.com', undefined, { timeoutMs: 2500 });
    expect(withOverride.dispatcher).toBeDefined();

    const withZero = getDispatcher({ requests: { timeout: 120 } }, 'https://example.com', undefined, { timeoutMs: 0 });
    expect(withZero.dispatcher).toBeDefined();
  });
});

describe('sendScriptRequestFromMain', () => {
  it('executes HTTP requests with active env, folder .env, in-flight variable overlay, and timeout', async () => {
    const srv = http.createServer((req, res) => {
      if (req.url?.startsWith('/slow')) {
        setTimeout(() => {
          if (!res.writableEnded) res.end('too late');
        }, 400);
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'auth=cookie1; Path=/; HttpOnly',
      });
      res.end(
        JSON.stringify({
          url: req.url,
          folder: req.headers['x-folder'],
          token: req.headers.authorization,
        }),
      );
    });
    const { port } = await listenServer(srv);

    const project = await createTempProject();
    activeProjectPath = project;
    activeEnvPath = 'dev';
    await fs.writeFile(
      path.join(project, '.voiden', 'env-public.yaml'),
      `dev:\n  variables:\n    API: http://127.0.0.1:${port}\n`,
      'utf8',
    );
    await fs.mkdir(path.join(project, 'feature'), { recursive: true });
    await fs.writeFile(path.join(project, 'feature', '.env'), 'FOLDER_TAG=feature-a\n', 'utf8');
    const reqFile = path.join(project, 'feature', 'call.void');
    await fs.writeFile(reqFile, '', 'utf8');

    const res = await sendScriptRequestFromMain({
      request: {
        url: '{{API}}/items/{{process.ID}}',
        headers: {
          'X-Folder': '{{FOLDER_TAG}}',
          Authorization: 'Bearer {{process.ACCESS_TOKEN}}',
        },
      },
      requestFilePath: reqFile,
      variablesOverlay: { ID: '99', ACCESS_TOKEN: 'fresh-tok' },
    });

    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(res.cookies.auth).toEqual({ value: 'cookie1', Path: '/', HttpOnly: true });
    expect(res.body).toEqual({
      url: '/items/99',
      folder: 'feature-a',
      token: 'Bearer fresh-tok',
    });

    await expect(
      sendScriptRequestFromMain({
        request: { url: '{{API}}/slow', timeout: 40 },
        requestFilePath: reqFile,
      }),
    ).rejects.toThrow(/timed out/i);
  });

  it('honors proxy settings, excludedDomains, disable_tls_verification, and client certificates', async () => {
    const serverPems = await generateLocalhostCert();
    const clientPems = await generateLocalhostCert();
    const seenClientCns: Array<string | undefined> = [];

    const httpsSrv = https.createServer(
      {
        cert: serverPems.cert,
        key: serverPems.key,
        ca: clientPems.cert,
        requestCert: true,
        rejectUnauthorized: true,
      },
      (req, res) => {
        seenClientCns.push((req.socket as any).getPeerCertificate?.()?.subject?.CN);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      },
    );
    const { port: httpsPort } = await listenServer(httpsSrv);

    const proxiedTunnels: string[] = [];
    const proxySrv = http.createServer();
    proxySrv.on('connect', (req, clientSocket, head) => {
      proxiedTunnels.push(String(req.url));
      const [h, p] = String(req.url).split(':');
      const up = net.connect(Number(p), h, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) up.write(head);
        up.pipe(clientSocket);
        clientSocket.pipe(up);
      });
      up.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => up.destroy());
    });
    const { port: proxyPort } = await listenServer(proxySrv);

    const project = await createTempProject();
    activeProjectPath = project;
    await fs.writeFile(path.join(project, 'client.pem'), clientPems.cert, 'utf8');
    await fs.writeFile(path.join(project, 'client.key'), clientPems.key, 'utf8');
    await fs.writeFile(
      path.join(project, '.voiden', 'certificates.yaml'),
      [
        'profiles:',
        '  mtls:',
        `    hosts: ["localhost:${httpsPort}"]`,
        '    cert: ./client.pem',
        '    key: ./client.key',
        '',
      ].join('\n'),
      'utf8',
    );

    // Without disable_tls_verification, self-signed server cert fails
    await expect(
      sendScriptRequestFromMain({ request: `https://localhost:${httpsPort}/strict` }),
    ).rejects.toThrow();

    // With disable_tls_verification + active proxy, proxy tunnel carries mTLS client cert
    currentSettings = {
      requests: { disable_tls_verification: true, follow_redirects: true, timeout: 30 },
      proxy: {
        enabled: true,
        activeProxyId: 'local',
        proxies: [{ id: 'local', name: 'local', host: '127.0.0.1', port: proxyPort, auth: false }],
      },
    };

    const viaProxyRes = await sendScriptRequestFromMain({
      request: `https://localhost:${httpsPort}/mtls-proxy`,
    });
    expect(viaProxyRes.ok).toBe(true);
    expect(viaProxyRes.body).toEqual({ ok: true });
    expect(seenClientCns).toEqual(['localhost']);
    expect(proxiedTunnels).toEqual([`localhost:${httpsPort}`]);

    // Excluded domain bypasses proxy while keeping disableTlsVerification override
    proxiedTunnels.length = 0;
    currentSettings.proxy.proxies[0].excludedDomains = ['localhost'];
    const directRes = await sendScriptRequestFromMain({
      request: {
        url: `https://localhost:${httpsPort}/bypassed`,
        disableTlsVerification: true,
      },
    });
    expect(directRes.ok).toBe(true);
    expect(proxiedTunnels).toHaveLength(0);
  });
  describe('cookie jar', () => {
    // /login sets a session cookie; every other path echoes the Cookie header it received.
    async function cookieServer(): Promise<string> {
      const srv = http.createServer((req, res) => {
        if (req.url === '/login') {
          res.setHeader('Set-Cookie', 'sid=abc123; Path=/');
          res.end('ok');
          return;
        }
        res.end(JSON.stringify({ cookie: req.headers.cookie ?? '' }));
      });
      const { port } = await listenServer(srv);
      return `http://127.0.0.1:${port}`;
    }
    const event = {} as any;

    it('stores the cookie of a login and sends it on the next request', async () => {
      const base = await cookieServer();
      const project = await createTempProject();
      activeProjectPath = project;
      activeEnvPath = undefined;

      await sendScriptRequestFromMain({ request: `${base}/login`, event });
      const jar = new FileJar(project, cookieEnvironmentKey(project, undefined, undefined));
      expect(jar.list().map((cookie) => cookie.name)).toEqual(['sid']);

      const me = await sendScriptRequestFromMain({ request: `${base}/me`, event });
      expect(me.body).toEqual({ cookie: 'sid=abc123' });
    });

    it('uses no cookies when the calling request has cookie_jar: false', async () => {
      const base = await cookieServer();
      const project = await createTempProject();
      activeProjectPath = project;
      activeEnvPath = undefined;

      await sendScriptRequestFromMain({ request: `${base}/login`, event, cookieJar: false });
      const jar = new FileJar(project, cookieEnvironmentKey(project, undefined, undefined));
      expect(jar.list()).toEqual([]);

      await sendScriptRequestFromMain({ request: `${base}/login`, event });
      const me = await sendScriptRequestFromMain({ request: `${base}/me`, event, cookieJar: false });
      expect(me.body).toEqual({ cookie: '' });
    });

    it('uses no cookies when the project has the jar turned off', async () => {
      const base = await cookieServer();
      const project = await createTempProject();
      activeProjectPath = project;
      activeEnvPath = undefined;
      setCookieJarEnabled(project, false);

      await sendScriptRequestFromMain({ request: `${base}/login`, event });
      const me = await sendScriptRequestFromMain({ request: `${base}/me`, event });
      expect(me.body).toEqual({ cookie: '' });
      expect(new FileJar(project, cookieEnvironmentKey(project, undefined, undefined)).list()).toEqual([]);
    });

    it('uses no cookies when there is no window (no event) to say which project', async () => {
      const base = await cookieServer();
      await sendScriptRequestFromMain({ request: `${base}/login` });
      const me = await sendScriptRequestFromMain({ request: `${base}/me` });
      expect(me.body).toEqual({ cookie: '' });
    });
  });
});
