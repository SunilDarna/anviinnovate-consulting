// Mobile-first approval page reached from WhatsApp/email alerts. Approval needs a passkey.
import { useEffect, useState } from "react";
import { startAuthentication } from "@simplewebauthn/browser";
import { trust, when, inr } from "../../lib/trust.js";

export default function ApprovePage() {
  const q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
  const org = q.get("org"), id = q.get("id");
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [done, setDone] = useState(null);

  const load = () => trust(`/orgs/${encodeURIComponent(org)}/approvals/${encodeURIComponent(id)}`).then(setData).catch(setErr);
  useEffect(() => { if (org && id) load(); else setErr(new Error("Missing approval link.")); }, []);

  async function approve() {
    setBusy(true); setErr(null);
    try {
      const options = await trust(`/orgs/${org}/approvals/${id}/options`, { method: "POST", body: {} });
      const response = await startAuthentication({ optionsJSON: options });
      const r = await trust(`/orgs/${org}/approvals/${id}/decide`, { method: "POST", body: { decision: "approve", response } });
      setDone(r.status); load();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  }
  async function reject() {
    if (!reason.trim() && !confirm("Reject without a reason?")) return;
    setBusy(true); setErr(null);
    try {
      const r = await trust(`/orgs/${org}/approvals/${id}/decide`, { method: "POST", body: { decision: "reject", reason } });
      setDone(r.status); load();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  }

  if (err?.status === 401) return <div className="ap"><h1>Sign in to review</h1><a className="btn btn-primary" href={`/login/?next=${encodeURIComponent(location.pathname + location.search)}`}>Sign in with Google</a></div>;
  if (!data) return <div className="ap">{err ? <div className="ta-err">{err.message}</div> : "Loading…"}</div>;
  const a = data.approval;
  const d = a.details || {};
  return (
    <div className="ap">
      <p className="ap-org">{data.org.name}</p>
      <h1>{a.title}</h1>
      <p className={`ap-status ${a.status}`}>{a.status === "pending" ? "Waiting for your decision" : `${a.status[0].toUpperCase()}${a.status.slice(1)} by ${a.decidedByEmail} · ${when(a.decidedAt)}`}</p>
      <div className="ap-warn"><b>Before approving:</b> confirm by calling a number you <u>already had</u> for this person or vendor — never the number, email or WhatsApp that sent the request. Scammers copy names, photos and writing style.</div>
      <p className="ap-sum">{a.summary}</p>
      <dl className="ta-dl">
        {d.vendorName && <><dt>Vendor</dt><dd>{d.vendorName}</dd></>}
        {d.from !== undefined && <><dt>Old account</dt><dd>{d.from || "—"} {d.fromIfsc || ""}</dd></>}
        {d.to !== undefined && <><dt>New account</dt><dd><b>{d.to || "—"}</b> {d.toIfsc || ""}</dd></>}
        {d.amount !== undefined && <><dt>Amount</dt><dd><b>{inr(d.amount)}</b></dd></>}
        {d.total !== undefined && <><dt>Run total</dt><dd><b>{inr(d.total)}</b> across {d.count} payments</dd></>}
        {d.requester && <><dt>Requested by (as shown)</dt><dd>{d.requester} via {d.channel}</dd></>}
        {d.payee && <><dt>Pay to</dt><dd>{d.payee} {d.account || d.upi || ""}</dd></>}
        {d.flags?.length > 0 && <><dt>Flags</dt><dd>{d.flags.join(", ")}</dd></>}
        <dt>Raised</dt><dd>{when(a.createdAt)} by {a.createdByEmail || "system"}</dd>
        <dt>Fingerprint</dt><dd><code>{a.payloadHash.slice(0, 16)}…</code></dd>
      </dl>
      {d.flagged?.length > 0 && <ul className="ta-list">{d.flagged.map((l) => <li key={l.line}>Line {l.line}: {inr(l.amount)} {l.account} — {l.flags.join(", ")}</li>)}</ul>}
      {err && <div className="ta-err">{err.message}</div>}
      {done && <div className="ta-ok">Done — {done}.</div>}
      {a.status === "pending" && (
        <div className="ap-actions">
          {data.canApprove ? (data.hasPasskey
            ? <button className="btn btn-primary" disabled={busy} onClick={approve}>{busy ? "Waiting for passkey…" : "Approve with passkey"}</button>
            : <a className="btn btn-primary" href="/app/#settings">Register a passkey to approve</a>)
            : <p className="muted">Only an owner or admin can approve. You can still reject if something looks wrong.</p>}
          <textarea rows={2} placeholder="Reason (if rejecting)" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason" />
          <button className="btn btn-ghost" disabled={busy} onClick={reject}>Reject & block</button>
        </div>
      )}
      <p><a href="/app/#approvals">← All approvals</a></p>
    </div>
  );
}
