// Throwaway Pi extension for the model-switch experiment (branch prototype/model-switch-experiment).
// Not the plugin. It changes model / thinking level / compacts on a fixed schedule and logs, per LLM
// call, the request it sent (no prompt text) and the usage Pi recorded, so we can see:
//   1. whether pi.setModel() from turn_end takes effect at the next call,
//   2. whether a thinking-level-only change keeps the provider's prompt cache,
//   3. what a switch away and back does to the cache,
//   4. what compaction does to the cache,
//   5. whether setModel() inside the `context` hook (just before a request is built) changes that request.
// Output: one JSON object per line in $EXP_LOG (default /logs/exp.jsonl).
import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";

const LOG = process.env.EXP_LOG ?? "/logs/exp.jsonl";
const LIGHTNING = ["nvidia", "nvidia/nemotron-3.5-lightning-30b-a3b"] as const;
const ULTRA = ["nvidia", "nvidia/nemotron-3-ultra-550b-a55b"] as const;
const GEMINI = ["google", "gemini-3.5-flash-lite"] as const;

// Action applied at turn_end of call N (1-based), so it should affect call N+1.
type Action =
	| { kind: "thinking"; level: string }
	| { kind: "model"; to: readonly [string, string] }
	| { kind: "compact" };
// Compaction is not scheduled here: ctx.compact() aborts the running turn (run 1). Pi's own threshold
// compaction (agent/settings.json: reserveTokens 112000 => at ~16K context tokens) fires instead.
const VARIANT = process.env.EXP_VARIANT ?? "run2";
// run3: NVIDIA -> Gemini with a placeholder thought signature, then a late switch back inside `context`.
const RUN3_AT_TURN_END: Record<number, Action> = { 3: { kind: "model", to: GEMINI } };
const RUN3_IN_CONTEXT_HOOK: Record<number, readonly [string, string]> = { 7: LIGHTNING };
// Fix tried in run3 (run 2 got HTTP 400 "Function call is missing a thought_signature"): Pi strips
// signatures from tool calls made by another model, so add a placeholder to unsigned functionCall parts.
const PLACEHOLDER_SIGNATURE = VARIANT === "run3" ? "skip_thought_signature_validator" : null;
const RUN2_AT_TURN_END: Record<number, Action> = {
	3: { kind: "thinking", level: "off" }, // effort-only change: enable_thinking true -> false on the wire
	5: { kind: "thinking", level: "medium" }, // and back on
	7: { kind: "model", to: ULTRA }, // switch away
	10: { kind: "model", to: LIGHTNING }, // switch back: is Lightning's cache still warm?
	15: { kind: "model", to: GEMINI }, // switch to the second provider
};
// Late switch: applied inside the `context` hook of call N, i.e. after the turn started.
const RUN2_IN_CONTEXT_HOOK: Record<number, readonly [string, string]> = {
	18: LIGHTNING,
};
const AT_TURN_END = VARIANT === "run3" ? RUN3_AT_TURN_END : RUN2_AT_TURN_END;
const IN_CONTEXT_HOOK = VARIANT === "run3" ? RUN3_IN_CONTEXT_HOOK : RUN2_IN_CONTEXT_HOOK;

const log = (rec: Record<string, unknown>) =>
	appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), ...rec }) + "\n");
const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v ?? null)).digest("hex").slice(0, 12);

