#!/usr/bin/env python3
"""AegisGate OpenAI-Compatible Zero-Trust AI Security Proxy (Pure Python Stdlib)."""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from engine import AegisEngine, FlightRecorder

UPSTREAM_URL = os.environ.get("AEGIS_UPSTREAM_URL", "https://api.openai.com")
MOCK_UPSTREAM = os.environ.get("AEGIS_MOCK_UPSTREAM", "0") == "1"
PORT = int(os.environ.get("AEGIS_PORT", "8080"))
LOG_PATH = Path(os.environ.get("AEGIS_LOG_PATH", "/tmp/aegisgate_flight_recorder.jsonl"))

RECORDER = FlightRecorder(LOG_PATH)
ENGINE = AegisEngine(recorder=RECORDER)


class AegisProxyHandler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path == "/health":
            ok, count = RECORDER.verify_chain()
            self._send_json(200, {"status": "ok", "chain_valid": ok, "audit_entries": count, "stats": ENGINE.stats})
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            self._send_json(400, {"error": "Invalid JSON"})
            return

        session_id = self.headers.get("X-Aegis-Session", "default")

        if self.path == "/v1/tools/verify":
            verdict = ENGINE.inspect_tool_call(
                tool_name=body.get("tool_name", ""),
                args=body.get("args", {}),
                session_id=session_id,
                session_user_id=self.headers.get("X-Aegis-User"),
            )
            self._send_json(200 if verdict["allowed"] else 403, verdict)
            return

        if self.path == "/v1/chat/completions":
            inbound = ENGINE.inspect_inbound(
                messages=body.get("messages", []),
                session_id=session_id,
                requested_max_tokens=body.get("max_tokens"),
            )
            if not inbound["allowed"]:
                self._send_json(inbound["status"], {"error": {"message": inbound["reason"], "type": "aegis_security_block"}})
                return

            forward_body = {**body, "messages": inbound["messages"], "max_tokens": inbound["max_tokens"]}
            if MOCK_UPSTREAM:
                last_msg = inbound["messages"][-1]["content"] if inbound["messages"] else ""
                resp_data = {
                    "id": "mock-aegis-1",
                    "object": "chat.completion",
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": f"[MOCK_UPSTREAM] {last_msg}"}}],
                }
            else:
                req = urllib.request.Request(
                    f"{UPSTREAM_URL}/v1/chat/completions",
                    data=json.dumps(forward_body).encode("utf-8"),
                    headers={
                        "Content-Type": "application/json",
                        "Authorization": self.headers.get("Authorization", ""),
                    },
                    method="POST",
                )
                try:
                    with urllib.request.urlopen(req, timeout=60) as resp:
                        resp_data = json.loads(resp.read().decode("utf-8"))
                except urllib.error.HTTPError as e:
                    self._send_json(e.code, {"error": e.read().decode("utf-8", errors="replace")})
                    return
                except Exception as e:
                    self._send_json(502, {"error": f"Upstream error: {e}"})
                    return

            choices = resp_data.get("choices", [])
            if choices:
                txt = choices[0].get("message", {}).get("content", "")
                outbound = ENGINE.inspect_outbound(txt, inbound["canary"], inbound["vault"], session_id=session_id)
                if not outbound["allowed"]:
                    self._send_json(403, {"error": {"message": outbound["reason"], "type": "aegis_canary_trip"}})
                    return
                choices[0]["message"]["content"] = outbound["text"]
            self._send_json(200, resp_data)
            return

        self._send_json(404, {"error": "Unsupported endpoint"})


if __name__ == "__main__":
    print(f"AegisGate listening on 0.0.0.0:{PORT} -> {UPSTREAM_URL}")
    ThreadingHTTPServer(("0.0.0.0", PORT), AegisProxyHandler).serve_forever()
