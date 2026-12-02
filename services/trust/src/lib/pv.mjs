// Pay Verify core logic — pure functions (no I/O) so they are unit-tested.
import { XMLParser } from "fast-xml-parser";
import { parseCsv, rowsToObjects } from "./csv.mjs";
import { checkGstin, checkPan, checkIfsc, checkAccount, checkUpi, crossCheck, isEmail, normalizePhone, normName, nameSimilarity, clampStr } from "./validate.mjs";

// ───────────────────────────── Vendor master import ─────────────────────────────
export const VENDOR_SCHEMA = {
  code: ["vendor code", "vendor id", "party code", "ledger code", "code"],
  name: ["vendor name", "party name", "ledger name", "beneficiary name", "supplier name", "name", "vendor", "party"],
  gstin: ["gstin", "gst number", "gst no", "gstin/uin", "gst"],
  pan: ["pan", "pan number", "pan no", "income tax number"],
  ifsc: ["ifsc", "ifsc code", "ifscode"],
  account: ["account number", "bank account", "account no", "a/c no", "ac no", "beneficiary account", "account"],
  upi: ["upi", "upi id", "vpa"],
  email: ["email", "email id", "e-mail", "mail"],
  phone: ["phone", "mobile", "contact number", "phone number", "mobile number"],
};

export function parseVendorCsv(text) {
  const res = rowsToObjects(parseCsv(text), VENDOR_SCHEMA, { required: ["name"] });
  if (!res.ok) return { ok: false, error: `Could not find a header row with a vendor name column${res.missing.length ? ` (missing: ${res.missing.join(", ")})` : ""}.` };
  return { ok: true, vendors: res.items.map(cleanVendor).filter((v) => v.name), columns: Object.keys(res.columns) };
}

/** Tally Prime ledger master export (XML). Reads Sundry Creditors by default. */
export function parseTallyXml(xml, { creditorsOnly = true } = {}) {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", parseTagValue: false, trimValues: true, isArray: (n) => n === "LEDGER" || n.endsWith(".LIST") });
  let doc;
  try { doc = parser.parse(xml); } catch { return { ok: false, error: "Not a valid XML file." }; }
  const ledgers = [];
  const walk = (o) => {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) {
      if (k === "LEDGER") (Array.isArray(v) ? v : [v]).forEach((l) => ledgers.push(l));
      else if (typeof v === "object") (Array.isArray(v) ? v : [v]).forEach(walk);
    }
  };
  walk(doc);
  if (!ledgers.length) return { ok: false, error: "No ledgers found. Export Masters → Ledgers from Tally in XML format." };
  const pick = (obj, ...keys) => {
    let found = "";
    const visit = (o) => {
      if (found || !o || typeof o !== "object") return;
      for (const [k, v] of Object.entries(o)) {
        if (keys.includes(k) && (typeof v === "string" || typeof v === "number") && String(v).trim()) { found = String(v).trim(); return; }
        if (typeof v === "object") (Array.isArray(v) ? v : [v]).forEach(visit);
      }
    };
    visit(obj);
    return found;
  };
  const vendors = [];
  for (const l of ledgers) {
    const parent = pick(l, "PARENT");
    if (creditorsOnly && parent && !/creditor|supplier|vendor/i.test(parent)) continue;
    vendors.push(cleanVendor({
      name: l["@NAME"] || pick(l, "NAME"),
      gstin: pick(l, "PARTYGSTIN", "GSTIN"),
      pan: pick(l, "INCOMETAXNUMBER", "PANNUMBER"),
      ifsc: pick(l, "IFSCODE", "IFSCCODE"),
      account: pick(l, "ACCOUNTNUMBER", "BANKACCOUNTNUMBER"),
      email: pick(l, "EMAIL"),
      phone: pick(l, "LEDGERMOBILE", "LEDGERPHONE"),
      code: "",
    }));
  }
  return { ok: true, vendors: vendors.filter((v) => v.name), columns: ["name", "gstin", "pan", "ifsc", "account", "email", "phone"] };
}

