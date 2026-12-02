// One-time fix packs with Razorpay checkout (no login needed).
import { useEffect, useState } from "react";
import { trust, loadRazorpay } from "../../lib/trust.js";

export default function FixPacks() {
  const [packs, setPacks] = useState(null);
  const [configured, setConfigured] = useState(false);
  const [domain, setDomain] = useState("");
  const [email, setEmail] = useState("");
  const [st, setSt] = useState({ busy: null, err: null, msg: null });
  useEffect(() => {
    setDomain(new URLSearchParams(location.search).get("domain") || "");
    trust("/billing/fixpacks").then((r) => { setPacks(r.packs); setConfigured(r.configured); }).catch(() => setPacks({}));
  }, []);
  async function buy(pack) {
    setSt({ busy: pack, err: null, msg: null });
    try {
      const o = await trust("/billing/fixpack/order", { method: "POST", body: { pack, email, domain } });
      const Razorpay = await loadRazorpay();
      new Razorpay({
        key: o.keyId, order_id: o.orderId, amount: o.amountPaise, currency: "INR", name: "Anvi Innovate", description: o.name,
        prefill: { email: o.email }, theme: { color: "#0F766E" }, notes: { domain },
        handler: async (r) => {
          try {
            await trust("/billing/fixpack/confirm", { method: "POST", body: { orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id, signature: r.razorpay_signature } });
            setSt({ busy: null, err: null, msg: "Payment received. We'll email you within one business day to schedule the work." });
          } catch (e) { setSt({ busy: null, err: e.message, msg: null }); }
        },
        modal: { ondismiss: () => setSt((s) => ({ ...s, busy: null })) },
      }).open();
    } catch (e) { setSt({ busy: null, err: e.message, msg: null }); }
  }
  if (!packs) return <p className="muted">Loading…</p>;
  return (
    <div>
      <div className="fp-form">
        <label>Domain<input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="yourcompany.com" /></label>
        <label>Your email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" /></label>
      </div>
      {st.err && <div className="ta-err">{st.err}</div>}
      {st.msg && <div className="ta-ok">{st.msg}</div>}
      <div className="grid g3" style={{ marginTop: 16 }}>
        {Object.entries(packs).map(([k, p]) => (
          <div className="tile" key={k}>
            <h3>{p.name}</h3>
            <div className="fp-price">₹{p.inr.toLocaleString("en-IN")} <span>+ GST, one-time</span></div>
            <p>{p.desc}</p>
            {configured
              ? <button className="btn btn-primary btn-sm" disabled={!!st.busy || !email || !domain} onClick={() => buy(k)}>{st.busy === k ? "Opening…" : "Buy now"}</button>
              : <a className="btn btn-ghost btn-sm" href={`/contact?topic=other#form`}>Request this pack</a>}
          </div>
        ))}
      </div>
    </div>
  );
}
