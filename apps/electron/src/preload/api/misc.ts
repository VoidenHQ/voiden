import { ipcRenderer, webUtils } from "electron";
import { Tab } from "../../shared/types";
import type { Settings } from "../../main/settings";

export const directoriesApi = {
  list: () => ipcRenderer.invoke("directories:list"),
  getActive: () => ipcRenderer.invoke("directory:getActive"),
  onChange: (callback: (directoryPath: string) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      directoryPath: string,
    ) => {
      callback(directoryPath);
    };
    ipcRenderer.on("directory:changed", handler);
    return () => ipcRenderer.removeListener("directory:changed", handler);
  },
};

/** Path math for the renderer/plugins, which have no direct Node `path`
 *  access — e.g. so a plugin's file picker can save a cross-file reference
 *  relative to the project root instead of the OS dialog's raw absolute
 *  path, and resolve it back to absolute wherever it's actually read. */
export const pathApi = {
  toRelative: (base: string, target: string): Promise<string> =>
    ipcRenderer.invoke("path:toRelative", base, target),
  toAbsolute: (base: string, maybeRelative: string): Promise<string> =>
    ipcRenderer.invoke("path:toAbsolute", base, maybeRelative),
  /** Walks up from a file's directory looking for the nearest ancestor with
   *  a .voiden marker folder. Returns null if the file isn't part of any
   *  Voiden project (or itself doesn't exist / isn't accessible). */
  findProjectRoot: (filePath: string): Promise<string | null> =>
    ipcRenderer.invoke("path:findProjectRoot", filePath),
};

export const dataBlockApi = {
  /**
   * Reads a data block's file (.csv, .json, .yaml) with the runner's parser.
   * `source` is relative to the project that owns `voidFilePath`; `offset` and `limit` pick the rows returned.
   */
  load: (voidFilePath: string | undefined, source: string, limit?: number, offset?: number) =>
    ipcRenderer.invoke("data-block:load", voidFilePath, source, limit, offset),
};

export const clientCertificatesApi = {
  /** Profiles in the active project's .voiden/certificates.yaml. */
  list: () => ipcRenderer.invoke("client-certificates:list"),
  /** Replaces the profiles in certificates.yaml (other content in the file is kept). */
  save: (profiles: unknown[]) => ipcRenderer.invoke("client-certificates:save", profiles),
  /** Loads one profile in the main process and reports subject / expiry, or a readable error. */
  check: (profile: unknown) => ipcRenderer.invoke("client-certificates:check", profile),
};

export const dialogApi = {
  openFile: (options: Electron.OpenDialogOptions) =>
    ipcRenderer.invoke("dialog:openFile", options),
  showMessageBox: (options: Electron.MessageBoxOptions): Promise<number> =>
    ipcRenderer.invoke("dialog:showMessageBox", options),
};

export const editorApi = {
  showContextMenu: (info: { x: number; y: number; selectedText?: string }) =>
    ipcRenderer.send("show-editor-context-menu", info),
  showCopyContextMenu: (info: {
    x: number;
    y: number;
    selectedText?: string;
  }) => ipcRenderer.send("show-editor-copy-context-menu", info),
};

export const pluginsApi = {
  get: async () => {
    try {
      return await ipcRenderer.invoke("plugins:list");
    } catch (error) {
      return [];
    }
  },
};

export const tabApi = {
  getContent: (tab: Tab) => ipcRenderer.invoke("tab:getContent", tab),
  activate: (panelId: string, tabId: string) =>
    ipcRenderer.invoke("tab:activate", panelId, tabId),
  add: (tabId: string, tab: any) => ipcRenderer.invoke("tab:add", tabId, tab),
  registerPanel: (panelId: string, tab: any) =>
    ipcRenderer.invoke("tab:registerPanel", panelId, tab),
  getActiveTab: () => ipcRenderer.invoke("tab:getActiveTab"),
};

