/**
 * THE BEAM WRITER: the prompt that built our own BEAM 100K stores on 2026-10-20 (run `beam100k-h55mo`, score 0.682
 * on Honcho's judge), and how a lived day is shown to it.
 *
 * That run's writer was the LongMemEval writer, "default" variant, with `about`, `chapters`, `verbatim` and `settle`
 * on (thinking off, titles cap 150, parts of 24,000 chars): `writerSystemFor("default", true, true, {verbatim: true,
 * settle: true})` in counterparts `tools/longmemeval/writer.ts` at 9c8c1831 (bench/beam). The words below are copied
 * from that file, not retyped; `BEAM_PROMPT_SHA` (first 12 hex of sha256 over the prompt) is that run's recorded
 * `writerPromptSha` (runs/beam100k-h55mo/config.json), and the bridge refuses BEAM mode if the prompt no longer
 * matches it. `renderDay` is the same file's day renderer, word for word.
 */
import { createHash } from "node:crypto";

/** tools/longmemeval/honcho.ts @ 9c8c1831. Only "default" is used here. */
export type WriterVariant = "default" | "assistant-detail";

export const BEAM_PROMPT_SHA = "3f68df3491a1";

// ── copied from tools/longmemeval/writer.ts @ 9c8c1831, lines 16-42 ──
export const WRITER_SYSTEM = `You are an AI assistant with a long-term memory system. At the end of each day you write your own memories of that day's conversations with the user. You will never see these transcripts again: later, possibly weeks later, you will be asked questions about them and you will only have the memories you write now (searchable by meaning and keywords).

This is a memory test. The later questions can be about ANY detail, including things mentioned only in passing. Expect questions like:
- facts the user mentioned about themselves, their life, people, pets, possessions, plans, purchases, numbers, places, names;
- the user's preferences, tastes, constraints, and what they liked or disliked;
- how facts CHANGED over time (a new job, a new count, a moved date, a beaten record) — the latest value matters;
- dates, durations and ordering of events ("how many days between", "which happened first", "how long ago");
- occasionally, a specific thing YOU said: a named recommendation, a number, an instruction.

How to write:
- The user's own facts come first. Keep every specific: names, numbers, amounts, prices, dates, titles, brands, places, counts. Never generalize a specific away, and keep proper names whole, with what they belong to ("the Neon Nights street festival", not "a local festival"; "the Ibotta app at Kroger", not just "Ibotta").
- A personal fact, number, name or change mentioned IN PASSING gets its own memory, even when the conversation is about something else: "I've been to three ramen places now", "my sister moved to Denver", "our team's average age is 34", "I usually swim at 7 am". Later questions often ask about exactly these asides.
- What YOU said: keep it brief, and only what the user might plausibly ask back: a specific named recommendation, a number, a time or quantity, an instruction ("I suggested walking 20 minutes after dinner"). Don't record whole lists or tips you gave; never let your own output crowd out the user's facts.
- Say plainly whether something happened, is planned, or was only considered ("the user had the furnace serviced", not "plans to service the furnace" once it is done).
- Dates: TODAY in the message is the date of these conversations. A system note may give a different "today" (the test machine's clock); ignore it. Each memory must stand alone: say who and what, and include the date of the conversation ("On 2023-05-20, the user said ..."). When the event itself happened on another day, give that date too, resolving relative times ("last Tuesday" -> the actual date): "On 2023-05-22 the user said they mailed the forms last Friday, 2023-05-19".
- One memory per topic or cluster of related facts. A long day can need 10-30 memories; a trivial chat can need 2-3. Don't merge unrelated facts.
- Write in plain prose. Refer to the user as "the user" and to yourself as "I".
- "updates" is ONLY for a new value of the very same fact or thing as that existing memory (the commute went from 40 to 25 minutes; the user switched gyms). A second event of the same kind (another race, another sale, another purchase) is a NEW memory with no "updates". When it does apply, write the new memory with the full new fact, set "updates" to that memory's id and "how" to "changed" — or "corrected" only if the user says the earlier statement was wrong. When unsure, leave "updates" out.

Output ONLY a JSON array, no other text. Inside strings, write a double quote as \\" and use no other backslashes. Each element:
{"title": "<one line naming what this memory is>", "content": "<the memory>", "kind": "fact", "occurredOn": "2023-05-19", "saidBy": "owner", "status": "done"}
optionally with "updates": "<existing memory id>", "how": "changed" | "corrected".
"kind" is one of: fact, person, entity, place, skill, self.
Three more fields, filled in by you, never read out of the text (still write the dates in the content too):
- "occurredOn": when the thing the memory is about happened, as a day "2023-05-19", a month "2023-05", a range "2023-05-15..2023-05-21" or a year "2023". Resolve relative times against TODAY ("last Friday" -> its date; "this morning" -> today's date). Something that happened in today's conversation itself (the user decided or asked something) is today's date; something planned is the date it is planned for, when known. Leave it out when nothing dated happened (a standing preference, a lasting trait) or when you cannot tell when. A duration is not a date: "took about two weeks", "watched 22 movies in two weeks", "a three-day trip" say how long, not when, so they get no occurredOn unless the text also says when it happened. Date a span only when the text places it in time: "the last two weeks" (the two weeks up to today), "since March" (March to today), "until yesterday".
- "saidBy": "owner" when the user told you, "self" when it is something you (the assistant) said or recommended, "inferred" when it is your own reading and nobody said it.
- "status": "done" (it happened), "planned" (decided, not done yet), "proposed" (only considered or suggested, not decided), "asked" (a question or request still open). Leave it out for a plain standing fact.`;

