// Runtime configuration and secrets. Secrets live in SSM Parameter Store
// (SecureString) and are cached per Lambda container for 5 minutes.
import { SSMClient, GetParameterCommand } from "@aws-sdk/client-ssm";

const clients = {};
const cache = new Map();
const TTL_MS = 5 * 60 * 1000;

function ssm(region) {
  return (clients[region] ||= new SSMClient({ region }));
}

/** Read a parameter; returns null when absent (feature not configured). */
export async function param(name, { region = process.env.AWS_REGION, decrypt = true } = {}) {
  const key = `${region}:${name}`;
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  let value = null;
  try {
    const out = await ssm(region).send(new GetParameterCommand({ Name: name, WithDecryption: decrypt }));
    value = out.Parameter?.Value ?? null;
  } catch (e) {
    if (e?.name !== "ParameterNotFound") throw e;
  }
  cache.set(key, { value, exp: Date.now() + TTL_MS });
  return value;
}

export async function jsonParam(name, opts) {
  const v = await param(name, opts);
  if (!v) return null;
  try { return JSON.parse(v); } catch { return null; }
}

export const env = {
  table: () => process.env.TABLE_NAME,
  kmsKeyId: () => process.env.KMS_KEY_ID,
  anchorBucket: () => process.env.ANCHOR_BUCKET,
  scanQueueUrl: () => process.env.SCAN_QUEUE_URL,
  siteUrl: () => process.env.SITE_URL || "https://anviinnovate.com",
  rpId: () => process.env.RP_ID || "anviinnovate.com",
  sesRegion: () => process.env.SES_REGION || "us-east-1",
  fromEmail: () => process.env.FROM_EMAIL || "hello@anviinnovate.com",
  notifyEmail: () => process.env.INTERNAL_NOTIFY_EMAIL || "hello@anviinnovate.com",
  sessionKeyParam: () => process.env.SESSION_KEY_PARAM || "/anviinnovate/auth/session_jwt_secret",
  sessionKeyRegion: () => process.env.SESSION_KEY_REGION || "us-east-1",
  prefix: () => process.env.PARAM_PREFIX || "/anvi/trust",
};
