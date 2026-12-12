// Receipt and /route text (ticket 07). Part of the routing core: no Pi imports.
// Every figure follows from what the router recorded: each call's served model and reported usage,
// the engine's own calls, the decision records and the breaches. Every cost is a list-price
// estimate in USD (prices.json); the NVIDIA trial and Gemini's free tier charge $0.
import type { PriceTable } from "./estimator.ts";
import type { Breach, TraceRecord, Usage } from "./router.ts";

/** One LLM call the agent made (not the engine's). */
export interface CallLog {
	call: number;
	model: string | null;
	usage: Usage | null;
	/** When its first request went out (after any rate-limit wait), ms; null if unknown. */
	start: number | null;
	/** When its response ended, ms. */
	end: number;
	/** Pi compacted the session between the previous call and this one. */
	compactedBefore: boolean;
	/** Routing was off for this call. */
	routingOff: boolean;
	/** A sub-task's call (its id): made by a child process, with its own context and cache. */
	subtask?: string;
}

/** One sub-task, as the parent's receipt counts it. */
export interface SubtaskLog {
	id: string;
	calls: number;
	/** List-price estimate of the child's calls, its engine calls included. */
	usd: number;
}

export interface EngineCallLog {
	model: string;
	usage: Usage | null;
}

export interface CostSplit {
	cachedInput: number;
	/** Uncached input, cache writes included (at the input price times the write premium). */
	uncachedInput: number;
	output: number;
	total: number;
}

export interface Receipt {
	type: "receipt";
	ts: string;
	plugin: string;
	policyVersion: string | null;
	engine: string | null;
	basis: "list-price estimate, USD";
	calls: number;
	engineCalls: number;
	/** Sub-tasks run, and their calls and cost (both already counted in calls and cost). */
	subtasks: { count: number; calls: number; usd: number };
	/** Agent calls by the model that served them. */
	modelMix: { model: string; calls: number; share: number }[];
	/** Agent calls by the ladder step their decision chose (routed calls only). */
	stepMix: { step: string; calls: number }[];
	cost: CostSplit & { engine: number };
	/** Cached prompt tokens ÷ all prompt tokens, the engine's calls included. */
	cacheHitRate: number | null;
	switches: { model: number; effort: number };
	breaches: Breach[];
	pinnedToA: {
		model: string;
		usd: number | null;
		/** pinnedToA − total: positive means routing cost less than the estimate for A. */
		differenceUsd: number | null;
		method: string;
	};
	routingOff: { fromCall: number; toCall: number | null }[];
	unpricedModels: string[];
}

export interface ReceiptInput {
	ts: string;
	plugin: string;
	policyVersion: string | null;
	engine: string | null;
	prices: PriceTable;
	calls: CallLog[];
	engineCalls: EngineCallLog[];
	decisions: TraceRecord[];
	breaches: Breach[];
	/** The pinned step's model (configuration A): its id and cache block size. */
	pinned: { id: string; cacheBlockTokens: number } | null;
	cacheLifetimeMs: number;
	subtasks?: SubtaskLog[];
}

const prompt = (u: Usage) => u.input + u.cacheRead + u.cacheWrite;

function split(model: string, u: Usage | null, prices: PriceTable, unpriced: Set<string>): CostSplit {
	const zero = { cachedInput: 0, uncachedInput: 0, output: 0, total: 0 };
	if (!u) return zero;
	const p = prices[model];
	if (!p) {
		unpriced.add(model);
		return zero;
	}
	const cachedInput = (u.cacheRead * p.cacheRead) / 1e6;
	const uncachedInput = (u.input * p.input + u.cacheWrite * p.input * p.writePremium) / 1e6;
	const output = (u.output * p.output) / 1e6;
	return { cachedInput, uncachedInput, output, total: cachedInput + uncachedInput + output };
}

function add(a: CostSplit, b: CostSplit): CostSplit {
	return {
		cachedInput: a.cachedInput + b.cachedInput,
		uncachedInput: a.uncachedInput + b.uncachedInput,
		output: a.output + b.output,
		total: a.total + b.total,
	};
}

/**
 * The same per-call token counts priced at the pinned model (configuration A's), with its cache: a call
 * reads from cache ⌊previous call's prompt ÷ block⌋ × block tokens, and none on the first call,
 * after a compaction, or after an idle gap longer than the cache lifetime. Output tokens are the
 * ones the routed run produced.
 */
function pinnedEstimate(inp: ReceiptInput): number | null {
	if (!inp.pinned) return null;
	const p = inp.prices[inp.pinned.id];
	if (!p) return null;
	const block = inp.pinned.cacheBlockTokens;
	let usd = 0;
	// Each context has its own cache: the session's, and each sub-task's.
	const prevBy = new Map<string, CallLog>();
	for (const c of inp.calls) {
		if (!c.usage) continue;
		const chain = c.subtask ?? "";
		const prev = prevBy.get(chain) ?? null;
		const total = prompt(c.usage);
		const cold =
			!prev || c.compactedBefore || (c.start !== null && prev.end !== null && c.start - prev.end > inp.cacheLifetimeMs);
		const cached = cold ? 0 : Math.min(total, Math.floor(prompt(prev!.usage!) / block) * block);
		usd += (cached * p.cacheRead + (total - cached) * p.input + c.usage.output * p.output) / 1e6;
		prevBy.set(chain, c);
	}
	return usd;
}

