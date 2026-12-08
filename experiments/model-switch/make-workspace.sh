#!/usr/bin/env bash
# Build the experiment workspace: a long AGENTS.md (so the stable prefix is > 3,000 tokens, which
# NVIDIA needed to cache) and 18 note files (~700 tokens each, so history grows fast) the agent reads one per turn.
set -euo pipefail
ws="$1"; rm -rf "$ws"; mkdir -p "$ws/notes"
{
  echo "# Project conventions (read-only reference)"
  for i in $(seq 1 60); do
    echo "## Rule $i"
    echo "Rule $i: when you edit module m$i, keep public names stable, add a test named test_m${i}_behaviour, log through the shared logger at level INFO, never print secrets, keep functions under forty lines, and document every exception the function can raise."
  done
} > "$ws/AGENTS.md"
words=(amber basalt cedar delta ember fjord granite harbor indigo juniper kelp lumen marble nectar onyx pewter quartz russet)
for i in $(seq 1 18); do
  f="$ws/notes/$(printf %02d "$i").txt"
  printf 'Note %02d. The code word for this note is: %s\n\nBackground for note %02d:\n' "$i" "${words[$((i-1))]}" "$i" > "$f"
  for j in $(seq 1 25); do
    echo "Line $j of note $i: the deployment checklist item $j for service s$i requires a reviewed change, a passing test run, and a rollback plan." >> "$f"
  done
done
