// Thin Pi adapter: maps Pi events to core events, and core commands to Pi calls. No routing logic here.
// Switches are applied at turn_end (ADR 0002), so they reach the very next request.
//
// Environment:
//   ROUTER_ROUTING=off      the off switch for a whole run (configurations A and B): no routing, Pi stays
//                           on the model it was started with, rate limit and receipt only. /route on
//                           still turns routing on.
//   ROUTER_ENGINE=judge     use the judge engine (LLM on Lightning) instead of the rules engine
//   ROUTER_TRACE_FILE       where decision records go (Harbor: /logs/agent/router/trace.jsonl)
//   ROUTER_POLICY_FILE      policy to load (default: policy.yaml next to this plugin)
//   ROUTER_PRICES_FILE      list prices (default: prices.json next to this plugin)
//   ROUTER_RECEIPT_FILE     receipt (JSON; a .txt with the same text goes next to it). Default: next to
//                           the trace file, "trace" renamed "receipt" (Harbor: /logs/agent/router/receipt.json)
//   ROUTER_RATE_FILE        the request budget shared by every Pi process on the NVIDIA key (ticket 08).
//                           Default: rate-budget-nvidia.json next to the trace file. Set for this
//                           process so that child processes (sub-tasks) inherit it.
//   ROUTER_FALLBACK_RATE_FILE the fallback model's own budget (ticket 09). Default:
//                           rate-budget-google.json next to the trace file. Inherited the same way.
//                           A model with its own budget in the policy (Flash-Lite) uses
//                           rate-budget-<name>.json in the folder of ROUTER_RATE_FILE.
//   ROUTER_FORCE_FALLBACK_AFTER=<n>  container check only: after call n, act as if the current model
//                           had refused for the whole retry time and fall back.
//   ROUTER_SUBTASK          set by the plugin for a sub-task's child process only (ticket 10): the
//                           parent's decision and the floors the child inherits (JSON). A child has no
//                           delegate tool (one level of sub-tasks).
//
// Tool: delegate (ticket 10), registered when routing is on at load (Best, Judge), so that A and B
// stay plain Pi. It hands a spec to a child Pi process (subtask-runner.ts), one at a time; the
// child's trace is trace-subtask-<id>.jsonl next to this one, and its usage is added to this
// session with pi.appendUsage.
//
// The Gemini models (Flash-Lite on the ladder, the fallback) are Pi's built-in "google" provider:
// GEMINI_API_KEY must be in Pi's environment, or setModel refuses them (an "error" record says so).
//
// Command: /route (the last five decisions), /route off (pinned model, no routing), /route on.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { createRouter, rulesEngine, type Command, type CoreEvent, type Engine, type StepResult, type SubtaskSeed, type TraceRecord } from "./core/router.ts";
import { loadPolicy } from "./core/policy.ts";
import { engineCallsIn, runChild, serialQueue } from "./subtask-runner.ts";
import { createJudgeEngine } from "./core/judge.ts";
import { fileBudget } from "./rate-file.ts";

const here = dirname(fileURLToPath(import.meta.url));
const PINNED = { provider: "google", id: "gemini-3.5-flash-lite" };
const JUDGE_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";
const NVIDIA_URL = "https://integrate.api.nvidia.com/v1";
const THINKING_ON = "medium";

