// Policy loader. Part of the routing core: no Pi imports.
// Strict: an unknown key, a missing version, an unknown rule id or a reference to an unknown model or
// step makes the whole policy invalid. The caller then runs pinned with a visible error, never on a
// partial policy.
import { parse } from "yaml";

export interface ModelRef {
	name: string;
	provider: string;
	id: string;
	cacheBlockTokens: number;
	/** The model's own rate budget (Google limits each model separately); absent = the shared rate_limit. */
	requestsPerMinute?: number;
	tokensPerMinute?: number;
}

export interface Step {
	id: string;
	/** Position on the ladder: 0 is the weakest. */
	rank: number;
	model: ModelRef;
	thinking: boolean;
}

export interface PathFloor {
	id: string;
	paths: string[];
	step: Step;
}

export interface Policy {
	version: string;
	pathFloors: PathFloor[];
	models: Record<string, ModelRef>;
	/** Weakest first. */
	ladder: Step[];
	steps: Record<string, Step>;
	pinned: Step;
	requestsPerMinute: number;
	cacheLifetimeMs: number;
	rules: {
		startStep: { id: "start-step"; step: Step };
		followAdvice: { id: "follow-advice" };
		preferEffort: { id: "prefer-effort"; withinSteps: number };
		minDwell: { id: "min-dwell"; calls: number };
		switchCap: { id: "switch-cap"; perTask: number };
		payback: { id: "payback"; withinCalls: number };
		failingTests: { id: "s1-failing-tests"; step: Step; testCommands: string[] };
		sameRegion: { id: "s2-same-region"; step: Step; edits: number; clearAfterCalls: number };
		stalled: { id: "s3-stalled"; step: Step; callsWithoutEdit: number; callsBeforeFirstEdit: number };
		scratchFiles: { id: "scratch-files"; paths: string[] };
		softCeiling: { id: "soft-ceiling"; usd: number };
		hardCeiling: { id: "hard-ceiling"; usd: number; timesSoft: number };
		latencyTarget: { id: "latency-target"; secondsPerCall: number; windowCalls: number };
		fallback: Fallback;
		subtask: { id: "subtask"; startStep: boolean; maxCalls: number };
	};
}

/** The fallback model (ticket 09, ADR 0001): a second provider, never a step on the ladder. */
export interface Fallback {
	id: "fallback";
	provider: string;
	modelId: string;
	/** How long the top model's refusals are retried before falling back. */
	retryMs: number;
	/** The fallback provider's own request budget. */
	requestsPerMinute: number;
	/** And its prompt-token budget (Google's free tier limits input tokens per minute). */
	tokensPerMinute: number;
	/** The highest floor the fallback model meets. */
	countsAs: Step;
}

export class PolicyError extends Error {}

const TOP_KEYS = ["version", "models", "ladder", "pinned", "rate_limit", "cache_lifetime_minutes", "path_floors", "rules"];
const FLOOR_KEYS = ["id", "paths", "step"];
const MODEL_KEYS = ["provider", "id", "cache_block_tokens", "requests_per_minute", "tokens_per_minute"];
const STEP_KEYS = ["id", "model", "thinking"];
/** Each rule id the router knows, and the keys it takes. Path floors add their own ids. */
const RULE_KEYS: Record<string, string[]> = {
	"start-step": ["id", "step"],
	"follow-advice": ["id"],
	"prefer-effort": ["id", "within_steps"],
	"min-dwell": ["id", "calls"],
	"switch-cap": ["id", "per_task"],
	payback: ["id", "within_calls"],
	"s1-failing-tests": ["id", "step", "test_commands"],
	"s2-same-region": ["id", "step", "edits", "clear_after_calls"],
	"s3-stalled": ["id", "step", "calls_without_edit", "calls_before_first_edit"],
	"scratch-files": ["id", "paths"],
	"soft-ceiling": ["id", "usd"],
	"hard-ceiling": ["id", "times_soft"],
	"latency-target": ["id", "seconds_per_call", "window_calls"],
	fallback: ["id", "provider", "model", "retry_minutes", "requests_per_minute", "tokens_per_minute", "counts_as"],
	subtask: ["id", "start_step", "max_calls"],
};

