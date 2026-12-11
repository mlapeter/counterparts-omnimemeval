/**
 * LongMemEval's shape for the writer (`COUNTERPARTS_WRITER=lme`): one OmniMemEval LongMemEval session (one haystack
 * session: a user chatting with an assistant, dated by the dataset) is one writer call, read by the same writer as
 * BEAM (`beam-writer.ts`: our LongMemEval writer prompt, sha 3f68df3491a1, and its day renderer), word for word.
 * No new prompt. Pure.
 *
 * THE DATE RULE: the session is at its own haystack date (OmniMemEval sends `parse_lme_time` of it as `chat_time`,
 * ISO UTC). The writer is shown that day as TODAY and the session under the dataset's own label
 * (`2023/05/20 (Sat) 02:21`). Unlike BEAM there is no re-timing (no 09:00 + i minutes) and no marker stripping: the
 * text goes in as the dataset has it. A session is never cut: `chunkDay` keeps a session whole, as our own
 * LongMemEval harness did (22 of 23,867 LME-S sessions are over 24,000 chars; each is one call, as there).
 *
 * THE QUESTION CLOCK: search reads `question_date` (OmniMemEval passes the row's own string) as the clock, as our
 * own harness answered at `parseLmeDate(rec.question_date)`.
 */
import type { LivedDay, Turn } from "./beam-writer.ts";
import { dayOf, lmeLabel } from "./beam.ts";

/** `2023/05/20 (Sat) 02:21` → UTC ms (tools/longmemeval/data.ts `parseLmeDate`, the same rule). Null if unreadable. */
export function parseLmeDate(s: string): number | null {
  const m = /^(\d{4})\/(\d{2})\/(\d{2})(?: \([A-Za-z]{3}\))?(?: (\d{2}):(\d{2}))?/.exec(s.trim());
  if (m === null) return null;
  const [, y, mo, d, h, mi] = m;
  return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h ?? 0), Number(mi ?? 0));
}

/** A clock from the harness: LME's own format, or an ISO string. Throws when neither reads. */
export function clockOf(v: string): number {
  const lme = parseLmeDate(v);
  if (lme !== null) return lme;
  const iso = Date.parse(v.replace(/\s+UTC$/, ""));
  if (Number.isNaN(iso)) throw new Error(`unreadable question_date: ${v}`);
  return iso;
}

/** One LME session as the writer's lived day: the one session at its own time, under the dataset's label. */
export function sessionDay(n: number, at: number, turns: readonly Turn[]): LivedDay {
  return { day: dayOf(at), sessions: [{ id: `s${n}`, at, label: lmeLabel(at), turns: [...turns] }] };
}
