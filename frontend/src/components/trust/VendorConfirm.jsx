// Public page a vendor reaches from the confirmation email sent to their address on record.
import { useEffect, useState } from "react";
import { trust } from "../../lib/trust.js";

export default function VendorConfirm() {
  const t = typeof location !== "undefined" ? new URLSearchParams(location.search).get("t") : null;
  const [info, setInfo] = useState(null);
  const [err, setErr] = useState(null);
  const [last4, setLast4] = useState("");
  const [note, setNote] = useState("");
  const [done, setDone] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (t) trust(`/confirm/${encodeURIComponent(t)}`).then(setInfo).catch(setErr); else setErr(new Error("This link is incomplete.")); }, []);
  async function decide(decision) {
    setBusy(true); setErr(null);
    try { await trust(`/confirm/${encodeURIComponent(t)}`, { method: "POST", body: { decision, last4, note } }); setDone(decision); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  }
  if (done) return <div className="ap"><h1>{done === "confirm" ? "Thank you — confirmed" : "Thank you — payment stopped"}</h1><p>{done === "confirm" ? `${info.orgName} has been told the account is yours.` : `${info.orgName} has been alerted that someone may be impersonating you. Please also contact them directly.`}</p></div>;
  if (!info) return <div className="ap">{err ? <div className="ta-err">{err.message}</div> : "Loading…"}</div>;
  return (
    <div className="ap">
      <p className="ap-org">Payment verification for {info.orgName}</p>
      <h1>Is the account ending {info.accountTail || "—"} yours?</h1>
      <p>{info.orgName} was asked to pay <b>{info.vendorName}</b> into a bank account ending <b>{info.accountTail || "—"}</b>. To protect you both from fraud, please confirm.</p>
      <label>Type the last 4 digits of your account to confirm<input inputMode="numeric" maxLength={4} value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, ""))} /></label>
      <label>Note (optional)<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></label>
      {err && <div className="ta-err">{err.message}</div>}
      <div className="ap-actions">
        <button className="btn btn-primary" disabled={busy || last4.length !== 4} onClick={() => decide("confirm")}>Yes, this is my account</button>
        <button className="btn btn-ghost" disabled={busy} onClick={() => decide("deny")}>No — I did not change my bank details</button>
      </div>
      <p className="muted small">Sent by Anvi Innovate on behalf of {info.orgName}. We never ask for passwords, OTPs or card details.</p>
    </div>
  );
}
