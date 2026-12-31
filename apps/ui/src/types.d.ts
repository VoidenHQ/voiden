// React 18 doesn't include `inert` in its HTML attribute types.
declare module 'react' {
  interface HTMLAttributes<T> {
    inert?: '' | undefined;
  }
}

export interface FileTree {
  name: string;
  path: string;
  type: "file" | "folder";
  children: FileTree[] | undefined;
}

export interface FileTreeItem {
  path: string;
  type: "file" | "folder";
  name: string;
  isProjectRoot?: boolean;
}

export interface TabState {
  filePath: string;
  isActive: boolean;
  isDirty: boolean;
  displayName: string;
  lastAccessed: string;
}

export interface DocumentState {
  content: string;
  savedContent: string;
  lastModified: number;
  error: Error | null;
}

export interface SearchResult {
  path: string;
  line: number;
  col: number;
  preview: string;
  colInPreview: number;
  matchLength: number;
}

export {};

declare global {
  /** A profile in .voiden/certificates.yaml (mirrors @voiden/executors ClientCertificateProfile). */
  type ClientCertificateProfile = {
    name: string;
    hosts: string[];
    cert?: string;
    key?: string;
    pfx?: string;
    ca?: string;
    passphrase?: string;
  };
  interface Window {
    __EXTENSION_HOOK__?: string;
    electron?: {
      isApp: boolean;
      openExternal: (url: string) => void;
      onLogin: (
        callback: (event: Electron.IpcRendererEvent, url: string) => void,
      ) => void;
      removeListener: (channel: string) => void;
      sendRequest: (
        urlForRequest: string,
        fetchOptions: RequestInit,
        signalState?: {
          aborted: boolean;
        },
      ) => Promise<Response>;
      connectWss: (wsId: string) => Promise<void>;
      getVersion: () => Promise<string>;
      checkForUpdates: (channel: "stable" | "early-access") => Promise<{ available: boolean; version?: string }>;
      onUpdateProgress: (callback: (progress: { percent?: number; bytesPerSecond?: number; transferred?: number; total?: number; status: string }) => void) => () => void;
      readUpdaterLog: () => Promise<string>;
      getUpdaterLogPath: () => Promise<string>;
      mainwindow: {
        minimize: () => void;
        maximize: () => void;
        close: () => void;
        isMaximized: () => Promise<boolean>;
      };
      utils: {
        pathJoin: (...paths: string[]) => Promise<string>;
        /** Resolves a dragged File's real filesystem path — needed for
         * directories, since Electron no longer exposes `.path` directly on
         * a drag-and-drop File object (see the preload implementation for
         * why). Regular files don't need this — their content is read via
         * `file.arrayBuffer()` instead, which doesn't depend on a path. */
        getPathForFile: (file: File) => string;
      };
      dialog: {
        openFile: (options: Electron.OpenDialogOptions) => Promise<string[]>;
      };
      directories: {
        list: () => Promise<string[]>;
        getActive: () => Promise<string | undefined>;
        setActive: (path: string) => Promise<void>;
        onChange: (callback: (directoryPath: string) => void) => () => void;
      };
      active: {
        getDocument: () => Promise<string | null>;
        setDocument: (path: string) => Promise<void>;
        getTabs: () => Promise<TabState[]>;
        addTab: (filePath: string) => Promise<void>;
        closeTab: (filePath: string) => Promise<void>;
        closeAllTabs: () => Promise<void>;
        closeTabsToRight: (filePath: string) => Promise<void>;
        closeOtherTabs: (filePath: string) => Promise<void>;
        setTabDirty: (filePath: string, isDirty: boolean) => Promise<void>;
        activateTab: (filePath: string) => Promise<void>;
        onTabsChanged: (callback: () => void) => () => void;
      };
      files: {
        tree: (projectName: string) => Promise<FileTree>;
        expandDir: (dirPath: string) => Promise<FileTree[]>;
        flatList: (rootDir: string, sessionId?: string | null, query?: string, currentFilePath?: string) => Promise<{ name: string; path: string }[]>;
        flatListCloseSession: (sessionId: string) => Promise<void>;
        read: (path: string) => Promise<string>;
        /** Size, kind and (for small images) the picture of a file, so binary files can be shown. */
        readBlob: (path: string) => Promise<{
          exists: boolean;
          size: number;
          binary: boolean;
          category: "image" | "document" | "audio" | "video" | "font" | "archive" | "executable" | "database" | "binary" | "text";
          label: string;
          dataUrl?: string;
        } | null>;
        write: (
          path: string | null,
          content: string,
          tabId?: string,
        ) => Promise<string | null>;
        create: (
          projectName: string,
          fileName: string,
        ) => Promise<{
          name: string;
          path: string;
        }>;
        createVoid: (
          projectName: string,
          fileName: string,
        ) => Promise<{
          name: string;
          path: string;
        }>;
        createDirectory: (path: string, dirName?: string) => Promise<string>;
        getDirectoryExist: (path: string, dirName?: string) => Promise<boolean>;
        getFileExist: (path: string, fileName?: string) => Promise<boolean>;
        createProjectDirectory: (data: string) => Promise<string>;
        bootstrapProject: (
          targetDirectory: string,
          withSampleProject: boolean,
          projectName?: string,
        ) => Promise<{ projectPath: string; welcomeFile: string | null }>;
        createPlayground: (targetDirectory: string) => Promise<{ projectPath: string; welcomeFile: string }>;
        scanProjectSetup: (projectPath: string) => Promise<{ voidCount: number; specs: string[]; envFiles: string[] }>;
        delete: (path: string) => Promise<boolean>;
        rename: (
          oldPath: string,
          newName: string,
        ) => Promise<{ success: boolean; error?: string }>;
        showFileContextMenu: (data: FileTreeItem & { pluginItems?: Array<{ id: string; label: string }> }) => void;
        showBulkDeleteMenu: (data: FileTreeItem[]) => void;
        onPluginFileContextAction: (callback: (data: { id: string; target: FileTreeItem }) => void) => () => void;
        onFileMenuCommand: (
          callback: (command: string, data: FileTreeItem) => void,
        ) => () => void;
        move: (
          dragIds: string[],
          parentId: string,
        ) => Promise<{
          success: boolean;
          moved: string[];
          conflicts: { dragId: string; targetPath: string; fileName: string }[];
          error?: string;
        }>;
        moveForce: (
          conflicts: { dragId: string; targetPath: string; fileName: string }[],
        ) => Promise<{ success: boolean; error?: string }>;
        deleteDirectory: (path: string) => Promise<boolean>;
        bulkDelete: (items: FileTreeItem[]) => Promise<boolean>;
        deleteItems: (items: FileTreeItem[]) => Promise<void>;
        revealInFinder: (path: string) => Promise<void>;
        setTreeFocusState: (item: FileTreeItem | null) => void;
        getFiles: (
          filePaths: string[],
          isExternal?: boolean,
        ) => Promise<
          {
            filePath: string;
            fileName: string;
            mimeType: string | null;
            data: string | null;
            error?: string;
          }[]
        >;
        getVoidFiles: () => Promise<
          {
            id: string;
            type: string;
            title: string;
            source: string;
            content: string;
          }[]
        >;
        drop: (
          targetPath: string,
          fileName: string,
          fileData: Uint8Array,
          overwrite?: boolean,
        ) => Promise<{ success: boolean; exists?: boolean; error?: string }>;
        dropFolder: (
          targetPath: string,
          sourcePath: string,
        ) => Promise<{
          success: boolean;
          name?: string;
          path?: string;
          error?: string;
        }>;
        resolveInheritedChain: (filePath: string, workspaceRoot: string) => Promise<string[]>;
        createInheritedConfig: (folderPath: string) => Promise<{ path: string; created: boolean }>;
        onReferencesUpdated: (
          callback: (filePaths: string[]) => void,
        ) => () => void;
        onSaveUnsavedForPaths: (
          callback: (requestId: string, paths: string[]) => void,
        ) => () => void;
        acknowledgeUnsavedSaved: (requestId: string) => void;
        replyUnsavedTabs: (requestId: string, titles: string[]) => void;
      };
      startSearch: (args: { query: string; matchCase: boolean; matchWholeWord: boolean; useRegex: boolean; useMultiline: boolean; searchId: number; fileMask?: string; dirMask?: string; includeHidden?: boolean }) => void;
      cancelSearch: (searchId: number) => void;
      replaceMatch: (args: { path: string; line: number; col: number; query: string; replacement: string; matchCase: boolean; matchWholeWord: boolean; useRegex: boolean; useMultiline: boolean }) => Promise<{ success: boolean; updatedPaths: string[]; replacement?: string; error?: string }>;
      replaceInFiles: (args: { query: string; replacement: string; matchCase: boolean; matchWholeWord: boolean; useRegex: boolean; useMultiline: boolean; paths: string[] }) => Promise<{ replacedCount: number; updatedPaths: string[]; replacements?: Record<string, string[]>; error?: string }>;
      searchInFile: (args: { path: string; query: string; matchCase: boolean; matchWholeWord: boolean; useRegex: boolean; useMultiline: boolean }) => Promise<{ results: SearchResult[] }>;
      listDirs: (parent?: string) => Promise<string[]>;
      onSearchResult: (cb: (data: { searchId: number; result: SearchResult }) => void) => () => void;
      onSearchDone: (cb: (data: { searchId: number; error?: string }) => void) => () => void;
      git: {
        getBranches: () => Promise<{ branches: string[]; activeBranch: string }>;
        checkout: (projectPath: string, branch: string) => Promise<{ activeBranch: string; branches: string[] }>;
        createBranch: (projectPath: string, branch: string) => Promise<{ activeBranch: string; branches: string[] }>;
        createBranchFrom: (projectPath: string, branch: string, fromBranch: string) => Promise<{ activeBranch: string; branches: string[] }>;
        updateGitignore: (filePatterns: string | string[], rootDir?: string) => Promise<void>;
        diffBranches: (baseBranch: string, compareBranch: string, repo?: string | null) => Promise<{
          summary: { files: number; insertions: number; deletions: number };
          files: { status: string; path: string; oldPath: string | null }[];
        }>;
        diffFile: (
          baseBranch: string,
          compareBranch: string,
          filePath: string,
          repo?: string | null,
        ) => Promise<string>;
        getFileAtBranch: (
          branch: string,
          filePath: string,
          repo?: string | null,
        ) => Promise<string | null>;
        /** One side of a diff, described without reading binary files as text. `ref` null is the working copy. */
        getFileBlob: (ref: string | null, filePath: string, repo?: string | null) => Promise<{
          exists: boolean;
          size: number;
          binary: boolean;
          category: "image" | "document" | "audio" | "video" | "font" | "archive" | "executable" | "database" | "binary" | "text";
          label: string;
          dataUrl?: string;
        } | null>;
        /** Resolve a binary conflict by keeping one whole version. */
        resolveBinaryConflict: (file: string, side: "current" | "incoming", repo?: string | null) => Promise<{ success: boolean }>;
        /** `repo` pins the call to one repo; omitted, the repo selected in Source Control is used. */
        getRepoRoot: (repo?: string | null) => Promise<string | null>;
        /**
         * Last commit that touched a file (absolute path), in the file's own repository, and whether
         * the file has uncommitted changes. Null outside git or when the file was never committed.
         */
        fileRevision: (absPath: string) => Promise<{ commit: string; shortHash: string; subject: string; dirty: boolean } | null>;
        /** Git repos in the active project (cheap: no git processes), and the one Source Control works on. */
        listRepos: (refresh?: boolean) => Promise<{
          repos: { path: string; name: string; relativePath: string; branch: string | null }[];
          selected: string | null;
        }>;
        selectRepo: (repo: string) => Promise<string>;
        getStatus: () => Promise<{
          files: { path: string; status: string; index: string; workingTree: string }[];
          staged: string[];
          modified: string[];
          untracked: string[];
          deleted: string[];
          renamed: { from: string; to: string }[];
          conflicted: string[];
          published: boolean;
          current: string;
          tracking: string | null;
          ahead: number;
          behind: number;
          outgoing: boolean;
        }>;
        clone: (
          repoUrl: string,
          authOptions?: { token?: string; sshKeyPath?: string; sshPassphrase?: string; useSshAgent?: boolean },
        ) => Promise<{ clonedPath: string; clonedInPlace: boolean; isNewProject: boolean; lfsWarning?: boolean; emptyRepo?: boolean }>;
        stage: (files: string[]) => Promise<boolean>;
        unstage: (files: string[]) => Promise<boolean>;
        commit: (message: string) => Promise<any>;
        discard: (files: string[]) => Promise<boolean>;
        getLog: (limit?: number) => Promise<{
          all: {
            hash: string;
            shortHash: string;
            message: string;
            author: string;
            date: string;
            refs: string;
            parents: string[];
          }[];
          latest: any;
        }>;
        getCommitFiles: (commitHash: string) => Promise<{
          path: string;
          oldPath?: string;
          status: 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U';
          changes: number;
          insertions: number;
          deletions: number;
        }[]>;
        getCommitDetails: (commitHash: string) => Promise<{
          hash: string;
          shortHash: string;
          authorName: string;
          authorEmail: string;
          authorDate: string;
          committerName: string;
          committerEmail: string;
          committerDate: string;
          parents: string[];
          refs: string;
          subject: string;
          body: string;
        } | null>;
        getAuthorAvatar: (email: string, commitHash: string) => Promise<string | null>;
        fetchRemote: () => Promise<boolean | null>;
        push: () => Promise<{ branch: string }>;
        pull: () => Promise<any>;
        stash: (message?: string) => Promise<boolean>;
        stashList: () => Promise<{ index: number; ref: string; message: string; date: string }[]>;
        stashPop: (index: number) => Promise<boolean>;
      };
      plugins: {
        get: () => Promise<string[]>;
      };
      state: {
        get: () => Promise<any>;
        getPanelTabs: (panelId: string) => Promise<any>;
        getProjects: () => Promise<any>;
        openProject: (projectPath: string) => Promise<any>;
        setActiveProject: (projectPath: string) => Promise<any>;
        emptyActiveProject: () => Promise<void>;
        addPanelTab: (
          panelId: string,
          tab: any,
        ) => Promise<{ tabId: string; alreadyExists: boolean }>;
        activatePanelTab: (
          panelId: string,
          tabId: string,
        ) => Promise<{ panelId: string; tabId: string }>;
        closePanelTab: (
          panelId: string,
          tabId: string,
          unsavedContent?: string,
        ) => Promise<{ panelId: string; tabId: string; canceled?: boolean }>;
        closePanelTabs: (
          panelId: string,
          tabs: Array<{ tabId: string; unsavedContent?: string }>,
        ) => Promise<{
          panelId: string;
          closedTabs: Array<{ tabId: string; panelId: string }>;
          canceledTabs: Array<{ tabId: string; panelId: string }>;
          allClosed: boolean;
        }>;
        renameFile: (
          oldPath: string,
          newName: string,
        ) => Promise<
          | { success: true; data: { path: string; name: string } }
          | { success: false; error?: string }
        >;
        getOnboarding: () => Promise<boolean>;
        updateOnboarding: (onboarding: boolean) => Promise<any>;
        duplicatePanelTab: (
          panelId: string,
          tabId: string,
        ) => Promise<{ panelId: string; tabId: string }>;
        reloadPanelTab: (
          panelId: string,
          tabId: string,
        ) => Promise<{ panelId: string; tabId: string }>;
        reorderTabs: (panelId: string, tabs: any[]) => Promise<void>;
        promotePendingTab: (panelId: string, tabId: string) => Promise<{ panelId: string; tabId: string }>;
      };

      tab: {
        getContent: (tab: any) => Promise<any>;
        activate: (panelId: string, tabId: string) => Promise<any>;
        registerPanel: (panelId: string, tab: any) => Promise<any>;
        add: (tabId: string, tab: any) => Promise<any>;
        getActiveTab: () => Promise<any>;
      };
      terminal: {
        sendInput: (data: { id: string; data: string }) => void;
        onOutput: (id: string, callback: (data: string) => void) => () => void;
        attachOrCreate: (params: {
          tabId: string;
          cwd: string;
          cols?: number;
          rows?: number;
        }) => Promise<{ id: string; buffer: string; isNew: boolean; notice?: string }>;
        detach: (id: string) => void;
        resize: (data: { id: string; cols: number; rows: number }) => void;
        /** `shell` (a profile id from listShells) opens the terminal in that shell instead of the default. */
        new: (panelId: string, shell?: string) => Promise<{ panelId: string; tabId: string }>;
        /** Installed shells (cheap: file checks only, cached), the effective default, and the configured setting. */
        listShells: (refresh?: boolean) => Promise<{
          shells: { id: string; name: string; path: string; args: string[] }[];
          defaultId: string;
          configured: string;
        }>;
        /** Restart a terminal tab in another shell, keeping the tab. */
        switchShell: (tabId: string, shell: string) => Promise<{ title: string }>;
        onExit: (
          id: string,
          callback: (exitInfo: { exitCode: number; signal: number }) => void,
        ) => () => void;
      };
      sidebar: {
        getTabs: (sidebarId: "left" | "right") => Promise<any>;
        activateTab: (
          sidebarId: "left" | "right",
          tabId: string,
        ) => Promise<any>;
        registerSidebarTab: (
          sidebarId: "left" | "right",
          tab: {
            extensionId: string;
            id: string;
            title: string;
          },
        ) => Promise<any>;
      };
      settings: {
        get: () => Promise<any>;
      };
      extensions: {
        getAll: () => Promise<any>;
        get: (extensionId: string) => Promise<any>;
        install: (extension: any) => Promise<any>;
        installFromZip: () => Promise<any>;
        uninstall: (extensionId: string) => Promise<any>;
        setEnabled: (extensionId: string, enabled: boolean) => Promise<any>;
        openDetails: (extension: any) => Promise<any>;
        update: (extensionId: string) => Promise<any>;
        updateCoreMeta: (pluginId: string, meta: Record<string, any>) => Promise<void>;
        reinstallCore: (pluginId: string) => Promise<{ success: boolean }>;
      };
      ipc: {
        on: (
          channel: string,
          listener: (event: Electron.IpcRendererEvent, ...args: any[]) => void,
        ) => void;
        removeListener: (
          channel: string,
          listener: (event: Electron.IpcRendererEvent, ...args: any[]) => void,
        ) => void;
        invoke: (channel: string, ...args: any[]) => Promise<any>;
      };
      voiden: {
        getApyFiles: (directory: string, currentFile: string) => Promise<any>;
        getBlockContent: (filePath: string) => Promise<any>;
      };
      env: {
        load: () => Promise<any>;
        setActive: (envPath: string) => Promise<any>;
        extendEnvs: (
          comment: string,
          variables: [{ key: string; value: Record<string, string> }],
        ) => Promise<void>;
        replaceVariables: (
          text: string,
          requestFilePath?: string,
          environment?: { name: string; profile: string },
        ) => Promise<string>;
        setAskVariables: (values: Record<string, string>) => Promise<boolean>;
        forRequest: (requestFilePath: string) => Promise<Record<string, string>>;
        getKeys: (requestFilePath?: string) => Promise<string[]>;
        getYamlTrees: (profile?: string) => Promise<{
          public: Record<string, unknown>;
          private: Record<string, unknown>;
        }>;
        saveYamlTrees: (
          publicTree: Record<string, unknown>,
          privateTree: Record<string, unknown>,
          profile?: string,
          projectPath?: string,
        ) => Promise<void>;
        getProfiles: () => Promise<string[]>;
        getProfileFiles: () => Promise<Record<string, string>>;
        getNestedEnvSources: () => Promise<
          Array<{
            projectPath: string;
            relPath: string;
            profile: string;
            public: Record<string, unknown>;
            private: Record<string, unknown>;
          }>
        >;
        setActiveProfile: (profile: string) => Promise<void>;
        createProfile: (profile: string) => Promise<void>;
        deleteProfile: (profile: string) => Promise<void>;
        renameProfile: (oldName: string, newName: string) => Promise<void>;
      };
      fileLink: {
        exists: (absolutePath: string) => Promise<boolean>;
      };
      dataBlock: {
        /** Reads a data block's file with the runner's parser; `source` is project-relative. */
        load: (
          voidFilePath: string | undefined,
          source: string,
          limit?: number,
          offset?: number,
        ) => Promise<
          | { ok: true; path: string; total: number; columns: string[]; rows: { name?: string; values: Record<string, string> }[] }
          | { ok: false; error: string }
        >;
      };
      clientCertificates: {
        list: () => Promise<
          | { projectRoot: null }
          | { projectRoot: string; file: string; exists: boolean; profiles: ClientCertificateProfile[]; error?: string }
        >;
        save: (profiles: ClientCertificateProfile[]) => Promise<{ ok: true } | { ok: false; error: string }>;
        check: (profile: ClientCertificateProfile) => Promise<
          | { ok: true; subject?: string; issuer?: string; validTo?: string; expired?: boolean }
          | { ok: false; error: string }
        >;
      };
      userSettings: {
        get: () => Promise<any>;
        set: (patch: any) => Promise<any>;
        reset: () => Promise<any>;
        onChange: (callback: void) => Promise<any>;
        toggleEarlyAccess: (enable: boolean) => Promise<void>;
      };
      pluginSettings: {
        get: (pluginId: string, key: string) => Promise<unknown>;
        getAll: (pluginId: string) => Promise<Record<string, unknown>>;
        set: (pluginId: string, key: string, value: unknown) => Promise<void>;
        delete: (pluginId: string, key: string) => Promise<void>;
        onChanged: (cb: (pluginId: string, key: string, value: unknown) => void) => () => void;
      };
      themes: {
        list: () => Promise<{ id: string; name: string; type: string }[]>;
        load: (themeId: string) => Promise<{
          name: string;
          type: string;
          colors: Record<string, string>;
        } | null>;
      };
      fonts: {
        install: () => Promise<{
          success: boolean;
          error?: string;
          alreadyInstalled?: boolean;
        }>;
        uninstall: () => Promise<{ success: boolean }>;
        getPath: () => Promise<string | null>;
        getAsBase64: (fontFileName: string) => Promise<string | null>;
      };
      autosave: {
        save: (tabId: string, content: string) => Promise<{ success: boolean }>;
        load: (tabId: string) => Promise<{ content: string | null }>;
        delete: (tabId: string) => Promise<{ success: boolean }>;
      };
      variables: {
        getKeys: () => Promise<string[]>;
        read: () => Promise<Record<string, any>>;
        get: (key: string) => Promise<any>;
        set: (key: string, value: any) => Promise<boolean>;
        writeVariables: (
          content: string | Record<string, any>,
        ) => Promise<void>;
      };
      project: {
        getLocked: (projectRoot: string) => Promise<boolean>;
        setLocked: (projectRoot: string, locked: boolean) => Promise<boolean>;
        onLockedChanged: (
          cb: (payload: { projectRoot: string; locked: boolean }) => void,
        ) => () => void;
      };
      path: {
        toRelative: (base: string, target: string) => Promise<string>;
        toAbsolute: (base: string, maybeRelative: string) => Promise<string>;
        findProjectRoot: (filePath: string) => Promise<string | null>;
      };
      logger: {
        getLogs: () => Promise<any[]>;
        filterLogs: (category?: string, level?: string, sinceTimestamp?: number) => Promise<any[]>;
        getStats: () => Promise<Record<string, any>>;
        clearLogs: () => Promise<boolean>;
        exportLogs: () => Promise<string>;
        subscribe: (callback: (log: any) => void) => () => void;
      };
      processMonitor: {
        getActive: () => Promise<any[]>;
        clearHistory: () => Promise<boolean>;
        subscribe: (callback: (processes: any[]) => void) => () => void;
      };
      mcp: {
        initialize: () => Promise<{ success: boolean; message?: string }>;
        disable: () => Promise<{ success: boolean; message?: string }>;
        status: () => Promise<{ registered: boolean; cliInstalled: boolean }>;
      };
      trafficRecorder: {
        getState: () => Promise<{ status: any; exchanges: any[] }>;
        start: (options?: { port?: number; filter?: string[]; interceptHttps?: boolean; upstreamRejectUnauthorized?: boolean }) => Promise<{ status: any; exchanges: any[] }>;
        stop: () => Promise<{ status: any }>;
        clear: () => Promise<{ status: any; exchanges: any[] }>;
        remove: (id: string) => Promise<{ status: any; exchanges: any[] }>;
        onExchange: (callback: (entry: any) => void) => () => void;
        onStatus: (callback: (status: any) => void) => () => void;
      };
    };
    platform: NodeJS.Platform;
  }
}

export interface Extension {
  id: string;
  type: "core" | "community";
  name: string;
  description: string;
  author: string;
  version: string;
  enabled: boolean;
  readme: string;
  repo?: string;
  icon?: string;
  voidenVersion?: string;
  bundled?: boolean;
  installedPath?: string;
  latestVersion?: string;
  incompatibleLatestVersion?: string;
  requiredVoidenVersion?: string;
  isLocallyAvailable?: boolean;
  capabilities?: {
    blocks?: {
      owns?: string[];
      allowExtensions?: boolean;
      description?: string;
    };
    slashCommands?: {
      groups?: Array<{
        name: string;
        commands?: string[];
      }>;
    };
    paste?: {
      patterns?: Array<{
        name: string;
        description?: string;
        pattern?: string;
        handles?: string;
      }>;
      blockHandlers?: Array<{
        blockType: string;
        description?: string;
      }>;
    };
    editorActions?: {
      actions?: Array<{
        id: string;
        name: string;
        description?: string;
        icon?: string;
        fileTypes?: string[];
      }>;
      description?: string;
    };
    requestPipeline?: {
      buildHandler?: boolean;
      responseHandler?: boolean;
      description?: string;
    };
  };
  features?: string[];
  dependencies?: any;
}
