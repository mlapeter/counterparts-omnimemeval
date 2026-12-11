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

export const Counterpart = core.Counterpart;
export const McpServer = mcp.McpServer;
export const ABOUT_MARKS: readonly string[] = store.ABOUT_MARKS;
export const saidByOf: (v: unknown) => string | null = store.saidByOf;
export const statusOf: (v: unknown) => string | null = store.statusOf;
export const parseCalendarDate: (v: unknown) => { text: string } | null = time.parseCalendarDate;
export const backfillVectors = vectors.backfillVectors;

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
