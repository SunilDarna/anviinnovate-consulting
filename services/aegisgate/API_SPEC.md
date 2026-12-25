# AegisGate API & Flight Recorder Specification

## 1. Endpoints (`server.py`)
- `GET /health` -> `200 OK`: `{"status": "ok", "chain_valid": bool, "audit_entries": int, "stats": {...}}`
- `POST /v1/tools/verify` (REST JSON tool gate)
  - Headers: `X-Aegis-Session` (optional), `X-Aegis-User` (optional, for IDOR checks)
  - Body: `{"tool_name": str, "args": dict}`
  - Response: `200 OK` (`{"allowed": true}`) or `403 Forbidden` (`{"allowed": false, "reason": "..."}`)
  - Block reasons: `TOOL_DENIED_BY_POLICY`, `DANGEROUS_ARGUMENT_BLOCKED`, `REFUND_EXCEEDS_MAX_<N>`, `IDOR_USER_MISMATCH`, `INFINITE_TOOL_LOOP_DETECTED`, `HITL_APPROVAL_REQUIRED`
- `POST /v1/chat/completions` (OpenAI-compatible HTTP proxy; supports `AEGIS_MOCK_UPSTREAM=1` for offline synthetic evaluation)
  - Headers: `X-Aegis-Session` (optional)
  - Enforces session budget (`429 DENIAL_OF_WALLET_BUDGET_EXCEEDED`), prompt injection (`403 PROMPT_INJECTION_DETECTED`), reversible PII/secret vault, Canary trap (`403 SYSTEM_PROMPT_CANARY_LEAK_BLOCKED`), and `<untrusted_tool_data>` wrapping.

## 2. Flight Recorder JSONL Event Format (`engine.py`)
Each line in `AEGIS_LOG_PATH` is canonical sorted JSON chained via HMAC-SHA256:
```json
{
  "ts": 1733400000000,
  "event_type": "TOOL_BLOCKED",
  "session_id": "s1",
  "verdict": "BLOCKED",
  "details": {"tool": "exec_shell"},
  "prev_hash": "0000...0000",
  "entry_hash": "<hmac-sha256-hex>"
}
```
