// Checks for the routing / power-grid / tract / ISP sim (node tools/routing-check.mjs [seed] [year]).
// Runs the autopilot to `year`, then reports powered components (old derivation vs now), loop lengths
// vs Manhattan, freeway cable, a hand-drawn route estimate, a tract addition and the local ISPs.
import { createSim } from '../src/sim/index.js';
import { autopilotMonth, autopilotAlerts } from '../src/sim/autopilot.js';
import { powerComponents, buildingPowerStyle, isCrossing } from '../src/sim/plant.js';
import { ROAD, TILE_KFT } from '../src/config.js';
const seed = process.argv[2] || 'party-line', until = +(process.argv[3] || 2010);
const S = createSim();
S.newGame({ seed });
const G = S.state, M = S.map;
const t0 = Date.now();
let lastM = -1;
const report = (label) => {
  // the old derivation: streets beside buildings and nodes only
  const P = new Uint8Array(M.W * M.H);
  const st = (x, y) => M.inb(x, y) && (M.road[M.idx(x, y)] === ROAD.LOCAL || M.road[M.idx(x, y)] === ROAD.ARTERIAL);
  for (const b of G.buildings) { const f = b.foot || 1; for (let y = b.y - 1; y <= b.y + f; y++) for (let x = b.x - 1; x <= b.x + f; x++) if (st(x, y)) P[M.idx(x, y)] = 1; }
  for (const n of G.nodes) { if (n.type === 'hub' || n.type === 'isp') continue; const f = n.type === 'co' ? 2 : 1; for (let y = n.y - 1; y <= n.y + f; y++) for (let x = n.x - 1; x <= n.x + f; x++) if (st(x, y)) P[M.idx(x, y)] = 1; }
  const old = powerComponents(M, P).sizes.length;
  const now = powerComponents(M, S.power, S.powerSpans);
  let fw = 0, fwPow = 0;
  for (const k in G.dist) { const i = +k; if (M.road[i] === ROAD.FREEWAY && !isCrossing(M, i % M.W, (i / M.W) | 0)) fw++; }
  for (let i = 0; i < S.power.length; i++) if (S.power[i] && M.road[i] === ROAD.FREEWAY && !isCrossing(M, i % M.W, (i / M.W) | 0)) fwPow++;
  let powered = 0; for (const v of S.power) if (v) powered++;
  // loop length vs the old Manhattan estimate
  let n = 0, sumL = 0, sumM = 0, noisy = 0, worse = 0;
  for (const b of G.buildings) {
    if (!b.node || b.fiber) continue;
    const nd = S.nodeById.get(b.node);
    const f = b.foot || 1;
    const man = (Math.abs(b.x + f / 2 - nd.x - 0.5) + Math.abs(b.y + f / 2 - nd.y - 0.5)) * TILE_KFT + 0.1;
    n++; sumL += b.loopKft; sumM += man; if (b.voiceQ < 1) noisy++; if (b.loopKft > man * 1.5) worse++;
  }
  console.log(`${label} ${G.time.year.toFixed(2)} power components: old derivation ${old}, now ${now.sizes.length} (largest ${Math.max(...now.sizes)} of ${powered} tiles; stats ${JSON.stringify(S.powerStats)}); freeway cable tiles ${fw}, freeway power tiles ${fwPow}; grid tiles ${Object.keys(G.grid || {}).length}`);
  console.log(`   loops: ${n} copper homes, mean ${(sumL / n).toFixed(2)} kft along the cable vs ${(sumM / n).toFixed(2)} Manhattan; ${worse} > 1.5x; noisy ${noisy}`);
};
G.time.paused = false;
while (G.time.year < until) {
  autopilotAlerts(S);
  const m = Math.floor(G.time.year * 12);
  if (m !== lastM) { lastM = m; autopilotMonth(S); if (m % 60 === 0) report('  '); }
  S.stepOnce();
}
autopilotAlerts(S);
report('final');
console.log('sim time', Date.now() - t0, 'ms');
// ISPs
const isps = G.nodes.filter(n => n.type === 'isp');
for (const n of isps) { const l = n.backhaul && S.linkById.get(n.backhaul); console.log(`   ISP ${n.name} @${n.x},${n.y} lines ${n.lines}/${n.want} E ${(n._E || 0).toFixed(1)} block ${(n._block || 0).toFixed(3)} need ${n.needMbps.toFixed(2)} Mbps backhaul ${l ? l.tier + 'x' + l.units + ' util ' + (l._load?.peakUtil || 0).toFixed(2) : '-'}`); }
console.log('   rev', JSON.stringify(G.fin.lastMonth.rev));
// tracts
console.log('tracts', M.tracts.length, 'at 80,80', JSON.stringify(S.tractAt(85, 85)));
const co = G.nodes.find(n => n.type === 'co');
let shown = 0;
for (const t of M.tracts) {
  const e = S.estimate('addTract', { id: co.id, tract: t.id });
  if (!e.tract || !e.tract.homes) continue;
  if (shown++ < 6) console.log(`   tract ${t.id} [${t.x0},${t.y0}-${t.x1},${t.y1}] ok=${e.ok} ${e.msg} homes ${e.tract.homes} worst ${e.tract.worstKft} reach ${e.tract.reachKft}${e.options ? ' options: ' + e.options.map(o => o.kind + (o.cost ? ' $' + Math.round(o.cost / 1000) + 'k' : '')).join(', ') : ''}`);
}
// a hand-drawn route: from the first CO's access along the street 12 tiles
const a = S.nodeAccess(co.id);
const route = [a];
for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { let x = a[0], y = a[1], k = 0; while (k < 14 && M.inb(x + dx, y + dy) && M.road[M.idx(x + dx, y + dy)] && M.road[M.idx(x + dx, y + dy)] !== 3) { x += dx; y += dy; k++; } if (k > 6) { route.push([x, y]); break; } }
const e = S.estimate('wire', { route });
console.log('route', JSON.stringify(route), '→', e.ok, e.msg, 'cost', e.cost, 'path', e.path.length, 'new', e.tiles.length, 'homes', e.homes.length, 'loops', JSON.stringify(e.loops.slice(0, 3)), JSON.stringify(e.breakdown));
const bad = S.estimate('wire', { route: [[co.x - 30, co.y - 30], [co.x - 25, co.y - 30]] });
console.log('far route →', bad.ok, bad.msg, 'path', bad.path.length);
// flows ride the cables
const fl = S.sampleFlows(40);
const kinds = {}; for (const f of fl) for (const l of f.legs) kinds[l.kind] = (kinds[l.kind] || 0) + 1;
console.log('flows', fl.length, 'legs by kind', JSON.stringify(kinds), 'example', JSON.stringify(fl[0] && fl[0].legs.map(l => [l.kind, l.pts.length, l.ug])));
const fb = G.buildings.find(b => b.fiber && b.node);
if (fb) console.log('fiber home legs', JSON.stringify(S.legsOf(fb.id).map(l => [l.kind, l.pts.length, l.ug, l.pts[0], l.pts[l.pts.length - 1]])));
const dl = fl.filter(f => f.kind === 'dial');
console.log('dial flows', dl.length, dl.slice(0, 2).map(f => JSON.stringify(f.legs.map(l => l.kind + (l.linkId ? ':' + l.linkId : '')))).join(' | '));
