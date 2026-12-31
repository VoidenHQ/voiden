/**
 * Local certificate authority for decrypting recorded HTTPS traffic.
 *
 * The CA key is generated once per machine and kept in the app's userData
 * directory. Nothing is installed into the OS trust store automatically: the
 * user has to trust `caCert` themselves, which is what makes HTTPS recording
 * an explicit, reviewable opt-in.
 */

import * as selfsigned from "selfsigned";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface LocalCA {
  cert: string;
  key: string;
}

export interface LeafCert {
  cert: string;
  key: string;
}

/** Hostnames that are never worth minting a leaf certificate for. */
export function isCertifiableHost(host: string): boolean {
  return !!host && host.length <= 253 && /^[a-zA-Z0-9._:-]+$/.test(host);
}

function certFiles(dir: string): { certPath: string; keyPath: string } {
  return { certPath: path.join(dir, "ca.cert.pem"), keyPath: path.join(dir, "ca.key.pem") };
}

/** Load the local CA, generating and persisting one on first use. */
export async function loadOrCreateCA(dir: string): Promise<LocalCA> {
  mkdirSync(dir, { recursive: true });
  const { certPath, keyPath } = certFiles(dir);
  if (existsSync(certPath) && existsSync(keyPath)) {
    return { cert: readFileSync(certPath, "utf8"), key: readFileSync(keyPath, "utf8") };
  }
  const generated = await selfsigned.generate([{ name: "commonName", value: "Voiden Traffic Recorder CA" }], {
    keyType: "ec",
    curve: "P-256",
    algorithm: "sha256",
    extensions: [
      { name: "basicConstraints", cA: true, critical: true },
      { name: "keyUsage", keyCertSign: true, cRLSign: true, digitalSignature: true, critical: true },
    ],
  });
  writeFileSync(certPath, generated.cert, { mode: 0o600 });
  writeFileSync(keyPath, generated.private, { mode: 0o600 });
  return { cert: generated.cert, key: generated.private };
}

/** Mint a leaf certificate for `host`, signed by the local CA. */
export async function createLeafCert(ca: LocalCA, host: string): Promise<LeafCert> {
  const isIp = /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(":");
  const altNames = isIp ? [{ type: 7 as const, ip: host }] : [{ type: 2 as const, value: host }];
  const generated = await selfsigned.generate([{ name: "commonName", value: host }], {
    keyType: "ec",
    curve: "P-256",
    algorithm: "sha256",
    ca: { key: ca.key, cert: ca.cert },
    extensions: [
      { name: "basicConstraints", cA: false },
      { name: "keyUsage", digitalSignature: true, keyEncipherment: true },
      { name: "extKeyUsage", serverAuth: true },
      { name: "subjectAltName", altNames },
    ],
  });
  // Include the CA in the chain so clients trusting the CA can verify the leaf.
  return { cert: generated.cert.trimEnd() + "\n" + ca.cert, key: generated.private };
}
