// Outside plant: the power company's poles, our street (distribution) cable and drops.
// Pure helpers (no DOM, no THREE). The renderer may call poleSpot()/powerAt() to place geometry
// so that poles, cables and crew trucks all agree on where things are.
//
// Tile codes in G.dist (our copper street cable, keyed by tile index):
//   1 aerial on the power company's poles   2 aerial on our own poles (no power poles there)
//   3 underground in a joint trench (underground-power subdivision)   4 underground, our own trench
// G.fdist[i] = 1: fiber street cable (passed by a fiber hub).
// S.power[i]: 0 no power on this road tile, 1 power poles, 2 underground power.
import { ROAD, START_YEAR, POWER, DIST, curveAt } from '../config.js';
import { hash01 } from './economy.js';

export const DIST_AERIAL = 1, DIST_OWNPOLE = 2, DIST_JOINT = 3, DIST_TRENCH = 4;
export const isUgCode = c => c === DIST_JOINT || c === DIST_TRENCH;

const isStreet = (M, x, y) => { if (!M.inb(x, y)) return false; const r = M.road[M.idx(x, y)]; return r === ROAD.LOCAL || r === ROAD.ARTERIAL; };

// ---------- power company ----------
// Does this building's block get underground power? Old town (built before the game) is all poles;
// later development rolls the dice per superblock against a share that grows with the year it went up.
export function buildingPowerStyle(S, b) {
  if (b.kind === 'rural' || b.built <= START_YEAR + 0.001) return 1;
  const bx = Math.floor((b.x - 10) / 20), by = Math.floor((b.y - 10) / 20);
  const u = hash01((bx + 17) * 7919 + (by + 23) * 104729 + (S.state.seedNum % 9973));
  return u < curveAt(POWER.ugShare, b.built) ? 2 : 1;
}

// Recompute which road tiles carry power (poles or underground). Returns true if anything changed.
export function computePower(S) {
  const G = S.state, M = S.map, W = M.W, H = M.H;
  const P = new Uint8Array(W * H);
  for (const b of G.buildings) {
    const style = buildingPowerStyle(S, b);
    const f = b.foot || 1;
    for (let y = b.y - 1; y <= b.y + f; y++) for (let x = b.x - 1; x <= b.x + f; x++) {
      if (!isStreet(M, x, y)) continue;
      const i = M.idx(x, y);
      const s = M.road[i] === ROAD.ARTERIAL ? 1 : style;
      P[i] = P[i] === 1 ? 1 : s; // once poles are up on a street they stay
    }
  }
  // nodes need power too (COs, powered cabinets): the poles reach their curb
  for (const n of G.nodes) {
    if (n.type === 'hub') continue;
    const f = n.type === 'co' ? 2 : 1;
    for (let y = n.y - 1; y <= n.y + f; y++) for (let x = n.x - 1; x <= n.x + f; x++) if (isStreet(M, x, y) && !P[M.idx(x, y)]) P[M.idx(x, y)] = 1;
  }
  const old = S.power;
  let changed = !old || old.length !== P.length;
  if (!changed) for (let i = 0; i < P.length; i++) if (P[i] !== old[i]) { changed = true; break; }
  S.power = P;
  if (changed) { G._rev.plant = (G._rev.plant || 0) + 1; }
  return changed;
}
export const powerAt = (S, x, y) => (S.power && S.map.inb(x, y)) ? S.power[S.map.idx(x, y)] : 0;

