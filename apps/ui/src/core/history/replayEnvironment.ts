import type { HistoryEntry, HistoryEnvironment } from './types';

const electron = () => (window as any).electron;

/** The app stores "default" as no profile at all. */
const profileOf = (profile?: string | null) => profile || 'default';

/** Name of the active environment, for saving with a history entry. Names only, never values. */
export async function captureEnvironment(): Promise<HistoryEnvironment | undefined> {
  try {
    const current = await electron()?.env?.load();
    if (!current?.activeEnv) return undefined;
    return {
      name: current.activeEnv,
      profile: profileOf(current.activeProfile),
      label: current.displayNames?.[current.activeEnv],
    };
  } catch {
    return undefined;
  }
}

export async function environmentExists(env: HistoryEnvironment, loaded?: any): Promise<boolean> {
  const current = loaded ?? (await electron()?.env?.load());
  if (profileOf(current?.activeProfile) === env.profile) return !!current?.data?.[env.name];
  try {
    const trees = await electron().env.getYamlTrees(env.profile === 'default' ? undefined : env.profile);
    return [trees?.public, trees?.private].some((tree) => {
      let node = tree?.[env.name.split('.')[0]];
      for (const segment of env.name.split('.').slice(1)) node = node?.children?.[segment];
      return !!node;
    });
  } catch {
    return false;
  }
}

/**
 * History saves variable names, so a re-run resolves them in whichever environment is active now.
 * A replay switches to the environment the entry ran in, and says so; it only asks when that
 * environment no longer exists. Returns false when the user cancels.
 */
export async function prepareEnvironmentForEntry(
  entry: HistoryEntry,
  switchTo: (profile: string, name: string) => Promise<void>,
  notify: (message: string) => void = () => {},
): Promise<boolean> {
  const env = entry.env;
  if (!env) return true;

  try {
    const current = await electron()?.env?.load();
    if (current?.activeEnv === env.name && profileOf(current?.activeProfile) === env.profile) return true;

    const wanted = env.label || env.name;
    if (await environmentExists(env, current)) {
      await switchTo(env.profile, env.name);
      notify(`Switched to "${wanted}", the environment this request ran in.`);
      return true;
    }

    const active = current?.activeEnv ? current.displayNames?.[current.activeEnv] || current.activeEnv : 'no environment';
    const choice: number = await electron()?.dialog?.showMessageBox?.({
      type: 'warning',
      title: 'Environment not found',
      message: `This request ran in "${wanted}", which no longer exists.`,
      detail: `Its variables will be filled in from "${active}" instead, so the values may be different.`,
      buttons: ['Cancel', `Replay with "${active}"`],
      defaultId: 0,
      cancelId: 0,
    });
    return choice === 1;
  } catch {
    return true;
  }
}
