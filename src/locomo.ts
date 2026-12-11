/** LoCoMo's data: conversations, their sessions in time order, and the dataset's date format. */
import { readFileSync } from "node:fs";

export interface LTurn { speaker: string; dia_id: string; text: string; blip_caption?: string }
export interface LQa { question: string; answer?: unknown; evidence?: string[]; category: number }
export interface LConv { sample_id: string; conversation: Record<string, unknown>; qa: LQa[] }
export interface LSession { n: number; at: number; label: string; turns: LTurn[] }

export const CATEGORY: Record<number, string> = { 1: "multi-hop", 2: "temporal", 3: "open-domain", 4: "single-hop" };
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export function loadConvs(path: string, only?: string): LConv[] {
  const all = JSON.parse(readFileSync(path, "utf8")) as LConv[];
  if (only === undefined || only === "") return all;
  const want = new Set(only.split(","));
  const out = all.filter((c) => want.has(c.sample_id));
  if (out.length !== want.size) throw new Error(`--convs: unknown id in ${only}`);
  return out;
}

/** `1:56 pm on 8 May, 2023` → UTC ms. */
export function parseLocomoDate(s: string): number {
  const m = /^(\d{1,2}):(\d{2})\s*(am|pm)\s+on\s+(\d{1,2})\s+([A-Za-z]+),?\s+(\d{4})$/i.exec(s.trim());
  if (m === null) throw new Error(`unreadable LoCoMo date: ${s}`);
  const [, hh, mm, ap, d, mon, y] = m;
  const month = MONTHS.indexOf(mon!.toLowerCase());
  if (month < 0) throw new Error(`unreadable LoCoMo month: ${s}`);
  let h = Number(hh) % 12;
  if (ap!.toLowerCase() === "pm") h += 12;
  return Date.UTC(Number(y), month, Number(d), h, Number(mm));
}

/** A conversation's sessions, oldest first. */
export function sessionsOf(conv: LConv): LSession[] {
  const c = conv.conversation;
  const out: LSession[] = [];
  for (const key of Object.keys(c)) {
    const m = /^session_(\d+)$/.exec(key);
    if (m === null || !Array.isArray(c[key])) continue;
    const label = String(c[`${key}_date_time`] ?? "");
    out.push({ n: Number(m[1]), at: parseLocomoDate(label), label, turns: c[key] as LTurn[] });
  }
  return out.sort((a, b) => a.at - b.at || a.n - b.n);
}

/** The clock for questions: the day after the conversation's last session. */
export function questionClock(conv: LConv): number {
  const s = sessionsOf(conv);
  return s[s.length - 1]!.at + 24 * 3600_000;
}

/** A turn as the writer sees it, an image's caption appended. */
export function turnText(t: LTurn): string {
  return t.blip_caption ? `${t.text}\n\n[Image shared: ${t.blip_caption}]` : t.text;
}
