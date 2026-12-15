#!/usr/bin/env bun
/**
 * The bun side of OmniMemEval's Counterparts adapter (`scripts/client_factory/counterparts_client.py`).
 * One store per OmniMemEval user id, in `<state>/<user>/store`, beside a `meta.json` (speakers, latest session
 * time, sessions written, writer spend).
 *
 *   bun src/bridge.ts add    --dir <state>/<user>   < {speaker_a, speaker_b, session_key, chat_time, turns: [{speaker, text, blip_caption?}]}
 *   bun src/bridge.ts search --dir <state>/<user> --top-k 20   < {query}
 *   bun src/bridge.ts delete --dir <state>/<user>
 *
 * add: the same road as github.com/mlapeter/counterparts-repro `src/ingest.ts`, one session per call. The clock
 * moves to the session's time and the store runs its keyless boundary; the writer (Claude Haiku 5.5, thinking
 * off, the repro's LoCoMo writer prompt, sha-checked) reads the session with the titles of the memories written so
 * far and replies with memories and a journal chapter; an hour later they go in through the product's own deposit
 * (`submitSessionEnd`, `appendEpisode`); the boundary runs again; every memory is embedded by the package's static
 * embedder (potion-base-8M).
 *
 * search: Counterparts' own `recall` tool, `{question, mode: "facts"}`, called in process, on a fresh copy of the
 * store (recall writes bookkeeping, so a search must not change the next one), with the clock at the day after
 * the latest session. Pages of 10 are read until `top_k` items are in (2 pages at the harness default of 20).
 * The text returned is the tool's rendered `answer` for each page (the reply's JSON envelope around it is
 * dropped). One change, so nothing is shown twice: when a later page is read, the earlier page's "next N, titles
 * only" list is cut, because that page shows those items in full. The last page's title list stays.
 *
 * BEAM mode (`COUNTERPARTS_WRITER=beam`; the default, `locomo`, is everything above, unchanged): add takes one
 * OmniMemEval BEAM session (a BEAM batch: one user with an assistant) and writes it the way our own 2026-10-20 BEAM
 * 100K run did (`beam100k-h55mo`): the LongMemEval writer prompt (sha-pinned, `beam-writer.ts`) over the batch as
 * one lived day, cut into 24,000-char parts (`beam.ts` has the date rule). See `addBeam`.
 *
 * LME mode (`COUNTERPARTS_WRITER=lme`): add takes one LongMemEval haystack session (a user with an assistant) and
 * writes it with the same writer as BEAM mode (the same sha-pinned prompt and day renderer), one session per call at
 * the session's own date (`lme.ts` has the date rule). Sessions must come in time order. search reads the question's
 * own date (`question_date` in the request) as the clock when it is given. See `addLme`.
 *
 * Prints one JSON line on stdout; logs go to stderr.
 */
import Anthropic from "@anthropic-ai/sdk";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ABOUT_MARKS, HELD_HINT, McpServer, NEIGHBOURS_HINT, lineOf, NEIGHBOURS_PER_WRITE, SLOT_HINT, backfillVectors, embedder, openStore, packageVersion, parseCalendarDate, readEventDate, readKind, saidByOf, statusOf } from "./counterparts.ts";
import { claudeP } from "./claude-p.ts";
import { parseLocomoDate, type LSession, type LTurn } from "./locomo.ts";
import { LOCOMO_ROUND2_SHA, PROMPT_SHA, parseWriterReply, promptSha, renderSession, writerPrompt, writerPromptRound2, type MemoryDraft } from "./writer.ts";
import { BEAM_PROMPT_SHA, LIVE_PERSON_PROMPT_SHA, LIVE_WRITES_PROMPT_SHA, beamWriterPrompt, beamWriterPromptLive, renderDay, type Turn as BTurn } from "./beam-writer.ts";
import { SETTLE_PASS_SHA, settlePassSha, anyToSettle, pairKey, parseSettles, renderSettlePass, shownPairs, type WriteEcho } from "./live-writes.ts";
import { CHUNK_CHARS, batchDay, chunkDay, lastAtFor, stripMarkers } from "./beam.ts";
import { clockOf, sessionDay } from "./lme.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dir: { type: "string" },
    "top-k": { type: "string", default: "20" },
    model: { type: "string", default: process.env["COUNTERPARTS_WRITER_MODEL"] ?? "claude-haiku-5-5" },
    transport: { type: "string", default: process.env["COUNTERPARTS_WRITER_TRANSPORT"] ?? "claude-p" },
    "titles-cap": { type: "string", default: "150" },
  },
});

/** `api` transport cost estimate: list prices, USD per million tokens (the `claude-p` transport reports its own cost). */
const PRICES: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};
const SCOPE = "chat"; // a neutral scope label; recall prints it ("learned 05-08 in chat")
const MODEL = String(values.model);
const TITLES_CAP = Number(values["titles-cap"]);
const log = (s: string): void => console.error(`${new Date().toISOString().slice(11, 19)} ${s}`);
const out = (o: unknown): void => console.log(JSON.stringify(o));

