# Actions for the founder

Everything below needs **your** account, signature, money or judgement. The software is built and deployed; these items switch features on or remove business/legal risk. Tick them off and edit freely.

Legend: 🔴 blocks revenue or creates risk now · 🟠 needed before the first paying customer · 🟢 improves growth

---

## 1. Switch on revenue

| # | Action | Why | How | Status |
|---|---|---|---|---|
| 1.1 🔴 | **Request Amazon SES production access** (us-east-1) | Until then, alert and report emails only reach verified addresses — customers won't get emails | AWS console → SES (us-east-1) → Account dashboard → *Request production access*. Use case: transactional security alerts and requested reports; mention opt-in and unsubscribe. Usually approved in ~24 h | ☐ |
| 1.2 🔴 | **Create a Razorpay account** (business KYC with Udyam/GST) | Online subscriptions and fix-pack payments | Create 6 monthly plans (prices in `services/trust/src/lib/plans.mjs`), webhook to `https://trust-api.anviinnovate.com/billing/webhook`, then store keys in SSM — see `docs/trust/integrations.md` | ☐ |
| 1.3 🟠 | **Decide GST treatment** of plan prices (inclusive or exclusive) and add GSTIN on invoices | Razorpay invoices and the pricing page say "+ GST" | Talk to your CA; update Razorpay plan amounts if GST-inclusive | ☐ |
| 1.4 🟠 | **WhatsApp Business (Meta Cloud API)** | WhatsApp alerts (email + in-app work already) | Verify the business in Meta Business Manager, add a phone number, create the utility template `anvi_alert` (body in `docs/trust/integrations.md`), generate a permanent system-user token, store `/anvi/trust/whatsapp` in SSM | ☐ |
| 1.5 🟢 | **Cashfree Verification Suite** account | Live bank-account name match and GSTIN lookup | Sign up, enable *2FA public key*, store `/anvi/trust/cashfree` with `publicKey` in SSM. Offline checks work without it | ☐ |

## 2. Legal & trust (before the first paid customer)

| # | Action | Why | Status |
|---|---|---|---|
| 2.1 🔴 | **Trademark search & new product brand.** "AegisGate" is no longer used publicly; products now use descriptive names under the Anvi house brand (Exposure Check, Watch, Pay Verify, Business Shield). Commission a search (IP India classes 9 & 42) for "Anvi" + any new product name before filing | Avoid a dispute with aegisgatesecurity.io and others | ☐ |
| 2.2 🔴 | **Counsel opinion** on: (a) passive Exposure Check scans of third-party domains and owner-verified deep checks under the IT Act; (b) Pay Verify as a verification-only service (no funds handled) under RBI rules; (c) storing vendor bank details under DPDP | Confirms the legal footing the product is designed around | ☐ |
| 2.3 🟠 | **Subscription terms + Data Processing Agreement** (Anvi as processor for customer vendor/payment data) | Required by DPDP and by every serious buyer | ☐ |
| 2.4 🟠 | **Update the Privacy Policy** (`/privacy`) to cover Exposure Check leads, WhatsApp opt-in, Pay Verify data in AWS Mumbai, retention periods (see `docs/trust/compliance.md`) | Current policy predates these products | ☐ |
| 2.5 🟠 | **Independent penetration test** of `trust-api.anviinnovate.com` and `/app` (a CERT-In empanelled firm also becomes a partner lead) | Security buyers will ask | ☐ |
| 2.6 🟠 | **Unpublish the Gumroad/Polar "AegisGate $149" listing** | It sells an 8 KB prototype and contradicts the site | ☐ |
| 2.7 🔴 | **Delete the scraped lead files** in `~/Documents/AAAAA_Projects_Guide/24h-money-challenge/` (the Demo Engine lead pack with personal Gmail/Yahoo addresses). Confirmed **not** in the public GitHub repo | GDPR/CAN-SPAM/DPDP exposure | ☐ |
| 2.8 🟢 | Consider converting from proprietorship/MSME to **Pvt Ltd** and applying for **DPIIT** recognition | Enterprise procurement and GeM relaxations | ☐ |

## 3. Accounts & housekeeping

| # | Action | Status |
|---|---|---|
| 3.1 🟠 | **Confirm the SNS alarm subscription** email sent to hello@anviinnovate.com ("AWS Notification - Subscription Confirmation") so you receive production alarms | ☐ |
| 3.2 🟠 | **Move DMARC for anviinnovate.com from `p=none` to `p=quarantine`, then `p=reject`** after checking Zoho + SES pass. Our own Exposure Check shows this as the top issue — practise what we sell | ☐ |
| 3.3 🟢 | Create `security@anviinnovate.com` in Zoho and update `securityEmail` in `frontend/src/data/company.js` and `public/.well-known/security.txt` | ☐ |
| 3.4 🟢 | Add a business phone number: set `phone` in `frontend/src/data/company.js` | ☐ |
| 3.5 🟠 | **Make the GitHub repo private** or keep it public deliberately (no secrets are in it; strategy docs are kept out). Earlier `docs/gtm/` research is public | ☐ |
| 3.6 🟢 | Set the GitHub Actions secret `AWS_ROLE_ARN` (OIDC role) if you want `deploy.yml` to deploy on pushes to `main`; merge `feat/assessment-engine-and-deploy` into `main` when ready | ☐ |
| 3.7 🟢 | Rotate the Google OAuth client secret that was flagged as exposed in a local `.env.local` earlier, if not already done | ☐ |

## 4. Go to market (from the plan)

| # | Action | Status |
|---|---|---|
| 4.1 🔴 | Run the Exposure Check on 20 target companies' domains and use the findings to open conversations (only share a company's report with that company) | ☐ |
| 4.2 🔴 | Recruit **3 CA firms** for the Pay Verify pilot (10 SMBs). Offer: free trial for clients + recurring share. Use the CA pitch in the internal hub playbooks | ☐ |
| 4.3 🟠 | Week-8 go/no-go (31 Jan 2027): ≥5 of 10 pilots willing to pay for Pay Verify, ≥2 CA firms reselling, ≥1 real fraud attempt caught | ☐ |
| 4.4 🟠 | Line up first **AI Assurance** engagement (AI Value Audit or AI security exposure scan) through your network | ☐ |
| 4.5 🟢 | Post the free Exposure Check in CA, industry and founder WhatsApp/LinkedIn groups | ☐ |

## 5. Things I could not verify without you
- **Passkey approval end-to-end** needs a real phone/laptop authenticator: sign in at `/app/`, create your organisation, register a passkey in Settings, import a sample vendor CSV twice with a changed account, then approve the change from the approval link.
- **Email delivery** of alerts/reports (blocked by SES sandbox — item 1.1).
- **Razorpay checkout** (needs item 1.2).

---
*Where things live:* code `services/trust`, infra `infra/trust`, docs `docs/trust`. Private credentials for internal/admin sites: `~/Documents/anviinnovate.com-projects/.credentials/`. Internal strategy: internal.anviinnovate.com.
