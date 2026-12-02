// Exposure Check scanner.
//
// PASSIVE checks only (safe to run against any domain a visitor types):
//   DNS email records, lookalike-domain registrations, one homepage GET, TLS handshake,
//   public indexes (Shodan InternetDB, certificate transparency via crt.sh).
// DEEP checks (common sensitive paths) run ONLY for domains whose ownership was proven
// with a DNS TXT record — see deepChecks() and docs/trust/exposure-check.md.
import dns from "node:dns/promises";
import tls from "node:tls";

const resolver = new dns.Resolver({ timeout: 2500, tries: 2 });
resolver.setServers(["1.1.1.1", "8.8.8.8"]);

const withTimeout = (p, ms, fallback) =>
  Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]).catch(() => fallback);

const txt = (name) => withTimeout(resolver.resolveTxt(name).then((r) => r.map((x) => x.join(""))), 3000, []);
const mx = (name) => withTimeout(resolver.resolveMx(name), 3000, []);
const a4 = (name) => withTimeout(resolver.resolve4(name), 3000, []);
const ns = (name) => withTimeout(resolver.resolveNs(name), 3000, []);

// ───────────────────────────── Email authentication ─────────────────────────────
const DKIM_SELECTORS = ["google", "selector1", "selector2", "k1", "k2", "default", "s1", "s2", "mail", "dkim", "zoho", "zmail", "mandrill", "smtp", "sendgrid", "amazonses", "mxvault"];

export function parseDmarc(records) {
  const rec = records.find((r) => /^v=DMARC1/i.test(r));
  if (!rec) return null;
  const tags = Object.fromEntries(rec.split(";").map((t) => t.trim().split("=").map((s) => s?.trim())).filter(([k]) => k));
  return { raw: rec, policy: (tags.p || "").toLowerCase(), sp: tags.sp?.toLowerCase(), pct: tags.pct ? Number(tags.pct) : 100, rua: tags.rua || null };
}

export function parseSpf(records) {
  const spf = records.filter((r) => /^v=spf1/i.test(r));
  if (!spf.length) return null;
  const rec = spf[0];
  const all = (rec.match(/([~?+-]?)all\b/i) || [])[1];
  const lookups = rec.split(/\s+/).slice(1).filter((term) => /^[~?+-]?(include:|a$|a[:/]|mx$|mx[:/]|ptr|exists:|redirect=)/i.test(term)).length;
  return { raw: rec, multiple: spf.length > 1, all: all === undefined ? null : all || "+", lookups };
}

async function emailChecks(domain) {
  const [mxs, rootTxt, dmarcTxt, mtaSts, tlsRpt, bimi] = await Promise.all([
    mx(domain), txt(domain), txt(`_dmarc.${domain}`), txt(`_mta-sts.${domain}`), txt(`_smtp._tls.${domain}`), txt(`default._bimi.${domain}`),
  ]);
  const dkimHits = (await Promise.all(DKIM_SELECTORS.map(async (s) => ((await txt(`${s}._domainkey.${domain}`)).some((r) => /p=/i.test(r)) ? s : null)))).filter(Boolean);
  const provider = (() => {
    const hosts = mxs.map((m) => m.exchange.toLowerCase()).join(" ");
    if (/google|googlemail/.test(hosts)) return "Google Workspace";
    if (/outlook|protection\.outlook/.test(hosts)) return "Microsoft 365";
    if (/zoho/.test(hosts)) return "Zoho Mail";
    if (/rediff/.test(hosts)) return "Rediffmail";
    if (/secureserver|godaddy/.test(hosts)) return "GoDaddy";
    return mxs.length ? "Other" : null;
  })();
  return {
    mx: mxs.map((m) => m.exchange).slice(0, 5), provider,
    spf: parseSpf(rootTxt), dmarc: parseDmarc(dmarcTxt), dkimSelectors: dkimHits,
    mtaSts: mtaSts.some((r) => /^v=STSv1/i.test(r)), tlsRpt: tlsRpt.some((r) => /^v=TLSRPTv1/i.test(r)),
    bimi: bimi.some((r) => /^v=BIMI1/i.test(r)),
  };
}

