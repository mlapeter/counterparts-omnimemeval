/**
 * OM-11 (bridge-048) offline tests: no network, no key. `bun test` from the bridge root.
 *   - the prompts: the 10-20 BEAM pin and the LoCoMo pin unchanged, the live prompt pinned, the eventDate words the
 *     product's own;
 *   - P5: an eventDate read by the product's readers as session_end reads it, and stored on the memory;
 *   - P4: two memories of one part, at one clock (equal created_at): the later one lists the earlier as a neighbour,
 *     a session settle links them, and recall shows one CURRENT;
 *   - the wiring: `bridge.ts add` in BEAM mode with a stub `claude` on PATH (test/stubbin/claude), live writes on and
 *     off, then `search`.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BEAM_PROMPT_SHA, LIVE_PERSON_PROMPT_SHA, WRITER_OWN_WORDS_LINE, WRITER_PERSON_REPLACEMENT, EVENT_DATE_WORDING, LIVE_WRITES_PROMPT_SHA, beamWriterPrompt, beamWriterPromptLive, promptSha } from "../src/beam-writer.ts";
import { LOCOMO_ROUND2_LINES, LOCOMO_ROUND2_SHA, PROMPT_SHA, parseWriterReply, writerPrompt, writerPromptRound2 } from "../src/writer.ts";
import { McpServer, NEIGHBOURS_HINT, embedder, openStore, readEventDate } from "../src/counterparts.ts";
import { SETTLE_PASS_SHA, parseSettles, renderSettlePass, settlePassSha, shownPairs, pairKey, type WriteEcho } from "../src/live-writes.ts";

const ROOT = resolve(import.meta.dir, "..");
/** A recall answer's numbered items, each as its block of lines, that say CURRENT. */
const currentItems = (answer: string): string[] => answer.split(/\n(?=\d+\. )/).filter((b) => /^\d+\. /.test(b) && /· CURRENT/.test(b));
const BUN = process.execPath;

describe("prompts", () => {
  test("the 10-20 BEAM prompt and the LoCoMo prompt are unchanged; the live prompt has its own pin", () => {
    expect(promptSha(beamWriterPrompt())).toBe(BEAM_PROMPT_SHA);
    expect(promptSha(writerPrompt("<A>", "<B>"))).toBe(PROMPT_SHA);
    expect(promptSha(beamWriterPromptLive())).toBe(LIVE_WRITES_PROMPT_SHA);
  });

  test("the eventDate words are the product's EVENT_DATE_PROPERTY, less its recurring sentence", () => {
    const tools = readFileSync(join(ROOT, "node_modules/counterparts/src/adapters/mcp/tools.ts"), "utf8");
    const m = /const EVENT_DATE_PROPERTY = \{[\s\S]*?description:\s*\n?\s*"((?:[^"\\]|\\.)*)"/.exec(tools);
    expect(m).not.toBeNull();
    const product = JSON.parse(`"${m![1]}"`) as string;
    expect(product.startsWith(EVENT_DATE_WORDING)).toBe(true);
    expect(product.slice(EVENT_DATE_WORDING.length).trim()).toBe("At a repeat a date alone moves this occurrence; add recurring to move the series.");
  });

  test("the live prompt sends a plan's day to eventDate, not occurredOn", () => {
    const live = beamWriterPromptLive();
    expect(live).not.toContain("something planned is the date it is planned for");
    expect(live).toContain('goes in "eventDate", not occurredOn');
    expect(live).toContain("Five more fields");
    expect(live).toContain(`- "eventDate": ${EVENT_DATE_WORDING}`);
  });

  test("B2 person lines and LoCoMo round-2 lines: pinned, and present only in their variants", () => {
    expect(promptSha(beamWriterPromptLive(true))).toBe(LIVE_PERSON_PROMPT_SHA);
    expect(beamWriterPromptLive(true)).toContain(WRITER_PERSON_REPLACEMENT);
    expect(beamWriterPromptLive()).not.toContain(WRITER_PERSON_REPLACEMENT);
    // B2's second half: the bench's play-down-your-own-words lines are gone only under the person lines.
    expect(beamWriterPromptLive(true)).toContain(WRITER_OWN_WORDS_LINE);
    expect(beamWriterPromptLive(true)).not.toContain("crowd out the user's facts");
    expect(beamWriterPromptLive(true)).not.toContain("occasionally, a specific thing YOU said");
    expect(beamWriterPromptLive()).toContain("crowd out the user's facts");
    expect(beamWriterPromptLive(true)).not.toContain("The user's own facts come first");
    expect(beamWriterPromptLive()).toContain("The user's own facts come first");
    expect(promptSha(writerPromptRound2("<A>", "<B>"))).toBe(LOCOMO_ROUND2_SHA);
    expect(writerPromptRound2("<A>", "<B>")).toContain(LOCOMO_ROUND2_LINES);
    expect(writerPrompt("<A>", "<B>")).not.toContain(LOCOMO_ROUND2_LINES);
  });

  test("parseWriterReply keeps eventDate", () => {
    const { drafts } = parseWriterReply('[{"content": "x", "status": "planned", "eventDate": "2024-04-10"}]');
    expect(drafts[0]!.eventDate).toBe("2024-04-10");
  });
});

