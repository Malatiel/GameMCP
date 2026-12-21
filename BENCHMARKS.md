# Measurement notes

The best case for this server is repeated observation of an unchanged crop. For a changing game screen the advantage depends on which regions change, how often the agent needs pixels and how much context the client sends.

## Inventory sorting

[48-second animation](https://github.com/Malatiel/GameMCP/releases/download/v0.1.0-alpha.2/GameMCP-Inventory.mp4) · [PDF slides](https://github.com/Malatiel/GameMCP/releases/download/v0.1.0-alpha.2/GameMCP-Inventory.pdf) · [Editable HTML](benchmarks/inventory.html) · [Aggregate measurements](benchmarks/inventory.json)

Two live sessions in *Path of Exile 2* used GameMCP to sort loot into storage. The agent kept waystones, tablets and quest items in the inventory. One transfer counts one item or stack, regardless of its size. The earlier workflow issued individual requests. The second used a reviewed plan, grouped transfers by destination and verified each outcome locally. Both runs had access to SQLite memory.

| Metric | Earlier, 48 transfers | Planned, 17 transfers | Earlier per transfer | Planned per transfer | Change per transfer |
|---|---:|---:|---:|---:|---:|
| Elapsed time | 405.849 s | 102.019 s | 8.46 s | 6.00 s | −29.0% |
| Model responses | 41 | 10 | 0.85 | 0.59 | −31.1% |
| Uncached input plus output | 49,344 | 11,549 | 1,028 | 679 | −33.9% |
| Total tokens including cached input | 4,787,154 | 921,530 | 99,732 | 54,208 | −45.6% |
| Client MCP requests | 592 | 87 | 12.33 | 5.12 | −58.5% |
| Time in MCP requests | 82.645 s | 36.048 s | 1.72 s | 2.12 s | +23.2% |

We divided each total by the number of transfers before calculating changes. Each session covers the client connection, including inspection and planning. We reconstructed the earlier interval from logs and used the [task client](GUIDE.md#measure-a-task) for the later run. Client requests exclude calls the server makes internally. Model counts cover distinct responses logged in the primary Codex conversation during each interval. They exclude helper conversations and responses still in progress at the end.

The planned session spent 20.284 seconds inside the transfer batch without an additional model response. This interval forms part of the 36.048 seconds spent in MCP requests. The remaining 65.971 seconds of the session include client work, waits and model responses. The animation uses the observed tab counts and illustrative timing for individual moves.

After reconnection, the server recalled nine tabs and 28 visual signatures. All 12 occupied cells in the unchanged inventory matched the catalogue. This check covers persistence only. New loot can require review.

Each workflow ran once. The amount and type of loot differed, so the results cannot isolate the effect of memory, predict a future speedup or estimate a bill. The model's input cache and the game's SQLite catalogue are separate. Both sessions used GameMCP, so this comparison says nothing about the relative performance of Computer Use.

## Dawn of War IV

[Watch or download the field test · MP4](https://github.com/Malatiel/GameMCP/releases/download/v0.1.0-alpha.1/GameMCP-Skirmish-v4.mp4) · [Aggregate measurements](benchmarks/skirmish.json)

Two single-player skirmishes used Space Marines against a Medium Ork bot on Cinder’s Pit. The Annihilation objective was to destroy the opposing HQ. Both runs used GameMCP. Run A used ordinary MCP input. Run B added the director to observe the HUD, verify selections and trigger some reinforcement attempts. The model chose the strategy in both runs. Each configuration was tried once.

The 62-second edit uses footage from **A** throughout. The charts compare the two runs or replay events from **B** as labelled. The graphs and music were added in editing. The orders visible on the left do not correspond in time to the separate input trace on the right.

### Same first 317.192 seconds

| Metric | A · Previous | B · Director | Change |
|---|---:|---:|---:|
| Model responses | 54 | 52 | −3.7% |
| Input tokens | 8,828,219 | 10,149,958 | |
| Cached input | 8,773,730 | 10,104,383 | |
| Uncached input | 54,489 | 45,575 | |
| Output | 2,746 | 3,366 | |
| Uncached input plus output | 57,235 | 48,941 | −14.5% |
| Total tokens including cached input | 8,830,965 | 10,153,324 | +15.0% |
| Click attempts, including retries | 62 | 111 | +79.0% |

Model responses count distinct completed response IDs in the main client session. A response can contain several tool calls. The totals cover the gameplay interval, excluding setup, editing and later analysis. Long conversation history and provider caching affected both runs. Cached model input is separate from the server’s local game memory. Neither token column measures billing. Click attempts exclude hover and scroll events. A sent command does not prove that the game applied it.

### What the timings mean

- **Reaction.** In one comparable event, the time from the first observed third ready squad to a right-click attempt was 7.532 s in A and 0.494 s in B. The last negative sample in B was 0.376 s before the first positive one. The actual delay in B could have been about 0.49–0.87 s. Sampling differed between runs.
- **Production.** The gap between observing the third squad ready and the fourth in the queue fell from 111.970 s to 45.308 s. This includes time to accumulate resources. The run B queue appeared about 0.4–2.9 s after the 400-resource threshold, with gaps in OCR coverage. The request timed out before it could verify the effect. The queue timer and the new squad were visible later. Total idle time across the match is unknown.
- **Group input.** In B, one model response covered five sequential selections and five right-click attempts on a shared target in 2.475 s. There were separate tool calls for the steps. Of 34 observed select-and-click pairs across the full second run, the median from selection start to the right-click attempt was 377 ms. This excludes choosing a target, model latency and the initial screen check.
- **Limits.** The second run stopped at 419.425 s with the enemy HQ still standing. The agent lost three of five squads during the push, delayed a supply upgrade and skipped unit research. The route and spending decisions changed between runs. The observations do not isolate the effect of the director or establish an advantage over Computer Use.

### Repeating the measurement

Start at the first visible in-game HUD. Record source timestamps alongside the first visible ready squad, the input attempt and the observed queue timer. Record the last balance below the required amount and the first above it. Keep the two observation intervals identical when comparing usage. Repeat across multiple games, alternating which configuration goes first. Retain timeouts and unconfirmed inputs. Share aggregate measurements only.

## Repeatable component comparison

After [building](README.md#try-it), run the comparison from the repository root. It requires the Windows English OCR feature. It needs no game, model, key, API calls or recorded user session.

```powershell
$node = '.\limited\.work\node-v24.24.0-win-x64\node.exe'
& $node limited/compare-public.mjs --runs 5
```

The [harness](limited/compare-public.mjs) generates three original panels with independently declared target values. Each runs through an initial observation, an identical repeat, a changed value and a duplicate label. The first cycle warms up the system. Five measured cycles produce 60 observations per arm. Correctness requires the exact target line or explicit recognition of the duplicate. Failures are retained and cause a nonzero exit.

Both arms receive the same Windows OCR result for the same PNG bytes. The harness charges its measured time to an arm only when that arm uses OCR. The baseline uses the actual `ocrWordsToLines` and `clusterOcrWords` functions from the bundled [upstream source](src/engine/ocr-bridge.ts) and an evaluator for the requested phrase. GameMCP uses `auto` with a text query and in-process cache. It can skip OCR on identical frames. The two handlers alternate order. This measures components with a shared OCR backend. Capture, persistent profiles, transport, serialization and LLM time are outside the measurement.

| Windows x64, Node 24.24.0 | Upstream grouping | GameMCP |
|---|---:|---:|
| Correct observations | 60/60 | 60/60 |
| First observation, median | 8.247 ms | 8.278 ms |
| Unchanged repeat, median | 8.445 ms | 0.088 ms |
| Changed field, median | 8.329 ms | 8.356 ms |
| Ambiguous field, median | 8.257 ms | 8.303 ms |
| OCR calls charged | 60 | 45 |
| Total measured time | 533.993 ms | 391.811 ms |
| Process CPU time | 516 ms | 407 ms |
| Output including review images | 19,745 bytes | 364,680 bytes |

[Component results](benchmarks/components.json) · [Independent rerun from an extracted source build](benchmarks/clean-build.json)

The identical-repeat case accounts for nearly all the time saved. The output sizes include UTF-8 JSON and binary images before base64 framing. In the 15 ambiguous cases GameMCP returned review crops totalling 354,885 bytes. The baseline returned text. This can make the review workflow more expensive. Sending the source PNG for every observation would require 1,413,125 bytes. Bytes are not model tokens.

To supply private examples, use `--manifest C:\LocalTest\cases.json`. Provide a JSON array with one object per local crop. Keep the images beside the manifest, outside this repository. Use `expected:null` only for a duplicate. Example input follows.

```json
[{"image":"sample.png","query":"Fuel","expected":"Fuel 275","language":"en-US"}]
```

## Live comparison with Computer Use

One exploratory pair used an Age of Mythology: Retold menu at 3440×1440. Both approaches identified the three requested buttons in the correct order. The GameMCP client used `game_read` with a known 310×315 region. Computer Use supplied the entire game window. This comparison measures those two workflows. It does not isolate a difference between two capture backends.

| Recorded interval | GameMCP | Computer Use |
|---|---:|---:|
| Elapsed time with one model response | 3.981 s | 4.843 s |
| Recorded model responses | 1 | 1 |
| Uncached input plus output | 503 | 5,997 |
| Total tokens including cached input | 160,043 | 165,972 |

[Redacted measurements and conditions](benchmarks/live.json). The same conversation was used and GameMCP ran first. History length, cache reuse, service latency and the preselected region affect the result. The sample is too small for a general cost, FPS or speed claim. No subscription cost was calculated. No full comparison with Universal Game MCP or PC-Control was run.

For a new paired run, hold the window, language, prompt, model and target constant. Record the expected answer first. Alternate the order, restore the same screen before each run and retain failures. Use separate model turns inside the intervals and verify results independently. The optional helper below reads a local Codex usage log when calculating intervals. Do not share that log.

```powershell
$a1 = & $node limited/benchmark.mjs --mark
# Complete task A with the client
$a2 = & $node limited/benchmark.mjs --mark
# Restore and verify the same visible content
$b1 = & $node limited/benchmark.mjs --mark
# Complete task B with the client
$b2 = & $node limited/benchmark.mjs --mark
& $node limited/benchmark.mjs --live "$a1,$a2" --other "$b1,$b2" --log C:\LocalTest\session.jsonl
```

The marks must come from the same thread context. `--gpu` optionally samples an installed NVIDIA utility. The legacy `--offline` and `--history` paths require private historical market fixtures and are not part of this public benchmark. Both read the expected market result from the ignored local file `limited/.work/paired-flow6/replay.json`. Keep `listingResult` (an array of the exalted price, gold fee, DPS and percentage gain), `listingRow` (1 to 3) and `fixtureSha256` (lowercase hex digest of the crop) alongside `build` in that file.

## Read-only compatibility checks

- **Age of Mythology: Retold** — four reads found the campaign label. A learned stationary ornament was re-located after a server restart. A moving tile failed the stability check.
- **Ninja Gaiden 4** — a red version string over a blue animated background initially fell back to an image. After adding a colour contrast pass, two live reads matched the visible version.
- **Dawn of War IV** — the game pack recognized three simultaneous navigation entries. A changing news carousel invalidated an earlier text query. Reduced-size previews were checked independently.

These three menu checks used no gameplay input. Changing pixels prevented exact cache hits in these repeated menu probes. The per-request times include the local RPC and exclude server startup. The source tree excludes raw recordings and user account data.
