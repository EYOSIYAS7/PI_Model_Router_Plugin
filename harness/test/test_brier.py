"""harness/brier.py: forecasts from PREDICTIONS.md, outcomes from FAILURES.md."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import brier  # noqa: E402

PRED = """# Predictions

| Incident | Caused by | p | It counts as happening if… |
|---|---|---|---|
| 01 One | plugin | **0.05** | x |
| 04 Two | provider | **0.70** | y |

| Failure mode | p | It counts as happening if… |
|---|---|---|
| 03 Not submitted | **0.10** | z |
"""

FAIL = """# Failures

## Scoring the predictions

| Incident | p (frozen) | Happened | Why |
|---|---|---|---|
| 01 One | 0.05 | 0 | a |
| 04 Two | 0.70 | 1 | b |
"""


class BrierTest(unittest.TestCase):
    def test_only_the_first_table_is_scored(self):
        self.assertEqual(brier.forecasts(PRED), {"01": 0.05, "04": 0.70})

    def test_score_is_the_mean_squared_error(self):
        s, lines = brier.score(brier.forecasts(PRED), brier.outcomes(FAIL))
        self.assertAlmostEqual(s, (0.05**2 + 0.3**2) / 2)
        self.assertEqual(len(lines), 2)

    def test_a_changed_probability_is_refused(self):
        with self.assertRaises(ValueError):
            brier.score(brier.forecasts(PRED), brier.outcomes(FAIL.replace("| 0.70 |", "| 0.90 |")))

    def test_a_missing_outcome_is_refused(self):
        with self.assertRaises(ValueError):
            brier.score(brier.forecasts(PRED), brier.outcomes(FAIL.replace("| 04 Two | 0.70 | 1 | b |\n", "")))

    def test_the_repository_files_score(self):
        root = Path(__file__).resolve().parents[2]
        s, lines = brier.score(brier.forecasts((root / "PREDICTIONS.md").read_text()), brier.outcomes((root / "FAILURES.md").read_text()))
        self.assertEqual(len(lines), 3)
        self.assertTrue(0 <= s <= 1)


if __name__ == "__main__":
    unittest.main()