if (promptSha(writerPrompt("<A>", "<B>")) !== PROMPT_SHA) throw new Error("the writer prompt no longer matches the repro's build");
/** Which writer `add` runs: `locomo` (the default: the two-friends prompt, one call per session), `beam` or `lme`. */
const WRITER = process.env["COUNTERPARTS_WRITER"] ?? "locomo";
if (WRITER !== "locomo" && WRITER !== "beam" && WRITER !== "lme") throw new Error(`COUNTERPARTS_WRITER is locomo, beam or lme, not ${WRITER}`);
if ((WRITER === "beam" || WRITER === "lme") && promptSha(beamWriterPrompt()) !== BEAM_PROMPT_SHA) throw new Error(`the BEAM writer prompt no longer matches the 10-20 run's (${BEAM_PROMPT_SHA})`);
/**
 * OM-11 (bridge-048): `COUNTERPARTS_LIVE_WRITES=on` writes the way a live session does (`live-writes.ts`): the product's
 * eventDate field (P5) and the neighbours hint acted on (P4). BEAM mode only (HaluMem runs it too); off, everything is
 * bridge-047's, unchanged.
 */
const LIVE = (process.env["COUNTERPARTS_LIVE_WRITES"] ?? "off") === "on";
if (!["on", "off"].includes(process.env["COUNTERPARTS_LIVE_WRITES"] ?? "off")) throw new Error("COUNTERPARTS_LIVE_WRITES is on or off");
if (LIVE && WRITER !== "beam") throw new Error(`COUNTERPARTS_LIVE_WRITES=on is for the beam writer only, not ${WRITER}`);
/** OM-11 B2: the person lines in the BEAM/HaluMem prompt (with live writes on). */
const onOff = (name: string): boolean => {
  const v = process.env[name] ?? "off";
  if (v !== "on" && v !== "off") throw new Error(`${name} is on or off`);
  return v === "on";
};
const PERSON = onOff("COUNTERPARTS_PERSON_LINES");
if (PERSON && !LIVE) throw new Error("COUNTERPARTS_PERSON_LINES=on needs COUNTERPARTS_LIVE_WRITES=on");
if (PERSON && promptSha(beamWriterPromptLive(true)) !== LIVE_PERSON_PROMPT_SHA) throw new Error(`the person-lines BEAM prompt no longer matches its pin (${LIVE_PERSON_PROMPT_SHA})`);
/** OM-11 L4/L5: the LoCoMo writer's round-2 lines. */
const ROUND2 = onOff("COUNTERPARTS_LOCOMO_ROUND2");
if (ROUND2 && WRITER !== "locomo") throw new Error(`COUNTERPARTS_LOCOMO_ROUND2=on is for the locomo writer only, not ${WRITER}`);
if (ROUND2 && promptSha(writerPromptRound2("<A>", "<B>")) !== LOCOMO_ROUND2_SHA) throw new Error(`the LoCoMo round-2 prompt no longer matches its pin (${LOCOMO_ROUND2_SHA})`);
/** OM-11 B3: keep a recall page's text when it comes back with no ids (the time line: "nothing in that window; N outside it"). */
const KEEP_EMPTY_PAGE = onOff("COUNTERPARTS_KEEP_EMPTY_PAGE");
/** The writer prompt pin this process writes with; a store written under another refuses it. */
const WRITE_SHA = WRITER === "locomo" ? (ROUND2 ? LOCOMO_ROUND2_SHA : PROMPT_SHA) : WRITER === "beam" ? (PERSON ? LIVE_PERSON_PROMPT_SHA : LIVE ? LIVE_WRITES_PROMPT_SHA : BEAM_PROMPT_SHA) : BEAM_PROMPT_SHA;
if (LIVE && settlePassSha() !== SETTLE_PASS_SHA) throw new Error(`the settle pass's words no longer match their pin (${SETTLE_PASS_SHA})`);
if (LIVE && promptSha(beamWriterPromptLive()) !== LIVE_WRITES_PROMPT_SHA) throw new Error(`the live-writes BEAM prompt no longer matches its pin (${LIVE_WRITES_PROMPT_SHA})`);
const cmd = positionals[0];
if (values.dir === undefined) throw new Error("--dir is required");
const userDir = resolve(String(values.dir));
const storeDir = join(userDir, "store");
const metaPath = join(userDir, "meta.json");
/**
 * OM-11 B2, the owner's name from day one (d6, HaluMem round 2 P-F: "If the bridge gives its writer the user's name, that
 * is what a live session already has"). With the person lines on, `COUNTERPARTS_OWNER_NAMES` is a JSON map from the
 * dataset's user id to the person's name ONLY (built offline from HaluMem's persona "Name:" field; no other persona field
 * is read). The store dir ends with the user id; a user with no name in the map is refused, never written without it.
 */
let OWNER_NAMES_SHA: string | null = null;
const OWNER_NAME: string | null = (() => {
  if (!PERSON || positionals[0] !== "add") return null;
  const file = process.env["COUNTERPARTS_OWNER_NAMES"];
  if (file === undefined || file === "") throw new Error("COUNTERPARTS_PERSON_LINES=on needs COUNTERPARTS_OWNER_NAMES (a JSON map of user id to name)");
  const raw = readFileSync(file, "utf8");
  OWNER_NAMES_SHA = promptSha(raw);
  const names = JSON.parse(raw) as Record<string, string>;
  const base = userDir.split(/[\\/]/).pop() ?? "";
  const hits = Object.keys(names).filter((id) => base === id || base.endsWith(`_${id}`));
  if (hits.length !== 1) throw new Error(`no single owner name for ${base} in ${file}`);
  return names[hits[0]!]!;
})();
/** The line the writer reads above each part when the owner's name is known. */
const ownerLine = (): string => (OWNER_NAME === null ? "" : `THE USER'S NAME: ${OWNER_NAME}\n\n`);

