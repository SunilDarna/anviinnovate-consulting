// Anvi Trust customer app (Watch + Pay Verify). Single React island with hash routing.
import { useCallback, useEffect, useMemo, useState } from "react";
import { trust, ApiError, inr, when, readFileText, loadRazorpay } from "../../lib/trust.js";
import { startRegistration } from "@simplewebauthn/browser";

const TABS = [
  ["overview", "Overview"], ["approvals", "Approvals"], ["vendors", "Vendors"], ["payments", "Payment runs"],
  ["requests", "Urgent requests"], ["statements", "Statements"], ["watch", "Domain watch"], ["audit", "Audit log"],
  ["team", "Team"], ["settings", "Settings"], ["billing", "Billing"],
];
const STATUS = {
  verified: ["Verified", "ok"], baseline: ["Baseline (not verified)", "warn"], new: ["New — needs approval", "warn"],
  changed: ["Bank details changed — HOLD", "bad"], blocked: ["Blocked", "bad"],
  pending: ["Pending", "warn"], approved: ["Approved", "ok"], rejected: ["Rejected", "bad"],
  clear: ["Clear", "ok"], pending_approval: ["Needs approval", "warn"], cleared: ["Cleared", "ok"],
};
const Chip = ({ s }) => { const [t, k] = STATUS[s] || [s, "muted"]; return <span className={`ta-chip ${k}`}>{t}</span>; };
const SEVC = { critical: "bad", high: "bad", medium: "warn", low: "muted", info: "muted" };

function useHash() {
  const [h, setH] = useState(() => (typeof location !== "undefined" ? location.hash.slice(1) : "") || "overview");
  useEffect(() => { const f = () => setH(location.hash.slice(1) || "overview"); addEventListener("hashchange", f); return () => removeEventListener("hashchange", f); }, []);
  return h;
}

function useLoad(fn, deps) {
  const [state, setState] = useState({ loading: true, data: null, error: null });
  const reload = useCallback(() => {
    setState((s) => ({ ...s, loading: true }));
    return fn().then((data) => setState({ loading: false, data, error: null })).catch((error) => setState({ loading: false, data: null, error }));
  }, deps); // eslint-disable-line
  useEffect(() => { reload(); }, [reload]);
  return { ...state, reload };
}

const Err = ({ e }) => e ? <div className="ta-err" role="alert">{e.message || String(e)}</div> : null;
const Loading = () => <div className="ta-loading" role="status">Loading…</div>;

export default function TrustApp() {
  const tab = useHash();
  const me = useLoad(() => trust("/me"), []);
  const [orgId, setOrgId] = useState(null);

  useEffect(() => {
    if (!me.data) return;
    let pick = null;
    try { pick = localStorage.getItem("anvi.org"); } catch {}
    const ids = me.data.orgs.map((o) => o.orgId);
    setOrgId(ids.includes(pick) ? pick : ids[0] || null);
  }, [me.data]);
  const choose = (id) => { setOrgId(id); try { localStorage.setItem("anvi.org", id); } catch {} };

  if (me.loading && !me.data) return <Loading />;
  if (me.error?.status === 401) return <SignIn />;
  if (me.error) return <Err e={me.error} />;
  if (!me.data.orgs.length) return <Onboarding onDone={me.reload} />;
  const org = me.data.orgs.find((o) => o.orgId === orgId) || me.data.orgs[0];
  const isCa = me.data.orgs.some((o) => o.role === "ca");

  return (
    <div className="ta">
      <aside className="ta-side">
        <label className="ta-orgpick">
          <span>Organisation</span>
          <select value={org.orgId} onChange={(e) => choose(e.target.value)}>
            {me.data.orgs.map((o) => <option key={o.orgId} value={o.orgId}>{o.name} ({o.role})</option>)}
          </select>
        </label>
        <nav aria-label="App">
          {TABS.map(([k, l]) => <a key={k} href={`#${k}`} className={tab === k ? "on" : ""}>{l}</a>)}
          {isCa && <a href="#clients" className={tab === "clients" ? "on" : ""}>Client workspaces</a>}
          <a href="#new-org" className={tab === "new-org" ? "on" : ""}>+ New organisation</a>
        </nav>
        {!me.data.passkeys.length && <a className="ta-nudge" href="#settings">Register a passkey so you can approve payments from your phone →</a>}
      </aside>
      <section className="ta-main" key={org.orgId}>
        <Page tab={tab} orgId={org.orgId} role={org.role} me={me.data} reloadMe={me.reload} />
      </section>
    </div>
  );
}

function Page({ tab, orgId, role, me, reloadMe }) {
  const p = { orgId, role, me, reloadMe };
  switch (tab) {
    case "approvals": return <Approvals {...p} />;
    case "vendors": return <Vendors {...p} />;
    case "payments": return <Runs {...p} />;
    case "requests": return <Requests {...p} />;
    case "statements": return <Statements {...p} />;
    case "watch": return <Watch {...p} />;
    case "audit": return <Audit {...p} />;
    case "team": return <Team {...p} />;
    case "settings": return <Settings {...p} />;
    case "billing": return <Billing {...p} />;
    case "clients": return <Clients {...p} />;
    case "new-org": return <Onboarding onDone={reloadMe} embedded />;
    default: return <Overview {...p} />;
  }
}

function SignIn() {
  return (
    <div className="ta-center">
      <h2>Sign in to continue</h2>
      <p>Use your Google account. If you were invited, sign in with the email the invitation was sent to.</p>
      <a className="btn btn-primary" href={`/login/?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`}>Sign in with Google</a>
    </div>
  );
}