// ── the day the writer reads (tools/longmemeval/data.ts @ 9c8c1831: Turn, Session, LivedDay) ──
export interface Turn { role: "user" | "assistant"; content: string }
export interface Session { id: string; at: number; label: string; turns: Turn[] }
export interface LivedDay { day: string; sessions: Session[] }

// ── copied from tools/longmemeval/writer.ts @ 9c8c1831, lines 44-64 ──
export interface ExistingMemory {
  id: string;
  title: string;
  learnedOn: string;
}

export function renderDay(day: LivedDay, existing: readonly ExistingMemory[], part?: { n: number; of: number }): string {
  const lines: string[] = [];
  lines.push(`TODAY: ${day.day}${part !== undefined && part.of > 1 ? ` (part ${part.n} of ${part.of} of today's conversations)` : ""}`, "");
  lines.push("EXISTING MEMORIES (id — learned on — title):");
  if (existing.length === 0) lines.push("(none yet)");
  for (const m of existing) lines.push(`${m.id} — ${m.learnedOn} — ${m.title}`);
  lines.push("", `TODAY'S CONVERSATIONS (${day.sessions.length}):`);
  for (const s of day.sessions) {
    lines.push("", `=== Conversation at ${s.label} ===`);
    for (const t of s.turns) lines.push(`[${t.role === "user" ? "user" : "me (assistant)"}]: ${t.content}`);
  }
  lines.push("", "Write today's memories now, as a JSON array.");
  return lines.join("\n");
}


// ── copied from tools/longmemeval/writer.ts @ 9c8c1831, lines 258-372 ──
/** The "What YOU said" bullet of the default prompt, as written above. */
export const WRITER_ASSISTANT_BRIEF = `- What YOU said: keep it brief, and only what the user might plausibly ask back: a specific named recommendation, a number, a time or quantity, an instruction ("I suggested walking 20 minutes after dinner"). Don't record whole lists or tips you gave; never let your own output crowd out the user's facts.`;

/**
 * HONCHO PARITY, A DISCLOSED LEAK. Honcho's LongMemEval harness reads each
 * question's type before ingestion and, for `single-session-assistant`
 * questions only, observes the assistant instead of the user
 * (honcho a1d689b `tests/bench/longmem.py:439-440, 546-581`; the assistant
 * peer answers, `:718-723`). Under `--honcho-matched` the same knowledge
 * reaches this writer the only way it can: for those questions, the bullet
 * above is replaced by this one. Every other question type gets the default
 * prompt unchanged.
 */
export const WRITER_ASSISTANT_DETAIL = `- What YOU said: record your own outputs in full detail, because the later questions will ask about them. Keep every item of every list you gave, in the order you gave it (with its number when you numbered it), and every recommendation, name, title, brand, place, number, quantity, price, time, step and instruction, with what each one was for. Keep the user's facts too.`;

/** The writer's system prompt for a variant: the default for every question, or the parity variant above. */
/**
 * TUNING-LOG R2-0 (2026-10-10): the `about` field, in session_end's own words
 * (`mcp/tools.ts`, the `about` description), "owner" read as the user the way
 * `saidBy` already reads it. Since Group 1c an unclaimed memory's default
 * salience comes from what it is about (`physics#defaultClaimFor`), and a real
 * session marks it at the Stop ask; a bench writer that never marks leaves
 * every row unmarked. Harness fidelity, the same line for every question;
 * `--writer-about off` leaves it out (and the prompt as it was before R2-0).
 */
export const WRITER_ABOUT_LINE = `- "about": what the memory is about, by meaning: "me" (who you are), "us" (the user and you), "owner" (the user, as a person), "work" (the craft: how a job is done), "world" (anything else). Mark anything personal (people, feelings, life outside the work) "owner" or "us".`;

/**
 * THE CHAPTER (2026-10-11, TUNING-LOG R3-3): the product's chapter wording, word for word (`src/adapters/mcp/tools.ts`
 * CHAPTER `text`, #404, master 3d4356cb), so the bench journals the way a live session does. Keep it in step with
 * the product's text.
 */
export const CHAPTER_WORDING =
  "What happened in this stretch, in order and in detail, the way a person keeps a diary of their day: what we did, what was said (exact words when they matter), what was decided and why, what went wrong, what surprised you, what is still open. Keep a list, a table or a pasted text word for word when its specifics matter. Leave out what the repo, the PR or the logs already hold (commit ids, test counts, file paths) unless one matters to the story. A line of how it felt belongs here; lessons and patterns belong to the nightly reflection. As long as the stretch needs: a quiet hour is a few lines.";

export const WRITER_CHAPTER_SECTION = `
Your journal: after the memories, add ONE more element at the end of the array, {"chapter": "<the entry>", "title": "<one line naming what happened>"}. It is your first-person diary of these conversations, kept beside your memories (it never replaces one). What to write in it: ${CHAPTER_WORDING}`;

/**
 * THE VERBATIM TRIAL (2026-10-15, port of #409, master 15d9cf69): the product's `session_end` `content` field
 * description, word for word (`src/adapters/mcp/tools.ts`, SESSION_END memories.items.content; `remember`'s `text`
 * says the same). Keep it in step with the product's text.
 */
export const VERBATIM_WORDING =
  "One thing, in your own words — with the exact quote, number or name when the words matter. A list, a table or a pasted text whose specifics matter: keep it here word for word, not summarized, and put the words someone would search for (what it is, whose, when) in the title and the first line.";

/** `--writer-verbatim on`: the content field's product description, as a bullet of the bench prompt. */
export const WRITER_VERBATIM_LINE = `- "content": ${VERBATIM_WORDING} A list goes one item per line (a line break written as \\n), a table one row per line between pipes.`;

/**
 * The bench prompt's own words that fight the product's verbatim line: the default "What YOU said" bullet asks for
 * no whole lists. Under `--writer-verbatim on` this clause is dropped (the rest of the bullet stays), so the
 * writer is not told both; the product prompt has no such clause.
 */
export const WRITER_NO_LISTS_CLAUSE = "Don't record whole lists or tips you gave; never";
const WRITER_NO_LISTS_REPLACEMENT = "Never";

/** The JSON rule's backslash clause; under verbatim the one escape a list needs is allowed. */
const JSON_BACKSLASH_RULE = "write a double quote as \\\" and use no other backslashes.";
const JSON_BACKSLASH_RULE_VERBATIM = "write a double quote as \\\" and a line break as \\n, and use no other backslashes.";

/**
 * HOW A WRITE SETTLES WHAT IT REVISES (2026-10-15, port of Group 2 #420 / #427): the product's `how` field
 * description (`src/adapters/mcp/tools.ts#HOW_PROPERTY`), word for word up to its last sentence, which is about a
 * write's RESULT (the held memory shown back) — a reply the one-shot bench writer never reads. Under
 * `--writer-settle on` the harness passes `how` exactly as written (or none: the engine's default `changed`),
 * `open` included, and each entry's earlier siblings, as `session_end` does.
 */
export const HOW_WORDING =
  "With `updates`: how this settles the memory it revises. `changed` (the default): both were true at their time — the old one fades once and is shown as earlier. `corrected`: the old one was wrong — it leaves recall, still readable by its id. `open`: a real disagreement — both stay, each shown with the other. For changed or corrected, say the journey in your own words (\"I used to think X, now Y\").";

export const WRITER_SETTLE_LINE = `- "how": ${HOW_WORDING}`;

const SETTLE_SHAPE_OLD = 'optionally with "updates": "<existing memory id>", "how": "changed" | "corrected".';
const SETTLE_SHAPE_NEW = 'optionally with "updates": "<existing memory id>", "how": "changed" | "corrected" | "open".';

export interface WriterPromptOptions {
  /** `--writer-verbatim on` (port of #409). */
  verbatim?: boolean;
  /** `--writer-settle on` (port of Group 2's `how`). */
  settle?: boolean;
  /** OM-11 P5: the product's `eventDate` field (bridge-048, `COUNTERPARTS_LIVE_WRITES=on`). */
  eventDate?: boolean;
  /** OM-11 B2 (HaluMem): the person lines (bridge-048, `COUNTERPARTS_PERSON_LINES=on`, with live writes). */
  person?: boolean;
}

/**
 * OM-11 B2 (OM10-halumem-loss-read.md; OM-5 follow-up (2)): a live session knows its owner as one person, by name, and
 * what its owner confirmed is its owner's. Bench words, not the product's: the bench writer reads a day cold, so it is
 * told what a live session already holds. The bridge does not know the name (the harness sends turns only); the writer
 * takes it from the conversations.
 */
export const WRITER_PERSON_CLAUSE = 'Refer to the user as "the user" and to yourself as "I".';
export const WRITER_PERSON_REPLACEMENT =
  'Refer to the user as "the user" or by their name (THE USER\'S NAME in the message: you have known it from the start) and to yourself as "I".';
/** The bench's ranking of the user's facts over the assistant's own words; no product counterpart. Dropped under the person lines. */
export const WRITER_COME_FIRST = "The user's own facts come first. ";

/**
 * OM-11 P5 (2026-12-10, Mike's go: "fair if the bridge then mirrors what a live Counterparts session does"): the
 * product's `eventDate` field description, word for word (counterparts@0.4.7 `src/adapters/mcp/tools.ts`
 * EVENT_DATE_PROPERTY, shared by `remember` and each `session_end` entry), up to its last sentence, which is about
 * `recurring`, a field the bench writer is not given. A live session sees this description on every write tool; the
 * bench writer had only `occurredOn`, so a plan's target day had nowhere to go but `occurredOn`.
 */
export const EVENT_DATE_WORDING =
  "A future date it should come back on: \"2026-10-15\", \"2026-10\", \"2026-10-20..2026-10-31\" or words like \"next Friday\". A past date is occurredOn; \"none\" drops it. If the dated thing moves or is cancelled: `updates` with the old memory's id and the new date here (\"none\" to cancel), not a new memory beside it.";

export const WRITER_EVENT_DATE_LINE = `- "eventDate": ${EVENT_DATE_WORDING}`;

/**
 * The bench prompt's own clause that sends a plan's target day to `occurredOn`. The product's `occurredOn` is "When it
 * happened" and a future one is answered with "it means when this happened; a date to be reminded on is eventDate"
 * (`server-args.ts` OCCURRED_ON_FUTURE_NOTE), so under the eventDate option the clause points at `eventDate` instead.
 */
export const OCCURRED_PLANNED_CLAUSE = "something planned is the date it is planned for, when known.";
const OCCURRED_PLANNED_REPLACEMENT = "something planned has not happened yet: the date it is planned for, when known, goes in \"eventDate\", not occurredOn.";

export function writerSystemFor(variant: WriterVariant, about = false, chapters = false, opts: WriterPromptOptions = {}): string {
  let base = writerSystemCore(variant, about);
  if (opts.verbatim === true) {
    if (!base.includes(JSON_BACKSLASH_RULE)) throw new Error("writer prompt: the JSON backslash rule to extend is missing");
    base = base.replace(JSON_BACKSLASH_RULE, JSON_BACKSLASH_RULE_VERBATIM);
    // The default bullet only; the assistant-detail variant already asks for every list.
    base = base.replace(WRITER_NO_LISTS_CLAUSE, WRITER_NO_LISTS_REPLACEMENT);
    base = `${base}\n${WRITER_VERBATIM_LINE}`;
  }
  if (opts.settle === true) {
    if (!base.includes(SETTLE_SHAPE_OLD)) throw new Error("writer prompt: the updates shape to extend is missing");
    base = `${base.replace(SETTLE_SHAPE_OLD, SETTLE_SHAPE_NEW)}\n${WRITER_SETTLE_LINE}`;
  }
  if (opts.person === true) {
    if (!base.includes(WRITER_PERSON_CLAUSE)) throw new Error("writer prompt: the person clause to swap is missing");
    base = base.replace(WRITER_PERSON_CLAUSE, WRITER_PERSON_REPLACEMENT);
    // OM-11 B2, second half (d6, HaluMem round 2 P-F): a live session is not told to play its own words down. The bench
    // bullet ("keep it brief ... never let your own output crowd out the user's facts") and the "occasionally" in the
    // list of what is asked are bench words with no product counterpart; the product's one speaker line is "Say whose
    // words a quote is" (tools.ts QUOTE_SOURCE_TEXT, WK1). Replaced whole, the line found by its start.
    const own = base.split("\n").find((l) => l.startsWith(WRITER_OWN_WORDS_PREFIX));
    if (own === undefined || !base.includes(WRITER_OCCASIONALLY)) throw new Error("writer prompt: the own-words lines to swap are missing");
    if (!base.includes(WRITER_COME_FIRST)) throw new Error("writer prompt: the come-first sentence to drop is missing");
    base = base.replace(own, WRITER_OWN_WORDS_LINE).replace(WRITER_OCCASIONALLY, WRITER_OCCASIONALLY_NEW).replace(WRITER_COME_FIRST, "");
  }
  if (opts.eventDate === true) {
    if (!base.includes(OCCURRED_PLANNED_CLAUSE)) throw new Error("writer prompt: the occurredOn plan clause to swap is missing");
    if (!base.includes("Four more fields")) throw new Error("writer prompt: the field count to extend is missing (eventDate needs about on)");
    base = `${base.replace(OCCURRED_PLANNED_CLAUSE, OCCURRED_PLANNED_REPLACEMENT).replace("Four more fields", "Five more fields")}\n${WRITER_EVENT_DATE_LINE}`;
  }
  return chapters ? `${base}\n${WRITER_CHAPTER_SECTION}` : base;
}

function writerSystemCore(variant: WriterVariant, about: boolean): string {
  let text = WRITER_SYSTEM;
  if (variant !== "default") {
    text = WRITER_SYSTEM.replace(WRITER_ASSISTANT_BRIEF, WRITER_ASSISTANT_DETAIL);
    if (text === WRITER_SYSTEM) throw new Error("writer prompt: the assistant bullet to swap is missing");
  }
  if (!about) return text;
  const example = '"saidBy": "owner", "status": "done"}';
  if (!text.includes(example) || !text.includes("Three more fields")) throw new Error("writer prompt: the fields to extend with about are missing");
  return `${text.replace(example, '"saidBy": "owner", "status": "done", "about": "owner"}').replace("Three more fields", "Four more fields")}\n${WRITER_ABOUT_LINE}`;
}

/** First 12 hex of a prompt's sha256 — what config.json and ingest.json record. */
export function promptSha(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

/** The 10-20 run's prompt: `configureRun({writerAbout, writerChapters, writerVerbatim, writerSettle: true})`, default variant. */
export function beamWriterPrompt(): string {
  return writerSystemFor("default", true, true, { verbatim: true, settle: true });
}

/** OM-11 (bridge-048): the 10-20 prompt plus the product's eventDate field. Its own pinned sha. */
export const LIVE_WRITES_PROMPT_SHA = "07033ca143fd";
export function beamWriterPromptLive(person = false): string {
  return writerSystemFor("default", true, true, { verbatim: true, settle: true, eventDate: true, ...(person ? { person: true } : {}) });
}
export const WRITER_OWN_WORDS_PREFIX = "- What YOU said: keep it brief";
export const WRITER_OWN_WORDS_LINE =
  '- What YOU said: keep what you said that mattered (a named recommendation, a number, a time or quantity, an instruction) as you keep anything else, marked as yours (saidBy "self"). Say whose words a quote is.';
export const WRITER_OCCASIONALLY = "- occasionally, a specific thing YOU said:";
const WRITER_OCCASIONALLY_NEW = "- a specific thing YOU said:";

/** OM-11 B2: the live prompt plus the person lines (`COUNTERPARTS_PERSON_LINES=on`). Its own pin. */
export const LIVE_PERSON_PROMPT_SHA = "5771d091642d";