export const sidebarApi = {
  getTabs: (sidebarId: "left" | "right") =>
    ipcRenderer.invoke("sidebar:getTabs", sidebarId),
  activateTab: (sidebarId: "left" | "right", tabId: string) =>
    ipcRenderer.invoke("sidebar:activateTab", sidebarId, tabId),
  registerSidebarTab: (
    sidebarId: "left" | "right",
    tab: {
      extensionId: string;
      id: string;
      title: string;
    },
  ) => ipcRenderer.invoke("sidebar:registerSidebarTab", sidebarId, tab),
  setHistoryEnabled: (enabled: boolean) =>
    ipcRenderer.invoke("sidebar:setHistoryEnabled", enabled),
};

export const settingsApi = {
  get: () => ipcRenderer.invoke("settings:get"),
};

export const extensionsApi = {
  getAll: () => ipcRenderer.invoke("extensions:getAll"),
  get: (extensionId: string) =>
    ipcRenderer.invoke("extensions:get", extensionId),
  /** Patch a single core extension's metadata in the main-process registry (non-destructive). */
  updateCoreMeta: (pluginId: string, meta: Record<string, any>) =>
    ipcRenderer.invoke("extensions:updateCoreMeta", pluginId, meta),
  install: (extension: any) =>
    ipcRenderer.invoke("extensions:install", extension),
  installFromZip: () => ipcRenderer.invoke("extensions:installFromZip"),
  uninstall: (extensionId: string) =>
    ipcRenderer.invoke("extensions:uninstall", extensionId),
  /** Permanently uninstall a core plugin (persisted across restarts). */
  uninstallCore: (pluginId: string) =>
    ipcRenderer.invoke("extensions:uninstallCore", pluginId),
  /** Re-add a previously uninstalled core plugin to state. */
  reinstallCore: (pluginId: string) =>
    ipcRenderer.invoke("extensions:reinstallCore", pluginId),
  setEnabled: (extensionId: string, enabled: boolean) =>
    ipcRenderer.invoke("extensions:setEnabled", extensionId, enabled),
  openDetails: (extension: any) =>
    ipcRenderer.invoke("extensions:openDetails", extension),
  update: (extensionId: string) =>
    ipcRenderer.invoke("extensions:update", extensionId),
  fetchReadme: (repo: string): Promise<string> =>
    ipcRenderer.invoke("extensions:fetchReadme", repo),
  fetchChangelog: (pluginId: string, repo: string): Promise<any[] | null> =>
    ipcRenderer.invoke("extensions:fetchChangelog", pluginId, repo),
  fetchManifest: (pluginId: string, repo: string): Promise<Record<string, any> | null> =>
    ipcRenderer.invoke("extensions:fetchManifest", pluginId, repo),
};

