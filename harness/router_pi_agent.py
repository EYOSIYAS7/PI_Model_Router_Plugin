"""Harbor agents for configurations A, B and Best (load with --agent-import-path).

Both subclass Harbor's own Pi agent, so A, B and Best install Pi, take the task and report usage
in exactly the same way.

- PinnedPi (A, B): loads the plugin with routing off: Pi stays on the model given with -m, and only
  the rate limits apply (the plugin picks them from the model each request goes to), so A and B are
  held to the same per-model limits as Best. B runs Lightning through a custom endpoint
  ("harbor-endpoint", models.json below) with NVIDIA's thinking switch
  (chat_template_kwargs.enable_thinking; NVIDIA ignores reasoning_effort, see
  docs/observations/2026-12-08-model-switch-experiment.md) and list prices. A (policy 0.11.0) runs
  Gemini 3.5 Flash-Lite through Pi's built-in "google" provider (-m google/..., no base URL), the
  same provider Best uses when it steps up to Flash-Lite.
- JudgePi: routing on with the judge engine (an LLM on Lightning, asked at task start), the same
  policy. Run on one or two tuning tasks to show the engines swap; never reported as Best.
- RouterPi (Best): the same with routing on. Decision records go to
  /logs/agent/router/trace.jsonl, which Harbor copies back into the trial's agent/ folder.

Needs --ak max_turns=<n>: the plugin rides on the max-turns extension file.

Every configuration also gets a Pi settings.json raising Pi's own retry count (PI_RETRIES): Pi's
default (3 retries, 2/4/8 s) gives up after about a minute of 429s, before the plugin's two-minute
NVIDIA retry window ends and it falls back to Gemini (ticket 09). Same setting for A, B and Best.
Every configuration also replaces Harbor's max-turns extension with one that counts only answered
model calls: Harbor's counts every turn_end, so failed attempts (a 429 or 503 that Pi retries) used
up the turn budget (run p081-fb: 52 calls + 9 failed attempts hit max_turns=60 and Pi was aborted).
Same prompt line and the same abort; only the count differs.
The Gemini key reaches Pi as GEMINI_API_KEY (run.sh passes it with --ae as a ${...} template, so
Harbor resolves it from the host and never writes it into the job files).
"""

from __future__ import annotations

import json
import os
import shlex
from pathlib import Path
from typing import Any

from harbor.agents.installed.pi import _CUSTOM_PROVIDER, _PI_CONFIG_DIR_ENV, _REMOTE_PI_CONFIG_DIR, Pi

PLUGIN_DIR = Path(os.environ.get("ROUTER_PLUGIN_DIR", Path(__file__).resolve().parent.parent / "plugin"))
REMOTE_PLUGIN_DIR = (_REMOTE_PI_CONFIG_DIR / "router").as_posix()
REMOTE_TRACE_FILE = "/logs/agent/router/trace.jsonl"
# Node + Pi 1.8.0 prepared on the host (bin/node, bin/pi, node_modules/). Copying it in replaces
# Harbor's per-trial download of nvm, Node and Pi, which failed twice on a slow link.
PI_BUNDLE = Path(os.environ.get("PI_BUNDLE", Path.home() / "Documents/week1/pi-bundle"))
REMOTE_PI_BUNDLE = "/opt/pi-bundle"
# Pi's retry delays double from 2 s up to 60 s: 8 retries span about 4 minutes, past the plugin's
# 2-minute NVIDIA window (and its own 429 back-off waits come on top).
PI_RETRIES = 8

# List prices in $ per million tokens (pricing/ snapshots); Pi uses them for its cost block.
# NVIDIA only: the Gemini models are Pi's built-in google provider. (Ultra left the pool in 0.11.0.)
MODELS = [
    {
        "id": "nvidia/nemotron-3.5-lightning-30b-a3b",
        "reasoning": True,
        "cost": {"input": 0.06, "output": 0.16, "cacheRead": 0.03, "cacheWrite": 0},
    },
]
COMPAT = {
    "thinkingFormat": "chat-template",
    "chatTemplateKwargs": {"enable_thinking": {"$var": "thinking.enabled"}},
}


