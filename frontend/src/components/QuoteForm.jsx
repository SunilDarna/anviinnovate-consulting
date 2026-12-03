// "Get a quote": the visitor describes their business and gets an indicative estimate.
// Prices are computed server-side (trust API POST /quote) — none are shipped in this bundle.
import { useEffect, useState } from "react";
import { trust } from "../lib/trust.js";

const OPT = {
  employees: [["1-10", "1–10"], ["11-50", "11–50"], ["51-200", "51–200"], ["201-1000", "201–1,000"], ["1000+", "1,000+"]],
  vendors: [["0-100", "Up to 100"], ["101-500", "101–500"], ["501-3000", "501–3,000"], ["3000+", "3,000+"]],
  paymentsPerMonth: [["0-50", "Up to 50"], ["51-300", "51–300"], ["301-1500", "301–1,500"], ["1500+", "1,500+"]],
  domains: [["1", "1"], ["2-5", "2–5"], ["6+", "6 or more"]],
  aiSystems: [["1", "1"], ["2-3", "2–3"], ["4-10", "4–10"], ["10+", "More than 10"], ["0", "None yet / planning"]],
  aiSpend: [["unknown", "Not sure"], ["<50k", "Under ₹50,000"], ["50k-5L", "₹50,000 – 5 lakh"], ["5L-25L", "₹5 – 25 lakh"], ["25L+", "Over ₹25 lakh"]],
};
const SHIELD_NEEDS = [
  ["pay_verify", "Pay Verify", "Stop boss scams and fake vendor bank-detail changes"],
  ["watch", "Watch", "Daily monitoring of email spoofing, lookalike domains and exposure"],
  ["fix_dmarc", "DMARC set-up", "Stop others sending email as your domain"],
  ["fix_cloudflare", "Website shield", "WAF, bot protection and security headers for your site"],
  ["fix_workspace", "Microsoft 365 / Google Workspace hardening", "MFA, forwarding-rule alerts, impersonation protection"],
];
const AI_TYPES = [["chatbot", "Chatbot / assistant"], ["rag", "Search over our documents (RAG)"], ["agents", "AI agents that take actions"], ["mcp", "MCP tools / integrations"], ["ml_models", "Other ML models"]];
const AI_NEEDS = [
  ["security_scan", "CERT-In AI audit readiness scan", "Prompt injection, data leakage, agent/MCP misuse"],
  ["evidence_pack", "AI-BOM & pre-audit evidence", "CERT-In, DPDP, ISO 42001"],
  ["value_audit", "AI Value Audit", "Which AI projects to scale, fix or stop"],
  ["evals", "Accuracy & evaluation", "Catch wrong or made-up answers before release"],
  ["cost_audit", "AI cost audit", "Lower your LLM bill, measured"],
  ["data_readiness", "Data & RAG readiness", "Is your data safe and ready for AI?"],
  ["retainer", "Ongoing managed assurance", "Monthly testing, cost review and evidence upkeep"],
];
const INDUSTRIES = ["Manufacturing", "Trading / distribution", "Financial services / NBFC", "Fintech", "SaaS / technology", "Healthcare / pharma", "Professional services / CA firm", "Retail / e-commerce", "Logistics", "Education", "Real estate / construction", "Other"];

const money = (n) => "₹" + Number(n).toLocaleString("en-IN");
const range = (r) => (!r ? "" : r[0] === r[1] ? money(r[0]) : `${money(r[0])} – ${money(r[1])}`);

