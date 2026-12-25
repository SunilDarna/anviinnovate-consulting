"""AegisShield Cyber Gate MVP: Edge Bot/CVE Filter, BEC/Deepfake Wire-Fraud Lock, Log->Notify->Prevent."""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable


EXPLOIT_PATH_PATTERNS = [
    re.compile(r"(?:/\.env|/\.git|/wp-login\.php|/xmlrpc\.php|/actuator|/etc/passwd)", re.I),
    re.compile(r"(?:\.\./|\bUNION\s+SELECT\b|<script\b|169\.254\.169\.254)", re.I),
]

BAD_BOT_UA_PATTERNS = [
    re.compile(r"(?:sqlmap|nikto|nuclei|masscan|zgrab|python-requests/2\.|curl/|scrapy)", re.I),
]

BEC_URGENCY_PATTERNS = [
    re.compile(r"(?:urgent\s+wire|change\s+bank\s+details|updated\s+iban|confidential\s+transfer|ceo\s+request)", re.I),
]


@dataclass
class ShieldConfig:
    max_requests_per_min: int = 60
    wire_approval_threshold_usd: float = 1000.0
    hmac_secret: bytes = b"aegisshield-dev-secret"
    trusted_domains: set[str] = field(default_factory=set)


class AegisShield:
    """Sits between external traffic/emails and a business to Log -> Notify -> Prevent."""

    def __init__(
        self,
        config: ShieldConfig | None = None,
        log_path: Path | None = None,
        notifier: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        self.config = config or ShieldConfig()
        self.log_path = log_path
        self.notifier = notifier
        self.ip_hits: dict[str, list[float]] = {}
        self.pending_wires: dict[str, dict[str, Any]] = {}
        self.prev_hash = "0" * 64

    def _log_and_notify(self, event: str, verdict: str, details: dict[str, Any]) -> dict[str, Any]:
        entry = {
            "ts": int(time.time() * 1000),
            "event": event,
            "verdict": verdict,
            "details": details,
            "prev_hash": self.prev_hash,
        }
        canonical = json.dumps(entry, sort_keys=True, separators=(",", ":")).encode("utf-8")
        entry["entry_hash"] = hmac.new(self.config.hmac_secret, canonical, hashlib.sha256).hexdigest()
        self.prev_hash = entry["entry_hash"]
        if self.log_path:
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            with self.log_path.open("a", encoding="utf-8") as f:
                f.write(json.dumps(entry) + "\n")
        if verdict != "ALLOWED" and self.notifier:
            self.notifier(entry)
        return entry

    def inspect_http_request(self, ip: str, path: str, user_agent: str, body: str = "") -> dict[str, Any]:
        now = time.time()
        hits = [t for t in self.ip_hits.get(ip, []) if now - t < 60.0]
        hits.append(now)
        self.ip_hits[ip] = hits
        if len(hits) > self.config.max_requests_per_min:
            self._log_and_notify("RATE_LIMIT", "BLOCKED", {"ip": ip, "hits_1m": len(hits)})
            return {"allowed": False, "status": 429, "reason": "AI_BOT_BURST_RATE_LIMITED"}

        target = f"{path} {body}"
        for pat in EXPLOIT_PATH_PATTERNS:
            if pat.search(target):
                self._log_and_notify("CVE_EXPLOIT_PROBE", "BLOCKED", {"ip": ip, "path": path})
                return {"allowed": False, "status": 403, "reason": "EXPLOIT_PROBE_BLOCKED"}

        for pat in BAD_BOT_UA_PATTERNS:
            if pat.search(user_agent):
                self._log_and_notify("SCRAPER_SCANNER_UA", "BLOCKED", {"ip": ip, "ua": user_agent})
                return {"allowed": False, "status": 403, "reason": "AUTOMATED_SCANNER_BLOCKED"}

        self._log_and_notify("HTTP_TRAFFIC", "ALLOWED", {"ip": ip, "path": path})
        return {"allowed": True, "status": 200, "reason": "OK"}

    def inspect_wire_or_email(
        self,
        sender_domain: str,
        subject: str,
        body: str,
        amount_usd: float = 0.0,
    ) -> dict[str, Any]:
        text = f"{subject} {body}"
        risk_signals: list[str] = []
        if self.config.trusted_domains and sender_domain.lower() not in self.config.trusted_domains:
            risk_signals.append("UNTRUSTED_OR_LOOKALIKE_DOMAIN")
        for pat in BEC_URGENCY_PATTERNS:
            if pat.search(text):
                risk_signals.append("BEC_URGENCY_OR_BANK_CHANGE")
                break
        if amount_usd >= self.config.wire_approval_threshold_usd:
            risk_signals.append("HIGH_VALUE_WIRE_THRESHOLD")

        if risk_signals:
            approval_token = f"OOB-{secrets.token_hex(6).upper()}"
            self.pending_wires[approval_token] = {
                "sender_domain": sender_domain,
                "amount_usd": amount_usd,
                "signals": risk_signals,
                "approved": False,
            }
            self._log_and_notify("WIRE_FRAUD_HOLD", "HELD_FOR_OOB_APPROVAL", {"token": approval_token, "signals": risk_signals})
            return {
                "allowed": False,
                "status": 403,
                "reason": "OUT_OF_BAND_APPROVAL_REQUIRED",
                "signals": risk_signals,
                "oob_token": approval_token,
            }

        self._log_and_notify("WIRE_CHECK", "ALLOWED", {"sender_domain": sender_domain, "amount_usd": amount_usd})
        return {"allowed": True, "status": 200, "reason": "OK"}

    def approve_oob_wire(self, token: str) -> bool:
        item = self.pending_wires.get(token)
        if not item:
            return False
        item["approved"] = True
        self._log_and_notify("WIRE_OOB_APPROVED", "ALLOWED", {"token": token})
        return True
