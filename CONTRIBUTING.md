# Contributing to GameMCP

Start with [the setup guide](README.md#try-it). Use short, synthetic examples. Never commit game profiles, user sessions, unlicensed screenshots, secrets or local absolute paths.

## Development loop

From the repository root, run the installer once. After modifying `limited/limited.ts`, fast modules or game packs, use the commands below.

```powershell
pwsh -NoProfile -File limited/build-fields.ps1 -Fast -SkipRust
pwsh -NoProfile -File Test-GameMCP.ps1
```

Rebuild native changes with the full source installer. Reconnect after schema, pack, launcher or loader changes. Use `-Offline` if the required pinned archives and package caches have already been populated. The full tests use both English and Russian OCR features.

The [release checks](limited/release.test.mjs) compare the installed modules, game packs, native binary and bundle against the current build. Use a clean test checkout if you have private packs in your runtime. The [launcher test](limited/launcher.test.mjs) verifies the MCP handshake and package versions. The [inventory check](BENCHMARKS.md#virtual-inventory-check) uses an isolated virtual window and two paths through the compiled server.

- Add declarative labels under [limited/adapters](limited/adapters/). Keep game-specific policy out of generic recognition. A pack cannot introduce executable code.
- Register new fast modules in the compiler list, verified loader and loader fixtures. Keep the approved imports narrow.
- Test exact matches, invalidation, ambiguity and stale observations. Input features need a failure case with **zero actions sent**. Use fake game I/O only at the external boundary.
- A public Windows checkout skips one test that requires a private benchmark archive. Use generated fixtures for OCR and equipment tests. Do not copy private files into a pull request. The synthetic comparisons run from the source distribution alone.
- Run the [component comparison](BENCHMARKS.md) for performance changes. Keep accuracy, CPU, payload bytes and model tokens separate. Report the game state, crop and exclusions.
- To create the optional synthetic WebM and poster locally, run `& .\limited\.work\node-v24.24.0-win-x64\node.exe limited/demo/render.mjs` on a built checkout. Keep generated files out of commits.

## Preparing a release

Check the staged file list and review any new binary assets. Exclude local build folders, live user data and game captures from the source tree. Publish reviewed media separately as release attachments. Test an extracted archive with a clean build directory. Never zip the working directory directly. Keep the MIT license and attribution. Follow [the security guidelines](SECURITY.md) for sensitive reports.