interface Meta { speakerA: string; speakerB: string; lastAt: number; sessions: string[]; memories: number; chapters: number; usd: number; inTok: number; outTok: number; counterparts: string; writerModel: string; writerPromptSha: string; transport: string }
/** BEAM mode's meta: the LoCoMo fields, plus the mode, writer parts and drafts, and how many parts of an unfinished batch are in. */
interface BeamMeta extends Meta { writer: "beam"; parts: number; drafts: number; lastDay: number; partsDone: Record<string, number>; live?: LiveCounts }
/** OM-11: what the live-writes road did, counted (BEAM mode with COUNTERPARTS_LIVE_WRITES=on). */
interface LiveCounts { settlePassSha: string; eventDates: number; eventDatesMovedToOccurred: number; passes: number; passesFailed: number; passesSkipped: number; settlesSent: number; settled: number; settledSamePart: number; settledEarlier: number; refused: Record<string, number>; unshown: number; usd: number }
/** LME mode's meta: as BEAM's, without lastDay (lastAt is the latest session's own time). */
interface LmeMeta extends Meta { writer: "lme"; parts: number; drafts: number; partsDone: Record<string, number> }
const readMeta = (): Meta | null => (existsSync(metaPath) ? (JSON.parse(readFileSync(metaPath, "utf8")) as Meta) : null);
const stdin = async (): Promise<Record<string, unknown>> => JSON.parse(await Bun.stdin.text()) as Record<string, unknown>;

type Store = ReturnType<typeof openStore>;

function existingMemories(cp: Store): { id: string; title: string; learnedOn: string }[] {
  const s = cp.store;
  const rows: { id: string; title: string; learnedOn: string }[] = [];
  for (const id of s.list({ type: "memory", archived: false }) as string[]) {
    const m = s.read(id);
    if (m.supersededBy !== null) continue;
    rows.push({ id, title: m.doc.title ?? m.doc.body.slice(0, 80), learnedOn: m.doc.learnedOn });
  }
  rows.sort((a, b) => (a.learnedOn < b.learnedOn ? -1 : a.learnedOn > b.learnedOn ? 1 : 0));
  return rows.slice(-TITLES_CAP);
}

const aboutOf = (v: string | undefined): string | null => (v !== undefined && ABOUT_MARKS.includes(v) ? v : null);

function newLiveCounts(): LiveCounts {
  return { settlePassSha: SETTLE_PASS_SHA, eventDates: 0, eventDatesMovedToOccurred: 0, passes: 0, passesFailed: 0, passesSkipped: 0, settlesSent: 0, settled: 0, settledSamePart: 0, settledEarlier: 0, refused: {}, unshown: 0, usd: 0 };
}

/**
 * OM-11 P4: what one write comes back with about settling, as `remember` returns it (`server.ts`): its neighbours
 * (`neighboursOf(deposit, [], NEIGHBOURS, session)`: not the memory it updates, a held one or a detector slot, which
 * are shown beside their own hints; no sibling exclusion, since `remember` has none), computed right after it lands
 * (so only what existed before it), the detector's slot (`slotOf`) and a held update (`settledOf`).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function echoOf(cp: Store, r: any, session: string): WriteEcho {
  const id = r.memoryId as string;
  const exclude = [r.revision?.targetId, r.mint?.updates, r.held?.over, r.slot?.over].filter((x: unknown): x is string => typeof x === "string");
  const neighbours = cp.writeNeighbours(id, { exclude, session }).slice(0, NEIGHBOURS_PER_WRITE);
  const row = cp.store.row(id);
  const echo: WriteEcho = { id, title: row?.title ?? null, neighbours: neighbours.map((n: WriteEcho["neighbours"][number]) => ({ ...n })) };
  if (r.slot !== undefined) {
    const o = cp.store.row(r.slot.over);
    echo.slot = { pair: r.slot.pair, over: r.slot.over, ...(o === undefined ? {} : { title: o.title ?? lineOf({ body: o.body }) }), rule: r.slot.rule };
  }
  if (r.held !== undefined) echo.held = { over: r.held.over, title: r.held.title ?? null, text: r.held.text ?? null, how: r.held.how };
  return echo;
}

/**
 * OM-11 P4: the settle pass after a part's writes. The writer sees the part again and what each write came back with,
 * and answers with settles; each one between two ids shown together goes through the product's settle as a session's
 * `remember {settle}` does. Never fatal: a pass that fails is counted, and the part's memories stand as written.
 */