function Onboarding({ onDone, embedded }) {
  const [f, setF] = useState({ name: "", gstin: "", kind: "business", ownerEmail: "" });
  const [st, setSt] = useState({ busy: false, err: null });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  async function submit(e) {
    e.preventDefault();
    setSt({ busy: true, err: null });
    try {
      const r = await trust("/orgs", { method: "POST", body: { name: f.name, gstin: f.gstin || undefined, kind: f.kind, ownerEmail: f.kind === "client" ? f.ownerEmail : undefined } });
      try { localStorage.setItem("anvi.org", r.org.orgId); } catch {}
      const w = new URLSearchParams(location.search).get("watch");
      location.hash = w ? "watch" : "overview";
      await onDone();
    } catch (err) { setSt({ busy: false, err }); }
  }
  return (
    <div className={embedded ? "" : "ta-center"}>
      <h2>{embedded ? "New organisation" : "Set up your business"}</h2>
      <p className="muted">14-day free trial of everything: domain watch, payment verification and WhatsApp alerts. No card needed.</p>
      <form onSubmit={submit} className="ta-form" style={{ maxWidth: 520 }}>
        <label>Who is this for?
          <select value={f.kind} onChange={set("kind")}>
            <option value="business">My own business</option>
            <option value="client">A client of my CA / IT firm</option>
          </select>
        </label>
        <label>Business name<input required minLength={2} value={f.name} onChange={set("name")} /></label>
        <label>GSTIN (optional)<input value={f.gstin} onChange={set("gstin")} maxLength={15} /></label>
        {f.kind === "client" && <label>Client owner's email (they'll approve payments)<input type="email" required value={f.ownerEmail} onChange={set("ownerEmail")} /></label>}
        <Err e={st.err} />
        <button className="btn btn-primary" disabled={st.busy}>{st.busy ? "Creating…" : "Create workspace"}</button>
      </form>
    </div>
  );
}

// ───────────────────────────── Overview ─────────────────────────────
function Overview({ orgId, me }) {
  const ov = useLoad(() => trust(`/orgs/${orgId}/overview`), [orgId]);
  if (ov.loading && !ov.data) return <Loading />;
  if (ov.error) return <Err e={ov.error} />;
  const d = ov.data;
  return (
    <div>
      <h1>Overview</h1>
      <p className="muted">Plan: <b>{d.entitlements.plan}</b>{d.entitlements.plan === "trial" ? " — full access during your trial" : ""}. <a href="#billing">Manage plan</a></p>
      {d.approvals.pending > 0 && <a className="ta-alert" href="#approvals"><b>{d.approvals.pending} item{d.approvals.pending > 1 ? "s" : ""} waiting for approval.</b> Don't release payments to these payees until they're approved.</a>}
      <div className="ta-stats">
        <Stat k="Vendors verified" v={`${d.vendors.verified}/${d.vendors.total}`} href="#vendors" />
        <Stat k="Bank changes on hold" v={d.vendors.changed} bad={d.vendors.changed > 0} href="#vendors" />
        <Stat k="Approvals this month" v={d.approvals.thisMonth} href="#approvals" />
        <Stat k="Blocked this month" v={d.approvals.rejectedThisMonth} href="#audit" />
      </div>
      <div className="ta-grid2">
        <div className="ta-card">
          <h3>Domains</h3>
          {d.domains.length ? <ul className="ta-list">{d.domains.map((x) => <li key={x.domain}><b>{x.domain}</b> — grade {x.grade || "—"} {x.verified ? "" : <span className="ta-chip warn">not verified</span>}</li>)}</ul> : <p className="muted">No domains yet. <a href="#watch">Add your domain</a>.</p>}
        </div>
        <div className="ta-card">
          <h3>Recent alerts</h3>
          {d.notifications.length ? <ul className="ta-list">{d.notifications.map((n) => <li key={n.id}><span className={`ta-chip ${SEVC[n.severity] || "muted"}`}>{n.severity}</span> {n.title} <span className="muted">· {when(n.at)}</span></li>)}</ul> : <p className="muted">No alerts yet.</p>}
        </div>
      </div>
      <div className="ta-card">
        <h3>Getting started</h3>
        <ol className="ta-steps">
          <li className={me.passkeys.length ? "done" : ""}><a href="#settings">Register a passkey</a> on the phone of everyone who approves payments.</li>
          <li className={d.vendors.total ? "done" : ""}><a href="#vendors">Import your vendor list</a> from Tally or a spreadsheet — this becomes your verified baseline.</li>
          <li className={d.domains.length ? "done" : ""}><a href="#watch">Add your domain</a> for daily exposure monitoring.</li>
          <li><a href="#settings">Add your WhatsApp number</a> for instant alerts.</li>
          <li>Before each payment run, <a href="#payments">screen the bank upload file</a>.</li>
        </ol>
      </div>
    </div>
  );
}
const Stat = ({ k, v, bad, href }) => <a className={`ta-stat ${bad ? "bad" : ""}`} href={href}><span>{k}</span><strong>{v}</strong></a>;

// ───────────────────────────── Approvals ─────────────────────────────
function Approvals({ orgId }) {
  const [status, setStatus] = useState("pending");
  const list = useLoad(() => trust(`/orgs/${orgId}/approvals${status ? `?status=${status}` : ""}`), [orgId, status]);
  return (
    <div>
      <h1>Approvals</h1>
      <p className="muted">Approving needs a passkey (fingerprint or face) from an owner or admin. Rejecting blocks the payee immediately.</p>
      <div className="ta-tabs">{[["pending", "Pending"], ["approved", "Approved"], ["rejected", "Rejected"], ["", "All"]].map(([k, l]) => <button key={k} className={status === k ? "on" : ""} onClick={() => setStatus(k)}>{l}</button>)}</div>
      {list.loading && !list.data ? <Loading /> : <Err e={list.error} />}
      {list.data && (list.data.items.length ? (
        <div className="ta-table"><table><thead><tr><th>Raised</th><th>What</th><th>Status</th><th></th></tr></thead><tbody>
          {list.data.items.map((a) => <tr key={a.id}><td>{when(a.createdAt)}<br /><span className="muted">{a.createdByEmail || "system"}</span></td><td><b>{a.title}</b><div className="muted pre">{a.summary}</div></td><td><Chip s={a.status} />{a.decidedByEmail && <div className="muted">by {a.decidedByEmail}</div>}</td><td><a className="btn btn-sm btn-primary" href={`/app/approve/?org=${orgId}&id=${a.id}`}>{a.status === "pending" ? "Review" : "View"}</a></td></tr>)}
        </tbody></table></div>
      ) : <p className="muted">Nothing here.</p>)}
    </div>
  );
}

