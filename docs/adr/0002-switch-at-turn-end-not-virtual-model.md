# Switch models with setModel at turn_end, not with a virtual model

Pi 1.8.0 offers a purpose-built per-request router, `pi.registerVirtualModel({ route() })` (`docs/research/pi-extension-api.md` §3), yet the plugin switches with `pi.setModel` and `pi.setThinkingLevel` called from `turn_end` (and at `session_start` for the first decision). We chose the mechanism we observed working: a `turn_end` switch changed the very next request's model, while one made inside the `context` hook was one call late (`docs/observations/2026-12-08-model-switch-experiment.md`, finding 1). Requirement 9 asks how we tested that a change takes effect at the next call, and only this path has that evidence. It also avoids passing a virtual model id through Harbor's `-m` flag before the plugin has registered it.

## Consequences

- Decisions must be made at `turn_end` or earlier, never in request-time hooks.
- `route()` stays listed in `KNOWN_GAPS.md` as considered and untested.
