// External verification providers.
// - IFSC lookup: Razorpay's free public IFSC API (no key). Cached in DynamoDB for 30 days.
// - Cashfree Verification Suite (paid, optional): bank account name match, GSTIN and PAN lookup.
//   Config in SSM `${prefix}/cashfree` as JSON: { "clientId": "...", "clientSecret": "...", "env": "production"|"sandbox" }.
//   When not configured, checks fall back to offline validation and say so in the result.
import { publicEncrypt, constants } from "node:crypto";
import { env, jsonParam } from "./config.mjs";
import { get, put, ttlIn } from "./db.mjs";

export async function lookupIfsc(ifsc) {
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc || "")) return { found: false, reason: "invalid_format" };
  const cached = await get("IFSC", ifsc);
  if (cached) return cached.data;
  try {
    const res = await fetch(`https://ifsc.razorpay.com/${ifsc}`, { signal: AbortSignal.timeout(4000) });
    let data;
    if (res.status === 404) data = { found: false, reason: "not_found" };
    else if (res.ok) {
      const j = await res.json();
      data = { found: true, bank: j.BANK, branch: j.BRANCH, city: j.CITY, state: j.STATE, imps: !!j.IMPS, neft: !!j.NEFT, rtgs: !!j.RTGS, upi: !!j.UPI };
    } else return { found: false, reason: `lookup_http_${res.status}` };
    await put({ PK: "IFSC", SK: ifsc, data, ttl: ttlIn(30 * 86400) });
    return data;
  } catch {
    return { found: false, reason: "lookup_unavailable" };
  }
}

async function cashfree() {
  const cfg = await jsonParam(`${env.prefix()}/cashfree`);
  if (!cfg?.clientId || !cfg?.clientSecret) return null;
  const base = cfg.env === "sandbox" ? "https://sandbox.cashfree.com/verification" : "https://api.cashfree.com/verification";
  // Lambda has no fixed egress IP, so use Cashfree's 2FA "public key" mode: x-cf-signature =
  // base64(RSA-OAEP(publicKey, "<clientId>.<unixSeconds>")). Set cfg.publicKey (PEM) to enable.
  const signature = () => {
    if (!cfg.publicKey) return {};
    const enc = publicEncrypt({ key: cfg.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING }, Buffer.from(`${cfg.clientId}.${Math.floor(Date.now() / 1000)}`));
    return { "x-cf-signature": enc.toString("base64") };
  };
  return async (path, body) => {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "x-client-id": cfg.clientId, "x-client-secret": cfg.clientSecret, "content-type": "application/json", ...signature() },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return { error: true, status: res.status, code: j.code || j.type, message: j.message };
    return j;
  };
}

export async function providerStatus() {
  return { cashfree: !!(await jsonParam(`${env.prefix()}/cashfree`))?.clientId };
}

/** Penny-drop bank account verification with name match. */
export async function verifyBankAccount({ account, ifsc, name, phone }) {
  const call = await cashfree();
  if (!call) return { performed: false, reason: "provider_not_configured" };
  const r = await call("/bank-account/sync", { bank_account: account, ifsc, name, phone: phone?.replace("+91", "") });
  if (r.error) return { performed: false, reason: r.code || `http_${r.status}`, message: r.message };
  return {
    performed: true, provider: "cashfree",
    status: r.account_status, // VALID | INVALID
    statusCode: r.account_status_code || null, // ACCOUNT_IS_VALID | INVALID_ACCOUNT_FAIL | ACCOUNT_BLOCKED | INVALID_IFSC_FAIL | NRE_ACCOUNT_FAIL
    bankName: r.bank_name || null,
    nameAtBank: r.name_at_bank || null,
    nameMatch: r.name_match_result || null, // e.g. DIRECT_MATCH, GOOD_PARTIAL_MATCH, NO_MATCH
    nameMatchScore: r.name_match_score ?? null,
    reference: r.reference_id || null,
  };
}

export async function verifyGstinOnline(gstin) {
  const call = await cashfree();
  if (!call) return { performed: false, reason: "provider_not_configured" };
  const r = await call("/gstin", { GSTIN: gstin });
  if (r.error) return { performed: false, reason: r.code || `http_${r.status}`, message: r.message };
  return { performed: true, provider: "cashfree", valid: !!r.valid, legalName: r.legal_name_of_business || null, tradeName: r.trade_name_of_business || null, status: r.gst_in_status || null };
}