// ───────────────────────────── Vendors ─────────────────────────────
function Vendors({ orgId }) {
  const list = useLoad(() => trust(`/orgs/${orgId}/vendors`), [orgId]);
  const [filter, setFilter] = useState("");
  const [sel, setSel] = useState(null);
  const [adding, setAdding] = useState(false);
  const items = useMemo(() => (list.data?.items || []).filter((v) => !filter || v.status === filter), [list.data, filter]);
  return (
    <div>
      <h1>Vendors</h1>
      <p className="muted">Your verified payee list. Bank-detail changes and new payees are held until an owner approves them with a passkey.</p>
      <Importer orgId={orgId} onDone={list.reload} />
      <div className="ta-toolbar">
        <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter">
          <option value="">All ({list.data?.items.length || 0})</option>
          {Object.entries(list.data?.counts || {}).map(([k, n]) => <option key={k} value={k}>{(STATUS[k] || [k])[0]} ({n})</option>)}
        </select>
        <button className="btn btn-sm btn-ghost" onClick={() => setAdding(!adding)}>{adding ? "Close" : "+ Add vendor"}</button>
      </div>
      {adding && <AddVendor orgId={orgId} onDone={() => { setAdding(false); list.reload(); }} />}
      {list.loading && !list.data ? <Loading /> : <Err e={list.error} />}
      {list.data && (items.length ? (
        <div className="ta-table"><table><thead><tr><th>Vendor</th><th>Bank</th><th>Tax IDs</th><th>Status</th><th>Checks</th></tr></thead><tbody>
          {items.map((v) => <tr key={v.id} className="click" onClick={() => setSel(v.id)}>
            <td><b>{v.name}</b>{v.email && <div className="muted">{v.email}</div>}</td>
            <td>{v.accountMasked || "—"}{v.ifsc && <div className="muted">{v.ifsc}{v.ifscInfo?.bank ? ` · ${v.ifscInfo.bank}` : ""}</div>}{v.upi && <div className="muted">{v.upi}</div>}</td>
            <td>{v.gstin || v.pan || "—"}</td>
            <td><Chip s={v.status} /></td>
            <td>{(v.checks || []).filter((c) => ["high", "critical"].includes(c.severity)).length ? <span className="ta-chip bad">{(v.checks || []).filter((c) => ["high", "critical"].includes(c.severity)).length} issue(s)</span> : <span className="ta-chip ok">OK</span>}</td>
          </tr>)}
        </tbody></table></div>
      ) : <p className="muted">No vendors yet. Import your vendor list above.</p>)}
      {sel && <VendorDrawer orgId={orgId} id={sel} onClose={() => { setSel(null); list.reload(); }} />}
    </div>
  );
}

function Importer({ orgId, onDone }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [st, setSt] = useState({ busy: false, err: null, done: null });
  async function load(dryRun) {
    setSt({ busy: true, err: null, done: null });
    try {
      const content = await readFileText(file);
      const format = /\.xml$/i.test(file.name) ? "tally" : "csv";
      const r = await trust(`/orgs/${orgId}/vendors/import`, { method: "POST", body: { content, format, dryRun } });
      if (dryRun) { setPreview(r); setSt({ busy: false, err: null, done: null }); }
      else { setPreview(null); setFile(null); setSt({ busy: false, err: null, done: r }); onDone(); }
    } catch (err) { setSt({ busy: false, err, done: null }); }
  }
  return (
    <div className="ta-card">
      <h3>Import vendor list</h3>
      <p className="muted">Tally Prime: Gateway of Tally → Display More Reports → List of Accounts → Export → XML (masters: Ledgers). Or any CSV/Excel-exported CSV with vendor name, GSTIN/PAN, IFSC and account number columns.</p>
      <div className="ta-toolbar">
        <input type="file" accept=".csv,.xml,text/csv,text/xml" onChange={(e) => { setFile(e.target.files[0] || null); setPreview(null); }} aria-label="Vendor file" />
        <button className="btn btn-sm btn-ghost" disabled={!file || st.busy} onClick={() => load(true)}>Preview</button>
      </div>
      <Err e={st.err} />
      {preview && (
        <div className="ta-preview">
          <p><b>{preview.total}</b> vendors read · columns: {preview.columns.join(", ")}</p>
          <ul>
            <li>{preview.creates} new{preview.firstImport ? " (this first import becomes your baseline)" : " — each needs approval before first payment"}</li>
            <li>{preview.unchanged} unchanged</li>
            <li className={preview.changes.length ? "bad" : ""}>{preview.changes.length} bank-detail change{preview.changes.length !== 1 ? "s" : ""}{preview.changes.map((c) => <div key={c.name}>• {c.name}: {c.from} → {c.to}{c.contactChanged ? " (contact details also changed!)" : ""}</div>)}</li>
            {preview.sharedAccounts.length > 0 && <li className="bad">{preview.sharedAccounts.length} account(s) shared by several vendors: {preview.sharedAccounts.map((s) => s.vendors.join(" / ")).join("; ")}</li>}
          </ul>
          <button className="btn btn-primary btn-sm" disabled={st.busy} onClick={() => load(false)}>{st.busy ? "Importing…" : "Confirm import"}</button>
        </div>
      )}
      {st.done && <div className="ta-ok">Imported: {st.done.created} new, {st.done.changed} changed, {st.done.unchanged} unchanged. {st.done.approvals ? `${st.done.approvals} approval(s) created.` : ""}</div>}
    </div>
  );
}

function AddVendor({ orgId, onDone }) {
  const [f, setF] = useState({ name: "", gstin: "", pan: "", ifsc: "", account: "", upi: "", email: "", phone: "" });
  const [st, setSt] = useState({ busy: false, err: null });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  async function submit(e) {
    e.preventDefault(); setSt({ busy: true, err: null });
    try { await trust(`/orgs/${orgId}/vendors`, { method: "POST", body: f }); onDone(); } catch (err) { setSt({ busy: false, err }); }
  }
  return (
    <form className="ta-card ta-form ta-cols" onSubmit={submit}>
      <label>Name<input required value={f.name} onChange={set("name")} /></label>
      <label>GSTIN<input value={f.gstin} onChange={set("gstin")} maxLength={15} /></label>
      <label>PAN<input value={f.pan} onChange={set("pan")} maxLength={10} /></label>
      <label>IFSC<input value={f.ifsc} onChange={set("ifsc")} maxLength={11} /></label>
      <label>Account number<input value={f.account} onChange={set("account")} inputMode="numeric" /></label>
      <label>UPI ID<input value={f.upi} onChange={set("upi")} /></label>
      <label>Email on record<input type="email" value={f.email} onChange={set("email")} /></label>
      <label>Phone on record<input value={f.phone} onChange={set("phone")} /></label>
      <div><Err e={st.err} /><button className="btn btn-primary btn-sm" disabled={st.busy}>Add (needs approval)</button></div>
    </form>
  );
}

