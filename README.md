# Party Line: Traffic Engineer

A browser telecom-network builder, 1984 → 2025. You run a small independent phone company in a
growing Southern California suburb. Keep the phones ringing, keep calls connecting — and everyone who
wants a line must get one.

**Play:** open `party-line.html` in a modern browser. It's a single self-contained file (Three.js is
bundled in, so it works offline).

**Windows 2000 edition:** `party-line-win2000.html` is the same game in a classic desktop shell:
a window with title bar, menus (File, Game, View, Network, Help) and status bar, desktop icons, and a
taskbar with a Start menu and a tray clock on game time. Panels become dialogs, alerts become message
boxes, notifications become balloon tips. Every icon is drawn for this game; no Microsoft artwork is used.
Shell shortcuts: Alt+letter opens a menu, F2 new game, Ctrl+S save, Alt+F4 close; minimizing pauses.

## The loop
Watch traffic at the **busy hour** → spot overloads and complaints → build or upgrade → pay for it → repeat.

- **Dots** are phone calls, **blue triangles** are dial-up sessions, **magenta diamonds** are broadband
  (brighter = faster). Red flashes are busy signals.
- **Wiring:** every home needs a drop wire from your network. Pick Wire Homes, click a home or drag along a
  street: a line crew strings cable along the power company's poles (or underground) and drops a wire to each
  home. You plan, the crew installs; crews are limited, so hire more when the queue grows. After the tutorial,
  keep wiring by hand (base price) or let engineering do it (Rules → "Crews wire new customers", +30%).
- Survive to the end of 2025. Your score is the data your network moved × your reliability grade:
  99.9% wins, 99.99% is a bonus, 99.999% ("five nines") is S+.

## Controls
| | |
|---|---|
| Wheel | zoom |
| Right-drag / WASD / arrows | pan |
| Middle-drag / Q E | rotate |
| R / F | tilt (it's fully 3D) |
| Space | pause · Z X C = 1× 3× 9× |
| 1–7 | layers: normal, copper, fiber/backhaul, power/battery, satisfaction, traffic, hazards |
| L | Wire Homes tool: click a home, or drag along a street |
| Esc | cancel tool / close panel |
| Ctrl+Shift+G | god mode panel (testing: jump to any era, money, crews, disasters) |

New game options: **Tutorial** (wire your first home and watch the crew), **Sandbox** (no fines, money tap) and
**God mode** (testing: jump to any era with or without an autopilot building the network, add money and crews,
instant builds, trigger disasters).

One day on the clock is one month: 00:00 → 23:59 is a calendar month, so a year is 12 days. A month takes
60 s at 1× (a year 12 minutes; 4 min at 3×, 80 s at 9×, about 27 s at 27×). Crews keep a brisk real-time pace:
you watch the trucks drive the streets and the cable go up. Disasters, fines and line saturation auto-pause the game.

## Development
```bash
npm install
```
```bash
node build.mjs            # → party-line.html and party-line-win2000.html
```
```bash
node tools/bot.mjs 2026   # a scripted player runs the whole 1984–2025 game headless (balancing)
```
```bash
node tools/actions-test.mjs   # exercises every player action across the eras
```

Architecture and the sim/renderer/UI contract: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
Design notes on the original pitch: [`docs/PITCH_ANALYSIS.md`](docs/PITCH_ANALYSIS.md).
What's been built, why, and what's open: [`docs/PROGRESS.md`](docs/PROGRESS.md).
All tunable numbers (tech timeline, prices, demand curves, glossary) live in `src/config.js`.
