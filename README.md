# ☎ Party Line: Traffic Engineer

A Mini Metro-style network builder about running a small independent phone company in a booming Southern California suburb, from **January 1984 to December 2025**.

You start with one crossbar Central Office and a copper toll trunk to the National Telco. You have a **universal service obligation**: everyone who wants a line must get one. Over the next 42 years the map pulls out, the suburb sprawls, dial-up floods your switches, the cable company shows up with DOCSIS, fiber gets cheap enough to rip and replace, cell towers want backhaul (then steal your customers), and the ground shakes, burns and floods.

**Win:** survive to 2025. Lifetime uptime of **99.9%** wins (A), **99.99%** is a bonus (S), **five nines** is S+.
**Score:** total data your network moved. Every call is at least 64 kbit/s.

## Play

No build step and no dependencies. Serve the folder and open it in a browser:

```bash
npm start
```

Then open http://localhost:8080. (Any static server works. Opening `index.html` straight from disk won't, because browsers block ES modules on `file://`.)

### Controls

| | |
|---|---|
| <kbd>C</kbd> / <kbd>B</kbd> / <kbd>L</kbd> | Place a Central Office / Cabinet / Long Loop (auto-connects to the nearest parent) |
| <kbd>R</kbd> | Run cable: click two sites. <kbd>F</kbd> flips the bend. Toggle Copper/Fiber in the toolbar |
| <kbd>X</kbd> | Demolish (click twice) |
| <kbd>V</kbd> / <kbd>Esc</kbd> | Select / cancel |
| <kbd>Space</kbd>, <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> | Pause, speeds |
| Wheel, right-drag, <kbd>H</kbd> | Zoom, pan, fit the map |
| <kbd>O</kbd> | Cycle overlays (service blocks, hazards, load, satisfaction, cable TV) |

The game autosaves every year and when you close the tab. Use the ☰ menu to save, load or start over.

## How it works

### Plant
- **Service areas are rectangular blocks**, not radii: a CO serves a 9×9 block, a Cabinet 5×5, a Long Loop 3×3.
- **Runs are octilinear** (45°/90° only), Mini Metro style. Feeders connect cabinets and loops to a CO. Trunks connect COs to each other and to the Toll Point. Backhaul goes to cell sites, transit links to ISPs.
- **Long Loops** are the cheap way to reach a straggler. They are noisy: modems hate them, and they never get DSL.
- **Passive cabinets** are clear only within your CO's **power reach** (7 → 11 → 15 tiles as you upgrade the CO power plant). Past that, the lines are noisy unless you install **load coils**. Coils clear voice but **permanently block DSL** on every line through that run, until you retrench it as fiber.
- Each CO needs **line ports** (USO: held orders become complaints after 4 months) and **switch concurrency**. Crossbar switches handle about 12% of lines at once; dial-up's hours-long calls blow past that. Erlang-B decides how many callers hear a busy signal.
- Trunk runs and the **toll trunk** at the Toll Point carry everything that leaves town: copper → T1 → T3 → fiber, with optics refreshes as lasers improve.

### Eras (abridged)
| Year | What changes |
|---|---|
| 1984 | Divestiture. Crossbar switches, copper, T1 |
| 1985 | First AMPS cell site wants a backhaul circuit |
| 1986 | Digital switches; very expensive fiber |
| 1987 | A teenager opens a BBS in your town |
| 1991 | Commercial Internet: modem banks (run your own dial-up ISP), Meet-Me Room (sell transit), ISPs appear |
| 1994 | America goes Online: switch and trunk overload |
| 1996 | Telecom Act: CLECs lease your loops (local-loop unbundling) |
| 1999 | Cable launches DOCSIS. DSLAMs (ADSL) |
| 2001 | BPON fiber-to-the-premises. Dot-com crash kills ISPs and transit prices |
| 2004 | VoIP and softswitches; cable bundles phone service |
| 2005 | FTTN/VDSL. The state PUC decides whether FTTN (and maybe FTTP) must be shared |
| 2007 | GPON |
| 2010 | 4G backhaul needs hundreds of Mbps |
| 2012 | ShakeAlert sensors (grant + less quake damage) |
| 2015 | CAF-II rural broadband money, with a 2022 audit that may or may not notice you didn't deliver |
| 2016 | XGS-PON |
| 2019 | 5G needs fiber; fixed-wireless competes; PSPS power shutoffs |
| 2020 | Pandemic traffic spike |

### Fiber vs. FTTN
- **FTTP** (per CO or fiber-fed cabinet block): needs an OLT at the CO. It builds over 10 months with the cost spread monthly. Copper keeps running, and costing, until you **retire** it. PON speed per home is limited by the OLT generation's split. BPON falls behind by the mid-2010s, GPON by the 2020s.
- **FTTN**: put a VDSL node in a fiber-fed cabinet. Cheaper up front, but it's powered (needs batteries), the copper keeps corroding, and the state may force you to share it.
- **ONTs** die in a blackout without battery backup. Copper is line-powered from the CO; fiber isn't.

### Disasters
Real-history quakes (Whittier Narrows, Landers, Northridge, Hector Mine, Chino Hills, La Habra, Ridgecrest), Santa Ana fire seasons, El Niño floods, the 2000–01 rolling blackouts, PSPS shutoffs from 2019, plus random backhoes. Faults, fire hills and the flood plain show on the **Hazards** overlay. Red-flag and storm warnings arrive a month ahead. Mitigations: seismic hardening, flood sealing, generators, cabinet batteries, ONT batteries, burying runs, and **rings** (a second path to the Toll Point reroutes around a cut).

### Customers, the regulator, the bondholders
- Each block of homes tracks satisfaction, and the reasons for it: held orders, busy signals, all-circuits-busy, modem busy, outages, noisy lines, crackling old copper, slow internet, rural neglect. Low satisfaction produces complaints.
- After 1996 customers have choices: cable broadband, cable VoIP, wireless substitution (strongest where you are hated), and fixed wireless after 2019. Price and advertising matter.
- Complaints build **regulator heat**. Over the threshold you get a docket: sign a **consent decree** (invest the money in the cited area within 18 months) or **pay the fine** (a strike).
- **Three strikes**, or three months insolvent, puts you under **bondholder control**: 14% debt, a monthly capex cap, 25% pricier upgrades, no ads and no new loans. Pay them back and the bank offers a cheap upgrade loan. Fail again under the bondholders and you lose the franchise.

## Code layout

```
index.html, styles.css   UI shell
src/config.js            every tuning number and era curve
src/world.js             terrain, hazard zones, suburb growth
src/network.js           nodes, octilinear runs, blocks, routing to the Toll Point
src/sim.js               the monthly step: service assignment, market share, Erlang-B traffic, availability, money
src/events.js            timeline, disasters, ISPs/cell sites, regulator, bondholders
src/actions.js           everything the player can do (shared by the UI and the bot)
src/render.js, ui.js     canvas renderer and DOM UI
src/main.js              game loop
tools/bot.js             a heuristic autoplayer used for tests and balance runs
```

The simulation is pure and headless (no DOM), seeded and deterministic, and saves round-trip through JSON.

```bash
npm test          # unit + full-game balance tests (Node 20+)
npm run sim 42    # watch the bot play seed 42, year by year
```