export function buildReceipt(inp: ReceiptInput): Receipt {
	const unpriced = new Set<string>();
	let agent: CostSplit = { cachedInput: 0, uncachedInput: 0, output: 0, total: 0 };
	let cachedTokens = 0;
	let promptTokens = 0;
	const byModel = new Map<string, number>();
	let modelSwitches = 0;
	let lastModel: string | null = null;
	for (const c of inp.calls) {
		const m = c.model ?? "unknown";
		byModel.set(m, (byModel.get(m) ?? 0) + 1);
		// Switches are the session's own: a sub-task's calls run in another process.
		if (!c.subtask) {
			if (lastModel !== null && c.model !== null && c.model !== lastModel) modelSwitches += 1;
			if (c.model !== null) lastModel = c.model;
		}
		if (c.model) agent = add(agent, split(c.model, c.usage, inp.prices, unpriced));
		if (c.usage) {
			cachedTokens += c.usage.cacheRead;
			promptTokens += prompt(c.usage);
		}
	}
	let engine: CostSplit = { cachedInput: 0, uncachedInput: 0, output: 0, total: 0 };
	for (const e of inp.engineCalls) {
		engine = add(engine, split(e.model, e.usage, inp.prices, unpriced));
		if (e.usage) {
			cachedTokens += e.usage.cacheRead;
			promptTokens += prompt(e.usage);
		}
	}
	const all = add(agent, engine);
	const steps = new Map<string, number>();
	let effort = 0;
	for (const d of inp.decisions) {
		const dec = d.decision as { step: string; effortChanged: boolean };
		steps.set(dec.step, (steps.get(dec.step) ?? 0) + 1);
		if (dec.effortChanged) effort += 1;
	}
	const off: Receipt["routingOff"] = [];
	for (const c of inp.calls.filter((x) => !x.subtask)) {
		const open = off.at(-1);
		if (c.routingOff && (!open || open.toCall !== null)) off.push({ fromCall: c.call, toCall: null });
		if (c.routingOff && open && open.toCall === null) continue;
		if (!c.routingOff && open && open.toCall === null) open.toCall = c.call - 1;
	}
	const n = inp.calls.length;
	const pinUsd = pinnedEstimate(inp);
	return {
		type: "receipt",
		ts: inp.ts,
		plugin: inp.plugin,
		policyVersion: inp.policyVersion,
		engine: inp.engine,
		basis: "list-price estimate, USD",
		calls: n,
		engineCalls: inp.engineCalls.length,
		subtasks: {
			count: inp.subtasks?.length ?? 0,
			calls: (inp.subtasks ?? []).reduce((a, x) => a + x.calls, 0),
			usd: (inp.subtasks ?? []).reduce((a, x) => a + x.usd, 0),
		},
		modelMix: [...byModel].map(([model, calls]) => ({ model, calls, share: n ? calls / n : 0 })),
		stepMix: [...steps].map(([step, calls]) => ({ step, calls })),
		cost: { ...all, engine: engine.total },
		cacheHitRate: promptTokens ? cachedTokens / promptTokens : null,
		switches: { model: modelSwitches, effort },
		breaches: inp.breaches.map((b) => ({ ...b })),
		pinnedToA: {
			model: inp.pinned?.id ?? "unknown",
			usd: pinUsd,
			differenceUsd: pinUsd === null ? null : pinUsd - all.total,
			method:
				`estimate: this run's per-call token counts priced at the pinned model (${inp.pinned?.id ?? "unknown"}, thinking on), cached tokens from its cache blocks (none on Gemini's free tier); ` +
				"it is not a run of configuration A (the pinned model would have taken its own path), the engine's calls are left out, " +
				"and thinking tokens that the pinned model would add to calls run with thinking off are not counted",
		},
		routingOff: off,
		unpricedModels: [...unpriced],
	};
}