function VendorDrawer({ orgId, id, onClose }) {
  const d = useLoad(() => trust(`/orgs/${orgId}/vendors/${id}`), [orgId, id]);
  const [msg, setMsg] = useState(null);
  const act = async (path, label) => {
    setMsg(null);
    try { const r = await trust(`/orgs/${orgId}/vendors/${id}/${path}`, { method: "POST", body: {} }); setMsg({ ok: true, text: label(r) }); d.reload(); }
    catch (err) { setMsg({ ok: false, text: err.message }); }
  };
  const v = d.data?.vendor;
  return (
    <div className="ta-drawer" role="dialog" aria-modal="true" aria-label="Vendor details">
      <div className="ta-drawer-in">
        <button className="ta-x" onClick={onClose} aria-label="Close">×</button>
        {d.loading && !v ? <Loading /> : <Err e={d.error} />}
        {v && <>
          <h2>{v.name}</h2>
          <Chip s={v.status} />
          <dl className="ta-dl">
            <dt>Bank account</dt><dd>{v.accountMasked || "—"} {v.ifsc}{v.ifscInfo?.found ? ` · ${v.ifscInfo.bank}, ${v.ifscInfo.branch}` : ""}</dd>
            <dt>UPI</dt><dd>{v.upi || "—"}</dd>
            <dt>GSTIN / PAN</dt><dd>{v.gstin || "—"} / {v.pan || "—"}</dd>
            <dt>Contact on record</dt><dd>{v.knownEmail || "—"} · {v.knownPhone || "—"}</dd>
            <dt>Current contact</dt><dd>{v.email || "—"} · {v.phone || "—"}</dd>
            {v.bankCheck && <><dt>Bank check</dt><dd>{v.bankCheck.status} · name at bank: {v.bankCheck.nameAtBank || "—"} ({v.bankCheck.nameMatch || "—"}) · {when(v.bankCheck.at)}</dd></>}
          </dl>
          <h3>Checks</h3>
          {(v.checks || []).length ? <ul className="ta-list">{v.checks.map((c) => <li key={c.code}><span className={`ta-chip ${SEVC[c.severity]}`}>{c.severity}</span> {c.message}</li>)}</ul> : <p className="muted">No issues found by offline checks.</p>}
          <div className="ta-toolbar">
            <button className="btn btn-sm btn-ghost" onClick={() => act("confirm-request", (r) => `Confirmation link emailed to ${r.to}${r.emailed ? "" : " (email delivery pending — see Settings)"}.`)}>Ask vendor to confirm (email on record)</button>
            <button className="btn btn-sm btn-ghost" onClick={() => act("bank-check", (r) => `Bank check: ${r.bankCheck.status}, name match ${r.bankCheck.nameMatch || "—"}`)}>Live bank check</button>
            {v.status === "blocked"
              ? <button className="btn btn-sm btn-ghost" onClick={() => act("unblock", () => "Unblock approval created.")}>Request unblock</button>
              : <button className="btn btn-sm btn-ghost" onClick={() => act("block", () => "Vendor blocked.")}>Block vendor</button>}
          </div>
          {msg && <div className={msg.ok ? "ta-ok" : "ta-err"}>{msg.text}</div>}
          <h3>History</h3>
          {d.data.changes.length ? <ul className="ta-list">{d.data.changes.map((c, i) => <li key={i}>{when(c.at)} — {c.source === "vendor_confirmation" ? `Vendor ${c.outcome === "confirm" ? "confirmed" : "DENIED"} the account` : `${(c.fields || []).join(", ")} changed ${c.from || ""} → ${c.to || ""}`}</li>)}</ul> : <p className="muted">No changes recorded.</p>}
        </>}
      </div>
    </div>
  );
}

// ───────────────────────────── Payment runs ─────────────────────────────
function Runs({ orgId }) {
  const list = useLoad(() => trust(`/orgs/${orgId}/runs`), [orgId]);
  const [file, setFile] = useState(null);
  const [res, setRes] = useState(null);
  const [st, setSt] = useState({ busy: false, err: null });
  async function screen() {
    setSt({ busy: true, err: null }); setRes(null);
    try { const r = await trust(`/orgs/${orgId}/runs`, { method: "POST", body: { content: await readFileText(file), name: file.name } }); setRes(r); list.reload(); setSt({ busy: false, err: null }); }
    catch (err) { setSt({ busy: false, err }); }
  }
  return (
    <div>
      <h1>Payment runs</h1>
      <p className="muted">Before uploading a bulk payment file to your bank, screen it here. We flag new payees, changed bank accounts, name mismatches, duplicates and large amounts.</p>
      <div className="ta-card">
        <div className="ta-toolbar">
          <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files[0] || null)} aria-label="Payment file" />
          <button className="btn btn-sm btn-primary" disabled={!file || st.busy} onClick={screen}>{st.busy ? "Screening…" : "Screen payments"}</button>
        </div>
        <Err e={st.err} />
      </div>
      {res && <RunResult r={res} orgId={orgId} />}
      <h3>Recent runs</h3>
      {list.data?.items?.length ? <div className="ta-table"><table><thead><tr><th>When</th><th>Run</th><th>Total</th><th>Flagged</th><th>Status</th></tr></thead><tbody>
        {list.data.items.map((r) => <tr key={r.id}><td>{when(r.createdAt)}</td><td>{r.name}</td><td>{inr(r.summary.total)} ({r.summary.count})</td><td>{r.summary.flagged}</td><td><Chip s={r.status} /></td></tr>)}
      </tbody></table></div> : <p className="muted">No runs yet.</p>}
    </div>
  );
}

function RunResult({ r, orgId }) {
  return (
    <div className="ta-card">
      <h3>{r.status === "clear" ? "✅ Clear to pay" : "⛔ Hold — approval needed before upload"}</h3>
      <p>{r.summary.count} payments · {inr(r.summary.total)} · {r.summary.critical} critical · {r.summary.high} high</p>
      {r.approvalId && <a className="btn btn-sm btn-primary" href={`/app/approve/?org=${orgId}&id=${r.approvalId}`}>Open approval</a>}
      <div className="ta-table"><table><thead><tr><th>#</th><th>Payee</th><th>Account</th><th>Amount</th><th>Flags</th></tr></thead><tbody>
        {r.lines.map((l) => <tr key={l.line} className={l.flags.some((f) => f.severity === "critical") ? "rowbad" : ""}><td>{l.line}</td><td>{l.name}{l.vendorName && l.vendorName !== l.name ? <div className="muted">vendor: {l.vendorName}</div> : null}</td><td>{l.accountMasked || l.upi}</td><td>{inr(l.amount)}</td><td>{l.flags.length ? l.flags.map((f) => <div key={f.code}><span className={`ta-chip ${SEVC[f.severity]}`}>{f.code}</span> <span className="muted">{f.message}</span></div>) : <span className="ta-chip ok">OK</span>}</td></tr>)}
      </tbody></table></div>
    </div>
  );
}

