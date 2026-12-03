// Free Exposure Check: enter a domain, get a graded A–F report in ~15 seconds.
import { useEffect, useRef, useState } from "react";
import { trust } from "../lib/trust.js";

const STEPS = ["Reading email security records…", "Checking for lookalike domains…", "Inspecting your website and certificate…", "Checking public exposure indexes…", "Scoring…"];
const SEV = { critical: { label: "Critical", color: "#B91C1C", bg: "#FEF2F2" }, high: { label: "High", color: "#C2410C", bg: "#FFF7ED" }, medium: { label: "Medium", color: "#A16207", bg: "#FEFCE8" }, low: { label: "Low", color: "#0F766E", bg: "#F0FDFA" }, info: { label: "Info", color: "#475569", bg: "#F1F5F9" } };
const GRADE_COLOR = { A: "#15803D", B: "#4D7C0F", C: "#A16207", D: "#C2410C", E: "#B91C1C", F: "#991B1B" };

export default function ExposureCheck() {
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const timer = useRef();

  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const r = q.get("r"), d = q.get("d");
    if (d) setDomain(d);
    if (r) {
      setBusy(true);
      trust(`/exposure/report/${encodeURIComponent(r)}`).then((x) => { setReport(x); setDomain(x.domain); }).catch((e) => setError(e.message)).finally(() => setBusy(false));
    }
  }, []);

  async function run(e) {
    e?.preventDefault();
    setError(""); setReport(null); setBusy(true); setStep(0);
    clearInterval(timer.current);
    timer.current = setInterval(() => setStep((s) => Math.min(s + 1, STEPS.length - 1)), 2800);
    try {
      const r = await trust("/exposure/scan", { method: "POST", body: { domain } });
      setReport(r);
      history.replaceState(null, "", `/check/?r=${r.id}`);
      setTimeout(() => document.getElementById("xc-report")?.scrollIntoView({ behavior: "smooth" }), 50);
    } catch (e) {
      setError(e.message);
    } finally {
      clearInterval(timer.current);
      setBusy(false);
    }
  }

  return (
    <div className="xc">
      <form className="xc-form" onSubmit={run}>
        <label htmlFor="xc-domain" className="sr-only">Your domain</label>
        <input id="xc-domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="yourcompany.com" autoComplete="url" inputMode="url" required disabled={busy} />
        <button className="btn btn-glow" type="submit" disabled={busy || !domain.trim()}>{busy ? "Checking…" : "Check my exposure"}</button>
      </form>
      <p className="xc-note">Passive checks only — we read public DNS, your homepage, your certificate and public scan indexes. Nothing is attacked or logged in to.</p>
      {busy && <div className="xc-progress" role="status"><span className="xc-spin" aria-hidden="true" />{STEPS[step]}</div>}
      {error && <div className="xc-error" role="alert">{error}</div>}
      {report && <Report r={report} />}
    </div>
  );
}

