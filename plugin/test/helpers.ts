// Shared by the core tests: the real policy file, a few model ids and an event runner.
import { readFileSync } from "node:fs";
import { createRouter, type CoreEvent, type RouterOptions, type StepResult } from "../src/core/router.ts";

// Tests run against the real policy file, not a fixture.
export const POLICY = readFileSync(new URL("../policy.yaml", import.meta.url), "utf8");
export const PRICES = JSON.parse(readFileSync(new URL("../prices.json", import.meta.url), "utf8")).models;
export const ULTRA = "nvidia/nemotron-3-ultra-550b-a55b";
export const LIGHTNING = "nvidia/nemotron-3.5-lightning-30b-a3b";
export const PIN = { provider: "nvidia", id: ULTRA };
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