// ───────────────────────────── Urgent requests ─────────────────────────────
function Requests({ orgId }) {
  const list = useLoad(() => trust(`/orgs/${orgId}/requests`), [orgId]);
  const [f, setF] = useState({ requesterName: "", requesterContact: "", channel: "whatsapp", amount: "", payeeName: "", account: "", ifsc: "", upi: "", reason: "" });
  const [st, setSt] = useState({ busy: false, err: null, done: null });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  async function submit(e) {
    e.preventDefault(); setSt({ busy: true, err: null, done: null });
    try { const r = await trust(`/orgs/${orgId}/requests`, { method: "POST", body: { ...f, amount: Number(f.amount) } }); setSt({ busy: false, err: null, done: r }); list.reload(); }
    catch (err) { setSt({ busy: false, err, done: null }); }
  }
  return (
    <div>
      <h1>Urgent payment requests</h1>
      <div className="ta-alert">Got a WhatsApp, call or email from "the boss", a director or a vendor asking for an urgent transfer? <b>Log it here before paying.</b> The owner gets an alert and must approve with a passkey. Scammers copy display pictures, names and writing style.</div>
      <form className="ta-card ta-form ta-cols" onSubmit={submit}>
        <label>Who asked (as shown)<input required value={f.requesterName} onChange={set("requesterName")} placeholder="e.g. Rajesh (MD)" /></label>
        <label>Their number / email in the message<input value={f.requesterContact} onChange={set("requesterContact")} /></label>
        <label>Channel<select value={f.channel} onChange={set("channel")}>{["whatsapp", "phone", "email", "sms", "in_person", "other"].map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Amount (₹)<input required type="number" min="1" step="0.01" value={f.amount} onChange={set("amount")} /></label>
        <label>Pay to (name)<input value={f.payeeName} onChange={set("payeeName")} /></label>
        <label>Account number<input value={f.account} onChange={set("account")} inputMode="numeric" /></label>
        <label>IFSC<input value={f.ifsc} onChange={set("ifsc")} maxLength={11} /></label>
        <label>or UPI ID<input value={f.upi} onChange={set("upi")} /></label>
        <label className="wide">What did they say?<textarea rows={3} value={f.reason} onChange={set("reason")} /></label>
        <div><Err e={st.err} /><button className="btn btn-primary btn-sm" disabled={st.busy}>{st.busy ? "Logging…" : "Hold & ask owner to approve"}</button></div>
      </form>
      {st.done && <div className="ta-ok">Logged. The owner has been alerted. <b>Do not pay until it shows Approved.</b> {st.done.request.flags.map((x) => x.message).join(" ")}</div>}
      <h3>Recent requests</h3>
      {list.data?.items?.length ? <div className="ta-table"><table><thead><tr><th>When</th><th>From</th><th>Pay</th><th>Flags</th><th>Status</th></tr></thead><tbody>
        {list.data.items.map((r) => <tr key={r.id}><td>{when(r.createdAt)}</td><td>{r.requesterName}<div className="muted">{r.channel} {r.requesterContact}</div></td><td>{inr(r.amount)} → {r.payeeName || r.accountMasked || r.upi}</td><td>{r.flags.map((f) => <span key={f.code} className={`ta-chip ${SEVC[f.severity]}`}>{f.code}</span>)}</td><td><Chip s={r.status} /></td></tr>)}
      </tbody></table></div> : <p className="muted">No requests logged.</p>}
    </div>
  );
}

// ───────────────────────────── Statements ─────────────────────────────
function Statements({ orgId }) {
  const list = useLoad(() => trust(`/orgs/${orgId}/statements`), [orgId]);
  const [file, setFile] = useState(null);
  const [res, setRes] = useState(null);
  const [pack, setPack] = useState(null);
  const [st, setSt] = useState({ busy: false, err: null });
  async function upload() {
    setSt({ busy: true, err: null });
    try { setRes(await trust(`/orgs/${orgId}/statements`, { method: "POST", body: { content: await readFileText(file) } })); list.reload(); setSt({ busy: false, err: null }); }
    catch (err) { setSt({ busy: false, err }); }
  }
  async function openPack(stmtId, row) {
    try { setPack(await trust(`/orgs/${orgId}/statements/${stmtId}/recovery/${row}`)); } catch (err) { setSt({ busy: false, err }); }
  }
  return (
    <div>
      <h1>Bank statements</h1>
      <p className="muted">Upload yesterday's statement (CSV export from net banking). We flag debits to payees that aren't verified — so a bypassed payment is caught within the golden hours when money can still be frozen.</p>
      <div className="ta-card"><div className="ta-toolbar">
        <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files[0] || null)} aria-label="Statement file" />
        <button className="btn btn-sm btn-primary" disabled={!file || st.busy} onClick={upload}>{st.busy ? "Checking…" : "Check statement"}</button>
      </div><Err e={st.err} /></div>
      {res && <div className="ta-card">
        <h3>{res.suspicious ? `⚠️ ${res.suspicious} suspicious payment(s)` : "✅ No suspicious payments"}</h3>
        <div className="ta-table"><table><thead><tr><th>Date</th><th>Narration</th><th>Amount</th><th>Matched vendor</th><th></th></tr></thead><tbody>
          {res.debits.map((d) => <tr key={d.row} className={d.suspicious ? "rowbad" : ""}><td>{d.date}</td><td className="muted">{d.narration}</td><td>{inr(d.amount)}</td><td>{d.vendorName ? <>{d.vendorName} <Chip s={d.vendorStatus} /></> : "—"}</td><td>{d.suspicious && <button className="btn btn-sm btn-ghost" onClick={() => openPack(res.id, d.row)}>Recovery pack</button>}</td></tr>)}
        </tbody></table></div>
      </div>}
      {pack && <RecoveryPack pack={pack} onClose={() => setPack(null)} />}
      <h3>Past checks</h3>
      {list.data?.items?.length ? <ul className="ta-list">{list.data.items.map((s) => <li key={s.id}>{when(s.createdAt)} — {s.total} debits, {s.suspiciousCount} suspicious</li>)}</ul> : <p className="muted">None yet.</p>}
    </div>
  );
}

