// A separate process drawing from a shared budget file: prints the send time of each slot.
// Usage: node draw.ts <file> <count> <now> <rpm> [<tokens per request> <tokens per minute>]
import { fileBudget } from "../../src/rate-file.ts";

const [file, count, now, rpm, tokens, tpm] = process.argv.slice(2);
const limit = tokens ? { tokens: Number(tokens), perMinute: Number(tpm) } : undefined;
const b = fileBudget(file);
const out: number[] = [];
for (let i = 0; i < Number(count); i++) {
	const s = await b.reserve(Number(now), Number(rpm), limit);
	out.push(Number(now) + s.waitMs);
}
process.stdout.write(JSON.stringify(out));
