# AegisGate — Zero-Trust AI & MCP Runtime Proxy

Deploy a deterministic AI & MCP security layer inside your own VPC in 60 seconds (`<5ms` latency, zero SaaS egress).

## Quickstart (Docker)
```bash
docker compose up --build -d
```
Point any OpenAI-compatible SDK or agent to AegisGate:
```bash
export OPENAI_BASE_URL=http://localhost:8080/v1
```

## Quickstart (Python 3.10+ Stdlib — Zero External Dependencies)
```bash
python3 server.py
# Run built-in 5-attack security verification suite:
python3 test_aegisgate.py
```

## Included Protections
1. **KYA (Know Your Agent) Mandates:** Bind agents to human principals with `max_spend`, `allowed_tools`, and `ttl`.
2. **Canary & Taint Traps:** Detect prompt injection and untrusted RAG/MCP payload hijacks.
3. **Reversible PII & Secret Vault:** Redact AWS keys (`AKIA...`), OpenAI/Anthropic tokens (`sk-...`), JWTs, and emails before LLM egress.
4. **Action & IDOR Policy Firewall:** Block unauthorized tool arguments, SSRF (`169.254.169.254`), and spend/refund overages.
5. **SHA-256 Flight Recorder:** Tamper-evident hash-chained audit logs for EU AI Act, ISO 42001, and SOC2.

Support & Enterprise VPC Hardening: **hello@anviinnovate.com** | https://anviinnovate.com
