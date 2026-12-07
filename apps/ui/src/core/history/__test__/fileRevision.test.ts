import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry, HistoryGitInfo } from '../types';

let unsaved: Record<string, string> = {};
vi.mock('@/core/editors/voiden/VoidenEditor', () => ({
  useEditorStore: { getState: () => ({ unsaved }) },
}));

const appended: HistoryEntry[] = [];
vi.mock('../historyManager', () => ({
  appendToHistory: async (_projectPath: string, filePath: string, entry: HistoryEntry) => {
    appended.push(entry);
    return { version: '1.0.0', filePath, entries: [entry] };
  },
}));

const { captureFileRevision } = await import('../fileRevision');
const { initHistoryContext, preProcessingHistoryHook, postProcessingHistoryHook, GIT_LOOKUP_GRACE_MS } = await import('../pipelineHooks');

const FILE = '/proj/requests/users.void';
const HASH = '3f2a9c1d8e7b6a5f4e3d2c1b0a9f8e7d6c5b4a39';
const REVISION = { commit: HASH, shortHash: '3f2a9c1', subject: 'Change users request', dirty: false };

const fileRevision = vi.fn();
const getPanelTabs = vi.fn();
let historyEnabled = true;

beforeEach(() => {
  unsaved = {};
  appended.length = 0;
  historyEnabled = true;
  fileRevision.mockReset().mockResolvedValue(REVISION);
  getPanelTabs.mockReset().mockResolvedValue({ tabs: [{ id: 'tab-1', type: 'document', source: FILE }] });
  (globalThis as any).window.electron = {
    git: { fileRevision },
    state: { getPanelTabs },
    userSettings: { get: async () => ({ history: { enabled: historyEnabled, retention_days: 7 } }) },
  };
});

describe('captureFileRevision', () => {
  it('returns the commit the file is at, with its subject', async () => {
    expect(await captureFileRevision(FILE)).toEqual(REVISION);
    expect(fileRevision).toHaveBeenCalledWith(FILE);
  });

  it('counts unsaved edits in the tab that sent the request as uncommitted changes', async () => {
    unsaved = { 'tab-1': '{"type":"doc"}' };
    expect((await captureFileRevision(FILE, 'tab-1'))?.dirty).toBe(true);
    expect((await captureFileRevision(FILE, 'tab-2'))?.dirty).toBe(false);
    expect(getPanelTabs).not.toHaveBeenCalled();
  });

  it('without a tab, counts unsaved edits in any open tab of the file', async () => {
    getPanelTabs.mockResolvedValue({
      tabs: [
        { id: 'tab-1', type: 'document', source: FILE },
        { id: 'tab-2', type: 'document', source: '/proj/requests/other.void' },
      ],
    });
    unsaved = { 'tab-2': '{"type":"doc"}' };
    expect((await captureFileRevision(FILE))?.dirty).toBe(false);
    unsaved = { 'tab-1': '{"type":"doc"}' };
    expect((await captureFileRevision(FILE))?.dirty).toBe(true);
  });

  it('keeps a dirty file dirty when it has no unsaved edits', async () => {
    fileRevision.mockResolvedValue({ ...REVISION, dirty: true });
    expect((await captureFileRevision(FILE, 'tab-1'))?.dirty).toBe(true);
  });

  it('leaves out an empty subject', async () => {
    fileRevision.mockResolvedValue({ ...REVISION, subject: '' });
    expect(await captureFileRevision(FILE)).not.toHaveProperty('subject');
  });

  it('returns undefined when the file was never committed or git fails', async () => {
    fileRevision.mockResolvedValue(null);
    expect(await captureFileRevision(FILE)).toBeUndefined();
    fileRevision.mockRejectedValue(new Error('git missing'));
    expect(await captureFileRevision(FILE)).toBeUndefined();
  });

  it('still records the commit when the open tabs cannot be read', async () => {
    getPanelTabs.mockRejectedValue(new Error('ipc'));
    expect((await captureFileRevision(FILE))?.commit).toBe(HASH);
  });
});

initHistoryContext(async () => '/proj', async () => {});

describe('history pipeline hooks', () => {
  const run = async ({ protocolType = 'rest', storage = {} }: { protocolType?: string; storage?: Record<string, unknown> } = {}) => {
    await preProcessingHistoryHook({ editor: { storage: { tabId: 'tab-1', source: FILE, ...storage } }, requestState: { protocolType } });
    await postProcessingHistoryHook({
      requestState: { protocolType, method: 'GET', url: 'https://api.example.com/users', headers: [] },
      responseState: { status: 200, statusText: 'OK', headers: [], body: '[]' },
    });
  };

  it('records the commit on the saved entry', async () => {
    await run();
    expect(appended).toHaveLength(1);
    expect(appended[0].git).toEqual(REVISION);
  });

  it('marks the entry dirty when the sending tab has unsaved edits', async () => {
    unsaved = { 'tab-1': '{"type":"doc"}' };
    await run();
    expect(appended[0].git?.dirty).toBe(true);
  });

  it('uses the commit an old version was opened at without asking git', async () => {
    const gitRevision: HistoryGitInfo = { commit: HASH, shortHash: '3f2a9c1', dirty: false, oldVersion: true };
    await run({ storage: { gitRevision } });
    expect(fileRevision).not.toHaveBeenCalled();
    expect(appended[0].git).toEqual(gitRevision);
  });

  it('saves the entry without a commit when the file is not committed', async () => {
    fileRevision.mockResolvedValue(null);
    await run();
    expect(appended).toHaveLength(1);
    expect(appended[0]).not.toHaveProperty('git');
  });

  it('does not hold up the response for a slow git lookup', async () => {
    vi.useFakeTimers();
    try {
      fileRevision.mockReturnValue(new Promise(() => {}));
      const done = run();
      await vi.advanceTimersByTimeAsync(GIT_LOOKUP_GRACE_MS);
      await done;
    } finally {
      vi.useRealTimers();
    }
    expect(appended).toHaveLength(1);
    expect(appended[0]).not.toHaveProperty('git');
  });

  it('does not ask git when history is off', async () => {
    historyEnabled = false;
    await run();
    expect(fileRevision).not.toHaveBeenCalled();
    expect(appended).toHaveLength(0);
  });

  it('leaves socket sessions to the plugin that saves them', async () => {
    await run({ protocolType: 'wss' });
    expect(fileRevision).not.toHaveBeenCalled();
    expect(appended).toHaveLength(0);
  });
});
