// A separate process drawing from a shared budget file: prints the send time of each slot.
// Usage: node draw.ts <file> <count> <now> <rpm>
import { fileBudget } from "../../src/rate-file.ts";

const [file, count, now, rpm] = process.argv.slice(2);
const b = fileBudget(file);
const out: number[] = [];
for (let i = 0; i < Number(count); i++) {
	const s = await b.reserve(Number(now), Number(rpm));
	out.push(Number(now) + s.waitMs);
}
process.stdout.write(JSON.stringify(out));
