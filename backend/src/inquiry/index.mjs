// POST /inquiry — general contact-hub submissions (demo requests, security
// concerns, partnerships, press). Stores the inquiry and notifies the team.
// Distinct from /client-lead, which captures structured engineer-hiring demand.
import { randomUUID } from "node:crypto";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, TABLE } from "../lib/dynamo.mjs";
import { ok, badRequest } from "../lib/response.mjs";
import { sendEmail } from "../lib/ses.mjs";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const TOPICS = {
  demo: "Product walkthrough (Watch / Pay Verify)",
  pricing: "Pricing, plans & invoicing",
  incident: "AI security concern / incident",
  engineers: "Forward Deployed AI Engineers",
  automation: "AI Production Assurance services",
  partnership: "CA / IT partner programme",
  press: "Press & analyst",
  other: "Something else",
};
const SIZES = ["1-50", "51-200", "201-1000", "1001-5000", "5000+"];
const str = (v, max = 4000) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const handler = async (event) => {
  if (event.requestContext?.http?.method === "OPTIONS") return ok(event, {});
  let b;
  try { b = JSON.parse(event.body || "{}"); } catch { return badRequest(event, "invalid json"); }

  // Honeypot: look successful to the bot, store nothing.
  if (str(b.website)) return ok(event, { ok: true });

  const name = str(b.name), email = str(b.email), company = str(b.company);
  const role = str(b.role), phone = str(b.phone), country = str(b.country);
  const topic = str(b.topic), size = str(b.size), message = str(b.message);
  const page = str(b.page, 200);

  const errors = [];
  if (name.length < 2 || name.length > 80) errors.push("name");
  if (!EMAIL_RE.test(email) || email.length > 160) errors.push("email");
  if (company.length > 120) errors.push("company");
  if (role.length > 80) errors.push("role");
  if (phone && (phone.length < 5 || phone.length > 30)) errors.push("phone");
  if (country.length > 60) errors.push("country");
  if (!TOPICS[topic]) errors.push("topic");
  if (size && !SIZES.includes(size)) errors.push("size");
  if (message.length < 10 || message.length > 3000) errors.push("message");
  if (errors.length) return badRequest(event, `invalid fields: ${errors.join(", ")}`);

  const id = randomUUID();
  const createdAt = new Date().toISOString();
  const urgent = topic === "incident";
  await ddb.send(new PutCommand({
    TableName: TABLE,
    Item: {
      PK: `INQUIRY#${id}`, SK: "PROFILE", type: "inquiry",
      name, email, company, role, phone, country, topic, size, message, page,
      status: "New", createdAt, GSI1PK: "INQUIRIES", GSI1SK: createdAt,
    },
  }));

  const internal = process.env.INTERNAL_NOTIFY_EMAIL;
  if (internal) {
    await sendEmail({
      to: internal,
      subject: `${urgent ? "[URGENT] " : ""}New inquiry: ${TOPICS[topic]} — ${company || name}`,
      html: `<p><b>${esc(TOPICS[topic])}</b>${urgent ? " — <b style=\"color:#b91c1c\">security concern, respond same day</b>" : ""}</p>
             <p>${esc(name)} &lt;${esc(email)}&gt; ${esc(phone)}<br/>${esc(role)}${role && company ? " · " : ""}${esc(company)}
             ${size ? ` · ${esc(size)} employees` : ""}${country ? ` · ${esc(country)}` : ""}</p>
             <p style="white-space:pre-wrap">${esc(message)}</p>
             <p style="color:#64748b">Page: ${esc(page || "—")} · Inquiry ID: ${id}</p>`,
    });
  }
  // Visitor acknowledgement (best-effort; SES sandbox drops unverified recipients).
  await sendEmail({
    to: email,
    subject: "We've received your message — Anvi Innovate",
    html: `<p>Hi ${esc(name)},</p>
           <p>Thanks for contacting Anvi Innovate about <b>${esc(TOPICS[topic])}</b>.
           ${urgent ? "Security concerns are triaged first — expect a reply the same business day." : "We reply within one business day."}</p>
           <p>Reference: ${id.slice(0, 8)}</p>`,
  });

  return ok(event, { ok: true, id });
};
