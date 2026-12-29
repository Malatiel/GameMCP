# GameMCP

Give an AI agent a way to read a Windows game window, remember its interface and react to changes. GameMCP is a local [Model Context Protocol](https://modelcontextprotocol.io/) server. It starts with game input disabled.

**Windows x64** · **stdio** · **[0.10.0](CHANGELOG.md)** · **MIT source** · **No local model required**

[![GameMCP controlling Space Marines in a Dawn of War IV single-player skirmish. Open the 62-second MP4.](https://github.com/Malatiel/GameMCP/releases/download/v0.1.0-alpha.1/GameMCP-Skirmish-v4.jpg)](https://github.com/Malatiel/GameMCP/releases/download/v0.1.0-alpha.1/GameMCP-Skirmish-v4.mp4)

[Download the demo · 62 s · 1080p · 65 MB](https://github.com/Malatiel/GameMCP/releases/download/v0.1.0-alpha.1/GameMCP-Skirmish-v4.mp4) · [Setup](#try-it) · [Tool examples](GUIDE.md) · [Measurements](BENCHMARKS.md) · [Security](SECURITY.md)

## New in 0.10.0

- [Collect HUD changes](GUIDE.md#follow-changing-values) across multiple frames in one request. Set a stability threshold and receive changed fields and numeric differences. You can reuse a reviewed layout.
- [Choose a guarded action](GUIDE.md#schedule-guarded-actions) from alternatives supplied in the current request. The server checks the choice again after hovering and stops on conflicting evidence. Input is opt-in.
- [Inspect an inventory](GUIDE.md#review-many-tooltips-in-one-request) while shortcut hints overlap items. The detector separates small help panels from item cards. Ambiguous items stay in place.

On a [synthetic 12-frame replay](BENCHMARKS.md#local-hud-replay), collecting three stable changes took one director call and 672 bytes of JSON. The earlier cursor workflow took five calls and 1,299 bytes. The replay measures the director API. It excludes model calls and desktop capture.

## Inventory and memory

On a known inventory layout, [review a batch](GUIDE.md#review-many-tooltips-in-one-request) in one request. The server remembers verified empty positions, checks hover highlights for multi-cell items and groups eligible sources by destination. Review the groups before sending a separate execution request. You can [resume a partial survey or paused run](GUIDE.md#resume-an-inventory-request) after a fresh screen check. A successful run returns the occupied cells from the verified final frame.

- Use a temporary destination when a tab is full. The item keeps its learned category.
- [Check the version or cancel work](GUIDE.md#check-or-stop-a-connection) on the current connection. Cancellation also discards pending inventory plans and scene cursors.
- [Compare tasks](GUIDE.md#measure-a-task) by verified transfers. Reports flag skipped incomplete runs, different workloads and context compaction when recorded.

The [virtual inventory check](BENCHMARKS.md#virtual-inventory-check) uses two MCP calls for a known one-item layout. Real games can need more observations. The live demos below were recorded with earlier versions.

For larger inventories, [review tooltips and run a batch](GUIDE.md#inventory-plans). The server can return unresolved title crops during triage, check spare vacancies under tooltips and leave uncertain highlights untouched. Review the proposed groups before authorizing a run.

Rebuild from the current source, then reconnect your client. The SQLite schema is unchanged. The new comparison history needs fresh observations before it can reuse calculations.

## Interface reading in 0.2.0-alpha.1

Use [`game_scene`](GUIDE.md#map-an-unfamiliar-screen) to explore an unfamiliar panel. It can return a map of labels, values and positions, then send only what changed. Once you know the fields you need, [`game_intent`](GUIDE.md#evaluate-a-known-task) can read them, compare options and flag the readings that could change the winner in a single request.

In [two paired live tests](BENCHMARKS.md#paired-equipment-inspection), inspecting nine equipment fields took **10.03 seconds** on average, down from 13.31 seconds. Time inside MCP fell from 4.67 to 1.57 seconds. Both paths used two model responses. These measurements cover a known layout in one game.

Upgrading from 0.1 requires a [full source rebuild](#try-it) for the new native capture code. Reconnect your client to load the new tools. Game input remains off by default.

## Inventory sorting in 0.1.0-alpha.2

[![A chest opens to introduce the animated inventory sorting comparison.](https://github.com/Malatiel/GameMCP/releases/download/v0.1.0-alpha.2/GameMCP-Inventory.jpg)](https://github.com/Malatiel/GameMCP/releases/download/v0.1.0-alpha.2/GameMCP-Inventory.mp4)

[Watch the 48-second animation](https://github.com/Malatiel/GameMCP/releases/download/v0.1.0-alpha.2/GameMCP-Inventory.mp4) · [Download the slides](https://github.com/Malatiel/GameMCP/releases/download/v0.1.0-alpha.2/GameMCP-Inventory.pdf) · [See the data and method](BENCHMARKS.md#inventory-sorting)

An agent reviewed a plan for 17 transfers across five stash tabs. GameMCP ran the batch in **20.28 seconds** and checked the result of each move locally. The full session took 102.02 seconds, including inspection and planning.

Across two live runs in *Path of Exile 2*, average time per transfer fell from 8.46 to 6.00 seconds. The runs used different loot and each version ran once. The animation illustrates the measured workflow. Check each game's rules before enabling input.

## How it works

The agent can start with one scaled preview, identify the relevant regions and ask for small updates. For example, it can monitor a resource counter and a health bar together. A local watch returns when a rule matches or time runs out. The model decides what to do next.

- **Read** text, numbers and coloured bars with Windows OCR and pixel checks. Get a crop for review when recognition is uncertain.
- **Compare** a known set of fields in [one request](GUIDE.md#evaluate-a-known-task). Evaluate alternatives locally and identify which uncertain readings could change the winner. The [live comparison](BENCHMARKS.md#paired-equipment-inspection) separates time in the tools from time through the model response.
- **Remember** labels, icons and verified menu transitions per game. Separate layouts by profile and invalidate old observations after an update.
- **Watch** several regions in a single capture. A bounded watch can run for up to 30 seconds without an LLM call on each frame.
- **Interact** only when enabled. The agent can request foreground mouse or keyboard input. The director can check a target before a click and look for the expected result afterwards.

GameMCP does not include an LLM, a game strategy or a universal HUD map. The client supplies the model. The first visit to an unfamiliar interface needs guidance from the agent. Animated backgrounds, occlusion and changing layouts can require another look.

## What the demo shows

In a *Dawn of War IV* skirmish against a bot, the agent builds a barracks, orders reinforcements, pulls back a damaged squad and contests an enemy power node. The footage is edited and time-compressed. The graphs compare two separate openings on the same map.

| Video time | What to look for |
|---|---|
| 00:03 | Click attempts across the first 5 minutes 17 seconds of each run |
| 00:09 | Resources available while waiting to queue another squad |
| 00:16 | One observed response to a new squad becoming ready |
| 00:32 | Five sequential orders in one model response, replayed from the second run |
| 00:41 | Model responses and token counts with and without cached input |

**Run A** supplies the gameplay footage. **Run B** adds `game_director`. In the matched interval, model responses went from 54 to 52. Uncached input plus output fell 14.5%, while total tokens including cached input rose 15.0%. The agent missed unit research and did not win the second match. These two runs cannot establish a general speedup or a billing advantage. [See the method and limitations](BENCHMARKS.md#dawn-of-war-iv).

## Try it

Use a short, writable folder on **Windows x64**. You need PowerShell 7 x64, Visual Studio Build Tools with MSVC for x64, a Windows SDK, `tar.exe`, `curl.exe` and Windows OCR support for the language you use. The full tests use both English and Russian.

```powershell
git clone https://github.com/Malatiel/GameMCP.git
Set-Location GameMCP
pwsh -NoProfile -File .\limited\install.ps1 -CheckOnly
pwsh -NoProfile -File .\limited\install.ps1
```

You can also extract a source archive and run the two PowerShell commands from its root. Check the version in `package.json` before building. The prerequisite check covers build tools. Check your Windows OCR languages separately.

The installer fetches pinned Node.js and Rust tools, resolves locked dependencies and builds locally. It does not configure your MCP client. The first build needs internet access unless you provide a [trusted offline cache](GUIDE.md#install-and-connect). No API key is needed for the build or the synthetic tests.

```powershell
pwsh -NoProfile -File .\Test-GameMCP.ps1 -Compare
```

### Connect a client

Replace `C:/GameMCP` with the full path to the checkout and `ExampleGame.exe` with a permitted game's executable filename. Use one connection per executable. Keep the game visible and in the foreground for capture.

For Codex, add this entry to your MCP configuration.

```toml
[mcp_servers.gamemcp]
command = "pwsh.exe"
args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", "C:/GameMCP/Start-GameMCP.ps1", "-GameExe", "ExampleGame.exe"]
```

<details>
<summary>JSON configuration for other MCP clients</summary>

```json
{
  "mcpServers": {
    "gamemcp": {
      "command": "pwsh.exe",
      "args": ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", "C:/GameMCP/Start-GameMCP.ps1", "-GameExe", "ExampleGame.exe"]
    }
  }
}
```

</details>

Reconnect the client. A useful first request is *Check which game window you can see, read the current menu and flag uncertain labels. Do not send input.*

Check `game_window` with `{}` and `game_fast` with `{"mode":"status"}`. Confirm that `input` is `false`. If a matching game pack uses Russian and your game is in English, append `"-Adapter", "generic"` to the launch arguments. This applies to the included *Dawn of War IV* and *Age of Mythology: Retold* packs.

### Tools

| Tool | Purpose |
|---|---|
| `game_window` | Check the selected executable and matching window |
| [`game_view`, `game_read`](GUIDE.md#observe-one-window) | Read several panels from one frame, return only changed crops or find up to eight exact labels |
| `game_fast` | Find labels, learn icons, track fields and recall a screen |
| [`game_scene`](GUIDE.md#map-an-unfamiliar-screen) | Read images, ASCII, spatial maps or queued changes. Learn aliases, verify clicks by ID or [inspect floating tooltips](GUIDE.md#inspect-floating-tooltips) and return changed fields |
| [`game_intent`](GUIDE.md#evaluate-a-known-task) | Read a known set of fields, calculate results, rank alternatives and identify uncertain values worth checking |
| [`game_director`](GUIDE.md#observe-several-regions) | Observe several regions, [return changed readings](GUIDE.md#follow-changing-values), report alerts and optionally run guarded steps |
| `game_flow` | Plan a path through previously confirmed screen transitions |
| [`game_skills`](GUIDE.md#optional-sqlite-memory) | With `-SkillMemory`, suggest observation templates and recall verified routes for this game |
| [`game_memory`](GUIDE.md#character-and-world-memory) | With `-SkillMemory`, recall a character or scenario, inspect changes and find observations that need another look |
| [`game_inventory`](GUIDE.md#inventory-plans) | With `-SkillMemory`, inspect a grid, recall item categories and plan transfers. Tab selection and execution also require input permission |
| [`game_input`](GUIDE.md#inspect-the-result-of-one-input) | When explicitly enabled, send one foreground input and optionally inspect a fresh crop in the same call |

See the [guide](GUIDE.md) for request examples, [game packs](limited/adapters/) and limitations of the experimental game-specific tools.

The [task client](GUIDE.md#measure-a-task) keeps a single MCP connection open, records local timings and compares completed runs. It can optionally measure logged model responses in the current Codex thread.

The optional `-SkillMemory` flag stores navigation routes, outcomes and observations locally using the bundled Node SQLite module. Reading a learned character panel updates its numbers. Agents can record equipment, goals and decisions, then request only the changes. Old observations carry a reason for review. The flag leaves input off and requires no database server, download or local model. The default launcher continues to use JSON profiles. [Try SQLite memory](GUIDE.md#optional-sqlite-memory).

## Before enabling input

The launcher restricts capture to a named foreground game. Add `-NoMemory` to disable persistent game profiles. Read-only mode still allows the client to receive visible text and images. A cloud client can forward those to a remote model.

Use `-AllowInput` only with a trusted client in an environment where you have permission to send input. Stay present. A visual check can misread a target, and a delivered click cannot be undone. Check the rules of the game or service before use. [Read the security notes](SECURITY.md).

## Project

The server and its tests live in [limited/](limited/). GameMCP builds on [Harusame64/desktop-touch-mcp](https://github.com/Harusame64/desktop-touch-mcp). The repository includes upstream source and build metadata for the Windows native module. The GameMCP launcher uses a separate, restricted tool registry.

[Contributing](CONTRIBUTING.md) · [Release notes](CHANGELOG.md) · [Attribution and media](NOTICE.md) · [MIT license](LICENSE)