describe("P5: eventDate read as session_end reads it", () => {
  test("a status synonym is cleaned as the product cleans it, and that status is returned to be stored", async () => {
    const r = await readEventDate({ eventDate: "2024-03-10", status: "completed" }, "2024-03-15");
    expect(r.status).toBe("done");
    expect(r.occurredOn).toBe("2024-03-10");
    expect(r.fields["eventDate"]).toBeUndefined();
  });
  test("the settle pass's words match their pin", () => {
    expect(settlePassSha()).toBe(SETTLE_PASS_SHA);
  });
  test("a planned day stays a due date", async () => {
    const r = await readEventDate({ eventDate: "2024-04-10", status: "planned" }, "2024-03-15");
    expect(r.fields["eventDate"]).toBe("2024-04-10");
    expect(r.occurredOn).toBeNull();
  });
  test("date words are read against the lived day", async () => {
    const r = await readEventDate({ eventDate: "next Friday", status: "planned" }, "2024-03-13");
    expect(typeof r.fields["eventDate"]).toBe("string");
    expect(r.fields["eventDate"] as string > "2024-03-13").toBe(true);
  });
  test("a done with a passed date keeps it as occurredOn (the product's rule)", async () => {
    const r = await readEventDate({ eventDate: "2024-03-10", status: "done" }, "2024-03-15");
    expect(r.fields["eventDate"]).toBeUndefined();
    expect(r.occurredOn).toBe("2024-03-10");
  });
  test("an unreadable date is dropped, the memory kept", async () => {
    const r = await readEventDate({ eventDate: "whenever", status: "planned" }, "2024-03-15");
    expect(r.fields["eventDate"]).toBeUndefined();
  });
});

