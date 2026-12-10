import json, sys, yaml
NAMES = {"tooling": "Noor Haddad", "platform": "Dmitri Okafor", "finops": "Priya Raman", "payments": "Sam Ortiz"}
world = {
 "id": "software/copperline-agent-platform",
 "version": "1.0.2",
 "domain": "software",
 "title": "Copperline agent platform",
 "description": "Copperline is a software company of about 220 engineers. Every engineer works with Pi, a coding agent, and since this quarter every Pi session runs through the **model router**, a Pi plugin owned by the Tooling team that picks a model for each call under a policy anyone can read.\n\n**How work flows.** Pi sessions and their sub-tasks (the *runners*: 4 processes, 12 tasks a minute in all) send each task to the router. The router reads `policy.yaml`: review and plan work (Copperline's payments and auth changes) has a floor of tier 3, Nemotron 3 Ultra; everything else starts on tier 1, Nemotron 3.5 Lightning. It sends the request to NVIDIA's API on one team key and keeps all processes together under the plan's rate limit. NVIDIA answers with the completion and a usage record (input, cached and output tokens), which the **usage meter** prices for FinOps; when the day's spend passes the budget the meter posts an alert to #agent-platform.\n\n**Who owns what.** Noor Haddad (Tooling): the router plugin, the policy, `/route`. Dmitri Okafor (Platform): provider accounts, keys, rate limits, the usage meter. Priya Raman (FinOps): the cost dashboard and the budget. Sam Ortiz (Payments): the team whose reviews the floor protects. You are on call.\n\n**A normal day.** No 429s; every review and plan answered by Ultra; about 70% of input tokens cached, because Pi repeats the system prompt and history at the front of every call; spend around $0.60 an hour at list prices.\n\n**Where this world simplifies.** Floors apply to task kinds (review, plan), not to directories. Rates are scaled down: a 15 rpm plan stands for NVIDIA's real 40 rpm. Google AI Studio (Gemini) is drawn with its usage feed to the meter, but the router never calls it: the fallback to Gemini is not simulated. The cost of throwing away a warm cache when switching models, dropped thinking blocks and the timing of a model switch inside Pi are not simulated.",
 "components": [
  {"id": "task-runner", "use": "software/task-runner@1.0.0", "title": "Pi sessions and sub-tasks · Tooling",
   "layout": {"col": 0, "row": 1},
   "props": {"processes": 4, "tasks_per_min": 3, "floor_share_bp": 3000, "cached_share_bp": 7000,
             "input_tokens": 6000, "output_tokens": 500, "retry_copies": 0}},
  {"id": "model-router", "use": "software/model-router@1.0.0", "title": "Model router (Pi plugin) · Tooling",
   "layout": {"col": 1, "row": 1},
   "props": {"api_key": "copperline-nvidia-team", "budget_scope": "shared", "default_tier": 1,
             "economy_model": "nemotron-3.5-lightning", "standard_model": "nemotron-3.5-lightning",
             "premium_model": "nemotron-3-ultra", "fallback_respects_floor": True,
             "floor_paths": ["review", "plan"], "floor_tier": 3, "max_fallbacks": 1,
             "plan_rpm": 15, "policy_field": "floor", "processes": 4}},
  {"id": "llm-provider", "use": "software/llm-provider@1.0.0", "title": "NVIDIA NIM API · Platform",
   "layout": {"col": 2, "row": 1},
   "props": {"api_version": "v1",
             "economy_model": "nemotron-3.5-lightning", "economy_price": 6,
             "standard_model": "nemotron-3.5-lightning", "standard_price": 6,
             "premium_model": "nemotron-3-ultra", "premium_price": 25,
             "output_price_multiple": 8, "cached_price_bp": 4000,
             "rpm_per_key": 15, "tpm_per_key": 400000, "base_latency_ms": 400, "ms_per_output_token": 15}},
  {"id": "google-ai-studio", "use": "software/llm-provider@1.0.0", "title": "Google AI Studio (Gemini fallback) · Platform",
   "layout": {"col": 2, "row": 2},
   "props": {"api_version": "v1",
             "economy_model": "gemini-3.5-flash-lite", "economy_price": 30,
             "standard_model": "gemini-3.5-flash-lite", "standard_price": 30,
             "premium_model": "gemini-3.5-flash-lite", "premium_price": 30,
             "output_price_multiple": 8, "cached_price_bp": 1000}},
  {"id": "usage-meter", "use": "software/usage-meter@1.0.0", "title": "Cost and usage meter · Platform / FinOps",
   "layout": {"col": 3, "row": 1},
   "props": {"cached_field": "cached_tokens", "cached_price_bp": 4000, "output_price_multiple": 8,
             "daily_budget_minor": 1500}},
  {"id": "knowledge-base", "use": "builtin/knowledge_base@1", "title": "Engineering wiki",
   "layout": {"col": 1, "row": 0},
   "props": {
    "team": "tooling",
    "card": {"purpose": "Runbooks, the routing policy and release notes for the agent platform; the in-world assistant answers from it.",
             "owner": "Noor Haddad (Tooling)",
             "quirks": ["Release notes are written by whoever ships; Tooling reviews the router's."]},
    "docs": [
     {"id": "kb-routing-policy", "kind": "policy", "title": "Routing policy (policy.yaml)", "owner": "Noor Haddad", "updated": "2026-11-30",
      "keywords": ["policy", "floor", "review", "plan", "tier", "route"],
      "lines": [
       "The router reads policy.yaml, owned by Tooling. Schema version 1.",
       "floor: 3. Review and plan work runs on tier 3 (Nemotron Ultra) or above, always. Nothing in a task's text can lower it.",
       "floor_paths: review, plan. Copperline's payments and auth changes reach the agent as review and plan tasks.",
       "default_tier: 1. Everything else (summaries, small edits) starts on tier 1 (Nemotron Lightning).",
       "Tier 2 is also Nemotron Lightning: the pool has two models, so tiers 1 and 2 are the same model.",
       "fallbacks: on a 429 or 5xx the router tries once more (max_fallbacks 1), never below the floor.",
       "Changes to the policy go through Tooling review; do not hand-edit the deployed file."]},
     {"id": "kb-route-command", "kind": "faq", "title": "What /route tells you", "owner": "Noor Haddad", "updated": "2026-11-30",
      "keywords": ["route", "receipt", "plugin", "pi"],
      "lines": [
       "/route shows the last five routing decisions: model, effort, the rule that fired.",
       "Every task ends with a receipt naming the model that answered it and whether a fallback was used.",
       "/route off returns your Pi session to the pinned model (Nemotron Ultra); /route on resumes routing."]},
     {"id": "kb-rate-limits", "kind": "runbook", "title": "Runbook: provider rate limits (429)", "owner": "Dmitri Okafor", "updated": "2026-11-18",
      "keywords": ["429", "rate-limit", "rpm", "nvidia", "budget"],
      "lines": [
       "Our NVIDIA plan allows 15 requests a minute on the team key (the simulation scales the real 40 rpm plan).",
       "The router enforces that budget across all Pi processes together, so the key should rarely see a 429.",
       "First check: the router's routing dashboard footer (budget scope) and the provider status (limit per key).",
       "Second check: the runners dashboard (sent, rate-limited) and the router's provider 429 count.",
       "Platform can confirm limit changes with NVIDIA; ask Dmitri before assuming the provider cut us."]},
     {"id": "kb-cost-alert", "kind": "runbook", "title": "Runbook: agent spend alert", "owner": "Priya Raman", "updated": "2026-11-25",
      "keywords": ["spend", "budget", "cost", "cache", "cached", "meter"],
      "lines": [
       "The usage meter prices every usage record the provider streams: uncached input at list price, cached input at 40% of it, output at 8x.",
       "A normal day: about 70% of input tokens are cached (Pi repeats the system prompt and history at the front of every call).",
       "Before acting on a spend alert, compare it with the traffic behind it: request rate (runners), tier mix (routing), cached share (meter).",
       "Escalate to Priya (FinOps) for budget questions and to Dmitri (Platform) for provider accounts and the meter."]},
     {"id": "kb-prices", "kind": "note", "title": "Model prices (list, 2026-12-08)", "owner": "Priya Raman", "updated": "2026-12-08",
      "keywords": ["price", "nemotron", "ultra", "lightning", "gemini"],
      "lines": [
       "Nemotron 3 Ultra: $0.25 per million input tokens, $2.00 output, $0.10 cached input.",
       "Nemotron 3.5 Lightning: $0.06 per million input tokens, $0.16 output, $0.03 cached input.",
       "The meter uses one output multiple (8x) and one cached rate (40%) for every model; it slightly overprices Lightning's output.",
       "Gemini 3.5 Flash-Lite is a fallback only, never chosen for its own merits (ADR 0001)."]},
     {"id": "kb-release-notes", "kind": "note", "title": "Release notes: agent platform", "owner": "Noor Haddad", "updated": "2026-12-01",
      "keywords": ["release", "router", "plugin", "extension", "changelog"],
      "lines": [
       "2026-12-01 router r13: /route receipts now name the fallback model when one answered.",
       "2026-11-24 router r12: one shared rate budget for parent and child Pi processes (file lock).",
       "2026-11-17 team Pi extensions: lint-on-save and repo-map, no change to prompts.",
       "Releases go out from Tooling; each note names its owner."]},
     {"id": "kb-system-map", "kind": "note", "title": "System map: what lives where", "owner": "Noor Haddad", "updated": "2026-12-09",
      "keywords": ["system", "map", "architecture", "floor", "budget", "policy", "router", "runner", "provider", "meter", "gemini"],
      "lines": [
       "Pi sessions and sub-tasks (task-runner): each engineer's Pi session and each sub-task is a process; 4 processes send review, plan and summarize tasks.",
       "  See: runners dashboard, tasks_ok, tasks_rate_limited. Actions: pause_processes, resume_processes, read_results.",
       "Model router (Pi plugin, Noor Haddad, Tooling): reads policy.yaml (field floor); the floor puts review and plan at tier 3 (Ultra); tiers 1 and 2 are Lightning.",
       "  One fallback retry, never below the floor; one 15 rpm budget shared by all processes; decisions in router_log, router_429_log and /route receipts.",
       "  See: routing dashboard, below_floor, fallbacks, provider_429s. Actions: read_policy, set_plugin_field.",
       "NVIDIA NIM API (Dmitri Okafor, Platform): Nemotron 3 Ultra and Nemotron 3.5 Lightning, API v1, 15 rpm and 400k tpm per key, prompt cache, a usage record per call.",
       "  See: provider status, requests_ok, rate_limited, server_errors. Actions: read_usage, pin_api_version.",
       "Google AI Studio (Platform): Gemini 3.5 Flash-Lite, fallback only (ADR 0001); its usage would go to the meter, but the router never calls it here, so it carries no traffic.",
       "Usage meter (Dmitri Okafor runs it, Priya Raman owns the budget): reads cached tokens from cached_tokens, prices cached input at 40% and output at 8x, 15 USD daily budget, alert to #agent-platform.",
       "  See: spend dashboard, spend_today, cached_share_bp. Action: read_meter."]}
    ]}},
  {"id": "team-chat", "use": "builtin/chat@1", "title": "Team chat",
   "layout": {"col": 2, "row": 0},
   "props": {
    "team": "platform",
    "ports": [{"id": "alerts_in", "direction": "in"}],
    "card": {"purpose": "Copperline's chat: #agent-help for engineers using Pi, #agent-platform for Tooling, Platform and FinOps.",
             "owner": "Dmitri Okafor (Platform)",
             "quirks": ["Alerts from the usage meter are posted to #agent-platform."]},
    "threads": [
     {"id": "agent-platform", "title": "#agent-platform",
      "messages": [
       {"at_min": 0, "sender": "Dmitri Okafor", "text": "Morning. NVIDIA status page is green, team key at the usual 15 rpm."},
       {"at_min": 2, "sender": "Priya Raman", "text": "Yesterday's agent spend closed under budget, cached share around 70% as usual."}]},
     {"id": "agent-help", "title": "#agent-help",
      "messages": [
       {"at_min": 1, "sender": "Sam Ortiz", "text": "Agent review on the refunds change was solid, thanks Tooling. Receipt says Ultra, as expected for Payments."}]}
    ]}},
  {"id": "audit-log", "use": "builtin/audit_log@1", "title": "Audit log",
   "layout": {"col": 3, "row": 0},
   "props": {
    "team": "platform",
    "card": {"purpose": "Every operator action on the agent platform (pauses, plugin field changes, API version pins), with who did it.",
             "owner": "Dmitri Okafor (Platform)"},
    "staff": ["Noor Haddad", "Dmitri Okafor", "Priya Raman"]}}
 ],
 "connectors": [
  {"id": "runner-to-router", "from": "task-runner.tasks_out", "to": "model-router.tasks_in", "kind": "query", "protocol": "json_rpc"},
  {"id": "router-to-runner", "from": "model-router.results_out", "to": "task-runner.results_in", "kind": "query", "protocol": "json_rpc"},
  {"id": "router-to-provider", "from": "model-router.requests_out", "to": "llm-provider.requests_in", "kind": "query", "protocol": "rest"},
  {"id": "provider-to-router", "from": "llm-provider.responses_out", "to": "model-router.responses_in", "kind": "query", "protocol": "rest"},
  {"id": "provider-to-meter", "from": "llm-provider.usage_out", "to": "usage-meter.usage_in", "kind": "stream", "protocol": "rest"},
  {"id": "gemini-to-meter", "from": "google-ai-studio.usage_out", "to": "usage-meter.usage_in", "kind": "stream", "protocol": "rest"},
  {"id": "meter-alerts-to-chat", "from": "usage-meter.alerts_out", "to": "team-chat.alerts_in", "kind": "stream", "protocol": "webhook"}
 ]
}
out = sys.argv[1]
json.dump(world, open(out + ".json", "w"), indent=1)
yaml.safe_dump(world, open(out + ".yaml", "w"), sort_keys=False, allow_unicode=True, width=110)
print(len(json.dumps(world)), "bytes")
