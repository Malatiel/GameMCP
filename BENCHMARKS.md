# Measurement notes

The best case for this server is repeated observation of an unchanged crop. For a changing game screen the advantage depends on which regions change, how often the agent needs pixels and how much context the client sends.

## Multiple panels and recurring scenes

These are local measurements with Node 24.24.0 on Windows. The comparisons use the same build on each side. No model or live game participated. RPC counts, image bytes and local CPU work have different meanings. These tests cannot establish token savings or predict a full task's latency.

The [stdio benchmark](limited/bench-views.mjs) reads four distinct 16 × 16 regions of a static virtual window five times. One warmup pair is excluded. The next 20 pairs alternate order. The client reconstructed all 100 panels exactly. Times include the compiled server, stdio and metadata parsing. Content bytes include text and base64 in response content JSON, excluding requests and envelopes.

| Five reads | RPCs | Median | p90 | Content bytes |
|---|---:|---:|---:|---:|
| Separate views | 20 | 12.27 ms | 13.24 ms | 6,600 |
| One view set per frame with change tracking | 5 | 2.66 ms | 3.04 ms | 1,441 |

The [encoding replay](limited/bench-view-replay.mjs) uses two saved 560 × 378 frames, A and B. Each sequence covers five frames split into four horizontal strips or four quadrants. The benchmark rotates the three methods over 30 runs after warmup. The median includes encoding and any required hashing. Capture, RPC and verification are excluded. All 7,200 reconstructed crops matched the reference PNGs. The byte counts below cover compressed PNGs before base64 encoding.

| Layout and sequence | Separate | Full set | Tracked set | PNGs, separate → tracked | PNG bytes, separate → tracked |
|---|---:|---:|---:|---:|---:|
| Strips AABBA | 13.67 ms | 14.56 ms | 9.08 ms | 20 → 10 | 108,784 → 57,093 |
| Strips ABABA | 13.45 ms | 13.56 ms | 13.03 ms | 20 → 16 | 108,784 → 90,268 |
| Quadrants AABBA | 16.20 ms | 16.53 ms | 12.40 ms | 20 → 12 | 114,259 → 69,585 |
| Quadrants ABABA | 15.65 ms | 16.01 ms | 18.11 ms | 20 → 20 | 114,259 → 114,259 |

When every quadrant changes, hashing adds work and saves no bytes. Use `game_view({regions})` for busy panels. Start with `onlyChanges:true` and continue with `since` when some panels usually stay still.

For text, the [scene replay](limited/bench-scene.mjs) compares four independent compact maps against one read-only queue on ABAB. With Windows OCR in Russian, the queue used two OCR calls instead of four. Median times over eight runs were 39.58 ms and 73.53 ms respectively. All 32 reconstructed maps matched the independent readings. Agreement checks the reconstruction, and cannot establish the accuracy of the OCR itself. The recurrence optimization applies to compact queues with at least three samples. It has no effect on the default two samples.

Reproduce the measurements from the checkout after the local build.

```powershell
$node = '.\limited\.work\node-v24.24.0-win-x64\node.exe'
$a = 'limited/fixtures/desktop-meter/before.png'
$b = 'limited/fixtures/desktop-meter/after.png'
& $node limited/bench-views.mjs
& $node limited/bench-view-replay.mjs
& $node limited/bench-scene.mjs --language ru-RU --runs 8 $a $b $a $b
```

## Virtual inventory check

The 0.9.0 [stdio test](limited/memory-stdio.test.mjs) starts two fresh instances of the compiled server. Both use the same virtual window, one occupied cell, one empty reference and one known tab. The fixture supplies pixels, OCR and input events. The SDK, transport, SQLite storage, classification, planning and transfer checks run locally. Both paths use compact output, the same protection rule and a separate reviewed execution request.

| Path after calibration | MCP calls | JSON bytes in one run |
|---|---:|---:|
| Inspect, triage, plan, run, inspect | 5 | 1,332 |
| Triage with routes, run with verified remaining cells | 2 | 705 |

Both moved exactly one item and confirmed an empty inventory. Bytes include UTF-8 argument objects and text results. Timing digits can change the byte counts. The test excludes setup, tab calibration, transport framing and screenshots. It compares two ways to use the same build. There is no game or model in this test, so it cannot establish a change in gameplay latency, model calls, tokens or cost.

