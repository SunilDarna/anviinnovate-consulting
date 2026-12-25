// Plans and entitlements. Prices are in major units (INR or USD) for Razorpay; the plan IDs
// live in SSM (/anvi/trust/razorpay) keyed by `<plan>_<CURRENCY>` (or `<plan>` for INR).
export const CURRENCIES = ["INR", "USD"];
export const PLANS = {
  free:              { name: "Free",                 inr: 0,      usd: 0,   domains: 1,  dailyScan: false, deepScan: false, vendors: 0,    payVerify: false, whatsapp: false, members: 2 },
  trial:             { name: "Trial (14 days)",      inr: 0,      usd: 0,   domains: 3,  dailyScan: true,  deepScan: true,  vendors: 100,  payVerify: true,  whatsapp: true,  members: 5 },
  watch_starter:     { name: "Watch Starter",        inr: 999,    usd: 29,  domains: 1,  dailyScan: true,  deepScan: true,  vendors: 0,    payVerify: false, whatsapp: true,  members: 3 },
  watch_business:    { name: "Watch Business",       inr: 2499,   usd: 99,  domains: 5,  dailyScan: true,  deepScan: true,  vendors: 0,    payVerify: false, whatsapp: true,  members: 10 },
  pv_starter:        { name: "Pay Verify Starter",   inr: 1499,   usd: 49,  domains: 1,  dailyScan: false, deepScan: false, vendors: 100,  payVerify: true,  whatsapp: true,  members: 5 },
  pv_growth:         { name: "Pay Verify Growth",    inr: 4999,   usd: 149, domains: 1,  dailyScan: true,  deepScan: true,  vendors: 500,  payVerify: true,  whatsapp: true,  members: 15 },
  pv_pro:            { name: "Pay Verify Pro",       inr: 9999,   usd: 249, domains: 3,  dailyScan: true,  deepScan: true,  vendors: 3000, payVerify: true,  whatsapp: true,  members: 50 },
  aegisgate_starter: { name: "AegisGate Starter",    inr: 2499,   usd: 99,  domains: 1,  dailyScan: true,  deepScan: true,  vendors: 0,    payVerify: false, whatsapp: true,  members: 5 },
  shield:            { name: "Business Shield",      inr: 5999,   usd: 299, domains: 5,  dailyScan: true,  deepScan: true,  vendors: 500,  payVerify: true,  whatsapp: true,  members: 15 },
  dual_gate:         { name: "Dual-Gate Business",   inr: 5999,   usd: 299, domains: 5,  dailyScan: true,  deepScan: true,  vendors: 500,  payVerify: true,  whatsapp: true,  members: 25 },
};
export const PAID_PLANS = Object.keys(PLANS).filter((k) => PLANS[k].inr > 0);
export const TRIAL_DAYS = 14;

export function normalizeCurrency(c) {
  const up = String(c || "INR").toUpperCase();
  return CURRENCIES.includes(up) ? up : "INR";
}

export function planPrice(planKey, currency = "INR") {
  const p = PLANS[planKey];
  if (!p) return 0;
  return normalizeCurrency(currency) === "USD" ? p.usd : p.inr;
}

/** Effective plan for an org, accounting for trial expiry and subscription state. */
export function effectivePlan(org, now = Date.now()) {
  if (!org) return "free";
  if (org.plan && PAID_PLANS.includes(org.plan) && ["active", "authenticated", "pending"].includes(org.planStatus)) return org.plan;
  if (org.trialEndsAt && Date.parse(org.trialEndsAt) > now) return "trial";
  return "free";
}

// What an org may use. The plan price stays server-side: plans are quoted per business.
export function entitlements(org, now) {
  const plan = effectivePlan(org, now);
  const { inr, ...limits } = PLANS[plan];
  return { plan, ...limits };
}
