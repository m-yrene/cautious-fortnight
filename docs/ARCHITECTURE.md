# Party Line: Traffic Engineer — Architecture Contract

One browser game, bundled by `node build.mjs` into a single self-contained `party-line.html`
(esbuild IIFE bundle + inlined CSS). Three.js r170 is bundled in (no CDN, works offline).

The same build also generates the **Windows 2000 edition**, `party-line-win2000.html`, from `src/win2000/`:
`entry.js` imports the unchanged game (`main.js`) and installs `shell.js` (desktop, window chrome, menus,
Start menu, message boxes, status bar, taskbar tray); `index.html` is its page template; `win2000.css` is
appended after `src/ui/style.css` and only restyles. Rules: never edit the generated HTML; shell-only
behaviour goes in `shell.js` and drives the game only through the Sim/UI/Renderer calls the standard
buttons use; a Win2000 change must leave `party-line.html` byte-identical.

```
src/
  index.html        HTML template (/*__CSS__*/ and /*__JS__*/ are replaced by build.mjs)
  main.js           glue: creates Sim, Renderer, UI; runs the requestAnimationFrame loop
  config.js         ALL constants & data tables (tech, prices, timeline, glossary, layers)
  rng.js            seeded RNG
  sim/              game logic, no DOM, no THREE (runs headless in node for tests)
    index.js        exports `createSim()` → Sim API object (below)
    mapgen.js       deterministic procedural Southern-California suburb from a seed
    ...             traffic (Erlang B), economy, regulator, competitors, disasters, automation
  render/           Three.js only. Reads state, never mutates it.
    index.js        exports `createRenderer(canvas, sim)` → Renderer API
  ui/               DOM only. Calls Sim actions; calls Renderer for picking/previews/camera.
    index.js        exports `createUI(root, sim, renderer)` → UI API
    style.css
```

Rules: **sim never touches DOM/THREE. Renderer never mutates game state. UI never computes game
rules** — it renders what `Sim.inspect()/buildMenu()/summary()` return and sends `Sim.act()`.

## Coordinates

* Tile grid `W × H` (`MAP_W`, `MAP_H` = 160). Tile `(x, y)`: `x` east, `y` south. Index `i = y*W + x`.
* One tile = 0.25 kft (250 ft) of cable for loop-length math.
* 3D world: tile `(x, y)` center ⇒ `(x + 0.5, elevation, y + 0.5)` in THREE (Y is up, world Z = tile y).
  1 tile = 1 world unit. Map spans `[0, W] × [0, H]`.
* Rectangles are inclusive tile bounds `{x0, y0, x1, y1}`.
* Paths are arrays of tile points `[[x, y], ...]` (tile centers); consecutive segments are 0°, 45° or 90°.

## The map `M` (`sim.map`) — regenerated from the seed, never saved

```js
M = {
  W, H, seed,
  terrain: Uint8Array(W*H)  // TERRAIN: 0 flat, 1 hill (chaparral), 2 wash (concrete flood channel), 3 park
  elev:    Float32Array(W*H)// ground height in world units (0 on flat, up to ~4 in hills)
  road:    Uint8Array(W*H)  // ROAD: 0 none, 1 local, 2 arterial, 3 freeway
  hazard:  Uint8Array(W*H)  // bitmask HAZARD.FAULT=1, FIRE=2, FLOOD=4
  zone:    Uint8Array(W*H)  // ZONE: 0 none, 1 residential, 2 commercial, 3 rural
  trees:   [[x, y, kind]]   // decorative; kind 0 palm, 1 oak, 2 shrub/chaparral (float x,y allowed)
  faultLine: [[x, y], ...]  // polyline (float tile coords) for the hazard overlay
  hub: {x, y}               // long-distance toll hub site (map edge, connects to National Telco)
}
```
Road connectivity is implied by neighbours (8-neighbourhood; diagonal arterials exist).

## Game state `G` (`sim.state`) — JSON-serialisable; keys starting with `_` are transient (not saved)

