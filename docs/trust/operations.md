# Anvi Trust — operations

## Deploy
```bash
./scripts/deploy-trust.sh        # tests → creates the fingerprint pepper if missing → sam build (esbuild) → sam deploy (ap-south-1)
./scripts/deploy-site.sh         # builds the Astro site with PUBLIC_API_BASE and deploys to S3/CloudFront
```
CI (`.github/workflows/ci.yml`) runs unit tests, bundle checks, the frontend build and `sam validate --lint` on every branch push and PR. `deploy.yml` deploys both stacks on pushes to `main` (needs the `AWS_ROLE_ARN` secret).

Stack: `anvi-trust` (ap-south-1). Outputs: `ApiUrl`, `TableName`, `AnchorBucket`, `ScanQueueUrl`, `JobsFunction`.

## Configuration
| What | Where |
|---|---|
| Plans/limits (prices are used only by the quote estimator and Razorpay) | `services/trust/src/lib/plans.mjs` (deploy to change) |
| Payment/verification/WhatsApp credentials | SSM `/anvi/trust/{razorpay,cashfree,whatsapp}` — see [integrations.md](integrations.md) |
| Fingerprint pepper | SSM `/anvi/trust/fingerprint_pepper` (created once by the deploy script — **never** change casually) |
| Scan limits | `SCAN_PER_IP_HOURLY`, `SCAN_GLOBAL_DAILY` env vars (defaults 10, 3000) |

## Monitoring
- SNS topic `anvi-trust-alarms` → email (confirm the subscription email once).
- Alarms: API 5xx ≥ 5 in 5 min; scan DLQ not empty; scheduled job errors.
- Logs: CloudWatch, JSON lines, 30-day retention. Access log group `/anvi-trust/api-access`.

## Runbooks
**Run a job manually**
```bash
FN=$(aws cloudformation describe-stacks --region ap-south-1 --stack-name anvi-trust --query "Stacks[0].Outputs[?OutputKey=='JobsFunction'].OutputValue" --output text)
aws lambda invoke --region ap-south-1 --function-name "$FN" --payload '{"job":"anchor"}' --cli-binary-format raw-in-base64-out /dev/stdout
```
Jobs: `watch-dispatch`, `anchor`, `monthly-report`.

**DLQ alarm fired** — inspect messages in the `ScanDLQ` queue (usually a domain that times out); fix and redrive from the SQS console.

**Customer reports a fraudulent payment** — open their workspace (CA console or admin), Statements → Recovery pack; make sure 1930 was called; export the audit log; the anchored head for the day is in `s3://anvi-trust-anchors-<acct>/anchors/<day>.json`.

**Restore data** — DynamoDB point-in-time recovery (35 days) → restore to a new table, then point `TABLE_NAME` at it via a stack parameter change (or copy items back).

**Rotate the session key** — rotating `/anviinnovate/auth/session_jwt_secret` (us-east-1) signs everyone out of both stacks; caches refresh within 5 minutes.

**Suspected key/secret leak** — rotate the affected SSM parameter (Razorpay/Cashfree/WhatsApp), then redeploy nothing (5-minute cache) or force by updating any env var.

## Release checklist
1. `npm test` in `services/trust` green; `npm run build` in `frontend` green.
2. `./scripts/deploy-trust.sh`, then smoke test: `POST /exposure/scan` for `anviinnovate.com`, `GET /me` → 401 without cookie, preflight `OPTIONS /orgs` → 204 with CORS headers.
3. `./scripts/deploy-site.sh`, then open `/check`, `/app/`, `/pricing` in a browser.
4. Commit and push.
