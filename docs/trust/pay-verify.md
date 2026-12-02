# Pay Verify — payment-fraud gate

**Rule:** no new payee, changed bank account or “urgent” instruction gets paid until it has been verified outside the channel it arrived on.

Source: `services/trust/src/lib/pv.mjs` (pure logic, tested in `test/pv.test.mjs`), `src/app/pv-routes.mjs`, `src/app/approvals.mjs`, `src/public/handler.mjs`.

## Vendor list
- **Import formats:** Tally Prime ledger XML (Sundry Creditors; GSTIN, PAN, IFSC, account, email, phone) and CSV with flexible header matching (e.g. "Party Name", "GSTIN/UIN", "IFSC Code", "Bank Account"). A dry-run preview shows new, changed and shared accounts before anything is written.
- **Identity:** vendor key = valid GSTIN → valid PAN → vendor code → normalised name.
- **First import = baseline.** Vendors are `baseline` (known, last-paid) but not `verified`.
- **Later imports:** new vendors → `new` + `vendor_new` approval; changed account or UPI → `changed` + `vendor_change` approval (critical), contacts on record (`knownEmail/knownPhone`) are **never** overwritten by an import.
- **Offline checks:** GSTIN format + state code + checksum, PAN format/entity, GSTIN↔PAN match, IFSC format + RBI branch lookup (Razorpay IFSC API, cached 30 days), account format, UPI format, several vendors sharing one account.
- **Live checks (optional, Cashfree):** penny-drop bank account verification with name match; GSTIN lookup (legal name, status). Off until keys are configured.
- Reverse penny drop is **not** used: RBI restricts it to specific merchant categories.

## Out-of-band confirmation
`confirm-request` emails a one-time link (7 days) to the vendor's email **on record before the change**. The vendor must type the last 4 digits of the new account to confirm (3 wrong tries locks the link) or can deny — a denial blocks the vendor and raises a critical alert.

## Approvals
- Types: `vendor_new`, `vendor_change`, `vendor_unblock`, `payment_run`, `urgent_request`.
- Each approval stores `payloadHash = sha256(canonical({type, refId, details}))`.
- **Approve** requires an owner/admin WebAuthn assertion (user verification required) whose challenge is bound to that approval and payloadHash; stale approvals (account changed again) are refused.
- **Two-person rule** (default on): the person who raised it can't approve it when another approver exists; single-approver orgs are recorded as such.
- **Reject** needs no passkey (blocking is always safe) and blocks the vendor / rejects the run or request.
- Decisions use a conditional write so two approvers can't both act; every decision is written to the audit chain with the credential ID.
- Notifications (email + WhatsApp template) carry only a link to `/app/approve/`; approval by reply is impossible by design.

## Payment-run screening
Upload the bank bulk-payment CSV before release. Flags per line:

| Flag | Severity | Meaning |
|---|---|---|
| UNKNOWN_PAYEE | high | Account/UPI not in the vendor list |
| CHANGED_ACCOUNT | critical | Differs from the last verified account, or vendor change pending |
| BLOCKED_VENDOR | critical | Vendor blocked |
| UNVERIFIED_VENDOR | medium | Known (baseline) but never verified |
| NAME_MISMATCH | high | Payee name doesn't match the vendor that owns the account |
| ABOVE_THRESHOLD | medium | ≥ org approval threshold (default ₹50,000) |
| DUPLICATE_LINE | medium | Same payee and amount twice |

Any critical/high flag or threshold breach → run `pending_approval` + `payment_run` approval; on approval the run is `cleared` with a clearance hash. Raw files aren't stored — only SHA-256 and masked lines.

## Urgent requests
Accounts log any “urgent” request (WhatsApp, call, email) with the claimed requester, payee and amount. It is screened like a one-line run with threshold 0 and always creates a critical `urgent_request` approval.

## Statements & recovery
Upload a bank statement CSV. Debits are parsed (NEFT/IMPS/RTGS/UPI narrations: mode, UPI handle, IFSC, account tail, beneficiary name) and matched to vendors by UPI → account tail + IFSC prefix → name. Debits ≥ the alert threshold (default ₹10,000) to unknown, new (unapproved), changed or blocked payees are flagged; baseline vendors (existing payees from the first import) are not, to avoid alert floods during onboarding, with a **recovery pack**: 1930 / cybercrime.gov.in complaint details, bank recall-and-freeze letter, insurer notice, and audit-chain references.

## Four honest prevention levels
1. Alert. 2. Workflow hold (release only screened, cleared files). 3. Owner as the bank's checker (where the bank supports maker-checker). 4. Detect & recover from the next statement. Anvi never touches funds.
