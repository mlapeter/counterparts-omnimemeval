/**
 * Every Counterparts internal this runner touches, in one place.
 *
 * The npm package ships its TypeScript sources, and bun runs them directly. These are internal modules, not the
 * package's public API, so they can move between versions: that is why `package.json` pins an exact version.
 * When the pin moves, this file is the one to check.
 */
import "./env.ts";
import { existsSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PKG = join(ROOT, "node_modules", "counterparts", "src");
const load = (rel: string) => import(pathToFileURL(join(PKG, rel)).href); // a file URL, so Windows paths import too

const core = await load("core/counterpart.ts");
const store = await load("core/store/index.ts");
const time = await load("core/time.ts");
const embed = await load("adapters/claude-code/embed-client.ts");
const vectors = await load("adapters/claude-code/vectors.ts");
const mcp = await load("adapters/mcp/server.ts");
const args = await load("adapters/mcp/server-args.ts");
const recon = await load("core/reconsolidation.ts");
const fit = await load("core/fit/index.ts");

export const Counterpart = core.Counterpart;
export const McpServer = mcp.McpServer;
export const ABOUT_MARKS: readonly string[] = store.ABOUT_MARKS;
export const saidByOf: (v: unknown) => string | null = store.saidByOf;
export const statusOf: (v: unknown) => string | null = store.statusOf;
export const parseCalendarDate: (v: unknown) => { text: string } | null = time.parseCalendarDate;
export const backfillVectors = vectors.backfillVectors;

// ── OM-11 (bridge-048): the product's settle words and bounds, read from the package, never retyped ──
export const NEIGHBOURS_HINT: string = recon.NEIGHBOURS_HINT;
export const SLOT_HINT: string = recon.SLOT_HINT;
export const HELD_HINT: string = recon.HELD_HINT;
/** Most neighbours a `remember` write comes back with (3). */
export const NEIGHBOURS_PER_WRITE: number = recon.CONTRADICTION_TUNABLES.NEIGHBOURS;
/** The product's one-line name for a memory (`server.ts#slotOf` titles a slot with it). */
export const lineOf: (src: { title?: string | null; body: string }) => string = fit.lineOf;

/**
 * OM-11 P5: an entry's `eventDate` read the way `session_end` reads it (`server-session-end.ts#depositEntries`): the
 * entry cleaned by `normalizeMemoryFields` (date words read against today, "none" read), then `readReminderLoose`,
 * `readWriteFacts` and `doneDateAsOccurred` (a done whose date has passed keeps it as occurredOn, not a reminder).
 * Returns the reminder fields to put on the draft and the occurredOn the product settled on (when it moved one).
 */
export async function readEventDate(entry: { eventDate: string; status?: string; occurredOn?: string; updates?: string }, today: string, zone?: string): Promise<{ fields: Record<string, unknown>; occurredOn: string | null; status: string | null; dropped: string[] }> {
  const notes = new args.WriteNotes();
  const raw: Record<string, unknown> = { content: "-", eventDate: entry.eventDate };
  if (entry.status !== undefined) raw["status"] = entry.status;
  if (entry.occurredOn !== undefined) raw["occurredOn"] = entry.occurredOn;
  if (entry.updates !== undefined) raw["updates"] = entry.updates;
  let rec: Record<string, unknown>;
  try {
    rec = await args.normalizeMemoryFields(raw, "content", zone === undefined ? { today } : { today, zone }, notes);
  } catch {
    rec = { ...raw };
    args.readNoneWords?.(rec);
  }
  const dated = args.readReminderLoose(rec, notes);
  const done = args.doneDateAsOccurred(rec, dated, args.readWriteFacts(rec, today), today);
  const occ = done.facts.sent.occurredOn;
  const st = done.facts.sent.status;
  return {
    fields: { ...done.dated.fields },
    occurredOn: typeof occ === "string" && occ !== entry.occurredOn ? occ : null,
    // The status as the product cleaned it ("completed" is read as done), which the date rule above already used.
    status: typeof st === "string" ? st : null,
    dropped: (done.facts.dropped as { field: string }[]).map((d) => d.field),
  };
}

/**
 * A writer's `kind` read the way `session_end` reads it: one intake takes passes, a known synonym or word form
 * is read as its kind ("event" -> fact), and anything else is dropped (null) so the memory is kept without it.
 * This is the product's own reader (`normalizeMemoryFields`), given only the kind; `read` says what it did.
 */
export async function readKind(raw: string, today: string): Promise<{ kind: string | null; read: "as-sent" | "aliased" | "dropped" }> {
  if (args.isKind(raw)) return { kind: raw, read: "as-sent" };
  try {
    const rec = await args.normalizeMemoryFields({ content: "-", kind: raw }, "content", { today }, new args.WriteNotes());
    if (args.isKind(rec["kind"])) return { kind: rec["kind"] as string, read: "aliased" };
  } catch {
    // an unreadable kind is dropped, as session_end drops it
  }
  return { kind: null, read: "dropped" };
}

export function packageVersion(): string {
  return (JSON.parse(readFileSync(join(PKG, "..", "package.json"), "utf8")) as { version: string }).version;
}

// ── where a store may live ──
const LIVE = [store.DEFAULT_DATA_DIR_NAME as string, ...(store.FORBIDDEN_ROOT_NAMES as readonly string[])].map((d) => resolve(homedir(), d));

/** Refuses anything but a dir under this repo's `runs/` or the system temp dir, and never a real store. */
export function assertRunDir(dir: string): void {
  const abs = resolve(dir);
  for (const live of LIVE) if (abs === live || abs.startsWith(live + sep)) throw new Error(`refusing a live store: ${abs}`);
  const ok = [join(ROOT, "runs"), resolve(tmpdir())].some((base) => abs.startsWith(base + sep));
  if (!ok) throw new Error(`refusing a store outside runs/ or the temp dir: ${abs}`);
}

// ── the embedder: the package's static table (potion-base-8M, 256-dim), weights from node_modules ──
type Embedder = { embed: (...a: unknown[]) => unknown } & Record<string, unknown>;
let shared: Embedder | null = null;
export function embedder(): Embedder {
  if (shared !== null) return shared;
  const weightsDir = join(ROOT, "node_modules", "counterparts-model-potion");
  if (!existsSync(join(weightsDir, "model.safetensors"))) throw new Error("no embedder weights: run `bun install`");
  const events: string[] = [];
  shared = embed.openStaticEmbedder({ weightsDir, onEvent: (name: string) => events.push(name) }) as Embedder;
  // Without its weights the embedder opens "unavailable" and search silently goes lexical-only: refuse instead.
  if (events.includes("embed.refused")) throw new Error(`static embedder refused to open: ${events.join(", ")}`);
  return shared;
}

/** Open a store with the production embedder, UTC, and a clock this runner moves. */
export function openStore(dir: string, now: () => number) {
  assertRunDir(dir);
  const e = embedder();
  return Counterpart.open({ dir, embed: e.embed, vectors: e, owner: true, timeZone: "UTC", now });
}
