#!/usr/bin/env python3
import tempfile
import unittest
from pathlib import Path

from shield import AegisShield, ShieldConfig


class TestAegisShield(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.alerts = []
        self.shield = AegisShield(
            ShieldConfig(max_requests_per_min=3, wire_approval_threshold_usd=1000.0, trusted_domains={"acme.com"}),
            log_path=Path(self.tmp.name) / "shield.jsonl",
            notifier=lambda evt: self.alerts.append(evt),
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_blocks_cve_and_scanner_probes_and_notifies(self) -> None:
        r1 = self.shield.inspect_http_request("1.2.3.4", "/.env", "Mozilla/5.0")
        self.assertFalse(r1["allowed"])
        self.assertEqual(r1["reason"], "EXPLOIT_PROBE_BLOCKED")

        r2 = self.shield.inspect_http_request("1.2.3.5", "/", "nuclei/3.0")
        self.assertFalse(r2["allowed"])
        self.assertEqual(r2["reason"], "AUTOMATED_SCANNER_BLOCKED")
        self.assertEqual(len(self.alerts), 2)

    def test_rate_limits_bot_bursts(self) -> None:
        for _ in range(3):
            ok = self.shield.inspect_http_request("9.9.9.9", "/pricing", "Mozilla/5.0")
            self.assertTrue(ok["allowed"])
        blocked = self.shield.inspect_http_request("9.9.9.9", "/pricing", "Mozilla/5.0")
        self.assertFalse(blocked["allowed"])
        self.assertEqual(blocked["reason"], "AI_BOT_BURST_RATE_LIMITED")

    def test_holds_deepfake_bec_wire_for_oob_approval(self) -> None:
        res = self.shield.inspect_wire_or_email(
            sender_domain="acrne.com",
            subject="Urgent wire transfer",
            body="Please change bank details and wire immediately.",
            amount_usd=25000.0,
        )
        self.assertFalse(res["allowed"])
        self.assertEqual(res["reason"], "OUT_OF_BAND_APPROVAL_REQUIRED")
        self.assertTrue(self.shield.approve_oob_wire(res["oob_token"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
