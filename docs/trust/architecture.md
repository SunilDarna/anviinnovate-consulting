# Anvi Trust — architecture

Anvi Trust is the product backend behind three offers:

| Offer | Audience | Where |
|---|---|---|
| **Exposure Check** (free) | Any business with a domain | `anviinnovate.com/check` |
| **Watch** (quoted per business) | Businesses that want daily monitoring | `anviinnovate.com/app/#watch` |
| **Pay Verify** (quoted per business) | Finance teams paying vendors | `anviinnovate.com/app/` |

All three share one core: **log → notify → prevent**, with a tamper-evident record.

## Components

```
 Browser (anviinnovate.com: Astro static + React islands)
   │  session cookie anvi_session (Domain=anviinnovate.com, HttpOnly, SameSite=Lax)
   ▼
 trust-api.anviinnovate.com  ── API Gateway HTTP API (ap-south-1), CORS: anviinnovate.com only, throttled
   ├── ExposureFn   POST /exposure/scan …            public, reserved concurrency 10, per-IP + global limits
   ├── AppFn        /me /orgs/* /webauthn/* /ca/*    authenticated (verifies HS256 session JWT)
   ├── PublicFn     /confirm/* /billing/*            vendor confirmation, fix-pack checkout, Razorpay webhook
   │
   ├── DynamoDB  AnviTrust (on-demand, PITR, deletion protection, TTL, GSI1, GSI2 keys-only)
   ├── KMS       alias/anvi-trust-fields — field encryption of vendor bank accounts
   ├── SSM       /anvi/trust/* — pepper, Razorpay, Cashfree, WhatsApp config (SecureString)
   └── SES (us-east-1, verified domain) — email alerts
 EventBridge Scheduler (Asia/Kolkata)
   ├── 02:30 daily  → JobsFn {job:"watch-dispatch"} → SQS ScanQueue → WorkerFn (concurrency 5) → DLQ after 3 tries
   ├── 00:15 daily  → JobsFn {job:"anchor"}  → S3 anvi-trust-anchors-<acct> (Object Lock GOVERNANCE 400 days)
   └── 09:00 on 1st → JobsFn {job:"monthly-report"}
 CloudWatch alarms → SNS anvi-trust-alarms (email): API 5xx, DLQ not empty, job errors
```

The main site stack (`anviinnovate`, us-east-1) owns Google sign-in and issues the session cookie. Anvi Trust verifies the same JWT using the signing key from SSM in us-east-1 (cross-region read, cached 5 minutes). No new login system was introduced.

## Why this shape

- **Separate stack in Mumbai.** Customer data (vendor lists, bank-account ciphertext, audit logs) stays in India, which is a selling point under the DPDP Act and for Indian SMBs. The main site stack is untouched by product releases.
- **Few, router-style Lambdas** bundled with esbuild (≈0.6 MB for the app API) — fewer cold starts and one place to enforce auth per surface.
- **Single-table DynamoDB on demand** — no idle cost, predictable access patterns (see [data-model.md](data-model.md)).
- **No customer funds are touched.** Pay Verify works on vendor lists, payment files and statements; prevention is through workflow holds and passkey approvals ([pay-verify.md](pay-verify.md)).

## Key flows

### Exposure Check
1. Visitor submits a domain → ExposureFn normalises it, checks a 6-hour cache, applies per-IP (10/hour) and global (3,000/day) limits.
2. Passive scan runs in parallel (DNS, lookalikes, homepage, TLS, Shodan InternetDB, crt.sh) with per-section timeouts; total ≈8–15 s.
3. Findings are scored into an A–F grade, stored for 30 days and returned. Optional email of the report requires explicit consent.

### Watch
1. Member adds a domain → immediate scan → `DOMAIN#` item with `GSI2PK=WATCH`.
2. Ownership proof: TXT `anvi-verify=<token>` on the domain unlocks deep checks.
3. Daily dispatch enqueues due domains (daily on paid plans, weekly on free); workers re-scan, diff findings, alert on new high/critical findings and on fixes.

### Pay Verify
1. Vendor list import (Tally XML / CSV) → fingerprints + KMS ciphertext; first import = baseline.
2. Later imports detect bank changes and new payees → `APPROVAL#` items, owners alerted (email/WhatsApp link).
3. Approval page → WebAuthn assertion bound to the approval's `payloadHash` → decision recorded atomically → side effects (vendor verified/blocked, run cleared, request approved).
4. Payment runs and urgent requests are screened against the verified list; statements are checked for debits to unverified payees, with a recovery pack.
5. Every step appends to the org's hash chain; the daily anchor job writes chain heads to Object Lock storage.

## Repository layout

```
services/trust/            Lambda source (ESM), tests (node:test)
  src/lib/                 http, auth, db, crypto, audit, validate, csv, pv, plans, orgs, notify, providers, razorpay
  src/exposure/            scanner + public API
  src/app/                 authenticated routes (core, watch, pv, approvals, billing)
  src/public/              vendor confirmation, fix-pack checkout, webhook
  src/jobs/                scheduled + SQS jobs
infra/trust/template.yaml  SAM template (ap-south-1)
scripts/deploy-trust.sh    tests → secrets bootstrap → build → deploy
frontend/src/pages/check.astro, app/, confirm.astro, pricing.astro, business-shield.astro, ai-assurance.astro
frontend/src/components/ExposureCheck.jsx, trust/*.jsx
```
