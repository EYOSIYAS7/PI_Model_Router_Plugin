# 14: First Ultra tuning task (Thursday)

**What to build:** Run A and Best on one SWE-rebench tuning task (an id not in the held-out list) to measure what the provisional values need: the NVIDIA trial credit drained per task, the cache lifetime (idle gap against cached tokens, per call), and A's cost per task, which sets the soft ceiling's dollar value. Record the measurements as an observation, update the policy's provisional values, and put the main-pool vs fallback-pool decision to the user before any held-out run.

**Blocked by:** 03, 12

**Status:** ready-for-human (spends scarce NVIDIA trial credit; the pool decision is the user's)

- [ ] An observation note records credit drain, idle-gap vs cached-token pairs and A's cost per task, with the method
- [ ] The policy's ceiling and the estimator's cache lifetime are updated from it, with the policy version bumped
- [ ] The user has decided main or fallback pool, recorded before any held-out run
