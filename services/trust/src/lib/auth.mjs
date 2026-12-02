// Session verification. The main site issues an HS256 JWT in the `anvi_session`
// cookie (Domain=anviinnovate.com). We verify it here without extra dependencies.
import { createHmac, timingSafeEqual } from "node:crypto";
import { param, env } from "./config.mjs";
import { getCookie, HttpError } from "./http.mjs";

const b64u = (buf) => Buffer.from(buf).toString("base64url");

export function verifyHs256(token, key, { issuer = "anviinnovate", now = Date.now() } = {}) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  let header, payload;
  try {
    header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (header.alg !== "HS256") return null;
  const expected = Buffer.from(b64u(createHmac("sha256", key).update(`${h}.${p}`).digest()));
  const got = Buffer.from(s);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;
  const nowSec = Math.floor(now / 1000);
  if (typeof payload.exp === "number" && payload.exp < nowSec) return null;
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + 30) return null;
  if (issuer && payload.iss !== issuer) return null;
  if (typeof payload.sub !== "string" || !payload.sub) return null;
  return payload;
}

export async function currentUser(event) {
  const token = getCookie(event, "anvi_session");
  if (!token) return null;
  const key = await param(env.sessionKeyParam(), { region: env.sessionKeyRegion() });
  if (!key) throw new Error("session key not configured");
  const claims = verifyHs256(token, key);
  if (!claims) return null;
  return { sub: claims.sub, email: String(claims.email || "").toLowerCase(), name: claims.name || "" };
}

export async function requireUser(event) {
  const u = await currentUser(event);
  if (!u) throw new HttpError(401, "unauthenticated", "Please sign in.");
  return u;
}
