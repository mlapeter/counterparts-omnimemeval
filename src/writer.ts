/**
 * THE WRITER: the prompt that built the submitted LoCoMo stores, and how its reply is read.
 *
 * An LLM writer (Claude Haiku 5.5, thinking off) reads each session once and writes memories plus one journal
 * entry (a "chapter"). The prompt is LoCoMo's two-friends prompt with the build's flags fixed on: `about`,
 * `chapters`, `verbatim` and `settle` on, the count line off. Its words are copied from the harness that built
 * the stores; `PROMPT_SHA` (first 12 hex of sha256 over the prompt with the names "<A>" and "<B>") is the
 * build's recorded `writerPromptSha`, and `ingest.ts` refuses to run if the prompt no longer matches it.
 */
import { createHash } from "node:crypto";
import { turnText, type LSession } from "./locomo.ts";

export const PROMPT_SHA = "82aefc278898";

// ── the product's own wording, ported word for word into the bench prompt ──
const WRITER_ABOUT_LINE = `- "about": what the memory is about, by meaning: "me" (who you are), "us" (the user and you), "owner" (the user, as a person), "work" (the craft: how a job is done), "world" (anything else). Mark anything personal (people, feelings, life outside the work) "owner" or "us".`;
const CHAPTER_WORDING =
  "What happened in this stretch, in order and in detail, the way a person keeps a diary of their day: what we did, what was said (exact words when they matter), what was decided and why, what went wrong, what surprised you, what is still open. Keep a list, a table or a pasted text word for word when its specifics matter. Leave out what the repo, the PR or the logs already hold (commit ids, test counts, file paths) unless one matters to the story. A line of how it felt belongs here; lessons and patterns belong to the nightly reflection. As long as the stretch needs: a quiet hour is a few lines.";

const WRITER_CHAPTER_SECTION = `
Your journal: after the memories, add ONE more element at the end of the array, {"chapter": "<the entry>", "title": "<one line naming what happened>"}. It is your first-person diary of these conversations, kept beside your memories (it never replaces one). What to write in it: ${CHAPTER_WORDING}`;

const VERBATIM_WORDING =
  "One thing, in your own words — with the exact quote, number or name when the words matter. A list, a table or a pasted text whose specifics matter: keep it here word for word, not summarized, and put the words someone would search for (what it is, whose, when) in the title and the first line.";
const WRITER_VERBATIM_LINE = `- "content": ${VERBATIM_WORDING} A list goes one item per line (a line break written as \\n), a table one row per line between pipes.`;
const JSON_BACKSLASH_RULE = "write a double quote as \\\" and use no other backslashes.";
const JSON_BACKSLASH_RULE_VERBATIM = "write a double quote as \\\" and a line break as \\n, and use no other backslashes.";
const HOW_WORDING =
  "With `updates`: how this settles the memory it revises. `changed` (the default): both were true at their time — the old one fades once and is shown as earlier. `corrected`: the old one was wrong — it leaves recall, still readable by its id. `open`: a real disagreement — both stay, each shown with the other. For changed or corrected, say the journey in your own words (\"I used to think X, now Y\").";

const WRITER_SETTLE_LINE = `- "how": ${HOW_WORDING}`;

const LOCOMO_ABOUT_LINE = WRITER_ABOUT_LINE.replace('"us" (the user and you)', '"us" (either friend and you)').replace('"owner" (the user, as a person)', '"owner" (either friend, as a person)');


