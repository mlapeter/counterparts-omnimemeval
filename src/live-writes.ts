/**
 * OM-11 (2026-12-10, bridge-048; Mike's go: "fair if the bridge then mirrors what a live Counterparts session does;
 * disclose in the submission"). Two things a live session does that the bridge left out, on `COUNTERPARTS_LIVE_WRITES=on`
 * in BEAM mode only. Product code is not changed; everything here reads or calls counterparts@0.4.7 as it ships.
 *
 * P5, THE DUE DATE: a live session's `remember` / `session_end` entry has an `eventDate` field ("A future date it should
 * come back on"); the bench writer had none, so "ready by April 10" could only be filed under occurredOn. The prompt side
 * is `beam-writer.ts#beamWriterPromptLive`; `readEventDate` below reads the field with the product's own readers, in
 * the order `session_end` runs them (`server-session-end.ts#depositEntries`: normalizeMemoryFields, readReminderLoose,
 * readWriteFacts, doneDateAsOccurred).
 *
 * P4, THE NEIGHBOURS HINT: a live write comes back with its nearest few existing memories and the product's
 * NEIGHBOURS_HINT ("Is the new one the newer state of the same thing as one of them? Then settle it now"), and the
 * session can answer with `remember {settle: {holds, over, how, why}}`. The product asks a session to save "as it
 * happens, not saved up for the end" (`remember`'s admission), so a value said early in a conversation is already a
 * memory, with an id, when a later value is written: its neighbours are listed the way a `remember` call lists them
 * (`server.ts#remember`: `neighboursOf(deposit, [], NEIGHBOURS, session)`, no sibling exclusion, 3 a write), computed
 * right after each memory lands, so a memory's neighbours are only what existed before it (earlier in the reply, earlier
 * parts, earlier days). After a part's memories are in, the writer is shown what the writes came back with (the
 * product's own objects and hint words: neighbours, a detector slot, a held update) and replies with the settles it
 * makes; each goes through the product's settle (`Counterpart#settleContradiction`, actor "session", as
 * `server.ts#settleOutcome` calls it). The bridge never decides a link: it only accepts a settle between two ids it
 * showed together, and the product's own refusals stand.
 */
import { createHash } from "node:crypto";
import { repairJson } from "./writer.ts";

/** What one write came back with, about settling: the product's own objects (`server.ts` neighboursOf / slotOf / settledOf). */
export interface WriteEcho {
  id: string;
  title: string | null;
  neighbours: { id: string; standing?: string; title: string | null; excerpt: string }[];
  slot?: { pair: string; over: string; title?: string; rule: unknown };
  held?: { over: string; title: string | null; text: string | null; how: string };
}

/** The pairs the writer was shown, unordered: a settle is accepted only between two ids shown together. */
export function shownPairs(echoes: readonly WriteEcho[]): Set<string> {
  const out = new Set<string>();
  for (const e of echoes) {
    for (const n of e.neighbours) out.add(pairKey(e.id, n.id));
    if (e.slot !== undefined) out.add(pairKey(e.id, e.slot.over));
    if (e.held !== undefined) out.add(pairKey(e.id, e.held.over));
  }
  return out;
}
export function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** Whether any write came back with something to settle. */
export const anyToSettle = (echoes: readonly WriteEcho[]): boolean => echoes.some((e) => e.neighbours.length > 0 || e.slot !== undefined || e.held !== undefined);

/**
 * The follow-up message: the same part the writer just read, then what each of its writes came back with, as the
 * result object a live session reads (ids, the product's hint lines word for word), then how to answer.
 */
export function renderSettlePass(partPrompt: string, echoes: readonly WriteEcho[], hints: { neighbours: string; slot: string; held: string }): string {
  const lines: string[] = [partPrompt, "", SETTLE_PASS_HEAD, ""];
  for (const e of echoes) {
    const o: Record<string, unknown> = { stored: true, id: e.id, ...(e.title === null ? {} : { title: e.title }) };
    if (e.held !== undefined) o["settled"] = { ok: false, held: true, reason: "looks-unrelated", how: e.held.how, holds: e.id, over: e.held.over, ...(e.held.title === null ? {} : { title: e.held.title }), ...(e.held.text === null ? {} : { text: e.held.text }), detail: hints.held };
    if (e.neighbours.length > 0) o["neighbours"] = e.neighbours;
    if (e.slot !== undefined) {
      o["slot"] = e.slot;
      o["slotHint"] = hints.slot;
    }
    lines.push(JSON.stringify(o));
  }
  // As the product prints it: one line for the whole result, only when some write came back with neighbours.
  if (echoes.some((e) => e.neighbours.length > 0)) lines.push("", `neighboursHint: ${hints.neighbours}`);
  lines.push("", SETTLE_PASS_TAIL);
  return lines.join("\n");
}

export const SETTLE_PASS_HEAD = "YOU HAVE WRITTEN YOUR MEMORIES OF THIS PART. Each came back as below (one line per memory, in the order you wrote them; a memory's neighbours are memories that existed before it).";
export const SETTLE_PASS_TAIL =
  'This time write no new memories. Output ONLY a JSON array of the settles you make now, [] for none. Each element: {"holds": "<id>", "over": "<id>", "how": "changed" | "corrected" | "open", "why": "<a short reason>"}.';

/** The settle pass's pin: first 12 hex of sha256 over its own words (`settlePassSha`), asserted at start and recorded in meta. */
export const SETTLE_PASS_SHA = "f007fa7df96d";
/** The settle pass's words as they stand: a test frame around a result line, so the frame itself is hashed. */
export function settlePassSha(): string {
  const frame = renderSettlePass("<PART>", [{ id: "<ID>", title: null, neighbours: [{ id: "<N>", title: null, excerpt: "" }] }], { neighbours: "<NH>", slot: "<SH>", held: "<HH>" });
  return createHash("sha256").update(frame).digest("hex").slice(0, 12);
}

export interface SettleDraft { holds: string; over: string; how: string; why: string | null }

/** The settle pass's reply: a JSON array of {holds, over, how, why}. Anything unreadable is dropped; never throws on an element. */
export function parseSettles(text: string): SettleDraft[] {
  const fence = /```(?:json)?\s*\n([\s\S]*?)```/.exec(text);
  const body = fence !== null ? fence[1]! : text;
  const open = body.indexOf("[");
  const close = body.lastIndexOf("]");
  if (open < 0 || close < open) throw new Error(`settle pass returned no JSON array: ${text.slice(0, 200)}`);
  const span = body.slice(open, close + 1);
  let raw: unknown;
  try {
    raw = JSON.parse(span);
  } catch {
    raw = JSON.parse(repairJson(span));
  }
  if (!Array.isArray(raw)) throw new Error("settle pass JSON is not an array");
  const out: SettleDraft[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const s = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
    const holds = s(r["holds"]);
    const over = s(r["over"]);
    const how = s(r["how"]);
    if (holds === null || over === null || how === null) continue;
    out.push({ holds, over, how, why: s(r["why"]) });
  }
  return out;
}
