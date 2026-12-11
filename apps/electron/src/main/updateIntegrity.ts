import * as https from "https";
import path from "node:path";

/**
 * Linux updates are installed as root, so the downloaded package must be the
 * one published on the GitHub release. The download itself comes from
 * voiden.md; its SHA-256 is checked against the digest GitHub records for the
 * same asset, which a tampered download server can't change.
 */

const RELEASES_API = "https://api.github.com/repos/VoidenHQ/voiden/releases/tags/";

/** Hosts an update download (or one of its redirects) may come from. */
const UPDATE_HOSTS = ["voiden.md", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];

export function isAllowedUpdateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return UPDATE_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/** The GitHub asset name for a download URL: GitHub stores "~" as ".". */
export function releaseAssetName(downloadUrl: string): string {
  return path.posix.basename(decodeURIComponent(new URL(downloadUrl).pathname)).replace(/~/g, ".");
}

/** The SHA-256 (hex) GitHub records for the named asset, if it has one. */
export function assetSha256(release: unknown, assetName: string): string | undefined {
  const assets = (release as { assets?: Array<{ name?: string; digest?: string | null }> })?.assets;
  if (!Array.isArray(assets)) return undefined;
  const digest = assets.find((a) => a?.name === assetName)?.digest;
  const match = typeof digest === "string" ? /^sha256:([0-9a-f]{64})$/i.exec(digest) : null;
  return match ? match[1].toLowerCase() : undefined;
}

function getJson(url: string, userAgent: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": userAgent, Accept: "application/vnd.github+json" } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`GitHub answered ${res.statusCode}`));
        return;
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.setTimeout(15000, () => req.destroy(new Error("GitHub did not answer in time")));
    req.on("error", reject);
  });
}

/** The SHA-256 the package for version must have. Rejects when it can't be found. */
export async function expectedPackageSha256(version: string, downloadUrl: string, userAgent: string): Promise<string> {
  const tag = `v${version.replace(/^v/, "")}`;
  const release = await getJson(RELEASES_API + encodeURIComponent(tag), userAgent);
  const name = releaseAssetName(downloadUrl);
  const sha = assetSha256(release, name);
  if (!sha) throw new Error(`No published checksum for ${name} in release ${tag}`);
  return sha;
}