async function settlePass(cp: Store, system: string, partPrompt: string, echoes: readonly WriteEcho[], session: string, meta: BeamMeta, label: string): Promise<void> {
  const counts = meta.live!;
  if (!anyToSettle(echoes)) {
    counts.passesSkipped += 1;
    return;
  }
  const shown = shownPairs(echoes);
  const mine = new Set(echoes.map((e) => e.id));
  const prompt = renderSettlePass(partPrompt, echoes, { neighbours: NEIGHBOURS_HINT, slot: SLOT_HINT, held: HELD_HINT });
  let settles: ReturnType<typeof parseSettles> | null = null;
  for (let attempt = 1; attempt <= 2 && settles === null; attempt++) {
    try {
      const r = await write(system, prompt);
      meta.usd += r.usd;
      meta.inTok += r.inTok;
      meta.outTok += r.outTok;
      counts.usd += r.usd;
      settles = parseSettles(r.text);
    } catch (err) {
      log(`  ${label}: settle pass failed (attempt ${attempt}): ${(err as Error).message.slice(0, 100)}`);
    }
  }
  if (settles === null) {
    counts.passesFailed += 1;
    return;
  }
  counts.passes += 1;
  for (const s of settles) {
    counts.settlesSent += 1;
    if (!shown.has(pairKey(s.holds, s.over))) {
      counts.unshown += 1;
      // Logged for the open decision on this filter (OM11 note): both ids, whether each exists, whether both are this part's.
      const exists = (id: string): boolean => cp.store.row(id) !== undefined;
      log(`  ${label}: settle not shown together, refused: ${s.holds} (${exists(s.holds) ? (mine.has(s.holds) ? "this part" : "earlier") : "no such id"}) over ${s.over} (${exists(s.over) ? (mine.has(s.over) ? "this part" : "earlier") : "no such id"}), ${s.how}`);
      continue;
    }
    let ok = false;
    let reason = "threw";
    try {
      const out = cp.settleContradiction({ holds: s.holds, over: s.over, how: s.how, why: s.why, actor: "session", actorId: session });
      ok = out.ok === true;
      if (!ok) reason = String(out.reason ?? "refused");
    } catch {
      /* counted as threw */
    }
    if (ok) {
      counts.settled += 1;
      if (mine.has(s.holds) && mine.has(s.over)) counts.settledSamePart += 1;
      else counts.settledEarlier += 1;
    } else counts.refused[reason] = (counts.refused[reason] ?? 0) + 1;
  }
  log(`  ${label}: settle pass, ${settles.length} sent, ${counts.settled} settled so far`);
}

/** As the repro's `deposit`: each draft through the product's session-end road, read the way `session_end` reads it. */
async function deposit(cp: Store, drafts: readonly MemoryDraft[], session: string, today: string, live?: { echoes: WriteEcho[]; counts: LiveCounts }): Promise<number> {
  let minted = 0;
  const siblings: string[] = [];
  for (const d of drafts) {
    const draft: Record<string, unknown> = { content: d.content };
    if (d.title !== undefined) draft["title"] = d.title;
    if (d.kind !== undefined) {
      const k = await readKind(d.kind, today);
      if (k.kind !== null) draft["kind"] = k.kind;
    }
    if (d.updates !== undefined) {
      draft["updates"] = d.updates;
      if (d.howSent !== undefined && ["changed", "corrected", "open"].includes(d.howSent)) draft["how"] = d.howSent;
    }
    const facts: Record<string, string> = {};
    const day = d.occurredOn === undefined ? null : parseCalendarDate(d.occurredOn);
    if (day !== null) facts["occurredOn"] = day.text;
    const saidBy = d.saidBy === undefined ? null : saidByOf(d.saidBy);
    if (saidBy !== null) facts["saidBy"] = saidBy;
    const status = d.status === undefined ? null : statusOf(d.status);
    if (status !== null) facts["status"] = status;
    const about = aboutOf(d.about);
    // OM-11 P5: the due date, read by the product's own readers as session_end reads it (a done whose date has
    // passed keeps it as occurredOn instead). `at` is the day the writes are made, as session_end passes it.
    if (live !== undefined && d.eventDate !== undefined) {
      const ev = await readEventDate({ eventDate: d.eventDate, ...(d.status === undefined ? {} : { status: d.status }), ...(facts["occurredOn"] === undefined ? {} : { occurredOn: facts["occurredOn"] }), ...(d.updates === undefined ? {} : { updates: d.updates }) }, today, cp.store.zone());
      Object.assign(draft, ev.fields);
      // The status the date rule read is the one stored (the product cleans a synonym before both).
      if (ev.status !== null) facts["status"] = ev.status;
      if (ev.occurredOn !== null) {
        facts["occurredOn"] = ev.occurredOn;
        live.counts.eventDatesMovedToOccurred += 1;
      }
    }
    try {
      const ctx = { session, scope: SCOPE, model: MODEL, siblings: [...siblings], ...(Object.keys(facts).length === 0 ? {} : { facts }), ...(about === null ? {} : { about }), ...(live === undefined ? {} : { at: today }) };
      const r = await cp.submitSessionEnd(draft, ctx);
      if (r.memoryId !== null) siblings.push(r.memoryId);
      if (about !== null && r.deposited && r.memoryId !== null) cp.store.setAbout(r.memoryId, about, { by: "writer" });
      if (r.deposited) minted += 1;
      if (live !== undefined && r.deposited && r.memoryId !== null) {
        if (typeof draft["eventDate"] === "string") live.counts.eventDates += 1;
        try {
          live.echoes.push(echoOf(cp, r, session));
        } catch (err) {
          log(`  ${session}: neighbours threw (memory kept): ${(err as Error).message.slice(0, 80)}`);
        }
      }
    } catch (err) {
      log(`  ${session}: deposit threw: ${(err as Error).message.slice(0, 80)}`);
    }
  }
  return minted;
}

async function boundary(cp: Store, date: string): Promise<void> {
  await cp.sessionEnd({ date, at: date, sweep: { skipped: "not-opted-in" } });
}

async function write(system: string, prompt: string): Promise<{ text: string; usd: number; inTok: number; outTok: number; stop: string | null }> {
  if (values.transport === "claude-p") return claudeP(MODEL, system, prompt, userDir, (why) => log(`  claude -p: ${why}`));
  if (values.transport !== "api") throw new Error(`transport claude-p|api, not ${values.transport}`);
  // No `thinking` field: the API's default for the model. Opus 5.5 rejects `{type: "disabled"}`, and `claude -p` (the
  // reported runs) leaves thinking on for it too; effort is likewise left at the default. Added after the run tags.
  const r = await new Anthropic({ maxRetries: 6 }).messages.create({ model: MODEL, max_tokens: 16000, system, messages: [{ role: "user", content: prompt }] });
  const text = r.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  return { text, usd: PRICES[MODEL] === undefined ? 0 : (r.usage.input_tokens * PRICES[MODEL]!.input + r.usage.output_tokens * PRICES[MODEL]!.output) / 1e6, inTok: r.usage.input_tokens, outTok: r.usage.output_tokens, stop: r.stop_reason };
}