function RecoveryPack({ pack, onClose }) {
  const p = pack.pack;
  const text = ["URGENT STEPS", ...p.urgent.map((x, i) => `${i + 1}. ${x}`), "", "COMPLAINT DETAILS (1930 / cybercrime.gov.in)", ...p.complaint, "", "LETTER TO BANK", ...p.bankLetter, "", "INSURER NOTICE", ...p.insurerNotice, "", "EVIDENCE", ...(p.evidence.length ? p.evidence : ["Tamper-evident activity log available in Anvi (Audit log)."])].join("\n");
  return (
    <div className="ta-drawer" role="dialog" aria-modal="true" aria-label="Recovery pack">
      <div className="ta-drawer-in">
        <button className="ta-x" onClick={onClose} aria-label="Close">×</button>
        <h2>Recovery pack — act now</h2>
        <div className="ta-alert"><b>Call 1930 immediately.</b> The first hours matter most for freezing money in the receiving account.</div>
        <pre className="ta-pre">{text}</pre>
        <div className="ta-toolbar">
          <button className="btn btn-sm btn-primary" onClick={() => navigator.clipboard.writeText(text)}>Copy all</button>
          <a className="btn btn-sm btn-ghost" href="https://cybercrime.gov.in" target="_blank" rel="noopener">Open cybercrime.gov.in</a>
          <button className="btn btn-sm btn-ghost" onClick={() => { const w = window.open(""); w.document.write(`<pre style="font:14px/1.5 system-ui;white-space:pre-wrap">${text.replace(/</g, "&lt;")}</pre>`); w.print(); }}>Print</button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────────── Watch ─────────────────────────────
function Watch({ orgId }) {
  const list = useLoad(() => trust(`/orgs/${orgId}/watch`), [orgId]);
  const [domain, setDomain] = useState(() => (typeof location !== "undefined" ? new URLSearchParams(location.search).get("watch") || "" : ""));
  const [st, setSt] = useState({ busy: false, err: null, msg: null });
  const [open, setOpen] = useState(null);
  const run = async (fn, msg) => { setSt({ busy: true, err: null, msg: null }); try { const r = await fn(); setSt({ busy: false, err: null, msg: msg?.(r) }); list.reload(); } catch (err) { setSt({ busy: false, err, msg: null }); } };
  return (
    <div>
      <h1>Domain watch</h1>
      <p className="muted">{list.data ? `${list.data.items.length}/${list.data.limit} domains · ${list.data.dailyScan ? "checked daily" : "checked weekly (upgrade for daily)"}` : ""}</p>
      <form className="ta-card ta-toolbar" onSubmit={(e) => { e.preventDefault(); run(() => trust(`/orgs/${orgId}/watch`, { method: "POST", body: { domain } }), (r) => `Added ${r.domain.domain} — grade ${r.report.grade}`); setDomain(""); }}>
        <input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="yourcompany.com" required aria-label="Domain" />
        <button className="btn btn-sm btn-primary" disabled={st.busy}>{st.busy ? "Scanning…" : "Add & scan"}</button>
      </form>
      <Err e={st.err} />{st.msg && <div className="ta-ok">{st.msg}</div>}
      {list.data?.items.map((d) => (
        <div className="ta-card" key={d.domain}>
          <div className="ta-row">
            <div><h3 style={{ margin: 0 }}>{d.domain} <span className="ta-grade">{d.lastGrade || "—"}</span></h3><span className="muted">Last checked {when(d.lastScanAt)} · {d.openFindings.length} open finding(s)</span></div>
            <div className="ta-toolbar">
              <button className="btn btn-sm btn-ghost" onClick={() => run(() => trust(`/orgs/${orgId}/watch/${d.domain}/scan`, { method: "POST", body: {} }), (r) => `Re-scanned: grade ${r.grade}`)}>Scan now</button>
              <button className="btn btn-sm btn-ghost" onClick={() => setOpen(open === d.domain ? null : d.domain)}>{open === d.domain ? "Hide" : "Details"}</button>
              <button className="btn btn-sm btn-ghost" onClick={() => confirm(`Stop monitoring ${d.domain}?`) && run(() => trust(`/orgs/${orgId}/watch/${d.domain}/remove`, { method: "POST", body: {} }))}>Remove</button>
            </div>
          </div>
          {!d.verified && <div className="ta-note">To enable deep checks (exposed .env, .git, backups), add this DNS TXT record at the root of <b>{d.domain}</b>: <code>anvi-verify={d.verifyToken}</code> <button className="btn btn-sm btn-ghost" onClick={() => run(() => trust(`/orgs/${orgId}/watch/${d.domain}/verify`, { method: "POST", body: {} }), () => "Ownership verified — deep checks enabled.")}>Verify now</button></div>}
          {open === d.domain && <History orgId={orgId} domain={d.domain} />}
        </div>
      ))}
    </div>
  );
}

function History({ orgId, domain }) {
  const h = useLoad(() => trust(`/orgs/${orgId}/watch/${domain}/history`), [orgId, domain]);
  if (h.loading && !h.data) return <Loading />;
  const latest = h.data?.items?.[0];
  return (
    <div>
      {latest ? <ul className="ta-list">{latest.findings.map((f) => <li key={f.id}><span className={`ta-chip ${SEVC[f.severity]}`}>{f.severity}</span> <b>{f.title}</b><div className="muted">{f.detail}</div><div><b>Fix:</b> {f.fix}</div></li>)}</ul> : <p className="muted">No scans yet.</p>}
      {h.data?.items?.length > 1 && <p className="muted">Grade history: {h.data.items.slice(0, 14).map((s) => `${s.grade} (${s.at.slice(5, 10)})`).join(" · ")}</p>}
    </div>
  );
}

// ───────────────────────────── Audit ─────────────────────────────
function Audit({ orgId }) {
  const a = useLoad(() => trust(`/orgs/${orgId}/audit`), [orgId]);
  if (a.loading && !a.data) return <Loading />;
  if (a.error) return <Err e={a.error} />;
  const v = a.data.verification;
  return (
    <div>
      <h1>Audit log</h1>
      <div className={v.ok ? "ta-ok" : "ta-err"}>{v.ok ? `✅ Chain verified — ${v.count} entries, head ${String(v.head).slice(0, 16)}…` : `❌ Chain broken at entry #${v.brokenAt}. Contact support immediately.`}</div>
      <p className="muted">Every entry includes the hash of the previous one. Each day the head hash is written to write-once storage, so later edits are detectable.{a.data.anchors[0] ? ` Last anchor: ${a.data.anchors[0].day} (#${a.data.anchors[0].seq}).` : ""}</p>
      <div className="ta-table"><table><thead><tr><th>#</th><th>When</th><th>Event</th><th>By</th><th>Hash</th></tr></thead><tbody>
        {a.data.items.map((e) => <tr key={e.seq}><td>{e.seq}</td><td>{when(e.at)}</td><td><b>{e.type}</b><div className="muted small">{JSON.stringify(e.data).slice(0, 180)}</div></td><td>{e.actor?.email || e.actor?.system}</td><td><code>{e.hash.slice(0, 10)}…</code></td></tr>)}
      </tbody></table></div>
    </div>
  );
}

// ───────────────────────────── Team ─────────────────────────────
function Team({ orgId, role, me }) {
  const o = useLoad(() => trust(`/orgs/${orgId}`), [orgId]);
  const [f, setF] = useState({ email: "", role: "accountant" });
  const [st, setSt] = useState({ err: null, msg: null });
  const canManage = ["owner", "admin"].includes(role);
  const run = async (fn, msg) => { setSt({ err: null, msg: null }); try { await fn(); setSt({ err: null, msg }); o.reload(); } catch (err) { setSt({ err, msg: null }); } };
  if (o.loading && !o.data) return <Loading />;
  return (
    <div>
      <h1>Team</h1>
      <p className="muted">Owners/admins approve with passkeys. Accountants and CAs import vendors, screen runs and log requests. Viewers can only look.</p>
      <Err e={o.error || st.err} />{st.msg && <div className="ta-ok">{st.msg}</div>}
      <div className="ta-table"><table><thead><tr><th>Member</th><th>Role</th><th></th></tr></thead><tbody>
        {o.data?.members.map((m) => <tr key={m.sub}><td>{m.name}<div className="muted">{m.email}</div></td><td>{canManage && m.sub !== me.user.sub ? <select value={m.role} onChange={(e) => run(() => trust(`/orgs/${orgId}/members/${encodeURIComponent(m.sub)}/role`, { method: "POST", body: { role: e.target.value } }), "Role updated.")}>{["owner", "admin", "accountant", "ca", "viewer"].map((r) => <option key={r}>{r}</option>)}</select> : m.role}</td><td>{canManage && m.sub !== me.user.sub && <button className="btn btn-sm btn-ghost" onClick={() => confirm(`Remove ${m.email}?`) && run(() => trust(`/orgs/${orgId}/members/${encodeURIComponent(m.sub)}/remove`, { method: "POST", body: {} }), "Removed.")}>Remove</button>}</td></tr>)}
        {o.data?.invites.map((i) => <tr key={i.email}><td className="muted">{i.email} (invited)</td><td>{i.role}</td><td>{canManage && <button className="btn btn-sm btn-ghost" onClick={() => run(() => trust(`/orgs/${orgId}/invites/revoke`, { method: "POST", body: { email: i.email } }), "Invite revoked.")}>Revoke</button>}</td></tr>)}
      </tbody></table></div>
      {canManage && <form className="ta-card ta-toolbar" onSubmit={(e) => { e.preventDefault(); run(() => trust(`/orgs/${orgId}/members/invite`, { method: "POST", body: f }), `Invitation sent to ${f.email}.`); }}>
        <input type="email" required placeholder="email@company.com" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} aria-label="Email" />
        <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} aria-label="Role">{["admin", "accountant", "ca", "viewer", "owner"].map((r) => <option key={r}>{r}</option>)}</select>
        <button className="btn btn-sm btn-primary">Invite</button>
      </form>}
    </div>
  );
}

