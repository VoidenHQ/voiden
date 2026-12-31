import { describe, expect, it } from "vitest";
import YAML from "yaml";
import {
  detectHardcodedSecrets,
  replaceSecretWithVariable,
  secretFingerprint,
  uniqueEnvName,
} from "../hardcodedSecrets";

const fence = (yaml: string) => "```void\n---\n" + yaml + "\n---\n```\n";

describe("detectHardcodedSecrets", () => {
  it("finds literal bearer tokens in auth blocks with file and location", () => {
    const content = fence(
      [
        "type: auth",
        "attrs:",
        "  uid: a1",
        "  authType: bearer",
        "content:",
        "  - type: table",
        "    rows:",
        "      - row:",
        "          - token",
        "          - abc123",
      ].join("\n"),
    );
    const findings = detectHardcodedSecrets(content, "auth/login.void");
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      file: "auth/login.void",
      line: 12,
      label: "Auth (bearer): token",
      value: "abc123",
      suggestedName: "AUTH_TOKEN",
      quoteAsYaml: true,
    });
  });

  it("finds literal values in basic/oauth auth fields but not placeholders", () => {
    const content = fence(
      [
        "type: auth",
        "attrs:",
        "  authType: oauth2",
        "content:",
        "  - type: table",
        "    rows:",
        "      - row: [client_id, my-client]",
        "      - row: [client_secret, s3cr3t]",
        '      - row: [token_url, "{{baseUrl}}/token"]',
        '      - row: [password, ""]',
      ].join("\n"),
    );
    const findings = detectHardcodedSecrets(content, "oauth.void");
    expect(findings.map((f) => [f.label, f.value])).toEqual([
      ["Auth (oauth2): client_secret", "s3cr3t"],
    ]);
  });

  it("finds literal Authorization headers and ignores variable headers", () => {
    const content = fence(
      [
        "type: headers-table",
        "attrs:",
        "  uid: h1",
        "content:",
        "  - type: table",
        "    rows:",
        "      - row:",
        "          - Authorization",
        "          - Bearer live-token-123",
        "      - row:",
        "          - X-Other",
        "          - harmless",
        "      - row:",
        "          - Authorization",
        '          - "Bearer {{AUTH_TOKEN}}"',
      ].join("\n"),
    );
    const findings = detectHardcodedSecrets(content, "req.void");
    expect(findings).toEqual([
      expect.objectContaining({
        label: "Authorization header",
        value: "live-token-123",
        prefix: "Bearer ",
        suggestedName: "AUTH_TOKEN",
        quoteAsYaml: true,
      }),
    ]);
  });

  it("detects common token formats outside structured blocks", () => {
    const content =
      "note: token is ghp_abcdefghijklmnopqrstuvwxyz123456\nAKIAABCDEFGHIJKLMNOP\n";
    const findings = detectHardcodedSecrets(content, "notes.void");
    expect(findings.map((f) => [f.label, f.value])).toEqual([
      ["GitHub token", "ghp_abcdefghijklmnopqrstuvwxyz123456"],
      ["AWS access key ID", "AKIAABCDEFGHIJKLMNOP"],
    ]);
  });

  it("does not report values that are already variables", () => {
    const content = fence(
      [
        "type: auth",
        "attrs:",
        "  authType: bearer",
        "content:",
        "  - type: table",
        "    rows:",
        '      - row: [token, "{{AUTH_TOKEN}}"]',
      ].join("\n"),
    );
    expect(detectHardcodedSecrets(content, "safe.void")).toEqual([]);
  });
});

describe("replaceSecretWithVariable", () => {
  it("keeps a prefixed header quoted and valid YAML", () => {
    const content = fence(
      [
        "type: headers-table",
        "content:",
        "  - type: table",
        "    rows:",
        "      - row:",
        "          - Authorization",
        "          - Bearer abc123",
      ].join("\n"),
    );
    const [finding] = detectHardcodedSecrets(content, "req.void");
    const updated = replaceSecretWithVariable(content, finding, "AUTH_TOKEN");
    expect(updated).toContain('"Bearer {{AUTH_TOKEN}}"');
    expect(detectHardcodedSecrets(updated, "req.void")).toEqual([]);
  });

  it("replaces a token pattern with the variable", () => {
    const content = "key = ghp_abcdefghijklmnopqrstuvwxyz123456\n";
    const [finding] = detectHardcodedSecrets(content, "a.void");
    expect(replaceSecretWithVariable(content, finding, "GITHUB_TOKEN")).toBe(
      "key = {{GITHUB_TOKEN}}\n",
    );
  });

  it("quotes a token that is a whole YAML scalar so the block parses as text", () => {
    const content = fence(
      [
        "type: headers-table",
        "attrs:",
        "  uid: h1",
        "content:",
        "  - type: table",
        "    rows:",
        "      - row:",
        "          - X-Api-Token",
        "          - ghp_abcdefghijklmnopqrstuvwxyz123456",
      ].join("\n"),
    );
    const [finding] = detectHardcodedSecrets(content, "req.void");
    expect(finding.quoteAsYaml).toBe(true);
    const updated = replaceSecretWithVariable(content, finding, "GITHUB_TOKEN");
    expect(updated).toContain('"{{GITHUB_TOKEN}}"');
    const yaml = updated.match(/```void\n---\n([\s\S]*?)\n---\n```/)?.[1];
    const parsed = YAML.parse(yaml!);
    expect(parsed.content[0].rows[0].row).toEqual([
      "X-Api-Token",
      "{{GITHUB_TOKEN}}",
    ]);
  });
});

describe("secret fingerprint and env names", () => {
  it("keeps the same fingerprint for the same file, label and value", () => {
    expect(secretFingerprint("a.void", { label: "l", value: "v" })).toBe(
      secretFingerprint("a.void", { label: "l", value: "v" }),
    );
    expect(secretFingerprint("a.void", { label: "l", value: "v" })).not.toBe(
      secretFingerprint("b.void", { label: "l", value: "v" }),
    );
  });

  it("picks a non-clashing variable name but reuses one with the same value", () => {
    expect(uniqueEnvName({}, "AUTH_TOKEN", "x")).toBe("AUTH_TOKEN");
    expect(uniqueEnvName({ AUTH_TOKEN: "other" }, "AUTH_TOKEN", "x")).toBe(
      "AUTH_TOKEN_2",
    );
    expect(uniqueEnvName({ AUTH_TOKEN: "x" }, "AUTH_TOKEN", "x")).toBe(
      "AUTH_TOKEN",
    );
  });
});
