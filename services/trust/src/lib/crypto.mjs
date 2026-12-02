// Field-level protection for sensitive values (bank account numbers).
// - Ciphertext: KMS Encrypt with encryption context {org} — only this service's role can decrypt.
// - Fingerprint: HMAC-SHA256 with a secret pepper (SSM) so we can compare accounts without decrypting.
// - Masked: last 4 digits for display.
import { KMSClient, EncryptCommand, DecryptCommand } from "@aws-sdk/client-kms";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { env, param } from "./config.mjs";

const kms = new KMSClient({});

export const sha256 = (s) => createHash("sha256").update(s).digest("hex");
export const randomId = (bytes = 12) => randomBytes(bytes).toString("base64url");
export const token = (bytes = 24) => randomBytes(bytes).toString("base64url");

export const normalizeAccount = (s) => String(s ?? "").replace(/[\s-]/g, "").toUpperCase();
export const maskAccount = (s) => {
  const a = normalizeAccount(s);
  return a ? `••••${a.slice(-4)}` : "";
};

let pepperPromise;
async function pepper() {
  pepperPromise ||= param(`${env.prefix()}/fingerprint_pepper`).then((p) => {
    if (!p) throw new Error("fingerprint pepper not configured");
    return p;
  });
  return pepperPromise;
}

/** Deterministic, non-reversible fingerprint of an account+IFSC pair. */
export async function accountFingerprint(account, ifsc = "") {
  const a = normalizeAccount(account);
  if (!a) return null;
  return createHmac("sha256", await pepper()).update(`${a}|${String(ifsc).toUpperCase().slice(0, 4)}`).digest("hex").slice(0, 32);
}

export async function encryptField(plaintext, orgId) {
  if (!plaintext) return null;
  const r = await kms.send(new EncryptCommand({
    KeyId: env.kmsKeyId(), Plaintext: Buffer.from(String(plaintext), "utf8"),
    EncryptionContext: { org: orgId, purpose: "vendor-account" },
  }));
  return Buffer.from(r.CiphertextBlob).toString("base64");
}

export async function decryptField(ciphertextB64, orgId) {
  if (!ciphertextB64) return null;
  const r = await kms.send(new DecryptCommand({
    CiphertextBlob: Buffer.from(ciphertextB64, "base64"),
    EncryptionContext: { org: orgId, purpose: "vendor-account" },
  }));
  return Buffer.from(r.Plaintext).toString("utf8");
}

/** Stable JSON (sorted keys) so hashes are reproducible. */
export function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
}
