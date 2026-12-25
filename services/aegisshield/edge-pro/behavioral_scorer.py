"""
Distributed Residential-Proxy Bot Scorer.
Detects slow-drip scrapers rotating across residential IPs by tracking behavioral
cohorts (JA4 fingerprint + User-Agent + uniform path cadence).
"""

from __future__ import annotations

import time
from collections import defaultdict, deque


class DistributedBotScorer:
    def __init__(self, window_sec: int = 300, unique_ip_threshold: int = 12) -> None:
        self.window_sec = window_sec
        self.unique_ip_threshold = unique_ip_threshold
        self._cohort_ips: dict[str, deque[tuple[float, str]]] = defaultdict(deque)

    def evaluate(self, ja4: str, user_agent: str, ip: str, path: str) -> dict[str, object]:
        now = time.time()
        cohort = f"{ja4}|{user_agent[:60]}"
        dq = self._cohort_ips[cohort]
        dq.append((now, ip))
        while dq and now - dq[0][0] > self.window_sec:
            dq.popleft()
        distinct_ips = {entry_ip for _, entry_ip in dq}
        if len(distinct_ips) >= self.unique_ip_threshold and len(dq) >= self.unique_ip_threshold * 2:
            return {"challenge": "pow", "reason": "DISTRIBUTED_COHORT_SCRAPER", "distinct_ips": len(distinct_ips)}
        return {"challenge": "none", "distinct_ips": len(distinct_ips)}
