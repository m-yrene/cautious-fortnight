# Fix plan — audit + owner playtest notes (2026-12-04)

Two lists: **bugs** found by auditing the code (most severe first), then **changes** from the owner's
playtest notes. Each item has an id that the progress note and commits refer to.

## A. Bugs (audit), most severe first

| id | sev | area | bug |
|---|---|---|---|
| B1 | high | sim `economy.js` | Non-capex spending is charged twice at month end (crew hire/fire, R&D, drops, paid fines, storm prep, broken decree, USF clawback): `net = R - (C - capexCash)` only adds back construction. A paid fine is deducted twice in every regime. |
| B2 | high | sim `events.js` | USF audits never retire: every past bid re-rolls a 40% audit each year forever, each audit counts every short USF home on the map (×N bids), adds a strike, and the speed target keeps rising. One 1998 bid drew clawbacks + strikes in 2003, 2005, 2011. |
| B3 | high | sim `index.js` | Clock state (`acc`, `lastMonth`, `lastYearInt`) is not reset on `load`/`newGame`: every reload re-runs `yearly()` mid-year (extra USF roll, tower contract strike, cable curve jump); a second New Game or a load runs `monthly()` twice. |
| B4 | high | render `terrain.js` | Bridge decks over the wash are drawn at +0.06 but `groundH()` returns the sunken channel (−0.5…−0.9): trucks, cones, particles, poles, cable, streetlights and previews sink under the bridge. |
| B5 | high | render `terrain.js` / `mapgen.js` | The concrete channel is drawn ~2× wider (±2.3) than the wash tiles (±1.1): houses, trees and lots sit on the channel walls; 116 of 166 "bridge" decks are ordinary streets beside the channel turned into raised slabs. |
| B6 | med-high | render / mapgen | Freeway crosses every arterial at grade: median and lane paint run through the crossing, trucks cross the median and get on/off anywhere, local streets dead-end into it, no overpass despite routing assuming one. |
| B7 | med | render `crews.js` | Crew trucks drive off-road (link paths cross lots and the wash), down into the channel, teleport (no route found / > 90 tiles / short hops drawn straight), and move up to 54 tiles/s — every trip takes ~2 s regardless of length. |
| B8 | med | sim `plant.js` | Power poles form isolated islands (45 separate components by 2010, most ≤ 12 tiles, often 3–4 tiles from the nearest line); arterials get poles only beside buildings (1192 of 2055 in 2010); gaps price our cable as own-pole; curb poles vanish monthly when a node is removed. |
| B9 | med | sim `index.js` save | The save replacer drops building fields equal to 0, including `lot: 0`; after load lot 0 is "free" and `growth()` builds a duplicate building on top. |
| B10 | med | ui `index.js` | Autosave only fires when the in-game year changes; nothing saves on tab close/hide or after building while paused. |
| B11 | med | render `terrain.js` | Diagonal boulevard's half-tile asphalt triangles and curb are painted under houses on the corner tiles (32 buildings by 2010). |
| B12 | med | ui `tutorial.js` | A god jump hides the tutorial but leaves `flags.tutorial` in progress (coach card returns after reload); during the jump the tutorial counts the autopilot's wiring as the player's and sets speed 1× mid-fast-forward. |
| B13 | med | win2000 `shell.js` | Win2000 menus/message boxes ignore the game's modals: game keys pass through a message box, F2 stacks dialogs, Game › Pause can resume the sim behind a required decision card. |
| B14 | med | win2000 `shell.js` | Minimize → F2 → restore unpauses the sim behind the title screen. |
| B15 | med | render `particles.js` / sim `network.js` | Traffic particles run down the street centreline instead of along the cables; fibre homes get an L-shaped path through yards (`routeOf` skips the cable route when `b.fiber`). |
| B16 | med-low | sim `actions.js` | After a load, wiring ignores the switch port limit (`co._portLines` is transient); lines exceed ports permanently. |
| B17 | med-low | sim `actions.js` / `events.js` | Removing or re-parenting a link, demolishing a node under construction, or a tower carrier leaving leaves its feeder/trunk job in the queue, occupying a crew for nothing; demolishing an FDH never returns its OLT ports. |
| B18 | med-low | sim `actions.js` | `estimate()` prices CO/cabinet/link on a straight or L path, `act()` charges the auto-routed path (−8…+4%); brush sizes cabinets on the default rect but gives them the brushed rect. |
| B19 | med-low | sim `plant.js` | Street cable is laid on freeway tiles (own poles standing in the freeway) and the `planWire` fallback runs straight lines of own-pole cable across yards and buildings. |
| B20 | med-low | render `network.js` / `particles.js` | Blocked calls from cabinet-served homes never stop at their CO (CO keyed at `x+0.5`, link paths end at the CO's other tile): the red flash plays at the hub. |
| B21 | med-low | render | Leaks on every new game/load: `fx.js` `sim.on('disaster')` never unsubscribed (keeps the old world alive), instanced model geometries and several materials never disposed. |
| B22 | low-med | win2000 | F2 or Exit on the title with no save writes the placeholder boot world into the save slot. |
| B23 | low-med | ui | Continue with an old/corrupt save gives no feedback (toast goes to a hidden layer). |
| B24 | low | sim | Some spending skips cash/credit checks (crew hiring, storm prep, `spend()` overdraws credit); consent-decree progress counts severance and R&D. |
| B25 | low | sim save | State lost on save/load: `clecFrac` stripped as "derived", transients (`_bbHost`, rival ISP peaks, month install/capex, `_lastYear`), `time.year` rounding can replay a month. |
| B26 | low | win2000 | Tray warning icon never hides (`display` overrides `hidden`); Meta opens the Start menu on every Cmd shortcut. |
| B27 | low | ui `tools.js` | An alert during a wire/brush drag leaves a phantom drag following the cursor. |
| B28 | low | ui | "Resize serving area" toggles the rect tool off when it is already active. |
| B29 | low | ui | Answering a disaster card resumes a game the player had paused. |
| B30 | low | ui `tutorial.js` | "Follow the crew" can never be switched off. |
| B31 | low | ui | Autosave writes 1–2 MB per year crossed during a god fast-forward. |
| B32 | low | sim `views.js` | Company panel "busy crews" counts blocked/queued projects; disagrees with the HUD. |
| B33 | low | ui | New Game overwrites the only save slot without asking. |
| B34 | low | render `crews.js` | Idle trucks at the depot overlap (0.5 spacing, 0.63 long) and can park in yards. |
| B35 | low | render `index.js` | Picking misses tall towers (ray starts at y=7.5) and aerial wires (measured at tile centres). |
| B36 | low | sim misc | `Math.random()` in strike decay (nondeterministic); `oltRoom` ignores its argument; `coilsOff` check never matches (coil removal capitalised); `DIST.maxHomesPerJob` unused (splice caps at 40 silently); port/battery orders ignore pending projects; OLT/LD allow downgrades; god `fault` indexes the wrong array; config comment typo. |

## B. Changes from the owner's playtest notes

| id | area | change |
|---|---|---|
| N1 | sim clock | **One in-game day = one month** (00:00 → 23:59 is a month, so a year is 12 days). Slow the game down: a month takes 60 s at 1× (a year 12 min; 4 min at 3×, 80 s at 9×) and add a 27× speed for the late eras. |
| N2 | sim pacing | Builds, upgrades, wiring and repairs keep their current **real-time** duration (game-time durations shrink by the slowdown), so you watch the map build; crews stay fast. |
| N3 | sim start | **Far fewer homes pre-wired** in 1984: only the old core around Main Street CO. The opening loop is wiring homes; early cash/complaints tuned so that is fun, not a penalty. |
| N4 | sim + ui | **Hand-wire tool**: the player routes street cable tile by tile from our network to homes (and feeders between sites), seeing the route, **loop distance (kft) to the CO and cost** live. Auto routing stays available. |
| N5 | sim | Loop length follows the real cable route (street cable + feeder), not straight-line distance. |
| N6 | sim + ui | **Extend a CO's service area by tract**: click a home tract to include it, no full-map rectangle. Reach is limited by the CO's loop-power tier; upgrade the CO to reach further. Past the max: offer **load coils** (if the rule allows), or say the tract **needs a cabinet** and either place one automatically or let the player hand-place it. |
| N7 | render | Fix road collisions with the rest of the geometry (especially the diagonal boulevard). |
| N8 | render + mapgen | **Grade-separate the freeway** (sunken below grade) with **overpass bridges** carrying the arterials over it; local streets end cleanly at a sound wall. |
| N9 | render | Wash bridges are real decks: trucks, poles, cable and particles stay on them. |
| N10 | sim plant | New tracts' **power lines connect** back along the streets to the existing grid (no floating pole islands). |
| N11 | render + sim | **Calls, dial-up and data particles ride the cables** (drop → pole line → feeder/trunk), not the street. |
| N12 | render | **Bucket truck parks at each house**, bucket rises to the pole, then comes down to run the drop; the boom never stretches beyond reach. |
| N13 | sim + render | **Crews drive at a believable speed** along the streets from job to job (no teleporting); the drive is part of the job. |
| N14 | render + ui | **Click a crew** to see its destination (route drawn on the map) and its project and progress. |
| N15 | render | **Trunk and backhaul lines visibly thicker** (not huge). |
| N16 | sim | **Local ISPs** set up in the downtown corridor, order many lines (PRI/modem lines) as dial-up grows, and order more backhaul when they need it. |