export const coreExtensionsApi = {
  /** Returns the locally cached manifest (null if never downloaded). */
  getLocalManifest: (): Promise<{ updatedAt: string; plugins: Record<string, { version: string; name: string; file: string; voidenVersion?: string; repo: string }> } | null> =>
    ipcRenderer.invoke("coreExtensions:getLocalManifest"),

  /** Check GitHub for available updates without downloading. Returns per-plugin update info. */
  checkForUpdates: (): Promise<{
    plugins: Array<{
      pluginId: string
      currentVersion: string | null
      remoteVersion: string
      voidenVersion?: string
      hasUpdate: boolean
      compatible: boolean
      requiredAppVersion: string | null
    }>
    error?: string
  }> => ipcRenderer.invoke("coreExtensions:checkForUpdates"),

  /** Returns { pluginId: absoluteFilePath } for plugins pre-downloaded at Voiden build time. */
  getBundledPlugins: (): Promise<Record<string, string>> =>
    ipcRenderer.invoke("coreExtensions:getBundledPlugins"),

  /** Returns { pluginId: absoluteFilePath } for cached plugin bundles. */
  getCachedPlugins: (): Promise<Record<string, string>> =>
    ipcRenderer.invoke("coreExtensions:getCachedPlugins"),

  /** Checks each plugin's own repo for updates, downloads changed plugins.
   *  Pass a pluginId to scope the check to a single plugin. */
  checkAndUpdate: (pluginId?: string): Promise<{ updated: string[]; upToDate: boolean; incompatible: string[]; incompatibleVersions: { [id: string]: { version: string; requiredVoidenVersion: string } }; error?: string }> =>
    ipcRenderer.invoke("coreExtensions:checkAndUpdate", pluginId),

  /** Read a cached plugin bundle as a UTF-8 string (for Blob URL import). */
  readPluginFile: (filePath: string): Promise<string | null> =>
    ipcRenderer.invoke("coreExtensions:readPluginFile", filePath),

  /** Relaunch the app (app.relaunch + app.quit). */
  restart: (): Promise<void> =>
    ipcRenderer.invoke("coreExtensions:restart"),

  /** Fetch the remote core plugin registry and sync into app state.
   *  Call this when the Extension Browser opens — same pattern as community extensions. */
  fetchRegistry: (): Promise<void> =>
    ipcRenderer.invoke("coreExtensions:fetchRegistry"),

  /** Delete the OTA-cached bundle for a core plugin (does not remove it from the browser). */
  deleteCache: (pluginId: string): Promise<void> =>
    ipcRenderer.invoke("coreExtensions:deleteCache", pluginId),

  /** Returns parsed changelog.json for a cached plugin, or null if not available. */
  getChangelog: (pluginId: string): Promise<any[] | null> =>
    ipcRenderer.invoke("coreExtensions:getChangelog", pluginId),

  /** Returns results of all main-process extension load attempts (for startup log reporting). */
  getMainProcessResults: (): Promise<Array<{ id: string; success: boolean; path?: string; error?: string; duration: number }>> =>
    ipcRenderer.invoke("coreExtensions:getMainProcessResults"),

  /** Subscribe to main-process extension load events fired at runtime (e.g. after install). */
  onMainProcessExtensionLoaded: (callback: (result: { id: string; success: boolean; path?: string; error?: string; duration: number }) => void) => {
    const handler = (_: Electron.IpcRendererEvent, result: any) => callback(result);
    ipcRenderer.on("coreExtensions:mainProcessLoaded", handler);
    return () => ipcRenderer.removeListener("coreExtensions:mainProcessLoaded", handler);
  },
};

export const ipcApi = {
  on: (
    channel: string,
    listener: (event: Electron.IpcRendererEvent, ...args: any[]) => void,
  ) => {
    ipcRenderer.removeAllListeners(channel);
    ipcRenderer.on(channel, listener);
  },
  removeListener: (
    channel: string,
    listener: (event: Electron.IpcRendererEvent, ...args: any[]) => void,
  ) => {
    ipcRenderer.removeListener(channel, listener);
  },
  invoke: (channel: string, ...args: any[]) =>
    ipcRenderer.invoke(channel, ...args),
};

export const voidenApi = {
  getApyFiles: (directory: string) =>
    ipcRenderer.invoke("voiden-wrapper:getApyFiles", directory),
  getBlockContent: (filePath: string) =>
    ipcRenderer.invoke("voiden-wrapper:getBlockContent", filePath),
};

