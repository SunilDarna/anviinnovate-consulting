# Anvi Trust — integrations

All integrations are **optional at runtime**: when their configuration is absent the product degrades gracefully (feature hidden or a clear "not switched on yet" message). Configuration lives in SSM Parameter Store, region **ap-south-1**, as SecureString JSON.

## Razorpay (subscriptions, fix packs)
Parameter `/anvi/trust/razorpay`:
```json
{ "keyId": "rzp_live_xxx", "keySecret": "xxx", "webhookSecret": "xxx",
  "plans": { "watch_starter": "plan_xxx", "watch_business": "plan_xxx", "pv_starter": "plan_xxx",
             "pv_growth": "plan_xxx", "pv_pro": "plan_xxx", "shield": "plan_xxx" } }
```
1. In the Razorpay dashboard create monthly plans matching `src/lib/plans.mjs` prices (₹999, ₹2,499, ₹1,499, ₹4,999, ₹9,999, ₹5,999 + GST as configured).
2. Webhook URL `https://trust-api.anviinnovate.com/billing/webhook`, events: `subscription.*`, `payment.captured`, `order.paid`; copy the secret into `webhookSecret`.
3. Store the parameter:
```bash
aws ssm put-parameter --region ap-south-1 --name /anvi/trust/razorpay --type SecureString --overwrite --value file://razorpay.json
```
Config is cached for 5 minutes per Lambda container.

## Cashfree Verification Suite (live bank & GSTIN checks)
Parameter `/anvi/trust/cashfree`: `{ "clientId": "...", "clientSecret": "...", "env": "production", "publicKey": "-----BEGIN PUBLIC KEY-----\\n..." }` (or `"env": "sandbox"`). `publicKey` enables 2FA request signing (`x-cf-signature`), needed because Lambda has no fixed IP.
Endpoints used (verified against Cashfree docs, Dec 2026): `POST /verification/bank-account/sync` (bank_account, ifsc, name, phone → account_status, account_status_code, name_at_bank, name_match_result, name_match_score), `POST /verification/gstin` (GSTIN → legal_name_of_business, gst_in_status, valid). Cashfree requires either IP allow-listing or 2FA public-key signing — Lambda has no fixed IP, so enable the **public-key signature** option or route through a NAT with a static IP (adds cost). See ACTIONS.

## WhatsApp Business (Meta Cloud API)
Parameter `/anvi/trust/whatsapp`: `{ "token": "<permanent system-user token>", "phoneNumberId": "...", "template": "anvi_alert", "lang": "en" }`.
Create a **utility** template named `anvi_alert` with body:
```
Anvi alert: {{1}}
Review: {{2}}
```
Messages never ask for a reply-based approval. Recipients opt in from Settings (consent timestamp stored).

## Amazon SES (email)
Sends from `hello@anviinnovate.com` using the verified domain identity in **us-east-1** (DKIM/SPF/DMARC already configured by the main stack). The account is in the **SES sandbox** — request production access before launch.

## IFSC lookup
`https://ifsc.razorpay.com/<IFSC>` (public, no key). Results cached 30 days in DynamoDB.

## Google sign-in
Unchanged: the main stack (`api.anviinnovate.com/auth/google`) issues the `anvi_session` cookie; Anvi Trust verifies it with the key at `/anviinnovate/auth/session_jwt_secret` (us-east-1).
