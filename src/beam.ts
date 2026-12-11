/**
 * BEAM's shape for the writer: one OmniMemEval BEAM session (a BEAM "batch") as one lived day, the date rule of our
 * own 2026-10-20 run (`beam100k-h55mo`), ported from counterparts `tools/longmemeval/beam.ts` and `data.ts` at
 * 9c8c1831 (bench/beam) and `scripts/beam-convert.py` in this repo. Pure.
 *
 * THE DATE RULE: each batch is one lived day at its time_anchor (OmniMemEval sends it as the batch's `chat_time`,
 * midnight UTC). Within the day, user/assistant pair i is a session at 09:00 + i minutes. A turn over 24,000 chars is
 * cut at paragraph breaks into pieces of at most 24,000, each further piece a session of its own at the same minute.
 * The day is cut into writer parts of at most 24,000 chars of conversation at session (turn-pair) boundaries.
 *
 * The 10-20 run read the dataset through `scripts/beam-convert.py`, which strips BEAM's "->-> b,t" plan markers from
 * every turn; OmniMemEval's `beam_100k.json` keeps them, so `stripMarkers` (the converter's own pattern) removes them
 * here, so the writer reads what it read on 10-20.
 */
import type { LivedDay, Session, Turn } from "./beam-writer.ts";

/** scripts/beam-convert.py `MARKER`, the same pattern. */
export const MARKER = /\s*->->\s*[\w/]+\s*,\s*[\w/]+\)?/g;
export const stripMarkers = (s: string): string => s.replace(MARKER, "");



// ── copied from tools/longmemeval/beam.ts @ 9c8c1831, lines 46-80 (DOW, PIECE_CHARS, lmeLabel, splitText) ──
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const PIECE_CHARS = 24_000;

/** UTC ms → LongMemEval's date format, `2024/03/15 (Fri) 09:03`, which `parseLmeDate` reads back. */
export function lmeLabel(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} (${DOW[d.getUTCDay()]}) ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** A text cut at paragraph (else line, else hard) breaks into pieces of at most `max` chars. */
export function splitText(text: string, max = PIECE_CHARS): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const head = rest.slice(0, max);
    let cut = head.lastIndexOf("\n\n");
    if (cut < max / 2) cut = head.lastIndexOf("\n");
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, "");
  }
  if (rest !== "") out.push(rest);
  return out;
}

// ── copied from tools/longmemeval/data.ts @ 9c8c1831, lines 39-43 and 125-153 (dayOf, sessionChars, chunkDay) ──
/** `YYYY-MM-DD` of a UTC ms. */
export function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Characters a session takes in the writer's prompt (role labels included). */
export function sessionChars(s: Session): number {
  return s.turns.reduce((n, t) => n + t.content.length + 24, 0);
}

/**
 * A lived day cut into parts of at most `maxChars` of conversation, whole
 * sessions only (a session longer than the cap is a part of its own). A heavy
 * day handed to one writer call is compressed away: 45 sessions in one call
 * came back as 28 memories in the first pilot.
 */
export function chunkDay(day: LivedDay, maxChars: number): LivedDay[] {
  const parts: LivedDay[] = [];
  let cur: Session[] = [];
  let size = 0;
  for (const s of day.sessions) {
    const n = sessionChars(s);
    if (cur.length > 0 && size + n > maxChars) {
      parts.push({ day: day.day, sessions: cur });
      cur = [];
      size = 0;
    }
    cur.push(s);
    size += n;
  }
  if (cur.length > 0) parts.push({ day: day.day, sessions: cur });
  return parts;
}

/** The writer's chunk size on 10-20 (`configureRun({chunkChars: 24_000})`). */
export const CHUNK_CHARS = 24_000;

/**
 * One batch as its lived day: user/assistant pair i at `day` 09:00 + i minutes, oversized turns continued in
 * sessions of their own at the same minute (as `beamHaystack` builds them; ids `b<batch>p<pair>[c<k>]`).
 */
export function batchDay(batch: number, dayStart: number, turns: readonly Turn[]): LivedDay {
  const sessions: Session[] = [];
  for (let i = 0; i < turns.length; i += 2) {
    const at = dayStart + 9 * 3600_000 + (i / 2) * 60_000;
    const pieces: Turn[][] = [[]];
    for (const t of turns.slice(i, i + 2)) {
      splitText(t.content).forEach((c, k) => {
        if (k > 0) pieces.push([]);
        pieces[pieces.length - 1]!.push({ role: t.role, content: c });
      });
    }
    pieces.forEach((ts, k) => sessions.push({ id: `b${batch}p${i / 2 + 1}${k > 0 ? `c${k}` : ""}`, at, label: lmeLabel(at), turns: ts }));
  }
  return { day: dayOf(dayStart), sessions };
}

/** The question clock the 10-20 run answered at: the last batch's day + 1, 10:00. Search reads `lastAt + 1 day`, so lastAt = day 10:00. */
export const lastAtFor = (dayStart: number): number => dayStart + 10 * 3600_000;