// ───────────────────────────── Settings ─────────────────────────────
function Settings({ orgId, role, me, reloadMe }) {
  const o = useLoad(() => trust(`/orgs/${orgId}`), [orgId]);
  const [wa, setWa] = useState(me.profile.whatsapp || "");
  const [consent, setConsent] = useState(!!me.profile.whatsapp);
  const [st, setSt] = useState({ err: null, msg: null });
  const [s, setS] = useState(null);
  useEffect(() => { if (o.data) setS(o.data.org.settings); }, [o.data]);
  const run = async (fn, msg) => { setSt({ err: null, msg: null }); try { const r = await fn(); setSt({ err: null, msg: typeof msg === "function" ? msg(r) : msg }); reloadMe(); o.reload(); } catch (err) { setSt({ err, msg: null }); } };
  async function addPasskey() {
    await run(async () => {
      const options = await trust("/webauthn/register/options", { method: "POST", body: {} });
      const response = await startRegistration({ optionsJSON: options });
      const deviceName = prompt("Name this device (e.g. 'Rajesh iPhone')", "My phone") || "Passkey";
      return trust("/webauthn/register/verify", { method: "POST", body: { response, deviceName } });
    }, "Passkey registered. You can now approve from this device.");
  }
  return (
    <div>
      <h1>Settings</h1>
      <Err e={st.err} />{st.msg && <div className="ta-ok">{st.msg}</div>}
      <div className="ta-card">
        <h3>Passkeys (for approvals)</h3>
        <p className="muted">A passkey uses your phone's fingerprint or face unlock. Approvals can't be faked by someone who has hijacked your WhatsApp or email.</p>
        <ul className="ta-list">{me.passkeys.map((p) => <li key={p.id}>{p.deviceName} · added {when(p.createdAt)}{p.lastUsedAt ? ` · last used ${when(p.lastUsedAt)}` : ""} <button className="btn btn-sm btn-ghost" onClick={() => confirm("Remove this passkey?") && run(() => trust(`/webauthn/passkeys/${encodeURIComponent(p.id)}/remove`, { method: "POST", body: {} }), "Removed.")}>Remove</button></li>)}</ul>
        <button className="btn btn-sm btn-primary" onClick={addPasskey}>Register a passkey on this device</button>
      </div>
      <div className="ta-card">
        <h3>WhatsApp alerts</h3>
        <form className="ta-toolbar" onSubmit={(e) => { e.preventDefault(); run(() => trust("/me/profile", { method: "POST", body: { whatsapp: wa, whatsappConsent: consent } }), "Saved."); }}>
          <input value={wa} onChange={(e) => setWa(e.target.value)} placeholder="+91 98765 43210" aria-label="WhatsApp number" />
          <label className="ta-inline"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> I agree to receive security alerts on WhatsApp</label>
          <button className="btn btn-sm btn-primary">Save</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => run(() => trust("/me/test-alert", { method: "POST", body: {} }), (r) => `Test sent — email: ${r.email.sent ? "sent" : r.email.reason}, WhatsApp: ${r.whatsapp.sent ? "sent" : r.whatsapp.reason}`)}>Send test alert</button>
        </form>
        <p className="muted small">Alerts never ask you to approve by replying. They link to a page that needs your passkey.</p>
      </div>
      {s && ["owner", "admin"].includes(role) && <form className="ta-card ta-form ta-cols" onSubmit={(e) => { e.preventDefault(); run(() => trust(`/orgs/${orgId}/settings`, { method: "POST", body: s }), "Settings saved."); }}>
        <h3 className="wide">Organisation rules</h3>
        <label>Approval needed for payments at or above (₹)<input type="number" min="0" value={s.approvalThreshold} onChange={(e) => setS({ ...s, approvalThreshold: Number(e.target.value) })} /></label>
        <label>Alert on statement debits to unverified payees above (₹)<input type="number" min="0" value={s.statementAlertThreshold ?? 10000} onChange={(e) => setS({ ...s, statementAlertThreshold: Number(e.target.value) })} /></label>
        <label className="ta-inline wide"><input type="checkbox" checked={!!s.twoPersonRule} onChange={(e) => setS({ ...s, twoPersonRule: e.target.checked })} /> Two-person rule: whoever raises an approval can't approve it (when another approver exists)</label>
        <div><button className="btn btn-sm btn-primary">Save rules</button></div>
      </form>}
    </div>
  );
}