export default function (pi: any) {
	let call = 0; // number of the request about to be sent / just answered

	const setModel = async (ctx: any, [prov, id]: readonly [string, string], where: string) => {
		const m = ctx.modelRegistry.find(prov, id);
		const ok = m ? await pi.setModel(m) : false;
		log({ ev: "action", where, call, kind: "model", to: `${prov}/${id}`, ok });
	};

	pi.on("turn_start", () => {
		call += 1;
	});

	pi.on("context", async (_event: any, ctx: any) => {
		const to = IN_CONTEXT_HOOK[call];
		if (to) await setModel(ctx, to, "context-hook");
	});

	pi.on("model_select", (e: any) => {
		log({ ev: "model_select", call, from: e.previousModel?.id, to: e.model?.id, source: e.source });
	});
	pi.on("thinking_level_select", (e: any) => {
		log({ ev: "thinking_level_select", call, from: e.previousLevel, to: e.level });
	});

	pi.on("before_provider_request", (event: any, ctx: any) => {
		const p = event.payload ?? {};
		let patched = 0;
		if (PLACEHOLDER_SIGNATURE && Array.isArray(p.contents)) {
			for (const c of p.contents)
				for (const part of c.parts ?? [])
					if (part.functionCall && !part.thoughtSignature) {
						part.thoughtSignature = PLACEHOLDER_SIGNATURE;
						patched++;
					}
		}
		// Prompt parts, hashed (no text logged): system/first message, tools, history without last msg.
		const msgs = p.messages ?? p.contents ?? [];
		const sys = p.systemInstruction ?? (msgs[0]?.role === "system" || msgs[0]?.role === "developer" ? msgs[0] : null);
		const knobs: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(p)) {
			if (!["messages", "contents", "tools", "systemInstruction"].includes(k)) knobs[k] = v;
		}
		log({
			ev: "request",
			call,
			ctxModel: `${ctx.model?.provider}/${ctx.model?.id}`,
			thinkingLevel: pi.getThinkingLevel(),
			payloadModel: p.model ?? null,
			knobs,
			nMessages: msgs.length,
			payloadChars: JSON.stringify(p).length,
			patchedSignatures: patched,
			hashSystem: sha(sys),
			hashTools: sha(p.tools),
			hashHistoryButLast: sha(msgs.slice(0, -1)),
			hashFirst3: sha(msgs.slice(0, 3)),
		});
		return patched ? p : undefined;
	});

	pi.on("message_end", (event: any) => {
		const m = event.message;
		if (m?.role !== "assistant") return;
		log({
			ev: "response",
			call,
			provider: m.provider,
			model: m.model,
			api: m.api,
			stopReason: m.stopReason,
			usage: m.usage,
			toolCalls: (m.content ?? []).filter((c: any) => c.type === "toolCall").length,
			hasThinking: (m.content ?? []).some((c: any) => c.type === "thinking"),
		});
	});

	pi.on("session_before_compact", (e: any, ctx: any) => {
		log({ ev: "session_before_compact", call, reason: e?.reason, model: ctx.model?.id, contextTokens: ctx.getContextUsage?.()?.tokens ?? null });
	});
	pi.on("session_compact", (e: any, ctx: any) => {
		const c = e?.compactionEntry ?? e?.entry ?? {};
		log({ ev: "session_compact", call, keys: Object.keys(e ?? {}), tokensBefore: c.tokensBefore ?? null, summaryChars: c.summary?.length ?? null, contextTokensAfter: ctx.getContextUsage?.()?.tokens ?? null });
	});

	pi.on("turn_end", async (_event: any, ctx: any) => {
		const usage = ctx.getContextUsage?.();
		log({ ev: "turn_end", call, contextTokens: usage?.tokens ?? null });
		const a = AT_TURN_END[call];
		if (!a) return;
		if (a.kind === "thinking") {
			pi.setThinkingLevel(a.level);
			log({ ev: "action", where: "turn_end", call, kind: "thinking", to: a.level, now: pi.getThinkingLevel() });
		} else if (a.kind === "model") {
			await setModel(ctx, a.to, "turn_end");
		} else {
			log({ ev: "action", where: "turn_end", call, kind: "compact" });
			ctx.compact({
				onComplete: (r: any) => log({ ev: "compact_done", call, tokensBefore: r?.tokensBefore ?? null }),
				onError: (err: any) => log({ ev: "compact_error", call, error: String(err?.message ?? err) }),
			});
		}
	});
}
