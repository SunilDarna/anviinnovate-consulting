// Scheduled and queued jobs.
//   { job: "watch-dispatch" }  daily: enqueue due domains to SQS
//   SQS records                worker: scan one domain, diff, alert
//   { job: "anchor" }          daily: write every org's audit head to the S3 Object Lock bucket; trial reminders
//   { job: "monthly-report" }  1st of month: owner summary
import { SQSClient, SendMessageBatchCommand } from "@aws-sdk/client-sqs";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { get, put, update, query, nowIso } from "../lib/db.mjs";
import { env } from "../lib/config.mjs";
import { entitlements } from "../lib/plans.mjs";
import { notifyOrg } from "../lib/notify.mjs";
import { sha256 } from "../lib/crypto.mjs";
import { scan } from "../exposure/scan.mjs";
import { storeScan } from "../app/watch-routes.mjs";

const sqs = new SQSClient({});
const s3 = new S3Client({});
const gsi2 = (pk) => query(pk, { index: "GSI2", pkName: "GSI2PK", skName: "GSI2SK", max: 100000 });
const log = (o) => console.log(JSON.stringify({ level: "info", ...o }));

async function watchDispatch() {
  const domains = await gsi2("WATCH");
  const orgCache = new Map();
  const due = [];
  for (const d of domains) {
    if (!orgCache.has(d.orgId)) orgCache.set(d.orgId, await get(`ORG#${d.orgId}`, "META"));
    const org = orgCache.get(d.orgId);
    if (!org) continue;
    const ent = entitlements(org);
    const intervalH = ent.dailyScan ? 20 : 24 * 7 - 4;
    if (!d.lastScanAt || Date.now() - Date.parse(d.lastScanAt) > intervalH * 3600 * 1000) due.push({ orgId: d.orgId, domain: d.domain });
  }
  for (let i = 0; i < due.length; i += 10) {
    await sqs.send(new SendMessageBatchCommand({
      QueueUrl: env.scanQueueUrl(),
      Entries: due.slice(i, i + 10).map((m, j) => ({ Id: String(j), MessageBody: JSON.stringify(m) })),
    }));
  }
  log({ msg: "watch_dispatch", total: domains.length, queued: due.length });
  return { queued: due.length };
}

async function watchWorker(records) {
  const failures = [];
  for (const r of records) {
    try {
      const { orgId, domain } = JSON.parse(r.body);
      const [org, d] = await Promise.all([get(`ORG#${orgId}`, "META"), get(`ORG#${orgId}`, `DOMAIN#${domain}`)]);
      if (!org || !d) continue;
      const ent = entitlements(org);
      const report = await scan(domain, { deep: d.verified && ent.deepScan });
      const { added, resolved } = await storeScan(orgId, d, report);
      const newBad = report.findings.filter((f) => added.includes(f.id) && ["critical", "high"].includes(f.severity));
      if (d.alerts !== false && (newBad.length || (resolved.length && d.lastScanAt))) {
        await notifyOrg(orgId, {
          roles: ["owner", "admin", "ca"], severity: newBad.some((f) => f.severity === "critical") ? "critical" : newBad.length ? "warning" : "info", kind: "watch",
          title: newBad.length ? `${domain}: ${newBad.length} new risk${newBad.length > 1 ? "s" : ""} — grade ${report.letter}` : `${domain}: ${resolved.length} issue${resolved.length > 1 ? "s" : ""} fixed — grade ${report.letter}`,
          body: newBad.length ? newBad.map((f) => `• ${f.title}\n  Fix: ${f.fix}`).join("\n") : `Resolved: ${resolved.join(", ")}`,
          link: "/app/#watch",
        });
      }
      log({ msg: "watch_scan", domainHash: sha256(domain).slice(0, 12), grade: report.letter, added: added.length, resolved: resolved.length });
    } catch (e) {
      console.error(JSON.stringify({ level: "error", msg: "watch_worker_failed", err: e?.message }));
      failures.push({ itemIdentifier: r.messageId });
    }
  }
  return { batchItemFailures: failures };
}

