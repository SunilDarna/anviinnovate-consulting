// Billing (authenticated): subscribe, confirm checkout, cancel, status.
import { bad, forbidden, unavailable } from "../lib/http.mjs";
import { put, update, nowIso } from "../lib/db.mjs";
import { authorize } from "../lib/orgs.mjs";
import { PLANS, PAID_PLANS, entitlements, normalizeCurrency, planPrice } from "../lib/plans.mjs";
import { appendAudit } from "../lib/audit.mjs";
import { config, createSubscription, cancelSubscription, verifySubscriptionPayment, resolvePlanId } from "../lib/razorpay.mjs";

export const billingRoutes = [
  ["GET", "/orgs/:orgId/billing", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "view");
    const cfg = await config();
    return {
      configured: !!cfg, keyId: cfg?.keyId || null,
      plan: org.plan, planStatus: org.planStatus, subscriptionId: org.subscriptionId || null, currentPeriodEnd: org.currentPeriodEnd || null,
      trialEndsAt: org.trialEndsAt, entitlements: entitlements(org),
      // Prices are quoted per business, so plan prices are never sent to the browser.
      plans: Object.fromEntries(PAID_PLANS.map((k) => { const { inr, usd, ...plan } = PLANS[k]; return [k, { ...plan, available: !!(cfg?.plans?.[k] || cfg?.plans?.[`${k}_INR`] || cfg?.plans?.[`${k}_USD`]), currencies: { INR: !!resolvePlanId(cfg, k, "INR"), USD: !!resolvePlanId(cfg, k, "USD") } }]; })),
    };
  }],

  ["POST", "/orgs/:orgId/billing/subscribe", async ({ user, params, body }) => {
    const { org } = await authorize(user, params.orgId, "manageOrg");
    const b = body();
    const plan = b.plan;
    const currency = normalizeCurrency(b.currency);
    if (!PAID_PLANS.includes(plan)) throw bad("invalid_plan", "Unknown plan.");
    const cfg = await config();
    const planId = resolvePlanId(cfg, plan, currency);
    if (!planId) throw unavailable("billing_not_configured", "Online payment isn't switched on yet. Email hello@anviinnovate.com and we'll invoice you.");
    if (org.subscriptionId && ["active", "authenticated", "pending"].includes(org.planStatus)) throw forbidden("You already have an active subscription. Cancel it before switching plans, or contact us to change it.");
    const sub = await createSubscription(cfg, { planId, notes: { orgId: org.orgId, plan, currency, by: user.email } });
    await put({ PK: `BILLING#SUB#${sub.id}`, SK: "META", subscriptionId: sub.id, orgId: org.orgId, plan, currency, createdAt: nowIso(), createdBy: user.sub });
    await update(`ORG#${org.orgId}`, "META", { pendingPlan: plan, pendingCurrency: currency, pendingSubscriptionId: sub.id });
    await appendAudit(org.orgId, { type: "billing.subscription_created", actor: user, data: { plan, currency, subscriptionId: sub.id } });
    const amount = planPrice(plan, currency);
    return { subscriptionId: sub.id, keyId: cfg.keyId, plan, currency, name: PLANS[plan].name, amount, amountInr: PLANS[plan].inr, email: user.email };
  }],

  // Called by the browser after Razorpay Checkout succeeds. Webhooks remain the source of truth.
  ["POST", "/orgs/:orgId/billing/confirm", async ({ user, params, body }) => {
    const { org } = await authorize(user, params.orgId, "manageOrg");
    const b = body();
    const cfg = await config();
    if (!cfg) throw unavailable("billing_not_configured", "Billing not configured.");
    if (b.subscriptionId !== org.pendingSubscriptionId) throw bad("unknown_subscription", "Subscription does not belong to this organisation.");
    if (!verifySubscriptionPayment(cfg, { paymentId: b.paymentId, subscriptionId: b.subscriptionId, signature: b.signature })) throw forbidden("Payment signature check failed.");
    await update(`ORG#${org.orgId}`, "META", { plan: org.pendingPlan, planStatus: "authenticated", subscriptionId: b.subscriptionId, pendingPlan: undefined, pendingSubscriptionId: undefined, planUpdatedAt: nowIso() });
    await appendAudit(org.orgId, { type: "billing.checkout_completed", actor: user, data: { plan: org.pendingPlan, subscriptionId: b.subscriptionId, paymentId: b.paymentId } });
    return { ok: true, plan: org.pendingPlan };
  }],

  ["POST", "/orgs/:orgId/billing/cancel", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "manageOrg");
    const cfg = await config();
    if (!cfg || !org.subscriptionId) throw bad("no_subscription", "There's no active subscription.");
    await cancelSubscription(cfg, org.subscriptionId);
    await update(`ORG#${org.orgId}`, "META", { cancelAtPeriodEnd: true });
    await appendAudit(org.orgId, { type: "billing.cancel_requested", actor: user, data: { subscriptionId: org.subscriptionId } });
    return { ok: true, message: "Your plan stays active until the end of the current billing period." };
  }],
];
