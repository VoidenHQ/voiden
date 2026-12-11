import { describe, expect, it } from "vitest";
import { assetSha256, isAllowedUpdateHost, releaseAssetName } from "../updateIntegrity";

describe("isAllowedUpdateHost", () => {
  it("allows voiden.md and GitHub download hosts", () => {
    for (const host of ["voiden.md", "cdn.voiden.md", "github.com", "objects.githubusercontent.com", "VOIDEN.MD"]) {
      expect(isAllowedUpdateHost(host), host).toBe(true);
    }
  });

  it("refuses look-alike and other hosts", () => {
    for (const host of ["evilvoiden.md", "voiden.md.evil.com", "example.com", "githubusercontent.com.evil.io", ""]) {
      expect(isAllowedUpdateHost(host), host).toBe(false);
    }
  });
});

describe("releaseAssetName", () => {
  it("maps a voiden.md download URL to the GitHub asset name", () => {
    expect(releaseAssetName("https://voiden.md/api/download/stable/linux/x64/voiden_2.5.0_amd64.deb")).toBe("voiden_2.5.0_amd64.deb");
    expect(releaseAssetName("https://voiden.md/api/download/beta/linux/x64/voiden_2.5.0~beta.2_amd64.deb")).toBe("voiden_2.5.0.beta.2_amd64.deb");
    expect(releaseAssetName("https://voiden.md/api/download/beta/linux/x64/voiden_2.5.0%7Ebeta.2_amd64.deb")).toBe("voiden_2.5.0.beta.2_amd64.deb");
  });
});

describe("assetSha256", () => {
  const sha = "efad9085b25347978a545164e3a80966567ba6622fbeb0ae8a1d4252cd9bd148";
  const release = {
    assets: [
      { name: "voiden_2.5.0_amd64.deb", digest: `sha256:${sha}` },
      { name: "voiden-2.5.0.AppImage", digest: null },
    ],
  };

  it("returns the hex digest for the named asset", () => {
    expect(assetSha256(release, "voiden_2.5.0_amd64.deb")).toBe(sha);
  });

  it("returns undefined when the asset or its digest is missing", () => {
    expect(assetSha256(release, "voiden-2.5.0.AppImage")).toBeUndefined();
    expect(assetSha256(release, "voiden-2.5.0-1.x86_64.rpm")).toBeUndefined();
    expect(assetSha256({ assets: [{ name: "x.deb", digest: "md5:abc" }] }, "x.deb")).toBeUndefined();
    expect(assetSha256(null, "x.deb")).toBeUndefined();
  });
});