export const envApi = {
  load: () => ipcRenderer.invoke("env:load"),
  setActive: (envPath: string) => ipcRenderer.invoke("env:setActive", envPath),
  /**
   * Securely replace {{VARIABLE}} patterns in text.
   * Variables are replaced in Electron main process - UI never sees actual values.
   * @param text - Text containing {{VARIABLE}} patterns
   * @param environment - Use this environment instead of the active one
   * @returns Text with variables replaced
   */
  replaceVariables: (text: string, requestFilePath?: string, environment?: { name: string; profile: string }) =>
    ipcRenderer.invoke("env:replaceVariables", text, requestFilePath, environment),
  /** Remember ask-at-send values ({{?name}}) for this app session only. */
  setAskVariables: (values: Record<string, string>) =>
    ipcRenderer.invoke("env:setAskVariables", values),
  forRequest: (requestFilePath: string) =>
    ipcRenderer.invoke("env:forRequest", requestFilePath) as Promise<Record<string, string>>,
  /**
   * Get environment variable keys (names only) for autocomplete.
   * @returns Array of variable names (no values)
   */
  getKeys: (requestFilePath?: string) => ipcRenderer.invoke("env:getKeys", requestFilePath),
  extendEnvs: (comment: string, variables: [{ key: string; value: string }], envName?: string) =>
    ipcRenderer.invoke("env:extend-env-files", { comment, variables, envName }),
  getYamlTrees: (profile?: string) =>
    ipcRenderer.invoke(
      "env:getYamlTrees",
      profile ? { profile } : undefined,
    ) as Promise<{
      public: Record<string, unknown>;
      private: Record<string, unknown>;
    }>,
  saveYamlTrees: (
    publicTree: Record<string, unknown>,
    privateTree: Record<string, unknown>,
    profile?: string,
    projectPath?: string,
  ) =>
    ipcRenderer.invoke("env:saveYamlTrees", {
      publicTree,
      privateTree,
      profile,
      projectPath,
    }),
  getProfiles: () => ipcRenderer.invoke("env:getProfiles") as Promise<string[]>,
  getProfileFiles: () =>
    ipcRenderer.invoke("env:getProfileFiles") as Promise<Record<string, string>>,
  /**
   * Nested sub-project .voiden/ directories found elsewhere in a monorepo,
   * each with its "default" profile's public/private YAML trees already
   * loaded. `relPath` is the project-relative folder only (no filename).
   */
  getNestedEnvSources: () =>
    ipcRenderer.invoke("env:getNestedEnvSources") as Promise<
      Array<{
        projectPath: string;
        relPath: string;
        profile: string;
        public: Record<string, unknown>;
        private: Record<string, unknown>;
      }>
    >,
  setActiveProfile: (profile: string) =>
    ipcRenderer.invoke("env:setActiveProfile", profile),
  createProfile: (profile: string) =>
    ipcRenderer.invoke("env:createProfile", profile),
  deleteProfile: (profile: string) =>
    ipcRenderer.invoke("env:deleteProfile", profile),
  renameProfile: (oldName: string, newName: string) =>
    ipcRenderer.invoke("env:renameProfile", { oldName, newName }),
};

export const cookiesApi = {
  state: () => ipcRenderer.invoke("cookies:state"),
  list: () => ipcRenderer.invoke("cookies:list"),
  apply: (operations: unknown[], url?: string) => ipcRenderer.invoke("cookies:apply", operations, url),
  edit: (operations: unknown[]) => ipcRenderer.invoke("cookies:edit", operations),
  setEnabled: (enabled: boolean) => ipcRenderer.invoke("cookies:setEnabled", enabled),
};

export const requestApi = {
  /**
   * Send a request with environment variable replacement handled securely in Electron.
   * UI sends raw request with {{variables}}, Electron replaces and executes.
   * @param requestState - Request state with potential {{VARIABLE}} patterns
   * @param signalState - Abort signal state
   * @returns Response with status, headers, and body
   */
  sendSecure: (requestState: any, signalState?: any) =>
    ipcRenderer.invoke("send-secure-request", { requestState, signalState }),
  connectWss: (wsId: string) => ipcRenderer.invoke("ws-connect", wsId),
  sendMessage: (wsId: any, msg?: any) =>
    ipcRenderer.send("ws-send", { wsId, data: msg }),
  pauseWss: (obj: { wsId: string; reason: string }) =>
    ipcRenderer.send("ws-pause", obj),
  resumeWss: (wsId: string) => ipcRenderer.send("ws-resume", { wsId }),
  closeWss: (wsId: string) => ipcRenderer.send("ws-close", wsId),
  clearClosedWss: (wsId: string) => ipcRenderer.invoke("ws-clear-closed", wsId),
  listenSecure: (
    eventName: string,
    callback: (e: Electron.IpcRendererEvent, data: any) => void,
  ) => {
    const wrapped = (e: Electron.IpcRendererEvent, d: any) => callback(e, d);
    ipcRenderer.on(eventName, wrapped);
    return () => ipcRenderer.removeListener(eventName, wrapped);
  },
  connectGrpc: (grpcId: string) => ipcRenderer.invoke("grpc:connect", grpcId),
  sendGrpcMessage: (grpcId: string, payload: string) =>
    ipcRenderer.invoke("grpc:send", grpcId, payload),
  endGrpc: (grpcId: string) => ipcRenderer.invoke("grpc:end", grpcId),
  cancelGrpc: (grpcId: string) => ipcRenderer.invoke("grpc:cancel", grpcId),
  closeGrpc: (grpcId: string) => ipcRenderer.invoke("grpc:close", grpcId),

  // GraphQL Subscription methods
  connectGraphQLSubscription: (subscriptionId: string) =>
    ipcRenderer.invoke("connect-graphql-subscription", subscriptionId),
  closeGraphQLSubscription: (subscriptionId: string, reason?: string) =>
    ipcRenderer.invoke("close-graphql-subscription", {
      subscriptionId,
      reason,
    }),
};

