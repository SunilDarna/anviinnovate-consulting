// Account, organisation, membership, settings, notifications, audit and CA console routes.
import { bad, forbidden, notFound, conflict } from "../lib/http.mjs";
import { get, put, update, query, nowIso, del } from "../lib/db.mjs";
import { authorize, createOrg, listMyOrgs, listMembers, createInvite, acceptInvites, setRole, membership, ROLES, getOrg } from "../lib/orgs.mjs";
import { entitlements, PLANS } from "../lib/plans.mjs";
import { listAudit, verifyEntries, appendAudit } from "../lib/audit.mjs";
import { isEmail, normalizePhone, clampStr, checkGstin } from "../lib/validate.mjs";
import { providerStatus } from "../lib/providers.mjs";
import { sendEmail, sendWhatsApp } from "../lib/notify.mjs";
import { env } from "../lib/config.mjs";

const orgSummary = (org) => ({
  orgId: org.orgId, name: org.name, kind: org.kind, gstin: org.gstin, createdAt: org.createdAt,
  plan: org.plan, planStatus: org.planStatus, trialEndsAt: org.trialEndsAt, currentPeriodEnd: org.currentPeriodEnd || null,
  settings: org.settings, entitlements: entitlements(org),
});

export const coreRoutes = [
  ["GET", "/me", async ({ user }) => {
    const joined = await acceptInvites(user);
    const [orgs, profile, passkeys] = await Promise.all([
      listMyOrgs(user), get(`USER#${user.sub}`, "PROFILE"), query(`USER#${user.sub}`, { prefix: "PASSKEY#" }),
    ]);
    return {
      user: { sub: user.sub, email: user.email, name: user.name },
      profile: { whatsapp: profile?.whatsapp || null, notify: profile?.notify || { email: true, whatsapp: true } },
      passkeys: passkeys.map((p) => ({ id: p.credId, deviceName: p.deviceName, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt || null })),
      orgs: orgs.map((m) => ({ orgId: m.orgId, name: m.orgName, role: m.role })),
      joinedFromInvites: joined,
      providers: await providerStatus(),
    };
  }],

  ["POST", "/me/profile", async ({ user, body }) => {
    const b = body();
    const fields = {};
    if (b.whatsapp !== undefined) {
      if (b.whatsapp === "" || b.whatsapp === null) fields.whatsapp = undefined;
      else {
        const p = normalizePhone(b.whatsapp);
        if (!p) throw bad("invalid_phone", "Enter a valid mobile number with country code.");
        if (b.whatsappConsent !== true) throw bad("consent_required", "Confirm you agree to receive WhatsApp alerts.");
        fields.whatsapp = p;
        fields.whatsappConsentAt = nowIso();
      }
    }
    if (b.notify) fields.notify = { email: b.notify.email !== false, whatsapp: b.notify.whatsapp !== false };
    await update(`USER#${user.sub}`, "PROFILE", { ...fields, email: user.email, updatedAt: nowIso() });
    return { ok: true };
  }],

  ["POST", "/me/test-alert", async ({ user }) => {
    const profile = await get(`USER#${user.sub}`, "PROFILE");
    const link = `${env.siteUrl()}/app/`;
    const email = await sendEmail({ to: user.email, subject: "Anvi test alert", text: `This is a test alert. Real alerts look like this and link to: ${link}` });
    const wa = profile?.whatsapp ? await sendWhatsApp(profile.whatsapp, { title: "Anvi test alert", link }) : { sent: false, reason: "no_number" };
    return { email, whatsapp: wa };
  }],

  ["POST", "/orgs", async ({ user, body }) => {
    const b = body();
    const name = clampStr(b.name, 120);
    if (name.length < 2) throw bad("invalid_name", "Enter the business name.");
    const gstin = clampStr(b.gstin, 15).toUpperCase();
    if (gstin && !checkGstin(gstin).valid) throw bad("invalid_gstin", "That GSTIN doesn't look valid.");
    const mine = await listMyOrgs(user);
    if (mine.filter((m) => m.role === "owner").length >= 25) throw forbidden("Organisation limit reached. Contact us to raise it.");
    const org = await createOrg(user, { name, kind: b.kind === "ca_firm" ? "ca_firm" : "business", gstin: gstin || null });
    await appendAudit(org.orgId, { type: "org.created", actor: user, data: { name } });
    let invited = null;
    // A CA creating a client workspace: invite the client owner and keep the CA as `ca`.
    if (b.ownerEmail && isEmail(String(b.ownerEmail).toLowerCase())) {
      const email = String(b.ownerEmail).toLowerCase();
      if (email !== user.email) {
        await createInvite(org.orgId, email, "owner", user);
        await setRole(org.orgId, user.sub, "ca");
        await appendAudit(org.orgId, { type: "member.invited", actor: user, data: { email, role: "owner" } });
        await sendEmail({ to: email, subject: `${user.name || user.email} set up payment protection for ${name}`, text: `You've been invited as owner of "${name}" on Anvi Innovate.\n\nSign in with this email to accept: ${env.siteUrl()}/app/\n\nYou'll register a passkey on your phone so that new payees and bank-detail changes need your approval.` });
        invited = email;
      }
    }
    return { org: orgSummary(await getOrg(org.orgId)), invited };
  }],

  ["GET", "/orgs/:orgId", async ({ user, params }) => {
    const { org, member } = await authorize(user, params.orgId, "view");
    const [members, invites] = await Promise.all([listMembers(org.orgId), query(`ORG#${org.orgId}`, { prefix: "INVITE#" })]);
    return {
      org: orgSummary(org), role: member.role,
      members: members.map((m) => ({ sub: m.sub, email: m.email, name: m.name, role: m.role, joinedAt: m.joinedAt })),
      invites: invites.map((i) => ({ email: i.email, role: i.role, at: i.at })),
      plans: PLANS,
    };
  }],

  ["POST", "/orgs/:orgId/settings", async ({ user, params, body }) => {
    const { org } = await authorize(user, params.orgId, "manageOrg");
    const b = body();
    const s = { ...org.settings };
    if (b.approvalThreshold !== undefined) {
      const n = Number(b.approvalThreshold);
      if (!Number.isFinite(n) || n < 0 || n > 1e10) throw bad("invalid_threshold", "Threshold must be a positive amount.");
      s.approvalThreshold = Math.round(n);
    }
    if (b.statementAlertThreshold !== undefined) {
      const n = Number(b.statementAlertThreshold);
      if (!Number.isFinite(n) || n < 0) throw bad("invalid_threshold", "Threshold must be a positive amount.");
      s.statementAlertThreshold = Math.round(n);
    }
    if (b.twoPersonRule !== undefined) s.twoPersonRule = !!b.twoPersonRule;
    const name = b.name !== undefined ? clampStr(b.name, 120) : org.name;
    await update(`ORG#${org.orgId}`, "META", { settings: s, name });
    await appendAudit(org.orgId, { type: "org.settings_changed", actor: user, data: { settings: s, name } });
    return { ok: true, settings: s };
  }],

  ["POST", "/orgs/:orgId/members/invite", async ({ user, params, body }) => {
    const { org, member, ent } = await authorize(user, params.orgId, "manageMembers");
    const b = body();
    const email = clampStr(b.email, 254).toLowerCase();
    const role = b.role;
    if (!isEmail(email)) throw bad("invalid_email", "Enter a valid email.");
    if (!ROLES.includes(role)) throw bad("invalid_role", "Unknown role.");
    if (role === "owner" && member.role !== "owner") throw forbidden("Only an owner can add another owner.");
    const members = await listMembers(org.orgId);
    if (members.length >= ent.members) throw forbidden(`Your plan allows ${ent.members} members. Upgrade to add more.`);
    if (members.some((m) => m.email === email)) throw conflict("already_member", "That person is already a member.");
    await createInvite(org.orgId, email, role, user);
    await appendAudit(org.orgId, { type: "member.invited", actor: user, data: { email, role } });
    await sendEmail({ to: email, subject: `You've been invited to ${org.name} on Anvi Innovate`, text: `${user.name || user.email} invited you as ${role} of "${org.name}".\n\nSign in with this email to join: ${env.siteUrl()}/app/` });
    return { ok: true };
  }],

  ["POST", "/orgs/:orgId/members/:sub/role", async ({ user, params, body }) => {
    const { org, member } = await authorize(user, params.orgId, "manageMembers");
    const { role } = body();
    if (!ROLES.includes(role)) throw bad("invalid_role", "Unknown role.");
    const target = await membership(org.orgId, params.sub);
    if (!target) throw notFound("member not found");
    if ((target.role === "owner" || role === "owner") && member.role !== "owner") throw forbidden("Only an owner can change owners.");
    if (target.role === "owner" && role !== "owner") {
      const owners = (await listMembers(org.orgId)).filter((m) => m.role === "owner");
      if (owners.length <= 1) throw conflict("last_owner", "An organisation needs at least one owner.");
    }
    await setRole(org.orgId, params.sub, role);
    await appendAudit(org.orgId, { type: "member.role_changed", actor: user, data: { email: target.email, from: target.role, to: role } });
    return { ok: true };
  }],

  ["POST", "/orgs/:orgId/members/:sub/remove", async ({ user, params }) => {
    const { org, member } = await authorize(user, params.orgId, "manageMembers");
    const target = await membership(org.orgId, params.sub);
    if (!target) throw notFound("member not found");
    if (target.role === "owner" && member.role !== "owner") throw forbidden("Only an owner can remove an owner.");
    if (target.role === "owner") {
      const owners = (await listMembers(org.orgId)).filter((m) => m.role === "owner");
      if (owners.length <= 1) throw conflict("last_owner", "An organisation needs at least one owner.");
    }
    await del(`ORG#${org.orgId}`, `MEMBER#${params.sub}`);
    await appendAudit(org.orgId, { type: "member.removed", actor: user, data: { email: target.email, role: target.role } });
    return { ok: true };
  }],

  ["POST", "/orgs/:orgId/invites/revoke", async ({ user, params, body }) => {
    const { org } = await authorize(user, params.orgId, "manageMembers");
    const email = clampStr(body().email, 254).toLowerCase();
    await del(`ORG#${org.orgId}`, `INVITE#${email}`);
    await appendAudit(org.orgId, { type: "member.invite_revoked", actor: user, data: { email } });
    return { ok: true };
  }],

  ["GET", "/orgs/:orgId/notifications", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "view");
    const notes = await query(`ORG#${org.orgId}`, { prefix: "NOTE#", forward: false, max: 50, limit: 50 });
    return { items: notes.map(({ PK, SK, ttl, ...n }) => n) };
  }],

  ["GET", "/orgs/:orgId/audit", async ({ user, params }) => {
    const { org } = await authorize(user, params.orgId, "view");
    const [entries, anchors] = await Promise.all([listAudit(org.orgId), query(`ORG#${org.orgId}`, { prefix: "ANCHOR#", forward: false, max: 30, limit: 30 })]);
    const verification = verifyEntries(entries);
    return {
      verification,
      anchors: anchors.map((a) => ({ day: a.day, seq: a.seq, hash: a.hash, objectKey: a.objectKey })),
      items: entries.slice(-500).reverse().map(({ PK, SK, ...e }) => e),
    };
  }],

  ["GET", "/ca/clients", async ({ user }) => {
    const mine = (await listMyOrgs(user)).filter((m) => ["ca", "owner", "admin"].includes(m.role));
    const out = [];
    for (const m of mine.slice(0, 200)) {
      const [org, approvals, domains] = await Promise.all([
        getOrg(m.orgId),
        query(`ORG#${m.orgId}`, { prefix: "APPROVAL#", max: 500 }),
        query(`ORG#${m.orgId}`, { prefix: "DOMAIN#", max: 20 }),
      ]);
      if (!org) continue;
      out.push({
        orgId: m.orgId, name: org.name, role: m.role, plan: entitlements(org).plan,
        pendingApprovals: approvals.filter((a) => a.status === "pending").length,
        domains: domains.map((d) => ({ domain: d.domain, grade: d.lastGrade || null, lastScanAt: d.lastScanAt || null })),
      });
    }
    return { items: out };
  }],
];
