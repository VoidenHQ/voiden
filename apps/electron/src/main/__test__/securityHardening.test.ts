import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isSafeExternalUrl } from "../safeExternal";
import { isSafePathSegment, joinSafeSegment } from "../safePath";
import { shellSingleQuote } from "../shellQuote";

describe("isSafeExternalUrl", () => {
  it("allows http, https and mailto", () => {
    expect(isSafeExternalUrl("https://voiden.md/docs")).toBe(true);
    expect(isSafeExternalUrl("http://localhost:3000")).toBe(true);
    expect(isSafeExternalUrl("mailto:team@example.com")).toBe(true);
    expect(isSafeExternalUrl("  https://example.com  ")).toBe(true);
  });

  it("refuses schemes that open local programs or leak credentials", () => {
    for (const url of [
      "file:///Applications/Calculator.app",
      "smb://attacker/share",
      "\\\\attacker\\share",
      "ms-msdt:/id PCWDiagnostic",
      "search-ms:query=x",
      "javascript:alert(1)",
      "vscode://file/etc/passwd",
      "",
      "not a url",
    ]) {
      expect(isSafeExternalUrl(url), url).toBe(false);
    }
    expect(isSafeExternalUrl(undefined)).toBe(false);
    expect(isSafeExternalUrl(42)).toBe(false);
  });
});

describe("isSafePathSegment / joinSafeSegment", () => {
  it("accepts plain ids, including spaces and dots inside", () => {
    for (const id of ["voiden-rest-api", "My Theme", "tab_1.2", "a.b.c"]) expect(isSafePathSegment(id), id).toBe(true);
    expect(joinSafeSegment("/base", "voiden-rest-api", ".json")).toBe(path.join("/base", "voiden-rest-api.json"));
  });

  it("rejects ids that leave the folder", () => {
    for (const id of ["..", ".", "../x", "a/b", "a\\b", "/etc/passwd", "x\0y", ""]) {
      expect(isSafePathSegment(id), JSON.stringify(id)).toBe(false);
      expect(() => joinSafeSegment("/base", id), JSON.stringify(id)).toThrow("Invalid id");
    }
    expect(isSafePathSegment(undefined)).toBe(false);
  });
});

describe("shellSingleQuote", () => {
  it("keeps $(...), backticks, $VAR and quotes literal in /bin/sh", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "voiden-quote-test-"));
    const marker = path.join(dir, "pwned");
    const value = `key $(touch ${marker}) \`touch ${marker}\` $HOME it's "quoted"`;
    const out = execFileSync("/bin/sh", ["-c", `printf '%s' ${shellSingleQuote(value)}`]).toString();
    expect(out).toBe(value);
    expect(existsSync(marker)).toBe(false);
  });
});