// ---------- where the pole for a road tile stands (world coords, tile units) ----------
// Poles stand on the sidewalk at the edge of the road tile, on one side of the street chosen
// per street (so a pole line stays on one side for a whole block). Intersections get a corner pole.
const SIDE_E = 0.055;
function sideHash(k) { return hash01(k * 2654435761 >>> 0) < 0.5 ? 0 : 1; }
function hSide(M, x, y) { // E-W street through (x, y): 0 north sidewalk, 1 south
  const art = M.road[M.idx(x, y)] === ROAD.ARTERIAL && (isStreet(M, x - 1, y) || isStreet(M, x + 1, y)) && (M.road[M.idx(Math.max(0, x - 1), y)] === ROAD.ARTERIAL || M.road[M.idx(Math.min(M.W - 1, x + 1), y)] === ROAD.ARTERIAL);
  return sideHash(art ? 50000 + y : y * 13 + Math.floor((x - 10) / 20) * 977 + 7);
}
function vSide(M, x, y) { // N-S street through (x, y): 0 west sidewalk, 1 east
  const art = M.road[M.idx(x, y)] === ROAD.ARTERIAL && (M.road[M.idx(x, Math.max(0, y - 1))] === ROAD.ARTERIAL || M.road[M.idx(x, Math.min(M.H - 1, y + 1))] === ROAD.ARTERIAL);
  return sideHash(art ? 90000 + x : x * 17 + Math.floor((y - 10) / 20) * 1301 + 3);
}
export function poleSpot(M, x, y) {
  if (!isStreet(M, x, y)) return [x + 0.5, y + 0.5];
  const e = SIDE_E;
  const E = isStreet(M, x + 1, y), Wn = isStreet(M, x - 1, y), N = isStreet(M, x, y - 1), Sd = isStreet(M, x, y + 1);
  const hz = E || Wn, vt = N || Sd;
  if (hz && vt) {
    // corner pole: the E-W street's side and the N-S street's side
    const hx = Wn ? x - 1 : x + 1, vy = N ? y - 1 : y + 1;
    const hs = hSide(M, hx, y), vs = vSide(M, x, vy);
    // the corner of an intersection tile has no sidewalk when streets continue past it:
    // step onto the sidewalk of the neighbouring street tile instead
    if (vs ? isStreet(M, x + 1, y) : isStreet(M, x - 1, y)) return [x + (vs ? 1 + e : -e), y + (hs ? 1 - e : e)];
    if (hs ? isStreet(M, x, y + 1) : isStreet(M, x, y - 1)) return [x + (vs ? 1 - e : e), y + (hs ? 1 + e : -e)];
    return [x + (vs ? 1 - e : e), y + (hs ? 1 - e : e)];
  }
  if (hz) {
    let s = hSide(M, x, y);
    if (s === 0 && isStreet(M, x, y - 1)) s = 1; else if (s === 1 && isStreet(M, x, y + 1)) s = 0;
    return [x + 0.5, y + (s ? 1 - e : e)];
  }
  if (vt) {
    let s = vSide(M, x, y);
    if (s === 0 && isStreet(M, x - 1, y)) s = 1; else if (s === 1 && isStreet(M, x + 1, y)) s = 0;
    return [x + (s ? 1 - e : e), y + 0.5];
  }
  // diagonal boulevard or isolated tile: stand beside the road toward open ground
  for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) if (!isStreet(M, x + dx, y + dy)) return [x + 0.5 + dx * (0.5 - e), y + 0.5 + dy * (0.5 - e)];
  return [x + 0.5, y + 0.5];
}

// ---------- the road graph used for street cable ----------
// 4-neighbours on streets; diagonal steps only along diagonal roads (both orthogonal tiles not street).
const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
// a freeway tile where an arterial passes under/over it (street on both sides within two tiles)
function isCrossing(M, x, y) {
  if (!M.inb(x, y) || M.road[M.idx(x, y)] !== ROAD.FREEWAY) return false;
  return (isStreet(M, x, y - 1) || isStreet(M, x, y - 2)) && (isStreet(M, x, y + 1) || isStreet(M, x, y + 2));
}
const isGraph = (M, x, y) => isStreet(M, x, y) || isCrossing(M, x, y);
export function streetNeighbors(M, x, y, out) {
  out.length = 0;
  for (let k = 0; k < 8; k++) {
    const dx = D8[k][0], dy = D8[k][1], nx = x + dx, ny = y + dy;
    if (!isGraph(M, nx, ny)) continue;
    if (dx && dy && isCrossing(M, nx, ny)) continue;
    if (dx && dy && (isStreet(M, x + dx, y) || isStreet(M, x, y + dy))) continue;
    out.push(ny * M.W + nx);
  }
  return out;
}

