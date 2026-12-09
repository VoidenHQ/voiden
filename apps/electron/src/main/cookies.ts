/**
 * The cookie jar of the window's active project and environment: used when sending requests,
 * and exposed to the cookie screen and to scripts.
 */

import { ipcMain, type IpcMainInvokeEvent } from "electron";
import {
  FileJar, cookieEnvironmentKey, readCookieFile, setCookieJarEnabled,
  type CookieOperation, type StoredCookie,
} from "@voiden/executors";
import { getActiveProject, getAppState } from "./state";

async function activeJar(event: IpcMainInvokeEvent): Promise<FileJar | null> {
  const project = await getActiveProject(event);
  if (!project) return null;
  const directory = getAppState(event).directories?.[project];
  return new FileJar(project, cookieEnvironmentKey(project, directory?.activeProfile, directory?.activeEnv));
}

/** The jar for requests and scripts, or undefined when there is no project or it is turned off. */
export async function requestCookieJar(event: IpcMainInvokeEvent): Promise<FileJar | undefined> {
  const jar = await activeJar(event);
  return jar && readCookieFile(jar.projectRoot).enabled ? jar : undefined;
}

export function registerCookieIpcHandlers() {
  ipcMain.handle("cookies:state", async (event) => {
    const jar = await activeJar(event);
    if (!jar) return { hasProject: false, enabled: true, environmentKey: "", cookies: [] as StoredCookie[] };
    return {
      hasProject: true,
      enabled: readCookieFile(jar.projectRoot).enabled,
      environmentKey: jar.environmentKey,
      cookies: jar.list(),
    };
  });

  // For scripts. With the jar turned off they see no cookies and change none, as on the command line.
  ipcMain.handle("cookies:list", async (event) => (await requestCookieJar(event))?.list() ?? []);

  ipcMain.handle("cookies:apply", async (event, operations: CookieOperation[], url?: string) => {
    (await requestCookieJar(event))?.apply(operations, url);
  });

  // For the cookie screen, which can manage stored cookies even while the jar is off.
  ipcMain.handle("cookies:edit", async (event, operations: CookieOperation[]) => {
    (await activeJar(event))?.apply(operations);
  });

  ipcMain.handle("cookies:setEnabled", async (event, enabled: boolean) => {
    const jar = await activeJar(event);
    if (!jar) return;
    setCookieJarEnabled(jar.projectRoot, enabled === true);
  });
}