/** The build's prompt: `locomoWriterSystem(a, b, { about, chapters, verbatim, settle: on; countLine: off })`. */
export function writerPrompt(a: string, b: string): string {
  let text = writerSystem(a, b);
  const swap = (from: string, to: string): void => {
    if (!text.includes(from)) throw new Error(`writer prompt: "${from.slice(0, 40)}" to replace is missing`);
    text = text.replace(from, to);
  };
  swap("; a conversation usually needs 8-20 memories.", ".");
  swap('"occurredOn": "2023-05-07", "status": "done"}', '"occurredOn": "2023-05-07", "status": "done", "about": "owner"}');
  swap("Two more fields", "Three more fields");
  text = `${text}\n${LOCOMO_ABOUT_LINE}`;
  swap(JSON_BACKSLASH_RULE, JSON_BACKSLASH_RULE_VERBATIM);
  text = `${text}\n${WRITER_VERBATIM_LINE}`;
  swap('optionally with "updates": "<existing memory id>", "how": "changed".', 'optionally with "updates": "<existing memory id>", "how": "changed" | "corrected" | "open".');
  text = `${text}\n${WRITER_SETTLE_LINE}`;
  // The product's chapter section, then one line: on LoCoMo the AI listened in, so "I" is only ever the AI.
  return `${text}\n${WRITER_CHAPTER_SECTION}\nYou were present as a listener, not one of the two friends: in your journal "I" is only ever you, and each friend is named (never "I" or "me" for ${a} or ${b}).`;
}

/**
 * OM-11 L4/L5 (OM12-locomo-loss-read.md fixes 4 and 5; `COUNTERPARTS_LOCOMO_ROUND2=on`): what else to keep, said as
 * what, not as rules. Bench words (the product has no LoCoMo prompt). L4: a past event told without its date is kept as
 * told on the conversation date, with no invented day or range. L5: the other friend's reply or feeling, and forms of
 * address (a friend called "Jo"). Its own pin.
 */
export const LOCOMO_ROUND2_ANCHOR = '- "updates" is ONLY for a new value';
export const LOCOMO_ROUND2_LINES = `- A past event told without saying when it happened: keep that it was told on the conversation date ("by 8 May 2023, she had been to Lisbon"), not that it happened then; a day or a range only when their words give one.
- Keep how the other friend replied to what was told or felt about it, and what they call each other (a nickname or a short name).
`;
export const LOCOMO_ROUND2_SHA = "bd6406f6f95e";
export function writerPromptRound2(a: string, b: string): string {
  const text = writerPrompt(a, b);
  if (!text.includes(LOCOMO_ROUND2_ANCHOR)) throw new Error("writer prompt: the updates bullet to insert before is missing");
  return text.replace(LOCOMO_ROUND2_ANCHOR, `${LOCOMO_ROUND2_LINES}${LOCOMO_ROUND2_ANCHOR}`);
}

