// POLICY.md and the code list the same rules, and POLICY.md names the live policy version.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadPolicy, RULE_IDS } from "../src/core/policy.ts";
import { POLICY } from "./helpers.ts";

const DOC = readFileSync(new URL("../../POLICY.md", import.meta.url), "utf8");

/** Rule ids in the first column of POLICY.md's "Rule index" table. */
function documentedRules(): string[] {
	const section = DOC.split("## Rule index")[1]?.split("\n## ")[0] ?? "";
	return [...section.matchAll(/^\| `([a-z0-9-]+)` \|/gm)].map((m) => m[1]);
}

test("every rule in the code and in policy.yaml is in POLICY.md's rule index, and nothing else is", () => {
	const policy = loadPolicy(POLICY);
	const inCode = [...RULE_IDS, ...policy.pathFloors.map((f) => f.id)].sort();
	assert.deepEqual(documentedRules().sort(), inCode);
});

test("POLICY.md names the version in policy.yaml", () => {
	const { version } = loadPolicy(POLICY);
	assert.ok(DOC.includes(`version: "${version}"`) && DOC.includes(`**${version}**`), `POLICY.md must name ${version}`);
});
