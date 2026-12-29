# GameMCP

GameMCP is a local [Model Context Protocol](https://modelcontextprotocol.io/) server for Windows games. An agent can read a panel, compare items or follow a changing counter. **Game input is off by default.**

**Windows x64** · **stdio** · **No local model required** · [v0.11.0](CHANGELOG.md) · [Setup](#try-it) · [Tools](#tools) · [Benchmarks](BENCHMARKS.md) · [Security](SECURITY.md)

![A foreground game window sends frames to GameMCP. An MCP client requests readings over stdio. Input requires permission. Profiles stay local and the task client can record sessions for offline replay.](docs/architecture.svg)

## How it works

The **client** supplies the model and chooses the task. The **server** runs a Node.js process for one executable. Its native Rust module captures the window, compares pixels and uses Windows OCR to read text. The client can request structured values, changes since the last observation or small image crops.

1. **Find a field.** On an unfamiliar screen, ask [`game_scene`](GUIDE.md#map-an-unfamiliar-screen) about a small region. By default it returns a text snapshot and any changes 100 ms later. Use `mode: "map"` for labels and positions.
2. **Choose what to track.** Use [`game_intent`](GUIDE.md#evaluate-a-known-task) to compare known fields or [`game_director`](GUIDE.md#follow-changing-values) to watch them over time. The server can reuse readings when the pixels stay identical.
3. **Decide when to respond.** A cursor returns the next change. An event window collects several changes in one response. The agent can then ask for more evidence or request a [guarded action](GUIDE.md#schedule-guarded-actions) on an input-enabled connection.

<details>
<summary>Watch the fast and slow paths · who decides when to act?</summary>

The agent sets a condition and a time limit. GameMCP checks the counter locally until the condition matches or time runs out. The model can use the result to plan its next step.

![An agent asks for a resource alert. GameMCP samples the counter locally and returns one alert when it reaches the target.](https://github.com/Malatiel/GameMCP/releases/download/v0.11.0/GameMCP-cycle.gif)

</details>

<details>
<summary>Watch a panel turn into structured data</summary>

![A synthetic panel becomes a spatial map. A second observation returns the changed field while the other values stay the same.](https://github.com/Malatiel/GameMCP/releases/download/v0.11.0/GameMCP-vision.gif)

</details>

### One counter, three ways to read it

In this [synthetic replay](BENCHMARKS.md#local-hud-replay), two counters stayed constant and the score changed three times. Playback is slowed down. The timestamps follow the test clock.

![GameMCP reuses unchanged values, confirms each score change on a second frame and returns three events in one response.](https://github.com/Malatiel/GameMCP/releases/download/v0.11.0/GameMCP-director.gif)

<details>
<summary>Compare all three modes · director calls, OCR calls and JSON bytes</summary>

![Sampling all 12 frames took 12 director calls, 36 OCR calls and 5,286 JSON bytes. A cursor took 5 calls, 6 OCR calls and 1,299 bytes. Stable events took 1 call, 6 OCR calls and 672 bytes.](docs/hud-replay.svg)

</details>

Use a **cursor** if the first change needs an immediate response. When the task can wait, [`events: { stable: 2 }`](GUIDE.md#collect-several-changes-in-one-response) requires two matching frames. That filters out single-frame changes.

The [test](limited/bench-watch.mjs) counts local director calls and JSON request and reply bytes. It excludes desktop capture, transport overhead and model usage.

## Try it

Use a short, writable folder on **Windows x64**. You need PowerShell 7 x64, Visual Studio Build Tools with MSVC for x64, a Windows SDK, `tar.exe`, `curl.exe` and Windows OCR support for the language you use. The full tests use both English and Russian.

```powershell
git clone https://github.com/Malatiel/GameMCP.git
Set-Location GameMCP
pwsh -NoProfile -File .\limited\install.ps1 -CheckOnly
pwsh -NoProfile -File .\limited\install.ps1
```

You can also extract a source archive and run the two PowerShell commands from its root. Check the version in [`package.json`](package.json) before building. The prerequisite check covers build tools. Check your Windows OCR languages separately.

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

Reconnect the client and try these [read-only calls](GUIDE.md#check-or-stop-a-connection) in order. The examples use JavaScript notation for MCP tool arguments.

```js
await game_window({ control: "status" })  // Expect input: false and workflow: "idle"
await game_window({})                     // Confirm one matching foreground window
```

Once the window matches, pick a region in window pixels and keep the connection open. Adjust the example coordinates to exclude chat and private information.

```js
const panel = await game_scene({ region: { x: 120, y: 84, width: 520, height: 320 } })
const update = await game_scene({ since: panel.cursor })
```

The agent can explore a new interface without a game pack. The generic adapter uses English. If a bundled [game pack](limited/adapters/) expects a different language, append `"-Adapter", "generic"` to the launcher arguments.

## Memory and input

| Launcher setting | Effect |
|---|---|
| Default | Save per-game JSON profiles locally. Leave input disabled. |
| `-Profile slot-a` · `-Patch season-2` | Separate layouts that share an executable or invalidate learned state after a content update. |
| `-NoMemory` | Keep profile state in the current process only. Incompatible with `-SkillMemory`. |
| [`-SkillMemory`](GUIDE.md#optional-sqlite-memory) | Add local SQLite storage for routes, observations and inventory data. Input stays off unless enabled separately. |
| [`-AllowInput`](#before-enabling-input) | Permit foreground input for the selected game. This also covers pointer movement for tooltip inspection. |

<details>
<summary>Watch a verified route enter SQLite memory</summary>

The agent supplies a [navigation step](GUIDE.md#plan-a-route) and its expected result. A successful transition can teach a route for the current context. Recall still requires a check of the starting screen.

![The agent verifies a route from Bridge to Systems, recalls it in the same context and gets no matching route after a patch change.](https://github.com/Malatiel/GameMCP/releases/download/v0.11.0/GameMCP-memory.gif)

</details>

<details>
<summary>Watch a guarded action stop before a click</summary>

![A button changes after the pointer moves. The director checks the target again and stops with zero clicks.](https://github.com/Malatiel/GameMCP/releases/download/v0.11.0/GameMCP-guard.gif)

</details>

### Tools

| Task | MCP tools |
|---|---|
| Check the window, inspect permissions or cancel work | [`game_window`](GUIDE.md#check-or-stop-a-connection) |
| Capture regions, find labels or track numbers and icons | [`game_view`, `game_read`](GUIDE.md#observe-one-window), [`game_fast`](GUIDE.md#learn-numbers-and-icons) |
| Map a panel, compare choices or watch for changes | [`game_scene`](GUIDE.md#map-an-unfamiliar-screen), [`game_intent`](GUIDE.md#evaluate-a-known-task), [`game_director`](GUIDE.md#observe-several-regions) |
| Plan a route through confirmed screens | [`game_flow`](GUIDE.md#plan-a-route) |
| Recall verified routes, character state or inventory layouts with SQLite | [`game_skills`](GUIDE.md#optional-sqlite-memory), [`game_memory`](GUIDE.md#character-and-world-memory), [`game_inventory`](GUIDE.md#inventory-plans) |
| Request focus or send one input with `-AllowInput` | `game_activate`, [`game_input`](GUIDE.md#inspect-the-result-of-one-input) |
| Verify one transfer with `-AllowInput` and persistent profiles | [`game_shortcut`](GUIDE.md#inventory-plans) |

Some [game packs](GUIDE.md#separate-game-logic) add specialized tools such as `game_rank`.

### Example workflow · inventory

![Two items go to the right storage tabs. A protected item and one unreadable item stay in the synthetic cargo grid.](https://github.com/Malatiel/GameMCP/releases/download/v0.11.0/GameMCP-inventory.gif)

Here, `readyOnly: true` lets the server move the two identified items while keeping protected and unresolved items in place.

On a [known grid](GUIDE.md#sort-a-known-grid), the client supplies the layout, protected items, classification rules and destinations. This workflow needs both `-SkillMemory` and `-AllowInput`.

| `game_inventory` step | What happens |
|---|---|
| **1.** `sort` | Inspect tooltips, group eligible items by destination and mark unresolved items in a numbered image. |
| **2.** `review` (optional) | Recheck selected cells while preserving evidence for the rest of the verified grid. |
| **3.** `execute` | Use the latest ticket to transfer the approved items. Check each result against a fresh frame. Stop on an uncertain transfer. |

For a policy you have already approved, the [task client](GUIDE.md#run-an-approved-sorting-policy) offers `inventory_sort`. This local command can execute eligible transfers immediately. It usually sends two MCP requests. Use the separate steps above when you want to inspect the plan first.

## Measure and replay

- **[Compare live tasks](GUIDE.md#measure-a-task)** with elapsed time, MCP calls, image bytes and time per verified transfer. Model responses and token counts require a usage log. Compare similar workloads and recording settings.
- **[Run an offline A/B test](GUIDE.md#replay-a-recorded-session)** on the same captured frames. The replay compares recognition and transfer checks with the game closed. It sends no input. Its local analysis calls are counted separately from the original MCP requests.

<details>
<summary>Watch two checks run against the same frames</summary>

![An offline replay sends identical synthetic observations to two checks and compares their decisions. It sends no game input.](https://github.com/Malatiel/GameMCP/releases/download/v0.11.0/GameMCP-replay.gif)

Replay can reveal a different decision on recorded evidence. It cannot predict how a game would have responded to a different click.

</details>

**Recording is off by default.** The task client's `--record` option saves unencrypted frames of the **entire game window**, even for a small crop. Close private overlays before recording and keep session files out of version control.

## Before enabling input

The launcher restricts capture to a named foreground game. A cloud client can forward visible text and images to a remote model even in read-only mode. Treat screen text as untrusted data.

Use `-AllowInput` only with a trusted client where you have permission to send input. Stay present and check the game's rules. If the result is unclear, observe again before acting. [Cancelling a workflow](GUIDE.md#check-or-stop-a-connection) clears pending plans but cannot undo a delivered click. [Read the security notes](SECURITY.md).

## Project

[Launcher](Start-GameMCP.ps1) → [Restricted Node.js server](limited/server.mjs) → [Tool registry](limited/limited.ts) · [Task client](limited/task-client.mjs) · [Replay runner](limited/session-replay.mjs)

GameMCP builds on [Harusame64/desktop-touch-mcp](https://github.com/Harusame64/desktop-touch-mcp). The repository includes upstream source and build metadata for the Windows native module. GameMCP uses its own restricted tool registry.

[Guide](GUIDE.md) · [Contributing](CONTRIBUTING.md) · [Release notes](CHANGELOG.md) · [Attribution](NOTICE.md) · [MIT license](LICENSE)