// ───────────────────────────── Billing ─────────────────────────────
function Billing({ orgId, role, me }) {
  const b = useLoad(() => trust(`/orgs/${orgId}/billing`), [orgId]);
  const [st, setSt] = useState({ err: null, msg: null, busy: false });
  async function subscribe(plan) {
    setSt({ err: null, msg: null, busy: true });
    try {
      const s = await trust(`/orgs/${orgId}/billing/subscribe`, { method: "POST", body: { plan } });
      const Razorpay = await loadRazorpay();
      const rz = new Razorpay({
        key: s.keyId, subscription_id: s.subscriptionId, name: "Anvi Innovate", description: s.name,
        prefill: { email: s.email }, theme: { color: "#0F766E" },
        handler: async (resp) => {
          try {
            await trust(`/orgs/${orgId}/billing/confirm`, { method: "POST", body: { subscriptionId: resp.razorpay_subscription_id, paymentId: resp.razorpay_payment_id, signature: resp.razorpay_signature } });
            setSt({ err: null, msg: "Subscription active. Thank you!", busy: false }); b.reload();
          } catch (err) { setSt({ err, msg: null, busy: false }); }
        },
        modal: { ondismiss: () => setSt((x) => ({ ...x, busy: false })) },
      });
      rz.open();
    } catch (err) { setSt({ err, msg: null, busy: false }); }
  }
  if (b.loading && !b.data) return <Loading />;
  if (b.error) return <Err e={b.error} />;
  const d = b.data;
  const manage = ["owner", "admin"].includes(role);
  return (
    <div>
      <h1>Billing</h1>
      <p>Current: <b>{d.entitlements.plan}</b>{d.planStatus && d.planStatus !== "none" ? ` (${d.planStatus})` : ""}{d.entitlements.plan === "trial" ? ` — trial ends ${when(d.trialEndsAt)}` : ""}{d.currentPeriodEnd ? ` · renews ${when(d.currentPeriodEnd)}` : ""}</p>
      <Err e={st.err} />{st.msg && <div className="ta-ok">{st.msg}</div>}
      {!d.configured && <div className="ta-note">Online payment is being switched on. To subscribe now, email <a href="mailto:hello@anviinnovate.com">hello@anviinnovate.com</a> and we'll send a GST invoice.</div>}
      <div className="ta-plans">
        {Object.entries(d.plans).map(([k, p]) => (
          <div key={k} className={`ta-plan ${d.plan === k ? "cur" : ""}`}>
            <h3>{p.name}</h3>
            <div className="ta-price">₹{p.inr.toLocaleString("en-IN")}<span>/month + GST</span></div>
            <ul>
              <li>{p.domains} domain{p.domains > 1 ? "s" : ""}, {p.dailyScan ? "daily" : "weekly"} checks{p.deepScan ? " + deep checks" : ""}</li>
              <li>{p.payVerify ? `Payment verification, ${p.vendors} vendors` : "No payment verification"}</li>
              <li>{p.members} team members · WhatsApp alerts</li>
            </ul>
            {manage && <button className="btn btn-sm btn-primary" disabled={!p.available || st.busy || d.plan === k} onClick={() => subscribe(k)}>{d.plan === k ? "Current plan" : p.available ? "Choose" : "Contact us"}</button>}
          </div>
        ))}
      </div>
      {manage && d.subscriptionId && <button className="btn btn-sm btn-ghost" onClick={async () => { try { const r = await trust(`/orgs/${orgId}/billing/cancel`, { method: "POST", body: {} }); setSt({ err: null, msg: r.message }); } catch (err) { setSt({ err, msg: null }); } }}>Cancel at period end</button>}
    </div>
  );
}

// ───────────────────────────── CA console ─────────────────────────────
function Clients() {
  const c = useLoad(() => trust(`/ca/clients`), []);
  if (c.loading && !c.data) return <Loading />;
  return (
    <div>
      <h1>Client workspaces</h1>
      <p className="muted">Every client you manage, with what needs attention. <a href="#new-org">Add a client</a>.</p>
      <Err e={c.error} />
      <div className="ta-table"><table><thead><tr><th>Client</th><th>Your role</th><th>Plan</th><th>Pending approvals</th><th>Domains</th><th></th></tr></thead><tbody>
        {c.data?.items.map((x) => <tr key={x.orgId}><td><b>{x.name}</b></td><td>{x.role}</td><td>{x.plan}</td><td>{x.pendingApprovals ? <span className="ta-chip bad">{x.pendingApprovals}</span> : 0}</td><td>{x.domains.map((d) => `${d.domain} (${d.grade || "—"})`).join(", ") || "—"}</td><td><button className="btn btn-sm btn-ghost" onClick={() => { try { localStorage.setItem("anvi.org", x.orgId); } catch {} location.hash = "overview"; location.reload(); }}>Open</button></td></tr>)}
      </tbody></table></div>
    </div>
  );
}