function wholeNumber(v: unknown, where: string, min = 0): number {
	if (typeof v !== "number" || !Number.isInteger(v) || v < min) throw new PolicyError(`${where} must be a whole number, ${min} or more`);
	return v;
}

function positive(v: unknown, where: string): number {
	if (typeof v !== "number" || !(v > 0) || !Number.isFinite(v)) throw new PolicyError(`${where} must be a positive number`);
	return v;
}

function onlyKeys(obj: Record<string, unknown>, allowed: string[], where: string): void {
	for (const k of Object.keys(obj)) {
		if (!allowed.includes(k)) throw new PolicyError(`unknown key "${k}" in ${where}`);
	}
}

function isObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** YAML reads a bare on/off as text in YAML 1.2 ("on") but some writers produce booleans. */
function onOff(v: unknown, where: string): boolean {
	if (v === "on" || v === true) return true;
	if (v === "off" || v === false) return false;
	throw new PolicyError(`${where}: thinking must be on or off`);
}

export function loadPolicy(text: string): Policy {
	let raw: unknown;
	try {
		raw = parse(text);
	} catch (e) {
		throw new PolicyError(`policy is not valid YAML: ${(e as Error).message}`);
	}
	if (!isObject(raw)) throw new PolicyError("policy must be a mapping");
	onlyKeys(raw, TOP_KEYS, "policy");
	if (typeof raw.version !== "string" || raw.version === "") throw new PolicyError("missing version");

	if (!isObject(raw.models) || Object.keys(raw.models).length === 0) throw new PolicyError("missing models");
	const models: Record<string, ModelRef> = {};
	for (const [name, m] of Object.entries(raw.models)) {
		if (!isObject(m)) throw new PolicyError(`model "${name}" must be a mapping`);
		onlyKeys(m, MODEL_KEYS, `model "${name}"`);
		if (typeof m.provider !== "string" || typeof m.id !== "string") {
			throw new PolicyError(`model "${name}" needs provider and id`);
		}
		const block = wholeNumber(m.cache_block_tokens, `model "${name}": cache_block_tokens`, 1);
		const model: ModelRef = { name, provider: m.provider, id: m.id, cacheBlockTokens: block };
		// A model's own budget: both limits or neither (a token limit alone would share the request count).
		if (m.requests_per_minute !== undefined || m.tokens_per_minute !== undefined) {
			model.requestsPerMinute = positive(m.requests_per_minute, `model "${name}": requests_per_minute`);
			model.tokensPerMinute = wholeNumber(m.tokens_per_minute, `model "${name}": tokens_per_minute`, 1);
		}
		models[name] = model;
	}

	if (!Array.isArray(raw.ladder) || raw.ladder.length === 0) throw new PolicyError("missing ladder");
	const ladder: Step[] = [];
	const steps: Record<string, Step> = {};
	raw.ladder.forEach((s: unknown, rank: number) => {
		if (!isObject(s)) throw new PolicyError("each ladder step must be a mapping");
		onlyKeys(s, STEP_KEYS, `ladder step ${JSON.stringify(s.id ?? rank)}`);
		if (typeof s.id !== "string") throw new PolicyError("ladder step without id");
		if (steps[s.id]) throw new PolicyError(`duplicate ladder step "${s.id}"`);
		if (typeof s.model !== "string" || !models[s.model]) throw new PolicyError(`ladder step "${s.id}" names an unknown model`);
		const step = { id: s.id, rank, model: models[s.model], thinking: onOff(s.thinking, `ladder step "${s.id}"`) };
		ladder.push(step);
		steps[s.id] = step;
	});

	if (typeof raw.pinned !== "string" || !steps[raw.pinned]) throw new PolicyError("pinned must name a ladder step");

	if (!isObject(raw.rate_limit)) throw new PolicyError("missing rate_limit");
	onlyKeys(raw.rate_limit, ["requests_per_minute"], "rate_limit");
	const rpm = raw.rate_limit.requests_per_minute;
	if (typeof rpm !== "number" || !(rpm > 0)) throw new PolicyError("rate_limit.requests_per_minute must be a positive number");

	// Path floors: every one needs an id, at least one pattern and a known step.
	if (!Array.isArray(raw.path_floors)) throw new PolicyError("missing path_floors (use [] for none)");
	const pathFloors: PathFloor[] = [];
	for (const f of raw.path_floors) {
		if (!isObject(f)) throw new PolicyError("each path floor must be a mapping");
		onlyKeys(f, FLOOR_KEYS, `path floor ${JSON.stringify(f.id ?? "?")}`);
		if (typeof f.id !== "string" || !f.id.startsWith("floor-")) throw new PolicyError(`path floor ids must start with "floor-"`);
		if (pathFloors.some((x) => x.id === f.id) || RULE_KEYS[f.id]) throw new PolicyError(`duplicate rule id "${f.id}"`);
		if (!Array.isArray(f.paths) || f.paths.length === 0) throw new PolicyError(`path floor "${f.id}" has an empty path list`);
		if (!f.paths.every((x: unknown) => typeof x === "string" && x.trim() !== "")) throw new PolicyError(`path floor "${f.id}": paths must be text`);
		if (typeof f.step !== "string" || !steps[f.step]) throw new PolicyError(`path floor "${f.id}" names an unknown step`);
		pathFloors.push({ id: f.id, paths: f.paths as string[], step: steps[f.step] });
	}

	const lifetime = raw.cache_lifetime_minutes;
	if (typeof lifetime !== "number" || !(lifetime > 0)) throw new PolicyError("cache_lifetime_minutes must be a positive number");

	if (!Array.isArray(raw.rules)) throw new PolicyError("missing rules");
	const seen: Record<string, Record<string, unknown>> = {};
	for (const r of raw.rules) {
		if (!isObject(r)) throw new PolicyError("each rule must be a mapping");
		if (typeof r.id !== "string") throw new PolicyError("rule without id");
		const allowed = RULE_KEYS[r.id];
		if (!allowed) throw new PolicyError(`unknown rule "${r.id}"`);
		onlyKeys(r, allowed, `rule "${r.id}"`);
		if (seen[r.id]) throw new PolicyError(`duplicate rule "${r.id}"`);
		seen[r.id] = r;
	}
	for (const id of Object.keys(RULE_KEYS)) {
		if (!seen[id]) throw new PolicyError(`missing rule "${id}"`);
	}
	const startKey = seen["start-step"].step;
	if (typeof startKey !== "string" || !steps[startKey]) throw new PolicyError(`rule "start-step" names an unknown step`);
	const within = wholeNumber(seen["prefer-effort"].within_steps, `rule "prefer-effort": within_steps`);
	const dwell = wholeNumber(seen["min-dwell"].calls, `rule "min-dwell": calls`);
	const cap = wholeNumber(seen["switch-cap"].per_task, `rule "switch-cap": per_task`);
	const horizon = wholeNumber(seen.payback.within_calls, `rule "payback": within_calls`, 1);
	const signalStep = (id: string): Step => {
		const v = seen[id].step;
		if (typeof v !== "string" || !steps[v]) throw new PolicyError(`rule "${id}" names an unknown step`);
		return steps[v];
	};
	const tests = seen["s1-failing-tests"].test_commands;
	if (!Array.isArray(tests) || tests.length === 0 || !tests.every((x) => typeof x === "string" && x.trim() !== "")) {
		throw new PolicyError(`rule "s1-failing-tests": test_commands must be a non-empty list of commands`);
	}
	const regionEdits = wholeNumber(seen["s2-same-region"].edits, `rule "s2-same-region": edits`, 2);
	const clearAfter = wholeNumber(seen["s2-same-region"].clear_after_calls, `rule "s2-same-region": clear_after_calls`, 1);
	const stalledCalls = wholeNumber(seen["s3-stalled"].calls_without_edit, `rule "s3-stalled": calls_without_edit`, 1);
	const beforeFirst = wholeNumber(seen["s3-stalled"].calls_before_first_edit, `rule "s3-stalled": calls_before_first_edit`, 1);
	const scratch = seen["scratch-files"].paths;
	if (!Array.isArray(scratch) || !scratch.every((x) => typeof x === "string" && x.trim() !== "")) {
		throw new PolicyError(`rule "scratch-files": paths must be a list of patterns (use [] for none)`);
	}
	const softUsd = positive(seen["soft-ceiling"].usd, `rule "soft-ceiling": usd`);
	const timesSoft = positive(seen["hard-ceiling"].times_soft, `rule "hard-ceiling": times_soft`);
	if (timesSoft < 1) throw new PolicyError(`rule "hard-ceiling": times_soft must be 1 or more`);
	const latencyS = positive(seen["latency-target"].seconds_per_call, `rule "latency-target": seconds_per_call`);
	const latencyWindow = wholeNumber(seen["latency-target"].window_calls, `rule "latency-target": window_calls`, 1);
	const fb = seen.fallback;
	if (typeof fb.provider !== "string" || fb.provider === "" || typeof fb.model !== "string" || fb.model === "") {
		throw new PolicyError(`rule "fallback" needs provider and model`);
	}
	if (Object.values(models).some((m) => m.id === fb.model)) throw new PolicyError(`rule "fallback": the fallback model must not be on the ladder`);
	const retryMin = positive(fb.retry_minutes, `rule "fallback": retry_minutes`);
	const fbRpm = positive(fb.requests_per_minute, `rule "fallback": requests_per_minute`);
	const fbTpm = wholeNumber(fb.tokens_per_minute, `rule "fallback": tokens_per_minute`, 1);
	const countsAsKey = fb.counts_as;
	if (typeof countsAsKey !== "string" || !steps[countsAsKey]) throw new PolicyError(`rule "fallback": counts_as names an unknown step`);
	const sub = seen.subtask;
	if (typeof sub.start_step !== "boolean") throw new PolicyError(`rule "subtask": start_step must be true or false`);
	const subMax = wholeNumber(sub.max_calls, `rule "subtask": max_calls`, 1);

	return {
		version: raw.version,
		pathFloors,
		models,
		ladder,
		steps,
		pinned: steps[raw.pinned],
		requestsPerMinute: rpm,
		cacheLifetimeMs: lifetime * 60_000,
		rules: {
			startStep: { id: "start-step", step: steps[startKey] },
			followAdvice: { id: "follow-advice" },
			preferEffort: { id: "prefer-effort", withinSteps: within },
			minDwell: { id: "min-dwell", calls: dwell },
			switchCap: { id: "switch-cap", perTask: cap },
			payback: { id: "payback", withinCalls: horizon },
			failingTests: { id: "s1-failing-tests", step: signalStep("s1-failing-tests"), testCommands: tests as string[] },
			sameRegion: { id: "s2-same-region", step: signalStep("s2-same-region"), edits: regionEdits, clearAfterCalls: clearAfter },
			stalled: { id: "s3-stalled", step: signalStep("s3-stalled"), callsWithoutEdit: stalledCalls, callsBeforeFirstEdit: beforeFirst },
			scratchFiles: { id: "scratch-files", paths: scratch as string[] },
			softCeiling: { id: "soft-ceiling", usd: softUsd },
			hardCeiling: { id: "hard-ceiling", usd: softUsd * timesSoft, timesSoft },
			latencyTarget: { id: "latency-target", secondsPerCall: latencyS, windowCalls: latencyWindow },
			fallback: {
				id: "fallback",
				provider: fb.provider,
				modelId: fb.model,
				retryMs: retryMin * 60_000,
				requestsPerMinute: fbRpm,
				tokensPerMinute: fbTpm,
				countsAs: steps[countsAsKey],
			},
			subtask: { id: "subtask", startStep: sub.start_step, maxCalls: subMax },
		},
	};
}

/** Every rule id the code knows (path floors add theirs from the policy file). */
export const RULE_IDS = Object.keys(RULE_KEYS);
