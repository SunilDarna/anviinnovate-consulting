// Pure validators for Indian business identifiers and common inputs.

const GST_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const GST_STATES = new Set([...Array.from({ length: 38 }, (_, i) => String(i + 1).padStart(2, "0")), "97", "99"]);
export const PAN_ENTITY = {
  P: "Individual", C: "Company", H: "HUF", F: "Firm / LLP", A: "Association of persons",
  T: "Trust", B: "Body of individuals", L: "Local authority", J: "Artificial juridical person", G: "Government",
};

export function gstinCheckChar(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GST_CHARS.indexOf(first14[i]);
    if (v < 0) return null;
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return GST_CHARS[(36 - (sum % 36)) % 36];
}

export function checkGstin(raw) {
  const g = String(raw ?? "").trim().toUpperCase();
  if (!g) return { present: false };
  const issues = [];
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) issues.push("format");
  else {
    if (!GST_STATES.has(g.slice(0, 2))) issues.push("state_code");
    if (gstinCheckChar(g.slice(0, 14)) !== g[14]) issues.push("checksum");
  }
  return { present: true, value: g, valid: issues.length === 0, issues, pan: g.slice(2, 12), state: g.slice(0, 2) };
}

export function checkPan(raw) {
  const p = String(raw ?? "").trim().toUpperCase();
  if (!p) return { present: false };
  const valid = /^[A-Z]{3}[PCHFATBLJG][A-Z][0-9]{4}[A-Z]$/.test(p);
  return { present: true, value: p, valid, entity: valid ? PAN_ENTITY[p[3]] : null, issues: valid ? [] : ["format"] };
}

export function checkIfsc(raw) {
  const v = String(raw ?? "").trim().toUpperCase();
  if (!v) return { present: false };
  const valid = /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v);
  return { present: true, value: v, valid, bankCode: valid ? v.slice(0, 4) : null, issues: valid ? [] : ["format"] };
}

export function checkAccount(raw) {
  const a = String(raw ?? "").replace(/[\s-]/g, "").toUpperCase();
  if (!a) return { present: false };
  const issues = [];
  if (!/^[0-9A-Z]{6,20}$/.test(a)) issues.push("format");
  else if (!/^[0-9]{9,18}$/.test(a)) issues.push("unusual_format");
  return { present: true, value: a, valid: !issues.includes("format"), issues };
}

export function checkUpi(raw) {
  const v = String(raw ?? "").trim();
  if (!v) return { present: false };
  const valid = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/.test(v);
  return { present: true, value: v.toLowerCase(), valid, issues: valid ? [] : ["format"] };
}

/** Cross-checks between GSTIN and PAN (GSTIN characters 3–12 are the PAN). */
export function crossCheck({ gstin, pan }) {
  const g = checkGstin(gstin), p = checkPan(pan);
  const out = [];
  if (g.present && p.present && g.valid && p.valid && g.pan !== p.value) out.push({ code: "GSTIN_PAN_MISMATCH", severity: "high", message: "The PAN inside the GSTIN does not match the PAN on record." });
  return out;
}

export const isEmail = (s) => typeof s === "string" && s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);

/** E.164 phone, defaulting to +91 for 10-digit Indian mobiles. */
export function normalizePhone(raw) {
  const d = String(raw ?? "").replace(/[^\d+]/g, "");
  if (!d) return null;
  if (/^[6-9]\d{9}$/.test(d)) return `+91${d}`;
  if (/^91[6-9]\d{9}$/.test(d)) return `+${d}`;
  if (/^\+[1-9]\d{7,14}$/.test(d)) return d;
  return null;
}

/** Normalise a hostname a user typed (URL, email or bare domain). Returns null if invalid. */
export function normalizeDomain(raw) {
  let s = String(raw ?? "").trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^[a-z]+:\/\//, "").replace(/^[^@]*@/, "").split(/[/?#:]/)[0].replace(/\.$/, "");
  if (s.startsWith("www.")) s = s.slice(4);
  try { s = new URL(`http://${s}`).hostname; } catch { return null; }
  if (s.length > 253 || !s.includes(".")) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return null;
  if (!s.split(".").every((l) => /^(xn--)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return null;
  if (/(^|\.)(localhost|local|internal|test|example|invalid)$/.test(s)) return null;
  return s;
}

export function clampStr(v, max) {
  if (v === undefined || v === null) return "";
  return String(v).trim().slice(0, max);
}

export const normName = (s) => String(s ?? "").toUpperCase().replace(/\b(M\/S|MS|PVT|PRIVATE|LTD|LIMITED|LLP|CO|COMPANY|AND|THE|&)\b/g, " ").replace(/[^A-Z0-9]/g, " ").replace(/\s+/g, " ").trim();

/** Similarity of two business names (token Jaccard), 0..1. */
export function nameSimilarity(a, b) {
  const A = new Set(normName(a).split(" ").filter(Boolean)), B = new Set(normName(b).split(" ").filter(Boolean));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / new Set([...A, ...B]).size;
}
