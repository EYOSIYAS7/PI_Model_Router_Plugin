# pi-jev-router — research notes

Retrieved: 2026-12-08. Source pinned at commit `b068a9b` (tag v0.5.0, latest).
Permalinks below point at that commit.

## Direct answers

- **Found.** GitHub [mejiasd3v/pi-jev-router](https://github.com/mejiasd3v/pi-jev-router), npm [pi-jev-router](https://www.npmjs.com/package/pi-jev-router) ([package.json](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/package.json)).
- **What it does:** registers a virtual Pi model `auto/jev`. On the first main request of a session it asks TypeSafe's **Jev** evaluation model (a paid model reached through **Vercel AI Gateway**) to choose one model + thinking level from a user-configured list, then **pins** that choice for the whole session ([README L11](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/README.md#L11), [L124-L125](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/README.md#L124-L125)). It never switches models mid-session; it only *suggests* a `/fork` ([README L125](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/README.md#L125)).
- **Routing signal:** an LLM judgement (Jev `choice` question), not heuristics. Input is the last ≤8 user/assistant text messages (≤192 KB), compared against free-text per-model descriptions ([index.ts L204-L232](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L204-L232), [L583-L606](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L583-L606)).
- **How it switches:** it does **not** use `setModel` to route. It calls `pi.registerProvider("auto", { streamSimple })` and, inside its own `streamSimple`, forwards the request to the chosen real provider via `ctx.modelRegistry.getProvider(...).streamSimple(...)` ([L441-L460](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L441-L460), [L714-L738](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L714-L738)). `pi.setModel` is used only to refresh `auto/jev` itself on `session_start` ([L784-L787](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L784-L787)); `model_select` only updates the status line ([L789](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L789)). **`before_provider_request` is not used**; payload tweaks go through the `onPayload` stream option ([L731-L733](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L731-L733)).
- **Config:** a `jevRouter` object in global `~/.pi/agent/settings.json`: `options` (map `provider/model` → `{description, thinking, minThinking?, adaptiveThinking?}`), `fallback`, `timeoutMs`, `monitor`, `skills`, `minThinking` ([README L29-L60](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/README.md#L29-L60), [index.ts L47-L68](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L47-L68)).
- **Licence:** MIT, "Copyright (c) 2026 MejiasDev" ([LICENSE](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/LICENSE)). Only obligation: keep the copyright + permission notice in all copies or substantial portions.
- **Author:** MejiasDev (GitHub `mejiasd3v`, npm maintainer `mejiasdev`) ([package.json](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/package.json); [npm registry](https://registry.npmjs.org/pi-jev-router)).
- **Maturity:** young. 11 commits from 2026-09-17 to 2026-09-22, v0.5.0 latest (published 2026-09-21), no commits for ~11 weeks at retrieval; 18 stars, 2 forks, 2 open issues/PRs ([commits](https://github.com/mejiasd3v/pi-jev-router/commits/main), [GitHub API](https://api.github.com/repos/mejiasd3v/pi-jev-router)). Targets **Pi 0.85.1+** (devDependency `@earendil-works/pi-coding-agent` 0.85.1), Node ≥22.19 ([README L17](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/README.md#L17), [package.json](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/package.json)). Has a 1,274-line mocked test suite run in CI ([index.test.mjs](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.test.mjs), [test.yml](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/.github/workflows/test.yml)).
- **Fork vs write:** don't fork wholesale. The router core is Jev/Vercel-specific and paid per evaluation ([README L131-L144](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/README.md#L131-L144)), which conflicts with our $0, NVIDIA+Gemini pool. Worth borrowing (as patterns, or copied with the MIT notice): the **virtual-provider-delegating-`streamSimple`** pattern, **session pinning persisted via `pi.appendEntry` custom entries and restored on `session_start`**, the auxiliary-request/fallback handling, and the config validation shape. Write ourselves: the routing decision (signals/classifier), the policy format for our pool, and the cost/budget logic.
- **Credit required if we copy code:** include the MIT notice below (verbatim) in our repo, e.g. in a `THIRD_PARTY_NOTICES` file or atop the copied file. If we only take *ideas* (re-implemented), MIT requires nothing; a courtesy "inspired by" link is still good practice.

## Details

### Pi extension API surface used (all in `index.ts` @ b068a9b)

| API | Purpose | Lines |
|---|---|---|
| `pi.registerProvider("auto", {..., models:[{id:"jev"}], streamSimple})` | Exposes `auto/jev` as a selectable model; its context window/maxTokens are re-registered to match the pinned target | [L441-L460](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L441-L460), [L709-L713](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L709-L713) |
| `ctx.modelRegistry.getAvailable()` | Candidate list = authenticated models that are listed in config | [L437-L439](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L437-L439) |
| `ctx.modelRegistry.getProvider(p).streamSimple(...)`, `getApiKeyAndHeaders(target)` | Delegates the real generation to the chosen provider, replacing the router's dummy credentials | [L714-L738](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L714-L738) |
| `ctx.modelRegistry.getProviderAuth("vercel-ai-gateway")` | Gets the gateway key used to call Jev | [L608-L610](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L608-L610) |
| `pi.appendEntry("jev-pin" / "jev-route" / "jev-monitor" / "jev-suggestion" / "jev-effort" / "jev-skills", ...)` | Persists decisions in the session file | [L724-L728](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L724-L728), [L674-L680](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L674-L680) |
| `pi.on("session_start")` | Restores pin from `ctx.sessionManager.getEntries()`, re-registers provider, `pi.setModel(refreshed)` | [L759-L788](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L759-L788) |
| `pi.on("model_select")`, `pi.on("session_tree")` | Status line refresh only | [L789-L790](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L789-L790) |
| `pi.on("session_shutdown")` | Clears in-memory state | [L791](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L791) |
| `pi.on("before_agent_start")`, `pi.on("context")` | Opt-in skill auto-loading (reads `event.systemPromptOptions.skills`, injects messages) | [L363-L435](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L363-L435) |
| `onPayload` stream option | Adaptive Astra effort: appends OpenAI `configuration_update` items to the raw payload | [L167-L202](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L167-L202), [L475-L533](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L475-L533) |
| `pi.registerCommand("jev")`, `ctx.ui.notify`, `ctx.ui.setStatus` | Diagnostics UI | [L535-L539](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L535-L539), [L792-L805](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L792-L805) |

External deps: `ai` 7.0.105 (`createGateway(...).evaluationModel("typesafe-ai/jev")`, `experimental_evaluate`) and `zod` ([package.json](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/package.json), [L17](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L17), [L610](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L610)).

### Routing algorithm
1. Build "profiles": every (configured model × allowed thinking level), respecting `minThinking` floors and the model's supported levels ([L147-L157](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L147-L157), [L553-L567](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L553-L567)).
2. Auxiliary (non-main-session) requests before a pin get the fallback without pinning ([L573-L574](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L573-L574)).
3. One Jev `choice` question; the instruction says choose by task fit first, then the lowest sufficient effort; prefer cheaper only if its scope covers the task ([L583-L592](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L583-L592)).
4. Over-budget prompts (28,000 serialized bytes) drop older history, then split into ≤8 overlapping chunks evaluated 2 at a time, then combined ([L22-L31](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L22-L31), [L600-L606](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L600-L606), [README L114-L120](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/README.md#L114-L120)).
5. Timeouts: up to 3 attempts of `timeoutMs`, sharing one 3×`timeoutMs` ceiling; on failure use `fallback` ([L593-L599](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L593-L599), [README L126-L127](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/README.md#L126-L127)).
6. Pin is written once, and later turns only run a "monitor" evaluation that may suggest a fork ([L541-L549](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L541-L549), [L674-L682](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L674-L682)).

Design rationale stated by the author: pinning preserves the provider prompt cache ([L588](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L588), [index.ts L563](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L563), [README L144](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/README.md#L144)).

### Config format (example from README)
```json
{ "jevRouter": {
  "options": {
    "openai-codex/gpt-5.6-luna": { "description": "Small fixes...", "thinking": "auto" },
    "openai-codex/gpt-6-astra": { "description": "Architecture...", "thinking": "auto" }
  },
  "fallback": "openai-codex/gpt-6-astra", "timeoutMs": 5000, "monitor": true, "skills": false } }
```
`description` can also be a structured rubric `{role, use_when[], not_for[], boundary}`; `thinking` is `"auto"`, a fixed level, a `{level: description}` map, or omitted (inherit). Only global settings are read; project settings cannot override ([README L35-L60](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/README.md#L35-L60), [index.ts L84-L146](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L84-L146), [L337-L355](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/index.ts#L337-L355)).

### Relevance to us
- Fits: proves a Pi extension can route by registering a virtual provider and delegating `streamSimple`, which keeps Pi's own model selection untouched. Same Pi package (`@earendil-works/pi-coding-agent`) we target.
- Doesn't fit: needs a Vercel AI Gateway key and a paid Jev call per routing decision ([README L17](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/README.md#L17), [L142](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/README.md#L142)); defaults are OpenAI Codex models. Our week-1 budget is $0.
- Risk: single author, 5 days of activity, version 0.x, pinned to Pi 0.85.1 APIs. Check our Pi version's `registerProvider`/`streamSimple` signatures before reusing.
- Open issue/PR about local alternatives to Jev ("Laya/OpenJev") may be relevant if we want a free judge ([issue #1](https://github.com/mejiasd3v/pi-jev-router/issues/1), [PR #2](https://github.com/mejiasd3v/pi-jev-router/pull/2)); not reviewed here.

### Attribution text to include if we copy any code
```
Portions of this file are derived from pi-jev-router
(https://github.com/mejiasd3v/pi-jev-router, commit b068a9b).

MIT License

Copyright (c) 2026 MejiasDev

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
(Licence text verbatim from [LICENSE](https://github.com/mejiasd3v/pi-jev-router/blob/b068a9b1102939d42114eec6b62ee1308a5364d8/LICENSE). Logo `assets/logo.png` is shipped in the package; don't reuse it.)

### Method
`npm view pi-jev-router --json`; shallow read of a `git clone` in a scratch dir (code not executed); GitHub REST API for repo metadata and issues. `gh` CLI was unavailable.
