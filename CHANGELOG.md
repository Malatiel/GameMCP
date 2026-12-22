# Release notes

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
