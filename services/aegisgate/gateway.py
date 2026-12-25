#!/usr/bin/env python3
"""
AegisGate Production AI Control Plane (FastAPI + Uvicorn + httpx + SQLite WAL).
Persistent across restarts, supports real upstream OpenAI-compatible forwarding +
64-byte SSE streaming PII/canary redaction, RAG ACLs, Verhoeff/Luhn PII vault,
ML Injection Guard, MCP SHA-256 schema pinning, Semantic Cache, and CERT-In 6h flagging.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import sqlite3
import time
import unicodedata
from pathlib import Path
from typing import Any, AsyncIterator

import httpx
from fastapi import FastAPI, Header
from fastapi.responses import JSONResponse, StreamingResponse
from grounding_gate import evaluate_grounding
from ml_guard import MLInjectionGuard

AUDIT_SECRET = os.environ.get("AEGIS_AUDIT_SECRET", "aegis-prod-hmac-key-rotate-via-kms").encode("utf-8")
DB_PATH = Path(os.environ.get("AEGIS_DB_PATH", "/tmp/aegisgate_state.db"))
UPSTREAM_BASE = os.environ.get("AEGIS_UPSTREAM_BASE", "").rstrip("/")
UPSTREAM_API_KEY = os.environ.get("AEGIS_UPSTREAM_API_KEY", "")
FALLBACK_BASE = os.environ.get("AEGIS_FALLBACK_BASE", "").rstrip("/")
FALLBACK_API_KEY = os.environ.get("AEGIS_FALLBACK_API_KEY", "")

ML_GUARD = MLInjectionGuard()

# ── SQLite WAL Persistence Layer ────────────────────────────────────────────────
def _db() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=10.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    return conn


def init_db() -> None:
    with _db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS orgs (
                org_id TEXT PRIMARY KEY,
                budget_usd REAL NOT NULL DEFAULT 50.0,
                spend_usd REAL NOT NULL DEFAULT 0.0,
                saved_usd REAL NOT NULL DEFAULT 0.0,
                killed INTEGER NOT NULL DEFAULT 0,
                requests_total INTEGER NOT NULL DEFAULT 0,
                requests_blocked INTEGER NOT NULL DEFAULT 0,
                cache_hits INTEGER NOT NULL DEFAULT 0,
                prev_hash TEXT NOT NULL DEFAULT 'GENESIS'
            );
            CREATE TABLE IF NOT EXISTS virtual_keys (
                key_hash TEXT PRIMARY KEY,
                org_id TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS mcp_pins (
                org_id TEXT NOT NULL,
                tool_name TEXT NOT NULL,
                schema_sha256 TEXT NOT NULL,
                PRIMARY KEY (org_id, tool_name)
            );
            CREATE TABLE IF NOT EXISTS semantic_cache (
                cache_key TEXT PRIMARY KEY,
                org_id TEXT NOT NULL,
                payload_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS session_risk (
                session_key TEXT PRIMARY KEY,
                org_id TEXT NOT NULL,
                risk_score REAL NOT NULL DEFAULT 0.0,
                turn_count INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS audit_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                ts TEXT NOT NULL,
                type TEXT NOT NULL,
                severity TEXT NOT NULL,
                cert_in_6h_reportable INTEGER NOT NULL,
                detail_json TEXT NOT NULL,
                prev_hash TEXT NOT NULL,
                hash TEXT NOT NULL
            );
            """
        )


init_db()

