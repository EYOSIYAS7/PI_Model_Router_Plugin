# Copperline model router (Pi 1.8.0 plugin)

Routes each LLM call of a Pi session between Nemotron 3 Ultra and Nemotron 3.5 Lightning (thinking on or
off), under a versioned policy (`plugin/policy.yaml`, described in `POLICY.md`).

## Install

Needs Pi 1.8.0 (Node 22.19 or later). From the repository root:

```bash
npm ci --prefix plugin && pi install ./plugin
```

`npm ci` installs the plugin's one dependency (`yaml`); `pi install` adds the plugin to
`~/.pi/agent/settings.json` (add `-l` to install it for this project only). Pi does not install
dependencies for a local path, so the first half is needed. To try it for one run without installing,
use `pi -e ./plugin/index.ts` instead.

Then run Pi as usual with an NVIDIA key (Pi's built-in `nvidia` provider) and, for the fallback, a
Gemini key:

```bash
export NVIDIA_API_KEY=... GEMINI_API_KEY=...
pi --provider nvidia --model nvidia/nemotron-3-ultra-550b-a55b
```

The plugin writes a `loaded` record to its trace when the session starts (by default
`~/.pi/agent/router/trace-<time>.jsonl`; set `ROUTER_TRACE_FILE` to move it) and prints a receipt when the agent ends.
In a session, `/route status` shows the current decision and `/route off` / `/route on` switch routing.

Uninstall: `pi remove ./plugin`.
