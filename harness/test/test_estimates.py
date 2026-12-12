"""harness/estimates.py: the estimate that applies, and the reported usage priced alike.  python3 -m unittest discover -s harness/test"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import estimates  # noqa: E402

PRICES = {
    "l": {"input": 0.06, "output": 0.16, "cacheRead": 0.03, "writePremium": 1.0},
    "f": {"input": 0.30, "output": 2.50, "cacheRead": 0.03, "writePremium": 1.0},
}


def decision(switched: bool, served: str, usage: dict, stay=None, switch=None) -> dict:
    return {
        "type": "decision",
        "decision": {"switched": switched},
        "served": served,
        "usage": usage,
        "estimates": {"stay": stay, "switch": switch},
    }


class EstimatesTest(unittest.TestCase):
    def test_stay_and_switch_rows_use_the_estimate_for_what_happened(self):
        u = {"input": 1000, "output": 100, "cacheRead": 2000, "cacheWrite": 0}
        trace = [
            decision(False, "l", u, stay={"model": "l", "usd": 0.0002, "expectedCached": 2112, "prefixTokens": 3000}, switch={"model": "f", "usd": 9}),
            decision(True, "f", u, stay={"model": "l", "usd": 9}, switch={"model": "f", "usd": 0.001, "prefixTokens": 3100}),
        ]
        rows = estimates.rows_for(trace, PRICES)
        self.assertEqual([r["kind"] for r in rows], ["stay", "switch"])
        self.assertAlmostEqual(rows[0]["usd"], (1000 * 0.06 + 2000 * 0.03 + 100 * 0.16) / 1e6)
        self.assertEqual(rows[0]["estUsd"], 0.0002)
        self.assertEqual((rows[0]["estCached"], rows[0]["cached"], rows[0]["prompt"]), (2112, 2000, 3000))
        self.assertEqual((rows[1]["estUsd"], rows[1]["estCached"]), (0.001, 0))

    def test_a_call_served_elsewhere_or_without_usage_is_left_out(self):
        u = {"input": 1, "output": 1, "cacheRead": 0, "cacheWrite": 0}
        trace = [
            decision(False, "f", u, stay={"model": "l", "usd": 1}),  # failed over: estimate was for l
            decision(False, "l", None, stay={"model": "l", "usd": 1}),
            {"type": "rate_wait"},
        ]
        self.assertEqual(estimates.rows_for(trace, PRICES), [])


if __name__ == "__main__":
    unittest.main()
