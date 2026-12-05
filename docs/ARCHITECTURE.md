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
  washLine: [[x, z], ...]   // flood-channel centreline in world coords; every tile the drawn channel
                            //   (out to CHANNEL.lip) touches is TERRAIN.WASH (no lots/trees/local streets)
  overpass: Uint8Array(W*H) // 1 on freeway tiles where an arterial crosses on an overpass deck (north-south)
  diag:     Uint8Array(W*H) // 1 on diagonal-boulevard tiles (45° paint joins consecutive ones)
  clear:    Uint8Array(W*H) // 1 on the boulevard's corner tiles (half paved): no lots, buildings, nodes or trees
  lots:     [{i, x, y, w, h, kind, devYear, face, ..., cut?}] // cut: its drop would hang off a street stub the
                            //   freeway/wash cuts off from the street network — never developed (lotAt −1)
  freewayY                  // first freeway row (the freeway is rows freewayY, freewayY+1)
}
```
Road connectivity is implied by neighbours (8-neighbourhood; diagonal arterials exist).

## Game state `G` (`sim.state`) — JSON-serialisable; keys starting with `_` are transient (not saved)

```js
G = {
  version, seed, mode: 'normal'|'sandbox',
  time: { year, hour: 7.0, day: 0, speed: 1, paused: false, clock: 2 },
     // one day = one month: day is the month index since Jan 1984, hour the time of day (steps of SIM_STEP_HOURS).
     // year = START_YEAR + (day + hour/24) / 12 (derived, never accumulated): month boundaries are midnight.
     // A month is DAY_SECONDS_1X = 60 real s at 1×. Saves without clock:2 (old 90 s day / 180 s year) are migrated.
  settings: { timeOfDay: 'cycle'|'day'|'night'|'dusk', colorblind: false, autopause: {disaster, fine, saturation}, quality: 'high'|'low', historical: true },
  unlocked: {x0, y0, x1, y1},               // playable/visible rectangle (grows over the years)
  buildings: [Building], nodes: [Node], links: [Link], projects: [Project],
  crews: { line, repair },                 // how many crews you employ
  crewSlots: [CrewSlot],                    // one truck per crew (saved), see "Crews" below
  rules: { [RULE_DEFS.key]: value },
  fin: { cash, debt, rateBase, lastMonth: {rev: {...}, cost: {...}}, history: [{y, cash, debt, rev, cost, lines, bb, avail}] },
  reg: { regime: 'ror'|'pricecap', complaintIndex, strikes, standing, decree, llu, fttnShared },
  bond: null | { owed, since },
  comp: { cableSpeed, wirelessGen, ... },
  isp: { enabled, priceMult }, ads: 0, rd: {...}, usf: [...],
  stats: { attempts, failures, dataBits, ... },
  events: [{y, text, kind}],                // news log (newest last)
  alerts: [Alert],                          // pending decisions (UI shows the first modal alert; small 'auto'/'tower' cards wait behind it)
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

### Node (type `co` | `cab` | `hub` | `tower` | `isp`)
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
sim.setSpeed(0|1|3|9|27); sim.togglePause()           // SPEEDS in config.js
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
| `buildCabinet` | `{kind, x, y, rect?, tract?, fit?}` (auto serving rect + auto feeder route to nearest valid parent; with `tract` the area is the tract, and `fit` refuses a site whose loops would not reach it) |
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
| `wire` / `wireRoute` | `{ids}` \| `{path}` (auto routing) \| `{route, ids?}` (hand-drawn route, see *Routing*) |
| `addTract` / `removeTract` | `{id, tract, via?}` / `{id, tract}` (service area by tract) |
| `ispBackhaul` | `{id}` (local ISP node) |

## Outside plant, wiring and crews (v0.2)

**Power company poles** (`src/sim/plant.js`, derived, not saved): `S.power: Uint8Array(W*H)` per road tile:
0 none, 1 power poles, 2 underground power. A street tile gets power as soon as a building (even one under
construction) stands beside it (8-neighbourhood) or a node sits there; arterials always get poles; homes built
before the game are on poles; later superblocks roll against `POWER.ugShare(builtYear)` for underground power.
Recomputed monthly after growth (`computePower`), bumps `G._rev.plant` when it changes.

`poleSpot(M, x, y) → [wx, wz]` (world coords in tile units, tile centre = x+0.5): where the pole for a road tile
stands — on the sidewalk strip at the edge of the tile, on one side of the street per block, a corner pole at
intersections. **Every pole-mounted thing (power lines, our street cable, aerial feeders on streets, drops) attaches
at poleSpot**, so poles never stand in the roadway. The renderer may import `poleSpot`, `powerAt`, `serviceTile`,
`nodeAccess`, `streetNeighbors`, `isUgCode` from `src/sim/plant.js` (pure functions; it must not mutate state).

**Our street cable** `G.dist: { [tileIndex]: code }` (saved): 1 aerial on power poles, 2 aerial on our own poles
(street had no power poles), 3 underground in a joint trench (underground-power subdivision), 4 underground in our
own trench. `G.fdist: { [tileIndex]: 1 }` fiber street cable passed by a fiber hub (visual/layer).
`building.wired` (saved): the home has a drop. Only wired (or fiber) homes get lines. `building.ug` = underground drop.
`serviceTile(S, b) → [x, y]`: the street tile its drop comes from. `nodeAccess(S, n) → [x, y]`: street tile
where cable leaves a node. Our cable connects 4-adjacent (and diagonal-road) dist tiles: use `streetNeighbors`.
Old saves are migrated on load (wired = had lines; cable laid along streets back to the nodes).

**Wiring**: `sim.act('wire', {ids} | {path})` (path = dragged tiles; homes beside them) plans street cable from the
nearest point of our network (BFS along streets) plus drops, and queues one *wiring job* project. Cost per tile
from `DIST` in config.js; the auto rule (`rules.autoConnect = 'auto'`) orders jobs itself with +30%.
`sim.estimate('wire', …) → {ok, cost, msg, tiles:[[x,y]…] (new street-cable tiles), homes:[ids], dur}` for previews.
`sim.tutorialTarget() → {id, x, y} | null`: a good first home to wire. `act('wire')` returns `{id, ids, homes}` (ids: every
job it queued). **Day one (1984)**: only the old core around Main Street CO is wired (`START_WIRED`: nearest first,
businesses count as closer, ~30% of the served units); the rest of the served town waits for its first drop with a
staggered grace period (`b.waitMo` starts at −6…−18 months) before those homes complain; the CO has ports for the
whole served town.

**Projects** run in queue order, one per line crew, and wait for the projects in `p.after` (ids). A cabinet is
three chained projects: feeder (`kind:'feeder'`) → cabinet (`kind:'cabinet'`) → splice (`kind:'splice'`, the cabinet
serves its area only once spliced; new unwired homes in its area then get a wiring job). Wiring jobs
(`kind:'wire'`) carry `steps`: `[0, tileIndex, code]` cable tile, `[1, buildingId, ug]` drop, applied one by one as
progress passes them (cable appears tile by tile, a home gets dial tone when its drop is done; emits `'wired'`).
`'projectDone'` is emitted for every finished project.

**Pacing.** Project durations are written at the old pace (a year = 180 s at 1×) and `addProject` multiplies them
by `BUILD_TIME_SCALE` (= 0.25), so builds, upgrades, wiring and repairs (`CREWS.repairRatePerCrew` is scaled the
same way) take the same real time as before and 4× less game time.

**Crews** (`src/sim/work.js`). Every crew is a persistent truck slot in `G.crewSlots` (saved; created from
`G.crews` for old saves; hiring adds a slot at the first CO, firing removes a parked one first):
```js
CrewSlot = { slot /* stable id */, kind: 'line'|'repair', state: 'idle'|'drive'|'work'|'return',
  x, y /* tile coords (centre = x, y), where it stands / where its last drive started */,
  projectId /* line crew's project */, targetId, targetType /* repair crew's damaged node|link */,
  route: [[x, y]…] | null /* the current or last drive, tile coords, collinear points dropped */, routeT /* 0..1 */,
  routeLen /* tiles */, dest: {x, y, label} | null, end: [x, y] /* where the job will leave it */ }
```
Each step (`crewStep`): crews whose job finished, was cancelled or was repaired are released where the work
ended; free line crews take ready projects in queue order (nearest free crew to the job; auto-wiring jobs only
after everything else; a crew keeps its job until done); free repair crews spread over damaged nodes/links (most
important first — offices, then whatever has the most customers behind it — then double up); line crews with
nothing to do drive back to the nearest live CO, repair crews to their own yard (round robin over the live COs). A crew first
**drives** to the job site along the streets (BFS over `streetNeighbors`: never through the freeway except at
arterial crossings, over the wash only on road/bridge tiles; short hops onto/off the street at either end) at
`CREWS.driveTilesPerSec` (3 tiles per real second at 1×, i.e. 2160 tiles per game year), then **works**; only
crews on site make progress (`workingProjects`), and repairs only happen where a repair crew is on site
(`events.repairs` caps each item by `S.repairCap(item, dy)`). Moving from step to step inside a job (cable tile to
tile, house to house) is part of the work, not a new drive.

**`sim.workView()`** (cheap, poll per frame). Lists **every** crew (busy, driving, returning, parked), so trucks can
be drawn from it alone; positions are interpolated between sim steps:
```js
{ crews: [{ id /* 'c' + slot, stable */, slot, kind: 'line'|'repair', state: 'idle'|'drive'|'work'|'return',
            projectId /* null unless a line crew has a job */,
            stage /* drive setup cable trench drop feeder build upgrade splice repair | idle return */,
            stageLabel, label, progress /*0..1 of the job*/, x, z /*world, current interpolated position*/,
            heading /*radians, atan2(dz, dx)*/, target: [wx, wz] | null /* on site: pole, house, node centre */,
            targetType, targetId /* also while driving there */, ug /* underground drop */,
            route: [[x, y]…] | null /* tile path of the current/last drive (world = +0.5) */, routeT /*0..1 along route*/,
            dest: { x, z, label } | null /* world coords of where it is heading / last headed */ }],
  plans: [{ projectId, active /* crew on site */, auto, tiles: [[x, y, code]…] /* street cable still to build */, drops: [buildingIds], progress }],
  queued: [{ projectId, label, x, z, kind, blocked }],      // no crew has taken it yet; x,z on the street
  busy: { line, repair },                                   // crews with a job (driving to it or on site)
  idle: { line, repair, depot: {x, z, heading, target} },   // crews parked or heading back; depot = first CO
  rev }                                                    // G._rev.work: crews dispatched/arrived, plans/queue changed
```
Jobs on a link or node that goes away are cancelled (`cancelProjectsFor(S, {linkId|nodeId})` in actions.js; also
called from `events.removeLink` through `S.cancelProjectsFor`). A wiring order bigger than `DIST.maxHomesPerJob`
homes becomes several jobs (up to `DIST.maxJobsPerOrder`), each waiting for the ones it hangs cable off.
New rev counters: `G._rev.plant` (power or street cable or drops changed), `G._rev.work` (projects added/removed/stepped).

**God mode** (`G.god`, `G.godOpts {instant, noDisasters}`; `newGame({god:true})` or `act('god', {op:'enable'})`):
`act('god', {op})` with op `cash {amount}`, `crews {line, repair}`, `finish`, `repair`, `disaster {kind: quake fire
flood wind heat psps tower fault}`, `opt {key, value}`, `wireAll`. `sim.fastForward(year, {autopilot, budgetMs})
→ {done, year}`: call repeatedly (e.g. once per frame) until done; `autopilot` uses `src/sim/autopilot.js` (the same
scripted engineer as `tools/bot.mjs`) to build on the way, otherwise alerts take their default answer. Emits `'fastforward'`.

**UI additions**: `src/ui/tutorial.js` (coach card; progress in `G.flags.tutorial`: an object while running,
then `'done'` or `'skipped'`), `src/ui/god.js` (god panel, fast-forward overlay), `ui.startNew(seed, mode, {god, tutorial})`,
`ui.replayTutorial()`, `ui.god.toggle()`. Wire tool = build-menu item `wire` (hotkey L).
Route Cable = build-menu item `route` (tool `'route'`, hotkey K): waypoints → `estimate/act('wireRoute', {route})`,
readout card + loop labels in `src/ui/toolcards.js`; Enter / double-click builds, Backspace undoes, Esc clears.
Service Area = item `tract` (tool `'tract'`): hover `sim.tractAt` + `estimate('addTract')`, click adds/removes,
`ok:false` options open the chooser card (`cabinetHand` switches to the cabinet place tool limited to the tract).
Crew card: `ui.select({type: 'crew', id: slot})` (inspector renders `sim.workView().crews`, `src/ui/crews.js`;
calls `renderer.setCrewFocus(slot|null)` and picks trucks with `renderer.pickCrew` / `pick().crew` when present);
the HUD Crews cell opens the crew list (`ui.crewList`).

**Renderer additions**: `renderer.setPreview({ wire: { tiles, homes }, ok, label })` (wire-tool preview), `src/render/poles.js` (power poles/lines, street cable, drops, planned routes),
`src/render/crews.js` (crew trucks + progress bars), `r.worldToScreen(x, y, z) → {x, y} | null`, `r.groundH(x, z)`.

## Routing, tracts, power grid and local ISPs (sim-routing: FIX_PLAN N4 N5 N6 N10 N11 N16, B8 B15 B19)

Modules: `src/sim/routing.js` (street distance fields, loop length, hand-drawn wiring routes, tract actions,
flow legs), `src/sim/areas.js` (tracts, `inArea`), `src/sim/isps.js` (local ISPs), `src/sim/plant.js` (power
grid ties, freeway rule). They register their actions from `actions.js` (`registerSimRouting(ACTIONS)`).
Constants: `POWER_GRID`, `LOOP`, `ROUTE`, `TRACTS`, `ISPS` at the end of `config.js`.

**Street graph** (`streetNeighbors`): local + arterial tiles, 4-connected, diagonal steps only along the
diagonal boulevard, plus **overpass crossings**: a freeway tile counts only where an *arterial* continues on
both sides (`isCrossing`). Local streets end at the freeway; our cable (`G.dist`/`G.fdist`) is never on a
freeway tile except a crossing (old saves are cleaned on load). `poleSpot` of a crossing is on the edge of the
overpass deck. Distances: 10 per straight step, 14 per diagonal (`streetField(S, tile)` → Uint16Array in tenths
of a tile, 65535 = unreachable; cached on the map). `streetPathTiles(S, a, b)` → shortest street path.

**Power grid (N10/B8)**: `computePower` derives `S.power` as before (streets beside buildings / node curbs),
then poles every arterial run inside the unlocked area that has power anywhere (fed in from the map edge),
then ties every remaining island to the grid along the cheapest street path (arterials preferred; streets at
the map edge count as fed — rural hill roads come in over the hills). Ties into an underground-power
subdivision run underground on its local streets (a riser/pad-mount is wherever a code-1 tile meets a code-2
tile). Power lines (never our cable) may **span the freeway** from a street end to the street straight across:
`S.powerSpans = [[tileA, tileB], …]` — the renderer should draw a conductor between the two `poleSpot`s (these
tiles are not street-graph neighbours). Everything not derived from buildings (node curbs, arterial runs,
ties, spans) is kept in `G.grid = {tileIndex: 1|2}` and `G.gridSpans` (saved), so poles stay up when the node
that needed them is demolished. `S.powerStats = {before, after}`: islands before/after the ties (after = 1
unless a street island is cut off from everything). `powerComponents(M, P, spans)` counts components.

**Loop length (N5)**: `b.loopKft` = drop (`LOOP.dropKft`) + distance along *our built cable* from the home's
service tile to the serving node's access tile (wired homes; fiber homes along `G.fdist`) or the shortest
street path (unwired homes) + feeder length for passive cross-connects (`nodeOffsetKft`). Cable trees
(`cableTree(S, node, fiber)`) refresh every `LOOP.cableBatch` new cable tiles. Auto wiring (`planWire`) lays
cable along the shortest street path toward the home's serving node until it meets cable that is already on
a short route there; when a CO or copper cabinet goes into service (`tieIn`) its crew re-terminates the wired
homes of its area on it (cable along the shortest street paths). Homes no street connects get a clear
"No street connects…" error — cable is never run across yards.

**Hand-drawn wiring routes (N4)**: `act('wire', {route})` ≡ `act('wireRoute', {route, ids?, auto?})`.
`route` = waypoints `[[x, y], …]` the player clicked/dragged (each snapped to the street: the tile, a clicked
building's service tile, or a 4-neighbour); consecutive waypoints are joined by the shortest street path. The
expanded route must touch our network (built cable, a pending job's cable → dependency, or a live copper
node's access tile). Every unwired home whose drop comes off a route tile gets a drop (only `ids` if given);
homes too far for a dial tone are skipped. `estimate`/`act` return
```js
{ ok, cost, msg, tiles: [[x,y]…] /* new cable */, path: [[x,y]…] /* full expanded route */, homes: [ids],
  dur, lenKft /* new cable */, loops: [{id, kft, reachKft, ok /* kft ≤ reach */, coiled, dialTone, est, nodeId}],
  breakdown: {cable /* on power poles */, poles /* own poles */, trench, drops} }
```
On failure (`Off the street…`, `Gap: no street connects…`, `Start the route at your street cable…`,
`Beyond reach…`, outside the unlocked area) `ok:false` with the specific `msg` and the partial `path` (draw it
red). Loops are measured along the cable the homes will actually be on (built + pending + this route). The job
is an ordinary wiring project (`kind:'wire'`, `route:true`), cable laid outward from the network.

**Tracts and service areas (N6)**: `M.tracts = [{id, x0, y0, x1, y1, cx, cy}]` (superblocks between the
arterials, split at the freeway; `M.tractId` Int16Array per tile, −1 on arterials/freeway),
`sim.tractAt(x, y) → tract | null`, `sim.tractInfo(tract, nodeId?) → {id, rect, homes, units, worstKft,
reachKft, lots, unreachable, coiled}`. A CO's or cabinet's area = `node.rect` ∪ `node.tracts` (saved);
**every serving-membership check uses `inArea(S, node, x, y)`** (areas.js); `areaBounds(S, node)` is the
bounding box. `setRect` still works. Inspect results for COs/cabinets add `tracts: [ids]`.
Where areas overlap, a home's serving node is the covering copper cabinet with the smallest area, else the
nearest covering CO — unless that loop is out of reach, in which case the covering node with the clearest loop
wins (`assignServing`), so a cabinet set beside noisy homes picks them up.
- `act('addTract', {id, tract})` (or `{id, x, y}`): ok when the worst loop (street path from the node to the
  tract's far homes, or its lots while empty) is within `reachFor(node)`; `estimate` returns `tract` info.
  Beyond reach → `{ok:false, msg, tract, options}`, options in order:
  `{kind:'power', label, action:'upgradeNode', args:{id: co, what:'power'}, cost, covers, steps, totalCost,
  enabled}` only when some available loop-power tier reaches the worst loop (`covers` = the next tier does;
  otherwise the label says how far short the next tier is and how many upgrades reach it); `{kind:'coils', …args:{id, what:'coils', arg:true}}` if `rules.allowCoils`
  is 'yes' and coils would cover it (they block DSL later); always `{kind:'cabinet', label:'Needs a cabinet:
  place one automatically', action:'addTract', args:{id, tract, via:'cabinet'}, cost, cabinet, site}` and
  `{kind:'cabinetHand', label:'Place the cabinet yourself', tool:'cabinet', cabinet, tract}`.
- `act('addTract', {id, tract, via:'cabinet'})`: auto-sites a cabinet in the tract via `buildCabinet`
  (cross-connect if the CO's loop power reaches through it, else DLC; FTTN from 2006); its area is the tract
  (`buildCabinet {…, tract}` sizes, prices and sets the area from the tract, so the estimate is the charge).
- `act('removeTract', {id, tract})`.
- On a fiber hub, `addTract` charges the fiber pass and OLT ports for the homes it adds (returns `{units, oltPorts}`),
  queues a `tractPass` job that adds the tract and lays the fiber when done, and limits the hub's whole area to its
  `maxRect` span (a refusal carries a `fiberHub` option). `removeTract` hands the tract's ports back (`node.tractPorts`).
- `sim.load(json)` is atomic: it validates first and, on any failure, returns false with the running game untouched.
- `sim.fastForward` plays the autopilot once per month across calls and applies the autopilot's rules only while it
  steps (`autopilotRules`), so `G.rules` is always the player's between calls.

**Flows ride the cables (N11/B15)**: `sim.sampleFlows(n)` items keep `path` (the flattened legs) and add
`legs: [{kind: 'drop'|'dist'|'link', pts: [[x,y]…], ug, nodeId, linkId?}]` from the building outward: the drop
(building centre → service tile), the street cable along the actual route to the serving node (split into
aerial/underground runs, last point = node centre; fiber homes ride `G.fdist`), then each feeder/trunk path up
to the CO and on (`coLeg` = number of legs up to the CO; blocked flows stop there). Local calls append the other
home's legs reversed; rival dial-up calls go to the ISP's CO and down its legs. `sim.legsOf(buildingId)` and
`routing.legsOf / upLegs / flattenLegs / reverseLegs` are exported; `sim.routeOf(id)` = flattened legs.

**Local ISPs (N16)**: nodes `{type:'isp', x, y, name, bId /* building */, weight, lines, want, co /* serving CO
id */, backhaul /* link id */, needMbps}` on downtown commercial buildings (renderer draws nothing extra; the
building is there). `G.comp.rivalIsps` (events.js yearly) sets how many are in business: they open from 1991
and close as dial-up fades. Rival dial-up calls (traffic.js) terminate on their PRI lines instead of the long-
distance trunks: interoffice load between the caller's CO and the ISP's CO; blocking on their lines counts
only when our ports left them short. Monthly (`ispMonthly`, called from economy.js): PRI channels sized for the
busy-hour peak take CO line ports (homes first; `_portsFull` triggers the ports rule), revenue
`rev.isps = channels × PRICES.rivalTrunkPerCh (+ meet-me transit)`, `rev.ispBackhaul`. When their modem data
exceeds `ISPS.ownMbps` they order backhaul: alert with `act('ispBackhaul', {id})` (auto with the trunks
rule) — a link ISP → serving CO (T1s, T3, OC-3 or 10GE by need) upgraded like any link (`upgradeLink`;
the trunk rule auto-upgrades it when saturated). `views.inspect` delegates `isp` nodes to `ispInspect`.

## Renderer API (`createRenderer(canvas, sim)`)
```js
r.frame(dtSeconds)                     // draw; rebuild instance buffers when G._rev changes
r.resize()
r.setLayer(layerId)                    // 'none' | LAYERS ids
r.pick(clientX, clientY) → {x, y, building, node, link, wx, wy, crew} | null  // crew: slot of a truck under the cursor (checked first), else null
r.pickCrew(clientX, clientY) → slot | null   // screen-space pick against the drawn trucks (radius ~0.45 tile, 14–40 px)
r.setCrewFocus(slot | null)            // highlight a truck (ring), its remaining route on the road, a pin at its destination
r.crewFocus                            // the focused slot (getter)
r.crewPosition(slot) → {x, y, z, heading} | null  // where the truck is drawn (world), e.g. to fly the camera there
r.setPreview(p | null)                 // {rect?, path?, point?, ok: bool, label?}
r.setSelection({type, id} | null)      // highlight + show serving rect
r.focus(x, y, zoom?)                   // fly camera to tile
r.setToolActive(bool)                  // true: left-drag no longer pans
r.openInterior(nodeId, containerEl) / r.closeInterior()
r.shake(intensity)                     // camera shake (quakes)
```
Controls: wheel zoom, right-drag pan, middle-drag rotate (also Q/E), R/F tilt, WASD/arrow pan,
left-drag pans when no tool is active.

### Crew trucks (`render/crews.js`)
Animated from `sim.workView().crews` alone (one vehicle per crew `slot`, stable; no hand-off between crews,
no pathfinding of its own):
* **Driving** (`state` drive/return): the truck follows the sim's `route` at `routeT` (track = route tiles
  with the right-hand lane offset baked in and rounded corners; distances on the centre line so routeT maps
  1:1). Speed is the sim's (`CREWS.driveTilesPerSec` × game speed); when it lags (folding the boom first) it
  catches up at ≤1.6× that. A new route that starts more than 2.5 tiles from the truck, or a sim position it
  cannot reach along the street, is a **fade out / fade in**, never a slide across lots. Heights from
  `groundH` (bridge and overpass decks); a wheel over the sunken lanes or the open channel takes the height
  under the truck, and a truck on such a tile (a short hop to a cross-country job) is hidden.
* **On site** (`state` work): parks on the street tile of the job, right-hand side, the work (`target`) on the
  kerb side, slid along the street (±0.42) so the bucket reaches; each new step of a job is a short drive
  (≤3.2 tiles, straight along the street) or a fade. Bucket truck: boom folded on the road; at a pole job the
  bucket rises to the communications space at `poleSpot`; for an aerial drop first to the pole top, then
  (after `DROP_HOLD`) down to the house attachment (same point the drop wire ends at in `poles.js`); the boom
  is clamped to its length (it aims as far as it reaches). Underground work: trencher; node build: crane;
  repairs: service truck.
* **Idle**: parks in a yard space near its CO: spaces are both curbs of straight, drivable street tiles found
  by a BFS (`canDrive`) from the CO access tile (no intersections, decks or the access tile), nearest first,
  one truck per curb per tile (spacing 1 tile ≥ truck length); returning trucks drive into their space.
* Progress bars (one instanced mesh, with the queued-project markers) only for `state === 'work'`.
* `crews.stats` `{ms, viewMs, vehicles}`: update cost (EMA, ms) without / of the workView call.

### Ground surface, roads and structures (`render/terrain.js`)
* **`terrain.groundH(x, z)`** (alias `terrain.surfaceH`, exposed as `r.groundH(x, z)`) — world height of the
  *visible surface* at a world point: wash-bridge decks (street level), overpass decks (street level,
  interpolated between the two approaches), the sunken freeway lanes (`FREEWAY.surfaceH`, −0.85), the
  channel's concrete profile, else the terrain. Anything that stands on or drives over the ground (poles,
  cable, crews, particles, previews, streetlights) must use it. `terrain.terrainH(x, z)` is the mesh under
  decks and the channel; `terrain.tileBase(x, y, foot)` places buildings.
* **`isDrivable(M, x, y)` / `canDrive(M, x0, y0, x1, y1)`** (exported from `render/terrain.js`; also
  `terrain.isDrivable(x, y)`, `terrain.canDrive(...)`, `r.isDrivable`, `r.canDrive`) — a vehicle may be on
  local/arterial tiles and on freeway tiles only where `M.overpass` carries an arterial; overpass steps
  must be straight through (north-south); diagonal steps only along a diagonal road (neither orthogonal
  tile drivable). The freeway lanes are never drivable (crews don't use the freeway).
  `terrain.underFreeway(x, z)`: point over the sunken lanes (cable there is in conduit, not drawn).
* The freeway is a cut: retaining walls (culvert headwalls where the channel passes under), sound walls
  where streets dead-end, median barrier, overpass decks with railings and a pier. The channel dips to
  `CHANNEL.dipFloorH` near the cut and is clipped there. Channel tiles get a 4×4 terrain sub-grid carved
  just under the concrete. Geometry numbers live in `config.js` (`CHANNEL`, `FREEWAY`).
* Plant (`poles.js`): power conductors only between two real poles; across the freeway only along an
  overpass deck (overpass crossings with power get a pole on the deck edge, which also carries our aerial
  cable and feeders) or as one of the sim's `S.powerSpans` (freeway/wash spans; drawn only when both ends
  are poles). Aerial cable never spans the sunken lanes, nor ends at a tile without a support; no own
  poles in the channel. Riser poles (transformer + conduit) where overhead power feeds an underground street.
* **Wire geometry is shared with the traffic particles** (`render/wirepath.js`): every wire is emitted
  through the same `seg` / `span` (sag) / `ground` (draped, deck-aware `groundH`) calls into either a
  line buffer (drawn) or a `WirePath` polyline. `poles.legPath(leg, out)` turns a flow's `drop` / `dist`
  leg into the drawn drop / street cable / lead-in (risers and trench included);
  `network.linkPoly(linkId)` is each link's drawn wire as a polyline (built while drawing it);
  `legToWorld(leg, out, poles, network, terrain)` dispatches. `particles.js` rides those polylines
  (simplified within 0.025 units, ring pool of x, y, z, distance, flag; underground runs dim, conduit under
  the freeway hidden, drops slower); blocked flows stop at their CO leg (`coLeg`) where the wire meets the
  CO wall, and flash there.
* Trunk/feeder/backhaul links (`network.js`) are screen-widened quads, ~2–3 device px by tier
  (`linkWidthPx`), one draw call; street cable and drops stay 1-px lines. `pick()` marches from above the
  tallest object and measures links along the ray at each wire's drawn height.
* World rebuild (`disposeWorld`): every part's `dispose()` (fx unsubscribes from `sim.on('disaster')`;
  `Inst.dispose()` frees its geometry), then all geometry and materials left in the world group.

## UI API (`createUI(root, sim, renderer)`)
`ui.frame(dt)` — refresh HUD (throttled), handle tool state. UI owns all input on the canvas
(left click/drag for tools), keyboard shortcuts, panels, modals, tooltips, title & game-over screens.

## Visual language
* Voice calls: **dots** (warm yellow). Dial-up: **blue triangles**. DSL/FTTN/FTTP: **diamonds** with a
  purple→magenta gradient by data volume/speed. Blocked call: red flash. Colour-blind palette in `PALETTE.cb`.
* Layers (Cities: Skylines style): world desaturates to grey; the layer's subject is coloured.
* Central Offices: boxy buildings with fake windows; interior cutaway changes by era.
