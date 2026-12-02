# Exposure Check & Watch — scanner

Source: `services/trust/src/exposure/scan.mjs` (tests: `test/scan.test.mjs`).

## Legal guardrail: passive by default
The public Exposure Check runs **only** against information the domain publishes or that public indexes already hold:

| Check | What we do | Source |
|---|---|---|
| Email authentication | DNS TXT/MX lookups: SPF, DMARC, 17 common DKIM selectors, MTA-STS, TLS-RPT, BIMI | Public DNS (1.1.1.1, 8.8.8.8) |
| Lookalike domains | Generate ≤140 permutations (omission, repetition, transposition, adjacent key, homoglyph, hyphenation, TLD swap, common suffixes) and resolve NS/MX | Public DNS |
| Website | One `GET /` on the domain and `www.` (≤4 same-scheme redirects), one `GET http://` to test redirect | The site itself, like any visitor |
| TLS | One TLS handshake on :443 | The site itself |
| Exposure | Ports/CVEs already indexed for the domain's A records; subdomains from certificate transparency | Shodan InternetDB (free, no key), crt.sh |

**Deep checks** (GET of known sensitive paths such as `/.env`, `/.git/HEAD`, `/backup.sql`, with a 2 KB range and signature match) run **only** inside Watch, and only after the customer proves ownership by publishing `anvi-verify=<token>` as a TXT record. This keeps us clear of unauthorised access concerns under the IT Act; counsel should still confirm (see ACTIONS-FOR-FOUNDER).

## Findings and scoring
Each finding has `id`, `area` (email/lookalike/web/exposure), `severity` (critical/high/medium/low/info), plain-English `title`/`detail`, a `fix`, and penalty `points`. Score = 100 − Σpoints (floor 0). Grade: A ≥ 90, B ≥ 80, C ≥ 65, D ≥ 50, E ≥ 35, else F.

| ID | Severity | Points |
|---|---|---|
| DMARC_MISSING | critical | 22 |
| DMARC_NONE | high | 14 |
| DMARC_PARTIAL | medium | 6 |
| SPF_MISSING / SPF_MULTIPLE | high | 8 |
| SPF_PASS_ALL | critical | 12 |
| SPF_LOOKUPS (>10) | medium | 4 |
| DKIM_NOT_FOUND | medium | 5 |
| MTA_STS_MISSING | low | 2 |
| LOOKALIKE_MAIL | high | 6 + 2×n (≤15) |
| LOOKALIKE_REG | low | 2 |
| NO_HTTPS / TLS_INVALID | high | 10 |
| TLS_EXPIRING | medium/high | 5 |
| HTTP_NO_REDIRECT | medium | 3 |
| NO_HSTS / NO_FRAME_PROTECTION / VERSION_LEAK | low | 2 |
| RISKY_PORTS (non-CDN hosts) | high | 5 + 3×n (≤15) |
| KNOWN_CVES (version-matched by the index) | critical | 8 + n (≤18) |
| RISKY_SUBDOMAINS | medium | 4 |
| EXPOSED_FILES (deep) | critical | 25 |

## Limits and abuse controls
- Domain normalisation rejects IPs, `localhost`, internal/test TLDs and malformed labels.
- 6-hour cache per domain; 10 scans/hour/IP; 3,000/day globally; Lambda reserved concurrency 10; API throttling.
- Typical runtime 8–15 s; every section has its own timeout so one slow source never fails the scan.

## Watch cadence
Free plan: weekly. Paid plans and trial: daily (dispatch at 02:30 IST). New high/critical findings and resolved findings trigger alerts; snapshots kept 400 days.
