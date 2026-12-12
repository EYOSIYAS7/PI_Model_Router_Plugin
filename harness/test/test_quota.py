"""The Gemini daily guard in quota.py.  python3 -m unittest discover -s harness/test"""

import json
import sys
import unittest
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import quota  # noqa: E402


def entry(ts: str, calls: dict) -> str:
    return json.dumps({"ts": ts, "job": "x", "calls": calls})


class GeminiGuardTest(unittest.TestCase):
    def test_the_day_starts_at_08_utc(self):
        self.assertEqual(
            quota.gemini_day_start(datetime(2026, 12, 12, 9, 30, tzinfo=timezone.utc)),
            datetime(2026, 12, 12, 8, 0, tzinfo=timezone.utc),
        )
        # Before 08:00 UTC the day began yesterday.
        self.assertEqual(
            quota.gemini_day_start(datetime(2026, 12, 12, 7, 59, tzinfo=timezone.utc)),
            datetime(2026, 12, 11, 8, 0, tzinfo=timezone.utc),
        )

    def test_counts_gemini_per_model_since_the_reset_only(self):
        lines = [
            entry("2026-12-12T07:30:00+00:00", {"gemini-3.5-flash-lite": 100}),  # yesterday's allowance
            entry("2026-12-12T08:10:00+00:00", {"google/gemini-3.5-flash-lite": 40, "gemini-3.1-flash-lite": 3}),
            entry("2026-12-12T09:00:00+00:00", {"gemini-3.5-flash-lite": 20, "nvidia/nemotron-3.5-lightning-30b-a3b": 30}),
        ]
        today = quota.gemini_today(lines, datetime(2026, 12, 12, 10, 0, tzinfo=timezone.utc))
        self.assertEqual(today, Counter({"gemini-3.5-flash-lite": 60, "gemini-3.1-flash-lite": 3}))

    def test_refuses_a_task_that_could_pass_the_limit_less_the_reserve(self):
        old = (quota.GEMINI_DAILY_LIMIT, quota.GEMINI_RESERVE)
        try:
            quota.GEMINI_DAILY_LIMIT, quota.GEMINI_RESERVE = 500, 320
            self.assertIsNone(quota.gemini_check(Counter({"gemini-3.5-flash-lite": 120}), 60))  # 120 + 60 = 180
            self.assertIsNotNone(quota.gemini_check(Counter({"gemini-3.5-flash-lite": 121}), 60))
            # The 3.1 backup has its own allowance: it doesn't count against A's model.
            self.assertIsNone(quota.gemini_check(Counter({"gemini-3.1-flash-lite": 400}), 60))
        finally:
            quota.GEMINI_DAILY_LIMIT, quota.GEMINI_RESERVE = old


class GeminiKeyTest(unittest.TestCase):
    def test_each_key_counts_only_its_own_calls(self):
        now = datetime(2026, 12, 12, 10, 0, tzinfo=timezone.utc)
        lines = [
            entry("2026-12-12T09:00:00+00:00", {"gemini-3.5-flash-lite": 50}),  # before the label: first key
            json.dumps({"ts": "2026-12-12T09:30:00+00:00", "job": "y", "calls": {"gemini-3.5-flash-lite": 7}, "geminiKey": "second"}),
        ]
        self.assertEqual(quota.gemini_today(lines, now)["gemini-3.5-flash-lite"], 50)
        self.assertEqual(quota.gemini_today(lines, now, "second")["gemini-3.5-flash-lite"], 7)


if __name__ == "__main__":
    unittest.main()