// The road tile a building's drop comes from: its frontage street, else any adjacent street.
export function serviceTile(S, b) {
  const M = S.map, f = b.foot || 1;
  const cands = [];
  for (let k = 0; k < f; k++) {
    cands.push([b.x + k, b.y - 1, 0], [b.x + f, b.y + k, 1], [b.x + k, b.y + f, 2], [b.x - 1, b.y + k, 3]);
  }
  let best = null, bs = -1;
  for (const [x, y, d] of cands) {
    if (!isStreet(M, x, y)) continue;
    const s = (d === (b.face & 3) ? 10 : 0) + (M.road[M.idx(x, y)] === ROAD.LOCAL ? 2 : 1);
    if (s > bs) { bs = s; best = [x, y]; }
  }
  if (!best) for (const [x, y] of [[b.x - 1, b.y - 1], [b.x + f, b.y - 1], [b.x - 1, b.y + f], [b.x + f, b.y + f]]) if (isStreet(M, x, y)) { best = [x, y]; break; }
  return best;
}

// Where cable leaves a node: the nearest street tile (a cabinet on the curb is its own access).
export function nodeAccess(S, n) {
  S._access = S._access || new Map();
  const c = S._access.get(n.id);
  if (c) return c;
  const M = S.map, f = n.type === 'co' || n.type === 'hub' ? 2 : 1;
  let best = null, bd = Infinity;
  const cx = n.x + f / 2 - 0.5, cy = n.y + f / 2 - 0.5;
  for (let r = 0; r <= 4 && !best; r++) {
    for (let y = n.y - r; y <= n.y + f - 1 + r; y++) for (let x = n.x - r; x <= n.x + f - 1 + r; x++) {
      if (!isStreet(M, x, y)) continue;
      const d = Math.abs(x - cx) + Math.abs(y - cy);
      if (d < bd) { bd = d; best = [x, y]; }
    }
  }
  const res = best || [n.x, n.y];
  S._access.set(n.id, res);
  return res;
}

// ---------- planning a wiring job ----------
// Code for a new street-cable tile given the power there and the build-style rule.
export function distCodeFor(S, i, ugRule) {
  const p = S.power ? S.power[i] : 0;
  if (p === 2) return DIST_JOINT;
  if (ugRule) return DIST_TRENCH;
  return p === 1 ? DIST_AERIAL : DIST_OWNPOLE;
}
export function tileCost(code) {
  return code === DIST_AERIAL ? DIST.aerialPerTile : code === DIST_OWNPOLE ? DIST.ownPolePerTile : code === DIST_JOINT ? DIST.jointTrenchPerTile : DIST.trenchPerTile;
}
export const tileDur = code => isUgCode(code) ? DIST.durTrenchTile : DIST.durAerialTile;

// Tiles that already count as "our network" for routing: built street cable, node access tiles of live
// copper nodes, plus tiles other pending jobs will build (→ dependency on that job).
function networkTargets(S) {
  const G = S.state, M = S.map;
  const t = new Map(); // tile index → 0 (built) or pending project id
  for (const k in G.dist) t.set(+k, 0);
  for (const n of G.nodes) {
    if (n.constructing && n.type !== 'cab') continue;
    if (n.type === 'co' || (n.type === 'cab' && n.kind !== 'fdh')) { const a = nodeAccess(S, n); t.set(M.idx(a[0], a[1]), 0); }
  }
  for (const p of G.projects) if (p.kind === 'wire') for (const s of p.steps) if (s[0] === 0 && !t.has(s[1])) t.set(s[1], p.id);
  return t;
}

// BFS over streets from a start tile to the nearest tile in `targets` or `extra` (Set). Returns tile path
// from the hit tile (exclusive) out to start (inclusive), i.e. in build order, plus the hit's pending id.
function bfsToNetwork(S, start, targets, extra, limit = 6000) {
  const M = S.map;
  const si = start[1] * M.W + start[0];
  if (targets.has(si) || extra.has(si)) return { tiles: [], dep: targets.get(si) || 0 };
  const prev = new Map([[si, -1]]);
  const q = [si]; const nb = [];
  for (let h = 0; h < q.length && h < limit; h++) {
    const c = q[h];
    streetNeighbors(M, c % M.W, (c / M.W) | 0, nb);
    for (const n of nb) {
      if (prev.has(n)) continue;
      prev.set(n, c);
      if (targets.has(n) || extra.has(n)) {
        const tiles = [];
        for (let k = c; k !== -1; k = prev.get(k)) tiles.push(k);
        return { tiles, dep: targets.get(n) || 0 };
      }
      q.push(n);
    }
  }
  return null;
}

