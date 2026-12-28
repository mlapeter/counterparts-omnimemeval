/**
 * The writer through `claude -p` (Claude Code's print mode), as the original build called it: on your Claude
 * subscription, sealed off from your own Claude Code setup.
 *
 * Your Claude Code settings may register hooks, plugins and MCP servers (a Counterparts install registers all
 * three), and a plain `claude -p` would load them: a memory hook could wake on, and capture, this benchmark's
 * conversations. Every call here loads NO setting source (so no user, project or local settings: no hooks, no
 * plugins), only the MCP servers it names (none), no tools, and no saved session. `assertSealed` refuses a call
 * that lacks any of those. An `ANTHROPIC_API_KEY` in the environment would make the CLI bill the API instead of
 * the subscription, so it is stripped (with any auth token, base URL or Bedrock/Vertex switch), as are any `COUNTERPARTS_*` variables but the explicit-dir guard.
 */

export const SEAL = ["--setting-sources", "", "--strict-mcp-config", "--no-session-persistence", "--tools", ""] as const;

export interface ClaudePResult { text: string; usd: number; inTok: number; outTok: number; stop: string | null }

/** `effort` set: that thinking effort (the second search); unset: thinking off (the writer, unchanged). */
export function planClaudeP(model: string, system: string, effort?: string): { args: string[]; env: Record<string, string> } {
  const args = ["-p", "--model", model, "--output-format", "json", "--system-prompt", system, ...(effort === undefined ? [] : ["--effort", effort]), ...SEAL];
  assertSealed(args);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    // Anything that would move the call off the subscription (an API key or token, another endpoint or cloud).
    if (v === undefined || ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"].includes(k)) continue;
    if (k.startsWith("COUNTERPARTS_") || k === "CLAUDE_PROJECT_DIR" || k.startsWith("CLAUDE_CODE_SESSION")) continue;
    env[k] = v;
  }
  env["COUNTERPARTS_REQUIRE_EXPLICIT_DIR"] = "1";
  if (effort === undefined) env["MAX_THINKING_TOKENS"] = "0"; // thinking off
  else delete env["MAX_THINKING_TOKENS"];
  return { args, env };
}

export function assertSealed(args: readonly string[]): void {
  const ss = args.indexOf("--setting-sources");
  if (ss < 0 || args[ss + 1] !== "") throw new Error('preflight: --setting-sources "" missing (your hooks would run)');
  if (!args.includes("--strict-mcp-config")) throw new Error("preflight: --strict-mcp-config missing (your MCP servers would load)");
  if (!args.includes("--no-session-persistence")) throw new Error("preflight: --no-session-persistence missing");
  const tools = args.indexOf("--tools");
  if (tools < 0 || args[tools + 1] !== "") throw new Error('preflight: --tools "" missing (the writer would get tools)');
}

const isLimit = (t: string): boolean => /usage limit|hit your limit|limit reached|rate.?limit|overloaded|529|too many requests/i.test(t);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** One call, retried: a usage limit waits 10 minutes at a time (up to 6 hours), any other failure retries twice. */
export async function claudeP(model: string, system: string, prompt: string, cwd: string, onWait: (why: string) => void, effort?: string): Promise<ClaudePResult> {
  let waited = 0;
  for (let other = 0; ; ) {
    let why: string;
    try {
      const r = await once(model, system, prompt, cwd, effort);
      if (!r.isError) return r;
      why = r.text || "error reply";
    } catch (err) {
      why = (err as Error).message;
      if (why.startsWith("preflight:")) throw err;
    }
    if (isLimit(why) && waited < 6 * 3600_000) {
      onWait(`limit, waiting 10 min: ${why.slice(0, 120)}`);
      await sleep(10 * 60_000);
      waited += 10 * 60_000;
      continue;
    }
    if (++other > 2) throw new Error(`claude -p failed: ${why.slice(0, 300)}`);
    onWait(`retry ${other}: ${why.slice(0, 120)}`);
    await sleep(15_000 * other);
  }
}

async function once(model: string, system: string, prompt: string, cwd: string, effort?: string): Promise<ClaudePResult & { isError: boolean }> {
  const { args, env } = planClaudeP(model, system, effort);
  const proc = Bun.spawn(["claude", ...args], { cwd, env, stdin: new TextEncoder().encode(prompt), stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), 15 * 60_000);
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  await proc.exited;
  clearTimeout(timer);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(out) as Record<string, unknown>;
  } catch {
    throw new Error(`claude -p returned no JSON (exit ${proc.exitCode}): ${(err || out).slice(0, 300)}`);
  }
  const text = typeof parsed["result"] === "string" ? parsed["result"] : "";
  // A memory hook that slipped through would show its notice in the reply.
  if (/counterparts:wake|counterparts:recall/.test(text)) throw new Error("preflight: a Counterparts hook reached a benchmark call");
  const usage = (parsed["usage"] ?? {}) as Record<string, number>;
  return {
    text,
    usd: Number(parsed["total_cost_usd"] ?? 0),
    inTok: (usage["input_tokens"] ?? 0) + (usage["cache_read_input_tokens"] ?? 0) + (usage["cache_creation_input_tokens"] ?? 0),
    outTok: usage["output_tokens"] ?? 0,
    stop: typeof parsed["stop_reason"] === "string" ? parsed["stop_reason"] : null,
    isError: parsed["is_error"] === true,
  };
}