const usd = (x: number | null) => (x === null ? "n/a" : `$${x.toFixed(4)}`);
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const short = (model: string) => model.replace(/^.*\//, "");

export function receiptText(r: Receipt): string {
	const lines = [
		`Router receipt (plugin ${r.plugin}, policy ${r.policyVersion ?? "none"}, engine ${r.engine ?? "none"}). All costs are list-price estimates in USD; the NVIDIA trial and Gemini's free tier charge $0.`,
		`Calls: ${r.calls}${r.engineCalls ? `, plus ${r.engineCalls} by the ${r.engine} engine` : ""}.`,
		`Model mix: ${r.modelMix.map((m) => `${short(m.model)} ${m.calls} (${pct(m.share)})`).join(", ") || "none"}.`,
	];
	if (r.subtasks.count) {
		lines.push(
			`Sub-tasks: ${r.subtasks.count} (${r.subtasks.calls} calls, ${usd(r.subtasks.usd)}), included in the calls and costs here.`,
		);
	}
	if (r.stepMix.length) lines.push(`Steps chosen: ${r.stepMix.map((s) => `${s.step} ${s.calls}`).join(", ")}.`);
	lines.push(
		`Estimated cost: ${usd(r.cost.total)} = cached input ${usd(r.cost.cachedInput)} + uncached input ${usd(r.cost.uncachedInput)} + output ${usd(r.cost.output)}` +
			(r.cost.engine ? ` (the engine's own calls: ${usd(r.cost.engine)})` : "") +
			".",
		`Cache hit rate: ${r.cacheHitRate === null ? "n/a" : pct(r.cacheHitRate)} of prompt tokens.`,
		`Switches: ${r.switches.model} model, ${r.switches.effort} thinking-only.`,
	);
	if (r.breaches.length) {
		const b = r.breaches.map((x) =>
			x.rule === "latency-target"
				? `latency-target after call ${x.afterCall} (median ${x.value.toFixed(1)} s > ${x.limit} s${x.clearedAfterCall !== undefined ? `, cleared after call ${x.clearedAfterCall}` : ""})`
				: `${x.rule} after call ${x.afterCall} (${usd(x.value)} ≥ ${usd(x.limit)})`,
		);
		lines.push(`Breaches: ${b.join("; ")}.`);
	} else {
		lines.push("Breaches: none.");
	}
	lines.push(
		`Pinned to A (${short(r.pinnedToA.model)}, thinking on), estimated: ${usd(r.pinnedToA.usd)}` +
			(r.pinnedToA.differenceUsd === null
				? "."
				: `; routing ${r.pinnedToA.differenceUsd >= 0 ? "saved" : "cost"} an estimated ${usd(Math.abs(r.pinnedToA.differenceUsd))}.`),
		`  (${r.pinnedToA.method}.)`,
	);
	if (r.routingOff.length) {
		lines.push(`Routing was off for calls ${r.routingOff.map((o) => `${o.fromCall}-${o.toCall ?? r.calls}`).join(", ")}.`);
	}
	if (r.unpricedModels.length) lines.push(`No list price for ${r.unpricedModels.join(", ")}: counted as $0.`);
	return lines.join("\n");
}

/** "Flash·on" from a step id like "flash-on". */
export function stepName(id: string): string {
	if (!id.includes("-")) return `${id.charAt(0).toUpperCase()}${id.slice(1)}`; // "fallback"
	const [m, t] = id.split("-");
	return `${m.charAt(0).toUpperCase()}${m.slice(1)}·${t}`;
}

/** One decision in plain words, for /route. */
export function decisionText(d: TraceRecord, pendingNext = false): string {
	const dec = d.decision as { step: string; model: string; switched: boolean; effortChanged: boolean };
	const adv = d.advice as { step: string; confidence: number; reasons: string[] };
	const est = d.estimates as {
		stay: { model: string; usd: number; cold: string | null } | null;
		switch: { model: string; usd: number } | null;
		payback: { withinCalls: number; stayTotal: number; switchTotal: number; pays: boolean } | null;
	};
	const refused = d.refused as { step: string; rule: string } | null;
	const blocked = (d.blocked as { rule: string; step: string }[] | undefined) ?? [];
	const change = dec.switched ? "switch model" : dec.effortChanged ? "change thinking only" : "stay";
	const head = `${d.id} ${pendingNext ? `(for the next call, ${d.call})` : `call ${d.call}`}: ${stepName(dec.step)} (${short(dec.model)}, thinking ${dec.step.endsWith("-on") ? "on" : dec.step.endsWith("-off") ? "off" : "unchanged"}), ${change}. Rule: ${d.rule}.`;
	const parts = [head];
	parts.push(
		`  The ${d.engine} engine ${d.consulted ? "advised" : "had advised"} ${stepName(adv.step)} (confidence ${adv.confidence}): ${adv.reasons.join("; ") || "no reason given"}.`,
	);
	if (refused) parts.push(`  ${stepName(refused.step)} was refused by ${refused.rule}.`);
	const fb = d.fallback as { from: string; rule: string; reason: string } | null | undefined;
	if (fb) parts.push(`  Fallback: ${fb.reason} (the decision was ${stepName(fb.from)} by ${fb.rule}).`);
	for (const b of blocked) parts.push(`  ${stepName(b.step)} was held back by ${b.rule}.`);
	if (est?.stay || est?.switch) {
		const s = est.stay ? `stay on ${short(est.stay.model)} ${usd(est.stay.usd)}${est.stay.cold ? ` (cache cold: ${est.stay.cold})` : ""}` : "stay: n/a";
		const w = est.switch ? `switch to ${short(est.switch.model)} ${usd(est.switch.usd)}` : "switch: n/a";
		const pb = est.payback
			? `; over ${est.payback.withinCalls} calls ${usd(est.payback.stayTotal)} vs ${usd(est.payback.switchTotal)}, a switch ${est.payback.pays ? "pays back" : "does not pay back"}`
			: "";
		parts.push(`  Next call, list-price estimate: ${s} vs ${w}${pb}.`);
	} else {
		parts.push("  No stay vs switch estimate (first call, or no list price).");
	}
	return parts.join("\n");
}
