# Working with GameMCP

## Install and connect

Use the [one-command source build](README.md#try-it) from the root of a clean checkout. Use `pwsh -NoProfile -File limited/install.ps1 -CheckOnly` to inspect prerequisites. MSVC can be selected with `-VisualStudio` and the SDK with `-WindowsSdk` and `-SdkVersion`. To rebuild with a trusted package cache from an earlier build of the same version, run the following command.

```powershell
pwsh -NoProfile -File .\limited\install.ps1 -Offline -CacheFrom C:\PreviousCheckout\limited\.work
```

The local build includes a pinned Node distribution, Rust toolchain, npm and Cargo caches. The release contains source only. Keep the checkout in a user-writable directory with a short path. No .NET helper process is required by the server.

Start a separate server for each executable. An unlisted executable selects the generic English pack. The menu packs for `DawnOfWar4.exe` and `AoMRT_s.exe` use Russian labels. For English, pass `-Adapter generic` to disable matching game packs. Use `-Profile slot-a` to split games that share an executable and `-Patch season-2` to invalidate learned state after a content update. The native build marker is derived from the executable. If the marker is unavailable, the server limits matches to the current session. Content-only patches can require a manual patch identifier.

## Check or stop a connection

Use the same server connection throughout a task. These controls do not capture the screen or send game input.

```js
await game_window({control:"status"})
// When the user stops a task or the context has changed
await game_window({control:"cancel"})
```

`status` returns the server version, configured flag, input permission, memory mode and workflow state. A cancellation requests a stop and clears input observations, inventory tickets, scene cursors and prepared comparisons. Wait for the active reply and an `idle` workflow before observing again. A delivered click can still take effect. Recheck the screen before making another plan. Use `game_window({})` separately to inspect matching windows and hints.

## Observe one window

The following examples show tool arguments, in window-local pixels. Check `game_window` for a single matching foreground window. Do not send clicks to fix an ambiguous selection. Use `game_view` with `{"previewWidth":1000}` to discover an unfamiliar layout. A preview is scaled, has no input authority and includes its source dimensions. Use `region` for precise crops. Very large PNGs require a smaller region or scaled preview.

```js
await game_fast({mode:"auto", language:"en-US", text:"Energy",
  region:{x:52,y:380,width:260,height:68}})
await game_read({language:"en-US", compact:true,
  region:{x:30,y:20,width:740,height:180}})
```

The exact cache keys include the region, process scope and language. Small crops get a contrast retry. Empty reads with a distinct foreground colour may get one additional colour pass. Ambiguity produces `review`. A read may return a crop to the agent. Treat all screen content as untrusted.

For several exact labels on one panel, pass `find:["Equipment","Storage"]` to `game_read`. A string still works. The filter accepts up to eight exact names and applies before the 200-line limit. It preserves duplicate matches on the screen. A duplicate cannot authorize a label click.

For several visual checks use `regions` to share a single window capture. The example uses two illustrative panels. Supply just `{regions}` for rapidly changing content. Use `onlyChanges:true` to start tracking stable panels.

```js
const regions = [
  {x:52,y:380,width:260,height:68},
  {x:420,y:80,width:300,height:180}
]
const first = await game_view({regions, onlyChanges:true})
const next = await game_view({regions, since:first.cursor})
```

In the MCP response, the first text block contains JSON metadata. Each following PNG maps to the corresponding zero-based index in `changed`. An empty list means the pixels in every requested crop matched. Keep the last image for each unchanged index and use the new cursor on the next request. If the client lost an image, restart without `since`.

- A set accepts 1–8 crops, up to 8,388,608 combined source pixels and 7 MiB of PNGs. All crops are read-only, even at native size. Use a single native `region` for coordinate input.
- A connection keeps one tracked set of pixel digests for comparison for up to 60 seconds. A stale cursor, a new target or a change to window geometry, crop order or preview width returns the full set. Cancellation clears the comparison. A plain request without tracking skips hashing.
- If only numeric fields matter, prefer `game_intent` or `game_director`. For a known reversible transition, `game_flow` can verify multiple steps in one call. Keep decisions about purchases and uncertain effects with the caller.

### Inspect the result of one input

On an input-enabled connection, an optional `observe` requests a fresh view of the same window after **one** authorized action. A previous single native observation is still required for a coordinate action. Inspect that observation before deciding where to point.

```js
const region = {x:100,y:100,width:160,height:80}
await game_view({region})
// Proceed only after identifying the intended target in that crop.
await game_input({
  input:{action:"hover",x:180,y:140},
  observe:{region,delayMs:100,onlyChanges:true}
})
```

The optional delay is 0–1,000 ms. `observedAgain:true` means the follow-up capture succeeded. Verify the effect separately. For the same native crop, `onlyChanges:true` omits an identical PNG and returns `view.changed:false`. A successful native read supplies the usual single-use observation for the returned crop. A scaled preview has no input authority. If `observationFailed:true` appears, the action already ran. Stop and observe again. Never resend an action merely because a read or a transport failed.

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

## Map an unfamiliar screen

**Mode D is the default.** Call `game_scene({region})` to collect two compact samples separated by a 100 ms wait. The first report is a snapshot and the next contains changes. Continue with `game_scene({since:result.cursor})` on the same connection. Supply `steps` to customize the read-only queue. Set `review:1` for a small uncertain crop. The default sends no images and never clicks. Select `mode:"map"` explicitly to obtain full IDs and positions.

`game_scene` runs on a configured fast server. It uses the same window and input permissions as the other tools. Reconnect after rebuilding the server. Keep one MCP session open for cursors. Pick a crop that excludes chat and account data. All coordinates refer to the original game window in pixels.

| Mode | Output | Typical use |
|---|---|---|
| `image` | Native PNG | Inspect unfamiliar art, symbols or typography |
| `ascii` | Brightness characters with up to 240 columns and 100 lines | Compare coarse shapes. Small text and colour information can disappear |
| `map` | Named objects, values, boxes, relationships and hints | Read a panel using Windows OCR and local geometry |
| `delta`, `queue` | Changed objects, removed references and step reports | Track a panel or wait for a known transition in one request |

The following illustrative crop contains two counters. Adapt the coordinates to the current window. The same calls work without a game pack.

```js
const panel = {region:{x:120,y:84,width:520,height:320},language:"en-US"}
const first = await game_scene({...panel,mode:"map",review:1})
const next = await game_scene({mode:"delta",language:"en-US",since:first.cursor})
const series = await game_scene({...panel,mode:"queue",compact:true,review:0,
  steps:[{op:"sample"},{op:"sample",delayMs:250},{op:"sample",delayMs:250}]})
```

In a full map each object includes an ID, kind, label, optional reading, rectangle, `actions` and `near`. Neighbour IDs describe left, right, above, below and containing objects. Geometry suggests relationships. A text label can be mistaken for a button. Confirm the screen and inspect ambiguous matches before acting. An empty map may indicate failed OCR. Narrow the crop or use an image.

Use `compact:true` for text-only analysis. Each row contains a display reference, label, value and optional ambiguity flag. Compact deltas ignore position-only changes. Use full maps for input, learning and spatial decisions. A `snapshot` replaces your state. For a `delta`, remove entries in `removed` and update entries in `objects` by reference. An `unchanged` report retains the previous state. Check `truncated` before assuming all fields are present. The default limit is 96 objects, with a maximum of 256.

The `review` budget defaults to one image per request. Set it to 0 for pure text or up to 3 to include uncertain controls, suspicious readings or unexplained high-contrast regions. Each review entry points to a 1-based PNG index and includes the original window coordinates. Each crop is at most 384 × 192. Consecutive identical crops can be suppressed. The detector can miss low-contrast art or select background detail.

Keep the same process, window position and size, game build, language, scheme, server version, region and map settings for a cursor chain. Up to eight cursors remain valid for 60 seconds each. Send the latest cursor as `since`. On `expired`, review the layout and start a fresh map. Repeated samples can skip OCR when the entire crop is identical. Use [named probes](#observe-several-regions) for a few counters on an animated panel.

### Learn and recheck screen aliases

Start a click sequence or first tooltip survey with an explicit `mode:"map"` and `compact:false`. For `run`, both the main cursor and any `step.from` cursor must identify full maps. Queue and delta cursors cannot grant click permission. Compact rows with named bindings use the full ID found in `memory.bindings`.

With [SQLite memory](#optional-sqlite-memory), choose up to 48 unambiguous objects from a full map and assign simple aliases. This example records one alias after checking the current screen.

```js
const shared = {...panel,scheme:"keyboard-mouse"}
const view = await game_scene({...shared,mode:"map"})
const target = view.objects.find(o=>o.label==="Fuel" && !o.ambiguous)
if (target && !view.truncated) {
  await game_scene({...shared,mode:"learn",since:view.cursor,name:"dashboard",
    bindings:[{id:target.id,alias:"fuel"}]})
  const checked = await game_scene({...shared,mode:"map",name:"dashboard"})
}
```

Learning rechecks the supplied IDs, geometry and labels against a fresh frame. It consumes the cursor. The SQLite catalogue holds up to 16 named views per game for 30 days. New lessons replace the corresponding named view. Stored data consists of aliases, types, label fingerprints, geometry and relations among the selected items. Values, raw OCR lines, images and commands stay out of this catalogue. A later named map returns `memory.state` of `matched`, `unknown` or `stale`. Only a complete current match returns bindings. Relearn after a layout change.

### Queue scene operations

Use `mode:"queue"` for up to eight read-only steps. `sample` returns the next map or delta. `inspect` needs a full object ID. `wait` checks a unique visible label with optional `value` and `id`. Observations support `delayMs` up to 3000 for sample and inspect. Wait and click effects accept `timeoutMs` between 200 and 5000. The whole request has a 32-second cancellation limit. An illustrative read-only request follows.

```js
await game_scene({...panel,mode:"queue",steps:[
  {op:"wait",expect:{label:"Ready"},timeoutMs:3000},
  {op:"sample",delayMs:200}
]})
```

Only `mode:"run"` accepts click steps. It requires an input-enabled keyboard and mouse connection and a fresh full-map cursor in `since`. Start with an explicit `{op:"click",id,label,expect:{label:"Ready"}}`. Supply a separate full-map cursor in a step's `from` for an object on another previously inspected screen in the same scope. The server consumes these cursors. The object must currently be a unique button or tab at the verified position. Each click requires a fresh hover recheck and a new positive effect seen twice. A changed context, lost focus, ambiguous result or timeout stops the queue. Inspect the result after any unconfirmed input. Do not retry blindly or include irreversible actions in a queue.

Use `clickNext` when a known control appears only after another click. Supply its exact label in both steps. Two consecutive effect frames must agree on its full identity, value and bounds before the server considers it for input. The server rechecks the target before and after hovering. Choose each expected effect in advance and include the whole sequence in the same region.

```js
const menu = await game_scene({...panel,mode:"map",review:0})
const button = menu.objects.find(o=>o.label==="Settings" && o.actions.includes("click"))
if (button && !menu.truncated) {
  await game_scene({...panel,mode:"run",since:menu.cursor,steps:[
    {op:"click",id:button.id,label:"Settings",expect:{label:"Audio"}},
    {op:"clickNext",label:"Audio",expect:{label:"Volume"}}
  ]})
}
```

### Read several tooltips together

Use `survey` on an input-enabled connection for a stable row of icons with a separate tooltip area. Move the pointer away from the row before mapping. Use the same language and scheme for both requests. The following example assumes the caller has identified the row and points on the current screen.

```js
const strip = await game_scene({mode:"map",review:0,region:{x:80,y:410,width:310,height:46}})
const tips = await game_scene({mode:"survey",since:strip.cursor,
  points:[{x:108,y:433},{x:185,y:433},{x:262,y:433}],
  watch:{x:80,y:110,width:460,height:280},timeoutMs:2000})
```

The server consumes the map cursor and hovers over 1–8 distinct window coordinates without clicking. The source must match the initial map. A small highlight around the current point is allowed. Keep animated backgrounds outside the source and the non-overlapping `watch` crop. The per-point timeout is 400–3000 ms. Each report contains the 1-based point index and stable new lines as strings or `[label,value]` pairs. Unchanged background text is omitted. Two consecutive observations must agree. Identical consecutive tooltips, ambiguous text, changed source pixels outside the highlight, loss of focus or timeouts can stop the series. Use only confirmed reports. Inspect the stopped step separately and obtain a fresh map before another survey. OCR can misread numbers even when two observations agree.

Run `node bench-survey.mjs` from `limited` with the project Node executable after a fast build. This local benchmark compares eight individual observations and a survey through the compiled stdio server on a virtual window. It checks every returned value and reports elapsed time, tool calls and response content bytes. Synthetic OCR and a simulated pointer keep the desktop untouched. No model or token accounting is involved.

### Inspect floating tooltips

Use the input-enabled `survey` with `tracking:"adaptive"` when a card can cover another icon or an animated scene. The caller first identifies a stationary source panel, 1–12 distinct target points and a neutral `rest` point inside the panel. Keep that point and its 8 px neighborhood clear of cards and shortcut hints. Place the pointer there before mapping. Use only in a permitted context where hovering and returning are safe. The following coordinates illustrate a hypothetical interface.

```js
const source = {x:210, y:30, width:250, height:190}
const plan = {
  mode:"survey", tracking:"adaptive", language:"en-US", review:1,
  points:[{x:285,y:111}, {x:345,y:111}], rest:{x:439,y:193},
  watch:{x:10,y:15,width:460,height:210},
  fields:["Range", "Speed"]
}
const map = await game_scene({mode:"map", region:source, language:plan.language, review:0})
const first = await game_scene({...plan, since:map.cursor})
if (first.state === "complete") {
  const delta = await game_scene({...plan, since:first.cursor})
  // Merge by 1-based point index. Carry a value forward only for unchanged:true.
}
```

- `watch` is the maximum search area in window coordinates. It can overlap the map. Use at least 32 × 20 pixels and at most 8,388,608 pixels. Include just the expected card area. Keep private information outside it.
- Omit `fields` for full text. Otherwise provide one literal, case-insensitive substring per point. Use a unique part of the label. The server returns the whole matching line. A missing or ambiguous match returns a reason and available evidence. No regular expressions or commands are evaluated.
- `reports` preserves point order. A successful reading contains `lines` or `unchanged:true`. A full reading can flag 1-based `uncertain` line numbers. `review` bounds attached images across the request, from 0 to 3. Check measurements against pixels before consequential decisions.
- `partial` means at least one reading failed. Keep the others. `stopped` ends input, for example when the neutral point is covered, the source fails to return or focus changes. Recheck the screen before resuming. `expired` requires a new map. A detected card and a successful OCR result do not establish that the pointer landed on the intended item.
- Every target gets fresh observations and a return hover. The default card and restoration time budgets are each 1 s per point. `timeoutMs` adjusts each to 400–3000 ms. The entire request remains subject to a 32 s deadline. The tool cannot click in this mode.
- Repeat the same plan with the returned cursor. After changing equipment, capture a **new map** and use `since:newMap.cursor, compare:lastSurvey.cursor` so old readings can help compare the new layout. Keep point order, geometry, fields, scheme and language fixed. Cursors expire after 60 seconds or eviction. A survey cursor cannot authorize a click or a lesson.
- `metrics.hovers` includes `returns`. `verified` counts usable observations, `unread` counts unresolved points, `corrected` counts optically supported suffix corrections. `reused` counts skipped OCR calls and `reconfirmed` counts repeated readings with identical text after fresh OCR. A field delta applies only to the requested line. Use full text to inspect other properties.

See the [design review and comparisons](RESEARCH.md) and [replay procedure](BENCHMARKS.md#floating-tooltip-inspection).

## Evaluate a known task

Use `game_intent` once the caller knows which fields matter. The server validates a bounded plan, reads a fresh map, computes numeric results and optionally compares alternatives. It accepts data only. Screen text cannot supply expressions, commands or input targets.

```js
const panel = {
  region:{x:10,y:15,width:460,height:210}, language:"en-US",
  fields:[{id:"supply",label:"Supply"},{id:"required",label:"Required"}],
  derive:[{id:"remaining",op:"difference",args:["supply","required"]}]
}
await game_intent({mode:"read", ...panel, format:"table"})
const future = await game_intent({mode:"prepare", ...panel})
// Do independent work in the client while the server reads the visible panel.
await game_intent({mode:"take",ticket:future.ticket})
```

The default compact reply includes values and metrics. Use `format:"detail"` for supporting readings and learned relationships. `format:"table"` includes a Markdown table. The one-shot `flow-client.mjs --tool game_intent` can display a complete plain table directly from a JSON plan on stdin. The client must set GAME_EXE in its environment. A direct client can display the result without a model. A chat host can still request another model response after the tool returns.

- `read` looks for unique labels. Each field uses a lowercase ID and a label. The optional kind is `number`, `percent` (50% yields 50), or `present`. Missing or ambiguous fields return null and request review. The scalar parser accepts one number and refuses ambiguous thousands separators. Verify critical values visually.
- `derive` accepts up to 24 operations over earlier IDs and finite constants. Available operations are sum, difference, product, ratio, min and max. A zero denominator returns null.
- `prepare` starts a single read-only map, including the requested calculations and alternative rankings, with a five-second deadline. `take` consumes the single-use ticket on the same connection within ten seconds. It checks the game context and fresh crop pixels before returning results. On expiry, request a fresh read. Only one preparation is kept. Preparation never moves the pointer or writes a profile.
- `survey` needs input permission, a keyboard-mouse scheme, the current viewport, an explicit source region, 1–12 points, watch area and exposed rest point as described in [floating tooltips](#inspect-floating-tooltips). Specify one field per point in order. The server obtains its own full map. Each metric comes from a fresh hover. Ambiguity produces review. The native Windows capture session runs only within the request. Its event and fallback counters are in `metrics.capture`. In `game_scene`, use `capture:"single"` with adaptive survey to compare the previous capture path.
- `run` requires input permission, the current viewport, a full-map cursor in `since` and an explicit guarded [scene queue](#queue-scene-operations). It executes the supplied steps only, then reads fields in the supplied destination region. Use reversible transitions. If a step stops or the answer is incomplete, inspect current state before any new action. An earlier input may already have succeeded.

### Find the readings that affect a choice

```js
const decision = {
  options:[
    {id:"a",values:{power:8,cost:4}},
    {id:"b",values:{cost:5},range:{field:"power",min:6,max:12}}
  ],
  constraints:[{field:"cost",max:5}], weights:{power:1}
}
await game_intent({mode:"decide",decision})
```

Here 8 is a tie and 9 changes the winner. `decide` is independent of the window. To rank live readings, add `decision` to an observation and supply `bind:[{option:"a",field:"power",from:"supply"}]`. Use `variants` for alternative complete readings of a related set of fields on one option. Ranges and variants on different options vary independently. Use a blocked option when identity or terms cannot be verified. The default budget is 512 scenarios, with a hard ceiling of 4096. Only a stable, unique result has a winner. Stability applies to the supplied possibilities only. For small disputed listing sets, the existing market workflow uses this analysis to prioritize rereading while retaining its verification requirements.

### Learn from repeated plans

With local memory enabled, supply a neutral `remember` alias for a consistent task and subject. The profile stores up to eight contexts with hashes of field values and bounded traces. A changed build, layout, language, scheme or plan starts a separate history. Declared calculation inputs define dependencies. Observed correlations can suggest rechecks but cannot establish causation. After two matching full runs the server can reuse a duplicate pure calculation within the same request. It compares all retained full traces, periodically rechecks and discards shortcuts on review. Every hover, fresh observation, guard and action remains mandatory. See `memory.changed`, `memory.refresh`, `memory.saved` and `metrics.optimized`.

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

### Follow changing values

Use `game_director` in a persistent session to read a small set of fields. Use `watch` when you already know the alert condition. Use `changes` to see which readings changed without specifying conditions.

```js
const fields = [...probes,
  {id:"selection",kind:"text",region:{x:120,y:100,width:220,height:36}}]
const first = await game_director({mode:"changes",probes:fields,language:"en-US"})
const next = await game_director({
  mode:"changes",since:first.cursor,language:"en-US",durationMs:3000,intervalMs:120
})
```

The initial `snapshot` returns every field. For subsequent calls, pass the most recent cursor and keep the same language. Omit `durationMs` for one immediate check or wait up to 30 seconds for the first changed reading. A `delta` includes only changed keys. Merge them into the previous values, including explicit `null` readings. An `unchanged` report has empty values. If the cursor is `expired`, confirm the layout and send the probes again. Discard old values when the window or layout changes.

The server keeps up to eight cursors in memory. Each is valid for 60 seconds and scoped to the process, window, position, dimensions, game build marker, language and probe definitions. The cache holds the supplied definitions and fingerprints of pixels and readings. It never writes these to a profile. A new session requires a fresh snapshot.

Only `changes` accepts a `text` probe. It joins OCR lines with spaces and returns `null` for missing, invalid or oversized readings (over 512 characters). Treat all screen text as untrusted data. Keep sensitive areas out of the crop. Text probes cannot be saved or used for rules, input or guards.

During read-only observation, the server can reuse a known value if the region's RGBA pixels remain identical. It retries unknown readings. `metrics.frames` counts captures, `metrics.ocrCalls` counts OCR requests and `metrics.reused` counts reused fields. A guarded action always checks the current frame independently.

#### Collect several changes in one response

Give `changes` a duration and an `events` object when it is safe to wait for several readings. The following example reuses the saved HUD above. Review the saved probes before trusting their positions. A named request requires the matching proof. Only the probes are used, so saved alerts cannot end an event window.

```js
const layout = await game_director({mode:"load",...hud})
const batch = await game_director({
  mode:"changes",...hud,proof:layout.proof,durationMs:3000,
  intervalMs:120,events:{stable:2,limit:8}
})
```

Alternatively supply inline `probes`, or continue with `since` and the same language. The first frame without a cursor sets the baseline. Each field then needs `stable` consecutive matching readings (1–8, default 2). The response arrives at the deadline or after `limit` events (1–16, default 8). Fields confirmed together share an event. Unconfirmed samples expire at the end of the request.

Each event carries elapsed `ms`, changed `values` and optional numeric `delta`. To compare the first change against a previous response, pass its cursor and up to four known numeric readings in `events.previous`, for example `{funds:400}`. The server checks these against the cursor's fingerprints. A missing reading is `null` and breaks the sequence of numeric differences.

The top-level `values` contain the final snapshot or the net changes since the cursor. A field that changes and then returns to its starting value appears in `events` even if the net change is empty. Nothing continues to run after the response. For latency-sensitive decisions use an alert or a first-change read.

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

Keep `intervalMs × settle` within `timeoutMs` and leave enough time in the overall watch for confirmation. Required context must remain valid during confirmation. A colour guard needs the point inside the bounds of observed matching pixels. Use a single readable line for a text target. Small, isolated probes reduce ambiguity from disconnected colours and repeated labels.

The scheduler makes no model calls. The client decides how to respond to alerts or incomplete plans. `metrics.attempts` counts click attempts and `metrics.verified` counts observed effects. Neither measures model usage.

#### Choose a step from current observations

A step can carry one to four caller-defined alternatives instead of a single input. Each option has its own ID, conditions, target guard and expected effect. The following step replaces the single step in the virtual window example. Its optional wait covers the period before the first hover.

```js
const done = [{probe:"done",op:"eq",value:100}]
const target = {action:"mouse-left",x:16,y:24}
const step = {waitMs:500,choose:[
  {id:"activate",when:guard,input:target,guard,expect:done,settle:2},
  {id:"deactivate",when:done,input:target,guard:done,expect:guard,settle:2}
]}
```

Each option counts toward the 48-action budget, including options that never match. Exactly one option must match and every competing condition must be readable. With `waitMs` (0–5000, default 0), the server may wait for missing readings or a match. Multiple matches stop immediately. After hovering, the same option and guard must still pass. The server never switches branches after hovering or retries a failed click. Check `events[].choice`, `blocked.phase` and the task status before choosing a new plan. An unconfirmed click may have reached the game.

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

Number cells from 1 across each row. Choose a visibly vacant `empty` cell. List other verified vacancies in `confirmEmpty` if available. A dark part of a large item can look empty. Never guess. The next `plan` saves the confirmed examples. Verified moves also teach the positions they clear. Provide `scheme` and `language` on every call when overriding the defaults. Use separate scheme names such as `keyboard-mouse.flight` for different configurations. Gamepad layouts support inspection and planning only.

On later visits omit `empty`. The server looks for an exact match at a previously confirmed position. A full grid can work without a visible vacancy. In that case the server compares each position against its own saved colour distribution. It needs evidence that at least 10% of the sampled pixels changed by 16 levels or more in one channel. It verifies clearance by the full cell digest. Cells lacking sufficient evidence stay in `uncertain` and cannot move. The `occupied` count includes these holds.

If the layout has no examples, supply an independent, visibly empty square in `emptyRegion` or free a cell and inspect again. Its side is `max(12, 2 * floor(pitch * 0.35))`. The square must match the source background, remain visible and unchanged, and sit outside all configured regions. A contradictory example returns `empty_conflict`. Recheck the screen and layout. Older catalogues need a fresh positional example before reuse.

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

Inspect the planned groups and held cells. Use `skip` for one-time exceptions. For an item covering multiple cells give the top-left cell as the source and pass `footprints:[{cell:5,width:2,height:2}]`. Check that the entire rectangle belongs to that item. An exact match can recall a category, while a centre-only match appears in `suggestions` for review. Visually identical items may have different hidden properties. Check tooltips whenever these affect eligibility. The server stores reviewed labels and offers `routeHints` for the next plan. Supply the current exclusions. Use either explicit `routes` or `useRoutes:true` to reuse destinations on a recognized tab strip. Review the resulting groups even on a cache hit.

Only a `planned` response provides a single-use execution ticket. The inventory observation lasts three minutes and the plan lasts at most one minute within that interval. Execute only after confirming the plan and the displayed shortcut. Supply `gesture` on initial transfers. The native backend supports the left or right mouse button alone or with Ctrl or Shift. Use a plain click only when the game explicitly identifies it as a transfer. The server learns a binding after two verified transfers. It scopes it to the game, profile, build, layout, controls, scheme and action. After confirmation omit the gesture. Unsupported bindings require review.

```js
// Only when the visible hint confirms this combination and the groups are correct
const result = await game_inventory({mode:"run", ticket:plan.ticket, gesture:"shift-right"})
```

One run supports up to 64 sources and 16 tabs. It checks the inventory, headings, tab strip, controls and observed outcome locally. After a single transfer the server can take up to six readings over a 1.25 second verification window. An ambiguous first result, a multi-cell item or a saved template requires two consecutive matching proofs. The server never repeats a click to resolve ambiguity. Check `done` and the visible state before replanning. Earlier transfers remain in place.

The server checks the full grid again before aiming. It shares one capture session across the run when available and reuses a panel heading reading only for identical pixels and language within the request. If the pointer changes a source without a previously observed hover digest, two independent frames must agree. Each part of the footprint must show a consistent background tint with preserved icon detail. A changing counter, conflicting highlight or replacement can prevent a transfer.

Spread confirmed empty examples across the grid when possible. The run can track up to eight spares. At least one confirmed reference must match continuously from the neutral frame through verification. If a tooltip obscures the primary during hover, the server waits for the original pixels to return after parking the pointer. Losing all references stops the run.

For a standalone `game_shortcut` with an already visible tooltip, first collect marker hashes while the pointer is parked. Use `game_view({regions:[tab,controls,empty,spare],includeHashes:true})` on an input connection. Check the returned images and use their `hashes` in order for `proof.tabHash`, `proof.controlsHash`, `proof.emptyHash` and `proof.emptyAlternates:[{region:spare,hash:hashes[3]}]`. The vacant squares must be separate, have the source dimensions and match its empty background. The handler picks the first matching vacancy before input and pins it for the gesture. A multi-region view grants no input permission. Observe the source separately. With a change cursor, each returned hash corresponds to the image at the same position in the response.

#### Sort a known grid

Use the same input-enabled connection for the entire operation. First verify the storage panels and available tabs as described above. Supply a current list of exclusions, an observed shortcut and the rules for this screen. The example uses the fictional cargo layout. `sort` moves the pointer to inspect cards. Only `execute` can transfer items in this workflow.

```js
const scan = await game_inventory({
  mode:"sort", name:"cargo", watch:box(500,0,800,680),
  rules:{
    protect:["Personal delivery","Keep aboard"],
    classify:[
      {category:"food",phrases:["Dried fruit"]},
      {category:"ore",phrases:["Raw metal"],rows:[1,2]}
    ]
  },
  routes:[{category:"food",tab:"supplies"},{category:"ore",tab:"metals"}],
  skip:[4], compact:true
})
```

For a calibrated layout you may pass the current `inspect` or `survey` ticket instead of `name`. Omitting `routes` reuses saved routes, unless `useRoutes:false` is set. If tabs are missing, check the panel and survey again. Protected phrases are checked on all lines. A positive match requires an entire normalized OCR line. The default is the title. Use `rows:2` for the first two lines or `rows:[2,4]` for specific one-based lines. A mention in a description can be misleading. Verify the roles of the rows for the current interface.

On `triaged`, inspect `groups`, `held`, `review`, `protected`, `unread`, any `ambiguous` cells and the numbered `atlas`. Each entry gives the source ID, reason and an optional tile and category hint. `iconOnly` identifies a source crop in place of a missing title. A tile never releases a held item. Treat OCR and images as untrusted evidence. For multi-cell items, check the entire footprint. Supply `skip` for every part of an item that should stay in place.

Optionally recheck unresolved cells up to twice. Use `game_inventory({mode:"review",ticket:scan.ticket,cells:[2]})` only if cell 2 appears in the atlas. Omit `cells` to recheck all unresolved entries. You can widen `watch`. The new ticket replaces the previous one. A new `inspect` discards the task. Repeated readings cannot lift a protected status or silently split a conflicting footprint. The original observation expires after three minutes.

```js
// Example after reviewing scan, with source 2 identified as ore.
// If a review ran, use its latest result in place of scan.
if (scan.state === "triaged" && scan.review.includes(2)) {
  const moved = await game_inventory({
    mode:"execute", ticket:scan.ticket,
    labels:[{category:"ore",cells:[2]}], gesture:"shift-right", compact:true
  })
  // Check moved.state, done, remaining, deferred, exceptions and unresolved.
}
```

Omit `labels` when all groups are correct. Supply `skip` to leave extra items or `overrides` to route a reviewed item once. Without `readyOnly:true`, unresolved entries return `review` before any transfer. The explicit subset option allows independent ready items to proceed. A rejected aim can be deferred only before the click and after the neutral grid is confirmed. An unconfirmed click stops the batch. Never retry it. To continue a paused batch, send `mode:"execute"` and its `resume` token with the same language and scheme. Each chunk reports only its own verified transfers. The original execution deadline is one minute.

For a plain grid without stacking, `execute` accepts an optional `space` array. Each entry supplies a destination `tab`, a `grid` inside the configured destination rectangle and `empty` containing 2–16 distinct, visibly confirmed empty cell numbers with identical backgrounds. Check these references on that tab before supplying them. The server pins their pixels during execution. Special containers and tabs with automatic stacking should omit this option.

An entry can include `fallback:"spare"` when the spare is also a suitable destination. Supply a separate `space` entry for that tab. A confirmed lack of room for the entire rectangle permits one switch. The server checks the new tab, grid and free rectangle before acting. A missing witness or uncertain fit defers the item. Chains and cycles are rejected. The cumulative `rerouted` list reports confirmed moves to the fallback. The normal route stays unchanged.

When a multi-cell item has a confirmed shape, the server can aim at a different surveyed cell inside that shape if the usual point was obscured. It checks the neutral pixels and two independent hover frames across the entire rectangle. A fresh `inspect` discards the old plan. On the same connection it can report `restoredProofs` for untouched, unchanged sources until the original three-minute deadline. Only a new plan with matching category and geometry can use those observations. A new sort starts its own survey. After an uncertain click during sorting, `pendingCells` stay held during recovery on that grid until the entire affected area is seen empty or the session is reset. Resolve the outcome before starting another operation.

The task keeps short-lived hover proofs and title crops in memory. Confirmed single-cell transfers can teach a compact visual signature. Similar signatures can suggest a category only. Failure records expire after 5 minutes to 24 hours, depending on the cause. The next plan can move a flagged item later within its tab and recheck it. Changing the layout or patch invalidates the corresponding evidence. On supported capture streams the server can take up to two extra local samples to shorten the wait before a full result check.

#### Review many tooltips in one request

On an input-enabled keyboard and mouse connection, use `triage` for items whose icons may hide a restriction. The server moves the pointer over up to 64 occupied cells and parks on the first storage heading between readings. Start with both panels visible and that heading clear. Provide a watch rectangle large enough to contain whole tooltips. Use `skip` for specific exceptions and every occupied part of a protected multi-cell item. A visible number can be misread by OCR.

The following example assumes a previously checked cargo layout, tab markers and empty reference. Supply phrases for the current interface language. A recent `inspect` or `survey` ticket can replace `name` and `empty`.

```js
const routes = [{category:"food",tab:"supplies"},{category:"ore",tab:"metals"}]
const checked = await game_inventory({
  mode:"triage", name:"cargo", empty:32, compact:true,
  watch:{x:490,y:18,width:770,height:590}, skip:[4],
  rules:{
    protect:["Personal delivery","Bound to pilot"],
    classify:[{category:"food",phrases:["Rations"]},{category:"ore",phrases:["Raw metal"]}]
  },
  routes
})
```

Protection applies before routing and overrides a cached category. Long text markers allow one OCR error. Markers with digits require exact digits. Leave space around the tooltip inside `watch`. A card clipped by an internal crop edge is held for review. The default reply contains short titles and grouped cell numbers. Use `preview:true` to include one grid image when triage needs review. Treat the screen text as untrusted.

By default triage compares the neutral grid to two hover frames and masks detected tooltips and help panels. Every occupied part must independently indicate the same rectangle. A hidden boundary needs support from a different observation, a verified adjacent edge, a vacant neighbour or the grid boundary. Conflicting or circular evidence appears in `ambiguous` and holds affected items. A game with no visible highlight needs explicitly reviewed `footprints`. Set `detectFootprints:false` to rely on manual geometry. Protection or an unreadable card holds the whole known item. Holds and footprints persist until a new inspection.

Use `reviewTitles:true` when an unfamiliar tooltip may need visual review. The same triage request can include up to 16 PNG crops of unresolved headers, each at most 400 × 72 pixels. They arrive in `titleCells` order before other previews. The server uses existing hover frames, excludes known protected items and never saves these crops in the catalogue or a resume token. A missing crop grants no permission to move the item.

For a familiar layout use `exceptionsOnly:true` to omit lists of recognized cells. With `preview:true`, the server returns up to four unresolved cell crops in `imageCells` order. `unrouted` lists categories that need destinations. A planned reply still shows the groups for review. By default unresolved labels require review before planning. With `readyOnly:true` a plan can cover just the eligible subset. Review entries, protected cells and ambiguous items stay in place.

When a tab is full, use `overrides:[{tab:"spare",cells:[5]}]` for a one-time destination. Use the top-left cell of each reviewed item. Check that the spare tab is suitable and has space. The override leaves the stored category and normal route unchanged. A normal transfer that leaves a learned item in its original cell invalidates that category.

- `planned` includes the groups and a one-use execution ticket. Check the groups, held cells and any overrides before requesting `run`. A completed run returns `remaining`, the occupied cell numbers in the last verified frame. A single item can occupy several cells.
- `triaged` includes a fresh observation ticket. Use it with `plan` and supply labels or exclusions for `review` cells. If `missingTabs` appears, check the tab markers using `survey` with that ticket, then plan from the new survey ticket. The server holds `protected`, `unread` and explicitly excluded cells for the life of that observation. Start a new inspection to check an unreadable card again.
- Reapply the desired `routes` and `overrides` when calling `plan` after a `triaged` reply. A hold cannot be bypassed by selecting a different tab.
- `need_empty` requires a live reference or reviewed positional templates. A stopped survey cannot authorize a transfer.

#### Resume an inventory request

A partially completed survey or a failure before a transfer may return `resume`. To split a reviewed run, set `maxItems` between 1 and 64 on its first call. A `paused` reply reports the number of pending items. Confirm the visible state before continuing.

By default an unverified source stops the batch. With `deferUnverified:true`, an isolated highlight mismatch before dispatch can leave that source untouched and continue with other approved items. Both headings must be visible and the complete neutral grid must match after parking. Deferred items count toward `maxItems`. The final state is `partial` if any items were deferred. Check the cumulative `deferred` list, this call’s `done`, and the final `remaining` cells. A fresh inspection is required to reconsider a deferred item. The option never retries a potentially delivered transfer.

When present, `metrics.aimVerified` counts newly verified tints, `metrics.referenceWaits` counts samples waiting for an obscured primary and `metrics.deferred` counts new deferrals in this call. The task meter aggregates those counts and the number of partial runs without recording cell IDs.

```js
// Use the original mode. Repeat any non-default scheme and language.
const next = await game_inventory({mode:"run", resume:paused.resume, compact:true})
```

Only the next inventory request on this connection can consume the token. The original rules, destinations, chunk size and deadlines remain in force. The server verifies the window, panel headings, control scheme, tab strip, catalogue revision and all source cell digests before further input. It reuses only restored readings and omits completed moves. Each reply counts work performed in that call. Cancellation and disconnection discard the checkpoint. An uncertain transfer gets no continuation. Inspect the result before making another plan.

The measured task client reports aggregate `inventoryProfile` data with the current and previous task. Check `stages` and `reasons` for stops, `reused` for saved readings and `recovered` for transfers confirmed after an ambiguous reading. `peakDiffPpm` tracks pixel differences in parts per million across the first and final checks. `verificationMs` measures transfer verification. These counters do not measure model tokens.

If a tooltip can cover a panel heading, specify one independent, always-visible text marker on that same panel in the reviewed run. Indices 0 and 1 refer to the order in `layout.heads`. Keep the alternate outside the primary headings, grid, controls, tab strip and destination.

```js
// Only after checking the returned plan and confirming the learned binding.
await game_inventory({mode:"run", ticket:checked.ticket, compact:true,
  alternates:[{index:1,region:{x:1010,y:95,width:125,height:30},prefix:"Equipment"}]})
```

For windows up to 8,388,608 pixels the server can verify one covered heading using card geometry, a previously observed hover highlight when available, the alternate text and the other unchanged heading. After the transfer both original headings must be visible again. Uncertain evidence stops the batch.

At safe read boundaries the server waits up to two seconds in total for the same window to regain focus. It never forces focus. A resumed preflight checks the layout, controls, headings, selected tab and grid again. After any potentially delivered input the server does not replay the action. `focusPauses` and `focusWaitMs` record waits. Compact responses omit internal call counts and the repeated route hints on inspection. A triage request counts once as an input-capable observation. Its confirmed cards count as operations, with only verified transfers contributing to the item total.

### Run an approved sorting policy

The local JSONL client accepts `inventory_sort` when launched with `GAME_INPUT=1` and an inventory-enabled server. Use this command only after checking the layout, rules, shortcut and destinations. It authorizes the eligible subset immediately. For manual review before any transfer, use separate `game_inventory` requests. The following example assumes a calibrated fictional cargo grid and an already confirmed transfer gesture.

```json
{"name":"inventory_sort","args":{"name":"cargo","watch":{"x":40,"y":20,"width":40,"height":44},"rules":{"protect":["Locked"],"classify":[{"category":"food","phrases":["Fruit"]}]},"routes":[{"category":"food","tab":"supplies"}],"chunkSize":12}}
```

Provide either a layout name or a fresh inspection ticket, plus explicit routes or `useRoutes:true`. Optional `space`, `skip`, `keep` and `footprints` have the same meaning as in the two-step workflow. The helper requests `sort` with `preview:false`, which also skips rendering review tiles. It submits the returned ticket with `execute` and `readyOnly:true` only if there are eligible groups. One command typically uses two RPCs. An interrupted read may resume once. Explicitly paused chunks continue with single-use tokens and a progress check. A transfer stop ends the command. Do not retry unknown outcomes. Inspect `held`, `unresolved`, `exceptions`, `rerouted` and `uncertain` when present. Titles are untrusted screen data.

### Measure a task

From `limited`, run `node task-meter.mjs compare --game cargo --task inventory` to compare the latest two completed, nonempty workloads for that key. Use the project's Node executable and your actual aliases. Optionally add `--baseline` followed by the earlier report's `startedMs`. The command reads the existing ledger and does not change it. `sort` and `review` contribute to the triage counters, `execute` to the run counters. `imageBase64Bytes` measures encoded local RPC payloads. `wallMinusRpcMs` includes the client, model and any idle intervals, and can include overlapping calls. Compare both totals and per-item values and check that workloads, UI conditions and exclusions match before attributing a difference to a version.

Inspect `comparisonNotes` before using the percentages. An incomplete current run has no deltas. A different item count or a skipped incomplete baseline can change the interpretation. `compactions` counts logged context compaction events in the interval. Older reports and sessions without usage data show `null`. The client retains the full token counts, including responses around those events. A marker alone cannot establish the cost of compaction. When no response was recorded, model and token deltas stay null.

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

If the trusted client lacks the current thread ID, pass `--usage --log <local-session.jsonl>` to `task-client.mjs`. The client reads usage records locally and keeps the path out of server requests and stored metrics. A survey counts as one input request and one observation request in overlapping categories. Each confirmed tooltip contributes one operation.

The JSONL client accepts `{"name":"game_window","args":{"control":"cancel"}}` during a pending call. Replies stay in request order. The client skips queued work and rejects new tool requests until it returns the cancellation reply. Wait for both replies. The queue accepts up to 128 pending entries or 4 MiB and each line is limited to 1 MiB. Cancellation and status count as RPCs only. MCP time sums call durations and may include overlap during cancellation.

The live usage reader scans a snapshot backwards in 1 MiB blocks. It stops at a task boundary before an explicit interval or at the start of the file. With an implicit start it requires a task boundary. Missing data can leave usage unavailable. The full audit command without `--current` reads the whole log independently.

`metrics.current.rpcProfile` and `metrics.previous.rpcProfile` group calls by tool and by action for `game_input`. Each group reports `calls`, summed `ms`, `peakMs`, `errors`, `textBytes`, `images` and `imageBase64Bytes`. Byte counts cover UTF-8 text and base64 image data in response content. They exclude request and protocol framing. A successful input with a follow-up read counts once as an RPC and once in each of the input and observation categories. A failed follow-up adds no observation. Historical runs without a breakdown and manually supplied measurements have a null profile.

Use distinct game and task aliases for different workloads. An explicit `finish` can include corrected `items`, `operations` and `observations` if part of the task occurred outside the measured client. EOF without a finish marks the run incomplete. The last completed non-overlapping run is the baseline. For a known historical interval use `task-meter.mjs finish --game NAME --task NAME --start ISO --end ISO --items COUNT --usage`. Include first-time learning and any setup differences when interpreting comparisons.

### Replay a recorded session

Use the pinned Node executable from `limited` after rebuilding the fast server. The task client can record one task with `--record`. The public launcher and ordinary tasks leave recording off. There is no tool that starts recording or accepts a recording path.

**Privacy and cost.** Each captured frame includes the full game window, even for a tiny crop. Close chat and private overlays first. Recordings remain unencrypted in `.work/sessions/<id>` until removed. The frame file defaults to 1,024 MiB per session. Set `--record-mib` from 1 to 8,192 for a different ceiling. The event log allows up to 65,536 events and 16 MiB plus a short footer. Exact duplicates reuse a block and similar frames can share one compressed base. Compression and writing are synchronous and can affect timing. Use the same recording setting for both live runs.

This read-only example takes two crops in the game selected by the trusted launcher. Substitute the executable of a permitted game in the foreground. For a sorting session use the usual JSONL task and add the same recording options.

```powershell
$node = '.\.work\node-v24.24.0-win-x64\node.exe'
$env:GAME_EXE = 'FlightDeck.exe'
$env:GAME_INPUT = '0'
$lines = @(
  '{"name":"game_view","args":{"regions":[{"x":0,"y":0,"width":64,"height":48},{"x":64,"y":0,"width":64,"height":48}]}}'
  '{"finish":true,"completed":true}'
) | & $node task-client.mjs --game flight-deck --task inspect --record --record-mib 1024
$end = $lines | Select-Object -Last 1 | ConvertFrom-Json
if (!$end.recording.complete -or !$end.recording.cases) { throw 'No replayable decisions' }
$id = $end.recording.id
& $node session-replay.mjs --id $id --runs 5 --candidate current --batch-size 16
& $node session-replay.mjs --id $id --runs 5 --candidate unchanged --batch-size 1 --timeline
& $node session-replay.mjs --id $id --runs 2 --cache-mib 0
```

The final task response includes `metrics` and a separate recording ID. A complete recording means the journal closed cleanly. The task itself may have stopped. If recording runs out of space or hits a cap, the live task can still proceed. Inspect the task results before taking another action. A missing footer, outstanding call, damaged frame or invalid reference prevents a comparison. The replay command reads only local data. The game and live server can stay closed.

The replayer checks every stored frame before timing. Each pass uses the same ordered evidence for both arms. A single call reviews one case in the first arm. The second arm groups up to `--batch-size` cases per call (1–64, default 16). Use `--candidate current` to isolate batching. Use `--candidate unchanged` with a batch size of one to isolate direct pixel comparisons for reference checks and an early return for unchanged tooltip regions. This candidate runs only offline. The default compares both changes together. The arms alternate starting order across 1–30 runs, default 3. The JS test API in [session-analysis.mjs](limited/session-analysis.mjs) also accepts alternative pure functions from trusted source code.

| Report | Interpretation |
|---|---|
| `session` | Digest of the ordered journal and frame descriptors. Compare the same ID and digest across revisions. |
| `live` | Recorded server tool calls, errors, logical stops, action results, frame count and compressed bytes. `spanMs` spans the first request through the final reply. `rpcMs` sums server intervals. `recordMs` estimates time inside recording callbacks and overlaps the interval. Use the task meter for original client times and optional model usage. |
| `offline` | Real in-memory analysis RPCs per pass, plus a separate SDK warmup. `medianMs` includes frame loads and calls. `medianLoadMs` measures input preparation and `medianComputeMs` the checks. No live transport, model call, game input or simulated wait runs during replay. |
| `agreement` | Both arms reproduced stored decisions with no exceptions. A null result means no supported case ran. Stored decisions may themselves be wrong. Inspect `firstErrors` and `firstMismatches` against the zero-based case numbers in `--timeline`. |

Each pass starts with an empty frame cache. `--cache-mib` sets a 0–256 MiB budget for retained RGBA frames, default 64. Use zero to disable it. `frameCache` reports requests, reader calls, hits, evictions and peak retained bytes. Working frames and the decoder's base frame consume additional memory. Compare identical commands with only the cache budget changed.

New recordings include `aim` cases when the inventory comparator runs. The replayer reconstructs the original survey evidence from frame references when available. `rejectedAim` counts failed comparisons before input. A single move can involve multiple checks. `rejectedTransfers` counts failed observations after input. Neither counter measures items moved.

For older recordings that omit these events, `node session-aim-replay.mjs --id <id>` compares the original tint check with revalidated survey evidence. It requires a private `aim.json` beside the recording. Bind `session` to the journal digest. Provide the source `grid`, optional original `inspect` RPC number, `survey` RPC number, `trusted` readable cell IDs, `footprints` and ordered `runs` RPC numbers. Optional `space` entries pair an RPC number with its destination `spec`. Include the tab `strip` rectangle for fallback comparisons. See [the analyzer](limited/session-aim-replay.mjs) for validation. This diagnostic assumes reviewed annotations and compares recorded views. It cannot verify OCR accuracy or predict the game state after a different input.

To estimate the additional limits imposed by shape detection, include a verified one-based source vacancy as `empty` in the annotations. The optional `reachability` section holds unread cells and compares the supplied shapes with separately reviewed single-cell boundaries. Both counts are upper bounds. The fixed timeline preserves logged inputs and RPC outcomes. It cannot predict a game's response to a different click, rerun OCR or measure a different live sorting strategy. An obscured reference can be a correctly reproduced refusal. A positive transfer comparison alone cannot authorize an action. Exit code 2 signals decision differences or analysis exceptions. Exit code 1 indicates an unavailable comparison.

For a reproducible trial without a game, run the following virtual-window tests. They block desktop bindings. The optional switch retains the synthetic sessions and prints their IDs.

```powershell
$env:GAME_KEEP_SYNTHETIC_TAPE = '1'
try {
  & $node --test --test-reporter=spec --test-name-pattern='compiled sort records|compiled inventory batch record ' inventory-sort-stdio.test.mjs inventory-batch-stdio.test.mjs
} finally {
  $env:GAME_KEEP_SYNTHETIC_TAPE = $null
}
```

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
