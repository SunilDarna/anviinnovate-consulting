// Public, unauthenticated endpoints:
//   GET  /confirm/:token            vendor sees what they are confirming
//   POST /confirm/:token            vendor confirms or denies a bank-detail change
//   POST /billing/fixpack/order     create a Razorpay order for a fix pack
//   POST /billing/fixpack/confirm   verify checkout signature
//   POST /billing/webhook           Razorpay webhook (signature verified, idempotent)
//   POST /quote                     business details → indicative estimate + stored quote lead
import { handle, router, respond, bad, notFound, forbidden, unavailable, rawBody, clientIp } from "../lib/http.mjs";
import { get, put, update, incr, nowIso, ttlIn, del } from "../lib/db.mjs";
import { appendAudit } from "../lib/audit.mjs";
import { notifyOrg, sendEmail } from "../lib/notify.mjs";
import { isEmail, clampStr, normalizeDomain } from "../lib/validate.mjs";
import { randomId, sha256 } from "../lib/crypto.mjs";
import { env } from "../lib/config.mjs";
import { config, createOrder, verifyOrderPayment, verifyWebhook, FIX_PACKS } from "../lib/razorpay.mjs";
import { PAID_PLANS } from "../lib/plans.mjs";
import { estimateQuote } from "../lib/quote.mjs";

const inr = (n) => "₹" + Number(n).toLocaleString("en-IN");
const range = (r) => (r[0] === r[1] ? inr(r[0]) : `${inr(r[0])}–${inr(r[1])}`);

