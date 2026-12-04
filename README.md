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
| Esc | cancel tool / close panel |

Time runs on two clocks: a day passes every 90 s at 1× (for traffic analysis), a year every 3 minutes
(1 minute at 3×, 20 s at 9×). Disasters, fines and line saturation auto-pause the game.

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
