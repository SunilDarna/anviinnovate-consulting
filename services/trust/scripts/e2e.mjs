// End-to-end smoke test against a deployed Anvi Trust API.
// Mints a 15-minute session for a synthetic test user (needs AWS access to the session key),
// runs the main workflows, verifies results, then deletes every item it created.
//
//   AWS_PROFILE=... node scripts/e2e.mjs [https://trust-api.anviinnovate.com]
import { createHmac } from "node:crypto";
import { SSMClient, GetParameterCommand } from "@aws-sdk/client-ssm";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand, BatchWriteCommand } from "@aws-sdk/lib-dynamodb";

const BASE = process.argv[2] || "https://trust-api.anviinnovate.com";
const SUB = `USER#e2e-${Date.now()}`;
const EMAIL = "e2e-test@anviinnovate.com";
const ORIGIN = "https://anviinnovate.com";

const key = (await new SSMClient({ region: "us-east-1" }).send(new GetParameterCommand({ Name: "/anviinnovate/auth/session_jwt_secret", WithDecryption: true }))).Parameter.Value;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const h = b64({ alg: "HS256", typ: "JWT" });
const p = b64({ sub: SUB, email: EMAIL, name: "E2E Test", iss: "anviinnovate", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 900 });
const jwt = `${h}.${p}.${createHmac("sha256", key).update(`${h}.${p}`).digest("base64url")}`;

