import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateQuote, normalizeQuoteInput } from "../src/lib/quote.mjs";

test("small business, Pay Verify only → starter plan", () => {
  const e = estimateQuote({ interest: "shield", vendors: "0-100", shieldNeeds: ["pay_verify"] });
  assert.equal(e.lines.length, 1);
  assert.match(e.lines[0].item, /Starter/);
  assert.deepEqual(e.monthly, [1499, 1499]);
  assert.deepEqual(e.oneTime, [0, 0]);
});

test("Pay Verify + Watch within limits → Business Shield bundle, plus fix pack", () => {
  const e = estimateQuote({ interest: "shield", vendors: "101-500", domains: "2-5", shieldNeeds: ["pay_verify", "watch", "fix_dmarc"] });
  assert.match(e.lines[0].item, /Business Shield/);
  assert.deepEqual(e.monthly, [5999, 5999]);
  assert.deepEqual(e.oneTime, [9999, 9999]);
});

test("large vendor base → custom enterprise line", () => {
  const e = estimateQuote({ interest: "shield", vendors: "3000+", shieldNeeds: ["pay_verify"] });
  assert.equal(e.custom, true);
});

test("AI agents scan priced at agentic tier; shield needs dropped for ai-only", () => {
  const e = estimateQuote({ interest: "ai", aiSystems: "1", aiTypes: ["agents"], aiNeeds: ["security_scan"], shieldNeeds: ["pay_verify"] });
  assert.equal(e.lines.length, 1);
  assert.deepEqual(e.oneTime, [300000, 500000]);
  assert.deepEqual(e.monthly, [0, 0]);
});

test("invalid input is normalised to safe defaults", () => {
  const q = normalizeQuoteInput({ interest: "x", vendors: "9", aiNeeds: ["hack"], shieldNeeds: "pay_verify" });
  assert.equal(q.interest, "shield");
  assert.deepEqual(q.shieldNeeds, ["pay_verify"]);
  assert.deepEqual(q.aiNeeds, []);
});