// Plan street cable + drops for buildings. Returns {steps, cost, dur, homes, tiles, after, msg} or {error}.
// steps: [0, tileIndex, code] cable tile, [1, buildingId, ug] drop.
export function planWire(S, bs, opts = {}) {
  const G = S.state, M = S.map;
  const ug = G.rules.buildStyle === 'underground';
  const targets = networkTargets(S);
  const planned = new Set();
  const steps = [], after = new Set();
  let cost = 0, dur = DIST.durSetup, tilesNew = 0, dropCost = 0;
  const left = bs.map(b => ({ b, st: serviceTile(S, b) })).filter(o => o.st);
  if (!left.length) return { error: 'No street next to that building' };
  const homes = [];
  // greedy: always wire the home closest to the (growing) network next
  while (left.length) {
    let bestK = -1, bestR = null;
    for (let k = 0; k < left.length; k++) {
      const r = bfsToNetwork(S, left[k].st, targets, planned, 14000);
      if (r && (!bestR || r.tiles.length < bestR.tiles.length)) { bestR = r; bestK = k; if (!r.tiles.length) break; }
    }
    if (bestK < 0) {
      // no street connects to our network: run cable cross-country from the serving node (own poles / trench)
      const o = left.shift();
      const n = S.nodeById.get(o.b.cnode);
      if (!n) continue;
      const a = nodeAccess(S, n);
      const tiles = straightTiles(a, o.st).map(([x, y]) => M.idx(x, y));
      for (const i of tiles) if (!targets.has(i) && !planned.has(i)) { const c = distCodeFor(S, i, ug); steps.push([0, i, c]); planned.add(i); cost += tileCost(c); dur += tileDur(c); tilesNew++; }
      pushDrop(o);
      continue;
    }
    const o = left.splice(bestK, 1)[0];
    if (bestR.dep) after.add(bestR.dep);
    for (const i of bestR.tiles) {
      if (planned.has(i) || targets.has(i)) continue;
      const c = distCodeFor(S, i, ug);
      steps.push([0, i, c]); planned.add(i); cost += tileCost(c); dur += tileDur(c); tilesNew++;
    }
    pushDrop(o);
  }
  function pushDrop(o) {
    const si = M.idx(o.st[0], o.st[1]);
    const dug = ug || (S.power && S.power[si] === 2) || isUgCode(G.dist[si] || 0) ? 1 : 0;
    steps.push([1, o.b.id, dug]);
    cost += dug ? DIST.dropUG : DIST.dropAerial; dropCost += dug ? DIST.dropUG : DIST.dropAerial;
    dur += dug ? DIST.durDropUG : DIST.durDropAerial;
    homes.push(o.b.id);
  }
  if (opts.auto) { cost *= 1 + DIST.autoPremium; dropCost *= 1 + DIST.autoPremium; }
  const tiles = steps.filter(s => s[0] === 0).map(s => [s[1] % M.W, (s[1] / M.W) | 0]);
  return { steps, cost: Math.round(cost), dropCost: Math.round(dropCost), dur, homes, tiles, tilesNew, after: [...after] };
}

// unit-step tiles from a to b (8-connected line), inclusive of both ends
export function straightTiles(a, b) {
  const out = [];
  let [x, y] = a;
  out.push([x, y]);
  let g = 0;
  while ((x !== b[0] || y !== b[1]) && g++ < 400) { x += Math.sign(b[0] - x); y += Math.sign(b[1] - y); out.push([x, y]); }
  return out;
}

// ---------- day one: the old town already has cable on the poles ----------
// Multi-source BFS from live copper nodes over streets; each wired building's service tile walks back
// along BFS parents, marking street cable until it meets existing cable.
export function prewire(S, bs) {
  const G = S.state, M = S.map;
  G.dist = G.dist || {};
  const prev = new Map(); const q = [];
  for (const n of G.nodes) {
    if (!(n.type === 'co' || (n.type === 'cab' && n.kind !== 'fdh')) || n.constructing) continue;
    const a = nodeAccess(S, n); const i = M.idx(a[0], a[1]);
    if (!prev.has(i)) { prev.set(i, -1); q.push(i); G.dist[i] = G.dist[i] || distCodeFor(S, i, false); }
  }
  const nb = [];
  for (let h = 0; h < q.length; h++) {
    const c = q[h];
    streetNeighbors(M, c % M.W, (c / M.W) | 0, nb);
    for (const n of nb) if (!prev.has(n)) { prev.set(n, c); q.push(n); }
  }
  for (const b of bs) {
    const st = serviceTile(S, b);
    if (!st) continue;
    let i = M.idx(st[0], st[1]);
    if (!prev.has(i)) continue;
    for (let g = 0; i !== -1 && g < 2000; g++) {
      if (G.dist[i]) break;
      G.dist[i] = distCodeFor(S, i, false);
      i = prev.get(i);
    }
  }
  G._rev.plant = (G._rev.plant || 0) + 1;
}

