// Plans and entitlements. Prices are in paise (INR) for Razorpay; the plan IDs that
// Razorpay assigns live in SSM (/anvi/trust/razorpay_plans) so prices can change without a deploy.
export const PLANS = {
  free:           { name: "Free",                 inr: 0,      domains: 1,  dailyScan: false, deepScan: false, vendors: 0,    payVerify: false, whatsapp: false, members: 2 },
  trial:          { name: "Trial (14 days)",      inr: 0,      domains: 3,  dailyScan: true,  deepScan: true,  vendors: 100,  payVerify: true,  whatsapp: true,  members: 5 },
  watch_starter:  { name: "Watch Starter",        inr: 999,    domains: 1,  dailyScan: true,  deepScan: true,  vendors: 0,    payVerify: false, whatsapp: true,  members: 3 },
  watch_business: { name: "Watch Business",       inr: 2499,   domains: 5,  dailyScan: true,  deepScan: true,  vendors: 0,    payVerify: false, whatsapp: true,  members: 10 },
  pv_starter:     { name: "Pay Verify Starter",   inr: 1499,   domains: 1,  dailyScan: false, deepScan: false, vendors: 100,  payVerify: true,  whatsapp: true,  members: 5 },
  pv_growth:      { name: "Pay Verify Growth",    inr: 4999,   domains: 1,  dailyScan: true,  deepScan: true,  vendors: 500,  payVerify: true,  whatsapp: true,  members: 15 },
  pv_pro:         { name: "Pay Verify Pro",       inr: 9999,   domains: 3,  dailyScan: true,  deepScan: true,  vendors: 3000, payVerify: true,  whatsapp: true,  members: 50 },
  shield:         { name: "Business Shield",      inr: 5999,   domains: 5,  dailyScan: true,  deepScan: true,  vendors: 500,  payVerify: true,  whatsapp: true,  members: 15 },
};
export const PAID_PLANS = Object.keys(PLANS).filter((k) => PLANS[k].inr > 0);
export const TRIAL_DAYS = 14;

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
