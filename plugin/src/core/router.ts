// Routing core: the one deep module. No Pi imports.
// Input: policy text + a sequence of session events. Output: commands for Pi + trace records.
// An engine gives advice (a step, a confidence, reasons); the policy settles the decision. Two
// engines share one interface: the rules engine (Best) and the judge engine (judge.ts, an LLM on
// Lightning). Swapping the engine changes nothing in the policy.
// The engineer's controls (ticket 07): `/route` text, `/route off|on`, and a receipt at agent_end.
// The fallback chain (ticket 09): a refused call below the top step goes to the top model if the band
// allows; the top model's refusals are retried for the policy's retry_minutes, then the task goes on
// on the fallback model (ADR 0001). With routing on, every request to a Google model gets a
// placeholder thought signature on unsigned function calls (the `sign_tool_calls` command).
// Rate budgets (0.11.0): each request draws from the budget of the model it goes to: a model's own
// (Google limits each model) or the shared one (NVIDIA limits per key), with routing on or off.
// Sub-tasks (ticket 10): the parent's core checks a `delegate` spec and decides the child's step at
// a cold moment; the child's core (RouterOptions.subtask) starts from that decision with every
// floor inherited; the child's usage comes back with `subtask_end`.
import { loadPolicy, PolicyError, type ModelRef, type Policy, type Step } from "./policy.ts";
import { pathMatches, repoRelative, textMentions } from "./floors.ts";
import { overlaps, parsePatch, shiftRange, testResult, type LineRange } from "./signals.ts";
import { backoffMs, memoryBudget, type RateBudget } from "./rate-budget.ts";
import { buildReceipt, decisionText, receiptText, stepName, type CallLog, type EngineCallLog, type SubtaskLog } from "./receipt.ts";
import {
	coldReason,
	estimateStay,
	estimateSwitch,
	expectedCached,
	paysBack,
	type ModelCacheState,
	type PriceTable,
	type StayEstimate,
	type SwitchEstimate,
} from "./estimator.ts";

export const PLUGIN_VERSION = "0.12.0";

export interface Usage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	reasoning?: number;
}

export interface ToolOutcome {
	tool: string;
	isError: boolean;
	/** The file the tool read, edited or wrote, as the model gave it. */
	path?: string;
	/** A shell command's text. */
	command?: string;
	/** The end of a shell command's output (a test run's summary is there). */
	output?: string;
	/** The edit tool's unified patch: which lines it changed (S2). */
	patch?: string;
}

/** Tools that change files, and tools that run commands. */
const EDIT_TOOLS = new Set(["edit", "write"]);
const COMMAND_TOOLS = new Set(["bash"]);

export type CoreEvent =
	/** Pi loaded the plugin. */
	| { type: "session_start"; now: number }
	/** The task arrives (Pi's before_agent_start): the first decision is made here, before call 1. */
	| { type: "task_start"; now: number; taskText: string; /** Repository root (Pi's cwd). */ root?: string }
	/**
	 * Pi is about to send an LLM request (fires for every request, retries included). `sent` is what
	 * the request actually carries, read from the payload, so the record can show it.
	 */
	| {
			type: "before_request";
			now: number;
			sent?: { model: string | null; thinking: boolean | null };
			/** The model Pi is sending to (its current model): Gemini's payload names no model. */
			target?: string | null;
			/** The request payload's size in characters (JSON): a floor for the prompt-token estimate. */
			promptChars?: number;
	  }
	/** One LLM call finished (Pi does one request per turn) and its tools ran. */
	| {
			type: "turn_end";
			now: number;
			/** Model that actually served the call, as Pi reported it. */
			served: { provider: string; id: string } | null;
			/** When the model's response ended (before the tools ran): the cache clock starts here. */
			respondedAt?: number;
			/** Pi's error text when stopReason is "error" (a failed attempt Pi may retry). */
			errorMessage?: string;
			usage: Usage | null;
			stopReason: string | null;
			tools: ToolOutcome[];
	  }
	/** Pi compacted the session (its own threshold compaction; the plugin never triggers one). */
	| { type: "compaction"; now: number; reason: string | null; tokensBefore: number | null }
	/**
	 * The provider answered a request (Pi's after_provider_response). A 429 starts a shared back-off;
	 * a 429 or a server error (5xx) is a refusal and starts the fallback clock.
	 */
	| { type: "provider_response"; now: number; status: number; retryAfterMs?: number | null }
	/** The engineer typed `/route [off|on|status]`. */
	| { type: "route"; now: number; args: string }
	/** The agent called `delegate` with this spec (the tool's arguments, unchecked). */
	| { type: "subtask_start"; now: number; spec: Record<string, unknown> }
	/** The child process ended; its calls as its JSON event stream reported them. */
	| {
			type: "subtask_end";
			now: number;
			id: string;
			status: "completed" | "failed" | "aborted";
			/** Each answered call: the model that served it and its usage. */
			calls: { model: string; usage: Usage | null }[];
			/** Failed attempts (Pi retried them): usage only, if any. */
			failedAttempts?: { model: string; usage: Usage | null }[];
			/** The child's engine calls (the judge's), from the child's trace. */
			engineCalls?: { model: string; usage: Usage | null }[];
			error?: string;
			/** Length of the child's final text, which goes back to the parent as the tool result. */
			outputChars: number;
			/** The child's own trace file. */
			trace?: string;
	  }
	| { type: "agent_end"; now: number };

export type Command =
	| { type: "set_model"; provider: string; id: string }
	| { type: "set_thinking"; on: boolean }
	/** Hold the request this long, so the session stays under the policy's requests per minute. */
	| { type: "wait"; ms: number }
	/**
	 * With routing on, for a request about to go to a Google model: add the placeholder thought
	 * signature to every function call that has none (Pi strips other models' signatures, so calls
	 * made on Lightning arrive unsigned, and Gemini rejects unsigned calls with HTTP 400). Gemini's
	 * own signatures are kept. The only request rewrite outside sub-tasks.
	 */
	| { type: "sign_tool_calls"; signature: string };

/** Observed to make Gemini accept unsigned function calls (2026-12-08, finding 7); not documented. */
export const PLACEHOLDER_SIGNATURE = "skip_thought_signature_validator";

/** Used when the policy cannot be read, and for models without their own budget then: NVIDIA's limit. */
export const FALLBACK_RPM = 30;

export type TraceRecord = Record<string, unknown> & { type: string };

/** A rate budget and its limits. key: "shared", "fallback", or a model's policy name. */
interface Limits {
	key: string;
	provider: string | null;
	rpm: number;
	tpm: number | null;
}

export interface StepResult {
	commands: Command[];
	records: TraceRecord[];
	/** For the engineer's console: the `/route` answer, or the receipt at agent_end. Or why a spec was rejected. */
	text?: string;
	/** The answer to `subtask_start`: run the child with this, or tell the agent what is missing. */
	subtask?: { ok: true; id: string; seed: SubtaskSeed; model: { provider: string; id: string }; thinking: boolean; prompt: string } | { ok: false; missing: string[] };
}

/** What the parent's core hands to the child's core (RouterOptions.subtask). */
export interface SubtaskSeed {
	id: string;
	/** The step decided for the child's first call (a ladder step id; "pinned" if the policy failed). */
	step: string;
	rule: string;
	advice: Advice;
	/** Every floor the child inherits (the parent's, and any the spec names): held for the whole sub-task. */
	floors: ActiveFloor[];
	/** The task's cost so far (the parent's): counts against the ceilings, not in the child's receipt. */
	costUsd: number;
}

/** The fields every spec must have (story 33), as the delegate tool names them. */
export const SPEC_FIELDS = ["goal", "relevant_files", "facts", "constraints", "done_when"] as const;

/** What every engine sees. */
export interface SessionFeatures {
	call: number;
	successfulEdits: number;
	/** Calls since the last successful edit (0 before any edit). */
	callsSinceEdit: number;
	/** A command run in the last call exited with an error. Noisy (grep exits 1): advice only. */
	lastCallFailedCommand: boolean;
	/** The last test run's result, if any (S1's evidence). */
	lastTestRun: "pass" | "fail" | null;
	testsPassedYet: boolean;
	/** Signal floors in force (s1-failing-tests, s2-same-region, s3-stalled). */
	signalFloors: string[];
	currentStep: string;
	/** The task's cost so far: list-price estimate, USD, the engine's own calls included. */
	costUsd: number;
	/** Median seconds per call over the latency window; null until the window is full. */
	latencyMedianS: number | null;
	/** Deciding for a sub-task (its start, or inside the child): a spec gives the plan. */
	subtask: boolean;
}

/**
 * Where a decision is made. "step_up_signal": a signal floor was raised by the call just made.
 * "subtask_start": the step a sub-task starts on (a cold moment), decided in the parent.
 */
export type DecisionPoint = "task_start" | "after_call" | "after_compaction" | "step_up_signal" | "subtask_start";

export interface EngineInput {
	point: DecisionPoint;
	features: SessionFeatures;
	/** Only the judge reads it. The rules engine never does, so text in a task can't move it. */
	taskText: string;
	/** The ladder steps the policy allows, strongest first. */
	steps: string[];
}

