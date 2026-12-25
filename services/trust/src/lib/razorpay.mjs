// Razorpay client (subscriptions, orders, signatures). Config in SSM `${prefix}/razorpay`:
// { "keyId": "rzp_live_...", "keySecret": "...", "webhookSecret": "...",
//   "plans": { "watch_starter": "plan_...", "watch_business": "plan_...", "pv_starter": "plan_...", "pv_growth": "plan_...", "pv_pro": "plan_...", "shield": "plan_..." } }
import { createHmac, timingSafeEqual } from "node:crypto";
import { env, jsonParam } from "./config.mjs";

export const FIX_PACKS = {
  dmarc: { name: "DMARC to reject in 30 days", inr: 9999, usd: 499, desc: "We move your domain from no/monitor DMARC to enforced p=reject without breaking legitimate email." },
  cloudflare: { name: "Website shield setup (Cloudflare WAF & bots)", inr: 14999, usd: 799, desc: "We put your website behind Cloudflare with WAF, bot protection and security headers." },
  workspace: { name: "Microsoft 365 / Google Workspace hardening", inr: 19999, usd: 1499, desc: "MFA everywhere, mailbox forwarding-rule alerts, impersonation protection and admin hygiene." },
};

export function resolvePlanId(cfg, plan, currency = "INR") {
  const cur = String(currency || "INR").toUpperCase();
  return cfg?.plans?.[`${plan}_${cur}`] || (cur === "INR" ? cfg?.plans?.[plan] : null) || null;
}

export async function config() {
  const c = await jsonParam(`${env.prefix()}/razorpay`);
  return c?.keyId && c?.keySecret ? c : null;
}

async function call(cfg, method, path, body) {
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: { authorization: `Basic ${Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString("base64")}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(j?.error?.description || `Razorpay HTTP ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return j;
}

export const createSubscription = (cfg, { planId, notes }) =>
  call(cfg, "POST", "/subscriptions", { plan_id: planId, total_count: 120, quantity: 1, customer_notify: 1, notes });
export const cancelSubscription = (cfg, id) => call(cfg, "POST", `/subscriptions/${id}/cancel`, { cancel_at_cycle_end: 1 });
export const createOrder = (cfg, { amountMinor, amountPaise, currency = "INR", receipt, notes }) =>
  call(cfg, "POST", "/orders", { amount: amountMinor ?? amountPaise, currency: String(currency || "INR").toUpperCase(), receipt, notes });

const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};
export const hmacHex = (secret, data) => createHmac("sha256", secret).update(data).digest("hex");

/** Checkout signature for subscriptions: HMAC(payment_id|subscription_id). */
export const verifySubscriptionPayment = (cfg, { paymentId, subscriptionId, signature }) =>
  safeEq(hmacHex(cfg.keySecret, `${paymentId}|${subscriptionId}`), signature);
/** Checkout signature for orders: HMAC(order_id|payment_id). */
export const verifyOrderPayment = (cfg, { orderId, paymentId, signature }) =>
  safeEq(hmacHex(cfg.keySecret, `${orderId}|${paymentId}`), signature);
/** Webhook signature: HMAC(raw body) with the webhook secret. */
export const verifyWebhook = (cfg, rawBody, signature) => !!cfg.webhookSecret && !!signature && safeEq(hmacHex(cfg.webhookSecret, rawBody), signature);
