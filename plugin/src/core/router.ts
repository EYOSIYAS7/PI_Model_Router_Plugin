// Routing core: the one deep module. No Pi imports.
// Input: policy text + a sequence of session events. Output: commands for Pi + trace records.
// An engine gives advice (a step, a confidence, reasons); the policy settles the decision. Two
// engines share one interface: the rules engine (Best) and the judge engine (judge.ts, an LLM on
// Lightning). Swapping the engine changes nothing in the policy.
// The engineer's controls (ticket 07): `/route` text, `/route off|on`, and a receipt at agent_end.
// The fallback chain (ticket 09): a refused Lightning call goes to Ultra if the band allows; NVIDIA
// refusals are retried for the policy's retry_minutes, then the task goes on on the fallback model
// (Gemini, ADR 0001), whose requests get a placeholder thought signature (the `sign_tool_calls`
// command, issued only then).
// Not yet here (later tickets, same interface): sub-tasks.
import { loadPolicy, PolicyError, type ModelRef, type Policy, type Step } from "./policy.ts";
import { pathMatches, repoRelative, textMentions } from "./floors.ts";
import { overlaps, parsePatch, shiftRange, testResult, type LineRange } from "./signals.ts";
import { backoffMs, memoryBudget, type RateBudget } from "./rate-budget.ts";
import { buildReceipt, decisionText, receiptText, stepName, type CallLog, type EngineCallLog } from "./receipt.ts";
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

export const PLUGIN_VERSION = "0.8.1";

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
	| { type: "agent_end"; now: number };

export type Command =
	| { type: "set_model"; provider: string; id: string }
	| { type: "set_thinking"; on: boolean }
	/** Hold the request this long, so the session stays under the policy's requests per minute. */
	| { type: "wait"; ms: number }
	/**
	 * Only in a Gemini fallback, for the request about to go to Gemini: add the placeholder thought
	 * signature to every function call that has none (Pi strips other models' signatures, and Gemini
	 * rejects unsigned calls with HTTP 400). The only request rewrite outside sub-tasks.
	 */
	| { type: "sign_tool_calls"; signature: string };

/** Observed to make Gemini accept unsigned function calls (2026-12-08, finding 7); not documented. */
export const PLACEHOLDER_SIGNATURE = "skip_thought_signature_validator";

/** Used when the policy cannot be read: still never exceed NVIDIA's limit. */
export const FALLBACK_RPM = 30;

export type TraceRecord = Record<string, unknown> & { type: string };

export interface StepResult {
	commands: Command[];
	records: TraceRecord[];
	/** For the engineer's console: the `/route` answer, or the receipt at agent_end. */
	text?: string;
}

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
	/** Signal floors in force (s1-failing-tests, s2-same-region). */
	signalFloors: string[];
	currentStep: string;
	/** The task's cost so far: list-price estimate, USD, the engine's own calls included. */
	costUsd: number;
	/** Median seconds per call over the latency window; null until the window is full. */
	latencyMedianS: number | null;
}

/** Where a decision is made. "step_up_signal": a signal floor was raised by the call just made. Ticket 10 adds "subtask_start". */
export type DecisionPoint = "task_start" | "after_call" | "after_compaction" | "step_up_signal";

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

