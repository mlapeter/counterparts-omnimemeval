# counterparts-omnimemeval

The bun side of the [OmniMemEval](https://github.com/MemTensor/OmniMemEval) `counterparts` adapter:
`bun src/bridge.ts add|search|delete --dir <store>`. `add` has an LLM writer read one session and write
memories into a per-user [Counterparts](https://www.npmjs.com/package/counterparts) store; `search` is
Counterparts' own `recall` tool, with no generative model (one exception, off by default: the second search in
`om40-longmemeval-s`, below). See the adapter guide in OmniMemEval
(`docs/user_memory/counterparts.md`) for settings and run provenance.

The code is kept exactly as it ran. Each submitted run is a tag:

| Tag | Run | Notes |
|---|---|---|
| `om17-locomo` | LoCoMo, 2026-12-10 | the LoCoMo writer |
| `om19-beam-100k` | BEAM 100K, 2026-12-10 | adds the BEAM live writes (`COUNTERPARTS_LIVE_WRITES`: due dates and the settle pass), and also a first version of the person lines (`COUNTERPARTS_PERSON_LINES`, prompt pin `5f481529623d`), `COUNTERPARTS_KEEP_EMPTY_PAGE` and `COUNTERPARTS_LOCOMO_ROUND2`, each behind a switch and off in the BEAM run; and their tests |
| `om21-halumem-medium` | HaluMem Medium, 2026-12-11 | revises the person lines (prompt pin `5771d091642d`: the user's name from an owner-names map, `COUNTERPARTS_OWNER_NAMES`; the benchmark's "The user's own facts come first" dropped; the writer keeps what it said that mattered, marked as its own, instead of keeping it brief) and pins the map's SHA in each store. The map (each of the 20 users' persona `Name:` from HaluMem, sha256 `5c8d8052…b4e83e`) is not included: HaluMem is CC BY-NC-ND 4.0; `scripts/halumem-owner-names.ts` rebuilds it. On counterparts 0.4.8 the test "B3: an empty recall … stays empty otherwise" fails (the same code passes on 0.4.7: 0.4.8 itself now returns results for that empty recall, so with 0.4.8 the switch rarely has anything to keep); the code is kept as run |
| `om32-locomo` | LoCoMo, 2026-12-23 (95.19) | the code of `om17-locomo`, unchanged, on counterparts 0.4.12; memories and answers by `claude-opus-5-6`. The answer relay is in the [run records](https://github.com/mlapeter/counterparts-omnimemeval/releases/tag/omnimemeval-locomo-2026-12-23) |
| `om32-beam-100k` | BEAM 100K, 2026-12-23 (76.67) | the code of `om19-beam-100k`, unchanged, on counterparts 0.4.12; memories by `claude-opus-5-6`; [run records](https://github.com/mlapeter/counterparts-omnimemeval/releases/tag/omnimemeval-beam-halumem-2026-12-23) |
| `om32-halumem-medium` | HaluMem Medium, 2026-12-23 (87.91) | the code of `om21-halumem-medium`, unchanged, on counterparts 0.4.12; memories by `claude-opus-5-6`; needs the owner-names map, as `om21-halumem-medium` does; same [run records](https://github.com/mlapeter/counterparts-omnimemeval/releases/tag/omnimemeval-beam-halumem-2026-12-23) |
| `om40-longmemeval-s` | LongMemEval-S, 2026-12-28 (98.40) | the code of `om19-beam-100k` with one addition, the second search (`src/again.ts`, `COUNTERPARTS_SEARCH_AGAIN`, off by default): after the first recall a Claude model, through `claude -p`, reads the result and may ask up to that many more recall questions, once. On counterparts 0.4.13; memories, second searches and answers by `claude-opus-5-6`. The test "B3: an empty recall … stays empty otherwise" fails here too, for the reason given under `om21-halumem-medium`; the other 22 pass. [Run records](https://github.com/mlapeter/counterparts-omnimemeval/releases/tag/omnimemeval-longmemeval-s-2026-12-28) |

```bash
git checkout <tag> && bun install --frozen-lockfile
```

### HaluMem owner names (`om21-halumem-medium`)

`COUNTERPARTS_OWNER_NAMES` is rebuilt from the HaluMem-Medium.jsonl that OmniMemEval downloads
(`data/halumem/prepare_halumem.py`): each user's `uuid` mapped to the persona's `Name:` field, nothing else. The
script writes the file and checks it against the run's map (sha256 `5c8d8052…b4e83e`, `ownerNamesSha` `5c8d8052a645`
in every store's meta.json); it exits non-zero on any difference. Keep the map outside this repo. The script was
added after the run tags: run it from the default branch, then check out the tag to run the bridge.

```bash
bun scripts/halumem-owner-names.ts <OmniMemEval>/data/halumem/HaluMem-Medium.jsonl <dir>/owner-names-halumem-medium.json
# then: COUNTERPARTS_OWNER_NAMES=<dir>/owner-names-halumem-medium.json
```

### After the run tags

The default branch adds, after the three tags, only what no reported run used:

- `scripts/halumem-owner-names.ts` (above).
- `harness/omnimemeval-counterparts-f231.patch`: the OmniMemEval harness entries exactly as the three runs used
  them, applied to OmniMemEval `f231d8c` (sha256 `00b7e2a0d6bd0a34…`). The adapter submitted to OmniMemEval is
  the reviewed version of this patch.
- The `api` transport (`COUNTERPARTS_WRITER_TRANSPORT=api`) no longer sends `thinking: {type: "disabled"}`,
  which `claude-opus-5-5` rejects; it sends no thinking or effort field. At the tags the `api` transport does not
  run with Opus 5.5. The reported runs used `claude-p`, which sets `MAX_THINKING_TOKENS=0`; Opus 5.5 does not
  honor it, so those writes ran with thinking on at Claude Code's default effort.

Questions: open an issue here.

The bridge code is MIT. It depends on the npm package `counterparts` (pinned to 0.4.8 in the 2026-12-10 and 12-11 tags, 0.4.12 in the 2026-12-23 tags, 0.4.13 in `om40-longmemeval-s`), which has its own
license (BUSL-1.1); see that package.

Run records (per-question results, receipts, manifest and `recompute.py`) are attached to this repo's
releases, with their own license notes, following the datasets: LoCoMo-derived files under CC BY-NC 4.0,
BEAM-derived files under CC BY-SA 4.0, LongMemEval-derived files under MIT, and HaluMem-derived files under CC BY-NC-ND 4.0 (non-commercial use with
attribution, to check these results).