// ───────────────────────────── Lookalike domains ─────────────────────────────
const KEYBOARD = { a: "qsz", b: "vghn", c: "xdfv", d: "serfcx", e: "wsdr", f: "drtgvc", g: "ftyhbv", h: "gyujnb", i: "ujko", j: "huikmn", k: "jiolm", l: "kop", m: "njk", n: "bhjm", o: "iklp", p: "ol", q: "wa", r: "edft", s: "awedxz", t: "rfgy", u: "yhji", v: "cfgb", w: "qase", x: "zsdc", y: "tghu", z: "asx" };
const HOMOGLYPH = { o: ["0"], l: ["1", "i"], i: ["1", "l"], e: ["3"], a: ["4"], s: ["5"], m: ["rn"], w: ["vv"], g: ["q"] };
const ALT_TLDS = ["com", "in", "co.in", "net", "org", "co", "info", "biz", "online", "site", "in.net"];

export function splitDomain(domain) {
  const parts = domain.split(".");
  const two = parts.slice(-2).join(".");
  const sld2 = ["co.in", "net.in", "org.in", "firm.in", "gen.in", "ind.in", "co.uk", "com.au", "com.sg"];
  const tld = sld2.includes(two) ? two : parts.slice(-1)[0];
  const label = parts.slice(0, parts.length - tld.split(".").length).join(".");
  return { label: label.split(".").pop(), tld };
}

export function permutations(domain, max = 140) {
  const { label, tld } = splitDomain(domain);
  const out = new Set();
  const add = (l, t = tld) => { if (l && l !== label && /^[a-z0-9-]{1,63}$/.test(l) && !l.startsWith("-") && !l.endsWith("-")) out.add(`${l}.${t}`); };
  for (let i = 0; i < label.length; i++) {
    add(label.slice(0, i) + label.slice(i + 1));                                  // omission
    add(label.slice(0, i) + label[i] + label.slice(i));                           // repetition
    if (i < label.length - 1) add(label.slice(0, i) + label[i + 1] + label[i] + label.slice(i + 2)); // transposition
    for (const k of KEYBOARD[label[i]] || "") add(label.slice(0, i) + k + label.slice(i + 1)); // adjacent key
    for (const h of HOMOGLYPH[label[i]] || []) add(label.slice(0, i) + h + label.slice(i + 1)); // homoglyph
    if (i > 0) add(label.slice(0, i) + "-" + label.slice(i));                     // hyphenation
  }
  for (const t of ALT_TLDS) if (t !== tld) out.add(`${label}.${t}`);              // TLD swap
  for (const s of ["pay", "payments", "accounts", "billing", "support", "india", "in", "hr", "mail", "secure"]) { add(`${label}${s}`); add(`${label}-${s}`); }
  // Prioritise TLD swaps and suffixes (most common in BEC), then the rest.
  const arr = [...out];
  arr.sort((x, y) => (x.endsWith(`.${tld}`) ? 1 : 0) - (y.endsWith(`.${tld}`) ? 1 : 0));
  return arr.slice(0, max);
}

async function pool(items, size, fn) {
  const results = [];
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (i < items.length) { const idx = i++; results[idx] = await fn(items[idx]); }
  }));
  return results;
}

async function lookalikeChecks(domain) {
  const cands = permutations(domain);
  const found = (await pool(cands, 24, async (d) => {
    const [n, m] = await Promise.all([withTimeout(resolver.resolveNs(d), 2000, []), mx(d)]);
    if (!n.length && !m.length) return null;
    return { domain: d, mail: m.length > 0 };
  })).filter(Boolean);
  return { checked: cands.length, registered: found.slice(0, 40), mailCapable: found.filter((f) => f.mail).length };
}

