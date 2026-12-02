# Anvi Trust — data protection & compliance notes

*Engineering notes, not legal advice. Have counsel review before launch (see ACTIONS-FOR-FOUNDER).*

## Roles under India's DPDP Act, 2023
- For **vendor, payment and statement data uploaded by a customer**, the customer is the data fiduciary and Anvi Innovate is a **data processor**. A DPA template should accompany the subscription terms.
- For **Exposure Check leads and app users**, Anvi Innovate is the data fiduciary.

## Data minimisation
- Bank account numbers: KMS-encrypted at rest; only last 4 digits shown; matching by keyed fingerprint.
- Payment runs and statements: raw files are **not stored**, only their SHA-256 and parsed, masked lines.
- Exposure Check: reports expire after 30 days; scan cache after 6 hours; no raw IPs stored (salted hash prefix only).
- Logs: no account numbers, no IP addresses, domains hashed.

## Consent
- Exposure Check report email: explicit checkbox; consent timestamp stored with the lead; leads expire after 2 years.
- WhatsApp alerts: explicit opt-in per user with timestamp; can be turned off in Settings.

## Retention summary
| Data | Retention |
|---|---|
| Audit chain, vendors, approvals, runs, statements | Life of the account (customer can request deletion at exit) |
| Audit anchors (S3 Object Lock) | 400 days, immutable |
| Scan snapshots | 400 days |
| Notifications | 180 days |
| Exposure Check reports | 30 days |
| Leads | 2 years |
| Logs | 30 days |

## Regulatory context the product supports (not certifies)
- CERT-In incident reporting (6 hours) and 180-day log expectation: the audit chain + recovery pack help customers meet these.
- CERT-In AI Security Auditing Guidelines (Nov 2026) §9.7: relevant to AI Assurance engagements, not to Pay Verify.

## Not yet done
- No SOC 2 / ISO 27001 certification (stated publicly on /trust).
- No external penetration test yet.
- DPA and subscription terms need legal drafting.
