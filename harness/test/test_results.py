"""Tickets 12 and 13: collect.py and results.py.  python3 -m unittest discover -s harness/test"""

import json
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import collect  # noqa: E402
import results  # noqa: E402

FIXTURE = HERE / "fixtures" / "results"


class ResultsTest(unittest.TestCase):
    def setUp(self):
        self.text = results.render(FIXTURE)

    def test_fixture_runs_and_traces_produce_the_expected_results(self):
        # The expected file's numbers were checked by hand (see the fixture's comment in
        # .scratch/model-router/issues/13-results-generator.md).
        self.assertEqual(self.text, (FIXTURE / "RESULTS.expected.md").read_text())

    def test_a_missing_run_is_reported_not_skipped(self):
        self.assertIn("| B | 0/2 (1 missing) |", self.text)
        self.assertIn("- `acme__gadgets-2` B: no run file `runs/acme__gadgets-2/B.json`", self.text)

    def test_ids_not_in_the_heldout_list_are_excluded(self):
        self.assertNotIn("acme__tuning-9` A:", self.text)
        self.assertNotIn("| `acme__tuning-9`", self.text)
        self.assertIn("- `runs/acme__tuning-9/A.json`", self.text.split("## Left out")[1])

    def test_every_per_task_figure_links_its_run_file(self):
        rows = [l for l in self.text.split("## Per task")[1].split("## How each run ended")[0].splitlines() if l.startswith("| `")]
        self.assertEqual(len(rows), 2)
        for row in rows:
            for cell in row.split("|")[2:-1]:
                cell = cell.strip()
                self.assertTrue(cell == "missing" or cell.endswith(".json)"), cell)

    def test_it_says_where_best_did_worse_than_a(self):
        section = self.text.split("## Where Best did worse than A")[1].split("##")[0]
        self.assertIn("Best's cache hit rate was lower than A's: 23% against 31%.", section)

    def test_heldout_ids_are_read_from_free_text(self):
        self.assertEqual(results.heldout_ids("1. `a__b-1`\n- c.d__e-f-22 (x)\na__b-1"), ["a__b-1", "c.d__e-f-22"])

    def test_heldout_ids_keep_a_variant_suffix(self):
        text = "- o__f-776_interface: https://hub.example/tasks/swe-rebench/o__f-776_interface\n- c__c-2646"
        self.assertEqual(results.heldout_ids(text), ["o__f-776_interface", "c__c-2646"])


class CollectTest(unittest.TestCase):
    def test_collect_copies_numbers_and_traces_never_message_text(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            trial = d / "Best-x__y-1-tag" / "x__y-1__abc"
            (trial / "agent" / "pi" / "sessions").mkdir(parents=True)
            (trial / "agent" / "router").mkdir(parents=True)
            (trial / "verifier").mkdir()
            (trial / "result.json").write_text(
                json.dumps(
                    {
                        "task_name": "swe-rebench/x__y-1",
                        "task_id": {"name": "x__y-1"},
                        "config": {"agent": {"kwargs": {"max_turns": 60, "version": "1.8.0"}, "env": {"GEMINI_API_KEY": "${GEMINI_API_KEY}"}}},
                        "verifier_result": {"rewards": {"reward": 1.0}},
                        "agent_execution": {"started_at": "2026-12-11T12:00:00Z", "finished_at": "2026-12-11T12:01:30Z"},
                    }
                )
            )
            secret = "SECRET TRANSCRIPT TEXT"
            msg = {
                "role": "assistant",
                "content": [{"type": "text", "text": secret}],
                "model": "m",
                "provider": "p",
                "usage": {"input": 5, "output": 2, "cacheRead": 1, "cacheWrite": 0, "totalTokens": 8, "cost": {"total": 1}},
                "durationMs": 1200,
                "thinkingLevel": "medium",
                "stopReason": "toolUse",
            }
            (trial / "agent" / "pi" / "sessions" / "s.jsonl").write_text(
                json.dumps({"type": "message", "message": {"role": "user", "content": secret}})
                + "\n"
                + json.dumps({"type": "message", "message": msg})
                + "\n"
                + json.dumps({"type": "usage", "kind": "subtask", "note": "s1", "provider": "p", "model": "m", "usage": {"input": 3, "output": 1}})
                + "\n"
            )
            (trial / "agent" / "router" / "trace.jsonl").write_text(
                json.dumps({"type": "loaded", "plugin": "0.9.0", "policyVersion": "0.9.0"}) + "\n" + json.dumps({"type": "decision", "id": "d1"}) + "\n"
            )
            (trial / "agent" / "router" / "trace-subtask-s1.jsonl").write_text(json.dumps({"type": "loaded", "subtask": "s1"}) + "\n")
            root = d / "repo"
            written = collect.collect(d / "Best-x__y-1-tag", root)
            self.assertEqual(
                sorted(p.relative_to(root).as_posix() for p in written),
                ["runs/x__y-1/Best.json", "traces/x__y-1/Best.jsonl", "traces/x__y-1/Best.s1.jsonl"],
            )
            for p in written:
                self.assertNotIn(secret, p.read_text())
            run = json.loads((root / "runs/x__y-1/Best.json").read_text())
            self.assertEqual(run["reward"], 1.0)
            self.assertEqual(run["agentSeconds"], 90.0)
            self.assertEqual(run["calls"][0]["usage"], {"input": 5, "output": 2, "cacheRead": 1, "cacheWrite": 0, "reasoning": 0})
            self.assertEqual(run["subtaskCalls"][0]["subtask"], "s1")
            self.assertEqual(run["env"], {})  # only ROUTER_ settings are kept
            last = json.loads((root / "traces/x__y-1/Best.jsonl").read_text().splitlines()[-1])
            self.assertEqual(last, {"type": "outcome", "task": "x__y-1", "config": "Best", "reward": 1.0, "exception": None, "decisions": ["d1"]})

    def test_collect_removes_model_written_text_from_traces(self):
        spec = {"goal": "MODEL GOAL TEXT", "relevant_files": ["a.py"], "facts": "F", "constraints": "C", "done_when": "D"}
        judge = {"type": "decision", "id": "d1", "engine": "judge", "advice": {"step": "ultra-on", "confidence": 0.7, "reasons": ["MODEL REASON"]}}
        rules = {"type": "decision", "id": "d2", "engine": "rules", "advice": {"step": "ultra-on", "confidence": 0.9, "reasons": ["no successful edit yet"]}}
        records = [
            judge,
            rules,
            {"type": "engine_call", "engine": "judge", "error": "unparsable: MODEL ANSWER"},
            {"type": "subtask", "id": "s1", "status": "started", "spec": spec, "decision": judge},
        ]
        out = [collect.scrub(r) for r in records]
        text = json.dumps(out)
        for s in ("MODEL GOAL TEXT", "MODEL REASON", "MODEL ANSWER"):
            self.assertNotIn(s, text)
        self.assertEqual(out[1]["advice"]["reasons"], ["no successful edit yet"])  # the plugin's own words stay
        self.assertEqual(out[0]["advice"]["confidence"], 0.7)
        self.assertEqual(out[3]["spec"], {"goal": 15, "relevant_files": 4, "facts": 1, "constraints": 1, "done_when": 1})
        self.assertEqual(records[0]["advice"]["reasons"], ["MODEL REASON"])  # the input is not changed


if __name__ == "__main__":
    unittest.main()