function Select({ label, k, f, set, opts }) {
  return <label>{label}<select value={f[k]} onChange={(e) => set(k, e.target.value)}>{opts.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>;
}
function Checks({ k, f, toggle, items }) {
  return (
    <div className="q-checks">
      {items.map(([v, t, d]) => (
        <label key={v} className={`q-check ${f[k].includes(v) ? "on" : ""}`}>
          <input type="checkbox" checked={f[k].includes(v)} onChange={() => toggle(k, v)} />
          <span><b>{t}</b>{d && <small>{d}</small>}</span>
        </label>
      ))}
    </div>
  );
}

export default function QuoteForm() {
  const [f, setF] = useState({
    interest: "shield", employees: "11-50", vendors: "0-100", paymentsPerMonth: "0-50", domains: "1",
    shieldNeeds: ["pay_verify"], aiSystems: "1", aiTypes: ["chatbot"], aiNeeds: ["security_scan"], aiSpend: "unknown",
    name: "", company: "", email: "", phone: "", website: "", industry: "", city: "", notes: "", consent: false,
  });
  const [st, setSt] = useState({ busy: false, err: null, res: null });
  useEffect(() => {
    const p = new URLSearchParams(location.search);
    const up = {};
    if (["shield", "ai", "both"].includes(p.get("for"))) up.interest = p.get("for");
    const need = p.get("need");
    if (need && SHIELD_NEEDS.some(([v]) => v === need)) { up.shieldNeeds = [need]; up.interest = up.interest || "shield"; }
    if (need && AI_NEEDS.some(([v]) => v === need)) { up.aiNeeds = [need]; up.interest = up.interest || "ai"; }
    if (p.get("domain")) up.website = p.get("domain");
    if (Object.keys(up).length) setF((x) => ({ ...x, ...up }));
  }, []);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const toggle = (k, v) => setF((x) => ({ ...x, [k]: x[k].includes(v) ? x[k].filter((y) => y !== v) : [...x[k], v] }));
  const shield = f.interest !== "ai", ai = f.interest !== "shield";

  async function submit(e) {
    e.preventDefault();
    setSt({ busy: true, err: null, res: null });
    try {
      const res = await trust("/quote", { method: "POST", body: f });
      setSt({ busy: false, err: null, res });
      setTimeout(() => document.getElementById("q-result")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    } catch (err) { setSt({ busy: false, err: err.message, res: null }); }
  }

  if (st.res) {
    const r = st.res;
    return (
      <div className="q-result" id="q-result">
        <span className="q-k">Your indicative estimate · {r.quoteId}</span>
        <h2>Here's what {f.company || "your business"} would likely need</h2>
        <div className="q-lines">
          {r.lines.map((l, i) => (
            <div className="q-line" key={i}>
              <div><b>{l.item}</b>{l.detail && <small>{l.detail}</small>}</div>
              <div className="q-amt">
                {l.monthly && <span>{range(l.monthly)}<em>/month</em></span>}
                {l.oneTime && <span>{range(l.oneTime)}<em> one-time</em></span>}
              </div>
            </div>
          ))}
        </div>
        <div className="q-totals">
          {r.monthly[1] > 0 && <div><span>Monthly</span><strong>{range(r.monthly)}</strong></div>}
          {r.oneTime[1] > 0 && <div><span>One-time</span><strong>{range(r.oneTime)}</strong></div>}
        </div>
        {r.custom && <p className="q-note">Your size is above our standard plans, so this is a starting range — we'll tailor it on a call.</p>}
        <ul className="q-notes">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        <p>We've emailed this to <b>{f.email}</b> and will reply within one business day with a formal quote.</p>
        <div className="q-cta">
          {shield && <a className="btn btn-primary" href="/app/">Start 14-day free trial</a>}
          <a className="btn btn-ghost" href="/contact?topic=pricing#form">Book a call</a>
          <button className="btn btn-ghost" onClick={() => setSt({ busy: false, err: null, res: null })}>Change my answers</button>
        </div>
      </div>
    );
  }

  return (
    <form className="quote" onSubmit={submit}>
      <fieldset>
        <legend><span>1</span> What do you need help with?</legend>
        <div className="q-int">
          {[["shield", "Protect our payments & email", "Business Shield"], ["ai", "Make our AI safe & audit-ready", "AI Assurance"], ["both", "Both", "Business Shield + AI Assurance"]].map(([v, t, d]) => (
            <label key={v} className={`q-card ${f.interest === v ? "on" : ""}`}>
              <input type="radio" name="interest" checked={f.interest === v} onChange={() => set("interest", v)} />
              <b>{t}</b><small>{d}</small>
            </label>
          ))}
        </div>
      </fieldset>

      {shield && (
        <fieldset>
          <legend><span>2</span> About your business</legend>
          <div className="q-grid">
            <Select label="Employees" k="employees" f={f} set={set} opts={OPT.employees} />
            <Select label="Vendors you pay" k="vendors" f={f} set={set} opts={OPT.vendors} />
            <Select label="Vendor payments per month" k="paymentsPerMonth" f={f} set={set} opts={OPT.paymentsPerMonth} />
            <Select label="Email / website domains" k="domains" f={f} set={set} opts={OPT.domains} />
          </div>
          <p className="q-sub">What would you like? <small>(choose any)</small></p>
          <Checks k="shieldNeeds" f={f} toggle={toggle} items={SHIELD_NEEDS} />
        </fieldset>
      )}

      {ai && (
        <fieldset>
          <legend><span>{shield ? 3 : 2}</span> About your AI</legend>
          <div className="q-grid">
            <Select label="AI systems in use" k="aiSystems" f={f} set={set} opts={OPT.aiSystems} />
            <Select label="Monthly AI / LLM spend" k="aiSpend" f={f} set={set} opts={OPT.aiSpend} />
          </div>
          <p className="q-sub">What kind of AI? <small>(choose any)</small></p>
          <Checks k="aiTypes" f={f} toggle={toggle} items={AI_TYPES} />
          <p className="q-sub">What would you like? <small>(choose any)</small></p>
          <Checks k="aiNeeds" f={f} toggle={toggle} items={AI_NEEDS} />
        </fieldset>
      )}

      <fieldset>
        <legend><span>{shield && ai ? 4 : 3}</span> Where should we send it?</legend>
        <div className="q-grid">
          <label>Your name<input required value={f.name} onChange={(e) => set("name", e.target.value)} autoComplete="name" /></label>
          <label>Company<input required value={f.company} onChange={(e) => set("company", e.target.value)} autoComplete="organization" /></label>
          <label>Work email<input required type="email" value={f.email} onChange={(e) => set("email", e.target.value)} autoComplete="email" /></label>
          <label>Phone / WhatsApp <small>(optional)</small><input type="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} autoComplete="tel" /></label>
          <label>Website <small>(optional)</small><input value={f.website} onChange={(e) => set("website", e.target.value)} placeholder="yourcompany.com" inputMode="url" /></label>
          <label>Industry<select value={f.industry} onChange={(e) => set("industry", e.target.value)}><option value="">Select…</option>{INDUSTRIES.map((i) => <option key={i}>{i}</option>)}</select></label>
          <label>City <small>(optional)</small><input value={f.city} onChange={(e) => set("city", e.target.value)} autoComplete="address-level2" /></label>
        </div>
        <label className="q-full">Anything else we should know? <small>(optional)</small><textarea rows="3" value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder="e.g. we pay vendors through HDFC bulk upload; we were targeted by a fake invoice last month" /></label>
        <label className="q-consent"><input type="checkbox" required checked={f.consent} onChange={(e) => set("consent", e.target.checked)} /> Anvi Innovate may contact me about this quote. See our <a href="/privacy">privacy policy</a>.</label>
      </fieldset>

      {st.err && <div className="ta-err">{st.err}</div>}
      <button className="btn btn-primary q-submit" disabled={st.busy}>{st.busy ? "Working out your estimate…" : "Get my estimate"}</button>
      <p className="q-small">Instant indicative estimate · formal quote within one business day · no obligation</p>
    </form>
  );
}
