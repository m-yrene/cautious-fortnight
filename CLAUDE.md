# Working in this repository

Party Line: Traffic Engineer — a browser telecom-network builder (1984–2025). Start with `README.md`,
`docs/ARCHITECTURE.md` (the sim / renderer / UI contract) and `docs/PROGRESS.md` (what's been done and what's open).

## Keep the progress note current
Every pull request that changes the game, the build, the tools or the docs updates `docs/PROGRESS.md` in the same PR:
- add a dated entry at the top of the **Log**: what changed, why, how it was checked, bugs found along the way;
- update **Current state** (sizes, balance result, merged PRs) and **Open work** (mark what's done, add what you found).

## Rules for the code
- Game rules live in `src/sim/` (no DOM, no THREE). The renderer only reads state; the UI only calls sim actions.
- All tunable numbers live in `src/config.js`.
- `party-line.html` and `party-line-win2000.html` are generated: run `node build.mjs`, never edit them by hand.
- The Windows 2000 edition's shell and styles live in `src/win2000/`. A change there must leave
  `party-line.html` byte-identical.
- Before pushing: `node build.mjs`, `node tools/actions-test.mjs`, and for balance changes `node tools/bot.mjs 2026`
  (record the final availability/grade/score in the progress note).