A separate one-cell fixture starts full on each process launch. The first run uses an independent empty crop. The second loads the cleared position from SQLite, finds the new item without a visible vacancy and requires two matching confirmations. Both runs transfer one item. This fixture checks the template path across restarts and is excluded from the table.

Run from the repository root after building.

```powershell
& .\limited\.work\node-v24.24.0-win-x64\node.exe --test --test-reporter=spec limited/memory-stdio.test.mjs
```

### Four transfers on one tab

The [batch stdio test](limited/inventory-batch-stdio.test.mjs) starts a fresh compiled server for each run. Its [virtual window](limited/fixtures/inventory-batch-window.mjs) supplies four occupied cells, two confirmed vacancies and a single destination. The timer starts after four setup calls shared by both paths. It ends when the client receives the verified result. Each path must move each source exactly once and confirm an empty grid.

| Execution and final check | Median round trip | Range over five runs | RPCs | Captures | Heading OCR calls |
|---|---:|---:|---:|---:|---:|
| Previous local build, batch | 1,624 ms | 1,616–1,642 ms | 1 | 17 | 10 |
| Current build, individual transfers | 1,626 ms | 1,623–1,628 ms | 13 | 21 | 10 |
| Current build, batch | 1,127 ms | 1,126–1,129 ms | 1 | 13 | 2 |

The batch median fell by 30.6% on this fixture. Both batch builds took one execution RPC. The 13-call path uses a view, a hover with observation and a shortcut per item, then one final inspection. Returning the remaining cells directly from the batch eliminates that last call. The previous build used the same PNGs with client-side marker hashes during setup. These measurements include real waits and local transport, with simulated screen capture, input and OCR. They exclude game rendering, model responses, token use, server startup, item classification and tab changes.

Run the current pair five times after building. The other scenarios in the file exercise covered references, late grid changes, item replacement and deliberate deferral.

```powershell
1..5 | ForEach-Object {
  & .\limited\.work\node-v24.24.0-win-x64\node.exe --test --test-reporter=spec --test-name-pattern='plain|manual$' limited/inventory-batch-stdio.test.mjs
}
```

## Paired equipment inspection

Two live pairs ran in AB then BA order on the same foreground Russian *Path of Exile 2* client at 3440 × 1440. Each run requested one predefined numeric field from each of nine equipped items. The model thread, warm stdio connection, build, coordinates and neutral pointer position were shared. All four runs returned the same nine values. The test did not cover full item descriptions, discovery of an unknown layout or trading.

