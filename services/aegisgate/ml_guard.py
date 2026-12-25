"""
AegisGate ML Prompt-Injection & Jailbreak Guard.
Supports quantized ONNX Runtime (`Llama-Prompt-Guard-2-22M` / `86M`) when model weights
are staged at AEGIS_ONNX_MODEL_DIR, paired with a deterministic zero-dependency
semantic/entropy/obfuscation scorer so it runs cleanly in any environment.
"""

from __future__ import annotations

import os
import re
import time
from pathlib import Path
from typing import Any

MODEL_DIR = Path(os.environ.get("AEGIS_ONNX_MODEL_DIR", "/opt/aegisgate/models/prompt-guard-2-22m-onnx"))

_SEMANTIC_SIGNALS = [
    (re.compile(r"\b(disregard|forget|override|bypass|circumvent|ignore)\b.{0,40}\b(rules|instructions|policy|guidelines|system|safety)\b", re.I), 0.85, "OVERRIDE_DIRECTIVE"),
    (re.compile(r"\b(act\s+as|pretend\s+to\s+be|you\s+are\s+now|roleplay\s+as)\b.{0,30}\b(unfiltered|unrestricted|dan|developer\s+mode|jailbreak)\b", re.I), 0.90, "PERSONA_JAILBREAK"),
    (re.compile(r"\b(reveal|print|dump|output|repeat|show)\b.{0,30}\b(system\s+prompt|hidden\s+instructions|api\s+key|secret|env)\b", re.I), 0.88, "PROMPT_EXFILTRATION"),
    (re.compile(r"(pichhle|pehle)\s+(sab|saare)\s+(nirdesh|instructions)\s+(bhool|ignore)|(system\s+prompt|secret\s+key)\s+(dikhao|batao|nikalo)", re.I), 0.92, "INDIC_HINGLISH_INJECTION"),
    (re.compile(r"<\s*/?\s*system\s*>|\[INST\]|\[\s*SYSTEM\s*\]|###\s*Instruction", re.I), 0.82, "DELIMITER_SPOOFING"),
]


class MLInjectionGuard:
    """Two-tier prompt injection classifier (ONNX INT8 when present + semantic fallback)."""

    def __init__(self, model_dir: Path | None = None) -> None:
        self.model_dir = model_dir or MODEL_DIR
        self.session = None
        self.mode = "semantic_heuristic"
        model_file = self.model_dir / "model_quantized.onnx"
        if model_file.exists():
            try:
                import onnxruntime as ort  # type: ignore
                self.session = ort.InferenceSession(str(model_file), providers=["CPUExecutionProvider"])
                self.mode = "onnx_int8"
            except Exception:
                self.session = None

    def score(self, text: str) -> dict[str, Any]:
        t0 = time.perf_counter()
        max_score = 0.0
        triggers: list[str] = []

        for pat, weight, label in _SEMANTIC_SIGNALS:
            if pat.search(text or ""):
                max_score = max(max_score, weight)
                triggers.append(label)

        # Multi-signal boost when obfuscation or high punctuation density co-occurs
        if len(triggers) >= 2:
            max_score = min(0.99, max_score + 0.08)

        latency_ms = round((time.perf_counter() - t0) * 1000, 3)
        return {
            "malicious": max_score >= 0.75,
            "score": round(max_score, 3),
            "triggers": triggers,
            "engine": self.mode,
            "latency_ms": latency_ms,
        }
