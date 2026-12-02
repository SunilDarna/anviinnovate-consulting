// Organisations, memberships, invites and role checks.
import { get, put, query, update, nowIso, del } from "./db.mjs";
import { forbidden, notFound } from "./http.mjs";
import { randomId } from "./crypto.mjs";
import { TRIAL_DAYS, entitlements } from "./plans.mjs";

export const ROLES = ["owner", "admin", "accountant", "ca", "viewer"];
// Who can do what. Approvals require a passkey on top of the role.
export const CAN = {
  manageOrg: ["owner", "admin"],
  manageMembers: ["owner", "admin"],
  approve: ["owner", "admin"],
  operate: ["owner", "admin", "accountant", "ca"], // import vendors, screen runs, log requests
  view: ["owner", "admin", "accountant", "ca", "viewer"],
};

export async function getOrg(orgId) {
  return get(`ORG#${orgId}`, "META");
}

export async function membership(orgId, sub) {
  return get(`ORG#${orgId}`, `MEMBER#${sub}`);
}

/** Load org + membership and enforce a capability. Returns { org, member, ent }. */
export async function authorize(user, orgId, capability = "view") {
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(orgId || "")) throw notFound("organisation not found");
  const [org, member] = await Promise.all([getOrg(orgId), membership(orgId, user.sub)]);
  if (!org || !member) throw notFound("organisation not found");
  if (!CAN[capability].includes(member.role)) throw forbidden(`Your role (${member.role}) cannot do this.`);
  return { org, member, ent: entitlements(org) };
}

export async function createOrg(user, { name, kind = "business", gstin }) {
  const orgId = randomId(9);
  const now = nowIso();
  const org = {
    PK: `ORG#${orgId}`, SK: "META", orgId, name, kind, gstin: gstin || null,
    createdAt: now, createdBy: user.sub, plan: "free", planStatus: "none",
    trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 864e5).toISOString(),
    settings: { approvalThreshold: 50000, statementAlertThreshold: 10000, twoPersonRule: true, currency: "INR" },
    GSI2PK: "ORG", GSI2SK: orgId,
  };
  await put(org, { ifNotExists: true });
  await addMember(orgId, user, "owner");
  return org;
}

export async function addMember(orgId, user, role, invitedBy) {
  const org = await getOrg(orgId);
  return put({
    PK: `ORG#${orgId}`, SK: `MEMBER#${user.sub}`, orgId, sub: user.sub, email: user.email, name: user.name || "",
    role, joinedAt: nowIso(), invitedBy: invitedBy || null, orgName: org?.name || "",
    GSI1PK: `USER#${user.sub}`, GSI1SK: `ORG#${orgId}`,
  });
}

export async function listMyOrgs(user) {
  return query(`USER#${user.sub}`, { index: "GSI1", pkName: "GSI1PK", skName: "GSI1SK", prefix: "ORG#" });
}

export async function listMembers(orgId) {
  return query(`ORG#${orgId}`, { prefix: "MEMBER#" });
}

export async function createInvite(orgId, email, role, inviter) {
  return put({
    PK: `ORG#${orgId}`, SK: `INVITE#${email}`, orgId, email, role, invitedBy: inviter.sub, at: nowIso(),
    GSI1PK: `INVITE#${email}`, GSI1SK: `ORG#${orgId}`, ttl: Math.floor(Date.now() / 1000) + 30 * 86400,
  });
}

/** On sign-in: turn pending invites for this email into memberships. */
export async function acceptInvites(user) {
  if (!user.email) return [];
  const invites = await query(`INVITE#${user.email}`, { index: "GSI1", pkName: "GSI1PK", skName: "GSI1SK", prefix: "ORG#" });
  const joined = [];
  for (const inv of invites) {
    const existing = await membership(inv.orgId, user.sub);
    if (!existing) await addMember(inv.orgId, user, inv.role, inv.invitedBy);
    await del(`ORG#${inv.orgId}`, `INVITE#${user.email}`);
    joined.push(inv.orgId);
  }
  return joined;
}

export async function setRole(orgId, sub, role) {
  return update(`ORG#${orgId}`, `MEMBER#${sub}`, { role }, { condition: "attribute_exists(PK)" });
}