// ───────────────────────────── Web & TLS ─────────────────────────────
async function fetchHead(url) {
  const res = await fetch(url, {
    method: "GET", redirect: "manual",
    headers: { "user-agent": "AnviExposureCheck/1.0 (+https://anviinnovate.com/check)" },
    signal: AbortSignal.timeout(6000),
  });
  try { await res.body?.cancel(); } catch {}
  return res;
}

async function webChecks(domain) {
  const out = { https: null, redirectsToHttps: null, headers: {}, server: null, poweredBy: null, finalHost: null };
  for (const host of [domain, `www.${domain}`]) {
    try {
      let res = await fetchHead(`https://${host}/`);
      let hops = 0, url = `https://${host}/`;
      while (res.status >= 300 && res.status < 400 && res.headers.get("location") && hops < 4) {
        url = new URL(res.headers.get("location"), url).toString();
        if (!url.startsWith("https://")) break;
        res = await fetchHead(url);
        hops++;
      }
      out.https = true;
      out.finalHost = new URL(url).hostname;
      const h = (n) => res.headers.get(n);
      out.headers = {
        hsts: !!h("strict-transport-security"), csp: !!h("content-security-policy"),
        xfo: !!h("x-frame-options") || /frame-ancestors/i.test(h("content-security-policy") || ""),
        xcto: (h("x-content-type-options") || "").toLowerCase() === "nosniff",
        referrer: !!h("referrer-policy"),
      };
      out.server = h("server");
      out.poweredBy = h("x-powered-by");
      break;
    } catch { out.https = false; }
  }
  try {
    const r = await fetchHead(`http://${domain}/`);
    const loc = r.headers.get("location") || "";
    out.redirectsToHttps = r.status >= 300 && r.status < 400 && loc.startsWith("https://");
  } catch { out.redirectsToHttps = null; }
  return out;
}

function tlsCheck(domain) {
  return new Promise((resolve) => {
    const sock = tls.connect({ host: domain, port: 443, servername: domain, timeout: 5000, rejectUnauthorized: false }, () => {
      const cert = sock.getPeerCertificate();
      const validTo = cert?.valid_to ? new Date(cert.valid_to) : null;
      resolve({
        ok: true, authorized: sock.authorized, authError: sock.authorizationError || null, protocol: sock.getProtocol(),
        issuer: cert?.issuer?.O || cert?.issuer?.CN || null, validTo: validTo?.toISOString() || null,
        daysLeft: validTo ? Math.floor((validTo - Date.now()) / 864e5) : null,
      });
      sock.end();
    });
    sock.on("error", () => resolve({ ok: false }));
    sock.on("timeout", () => { sock.destroy(); resolve({ ok: false, timeout: true }); });
  });
}

// ───────────────────────────── Public exposure indexes ─────────────────────────────
const RISKY_PORTS = { 21: "FTP", 22: "SSH", 23: "Telnet", 445: "SMB", 1433: "MSSQL", 1521: "Oracle DB", 2375: "Docker API", 3306: "MySQL", 3389: "Remote Desktop", 5432: "PostgreSQL", 5900: "VNC", 6379: "Redis", 8080: "HTTP alt/admin", 9200: "Elasticsearch", 11211: "Memcached", 27017: "MongoDB" };
const CDN_TAGS = ["cdn", "cloud"];

