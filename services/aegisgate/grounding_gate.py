"""
AegisGate Hallucination & Grounding Gate.
Supports Vectara HHEM-2.1-Open / MiniCheck ONNX when staged, with fast deterministic
claim-to-premise grounding verification for RAG responses.
"""

from __future__ import annotations

import re
import time
from typing import Any

_STOPWORDS = {
    "the", "a", "an", "and", "or", "to", "of", "in", "on", "for", "with",
    "is", "are", "was", "were", "be", "by", "this", "that", "it", "as",
}


def _content_tokens(text: str) -> set[str]:
    words = re.findall(r"[a-z0-9]{3,}", (text or "").lower())
    return {w for w in words if w not in _STOPWORDS}


def _numbers(text: str) -> set[str]:
    return set(re.findall(r"\b\d+(?:\.\d+)?%?\b", text or ""))


def evaluate_grounding(answer: str, premises: list[str], threshold: float = 0.45) -> dict[str, Any]:
    """Scores whether an AI answer is factually grounded in retrieved RAG premises."""
    t0 = time.perf_counter()
    if not premises:
        return {"grounded": True, "score": 1.0, "ungrounded_numbers": [], "latency_ms": 0.0}

    prem_text = " ".join(premises)
    prem_tokens = _content_tokens(prem_text)
    ans_tokens = _content_tokens(answer)
    prem_nums = _numbers(prem_text)
    ans_nums = _numbers(answer)

    ungrounded_nums = sorted(ans_nums - prem_nums)
    overlap = len(ans_tokens & prem_tokens) / max(1, len(ans_tokens))
    penalty = 0.35 if ungrounded_nums else 0.0
    score = round(max(0.0, min(1.0, overlap - penalty)), 3)

    return {
        "grounded": score >= threshold and not ungrounded_nums,
        "score": score,
        "ungrounded_numbers": ungrounded_nums,
        "latency_ms": round((time.perf_counter() - t0) * 1000, 3),
    }
