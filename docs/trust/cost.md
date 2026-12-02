# Anvi Trust — cost model

Design goal: **near-zero idle cost**, linear cost with usage, hard caps on abuse.

| Choice | Why it's cheap |
|---|---|
| Lambda arm64, esbuild-minified bundles, AWS SDK from the runtime | ~20% cheaper than x86; small packages → short cold starts |
| API Gateway HTTP API (not REST) | ~70% cheaper per request |
| DynamoDB on-demand, KEYS_ONLY GSI2, TTL on transient items | No provisioned capacity; TTL deletes are free |
| One table, few functions | Fewer resources to pay for and operate |
| Scan cache (6 h) and per-IP / global limits, reserved concurrency (10 public, 5 worker) | Caps worst-case spend from abuse |
| SQS fan-out for Watch | Pay per message; failures isolated to a DLQ |
| S3 Object Lock anchors → Glacier Instant Retrieval after 30 days | Tiny daily JSON objects |
| CloudWatch log retention 30 days | Stops unbounded log storage |
| One KMS key | $1/month + requests; matching uses HMAC fingerprints so most operations don't call KMS |
| No NAT gateway, no WAF, no always-on compute | Avoids ~$30–$40/month each |

## Rough monthly cost (Mumbai, list prices, excluding free tier)

| Scenario | Estimate |
|---|---|
| Idle (no customers) | ≈ $1.5–3 (KMS key, alarms, Secrets/SSM free tier, tiny storage) |
| 1,000 Exposure Checks + 100 watched domains + 50 orgs with Pay Verify | ≈ $5–12 |
| 10,000 checks + 1,000 domains + 500 orgs | ≈ $30–60 |

Variable external costs: Cashfree verification (~₹3–5 per bank check), WhatsApp utility messages (~₹0.12–0.15 each), Razorpay fees (~2% per transaction).

## If costs grow
- Raise the scan cache window or lower `SCAN_GLOBAL_DAILY`.
- Move Watch to every-other-day for the cheapest plan.
- Add AWS WAF only if abuse appears (~$5/month + per-rule fees).
