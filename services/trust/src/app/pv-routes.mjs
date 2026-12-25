// Pay Verify routes: vendor master, imports, bank-detail changes, payment-run screening,
// urgent ("boss") requests, bank-statement monitoring and recovery packs.
import { bad, forbidden, notFound, conflict, unavailable } from "../lib/http.mjs";
import { get, put, update, query, batchPut, nowIso, ttlIn } from "../lib/db.mjs";
import { authorize } from "../lib/orgs.mjs";
import { appendAudit, listAudit } from "../lib/audit.mjs";
import { notifyOrg, sendEmail } from "../lib/notify.mjs";
import { accountFingerprint, encryptField, decryptField, maskAccount, randomId, token, sha256 } from "../lib/crypto.mjs";
import { lookupIfsc, verifyBankAccount, verifyGstinOnline } from "../lib/providers.mjs";
import { parseVendorCsv, parseTallyXml, planImport, vendorKey, offlineChecks, cleanVendor, parseRunCsv, screenRun, parseStatementCsv, reviewStatement, recoveryPack } from "../lib/pv.mjs";
import { clampStr, isEmail, normalizePhone, checkGstin } from "../lib/validate.mjs";
import { createApproval } from "./approvals.mjs";
import { env } from "../lib/config.mjs";

const MAX_TEXT = 1_500_000;
const P = (orgId) => `ORG#${orgId}`;

function requirePv(ent) {
  if (!ent.payVerify) throw forbidden("Pay Verify isn't included in your plan. Start a trial or upgrade on the Billing tab.");
}

const vendorView = ({ PK, SK, accountEnc, ...v }) => v;

async function loadVendors(orgId) {
  return query(P(orgId), { prefix: "VENDOR#", max: 10000 });
}

async function enrich(v) {
  const checks = offlineChecks(v);
  let ifscInfo = null;
  if (v.ifsc) {
    ifscInfo = await lookupIfsc(v.ifsc);
    if (!ifscInfo.found && ifscInfo.reason === "not_found") checks.push({ code: "IFSC_UNKNOWN", severity: "high", message: "This IFSC does not exist in the RBI branch directory." });
  }
  return { checks, ifscInfo };
}

/** Create vendor items for incoming records (new payees). */
async function buildVendor(orgId, inc, { status, user }) {
  const id = randomId(9);
  const t = nowIso();
  const { checks, ifscInfo } = await enrich(inc);
  return {
    PK: P(orgId), SK: `VENDOR#${id}`, id, key: vendorKey(inc), code: inc.code, name: inc.name,
    gstin: inc.gstin || null, pan: inc.pan || (checkGstin(inc.gstin).valid ? inc.gstin.slice(2, 12) : null),
    ifsc: inc.ifsc || null, upi: inc.upi || null,
    accountEnc: inc.account ? await encryptField(inc.account, orgId) : null,
    accountMasked: maskAccount(inc.account), accountTail: inc.account ? inc.account.slice(-4) : null,
    currentFp: inc.fp || null, baselineFp: status === "baseline" ? inc.fp || null : null, verifiedFp: null,
    email: inc.email || null, phone: inc.phone || null,
    knownEmail: inc.email || null, knownPhone: inc.phone || null, // contacts on record for out-of-band confirmation
    status, checks, ifscInfo, createdAt: t, createdBy: user.sub, updatedAt: t,
  };
}

