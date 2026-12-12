// Shared by the core tests: the real policy file, a few model ids and an event runner.
import { readFileSync } from "node:fs";
import { createRouter, type CoreEvent, type RouterOptions, type StepResult } from "../src/core/router.ts";

// Tests run against the real policy file, not a fixture.
export const POLICY = readFileSync(new URL("../policy.yaml", import.meta.url), "utf8");
export const PRICES = JSON.parse(readFileSync(new URL("../prices.json", import.meta.url), "utf8")).models;
export const ULTRA = "gemini-3.5-flash-lite"; // the top model (0.11.0: Gemini 3.5 Flash-Lite; Ultra is out of the pool)
export const LIGHTNING = "nvidia/nemotron-3.5-lightning-30b-a3b";
export const PIN = { provider: "google", id: ULTRA };
export const usage = { input: 1000, output: 50, cacheRead: 0, cacheWrite: 0 };
export const noSleep = async () => {};

export function turn(served: string, tools: { tool: string; isError: boolean }[] = []): CoreEvent {
	return { type: "turn_end", now: 0, served: { provider: "nvidia", id: served }, usage, stopReason: "toolUse", tools };
}
export const START: CoreEvent[] = [
	{ type: "session_start", now: 0 },
	{ type: "task_start", now: 0, taskText: "Fix the bound in is_regular_expander." },
];

export async function run(events: CoreEvent[], extra: Partial<RouterOptions> = {}): Promise<StepResult[]> {
	const r = createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep, prices: PRICES, ...extra });
	const out: StepResult[] = [];
	for (const e of events) out.push(await r.handle(e));
	return out;
}

export const decisions = (out: StepResult[]) => out.flatMap((s) => s.records).filter((r) => r.type === "decision");


/**
 * The real policy with one change: start-step on the top step (Flash·on), as start-strong was until
 * 0.10.0. For tests of mechanics that don't depend on where a task starts (prefer-effort, the
 * no-switch rules, ceilings, latency, fallback): they need a session that begins on the top model.
 */
export const START_TOP_POLICY = (() => {
	const re = /(- id: start-step\n\s+step: )lightning-on/;
	if (!re.test(POLICY)) throw new Error("helpers: start-step not found in policy.yaml");
	return POLICY.replace(re, "$1flash-on");
})();
export const runTop = (events: CoreEvent[], extra: Partial<RouterOptions> = {}) => run(events, { policyText: START_TOP_POLICY, ...extra });
