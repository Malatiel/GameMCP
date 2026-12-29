# Attribution and dependencies

GameMCP is a derivative of [Harusame64/desktop-touch-mcp](https://github.com/Harusame64/desktop-touch-mcp/tree/1debc7e902075745a993ba1ff8ec63cc4024ec8b) at revision `1debc7e902075745a993ba1ff8ec63cc4024ec8b`. The original copyright and MIT permission notice remain in [LICENSE](LICENSE). GameMCP additions are also distributed under those MIT terms.

The root `src/` and `crates/` trees, native build metadata, type declarations and package metadata come from the upstream project. The npm manifests are private build inputs. The general-purpose launcher and release workflows are omitted. Source can include upstream modules that the restricted entry point does not register or ship in its bundle.

GameMCP adds a separate Windows host, native integration, observation and memory modules, JSON game packs, guarded workflows, tests, demo and benchmarks. The installer builds from local source copies. The original upstream project does not endorse this distribution.

The source archive includes no prebuilt executable, native addon, dependency cache, installed package tree, game capture or user profile. Dependencies resolved by npm and Cargo retain their own licenses. The dependency inventories are [package-lock.json](package-lock.json), [release/package-lock.json](release/package-lock.json) and [Cargo.lock](Cargo.lock). Check the licenses and notice requirements of the resolved components separately before redistributing any compiled package, including Node.js and the native image libraries.

## Demo media

The README diagrams and seven GIFs for v0.11.0 illustrate synthetic interfaces and test data. The GIFs are separate release assets. Their playback speed is illustrative.

The v0.1.0-alpha.1 video and cover show edited gameplay from *Warhammer 40,000: Dawn of War IV* in a single-player skirmish against an AI opponent. The recording includes editorial graphics and an instrumental soundtrack. The game footage, names and marks belong to their respective owners. The MIT license for the source code does not grant rights to the game or its assets. This independent project is unaffiliated with the developers, publisher and licensors.

The MP4 and cover are separate GitHub release assets. The source archive includes a generator for a synthetic cockpit demo in `limited/demo/render.mjs`. The images under `limited/fixtures/desktop-meter` depict a local synthetic test window.
