// Approvals and passkeys (WebAuthn).
//
// Every risky event (new payee, bank-detail change, flagged payment run, urgent request) becomes
// an approval bound to a payloadHash. Approving requires a passkey assertion from an owner/admin
// whose challenge is bound to that specific approval — so a hijacked WhatsApp, email or session
// alone cannot approve anything. Rejecting does not need a passkey (blocking is always safe).
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { bad, forbidden, notFound, conflict } from "../lib/http.mjs";
import { get, put, update, query, del, nowIso, ttlIn } from "../lib/db.mjs";
import { authorize, listMembers, CAN } from "../lib/orgs.mjs";
import { appendAudit } from "../lib/audit.mjs";
import { notifyOrg } from "../lib/notify.mjs";
import { canonical, sha256, randomId } from "../lib/crypto.mjs";
import { env } from "../lib/config.mjs";
import { clampStr } from "../lib/validate.mjs";

const origin = () => env.siteUrl();
const b64uToBytes = (s) => new Uint8Array(Buffer.from(s, "base64url"));

export const APPROVAL_TYPES = {
  vendor_new: "New payee",
  vendor_change: "Bank-detail change",
  vendor_unblock: "Unblock vendor",
  payment_run: "Payment run",
  urgent_request: "Urgent payment request",
};

export async function createApproval(org, { type, refId, title, summary, details, createdBy, severity = "high" }) {
  const id = randomId(10);
  const item = {
    PK: `ORG#${org.orgId}`, SK: `APPROVAL#${id}`, id, type, refId, title, summary, details,
    payloadHash: sha256(canonical({ type, refId, details })), status: "pending", severity,
    createdBy: createdBy?.sub || "system", createdByEmail: createdBy?.email || null, createdAt: nowIso(),
  };
  await put(item);
  await appendAudit(org.orgId, { type: "approval.requested", actor: createdBy || { system: "pay-verify" }, ref: `APPROVAL#${id}`, data: { type, refId, title, payloadHash: item.payloadHash } });
  await notifyOrg(org.orgId, {
    roles: ["owner", "admin"], severity: severity === "critical" ? "critical" : "warning", kind: "approval",
    title: `${APPROVAL_TYPES[type]} needs your approval — ${org.name}`,
    body: `${title}\n${summary}\n\nApprove only after confirming on a number or email you already had on record — never on the channel the request came from.`,
    link: `/app/approve/?org=${org.orgId}&id=${id}`,
  });
  return item;
}

/** Side effects of a decision on the referenced object. */
async function apply(org, a, decision, user) {
  const P = `ORG#${org.orgId}`;
  const t = nowIso();
  if (a.type === "vendor_new" || a.type === "vendor_change" || a.type === "vendor_unblock") {
    const v = await get(P, `VENDOR#${a.refId}`);
    if (!v) return;
    if (decision === "approve") {
      if (a.type !== "vendor_unblock" && v.currentFp !== a.details.newFp) throw conflict("stale", "The vendor's bank details changed again since this approval was created. Review the newer approval.");
      await update(P, `VENDOR#${v.id}`, { status: "verified", verifiedFp: v.currentFp, verifiedAt: t, verifiedBy: user.sub, updatedAt: t });
    } else {
      await update(P, `VENDOR#${v.id}`, { status: "blocked", blockedAt: t, blockedBy: user.sub, updatedAt: t });
    }
  } else if (a.type === "payment_run") {
    await update(P, `RUN#${a.refId}`, decision === "approve"
      ? { status: "cleared", clearedAt: t, clearedBy: user.sub, clearanceHash: a.payloadHash }
      : { status: "rejected", rejectedAt: t, rejectedBy: user.sub });
  } else if (a.type === "urgent_request") {
    await update(P, `REQ#${a.refId}`, decision === "approve"
      ? { status: "approved", decidedAt: t, decidedBy: user.sub }
      : { status: "rejected", decidedAt: t, decidedBy: user.sub });
  }
}

async function checkFourEyes(org, a, user) {
  if (!org.settings?.twoPersonRule || a.createdBy !== user.sub) return { singleApprover: false };
  const approvers = (await listMembers(org.orgId)).filter((m) => CAN.approve.includes(m.role) && m.sub !== user.sub);
  if (approvers.length) throw forbidden("Two-person rule: someone other than the person who raised this must approve it.");
  return { singleApprover: true };
}