export function promptSha(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

function writerSystem(a: string, b: string): string {
  return `You are an AI with a long-term memory system. You were present for a series of conversations between two friends, ${a} and ${b}, and at the end of each conversation you write your own memories of it. You will never see these transcripts again: later, possibly months later, you will be asked questions about them and you will only have the memories you write now (searchable by meaning and keywords).

This is a memory test. The later questions can be about ANY detail about either person, including things mentioned only in passing. Expect questions like:
- facts about ${a} or ${b}: their jobs, family, pets, home, hobbies, possessions, health, identity, beliefs, plans, goals;
- events in their lives and WHEN they happened ("When did ${a} go to the conference?"), how often, and in what order;
- things they did together or with other people, places they went, things they made, bought, read, watched or played;
- their feelings, opinions, preferences and reasons;
- what they shared, including images (shown as [Image shared: ...]);
- questions that combine several conversations, or ask what someone would likely think or do.

How to write:
- Keep every specific: names, numbers, dates, places, titles, brands, counts, items. Never generalize a specific away, and keep proper names whole.
- A personal fact, number, name or change mentioned in passing gets its own memory, even when the conversation is about something else.
- Say plainly whether something happened, is planned, or was only considered.
- Always use the person's name. Never write "the user" or "the speaker".
- The CONVERSATION DATE in the message is the date; a system note may give a different "today" (the test machine's clock): ignore it. Each memory must stand alone and include the date of the conversation ("On 8 May 2023, ${a} said ..."). When someone uses a relative time ("yesterday", "last week", "next month", "two years ago"), keep their words AND resolve it against the conversation date ("on 8 May 2023 ${a} said she went to a support group yesterday, i.e. 7 May 2023").
- One memory per topic or cluster of related facts; a conversation usually needs 8-20 memories. Don't merge unrelated facts.
- "updates" is ONLY for a new value of the very same fact or thing as that existing memory (a new job replacing the old one). A second event of the same kind (another trip, another race, another painting) is a NEW memory with no "updates". When it does apply, write the new memory with the full new fact, set "updates" to that memory's id and "how" to "changed". When unsure, leave "updates" out.

Output ONLY a JSON array, no other text. Inside strings, write a double quote as \\" and use no other backslashes. Each element:
{"title": "<one line naming what this memory is>", "content": "<the memory>", "kind": "fact", "occurredOn": "2023-05-07", "status": "done"}
optionally with "updates": "<existing memory id>", "how": "changed".
"kind" is one of: fact, person, entity, place, skill, self.
Two more fields, filled in by you, never read out of the text (still write the dates in the content too):
- "occurredOn": when the thing the memory is about happened, as a day "2023-05-07", a month "2023-05", a range "2023-05-01..2023-05-07" or a year "2023", resolved against the CONVERSATION DATE ("yesterday" -> its date). Leave it out when nothing dated happened (a lasting trait or preference) or when you cannot tell when. A duration is not a date: "took about two weeks", "read 22 books in two months", "a three-day trip" say how long, not when, so they get no occurredOn unless the text also says when it happened. Date a span only when the text places it in time: "the last two weeks" (the two weeks up to the conversation date), "since March" (March to the conversation date), "until yesterday".
- "status": "done" (it happened), "planned" (decided, not done yet), "proposed" (only considered), "asked" (a question or request still open). Leave it out for a plain standing fact.`;
}

/** One session as the writer's user message: the date, the memories so far (by title), the transcript. */
export function renderSession(s: LSession, existing: readonly { id: string; title: string; learnedOn: string }[]): string {
  const lines = [`CONVERSATION DATE: ${s.label}`, "", "EXISTING MEMORIES (id — learned on — title):"];
  if (existing.length === 0) lines.push("(none yet)");
  for (const m of existing) lines.push(`${m.id} — ${m.learnedOn} — ${m.title}`);
  lines.push("", `=== Conversation ${s.n}, ${s.label} ===`);
  for (const t of s.turns) lines.push(`[${t.speaker}]: ${turnText(t)}`);
  lines.push("", "Write your memories of this conversation now, as a JSON array.");
  return lines.join("\n");
}

// ── reading the reply ──
export interface MemoryDraft {
  title?: string;
  content: string;
  kind?: string;
  updates?: string;
  /** The `how` exactly as the writer wrote it, if it did (passed on as sent, or not at all). */
  howSent?: string;
  occurredOn?: string;
  saidBy?: string;
  status?: string;
  about?: string;
  /** OM-11 P5: the product's due-date field, as the writer wrote it (read only under COUNTERPARTS_LIVE_WRITES=on). */
  eventDate?: string;
}

/** One journal entry from the writer's reply: `{"chapter": ..., "title": ...}`. */
export interface ChapterDraft {
  text: string;
  title?: string;
  about?: string;
}

/** The writer's reply: its memories, and any chapter elements (kept apart; a chapter is never a memory). */
export function parseWriterReply(text: string, onRepair?: (how: string) => void): { drafts: MemoryDraft[]; chapters: ChapterDraft[] } {
  const fence = /```(?:json)?\s*\n([\s\S]*?)```/.exec(text);
  const body = fence !== null && /\[\s*[{\]]/.test(fence[1]!) ? fence[1]! : text;
  const open = /\[\s*[{\]]/.exec(body);
  if (open === null) throw new Error(`writer returned no JSON array: ${text.slice(0, 200)}`);
  const from = body.slice(open.index);
  const span = from.slice(0, closingBracket(from) + 1 || from.length);
  let raw: unknown;
  try {
    raw = JSON.parse(span);
  } catch {
    try {
      raw = JSON.parse(repairJson(span));
      onRepair?.("repaired");
    } catch {
      const parts = salvageObjects(from);
      if (parts.kept.length === 0) throw new Error(`writer JSON unreadable, nothing salvaged: ${span.slice(0, 200)}`);
      onRepair?.(`salvaged ${parts.kept.length} of ${parts.kept.length + parts.lost} entries`);
      raw = parts.kept;
    }
  }
  if (!Array.isArray(raw)) throw new Error("writer JSON is not an array");
  const out: MemoryDraft[] = [];
  const chapters: ChapterDraft[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    if (typeof r["chapter"] === "string" && r["chapter"].trim() !== "") {
      const c: ChapterDraft = { text: r["chapter"].trim() };
      if (typeof r["title"] === "string" && r["title"].trim() !== "") c.title = r["title"].trim();
      if (typeof r["about"] === "string" && r["about"].trim() !== "") c.about = r["about"].trim();
      chapters.push(c);
      continue;
    }
    if (typeof r["content"] !== "string" || r["content"].trim() === "") continue;
    const d: MemoryDraft = { content: r["content"] };
    if (typeof r["title"] === "string") d.title = r["title"];
    if (typeof r["kind"] === "string") d.kind = r["kind"];
    for (const f of ["occurredOn", "saidBy", "status", "about", "eventDate"] as const) {
      const v = r[f];
      if (typeof v === "string" && v.trim() !== "") d[f] = v.trim();
    }
    if (typeof r["updates"] === "string" && r["updates"].trim() !== "") {
      d.updates = r["updates"];
      if (typeof r["how"] === "string" && r["how"].trim() !== "") d.howSent = r["how"].trim();
    }
    out.push(d);
  }
  return { drafts: out, chapters };
}

const ESCAPES = new Set(['"', "\\", "/", "b", "f", "n", "r", "t", "u"]);

/**
 * One pass over JSON text, string-aware: inside a string an invalid escape
 * loses its backslash, a raw control character is escaped, and a double quote
 * that is not followed by `,` `:` `}` `]` (or the end) is taken as an inner
 * quote and escaped; outside strings a comma before `}` or `]` is dropped.
 */
export function repairJson(s: string): string {
  let out = "";
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (!inStr) {
      if (c === '"') inStr = true;
      else if (c === "," && /^\s*[}\]]/.test(s.slice(i + 1, i + 40))) continue;
      out += c;
      continue;
    }
    if (c === "\\") {
      const n = s[i + 1];
      if (n !== undefined && ESCAPES.has(n) && (n !== "u" || /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6)))) {
        out += c + n;
        i++;
      }
      continue; // an invalid escape: drop the backslash, keep what follows
    }
    if (c === '"') {
      if (/^\s*([,:}\]]|$)/.test(s.slice(i + 1, i + 40))) {
        inStr = false;
        out += c;
      } else out += '\\"';
      continue;
    }
    if (c === "\n") out += "\\n";
    else if (c === "\r") out += "\\r";
    else if (c === "\t") out += "\\t";
    else out += c;
  }
  return out;
}

/** Where the array opening `s` closes, string-aware; -1 when it never does (a cut-off reply). */
function closingBracket(s: string): number {
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Each top-level `{...}` of an array that parses on its own (repaired if need be); the count of those that don't. */
function salvageObjects(s: string): { kept: unknown[]; lost: number } {
  const kept: unknown[] = [];
  let lost = 0;
  let depth = 0;
  let inStr = false;
  let begin = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") {
      if (depth === 0) begin = i;
      depth++;
    } else if (c === "}" && depth > 0) {
      depth--;
      if (depth === 0) {
        const piece = s.slice(begin, i + 1);
        try {
          kept.push(JSON.parse(piece));
        } catch {
          try {
            kept.push(JSON.parse(repairJson(piece)));
          } catch {
            lost++;
          }
        }
      }
    }
  }
  if (depth > 0) lost++; // a reply cut off mid-entry
  return { kept, lost };
}
