// Sub-task runner (ticket 10), adapted from Pi's sub-agent example
// (examples/extensions/subagent/index.ts in @earendil-works/pi-coding-agent 1.8.0): one child Pi
// process in print mode, JSON output, no session, the spec as its prompt, on the model and thinking
// level the routing core decided. The child loads this plugin too (and nothing else), so it is
// routed, rate-limited on the same budget files and traced. One child at a time. No Pi imports.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import type { Usage } from "./core/router.ts";

/** Runs one job at a time, in call order. A failed job does not block the next. */
export function serialQueue(): <T>(job: () => Promise<T>) => Promise<T> {
	let tail: Promise<unknown> = Promise.resolve();
	return <T>(job: () => Promise<T>): Promise<T> => {
		const run = tail.then(job, job);
		tail = run.catch(() => undefined);
		return run;
	};
}

/** An assistant message from the child's JSON stream, as Pi reports it (its usage has cost too). */
export interface ChildMessage {
	provider: string;
	model: string;
	usage: Usage & Record<string, unknown>;
	stopReason?: string;
	errorMessage?: string;
	content?: { type: string; text?: string }[];
}

export interface ChildResult {
	status: "completed" | "failed" | "aborted";
	/** Answered calls, in order. */
	calls: ChildMessage[];
	/** Failed attempts (stopReason "error"), which Pi retried. */
	failed: ChildMessage[];
	/** The child's last assistant text: what goes back to the parent. */
	finalText: string;
	error?: string;
	/** The child was stopped at the call cap. */
	capped: boolean;
}

export interface ChildOptions {
	cwd: string;
	provider: string;
	model: string;
	/** Pi's thinking level: "off" or "medium". */
	thinking: string;
	prompt: string;
	/** The plugin's entry file, loaded into the child with -e. */
	extension: string;
	env: NodeJS.ProcessEnv;
	/** Stop the child after this many answered calls. */
	maxCalls: number;
	signal?: AbortSignal;
}

/** How to start Pi again: the same runtime and script as this process (as the sub-agent example does). */
function piInvocation(args: string[]): { command: string; args: string[] } {
	const script = process.argv[1];
	if (script && existsSync(script)) return { command: process.execPath, args: [script, ...args] };
	const exec = basename(process.execPath).toLowerCase();
	if (!/^(node|bun)(\.exe)?$/.test(exec)) return { command: process.execPath, args };
	return { command: "pi", args };
}

export function childArgs(o: Pick<ChildOptions, "provider" | "model" | "thinking" | "extension" | "prompt">): string[] {
	return [
		"--mode", "json", "-p", "--no-session",
		"--provider", o.provider, "--model", o.model, "--thinking", o.thinking,
		// Only this plugin: no discovered extensions, so the child is the same agent plus routing.
		"--no-extensions", "-e", o.extension,
		o.prompt,
	];
}

const lastText = (m: ChildMessage): string =>
	(m.content ?? []).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n").trim();

export function runChild(o: ChildOptions): Promise<ChildResult> {
	return new Promise((resolve) => {
		const calls: ChildMessage[] = [];
		const failed: ChildMessage[] = [];
		let finalText = "";
		let stderr = "";
		let capped = false;
		let aborted = false;
		let buffer = "";
		const inv = piInvocation(childArgs(o));
		const proc = spawn(inv.command, inv.args, { cwd: o.cwd, env: o.env, shell: false, stdio: ["ignore", "pipe", "pipe"] });
		const stop = () => {
			if (proc.exitCode !== null || proc.signalCode !== null) return;
			proc.kill("SIGTERM");
			setTimeout(() => proc.exitCode === null && proc.signalCode === null && proc.kill("SIGKILL"), 5000).unref();
		};
		const line = (l: string) => {
			if (!l.trim()) return;
			let ev: any;
			try {
				ev = JSON.parse(l);
			} catch {
				return;
			}
			if (ev?.type !== "message_end" || ev.message?.role !== "assistant") return;
			const m = ev.message as ChildMessage;
			if (m.stopReason === "error") {
				failed.push(m);
				return;
			}
			calls.push(m);
			const t = lastText(m);
			if (t) finalText = t;
			if (calls.length >= o.maxCalls && !capped) {
				capped = true;
				stop();
			}
		};
		proc.stdout.on("data", (d) => {
			const lines = (buffer + d.toString()).split("\n");
			buffer = lines.pop() ?? "";
			for (const l of lines) line(l);
		});
		proc.stderr.on("data", (d) => {
			stderr = (stderr + d.toString()).slice(-4000);
		});
		const onAbort = () => {
			aborted = true;
			stop();
		};
		if (o.signal?.aborted) onAbort();
		else o.signal?.addEventListener("abort", onAbort, { once: true });
		const done = (r: ChildResult) => {
			o.signal?.removeEventListener("abort", onAbort);
			resolve(r);
		};
		proc.on("error", (e) => done({ status: "failed", calls, failed, finalText, capped, error: `could not start the child: ${e.message}` }));
		proc.on("close", (code, sig) => {
			if (buffer.trim()) line(buffer);
			if (aborted) return done({ status: "aborted", calls, failed, finalText, capped, error: "the parent aborted the sub-task" });
			if (capped) {
				return done({ status: "failed", calls, failed, finalText, capped, error: `stopped at the sub-task call cap (${o.maxCalls} calls)` });
			}
			if (code !== 0 || sig) {
				const why = sig ? `signal ${sig}` : `exit code ${code}`;
				return done({ status: "failed", calls, failed, finalText, capped, error: `the child ended with ${why}: ${stderr.trim().slice(-500)}` });
			}
			done({ status: "completed", calls, failed, finalText, capped });
		});
	});
}

/** The child's engine calls (the judge's), read from its trace: they are not in its message stream. */
export function engineCallsIn(traceFile: string): { model: string; usage: Usage | null }[] {
	try {
		return readFileSync(traceFile, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l))
			.filter((r) => r.type === "engine_call")
			.map((r) => ({ model: r.model, usage: r.usage ?? null }));
	} catch {
		return [];
	}
}
