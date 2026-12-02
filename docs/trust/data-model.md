# Anvi Trust — data model (DynamoDB `AnviTrust`, ap-south-1)

Single table, on-demand capacity, point-in-time recovery, deletion protection, TTL on `ttl`.

| Index | Keys | Use |
|---|---|---|
| Table | `PK`, `SK` | all items |
| GSI1 (ALL) | `GSI1PK`, `GSI1SK` | user → orgs, invites by email, leads/purchases listings |
| GSI2 (KEYS_ONLY) | `GSI2PK`, `GSI2SK` | job enumeration: all orgs, all watched domains, all audit heads |

## Items

| PK | SK | Purpose | Notable attributes | TTL |
|---|---|---|---|---|
| `ORG#<orgId>` | `META` | Organisation | name, kind, gstin, plan, planStatus, trialEndsAt, subscriptionId, settings{approvalThreshold, statementAlertThreshold, twoPersonRule}; `GSI2PK=ORG` | — |
| `ORG#<orgId>` | `MEMBER#<sub>` | Membership | role (owner/admin/accountant/ca/viewer), email; `GSI1PK=USER#<sub>` | — |
| `ORG#<orgId>` | `INVITE#<email>` | Pending invite | role; `GSI1PK=INVITE#<email>` | 30 d |
| `ORG#<orgId>` | `DOMAIN#<domain>` | Watched domain | verified, verifyToken, lastGrade, openFindings[]; `GSI2PK=WATCH` | — |
| `ORG#<orgId>` | `SCAN#<domain>#<iso>` | Scan snapshot | grade, score, findings | 400 d |
| `ORG#<orgId>` | `VENDOR#<id>` | Vendor | key, name, gstin, pan, ifsc, upi, **accountEnc** (KMS), accountMasked, accountTail, currentFp, baselineFp, verifiedFp, knownEmail/knownPhone (contacts on record), status, checks[], ifscInfo, bankCheck | — |
| `ORG#<orgId>` | `CHANGE#<vendorId>#<iso>#<id>` | Bank-detail change / vendor confirmation | from/to (masked), source, outcome | — |
| `ORG#<orgId>` | `APPROVAL#<id>` | Approval | type, refId, title, summary, details, **payloadHash**, status, decidedBy, proof{credentialId, userVerified}, singleApprover | — |
| `ORG#<orgId>` | `RUN#<id>` | Screened payment run | fileHash, summary, lines (masked), status | — |
| `ORG#<orgId>` | `REQ#<id>` | Urgent request | requester, channel, amount, payee (masked), flags, status | — |
| `ORG#<orgId>` | `STMT#<id>` | Statement review | fileHash, debits (reviewed), suspiciousCount | — |
| `ORG#<orgId>` | `AUDIT#<seq:12>` | Audit entry | seq, at, type, actor, ref, data, prevHash, **hash** | — |
| `ORG#<orgId>` | `AUDITHEAD` | Chain head | seq, hash; `GSI2PK=AUDITHEAD` | — |
| `ORG#<orgId>` | `ANCHOR#<day>` | Daily anchor reference | seq, hash, objectKey | 400 d |
| `ORG#<orgId>` | `NOTE#<iso>#<id>` | In-app notification | severity, title, body, link | 180 d |
| `USER#<sub>` | `PROFILE` | User profile | whatsapp (E.164), whatsappConsentAt, notify{email, whatsapp} | — |
| `USER#<sub>` | `PASSKEY#<credId>` | WebAuthn credential | publicKey (b64url), counter, transports, deviceName | — |
| `USER#<sub>` | `CHALLENGE#reg` / `CHALLENGE#auth#<approvalId>` | WebAuthn challenge | challenge, payloadHash | 5 min |
| `REPORT#<id>` | `META` | Exposure Check report | domain, report | 30 d |
| `EXPO#<domain>` | `LATEST` | Scan cache | reportId | 6 h |
| `LEAD#<id>` | `META` | Exposure Check lead (consented) | email, whatsapp, domain, grade, consentAt; `GSI1PK=LEADS#EXPOSURE` | 2 y |
| `CONFIRM#<token>` | `META` | Vendor confirmation link | orgId, vendorId, fp, tail, tries, usedAt | 7 d |
| `BILLING#SUB#<id>` | `META` | Razorpay subscription → org | orgId, plan | — |
| `PURCHASE#<orderId>` | `META` | Fix-pack order | pack, email, domain, status; `GSI1PK=PURCHASES` | — |
| `WEBHOOK#<eventId>` | `META` | Webhook idempotency marker | event | 30 d |
| `IFSC` | `<ifsc>` | IFSC lookup cache | bank, branch, city | 30 d |
| `RATE#<bucket>` | `<ipHash>#<window>` | Rate-limit counter | count | window |

## Conventions

- IDs are random base64url (crypto.randomBytes). Raw IP addresses are never stored — only a truncated SHA-256.
- Bank account numbers exist in plaintext only in Lambda memory during import/verification. At rest: KMS ciphertext (encryption context `{org, purpose:"vendor-account"}`), an HMAC fingerprint (pepper in SSM) and the last 4 digits.
- Payment files and statements are not stored raw; only their SHA-256 and the parsed, masked lines.