function Report({ r }) {
  const counts = r.findings.reduce((m, f) => ((m[f.severity] = (m[f.severity] || 0) + 1), m), {});
  const order = ["critical", "high", "medium", "low", "info"];
  const sorted = [...r.findings].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
  const s = r.summary;
  return (
    <section id="xc-report" className="xc-report" aria-live="polite">
      <div className="xc-head">
        <div className="xc-grade" style={{ background: GRADE_COLOR[r.letter] }} aria-label={`Grade ${r.letter}`}>{r.letter}</div>
        <div>
          <h2>{r.domain}</h2>
          <p>Score <strong>{r.score}/100</strong> · checked {new Date(r.scannedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}{r.cached ? " (cached — re-checks every 6 hours)" : ""}</p>
          <div className="xc-counts">{order.filter((k) => counts[k]).map((k) => <span key={k} style={{ color: SEV[k].color, background: SEV[k].bg }}>{counts[k]} {SEV[k].label}</span>)}{!r.findings.length && <span style={{ color: "#15803D", background: "#F0FDF4" }}>No issues found</span>}</div>
        </div>
      </div>

      <div className="xc-summary">
        <Tile k="Email provider" v={s.emailProvider || "None found"} />
        <Tile k="DMARC (anti-spoofing)" v={s.dmarc === "reject" ? "Enforced" : s.dmarc === "quarantine" ? "Partial" : s.dmarc === "none" ? "Monitor only" : "Missing"} bad={s.dmarc === "missing" || s.dmarc === "none"} />
        <Tile k="Lookalike domains" v={`${s.lookalikesRegistered} registered${s.lookalikesMail ? `, ${s.lookalikesMail} with email` : ""}`} bad={s.lookalikesMail > 0} />
        <Tile k="HTTPS certificate" v={s.https === false ? "Not working" : s.tlsDaysLeft != null ? `${s.tlsDaysLeft} days left` : "—"} bad={s.https === false || (s.tlsDaysLeft != null && s.tlsDaysLeft < 14)} />
      </div>

      <h3>What we found</h3>
      {sorted.length ? (
        <ol className="xc-findings">
          {sorted.map((f) => (
            <li key={f.id} style={{ borderLeftColor: SEV[f.severity].color }}>
              <div className="xc-f-top"><span className="xc-sev" style={{ color: SEV[f.severity].color, background: SEV[f.severity].bg }}>{SEV[f.severity].label}</span><strong>{f.title}</strong></div>
              <p>{f.detail}</p>
              <p className="xc-fix"><b>Fix:</b> {f.fix}</p>
            </li>
          ))}
        </ol>
      ) : <p>Nothing to fix on the passive checks. Turn on daily monitoring to catch changes and new lookalike domains.</p>}

      {r.lookalikes?.length > 0 && (
        <details className="xc-look"><summary>Lookalike domains we found ({r.lookalikes.length})</summary>
          <ul>{r.lookalikes.map((l) => <li key={l.domain}><code>{l.domain}</code>{l.mail ? <span className="xc-sev" style={{ color: "#B91C1C", background: "#FEF2F2", marginLeft: 8 }}>can send email</span> : null}</li>)}</ul>
        </details>
      )}

      <div className="xc-next">
        <div className="xc-card">
          <h3>Watch it every day</h3>
          <p>Daily re-checks, new lookalike domains, certificate expiry and exposed files — with WhatsApp and email alerts. Free for 14 days.</p>
          <a className="btn btn-primary" href={`/app/?watch=${encodeURIComponent(r.domain)}`}>Start free monitoring</a>
        </div>
        <div className="xc-card">
          <h3>Have us fix it</h3>
          <p>Fixed-price fix packs: DMARC to reject in 30 days, website shield setup, or Microsoft 365 / Google Workspace hardening.</p>
          <a className="btn btn-ghost" href={`/quote?for=shield&need=fix_dmarc&domain=${encodeURIComponent(r.domain)}`}>Get these fixed — quote</a>
        </div>
      </div>
      <SendReport id={r.id} />
      <p className="xc-share">Share this report: <a href={`/check/?r=${r.id}`}>{typeof location !== "undefined" ? location.origin : ""}/check/?r={r.id}</a> (valid 30 days)</p>
    </section>
  );
}

const Tile = ({ k, v, bad }) => <div className={`xc-tile ${bad ? "bad" : ""}`}><span>{k}</span><strong>{v}</strong></div>;

function SendReport({ id }) {
  const [f, setF] = useState({ email: "", name: "", company: "", whatsapp: "", consent: false, website: "" });
  const [state, setState] = useState({ busy: false, done: false, error: "" });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  async function submit(e) {
    e.preventDefault();
    setState({ busy: true, done: false, error: "" });
    try {
      await trust(`/exposure/report/${id}/send`, { method: "POST", body: f });
      setState({ busy: false, done: true, error: "" });
    } catch (err) { setState({ busy: false, done: false, error: err.message }); }
  }
  if (state.done) return <div className="xc-sent">Sent. Check your inbox (and spam folder) for the report.</div>;
  return (
    <form className="xc-send" onSubmit={submit}>
      <h3>Email me this report</h3>
      <div className="xc-row">
        <input type="email" required placeholder="Work email" value={f.email} onChange={set("email")} autoComplete="email" aria-label="Work email" />
        <input placeholder="Name (optional)" value={f.name} onChange={set("name")} autoComplete="name" aria-label="Name" />
        <input placeholder="Company (optional)" value={f.company} onChange={set("company")} autoComplete="organization" aria-label="Company" />
      </div>
      <input className="hp" tabIndex={-1} autoComplete="off" value={f.website} onChange={set("website")} aria-hidden="true" />
      <label className="xc-consent"><input type="checkbox" checked={f.consent} onChange={set("consent")} required /> Email me this report. I agree to the <a href="/privacy">privacy policy</a>.</label>
      {state.error && <div className="xc-error">{state.error}</div>}
      <button className="btn btn-primary" disabled={state.busy}>{state.busy ? "Sending…" : "Send report"}</button>
    </form>
  );
}