async function exposureChecks(domain) {
  const ips = (await a4(domain)).slice(0, 3);
  const hosts = await Promise.all(ips.map(async (ip) => {
    try {
      const r = await fetch(`https://internetdb.shodan.io/${ip}`, { signal: AbortSignal.timeout(4000) });
      if (r.status === 404) return { ip, ports: [], vulns: [], tags: [] };
      if (!r.ok) return { ip, error: true };
      const j = await r.json();
      return { ip, ports: j.ports || [], vulns: (j.vulns || []).slice(0, 20), tags: j.tags || [], cpes: (j.cpes || []).slice(0, 8) };
    } catch { return { ip, error: true }; }
  }));
  let subdomains = null;
  try {
    const r = await fetch(`https://crt.sh/?q=%25.${encodeURIComponent(domain)}&output=json`, { signal: AbortSignal.timeout(7000), headers: { "user-agent": "AnviExposureCheck/1.0" } });
    if (r.ok) {
      const rows = await r.json();
      const names = new Set();
      for (const row of rows.slice(0, 5000)) for (const n of String(row.name_value || "").split("\n")) if (n.endsWith(domain) && !n.startsWith("*")) names.add(n.toLowerCase());
      const list = [...names];
      subdomains = { count: list.length, risky: list.filter((n) => /(^|\.)(dev|staging|stage|test|uat|qa|admin|vpn|jenkins|git|gitlab|jira|db|backup|old|internal|beta|sandbox)\d*\./.test(n)).slice(0, 15) };
    }
  } catch { subdomains = null; }
  return { hosts, subdomains };
}

