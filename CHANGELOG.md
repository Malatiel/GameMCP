# Release notes

## 0.11.0

- Added a text-only task-client command for approved inventory rules and one optional fallback per plain destination grid. A second tab requires its own live vacancy check.
- Added short-lived full-footprint checks for reviewed items. A confirmed alternative hover point can be used within a multi-cell item. A fresh plan can reuse evidence for untouched items after a stop.
- Added replay of pre-click comparisons, an offline analyzer for annotated older sessions, and a bounded decoded frame cache with separate loading and computation counters.
- Added `sort`, optional `review` and `execute` to `game_inventory`. The client checks a grouped plan and one numbered image of unresolved sources. Each review retains prior evidence on the same verified grid.
- Scoped positive matches to whole OCR rows in the new workflow. Protective phrases still apply across the entire reading. An icon match alone cannot authorize a transfer.
- Added optional destination grid checks, bounded visual hints and expiring failure records. Confirmed moves update the catalogue. Conflicting highlights, missed readings and uncertain clicks have distinct outcomes.
- Added adaptive checks on supported capture streams. Two stable local observations can shorten a wait before the full transfer verification.
- Added read-only task comparisons against a selected historical run. The report includes encoded image bytes and time outside the sum of RPC durations.
- Added opt-in task recording and offline comparison of native crops, tooltip detection, empty references and transfer evidence. Replay separates the original task RPCs from local analysis calls.
- Updated the architecture diagram and added seven synthetic walkthroughs to the README. The animations are separate release assets.

Rebuild and reconnect to use the new modes. No new packages or SQLite migration are required. The server can read 0.10.0 catalogues. Use a separate profile for an older binary because its strict validator may reject newly added catalogue fields.

## 0.10.0

### Observations and guarded actions

- Collect multiple field changes per request with `game_director` in `changes` mode. Filter transient readings, include numeric differences and resume from a cursor. A named layout requires its original proof.
- Supply up to four conditional choices per task step. Bound the wait for readable evidence, verify the same branch after hover and identify the blocked step on failure. The server never retries an unconfirmed click.
- Separate shortcut hints from larger tooltip candidates, preserve edge-aligned title previews and report which check prevented a return to the original screen.
- Rebuild the fast server and reconnect. Existing SQLite profiles keep their schema. The launcher still defaults to read-only access.

### Inventory and measurement

- Check hover footprints across masked tooltips, verify unfamiliar tints against the original item and track independent empty references while a card is visible.
- Reuse an inventory capture session and exact panel readings within a request. Include unresolved title crops during triage and optionally leave an unverified source in place after a full grid check.
- Collect multiple native crop hashes in one view. Record newly verified tints, delayed references and deferred transfers in local task reports.

- Inspect full inventories using reviewed, position-specific empty examples. Detect multi-cell hover highlights and hold conflicting observations.
- Reuse reviewed destinations, return only unresolved crops on request and prepare safe subsets for separate approval.
- Preserve verified progress across eligible interruptions. Recheck the screen before continuing and confirm delayed or multi-cell transfers without replaying input.
- Track inventory stops, verification time, resumed work and pixel differences in local task reports.

- Read up to eight panels from one frame and optionally return only changed crops. Request one fresh crop after an authorized input without sending a separate view request.
- Check exact navigation labels from the same observation when the target and expected effect share a region. Reuse complete OCR results for recurring identical pixels within compact, read-only sample queues.
- Check pointer readiness before and after movement, including hovers and inventory transfers.
- Recover long usage intervals with a bounded backwards scan. Record aggregate latency, errors and payload sizes by tool and input action in the local task meter.

## 0.9.0

### Inventory and input

- Request a plan directly from tooltip triage on a known grid. Pass explicit item footprints and use one-time destination overrides for overflow. Unresolved triage can include a single grid preview. A completed run reports the occupied cells in its final verified frame.
- Preserve exclusions across planning and tab surveys. Check the source, reference cell, exposed panel heading, tab, controls and observed outcome. Reject an expired plan or a changed catalogue before the transfer.
- Cancel an active workflow with `game_window` and `{"control":"cancel"}`. The JSONL client can send cancellation while waiting for an earlier call. A cancelled navigation attempt no longer counts against a route.

### Observation and memory