export const scriptApi = {
  executePython: (payload: any) =>
    ipcRenderer.invoke("script:executePython", payload),
  executeNode: (payload: any) =>
    ipcRenderer.invoke("script:executeNode", payload),
};

export const fileLinkApi = {
  exists: (absolutePath: string) =>
    ipcRenderer.invoke("fileLink:exists", absolutePath),
};

export const utilsApi = {
  pathJoin: (...paths: string[]) =>
    ipcRenderer.invoke("utils:pathJoin", ...paths),
  /** Open a URL in the system default browser. */
  openExternalUrl: (url: string) =>
    ipcRenderer.send("open-external", url),
  /**
   * Resolves a dragged File object's real filesystem path. Electron removed
   * direct `.path` access on File objects from drag-and-drop events around
   * v30+ (a deliberate Chromium-security-driven change, not a bug — see
   * electron/electron#44370, #44600, #47284) — webUtils.getPathForFile is
   * the replacement, and per Electron's own docs it only works called from
   * here (a preload script), not directly from renderer code even though
   * contextIsolation is otherwise transparent to it. A File object survives
   * the contextBridge call (Files/Blobs are structured-cloneable), so this
   * can be called directly with the File dropped in the renderer.
   */
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
};

export const userSettingsApi = {
  get: (): Promise<Settings> => ipcRenderer.invoke("usersettings:get"),
  set: (patch: Partial<Settings>): Promise<Settings> =>
    ipcRenderer.invoke("usersettings:set", patch),
  reset: (): Promise<Settings> => ipcRenderer.invoke("usersettings:reset"),
  toggleEarlyAccess: (
    enable: boolean,
  ): Promise<{ confirmed: boolean; settings?: Settings }> =>
    ipcRenderer.invoke("usersettings:toggleEarlyAccess", enable),
  onChange: (cb: (next: Settings) => void) => {
    const handler = (_: unknown, next: Settings) => cb(next);
    ipcRenderer.on("settings:changed", handler);
    // return unsubscribe
    return () => ipcRenderer.removeListener("settings:changed", handler);
  },
};

export const pluginSettingsApi = {
  get: (pluginId: string, key: string): Promise<unknown> =>
    ipcRenderer.invoke('pluginSettings:get', pluginId, key),
  getAll: (pluginId: string): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke('pluginSettings:getAll', pluginId),
  set: (pluginId: string, key: string, value: unknown): Promise<void> =>
    ipcRenderer.invoke('pluginSettings:set', pluginId, key, value),
  delete: (pluginId: string, key: string): Promise<void> =>
    ipcRenderer.invoke('pluginSettings:delete', pluginId, key),
  onChanged: (cb: (pluginId: string, key: string, value: unknown) => void): (() => void) => {
    const handler = (_: unknown, pluginId: string, key: string, value: unknown) =>
      cb(pluginId, key, value);
    ipcRenderer.on('pluginSettings:changed', handler);
    return () => ipcRenderer.removeListener('pluginSettings:changed', handler);
  },
};

export const fontsApi = {
  install: (): Promise<{
    success: boolean;
    error?: string;
    alreadyInstalled?: boolean;
  }> => ipcRenderer.invoke("fonts:install"),
  uninstall: (): Promise<{ success: boolean }> =>
    ipcRenderer.invoke("fonts:uninstall"),
  getPath: (): Promise<string | null> => ipcRenderer.invoke("fonts:getPath"),
  getAsBase64: (fontFileName: string): Promise<string | null> =>
    ipcRenderer.invoke("fonts:getAsBase64", fontFileName),
};