export const rulesEngine: Engine = {
	name: "rules",
	consultedAt: ["task_start", "after_call", "after_compaction", "step_up_signal"],
	async advise({ features: f }) {
		if (f.signalFloors.length) {
			return { advice: { step: "ultra-on", confidence: 0.8, reasons: [`signal floor: ${f.signalFloors.join(", ")}`] } };
		}
		if (f.successfulEdits === 0) {
			return { advice: { step: "ultra-on", confidence: 0.9, reasons: ["no successful edit yet: still reading and planning"] } };
		}
		const weak: string[] = [];
		if (f.lastCallFailedCommand) weak.push("a command failed in the last call");
		if (f.callsSinceEdit >= NO_PROGRESS_CALLS) weak.push(`${f.callsSinceEdit} calls without a successful edit`);
		if (weak.length) return { advice: { step: "lightning-on", confidence: 0.5, reasons: weak } };
		return { advice: { step: "lightning-off", confidence: 0.6, reasons: ["edits are succeeding: the plan exists"] } };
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
	/** The request budget shared by every process using the same API key (ticket 08). Default: this process only. */
	budget?: RateBudget;
	/** The fallback provider's own budget (ticket 09). Default: this process only. */
	fallbackBudget?: RateBudget;
	/**
	 * For the container check only (ROUTER_FORCE_FALLBACK_AFTER): after this call, act as if NVIDIA
	 * had refused for the whole retry time, and fall back.
	 */
	forceFallbackAfterCall?: number;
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
	const budget = opts.budget ?? memoryBudget();
	const fallbackBudget = opts.fallbackBudget ?? memoryBudget();
	const rateLimited: Record<string, number> = {}; // 429s in a row, by provider
	// Fallback chain (ticket 09).
	let refusedSince: number | null = null; // the first refusal since the last answered call
	let refusals = 0; // refused or failed attempts since then
	let lastRequestProvider: string | null = null;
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
		if (costUsd >= p.rules.hardCeiling.usd) return "hard";
		if (costUsd >= p.rules.softCeiling.usd) return "soft";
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
		if (c && !breaches.some((b) => b.rule === "soft-ceiling")) open("soft-ceiling", costUsd, r.softCeiling.usd);
		if (c === "hard" && !breaches.some((b) => b.rule === "hard-ceiling")) open("hard-ceiling", costUsd, r.hardCeiling.usd);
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

	function raiseFloor(id: string, kind: ActiveFloor["kind"], step: Step, trigger: string, now: number): TraceRecord[] {
		if (floors.has(id)) return [];
		floors.set(id, { id, kind, step: step.id, sinceCall: call, trigger, rank: step.rank, stepRef: step });
		return [{ type: "floor", ts: iso(now), id, kind, step: step.id, afterCall: call, trigger }];
	}

	/** Only signal floors lift; path floors hold for the session. */
	function liftFloor(id: string, reason: string, now: number): TraceRecord[] {
		const f = floors.get(id);
		if (!f || f.kind !== "signal") return [];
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
			if (EDIT_TOOLS.has(t.tool) && !t.isError) {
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

	// The shared budget: a sliding one-minute window across every process on the key, plus any
	// 429 back-off. If the window is full, wait until its oldest request leaves it.
	async function throttle(now: number, toFallback = false, promptChars = 0): Promise<StepResult> {
		const rpm = toFallback ? policy!.rules.fallback.requestsPerMinute : (policy?.requestsPerMinute ?? FALLBACK_RPM);
		// The fallback's token budget: this request's prompt is at least the last call's prompt and
		// answer (both are in the history now) and at least a token per 4 characters of the payload.
		const tokens = toFallback
			? { tokens: Math.max(lastPrefix, Math.ceil(promptChars / 4)), perMinute: policy!.rules.fallback.tokensPerMinute }
			: undefined;
		const slot = await (toFallback ? fallbackBudget : budget).reserve(now, rpm, tokens);
		if (slot.waitMs <= 0) return { commands: [], records: [] };
		return {
			commands: [{ type: "wait", ms: slot.waitMs }],
			records: [
				{
					type: "rate_wait",
					ts: iso(now),
					ms: slot.waitMs,
					rpm,
					inLastMinute: slot.inWindow,
					...(toFallback
						? {
								provider: policy!.rules.fallback.provider,
								tokens: tokens!.tokens,
								tpm: tokens!.perMinute,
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
	 * - start-strong: until a file edit succeeds, its step, whatever the advice;
	 * - follow-advice: after that, the advised step (an unknown step counts as the pinned one);
	 * - prefer-effort: if the advice means changing model but a step on the current model is within
	 *   `within_steps` of it, that step instead: only the thinking changes, and the cache stays warm.
	 * Then the no-switch rules (min-dwell, switch-cap, payback) may refuse a model change.
	 * Then (in decide) the ceilings and the latency target may hold the step back, floors (path and
 * signal) raise it and bypass the no-switch rules, and the no-switch rules may refuse what is left.
	 */
	function settle(p: Policy, advice: Advice): { step: Step; rule: string } {
		const r = p.rules;
		if (successfulEdits === 0) return { step: r.startStrong.step, rule: r.startStrong.id };
		const advised = p.steps[advice.step] ?? p.pinned;
		if (current && advised.model.name !== current.model.name) {
			const near = p.ladder
				.filter((s) => s.model.name === current!.model.name && Math.abs(s.rank - advised.rank) <= r.preferEffort.withinSteps)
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
			costUsd,
			latencyMedianS: latencyMedian(p),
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
				floors: [...floors.values()].map(({ id, kind, step: s, sinceCall, trigger }) => ({ id, kind, step: s, sinceCall, trigger })),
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
				const t = await throttle(now);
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
			floors: [...floors.values()].map(({ id, kind, step: s, sinceCall, trigger }) => ({ id, kind, step: s, sinceCall, trigger })),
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
				// A request to the fallback model draws from its own budget and carries the placeholder
				// signature; nothing else is ever rewritten.
				const toFallback = !!fallbackStep && (e.sent?.model == null || e.sent.model === fallbackStep.model.id);
				lastRequestProvider = toFallback ? fallbackStep!.model.provider : (current?.model.provider ?? null);
				const t = await throttle(e.now, toFallback, e.promptChars ?? 0);
				if (toFallback) t.commands.push({ type: "sign_tool_calls", signature: PLACEHOLDER_SIGNATURE });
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

			if (e.type === "provider_response") {
				// Kept even when routing is off or the policy failed: the rate limit always applies.
				const provider = lastRequestProvider ?? "nvidia";
				if (e.status >= 200 && e.status < 300) {
					rateLimited[provider] = 0;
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
				rateLimited[provider] = (rateLimited[provider] ?? 0) + 1;
				const ms = backoffMs(rateLimited[provider], e.retryAfterMs ?? null);
				const onFallback = !!fallbackStep && provider === fallbackStep.model.provider;
				await (onFallback ? fallbackBudget : budget).blockUntil(e.now + ms);
				return {
					commands: [],
					records: [
						{
							type: "rate_limited",
							ts: iso(e.now),
							status: 429,
							provider,
							inARow: rateLimited[provider],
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
				// The fallback lasts for the rest of a task: a new task tries NVIDIA again.
				fallbackStep = null;
				const records: TraceRecord[] = [];
				for (const f of policy.pathFloors) {
					const g = f.paths.find((x) => textMentions(taskText, x));
					if (g) records.push(...raiseFloor(f.id, "path", f.step, `task text names ${g}`, e.now));
				}
				// Off: floors are still tracked (for /route on), but no decision is made.
				if (!on) return { commands: [], records: traced() ? records : [] };
				const first = await decide(e.now, "task_start");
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
				const edited = e.tools.some((t) => EDIT_TOOLS.has(t.tool) && !t.isError);
				const floorRecords: TraceRecord[] = [];
				// Signal floors: the tools in the order they ran, so "an edit in between" is exact.
				const signalRaised = signals(policy, e.tools, e.now, floorRecords);
				callsSinceEdit = edited || successfulEdits === 0 ? 0 : callsSinceEdit + 1;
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
				// The container check's switch: NVIDIA counts as refused for the whole retry time now.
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
	 * - a refused call on the top model (Ultra) is retried on NVIDIA until the refusals have lasted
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
				// A ceiling holds the step down: Ultra is outside the band. Wait for Lightning.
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
		if (why === "refused" && forMs < fb.retryMs) return { commands: [], records: [] }; // retry NVIDIA
		// No cache estimate for the fallback model: a block this large makes the expected cache 0.
		const model: ModelRef = { name: fb.id, provider: fb.provider, id: fb.modelId, cacheBlockTokens: Number.MAX_SAFE_INTEGER };
		// Thinking as it is now: the fallback's thinking level is never changed.
		const step: Step = { id: fb.id, rank: fb.countsAs.rank, model, thinking: from.thinking };
		const reason =
			why === "forced"
				? "forced by ROUTER_FORCE_FALLBACK_AFTER (container check): NVIDIA treated as refused"
				: `NVIDIA refused for ${Math.round(forMs / 1000)} s (${refusals} attempts): the task goes on on ${fb.modelId}`;
		retarget(step, reason);
		fallbackStep = step;
		return {
			// No set_thinking: the fallback's thinking level is never changed.
			commands: [{ type: "set_model", provider: fb.provider, id: fb.modelId }],
			records: [{ ...base, action: "fallback", to: { step: fb.id, model: fb.modelId, countsAs: fb.countsAs.id }, reason }],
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