- Require an explicit full map before scene clicks. Recheck aliases and reject clipped or ambiguous target readings. The director checks the target and the time available to confirm a command.
- Invalidate stale prepared results. Preserve exact ordering of large integer scores and flag uncertain numeric readings.
- Validate local JSON and SQLite records before reuse. Open removal previews read-only. Check the selected executable, runtime permissions and fast module identity. Keep a single verified module set throughout each workflow.

### Measurement and compatibility

- Compare per-item metrics alongside totals. Report context compaction markers separately and leave unreliable deltas blank. See the [synthetic comparison](BENCHMARKS.md#virtual-inventory-check).
- Rebuild and reconnect. Existing SQLite databases keep their schema. Comparison history uses a new key. Prior task summaries have unknown compaction counts. Strict profile checks can reject malformed data without overwriting it.
- The default launcher keeps game input disabled. Visual checks cannot guarantee correct item identity or reverse a delivered action. See [limitations](SECURITY.md).

## 0.2.0-alpha.1

[Setup and upgrade](README.md#try-it) · [Examples](GUIDE.md#map-an-unfamiliar-screen) · [Paired live measurements](BENCHMARKS.md#paired-equipment-inspection)

### Reading a game interface

- `game_scene` can return images, ASCII, spatial maps or changes. Its default queue samples a region twice and returns a compact text report. Use a full map for positions and a crop to review uncertain symbols.
- Adaptive tooltip surveys use Windows Graphics Capture frame events during a request and fall back to individual captures when needed. A survey requires opt-in pointer input and explicit targets. It moves the cursor without clicking.
- `game_director` can track changing values across several regions. The task client records tool timing, response size and optional model usage separately.

### Comparing options

- `game_intent` reads known fields and evaluates calculations in one request. It can show a table, compare alternatives under constraints and identify which uncertain readings could change the winner.
- A client can prepare one read-only result while it works. Retrieval checks fresh pixels and the game context. The ticket expires after ten seconds.
- Optional task memory tracks declared dependencies and observed changes. After repeated matching runs, the server can reuse duplicate calculations within a request. Fresh observations and input checks still run.

### Live results and upgrade

In two paired trials on the same nine equipment fields, average time through the answer fell from 13.31 to 10.03 seconds. Uncached input plus output fell from 315 to 242 tokens. Both workflows used two model responses and total tokens including cached input barely changed. These trials compare two paths in the same build on one known layout.

This is a Windows x64 source release. Run the full installer to rebuild native capture support, then reconnect your MCP client. The default connection has game input disabled. See the [security notes](SECURITY.md) before enabling it.

## 0.1.0-alpha.2

[Inventory sorting animation](https://github.com/Malatiel/GameMCP/releases/download/v0.1.0-alpha.2/GameMCP-Inventory.mp4) · [Measurements and limitations](BENCHMARKS.md#inventory-sorting)

- The optional `-SkillMemory` flag stores observations and learned routes in local SQLite databases. Agents can check what changed and which observations need review.
- `game_inventory` reads a regular grid, recalls item categories and groups a reviewed plan by destination. Input remains opt-in. The server stops a transfer batch if a screen check fails.
- The task client compares completed runs and calculates time and model usage per transfer. Reading Codex token records requires a separate `--usage` flag.

## 0.1.0-alpha.1

First public source release for Windows x64. [Setup](README.md#try-it) · [Dawn of War IV demo](https://github.com/Malatiel/GameMCP/releases/download/v0.1.0-alpha.1/GameMCP-Skirmish-v4.mp4) · [Measurements](BENCHMARKS.md)

### Included

- A stdio launcher with read-only game access by default and optional foreground input.
- Windows OCR, small review images, repeated-region caching and per-game screen memory.
- JSON game packs, numeric change tracking, icon matching and planning over learned menu transitions.
- Multi-region sampling, bounded read-only watches, saved probe definitions and guarded pointer steps through `game_director`.
- An experimental Russian Steam market reader and a limited Spark tooltip estimate for Path of Exile 2.
- A local source installer, automated tests and a synthetic OCR comparison.

### Validation and limitations

Windows validation passed 201 of 202 tests. One test requires a private benchmark archive and was skipped. The OCR tests use synthetic listings and character data. Both sides of the component comparison returned the expected result in 60 of 60 cases. The full tests use English and Russian OCR.

The skirmish demo is edited. Agent decisions, spending and the state of the map varied between the two runs. The test did not demonstrate a victory or a reduction in billing. This alpha ships source only. No signed Windows binaries or npm distribution are included.