```js
G = {
  version, seed, mode: 'normal'|'sandbox',
  time: { year: 1984.0, hour: 7.0, day: 0, speed: 1, paused: false },
  settings: { timeOfDay: 'cycle'|'day'|'night'|'dusk', colorblind: false, autopause: {disaster, fine, saturation}, quality: 'high'|'low', historical: true },
  unlocked: {x0, y0, x1, y1},               // playable/visible rectangle (grows over the years)
  buildings: [Building], nodes: [Node], links: [Link], projects: [Project],
  crews: { line, repair },
  rules: { [RULE_DEFS.key]: value },
  fin: { cash, debt, rateBase, lastMonth: {rev: {...}, cost: {...}}, history: [{y, cash, debt, rev, cost, lines, bb, avail}] },
  reg: { regime: 'ror'|'pricecap', complaintIndex, strikes, standing, decree, llu, fttnShared },
  bond: null | { owed, since },
  comp: { cableSpeed, wirelessGen, ... },
  isp: { enabled, priceMult }, ads: 0, rd: {...}, usf: [...],
  stats: { attempts, failures, dataBits, ... },
  events: [{y, text, kind}],                // news log (newest last)
  alerts: [Alert],                          // pending decisions (UI shows alerts[0] as a modal)
  disasters: [{kind, x, y, r, until, ...}], // active disasters for visuals
  powerOut: [{x0,y0,x1,y1, until, kind}],   // grid power outages (rects)
  _rev: { buildings, network, layer }       // bump counters → renderer rebuilds what changed
}
```

### Building
```js
{ id, x, y, kind /* BUILDING_KINDS key */, style /* 0..7 visual variant */, units, built /* year */,
  constructing: bool,           // true while the building itself is being built (scaffold)
  node,                         // serving node id or null (not served)
  loopKft, coiled,              // loop length (kft) and whether load coils are on it
  want, lines, waiting,         // units wanting our voice line / in service / waiting (USO!)
  dial, bb, bbTech, bbMbps,     // dial-up users, our broadband subs, tech key, achievable Mbps
  fiber,                        // true when this premises is cut over to our FTTP
  lost, clec,                   // units lost to competitors / leased to CLECs via LLU
  sat /*0..1*/, complaints /*per month*/, cause /*top complaint text*/, out /* '' or outage cause */,
  _act: {voice, dial, data}     // transient: current activity (Erlangs / Mbps) for particles
}
```

### Node (type `co` | `cab` | `hub` | `tower`)
```js
{ id, type, x, y, name, built, constructing, progress /*0..1*/, cond, dmg, out /* '' | cause */,
  rect /* serving rectangle for co & cab */, parent /* node id */, link /* uplink link id */,
  // co: sw, ports, powerTier, modems, dslPorts, dslTech, olt:{tech, ports}, colo, seismic, shake, coils,
  //     batteryHrs, generator
  // cab: kind ('sai'|'dlc'|'fttn'|'fdh'), coils, dslPorts, dslTech, vectoring, ponTech, batteryHrs
  // hub: ldTier, ldUnits, transitTier, transitUnits, meetMe, rivalIsps
  // tower: carrier, gen, needMbps, backhaul /* link id or null */
  _load: { voiceUtil, dataUtil, block, lines, alert }   // transient
}
```

### Link
```js
{ id, a, b /* node ids */, path: [[x,y],...], tier /* LINK_TIERS key */, units, medium: 'copper'|'fiber',
  ug /* underground */, built, constructing, progress, cond, dmg, lenKft,
  _load: { voiceUtil, dataUtil, block } }
```

### Alert
```js
{ id, kind, title, text, terms: [glossary keys], choices: [{key, label, hint}], focus: {x, y} | null }
```

## Sim API (`createSim()`)