export function cleanVendor(v) {
  return {
    code: clampStr(v.code, 60),
    name: clampStr(v.name, 160),
    gstin: clampStr(v.gstin, 15).toUpperCase(),
    pan: clampStr(v.pan, 10).toUpperCase(),
    ifsc: clampStr(v.ifsc, 11).toUpperCase(),
    account: String(v.account ?? "").replace(/[\s-]/g, "").toUpperCase().slice(0, 20),
    upi: clampStr(v.upi, 100).toLowerCase(),
    email: isEmail(clampStr(v.email, 254).toLowerCase()) ? clampStr(v.email, 254).toLowerCase() : "",
    phone: normalizePhone(v.phone) || "",
  };
}

/** Stable identity of a vendor across imports. */
export function vendorKey(v) {
  if (checkGstin(v.gstin).valid) return `G:${v.gstin}`;
  if (checkPan(v.pan).valid) return `P:${v.pan}`;
  if (v.code) return `C:${v.code.toUpperCase()}`;
  return `N:${normName(v.name)}`;
}

/** Offline checks for one vendor record. Returns a list of issues. */
export function offlineChecks(v) {
  const issues = [];
  const add = (code, severity, message) => issues.push({ code, severity, message });
  const g = checkGstin(v.gstin), p = checkPan(v.pan), i = checkIfsc(v.ifsc), a = checkAccount(v.account), u = checkUpi(v.upi);
  if (g.present && !g.valid) add("GSTIN_INVALID", "high", `GSTIN fails ${g.issues.join(" and ")} check — it may be mistyped or fake.`);
  if (p.present && !p.valid) add("PAN_INVALID", "medium", "PAN format is invalid.");
  for (const x of crossCheck(v)) add(x.code, x.severity, x.message);
  if (!a.present && !u.present) add("NO_PAYMENT_DETAILS", "info", "No bank account or UPI ID on record.");
  if (a.present && !a.valid) add("ACCOUNT_INVALID", "high", "Bank account number format is invalid.");
  if (a.present && a.issues.includes("unusual_format")) add("ACCOUNT_UNUSUAL", "low", "Bank account number has an unusual format; double-check it.");
  if (a.present && !i.present) add("IFSC_MISSING", "medium", "Bank account has no IFSC.");
  if (i.present && !i.valid) add("IFSC_INVALID", "high", "IFSC format is invalid.");
  if (u.present && !u.valid) add("UPI_INVALID", "medium", "UPI ID format is invalid.");
  if (!g.present && !p.present) add("NO_TAX_ID", "low", "No GSTIN or PAN — harder to confirm this vendor is real.");
  return issues;
}

/**
 * Compare an incoming vendor list with existing vendors. Account fingerprints must already
 * be computed (incoming[i].fp, existing[j].currentFp/verifiedFp).
 * Returns { creates, changes, same, sharedAccounts }.
 */
export function planImport(existing, incoming) {
  const byKey = new Map(existing.map((v) => [v.key, v]));
  const creates = [], changes = [], same = [];
  const seen = new Set();
  for (const inc of incoming) {
    const key = vendorKey(inc);
    if (seen.has(key)) continue;
    seen.add(key);
    const cur = byKey.get(key);
    if (!cur) { creates.push({ key, incoming: inc }); continue; }
    const accountChanged = inc.fp && cur.currentFp && inc.fp !== cur.currentFp;
    const upiChanged = inc.upi && cur.upi && inc.upi !== cur.upi;
    const contactChanged = (inc.email && cur.email && inc.email !== cur.email) || (inc.phone && cur.phone && inc.phone !== cur.phone);
    if (accountChanged || upiChanged) changes.push({ key, vendor: cur, incoming: inc, fields: [accountChanged && "bank_account", upiChanged && "upi"].filter(Boolean), contactChanged });
    else same.push({ key, vendor: cur, incoming: inc, fillsGap: (!cur.currentFp && inc.fp) || (!cur.email && inc.email) });
  }
  // Several vendors paid into one account is a classic fraud or error signal.
  const byFp = new Map();
  for (const v of [...existing.map((e) => ({ key: e.key, name: e.name, fp: e.currentFp })), ...incoming.map((i) => ({ key: vendorKey(i), name: i.name, fp: i.fp }))]) {
    if (!v.fp) continue;
    if (!byFp.has(v.fp)) byFp.set(v.fp, new Map());
    byFp.get(v.fp).set(v.key, v.name);
  }
  const sharedAccounts = [...byFp.entries()].filter(([, m]) => m.size > 1).map(([fp, m]) => ({ fp, vendors: [...m.values()] }));
  return { creates, changes, same, sharedAccounts };
}

