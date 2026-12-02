# Anvi Trust — security design

## Assets
Vendor bank details, approval decisions, the audit chain, customer identity/sessions, Razorpay/Cashfree/WhatsApp credentials, Exposure Check leads.

## Threats and controls

| Threat | Control |
|---|---|
| Attacker hijacks the owner's WhatsApp or mailbox and "approves" a payment | Approvals only via WebAuthn passkey with user verification, challenge bound to the specific approval and payloadHash; notifications contain links, never reply-to-approve |
| Insider raises and approves their own fraudulent payee | Two-person rule (default on); every decision recorded with credential ID in the audit chain |
| Approval made against stale data (account changed again) | `newFp` in approval details must equal the vendor's current fingerprint at decision time |
| Double decisions / races | Conditional update `status = pending`; audit append is a conditional transaction on the chain head |
| Tampering with history | Per-org SHA-256 hash chain; daily anchor of all heads to S3 Object Lock (GOVERNANCE, 400 days); verification on every audit view |
| Bank account numbers leaking from the database | KMS field encryption (dedicated key, rotation on, encryption context per org); HMAC fingerprints with a secret pepper for matching; only last-4 in UI, alerts and logs |
| Session theft / CSRF | HttpOnly Secure SameSite=Lax cookie on anviinnovate.com; CORS allows only anviinnovate.com; state-changing routes need JSON content-type (preflight) |
| Cross-tenant access | Every org route calls `authorize(user, orgId, capability)` which loads the membership item; IDs are validated |
| Scanner abuse (attacking third parties via us) | Passive-only public scans; deep checks only after DNS ownership proof; IP/global rate limits; reserved concurrency |
| Webhook forgery / replay | HMAC-SHA256 signature on the raw body with the webhook secret; idempotency marker per event id |
| Vendor-confirmation link brute force | 24-byte tokens, 7-day TTL, 3 wrong last-4 attempts lock the link, per-IP rate limit |
| Secrets in code | All secrets in SSM SecureString; none in git; Lambda roles scoped to `/anvi/trust/*` and the single session-key parameter |
| Supply chain | Two runtime dependencies (`@simplewebauthn/server`, `fast-xml-parser`), pinned exact versions, lockfile committed, AWS SDK provided by the runtime, CI runs tests and bundling |
| Data exposure via logs | Structured logs without PII: domains hashed, no IPs, no account numbers; 30-day retention |

## Residual risks (accepted / to address)
- SES is in sandbox until production access is granted — email alerts to unverified recipients fail silently (in-app notifications still work). See ACTIONS-FOR-FOUNDER.
- WhatsApp alerts need an approved Meta template; until then alerts are email + in-app.
- No WAF in front of the HTTP API (cost); mitigated by throttling, rate limits and reserved concurrency. Add AWS WAF if abuse appears.
- No third-party penetration test yet — schedule before the first paying customer goes live (ACTIONS).
- Fingerprint pepper rotation requires re-fingerprinting all vendors; there is no automated rotation.