export const cliApi = {
  isInstalled: (): Promise<boolean> => ipcRenderer.invoke("cli:isInstalled"),
  install: (): Promise<{ success: boolean; message: string; command?: string }> =>
    ipcRenderer.invoke("cli:install"),
  uninstall: (): Promise<{ success: boolean; message: string; command?: string }> =>
    ipcRenderer.invoke("cli:uninstall"),
  showInstructions: (): Promise<void> =>
    ipcRenderer.invoke("cli:showInstructions"),
};

export const skillsApi = {
  setClaude: (
    enabled: boolean,
  ): Promise<{ success: boolean; message?: string }> =>
    ipcRenderer.invoke("skills:setClaude", enabled),
  setCodex: (
    enabled: boolean,
  ): Promise<{ success: boolean; message?: string }> =>
    ipcRenderer.invoke("skills:setCodex", enabled),
};

export const mcpApi = {
  /** Registers .mcp.json/config.toml for the active project and refreshes
   *  the composed skill — a discoverable shortcut for Settings' "AI Skills"
   *  toggle, project-scoped, without installing the separate standalone
   *  voiden-mcp skill or touching that toggle's own persisted state. */
  initialize: (): Promise<{ success: boolean; message?: string }> =>
    ipcRenderer.invoke("mcp:initialize"),
  /** Unregisters the active project's .mcp.json entry only — project-scoped,
   *  does not touch Codex's global config section or either installed
   *  skill (those aren't specific to this project). */
  disable: (): Promise<{ success: boolean; message?: string }> =>
    ipcRenderer.invoke("mcp:disable"),
  /** Whether the active project already has .mcp.json/config.toml registered. */
  status: (): Promise<{ registered: boolean }> =>
    ipcRenderer.invoke("mcp:status"),
};

export const variablesApi = {
  getKeys: (envKey?: string) => ipcRenderer.invoke("variables:getKeys", envKey),
  /** Returns only the vars for the specified env bucket (not merged with global). */
  read: (envKey?: string) => ipcRenderer.invoke("variables:read", envKey),
  /** Returns merged global + env-specific vars for the given env. */
  readMerged: (envKey?: string) =>
    ipcRenderer.invoke("variables:readMerged", envKey),
  /** Returns the currently active env key ("__global__" when none selected). */
  getActiveEnvKey: () => ipcRenderer.invoke("variables:getActiveEnvKey"),
  get: (key: string, envKey?: string) =>
    ipcRenderer.invoke("variables:get", key, envKey),
  set: (key: string, value: any, envKey?: string) =>
    ipcRenderer.invoke("variables:set", key, value, envKey),
  writeVariables: (content: string | Record<string, any>, envKey?: string) =>
    ipcRenderer.invoke("variables:writeVariables", content, envKey),
  mergeVariables: (vars: Record<string, any>, envKey?: string) =>
    ipcRenderer.invoke("variables:mergeVariables", vars, envKey),
  deleteKey: (key: string, envKey?: string) =>
    ipcRenderer.invoke("variables:deleteKey", key, envKey),
};

export const projectApi = {
  getLocked: (projectRoot: string): Promise<boolean> =>
    ipcRenderer.invoke("project:getLocked", projectRoot),
  setLocked: (projectRoot: string, locked: boolean): Promise<boolean> =>
    ipcRenderer.invoke("project:setLocked", projectRoot, locked),
  isPathInsideLocked: (filePath: string): Promise<boolean> =>
    ipcRenderer.invoke("project:isPathInsideLocked", filePath),
  onLockedChanged: (
    cb: (payload: { projectRoot: string; locked: boolean }) => void,
  ) => {
    const handler = (
      _: Electron.IpcRendererEvent,
      payload: { projectRoot: string; locked: boolean },
    ) => cb(payload);
    ipcRenderer.on("project:locked-changed", handler);
    return () => ipcRenderer.removeListener("project:locked-changed", handler);
  },
};

export const mainWindow = {
  minimize: () => ipcRenderer.invoke("mainwindow:minimize"),
  maximize: () => ipcRenderer.invoke("mainwindow:maximize"),
  close: () => ipcRenderer.invoke("mainwindow:close"),
  closeAndDeleteState: () =>
    ipcRenderer.invoke("mainwindow:closeAndDeleteState"),
  isMaximized: () => ipcRenderer.invoke("mainwindow:isMaximized"),
};