export const approvalRoutes = [
  // ── Passkeys ──
  ["POST", "/webauthn/register/options", async ({ user }) => {
    const existing = await query(`USER#${user.sub}`, { prefix: "PASSKEY#" });
    if (existing.length >= 10) throw forbidden("You already have 10 passkeys. Remove one first.");
    const options = await generateRegistrationOptions({
      rpName: "Anvi Innovate", rpID: env.rpId(), userName: user.email || user.sub, userDisplayName: user.name || user.email,
      userID: new Uint8Array(Buffer.from(sha256(user.sub).slice(0, 32), "hex")),
      attestationType: "none",
      excludeCredentials: existing.map((p) => ({ id: p.credId, transports: p.transports })),
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    });
    await put({ PK: `USER#${user.sub}`, SK: "CHALLENGE#reg", challenge: options.challenge, ttl: ttlIn(300), exp: Date.now() + 300_000 });
    return options;
  }],

  ["POST", "/webauthn/register/verify", async ({ user, body }) => {
    const b = body();
    const ch = await get(`USER#${user.sub}`, "CHALLENGE#reg");
    if (!ch || ch.exp < Date.now()) throw bad("challenge_expired", "Registration timed out. Try again.");
    await del(`USER#${user.sub}`, "CHALLENGE#reg");
    let v;
    try {
      v = await verifyRegistrationResponse({ response: b.response, expectedChallenge: ch.challenge, expectedOrigin: origin(), expectedRPID: env.rpId(), requireUserVerification: true });
    } catch (e) { throw bad("verification_failed", `Passkey registration failed: ${e.message}`); }
    if (!v.verified || !v.registrationInfo) throw bad("verification_failed", "Passkey could not be verified.");
    const c = v.registrationInfo.credential;
    await put({
      PK: `USER#${user.sub}`, SK: `PASSKEY#${c.id}`, credId: c.id, publicKey: Buffer.from(c.publicKey).toString("base64url"),
      counter: c.counter, transports: c.transports || b.response?.response?.transports || [],
      deviceType: v.registrationInfo.credentialDeviceType, backedUp: v.registrationInfo.credentialBackedUp,
      deviceName: clampStr(b.deviceName, 60) || "Passkey", createdAt: nowIso(),
    });
    return { ok: true, id: c.id };
  }],

  ["POST", "/webauthn/passkeys/:id/remove", async ({ user, params }) => {
    await del(`USER#${user.sub}`, `PASSKEY#${params.id}`);
    return { ok: true };
  }],

  // ── Approvals ──
  ["GET", "/orgs/:orgId/approvals", async ({ user, params, query: q }) => {
    const { org } = await authorize(user, params.orgId, "view");
    let items = await query(`ORG#${org.orgId}`, { prefix: "APPROVAL#", max: 1000 });
    if (q.status) items = items.filter((a) => a.status === q.status);
    items.sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
    return { items: items.slice(0, 200).map(({ PK, SK, ...a }) => a) };
  }],

  ["GET", "/orgs/:orgId/approvals/:id", async ({ user, params }) => {
    const { org, member } = await authorize(user, params.orgId, "view");
    const a = await get(`ORG#${org.orgId}`, `APPROVAL#${params.id}`);
    if (!a) throw notFound("approval not found");
    const passkeys = await query(`USER#${user.sub}`, { prefix: "PASSKEY#" });
    const { PK, SK, ...rest } = a;
    return { approval: rest, org: { orgId: org.orgId, name: org.name }, canApprove: CAN.approve.includes(member.role), hasPasskey: passkeys.length > 0 };
  }],

  ["POST", "/orgs/:orgId/approvals/:id/options", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "approve");
    const a = await get(`ORG#${org.orgId}`, `APPROVAL#${params.id}`);
    if (!a) throw notFound("approval not found");
    if (a.status !== "pending") throw conflict("already_decided", `This was already ${a.status}.`);
    await checkFourEyes(org, a, user);
    const passkeys = await query(`USER#${user.sub}`, { prefix: "PASSKEY#" });
    if (!passkeys.length) throw forbidden("Register a passkey on your phone first (Settings → Passkeys).");
    const options = await generateAuthenticationOptions({
      rpID: env.rpId(), userVerification: "required",
      allowCredentials: passkeys.map((p) => ({ id: p.credId, transports: p.transports })),
    });
    await put({ PK: `USER#${user.sub}`, SK: `CHALLENGE#auth#${a.id}`, challenge: options.challenge, payloadHash: a.payloadHash, ttl: ttlIn(300), exp: Date.now() + 300_000 });
    return options;
  }],

  ["POST", "/orgs/:orgId/approvals/:id/decide", async ({ user, params, body }) => {
    const b = body();
    const decision = b.decision;
    if (!["approve", "reject"].includes(decision)) throw bad("invalid_decision", "Decision must be approve or reject.");
    const { org } = await authorize(user, params.orgId, decision === "approve" ? "approve" : "operate");
    const a = await get(`ORG#${org.orgId}`, `APPROVAL#${params.id}`);
    if (!a) throw notFound("approval not found");
    if (a.status !== "pending") throw conflict("already_decided", `This was already ${a.status}.`);
    let proof = null, four = { singleApprover: false };
    if (decision === "approve") {
      four = await checkFourEyes(org, a, user);
      const ch = await get(`USER#${user.sub}`, `CHALLENGE#auth#${a.id}`);
      if (!ch || ch.exp < Date.now()) throw bad("challenge_expired", "Approval timed out. Try again.");
      if (ch.payloadHash !== a.payloadHash) throw conflict("stale", "The request changed. Reload and review again.");
      await del(`USER#${user.sub}`, `CHALLENGE#auth#${a.id}`);
      const credId = b.response?.id;
      const pk = credId && await get(`USER#${user.sub}`, `PASSKEY#${credId}`);
      if (!pk) throw forbidden("Unknown passkey.");
      let v;
      try {
        v = await verifyAuthenticationResponse({
          response: b.response, expectedChallenge: ch.challenge, expectedOrigin: origin(), expectedRPID: env.rpId(), requireUserVerification: true,
          credential: { id: pk.credId, publicKey: b64uToBytes(pk.publicKey), counter: pk.counter, transports: pk.transports },
        });
      } catch (e) { throw forbidden(`Passkey check failed: ${e.message}`); }
      if (!v.verified) throw forbidden("Passkey check failed.");
      await update(`USER#${user.sub}`, `PASSKEY#${pk.credId}`, { counter: v.authenticationInfo.newCounter, lastUsedAt: nowIso() });
      proof = { method: "passkey", credentialId: pk.credId, deviceName: pk.deviceName, userVerified: v.authenticationInfo.userVerified };
    }
    // Claim the decision atomically so two approvers can't both act.
    try {
      await update(`ORG#${org.orgId}`, `APPROVAL#${a.id}`, {
        status: decision === "approve" ? "approved" : "rejected", decidedBy: user.sub, decidedByEmail: user.email, decidedAt: nowIso(),
        reason: clampStr(b.reason, 500), proof, singleApprover: four.singleApprover,
      }, { condition: "#st = :pending", names: { "#st": "status" }, values: { ":pending": "pending" } });
    } catch (e) {
      if (e?.name === "ConditionalCheckFailedException") throw conflict("already_decided", "Someone else decided this first.");
      throw e;
    }
    await apply(org, a, decision, user);
    await appendAudit(org.orgId, { type: `approval.${decision === "approve" ? "approved" : "rejected"}`, actor: user, ref: `APPROVAL#${a.id}`, data: { type: a.type, refId: a.refId, payloadHash: a.payloadHash, proof, singleApprover: four.singleApprover, reason: clampStr(b.reason, 500) } });
    await notifyOrg(org.orgId, {
      roles: ["owner", "admin", "accountant", "ca"], severity: "info", kind: "decision",
      title: `${APPROVAL_TYPES[a.type]} ${decision === "approve" ? "approved" : "rejected"} — ${org.name}`,
      body: `${a.title}\nDecided by ${user.name || user.email}${decision === "reject" && b.reason ? `: ${b.reason}` : ""}.`,
      link: `/app/#approvals`,
    });
    return { ok: true, status: decision === "approve" ? "approved" : "rejected" };
  }],
];
