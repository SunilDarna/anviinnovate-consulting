"""Free 60-Second AI & Deepfake Exposure Scanner (DMARC/SPF, Exposed Files, Security Headers)."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any


def _fetch_json(url: str, timeout: float = 5.0) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": "AnviExposureScanner/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "ignore"))


def check_dns_txt(name: str) -> list[str]:
    try:
        data = _fetch_json(f"https://dns.google/resolve?name={name}&type=TXT")
        return [a.get("data", "").strip('"') for a in data.get("Answer", [])]
    except Exception:
        return []


def score_domain_posture(
    domain: str,
    spf_records: list[str] | None = None,
    dmarc_records: list[str] | None = None,
    headers: dict[str, str] | None = None,
    exposed_paths: list[str] | None = None,
) -> dict[str, Any]:
    """Deterministic A-F exposure scorer for BEC/deepfake spoofing & AI-bot attack surface."""
    spf = spf_records if spf_records is not None else check_dns_txt(domain)
    dmarc = dmarc_records if dmarc_records is not None else check_dns_txt(f"_dmarc.{domain}")
    hdrs = {k.lower(): v for k, v in (headers or {}).items()}
    exposed = exposed_paths or []

    score = 100
    findings: list[dict[str, str]] = []

    if not any("v=spf1" in r.lower() for r in spf):
        score -= 25
        findings.append({"severity": "HIGH", "area": "BEC/Phishing", "detail": "Missing SPF record — attackers can spoof your domain in AI phishing."})

    dmarc_str = " ".join(dmarc).lower()
    if "v=dmarc1" not in dmarc_str:
        score -= 30
        findings.append({"severity": "CRITICAL", "area": "BEC/Deepfake", "detail": "Missing DMARC policy — high risk of executive/CEO email spoofing."})
    elif "p=none" in dmarc_str:
        score -= 15
        findings.append({"severity": "MEDIUM", "area": "BEC/Deepfake", "detail": "DMARC is in monitor-only mode (p=none); upgrade to p=quarantine or p=reject."})

    if exposed:
        score -= min(30, 15 * len(exposed))
        findings.append({"severity": "CRITICAL", "area": "AI Bot Surface", "detail": f"Exposed sensitive paths: {', '.join(exposed)}"})

    for req_hdr in ("strict-transport-security", "content-security-policy", "x-frame-options"):
        if hdrs and req_hdr not in hdrs:
            score -= 5
            findings.append({"severity": "LOW", "area": "Web Hardening", "detail": f"Missing {req_hdr} header."})

    score = max(0, score)
    grade = "A" if score >= 90 else "B" if score >= 75 else "C" if score >= 60 else "D" if score >= 40 else "F"
    return {"domain": domain, "score": score, "grade": grade, "findings": findings}
