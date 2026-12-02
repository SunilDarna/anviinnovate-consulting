# Anvi Trust — HTTP API

Base URL: `https://trust-api.anviinnovate.com`. JSON in/out. Errors: `{ ok:false, error:<code>, message, details? }` with HTTP 400/401/403/404/409/413/429/503.
Authenticated routes need the `anvi_session` cookie (send with `credentials: "include"`). CORS allows `https://anviinnovate.com` and `https://www.anviinnovate.com`.

## Public — Exposure Check (ExposureFn)
| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/exposure/scan` | `{ domain }` | Cached 6 h per domain. Limits: 10/hour/IP, 3,000/day global. |
| GET | `/exposure/report/:id` | — | Reports expire after 30 days. |
| POST | `/exposure/report/:id/send` | `{ email, consent:true, name?, company?, whatsapp?, website(honeypot) }` | Emails the report, stores a consented lead, notifies the team. 5/hour/IP. |

## Public — confirmations & billing (PublicFn)
| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/confirm/:token` | — | Vendor sees org name, vendor name, account tail. |
| POST | `/confirm/:token` | `{ decision: confirm\|deny, last4, note? }` | 3 wrong `last4` tries locks the link. Deny blocks the vendor and alerts critically. |
| GET | `/billing/fixpacks` | — | Fix packs and whether payments are configured. |
| POST | `/billing/fixpack/order` | `{ pack, email, domain }` | Creates a Razorpay order (amount set server-side). |
| POST | `/billing/fixpack/confirm` | `{ orderId, paymentId, signature }` | Verifies checkout signature. |
| POST | `/billing/webhook` | Razorpay event | `X-Razorpay-Signature` HMAC verified; idempotent on `X-Razorpay-Event-Id`. |

## Authenticated (AppFn)
### Account & organisations
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/me` | — | User, profile, passkeys, orgs. Accepts pending invites for the user's email. |
| POST | `/me/profile` | — | `{ whatsapp, whatsappConsent:true, notify:{email,whatsapp} }` |
| POST | `/me/test-alert` | — | Sends a test email + WhatsApp. |
| POST | `/orgs` | — | `{ name, gstin?, kind, ownerEmail? }` — with `ownerEmail` the creator becomes `ca` and the owner is invited. 14-day trial. |
| GET | `/orgs/:orgId` | view | Org, members, invites, plans. |
| POST | `/orgs/:orgId/settings` | owner/admin | `{ name?, approvalThreshold?, statementAlertThreshold?, twoPersonRule? }` |
| POST | `/orgs/:orgId/members/invite` | owner/admin | `{ email, role }` |
| POST | `/orgs/:orgId/members/:sub/role` · `/remove` | owner/admin | Last owner protected. |
| POST | `/orgs/:orgId/invites/revoke` | owner/admin | `{ email }` |
| GET | `/orgs/:orgId/notifications` · `/overview` · `/audit` | view | Audit returns chain verification + anchors. |
| GET | `/ca/clients` | — | All orgs where the user is ca/owner/admin with pending approvals and grades. |

### Watch
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/orgs/:orgId/watch` | view | Domains + plan limits. |
| POST | `/orgs/:orgId/watch` | operate | `{ domain }` — adds and scans immediately. |
| POST | `/orgs/:orgId/watch/:domain/verify` | operate | Checks TXT `anvi-verify=<token>`. |
| POST | `/orgs/:orgId/watch/:domain/scan` | operate | Max once per 10 minutes. Deep checks if verified and entitled. |
| GET | `/orgs/:orgId/watch/:domain/history` | view | Last 60 scans. |
| POST | `/orgs/:orgId/watch/:domain/settings` · `/remove` | operate | `{ alerts }` |

### Pay Verify
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/orgs/:orgId/vendors` · `/vendors/:id` | view | Ciphertext never returned. |
| POST | `/orgs/:orgId/vendors/import` | operate | `{ content, format: csv\|tally, dryRun? }` (≤1.5 MB). |
| POST | `/orgs/:orgId/vendors` | operate | Add one vendor → `vendor_new` approval. |
| POST | `/orgs/:orgId/vendors/:id/block` · `/unblock` | operate | Unblock creates an approval. |
| POST | `/orgs/:orgId/vendors/:id/bank-check` | operate | Cashfree penny-drop + GSTIN lookup (503 if not configured). |
| POST | `/orgs/:orgId/vendors/:id/confirm-request` | operate | Emails a confirmation link to the contact **on record**. |
| POST | `/orgs/:orgId/runs` | operate | `{ content, name? }` — screens a payment CSV. |
| GET | `/orgs/:orgId/runs` · `/runs/:id` | view | |
| POST | `/orgs/:orgId/requests` | operate | Urgent request → `urgent_request` approval. |
| GET | `/orgs/:orgId/requests` | view | |
| POST | `/orgs/:orgId/statements` | operate | `{ content }` — flags debits to unverified payees. |
| GET | `/orgs/:orgId/statements` · `/statements/:id` · `/statements/:id/recovery/:row` | view | Recovery pack (1930, bank letter, insurer notice). |

### Approvals & passkeys
| Method | Path | Role | Notes |
|---|---|---|---|
| POST | `/webauthn/register/options` · `/register/verify` | — | Passkey registration (userVerification required). |
| POST | `/webauthn/passkeys/:id/remove` | — | |
| GET | `/orgs/:orgId/approvals?status=` · `/approvals/:id` | view | |
| POST | `/orgs/:orgId/approvals/:id/options` | owner/admin | Challenge bound to the approval's payloadHash. Enforces two-person rule. |
| POST | `/orgs/:orgId/approvals/:id/decide` | approve: owner/admin; reject: operate | `{ decision, response?, reason? }` — approve requires a valid assertion. Conditional write prevents double decisions. |

### Billing
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/orgs/:orgId/billing` | view | |
| POST | `/orgs/:orgId/billing/subscribe` | owner/admin | `{ plan }` → Razorpay subscription id + key id. |
| POST | `/orgs/:orgId/billing/confirm` | owner/admin | Verifies checkout signature. Webhooks remain source of truth. |
| POST | `/orgs/:orgId/billing/cancel` | owner/admin | Cancels at period end. |
