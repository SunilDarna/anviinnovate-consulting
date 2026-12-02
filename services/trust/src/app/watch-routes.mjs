// Watch: continuous exposure monitoring for an organisation's domains.
// Ownership is proven with a DNS TXT record `anvi-verify=<token>` on the domain; only then
// do deep checks (sensitive file paths) run.
import dns from "node:dns/promises";
import { bad, forbidden, notFound, conflict } from "../lib/http.mjs";
import { get, put, update, query, del, nowIso } from "../lib/db.mjs";
import { authorize } from "../lib/orgs.mjs";
import { normalizeDomain } from "../lib/validate.mjs";
import { token } from "../lib/crypto.mjs";
import { appendAudit } from "../lib/audit.mjs";
import { scan } from "../exposure/scan.mjs";

const resolver = new dns.Resolver({ timeout: 3000, tries: 2 });
resolver.setServers(["1.1.1.1", "8.8.8.8"]);

const view = (d) => ({
  domain: d.domain, verified: !!d.verified, verifyToken: d.verifyToken, addedAt: d.addedAt,
  lastScanAt: d.lastScanAt || null, lastGrade: d.lastGrade || null, lastScore: d.lastScore ?? null,
  openFindings: d.openFindings || [], alerts: d.alerts !== false,
});

async function storeScan(orgId, domainItem, report) {
  const ids = report.findings.map((f) => f.id);
  const prev = new Set(domainItem.openFindings || []);
  const added = ids.filter((x) => !prev.has(x)), resolved = [...prev].filter((x) => !ids.includes(x));
  await put({ PK: `ORG#${orgId}`, SK: `SCAN#${domainItem.domain}#${report.scannedAt}`, domain: domainItem.domain, at: report.scannedAt, grade: report.letter, score: report.score, findings: report.findings, deep: report.deep, ttl: Math.floor(Date.now() / 1000) + 400 * 86400 });
  await update(`ORG#${orgId}`, `DOMAIN#${domainItem.domain}`, { lastScanAt: report.scannedAt, lastGrade: report.letter, lastScore: report.score, openFindings: ids });
  return { added, resolved };
}

export const watchRoutes = [
  ["GET", "/orgs/:orgId/watch", async ({ user, params }) => {
    const { org, ent } = await authorize(user, params.orgId, "view");
    const domains = await query(`ORG#${org.orgId}`, { prefix: "DOMAIN#" });
    return { items: domains.map(view), limit: ent.domains, dailyScan: ent.dailyScan, deepScan: ent.deepScan };
  }],

  ["POST", "/orgs/:orgId/watch", async ({ user, params, body }) => {
    const { org, ent } = await authorize(user, params.orgId, "operate");
    const domain = normalizeDomain(body().domain);
    if (!domain) throw bad("invalid_domain", "Enter a valid domain.");
    const existing = await query(`ORG#${org.orgId}`, { prefix: "DOMAIN#" });
    if (existing.some((d) => d.domain === domain)) throw conflict("exists", "Already monitoring this domain.");
    if (existing.length >= ent.domains) throw forbidden(`Your plan monitors up to ${ent.domains} domain${ent.domains > 1 ? "s" : ""}. Upgrade to add more.`);
    const item = {
      PK: `ORG#${org.orgId}`, SK: `DOMAIN#${domain}`, orgId: org.orgId, domain, verified: false,
      verifyToken: token(16), addedAt: nowIso(), addedBy: user.sub, alerts: true,
      GSI2PK: "WATCH", GSI2SK: `${domain}#${org.orgId}`,
    };
    await put(item);
    await appendAudit(org.orgId, { type: "watch.domain_added", actor: user, data: { domain } });
    const report = await scan(domain);
    await storeScan(org.orgId, item, report);
    return { domain: view({ ...item, lastScanAt: report.scannedAt, lastGrade: report.letter, lastScore: report.score, openFindings: report.findings.map((f) => f.id) }), report: { grade: report.letter, score: report.score, findings: report.findings } };
  }],

  ["POST", "/orgs/:orgId/watch/:domain/verify", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "operate");
    const d = await get(`ORG#${org.orgId}`, `DOMAIN#${params.domain}`);
    if (!d) throw notFound("domain not found");
    let records = [];
    try { records = (await resolver.resolveTxt(d.domain)).map((r) => r.join("")); } catch { records = []; }
    const ok = records.some((r) => r.trim() === `anvi-verify=${d.verifyToken}`);
    if (!ok) throw bad("txt_not_found", `We couldn't find the TXT record yet. Add  anvi-verify=${d.verifyToken}  at the root of ${d.domain}. DNS changes can take up to an hour.`);
    await update(`ORG#${org.orgId}`, `DOMAIN#${d.domain}`, { verified: true, verifiedAt: nowIso(), verifiedBy: user.sub });
    await appendAudit(org.orgId, { type: "watch.domain_verified", actor: user, data: { domain: d.domain } });
    return { ok: true };
  }],

  ["POST", "/orgs/:orgId/watch/:domain/scan", async ({ user, params }) => {
    const { org, ent } = await authorize(user, params.orgId, "operate");
    const d = await get(`ORG#${org.orgId}`, `DOMAIN#${params.domain}`);
    if (!d) throw notFound("domain not found");
    if (d.lastScanAt && Date.now() - Date.parse(d.lastScanAt) < 10 * 60 * 1000) throw conflict("too_soon", "This domain was scanned in the last 10 minutes.");
    const report = await scan(d.domain, { deep: d.verified && ent.deepScan });
    const diff = await storeScan(org.orgId, d, report);
    return { grade: report.letter, score: report.score, findings: report.findings, deep: report.deep, ...diff };
  }],

  ["GET", "/orgs/:orgId/watch/:domain/history", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "view");
    const scans = await query(`ORG#${org.orgId}`, { prefix: `SCAN#${params.domain}#`, forward: false, max: 60, limit: 60 });
    return { items: scans.map((s) => ({ at: s.at, grade: s.grade, score: s.score, deep: s.deep, findings: s.findings })) };
  }],

  ["POST", "/orgs/:orgId/watch/:domain/settings", async ({ user, params, body }) => {
    const { org } = await authorize(user, params.orgId, "operate");
    const d = await get(`ORG#${org.orgId}`, `DOMAIN#${params.domain}`);
    if (!d) throw notFound("domain not found");
    await update(`ORG#${org.orgId}`, `DOMAIN#${d.domain}`, { alerts: body().alerts !== false });
    return { ok: true };
  }],

  ["POST", "/orgs/:orgId/watch/:domain/remove", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "operate");
    await del(`ORG#${org.orgId}`, `DOMAIN#${params.domain}`);
    await appendAudit(org.orgId, { type: "watch.domain_removed", actor: user, data: { domain: params.domain } });
    return { ok: true };
  }],
];

export { storeScan };