/** chat_time as the harness sends it (ISO), or LoCoMo's own "1:56 pm on 8 May, 2023". */
function timeOf(v: unknown): { at: number; label: string } {
  const s = String(v ?? "").replace(/\s+UTC$/, "");
  const iso = Date.parse(s);
  const at = Number.isNaN(iso) ? parseLocomoDate(s) : iso;
  const d = new Date(at);
  const h = d.getUTCHours();
  const label = `${h % 12 === 0 ? 12 : h % 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"} on ${d.getUTCDate()} ${d.toLocaleString("en-US", { month: "long", timeZone: "UTC" })}, ${d.getUTCFullYear()}`;
  return { at, label };
}

async function add(): Promise<void> {
  const req = await stdin();
  const a = String(req["speaker_a"]);
  const b = String(req["speaker_b"]);
  const key = String(req["session_key"]);
  const { at, label } = timeOf(req["chat_time"]);
  const n = Number(/(\d+)$/.exec(key)?.[1] ?? "0");
  const turns = req["turns"] as LTurn[];
  mkdirSync(storeDir, { recursive: true });
  const meta: Meta = readMeta() ?? { speakerA: a, speakerB: b, lastAt: 0, sessions: [], memories: 0, chapters: 0, usd: 0, inTok: 0, outTok: 0, counterparts: packageVersion(), writerModel: MODEL, writerPromptSha: WRITE_SHA, transport: String(values.transport) };
  if (meta.writerPromptSha !== WRITE_SHA) throw new Error(`this store was written with prompt ${meta.writerPromptSha}, not ${WRITE_SHA}`);
  if (meta.sessions.includes(key)) return out({ ok: true, skipped: "already written", session: key });
  const session = `s${n}`; // recall prints a session label cut to 8 characters, so keep it short ("session s3"); one store per user
  const system = ROUND2 ? writerPromptRound2(meta.speakerA, meta.speakerB) : writerPrompt(meta.speakerA, meta.speakerB);
  const s: LSession = { n, at, label, turns };
  const day = new Date(at).toISOString().slice(0, 10);
  let now = at;
  const cp = openStore(storeDir, () => now);
  let minted = 0;
  let chapters = 0;
  try {
    await boundary(cp, day);
    let reply: ReturnType<typeof parseWriterReply> | null = null;
    for (let attempt = 1; attempt <= 3 && reply === null; attempt++) {
      const r = await write(system, renderSession(s, existingMemories(cp)));
      meta.usd += r.usd;
      meta.inTok += r.inTok;
      meta.outTok += r.outTok;
      if (r.stop === "max_tokens") log(`  ${session}: reply cut off at max_tokens (keeping what parses)`);
      try {
        reply = parseWriterReply(r.text, (how) => log(`  ${session}: writer JSON ${how}`));
      } catch (err) {
        log(`  ${session}: unreadable reply (attempt ${attempt}): ${(err as Error).message.slice(0, 100)}`);
      }
    }
    if (reply === null) throw new Error(`writer gave no usable JSON for ${session}`);
    now = at + 60 * 60_000;
    minted = await deposit(cp, reply.drafts, session, day);
    for (const c of reply.chapters) {
      const about = aboutOf(c.about);
      const opts = { day: n, happenedOn: day, model: MODEL, scope: SCOPE, ...(c.title === undefined ? {} : { title: c.title }), ...(about === null ? {} : { about }) };
      if (cp.appendEpisode(session, c.text, opts).appended) chapters += 1;
    }
    await boundary(cp, day);
    await backfillVectors({ counterpart: cp, embedder: embedder(), limit: 1_000_000 });
    const left = cp.store.unembeddedCount();
    if (left > 0) throw new Error(`${left} memories left unembedded`);
  } finally {
    cp.close();
  }
  meta.lastAt = Math.max(meta.lastAt, at);
  meta.sessions.push(key);
  meta.memories += minted;
  meta.chapters += chapters;
  writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  log(`${session}: ${minted} memories, ${chapters} chapters, $${meta.usd.toFixed(3)} so far`);
  out({ ok: true, session: key, memories: minted, chapters });
}

/** Cut a recall page's "next N, titles only" block (through its "read any whole …" line): the next page shows them. */
export function dropTitleList(text: string): string {
  return text.replace(/\n*next \d+, titles only[^\n]*\n(?:[^\n]*\n)*?read any whole with ids:[^\n]*/, "");
}