export interface Advice {
	step: string;
	confidence: number;
	reasons: string[];
}

/** An engine's own LLM call, if it made one (the judge does). */
export interface EngineCall {
	model: string;
	usage: Usage | null;
	ms: number;
	error?: string;
}

export interface Engine {
	name: string;
	/** Decision points where this engine is asked; elsewhere its last advice stands. */
	consultedAt: DecisionPoint[];
	/** It calls an LLM when asked (the judge): each consult takes a slot from the rate budget first. */
	callsLLM?: boolean;
	advise(input: EngineInput): Promise<{ advice: Advice; call?: EngineCall }>;
}

/** Calls without a successful edit, after the first one, that count as "no progress". */
export const NO_PROGRESS_CALLS = 3;

/**
 * The rules engine names no step: it picks by position on the policy's ladder (`steps`, strongest
 * first). The top step for a signal floor; the second-weakest (on the 0.12.0 ladder Lightning·on) to
 * read and plan, or when progress is weak; the weakest (Lightning·off) while edits succeed.
 */
export const rulesEngine: Engine = {
	name: "rules",
	consultedAt: ["task_start", "after_call", "after_compaction", "step_up_signal", "subtask_start"],
	async advise({ features: f, steps }) {
		const top = steps[0];
		const cheapest = steps[steps.length - 1];
		const cheapOn = steps.length > 1 ? steps[steps.length - 2] : top;
		if (f.signalFloors.length) {
			return { advice: { step: top, confidence: 0.8, reasons: [`signal floor: ${f.signalFloors.join(", ")}`] } };
		}
		if (f.successfulEdits === 0 && f.subtask) {
			return {
				advice: { step: cheapOn, confidence: 0.6, reasons: ["a sub-task: its spec gives the plan; thinking on for the fresh context"] },
			};
		}
		if (f.successfulEdits === 0) {
			return { advice: { step: cheapOn, confidence: 0.7, reasons: ["no successful edit yet: reading and planning, thinking on"] } };
		}
		const weak: string[] = [];
		if (f.lastCallFailedCommand) weak.push("a command failed in the last call");
		if (f.callsSinceEdit >= NO_PROGRESS_CALLS) weak.push(`${f.callsSinceEdit} calls without a successful edit`);
		if (weak.length) return { advice: { step: cheapOn, confidence: 0.5, reasons: weak } };
		return { advice: { step: cheapest, confidence: 0.6, reasons: ["edits are succeeding: the plan exists"] } };
	},
};

interface Pending {
	id: string;
	call: number;
	ts: string;
	point: DecisionPoint;
	inputs: SessionFeatures;
	advice: Advice;
	consulted: boolean;
	engineCall: EngineCall | null;
	rule: string;
	step: Step;
	switched: boolean;
	effortChanged: boolean;
	sent: { model: string | null; thinking: boolean | null } | null;
	estimates: Estimates;
	refused: { step: string; rule: string } | null;
	/** Steps a ceiling or the latency target held the decision back from (floors still win). */
	blocked: { rule: string; step: string }[];
	floors: ActiveFloor[];
	/** The fallback chain changed this decision's step after a refusal (ticket 09). */
	fallback: { from: string; rule: string; reason: string } | null;
}

/** A ceiling or latency breach, kept for the receipt (ticket 07). */
export interface Breach {
	rule: "soft-ceiling" | "hard-ceiling" | "latency-target";
	afterCall: number;
	/** Cost so far (ceilings) or the median seconds per call (latency) when it was breached. */
	value: number;
	limit: number;
	/** Latency only: the call after which the median came back under the target. */
	clearedAfterCall?: number;
}

export interface ActiveFloor {
	id: string;
	/** Path floors hold for the session; signal floors lift when their evidence clears. */
	kind: "path" | "signal";
	/** Inherited from the parent session (a sub-task): held for the whole sub-task, whatever its kind. */
	inherited?: boolean;
	step: string;
	/** The call after which it started (0 = from the task text). */
	sinceCall: number;
	trigger: string;
}

export interface Estimates {
	basis: "list-price estimate, USD";
	stay: StayEstimate | null;
	switch: SwitchEstimate | null;
	payback: { withinCalls: number; stayTotal: number; switchTotal: number; pays: boolean } | null;
}

export interface RouterOptions {
	policyText: string;
	/** Used only when the policy cannot be loaded: Pi stays on this model (configuration A). */
	fallbackPinned: { provider: string; id: string };
	engine?: Engine;
	/**
	 * false = routing starts off (configurations A and B, and the ROUTER_ROUTING=off switch): no
	 * switching, no decision records, Pi stays on the model it was started with; the rate limit,
	 * cost bookkeeping and the receipt still apply. `/route on` can still turn it on.
	 */
	routing?: boolean;
	/** Injected for tests. The judge's own calls are held by the same rate limit as Pi's. */
	sleep?: (ms: number) => Promise<void>;
	/** List prices per model id (prices.json). A model without a price is never priced, so payback can't refuse it. */
	prices?: PriceTable;
	/** The request budget shared by every process using the same API key (ticket 08), for models without their own. Default: this process only. */
	budget?: RateBudget;
	/** The fallback model's own budget (ticket 09). Default: this process only. */
	fallbackBudget?: RateBudget;
	/** A model's own budget, by its policy name (models with requests_per_minute). Default: this process only. */
	budgetFor?: (name: string) => RateBudget;
	/**
	 * For the container check only (ROUTER_FORCE_FALLBACK_AFTER): after this call, act as if the current model
	 * had refused for the whole retry time, and fall back.
	 */
	forceFallbackAfterCall?: number;
	/** This router runs in a sub-task's child process: it starts from the parent's decision (ticket 10). */
	subtask?: SubtaskSeed;
}

