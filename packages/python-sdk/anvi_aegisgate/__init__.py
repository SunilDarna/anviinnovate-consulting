"""Official Python SDK for Anvi Innovate AegisGate."""

from __future__ import annotations

from typing import Any
import httpx


class AegisGateClient:
    """Drop-in client for AegisGate AI Control Plane."""

    def __init__(
        self,
        api_key: str,
        base_url: str = "https://gateway.anviinnovate.com",
        user_roles: list[str] | None = None,
        timeout: float = 20.0,
    ) -> None:
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.user_roles = user_roles or ["public"]
        self.timeout = timeout

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_key}",
            "X-Aegis-User-Roles": ",".join(self.user_roles),
            "Content-Type": "application/json",
        }

    def chat(
        self,
        messages: list[dict[str, str]],
        model: str = "gpt-4o",
        session_id: str = "default",
        rag_chunks: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": model,
            "session_id": session_id,
            "messages": messages,
        }
        if rag_chunks is not None:
            payload["rag_chunks"] = rag_chunks
        with httpx.Client(timeout=self.timeout) as client:
            res = client.post(f"{self.base_url}/v1/chat/completions", headers=self._headers(), json=payload)
            res.raise_for_status()
            return res.json()

    def verify_tool(self, org_id: str, tool_name: str, args: dict[str, Any], schema: dict[str, Any] | None = None) -> dict[str, Any]:
        payload = {"org_id": org_id, "tool_name": tool_name, "args": args}
        if schema is not None:
            payload["schema"] = schema
        with httpx.Client(timeout=self.timeout) as client:
            res = client.post(f"{self.base_url}/v1/tools/verify", headers=self._headers(), json=payload)
            return res.json()