async function search(): Promise<void> {
  const req = await stdin();
  const query = String(req["query"]);
  const topK = Math.max(1, Number(values["top-k"]));
  const meta = readMeta();
  if (meta === null || !existsSync(join(storeDir, "counterparts.sqlite"))) return out({ ok: true, text: "", ids: [], pages: 0 });
  // The question's own date when the harness sends it (LME mode's client does); else the day after the latest session.
  const asked = req["question_date"];
  const now = typeof asked === "string" && asked !== "" ? clockOf(asked) : meta.lastAt + 24 * 3600_000;
  const work = mkdtempSync(join(tmpdir(), "cp-omnimem-"));
  const dir = join(work, "store");
  const started = performance.now();
  try {
    cpSync(storeDir, dir, { recursive: true });
    const cp = openStore(dir, () => now);
    const texts: string[] = [];
    const ids: string[] = [];
    let pages = 0;
    try {
      const server = new McpServer({ counterpart: cp, embedder: embedder(), scope: dir, registryDir: dir, scopesFile: join(work, "scopes.json"), now: () => now });
      for (let page = 1; ids.length < topK; page++) {
        const r = await server.call("recall", page === 1 ? { question: query, mode: "facts" } : { question: query, mode: "facts", page });
        const raw = (r.content ?? []).map((c: { type: string; text?: string }) => (c.type === "text" ? (c.text ?? "") : "")).join("\n");
        const payload = (r.structuredContent ?? JSON.parse(raw)) as { ids?: string[]; answer?: string };
        const text = typeof payload.answer === "string" ? payload.answer : raw;
        const got = payload.ids ?? [];
        pages += 1;
        if (got.length === 0) {
          // OM-11 B3: the page's own words when nothing came back (a live session reads them too); off, as bridge-047.
          if (KEEP_EMPTY_PAGE && texts.length === 0 && text.trim() !== "") texts.push(text);
          break;
        }
        if (texts.length > 0) texts[texts.length - 1] = dropTitleList(texts[texts.length - 1]!);
        texts.push(text);
        ids.push(...got);
        if (got.length < 10) break;
      }
    } finally {
      cp.close();
    }
    out({ ok: true, text: texts.join("\n\n"), ids, pages, ms: Math.round(performance.now() - started) });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function del(): void {
  rmSync(userDir, { recursive: true, force: true });
  out({ ok: true, deleted: userDir });
}

/**
 * BEAM mode's add: one OmniMemEval BEAM session (one BEAM batch) as one lived day, as run.ts's `ingest` wrote a day
 * on 10-20. `chat_time` is the batch's time_anchor (midnight UTC); pair i is at 09:00 + i minutes; the day goes to
 * the writer in parts of at most 24,000 chars at pair boundaries (`beam.ts`), each part one writer call with the
 * titles of the memories so far (cap 150), its memories deposited a minute after its last pair, its journal entry
 * appended to the day's one chapter; the keyless boundary runs at the day's start and end. Each finished part is
 * checkpointed in meta.json, so a retried batch picks up after the last part written instead of writing it twice.
 * `lastAt` is the day at 10:00, so search's clock (lastAt + 1 day) is the 10-20 answer clock (last day + 1, 10:00).
 */
async function addBeam(): Promise<void> {
  const req = await stdin();
  const key = String(req["session_key"]);
  if (req["chat_time"] === undefined || req["chat_time"] === null || req["chat_time"] === "") throw new Error(`${key}: no chat_time (a BEAM batch is dated by its time_anchor)`);
  const { at } = timeOf(req["chat_time"]);
  const dayStart = Math.floor(at / 86_400_000) * 86_400_000;
  if (dayStart !== at) log(`  ${key}: chat_time ${String(req["chat_time"])} is not midnight UTC; the day is ${new Date(dayStart).toISOString().slice(0, 10)}`);
  const n = Number(/(\d+)$/.exec(key)?.[1] ?? "0");
  const turns: BTurn[] = (req["turns"] as { speaker: string; text: string }[]).map((t) => {
    if (t.speaker !== "user" && t.speaker !== "assistant") throw new Error(`${key}: a BEAM turn from "${t.speaker}" (user or assistant only)`);
    return { role: t.speaker, content: stripMarkers(t.text) };
  });
  mkdirSync(storeDir, { recursive: true });
  const meta = (readMeta() as BeamMeta | null) ?? { speakerA: "user", speakerB: "assistant", lastAt: 0, sessions: [], memories: 0, chapters: 0, usd: 0, inTok: 0, outTok: 0, counterparts: packageVersion(), writerModel: MODEL, writerPromptSha: WRITE_SHA, transport: String(values.transport), writer: "beam", parts: 0, drafts: 0, lastDay: 0, partsDone: {}, ...(LIVE ? { live: newLiveCounts() } : {}) };
  // One road per store: a store written with live writes on refuses them off, and the other way round.
  if ((meta.live !== undefined) !== LIVE) throw new Error(`this store was written with COUNTERPARTS_LIVE_WRITES=${meta.live !== undefined ? "on" : "off"}`);
  if (meta.writerPromptSha !== WRITE_SHA) throw new Error(`this store was written with prompt ${meta.writerPromptSha}, not ${WRITE_SHA}`);
  // OM-11 B2: the names map a store was written with is recorded, and a different one refused.
  if (OWNER_NAMES_SHA !== null) {
    const m = meta as BeamMeta & { ownerNamesSha?: string };
    if (m.ownerNamesSha === undefined && meta.sessions.length === 0 && Object.keys(meta.partsDone).length === 0) m.ownerNamesSha = OWNER_NAMES_SHA;
    if (m.ownerNamesSha !== OWNER_NAMES_SHA) throw new Error(`this store was written with names map ${m.ownerNamesSha ?? "(none)"}, not ${OWNER_NAMES_SHA}`);
  }
  if (meta.live !== undefined && meta.live.settlePassSha !== SETTLE_PASS_SHA) throw new Error(`this store's settle pass was ${meta.live.settlePassSha}, not ${SETTLE_PASS_SHA}`);
  if (meta.sessions.includes(key)) return out({ ok: true, skipped: "already written", session: key });
  // A batch that failed part-way stays the store's next batch: OmniMemEval goes on to later batches after a
  // failure, and writing them first would put the store out of order. Refuse them; a re-run resumes that one.
  const unfinished = Object.keys(meta.partsDone).filter((k) => k !== key && !meta.sessions.includes(k));
  if (unfinished.length > 0) throw new Error(`${key}: ${unfinished.join(", ")} is unfinished; re-run to finish it first`);
  if (dayStart < meta.lastDay) throw new Error(`${key}: dated ${new Date(dayStart).toISOString().slice(0, 10)}, before the last batch written (${new Date(meta.lastDay).toISOString().slice(0, 10)})`);
  const system = LIVE ? beamWriterPromptLive(PERSON) : beamWriterPrompt();
  const lived = batchDay(n, dayStart, turns);
  const parts = chunkDay(lived, CHUNK_CHARS);
  const done = meta.partsDone[key] ?? 0;
  if (done > 0) log(`  b${n}: resuming after part ${done} of ${parts.length}`);
  const save = (): void => writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  meta.partsDone[key] = done; // marked unfinished before the first writer call
  save();
  // The clock starts at the day's first pair, or on resume where the last finished part's deposit left it.
  let now = done > 0 ? parts[done - 1]!.sessions[parts[done - 1]!.sessions.length - 1]!.at + 60_000 : (lived.sessions[0]?.at ?? dayStart);
  const cp = openStore(storeDir, () => now);
  let minted = 0;
  let chapters = 0;
  let drafts = 0;
  try {
    await boundary(cp, lived.day);
    for (let p = done; p < parts.length; p++) {
      const part = parts[p]!;
      const prompt = ownerLine() + renderDay(part, existingMemories(cp), { n: p + 1, of: parts.length });
      let reply: ReturnType<typeof parseWriterReply> | null = null;
      for (let attempt = 1; attempt <= 3 && reply === null; attempt++) {
        const r = await write(system, prompt);
        meta.usd += r.usd;
        meta.inTok += r.inTok;
        meta.outTok += r.outTok;
        if (r.stop === "max_tokens") log(`  b${n} part ${p + 1}: reply cut off at max_tokens (keeping what parses)`);
        try {
          reply = parseWriterReply(r.text, (how) => log(`  b${n} part ${p + 1}: writer JSON ${how}`));
        } catch (err) {
          log(`  b${n} part ${p + 1}: unreadable reply (attempt ${attempt}): ${(err as Error).message.slice(0, 100)}`);
        }
      }
      if (reply === null) {
        save();
        throw new Error(`writer gave no usable JSON for b${n} part ${p + 1}`);
      }
      now = part.sessions[part.sessions.length - 1]!.at + 60_000;
      const live = LIVE ? { echoes: [] as WriteEcho[], counts: meta.live! } : undefined;
      const got = await deposit(cp, reply.drafts, `b${n}p${p}`, lived.day, live);
      let gotChapters = 0;
      for (const c of reply.chapters) {
        const about = aboutOf(c.about);
        const opts = { day: n, happenedOn: lived.day, model: MODEL, scope: SCOPE, ...(c.title === undefined ? {} : { title: c.title }), ...(about === null ? {} : { about }) };
        if (cp.appendEpisode(`b${n}`, c.text, opts).appended) gotChapters += 1;
      }
      // OM-11 P4: the settle pass, before the part is checkpointed (a resume redoes the part, as before).
      if (live !== undefined) await settlePass(cp, system, prompt, live.echoes, `b${n}p${p}`, meta, `b${n} part ${p + 1}`);
      minted += got;
      chapters += gotChapters;
      drafts += reply.drafts.length;
      meta.memories += got;
      meta.chapters += gotChapters;
      meta.drafts += reply.drafts.length;
      meta.parts += 1;
      meta.partsDone[key] = p + 1;
      save();
      log(`  b${n} part ${p + 1}/${parts.length}: ${got} of ${reply.drafts.length} memories in, ${gotChapters} journal entries, $${meta.usd.toFixed(3)} so far`);
    }
    await boundary(cp, lived.day);
    await backfillVectors({ counterpart: cp, embedder: embedder(), limit: 1_000_000 });
    const left = cp.store.unembeddedCount();
    if (left > 0) throw new Error(`${left} memories left unembedded`);
  } finally {
    cp.close();
  }
  meta.lastAt = Math.max(meta.lastAt, lastAtFor(dayStart));
  meta.lastDay = Math.max(meta.lastDay, dayStart);
  meta.sessions.push(key);
  save();
  log(`b${n} (${lived.day}): ${parts.length} parts, ${lived.sessions.length} sessions, ${minted} memories, ${chapters} journal entries, $${meta.usd.toFixed(3)} so far`);
  out({ ok: true, session: key, day: lived.day, parts: parts.length, sessions: lived.sessions.length, drafts, memories: minted, chapters });
}

/**
 * LME mode's add: one LongMemEval haystack session as one writer call, at its own time (`lme.ts`). The writer is
 * BEAM mode's (the same prompt, sha-checked at start, and the same day renderer): TODAY is the session's day, the
 * session is shown under its dataset label, with the titles of the memories so far (cap 150). The keyless boundary
 * runs before and after; the memories go in a minute after the session's time through the product's deposit road,
 * the journal entry is the session's chapter. As in BEAM mode, an unfinished session is checkpointed in meta.json
 * (partsDone), later sessions are refused until it is finished, and a session dated before the latest one written
 * is refused (the Python side sends a store's sessions in time order). `lastAt` is the latest session's time.
 */
async function addLme(): Promise<void> {
  const req = await stdin();
  const key = String(req["session_key"]);
  if (req["chat_time"] === undefined || req["chat_time"] === null || req["chat_time"] === "") throw new Error(`${key}: no chat_time (an LME session is dated by its haystack date)`);
  const at = clockOf(String(req["chat_time"]));
  const n = Number(/(\d+)$/.exec(key)?.[1] ?? "0");
  const turns: BTurn[] = (req["turns"] as { speaker: string; text: string }[]).map((t) => {
    if (t.speaker !== "user" && t.speaker !== "assistant") throw new Error(`${key}: an LME turn from "${t.speaker}" (user or assistant only)`);
    return { role: t.speaker, content: t.text };
  });
  mkdirSync(storeDir, { recursive: true });
  const meta = (readMeta() as LmeMeta | null) ?? { speakerA: "user", speakerB: "assistant", lastAt: 0, sessions: [], memories: 0, chapters: 0, usd: 0, inTok: 0, outTok: 0, counterparts: packageVersion(), writerModel: MODEL, writerPromptSha: BEAM_PROMPT_SHA, transport: String(values.transport), writer: "lme", parts: 0, drafts: 0, partsDone: {} };
  if (meta.sessions.includes(key)) return out({ ok: true, skipped: "already written", session: key });
  const unfinished = Object.keys(meta.partsDone).filter((k) => k !== key && !meta.sessions.includes(k));
  if (unfinished.length > 0) throw new Error(`${key}: ${unfinished.join(", ")} is unfinished; re-run to finish it first`);
  if (at < meta.lastAt) throw new Error(`${key}: dated ${new Date(at).toISOString()}, before the latest session written (${new Date(meta.lastAt).toISOString()}); sessions must come in time order`);
  const system = beamWriterPrompt();
  const lived = sessionDay(n, at, turns);
  const parts = chunkDay(lived, CHUNK_CHARS); // one part: a session is never cut
  const done = meta.partsDone[key] ?? 0;
  if (done > 0) log(`  s${n}: resuming after part ${done} of ${parts.length}`);
  const save = (): void => writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  meta.partsDone[key] = done; // marked unfinished before the first writer call
  save();
  let now = done > 0 ? at + 60_000 : at;
  const cp = openStore(storeDir, () => now);
  let minted = 0;
  let chapters = 0;
  let drafts = 0;
  try {
    await boundary(cp, lived.day);
    for (let p = done; p < parts.length; p++) {
      const part = parts[p]!;
      const prompt = renderDay(part, existingMemories(cp), { n: p + 1, of: parts.length });
      let reply: ReturnType<typeof parseWriterReply> | null = null;
      for (let attempt = 1; attempt <= 3 && reply === null; attempt++) {
        const r = await write(system, prompt);
        meta.usd += r.usd;
        meta.inTok += r.inTok;
        meta.outTok += r.outTok;
        if (r.stop === "max_tokens") log(`  s${n}: reply cut off at max_tokens (keeping what parses)`);
        try {
          reply = parseWriterReply(r.text, (how) => log(`  s${n}: writer JSON ${how}`));
        } catch (err) {
          log(`  s${n}: unreadable reply (attempt ${attempt}): ${(err as Error).message.slice(0, 100)}`);
        }
      }
      if (reply === null) {
        save();
        throw new Error(`writer gave no usable JSON for s${n}`);
      }
      now = part.sessions[part.sessions.length - 1]!.at + 60_000;
      const got = await deposit(cp, reply.drafts, `s${n}`, lived.day);
      let gotChapters = 0;
      for (const c of reply.chapters) {
        const about = aboutOf(c.about);
        // The chapter's day is the session's place in time order (sessions written before it + 1), as our own
        // harness numbered lived days in time order; `n` (the dataset index) stays the session id.
        const opts = { day: meta.sessions.length + 1, happenedOn: lived.day, model: MODEL, scope: SCOPE, ...(c.title === undefined ? {} : { title: c.title }), ...(about === null ? {} : { about }) };
        if (cp.appendEpisode(`s${n}`, c.text, opts).appended) gotChapters += 1;
      }
      minted += got;
      chapters += gotChapters;
      drafts += reply.drafts.length;
      meta.memories += got;
      meta.chapters += gotChapters;
      meta.drafts += reply.drafts.length;
      meta.parts += 1;
      meta.partsDone[key] = p + 1;
      save();
    }
    await boundary(cp, lived.day);
    await backfillVectors({ counterpart: cp, embedder: embedder(), limit: 1_000_000 });
    const left = cp.store.unembeddedCount();
    if (left > 0) throw new Error(`${left} memories left unembedded`);
  } finally {
    cp.close();
  }
  meta.lastAt = Math.max(meta.lastAt, at);
  meta.sessions.push(key);
  save();
  log(`s${n} (${lived.day}): ${minted} of ${drafts} memories in, ${chapters} journal entries, $${meta.usd.toFixed(3)} so far`);
  out({ ok: true, session: key, day: lived.day, parts: parts.length, drafts, memories: minted, chapters });
}

if (cmd === "add") {
  // One writer per store: a store written in one mode refuses the other.
  const was = (readMeta() as Partial<BeamMeta | LmeMeta> | null)?.writer ?? (existsSync(metaPath) ? "locomo" : WRITER);
  if (was !== WRITER) throw new Error(`this store was written by the ${was} writer; COUNTERPARTS_WRITER is ${WRITER}`);
  await (WRITER === "beam" ? addBeam() : WRITER === "lme" ? addLme() : add());
}
else if (cmd === "search") await search();
else if (cmd === "delete") del();
else throw new Error(`usage: bridge.ts add|search|delete --dir <dir>`);
