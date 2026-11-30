import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { readFileRevision } from "../gitFileRevision";

let repo: string;
let outside: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo }).toString().trim();
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
};
const commit = (message: string, ...files: string[]) => {
  git("add", "--", ...files);
  git("commit", "-qm", message);
  return git("rev-parse", "HEAD");
};
const revision = (hash: string, subject: string, dirty = false) => ({
  commit: hash,
  shortHash: git("rev-parse", "--short", hash),
  subject,
  dirty,
});

let loginCommit: string;
let usersCommit: string;

beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "voiden-file-revision-"));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "voiden-no-repo-"));
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  write("requests/login.void", "# Login\n");
  write("requests/users.void", "# Users\n");
  loginCommit = commit("Add login request", "requests/login.void", "requests/users.void");
  write("requests/users.void", "# Users v2\n");
  usersCommit = commit("Change users request", "requests/users.void");
});

afterAll(() => {
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

describe("readFileRevision", () => {
  it("returns the last commit that changed the file, not HEAD", async () => {
    expect(await readFileRevision(path.join(repo, "requests/login.void"))).toEqual(revision(loginCommit, "Add login request"));
    expect(await readFileRevision(path.join(repo, "requests/users.void"))).toEqual(revision(usersCommit, "Change users request"));
  });

  it("marks unstaged and staged changes as dirty", async () => {
    const file = path.join(repo, "requests/login.void");
    write("requests/login.void", "# Login edited\n");
    expect(await readFileRevision(file)).toEqual(revision(loginCommit, "Add login request", true));

    git("add", "--", "requests/login.void");
    expect((await readFileRevision(file))?.dirty).toBe(true);

    git("reset", "-q", "--", "requests/login.void");
    git("checkout", "--", "requests/login.void");
    expect((await readFileRevision(file))?.dirty).toBe(false);
  });

  it("follows new commits to the file", async () => {
    const file = path.join(repo, "requests/users.void");
    expect((await readFileRevision(file))?.commit).toBe(usersCommit);
    write("requests/users.void", "# Users v3\n");
    usersCommit = commit("Change users request again", "requests/users.void");
    expect(await readFileRevision(file)).toEqual(revision(usersCommit, "Change users request again"));
  });

  it("returns null for a file that was never committed", async () => {
    write("requests/draft.void", "# Draft\n");
    expect(await readFileRevision(path.join(repo, "requests/draft.void"))).toBeNull();
  });

  it("returns null outside a repository and for relative paths", async () => {
    fs.writeFileSync(path.join(outside, "loose.void"), "# Loose\n");
    expect(await readFileRevision(path.join(outside, "loose.void"))).toBeNull();
    expect(await readFileRevision("requests/login.void")).toBeNull();
    expect(await readFileRevision("")).toBeNull();
  });

  it("reads the commit when git is set to show signatures", async (ctx) => {
    const signed = fs.mkdtempSync(path.join(os.tmpdir(), "voiden-signed-"));
    try {
      const run = (...args: string[]) => execFileSync("git", args, { cwd: signed, stdio: "pipe" }).toString().trim();
      try {
        // SSH signing needs ssh-keygen and git 2.34+.
        execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path.join(signed, "key")], { stdio: "pipe" });
        fs.writeFileSync(path.join(signed, "signers"), `t@t ${fs.readFileSync(path.join(signed, "key.pub"), "utf8")}`);
        run("init", "-q");
        run("config", "user.email", "t@t");
        run("config", "user.name", "t");
        run("config", "gpg.format", "ssh");
        run("config", "user.signingkey", path.join(signed, "key.pub"));
        run("config", "gpg.ssh.allowedSignersFile", path.join(signed, "signers"));
        fs.writeFileSync(path.join(signed, "signed.void"), "# Signed\n");
        run("add", "--", "signed.void");
        run("commit", "-qS", "-m", "Signed request");
      } catch {
        ctx.skip();
      }
      run("config", "log.showSignature", "true");
      const hash = run("rev-parse", "HEAD");
      expect(await readFileRevision(path.join(signed, "signed.void"))).toMatchObject({ commit: hash, subject: "Signed request" });
    } finally {
      fs.rmSync(signed, { recursive: true, force: true });
    }
  });

  // `*` is not allowed in Windows file names.
  it.skipIf(process.platform === "win32")("treats the file name literally, not as a pathspec pattern", async () => {
    write("a*.void", "# Star\n");
    write("ab.void", "# AB\n");
    const starCommit = commit("Add star and ab", "a*.void", "ab.void");
    write("ab.void", "# AB v2\n");
    commit("Change ab", "ab.void");
    expect((await readFileRevision(path.join(repo, "a*.void")))?.commit).toBe(starCommit);
  });
});
