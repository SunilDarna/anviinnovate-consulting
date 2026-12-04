// Zoho ZeptoMail (transactional email from Zoho, India data centre) — used when
// configured, with Amazon SES as the fallback. Inbound mail stays on Zoho Mail.
//
// Config: SSM SecureString /anviinnovate/email/zeptomail in us-east-1, JSON:
//   { "token": "<Send Mail token from ZeptoMail>", "host": "api.zeptomail.in",
//     "from": "hello@anviinnovate.com", "fromName": "Anvi Innovate", "replyTo": "hello@anviinnovate.com" }
// The token may be given with or without its "Zoho-enczapikey " prefix.
export const ZEPTO_PARAM = "/anviinnovate/email/zeptomail";

export async function zeptoSend(cfg, { to, subject, text, html, from, fromName }) {
  if (!cfg?.token) return { sent: false, reason: "not_configured" };
  const auth = cfg.token.startsWith("Zoho-enczapikey") ? cfg.token : `Zoho-enczapikey ${cfg.token}`;
  const host = /^[a-z0-9.-]+$/i.test(cfg.host || "") ? cfg.host : "api.zeptomail.in";
  const body = {
    from: { address: cfg.from || from, name: cfg.fromName || fromName || "Anvi Innovate" },
    to: (Array.isArray(to) ? to : [to]).map((address) => ({ email_address: { address } })),
    subject,
    ...(html ? { htmlbody: html } : {}),
    ...(text ? { textbody: text } : {}),
    ...(cfg.replyTo ? { reply_to: [{ address: cfg.replyTo, name: cfg.fromName || "Anvi Innovate" }] } : {}),
    track_clicks: false, track_opens: false,
  };
  try {
    const r = await fetch(`https://${host}/v1.1/email`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", authorization: auth },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) return { sent: true, via: "zeptomail" };
    const err = await r.json().catch(() => ({}));
    return { sent: false, reason: `zepto_${r.status}`, detail: err?.error?.code || err?.error?.message };
  } catch (e) {
    return { sent: false, reason: "zepto_network", detail: e?.name };
  }
}