let pass = 0, fail = 0;
const ok = (cond, label, extra = "") => { if (cond) { pass++; console.log(`  ✔ ${label}`); } else { fail++; console.log(`  ✘ ${label} ${extra}`); } };
async function call(method, path, body, { auth = true } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method, headers: { origin: ORIGIN, ...(auth ? { cookie: `anvi_session=${jwt}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

let orgId;
try {
  console.log("Account & org");
  let r = await call("GET", "/me", null, { auth: false });
  ok(r.status === 401, "unauthenticated /me is 401");
  r = await call("GET", "/me");
  ok(r.status === 200 && r.data.user.sub === SUB, "/me returns the session user");
  r = await call("POST", "/orgs", { name: "E2E Test Traders", gstin: "27AAPFU0939F1ZV" });
  ok(r.status === 200 && r.data.org.entitlements.plan === "trial", "org created on trial", JSON.stringify(r.data).slice(0, 200));
  orgId = r.data.org.orgId;

  console.log("Pay Verify — vendors");
  const v1 = "Vendor Name,GSTIN,IFSC Code,Account Number,Email\nAcme Industries,27AAPFU0939F1ZV,HDFC0000001,50100123456789,ap@acme.example\nZenith Traders,,ICIC0000001,000401000123,accounts@zenith.example\n";
  r = await call("POST", `/orgs/${orgId}/vendors/import`, { content: v1, format: "csv" });
  ok(r.status === 200 && r.data.baseline && r.data.created === 2, "first import is the baseline (2 vendors)", JSON.stringify(r.data));
  const v2 = "Vendor Name,GSTIN,IFSC Code,Account Number,Email\nAcme Industries,27AAPFU0939F1ZV,SBIN0000001,99990000111122,ap@acme-pay.example\nZenith Traders,,ICIC0000001,000401000123,accounts@zenith.example\nNew Supplier,,UTIB0000001,912010000000001,\n";
  r = await call("POST", `/orgs/${orgId}/vendors/import`, { content: v2, format: "csv", dryRun: true });
  ok(r.status === 200 && r.data.changes.length === 1 && r.data.changes[0].contactChanged && r.data.creates === 1, "dry run shows 1 bank change (with contact change) and 1 new payee");
  r = await call("POST", `/orgs/${orgId}/vendors/import`, { content: v2, format: "csv" });
  ok(r.status === 200 && r.data.changed === 1 && r.data.approvals === 2, "import creates change + new-payee approvals", JSON.stringify(r.data));
  r = await call("GET", `/orgs/${orgId}/vendors`);
  const acme = r.data.items.find((v) => v.name === "Acme Industries");
  ok(acme?.status === "changed" && acme.accountMasked === "••••1122" && acme.knownEmail === "ap@acme.example", "changed vendor held; contact on record preserved");
  ok(!JSON.stringify(r.data).includes("99990000111122"), "full account number never returned by the API");

  console.log("Approvals");
  r = await call("GET", `/orgs/${orgId}/approvals?status=pending`);
  const change = r.data.items.find((a) => a.type === "vendor_change");
  ok(change && change.payloadHash?.length === 64, "pending vendor_change approval with payloadHash");
  r = await call("POST", `/orgs/${orgId}/approvals/${change.id}/options`, {});
  ok(r.status === 403 && /passkey/i.test(r.data.message), "approval requires a registered passkey");
  r = await call("POST", `/orgs/${orgId}/approvals/${change.id}/decide`, { decision: "approve", response: { id: "fake" } });
  ok(r.status === 400 || r.status === 403, "approve without a valid passkey assertion is refused");
  r = await call("POST", `/orgs/${orgId}/approvals/${change.id}/decide`, { decision: "reject", reason: "e2e: vendor denied change by phone" });
  ok(r.status === 200 && r.data.status === "rejected", "reject works without passkey");
  r = await call("POST", `/orgs/${orgId}/approvals/${change.id}/decide`, { decision: "reject" });
  ok(r.status === 409, "second decision is refused");

  console.log("Payment run screening");
  const run = "Beneficiary Name,Account Number,IFSC,Amount\nZenith Traders,000401000123,ICIC0000001,12000\nAcme Industries,99990000111122,SBIN0000001,250000\nUnknown Person,555500001111,SBIN0000002,75000\n";
  r = await call("POST", `/orgs/${orgId}/runs`, { content: run, name: "e2e run" });
  const flags = (n) => r.data.lines?.[n]?.flags.map((f) => f.code) || [];
  ok(r.status === 200 && r.data.status === "pending_approval", "run with risky lines needs approval");
  ok(flags(1).includes("BLOCKED_VENDOR") || flags(1).includes("CHANGED_ACCOUNT"), "changed/blocked vendor line flagged", flags(1).join());
  ok(flags(2).includes("UNKNOWN_PAYEE") && flags(2).includes("ABOVE_THRESHOLD"), "unknown large payee flagged");
  ok(flags(0).includes("UNVERIFIED_VENDOR"), "baseline vendor flagged as unverified");

  console.log("Urgent request");
  r = await call("POST", `/orgs/${orgId}/requests`, { requesterName: "Rajesh (MD)", channel: "whatsapp", amount: 480000, payeeName: "Quick Logistics", account: "123412341234", ifsc: "SBIN0000003", reason: "e2e" });
  ok(r.status === 200 && r.data.approvalId && r.data.request.flags.some((f) => f.code === "UNKNOWN_PAYEE"), "urgent request held with UNKNOWN_PAYEE");

  console.log("Statement check & recovery pack");
  const st = "Date,Narration,Chq/Ref No,Withdrawal Amt,Deposit Amt\n01/12/26,NEFT/N1/ZENITH TRADERS/ICIC0000001/XXXX0123,R1,12000,\n02/12/26,IMPS/9999/QUICK LOGISTICS/SBIN0000003/XXXX1234,R2,480000,\n";
  r = await call("POST", `/orgs/${orgId}/statements`, { content: st });
  ok(r.status === 200 && r.data.suspicious === 1, "one suspicious debit found", JSON.stringify(r.data).slice(0, 200));
  const sus = r.data.debits?.find((d) => d.suspicious);
  r = await call("GET", `/orgs/${orgId}/statements/${r.data.id}/recovery/${sus?.row}`);
  ok(r.status === 200 && r.data.pack.urgent[0].includes("1930"), "recovery pack generated");

  console.log("Watch");
  r = await call("POST", `/orgs/${orgId}/watch`, { domain: "anviinnovate.com" });
  ok(r.status === 200 && /^[A-F]$/.test(r.data.report.grade), `domain added and scanned (grade ${r.data.report?.grade})`);
  r = await call("POST", `/orgs/${orgId}/watch/anviinnovate.com/verify`, {});
  ok(r.status === 400 && r.data.error === "txt_not_found", "ownership verification requires the TXT record");

  console.log("Audit & isolation");
  r = await call("GET", `/orgs/${orgId}/audit`);
  ok(r.status === 200 && r.data.verification.ok && r.data.verification.count >= 8, `audit chain verifies (${r.data.verification?.count} entries)`);
  r = await call("GET", `/orgs/notmyorg123/vendors`);
  ok(r.status === 404, "other organisations are not accessible");
  r = await call("GET", `/orgs/${orgId}/overview`);
  ok(r.status === 200 && r.data.vendors.blocked === 1, "overview reflects the blocked vendor");
} catch (e) {
  fail++;
  console.error("E2E crashed:", e);
} finally {
  if (orgId) {
    const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "ap-south-1" }));
    let deleted = 0;
    for (const pk of [`ORG#${orgId}`, SUB]) {
      let ExclusiveStartKey;
      do {
        const q = await ddb.send(new QueryCommand({ TableName: "AnviTrust", KeyConditionExpression: "PK = :p", ExpressionAttributeValues: { ":p": pk }, ProjectionExpression: "PK, SK", ExclusiveStartKey }));
        for (let i = 0; i < (q.Items || []).length; i += 25) {
          await ddb.send(new BatchWriteCommand({ RequestItems: { AnviTrust: q.Items.slice(i, i + 25).map((k) => ({ DeleteRequest: { Key: { PK: k.PK, SK: k.SK } } })) } }));
          deleted += Math.min(25, q.Items.length - i);
        }
        ExclusiveStartKey = q.LastEvaluatedKey;
      } while (ExclusiveStartKey);
    }
    console.log(`cleanup: deleted ${deleted} test items`);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