// ───────────────────────────── Payment-run screening ─────────────────────────────
export const RUN_SCHEMA = {
  name: ["beneficiary name", "payee name", "vendor name", "name", "beneficiary"],
  account: ["beneficiary account", "account number", "account no", "credit account", "bene account", "a/c no", "account"],
  ifsc: ["ifsc", "ifsc code", "bene ifsc"],
  amount: ["amount", "transfer amount", "payment amount", "amount (inr)", "value"],
  ref: ["reference", "narration", "remarks", "invoice", "ref"],
  upi: ["upi", "vpa", "upi id"],
};

export function parseRunCsv(text) {
  const res = rowsToObjects(parseCsv(text), RUN_SCHEMA, { required: ["amount"] });
  if (!res.ok) return { ok: false, error: "Could not find an amount column in the payment file." };
  const lines = res.items.map((r, i) => ({
    line: i + 1, name: clampStr(r.name, 160), account: String(r.account ?? "").replace(/[\s-]/g, "").toUpperCase().slice(0, 20),
    ifsc: clampStr(r.ifsc, 11).toUpperCase(), upi: clampStr(r.upi, 100).toLowerCase(),
    amount: parseAmount(r.amount), ref: clampStr(r.ref, 140),
  })).filter((l) => l.amount > 0 && (l.account || l.upi || l.name));
  return { ok: true, lines };
}