class PinnedPi(Pi):
    ROUTING = "off"
    ENGINE = "rules"

    @staticmethod
    def _build_max_turns_extension(max_turns: int) -> str:
        # Harbor's extension, except that a turn counts only if the model answered: a failed
        # attempt (stopReason "error", which Pi retries) or an aborted one is not a turn.
        return f"""export default function (pi: any) {{
  const maxTurns = {max_turns};
  let completedTurns = 0;

  pi.on("before_agent_start", (event: any) => ({{
    systemPrompt: `${{event.systemPrompt}}\n\nYou have a hard budget of ${{maxTurns}} model turns. Complete the task and provide your final answer within that budget.`,
  }}));

  pi.on("turn_end", (event: any, ctx: any) => {{
    const stop = event?.message?.stopReason;
    if (stop === "error" || stop === "aborted") return;
    completedTurns += 1;
    if (completedTurns >= maxTurns) {{
      ctx.abort();
    }}
  }});
}}
"""

    async def exec_as_agent(self, environment, command, env=None, cwd=None, timeout_sec=None):
        # Without models.json (A: the built-in google provider) Harbor doesn't point Pi at its config
        # dir, so Pi would miss settings.json (PI_RETRIES). Point it there for the Pi run, as Harbor
        # does for B and Best, so all three retry alike.
        # In the command text (not env) so that the trial log shows it.
        if "pi --print" in command and f"{_PI_CONFIG_DIR_ENV}=" not in command:
            command = command.replace("pi --print", f"{_PI_CONFIG_DIR_ENV}={shlex.quote(_REMOTE_PI_CONFIG_DIR.as_posix())} pi --print", 1)
        return await super().exec_as_agent(environment, command, env=env, cwd=cwd, timeout_sec=timeout_sec)

    async def install(self, environment) -> None:
        if not (PI_BUNDLE / "bin" / "pi").exists():
            return await super().install(environment)
        await environment.upload_dir(PI_BUNDLE, REMOTE_PI_BUNDLE)
        await self.exec_as_root(environment, command=f"chmod -R a+rX {REMOTE_PI_BUNDLE}")
        # Harbor runs Pi as `. ~/.nvm/nvm.sh; pi ...`, so a one-line nvm.sh puts the bundle on PATH.
        await self.exec_as_agent(
            environment,
            command=(
                "set -eu; mkdir -p ~/.nvm && "
                f"echo 'export PATH={REMOTE_PI_BUNDLE}/bin:$PATH' > ~/.nvm/nvm.sh && "
                ". ~/.nvm/nvm.sh && pi --version"
            ),
        )

    def _build_custom_models_json(self, access, model_id: str) -> dict[str, Any] | None:
        models_json = super()._build_custom_models_json(access, model_id)
        if models_json is None:
            return None
        provider = models_json["providers"][_CUSTOM_PROVIDER]
        built = provider["models"][0]
        extra = {k: v for k, v in built.items() if k not in ("id", "reasoning", "cost")}
        provider["models"] = [{**m, **extra} for m in MODELS]
        provider["compat"] = COMPAT
        return models_json

    async def _write_max_turns_extension(self, environment, max_turns: int) -> str:
        base_path = await super()._write_max_turns_extension(environment, max_turns)
        await environment.upload_dir(PLUGIN_DIR, REMOTE_PLUGIN_DIR)
        if environment.default_user is not None:
            owner = shlex.quote(str(environment.default_user))
            await self.exec_as_root(
                environment, command=f"chown -R {owner} {shlex.quote(REMOTE_PLUGIN_DIR)}"
            )
        await self._upload_config_text(
            environment,
            content=json.dumps({"retry": {"enabled": True, "maxRetries": PI_RETRIES}}) + "\n",
            remote_path=(_REMOTE_PI_CONFIG_DIR / "settings.json").as_posix(),
            filename="settings.json",
        )
        entry = (_REMOTE_PI_CONFIG_DIR / "router-entry.ts").as_posix()
        await self._upload_config_text(
            environment,
            content=(
                f'import maxTurns from "./{Path(base_path).name}";\n'
                'import router from "./router/index.ts";\n'
                f'process.env.ROUTER_TRACE_FILE ??= "{REMOTE_TRACE_FILE}";\n'
                f'process.env.ROUTER_ROUTING ??= "{self.ROUTING}";\n'
                f'process.env.ROUTER_ENGINE ??= "{self.ENGINE}";\n'
                "export default function (pi: any) {\n"
                "  router(pi);\n"
                "  maxTurns(pi);\n"
                "}\n"
            ),
            remote_path=entry,
            filename="router-entry.ts",
        )
        return entry


class RouterPi(PinnedPi):
    ROUTING = "on"


class JudgePi(PinnedPi):
    ROUTING = "on"
    ENGINE = "judge"