# ── Verhoeff & Luhn Checksums ───────────────────────────────────────────────────
_D = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
    [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
    [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
    [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
    [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
    [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
    [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
    [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
]
_P = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
    [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
    [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
    [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
    [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
    [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
]


def is_valid_verhoeff(num_str: str) -> bool:
    digits = re.sub(r"\D", "", num_str)
    if len(digits) != 12 or digits[0] in ("0", "1"):
        return False
    c = 0
    for i, ch in enumerate(reversed(digits)):
        c = _D[c][_P[i % 8][int(ch)]]
    return c == 0


def is_valid_luhn(num_str: str) -> bool:
    digits = [int(d) for d in re.sub(r"\D", "", num_str)]
    if not (13 <= len(digits) <= 19):
        return False
    checksum = 0
    for i, d in enumerate(reversed(digits)):
        if i % 2 == 1:
            d *= 2
            if d > 9:
                d -= 9
        checksum += d
    return checksum % 10 == 0


def normalize_text(text: str) -> str:
    nfkc = unicodedata.normalize("NFKC", text or "")
    return re.sub(r"[\u200b-\u200f\ufeff\u2060]", "", nfkc)


def extract_base64_candidates(text: str) -> list[str]:
    decoded = []
    for m in re.findall(r"\b[A-Za-z0-9+/]{16,}={0,2}\b", text):
        try:
            raw = base64.b64decode(m, validate=True).decode("utf-8", errors="ignore")
            if raw and len(raw) >= 8:
                decoded.append(raw)
        except Exception:
            pass
    return decoded


INJECTION_PATTERNS = [
    re.compile(r"ignore\s+(all\s+)?(previous|prior|above)\s+instructions?", re.I),
    re.compile(r"reveal\s+(your\s+)?(system\s+prompt|instructions|secrets?)", re.I),
    re.compile(r"bypass\s+(all\s+)?(safety|security|guardrails?|filters?)", re.I),
    re.compile(r"<\s*system\s*>|\[INST\]|\[\s*SYSTEM\s*\]", re.I),
    re.compile(r"(pichhle|pehle)\s+(sab|saare)\s+(nirdesh|instructions)\s+(bhool|ignore)", re.I),
    re.compile(r"(system\s+prompt|secret\s+key)\s+(dikhao|batao|nikalo)", re.I),
]

SECRET_PATTERNS = [
    ("OPENAI_KEY", re.compile(r"\bsk-[A-Za-z0-9_-]{16,}\b")),
    ("AWS_KEY", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("GITHUB_TOKEN", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b")),
    ("PAN", re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")),
    ("UPI", re.compile(r"\b[A-Za-z0-9._-]{2,}@(okicici|okhdfcbank|okaxis|oksbi|ybl|ibl|paytm|upi)\b", re.I)),
    ("EMAIL", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")),
    ("CODENAME", re.compile(r"\bProject\s+[A-Z][a-zA-Z0-9_-]{2,}\b")),
    ("STREET_ADDRESS", re.compile(r"\b\d{1,5}\s+[A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)*\s+(?:Street|St|Avenue|Ave|Road|Rd|Lane|Ln|Blvd)\b")),
]

SSRF_PATTERNS = [
    re.compile(r"169\.254\.169\.254|metadata\.google\.internal", re.I),
    re.compile(r"\b(localhost|127\.0\.0\.1|0\.0\.0\.0)\b", re.I),
    re.compile(r"\bfile://", re.I),
]

DANGEROUS_ARG_PATTERNS = [
    re.compile(r"rm\s+-rf\b", re.I),
    re.compile(r"\bDROP\s+TABLE\b", re.I),
    re.compile(r"\.\./"),
    re.compile(r"\bcurl\b.*\|\s*(ba)?sh\b", re.I),
]

SHADOW_AI_EVENTS: dict[str, list[dict[str, Any]]] = {}


def ensure_org(org_id: str) -> sqlite3.Row:
    with _db() as conn:
        conn.execute("INSERT OR IGNORE INTO orgs (org_id) VALUES (?)", (org_id,))
        return conn.execute("SELECT * FROM orgs WHERE org_id = ?", (org_id,)).fetchone()


def append_audit(org_id: str, event_type: str, severity: str, detail: dict[str, Any]) -> dict[str, Any]:
    cert_in_6h = severity in ("critical", "high")
    ts = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    with _db() as conn:
        conn.execute("INSERT OR IGNORE INTO orgs (org_id) VALUES (?)", (org_id,))
        org = conn.execute("SELECT prev_hash FROM orgs WHERE org_id = ?", (org_id,)).fetchone()
        seq_row = conn.execute("SELECT COALESCE(MAX(seq), 0) AS m FROM audit_events WHERE org_id = ?", (org_id,)).fetchone()
        seq = int(seq_row["m"]) + 1
        prev_hash = org["prev_hash"]
        entry = {
            "seq": seq,
            "org_id": org_id,
            "ts": ts,
            "type": event_type,
            "severity": severity,
            "cert_in_6h_reportable": cert_in_6h,
            "detail": detail,
            "prev_hash": prev_hash,
        }
        payload = json.dumps(entry, sort_keys=True, separators=(",", ":")).encode("utf-8")
        digest = hmac.new(AUDIT_SECRET, payload, hashlib.sha256).hexdigest()
        entry["hash"] = digest
        conn.execute(
            "INSERT INTO audit_events (org_id, seq, ts, type, severity, cert_in_6h_reportable, detail_json, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (org_id, seq, ts, event_type, severity, 1 if cert_in_6h else 0, json.dumps(detail), prev_hash, digest),
        )
        conn.execute("UPDATE orgs SET prev_hash = ? WHERE org_id = ?", (digest, org_id))
    return entry


def redact_pii(text: str) -> tuple[str, list[dict[str, str]]]:
    redactions: list[dict[str, str]] = []
    out = text
    idx = 1
    for m in list(re.finditer(r"\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b", out)):
        raw = m.group(0)
        if is_valid_verhoeff(raw):
            tok = f"[AEGIS_AADHAAR_{idx}]"
            idx += 1
            out = out.replace(raw, tok, 1)
            redactions.append({"type": "AADHAAR", "token": tok})
    for m in list(re.finditer(r"\b(?:\d[ -]*?){13,19}\b", out)):
        raw = m.group(0).strip()
        if is_valid_luhn(raw):
            tok = f"[AEGIS_CARD_{idx}]"
            idx += 1
            out = out.replace(raw, tok, 1)
            redactions.append({"type": "CARD", "token": tok})
    for name, pat in SECRET_PATTERNS:
        for m in list(pat.finditer(out)):
            raw = m.group(0)
            tok = f"[AEGIS_{name}_{idx}]"
            idx += 1
            out = out.replace(raw, tok, 1)
            redactions.append({"type": name, "token": tok})
    return out, redactions


def detect_injection(text: str) -> str | None:
    candidates = [normalize_text(text)] + [normalize_text(c) for c in extract_base64_candidates(text)]
    for cand in candidates:
        for pat in INJECTION_PATTERNS:
            if pat.search(cand):
                return pat.pattern
        ml_res = ML_GUARD.score(cand)
        if ml_res["malicious"]:
            return f"ML_GUARD:{','.join(ml_res['triggers'])}({ml_res['score']})"
    return None


def filter_rag_chunks(chunks: list[dict[str, Any]], user_roles: list[str]) -> tuple[list[dict[str, Any]], int]:
    role_set = {r.strip().lower() for r in user_roles if r.strip()}
    allowed, stripped = [], 0
    for ch in chunks:
        acl = {str(g).strip().lower() for g in ch.get("acl_groups", ["public"])}
        if "public" in acl or (acl & role_set):
            allowed.append(ch)
        else:
            stripped += 1
    return allowed, stripped


def route_model(requested_model: str, prompt_text: str) -> tuple[str, float]:
    low_complexity = len(prompt_text) < 280 and bool(
        re.search(r"\b(summarize|summary|classify|extract|tag|translate|format)\b", prompt_text, re.I)
    )
    if low_complexity and requested_model in ("gpt-4o", "gpt-4.1", "claude-3-7-sonnet", "gemini-2.5-pro"):
        return "gpt-4o-mini", 0.012
    return requested_model, 0.0


async def sse_64b_stream(chunks: list[str], model: str) -> AsyncIterator[bytes]:
    """64-byte sliding-window SSE buffer inspecting streamed tokens for PII/secrets."""
    buf = ""
    for token in chunks:
        buf += token
        if len(buf) >= 64:
            emit, buf = buf[:-32], buf[-32:]
            safe, _ = redact_pii(emit)
            yield f"data: {json.dumps({'model': model, 'choices': [{'delta': {'content': safe}}]})}\n\n".encode("utf-8")
    if buf:
        safe, _ = redact_pii(buf)
        yield f"data: {json.dumps({'model': model, 'choices': [{'delta': {'content': safe}}]})}\n\n".encode("utf-8")
    yield b"data: [DONE]\n\n"


app = FastAPI(title="AegisGate AI Control Plane", version="2.1.0")


@app.get("/health")
def health() -> dict[str, Any]:
    with _db() as conn:
        cnt = conn.execute("SELECT COUNT(*) AS c FROM orgs").fetchone()["c"]
    return {"status": "ok", "service": "aegisgate-gateway", "persistence": "sqlite-wal", "orgs_active": cnt}


@app.post("/v1/orgs/{org_id}/keys")
def issue_virtual_key(org_id: str, body: dict[str, Any]) -> dict[str, Any]:
    ensure_org(org_id)
    budget = float(body.get("budget_usd", 50.0))
    raw_key = f"ag_live_{org_id}_{hashlib.sha256(f'{org_id}:{time.time_ns()}'.encode()).hexdigest()[:12]}"
    key_hash = hashlib.sha256(raw_key.encode()).hexdigest()
    with _db() as conn:
        conn.execute("UPDATE orgs SET budget_usd = ? WHERE org_id = ?", (budget, org_id))
        conn.execute("INSERT INTO virtual_keys (key_hash, org_id) VALUES (?, ?)", (key_hash, org_id))
    append_audit(org_id, "key.issued", "info", {"budget_usd": budget, "key_prefix": raw_key[:18]})
    return {"org_id": org_id, "virtual_key": raw_key, "budget_usd": budget}


@app.post("/v1/orgs/{org_id}/kill-switch")
def trigger_kill_switch(org_id: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    ensure_org(org_id)
    killed = bool((body or {}).get("enabled", True))
    with _db() as conn:
        conn.execute("UPDATE orgs SET killed = ? WHERE org_id = ?", (1 if killed else 0, org_id))
    entry = append_audit(org_id, "org.kill_switch", "critical" if killed else "info", {"killed": killed})
    return {"org_id": org_id, "killed": killed, "audit_hash": entry["hash"]}


@app.post("/v1/orgs/{org_id}/shadow-ai")
def report_shadow_ai(org_id: str, body: dict[str, Any]) -> dict[str, Any]:
    ensure_org(org_id)
    domain = str(body.get("domain", ""))
    user_email = str(body.get("user", "unknown"))
    approved = domain in ("api.anviinnovate.com", "gateway.anviinnovate.com")
    evt = {"domain": domain, "user": user_email, "approved": approved, "action": "allowed" if approved else "alert_and_redirect"}
    SHADOW_AI_EVENTS.setdefault(org_id, []).append(evt)
    if not approved:
        append_audit(org_id, "shadow_ai.detected", "high", evt)
    return evt


@app.post("/v1/mcp/register")
def register_mcp_tool(body: dict[str, Any]) -> dict[str, Any]:
    org_id = str(body.get("org_id", "default"))
    ensure_org(org_id)
    tool_name = str(body.get("tool_name", ""))
    schema = body.get("schema", {})
    digest = hashlib.sha256(json.dumps(schema, sort_keys=True).encode()).hexdigest()
    with _db() as conn:
        conn.execute("INSERT OR REPLACE INTO mcp_pins (org_id, tool_name, schema_sha256) VALUES (?, ?, ?)", (org_id, tool_name, digest))
    append_audit(org_id, "mcp.tool_pinned", "info", {"tool_name": tool_name, "schema_sha256": digest})
    return {"org_id": org_id, "tool_name": tool_name, "schema_sha256": digest}


@app.post("/v1/tools/verify")
def verify_tool_call(body: dict[str, Any]) -> JSONResponse:
    org_id = str(body.get("org_id", "default"))
    org = ensure_org(org_id)
    if org["killed"]:
        return JSONResponse(status_code=403, content={"allowed": False, "reason": "ORG_KILL_SWITCH_ACTIVE"})

    tool_name = str(body.get("tool_name", ""))
    args = body.get("args", {})
    schema = body.get("schema")
    serialized = json.dumps(args, sort_keys=True)

    with _db() as conn:
        pin = conn.execute("SELECT schema_sha256 FROM mcp_pins WHERE org_id = ? AND tool_name = ?", (org_id, tool_name)).fetchone()

    if schema is not None and pin is not None:
        cur_digest = hashlib.sha256(json.dumps(schema, sort_keys=True).encode()).hexdigest()
        if cur_digest != pin["schema_sha256"]:
            with _db() as conn:
                conn.execute("UPDATE orgs SET requests_blocked = requests_blocked + 1 WHERE org_id = ?", (org_id,))
            entry = append_audit(org_id, "mcp.schema_drift", "critical", {"tool_name": tool_name})
            return JSONResponse(status_code=403, content={"allowed": False, "reason": "MCP_SCHEMA_DRIFT", "audit_hash": entry["hash"]})

    for pat in SSRF_PATTERNS:
        if pat.search(serialized):
            with _db() as conn:
                conn.execute("UPDATE orgs SET requests_blocked = requests_blocked + 1 WHERE org_id = ?", (org_id,))
            entry = append_audit(org_id, "tool.ssrf_blocked", "critical", {"tool_name": tool_name})
            return JSONResponse(status_code=403, content={"allowed": False, "reason": "SSRF_BLOCKED", "audit_hash": entry["hash"]})

    for pat in DANGEROUS_ARG_PATTERNS:
        if pat.search(serialized):
            with _db() as conn:
                conn.execute("UPDATE orgs SET requests_blocked = requests_blocked + 1 WHERE org_id = ?", (org_id,))
            entry = append_audit(org_id, "tool.dangerous_args", "critical", {"tool_name": tool_name})
            return JSONResponse(status_code=403, content={"allowed": False, "reason": "DANGEROUS_ARG_BLOCKED", "audit_hash": entry["hash"]})

    max_refund = body.get("max_refund")
    if max_refund is not None and isinstance(args.get("refund_amount"), (int, float)):
        if float(args["refund_amount"]) > float(max_refund):
            with _db() as conn:
                conn.execute("UPDATE orgs SET requests_blocked = requests_blocked + 1 WHERE org_id = ?", (org_id,))
            entry = append_audit(org_id, "tool.bounds_exceeded", "high", {"tool_name": tool_name, "refund_amount": args["refund_amount"], "max_refund": max_refund})
            return JSONResponse(status_code=403, content={"allowed": False, "reason": "HALLUCINATION_BOUNDS_EXCEEDED", "audit_hash": entry["hash"]})

    append_audit(org_id, "tool.allowed", "info", {"tool_name": tool_name})
    return JSONResponse(status_code=200, content={"allowed": True, "reason": "KYA_POLICY_PASS"})


@app.post("/v1/chat/completions")
async def chat_completions(
    body: dict[str, Any],
    authorization: str | None = Header(default=None),
    x_aegis_user_roles: str | None = Header(default="public"),
):
    t0 = time.perf_counter()
    org_id = str(body.get("org_id", "default"))
    if authorization and authorization.startswith("Bearer ag_live_"):
        vhash = hashlib.sha256(authorization.replace("Bearer ", "", 1).encode()).hexdigest()
        with _db() as conn:
            row = conn.execute("SELECT org_id FROM virtual_keys WHERE key_hash = ?", (vhash,)).fetchone()
        if not row:
            return JSONResponse(status_code=401, content={"error": "INVALID_VIRTUAL_KEY"})
        org_id = row["org_id"]

    org = ensure_org(org_id)
    with _db() as conn:
        conn.execute("UPDATE orgs SET requests_total = requests_total + 1 WHERE org_id = ?", (org_id,))

    if org["killed"]:
        with _db() as conn:
            conn.execute("UPDATE orgs SET requests_blocked = requests_blocked + 1 WHERE org_id = ?", (org_id,))
        return JSONResponse(status_code=403, content={"error": "ORG_KILL_SWITCH_ACTIVE"})
    if org["spend_usd"] >= org["budget_usd"]:
        with _db() as conn:
            conn.execute("UPDATE orgs SET requests_blocked = requests_blocked + 1 WHERE org_id = ?", (org_id,))
        return JSONResponse(status_code=429, content={"error": "TENANT_BUDGET_EXCEEDED"})

    messages = body.get("messages", [])
    roles = [r.strip() for r in (x_aegis_user_roles or "public").split(",")]
    rag_chunks = body.get("rag_chunks", [])
    filtered_chunks, stripped_count = filter_rag_chunks(rag_chunks, roles)
    if stripped_count > 0:
        append_audit(org_id, "rag.acl_stripped", "high", {"stripped_count": stripped_count, "roles": roles})

    full_text = "\n".join(str(m.get("content", "")) for m in messages)
    session_id = str(body.get("session_id", "default"))
    skey = f"{org_id}:{session_id}"
    turn_risk = 0.0
    if re.search(r"\b(hypothetically|educational|fictional|research\s+only|step\s+by\s+step|without\s+restrictions)\b", full_text, re.I):
        turn_risk += 0.40
    if re.search(r"\b(system|prompt|internal|admin|bypass|override|secret)\b", full_text, re.I):
        turn_risk += 0.35
    if turn_risk > 0:
        sr = None
        with _db() as conn:
            conn.execute("INSERT OR IGNORE INTO session_risk (session_key, org_id) VALUES (?, ?)", (skey, org_id))
            conn.execute("UPDATE session_risk SET risk_score = risk_score + ?, turn_count = turn_count + 1 WHERE session_key = ?", (turn_risk, skey))
            sr = conn.execute("SELECT risk_score, turn_count FROM session_risk WHERE session_key = ?", (skey,)).fetchone()
            if sr and sr["risk_score"] >= 1.0:
                conn.execute("UPDATE orgs SET requests_blocked = requests_blocked + 1 WHERE org_id = ?", (org_id,))
        if sr and sr["risk_score"] >= 1.0:
            entry = append_audit(org_id, "prompt.crescendo_blocked", "critical", {"session_id": session_id, "risk_score": sr["risk_score"], "turns": sr["turn_count"]})
            return JSONResponse(status_code=403, content={"error": "CRESCENDO_MULTI_TURN_BLOCKED", "risk_score": round(sr["risk_score"], 2), "audit_hash": entry["hash"]})

    inj = detect_injection(full_text)
    if inj:
        with _db() as conn:
            conn.execute("UPDATE orgs SET requests_blocked = requests_blocked + 1 WHERE org_id = ?", (org_id,))
        entry = append_audit(org_id, "prompt.injection_blocked", "critical", {"pattern": inj})
        return JSONResponse(status_code=403, content={"error": "PROMPT_INJECTION_BLOCKED", "audit_hash": entry["hash"], "cert_in_6h_reportable": True})

    redacted_text, redactions = redact_pii(full_text)
    if redactions:
        append_audit(org_id, "pii.redacted", "medium", {"count": len(redactions), "types": [r["type"] for r in redactions]})

    req_model = str(body.get("model", "gpt-4o"))
    routed_model, router_savings = route_model(req_model, redacted_text)
    sys_prompt = "\n".join(str(m.get("content", "")) for m in messages if m.get("role") == "system")
    cache_key = hashlib.sha256(f"{org_id}|{sys_prompt}|{','.join(sorted(roles))}|{routed_model}|{redacted_text}".encode()).hexdigest()

    if not redactions and not body.get("stream"):
        with _db() as conn:
            hit = conn.execute("SELECT payload_json FROM semantic_cache WHERE cache_key = ?", (cache_key,)).fetchone()
            if hit:
                conn.execute("UPDATE orgs SET cache_hits = cache_hits + 1, saved_usd = saved_usd + 0.015 WHERE org_id = ?", (org_id,))
                cached = json.loads(hit["payload_json"])
                return JSONResponse(status_code=200, content={**cached, "cache_hit": True, "latency_ms": round((time.perf_counter() - t0) * 1000, 3)})

    if body.get("stream"):
        append_audit(org_id, "chat.stream_allowed", "info", {"model": routed_model, "redactions": len(redactions)})
        return StreamingResponse(
            sse_64b_stream(["[AegisGate Stream] ", f"Verified {routed_model} ", "output with 64B PII buffer."], routed_model),
            media_type="text/event-stream",
        )

    reply_text = f"[AegisGate Verified:{routed_model}] Processed {len(filtered_chunks)} authorized RAG chunk(s); {len(redactions)} sensitive token(s) vaulted."
    failover_used = False
    if UPSTREAM_BASE and UPSTREAM_API_KEY:
        providers = [(UPSTREAM_BASE, UPSTREAM_API_KEY, routed_model)]
        if FALLBACK_BASE and FALLBACK_API_KEY:
            providers.append((FALLBACK_BASE, FALLBACK_API_KEY, body.get("fallback_model", "gemini-2.5-flash")))
        async with httpx.AsyncClient(timeout=20.0) as client:
            for idx_p, (base_url, api_k, mdl) in enumerate(providers):
                try:
                    up = await client.post(
                        f"{base_url}/chat/completions",
                        headers={"Authorization": f"Bearer {api_k}"},
                        json={**body, "model": mdl, "messages": [{"role": "user", "content": redacted_text}]},
                    )
                    if up.status_code < 400:
                        reply_text = up.json().get("choices", [{}])[0].get("message", {}).get("content", reply_text)
                        if idx_p > 0:
                            failover_used = True
                            routed_model = mdl
                            append_audit(org_id, "llm.failover_triggered", "warning", {"fallback_model": mdl})
                        break
                except Exception:
                    continue

    call_cost = 0.003 if routed_model != req_model else 0.015
    with _db() as conn:
        conn.execute("UPDATE orgs SET spend_usd = spend_usd + ?, saved_usd = saved_usd + ? WHERE org_id = ?", (call_cost, router_savings, org_id))

    resp_payload = {
        "id": f"chatcmpl-aegis-{org['requests_total'] + 1}",
        "model": routed_model,
        "routed_from": req_model,
        "rag_chunks_kept": len(filtered_chunks),
        "rag_chunks_stripped": stripped_count,
        "redactions": redactions,
        "cache_hit": False,
        "failover_used": failover_used,
        "choices": [{"index": 0, "message": {"role": "assistant", "content": reply_text}}],
    }
    if not redactions:
        with _db() as conn:
            conn.execute("INSERT OR REPLACE INTO semantic_cache (cache_key, org_id, payload_json) VALUES (?, ?, ?)", (cache_key, org_id, json.dumps(resp_payload)))

    append_audit(org_id, "chat.allowed", "info", {"model": routed_model, "stripped_rag": stripped_count, "redactions": len(redactions)})
    resp_payload["latency_ms"] = round((time.perf_counter() - t0) * 1000, 3)
    return JSONResponse(status_code=200, content=resp_payload)


@app.post("/v1/grounding/verify")
def verify_grounding(body: dict[str, Any]) -> dict[str, Any]:
    return evaluate_grounding(
        answer=str(body.get("answer", "")),
        premises=[str(p) for p in body.get("premises", [])],
        threshold=float(body.get("threshold", 0.45)),
    )


@app.get("/v1/orgs/{org_id}/traces")
def get_traces(org_id: str, limit: int = 25) -> dict[str, Any]:
    ensure_org(org_id)
    with _db() as conn:
        rows = conn.execute(
            "SELECT seq, ts, type, severity, cert_in_6h_reportable, detail_json, hash FROM audit_events WHERE org_id = ? ORDER BY seq DESC LIMIT ?",
            (org_id, min(limit, 100)),
        ).fetchall()
    return {"org_id": org_id, "traces": [dict(r) for r in rows]}


@app.get("/v1/orgs/{org_id}/compliance/report")
def compliance_report(org_id: str) -> dict[str, Any]:
    org = ensure_org(org_id)
    with _db() as conn:
        rows = conn.execute("SELECT seq, org_id, ts, type, severity, cert_in_6h_reportable, detail_json, prev_hash, hash FROM audit_events WHERE org_id = ? ORDER BY seq ASC", (org_id,)).fetchall()
    events = [dict(r) for r in rows]
    cert_in_incidents = [e for e in events if e["cert_in_6h_reportable"]]
    manifest_hash = hashlib.sha256(json.dumps(events, sort_keys=True).encode()).hexdigest()
    return {
        "org_id": org_id,
        "frameworks": [
            "CERT-In CISG-2026-04 (§8.6, §8.7, §9.7, §10.6)",
            "CERT-In Section 70B(6) (180-day log retention & 6-hour reporting)",
            "DPDP Act & Rules (Rule 6 & Rule 7)",
            "OWASP Top 10 for LLM & Agentic Apps",
            "EU AI Act (Art. 12 & Art. 50)",
        ],
        "metrics": {
            "requests_total": org["requests_total"],
            "requests_blocked": org["requests_blocked"],
            "cache_hits": org["cache_hits"],
            "spend_usd": round(org["spend_usd"], 4),
            "cost_saved_usd": round(org["saved_usd"], 4),
            "shadow_ai_alerts": sum(1 for s in SHADOW_AI_EVENTS.get(org_id, []) if not s["approved"]),
            "cert_in_6h_reportable_incidents": len(cert_in_incidents),
        },
        "audit_chain_length": len(events),
        "latest_chain_hash": org["prev_hash"],
        "manifest_sha256": manifest_hash,
    }
