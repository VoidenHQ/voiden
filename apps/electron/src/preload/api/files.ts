import { ipcRenderer } from "electron";
import { FileTreeItem } from "./types";

export const filesApi = {
  getFiles: (filePaths: string[], isExternal?: boolean) =>
    ipcRenderer.invoke("files:getFiles", filePaths, isExternal),
  tree: (directory: string) => ipcRenderer.invoke("files:tree", directory),
  expandDir: (dirPath: string) => ipcRenderer.invoke("files:expandDir", dirPath),
  expandDirAll: (dirPath: string): Promise<Record<string, any[]>> => ipcRenderer.invoke("files:expandDirAll", dirPath),
  flatList: (rootDir: string, sessionId?: string, query?: string): Promise<{ name: string; path: string; pathFragments?: any[]; filenameFragments?: any[] }[]> =>
    ipcRenderer.invoke("files:flatList", rootDir, sessionId, query),
  flatListCloseSession: (sessionId: string): void =>
    ipcRenderer.invoke("files:flatListCloseSession", sessionId),
  read: (path: string) => ipcRenderer.invoke("files:read", path),
  readBlob: (path: string) => ipcRenderer.invoke("files:readBlob", path),
  readChunk: (path: string, offset: number, size: number): Promise<{ content: string; bytesRead: number; nextOffset: number; done: boolean; totalSize: number }> =>
    ipcRenderer.invoke("files:readChunk", path, offset, size),
  write: (path: string, content: string, tabId?: string) =>
    ipcRenderer.invoke("files:write", path, content, tabId),
  appendChunk: (path: string, chunk: string, isFirst: boolean, isLast: boolean): Promise<string> =>
    ipcRenderer.invoke("files:appendChunk", path, chunk, isFirst, isLast),
  createVoid: (projectName: string, fileName: string): Promise<string> =>
    ipcRenderer.invoke("files:create-void", projectName, fileName),
  create: (projectName: string, fileName: string): Promise<string> =>
    ipcRenderer.invoke("files:create", projectName, fileName),
  createDirectory: (path: string, dirName?: string): Promise<string> =>
    ipcRenderer.invoke("files:createDirectory", path, dirName),
  getDirectoryExist: (path: string, dirName?: string): Promise<boolean> =>
    ipcRenderer.invoke("files:getDirectoryExist", path, dirName),
  getFileExist: (path: string, fileName?: string): Promise<boolean> =>
    ipcRenderer.invoke("files:getFileExist", path, fileName),
  createProjectDirectory: (dirName?: string): Promise<string> =>
    ipcRenderer.invoke("files:create-new-project", dirName),
  bootstrapProject: (
    targetDirectory: string,
    withSampleProject: boolean,
    projectName?: string,
  ): Promise<{ projectPath: string; welcomeFile: string | null }> =>
    ipcRenderer.invoke(
      "files:bootstrap-project",
      targetDirectory,
      withSampleProject,
      projectName,
    ),
  createPlayground: (targetDirectory: string): Promise<{ projectPath: string; welcomeFile: string }> =>
    ipcRenderer.invoke("files:create-playground", targetDirectory),
  scanProjectSetup: (projectPath: string): Promise<{ voidCount: number; specs: string[]; envFiles: string[] }> =>
    ipcRenderer.invoke("files:scan-project-setup", projectPath),
  delete: (path: string) => ipcRenderer.invoke("files:delete", path),
  rename: (
    oldPath: string,
    newName: string,
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("files:rename", oldPath, newName),
  showFileContextMenu: (data: FileTreeItem & { pluginItems?: Array<{ id: string; label: string }> }) =>
    ipcRenderer.send("show-file-context-menu", data),
  showBulkDeleteMenu: (data: FileTreeItem[]) =>
    ipcRenderer.send("show-bulk-delete-menu", data),
  onPluginFileContextAction: (
    callback: (data: { id: string; target: FileTreeItem }) => void,
  ) => {
    const handler = (_: unknown, data: { id: string; target: FileTreeItem }) => callback(data);
    ipcRenderer.on("plugin:file-context-action", handler);
    return () => ipcRenderer.removeListener("plugin:file-context-action", handler);
  },
  onFileMenuCommand: (
    callback: (command: string, data: FileTreeItem) => void,
  ) => {
    const handler = (
      _: unknown,
      args: { command: string; data: FileTreeItem },
    ) => {
      callback(args.command, args.data);
    };
    ipcRenderer.on("file-menu-command", handler);
    return () => {
      ipcRenderer.removeListener("file-menu-command", handler);
    };
  },
  move: (
    dragIds: string[],
    parentId: string,
  ): Promise<{
    success: boolean;
    moved: string[];
    conflicts: { dragId: string; targetPath: string; fileName: string }[];
    error?: string;
  }> => ipcRenderer.invoke("files:move", dragIds, parentId),
  moveForce: (
    conflicts: { dragId: string; targetPath: string; fileName: string }[],
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("files:moveForce", conflicts),
  drop: (
    targetPath: string,
    fileName: string,
    fileData: Uint8Array,
    overwrite?: boolean,
  ): Promise<{ success: boolean; exists?: boolean; error?: string }> =>
    ipcRenderer.invoke("files:drop", targetPath, fileName, fileData, overwrite),
  dropFolder: (
    targetPath: string,
    sourcePath: string,
  ): Promise<{
    success: boolean;
    name?: string;
    path?: string;
    error?: string;
  }> => ipcRenderer.invoke("files:dropFolder", targetPath, sourcePath),
  deleteDirectory: (path: string) =>
    ipcRenderer.invoke("files:deleteDirectory", path),
  bulkDelete: (items: FileTreeItem[]) =>
    ipcRenderer.invoke("files:bulkDelete", items),
  // Confirm + trash + tab-cleanup for one or more items — the same logic the
  // context menu's "Delete" item runs, exposed directly so the file tree's
  // keyboard shortcut can trigger it without a popup menu being open.
  deleteItems: (items: FileTreeItem[]) =>
    ipcRenderer.invoke("files:deleteItems", items),
  revealInFinder: (path: string) =>
    ipcRenderer.invoke("files:revealInFinder", path),
  // Reports the file tree's currently focused/selected item (or null on
  // blur) so the main process's Option+Cmd+R / Ctrl+Shift+R handler can
  // decide between "Reveal in Finder" and "Force Reload".
  setTreeFocusState: (item: FileTreeItem | null) =>
    ipcRenderer.send("filetree:focus-state", item),
  getVoidFiles: () => ipcRenderer.invoke("files:getVoidFiles"),
  listDir: (dirPath: string): Promise<string[]> => ipcRenderer.invoke("files:listDir", dirPath),
  stat: (filePath: string): Promise<{ exists: boolean; size?: number; mtime?: number }> => ipcRenderer.invoke("files:stat", filePath),
  hash: (filePath: string): Promise<{ exists: boolean; hash?: string; size?: number }> => ipcRenderer.invoke("files:hash", filePath),
  onReferencesUpdated: (callback: (filePaths: string[]) => void) => {
    const handler = (_: unknown, filePaths: string[]) => callback(filePaths);
    ipcRenderer.on("files:referencesUpdated", handler);
    return () => ipcRenderer.removeListener("files:referencesUpdated", handler);
  },
  onSaveUnsavedForPaths: (callback: (requestId: string, paths: string[], options?: { includeUntitled?: boolean }) => void) => {
    const handler = (_: unknown, requestId: string, paths: string[], options?: { includeUntitled?: boolean }) => callback(requestId, paths, options);
    ipcRenderer.on("files:saveUnsavedForPaths", handler);
    return () => ipcRenderer.removeListener("files:saveUnsavedForPaths", handler);
  },
  acknowledgeUnsavedSaved: (requestId: string, result?: { cancelled: boolean; failed: string[] }) => {
    ipcRenderer.send(`files:unsavedSavedAck:${requestId}`, result);
  },
  replyUnsavedTabs: (requestId: string, titles: string[]) => {
    ipcRenderer.send(`files:unsavedTabsReply:${requestId}`, titles);
  },
  resolveInheritedChain: (filePath: string, workspaceRoot: string): Promise<string[]> =>
    ipcRenderer.invoke("files:resolveInheritedChain", filePath, workspaceRoot),
  createInheritedConfig: (folderPath: string): Promise<{ path: string; created: boolean }> =>
    ipcRenderer.invoke("files:createInheritedConfig", folderPath),
};
