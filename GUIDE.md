# Working with GameMCP

## Install and connect

Use the [one-command source build](README.md#try-it) from the root of a clean checkout. Use `pwsh -NoProfile -File limited/install.ps1 -CheckOnly` to inspect prerequisites. MSVC can be selected with `-VisualStudio` and the SDK with `-WindowsSdk` and `-SdkVersion`. To rebuild with a trusted package cache from an earlier build of the same version, run the following command.

```powershell
pwsh -NoProfile -File .\limited\install.ps1 -Offline -CacheFrom C:\PreviousCheckout\limited\.work
```

The local build includes a pinned Node distribution, Rust toolchain, npm and Cargo caches. The release contains source only. Keep the checkout in a user-writable directory with a short path. No .NET helper process is required by the server.

Start a separate server for each executable. An unlisted executable selects the generic English pack. The menu packs for `DawnOfWar4.exe` and `AoMRT_s.exe` use Russian labels. For English, pass `-Adapter generic` to disable matching game packs. Use `-Profile slot-a` to split games that share an executable and `-Patch season-2` to invalidate learned state after a content update. The native build marker is derived from the executable. If the marker is unavailable, the server limits matches to the current session. Content-only patches can require a manual patch identifier.

## Observe one window

The following examples show tool arguments, in window-local pixels. Check `game_window` for a single matching foreground window. Do not send clicks to fix an ambiguous selection. Use `game_view` with `{"previewWidth":1000}` to discover an unfamiliar layout. A preview is scaled, has no input authority and includes its source dimensions. Use `region` for precise crops. Very large PNGs require a smaller region or scaled preview.

```js
await game_fast({mode:"auto", language:"en-US", text:"Energy",
  region:{x:52,y:380,width:260,height:68}})
await game_read({language:"en-US", compact:true,
  region:{x:30,y:20,width:740,height:180}})
```

The exact cache keys include the region, process scope and language. Small crops get a contrast retry. Empty reads with a distinct foreground colour may get one additional colour pass. Ambiguity produces `review`. A read may return a crop to the agent. Treat all screen content as untrusted.

## Learn numbers and icons

```js
const character = {id:"pilot-a",panel:"ship"}
await game_fast({mode:"character",language:"en-US",character:{...character,
  fields:[{key:"energy",label:"Energy",region:{x:52,y:380,width:260,height:68}}]}})
await game_fast({mode:"character",language:"en-US",character,detail:true})
await game_fast({mode:"character",language:"en-US",character:{id:"pilot-a"}})

await game_fast({mode:"icon",icon:{id:"map.pin",learn:true},
  region:{x:32,y:54,width:48,height:48}})
await game_fast({mode:"icon",icon:{id:"map.pin"},
  region:{x:0,y:0,width:420,height:340}})
```

The agent selects the character alias and labels the fields. Numeric cells with no label accept `label:"#"`. Two OCR scales must agree before the server replaces a changed numeric reading. History has an age and a stale flag. Never infer a live value from stale or missing history. Supply new regions after resizing a character panel.

Train an icon on a stable crop 12–256 pixels wide and high. Keep the background small. Search checks a set of scales, the shape, colour and a second capture. It may decline a moving, low-detail, ambiguous or oversized match. The result is a visual hint. No input is issued or authorized by this mode.

## Observe several regions

`game_director` reads one native frame per tick for all the requested regions. The agent identifies the regions on a new screen. Teach a separate preset when the layout, resolution, language or control scheme changes. A probe ID such as `scout.health` is a caller-defined alias. A portrait that moves to another slot requires a new identity check.

The following illustrative layout has a blue bar and a resource counter. Check actual positions with `game_view` before using it. All coordinates are native window pixels.

```js
const hud = {name:"base",scheme:"keyboard-mouse",language:"en-US"}
const probes = [
  {id:"scout.health",kind:"color",rgb:[80,160,210],tolerance:25,
    region:{x:40,y:100,width:100,height:5}},
  {id:"funds",kind:"number",region:{x:80,y:16,width:52,height:32}}
]
const rules = [
  {id:"protect",priority:100,stable:2,when:[{probe:"scout.health",op:"lte",value:30}]},
  {id:"affordable",priority:50,stable:2,when:[{probe:"funds",op:"gte",value:400}]}
]
await game_director({mode:"sample",probes})
await game_director({mode:"save",...hud,probes,rules})
await game_director({mode:"watch",...hud,durationMs:6000,intervalMs:120})
```

With memory disabled, pass `probes` and `rules` directly to `watch`. A persistent connection also supports `start` for a read-only watch while the agent thinks, `poll` for its latest snapshot and `stop` for cancellation. A watch ends on the first alert or the deadline. The default is six seconds, with a maximum of 30 seconds. Use `watch` with the one-shot client. A concurrent capture or input request can cancel the active workflow. Wait for the final report before starting another plan.

* Each frame allows 48 probes and 1,048,576 total crop pixels, counting overlaps. At most four probes can use OCR. Keep OCR crops small and isolated. `number` accepts a single string of digits. `label` returns 1 for a unique exact line and 0 for other readable text. Missing or ambiguous readings are `null`.
* `color` returns the percentage of pixels matching all three channels within the inclusive tolerance. Calibrate this against the real bar. `signature` compares exact RGBA pixels in a stable patch. Animations can make this unreliable.
* A rule requires all its conditions. Comparisons are `eq`, `lt`, `lte`, `gt`, `gte` and `changed`. Omit `value` for `changed`. Its baseline is the first readable value in the watch, or the pre-click observation for an effect. `stable` counts consecutive matching frames. `previous` and `stale` describe recent state from the same probe configuration and window. Only current readings can satisfy conditions.

### Schedule guarded actions

The input-enabled connection accepts `mode:"run"` with an exact `viewport`, explicit `tasks` and either inline probes or a named keyboard-mouse preset with the original `proof` returned by `save`. Use `load` to review the saved probes and rules. Saved rules are alerts. An alert returns control to the client. A task supplies the actions for this request only.

The following example is the virtual 80 × 64 test window. Run `limited/director-stdio.test.mjs` to exercise it without touching the desktop. On an input-enabled game connection the same kind of request sends real clicks.

```js
const region = {x:12,y:20,width:8,height:8}
const guard = [{probe:"ready",op:"eq",value:100}]
const request = {
  mode:"run",viewport:{width:80,height:64},durationMs:3000,
  probes:[
    {id:"ready",kind:"color",region,rgb:[255,0,0],tolerance:0},
    {id:"done",kind:"color",region,rgb:[0,255,0],tolerance:0}
  ],
  tasks:[{id:"press",priority:50,when:guard,steps:[{
    input:{action:"mouse-left",x:16,y:24},guard,
    expect:[{probe:"done",op:"eq",value:100}],settle:2,timeoutMs:1200
  }]}]
}
```

Each task runs at most once. Higher priorities run first. Ties follow declaration order, with alerts before tasks. Plan up to 24 tasks, eight steps per task and 48 steps overall. The single pointer can hover and click one target at a time.

1. Use `when` for eligibility at the first step. Put ongoing requirements such as the camera view in `require`. Each step's `guard` must include an affirmative colour or exact label check covering the click in a crop at most 320 × 180 and 32,768 pixels. Include the current selection as a separate check when issuing orders.
2. The pointer hovers first. A fresh frame must pass the checks again. Input uses the regular foreground and window hit tests. Only left and right clicks are supported.
3. Use `expect` for an observable transition, such as a new selection, a production timer or movement indicator. `settle` is the required number of consecutive frames. A missing baseline, already satisfied effect or unconfirmed click stops the sequence. A stationary HUD alone cannot prove a command succeeded.
4. An urgent task can interrupt a lower-priority sequence. Once the urgent task finishes, the old plan is returned for review. A pending click with no confirmed effect ends the plan immediately on interruption. Reobserve the selection and queue before issuing any new command.

The scheduler makes no model calls. The client decides how to respond to alerts or incomplete plans. `metrics.attempts` counts click attempts and `metrics.verified` counts observed effects. Neither measures model usage.

## Add a pack without changing code

Copy [the flight deck example](limited/adapters/flight-deck.json) under a new name in `limited/adapters/`. Match the filename stem and `id`. Specify one or more exact executable filenames, `en-US` or `ru-RU`, and unique single-word menu labels. Run `pwsh -NoProfile -File limited/build-fields.ps1 -Fast -SkipRust` from the repository root after building, then restart the connection. For a temporary local pack you can put its JSON directly in `limited/out-fast/adapters/`. Remove obsolete runtime copies explicitly when renaming packs.

The pack schema is data-only. It cannot provide scripts, callbacks, input bindings or executable paths. Duplicate pack matches require explicit selection. `game_fast({mode:"hud"})` reads the selected pack. Labels may indicate several available entries on the same screen. A missing label does not prove a panel is closed.

For movable panels use `auto` with `landmarks:[{label:"Power"},{label:"Shield"}]`. Send the observed centres as `ref:{x,y}` on later calls together with `areas` in the original coordinate system. Use at least two unique labels on the same panel. A conflicting fit is rejected.

## Plan a route

The default connection can inspect saved plans and graph paths. Teaching and executing transitions require a separate launch with `-AllowInput`. Use only a permitted test environment. Keep the mouse and keyboard free. Stop when a destination is missing, ambiguous or unexpectedly already visible.

```js
const base = {scheme:"keyboard-mouse",adaptive:true}
await game_flow({mode:"navigate",language:"en-US",
  route:{...base,name:"ship.systems",from:"bridge",to:"systems"},
  steps:[{action:"open.systems",anchor:"Bridge",label:"Systems",expect:"Thrusters"}]})
await game_flow({mode:"path",language:"en-US",
  route:{...base,from:"bridge",to:"systems"}})
```

The first call above performs a real action on an input-enabled connection. Only a successful sequence becomes an edge. Use distinct screen aliases and verify the start screen yourself. The default JSON planner minimizes the total number of clicks among previously verified edges. It trusts the aliases you supplied. It cannot discover an unknown path from nothing. `path` performs no clicks. For permitted replay, check each leg and pass its `name` and `proof` in a new `navigate` request with the original scheme, language and adaptation flag. A proof binds to a stored plan and does not replace a live screen check.

## Optional SQLite memory

After an existing build, refresh the local server with `pwsh -NoProfile -File limited/build-fields.ps1 -Fast -SkipRust`. Add `-SkillMemory` to the launcher's argument list and reconnect. Keep `-NoMemory` off. Both flags together produce a configuration error. This example starts a read-only stdio server.

```powershell
pwsh -NoProfile -File .\Start-GameMCP.ps1 -GameExe FlightDeck.exe -SkillMemory
```

In an MCP client, `status` and `suggest` work even if the game is closed. `recall` requires the foreground game and returns up to eight recent bindings for the matching game profile, build, language, layout and control scheme. Use the same `adaptive` setting that was used for learning. These calls perform no input.

```js
await game_skills({mode:"status"})
await game_skills({mode:"suggest",genre:"arpg",limit:2})
await game_skills({mode:"recall",skill:"read_resources",scheme:"keyboard-mouse",
  language:"en-US",adaptive:true})
```

The built-in skills are `read_resources`, `inspect_equipment`, `search_market`, `inspect_skill_tree`, `detect_production_idle` and `inspect_unit`. Suggested checks are advisory. The catalogue accepts `arpg`, `rts` or `generic`. It ranks the templates using aggregate route outcomes across local profiles. The `games` count refers to distinct profile keys. A new game starts with no usable bindings.

To teach a binding in an authorized test environment, add a relevant `skill` to the `route` object of a verified `navigate` request with both `from` and `to`. For example, a transition to a resource panel can carry `skill:"read_resources"`. Only an input-enabled connection can teach navigation. A successful transition establishes that the destination appeared. The agent still has to read and verify the requested values. Saved steps contain aliases, search regions and label digests. The server never executes code supplied by a template.

The SQLite planner retains up to 256 navigation routes per profile. Its graph search combines click count with a penalty for failures and elapsed time. The score is a heuristic. A single initial duration has no effect on ranking. Three consecutive failed replays quarantine the route. Recheck the screen and teach fresh steps to restore it. A stopped first attempt creates no binding. If a completed transition reports `route.state:"unavailable"`, check the screen before continuing. The action may have succeeded even if the write failed.

The opt-in graph starts empty. No JSON routes are imported or overwritten. Existing HUD profiles, hotkeys, watch presets and market batch plans keep using JSON. To switch back to the original graph, reconnect without `-SkillMemory`. The one-shot client accepts `--skills --tool game_skills`.

### Character and world memory

With `-SkillMemory`, use `game_memory` to continue a task after reconnecting. Start with `await game_memory({mode:"recall", id:"shared"})` for game knowledge and hints such as a neutral alias used in a previous task. Use `shared` by convention for facts common to the game. Choose another neutral `id` such as `pilot-a` for each character or scenario. Keep it stable across sessions and check the active character before updating it. The server scopes each alias to the executable and profile. It does not identify characters automatically.

1. Start with `recall`. Check the `refresh` list, including when a delta has no changed values. A foreground match sets `live` even if individual records are stale. Reading memory alone never captures a frame or renews a value.
2. Observe the relevant screen. With a learned panel visible, call `game_fast` in character mode. It updates `panel/<name>` in SQLite from the same observation. A partial read marks the last complete panel for review. The source distinguishes recognized numbers (`panel`), supplied values (`agent`) and a mixture of both (`mixed`). Use the same language and control scheme throughout. Set `character.scheme` for `game_fast` and top-level `scheme` for `game_memory`. The default is `keyboard-mouse`.
3. Use `record` for observations that require interpretation. Replace each changed entry in full. Include the latest `revision` after any panel update. On `conflict`, recall again and check which observations still apply. Read-only game connections permit local memory writes.

```js
const id = "pilot-a"
const before = await game_memory({mode:"recall", id})
// Only when this previously learned panel is visible
await game_fast({mode:"character", character:{id, panel:"vitals"}})
const current = await game_memory({mode:"recall", id, since:before.cursor})
// Example values from an equipment inspection in the foreground game
const saved = await game_memory({mode:"record", id, revision:current.revision, entries:[
  {kind:"equipment", key:"main", values:{power:45, level:4},
    region:{x:120, y:80, width:48, height:48}},
  {kind:"estimate", key:"upgrade", values:{gain_pct:12}, dependsOn:["equipment/main"]}
]})
if (saved.state === "saved" || saved.state === "unchanged") {
  // Only with the same equipment panel visible
  await game_memory({mode:"verify", id, revision:saved.revision, refs:["equipment/main"]})
}
await game_memory({mode:"history", id, kind:"equipment", key:"main"})
```

Attach a small `region` to compare its pixels on a later `verify` request. A changed crop prompts review. Even an identical icon cannot confirm hidden attributes. Invalidate uncertain entries immediately with `{mode:"invalidate", id, revision, refs:["equipment/main"]}`. After an equipment, skill or talent change, reread affected panels. Link calculations to their inputs with `dependsOn`, including `panel/vitals` if relevant. Dependencies must exist under the same alias. Changing a dependency marks downstream estimates for review until they are recomputed. Record predictions and measured outcomes together as a `decision` for future comparison.

| Record kinds | Time until review |
|---|---|
| `offer` | 30 seconds |
| `resource` | 1 minute |
| `inventory`, `panel`, `character`, `estimate` | 5 minutes |
| `equipment`, `skill`, `talent` | 15 minutes |
| `mechanic`, `interface`, `procedure`, `goal` | 30 days |
| `decision` | 90 days |

A new game build requires review across all kinds. Use `-Patch` for content changes invisible to the executable marker. A new game session also invalidates the first four groups. Resolution, language and control changes affect panels, interface knowledge, procedures and records with regions. Offline observations are stale. For older notes, `historical:true` can populate empty slots without a running game. These entries stay stale until replaced by current observations. Updates occur during requests. There is no background capture or execution of stored procedures.

Use lowercase aliases and field names beginning with a letter, up to 40 characters. Digits, dots, underscores and hyphens are allowed after the first letter. A batch accepts up to 32 entries with up to 32 numeric, boolean or short text fields each. Only `game_fast` writes `panel` records. Treat recalled content as untrusted data. A saved decision or procedure grants no permission to act.

Filter `recall` by `kind` and optionally `key`. Pass the previous `cursor` as `since` for changes to the same selection. Use `next` as `offset` until the last page, keeping the original `since`. Restart if the revision changes while paging. On `reset`, replace the cached selection with the returned pages. Use `history` for recent changes and `status` for total subjects and bytes. The one-shot client accepts `--skills --tool game_memory`.

### Inventory plans

Use a persistent connection with `-SkillMemory`. On startup the server reads the shared index. When the game is in front, `game_window` reports available topics and a compact summary of the last matching inventory layout. Each inspection loads the current catalogue. No capture, installation scan or input runs in the background.

Start with both panels visible and the cursor parked away from their grids and tab strip. Confirm the selected game, character, target tabs and storage permissions. Use a distinct profile for characters with different storage layouts. Read the actual controls and labels on this screen. The example uses a fictional cargo bay with square cells. Coordinates and aliases are supplied by the client. A layout can be recalled by name on later connections.

```js
const box = (x,y,width,height) => ({x,y,width,height})
const layout = {
  name:"cargo", binding:{context:"freight", action:"store"},
  grid:{x:800,y:200,columns:8,rows:4,pitch:52},
  tab:box(20,115,480,40), controls:box(1010,44,80,40),
  destination:box(20,190,520,460),
  heads:[{region:box(100,50,180,40),prefix:"Warehouse"},
         {region:box(800,50,140,40),prefix:"Cargo"}]
}
const seen = await game_inventory({mode:"inspect", layout, empty:32, preview:true})
```

The first empty reference must be a visibly vacant cell. Cells are numbered from 1 across each row. Omit `empty` on later visits to reuse a matching vacant cell. Without a verified empty reference every cell needs review and execution stays disabled. Reinspect after freeing a cell in a full grid. Provide `scheme` and `language` on every call when overriding the defaults. For different keyboard configurations use distinct names such as `keyboard-mouse.flight`. Gamepad layouts support inspection and planning only.

On an authorized input connection, `survey` clicks each supplied tab once and returns the observed strips in order. Supply only visible tabs on the strip. Exclude buttons that add, publish, sell or remove anything. Verify the highlighted target for every returned strip. If `inspect` already recognized the tabs, use its ticket directly. A changed strip requires a new survey.

```js
const tabs = await game_inventory({mode:"survey", ticket:seen.ticket,
  tabs:[{id:"supplies",x:60,y:133},{id:"metals",x:180,y:133}]})
const plan = await game_inventory({mode:"plan", ticket:tabs.ticket,
  labels:[{category:"food",cells:[1,3]}, {category:"ore",cells:[2]},
          {category:"reserve",cells:[4]}],
  routes:[{category:"food",tab:"supplies"},{category:"ore",tab:"metals"}],
  keep:["reserve"]})
```

Inspect the planned groups and held cells. Use `skip` for one-time exceptions. For an item covering multiple cells give the top-left cell as the source and pass `footprints:[{cell:5,width:2,height:2}]`. Check that the entire rectangle belongs to that item. An exact match can recall a category, while a centre-only match appears in `suggestions` for review. Visually identical items may have different hidden properties. Check tooltips whenever these affect eligibility. The agent assigns unfamiliar categories. The server stores reviewed labels and offers `routeHints` for the next plan. Explicit routes and exclusions are still required for the current task.

Only a `planned` response provides a single-use execution ticket. The inventory observation lasts three minutes and the plan lasts at most one minute within that interval. Execute only after confirming the plan and the displayed shortcut. Supply `gesture` on initial transfers. The native backend supports the left or right mouse button alone or with Ctrl or Shift. Use a plain click only when the game explicitly identifies it as a transfer. The server learns a binding after two verified transfers. It scopes it to the game, profile, build, layout, controls, scheme and action. After confirmation omit the gesture. Unsupported bindings require review.

```js
// Only when the visible hint confirms this combination and the groups are correct
const result = await game_inventory({mode:"run", ticket:plan.ticket, gesture:"shift-right"})
```

One run supports up to 64 sources and 16 tabs. It checks the current inventory, headings, tab strip, controls and observed outcome locally. A mismatch or interruption stops further input. Read `done` and check the visible state before replanning. An uncertain transfer might have succeeded. Never retry it blindly. Earlier transfers remain in place.

### Measure a task

Compare runs with the same task boundary and game alias. The report includes total changes and `perItem` rates for elapsed time, MCP time, calls and tokens. Rates need a positive count of verified transfers. Empty runs have no rates and a zero baseline has no percentage change. Input counts refer to requests that can send input, including a survey or a run that stops before its first click.

From `limited`, run the task client for one complete task. It uses the same restricted stdio server with SQLite enabled. The executable and input flag are selected at launch. This example keeps input disabled. Send one JSON object per line. The final message closes the server and returns the comparison.

```powershell
$node = '.\.work\node-v24.24.0-win-x64\node.exe'
$env:GAME_EXE = 'FlightDeck.exe'
$env:GAME_INPUT = '0'
@(
  '{"name":"game_window","args":{}}'
  '{"name":"game_memory","args":{"mode":"status"}}'
  '{"finish":true,"completed":true}'
) | & $node task-client.mjs --game flight-deck --task inspect
& $node task-meter.mjs show --game flight-deck --task inspect
```

Use `--usage` only with permission to read the current Codex thread. The client counts distinct responses already recorded between the start and end of the task. This excludes separate agent threads and a response still being generated. `nonCached` adds uncached input and output tokens. It does not represent a bill. Missing usage stays null. Client RPC counts measure traffic across stdio. The inventory tool reports its nested operations in `localCalls`. Neither count measures LLM responses.

Use distinct game and task aliases for different workloads. An explicit `finish` can include corrected `items`, `operations` and `observations` if part of the task occurred outside the measured client. EOF without a finish marks the run incomplete. The last completed non-overlapping run is the baseline. For a known historical interval use `task-meter.mjs finish --game NAME --task NAME --start ISO --end ISO --items COUNT --usage`. Include first-time learning and any setup differences when interpreting comparisons.

### Compare and maintain local memory

From the repository root, the first command below runs a synthetic comparison in temporary directories. The second previews removal of one game profile, including its route count and number of saved characters or scenarios (`subjects`). Close the server before cleanup. To remove the matching JSON profile and SQLite rows, rerun the preview command with `--apply`. Include the original `--profile` value when using a named slot. Removal is permanent. The three stores are updated separately, so check the preview again after an interrupted cleanup.

```powershell
$node = '.\limited\.work\node-v24.24.0-win-x64\node.exe'
& $node limited/compare-skills.mjs
& $node limited/forget-game.mjs --exe FlightDeck.exe
```

The comparison reports four paired medians after a warmup. It covers opening the store, writing synthetic transitions, reopening and looking up a named route, and planning a three-edge path. The default JSON cache retains at most 24 routes. The 40-route case therefore compares different graph sizes. It excludes game capture, OCR, MCP transport and model costs.

## Separate game logic

The optional Russian Steam PoE 2 pack includes experimental readouts and a local estimate for non-infused Spark tooltip damage. It has viewport checks and builds on explicit equipment data. Its estimates omit mechanics outside that model. It is not a full combat simulator. Generic packs never grant access to this calculator or the market workflow.

For contribution and benchmark instructions see [CONTRIBUTING.md](CONTRIBUTING.md) and [BENCHMARKS.md](BENCHMARKS.md).