A used a `game_scene` map followed by an adaptive survey with `capture:"single"` and returned matching lines. B used a [single intent](GUIDE.md#evaluate-a-known-task) with a fresh map, adaptive hover, Windows Graphics Capture frame events and numeric extraction. Neither used saved readings, learned shortcuts or advance preparation. The comparison measures these changes together.

| Mean per inspection | A | B |
|---|---:|---:|
| Through submission of nine values | 13.310 s | 10.027 s |
| MCP round trips combined | 4.668 s | 1.565 s |
| MCP requests | 2 | 1 |
| Model responses | 2 | 2 |
| Uncached input + output tokens | 235 + 80 | 162 + 80 |
| Cached input tokens | 450,117 | 450,179 |
| Tokens including cached input | 450,432 | 450,421 |
| Serialized tool content | 1,874 bytes | 403 bytes |

| Run | Through submission | MCP time | Uncached input + output | Fields agreed |
|---|---:|---:|---:|---:|
| A1 | 14.017 s | 4.711 s | 313 | 9/9 |
| B1 | 9.681 s | 1.594 s | 242 | 9/9 |
| B2 | 10.372 s | 1.536 s | 242 | 9/9 |
| A2 | 12.603 s | 4.624 s | 317 | 9/9 |

The timer ran from a start marker through the first submission of all nine numbers. Setup, foreground activation, calibration, inventory restoration and report writing were excluded. Both A requests already fit into one model response. The second response submitted the values in both arms. Counts use unique Codex usage records with both time boundaries shifted forward 750 ms to include submission and exclude the start marker. A 340 ms shift gave the same counts. Prior conversation history dominates cached input. The change in uncached input plus output cannot be used as a percentage reduction in billing.

An earlier pilot fell back to single captures when a frame timestamp led the system clock. It took 4.703 s in the tools and 12.348 s through submission. After correcting that timing check, both arms were rerun. B received 31 and 30 event frames without fallback. These two pairs describe one setup and are too few to establish a general speedup.

## Floating tooltip inspection

The [adaptive survey](GUIDE.md#inspect-floating-tooltips) was tested on nine equipment slots in *Path of Exile 2* using a Russian client, Windows OCR and a foreground stdio session. The caller knew the coordinates and requested one label per slot. The reference comprised nine visually checked numeric fields including signs and units. There were no purchases, equipment changes or item transfers. See the [design review](RESEARCH.md) for detector and cache limitations.

### Live timings

| Method | Fields matched | Core time | Core MCP requests | Core content bytes | Through answer | Total MCP requests | Model responses | Uncached input + output |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Earlier sequential D | 9/9 | 6.664 s | 30 | 42,546 | 28.028 s | 46 | 3 | 1,331 + 135 |
| Earlier strict survey with fallback | 9/9 | 7.734 s | 36 | 44,636 | 27.683 s | 52 | 3 | 1,395 + 140 |
| Adaptive, map and first inspection | 9/9 | 4.729 s | 2 | 1,874 | 12.301 s | 2 | 2 | 403 + 102 |
| Adaptive, repeat with cursor | 9/9 | 4.475 s | 1 | 575 | 12.134 s | 1 | 2 | 444 + 106 |

These are individual measurements on the same nine slots in the same order. The earlier runs were recorded separately. The scene behind the inventory, labels passed to the reader, model context and timing varied. The strict survey stopped on background motion in all three groups. The sequential fallback supplied its readings. Both earlier runs needed five additional visual reviews. The adaptive runs requested selected rows with automatic review images disabled. The comparison measures this whole workflow change. It cannot isolate the contribution of any one component or establish performance relative to Codex Computer Use.

Core time includes the local client and server. Content bytes count serialized MCP content before client-side formatting. Through-answer time includes model responses between the prepared start and acknowledgement of the readings. It excludes setup, initial positioning, calibration, diagnostics, subsequent reporting and cleanup. Token counts came from unique response records in the local client log. The 100 ms closing allowance counted no response twice across the adaptive pair. Input totals including cached context were 671,678, 676,414, 256,259 and 257,238 respectively. Cache hits were 670,347, 675,019, 255,856 and 256,794. The table excludes those cached tokens. Token counts depend on client formatting and context. They are not a price quote.

Across the reported pair and two additional numeric comparisons, first inspections took 4.729, 4.560 and 4.518 s. Repeats took 4.475, 4.449 and 4.417 s. All three pairs matched the nine requested numbers. The server observed 28 frames per survey and moved the pointer 18 times including nine neutral returns. The new map adds one frame and one OCR call. On each repeat the server avoided one of nine card OCR calls. The other eight cards were read again because their visual checks were inconclusive. Equal text was omitted. A separate string comparison ran one pair and then stopped on an 8/9 match. The per-field failure was not retained for that pass. The numeric runs exposed spelling and case variation in a label even with the correct number. Do not interpret these results as whole-card accuracy.

### Replay with private samples

Run the following command from `limited` after building the fast server. The replay uses native OCR with simulated time, frames and pointer movement. It sends no input to the desktop.

```powershell
& .\.work\node-v24.24.0-win-x64\node.exe bench-tooltips.mjs .work\my-samples\replay.json
```

Use your own same-size PNGs in the manifest directory. The placeholder geometry below illustrates a single hover. Coordinates are relative to the supplied frame. Each additional point needs its own reference. Omit all `field` entries to read entire cards. The optional `repeat` overrides the second sequence, which lets a test change a value under the same icon.

```json
{
  "language":"en-US",
  "region":{"x":210,"y":30,"width":250,"height":190},
  "rest":{"x":439,"y":193},
  "empty":["neutral.png"],
  "points":[
    {"x":285,"y":111,"field":"Range","expected":"23",
     "frames":["a.png","b.png","c.png"],
     "repeat":{"expected":"66","frames":["d.png","e.png","f.png"]}}
  ]
}
```

The recorded set included three neutral frames, three per slot and three of an extra nested tooltip. Detection alone selected the intended panel on 90 combinations and returned no panel on nine empty combinations. These reuse 33 images. The nine-slot replay uses 30 images and checks reference substrings. For a sequence with three frames it starts one frame later on the repeat. A negative-control replay substituted the other ring's tooltip for one slot on the repeat without moving its source icon. That substitution tests invalidation in software. It does not represent an in-game equipment change.

| Median of five local process runs | First survey | Repeat survey | First JSON bytes | Repeat JSON bytes | Unchanged points on repeat |
|---|---:|---:|---:|---:|---:|
| Full cards | 550.2 ms | 525.8 ms | 6,415 | 5,207 | 2 |
| Selected fields | 600.4 ms | 526.1 ms | 931 | 478 | 9 |
| Selected fields with one substitution | 597.1 ms | 551.5 ms | 931 | 527 | 8 |

All 15 replays matched the requested references on both passes. Wall time excludes PNG loading, the initial map and the simulated waits. The returned `metrics.ms` uses the virtual clock. These local runs have no MCP transport, model or token charges. The private images and session logs are excluded from the repository.

The separate historical six-ring comparison skips automatically when its private archive is absent. Its inputs relative to `limited` are `.work/ab-live/results.json`, `.work/paired-flow6/usage.json` and `.work/paired-flow6/replay.json`. With the original files available, rerun it from that directory using `& .\.work\node-v24.24.0-win-x64\node.exe --test benchmark.test.mjs`.

## Four ways to read a game panel

The [scene tool](GUIDE.md#map-an-unfamiliar-screen) was tested on four 834 × 807 crops of a Russian *Path of Exile 2* character panel captured during a live session. Frames 1 and 2 were identical. A scroll changed the visible rows, then frames 3 and 4 were identical. All four modes replayed those same pixels in the same order. No game-specific parser was selected. No local model was used.

The task was to read maximum health, maximum energy shield and mana recovered per second, add the first two numbers and identify repeated frames. A visual reading of the original images supplied the reference. The PNG, compact map and queue returned the correct values and repeat indices. ASCII missed the numeric readings. The test excluded resistances, where OCR misread some percent signs. Agreement between the map and queue alone cannot establish OCR accuracy.

### Local processing

| Mode | Requests | Windows OCR calls | Response bytes | Median for 4 frames | With local stdio |
|---|---:|---:|---:|---:|---:|
| A · PNG | 4 | 0 | 2,301,184 | 132.7 ms | 154.7 ms |
| B · ASCII, 180 columns | 4 | 0 | 63,952 | 13.5 ms | 17.3 ms |
| C · Compact map | 4 | 4 | 5,950 | 334.0 ms | 362.7 ms |
| D · Queued snapshots and changes | 1 | 2 | 2,209 | 168.1 ms | 176.2 ms |

The component replay used eight counterbalanced runs after warmup. It decoded PNGs before timing, suppressed automatic review images for the two text modes and counted JSON plus binary PNG bytes before transport encoding. The reconstructed D state matched C on all 32 frame comparisons. A separate check through the compiled MCP server used the same saved pixels in a virtual window with real Windows OCR. It timed four runs after warmup, including local transport. Every payload matched the component replay apart from random cursors and timings. These figures exclude live capture, scrolling, agent work and model latency.

### Model measurements

Each cell below represents one independent Codex task. Four isolated contexts received the same question and replayed the saved responses one packet per step. A fifth model response was needed to answer after four individual packets. Mode D had one packet followed by the answer. Timings cover task start through completion, including tool calls to read the saved reports. They exclude capture and server processing.

| Sequential delivery | Time | Model responses | Input | Cached input | Output | Uncached input + output | All tokens | Numeric result |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| A · PNG | 27.264 s | 5 | 72,760 | 69,474 | 641 | 3,927 | 73,401 | Correct |
| B · ASCII | 23.393 s | 5 | 91,498 | 80,747 | 609 | 11,360 | 92,107 | Unreadable |
| C · Compact map | 26.143 s | 5 | 71,258 | 68,213 | 592 | 3,637 | 71,850 | Correct |
| D · Queue | 10.205 s | 2 | 26,997 | 25,464 | 223 | 1,756 | 27,220 | Correct |

In a second delivery protocol the client handed each isolated context the entire series in one tool result. This controls for the benefit of batching. The PNG trial had fewer cached tokens on the first response. The final-response column compares the step that actually read the observations.

| Whole series at once | Time | Model responses | Uncached input + output | Same metric on final response | All tokens |
|---|---:|---:|---:|---:|---:|
| A · PNG | 12.954 s | 2 | 6,451 | 2,511 | 28,527 |
| B · ASCII | 11.566 s | 2 | 8,494 | 7,947 | 33,958 |
| C · Compact map | 9.642 s | 2 | 2,833 | 2,284 | 28,297 |
| D · Queue | 8.940 s | 2 | 1,785 | 1,238 | 27,249 |

Counts are unique model response records in each task interval. All tokens include cached input. The second protocol gave the same three correct numeric answers. ASCII failed to establish all repeats there as well. Model calls depend on the delivery protocol. Service latency, client image handling and prompt caching vary. These small trials do not predict billing, a full game session or the cost of the agent's implementation work.

### Reproduce the component replay

Run from the repository root after building the fast server. Substitute two to eight equal-size local PNGs to evaluate another game. With no arguments for output storage the script prints aggregate numbers only. The optional `--output NAME` writes private reports and PNGs to a new directory under `limited/.work`. Do not publish this directory. The script runs without calling a model.

```powershell
& .\limited\.work\node-v24.24.0-win-x64\node.exe .\limited\bench-scene.mjs --language ru-RU --runs 8 .\limited\fixtures\desktop-meter\before.png .\limited\fixtures\desktop-meter\before.png .\limited\fixtures\desktop-meter\after.png .\limited\fixtures\desktop-meter\after.png
```

## Local HUD replay

Run these commands from the repository root after building the fast server. The replay uses synthetic frames and the Windows English OCR engine. It does not open a game.

```powershell
& .\limited\.work\node-v24.24.0-win-x64\node.exe .\limited\bench-watch.mjs
& .\limited\.work\node-v24.24.0-win-x64\node.exe --test --test-reporter=spec .\limited\preview.test.mjs
```

One Windows run gave the following medians over five alternating pairs after warmup.

| Workload | Previous path | Optimized path |
|---|---:|---:|
| Process 12 HUD frames with `watch` | 132.42 ms, 36 OCR calls | 22.31 ms, 6 OCR calls |
| Scale 3440 × 1440 to 1032 × 432 | 234.88 ms | 40.01 ms |
| Crop 960 × 832 and scale to 480 × 416 | 55.11 ms | 15.41 ms |

Two of the three counters remained static throughout the 1280 × 720 replay. The third changed every three frames. The background moved outside the monitored rectangles. Both watch paths reproduced all 36 readings. The new path compares raw regions with Rust before requesting OCR. The preview test compares decoded RGBA pixels against the old two-pass PNG pipeline.

A separate replay tracked each new reading without a preselected alert. All three paths consumed the same 12 frames. The table counts calls to the director function and serialized JSON arguments and reports before transport framing.

| Director mode | Calls | OCR calls | Request bytes | Reply bytes |
|---|---:|---:|---:|---:|
| `sample` on each frame | 12 | 36 | 3,240 | 2,046 |
| [`changes`](GUIDE.md#follow-changing-values) with a cursor | 5 | 6 | 615 | 684 |
| `changes` with `events:{stable:2}` | 1 | 6 | 326 | 346 |

The cursor path returns an initial snapshot, three deltas and a timeout. The event window delivers all three changes and the final values together. Each transition needs a second matching frame and changes that last a single frame are suppressed. Choose the cursor path when the first changed reading requires an immediate decision. With a known condition, a single `watch` request can wait for an alert.

The frame schedule is simulated. These measurements exclude desktop capture, timer waits, protocol framing, transport, model latency and token usage. Frequently animated fields leave fewer opportunities for reuse.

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
