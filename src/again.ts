/**
 * The second search (`COUNTERPARTS_SEARCH_AGAIN`, off by default): a live assistant that lacks something asks its
 * memory again, so after the first recall the assistant's model reads the question, its date and that result, and may
 * ask up to N more recall questions, once. It sees no category, no answer and nothing about the benchmark, and the
 * prompt is the same for every question.
 */
export const AGAIN_SYSTEM = "Answer the user's message.";
export const AGAIN_RESULTS = 10;

export function againPrompt(question: string, date: string, context: string, max: number): string {
  return `You are answering a question from your own memory of past conversations with a person. You searched your memory once; the result is below. You may search again before you answer, as often as it helps, up to ${max} more searches.

Each search is a plain question or a few words, matched by wording and by meaning, so it works best when it names the thing itself. A time in a search ("last week", "in March") filters by date.

Search again when something the answer needs is missing, may be incomplete, or was only shown as a title or cut short. Don't when the result already holds all of it.

Question (${date}): ${question}

Search result:
${context}

Reply with only a JSON list of the searches to make, for example ["first search", "second search"], or [] for none.`;
}

/** The searches in the reply, at most `max`. A trailing comma is forgiven; any other reply that is no JSON list of strings throws, and the bridge asks again. */
export function parseSearches(reply: string, max: number): string[] {
  const m = /\[[\s\S]*\]/.exec(reply);
  if (m === null) throw new Error(`the second search gave no JSON list: ${reply.slice(0, 200)}`);
  const list = JSON.parse(m[0].replace(/,\s*\]$/, "]")) as unknown;
  if (!Array.isArray(list) || !list.every((x) => typeof x === "string")) throw new Error(`the second search gave no list of strings: ${reply.slice(0, 200)}`);
  return (list as string[]).slice(0, max);
}