// Fiber street cable passes every home in a fiber hub's area (visual + layer).
export function fiberPass(S, n) {
  const G = S.state, M = S.map;
  G.fdist = G.fdist || {};
  for (const b of G.buildings) {
    if (b.x < n.rect.x0 || b.x > n.rect.x1 || b.y < n.rect.y0 || b.y > n.rect.y1) continue;
    const st = serviceTile(S, b);
    if (st) G.fdist[M.idx(st[0], st[1])] = 1;
  }
  // connect the hub's access tile to the passed tiles along streets
  const a = nodeAccess(S, n); G.fdist[M.idx(a[0], a[1])] = 1;
  G._rev.plant = (G._rev.plant || 0) + 1;
}

// Street-cable route from a building to its serving node (tile centres), or null if not on our cable.
export function distRoute(S, b, n) {
  const G = S.state, M = S.map;
  if (!b.wired || !n) return null;
  const st = serviceTile(S, b);
  if (!st) return null;
  const tree = distTree(S, n);
  let i = M.idx(st[0], st[1]);
  if (!tree.has(i)) return null;
  const pts = [];
  for (let g = 0; i !== -1 && g < 600; g++) { pts.push([i % M.W, (i / M.W) | 0]); i = tree.get(i); }
  return pts;
}
// BFS parents over built street cable from a node's access tile (cached, refreshed in batches)
function distTree(S, n) {
  const G = S.state, M = S.map;
  S._distTrees = S._distTrees || new Map();
  const key = (G._rev.network || 0) * 1000 + Math.floor((G._rev.plant || 0) / 20);
  const c = S._distTrees.get(n.id);
  if (c && c.key === key) return c.tree;
  const a = nodeAccess(S, n), root = M.idx(a[0], a[1]);
  const tree = new Map([[root, -1]]);
  const q = [root]; const nb = [];
  for (let h = 0; h < q.length && h < 20000; h++) {
    const cur = q[h];
    streetNeighbors(M, cur % M.W, (cur / M.W) | 0, nb);
    for (const k of nb) if (!tree.has(k) && G.dist[k]) { tree.set(k, cur); q.push(k); }
  }
  S._distTrees.set(n.id, { key, tree });
  return tree;
}

// When a CO or copper cabinet goes into service its crew ties it into our street cable:
// street cable along the streets from its access tile to the nearest cable (part of the build).
export function tieIn(S, n) {
  const G = S.state, M = S.map;
  if (!(n.type === 'co' || (n.type === 'cab' && n.kind !== 'fdh'))) return;
  const a = nodeAccess(S, n), ai = M.idx(a[0], a[1]);
  if (!G.dist[ai]) G.dist[ai] = distCodeFor(S, ai, G.rules.buildStyle === 'underground');
  // is there cable within reach? walk streets toward it (only through tiles inside the node's area)
  const prev = new Map([[ai, -1]]), q = [ai], nb = [];
  const r = n.rect;
  for (let h = 0; h < q.length && h < 4000; h++) {
    const c = q[h];
    streetNeighbors(M, c % M.W, (c / M.W) | 0, nb);
    for (const k of nb) {
      if (prev.has(k)) continue;
      const kx = k % M.W, ky = (k / M.W) | 0;
      if (r && (kx < r.x0 - 2 || kx > r.x1 + 2 || ky < r.y0 - 2 || ky > r.y1 + 2)) continue;
      prev.set(k, c);
      if (G.dist[k]) {
        for (let i = c; i !== -1 && i !== ai; i = prev.get(i)) if (!G.dist[i]) G.dist[i] = distCodeFor(S, i, G.rules.buildStyle === 'underground');
        G._rev.plant = (G._rev.plant || 0) + 1;
        return;
      }
      q.push(k);
    }
  }
  G._rev.plant = (G._rev.plant || 0) + 1;
}