async function anchor() {
  const heads = await gsi2("AUDITHEAD");
  const day = new Date().toISOString().slice(0, 10);
  const lines = heads.map((h) => ({ orgId: h.GSI2SK, seq: h.seq, hash: h.hash, at: h.at })).sort((a, b) => a.orgId.localeCompare(b.orgId));
  const body = JSON.stringify({ day, generatedAt: nowIso(), count: lines.length, root: sha256(lines.map((l) => `${l.orgId}:${l.seq}:${l.hash}`).join("\n")), heads: lines }, null, 1);
  const key = `anchors/${day}.json`;
  if (lines.length) {
    await s3.send(new PutObjectCommand({ Bucket: env.anchorBucket(), Key: key, Body: body, ContentType: "application/json", ChecksumAlgorithm: "SHA256" }));
    for (const l of lines) await put({ PK: `ORG#${l.orgId}`, SK: `ANCHOR#${day}`, day, seq: l.seq, hash: l.hash, objectKey: key, ttl: Math.floor(Date.now() / 1000) + 400 * 86400 });
  }
  // Trial reminders (once at 3 days left, once on expiry).
  const orgs = await gsi2("ORG");
  let reminded = 0;
  for (const o of orgs) {
    const org = await get(`ORG#${o.GSI2SK}`, "META");
    if (!org || entitlements(org).plan !== "trial") continue;
    const left = Math.ceil((Date.parse(org.trialEndsAt) - Date.now()) / 864e5);
    const stage = left <= 0 ? "ended" : left <= 3 ? "3d" : null;
    if (!stage || org.trialReminder === stage) continue;
    await notifyOrg(org.orgId, { severity: "info", kind: "trial", title: stage === "ended" ? "Your Anvi trial has ended" : `Your Anvi trial ends in ${left} day${left > 1 ? "s" : ""}`, body: "Choose a plan to keep daily monitoring, WhatsApp alerts and payment verification switched on.", link: "/app/#billing" });
    await update(`ORG#${org.orgId}`, "META", { trialReminder: stage });
    reminded++;
  }
  log({ msg: "anchor", orgs: lines.length, key, reminded });
  return { anchored: lines.length, reminded };
}

async function monthlyReport() {
  const orgs = await gsi2("ORG");
  const last = new Date(); last.setUTCDate(0); // last day of previous month
  const month = last.toISOString().slice(0, 7);
  let sent = 0;
  for (const o of orgs) {
    const orgId = o.GSI2SK;
    const [org, approvals, runs, domains, stmts] = await Promise.all([
      get(`ORG#${orgId}`, "META"), query(`ORG#${orgId}`, { prefix: "APPROVAL#", max: 5000 }), query(`ORG#${orgId}`, { prefix: "RUN#", max: 2000 }),
      query(`ORG#${orgId}`, { prefix: "DOMAIN#" }), query(`ORG#${orgId}`, { prefix: "STMT#", max: 500 }),
    ]);
    if (!org) continue;
    const inMonth = (s) => (s || "").startsWith(month);
    const a = approvals.filter((x) => inMonth(x.createdAt));
    const lines = [
      `Here is what Anvi protected for ${org.name} in ${month}:`, "",
      `• ${a.filter((x) => x.type === "vendor_change").length} bank-detail changes checked (${a.filter((x) => x.type === "vendor_change" && x.status === "rejected").length} blocked)`,
      `• ${a.filter((x) => x.type === "vendor_new").length} new payees verified`,
      `• ${a.filter((x) => x.type === "urgent_request").length} urgent payment requests held for approval (${a.filter((x) => x.type === "urgent_request" && x.status === "rejected").length} rejected)`,
      `• ${runs.filter((r) => inMonth(r.createdAt)).length} payment runs screened`,
      `• ${stmts.filter((s) => inMonth(s.createdAt)).reduce((n, s) => n + (s.suspiciousCount || 0), 0)} suspicious payments flagged from statements`,
      ...domains.map((d) => `• ${d.domain}: exposure grade ${d.lastGrade || "—"}${d.verified ? "" : " (verify ownership to enable deep checks)"}`),
      "", "Your full tamper-evident activity log is in the app under Audit log.",
    ];
    if (!a.length && !runs.length && !domains.length) continue;
    await notifyOrg(orgId, { roles: ["owner", "admin", "ca"], severity: "info", kind: "monthly", title: `${org.name}: your ${month} protection report`, body: lines.join("\n"), link: "/app/" });
    sent++;
  }
  log({ msg: "monthly_report", sent });
  return { sent };
}

export const handler = async (event) => {
  if (Array.isArray(event?.Records)) return watchWorker(event.Records);
  switch (event?.job) {
    case "watch-dispatch": return watchDispatch();
    case "anchor": return anchor();
    case "monthly-report": return monthlyReport();
    default: throw new Error(`unknown job ${event?.job}`);
  }
};
