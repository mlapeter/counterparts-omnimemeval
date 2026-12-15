/**
 * Builds the owner-names map the OM-21 HaluMem Medium run read (`COUNTERPARTS_OWNER_NAMES`), from the
 * HaluMem-Medium.jsonl that OmniMemEval downloads (`data/halumem/prepare_halumem.py`). HaluMem is CC BY-NC-ND 4.0,
 * so the map is not shipped; this rebuilds it.
 *
 * One entry per user, in file order: the user's `uuid` -> the persona's `Name:` field, as the dataset spells it
 * (some surname-first). No other persona field is read. Written as `JSON.stringify(map, null, 1)`, no trailing
 * newline: byte for byte the file the run used. The bridge pins the map by `promptSha` over its text (recorded as
 * `ownerNamesSha` in every store's meta.json); this script checks the full sha256 and that pin.
 *
 *   bun scripts/halumem-owner-names.ts <path>/HaluMem-Medium.jsonl <out>/owner-names-halumem-medium.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { promptSha } from "../src/writer.ts";

/** sha256 of the map the OM-21 run read; its first 12 hex (`5c8d8052a645`) is the stores' `ownerNamesSha`. */
const EXPECTED_SHA256 = "5c8d8052a64544a3e6716c84e4224af06f3be93db1ee290d0de1381107b4e83e";

const [input, output] = process.argv.slice(2);
if (input === undefined || output === undefined) {
  console.error("usage: bun scripts/halumem-owner-names.ts <HaluMem-Medium.jsonl> <out.json>");
  process.exit(2);
}

const names: Record<string, string> = {};
for (const [i, line] of readFileSync(input, "utf8").split("\n").entries()) {
  if (line.trim() === "") continue;
  const user = JSON.parse(line) as { uuid?: unknown; persona_info?: unknown };
  const id = user.uuid;
  const persona = user.persona_info;
  if (typeof id !== "string" || typeof persona !== "string") throw new Error(`line ${i + 1}: no uuid or persona_info`);
  // "[Recorded on Oct 04, 2025] Name: Martin Mark; Gender: Male; ..." -> "Martin Mark"
  const hits = [...persona.matchAll(/(?:^|\] |; )Name: ([^;]+);/g)];
  if (hits.length !== 1) throw new Error(`line ${i + 1} (${id}): expected one "Name:" field, found ${hits.length}`);
  if (id in names) throw new Error(`line ${i + 1}: user ${id} appears twice`);
  names[id] = hits[0]![1]!;
}

writeFileSync(output, JSON.stringify(names, null, 1));
const raw = readFileSync(output, "utf8"); // read back as the bridge reads it
const sha256 = createHash("sha256").update(raw).digest("hex");
console.log(`${Object.keys(names).length} users -> ${output}`);
console.log(`sha256 ${sha256} (bridge ownerNamesSha ${promptSha(raw)})`);
if (sha256 !== EXPECTED_SHA256) {
  console.error(`MISMATCH: the OM-21 run's map is ${EXPECTED_SHA256} (ownerNamesSha ${EXPECTED_SHA256.slice(0, 12)})`);
  process.exit(1);
}
console.log("matches the OM-21 run's map");
