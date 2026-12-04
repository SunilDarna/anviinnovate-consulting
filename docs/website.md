# anviinnovate.com — website

Astro (static) + React islands, hosted on S3 + CloudFront (stack `anviinnovate`, us-east-1). Deploy with `./scripts/deploy-site.sh` (bakes `PUBLIC_API_BASE`; `PUBLIC_TRUST_API` defaults to `https://trust-api.anviinnovate.com`).

## Information architecture (Dec 2026)
| Section | Pages |
|---|---|
| Products | `/check` (free Exposure Check), `/business-shield` (Watch + Pay Verify), `/pricing` (plans + fix packs, no prices), `/quote` (quote estimator), `/app/` (customer app), `/app/approve/` (passkey approvals), `/confirm` (vendor confirmation) |
| AI Assurance | `/ai-assurance` (AI services, quoted per engagement) |
| Services | `/clients` (Forward Deployed AI Engineers), `/services/hire-train-deploy`, `/commercials`, `/partners`, `/commitments` |
| Resources | Security Hub (security.anviinnovate.com), `/faq`, `/trust`, `/security`, `/privacy`, `/terms` |
| Company | `/about`, `/vendor`, `/contact` |

Redirects (`astro.config.mjs`): `/platform`, `/solutions`, `/ai-security`, `/services` → `/ai-assurance`; legacy talent URLs → `/clients`.

Navigation and company details live in `frontend/src/data/company.js` (single source). Phone number is `null` until set.

## Security headers
CloudFront response-headers policy `anviinnovate-site-security-headers`: HSTS (1 year), `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, CSP `frame-ancestors 'self'; base-uri 'self'; object-src 'none'`, `Permissions-Policy`.

## Content rules
- No performance or security claims without published, reproducible evidence.
- No certification claims (SOC 2 / ISO 27001 not held).
- "AegisGate" is no longer used publicly pending trademark clearance; the AI security work is described under AI Assurance.
