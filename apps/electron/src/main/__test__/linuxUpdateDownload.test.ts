import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

const h = vi.hoisted(() => ({
  temp: "",
  toasts: [] as Array<{ type: string; title: string; description: string }>,
  installs: [] as Array<{ args: string[]; sha: string; dirMode: number }>,
  responses: [] as Array<{ status: number; body?: Buffer; location?: string }>,
  requested: [] as string[],
  expected: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => h.temp, getVersion: () => "2.5.0", focus: vi.fn(), isPackaged: false, relaunch: vi.fn(), exit: vi.fn() },
  dialog: { showMessageBox: vi.fn(() => new Promise(() => {})) },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock("electron-updater", () => ({ autoUpdater: { on: vi.fn() } }));
vi.mock("../windowManager", () => ({
  windowManager: {
    browserWindow: {
      webContents: {
        send: (channel: string, p: any) => h.toasts.push({ type: channel, title: p.title, description: p.description }),
      },
    },
  },
}));
vi.mock("../settings", () => ({ getSettings: vi.fn(() => ({})), saveSettings: vi.fn() }));
vi.mock("../fileSystem", () => ({ flushRendererUnsavedForPaths: vi.fn() }));
vi.mock("../unsavedGuard", () => ({ approveQuit: vi.fn() }));
vi.mock("../launchRestore", () => ({ markRestoreWindowsOnRelaunch: vi.fn() }));
vi.mock("../extension/installCode", () => ({ installCode: vi.fn() }));
vi.mock("../updateIntegrity", async (orig) => ({ ...(await orig<any>()), expectedPackageSha256: h.expected }));

// pkexec: record what would be installed (and its hash), then succeed.
vi.mock("child_process", async (orig) => ({
  ...(await orig<any>()),
  execFile: vi.fn((cmd: string, args: string[], cb: (e: any, o: string, s: string) => void) => {
    const file = args[args.length - 1];
    h.installs.push({
      args: [cmd, ...args],
      sha: createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
      dirMode: fs.statSync(path.dirname(file)).mode & 0o777,
    });
    cb(null, "", "");
  }),
}));

// The network: each https.get takes the next queued response.
vi.mock("https", () => ({
  get: vi.fn((url: URL, _opts: unknown, cb: (res: any) => void) => {
    h.requested.push(String(url));
    const next = h.responses.shift()!;
    const res: any = new PassThrough();
    res.statusCode = next.status;
    res.headers = next.location ? { location: next.location } : { "content-length": String(next.body?.length ?? 0) };
    setImmediate(() => {
      cb(res);
      res.end(next.body ?? Buffer.alloc(0));
    });
    return { on: vi.fn().mockReturnThis() };
  }),
}));

import { downloadAndInstallPackage } from "../updates";

const PACKAGE = Buffer.from("pretend this is voiden_2.6.0_amd64.deb");
const PACKAGE_SHA = createHash("sha256").update(PACKAGE).digest("hex");
const URL_DEB = "https://voiden.md/api/download/stable/linux/x64/voiden_2.6.0_amd64.deb";

/** Run one update and wait until it installs or reports an error. */
async function runUpdate(url = URL_DEB) {
  downloadAndInstallPackage(url, "deb", "2.6.0");
  await vi.waitFor(() => {
    if (!h.installs.length && !h.toasts.some((t) => t.type === "toast:error")) throw new Error("still running");
  });
}

beforeEach(() => {
  h.temp = fs.mkdtempSync(path.join(os.tmpdir(), "voiden-update-test-"));
  h.toasts.length = 0;
  h.installs.length = 0;
  h.responses.length = 0;
  h.requested.length = 0;
  h.expected.mockReset();
});

afterEach(() => {
  fs.rmSync(h.temp, { recursive: true, force: true });
});

describe("Linux update download", () => {
  it("installs the package when its SHA-256 matches the GitHub release", async () => {
    h.expected.mockResolvedValue(PACKAGE_SHA);
    h.responses.push({ status: 200, body: PACKAGE });
    await runUpdate();

    expect(h.expected).toHaveBeenCalledWith("2.6.0", URL_DEB, expect.any(String));
    expect(h.installs).toHaveLength(1);
    expect(h.installs[0].args.slice(0, 3)).toEqual(["pkexec", "dpkg", "-i"]);
    expect(h.installs[0].sha).toBe(PACKAGE_SHA);
    expect(h.installs[0].dirMode).toBe(0o700);
    expect(h.toasts.filter((t) => t.type === "toast:error")).toEqual([]);
  });

  it("does not install a package that differs from the release", async () => {
    h.expected.mockResolvedValue(PACKAGE_SHA);
    h.responses.push({ status: 200, body: Buffer.from("tampered package") });
    await runUpdate();

    expect(h.installs).toEqual([]);
    expect(h.toasts.at(-1)?.title).toBe("Update Verification Failed");
    await vi.waitFor(() => expect(fs.readdirSync(h.temp)).toEqual([]));
  });

  it("does not download at all when the checksum can't be found", async () => {
    h.expected.mockRejectedValue(new Error("GitHub answered 404"));
    await runUpdate();

    expect(h.requested).toEqual([]);
    expect(h.installs).toEqual([]);
    expect(h.toasts.at(-1)?.description).toContain("GitHub answered 404");
  });

  it("reports only the reason it stopped, not the file error that cleaning up can cause", async () => {
    // Deleting the folder while the file is still being opened makes the open fail afterwards.
    const create = vi.spyOn(fs, "createWriteStream");
    h.expected.mockRejectedValue(new Error("GitHub answered 404"));
    await runUpdate();
    create.mock.results[0].value.emit("error", new Error("EINVAL: invalid argument, open"));
    create.mockRestore();

    const errors = h.toasts.filter((t) => t.type === "toast:error");
    expect(errors).toHaveLength(1);
    expect(errors[0].description).toContain("GitHub answered 404");
  });

  it("refuses a redirect to another host", async () => {
    h.expected.mockResolvedValue(PACKAGE_SHA);
    h.responses.push({ status: 302, location: "https://evil.example.com/voiden.deb" });
    await runUpdate();

    expect(h.requested).toEqual([URL_DEB]);
    expect(h.installs).toEqual([]);
    expect(h.toasts.at(-1)?.description).toContain("evil.example.com");
  });

  it("refuses a redirect to plain http", async () => {
    h.expected.mockResolvedValue(PACKAGE_SHA);
    h.responses.push({ status: 302, location: "http://voiden.md/voiden.deb" });
    await runUpdate();

    expect(h.installs).toEqual([]);
    expect(h.toasts.at(-1)?.description).toContain("not HTTPS");
  });

  it("follows a redirect to GitHub and still checks the hash", async () => {
    h.expected.mockResolvedValue(PACKAGE_SHA);
    h.responses.push({ status: 302, location: "https://objects.githubusercontent.com/x/voiden.deb" });
    h.responses.push({ status: 200, body: PACKAGE });
    await runUpdate();

    expect(h.requested).toEqual([URL_DEB, "https://objects.githubusercontent.com/x/voiden.deb"]);
    expect(h.installs).toHaveLength(1);
    expect(h.installs[0].sha).toBe(PACKAGE_SHA);
  });
});
