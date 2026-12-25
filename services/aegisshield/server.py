#!/usr/bin/env python3
"""AegisShield HTTP Server: Live 60-Second Exposure Scanner + Edge/BEC Gate API."""

from __future__ import annotations

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from scanner import score_domain_posture
from shield import AegisShield, ShieldConfig

PORT = int(os.environ.get("SHIELD_PORT", "8090"))
SHIELD = AegisShield(ShieldConfig(), log_path=Path("/tmp/aegisshield_audit.jsonl"))


class ShieldHandler(BaseHTTPRequestHandler):
    def _json(self, code: int, data: dict) -> None:
        raw = json.dumps(data).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        if self.path == "/health":
            self._json(200, {"status": "ok", "pending_wires": len(SHIELD.pending_wires)})
            return
        self._json(404, {"error": "Not found"})

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
        if self.path == "/api/scan":
            res = score_domain_posture(body.get("domain", "example.com"))
            self._json(200, res)
            return
        if self.path == "/api/shield/http":
            res = SHIELD.inspect_http_request(
                ip=body.get("ip", "127.0.0.1"),
                path=body.get("path", "/"),
                user_agent=body.get("user_agent", "Mozilla/5.0"),
                body=body.get("body", ""),
            )
            self._json(res["status"], res)
            return
        if self.path == "/api/shield/wire":
            res = SHIELD.inspect_wire_or_email(
                sender_domain=body.get("sender_domain", ""),
                subject=body.get("subject", ""),
                body=body.get("body", ""),
                amount_usd=float(body.get("amount_usd", 0.0)),
            )
            self._json(res["status"], res)
            return
        self._json(404, {"error": "Not found"})


if __name__ == "__main__":
    print(f"AegisShield listening on http://0.0.0.0:{PORT}")
    ThreadingHTTPServer(("0.0.0.0", PORT), ShieldHandler).serve_forever()
