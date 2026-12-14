# counterparts-omnimemeval

The bun side of the [OmniMemEval](https://github.com/MemTensor/OmniMemEval) `counterparts` adapter:
`bun src/bridge.ts add|search|delete --dir <store>`. `add` has an LLM writer read one session and write
memories into a per-user [Counterparts](https://www.npmjs.com/package/counterparts) store; `search` is
Counterparts' own `recall` tool, with no generative model. See the adapter guide in OmniMemEval
(`docs/user_memory/counterparts.md`) for settings and run provenance.

The code is kept exactly as it ran. Each submitted run is a tag:

| Tag | Run | Notes |
|---|---|---|
| `om17-locomo` | LoCoMo, 2026-12-10 | the LoCoMo writer |
| `om19-beam-100k` | BEAM 100K, 2026-12-10 | adds the BEAM live writes (`COUNTERPARTS_LIVE_WRITES`) behind a switch, and its tests |
| `om21-halumem-medium` | HaluMem Medium, 2026-12-11 | adds the person lines (`COUNTERPARTS_PERSON_LINES`, `COUNTERPARTS_OWNER_NAMES`) and `COUNTERPARTS_KEEP_EMPTY_PAGE`, each behind a switch, and their tests. The owner-names map (each of the 20 users' persona `Name:` from HaluMem, sha256 `5c8d8052…b4e83e`, logged by the bridge) is not included: HaluMem is CC BY-NC-ND 4.0. On counterparts 0.4.8 the test "B3: an empty recall … stays empty otherwise" fails (the same code passes on 0.4.7: 0.4.8 itself now returns results for that empty recall, so with 0.4.8 the switch rarely has anything to keep); the code is kept as run |

```bash
git checkout <tag> && bun install --frozen-lockfile
```

The bridge code is MIT. It depends on the npm package `counterparts` (pinned to 0.4.8), which has its own
license (BUSL-1.1); see that package.

Run records (per-question results, receipts, manifest and `recompute.py`) are attached to this repo's
releases, with their own license notes: LoCoMo-derived files under CC BY-NC 4.0 and BEAM-derived files
under CC BY-SA 4.0, following the datasets.
