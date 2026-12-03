// Quote estimator. Prices live only here (server-side) — the public website never
// shows a price list; a visitor describes their business and gets an indicative
// estimate, which is also stored as a lead for a formal quote.
import { PLANS } from "./plans.mjs";
import { FIX_PACKS } from "./razorpay.mjs";

const ENUMS = {
  interest: ["shield", "ai", "both"],
  employees: ["1-10", "11-50", "51-200", "201-1000", "1000+"],
  vendors: ["0-100", "101-500", "501-3000", "3000+"],
  paymentsPerMonth: ["0-50", "51-300", "301-1500", "1500+"],
  domains: ["1", "2-5", "6+"],
  aiSystems: ["0", "1", "2-3", "4-10", "10+"],
  aiSpend: ["unknown", "<50k", "50k-5L", "5L-25L", "25L+"],
};
const SHIELD_NEEDS = ["pay_verify", "watch", "fix_dmarc", "fix_cloudflare", "fix_workspace"];
const AI_TYPES = ["chatbot", "rag", "agents", "mcp", "ml_models"];
const AI_NEEDS = ["security_scan", "evidence_pack", "value_audit", "evals", "cost_audit", "data_readiness", "retainer"];
const FIX_KEY = { fix_dmarc: "dmarc", fix_cloudflare: "cloudflare", fix_workspace: "workspace" };

const pick = (v, list, dflt) => (list.includes(v) ? v : dflt);
const pickMany = (v, list) => (Array.isArray(v) ? [...new Set(v.filter((x) => list.includes(x)))] : []);

export function normalizeQuoteInput(b = {}) {
  const out = {};
  for (const [k, list] of Object.entries(ENUMS)) out[k] = pick(b[k], list, list[0]);
  out.shieldNeeds = pickMany(b.shieldNeeds, SHIELD_NEEDS);
  out.aiTypes = pickMany(b.aiTypes, AI_TYPES);
  out.aiNeeds = pickMany(b.aiNeeds, AI_NEEDS);
  if (out.interest !== "ai" && !out.shieldNeeds.length) out.shieldNeeds = ["pay_verify"];
  if (out.interest !== "shield" && !out.aiNeeds.length) out.aiNeeds = ["security_scan"];
  if (out.interest === "shield") { out.aiNeeds = []; out.aiTypes = []; }
  if (out.interest === "ai") out.shieldNeeds = [];
  return out;
}

const L = (n) => n * 100000;

function shieldLines(q) {
  const lines = [];
  const pv = q.shieldNeeds.includes("pay_verify"), watch = q.shieldNeeds.includes("watch");
  const custom = q.vendors === "3000+" || q.domains === "6+" || q.paymentsPerMonth === "1500+";
  const pvPlan = q.vendors === "0-100" && q.paymentsPerMonth !== "301-1500" ? "pv_starter" : q.vendors === "501-3000" ? "pv_pro" : "pv_growth";
  const watchPlan = q.domains === "1" ? "watch_starter" : "watch_business";
  if (custom && (pv || watch)) {
    lines.push({ item: "Business Shield — enterprise plan", detail: "Above our standard limits (vendors, domains or payment volume)", monthly: [PLANS.pv_pro.inr, PLANS.pv_pro.inr * 2.5], custom: true });
  } else if (pv && watch) {
    const sum = PLANS[pvPlan].inr + PLANS[watchPlan].inr;
    if (pvPlan !== "pv_pro" && PLANS.shield.inr <= sum)
      lines.push({ item: "Business Shield (Pay Verify + Watch)", detail: `Up to ${PLANS.shield.domains} domains, ${PLANS.shield.vendors} vendors, ${PLANS.shield.members} team members`, monthly: [PLANS.shield.inr, PLANS.shield.inr] });
    else {
      lines.push({ item: PLANS[pvPlan].name, detail: `Up to ${PLANS[pvPlan].vendors} vendors`, monthly: [PLANS[pvPlan].inr, PLANS[pvPlan].inr] });
      lines.push({ item: PLANS[watchPlan].name, detail: `Up to ${PLANS[watchPlan].domains} domain(s), daily monitoring`, monthly: [PLANS[watchPlan].inr, PLANS[watchPlan].inr] });
    }
  } else if (pv) {
    lines.push({ item: PLANS[pvPlan].name, detail: `Up to ${PLANS[pvPlan].vendors} vendors, ${PLANS[pvPlan].members} team members`, monthly: [PLANS[pvPlan].inr, PLANS[pvPlan].inr] });
  } else if (watch) {
    lines.push({ item: PLANS[watchPlan].name, detail: `Up to ${PLANS[watchPlan].domains} domain(s), daily monitoring and alerts`, monthly: [PLANS[watchPlan].inr, PLANS[watchPlan].inr] });
  }
  for (const n of q.shieldNeeds.filter((x) => FIX_KEY[x])) {
    const p = FIX_PACKS[FIX_KEY[n]];
    lines.push({ item: p.name, detail: "One-time setup, done for you", oneTime: [p.inr, p.inr] });
  }
  return lines;
}

