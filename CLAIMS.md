# Claims

Every claim we make about the plugin and its results, with how confident we are and the file that backs it.
Five held-out tasks, one run per configuration: no claim about pass rates is better than weak. All costs are
list-price estimates (`plugin/prices.json`); the runs themselves cost $0 (NVIDIA trial, Gemini free tier).

Confidence: **high** = a count or a check anyone can repeat from the committed files; **medium** = the figure is
right but what it means depends on conditions we disclose; **low** = suggestive only.

## Results

| # | Claim | Confidence | Evidence | Where it is weak |
|---|---|---|---|---|
| 1 | On the 5 held-out tasks Best passed 2 (copier-2646, fusesoc-776), A passed 1 (pyinfra-1679), B passed 1 (fusesoc-776). | high (as counts) | `RESULTS.md`, `runs/<id>/<config>.json` | n = 5; one run each. A difference of one task is within run-to-run noise. |
| 2 | Best does **not** show that routing matches the strong model alone. | medium | `RESULTS.md` (How each run ended), `KNOWN_GAPS.md` | Best's two passes are the two tasks A lost to Gemini 503s (46 of 75 and 23 of 32 attempts failed); on the one task A solved cleanly, Best failed (`FAILURES.md` F5). The comparison with A is not a fair test either way. |
| 3 | Against the cheap model alone, under the same NVIDIA conditions, Best passed one more task (copier-2646): Lightning stalled for 15 calls without an edit, `s3-stalled` moved the task to Flash-Lite, which made the first edit at call 35 and finished it. B, on the same task, used all 60 calls and failed. | low | `traces/copier-org__copier-2646/Best.jsonl` (floor records at 15 and 43), `runs/copier-org__copier-2646/B.json` | One task. B and Best also differ in run order and time of day. |
| 4 | Best spent $0.75 in total on the five tasks against A's $0.97 and B's $0.19; per passed task $0.38, $0.97 and $0.19. | medium | `RESULTS.md` | A's total is low because three of its runs were cut short (outage, timeout); a full A would cost more, a fair Best-vs-A saving is not measured. List prices, not money spent. |
| 5 | Best used Flash-Lite on 123 of 263 answered calls (47%) and Lightning on 140 (29 with thinking off). | high | `RESULTS.md` (Calls by model and thinking) | Most Flash-Lite calls came from `s3-stalled`; with a different stall threshold the mix would differ. |
| 6 | Median wall-clock per task: B 269 s, Best 555 s, A 1,104 s. | medium | `RESULTS.md` | A's time includes free-tier token-limit waits (about 40 minutes on ytmusicapi-909) and 503 back-offs; it measures the free tier as much as the model. |

## The router

| # | Claim | Confidence | Evidence | Where it is weak |
|---|---|---|---|---|
| 7 | A routing decision takes effect at the very next LLM call: on the held-out Best runs all 266 decided calls were served by the model the decision chose, including all 21 model switches. | high | `traces/<id>/Best.jsonl` (`decision.model` vs `served`), `DESIGN.md` | On 0.11.0 tuning runs 15 calls were not (`FAILURES.md` F1, F2), both fixed before the held-out runs. |
| 8 | Before each call the router estimates the cost of staying and of switching; over the 261 held-out calls with both an estimate and reported usage, the estimate was 2% below the reported cost (Flash-Lite 4% low, Lightning 3% high). | medium | `RESULTS.md` (Switch economics), `harness/estimates.py` | The 2% total hides errors that offset: stay estimates are 19% low (they can't see the tool output the next prompt adds) and switch estimates 133% high (they assume a cold cache that was often still warm, `FAILURES.md` F4). |
| 9 | No floored call ran below its floor in any trace this week: signal floors were raised 20 times and every call under one ran on the floor's step. | high (for signal floors) | `traces/*/*.jsonl` (`floors` vs `decision.step`), `FAILURES.md` | Path floors (`payments/`, `auth/`) never fired in a run: no task touched those paths. They are covered by unit tests only (`plugin/test/floors.test.ts`). |
| 10 | The router keeps the provider's cache warm: cache hit rate 89% on Best, against 87% (A) and 93% (B). | medium | `RESULTS.md` | 20 model switches still each reset one cache; the rate is high mostly because the no-switch rules keep switches rare. |
| 11 | With routing off the plugin changes nothing but the rate limit: A and B make no decisions, switches or fallbacks. | high | `plugin/test/budgets.test.ts` (configuration B test), `traces/<id>/A.jsonl` and `B.jsonl` (no decision records) | B's runs mix plugin 0.10.0, 0.11.0; the rate limit is the same in both (`KNOWN_GAPS.md`). |

## Predictions

| # | Claim | Confidence | Evidence | Where it is weak |
|---|---|---|---|---|
| 12 | Brier score of the three frozen predictions: 0.0037; none of incidents 01, 04, 06 happened. | high (as computed) | `python3 harness/brier.py`, `FAILURES.md`, `PREDICTIONS.md` | All three probabilities were low (0.05-0.07) and nothing happened, so the score mostly rewards low base rates; three events say little about calibration. The failures that did happen (`FAILURES.md` F1-F7) were none of the predicted incidents. |
