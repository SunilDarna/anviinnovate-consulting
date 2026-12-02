import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { checkGstin, gstinCheckChar, checkPan, checkIfsc, checkAccount, checkUpi, crossCheck, normalizeDomain, normalizePhone, nameSimilarity } from "../src/lib/validate.mjs";
import { parseCsv, rowsToObjects } from "../src/lib/csv.mjs";
import { verifyHs256 } from "../src/lib/auth.mjs";
import { verifyEntries, entryHash, GENESIS } from "../src/lib/audit.mjs";
import { canonical } from "../src/lib/crypto.mjs";
import { effectivePlan } from "../src/lib/plans.mjs";

test("GSTIN checksum: known valid sample and self-generated", () => {
  assert.equal(checkGstin("27AAPFU0939F1ZV").valid, true);
  const base = "29ABCDE1234F1Z";
  const g = base + gstinCheckChar(base);
  assert.equal(checkGstin(g).valid, true);
  const wrong = base + (gstinCheckChar(base) === "A" ? "B" : "A");
  assert.deepEqual(checkGstin(wrong).issues, ["checksum"]);
  assert.equal(checkGstin("99XXXXX").valid, false);
  assert.equal(checkGstin("").present, false);
});

test("PAN, IFSC, account, UPI formats", () => {
  assert.equal(checkPan("AAPFU0939F").valid, true);
  assert.equal(checkPan("AAPFU0939F").entity, "Firm / LLP");
  assert.equal(checkPan("AAPXU0939F").valid, false);
  assert.equal(checkIfsc("HDFC0001234").valid, true);
  assert.equal(checkIfsc("HDFC1001234").valid, false);
  assert.equal(checkAccount("50100123456789").valid, true);
  assert.deepEqual(checkAccount("ABC123").issues, ["unusual_format"]);
  assert.equal(checkAccount("12").valid, false);
  assert.equal(checkUpi("acme@okhdfcbank").valid, true);
  assert.equal(checkUpi("acme@").valid, false);
});

test("GSTIN↔PAN cross-check flags mismatch", () => {
  assert.equal(crossCheck({ gstin: "27AAPFU0939F1ZV", pan: "AAPFU0939F" }).length, 0);
  assert.equal(crossCheck({ gstin: "27AAPFU0939F1ZV", pan: "BBPFU0939F" })[0].code, "GSTIN_PAN_MISMATCH");
});

test("domain normalisation rejects junk and internal names", () => {
  assert.equal(normalizeDomain("https://www.Example-Co.in/path?q=1"), "example-co.in");
  assert.equal(normalizeDomain("ceo@acme.co.in"), "acme.co.in");
  assert.equal(normalizeDomain("192.168.1.1"), null);
  assert.equal(normalizeDomain("localhost"), null);
  assert.equal(normalizeDomain("foo.internal"), null);
  assert.equal(normalizeDomain("bad_domain!.com"), null);
});

test("phone normalisation to E.164", () => {
  assert.equal(normalizePhone("98765 43210"), "+919876543210");
  assert.equal(normalizePhone("+91-98765-43210"), "+919876543210");
  assert.equal(normalizePhone("12345"), null);
});

test("name similarity ignores legal suffixes", () => {
  assert.ok(nameSimilarity("Acme Industries Pvt Ltd", "ACME INDUSTRIES PRIVATE LIMITED") > 0.9);
  assert.ok(nameSimilarity("Acme Industries", "Zenith Traders") < 0.2);
});

test("CSV parser handles quotes, embedded newlines, BOM and semicolons", () => {
  const rows = parseCsv('﻿Name,Note\r\n"Acme, Ltd","line1\nline2"\r\n"Say ""hi""",x\n');
  assert.deepEqual(rows, [["Name", "Note"], ["Acme, Ltd", "line1\nline2"], ['Say "hi"', "x"]]);
  assert.deepEqual(parseCsv("a;b\n1;2"), [["a", "b"], ["1", "2"]]);
  const r = rowsToObjects([["Report"], ["Vendor Name", "IFSC Code", "Account Number"], ["Acme", "HDFC0001234", "123456789"]], { name: ["vendor name"], ifsc: ["ifsc"], account: ["account number"] }, { required: ["name"] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.items[0], { name: "Acme", ifsc: "HDFC0001234", account: "123456789" });
});

test("HS256 session verification", () => {
  const key = "test-key";
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const h = enc({ alg: "HS256", typ: "JWT" });
  const p = enc({ sub: "USER#1", iss: "anviinnovate", exp: Math.floor(Date.now() / 1000) + 60 });
  const s = createHmac("sha256", key).update(`${h}.${p}`).digest("base64url");
  assert.equal(verifyHs256(`${h}.${p}.${s}`, key).sub, "USER#1");
  assert.equal(verifyHs256(`${h}.${p}.${s}x`, key), null);
  assert.equal(verifyHs256(`${h}.${p}.${s}`, "other"), null);
  const pe = enc({ sub: "USER#1", iss: "anviinnovate", exp: 1 });
  const se = createHmac("sha256", key).update(`${h}.${pe}`).digest("base64url");
  assert.equal(verifyHs256(`${h}.${pe}.${se}`, key), null);
  const hn = enc({ alg: "none" });
  assert.equal(verifyHs256(`${hn}.${p}.`, key), null);
});

test("audit chain verification detects edits, deletions and reordering", () => {
  const entries = [];
  let prev = GENESIS;
  for (let i = 1; i <= 4; i++) {
    const body = { seq: i, at: `2026-12-0${i}T00:00:00.000Z`, type: "t", actor: { system: "x" }, ref: null, data: { n: i } };
    const hash = entryHash(prev, body);
    entries.push({ ...body, prevHash: prev, hash });
    prev = hash;
  }
  assert.equal(verifyEntries(entries).ok, true);
  const edited = structuredClone(entries); edited[1].data.n = 99;
  assert.equal(verifyEntries(edited).brokenAt, 2);
  const deleted = entries.filter((_, i) => i !== 2);
  assert.equal(verifyEntries(deleted).ok, false);
  const swapped = [entries[0], entries[2], entries[1], entries[3]];
  assert.equal(verifyEntries(swapped).ok, false);
});

test("canonical JSON is key-order independent", () => {
  assert.equal(canonical({ b: 1, a: [2, { d: 1, c: 2 }] }), canonical({ a: [2, { c: 2, d: 1 }], b: 1 }));
});

test("effective plan respects trial expiry and subscription status", () => {
  const now = Date.parse("2026-12-10");
  assert.equal(effectivePlan({ trialEndsAt: "2026-12-20" }, now), "trial");
  assert.equal(effectivePlan({ trialEndsAt: "2026-12-01" }, now), "free");
  assert.equal(effectivePlan({ plan: "pv_growth", planStatus: "active", trialEndsAt: "2026-12-01" }, now), "pv_growth");
  assert.equal(effectivePlan({ plan: "pv_growth", planStatus: "cancelled" }, now), "free");
});