function aiLines(q) {
  const lines = [];
  const n = q.aiSystems;
  const many = ["2-3", "4-10", "10+"].includes(n), large = ["4-10", "10+"].includes(n);
  const agentic = q.aiTypes.includes("agents") || q.aiTypes.includes("mcp");
  for (const need of q.aiNeeds) {
    if (need === "security_scan") {
      const r = agentic ? [L(3), L(5)] : q.aiTypes.includes("rag") || many ? [L(1.5), L(2.5)] : [75000, 75000];
      lines.push({ item: "CERT-In AI audit readiness scan", detail: agentic ? "Agents / MCP in scope · 2–3 weeks" : "2 weeks", oneTime: large ? [r[0] * 1.5, r[1] * 2] : r });
    }
    if (need === "evidence_pack") lines.push({ item: "AI-BOM & pre-audit evidence pack", detail: "CERT-In, DPDP, ISO 42001 · 3–4 weeks", oneTime: large ? [L(6), L(8)] : many ? [L(4), L(6)] : [L(3), L(4)] });
    if (need === "value_audit") lines.push({ item: "AI Value Audit", detail: "2 weeks", oneTime: large ? [L(2.5), L(3)] : [L(1.5), L(2.5)] });
    if (need === "evals") { lines.push({ item: "Accuracy & evaluation harness — setup", detail: "Wired into your release process", oneTime: [L(2), L(3)] }); lines.push({ item: "Evaluation runs & upkeep", monthly: many ? [L(1), L(1.5)] : [75000, L(1)] }); }
    if (need === "cost_audit") lines.push({ item: "AI cost audit", detail: "Base fee, plus 20% of first-year measured savings", oneTime: [L(1), L(1)] });
    if (need === "data_readiness") lines.push({ item: "Data & RAG readiness review", detail: "2–3 weeks", oneTime: large ? [L(3), L(4)] : [L(2), L(3)] });
    if (need === "retainer") lines.push({ item: "Managed AI Assurance retainer", monthly: large ? [L(3), L(4)] : many ? [L(2), L(3)] : [L(1.5), L(2)] });
  }
  return lines;
}

export function estimateQuote(input) {
  const q = normalizeQuoteInput(input);
  const lines = [...(q.interest !== "ai" ? shieldLines(q) : []), ...(q.interest !== "shield" ? aiLines(q) : [])];
  const sum = (k) => lines.reduce((a, l) => (l[k] ? [a[0] + l[k][0], a[1] + l[k][1]] : a), [0, 0]).map(Math.round);
  const monthly = sum("monthly"), oneTime = sum("oneTime");
  return {
    input: q,
    lines: lines.map((l) => ({ ...l, monthly: l.monthly?.map(Math.round), oneTime: l.oneTime?.map(Math.round) })),
    monthly, oneTime,
    custom: lines.some((l) => l.custom),
    notes: ["Indicative estimate, exclusive of 18% GST.", "We confirm a formal quote after a short call about your setup."],
  };
}