export const pvRoutes = [
  ["GET", "/orgs/:orgId/vendors", async ({ user, params }) => {
    const { org, ent } = await authorize(user, params.orgId, "view");
    const vendors = await loadVendors(org.orgId);
    const counts = vendors.reduce((m, v) => ((m[v.status] = (m[v.status] || 0) + 1), m), {});
    return { items: vendors.map(vendorView).sort((a, b) => a.name.localeCompare(b.name)), counts, limit: ent.vendors };
  }],

  ["GET", "/orgs/:orgId/vendors/:id", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "view");
    const v = await get(P(org.orgId), `VENDOR#${params.id}`);
    if (!v) throw notFound("vendor not found");
    const changes = (await query(P(org.orgId), { prefix: `CHANGE#${v.id}#`, forward: false, max: 50 })).map(({ PK, SK, ...c }) => c);
    return { vendor: vendorView(v), changes };
  }],

  ["POST", "/orgs/:orgId/vendors/import", async ({ user, params, body }) => {
    const { org, ent } = await authorize(user, params.orgId, "operate");
    requirePv(ent);
    const b = body();
    if (typeof b.content !== "string" || !b.content.trim()) throw bad("empty_file", "The file is empty.");
    if (b.content.length > MAX_TEXT) throw bad("file_too_large", "File is too large (max ~1.5 MB). Split it into parts.");
    const parsed = b.format === "tally" || /^\s*<\?xml|<ENVELOPE/i.test(b.content) ? parseTallyXml(b.content) : parseVendorCsv(b.content);
    if (!parsed.ok) throw bad("parse_failed", parsed.error);
    const incoming = [];
    for (const v of parsed.vendors) incoming.push({ ...v, fp: v.account ? await accountFingerprint(v.account, v.ifsc) : null });
    const existing = await loadVendors(org.orgId);
    const plan = planImport(existing, incoming);
    if (existing.length + plan.creates.length > ent.vendors) throw forbidden(`Your plan covers ${ent.vendors} vendors (this import would make ${existing.length + plan.creates.length}). Upgrade to import more.`);
    const firstImport = existing.length === 0;
    if (b.dryRun) {
      return {
        dryRun: true, columns: parsed.columns, total: incoming.length,
        creates: plan.creates.length, changes: plan.changes.map((c) => ({ name: c.vendor.name, fields: c.fields, from: c.vendor.accountMasked, to: maskAccount(c.incoming.account), contactChanged: !!c.contactChanged })),
        unchanged: plan.same.length, sharedAccounts: plan.sharedAccounts, firstImport,
      };
    }
    const t = nowIso();
    const created = [];
    for (const c of plan.creates) created.push(await buildVendor(org.orgId, c.incoming, { status: firstImport ? "baseline" : "new", user }));
    await batchPut(created);
    // Fill gaps (missing email/phone/account) on unchanged vendors without touching verified data.
    for (const s of plan.same) {
      if (!s.fillsGap) continue;
      const v = s.vendor, inc = s.incoming, fields = { updatedAt: t };
      if (!v.currentFp && inc.fp) Object.assign(fields, { currentFp: inc.fp, baselineFp: v.baselineFp || inc.fp, accountEnc: await encryptField(inc.account, org.orgId), accountMasked: maskAccount(inc.account), accountTail: inc.account.slice(-4), ifsc: inc.ifsc || v.ifsc });
      if (!v.email && inc.email) Object.assign(fields, { email: inc.email, knownEmail: v.knownEmail || inc.email });
      if (!v.phone && inc.phone) Object.assign(fields, { phone: inc.phone, knownPhone: v.knownPhone || inc.phone });
      await update(P(org.orgId), `VENDOR#${v.id}`, fields);
    }
    const approvals = [];
    for (const ch of plan.changes) {
      const v = ch.vendor, inc = ch.incoming;
      const { checks, ifscInfo } = await enrich(inc);
      const changeId = randomId(8);
      const details = { vendorId: v.id, vendorName: v.name, fields: ch.fields, from: v.accountMasked, to: maskAccount(inc.account), fromIfsc: v.ifsc, toIfsc: inc.ifsc, newFp: inc.fp || v.currentFp, contactChanged: !!ch.contactChanged, upiFrom: ch.fields.includes("upi") ? v.upi : undefined, upiTo: ch.fields.includes("upi") ? inc.upi : undefined };
      await update(P(org.orgId), `VENDOR#${v.id}`, {
        currentFp: inc.fp || v.currentFp, accountEnc: inc.account ? await encryptField(inc.account, org.orgId) : v.accountEnc,
        accountMasked: inc.account ? maskAccount(inc.account) : v.accountMasked, accountTail: inc.account ? inc.account.slice(-4) : v.accountTail,
        ifsc: inc.ifsc || v.ifsc, upi: inc.upi || v.upi, status: "changed", lastChangeAt: t, checks, ifscInfo, updatedAt: t,
        ...(ch.contactChanged ? { email: inc.email || v.email, phone: inc.phone || v.phone } : {}), // knownEmail/knownPhone stay as on record
      });
      await put({ PK: P(org.orgId), SK: `CHANGE#${v.id}#${t}#${changeId}`, changeId, vendorId: v.id, at: t, by: user.sub, source: "import", ...details });
      approvals.push(await createApproval(org, {
        type: "vendor_change", refId: v.id, createdBy: user, severity: "critical",
        title: `${v.name}: bank details changed ${details.from || "—"} → ${details.to || "—"}`,
        summary: `${ch.contactChanged ? "The vendor's contact details also changed — a strong fraud signal. " : ""}Hold all payments to this vendor until you confirm the change by calling a number you already had on record.`,
        details,
      }));
    }
    if (!firstImport) {
      for (const v of created) {
        approvals.push(await createApproval(org, {
          type: "vendor_new", refId: v.id, createdBy: user, severity: "high",
          title: `New payee: ${v.name} (${v.accountMasked || v.upi || "no account"})`,
          summary: `${v.checks.filter((c) => ["high", "critical"].includes(c.severity)).map((c) => c.message).join(" ") || "Offline checks passed."} Verify before the first payment.`,
          details: { vendorId: v.id, vendorName: v.name, to: v.accountMasked, toIfsc: v.ifsc, newFp: v.currentFp, gstin: v.gstin },
        }));
      }
    }
    if (plan.sharedAccounts.length) {
      await notifyOrg(org.orgId, { severity: "warning", kind: "shared_account", title: `Several vendors share one bank account — ${org.name}`, body: plan.sharedAccounts.map((s) => s.vendors.join(", ")).join("\n"), link: "/app/#vendors" });
    }
    await appendAudit(org.orgId, { type: "vendors.imported", actor: user, data: { format: b.format === "tally" ? "tally" : "csv", fileHash: sha256(b.content), total: incoming.length, created: created.length, changed: plan.changes.length, unchanged: plan.same.length, baseline: firstImport } });
    return { ok: true, baseline: firstImport, created: created.length, changed: plan.changes.length, unchanged: plan.same.length, approvals: approvals.length, sharedAccounts: plan.sharedAccounts };
  }],

  ["POST", "/orgs/:orgId/vendors", async ({ user, params, body }) => {
    const { org, ent } = await authorize(user, params.orgId, "operate");
    requirePv(ent);
    const inc = cleanVendor(body());
    if (!inc.name) throw bad("invalid_name", "Vendor name is required.");
    if (inc.account && !inc.ifsc) throw bad("ifsc_required", "Enter the IFSC for the bank account.");
    const existing = await loadVendors(org.orgId);
    if (existing.length >= ent.vendors) throw forbidden(`Your plan covers ${ent.vendors} vendors.`);
    if (existing.some((v) => v.key === vendorKey(inc))) throw conflict("exists", "This vendor already exists. Use import to update bank details.");
    inc.fp = inc.account ? await accountFingerprint(inc.account, inc.ifsc) : null;
    const v = await buildVendor(org.orgId, inc, { status: "new", user });
    await put(v);
    await appendAudit(org.orgId, { type: "vendor.added", actor: user, ref: `VENDOR#${v.id}`, data: { name: v.name, account: v.accountMasked } });
    await createApproval(org, {
      type: "vendor_new", refId: v.id, createdBy: user, severity: "high",
      title: `New payee: ${v.name} (${v.accountMasked || v.upi || "no account"})`, summary: "Verify before the first payment.",
      details: { vendorId: v.id, vendorName: v.name, to: v.accountMasked, toIfsc: v.ifsc, newFp: v.currentFp, gstin: v.gstin },
    });
    return { vendor: vendorView(v) };
  }],

  ["POST", "/orgs/:orgId/vendors/:id/block", async ({ user, params, body }) => {
    const { org } = await authorize(user, params.orgId, "operate");
    const v = await get(P(org.orgId), `VENDOR#${params.id}`);
    if (!v) throw notFound("vendor not found");
    await update(P(org.orgId), `VENDOR#${v.id}`, { status: "blocked", blockedAt: nowIso(), blockedBy: user.sub });
    await appendAudit(org.orgId, { type: "vendor.blocked", actor: user, ref: `VENDOR#${v.id}`, data: { name: v.name, reason: clampStr(body().reason, 300) } });
    return { ok: true };
  }],

  ["POST", "/orgs/:orgId/vendors/:id/unblock", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "operate");
    const v = await get(P(org.orgId), `VENDOR#${params.id}`);
    if (!v || v.status !== "blocked") throw notFound("blocked vendor not found");
    const a = await createApproval(org, { type: "vendor_unblock", refId: v.id, createdBy: user, title: `Unblock ${v.name} (${v.accountMasked})`, summary: "Unblocking marks the current bank details as verified.", details: { vendorId: v.id, vendorName: v.name, to: v.accountMasked, newFp: v.currentFp } });
    return { approvalId: a.id };
  }],

  ["POST", "/orgs/:orgId/vendors/:id/bank-check", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "operate");
    const v = await get(P(org.orgId), `VENDOR#${params.id}`);
    if (!v?.accountEnc || !v.ifsc) throw bad("no_account", "This vendor has no bank account and IFSC on record.");
    const account = await decryptField(v.accountEnc, org.orgId);
    const r = await verifyBankAccount({ account, ifsc: v.ifsc, name: v.name, phone: v.phone });
    if (!r.performed && r.reason === "provider_not_configured") throw unavailable("provider_not_configured", "Live bank verification isn't switched on yet. Offline checks still apply.");
    const [gst] = await Promise.all([v.gstin && checkGstin(v.gstin).valid ? verifyGstinOnline(v.gstin) : null]);
    await update(P(org.orgId), `VENDOR#${v.id}`, { bankCheck: { ...r, at: nowIso() }, gstCheck: gst ? { ...gst, at: nowIso() } : v.gstCheck });
    await appendAudit(org.orgId, { type: "vendor.bank_checked", actor: user, ref: `VENDOR#${v.id}`, data: { status: r.status, nameMatch: r.nameMatch, score: r.nameMatchScore, gstStatus: gst?.status } });
    return { bankCheck: r, gstCheck: gst };
  }],

  // Out-of-band confirmation: email the vendor at the address we ALREADY had on record.
  ["POST", "/orgs/:orgId/vendors/:id/confirm-request", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "operate");
    const v = await get(P(org.orgId), `VENDOR#${params.id}`);
    if (!v) throw notFound("vendor not found");
    if (!v.knownEmail) throw bad("no_known_email", "No email was on record for this vendor before the change. Call a number you already had instead, then approve.");
    const t = token(24);
    await put({ PK: `CONFIRM#${t}`, SK: "META", orgId: org.orgId, vendorId: v.id, fp: v.currentFp, tail: v.accountTail, vendorName: v.name, orgName: org.name, createdBy: user.sub, createdAt: nowIso(), ttl: ttlIn(7 * 86400) });
    const sent = await sendEmail({
      to: v.knownEmail,
      subject: `Please confirm your bank details with ${org.name}`,
      text: `Hello ${v.name},\n\n${org.name} received a request to pay you into a bank account ending ${v.accountTail || "—"}.\n\nTo protect you both from payment fraud, please confirm whether this is your account:\n${env.siteUrl()}/confirm/?t=${t}\n\nIf you did NOT ask for a change, choose "This is not my account" — it stops the payment.\n\nThis link expires in 7 days. — Sent by Anvi Innovate on behalf of ${org.name}`,
    });
    await appendAudit(org.orgId, { type: "vendor.confirmation_sent", actor: user, ref: `VENDOR#${v.id}`, data: { to: v.knownEmail.replace(/^(.).*(@.*)$/, "$1***$2"), emailed: sent.sent } });
    return { ok: true, emailed: sent.sent, to: v.knownEmail.replace(/^(.).*(@.*)$/, "$1***$2") };
  }],

  // ── Payment-run screening ──
  ["POST", "/orgs/:orgId/runs", async ({ user, params, body }) => {
    const { org, ent } = await authorize(user, params.orgId, "operate");
    requirePv(ent);
    const b = body();
    if (typeof b.content !== "string" || !b.content.trim()) throw bad("empty_file", "The file is empty.");
    if (b.content.length > MAX_TEXT) throw bad("file_too_large", "File is too large.");
    const parsed = parseRunCsv(b.content);
    if (!parsed.ok) throw bad("parse_failed", parsed.error);
    if (!parsed.lines.length) throw bad("no_lines", "No payment lines with an amount were found.");
    if (parsed.lines.length > 2000) throw bad("too_many_lines", "Screen up to 2,000 payments at a time.");
    for (const l of parsed.lines) l.fp = l.account ? await accountFingerprint(l.account, l.ifsc) : null;
    const vendors = await loadVendors(org.orgId);
    const result = screenRun(parsed.lines, vendors, { approvalThreshold: org.settings?.approvalThreshold ?? 50000 });
    const id = randomId(9);
    const fileHash = sha256(b.content);
    const status = result.summary.needsApproval ? "pending_approval" : "clear";
    await put({ PK: P(org.orgId), SK: `RUN#${id}`, id, name: clampStr(b.name, 80) || `Run ${nowIso().slice(0, 10)}`, fileHash, status, summary: result.summary, lines: result.lines, createdAt: nowIso(), createdBy: user.sub, createdByEmail: user.email });
    await appendAudit(org.orgId, { type: "run.screened", actor: user, ref: `RUN#${id}`, data: { fileHash, ...result.summary, status } });
    let approvalId = null;
    if (status === "pending_approval") {
      const flagged = result.lines.filter((l) => l.flags.length);
      const a = await createApproval(org, {
        type: "payment_run", refId: id, createdBy: user, severity: result.summary.critical ? "critical" : "high",
        title: `Payment run: ₹${result.summary.total.toLocaleString("en-IN")} across ${result.summary.count} payments — ${flagged.length} flagged`,
        summary: flagged.slice(0, 5).map((l) => `• Line ${l.line}: ${l.name || l.accountMasked} ₹${l.amount.toLocaleString("en-IN")} — ${l.flags.map((f) => f.code).join(", ")}`).join("\n"),
        details: { runId: id, fileHash, total: result.summary.total, count: result.summary.count, flagged: flagged.map((l) => ({ line: l.line, amount: l.amount, account: l.accountMasked, flags: l.flags.map((f) => f.code) })) },
      });
      approvalId = a.id;
    }
    return { id, status, approvalId, ...result };
  }],

  ["GET", "/orgs/:orgId/runs", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "view");
    const runs = await query(P(org.orgId), { prefix: "RUN#", max: 500 });
    return { items: runs.map(({ PK, SK, lines, ...r }) => r).sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1)).slice(0, 100) };
  }],

  ["GET", "/orgs/:orgId/runs/:id", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "view");
    const r = await get(P(org.orgId), `RUN#${params.id}`);
    if (!r) throw notFound("run not found");
    const { PK, SK, ...rest } = r;
    return { run: rest };
  }],

  // ── Inbound Email BEC / Deepfake Wire-Fraud Hook ──
  ["POST", "/orgs/:orgId/pv/email-hook", async ({ user, params, body }) => {
    const { org, ent } = await authorize(user, params.orgId, "operate");
    requirePv(ent);
    const b = body();
    const sender = clampStr(b.sender || b.from, 254).toLowerCase();
    const subject = clampStr(b.subject, 200);
    const text = clampStr(b.text || b.body, 8000);
    const amount = Number(b.amount || 0);
    if (!sender || !text) throw bad("invalid_payload", "sender and text are required.");

    const signals = [];
    if (/\b(urgent|immediately|wire|bank\s*(change|detail|account)|beneficiary|remit|updated\s+invoice)\b/i.test(`${subject} ${text}`)) signals.push("BEC_URGENCY_OR_BANK_CHANGE");
    if (/\b(ceo|cfo|founder|director|managing)\b/i.test(`${subject} ${text}`) && /\b(confidential|today|asap|secret)\b/i.test(text)) signals.push("EXEC_IMPERSONATION_PRESSURE");
    if (amount >= (org.settings?.approvalThreshold ?? 50000)) signals.push("HIGH_VALUE_THRESHOLD");
    if (/\b(spf=fail|dkim=fail|dmarc=fail)\b/i.test(String(b.authResults || ""))) signals.push("EMAIL_AUTH_FAILED");

    // Live RDAP domain-age check (< 30 days = newly registered lookalike / burner domain)
    const senderDomain = sender.split("@")[1] || "";
    if (senderDomain) {
      try {
        const rdap = await fetch(`https://rdap.org/domain/${encodeURIComponent(senderDomain)}`, { signal: AbortSignal.timeout(2500) });
        if (rdap.ok) {
          const info = await rdap.json();
          const reg = (info.events || []).find((e) => e.eventAction === "registration")?.eventDate;
          if (reg && (Date.now() - Date.parse(reg)) < 30 * 86400 * 1000) signals.push("NEWLY_REGISTERED_DOMAIN_<30D");
        }
      } catch {}
    }

    // Mailbox-wide sender behavioral baseline (first-time sender & amount spike detection)
    const senderKey = `SENDER#${sha256(sender).slice(0, 16)}`;
    const baseline = await get(P(org.orgId), senderKey);
    if (!baseline) signals.push("FIRST_TIME_EXTERNAL_SENDER");
    else if (amount > 0 && baseline.avgAmount > 0 && amount > baseline.avgAmount * 3) signals.push("AMOUNT_ANOMALY_VS_BASELINE");
    const prevCount = baseline?.count || 0;
    const prevAvg = baseline?.avgAmount || 0;
    const nextAvg = amount > 0 ? Math.round(((prevAvg * prevCount) + amount) / (prevCount + 1)) : prevAvg;
    await put({ PK: P(org.orgId), SK: senderKey, count: prevCount + 1, avgAmount: nextAvg, lastSeenAt: nowIso() });

    const id = randomId(9);
    const status = signals.length > 0 ? "held_for_approval" : "logged";
    const quarantineRecommended = signals.includes("EMAIL_AUTH_FAILED") || signals.includes("NEWLY_REGISTERED_DOMAIN_<30D") || signals.includes("EXEC_IMPERSONATION_PRESSURE");
    await put({ PK: P(org.orgId), SK: `EMAILHOOK#${id}`, id, sender, subject, amount, signals, status, quarantineRecommended, createdAt: nowIso(), createdBy: user.sub });
    await appendAudit(org.orgId, { type: "pv.email_hook_inspected", actor: user, ref: `EMAILHOOK#${id}`, data: { sender, subject, amount, signals, status } });

    let approvalId = null;
    if (status === "held_for_approval") {
      const a = await createApproval(org, {
        type: "urgent_request", refId: id, createdBy: user, severity: signals.includes("EXEC_IMPERSONATION_PRESSURE") ? "critical" : "high",
        title: `BEC / Wire hold: ${subject || sender} (${signals.join(", ")})`,
        summary: `Inbound email from ${sender} triggered AegisShield BEC hold.\nSignals: ${signals.join(", ")}\nAmount: ${amount || "unspecified"}`,
        details: { emailHookId: id, sender, subject, amount, signals },
      });
      approvalId = a.id;
    }
    return { id, status, signals, approvalId, quarantineRecommended };
  }],

  ["GET", "/orgs/:orgId/compliance/controls", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "view");
    const [domains, vendors] = await Promise.all([query(P(org.orgId), { prefix: "DOMAIN#" }), loadVendors(org.orgId)]);
    return {
      orgId: org.orgId,
      controls: [
        { framework: "CERT-In CISG-2026-04 / §70B(6)", status: "active", evidence: "400-day S3 Object Lock + SHA-256 audit chain + 6h incident flagging" },
        { framework: "SOC 2 CC6 / CC7", status: domains.some((d) => d.verified) ? "configured" : "partial", evidence: "WebAuthn Passkey 4-eyes approvals, KMS field encryption, Attack-Surface Watch" },
        { framework: "ISO 27001 A.8 / A.12", status: vendors.length ? "active" : "ready", evidence: "Vendor bank-account fingerprinting + out-of-band confirmation" },
        { framework: "DPDP Rules (Rule 6 & 7)", status: "active", evidence: "Aadhaar/PAN/UPI redaction & unauthorized access alerting" },
      ],
    };
  }],

  // ── Urgent / "boss" requests ──
  ["POST", "/orgs/:orgId/requests", async ({ user, params, body }) => {
    const { org, ent } = await authorize(user, params.orgId, "operate");
    requirePv(ent);
    const b = body();
    const amount = Number(b.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw bad("invalid_amount", "Enter the amount requested.");
    const channel = ["whatsapp", "email", "phone", "sms", "in_person", "other"].includes(b.channel) ? b.channel : "other";
    const line = { line: 1, name: clampStr(b.payeeName, 160), account: String(b.account || "").replace(/[\s-]/g, "").toUpperCase().slice(0, 20), ifsc: clampStr(b.ifsc, 11).toUpperCase(), upi: clampStr(b.upi, 100).toLowerCase(), amount };
    line.fp = line.account ? await accountFingerprint(line.account, line.ifsc) : null;
    const screening = screenRun([line], await loadVendors(org.orgId), { approvalThreshold: 0 }).lines[0];
    const id = randomId(9);
    const req = {
      PK: P(org.orgId), SK: `REQ#${id}`, id, status: "pending", amount, channel,
      requesterName: clampStr(b.requesterName, 120), requesterContact: clampStr(b.requesterContact, 120),
      payeeName: line.name, accountMasked: screening.accountMasked, ifsc: line.ifsc, upi: line.upi,
      reason: clampStr(b.reason, 600), receivedAt: clampStr(b.receivedAt, 40) || nowIso(), flags: screening.flags,
      createdAt: nowIso(), createdBy: user.sub, createdByEmail: user.email,
    };
    await put(req);
    await appendAudit(org.orgId, { type: "request.logged", actor: user, ref: `REQ#${id}`, data: { amount, channel, requester: req.requesterName, payee: req.payeeName, account: req.accountMasked, flags: screening.flags.map((f) => f.code) } });
    const a = await createApproval(org, {
      type: "urgent_request", refId: id, createdBy: user, severity: "critical",
      title: `Urgent request: pay ₹${amount.toLocaleString("en-IN")} to ${req.payeeName || req.accountMasked || req.upi} — "from" ${req.requesterName || "unknown"} via ${channel}`,
      summary: `${screening.flags.map((f) => f.message).join(" ")} Call the requester back on a number you already have — not the one that messaged. Scammers copy display pictures and names on WhatsApp.`,
      details: { requestId: id, amount, channel, requester: req.requesterName, payee: req.payeeName, account: req.accountMasked, upi: req.upi, flags: screening.flags.map((f) => f.code) },
    });
    return { request: { ...req, PK: undefined, SK: undefined }, approvalId: a.id };
  }],

  ["GET", "/orgs/:orgId/requests", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "view");
    const reqs = await query(P(org.orgId), { prefix: "REQ#", max: 500 });
    return { items: reqs.map(({ PK, SK, ...r }) => r).sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1)).slice(0, 100) };
  }],

  // ── Bank statement monitoring ──
  ["POST", "/orgs/:orgId/statements", async ({ user, params, body }) => {
    const { org, ent } = await authorize(user, params.orgId, "operate");
    requirePv(ent);
    const b = body();
    if (typeof b.content !== "string" || !b.content.trim()) throw bad("empty_file", "The file is empty.");
    if (b.content.length > MAX_TEXT) throw bad("file_too_large", "File is too large.");
    const parsed = parseStatementCsv(b.content);
    if (!parsed.ok) throw bad("parse_failed", parsed.error);
    const vendors = (await loadVendors(org.orgId)).map((v) => ({ id: v.id, name: v.name, status: v.status, accountTail: v.accountTail, ifsc: v.ifsc, upi: v.upi }));
    const reviewed = reviewStatement(parsed.debits, vendors, { alertThreshold: org.settings?.statementAlertThreshold ?? 10000 });
    const id = randomId(9);
    const suspicious = reviewed.filter((d) => d.suspicious);
    await put({ PK: P(org.orgId), SK: `STMT#${id}`, id, fileHash: sha256(b.content), createdAt: nowIso(), createdBy: user.sub, debits: reviewed, suspiciousCount: suspicious.length, total: reviewed.length });
    await appendAudit(org.orgId, { type: "statement.reviewed", actor: user, ref: `STMT#${id}`, data: { fileHash: sha256(b.content), debits: reviewed.length, suspicious: suspicious.length } });
    if (suspicious.length) {
      await notifyOrg(org.orgId, {
        severity: "critical", kind: "statement",
        title: `${suspicious.length} payment${suspicious.length > 1 ? "s" : ""} to unverified payees found — ${org.name}`,
        body: `${suspicious.slice(0, 5).map((d) => `• ${d.date} ₹${d.amount.toLocaleString("en-IN")} — ${d.counterparty.name || d.narration.slice(0, 60)}`).join("\n")}\n\nIf any of these were not genuine, act now: call 1930 and your bank. Open the recovery pack for each payment.`,
        link: `/app/#statements`,
      });
    }
    return { id, total: reviewed.length, suspicious: suspicious.length, debits: reviewed };
  }],

  ["GET", "/orgs/:orgId/statements", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "view");
    const s = await query(P(org.orgId), { prefix: "STMT#", max: 200 });
    return { items: s.map(({ PK, SK, debits, ...x }) => x).sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1)) };
  }],

  ["GET", "/orgs/:orgId/statements/:id", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "view");
    const s = await get(P(org.orgId), `STMT#${params.id}`);
    if (!s) throw notFound("statement not found");
    const { PK, SK, ...rest } = s;
    return { statement: rest };
  }],

  ["GET", "/orgs/:orgId/statements/:id/recovery/:row", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "view");
    const s = await get(P(org.orgId), `STMT#${params.id}`);
    const debit = s?.debits?.find((d) => String(d.row) === params.row);
    if (!debit) throw notFound("transaction not found");
    const audit = (await listAudit(org.orgId)).filter((e) => e.ref === `STMT#${params.id}`).map((e) => `Audit entry #${e.seq} (${e.at}) hash ${e.hash.slice(0, 16)}…`);
    await appendAudit(org.orgId, { type: "recovery.pack_opened", actor: user, ref: `STMT#${params.id}`, data: { row: debit.row, amount: debit.amount } });
    return { pack: recoveryPack({ org, debit, reporter: user, auditRefs: audit }), debit };
  }],

  ["GET", "/orgs/:orgId/overview", async ({ user, params }) => {
    const { org, ent } = await authorize(user, params.orgId, "view");
    const [vendors, approvals, domains, runs, notes] = await Promise.all([
      loadVendors(org.orgId), query(P(org.orgId), { prefix: "APPROVAL#", max: 1000 }), query(P(org.orgId), { prefix: "DOMAIN#" }),
      query(P(org.orgId), { prefix: "RUN#", max: 200 }), query(P(org.orgId), { prefix: "NOTE#", forward: false, max: 10, limit: 10 }),
    ]);
    const month = new Date().toISOString().slice(0, 7);
    return {
      entitlements: ent,
      vendors: { total: vendors.length, verified: vendors.filter((v) => v.status === "verified").length, changed: vendors.filter((v) => v.status === "changed").length, blocked: vendors.filter((v) => v.status === "blocked").length, baseline: vendors.filter((v) => v.status === "baseline").length },
      approvals: { pending: approvals.filter((a) => a.status === "pending").length, thisMonth: approvals.filter((a) => (a.createdAt || "").startsWith(month)).length, rejectedThisMonth: approvals.filter((a) => a.status === "rejected" && (a.decidedAt || "").startsWith(month)).length },
      runs: { thisMonth: runs.filter((r) => (r.createdAt || "").startsWith(month)).length },
      domains: domains.map((d) => ({ domain: d.domain, grade: d.lastGrade || null, verified: !!d.verified, lastScanAt: d.lastScanAt || null })),
      notifications: notes.map(({ PK, SK, ttl, ...n }) => n),
    };
  }],
];
