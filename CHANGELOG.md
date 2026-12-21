# Release notes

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
