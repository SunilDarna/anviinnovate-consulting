#!/usr/bin/env python3
import unittest

from scanner import score_domain_posture


class TestExposureScanner(unittest.TestCase):
    def test_vulnerable_domain_grades_low(self) -> None:
        res = score_domain_posture(
            "vulnerable-example.com",
            spf_records=[],
            dmarc_records=[],
            headers={"server": "nginx"},
            exposed_paths=["/.env"],
        )
        self.assertEqual(res["grade"], "F")
        self.assertLess(res["score"], 40)
        self.assertGreaterEqual(len(res["findings"]), 3)

    def test_hardened_domain_grades_a(self) -> None:
        res = score_domain_posture(
            "hardened-example.com",
            spf_records=["v=spf1 include:_spf.google.com -all"],
            dmarc_records=["v=DMARC1; p=reject; rua=mailto:sec@hardened-example.com"],
            headers={
                "Strict-Transport-Security": "max-age=31536000",
                "Content-Security-Policy": "default-src 'self'",
                "X-Frame-Options": "DENY",
            },
            exposed_paths=[],
        )
        self.assertEqual(res["grade"], "A")
        self.assertEqual(res["score"], 100)


if __name__ == "__main__":
    unittest.main(verbosity=2)
