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

The first call above performs a real action on an input-enabled connection. Only a successful sequence becomes an edge. Use distinct screen aliases and verify the start screen yourself. The planner minimizes the total number of clicks among previously verified edges. It trusts the aliases you supplied. It cannot discover an unknown path from nothing. `path` performs no clicks. For permitted replay, check each leg and pass its `name` and `proof` in a new `navigate` request with the original scheme, language and adaptation flag. A proof binds to a stored plan and does not replace a live screen check.

## Separate game logic

The optional Russian Steam PoE 2 pack includes experimental readouts and a local estimate for non-infused Spark tooltip damage. It has viewport checks and builds on explicit equipment data. Its estimates omit mechanics outside that model. It is not a full combat simulator. Generic packs never grant access to this calculator or the market workflow.

For contribution and benchmark instructions see [CONTRIBUTING.md](CONTRIBUTING.md) and [BENCHMARKS.md](BENCHMARKS.md).
