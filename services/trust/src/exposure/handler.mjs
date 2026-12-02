// Public Exposure Check API (no login).
//   POST /exposure/scan               { domain }                       → graded report
//   GET  /exposure/report/:id                                          → stored report
//   POST /exposure/report/:id/send    { email, whatsapp?, name?, company?, consent: true }
import { handle, router, bad, tooMany, notFound, clientIp } from "../lib/http.mjs";
import { get, put, incr, nowIso, ttlIn } from "../lib/db.mjs";
import { normalizeDomain, isEmail, normalizePhone, clampStr } from "../lib/validate.mjs";
import { randomId, sha256 } from "../lib/crypto.mjs";
import { sendEmail } from "../lib/notify.mjs";
import { env } from "../lib/config.mjs";
import { scan } from "./scan.mjs";

const CACHE_SECONDS = 6 * 3600;
const REPORT_TTL = 30 * 86400;
const PER_IP_HOURLY = Number(process.env.SCAN_PER_IP_HOURLY || 10);
const GLOBAL_DAILY = Number(process.env.SCAN_GLOBAL_DAILY || 3000);

async function limit(event, bucket, max, windowSec) {
  const ipKey = sha256(clientIp(event)).slice(0, 16); // never store raw IPs
  const win = Math.floor(Date.now() / 1000 / windowSec);
  const n = await incr(`RATE#${bucket}`, `${ipKey}#${win}`, windowSec + 60);
  if (n > max) throw tooMany(`Limit reached. Please try again later.`);
}

function publicView(report) {
  const { raw, ...rest } = report;
  return {
    ...rest,
    summary: {
      emailProvider: raw.email.provider, dmarc: raw.email.dmarc?.policy || "missing", spf: !!raw.email.spf, dkim: raw.email.dkimSelectors.length > 0,
      lookalikesChecked: raw.lookalikes.checked, lookalikesRegistered: raw.lookalikes.registered.length, lookalikesMail: raw.lookalikes.mailCapable,
      https: raw.web.https, tlsDaysLeft: raw.tls.daysLeft ?? null, tlsIssuer: raw.tls.issuer ?? null,
      publicHosts: (raw.exposure.hosts || []).length, subdomains: raw.exposure.subdomains?.count ?? null,
    },
    lookalikes: raw.lookalikes.registered.slice(0, 20),
  };
}

const routes = router([
  ["POST", "/exposure/scan", async ({ event, body }) => {
    const { domain: input } = body();
    const domain = normalizeDomain(input);
    if (!domain) throw bad("invalid_domain", "Enter a valid domain, like yourcompany.com");

    const cached = await get(`EXPO#${domain}`, "LATEST");
    if (cached && cached.ttl > Date.now() / 1000) {
      const rep = await get(`REPORT#${cached.reportId}`, "META");
      if (rep) return { id: cached.reportId, cached: true, ...publicView(rep.report) };
    }
    await limit(event, "scan", PER_IP_HOURLY, 3600);
    const day = new Date().toISOString().slice(0, 10);
    if ((await incr("RATE#scan-global", day, 2 * 86400)) > GLOBAL_DAILY) throw tooMany("Our scanner is busy today. Please try again tomorrow.");

    const report = await scan(domain);
    const id = randomId(10);
    await put({ PK: `REPORT#${id}`, SK: "META", id, domain, createdAt: nowIso(), report, ttl: ttlIn(REPORT_TTL) });
    await put({ PK: `EXPO#${domain}`, SK: "LATEST", reportId: id, grade: report.letter, at: nowIso(), ttl: ttlIn(CACHE_SECONDS) });
    console.log(JSON.stringify({ level: "info", msg: "scan", domainHash: sha256(domain).slice(0, 12), grade: report.letter, ms: report.durationMs }));
    return { id, cached: false, ...publicView(report) };
  }],

  ["GET", "/exposure/report/:id", async ({ params }) => {
    if (!/^[A-Za-z0-9_-]{8,20}$/.test(params.id)) throw notFound();
    const rep = await get(`REPORT#${params.id}`, "META");
    if (!rep) throw notFound("Report expired or not found. Run a new check.");
    return { id: params.id, ...publicView(rep.report) };
  }],

  ["POST", "/exposure/report/:id/send", async ({ event, params, body }) => {
    const b = body();
    if (clampStr(b.website, 200)) return { ok: true }; // honeypot
    const email = clampStr(b.email, 254).toLowerCase();
    if (!isEmail(email)) throw bad("invalid_email", "Enter a valid email address.");
    if (b.consent !== true) throw bad("consent_required", "Please confirm we may email you this report.");
    const whatsapp = b.whatsapp ? normalizePhone(b.whatsapp) : null;
    if (b.whatsapp && !whatsapp) throw bad("invalid_phone", "Enter a valid mobile number.");
    await limit(event, "send", 5, 3600);
    const rep = await get(`REPORT#${params.id}`, "META");
    if (!rep) throw notFound("Report expired. Run a new check.");
    const r = rep.report;
    const link = `${env.siteUrl()}/check/?r=${params.id}`;
    const leadId = randomId(8);
    await put({
      PK: `LEAD#${leadId}`, SK: "META", leadId, source: "exposure_check", email, whatsapp, name: clampStr(b.name, 80), company: clampStr(b.company, 120),
      domain: r.domain, grade: r.letter, reportId: params.id, consentAt: nowIso(), createdAt: nowIso(),
      GSI1PK: "LEADS#EXPOSURE", GSI1SK: nowIso(), ttl: ttlIn(2 * 365 * 86400),
    });
    const top = r.findings.filter((f) => ["critical", "high"].includes(f.severity)).slice(0, 5);
    const sent = await sendEmail({
      to: email,
      subject: `Your Exposure Check for ${r.domain}: grade ${r.letter} (${r.score}/100)`,
      text: [
        `Exposure Check — ${r.domain}`, `Grade ${r.letter} · score ${r.score}/100 · checked ${r.scannedAt.slice(0, 10)}`, "",
        top.length ? "Fix these first:" : "No critical or high-risk issues found.",
        ...top.map((f, i) => `${i + 1}. ${f.title}\n   Fix: ${f.fix}`), "",
        `Full report (valid 30 days): ${link}`, "",
        `Want this checked every day with WhatsApp alerts? Start a free 14-day trial: ${env.siteUrl()}/app/`, "",
        "— Anvi Innovate · You asked for this report on our website. We won't email you again unless you sign up. Reply 'unsubscribe' to be removed.",
      ].join("\n"),
    });
    await sendEmail({
      to: env.notifyEmail(),
      subject: `New Exposure Check lead: ${r.domain} (${r.letter})`,
      text: `${b.name || ""} <${email}> ${whatsapp || ""}\nCompany: ${b.company || "—"}\nDomain: ${r.domain} · grade ${r.letter} (${r.score})\nTop issues: ${top.map((f) => f.id).join(", ") || "none"}\nReport: ${link}`,
    });
    return { ok: true, emailed: sent.sent };
  }],
]);

export const handler = handle(async (event) => routes(event));
