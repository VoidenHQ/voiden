import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {}, dialog: {}, shell: {}, ipcMain: {}, BrowserWindow: {} }));
vi.mock("../logger", () => ({ logger: {} }));
vi.mock("../fileWatcher", () => ({ setDeleting: vi.fn() }));
vi.mock("../tabs", () => ({ addTab: vi.fn() }));
vi.mock("../git", () => ({ aggregateGitStatus: vi.fn() }));
vi.mock("../eventBus", () => ({ default: {} }));
vi.mock("../windowManager", () => ({ windowManager: {} }));
vi.mock("../state", () => ({ getActiveProject: vi.fn() }));
vi.mock("../settings", () => ({ getSettings: vi.fn() }));
vi.mock("../projectUtils", () => ({ ensureVoidenProjectMetadata: vi.fn() }));

import { dropFiles } from "../fileSystem";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("dropFiles", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "voiden-drop-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("adds a new file", async () => {
    expect(await dropFiles(dir, "login.void", bytes("new"))).toMatchObject({ success: true });
    expect(readFileSync(path.join(dir, "login.void"), "utf8")).toBe("new");
  });

  it("keeps an existing file with the same name and reports it", async () => {
    writeFileSync(path.join(dir, "login.void"), "mine");
    expect(await dropFiles(dir, "login.void", bytes("other"))).toMatchObject({ success: false, exists: true });
    expect(readFileSync(path.join(dir, "login.void"), "utf8")).toBe("mine");
  });

  it("replaces the file when asked to", async () => {
    writeFileSync(path.join(dir, "login.void"), "mine");
    expect(await dropFiles(dir, "login.void", bytes("other"), true)).toMatchObject({ success: true });
    expect(readFileSync(path.join(dir, "login.void"), "utf8")).toBe("other");
  });

  it("reports a file it could not write", async () => {
    const result = await dropFiles(path.join(dir, "missing"), "login.void", bytes("new"));
    expect(result).toMatchObject({ success: false, exists: false });
    expect(result.error).toBeTruthy();
  });
});