const routes = router([
  ["POST", "/quote", async ({ event, body }) => {
    const ipKey = sha256(clientIp(event)).slice(0, 16);
    if ((await incr("RATE#quote", `${ipKey}#${Math.floor(Date.now() / 3600000)}`, 3700)) > 15) throw forbidden("Too many requests — please try again in an hour.");
    const b = body();
    const email = clampStr(b.email, 254).toLowerCase().trim();
    if (!isEmail(email)) throw bad("invalid_email", "Enter a valid work email so we can send your quote.");
    const name = clampStr(b.name, 80).trim(), company = clampStr(b.company, 120).trim();
    if (!name || !company) throw bad("missing_fields", "Enter your name and company.");
    if (b.consent !== true) throw bad("consent_required", "Please agree to be contacted about this quote.");
    const est = estimateQuote(b);
    const quoteId = `Q-${randomId(6).toUpperCase()}`;
    const contact = { name, company, email, phone: clampStr(b.phone, 20), website: normalizeDomain(b.website) || "", industry: clampStr(b.industry, 80), city: clampStr(b.city, 60), notes: clampStr(b.notes, 1000) };
    await put({ PK: `QUOTE#${quoteId}`, SK: "META", quoteId, ...contact, input: est.input, lines: est.lines, monthly: est.monthly, oneTime: est.oneTime, custom: est.custom, status: "New", createdAt: nowIso(), GSI1PK: "LEADS#QUOTE", GSI1SK: nowIso(), ttl: ttlIn(2 * 365 * 86400) });
    const summary = est.lines.map((l) => `- ${l.item}${l.detail ? ` (${l.detail})` : ""}: ${l.monthly ? range(l.monthly) + "/month" : ""}${l.monthly && l.oneTime ? " + " : ""}${l.oneTime ? range(l.oneTime) + " one-time" : ""}`).join("\n");
    await sendEmail({ to: env.notifyEmail(), subject: `Quote request ${quoteId}: ${company} (${est.input.interest})`, text: `${name} <${email}> ${contact.phone}\nCompany: ${company} ${contact.website} · ${contact.industry} · ${contact.city}\nEmployees ${est.input.employees} · vendors ${est.input.vendors} · payments/mo ${est.input.paymentsPerMonth} · domains ${est.input.domains} · AI systems ${est.input.aiSystems} (${est.input.aiTypes.join(", ")}) · AI spend ${est.input.aiSpend}\n\nEstimate shown:\n${summary}\nMonthly ${range(est.monthly)} · One-time ${range(est.oneTime)}${est.custom ? "\nCUSTOM — above standard limits" : ""}\n\nNotes: ${contact.notes}` });
    await sendEmail({ to: email, subject: `Your Anvi Innovate estimate (${quoteId})`, text: `Hi ${name},\n\nThanks for telling us about ${company}. Here is the indicative estimate you saw:\n\n${summary}\n\nThis excludes 18% GST. We'll reply within one business day to confirm a formal quote.\n\nReference: ${quoteId}\n— Anvi Innovate\nhttps://anviinnovate.com` });
    return { quoteId, ...est };
  }],

  ["GET", "/confirm/:token", async ({ params }) => {
    const c = await get(`CONFIRM#${params.token}`, "META");
    if (!c || c.usedAt) throw notFound("This link has expired or was already used.");
    return { orgName: c.orgName, vendorName: c.vendorName, accountTail: c.tail };
  }],

  ["POST", "/confirm/:token", async ({ event, params, body }) => {
    const ipKey = sha256(clientIp(event)).slice(0, 16);
    if ((await incr("RATE#confirm", `${ipKey}#${Math.floor(Date.now() / 3600000)}`, 3700)) > 20) throw forbidden("Too many attempts.");
    const c = await get(`CONFIRM#${params.token}`, "META");
    if (!c || c.usedAt) throw notFound("This link has expired or was already used.");
    const b = body();
    if (!["confirm", "deny"].includes(b.decision)) throw bad("invalid_decision", "Choose confirm or deny.");
    if (b.decision === "confirm" && String(b.last4 || "") !== String(c.tail || "")) {
      const tries = (c.tries || 0) + 1;
      await update(`CONFIRM#${params.token}`, "META", { tries, ...(tries >= 3 ? { usedAt: nowIso(), outcome: "locked" } : {}) });
      throw bad("last4_mismatch", tries >= 3 ? "Too many wrong attempts. Please contact the company directly." : "Those digits don't match the account we were asked to pay.");
    }
    const vendor = await get(`ORG#${c.orgId}`, `VENDOR#${c.vendorId}`);
    const stillSame = vendor && vendor.currentFp === c.fp;
    await update(`CONFIRM#${params.token}`, "META", { usedAt: nowIso(), outcome: b.decision });
    await put({ PK: `ORG#${c.orgId}`, SK: `CHANGE#${c.vendorId}#${nowIso()}#vendor`, vendorId: c.vendorId, at: nowIso(), source: "vendor_confirmation", outcome: b.decision, stillSame, note: clampStr(b.note, 300) });
    await appendAudit(c.orgId, { type: b.decision === "confirm" ? "vendor.confirmed_by_vendor" : "vendor.denied_by_vendor", actor: { system: "vendor-confirmation" }, ref: `VENDOR#${c.vendorId}`, data: { accountTail: c.tail, stillSame, note: clampStr(b.note, 300) } });
    if (b.decision === "deny") {
      if (vendor) await update(`ORG#${c.orgId}`, `VENDOR#${c.vendorId}`, { status: "blocked", blockedAt: nowIso(), blockedBy: "vendor-denial" });
      await notifyOrg(c.orgId, { roles: ["owner", "admin", "accountant", "ca"], severity: "critical", kind: "vendor_denied", title: `STOP: ${c.vendorName} says the account ending ${c.tail} is NOT theirs`, body: "The vendor denied the bank-detail change. This is likely fraud. The vendor has been blocked. Do not pay; check your mailbox for forwarding rules and inform your bank.", link: "/app/#vendors" });
    } else {
      await notifyOrg(c.orgId, { severity: "info", kind: "vendor_confirmed", title: `${c.vendorName} confirmed the account ending ${c.tail}`, body: "The vendor confirmed via the link sent to the email on record. You can now approve the change.", link: "/app/#approvals" });
    }
    return { ok: true };
  }],

  ["POST", "/billing/fixpack/order", async ({ event, body }) => {
    const b = body();
    const pack = FIX_PACKS[b.pack];
    if (!pack) throw bad("invalid_pack", "Unknown fix pack.");
    const email = clampStr(b.email, 254).toLowerCase();
    if (!isEmail(email)) throw bad("invalid_email", "Enter a valid email.");
    const domain = normalizeDomain(b.domain);
    if (!domain) throw bad("invalid_domain", "Enter the domain this is for.");
    const ipKey = sha256(clientIp(event)).slice(0, 16);
    if ((await incr("RATE#order", `${ipKey}#${Math.floor(Date.now() / 3600000)}`, 3700)) > 10) throw forbidden("Too many attempts.");
    const cfg = await config();
    if (!cfg) throw unavailable("billing_not_configured", "Online payment isn't switched on yet — email hello@anviinnovate.com and we'll invoice you.");
    const currency = String(b.currency || "INR").toUpperCase() === "USD" ? "USD" : "INR";
    const amount = currency === "USD" ? pack.usd : pack.inr;
    const amountMinor = amount * 100;
    const receipt = `fp_${randomId(8)}`;
    const order = await createOrder(cfg, { amountMinor, currency, receipt, notes: { kind: "fixpack", pack: b.pack, currency, email, domain } });
    await put({ PK: `PURCHASE#${order.id}`, SK: "META", orderId: order.id, pack: b.pack, currency, amount, amountInr: pack.inr, email, domain, status: "created", createdAt: nowIso(), GSI1PK: "PURCHASES", GSI1SK: nowIso() });
    return { orderId: order.id, keyId: cfg.keyId, currency, amount, amountMinor, amountPaise: amountMinor, name: pack.name, email };
  }],

  ["POST", "/billing/fixpack/confirm", async ({ body }) => {
    const b = body();
    const cfg = await config();
    if (!cfg) throw unavailable("billing_not_configured", "Billing not configured.");
    if (!verifyOrderPayment(cfg, { orderId: b.orderId, paymentId: b.paymentId, signature: b.signature })) throw forbidden("Payment signature check failed.");
    const p = await get(`PURCHASE#${b.orderId}`, "META");
    if (!p) throw notFound("order not found");
    await update(`PURCHASE#${b.orderId}`, "META", { status: "paid", paymentId: b.paymentId, paidAt: nowIso() });
    return { ok: true };
  }],

  ["POST", "/billing/webhook", async ({ event }) => {
    const cfg = await config();
    if (!cfg) return respond(event, 503, { ok: false });
    const raw = rawBody(event);
    const sig = event.headers?.["x-razorpay-signature"];
    if (!verifyWebhook(cfg, raw, sig)) return respond(event, 401, { ok: false });
    const eventId = event.headers?.["x-razorpay-event-id"] || sha256(raw);
    // Idempotency: skip events already processed. The marker is written AFTER processing so a
    // failed attempt is retried by Razorpay; all updates below are idempotent.
    if (await get(`WEBHOOK#${eventId}`, "META")) return { ok: true, duplicate: true };
    const evt = JSON.parse(raw);
    const sub = evt.payload?.subscription?.entity;
    if (sub?.id) {
      const map = await get(`BILLING#SUB#${sub.id}`, "META");
      const orgId = map?.orgId || sub.notes?.orgId;
      const plan = map?.plan || sub.notes?.plan;
      if (orgId && PAID_PLANS.includes(plan)) {
        const status = { "subscription.authenticated": "authenticated", "subscription.activated": "active", "subscription.charged": "active", "subscription.resumed": "active", "subscription.pending": "pending", "subscription.halted": "halted", "subscription.paused": "paused", "subscription.cancelled": "cancelled", "subscription.completed": "completed" }[evt.event];
        if (status) {
          await update(`ORG#${orgId}`, "META", { plan, planStatus: status, subscriptionId: sub.id, currentPeriodEnd: sub.current_end ? new Date(sub.current_end * 1000).toISOString() : undefined, planUpdatedAt: nowIso() }, { condition: "attribute_exists(PK)" });
          await appendAudit(orgId, { type: `billing.${evt.event}`, actor: { system: "razorpay" }, data: { plan, subscriptionId: sub.id, status } });
          if (["halted", "pending"].includes(status)) await notifyOrg(orgId, { severity: "warning", kind: "billing", title: "Payment for your Anvi plan failed", body: "Razorpay couldn't charge your payment method. Update it to keep protection active.", link: "/app/#billing" });
        }
      }
    }
    const pay = evt.payload?.payment?.entity;
    const orderId = pay?.order_id || evt.payload?.order?.entity?.id;
    if (orderId && ["payment.captured", "order.paid"].includes(evt.event)) {
      const p = await get(`PURCHASE#${orderId}`, "META");
      if (p && p.status !== "fulfilment") {
        await update(`PURCHASE#${orderId}`, "META", { status: "fulfilment", paidAt: nowIso(), paymentId: pay?.id });
        const priceLabel = p.currency === "USD" ? `$${p.amount ?? FIX_PACKS[p.pack]?.usd}` : `₹${p.amount ?? p.amountInr}`;
        await sendEmail({ to: env.notifyEmail(), subject: `PAID fix pack: ${p.pack} for ${p.domain} (${priceLabel})`, text: `Customer: ${p.email}\nDomain: ${p.domain}\nPack: ${p.pack}\nAmount: ${priceLabel}\nOrder: ${orderId}\nPayment: ${pay?.id}\n\nStart within 1 business day.` });
        await sendEmail({ to: p.email, subject: `Thanks — we've received your order for ${FIX_PACKS[p.pack]?.name}`, text: `We've received your payment for "${FIX_PACKS[p.pack]?.name}" for ${p.domain}.\n\nAn engineer will contact you within one business day to schedule the work. Reply to this email with any questions.\n\nOrder reference: ${orderId}\n— Anvi Innovate` });
      }
    }
    await put({ PK: `WEBHOOK#${eventId}`, SK: "META", event: evt.event, at: nowIso(), ttl: ttlIn(30 * 86400) });
    return { ok: true };
  }],
]);

export const handler = handle(async (event) => routes(event));