function traceFile(): string {
	if (process.env.ROUTER_TRACE_FILE) return process.env.ROUTER_TRACE_FILE;
	const base = process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? ".", ".pi", "agent");
	return join(base, "router", `trace-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
}

export interface JudgeAuth {
	baseUrl: string;
	apiKey: string;
	headers: Record<string, string>;
}

/**
 * The judge calls Lightning directly (OpenAI-compatible chat API), thinking off, 60 s timeout.
 * Key, headers and URL come from Pi's own model registry (`auth()`), the same ones Pi uses for
 * Lightning: under Harbor the key is not in the plugin's environment.
 */
function nvidiaJudge(auth: () => Promise<JudgeAuth>): Engine {
	return createJudgeEngine({
		model: JUDGE_MODEL,
		async complete(system, user) {
			const a = await auth();
			const res = await fetch(`${a.baseUrl.replace(/\/$/, "")}/chat/completions`, {
				method: "POST",
				headers: { ...a.headers, "content-type": "application/json", authorization: `Bearer ${a.apiKey}` },
				body: JSON.stringify({
					model: JUDGE_MODEL,
					messages: [
						{ role: "system", content: system },
						{ role: "user", content: user },
					],
					max_tokens: 200,
					temperature: 0,
					chat_template_kwargs: { enable_thinking: false },
				}),
				signal: AbortSignal.timeout(60_000),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
			const body: any = await res.json();
			const u = body.usage ?? {};
			const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
			return {
				text: body.choices?.[0]?.message?.content ?? "",
				usage: {
					input: (u.prompt_tokens ?? 0) - cached,
					output: u.completion_tokens ?? 0,
					cacheRead: cached,
					cacheWrite: 0,
				},
			};
		},
	});
}

export default function routerExtension(pi: any): void {
	const policyPath = process.env.ROUTER_POLICY_FILE ?? join(here, "..", "policy.yaml");
	let policyText = "";
	try {
		policyText = readFileSync(policyPath, "utf8");
	} catch (e) {
		policyText = ""; // the core reports the error and pins
	}
	const routing = process.env.ROUTER_ROUTING !== "off";
	let prices = {};
	try {
		prices = JSON.parse(readFileSync(process.env.ROUTER_PRICES_FILE ?? join(here, "..", "prices.json"), "utf8")).models ?? {};
	} catch {
		prices = {}; // unpriced: estimates are null and payback never refuses; the trace shows it
	}
	let lastCtx: any = null; // the latest Pi context, for the judge's auth lookup
	async function judgeAuth(): Promise<JudgeAuth> {
		const reg = lastCtx?.modelRegistry;
		const current = lastCtx?.model?.provider;
		const model =
			(current ? reg?.find(current, JUDGE_MODEL) : undefined) ?? reg?.getAll().find((m: any) => m.id === JUDGE_MODEL);
		if (!model) throw new Error(`${JUDGE_MODEL} is not in Pi's model registry`);
		const r = await reg.getApiKeyAndHeaders(model);
		const apiKey = r?.ok ? r.apiKey : undefined;
		if (!apiKey) throw new Error(`no API key for ${model.provider}/${JUDGE_MODEL}`);
		return { baseUrl: r.baseUrl ?? model.baseUrl ?? NVIDIA_URL, apiKey, headers: { ...(r.headers ?? {}) } };
	}
	const engine = process.env.ROUTER_ENGINE === "judge" ? nvidiaJudge(judgeAuth) : rulesEngine;
	const file = traceFile();
	const rateFile = (process.env.ROUTER_RATE_FILE ??= join(dirname(file), "rate-budget-nvidia.json"));
	const budget = fileBudget(rateFile);
	const fallbackRateFile = (process.env.ROUTER_FALLBACK_RATE_FILE ??= join(dirname(file), "rate-budget-google.json"));
	const forced = Number(process.env.ROUTER_FORCE_FALLBACK_AFTER);
	let seed: SubtaskSeed | undefined;
	if (process.env.ROUTER_SUBTASK) {
		try {
			seed = JSON.parse(process.env.ROUTER_SUBTASK);
		} catch {
			seed = undefined; // a broken seed: the child routes as a new task (start-step)
		}
	}
	const router = createRouter({
		policyText,
		fallbackPinned: PINNED,
		routing,
		engine,
		prices,
		budget,
		fallbackBudget: fileBudget(fallbackRateFile),
		budgetFor: (name) => fileBudget(join(dirname(rateFile), `rate-budget-${name}.json`)),
		forceFallbackAfterCall: Number.isInteger(forced) && forced > 0 ? forced : undefined,
		subtask: seed,
	});
	let startProvider: string | null = null; // the provider Pi started the session on (Harbor: harbor-endpoint)
	let respondedAt: number | undefined; // when the last assistant message ended
	let compactReason: string | null = null;
	let ended = false; // the receipt for the current run is written
	mkdirSync(dirname(file), { recursive: true });
	const write = (records: TraceRecord[]) => {
		for (const r of records) appendFileSync(file, JSON.stringify(r) + "\n");
	};
	const receiptFile =
		process.env.ROUTER_RECEIPT_FILE ?? join(dirname(file), basename(file).replace(/^trace/, "receipt").replace(/\.jsonl$/, "") + ".json");

	/** To the engineer: Pi's UI when there is one, otherwise stderr (Harbor's print mode keeps stdout). */
	function show(text: string, ctx: any): void {
		if (ctx?.hasUI && ctx.ui?.notify) ctx.ui.notify(text, "info");
		else process.stderr.write(`[router] ${text.replace(/\n/g, "\n[router] ")}\n`);
	}

	async function apply(commands: Command[], ctx: any): Promise<void> {
		for (const c of commands) {
			if (c.type === "wait") {
				await new Promise((resolve) => setTimeout(resolve, c.ms));
				continue;
			}
			if (c.type === "sign_tool_calls") continue; // applied to the payload in before_provider_request
			if (c.type === "set_thinking") {
				// "on" is Pi's medium level: it is what configuration A runs (Harbor --thinking medium).
				// On NVIDIA only on/off reaches the wire (chat_template_kwargs.enable_thinking).
				pi.setThinkingLevel(c.on ? THINKING_ON : "off");
				continue;
			}
			// Every registry entry with this id, tried in turn until Pi accepts one: first under the provider
			// running now, then under the provider the session started on (Harbor: "harbor-endpoint", our
			// models.json with the thinking switch and prices), then the policy's provider, then any other.
			// Pi's built-in "nvidia" provider has the same ids but no key in the container, so setModel
			// refuses it; after a step up to Gemini the current provider is "google", which has no
			// Lightning, so the start provider is what brings the session back (0.11.0 tuning, isort-2491).
			startProvider ??= ctx.model?.provider ?? null;
			const order = [ctx.model?.provider, startProvider, c.provider].filter((x): x is string => typeof x === "string");
			const all: any[] = ctx.modelRegistry.getAll().filter((m: any) => m.id === c.id);
			const candidates = [...order.map((pr) => all.find((m) => m.provider === pr)), ...all].filter(
				(m, i, xs) => m && xs.indexOf(m) === i,
			);
			let ok = false;
			const tried: string[] = [];
			for (const model of candidates) {
				tried.push(model.provider);
				if (await pi.setModel(model)) {
					ok = true;
					break;
				}
			}
			if (!ok) {
				write([{ type: "error", ts: new Date().toISOString(), what: "set_model failed", model: c.id, providersTried: tried }]);
			}
		}
	}

	async function step(e: CoreEvent, ctx: any): Promise<StepResult> {
		lastCtx = ctx;
		const out = await router.handle(e);
		write(out.records);
		await apply(out.commands, ctx);
		const receipt = out.records.find((r) => r.type === "receipt");
		if (receipt) {
			// Each task's end rewrites it: it covers the session so far.
			mkdirSync(dirname(receiptFile), { recursive: true });
			writeFileSync(receiptFile, JSON.stringify(receipt, null, 2) + "\n");
			writeFileSync(receiptFile.replace(/\.json$/, "") + ".txt", (out.text ?? "") + "\n");
		}
		if (out.text) show(out.text, ctx);
		return out;
	}

	// Sub-tasks (ticket 10): one child at a time, whatever Pi's parallel tool execution does.
	const oneAtATime = serialQueue();
	let maxCalls = 30;
	try {
		maxCalls = loadPolicy(policyText).rules.subtask.maxCalls;
	} catch {
		// the core reports the policy error; the default cap stands
	}
	if (routing && !seed) {
		const listOrText = (description: string) => Type.Union([Type.String(), Type.Array(Type.String())], { description });
		pi.registerTool({
			name: "delegate",
			label: "Delegate",
			description:
				"Hand a self-contained piece of work to a fresh agent that does not see this conversation, only the spec you write. " +
				"It works in the same repository and returns its final report. Every field is required and must not be empty. " +
				"Sub-tasks run one at a time.",
			promptSnippet: "Hand a self-contained piece of work, with a written spec, to a fresh agent",
			promptGuidelines: [
				"Use delegate for a self-contained piece of work (say, writing a test, or checking one module) whose spec you can write in full; the delegate agent knows only what the spec says.",
			],
			parameters: Type.Object({
				goal: Type.String({ description: "What the sub-task must achieve" }),
				relevant_files: listOrText("Files the sub-task should read or change, relative to the repository root"),
				facts: listOrText("Facts already established, so the sub-task does not rediscover them"),
				constraints: listOrText("What it must not do or change"),
				done_when: Type.String({ description: "How the sub-task knows it is done (say, a test command that passes)" }),
			}),
			async execute(_id: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: any, ctx: any) {
				return oneAtATime(() => delegate(params ?? {}, signal, onUpdate, ctx));
			},
		});
		// A refused spec or a failed child is an error result for the agent.
		pi.on("tool_result", (e: any) => {
			if (e.toolName === "delegate" && e.details?.isError) return { isError: true };
		});
	}

	async function delegate(spec: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: any, ctx: any) {
		const start = await step({ type: "subtask_start", now: Date.now(), spec }, ctx);
		const s = start.subtask;
		if (!s || !s.ok) {
			return { content: [{ type: "text", text: start.text ?? "delegate refused" }], details: { isError: true, missing: s?.ok === false ? s.missing : [] } };
		}
		// The child's model, under the provider the session uses now (Harbor: harbor-endpoint).
		const reg = ctx.modelRegistry;
		const cur = ctx.model?.provider;
		const model =
			(cur ? reg?.find(cur, s.model.id) : undefined) ?? reg?.find(s.model.provider, s.model.id) ?? reg?.getAll().find((m: any) => m.id === s.model.id);
		const childTrace = join(dirname(file), basename(file).replace(/\.jsonl$/, "") + `-subtask-${s.id}.jsonl`);
		const env: NodeJS.ProcessEnv = { ...process.env, ROUTER_TRACE_FILE: childTrace, ROUTER_SUBTASK: JSON.stringify(s.seed) };
		delete env.ROUTER_RECEIPT_FILE; // the child's receipt goes next to its own trace
		delete env.ROUTER_FORCE_FALLBACK_AFTER;
		onUpdate?.({ content: [{ type: "text", text: `sub-task ${s.id} running on ${s.model.id}, thinking ${s.thinking ? "on" : "off"}` }], details: {} });
		const r = await runChild({
			cwd: ctx.cwd ?? process.cwd(),
			provider: model?.provider ?? s.model.provider,
			model: s.model.id,
			thinking: s.thinking ? THINKING_ON : "off",
			prompt: s.prompt,
			extension: join(here, "..", "index.ts"),
			env,
			maxCalls,
			signal,
		});
		// The child's calls in this session's totals (Pi's footer, /session) as well as the router's.
		for (const m of [...r.calls, ...r.failed]) {
			if (!m.usage) continue;
			try {
				pi.appendUsage({ kind: "subtask", provider: m.provider, model: m.model, usage: m.usage, note: s.id });
			} catch (e) {
				write([{ type: "error", ts: new Date().toISOString(), what: "appendUsage failed", subtask: s.id, error: String((e as Error)?.message ?? e) }]);
			}
		}
		const norm = (m: { model: string; usage: any }) => ({
			model: m.model,
			usage: m.usage ? { input: m.usage.input ?? 0, output: m.usage.output ?? 0, cacheRead: m.usage.cacheRead ?? 0, cacheWrite: m.usage.cacheWrite ?? 0 } : null,
		});
		await step(
			{
				type: "subtask_end",
				now: Date.now(),
				id: s.id,
				status: r.status,
				calls: r.calls.map(norm),
				failedAttempts: r.failed.map(norm),
				engineCalls: engineCallsIn(childTrace),
				error: r.error,
				outputChars: r.finalText.length,
				trace: basename(childTrace),
			},
			ctx,
		);
		const report = r.finalText.length > 50_000 ? r.finalText.slice(0, 50_000) + "\n[report cut at 50,000 characters]" : r.finalText;
		const text =
			r.status === "completed"
				? report || "(the sub-task ended without a report)"
				: `The sub-task ${r.status}: ${r.error ?? "no reason given"}.${report ? `\nIts last report:\n${report}` : ""}`;
		return { content: [{ type: "text", text }], details: { isError: r.status !== "completed", subtask: s.id, calls: r.calls.length } };
	}

	pi.registerCommand("route", {
		description: "Router: the last five decisions; /route off returns to the pinned model, /route on resumes",
		getArgumentCompletions: (prefix: string) =>
			["off", "on", "status"].filter((a) => a.startsWith(prefix.trim())).map((a) => ({ value: a, label: a })),
		handler: async (args: string, ctx: any) => {
			await step({ type: "route", now: Date.now(), args: args ?? "" }, ctx);
		},
	});

	pi.on("session_start", async (_e: any, ctx: any) => {
		startProvider ??= ctx?.model?.provider ?? null;
		await step({ type: "session_start", now: Date.now() }, ctx);
	});

	// The task arrives: the first decision (and the judge's one call) happens here, before call 1.
	pi.on("before_agent_start", async (e: any, ctx: any) => {
		lastCtx = ctx;
		const taskText = e.messageType === "user" ? String(e.prompt ?? "") : "";
		await step({ type: "task_start", now: Date.now(), taskText, root: ctx.cwd ?? process.cwd() }, ctx);
		return undefined; // system prompt unchanged
	});

	// Last hook before a request is sent (retries included): the rate limit holds the request here.
	pi.on("before_provider_request", async (e: any, ctx: any) => {
		const p = e.payload ?? {};
		// NVIDIA: chat_template_kwargs.enable_thinking. Gemini (Pi's google provider): config.thinkingConfig,
		// with includeThoughts: true when on, and a zero budget or the lowest level when off.
		const flag = p.chat_template_kwargs?.enable_thinking;
		const gemini = p.config?.thinkingConfig ?? p.generationConfig?.thinkingConfig;
		const thinking = typeof flag === "boolean" ? flag : gemini && typeof gemini === "object" ? gemini.includeThoughts === true : null;
		const sent = { model: typeof p.model === "string" ? p.model : null, thinking };
		let promptChars = 0;
		try {
			promptChars = JSON.stringify(p).length;
		} catch {
			// not serialisable: the estimate falls back to the last call's size
		}
		const target = typeof ctx?.model?.id === "string" ? ctx.model.id : null;
		const out = await step({ type: "before_request", now: Date.now(), sent, target, promptChars }, ctx);
		const sign = out.commands.find((c) => c.type === "sign_tool_calls");
		// Requests to Google with routing on (the core issues the command then and never otherwise): Pi
		// drops other models' thought signatures, and Gemini rejects unsigned function calls with HTTP
		// 400. Only calls without a signature get the placeholder; Gemini's own are kept.
		if (!sign || sign.type !== "sign_tool_calls" || !Array.isArray(p.contents)) return undefined; // payload unchanged
		let signed = 0;
		for (const c of p.contents) {
			for (const part of c?.parts ?? []) {
				if (part?.functionCall && !part.thoughtSignature) {
					part.thoughtSignature = sign.signature;
					signed += 1;
				}
			}
		}
		if (!signed) return undefined;
		write([{ type: "signature_placeholder", ts: new Date().toISOString(), model: sent.model ?? target, functionCalls: signed }]);
		return p;
	});

	// A 429 starts a back-off that every process on the budget honours; Pi then retries.
	pi.on("after_provider_response", async (e: any, ctx: any) => {
		const h = e.headers ?? {};
		const ra = h["retry-after"] ?? h["Retry-After"];
		let retryAfterMs: number | null = null;
		if (ra !== undefined) {
			const secs = Number(ra);
			retryAfterMs = Number.isFinite(secs) ? secs * 1000 : Math.max(0, Date.parse(String(ra)) - Date.now()) || null;
		}
		await step({ type: "provider_response", now: Date.now(), status: Number(e.status), retryAfterMs }, ctx);
	});

	pi.on("message_end", (e: any) => {
		if (e.message?.role === "assistant") respondedAt = Date.now();
	});

	// Pi's own compaction (the plugin never starts one): the cache is gone, so the core re-decides.
	pi.on("session_before_compact", (e: any) => {
		compactReason = e?.reason ?? null;
		return undefined; // never cancel or replace Pi's compaction
	});
	pi.on("session_compact", async (e: any, ctx: any) => {
		const entry = e?.compactionEntry ?? e?.entry ?? {};
		await step({ type: "compaction", now: Date.now(), reason: compactReason, tokensBefore: entry.tokensBefore ?? null }, ctx);
		compactReason = null;
	});

	pi.on("turn_end", async (e: any, ctx: any) => {
		const m = e.message ?? {};
		const isAssistant = m.role === "assistant";
		ended = false;
		const argsById = new Map<string, any>();
		for (const c of isAssistant ? (m.content ?? []) : []) if (c?.type === "toolCall") argsById.set(c.id, c.arguments ?? {});
		await step(
			{
				type: "turn_end",
				now: Date.now(),
				respondedAt,
				served: isAssistant && m.model ? { provider: m.provider, id: m.model } : null,
				usage: isAssistant && m.usage ? m.usage : null,
				stopReason: isAssistant ? (m.stopReason ?? null) : null,
				errorMessage: isAssistant && typeof m.errorMessage === "string" ? m.errorMessage : undefined,
				tools: (e.toolResults ?? []).map((t: any) => {
					// The tool's arguments are on the assistant message's tool call with the same id.
					const args = argsById.get(t.toolCallId) ?? {};
					const path = typeof args.path === "string" ? args.path : typeof args.file_path === "string" ? args.file_path : undefined;
					const command = typeof args.command === "string" ? args.command : undefined;
					// S1 reads a test run's summary from the end of its output; S2 reads the edit's patch.
					const text = (t.content ?? []).filter((c: any) => c?.type === "text").map((c: any) => c.text).join("\n");
					const output = command !== undefined ? text.slice(-4000) : undefined;
					const patch = typeof t.details?.patch === "string" ? t.details.patch : undefined;
					return { tool: t.toolName, isError: !!t.isError, path, command, output, patch };
				}),
			},
			ctx,
		);
	});

	// The receipt: at agent_end, unless the run ended on an error Pi may retry (a 429); then at
	// agent_settled, which Pi fires once no retry, compaction or follow-up is left.
	pi.on("agent_end", async (e: any, ctx: any) => {
		const last = [...(e.messages ?? [])].reverse().find((m: any) => m?.role === "assistant");
		if (last?.stopReason === "error" || ended) return;
		ended = true;
		await step({ type: "agent_end", now: Date.now() }, ctx);
	});
	pi.on("agent_settled", async (_e: any, ctx: any) => {
		if (ended) return;
		ended = true;
		await step({ type: "agent_end", now: Date.now() }, ctx);
	});
}