```js
sim.map, sim.state                               // M and G
sim.newGame({seed, mode}); sim.load(jsonString) → bool; sim.save() → jsonString
sim.update(realDtSeconds)                       // advances clocks by speed; runs fixed traffic steps
sim.setSpeed(0|1|3|9); sim.togglePause()
sim.visualHour() → 0..24                        // hour to *render* (respects settings.timeOfDay)
sim.on(event, fn)  // events: 'news'(item) 'alert'(alert) 'autopause'(reason) 'disaster'(d)
                   //         'month'() 'gameover'(result) 'loaded'()
sim.act(action, args) → {ok, msg, id?}          // every player command (see list)
sim.estimate(action, args) → {ok, cost, msg}    // same args, no side effects (for previews)
sim.at(x, y) → {building, node, links: [...]}  // lookup at a tile
sim.inspect({type:'building'|'node'|'link', id}) → {title, subtitle, rows: [[label, value, tone?]],
        bars: [{label, value 0..1, text}], actions: [{label, action, args, cost, enabled, why, tip}],
        interior: bool, terms: [glossary keys]}
sim.summary() → {year, monthName, hour, cash, debt, revMo, costMo, netMo, lines, waiting, bbSubs,
        avail, grade, complaints, score, regime, bond, speed, paused, era}
sim.buildMenu() → [{group, id, label, tool:'place'|'link'|'brush'|'inspect'|'demolish', action, args,
        cost, desc, unlocked, why}]
sim.rulesView() → [{key, label, options, value, unlocked, tip}]
sim.companyView() → {crews, isp, ads, rd, usf, finance actions...} (rows + actions like inspect)
sim.reportView() → {avail, grade, byCause:[[cause, count]], problems:[{text, x, y, severity}], history}
sim.financeHistory() → [{y, rev, cost, cash, debt, lines, bb, avail}]
sim.layerColor(layerId, obj) → 0xRRGGBB | null    // colour for buildings/nodes/links in a layer
sim.sampleFlows(n) → [{kind:'call'|'dial'|'data', path:[[x,y],...], blocked, intensity 0..1}]
sim.routeOf(buildingId) → [[x,y],...]           // building → serving node → ... → CO
```

### Actions (`sim.act(name, args)`)
| action | args |
|---|---|
| `buildCO` | `{x, y}` |
| `buildCabinet` | `{kind, x, y}` (auto serving rect + auto feeder route to nearest valid parent) |
| `setRect` | `{id, rect}` |
| `buildLink` | `{a, b, path?, tier?}` (path omitted ⇒ auto route along streets) |
| `upgradeLink` | `{id, tier, units}` |
| `undergroundLink` | `{id}` |
| `upgradeNode` | `{id, what, arg?}` — what: `ports switch power battery generator seismic modems dsl olt colo shake coils vectoring meetMe ld transit convert` |
| `brush` | `{rect, order}` — order: `fttp fttn underground removeCoils batteries ontBattery` |
| `demolish` | `{id}` |
| `crews` | `{kind:'line'|'repair', delta}` |
| `rule` | `{key, value}` |
| `alert` | `{id, choice}` |
| `borrow` / `repay` | `{amount}` |
| `isp` | `{enabled?, priceMult?}` |
| `ads` | `{level}` |
| `rd` | `{key}` |
| `usfBid` | `{rect}` |
| `setting` | `{key, value}` (settings.*; nested autopause via key `autopause.disaster`) |

## Renderer API (`createRenderer(canvas, sim)`)
```js
r.frame(dtSeconds)                     // draw; rebuild instance buffers when G._rev changes
r.resize()
r.setLayer(layerId)                    // 'none' | LAYERS ids
r.pick(clientX, clientY) → {x, y, building, node, link} | null
r.setPreview(p | null)                 // {rect?, path?, point?, ok: bool, label?}
r.setSelection({type, id} | null)      // highlight + show serving rect
r.focus(x, y, zoom?)                   // fly camera to tile
r.setToolActive(bool)                  // true: left-drag no longer pans
r.openInterior(nodeId, containerEl) / r.closeInterior()
r.shake(intensity)                     // camera shake (quakes)
```
Controls: wheel zoom, right-drag pan, middle-drag rotate (also Q/E), R/F tilt, WASD/arrow pan,
left-drag pans when no tool is active.

## UI API (`createUI(root, sim, renderer)`)
`ui.frame(dt)` — refresh HUD (throttled), handle tool state. UI owns all input on the canvas
(left click/drag for tools), keyboard shortcuts, panels, modals, tooltips, title & game-over screens.

## Visual language
* Voice calls: **dots** (warm yellow). Dial-up: **blue triangles**. DSL/FTTN/FTTP: **diamonds** with a
  purple→magenta gradient by data volume/speed. Blocked call: red flash. Colour-blind palette in `PALETTE.cb`.
* Layers (Cities: Skylines style): world desaturates to grey; the layer's subject is coloured.
* Central Offices: boxy buildings with fake windows; interior cutaway changes by era.
