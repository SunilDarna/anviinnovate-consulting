import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVendorCsv, parseTallyXml, planImport, vendorKey, offlineChecks, parseRunCsv, screenRun, parseStatementCsv, extractCounterparty, reviewStatement, recoveryPack, parseAmount } from "../src/lib/pv.mjs";

const fp = (acct) => (acct ? `fp_${acct}` : null);

test("vendor CSV import maps common headers", () => {
  const r = parseVendorCsv("Party Name,GSTIN/UIN,IFSC Code,Bank Account,Email ID,Mobile\nAcme Industries,27AAPFU0939F1ZV,HDFC0001234,50100 1234 5678,AP@ACME.IN,9876543210\n");
  assert.equal(r.ok, true);
  assert.deepEqual(r.vendors[0], { code: "", name: "Acme Industries", gstin: "27AAPFU0939F1ZV", pan: "", ifsc: "HDFC0001234", account: "501001234567 8".replace(" ", ""), upi: "", email: "ap@acme.in", phone: "+919876543210" });
  assert.equal(parseVendorCsv("foo,bar\n1,2").ok, false);
});

test("Tally ledger XML import reads creditors and bank details", () => {
  const xml = `<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA>
    <TALLYMESSAGE><LEDGER NAME="Acme Industries" RESERVEDNAME=""><PARENT>Sundry Creditors</PARENT><PARTYGSTIN>27AAPFU0939F1ZV</PARTYGSTIN><INCOMETAXNUMBER>AAPFU0939F</INCOMETAXNUMBER><EMAIL>ap@acme.in</EMAIL>
      <PAYMENTDETAILS.LIST><IFSCODE>HDFC0001234</IFSCODE><ACCOUNTNUMBER>50100123456789</ACCOUNTNUMBER></PAYMENTDETAILS.LIST></LEDGER></TALLYMESSAGE>
    <TALLYMESSAGE><LEDGER NAME="Cash"><PARENT>Cash-in-Hand</PARENT></LEDGER></TALLYMESSAGE>
  </REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
  const r = parseTallyXml(xml);
  assert.equal(r.ok, true);
  assert.equal(r.vendors.length, 1);
  assert.equal(r.vendors[0].account, "50100123456789");
  assert.equal(r.vendors[0].pan, "AAPFU0939F");
  assert.equal(parseTallyXml("<x><y/></x>").ok, false);
});

test("vendor key prefers GSTIN, then PAN, code, name", () => {
  assert.equal(vendorKey({ gstin: "27AAPFU0939F1ZV", name: "x" }), "G:27AAPFU0939F1ZV");
  assert.equal(vendorKey({ gstin: "bad", pan: "AAPFU0939F", name: "x" }), "P:AAPFU0939F");
  assert.equal(vendorKey({ name: "Acme Pvt Ltd" }), "N:ACME");
});

test("offline checks catch bad GSTIN, PAN mismatch and missing IFSC", () => {
  const codes = offlineChecks({ gstin: "27AAPFU0939F1ZA", pan: "BBPFU0939F", account: "50100123456789", ifsc: "" }).map((i) => i.code);
  assert.ok(codes.includes("GSTIN_INVALID"));
  assert.ok(codes.includes("IFSC_MISSING"));
  const codes2 = offlineChecks({ gstin: "27AAPFU0939F1ZV", pan: "BBPFU0939F", account: "50100123456789", ifsc: "HDFC0001234" }).map((i) => i.code);
  assert.ok(codes2.includes("GSTIN_PAN_MISMATCH"));
});

test("import planning detects bank changes and shared accounts", () => {
  const existing = [
    { key: "G:27AAPFU0939F1ZV", name: "Acme", currentFp: fp("111"), email: "a@acme.in" },
    { key: "N:ZENITH", name: "Zenith", currentFp: fp("222") },
  ];
  const incoming = [
    { name: "Acme", gstin: "27AAPFU0939F1ZV", account: "999", fp: fp("999"), email: "a@acme.in" },
    { name: "Zenith", account: "222", fp: fp("222") },
    { name: "Newco", account: "999", fp: fp("999") },
  ];
  const plan = planImport(existing, incoming);
  assert.equal(plan.changes.length, 1);
  assert.deepEqual(plan.changes[0].fields, ["bank_account"]);
  assert.equal(plan.same.length, 1);
  assert.equal(plan.creates.length, 1);
  assert.equal(plan.sharedAccounts.length, 1);
  assert.deepEqual(plan.sharedAccounts[0].vendors.sort(), ["Acme", "Newco"]);
});

test("payment-run screening flags unknown, changed, mismatched and large payments", () => {
  const vendors = [
    { id: "v1", name: "Acme Industries", status: "verified", verifiedFp: fp("111"), currentFp: fp("111") },
    { id: "v2", name: "Zenith Traders", status: "changed", verifiedFp: fp("222"), currentFp: fp("333") },
    { id: "v3", name: "Baseline Co", status: "baseline", verifiedFp: null, currentFp: fp("444"), baselineFp: fp("444") },
  ];
  const run = parseRunCsv("Beneficiary Name,Account Number,IFSC,Amount\nAcme Industries,111,HDFC0001234,\"12,000\"\nZenith Traders,333,ICIC0001234,5000\nUnknown Person,555,SBIN0001234,75000\nWrong Name,111,HDFC0001234,100\nBaseline Co,444,UTIB0001234,10\n");
  assert.equal(run.ok, true);
  const lines = run.lines.map((l) => ({ ...l, fp: fp(l.account) }));
  const r = screenRun(lines, vendors, { approvalThreshold: 50000 });
  const codes = (n) => r.lines[n].flags.map((f) => f.code);
  assert.deepEqual(codes(0), []);
  assert.ok(codes(1).includes("CHANGED_ACCOUNT"));
  assert.ok(codes(2).includes("UNKNOWN_PAYEE") && codes(2).includes("ABOVE_THRESHOLD"));
  assert.ok(codes(3).includes("NAME_MISMATCH"));
  assert.ok(codes(4).includes("UNVERIFIED_VENDOR"));
  assert.equal(r.summary.needsApproval, true);
  assert.equal(r.summary.total, 92110);
});

test("amount parsing handles rupee formats", () => {
  assert.equal(parseAmount("₹1,23,456.50"), 123456.5);
  assert.equal(parseAmount("Rs. 500"), 500);
  assert.equal(parseAmount("abc"), 0);
});

test("statement narration parsing for common Indian formats", () => {
  const a = extractCounterparty("NEFT/N123456789/ACME INDUSTRIES/HDFC0001234/XXXXXX6789");
  assert.equal(a.mode, "NEFT");
  assert.equal(a.ifsc, "HDFC0001234");
  assert.equal(a.accountTail, "6789");
  assert.equal(a.name, "ACME INDUSTRIES");
  const u = extractCounterparty("UPI/412345678901/Payment/ravi.k@okaxis/AXIS BANK");
  assert.equal(u.mode, "UPI");
  assert.equal(u.upi, "ravi.k@okaxis");
});

test("statement review flags large debits to unverified payees", () => {
  const st = parseStatementCsv("Date,Narration,Chq/Ref No,Withdrawal Amt,Deposit Amt\n01/12/26,NEFT/N1/ACME INDUSTRIES/HDFC0001234/XXXX6789,R1,25000,\n02/12/26,IMPS/9999/UNKNOWN TRADERS/SBIN0001234/XXXX1111,R2,480000,\n03/12/26,SALARY CREDIT,R3,,100000\n");
  assert.equal(st.ok, true);
  assert.equal(st.debits.length, 2);
  const vendors = [{ id: "v1", name: "Acme Industries", status: "verified", accountTail: "6789", ifsc: "HDFC0001234" }];
  const r = reviewStatement(st.debits, vendors, { alertThreshold: 10000 });
  assert.equal(r[0].vendorId, "v1");
  assert.equal(r[0].suspicious, false);
  assert.equal(r[1].suspicious, true);
  const r2 = reviewStatement(st.debits, [{ ...vendors[0], status: "baseline" }], { alertThreshold: 10000 });
  assert.equal(r2[0].suspicious, false, "baseline vendors are not flagged");
  const r3 = reviewStatement(st.debits, [{ ...vendors[0], status: "changed" }], { alertThreshold: 10000 });
  assert.equal(r3[0].suspicious, true, "changed vendors are flagged");
});

test("recovery pack contains helpline steps and transaction details", () => {
  const p = recoveryPack({ org: { name: "Demo Pvt Ltd" }, debit: { amount: 480000, date: "02/12/26", ref: "R2", narration: "IMPS/...", counterparty: { mode: "IMPS", accountTail: "1111" } }, reporter: { email: "o@demo.in" } });
  assert.ok(p.urgent[0].includes("1930"));
  assert.ok(p.complaint.join("\n").includes("₹4,80,000"));
  assert.ok(p.bankLetter.join("\n").includes("recall"));
});