export function parseAmount(v) {
  const n = Number(String(v ?? "").replace(/[₹,\s]|INR|Rs\.?/gi, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

/**
 * Screen each line. `vendors` items carry { id, name, status, verifiedFp, currentFp, baselineFp, upi }.
 * `lines` items carry fp (account fingerprint) computed by the caller.
 */
export function screenRun(lines, vendors, { approvalThreshold = 50000 } = {}) {
  const byFp = new Map();
  for (const v of vendors) for (const f of [v.verifiedFp, v.currentFp, v.baselineFp]) if (f && !byFp.has(f)) byFp.set(f, v);
  const byUpi = new Map(vendors.filter((v) => v.upi).map((v) => [v.upi, v]));
  const dup = new Map();
  const out = lines.map((l) => {
    const flags = [];
    const add = (code, severity, message) => flags.push({ code, severity, message });
    const v = (l.fp && byFp.get(l.fp)) || (l.upi && byUpi.get(l.upi)) || null;
    if (!v) add("UNKNOWN_PAYEE", "high", "This account is not in your vendor list. New payees are the main target of boss and vendor scams.");
    else {
      if (v.status === "blocked") add("BLOCKED_VENDOR", "critical", "This vendor is blocked after a failed or denied verification.");
      if (l.fp && v.verifiedFp && l.fp !== v.verifiedFp) add("CHANGED_ACCOUNT", "critical", "Bank details differ from the last verified account for this vendor.");
      else if (v.status === "changed") add("CHANGED_ACCOUNT", "critical", "This vendor's bank details changed recently and are not yet approved.");
      else if (!v.verifiedFp) add("UNVERIFIED_VENDOR", "medium", "Vendor is known but its bank account has never been verified.");
      if (l.name && nameSimilarity(l.name, v.name) < 0.34) add("NAME_MISMATCH", "high", `Payee name "${l.name}" doesn't match vendor "${v.name}" for this account.`);
    }
    if (l.amount >= approvalThreshold) add("ABOVE_THRESHOLD", "medium", `Amount is at or above your approval threshold (₹${approvalThreshold.toLocaleString("en-IN")}).`);
    const dk = `${l.fp || l.upi || l.name}|${l.amount}`;
    if (dup.has(dk)) add("DUPLICATE_LINE", "medium", `Same payee and amount as line ${dup.get(dk)}.`);
    else dup.set(dk, l.line);
    return { line: l.line, name: l.name, accountMasked: l.account ? `••••${l.account.slice(-4)}` : "", upi: l.upi || "", ifsc: l.ifsc, amount: l.amount, ref: l.ref, vendorId: v?.id || null, vendorName: v?.name || null, flags };
  });
  const sev = (f) => f.flags.map((x) => x.severity);
  const total = out.reduce((s, x) => s + x.amount, 0);
  const critical = out.filter((x) => sev(x).includes("critical")).length;
  const high = out.filter((x) => sev(x).includes("high")).length;
  const needsApproval = out.some((x) => x.flags.some((f) => ["critical", "high"].includes(f.severity) || f.code === "ABOVE_THRESHOLD"));
  return { lines: out, summary: { count: out.length, total: Math.round(total * 100) / 100, critical, high, flagged: out.filter((x) => x.flags.length).length, needsApproval } };
}

// ───────────────────────────── Bank statement monitoring ─────────────────────────────
export const STATEMENT_SCHEMA = {
  date: ["txn date", "transaction date", "value date", "date", "posting date"],
  narration: ["narration", "description", "particulars", "remarks", "transaction details", "details"],
  debit: ["debit", "withdrawal", "withdrawal amt", "withdrawals", "debit amount", "dr"],
  credit: ["credit", "deposit", "deposit amt", "credit amount", "cr"],
  amount: ["amount", "transaction amount"],
  type: ["dr/cr", "type", "cr/dr"],
  ref: ["chq/ref no", "reference", "ref no", "utr", "cheque no"],
};

export function parseStatementCsv(text) {
  const res = rowsToObjects(parseCsv(text), STATEMENT_SCHEMA, { required: ["narration"] });
  if (!res.ok) return { ok: false, error: "Could not find a narration/description column in the statement." };
  const debits = [];
  res.items.forEach((r, i) => {
    let amt = parseAmount(r.debit);
    if (!amt && r.amount && /^d/i.test(r.type || "")) amt = parseAmount(r.amount);
    if (!amt) return;
    debits.push({ row: i + 1, date: clampStr(r.date, 20), narration: clampStr(r.narration, 300), amount: amt, ref: clampStr(r.ref, 60), counterparty: extractCounterparty(r.narration) });
  });
  return { ok: true, debits };
}

/** Best-effort parsing of NEFT/IMPS/RTGS/UPI narrations used by Indian banks. */
export function extractCounterparty(narration) {
  const n = String(narration ?? "").toUpperCase();
  const mode = (n.match(/\b(NEFT|IMPS|RTGS|UPI|NACH|ACH|CHQ|CLG|INFT|MMT)\b/) || [])[1] || null;
  const upi = (String(narration ?? "").match(/[a-zA-Z0-9.\-_]{2,}@[a-zA-Z][a-zA-Z0-9]{1,30}/) || [])[0]?.toLowerCase() || null;
  const ifsc = (n.match(/\b[A-Z]{4}0[A-Z0-9]{6}\b/) || [])[0] || null;
  const acct = (n.match(/(?:X{2,}|\*{2,})?(\d{4,18})(?!\d)/g) || []).map((s) => s.replace(/\D/g, "")).filter((s) => s.length >= 4 && s.length <= 18).pop() || null;
  const parts = n.split(/[/\-:]/).map((s) => s.trim()).filter((s) => s && !/\d{5,}/.test(s) && !/^(NEFT|IMPS|RTGS|UPI|TO|BY|TRF|TRANSFER|P2A|P2M|INB|MOB|CR|DR|PAYMENT|IB)$/.test(s) && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(s));
  const name = parts.sort((a, b) => b.length - a.length)[0] || null;
  return { mode, upi, ifsc, accountTail: acct ? acct.slice(-4) : null, name };
}

/**
 * Match each debit to a vendor by UPI, account tail + IFSC prefix, or name.
 * Flags debits ≥ threshold that don't match a verified vendor.
 */
export function reviewStatement(debits, vendors, { alertThreshold = 10000 } = {}) {
  return debits.map((d) => {
    const c = d.counterparty;
    let match = null, how = null;
    if (c.upi) { match = vendors.find((v) => v.upi && v.upi === c.upi); how = match && "upi"; }
    if (!match && c.accountTail) {
      const cands = vendors.filter((v) => v.accountTail === c.accountTail && (!c.ifsc || !v.ifsc || v.ifsc.slice(0, 4) === c.ifsc.slice(0, 4)));
      if (cands.length === 1) { match = cands[0]; how = "account"; }
    }
    if (!match && c.name) {
      const scored = vendors.map((v) => [v, nameSimilarity(c.name, v.name)]).sort((a, b) => b[1] - a[1])[0];
      if (scored && scored[1] >= 0.5) { match = scored[0]; how = "name"; }
    }
    // Baseline vendors (your existing, last-paid payees) are trusted for statement review so the
    // first weeks aren't flooded with alerts; unknown, new (unapproved), changed or blocked payees are flagged.
    const suspicious = d.amount >= alertThreshold && (!match || ["new", "changed", "blocked"].includes(match.status));
    return { ...d, vendorId: match?.id || null, vendorName: match?.name || null, matchedBy: how, vendorStatus: match?.status || null, suspicious };
  });
}

// ───────────────────────────── Recovery pack ─────────────────────────────
/** The "golden hour" pack: what to file with 1930 / cybercrime.gov.in, the bank and the insurer. */
export function recoveryPack({ org, debit, reporter, auditRefs = [] }) {
  const amt = `₹${Number(debit.amount).toLocaleString("en-IN")}`;
  const when = debit.date || "(transaction date)";
  return {
    urgent: [
      "Call 1930 (National Cyber Crime Helpline) now — reporting within the first hours gives the best chance of freezing the money.",
      "File the complaint at https://cybercrime.gov.in (Report → Financial Fraud) using the details below.",
      "Call your bank's fraud line and send the recall request below to your branch / relationship manager.",
      "If you have cyber insurance, notify the insurer today — many policies require notice within 48 hours.",
    ],
    complaint: [
      `Complainant: ${org.name}${org.gstin ? ` (GSTIN ${org.gstin})` : ""}, reported by ${reporter?.name || reporter?.email || ""}`,
      `Type: Online financial fraud — payment diversion / business impersonation`,
      `Transaction: ${amt} debited on ${when}${debit.ref ? `, reference/UTR ${debit.ref}` : ""}`,
      `Mode: ${debit.counterparty?.mode || "bank transfer"}${debit.counterparty?.upi ? `, to UPI ${debit.counterparty.upi}` : ""}${debit.counterparty?.ifsc ? `, IFSC ${debit.counterparty.ifsc}` : ""}${debit.counterparty?.accountTail ? `, account ending ${debit.counterparty.accountTail}` : ""}`,
      `Beneficiary name as shown: ${debit.counterparty?.name || "(see statement)"}`,
      `Bank narration: ${debit.narration}`,
      `How it happened: (describe the message/call that requested the payment — sender number/email, time, screenshots)`,
    ],
    bankLetter: [
      `To: The Branch Manager / Fraud Desk`,
      `Subject: URGENT — request to recall and freeze a fraudulent transfer of ${amt}`,
      ``,
      `We, ${org.name}, request immediate action on a transfer of ${amt} made on ${when}${debit.ref ? ` (UTR/reference ${debit.ref})` : ""} to a beneficiary we believe is fraudulent. Please (1) initiate a recall with the beneficiary bank, (2) request a lien/freeze on the beneficiary account under RBI's framework for unauthorised/fraudulent transactions, and (3) confirm the complaint reference in writing.`,
      `A complaint has been / is being filed on 1930 / cybercrime.gov.in.`,
      ``,
      `Authorised signatory: ______________________  Date: ____________`,
    ],
    insurerNotice: [
      `Policy holder: ${org.name}`,
      `Notice of loss: suspected funds-transfer fraud of ${amt} on ${when}. Bank and cyber police have been notified. Supporting evidence (tamper-evident activity log) available on request.`,
    ],
    evidence: auditRefs,
  };
}
