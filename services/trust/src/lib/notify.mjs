// Notifications: in-app (always), email via Zoho ZeptoMail (SES fallback), WhatsApp via Meta Cloud API (when configured).
// Approvals are NEVER taken over WhatsApp — messages only carry a link to the passkey page.
import { createHmac } from "node:crypto";
import { SESClient, SendEmailCommand } from "@aws-sdk/client-ses";
import { env, jsonParam } from "./config.mjs";
import { zeptoSend, ZEPTO_PARAM } from "./zeptomail.mjs";
import { get, put, nowIso, ttlIn, query } from "./db.mjs";
import { randomId } from "./crypto.mjs";

const ses = new SESClient({ region: env.sesRegion() });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export async function sendEmail({ to, subject, text, html }) {
  if (!to) return { sent: false, reason: "no_recipient" };
  const zcfg = await jsonParam(ZEPTO_PARAM, { region: "us-east-1" }).catch(() => null);
  if (zcfg?.token) {
    const z = await zeptoSend(zcfg, { to, subject, text, html: html || `<pre style="font-family:system-ui,sans-serif;white-space:pre-wrap">${esc(text)}</pre>`, from: env.fromEmail() });
    if (z.sent) return z;
    console.warn(JSON.stringify({ level: "warn", msg: "zepto_send_failed_fallback_ses", reason: z.reason, detail: z.detail }));
  }
  try {
    await ses.send(new SendEmailCommand({
      Source: `Anvi Innovate <${env.fromEmail()}>`,
      Destination: { ToAddresses: Array.isArray(to) ? to : [to] },
      Message: {
        Subject: { Data: subject, Charset: "UTF-8" },
        Body: {
          Text: { Data: text, Charset: "UTF-8" },
          Html: { Data: html || `<pre style="font-family:system-ui,sans-serif;white-space:pre-wrap">${esc(text)}</pre>`, Charset: "UTF-8" },
        },
      },
    }));
    return { sent: true, via: "ses" };
  } catch (e) {
    console.warn(JSON.stringify({ level: "warn", msg: "ses_send_failed", err: e?.name }));
    return { sent: false, reason: e?.name || "error" };
  }
}

/**
 * WhatsApp Cloud API. Config in SSM `${prefix}/whatsapp` as JSON:
 * { "token": "...", "phoneNumberId": "...", "template": "anvi_alert", "lang": "en" }
 * The approved template takes two body parameters: {{1}} title, {{2}} link.
 */
export async function sendWhatsApp(toE164, { title, link }) {
  const cfg = await jsonParam(`${env.prefix()}/whatsapp`);
  if (!cfg?.token || !cfg?.phoneNumberId || !toE164) return { sent: false, reason: "not_configured" };
  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${cfg.phoneNumberId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", to: toE164.replace("+", ""), type: "template",
        template: {
          name: cfg.template || "anvi_alert", language: { code: cfg.lang || "en" },
          components: [{ type: "body", parameters: [{ type: "text", text: String(title).slice(0, 200) }, { type: "text", text: link }] }],
        },
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      console.warn(JSON.stringify({ level: "warn", msg: "whatsapp_failed", status: res.status }));
      return { sent: false, reason: `http_${res.status}` };
    }
    return { sent: true };
  } catch (e) {
    return { sent: false, reason: e?.name || "error" };
  }
}

export async function sendWebhook(url, payload, { secret } = {}) {
  if (!url) return { sent: false, reason: "not_configured" };
  const raw = JSON.stringify(payload);
  const headers = { "content-type": "application/json" };
  if (secret) headers["x-anvi-signature"] = `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
  try {
    const res = await fetch(url, { method: "POST", headers, body: raw, signal: AbortSignal.timeout(5000) });
    return res.ok ? { sent: true } : { sent: false, reason: `http_${res.status}` };
  } catch (e) {
    return { sent: false, reason: e?.name || "error" };
  }
}

/**
 * Notify org members with the given roles. Records an in-app notification per org, then
 * fans out to email, WhatsApp, Slack, Microsoft Teams, and signed SIEM webhooks.
 */
export async function notifyOrg(orgId, { roles = ["owner", "admin"], severity = "info", title, body, link, kind }) {
  const id = randomId(8);
  const at = nowIso();
  await put({ PK: `ORG#${orgId}`, SK: `NOTE#${at}#${id}`, id, severity, title, body, link, kind, at, ttl: ttlIn(180 * 86400) });
  const members = (await query(`ORG#${orgId}`, { prefix: "MEMBER#" })).filter((m) => roles.includes(m.role));
  const org = await get(`ORG#${orgId}`, "META").catch(() => null);
  const url = link?.startsWith("http") ? link : `${env.siteUrl()}${link || "/app/"}`;
  const results = [];
  for (const m of members) {
    const profile = (await query(`USER#${m.sub}`, { prefix: "PROFILE", max: 1 }))[0] || {};
    const prefs = profile.notify || { email: true, whatsapp: true };
    if (prefs.email !== false && m.email) {
      results.push(await sendEmail({
        to: m.email,
        subject: `${severity === "critical" ? "[ACTION NEEDED] " : ""}${title}`,
        text: `${body}\n\nOpen: ${url}\n\n— Anvi Innovate. You receive this because you are a member of this organisation. Manage alerts at ${env.siteUrl()}/app/#settings`,
      }));
    }
    if (prefs.whatsapp !== false && profile.whatsapp) results.push(await sendWhatsApp(profile.whatsapp, { title, link: url }));
  }
  const wh = org?.settings?.webhooks || {};
  if (wh.slackUrl) results.push(await sendWebhook(wh.slackUrl, { text: `*[${severity.toUpperCase()}] ${title}*\n${body}\n<${url}|Open Anvi Trust>` }));
  if (wh.teamsUrl) results.push(await sendWebhook(wh.teamsUrl, { "@type": "MessageCard", summary: title, themeColor: severity === "critical" ? "B91C1C" : "0F766E", title: `[${severity.toUpperCase()}] ${title}`, text: `${body}\n\n[Open Anvi Trust](${url})` }));
  if (wh.siemUrl) results.push(await sendWebhook(wh.siemUrl, { id, orgId, severity, kind, title, body, url, at }, { secret: wh.siemSecret }));
  return { id, results };
}