describe("P4: the settle pass", () => {
  test("renderSettlePass shows the product's hint and the ids; parseSettles reads the answer", () => {
    const echoes: WriteEcho[] = [{ id: "mem_b", title: "budget $85", neighbours: [{ id: "mem_a", title: "budget $75", excerpt: "..." }] }];
    const text = renderSettlePass("PART", echoes, { neighbours: NEIGHBOURS_HINT, slot: "S", held: "H" });
    expect(text).toContain(NEIGHBOURS_HINT);
    expect(renderSettlePass("PART", [{ id: "mem_c", title: "t", neighbours: [], slot: { pair: "ctr_1", over: "mem_d", rule: "x" } }], { neighbours: NEIGHBOURS_HINT, slot: "S", held: "H" })).not.toContain(NEIGHBOURS_HINT);
    expect(text).toContain('"id":"mem_b"');
    expect(shownPairs(echoes).has(pairKey("mem_a", "mem_b"))).toBe(true);
    expect(parseSettles('```json\n[{"holds":"mem_b","over":"mem_a","how":"changed","why":"w"},{"holds":"x"}]\n```')).toEqual([{ holds: "mem_b", over: "mem_a", how: "changed", why: "w" }]);
  });

  test("same part, one clock: the later memory lists the earlier, a session settle links them, recall shows one CURRENT", async () => {
    const dir = mkdtempSync(join(tmpdir(), "b048-unit-"));
    try {
      const at = Date.parse("2024-03-15T09:30:00Z");
      const cp = openStore(join(dir, "store"), () => at);
      const session = "b1p0";
      const a = await cp.submitSessionEnd({ content: "On 2024-03-15 the user said the hotel budget for the Lisbon trip is $75 a night.", title: "Lisbon trip hotel budget $75 a night", kind: "fact" }, { session, scope: "chat", siblings: [], at: "2024-03-15" });
      const b = await cp.submitSessionEnd({ content: "On 2024-03-15 the user said the hotel budget for the Lisbon trip is $85 a night.", title: "Lisbon trip hotel budget $85 a night", kind: "fact" }, { session, scope: "chat", siblings: [a.memoryId], at: "2024-03-15" });
      const c = await cp.submitSessionEnd({ content: "On 2024-03-15 the user said the portfolio site will be ready by April 10, 2024.", title: "Portfolio site ready by April 10", kind: "fact", eventDate: "2024-04-10" }, { session, scope: "chat", siblings: [], at: "2024-03-15", facts: { status: "planned" } });
      expect(cp.store.row(a.memoryId).created_at).toBe(cp.store.row(b.memoryId).created_at);
      // P5: the due date is on the stored memory.
      expect(cp.store.read(c.memoryId).doc.eventDate).toBe("2024-04-10");
      // P4: as `remember` lists them (no sibling exclusion), the earlier one is a neighbour of the later.
      const near = cp.writeNeighbours(b.memoryId, { exclude: [], session });
      expect(near.map((n: { id: string }) => n.id)).toContain(a.memoryId);
      const out = cp.settleContradiction({ holds: b.memoryId, over: a.memoryId, how: "changed", why: "the budget went from $75 to $85", actor: "session", actorId: session });
      expect(out.ok).toBe(true);
      // Recall: ask with the clock a day later, as search does.
      const later = at + 24 * 3600_000;
      cp.close();
      const cp2 = openStore(join(dir, "store"), () => later);
      const server = new McpServer({ counterpart: cp2, embedder: embedder(), scope: dir, registryDir: dir, scopesFile: join(dir, "scopes.json"), now: () => later });
      const r = await server.call("recall", { question: "What is the hotel budget for the Lisbon trip?", mode: "facts" });
      const answer = (r.structuredContent as { answer: string }).answer;
      expect(currentItems(answer).length).toBe(1);
      expect(currentItems(answer)[0]).toContain("$85");
      expect(answer).toMatch(/earlier: "[^"]*\$75[^"]*".*changed/);
      const due = await server.call("recall", { question: "When will the portfolio site be ready?", mode: "facts" });
      expect((due.structuredContent as { answer: string }).answer).toContain("planned · due Wed 04-10");
      cp2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("wiring: bridge.ts add (BEAM) with a stub claude", () => {
  const run = (args: string[], input: unknown, env: Record<string, string>): { code: number; out: string; err: string } => {
    const p = Bun.spawnSync([BUN, "src/bridge.ts", ...args], {
      cwd: ROOT,
      stdin: new TextEncoder().encode(JSON.stringify(input)),
      env: { PATH: `${join(ROOT, "test/stubbin")}:/usr/bin:/bin`, HOME: process.env["HOME"]!, TMPDIR: tmpdir(), COUNTERPARTS_WRITER: "beam", COUNTERPARTS_WRITER_MODEL: "stub", ...env },
    });
    return { code: p.exitCode ?? -1, out: p.stdout.toString(), err: p.stderr.toString() };
  };
  const batch = { session_key: "beam_1_session_1", chat_time: "2024-03-15T00:00:00Z", turns: [{ speaker: "user", text: "My budget is $75 a night." }, { speaker: "assistant", text: "Noted." }, { speaker: "user", text: "Actually make it a budget of $85." }, { speaker: "assistant", text: "Okay." }] };

  test("live writes on: eventDate and the same-part settle reach the store; an unshown pair is refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "b048-wire-"));
    try {
      const add = run(["add", "--dir", join(dir, "u1")], batch, { COUNTERPARTS_LIVE_WRITES: "on" });
      expect(add.err.slice(-400) && add.code).toBe(0);
      const meta = JSON.parse(readFileSync(join(dir, "u1", "meta.json"), "utf8"));
      expect(meta.writerPromptSha).toBe(LIVE_WRITES_PROMPT_SHA);
      expect(meta.live.eventDates).toBe(1);
      expect(meta.live.settled).toBe(1);
      expect(meta.live.settledSamePart).toBe(1);
      expect(meta.live.unshown).toBe(1);
      const s = run(["search", "--dir", join(dir, "u1")], { query: "What is the hotel budget for the Lisbon trip?" }, {});
      const text = JSON.parse(s.out.trim().split("\n").pop()!).text as string;
      const budget = currentItems(text).filter((i) => /budget/i.test(i));
      expect(budget.length).toBe(1);
      expect(budget[0]).toContain("$85");
      expect(text).toMatch(/earlier: "[^"]*\$75[^"]*".*changed/);
      const due = run(["search", "--dir", join(dir, "u1")], { query: "When will the portfolio site be ready?" }, {});
      expect(JSON.parse(due.out.trim().split("\n").pop()!).text).toContain("planned · due Wed 04-10");
      // Writing on with live writes off refuses: one road per store.
      const off = run(["add", "--dir", join(dir, "u1")], { ...batch, session_key: "beam_1_session_2", chat_time: "2024-03-16T00:00:00Z" }, { COUNTERPARTS_LIVE_WRITES: "off" });
      expect(off.code).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  test("live writes off: bridge-047's road (no eventDate read, no settle pass, the 10-20 pin)", () => {
    const dir = mkdtempSync(join(tmpdir(), "b048-wire-"));
    try {
      const log = join(dir, "stub.log");
      const add = run(["add", "--dir", join(dir, "u1")], batch, { STUB_LOG: log });
      expect(add.code).toBe(0);
      const meta = JSON.parse(readFileSync(join(dir, "u1", "meta.json"), "utf8"));
      expect(meta.writerPromptSha).toBe(BEAM_PROMPT_SHA);
      expect(meta.live).toBeUndefined();
      const calls = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(calls.every((c: { settlePass: boolean }) => !c.settlePass)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  test("a store refuses a different prompt variant (person lines on over a live-writes store)", () => {
    const dir = mkdtempSync(join(tmpdir(), "b048-wire-"));
    try {
      expect(run(["add", "--dir", join(dir, "u1")], batch, { COUNTERPARTS_LIVE_WRITES: "on" }).code).toBe(0);
      const names = join(dir, "names.json");
      writeFileSync(names, JSON.stringify({ u1: "Martin Mark" }));
      const r = run(["add", "--dir", join(dir, "u1")], { ...batch, session_key: "beam_1_session_2", chat_time: "2024-03-16T00:00:00Z" }, { COUNTERPARTS_LIVE_WRITES: "on", COUNTERPARTS_PERSON_LINES: "on", COUNTERPARTS_OWNER_NAMES: names });
      expect(r.code).not.toBe(0);
      expect(r.err).toContain("was written with prompt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  test("B3: an empty recall keeps its page text when asked to, and stays empty otherwise", () => {
    const dir = mkdtempSync(join(tmpdir(), "b048-wire-"));
    try {
      expect(run(["add", "--dir", join(dir, "u1")], batch, { COUNTERPARTS_LIVE_WRITES: "on" }).code).toBe(0);
      const q = { query: "What did the user do in March 1990?" };
      const off = JSON.parse(run(["search", "--dir", join(dir, "u1")], q, {}).out.trim().split("\n").pop()!);
      const on = JSON.parse(run(["search", "--dir", join(dir, "u1")], q, { COUNTERPARTS_KEEP_EMPTY_PAGE: "on" }).out.trim().split("\n").pop()!);
      expect(off.ids.length).toBe(0);
      expect(off.text).toBe("");
      expect(on.ids.length).toBe(0);
      expect(on.text.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  test("B2: with the person lines on, the owner's name (from the names map, by user id) heads every writer message; a user missing from the map is refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "b048-wire-"));
    try {
      const names = join(dir, "names.json");
      writeFileSync(names, JSON.stringify({ "2f1f897e-d67f": "Martin Mark" }));
      const log = join(dir, "stub.log");
      const env = { COUNTERPARTS_LIVE_WRITES: "on", COUNTERPARTS_PERSON_LINES: "on", COUNTERPARTS_OWNER_NAMES: names, STUB_LOG: log };
      const ok = run(["add", "--dir", join(dir, "hm_exp_user_x_2f1f897e-d67f")], batch, env);
      expect(ok.code).toBe(0);
      const calls = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.every((c: { ownerName: boolean }) => c.ownerName)).toBe(true);
      expect(JSON.parse(readFileSync(join(dir, "hm_exp_user_x_2f1f897e-d67f", "meta.json"), "utf8")).writerPromptSha).toBe(LIVE_PERSON_PROMPT_SHA);
      expect(JSON.parse(readFileSync(join(dir, "hm_exp_user_x_2f1f897e-d67f", "meta.json"), "utf8")).ownerNamesSha).toMatch(/^[0-9a-f]{12}$/);
      // A different names map over the same store is refused.
      const names2 = join(dir, "names2.json");
      writeFileSync(names2, JSON.stringify({ "2f1f897e-d67f": "Mark Martin" }));
      const other = run(["add", "--dir", join(dir, "hm_exp_user_x_2f1f897e-d67f")], { ...batch, session_key: "beam_1_session_2", chat_time: "2024-03-16T00:00:00Z" }, { ...env, COUNTERPARTS_OWNER_NAMES: names2 });
      expect(other.err).toContain("names map");
      const missing = run(["add", "--dir", join(dir, "hm_exp_user_x_other")], batch, env);
      expect(missing.code).not.toBe(0);
      expect(missing.err).toContain("no single owner name");
      const noMap = run(["add", "--dir", join(dir, "u9")], batch, { COUNTERPARTS_LIVE_WRITES: "on", COUNTERPARTS_PERSON_LINES: "on" });
      expect(noMap.err).toContain("needs COUNTERPARTS_OWNER_NAMES");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  test("the round-2 and person switches refuse the wrong writer", () => {
    expect(run(["add", "--dir", join(tmpdir(), "b048-never")], {}, { COUNTERPARTS_LOCOMO_ROUND2: "on" }).err).toContain("locomo writer only");
    expect(run(["add", "--dir", join(tmpdir(), "b048-never")], {}, { COUNTERPARTS_PERSON_LINES: "on" }).err).toContain("needs COUNTERPARTS_LIVE_WRITES=on");
  });

  test("live writes refuse the other writers", () => {
    const r = run(["add", "--dir", join(tmpdir(), "b048-never")], {}, { COUNTERPARTS_WRITER: "lme", COUNTERPARTS_LIVE_WRITES: "on" });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("beam writer only");
  });
});
