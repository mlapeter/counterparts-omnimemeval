import { expect, test } from "bun:test";
import { againPrompt, parseSearches } from "../src/again.ts";
import { planClaudeP } from "../src/claude-p.ts";

test("a list of searches is read, capped, and may be empty", () => {
  expect(parseSearches('["a", "b", "c", "d"]', 3)).toEqual(["a", "b", "c"]);
  expect(parseSearches('["a", "b",]', 3)).toEqual(["a", "b"]);
  expect(parseSearches("```json\n[]\n```", 3)).toEqual([]);
});
test("a reply that is no list of strings throws", () => {
  expect(() => parseSearches("none needed", 3)).toThrow();
  expect(() => parseSearches("[1, 2]", 3)).toThrow();
});
test("the prompt holds the question, its date and the first result, and no more", () => {
  const p = againPrompt("Q?", "2023/05/30", "CTX", 3);
  for (const x of ["Q?", "2023/05/30", "CTX", "up to 3 more"]) expect(p).toContain(x);
});
test("the writer's call is as before; the second search sets an effort and thinks", () => {
  const w = planClaudeP("m", "s");
  expect(w.args).not.toContain("--effort");
  expect(w.env["MAX_THINKING_TOKENS"]).toBe("0");
  const a = planClaudeP("m", "s", "high");
  expect(a.args.join(" ")).toContain("--effort high");
  expect(a.env["MAX_THINKING_TOKENS"]).toBeUndefined();
});