export interface Router {
	handle(e: CoreEvent): Promise<StepResult>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createRouter(opts: RouterOptions): Router {
	const engine = opts.engine ?? rulesEngine;
	const routing = opts.routing ?? true;
	let on = routing; // the runtime switch: /route off and /route on
	let started = false; // a task has arrived
	// Started off by configuration (A, B) and never turned on: the trace stays as it was before
	// ticket 07 (the loaded record, rate waits, the receipt), nothing about floors or breaches.
	const traced = () => routing || decisions > 0;
	const sleep = opts.sleep ?? realSleep;
	let policy: Policy | null = null;
	let policyError: string | null = null;
	try {
		policy = loadPolicy(opts.policyText);
	} catch (e) {
		if (!(e instanceof PolicyError)) throw e;
		policyError = e.message;
	}

	let call = 0; // number of LLM calls completed
	let successfulEdits = 0;
	let callsSinceEdit = 0;
	let lastCallFailedCommand = false;
	let taskText = "";
	let current: Step | null = null;
	let pending: Pending | null = null;
	let lastAdvice: Advice | null = null;
	let decisions = 0;
	const decided: string[] = [];
	const iso = (now: number) => new Date(now).toISOString();
	// Rate budgets by key: "shared" (every model without its own), "fallback", or a model's policy name.
	const budgets = new Map<string, RateBudget>([
		["shared", opts.budget ?? memoryBudget()],
		["fallback", opts.fallbackBudget ?? memoryBudget()],
	]);
	const budgetOf = (key: string): RateBudget => {
		let b = budgets.get(key);
		if (!b) budgets.set(key, (b = opts.budgetFor?.(key) ?? memoryBudget()));
		return b;
	};
	const rateLimited: Record<string, number> = {}; // 429s in a row, by budget key
	// Fallback chain (ticket 09).
	let refusedSince: number | null = null; // the first refusal since the last answered call
	let refusals = 0; // refused or failed attempts since then
	let lastRequest: Limits | null = null; // the budget the last request drew from
	let waitRecorded = false; // a "wait" fallback record was written for this run of refusals
	let fallbackStep: Step | null = null; // set while the task runs on the fallback model
	const prices = opts.prices ?? {};
	const cache: Record<string, ModelCacheState> = {}; // by policy model name
	const callsByModel: Record<string, number> = {};
	const outputs: number[] = []; // output tokens of every call so far
	let lastPrefix = 0; // prompt + output tokens of the last call: the next call's prefix, roughly
	let callsOnModel = 0; // calls on the current model since it was chosen
	let modelSwitches = 0;
	let root: string | null = null;
	type FloorEntry = ActiveFloor & { rank: number; stepRef: Step };
	const floors = new Map<string, FloorEntry>(); // path floors: sticky; signal floors: until lifted
	// Ceilings and latency (ticket 06).
	let costUsd = 0;
	const unpriced = new Set<string>(); // model ids with no list price: their calls count as $0
	const callSeconds: number[] = []; // request sent to response ended, every call so far
	let callStart: number | null = null; // the current call's first request, after any rate-limit wait
	const breaches: Breach[] = [];
	// For /route and the receipt (ticket 07).
	const callLog: CallLog[] = [];
	const engineLog: EngineCallLog[] = [];
	const decisionRecords: TraceRecord[] = [];
	let compactedSinceCall = false;
	// Sub-tasks (ticket 10). In the parent: the ones started and ended. In a child: the seed.
	const seed = opts.subtask ?? null;
	const costBase = seed?.costUsd ?? 0; // the parent's cost so far: counts against the ceilings only
	let subtaskCount = 0;
	const subtasksStarted = new Map<string, { spec: Record<string, unknown>; decision: Record<string, unknown>; startedAt: number }>();
	const subtaskLog: SubtaskLog[] = [];

	function addCost(model: string, u: Usage | null): void {
		if (!u) return;
		const pr = prices[model];
		if (!pr) {
			unpriced.add(model);
			return;
		}
		costUsd += (u.input * pr.input + u.cacheRead * pr.cacheRead + u.cacheWrite * pr.input * pr.writePremium + u.output * pr.output) / 1e6;
	}

	function ceiling(p: Policy): "soft" | "hard" | null {
		const task = costUsd + costBase;
		if (task >= p.rules.hardCeiling.usd) return "hard";
		if (task >= p.rules.softCeiling.usd) return "soft";
		return null;
	}

	function latencyMedian(p: Policy): number | null {
		const w = p.rules.latencyTarget.windowCalls;
		if (callSeconds.length < w) return null;
		const last = callSeconds.slice(-w).sort((a, b) => a - b);
		return w % 2 ? last[(w - 1) / 2] : (last[w / 2 - 1] + last[w / 2]) / 2;
	}

	const latencyBreached = (p: Policy): boolean => {
		const m = latencyMedian(p);
		return m !== null && m > p.rules.latencyTarget.secondsPerCall;
	};

	/** After a call: record a ceiling breach the first time, a latency breach each time it starts and clears. */
	function checkBreaches(p: Policy, now: number): TraceRecord[] {
		const out: TraceRecord[] = [];
		const r = p.rules;
		const open = (rule: Breach["rule"], value: number, limit: number) => {
			const b: Breach = { rule, afterCall: call, value, limit };
			breaches.push(b);
			out.push({ type: "breach", ts: iso(now), ...b });
		};
		const c = ceiling(p);
		if (c && !breaches.some((b) => b.rule === "soft-ceiling")) open("soft-ceiling", costUsd + costBase, r.softCeiling.usd);
		if (c === "hard" && !breaches.some((b) => b.rule === "hard-ceiling")) open("hard-ceiling", costUsd + costBase, r.hardCeiling.usd);
		const m = latencyMedian(p);
		const lat = breaches.filter((b) => b.rule === "latency-target").at(-1);
		const openLat = lat && lat.clearedAfterCall === undefined ? lat : null;
		if (latencyBreached(p) && !openLat) open("latency-target", m!, r.latencyTarget.secondsPerCall);
		else if (!latencyBreached(p) && openLat) {
			openLat.clearedAfterCall = call;
			out.push({ type: "breach_cleared", ts: iso(now), rule: openLat.rule, afterCall: call, value: m });
		}
		return out;
	}

	function raiseFloor(id: string, kind: ActiveFloor["kind"], step: Step, trigger: string, now: number, inherited = false): TraceRecord[] {
		if (floors.has(id)) return [];
		floors.set(id, { id, kind, step: step.id, sinceCall: call, trigger, rank: step.rank, stepRef: step, ...(inherited ? { inherited } : {}) });
		return [{ type: "floor", ts: iso(now), id, kind, step: step.id, afterCall: call, trigger, ...(inherited ? { inherited } : {}) }];
	}

	/** Only signal floors lift; path floors hold for the session, inherited floors for the sub-task. */
	function liftFloor(id: string, reason: string, now: number): TraceRecord[] {
		const f = floors.get(id);
		if (!f || f.kind !== "signal" || f.inherited) return [];
		floors.delete(id);
		return [{ type: "floor_lifted", ts: iso(now), id, afterCall: call, sinceCall: f.sinceCall, reason }];
	}

	// S1 evidence: the last test run, and how many edits had succeeded when it ran.
	let lastTest: { result: "pass" | "fail"; editsAt: number } | null = null;
	let testsPassedYet = false;
	// S2 evidence: every successful edit's changed lines (repo-relative path), numbered per edit call,
	// and the regions that raised the floor, with the calls in a row since they were last edited.
	let editCalls = 0;
	let regionEdits: { path: string; range: LineRange; edit: number }[] = [];
	let hotRegions: { path: string; range: LineRange; quiet: number; sinceCall: number }[] = [];
	const union = (a: LineRange, b: LineRange): LineRange => ({ start: Math.min(a.start, b.start), end: Math.max(a.end, b.end) });

	/** The highest active floor, if any: no decision may go below its step. */
	function topFloor(): FloorEntry | null {
		let top = null;
		for (const f of floors.values()) if (!top || f.rank > top.rank) top = f;
		return top;
	}
	// The step and dwell before the pending decision, so a compaction can decide it again.
	let pendingFrom: Step | null = null;
	let callsOnModelBefore = 0;
	const DEFAULT_OUTPUT = 500; // before any call has reported output

	function expectedOutput(model: string): number {
		const m = cache[model]?.meanOutput;
		if (m !== null && m !== undefined) return Math.round(m);
		return outputs.length ? Math.round(outputs.reduce((a, b) => a + b, 0) / outputs.length) : DEFAULT_OUTPUT;
	}

	/** Stay on the current model vs switch to `to` (or the other model), for the record and payback. */
	function estimate(p: Policy, now: number, to: Step | null): Estimates {
		const none: Estimates = { basis: "list-price estimate, USD", stay: null, switch: null, payback: null };
		// On the fallback model nothing is switched until the task ends: no estimate to make.
		if (!current || current === fallbackStep) return none;
		const cur = current.model;
		const target = to && to.model.name !== cur.name ? to.model : Object.values(p.models).find((m) => m.name !== cur.name);
		const curPrice = prices[cur.id];
		const cold = coldReason(cache[cur.name], now, p.cacheLifetimeMs);
		const stay = curPrice
			? estimateStay(cur.id, curPrice, lastPrefix, expectedCached(cache[cur.name], cur.cacheBlockTokens, now, p.cacheLifetimeMs), expectedOutput(cur.name), cold)
			: null;
		const tPrice = target ? prices[target.id] : undefined;
		const sw = target && tPrice ? estimateSwitch(target.id, tPrice, lastPrefix, expectedOutput(target.name)) : null;
		let payback: Estimates["payback"] = null;
		if (stay && sw && target && tPrice) {
			const h = p.rules.payback.withinCalls;
			const pb = paysBack(stay, sw, tPrice, target.cacheBlockTokens, h);
			payback = { withinCalls: h, ...pb };
		}
		return { basis: "list-price estimate, USD", stay, switch: sw, payback };
	}

	/**
	 * No-switch rules, for a proposed model change. Returns the rule that refuses it, or null.
	 * Thinking-only changes are never refused here: they keep the cache.
	 */
	function refuses(p: Policy, est: Estimates): string | null {
		const r = p.rules;
		if (modelSwitches >= r.switchCap.perTask) return r.switchCap.id;
		if (callsOnModel < r.minDwell.calls) return r.minDwell.id;
		const coldNow = est.stay?.cold != null;
		if (!coldNow && est.payback && !est.payback.pays) return r.payback.id;
		return null;
	}

	/** An edit or write to one of the policy's scratch files (a repro script): not a successful edit. */
	function isScratch(p: Policy, t: ToolOutcome): boolean {
		return !!t.path && p.rules.scratchFiles.paths.some((g) => pathMatches(t.path!, g, root));
	}

	/**
	 * Read one call's tools for signal-floor evidence; raise and lift S1 and S2. Counts successful
	 * edits too. Returns true if a signal floor was raised (the judge is consulted then).
	 */
	function signals(p: Policy, tools: ToolOutcome[], now: number, out: TraceRecord[]): boolean {
		const s1 = p.rules.failingTests;
		const s2 = p.rules.sameRegion;
		let raised = false;
		const touched: { path: string; range: LineRange }[] = []; // lines edited in this call
		for (const t of tools) {
			if (EDIT_TOOLS.has(t.tool) && !t.isError && isScratch(p, t)) {
				out.push({ type: "scratch_edit", ts: iso(now), afterCall: call, tool: t.tool, path: repoRelative(t.path!, root), rule: p.rules.scratchFiles.id });
			} else if (EDIT_TOOLS.has(t.tool) && !t.isError) {
				successfulEdits += 1;
				// S2 needs line ranges: only the edit tool reports them. A whole-file write has none.
				if (t.tool === "edit" && t.path && t.patch) {
					const hunks = parsePatch(t.patch);
					const path = repoRelative(t.path, root);
					for (const r of regionEdits) if (r.path === path) r.range = shiftRange(r.range, hunks);
					for (const h of hotRegions) if (h.path === path) h.range = shiftRange(h.range, hunks);
					editCalls += 1;
					for (const { changed } of hunks) {
						touched.push({ path, range: changed });
						regionEdits.push({ path, range: changed, edit: editCalls });
						// The region: this edit's lines, grown by every earlier edit that overlaps it, in
						// chains (40-42, then 42-43, then 41 are one region 40-43).
						let span = changed;
						let inRegion: typeof regionEdits = [];
						for (let grew = true; grew; ) {
							inRegion = regionEdits.filter((r) => r.path === path && overlaps(r.range, span));
							const next = inRegion.reduce((a, r) => union(a, r.range), span);
							grew = next.start !== span.start || next.end !== span.end;
							span = next;
						}
						const times = new Set(inRegion.map((r) => r.edit)).size;
						if (times < s2.edits) continue;
						const hot = hotRegions.find((h) => h.path === path && overlaps(h.range, span));
						if (hot) {
							hot.range = union(hot.range, span);
							hot.quiet = 0;
						} else {
							hotRegions.push({ path, range: span, quiet: 0, sinceCall: call });
						}
						const trigger = `${times} edits to ${path} lines ${span.start}-${span.end}`;
						const r = raiseFloor(s2.id, "signal", s2.step, trigger, now);
						if (r.length) raised = true;
						out.push(...r);
					}
				}
			}
			const result = testResult(t, s1.testCommands);
			if (result === "fail") {
				if (lastTest?.result === "fail" && successfulEdits > lastTest.editsAt) {
					const cmd = (t.command ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
					const r = raiseFloor(s1.id, "signal", s1.step, `a test run failed again after an edit: ${cmd}`, now);
					if (r.length) raised = true;
					out.push(...r);
				}
				lastTest = { result, editsAt: successfulEdits };
			} else if (result === "pass") {
				testsPassedYet = true;
				lastTest = { result, editsAt: successfulEdits };
				out.push(...liftFloor(s1.id, "a test run passed", now));
			}
		}
		// S2 clears region by region: clear_after_calls calls in a row with no edit to its lines. A
		// region raised in this call starts counting with the next one.
		for (const h of hotRegions) {
			if (h.sinceCall === call) continue;
			const hit = touched.filter((x) => x.path === h.path && overlaps(x.range, h.range));
			if (hit.length) {
				h.quiet = 0;
				for (const x of hit) h.range = union(h.range, x.range);
			} else {
				h.quiet += 1;
			}
		}
		const cleared = hotRegions.filter((h) => h.quiet >= s2.clearAfterCalls);
		if (cleared.length) {
			hotRegions = hotRegions.filter((h) => h.quiet < s2.clearAfterCalls);
			// Forget those edits, or the next single edit there would raise the floor again.
			regionEdits = regionEdits.filter((r) => !cleared.some((h) => h.path === r.path && overlaps(h.range, r.range)));
			if (!hotRegions.length) {
				const what = cleared.map((h) => `${h.path} lines ${h.range.start}-${h.range.end}`).join(", ");
				out.push(...liftFloor(s2.id, `${s2.clearAfterCalls} calls with no edit to ${what}`, now));
			}
		}
		return raised;
	}

	/** Do two model ids name the same model? Pi may add a provider prefix ("google/gemini-..."). */
	const sameModel = (a: string, b: string) => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);

	/**
	 * The budget a request to `model` draws from: the fallback's, the model's own (policy
	 * requests_per_minute), or the shared one (NVIDIA's per-key limit) for any other model.
	 */
	function limitsFor(model: string | null): Limits {
		const shared: Limits = { key: "shared", provider: null, rpm: policy?.requestsPerMinute ?? FALLBACK_RPM, tpm: null };
		if (!policy || !model) return shared;
		const fb = policy.rules.fallback;
		if (sameModel(model, fb.modelId)) return { key: "fallback", provider: fb.provider, rpm: fb.requestsPerMinute, tpm: fb.tokensPerMinute };
		const m = Object.values(policy.models).find((x) => sameModel(model, x.id));
		if (!m) return shared;
		if (m.requestsPerMinute === undefined) return { ...shared, provider: m.provider };
		return { key: m.name, provider: m.provider, rpm: m.requestsPerMinute, tpm: m.tokensPerMinute ?? null };
	}

	// A sliding one-minute window across every process on the budget, plus any 429 back-off. If the
	// window is full, wait until its oldest request leaves it.
	async function throttle(now: number, lim: Limits, promptChars = 0): Promise<StepResult> {
		// A token budget: this request's prompt is at least the last call's prompt and answer (both
		// are in the history now) and at least a token per 4 characters of the payload.
		const tokens = lim.tpm !== null ? { tokens: Math.max(lastPrefix, Math.ceil(promptChars / 4)), perMinute: lim.tpm } : undefined;
		const slot = await budgetOf(lim.key).reserve(now, lim.rpm, tokens);
		if (slot.waitMs <= 0) return { commands: [], records: [] };
		return {
			commands: [{ type: "wait", ms: slot.waitMs }],
			records: [
				{
					type: "rate_wait",
					ts: iso(now),
					ms: slot.waitMs,
					rpm: lim.rpm,
					inLastMinute: slot.inWindow,
					...(lim.key !== "shared" ? { budget: lim.key } : {}),
					...(tokens
						? {
								provider: lim.provider,
								tokens: tokens.tokens,
								tpm: tokens.perMinute,
								tokensInLastMinute: slot.tokensInWindow ?? null,
							}
						: {}),
					...(slot.blockedUntil !== null ? { backoffUntil: iso(slot.blockedUntil) } : {}),
				},
			],
		};
	}

	/**
	 * Policy evaluator. The engine advises a step; the policy decides:
	 * - start-step: until a file edit succeeds, its step, whatever the advice;
	 * - follow-advice: after that, the advised step (an unknown step counts as the pinned one);
	 * - prefer-effort: if the advice means changing model but a step on the current model is within
	 *   `within_steps` of it, that step instead: only the thinking changes, and the cache stays warm.
	 * Then the no-switch rules (min-dwell, switch-cap, payback) may refuse a model change.
	 * Then (in decide) the ceilings and the latency target may hold the step back, floors (path and
 * signal) raise it and bypass the no-switch rules, and the no-switch rules may refuse what is left.
	 */
	function settle(p: Policy, advice: Advice, edits = successfulEdits, from: Step | null = current, inSubtask = !!seed): { step: Step; rule: string } {
		const r = p.rules;
		if (edits === 0 && (!inSubtask || r.subtask.startStep)) return { step: r.startStep.step, rule: r.startStep.id };
		const advised = p.steps[advice.step] ?? p.pinned;
		if (from && advised.model.name !== from.model.name) {
			const near = p.ladder
				.filter((s) => s.model.name === from.model.name && Math.abs(s.rank - advised.rank) <= r.preferEffort.withinSteps)
				.sort((a, b) => Math.abs(a.rank - advised.rank) - Math.abs(b.rank - advised.rank) || b.rank - a.rank);
			if (near.length) return { step: near[0], rule: r.preferEffort.id };
		}
		return { step: advised, rule: r.followAdvice.id };
	}

	// Decide the step for call `call + 1`.
	async function decide(now: number, point: DecisionPoint): Promise<StepResult> {
		const p = policy as Policy;
		const records: TraceRecord[] = [];
		const inputs: SessionFeatures = {
			call: call + 1,
			successfulEdits,
			callsSinceEdit,
			lastCallFailedCommand,
			lastTestRun: lastTest?.result ?? null,
			testsPassedYet,
			signalFloors: [...floors.values()].filter((f) => f.kind === "signal").map((f) => f.id),
			currentStep: current?.id ?? "none",
			costUsd: costUsd + costBase,
			latencyMedianS: latencyMedian(p),
			subtask: !!seed,
		};
		const steps = [...p.ladder].reverse().map((s) => s.id);
		if (fallbackStep) {
			// On the fallback model for the rest of the task: no engine call, no switch, and its
			// thinking level is never changed. Every floor is met up to the fallback's counts_as.
			pendingFrom = current;
			callsOnModelBefore = callsOnModel;
			decisions += 1;
			pending = {
				id: `d${decisions}`,
				call: call + 1,
				ts: iso(now),
				point,
				inputs,
				advice: lastAdvice ?? { step: fallbackStep.id, confidence: 1, reasons: [] },
				consulted: false,
				engineCall: null,
				rule: p.rules.fallback.id,
				step: fallbackStep,
				switched: false,
				effortChanged: false,
				sent: null,
				estimates: estimate(p, now, null),
				refused: null,
				blocked: [],
				floors: floorList(),
				fallback: null,
			};
			current = fallbackStep;
			return { commands: [], records: [] };
		}
		let advice: Advice;
		let engineCall: EngineCall | null = null;
		const consulted = engine.consultedAt.includes(point) || lastAdvice === null;
		if (consulted) {
			// An engine that calls an LLM waits its turn under the same rate budget. The rules engine
			// makes no request, so it takes no slot.
			if (engine.callsLLM) {
				const t = await throttle(now, limitsFor(null)); // the judge runs on Lightning: the shared budget
				records.push(...t.records);
				for (const c of t.commands) if (c.type === "wait") await sleep(c.ms);
			}
			const out = await engine.advise({ point, features: inputs, taskText, steps });
			advice = out.advice;
			engineCall = out.call ?? null;
			if (engineCall) {
				records.push({ type: "engine_call", ts: iso(now), engine: engine.name, point, ...engineCall });
				addCost(engineCall.model, engineCall.usage);
				engineLog.push({ model: engineCall.model, usage: engineCall.usage });
			}
			lastAdvice = advice;
		} else {
			advice = lastAdvice as Advice;
		}
		pendingFrom = current;
		callsOnModelBefore = callsOnModel;
		let { step, rule } = settle(p, advice);
		// Ceilings and latency next: they may hold the step back, but a floor (below) still wins.
		const blocked: Pending["blocked"] = [];
		const c = ceiling(p);
		const softHolds = !!current && c === "soft";
		const latencyHolds = !!current && !current.thinking && latencyBreached(p);
		if (current && c === "hard") {
			// The cheapest step; the floor clamp below lifts it to the floor's step if one is active.
			if (step.id !== p.ladder[0].id) blocked.push({ rule: p.rules.hardCeiling.id, step: step.id });
			step = p.ladder[0];
			rule = p.rules.hardCeiling.id;
		} else if (current && softHolds && step.rank > current.rank) {
			blocked.push({ rule: p.rules.softCeiling.id, step: step.id });
			step = current;
			rule = p.rules.softCeiling.id;
		}
		if (current && latencyHolds && step.thinking) {
			// Keep thinking off: the same model, thinking off. Latency never picks the model.
			const off = p.ladder.find((s) => s.model.name === step.model.name && !s.thinking);
			if (off) {
				blocked.push({ rule: p.rules.latencyTarget.id, step: step.id });
				step = off;
				rule = p.rules.latencyTarget.id;
			}
		}
		// Floors first: they win over the advice and over every no-switch rule. A floor binds when
		// the step would otherwise be at or below it (advice that already equals it included), so
		// the climb to a floor is never refused.
		const floor = topFloor();
		const raisedByFloor = !!floor && step.rank <= floor.rank;
		if (floor && raisedByFloor) {
			step = floor.stepRef;
			rule = floor.id;
		}
		const estimates = estimate(p, now, step);
		let refused: Pending["refused"] = null;
		// The hard ceiling's move down is not refused: it only ever moves to the cheapest step and holds.
		const hardHold = c === "hard" && rule === p.rules.hardCeiling.id;
		if (current && !raisedByFloor && !hardHold && step.model.name !== current.model.name) {
			const by = refuses(p, estimates);
			if (by) {
				// Stay on this model, on its step nearest the one refused.
				refused = { step: step.id, rule: by };
				const target = step;
				const minRank = floor?.rank ?? 0;
				step =
					p.ladder
						.filter((s) => s.model.name === current!.model.name && s.rank >= minRank)
						// Staying must not undo what a ceiling or the latency target held back.
						.filter((s) => (!softHolds || s.rank <= current!.rank) && (!latencyHolds || !s.thinking))
						.sort((a, b) => Math.abs(a.rank - target.rank) - Math.abs(b.rank - target.rank) || b.rank - a.rank)[0] ?? step;
				rule = by;
			}
		}
		const switched = current !== null && current.model.name !== step.model.name;
		const effortChanged = current !== null && !switched && current.thinking !== step.thinking;
		decisions += 1;
		pending = {
			id: `d${decisions}`,
			call: call + 1,
			ts: iso(now),
			point,
			inputs,
			advice,
			consulted,
			engineCall,
			rule,
			step,
			switched,
			effortChanged,
			sent: null,
			estimates,
			refused,
			blocked,
			floors: floorList(),
			fallback: null,
		};
		if (switched || !current) {
			if (switched) modelSwitches += 1;
			callsOnModel = 0;
		}
		const commands: Command[] = [];
		// At task start both are set: Pi may have been started on another step.
		if (!current || current.model.name !== step.model.name) {
			commands.push({ type: "set_model", provider: step.model.provider, id: step.model.id });
		}
		if (!current || switched || current.thinking !== step.thinking) commands.push({ type: "set_thinking", on: step.thinking });
		current = step;
		return { commands, records };
	}

	return {
		async handle(e: CoreEvent): Promise<StepResult> {
			if (e.type === "before_request") {
				if (pending && e.sent) pending.sent = e.sent;
				// The budget of the model the request goes to: the payload's model, else Pi's current
				// model, else the step decided for it. Routing on or off alike.
				const model = e.sent?.model ?? e.target ?? current?.model.id ?? null;
				const lim = limitsFor(model);
				lastRequest = lim;
				const t = await throttle(e.now, lim, e.promptChars ?? 0);
				// With routing on, every request to Google carries the placeholder on unsigned function
				// calls; nothing else is ever rewritten. Off (A, B), requests stay as Pi made them.
				if (on && lim.provider === "google") t.commands.push({ type: "sign_tool_calls", signature: PLACEHOLDER_SIGNATURE });
				// A call's latency starts at its first request, once any rate-limit wait is over.
				if (policy && callStart === null) {
					const w = t.commands.find((x) => x.type === "wait");
					callStart = e.now + (w && w.type === "wait" ? w.ms : 0);
				}
				return t;
			}

			if (e.type === "session_start") {
				const loaded = {
					type: "loaded",
					ts: iso(e.now),
					plugin: PLUGIN_VERSION,
					policyVersion: policy?.version ?? null,
					routing: routing ? "on" : "off",
					engine: routing ? engine.name : null,
					...(seed ? { subtask: seed.id } : {}),
					...(policyError ? { error: policyError } : {}),
				};
				if (!routing) return { commands: [], records: [loaded] };
				if (!policy) {
					const pin = opts.fallbackPinned;
					return { commands: [{ type: "set_model", provider: pin.provider, id: pin.id }], records: [{ ...loaded, pinned: pin.id }] };
				}
				return { commands: [], records: [{ ...loaded, pinned: policy.pinned.id }] };
			}

			if (e.type === "route") return route(e.now, e.args);
			if (e.type === "subtask_start") return subtaskStart(e.now, e.spec);
			if (e.type === "subtask_end") return subtaskEnd(e);

			if (e.type === "provider_response") {
				// Kept even when routing is off or the policy failed: the rate limit always applies.
				const lim = lastRequest ?? limitsFor(null);
				const provider = lim.provider ?? "nvidia";
				if (e.status >= 200 && e.status < 300) {
					rateLimited[lim.key] = 0;
					return { commands: [], records: [] };
				}
				if (e.status !== 429 && e.status < 500) return { commands: [], records: [] };
				// A refusal: the fallback clock runs from the first one since the last answered call.
				refusedSince ??= e.now;
				if (e.status !== 429) {
					return {
						commands: [],
						records: [{ type: "provider_error", ts: iso(e.now), status: e.status, provider, refusedForMs: e.now - refusedSince }],
					};
				}
				rateLimited[lim.key] = (rateLimited[lim.key] ?? 0) + 1;
				const ms = backoffMs(rateLimited[lim.key], e.retryAfterMs ?? null);
				// The back-off holds only the budget that was refused: a Gemini 429 doesn't stop NVIDIA.
				await budgetOf(lim.key).blockUntil(e.now + ms);
				return {
					commands: [],
					records: [
						{
							type: "rate_limited",
							ts: iso(e.now),
							status: 429,
							provider,
							inARow: rateLimited[lim.key],
							...(lim.key !== "shared" ? { budget: lim.key } : {}),
							backoffMs: ms,
							retryAfterMs: e.retryAfterMs ?? null,
							// Pi retries the request; the budget holds it (and every other process) until then.
							until: iso(e.now + ms),
						},
					],
				};
			}

			if (!policy) return { commands: [], records: [] };

			if (e.type === "compaction") {
				// Every model's cached prefix is gone. Pi compacts between turns, after the next call
				// was decided but before it is sent: decide it again, now at a cold moment.
				for (const m of Object.values(cache)) m.compactedSince = true;
				compactedSinceCall = true;
				const record = { type: "compaction", ts: iso(e.now), afterCall: call, reason: e.reason, tokensBefore: e.tokensBefore };
				if (!on) return { commands: [], records: traced() ? [record] : [] };
				if (!pending) return { commands: [], records: [record] };
				const replaced = pending;
				// Undo the replaced decision's effect on the switch count and dwell before deciding again.
				if (replaced.switched) modelSwitches -= 1;
				current = pendingFrom;
				callsOnModel = callsOnModelBefore;
				pending = null;
				const again = await decide(e.now, "after_compaction");
				// Pi already holds the replaced decision's step: command only what differs from it.
				const next = (pending as Pending | null)!.step;
				const commands: Command[] = [];
				if (next.model.name !== replaced.step.model.name) {
					commands.push({ type: "set_model", provider: next.model.provider, id: next.model.id });
				}
				if (next.model.name !== replaced.step.model.name || next.thinking !== replaced.step.thinking) {
					commands.push({ type: "set_thinking", on: next.thinking });
				}
				return { commands, records: [{ ...record, redecided: replaced.id }, ...again.records] };
			}

			if (e.type === "task_start") {
				taskText = e.taskText;
				root = e.root ?? null;
				started = true;
				// The fallback lasts for the rest of a task: a new task tries the ladder again.
				fallbackStep = null;
				const records: TraceRecord[] = [];
				for (const f of policy.pathFloors) {
					const g = f.paths.find((x) => textMentions(taskText, x));
					if (g) records.push(...raiseFloor(f.id, "path", f.step, `task text names ${g}`, e.now));
				}
				// A sub-task's child: every floor the parent had (and any its spec named), held throughout.
				if (seed) {
					for (const f of seed.floors) {
						const step = policy.steps[f.step];
						if (step) records.push(...raiseFloor(f.id, f.kind, step, `inherited: ${f.trigger}`, e.now, true));
					}
				}
				// Off: floors are still tracked (for /route on), but no decision is made.
				if (!on) return { commands: [], records: traced() ? records : [] };
				const first = seed && decisions === 0 ? seeded(policy, e.now, seed) : await decide(e.now, "task_start");
				return { commands: first.commands, records: [...records, ...first.records] };
			}

			if (e.type === "turn_end" && e.stopReason === "error") {
				// A failed attempt (a 429 after the provider's own retries, a dropped stream): Pi retries
				// it. It is not a call: the decision for it stands for the retry, and nothing is counted
				// but its usage, if any.
				callStart = null;
				if (e.served) addCost(e.served.id, e.usage);
				// A failed attempt with no refusal seen (a dropped stream) starts the clock too.
				refusedSince ??= e.now;
				refusals += 1;
				const failed: TraceRecord = {
					type: "call_failed",
					ts: iso(e.now),
					call: call + 1,
					decision: pending?.id ?? null,
					served: e.served?.id ?? null,
					error: (e.errorMessage ?? "").slice(0, 300) || null,
				};
				if (!on || !current || fallbackStep) return { commands: [], records: [failed] };
				const fb = refused(policy, e.now, "refused");
				return { commands: fb.commands, records: [failed, ...fb.records] };
			}

			if (e.type === "turn_end") {
				// A task_start the adapter missed: decide now, so no call goes unrecorded.
				if (on && !pending && call === 0 && decisions === 0) await decide(e.now, "task_start");
				call += 1;
				refusedSince = null;
				refusals = 0;
				waitRecorded = false;
				callLog.push({
					call,
					model: e.served?.id ?? null,
					usage: e.usage,
					start: callStart,
					end: e.respondedAt ?? e.now,
					compactedBefore: compactedSinceCall,
					routingOff: !on,
				});
				compactedSinceCall = false;
				if (callStart !== null) {
					callSeconds.push(Math.max(0, (e.respondedAt ?? e.now) - callStart) / 1000);
					callStart = null;
				}
				if (e.served) addCost(e.served.id, e.usage);
				const edited = e.tools.some((t) => EDIT_TOOLS.has(t.tool) && !t.isError && !isScratch(policy!, t));
				const floorRecords: TraceRecord[] = [];
				// Signal floors: the tools in the order they ran, so "an edit in between" is exact.
				let signalRaised = signals(policy, e.tools, e.now, floorRecords);
				callsSinceEdit = edited || successfulEdits === 0 ? 0 : callsSinceEdit + 1;
				// S3: too many calls in a row without a successful edit, or too many before the first one;
				// the next successful edit lifts it.
				const s3 = policy.rules.stalled;
				const stalled =
					successfulEdits === 0
						? call >= s3.callsBeforeFirstEdit && `${call} calls and no successful edit yet`
						: callsSinceEdit >= s3.callsWithoutEdit && `${callsSinceEdit} calls without a successful edit`;
				if (edited) floorRecords.push(...liftFloor(s3.id, "a successful edit", e.now));
				else if (stalled) {
					const r = raiseFloor(s3.id, "signal", s3.step, stalled, e.now);
					if (r.length) signalRaised = true;
					floorRecords.push(...r);
				}
				lastCallFailedCommand = e.tools.some((t) => COMMAND_TOOLS.has(t.tool) && t.isError);
				callsOnModel += 1;
				// Path floors from this call's tools: any read, edit, write or command that touches them.
				for (const t of e.tools) {
					for (const f of policy.pathFloors) {
						const byPath = t.path ? f.paths.find((g) => pathMatches(t.path!, g, root)) : undefined;
						const byCmd = !byPath && t.command ? f.paths.find((g) => textMentions(t.command!, g)) : undefined;
						if (byPath) floorRecords.push(...raiseFloor(f.id, "path", f.step, `${t.tool} ${t.path}`, e.now));
						else if (byCmd) floorRecords.push(...raiseFloor(f.id, "path", f.step, `${t.tool} command names ${byCmd}`, e.now));
					}
				}
				// Cache bookkeeping for the model that actually served the call.
				const servedModel = e.served ? Object.values(policy.models).find((m) => m.id === e.served!.id) : undefined;
				if (e.usage) {
					const prompt = e.usage.input + e.usage.cacheRead;
					lastPrefix = prompt + e.usage.output;
					outputs.push(e.usage.output);
					if (servedModel) {
						const n = (callsByModel[servedModel.name] ?? 0) + 1;
						callsByModel[servedModel.name] = n;
						const prev = cache[servedModel.name]?.meanOutput ?? 0;
						const mean = prev + (e.usage.output - prev) / n;
						cache[servedModel.name] = {
							lastPromptTokens: prompt,
							lastCallAt: e.respondedAt ?? e.now,
							compactedSince: false,
							meanOutput: mean,
						};
					}
				}
				const records: TraceRecord[] = [];
				if (pending) {
					const rec: TraceRecord = {
						type: "decision",
						id: pending.id,
						ts: pending.ts,
						policyVersion: policy.version,
						call: pending.call,
						point: pending.point,
						inputs: pending.inputs,
						engine: engine.name,
						consulted: pending.consulted,
						advice: pending.advice,
						engineUsage: pending.engineCall?.usage ?? null,
						rule: pending.rule,
						decision: {
							step: pending.step.id,
							model: pending.step.model.id,
							thinking: pending.step.thinking,
							switched: pending.switched,
							effortChanged: pending.effortChanged,
						},
						// What the request carried, read from Pi's payload.
						sent: pending.sent,
						estimates: pending.estimates,
						refused: pending.refused,
						blocked: pending.blocked,
						floors: pending.floors,
						fallback: pending.fallback,
						served: e.served?.id ?? null,
						applied: e.served
							? e.served.id === pending.step.model.id && (pending.sent?.thinking ?? pending.step.thinking) === pending.step.thinking
							: null,
						stopReason: e.stopReason,
						usage: e.usage,
					};
					records.push(rec);
					decisionRecords.push(rec);
					decided.push(pending.id);
					pending = null;
				}
				const breachRecords = checkBreaches(policy, e.now);
				// Off: bookkeeping only (cost, cache, floors, breaches for the receipt); no decision.
				// Started off by configuration (A, B): nothing in the trace but the rate limit, as before.
				if (!on) return { commands: [], records: traced() ? [...floorRecords, ...breachRecords] : [] };
				const next = await decide(e.now, signalRaised ? "step_up_signal" : "after_call");
				// The container check's switch: the current model counts as refused for the whole retry time now.
				if (opts.forceFallbackAfterCall === call && !fallbackStep) {
					const fb = refused(policy, e.now, "forced");
					// The fallback replaces the decision just made: Pi gets only the fallback's command.
					return { commands: fb.commands, records: [...records, ...floorRecords, ...breachRecords, ...next.records, ...fb.records] };
				}
				return { commands: next.commands, records: [...records, ...floorRecords, ...breachRecords, ...next.records] };
			}

			// agent_end: the decision made after the last call never ran; it is not recorded.
			pending = null;
			const receipt = makeReceipt(e.now);
			return {
				commands: [],
				records: [
					{
						type: "session_end",
						ts: iso(e.now),
						calls: call,
						decisions: decided,
						costUsd,
						unpricedModels: [...unpriced],
						flags: breaches.map((b) => ({ ...b })),
					},
					receipt as unknown as TraceRecord,
				],
				text: receiptText(receipt),
			};
		},
	};

	/**
	 * The fallback chain, after a refused attempt (or the forced switch). Changes the pending
	 * decision's step, so Pi's retry goes where the chain says. Never below a floor:
	 * - a refused call on a model below the ladder's top (Lightning) goes to the top model, same
	 *   thinking, if no ceiling holds the step down; otherwise it waits (Pi retries Lightning);
	 * - a refused call on the top model (Flash-Lite) is retried on it until the refusals have lasted
	 *   retry_minutes, then goes to the fallback model for the rest of the task.
	 */
	function refused(p: Policy, now: number, why: "refused" | "forced"): StepResult {
		const fb = p.rules.fallback;
		const from = current as Step;
		const top = p.ladder[p.ladder.length - 1];
		const forMs = now - (refusedSince ?? now);
		const base = {
			type: "fallback",
			ts: iso(now),
			afterCall: call,
			decision: pending?.id ?? null,
			from: { step: from.id, model: from.model.id },
			refusedForMs: why === "forced" ? null : forMs,
			attempts: why === "forced" ? null : refusals,
		};
		const retarget = (step: Step, reason: string) => {
			if (pending) {
				pending.fallback = { from: pending.step.id, rule: pending.rule, reason };
				pending.step = step;
				pending.rule = fb.id;
				pending.switched = pendingFrom !== null && pendingFrom.model.name !== step.model.name;
				pending.effortChanged = false;
			}
			current = step;
			callsOnModel = 0;
		};
		if (from.model.name !== top.model.name && why === "refused") {
			const up = p.ladder.find((s) => s.model.name === top.model.name && s.thinking === from.thinking) ?? top;
			const held = ceiling(p);
			if (held !== null) {
				// A ceiling holds the step down: the top model is outside the band. Wait for this one.
				if (waitRecorded) return { commands: [], records: [] };
				waitRecorded = true;
				const reason = `${stepName(from.id)} refused; ${stepName(up.id)} is outside the band (${held} ceiling): waiting for ${from.model.id}`;
				return { commands: [], records: [{ ...base, action: "wait", to: null, reason }] };
			}
			const reason = `${stepName(from.id)} refused: the next attempt goes to ${stepName(up.id)}`;
			retarget(up, reason);
			return {
				commands: [
					{ type: "set_model", provider: up.model.provider, id: up.model.id },
					{ type: "set_thinking", on: up.thinking },
				],
				records: [{ ...base, action: "switch", to: { step: up.id, model: up.model.id }, reason }],
			};
		}
		if (why === "refused" && forMs < fb.retryMs) return { commands: [], records: [] }; // retry the top model
		// No cache estimate for the fallback model: a block this large makes the expected cache 0.
		const model: ModelRef = { name: fb.id, provider: fb.provider, id: fb.modelId, cacheBlockTokens: Number.MAX_SAFE_INTEGER };
		// Thinking as it is now: the fallback's thinking level is never changed.
		const step: Step = { id: fb.id, rank: fb.countsAs.rank, model, thinking: from.thinking };
		const reason =
			why === "forced"
				? `forced by ROUTER_FORCE_FALLBACK_AFTER (container check): ${from.model.id} treated as refused`
				: `${from.model.id} refused for ${Math.round(forMs / 1000)} s (${refusals} attempts): the task goes on on ${fb.modelId}`;
		retarget(step, reason);
		fallbackStep = step;
		return {
			// No set_thinking: the fallback's thinking level is never changed.
			commands: [{ type: "set_model", provider: fb.provider, id: fb.modelId }],
			records: [{ ...base, action: "fallback", to: { step: fb.id, model: fb.modelId, countsAs: fb.countsAs.id }, reason }],
		};
	}

	/** The floors in force, for records and seeds. */
	function floorList(): ActiveFloor[] {
		return [...floors.values()].map(({ id, kind, step: s, sinceCall, trigger, inherited }) => ({ id, kind, step: s, sinceCall, trigger, ...(inherited ? { inherited } : {}) }));
	}

	/** What the engine sees at a sub-task's start: a fresh session, with the floors and the cost so far. */
	function subtaskFeatures(p: Policy): SessionFeatures {
		const signalFloors = [...floors.values()].filter((f) => f.kind === "signal").map((f) => f.id);
		return {
			call: 1,
			successfulEdits: 0,
			callsSinceEdit: 0,
			lastCallFailedCommand: false,
			lastTestRun: null,
			testsPassedYet: false,
			signalFloors,
			currentStep: "none",
			costUsd: costUsd + costBase,
			latencyMedianS: latencyMedian(p),
			subtask: true,
		};
	}

	/** In a child: its first decision is the one the parent made for it; the engine is not asked again. */
	function seeded(p: Policy, now: number, sd: SubtaskSeed): StepResult {
		let step = p.steps[sd.step] ?? p.pinned;
		let rule = sd.rule;
		const floor = topFloor();
		if (floor && step.rank < floor.rank) {
			step = floor.stepRef;
			rule = floor.id;
		}
		lastAdvice = sd.advice;
		decisions += 1;
		pendingFrom = null;
		callsOnModelBefore = 0;
		pending = {
			id: `d${decisions}`,
			call: 1,
			ts: iso(now),
			point: "subtask_start",
			inputs: subtaskFeatures(p),
			advice: sd.advice,
			consulted: false,
			engineCall: null,
			rule,
			step,
			switched: false,
			effortChanged: false,
			sent: null,
			estimates: { basis: "list-price estimate, USD", stay: null, switch: null, payback: null },
			refused: null,
			blocked: [],
			floors: floorList(),
			fallback: null,
		};
		callsOnModel = 0;
		current = step;
		return {
			commands: [
				{ type: "set_model", provider: step.model.provider, id: step.model.id },
				{ type: "set_thinking", on: step.thinking },
			],
			records: [],
		};
	}

	/** The spec as the child's prompt: the one place besides the Gemini placeholder where the plugin writes what a model reads. */
	function specPrompt(spec: Record<string, unknown>): string {
		const text = (v: unknown) => (Array.isArray(v) ? v.map((x) => `- ${String(x)}`).join("\n") : String(v).trim());
		return [
			"You are doing a sub-task that another agent handed over to you. You do not have its conversation; this spec is all it knows that you need.",
			"",
			`Goal:\n${text(spec.goal)}`,
			"",
			`Relevant files:\n${text(spec.relevant_files)}`,
			"",
			`Facts already established:\n${text(spec.facts)}`,
			"",
			`Constraints:\n${text(spec.constraints)}`,
			"",
			`Done when:\n${text(spec.done_when)}`,
			"",
			"Work only on this sub-task. When it is done, end with a short report of what you did and what you found: that report is all the other agent will see.",
		].join("\n");
	}

	function missingFields(spec: Record<string, unknown>): string[] {
		const filled = (v: unknown): boolean =>
			typeof v === "string" ? v.trim() !== "" : Array.isArray(v) ? v.some((x) => typeof x === "string" && x.trim() !== "") : false;
		return SPEC_FIELDS.filter((f) => !filled(spec?.[f]));
	}

	/**
	 * `delegate`: check the spec, then decide the child's step. A cold moment: the child starts with an
	 * empty cache, so no no-switch rule applies and the parent's own routing (its current step, its
	 * pending decision, its switch count) is not touched. The engine advises on the spec; the ceilings
	 * apply on the task's cost so far; every floor in force, plus any path the spec names, is the
	 * child's floor.
	 */
	async function subtaskStart(now: number, spec: Record<string, unknown>): Promise<StepResult> {
		const missing = missingFields(spec);
		if (missing.length) {
			return {
				commands: [],
				records: [{ type: "subtask", ts: iso(now), status: "rejected", missing, afterCall: call }],
				subtask: { ok: false, missing },
				text:
					`delegate refused: the spec is missing ${missing.join(", ")}. ` +
					`A spec needs all of: ${SPEC_FIELDS.join(", ")} (each non-empty). Nothing was run.`,
			};
		}
		subtaskCount += 1;
		const id = `s${subtaskCount}`;
		const prompt = specPrompt(spec);
		const records: TraceRecord[] = [];
		let seedOut: SubtaskSeed;
		let step: { provider: string; id: string; thinking: boolean };
		let decision: Record<string, unknown>;
		if (!policy || !on) {
			// No routing: the child runs on the pinned model, as the parent would.
			const pin = policy?.pinned;
			step = pin ? { provider: pin.model.provider, id: pin.model.id, thinking: pin.thinking } : { ...opts.fallbackPinned, thinking: true };
			const rule = policy ? "routing-off" : "policy-error";
			seedOut = { id, step: pin?.id ?? "pinned", rule, advice: { step: pin?.id ?? "pinned", confidence: 1, reasons: [rule] }, floors: [], costUsd: costUsd + costBase };
			decision = { step: seedOut.step, model: step.id, thinking: step.thinking, rule, cold: "sub-task start", refused: null };
		} else {
			const p = policy;
			const inputs = subtaskFeatures(p);
			let advice: Advice;
			let consulted = false;
			if (engine.consultedAt.includes("subtask_start") || lastAdvice === null) {
				if (engine.callsLLM) {
					const t = await throttle(now, limitsFor(null));
					records.push(...t.records);
					for (const c of t.commands) if (c.type === "wait") await sleep(c.ms);
				}
				const steps = [...p.ladder].reverse().map((s) => s.id);
				const out = await engine.advise({ point: "subtask_start", features: inputs, taskText: prompt, steps });
				advice = out.advice;
				consulted = true;
				if (out.call) {
					records.push({ type: "engine_call", ts: iso(now), engine: engine.name, point: "subtask_start", subtask: id, ...out.call });
					addCost(out.call.model, out.call.usage);
					engineLog.push({ model: out.call.model, usage: out.call.usage });
				}
			} else {
				advice = lastAdvice as Advice;
			}
			let { step: chosen, rule } = settle(p, advice, 0, null, true);
			const blocked: Pending["blocked"] = [];
			const c = ceiling(p);
			if (c === "hard") {
				if (chosen.id !== p.ladder[0].id) blocked.push({ rule: p.rules.hardCeiling.id, step: chosen.id });
				chosen = p.ladder[0];
				rule = p.rules.hardCeiling.id;
			} else if (c === "soft" && current && chosen.rank > current.rank) {
				// Past the soft ceiling nothing goes up: the child no higher than the parent is now.
				blocked.push({ rule: p.rules.softCeiling.id, step: chosen.id });
				chosen = current;
				rule = p.rules.softCeiling.id;
			}
			// The child's floors: the parent's, and any path floor the spec names. Only ever raised.
			const childFloors = floorList();
			const specText = SPEC_FIELDS.map((f) => (Array.isArray(spec[f]) ? (spec[f] as unknown[]).join("\n") : String(spec[f]))).join("\n");
			for (const f of p.pathFloors) {
				if (floors.has(f.id)) continue;
				const g = f.paths.find((x) => textMentions(specText, x));
				if (g) childFloors.push({ id: f.id, kind: "path", step: f.step.id, sinceCall: call, trigger: `the sub-task's spec names ${g}` });
			}
			let top: { id: string; step: Step } | null = null;
			for (const f of childFloors) {
				const fs = p.steps[f.step];
				if (fs && (!top || fs.rank > top.step.rank)) top = { id: f.id, step: fs };
			}
			if (top && chosen.rank <= top.step.rank) {
				chosen = top.step;
				rule = top.id;
			}
			step = { provider: chosen.model.provider, id: chosen.model.id, thinking: chosen.thinking };
			seedOut = { id, step: chosen.id, rule, advice, floors: childFloors, costUsd: costUsd + costBase };
			decision = {
				step: chosen.id,
				model: chosen.model.id,
				thinking: chosen.thinking,
				rule,
				engine: engine.name,
				consulted,
				advice,
				inputs,
				blocked,
				// A cold moment: the child's cache is empty, so nothing is priced and nothing refused.
				cold: "sub-task start",
				refused: null,
				...(fallbackStep ? { parentOnFallback: true } : {}),
			};
		}
		subtasksStarted.set(id, { spec, decision, startedAt: now });
		records.push({ type: "subtask", ts: iso(now), id, status: "started", afterCall: call, spec, decision, floors: seedOut.floors });
		return { commands: [], records, subtask: { ok: true, id, seed: seedOut, model: { provider: step.provider, id: step.id }, thinking: step.thinking, prompt } };
	}

	/** The child ended: its usage joins the parent's totals (cost, receipt) and the sub-task record. */
	function subtaskEnd(e: Extract<CoreEvent, { type: "subtask_end" }>): StepResult {
		const started = subtasksStarted.get(e.id);
		const before = costUsd;
		const usage = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
		for (const c of e.calls) {
			usage.calls += 1;
			if (c.usage) {
				usage.input += c.usage.input;
				usage.output += c.usage.output;
				usage.cacheRead += c.usage.cacheRead;
				usage.cacheWrite += c.usage.cacheWrite;
			}
			addCost(c.model, c.usage);
			callLog.push({ call, model: c.model, usage: c.usage, start: null, end: e.now, compactedBefore: false, routingOff: false, subtask: e.id });
		}
		for (const f of e.failedAttempts ?? []) addCost(f.model, f.usage);
		for (const c of e.engineCalls ?? []) {
			addCost(c.model, c.usage);
			engineLog.push({ model: c.model, usage: c.usage });
		}
		const usd = costUsd - before;
		subtaskLog.push({ id: e.id, calls: usage.calls, usd });
		return {
			commands: [],
			records: [
				{
					type: "subtask",
					ts: iso(e.now),
					id: e.id,
					status: e.status,
					afterCall: call,
					spec: started?.spec ?? null,
					decision: started?.decision ?? null,
					usage,
					failedAttempts: e.failedAttempts?.length ?? 0,
					engineCalls: e.engineCalls?.length ?? 0,
					costUsd: usd,
					durationMs: started ? e.now - started.startedAt : null,
					outputChars: e.outputChars,
					error: e.error ?? null,
					trace: e.trace ?? null,
				},
			],
		};
	}

	function makeReceipt(now: number) {
		return buildReceipt({
			ts: iso(now),
			plugin: PLUGIN_VERSION,
			policyVersion: policy?.version ?? null,
			engine: routing || decisionRecords.length ? engine.name : null,
			prices,
			calls: callLog,
			engineCalls: engineLog,
			decisions: decisionRecords,
			breaches,
			pinned: policy ? { id: policy.pinned.model.id, cacheBlockTokens: policy.pinned.model.cacheBlockTokens } : null,
			subtasks: subtaskLog,
			cacheLifetimeMs: policy?.cacheLifetimeMs ?? 5 * 60_000,
		});
	}

	/** The decision made for the next call, as a record-shaped object for /route. */
	function pendingRecord(p: Pending): TraceRecord {
		return {
			type: "decision",
			id: p.id,
			call: p.call,
			engine: engine.name,
			consulted: p.consulted,
			advice: p.advice,
			rule: p.rule,
			decision: { step: p.step.id, model: p.step.model.id, thinking: p.step.thinking, switched: p.switched, effortChanged: p.effortChanged },
			estimates: p.estimates,
			refused: p.refused,
			blocked: p.blocked,
			fallback: p.fallback,
		};
	}

	/** `/route`, `/route status`, `/route off`, `/route on`. */
	async function route(now: number, args: string): Promise<StepResult> {
		const arg = args.trim().toLowerCase();
		const rec = (extra: Record<string, unknown>): TraceRecord => ({ type: "route", ts: iso(now), command: arg || "status", ...extra });
		if (!policy) {
			return {
				commands: [],
				records: [rec({ routing: "pinned", error: policyError })],
				text: `The policy could not be loaded (${policyError}); Pi stays on the pinned model ${opts.fallbackPinned.id} and /route off|on has no effect.`,
			};
		}
		const pin = policy.pinned;
		if (arg === "off") {
			const dropped = pending?.id ?? null;
			if (pending) {
				// The decision for the next call never runs: undo its effect on the switch count and dwell.
				if (pending.switched) modelSwitches -= 1;
				current = pendingFrom;
				callsOnModel = callsOnModelBefore;
				pending = null;
			}
			if (!current || current.model.name !== pin.model.name) callsOnModel = 0;
			current = pin;
			fallbackStep = null; // the engineer's choice: back to the pinned model, fallback or not
			const was = on;
			on = false;
			return {
				// Both, always: Pi may be on any model or thinking level when the engineer asks.
				commands: [
					{ type: "set_model", provider: pin.model.provider, id: pin.model.id },
					{ type: "set_thinking", on: pin.thinking },
				],
				records: [rec({ routing: "off", step: pin.id, afterCall: call, droppedDecision: dropped })],
				text:
					`Routing is ${was ? "now" : "still"} off: Pi is on the pinned step ${stepName(pin.id)} (${pin.model.id}, configuration A) from the next call` +
					`${dropped ? `; the decision ${dropped} made for it is dropped` : ""}. /route on resumes routing.`,
			};
		}
		if (arg === "on") {
			if (on) return { commands: [], records: [rec({ routing: "on", afterCall: call })], text: "Routing is already on." };
			on = true;
			const records = [rec({ routing: "on", afterCall: call })];
			if (!started) return { commands: [], records, text: "Routing is on: the first decision is made when the task arrives." };
			const next = await decide(now, "after_call");
			const p = pending as Pending | null;
			return {
				commands: next.commands,
				records: [...records, ...next.records],
				text: `Routing is on: the next call (${call + 1}) runs on ${p ? stepName(p.step.id) : "the decided step"}${p ? ` (rule ${p.rule})` : ""}.`,
			};
		}
		if (arg !== "" && arg !== "status") {
			return { commands: [], records: [], text: "Usage: /route (the last five decisions), /route off (pinned model, no routing), /route on (resume)." };
		}
		const head = [
			`Routing is ${on ? "on" : "off"}. Policy ${policy.version}, ${engine.name} engine, pinned step ${stepName(pin.id)}.`,
			`${call} calls so far; estimated cost ${"$" + costUsd.toFixed(4)} (list prices).` +
				(floors.size ? ` Floors in force: ${[...floors.values()].map((f) => `${f.id} (${stepName(f.step)})`).join(", ")}.` : ""),
		];
		const last = decisionRecords.slice(-5);
		const body: string[] = [];
		if (pending) body.push("Decided for the next call:", decisionText(pendingRecord(pending), true));
		body.push(last.length ? `The last ${last.length} decision${last.length > 1 ? "s" : ""}, newest first:` : "No decisions recorded yet.");
		for (const d of [...last].reverse()) body.push(decisionText(d));
		return { commands: [], records: [rec({ routing: on ? "on" : "off" })], text: [...head, ...body].join("\n") };
	}
}
