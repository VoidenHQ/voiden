import { shell } from "electron";

/**
 * Schemes Voiden hands to the operating system. Anything else (file:, smb:,
 * UNC paths, ms-msdt:, search-ms:, custom app schemes, ...) could open a local
 * program or leak credentials, and a link in a .void file from an untrusted
 * repository is enough to trigger it, so those are refused.
 */
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** Whether a URL may be opened outside the app. */
export function isSafeExternalUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.trim() === "") return false;
  try {
    return ALLOWED_EXTERNAL_PROTOCOLS.has(new URL(url.trim()).protocol);
  } catch {
    return false;
  }
}

/** shell.openExternal for http(s) and mailto links only; other URLs are refused. */
export async function openExternalSafely(url: unknown): Promise<void> {
  if (!isSafeExternalUrl(url)) {
    console.warn("[openExternal] Refused to open a URL that is not http(s) or mailto:", String(url).slice(0, 200));
    throw new Error("Only http, https and mailto links can be opened outside Voiden");
  }
  await shell.openExternal(url.trim());
}

/**
 * Keep a window on the app's own pages: window.open and link navigation never
 * load another page inside Voiden (where it would get the preload API). An
 * http(s) or mailto target opens in the user's browser instead; any other
 * scheme is dropped.
 */
export function guardWindowNavigation(win: Electron.BrowserWindow): void {
  const sameApp = (target: string) => {
    try {
      const to = new URL(target);
      const from = new URL(win.webContents.getURL());
      // A packaged build loads one file (index.html); any other local file,
      // such as an .html in an opened repository, is not the app.
      if (to.protocol === "file:" || from.protocol === "file:") {
        return to.protocol === from.protocol && to.pathname === from.pathname;
      }
      return to.origin === from.origin;
    } catch {
      return false;
    }
  };

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) openExternalSafely(url).catch(() => {});
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (sameApp(url)) return;
    event.preventDefault();
    if (isSafeExternalUrl(url)) openExternalSafely(url).catch(() => {});
  });

  win.webContents.on("will-attach-webview", (event) => event.preventDefault());
}