// ───────────────────────────── Deep checks (verified owners only) ─────────────────────────────
const SENSITIVE_PATHS = [
  ["/.env", /^[A-Z_]{2,}=/m, "Environment file with secrets"],
  ["/.git/HEAD", /^ref: refs\//, "Git repository metadata"],
  ["/.git/config", /\[core\]/, "Git repository config"],
  ["/wp-config.php.bak", /DB_PASSWORD/, "WordPress config backup"],
  ["/phpinfo.php", /PHP Version/i, "PHP info page"],
  ["/server-status", /Apache Server Status/i, "Apache server status"],
  ["/.DS_Store", /Bud1/, "macOS folder listing file"],
  ["/backup.sql", /CREATE TABLE|INSERT INTO/i, "Database dump"],
  ["/.aws/credentials", /aws_access_key_id/i, "AWS credentials"],
];

export async function deepChecks(domain) {
  const exposed = [];
  await pool(SENSITIVE_PATHS, 4, async ([path, sig, label]) => {
    try {
      const r = await fetch(`https://${domain}${path}`, { redirect: "manual", signal: AbortSignal.timeout(4000), headers: { "user-agent": "AnviWatch/1.0 (+https://anviinnovate.com/check)", range: "bytes=0-2047" } });
      if (r.status !== 200 && r.status !== 206) { try { await r.body?.cancel(); } catch {} return; }
      const text = (await r.text()).slice(0, 2048);
      if (sig.test(text)) exposed.push({ path, label });
    } catch {}
  });
  return { exposed };
}

// ───────────────────────────── Scoring ─────────────────────────────
/** Turn raw results into findings with severity, plain-English explanation and the fix. */
export function findingsFrom(r) {
  const F = [];
  const f = (id, area, severity, title, detail, fix, points) => F.push({ id, area, severity, title, detail, fix, points });
  const e = r.email;
  if (!e.mx.length) f("NO_MX", "email", "info", "This domain doesn't receive email", "No mail servers (MX) are published. If you don't send email from this domain, publish a strict SPF and DMARC so nobody else can.", "Publish `v=spf1 -all` and a DMARC record with p=reject.", 0);
  if (!e.dmarc) f("DMARC_MISSING", "email", "critical", "Anyone can send email pretending to be you", "There is no DMARC record, so receiving mail servers have no instruction to reject forged email from your domain — the starting point of most invoice and \"boss\" scams.", "Publish a DMARC record (start with p=none and reporting, move to p=reject within 30 days).", 22);
  else if (e.dmarc.policy === "none") f("DMARC_NONE", "email", "high", "DMARC is in monitor-only mode", "Your DMARC policy is p=none, so forged email is still delivered.", "Move DMARC to p=quarantine, then p=reject, once legitimate senders pass.", 14);
  else if (e.dmarc.policy === "quarantine" || e.dmarc.pct < 100) f("DMARC_PARTIAL", "email", "medium", "DMARC protects only partly", `Policy is ${e.dmarc.policy}${e.dmarc.pct < 100 ? ` at ${e.dmarc.pct}%` : ""}.`, "Move to p=reject at 100%.", 6);
  if (e.mx.length && !e.spf) f("SPF_MISSING", "email", "high", "No SPF record", "Receivers can't tell which servers may send your email.", "Publish an SPF record listing your mail provider, ending in -all or ~all.", 8);
  else if (e.spf?.multiple) f("SPF_MULTIPLE", "email", "high", "Multiple SPF records", "More than one SPF record makes SPF fail for every message.", "Merge into a single v=spf1 record.", 8);
  else if (e.spf?.all === "+" ) f("SPF_PASS_ALL", "email", "critical", "SPF allows the whole internet", "The SPF record ends in +all, which authorises every server to send as you.", "Change +all to -all or ~all.", 12);
  else if (e.spf?.lookups > 10) f("SPF_LOOKUPS", "email", "medium", "SPF exceeds the 10-lookup limit", "Receivers may treat your SPF as broken.", "Flatten or reduce includes.", 4);
  if (e.mx.length && !e.dkimSelectors.length) f("DKIM_NOT_FOUND", "email", "medium", "No DKIM signing key found on common selectors", "We couldn't find a DKIM key. If your provider uses a custom selector this may be a false alarm.", "Enable DKIM signing in your mail provider's admin console.", 5);
  if (e.mx.length && !e.mtaSts) f("MTA_STS_MISSING", "email", "low", "Email to you can be downgraded to plain text", "Without MTA-STS, attackers on the network path can strip encryption from mail sent to you.", "Publish an MTA-STS policy and TLS-RPT record.", 2);

  const l = r.lookalikes;
  if (l.mailCapable > 0) f("LOOKALIKE_MAIL", "lookalike", "high", `${l.mailCapable} lookalike domain${l.mailCapable > 1 ? "s" : ""} can send and receive email`, `Domains that look like yours are registered and set up for email: ${l.registered.filter((x) => x.mail).slice(0, 5).map((x) => x.domain).join(", ")}. This is how fake-invoice and vendor-change emails are sent.`, "Warn your finance team and customers; monitor these domains; request takedown if abusive.", Math.min(15, 6 + l.mailCapable * 2));
  else if (l.registered.length) f("LOOKALIKE_REG", "lookalike", "low", `${l.registered.length} lookalike domains are registered`, "None appear to be set up for email right now.", "Monitor them — attackers often add email later.", 2);

  const w = r.web, t = r.tls;
  if (w.https === false || !t.ok) f("NO_HTTPS", "web", "high", "Website not reachable over HTTPS", "Visitors can't connect securely.", "Install a TLS certificate (free via Let's Encrypt or your host/CDN).", 10);
  else {
    if (t.authorized === false) f("TLS_INVALID", "web", "high", "Website certificate is not trusted", `Browsers will warn visitors (${t.authError || "untrusted"}).`, "Renew or reissue the certificate from a trusted authority.", 10);
    if (typeof t.daysLeft === "number" && t.daysLeft < 14) f("TLS_EXPIRING", "web", t.daysLeft < 0 ? "high" : "medium", t.daysLeft < 0 ? "Certificate has expired" : `Certificate expires in ${t.daysLeft} days`, "An expired certificate takes your site offline for most visitors.", "Turn on automatic renewal.", 5);
    if (w.redirectsToHttps === false) f("HTTP_NO_REDIRECT", "web", "medium", "Plain HTTP is not redirected to HTTPS", "Visitors typing your address may use an unencrypted connection.", "Redirect all HTTP requests to HTTPS.", 3);
    if (!w.headers.hsts) f("NO_HSTS", "web", "low", "HSTS header missing", "Browsers aren't told to always use HTTPS for your site.", "Add Strict-Transport-Security.", 2);
    if (!w.headers.csp && !w.headers.xfo) f("NO_FRAME_PROTECTION", "web", "low", "Site can be embedded by other sites", "No CSP frame-ancestors or X-Frame-Options header, which enables clickjacking.", "Add X-Frame-Options: SAMEORIGIN or a CSP frame-ancestors rule.", 2);
    if (/\d+\.\d+/.test(w.poweredBy || "") || /\/\s*\d+(\.\d+)*/.test(w.server || "")) f("VERSION_LEAK", "web", "low", "Server software versions are visible", `Headers reveal: ${[w.server, w.poweredBy].filter(Boolean).join(", ")}. Attack bots use this to pick exploits.`, "Hide version numbers in server configuration.", 2);
  }

  const x = r.exposure;
  const risky = new Set(), vulns = new Set();
  for (const h of x.hosts || []) {
    if (h.error) continue;
    const cdn = (h.tags || []).some((t) => CDN_TAGS.includes(t));
    for (const p of h.ports || []) if (RISKY_PORTS[p] && !cdn) risky.add(`${RISKY_PORTS[p]} (${p})`);
    for (const v of h.vulns || []) vulns.add(v);
  }
  if (risky.size) f("RISKY_PORTS", "exposure", "high", "Sensitive services are visible on the internet", `Public scanners list: ${[...risky].join(", ")}. Automated attack bots find and try these within hours.`, "Close these ports or restrict them to your office IPs/VPN.", Math.min(15, 5 + risky.size * 3));
  if (vulns.size) f("KNOWN_CVES", "exposure", "critical", `${vulns.size} known vulnerabilit${vulns.size > 1 ? "ies" : "y"} reported for your server`, `Public scan data associates these CVEs with your IP: ${[...vulns].slice(0, 6).join(", ")}${vulns.size > 6 ? "…" : ""}. These are matched by software version, so confirm with your IT provider.`, "Patch or upgrade the affected software.", Math.min(18, 8 + vulns.size));
  if (x.subdomains?.risky?.length) f("RISKY_SUBDOMAINS", "exposure", "medium", "Test or admin subdomains are publicly listed", `Certificate logs show: ${x.subdomains.risky.slice(0, 6).join(", ")}.`, "Remove unused ones; put the rest behind login or VPN.", 4);

  if (r.deep?.exposed?.length) f("EXPOSED_FILES", "exposure", "critical", "Sensitive files are downloadable from your website", r.deep.exposed.map((d) => `${d.path} — ${d.label}`).join("; "), "Remove these files immediately and rotate any secrets they contained.", 25);
  return F;
}

export function grade(findings) {
  const penalty = findings.reduce((s, x) => s + (x.points || 0), 0);
  const score = Math.max(0, 100 - penalty);
  const letter = score >= 90 ? "A" : score >= 80 ? "B" : score >= 65 ? "C" : score >= 50 ? "D" : score >= 35 ? "E" : "F";
  return { score, letter };
}

/** Run the full passive scan (and deep checks when `deep` is true). */
export async function scan(domain, { deep = false } = {}) {
  const started = Date.now();
  const [email, lookalikes, web, tlsRes, exposure, nameservers] = await Promise.all([
    emailChecks(domain),
    withTimeout(lookalikeChecks(domain), 14000, { checked: 0, registered: [], mailCapable: 0, timedOut: true }),
    withTimeout(webChecks(domain), 12000, { https: null, headers: {}, timedOut: true }),
    tlsCheck(domain),
    withTimeout(exposureChecks(domain), 12000, { hosts: [], subdomains: null, timedOut: true }),
    ns(domain),
  ]);
  const raw = { email, lookalikes, web, tls: tlsRes, exposure, nameservers: nameservers.slice(0, 4) };
  if (deep) raw.deep = await withTimeout(deepChecks(domain), 10000, { exposed: [], timedOut: true });
  const findings = findingsFrom(raw);
  return { domain, scannedAt: new Date().toISOString(), durationMs: Date.now() - started, deep, ...grade(findings), findings, raw };
}
