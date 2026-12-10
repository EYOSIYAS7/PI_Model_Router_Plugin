// Signal-floor evidence from the run itself. Part of the routing core: no Pi imports.
// S1 needs to know which shell commands are test runs and whether they failed; S2 needs the line
// ranges an edit changed. Both are read from what Pi already reports: the command's text, its exit
// status and the end of its output; the edit tool's unified patch.

/** Lines an edit changed, in the file as it is after the edit (1-based, inclusive). */
export interface LineRange {
	start: number;
	end: number;
}

export interface Hunk {
	oldStart: number;
	oldLines: number;
	newStart: number;
	newLines: number;
	/** The changed lines only (context lines left out), in the new file. */
	changed: LineRange;
}

/** Hunks of a unified patch (Pi's edit tool reports one as `details.patch`). */
export function parsePatch(patch: string): Hunk[] {
	const hunks: Hunk[] = [];
	let h: Hunk | null = null;
	let newLine = 0;
	let lo = Infinity;
	let hi = -Infinity;
	const close = () => {
		if (!h) return;
		h.changed = lo <= hi ? { start: lo, end: hi } : { start: h.newStart, end: Math.max(h.newStart, h.newStart + h.newLines - 1) };
		hunks.push(h);
		h = null;
	};
	for (const line of patch.split("\n")) {
		const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
		if (m) {
			close();
			h = {
				oldStart: +m[1],
				oldLines: m[2] === undefined ? 1 : +m[2],
				newStart: +m[3],
				newLines: m[4] === undefined ? 1 : +m[4],
				changed: { start: 0, end: 0 },
			};
			newLine = h.newStart;
			lo = Infinity;
			hi = -Infinity;
			continue;
		}
		if (!h || line.startsWith("\\")) continue;
		if (line.startsWith("+")) {
			lo = Math.min(lo, newLine);
			hi = Math.max(hi, newLine);
			newLine++;
		} else if (line.startsWith("-")) {
			// A deletion sits between lines: count the line that now takes its place.
			const at = Math.max(1, newLine);
			lo = Math.min(lo, at);
			hi = Math.max(hi, at);
		} else if (line.startsWith(" ") || line === "") {
			newLine++;
		}
	}
	close();
	return hunks;
}

export const overlaps = (a: LineRange, b: LineRange) => a.start <= b.end && b.start <= a.end;

/**
 * Where a range from before an edit lies after it: hunks wholly above it move it by the lines they
 * added or removed. A range a hunk overlaps stays put (it was edited again; close enough).
 */
export function shiftRange(r: LineRange, hunks: Hunk[]): LineRange {
	let d = 0;
	for (const h of hunks) {
		const oldEnd = h.oldStart + Math.max(h.oldLines, 1) - 1;
		if (oldEnd < r.start) d += h.newLines - h.oldLines;
	}
	return { start: r.start + d, end: r.end + d };
}

const WRAPPERS = new Set(["time", "env", "nice", "sudo", "command", "exec"]);

/** One simple command, normalised: no `VAR=x` prefix or wrapper, `python3.11` → `python`, folders dropped. */
function normalise(segment: string): string {
	const words = segment.trim().split(/\s+/).filter(Boolean);
	for (;;) {
		if (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
		else if (words.length && WRAPPERS.has(words[0])) words.shift();
		else if (words[0] === "timeout") {
			words.shift();
			while (words.length && /^-/.test(words[0])) words.shift();
			if (words.length && /^\d/.test(words[0])) words.shift();
		} else break;
	}
	return words
		.map((w) => w.replace(/^["']|["']$/g, "").replace(/^.*\//, ""))
		.map((w) => w.replace(/^python3(\.\d+)?$/, "python"))
		.join(" ");
}

/** Is any simple command in this shell text a test run, by the policy's list? */
export function isTestCommand(command: string, testCommands: string[]): boolean {
	const segments = command.split(/&&|\|\||;|\||\n/);
	const patterns = testCommands.map((p) => normalise(p));
	return segments.some((s) => {
		const n = normalise(s);
		return patterns.some((p) => n === p || n.startsWith(p + " "));
	});
}

const FAILED_MARKERS = [
	/\b\d+ (failed|errors?)\b[^\n]*\bin [\d.]+ ?s/, // pytest summary: "2 failed, 3 passed in 0.4s"
	/^FAILED \((failures|errors)=/m, // unittest
	/^FAIL\b/m, // go test
	/test result: FAILED/, // cargo
];
const PASSED_MARKERS = [/\b\d+ passed\b/, /^OK\b/m, /^ok\b/m, /test result: ok/, /^PASS\b/m];

/**
 * A test run's result: "fail", "pass", or null when this isn't a test run or the result can't be
 * told. A non-zero exit is a failure. With a zero exit (e.g. `pytest | tail`) the output decides:
 * a failure summary is a failure, a pass summary a pass, neither is unknown (so `pytest | head`
 * never lifts a floor). Without output (tests), the exit status alone decides.
 */
export function testResult(
	t: { command?: string; isError: boolean; output?: string },
	testCommands: string[],
): "fail" | "pass" | null {
	if (!t.command || !isTestCommand(t.command, testCommands)) return null;
	const out = t.output;
	if (out !== undefined && /\bno tests ran\b/.test(out)) return null;
	if (t.isError) return "fail";
	if (out === undefined) return "pass";
	if (FAILED_MARKERS.some((r) => r.test(out))) return "fail";
	if (PASSED_MARKERS.some((r) => r.test(out))) return "pass";
	return null;
}
