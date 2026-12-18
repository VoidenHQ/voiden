import { describe, it, expect, beforeEach, vi } from 'vitest';
import { captureEnvironment, prepareEnvironmentForEntry } from '../replayEnvironment';
import type { HistoryEntry } from '../types';

const entryIn = (name: string, profile = 'default'): HistoryEntry =>
  ({ id: '1', timestamp: 1, env: { name, profile } }) as HistoryEntry;

describe('replayEnvironment', () => {
  let current: any;
  let trees: Record<string, any>;
  let answer: number;
  let dialogs: any[];
  const switchTo = vi.fn(async () => {});

  beforeEach(() => {
    current = { activeEnv: 'dev', activeProfile: null, data: { dev: {}, staging: {} }, displayNames: { staging: 'Staging' } };
    trees = {};
    answer = 0;
    dialogs = [];
    switchTo.mockClear();
    (globalThis as any).window = {
      electron: {
        env: {
          load: async () => current,
          getYamlTrees: async (profile?: string) => trees[profile ?? 'default'] ?? { public: {}, private: {} },
        },
        dialog: { showMessageBox: async (o: any) => { dialogs.push(o); return answer; } },
      },
    };
  });

  describe('captureEnvironment', () => {
    it('records the active environment by name', async () => {
      current.activeEnv = 'staging';
      expect(await captureEnvironment()).toEqual({ name: 'staging', profile: 'default', label: 'Staging' });
    });

    it('records nothing when no environment is active', async () => {
      current.activeEnv = null;
      expect(await captureEnvironment()).toBeUndefined();
    });
  });

  describe('prepareEnvironmentForEntry', () => {
    it('proceeds without asking for an entry saved before environments were recorded', async () => {
      expect(await prepareEnvironmentForEntry({ id: '1', timestamp: 1 } as HistoryEntry, 'replay', switchTo)).toBe(true);
      expect(dialogs).toHaveLength(0);
    });

    it('proceeds without asking when the environment is the active one', async () => {
      expect(await prepareEnvironmentForEntry(entryIn('dev'), 'replay', switchTo)).toBe(true);
      expect(dialogs).toHaveLength(0);
    });

    it('replays in the entry environment without asking, and says so', async () => {
      const notify = vi.fn();
      expect(await prepareEnvironmentForEntry(entryIn('staging'), 'replay', switchTo, notify)).toBe(true);
      expect(dialogs).toHaveLength(0);
      expect(switchTo).toHaveBeenCalledWith('default', 'staging');
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('staging'));
    });

    it('asks before a copy when the environment differs', async () => {
      answer = 2;
      expect(await prepareEnvironmentForEntry(entryIn('staging'), 'copy', switchTo)).toBe(true);
      expect(dialogs[0].buttons).toHaveLength(3);
      expect(switchTo).toHaveBeenCalledWith('default', 'staging');
    });

    it('can copy with the active environment instead', async () => {
      answer = 1;
      expect(await prepareEnvironmentForEntry(entryIn('staging'), 'copy', switchTo)).toBe(true);
      expect(switchTo).not.toHaveBeenCalled();
    });

    it('cancels a copy', async () => {
      answer = 0;
      expect(await prepareEnvironmentForEntry(entryIn('staging'), 'copy', switchTo)).toBe(false);
      expect(switchTo).not.toHaveBeenCalled();
    });

    it('warns when the environment no longer exists, and never offers to switch to it', async () => {
      answer = 1;
      expect(await prepareEnvironmentForEntry(entryIn('prod'), 'replay', switchTo)).toBe(true);
      expect(dialogs[0].buttons).toHaveLength(2);
      expect(dialogs[0].message).toContain('prod');
      expect(switchTo).not.toHaveBeenCalled();
      answer = 0;
      expect(await prepareEnvironmentForEntry(entryIn('prod'), 'replay', switchTo)).toBe(false);
    });

    it('finds an environment that lives in another profile, nested ones included', async () => {
      trees.work = { public: { staging: { children: { eu: { children: {} } } } }, private: {} };
      expect(await prepareEnvironmentForEntry(entryIn('staging.eu', 'work'), 'replay', switchTo)).toBe(true);
      expect(switchTo).toHaveBeenCalledWith('work', 'staging.eu');
      expect(dialogs).toHaveLength(0);
    });

    it('warns when the profile no longer has the environment', async () => {
      trees.work = { public: {}, private: {} };
      answer = 0;
      expect(await prepareEnvironmentForEntry(entryIn('staging', 'work'), 'replay', switchTo)).toBe(false);
      expect(dialogs[0].buttons).toHaveLength(2);
    });
  });
});
