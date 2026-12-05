// Outside plant: the power company's poles, our street (distribution) cable and drops.
// Pure helpers (no DOM, no THREE). The renderer may call poleSpot()/powerAt() to place geometry
// so that poles, cables and crew trucks all agree on where things are.
//
// Tile codes in G.dist (our copper street cable, keyed by tile index):
//   1 aerial on the power company's poles   2 aerial on our own poles (no power poles there)
//   3 underground in a joint trench (underground-power subdivision)   4 underground, our own trench
// G.fdist[i] = 1: fiber street cable (passed by a fiber hub).
// S.power[i]: 0 no power on this road tile, 1 power poles, 2 underground power.
import { ROAD, START_YEAR, POWER, DIST, POWER_GRID, curveAt } from '../config.js';
import { hash01 } from './economy.js';
import { inArea, areaBounds, ensureTracts } from './areas.js';
import { streetField } from './routing.js';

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
// 1. streets beside buildings (and node curbs) get power, as before;
// 2. every arterial run inside the unlocked area that has power anywhere is poled end to end (the
//    feeder comes in from the edge of the map along the arterial, crossing the freeway on the overpass);
// 3. every remaining powered island is tied back to the grid along the cheapest street path (feeders
//    prefer arterials). A tie into an underground-power subdivision runs underground on its local streets
//    (the riser/pad-mount is where a code-1 tile meets a code-2 tile).
// Everything that is not derived from a building (node curbs, arterial runs, ties) is kept in G.grid
// (saved), so poles that went up stay up even when the node that needed them is gone.
// S.powerStats = {before, after}: powered components before and after the ties (≈1 per unlocked region).
export function computePower(S) {
  const G = S.state, M = S.map, W = M.W, H = M.H;
  const P = new Uint8Array(W * H);
  const grid = G.grid || (G.grid = {});
  ensureTracts(M); // M.tracts (areas.js) exists from the first month on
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
  // nodes need power too (COs, powered cabinets): the poles reach their curb (kept in the grid)
  for (const n of G.nodes) {
    if (n.type === 'hub' || n.type === 'isp') continue;
    const f = n.type === 'co' ? 2 : 1;
    for (let y = n.y - 1; y <= n.y + f; y++) for (let x = n.x - 1; x <= n.x + f; x++) {
      if (!isStreet(M, x, y)) continue;
      const i = M.idx(x, y);
      if (!P[i] && !grid[i]) grid[i] = 1;
    }
  }
  for (const k in grid) { const i = +k, c = grid[k]; if (P[i] !== 1) P[i] = c === 1 ? 1 : (P[i] || c); }
  if (!distCleaned.has(G)) { cleanFreewayCable(S); distCleaned.add(G); } // once per game (new or loaded): each has its own state object
  S.powerStats = connectPower(S, P, grid);
  const old = S.power;
  let changed = !old || old.length !== P.length;
  if (!changed) for (let i = 0; i < P.length; i++) if (P[i] !== old[i]) { changed = true; break; }
  S.power = P;
  if (changed) { G._rev.plant = (G._rev.plant || 0) + 1; }
  return changed;
}

// Connected components of powered road tiles (street graph incl. overpass crossings, plus the
// power-line spans over the freeway in `spans` = [[tileA, tileB], ...]).
export function powerComponents(M, P, spans) {
  const N = M.W * M.H, comp = new Int32Array(N).fill(-1), sizes = [];
  const nb = [], q = [];
  const extra = new Map();
  if (spans) for (const [a, b] of spans) { (extra.get(a) || extra.set(a, []).get(a)).push(b); (extra.get(b) || extra.set(b, []).get(b)).push(a); }
  for (let s = 0; s < N; s++) {
    if (!P[s] || comp[s] >= 0) continue;
    const c = sizes.length; let n = 0;
    comp[s] = c; q.length = 0; q.push(s);
    for (let h = 0; h < q.length; h++) {
      const t = q[h]; n++;
      streetNeighbors(M, t % M.W, (t / M.W) | 0, nb);
      for (const j of nb) if (P[j] && comp[j] < 0) { comp[j] = c; q.push(j); }
      const x = extra.get(t);
      if (x) for (const j of x) if (P[j] && comp[j] < 0) { comp[j] = c; q.push(j); }
    }
    sizes.push(n);
  }
  return { comp, sizes };
}

function connectPower(S, P, grid) {
  const G = S.state, M = S.map, W = M.W, N = W * M.H, U = G.unlocked;
  // --- arterial runs inside the unlocked area: poled end to end once any tile of the run has power
  const art = (x, y) => M.inb(x, y) && (M.road[M.idx(x, y)] === ROAD.ARTERIAL || isCrossing(M, x, y));
  const inU = (x, y) => x >= U.x0 && x <= U.x1 && y >= U.y0 && y <= U.y1;
  const fill = (tiles) => {
    if (tiles.length < 3 || !tiles.some(i => P[i])) return;
    for (const i of tiles) if (P[i] !== 1) { P[i] = 1; grid[i] = 1; }
  };
  const run = (x, y, dx, dy) => { const t = []; while (art(x, y) && inU(x, y)) { t.push(M.idx(x, y)); x += dx; y += dy; } return t; };
  for (let y = U.y0; y <= U.y1; y++) for (let x = U.x0; x <= U.x1; x++) {
    if (!art(x, y)) continue;
    // start of a horizontal / vertical run (the previous tile in that direction is not part of it)
    if (!(art(x - 1, y) && inU(x - 1, y)) && art(x + 1, y)) fill(run(x, y, 1, 0));
    if (!(art(x, y - 1) && inU(x, y - 1)) && art(x, y + 1)) fill(run(x, y, 0, 1));
    // the diagonal boulevard: diagonal steps with no road on either orthogonal tile
    for (const dx of [1, -1]) {
      const diag = (ax, ay) => art(ax, ay) && art(ax + dx, ay + 1) && inU(ax + dx, ay + 1) && !isStreet(M, ax + dx, ay) && !isStreet(M, ax, ay + 1);
      if (!diag(x, y) || diag(x - dx, y - 1)) continue;
      const t = []; let ax = x, ay = y;
      for (;;) { t.push(M.idx(ax, ay)); if (!diag(ax, ay)) break; ax += dx; ay += 1; }
      fill(t);
    }
  }
  // --- tie every island back to the grid along the cheapest street path. The grid = the largest
  // component plus every street at the map edge (lines come in over the hills along the roads).
  // Power lines (not our cable) may also span the freeway or the wash from a street end to the street across.
  const spans = G.gridSpans || (G.gridSpans = []);
  S.powerSpans = spans;
  const { comp, sizes } = powerComponents(M, P, spans);
  const before = sizes.length; // islands after the arterial runs, before the ties
  if (sizes.length <= 1) return { before, after: sizes.length };
  let root = 0; for (let c = 1; c < sizes.length; c++) if (sizes[c] > sizes[root]) root = c;
  const merged = new Uint8Array(sizes.length); merged[root] = 1;
  const members = sizes.map(() => []);
  for (let i = 0; i < N; i++) if (comp[i] >= 0) members[comp[i]].push(i);
  // an underground-power subdivision (all its tiles code 2): the tie runs underground on its local streets
  const ugComp = members.map(m => m.every(i => P[i] === 2));
  const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  const heap = new Heap();
  const seed = (i) => { dist[i] = 0; prev[i] = -1; heap.push(i, 0); };
  for (const i of members[root]) seed(i);
  for (let t = 0; t < W; t++) for (const [x, y] of [[t, 0], [t, M.H - 1], [0, t], [W - 1, t]]) if (M.inb(x, y) && isStreet(M, x, y)) { const i = M.idx(x, y); if (comp[i] >= 0 && !merged[comp[i]]) { merged[comp[i]] = 1; for (const j of members[comp[i]]) seed(j); } else if (comp[i] < 0) seed(i); }
  let left = 0; for (let c = 0; c < sizes.length; c++) if (!merged[c]) left++;
  const nb = [], jumps = [];
  let guard = 0;
  while (heap.size && left > 0 && guard++ < 800000) {
    const [c, d] = heap.pop();
    if (d > dist[c]) continue;
    const cc = comp[c];
    if (cc >= 0 && !merged[cc]) {
      // reached a new island: string the feeder back along prev to the grid
      const code = ugComp[cc] ? 2 : 1;
      for (let k = c, p = prev[c]; p !== -1; k = p, p = prev[p]) {
        if (!P[p]) { const v = M.road[p] === ROAD.LOCAL ? code : 1; P[p] = v; grid[p] = v; }
        if (!adjacent(W, k, p)) spans.push([p, k]); // a span over the freeway
      }
      for (let k = prev[c]; k !== -1;) { const nk = prev[k]; seed(k); k = nk; }
      merged[cc] = 1; left--;
      for (const i of members[cc]) seed(i);
      continue;
    }
    const cx = c % W, cy = (c / W) | 0;
    streetNeighbors(M, cx, cy, nb);
    freewayJumps(M, cx, cy, jumps);
    for (let q = 0; q < nb.length + jumps.length; q++) {
      const j = q < nb.length ? nb[q] : jumps[q - nb.length];
      const r = M.road[j];
      let w = q >= nb.length ? POWER_GRID.costSpan : r === ROAD.ARTERIAL ? POWER_GRID.costArterial : r === ROAD.LOCAL ? POWER_GRID.costLocal : POWER_GRID.costCrossing;
      if (!inU(j % W, (j / W) | 0)) w *= POWER_GRID.outsideMult;
      const nd = d + (P[j] ? 0.01 : w);
      if (nd < dist[j]) { dist[j] = nd; prev[j] = c; heap.push(j, nd); }
    }
  }
  return { before, after: 1 + left }; // islands nothing reaches stay apart
}
const adjacent = (W, a, b) => Math.abs((a % W) - (b % W)) <= 1 && Math.abs(((a / W) | 0) - ((b / W) | 0)) <= 1;
// Power-line spans over the freeway or the flood channel: from a street tile whose neighbour is freeway
// (not an overpass) or wash to the first street tile straight across (within POWER_GRID.spanMax tiles).
const gap = (M, i) => (M.road[i] === ROAD.FREEWAY && !isCrossing(M, i % M.W, (i / M.W) | 0)) || (!M.road[i] && M.terrain[i] === 2);
function freewayJumps(M, x, y, out) {
  out.length = 0;
  if (!isStreet(M, x, y)) return out;
  for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
    if (!M.inb(x + dx, y + dy) || !gap(M, M.idx(x + dx, y + dy))) continue;
    for (let k = 2; k <= POWER_GRID.spanMax; k++) {
      const nx = x + dx * k, ny = y + dy * k;
      if (!M.inb(nx, ny)) break;
      const i = M.idx(nx, ny);
      if (gap(M, i)) continue;
      if (isStreet(M, nx, ny)) out.push(i);
      break;
    }
  }
  return out;
}

// Street cable must never sit in the freeway lanes (old saves; only overpass crossings carry it).
// Cleaned once per state object, so every loaded game is checked (not just the first one a sim instance sees).
const distCleaned = new WeakSet();
function cleanFreewayCable(S) {
  const G = S.state, M = S.map;
  for (const D of [G.dist, G.fdist]) if (D) for (const k in D) {
    const i = +k, x = i % M.W, y = (i / M.W) | 0;
    if (M.road[i] === ROAD.FREEWAY && !isCrossing(M, x, y)) delete D[k];
  }
}

// small binary min-heap of (key, priority); pop() → [key, priority]
export class Heap {
  constructor() { this.k = []; this.p = []; }
  get size() { return this.k.length; }
  push(k, p) {
    const K = this.k, P = this.p; K.push(k); P.push(p);
    let i = K.length - 1;
    while (i > 0) { const j = (i - 1) >> 1; if (P[j] <= P[i]) break; const tk = K[i]; K[i] = K[j]; K[j] = tk; const tp = P[i]; P[i] = P[j]; P[j] = tp; i = j; }
  }
  pop() {
    const K = this.k, P = this.p, top = K[0], tp = P[0], lk = K.pop(), lp = P.pop();
    if (K.length) {
      K[0] = lk; P[0] = lp; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < K.length && P[l] < P[m]) m = l;
        if (r < K.length && P[r] < P[m]) m = r;
        if (m === i) break;
        const tk = K[i]; K[i] = K[m]; K[m] = tk; const t2 = P[i]; P[i] = P[m]; P[m] = t2; i = m;
      }
    }
    return [top, tp];
  }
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
  // overpass over the freeway: the pole line rides the bridge deck's edge (never in the freeway lanes)
  if (isCrossing(M, x, y)) { let ay = y - 1; while (!isStreet(M, x, ay) && ay > y - 3) ay--; const s = vSide(M, x, ay); return [x + (s ? 1 - SIDE_E : SIDE_E), y + 0.5]; }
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
// a freeway tile an arterial crosses on an overpass: the arterial continues on both sides (within two
// tiles). Local streets end at the freeway (sound wall): they never cross it.
const isArt = (M, x, y) => M.inb(x, y) && M.road[M.idx(x, y)] === ROAD.ARTERIAL;
export function isCrossing(M, x, y) {
  if (!M.inb(x, y) || M.road[M.idx(x, y)] !== ROAD.FREEWAY) return false;
  return (isArt(M, x, y - 1) || isArt(M, x, y - 2)) && (isArt(M, x, y + 1) || isArt(M, x, y + 2));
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
// copper nodes, plus tiles other pending jobs will build (→ dependency on that job). A cabinet that is
// still being built (or not yet spliced) counts too, but as pending: cable planned from it waits for the
// last of its feeder → set → splice jobs, so no home gets a dial tone off a cabinet with no path to the CO
// (demolishing the cabinet cancels the jobs waiting on it, see actions.js demolish).
export function networkTargets(S) {
  const G = S.state, M = S.map;
  const t = new Map(); // tile index → 0 (built) or pending project id
  for (const k in G.dist) t.set(+k, 0);
  for (const n of G.nodes) {
    if (!(n.type === 'co' || (n.type === 'cab' && n.kind !== 'fdh'))) continue;
    if (n.constructing && n.type !== 'cab') continue;
    const a = nodeAccess(S, n), i = M.idx(a[0], a[1]);
    if (n.type === 'cab' && (n.constructing || n.spliced === false)) {
      if (t.has(i)) continue; // real cable already runs past its curb
      let dep = 0;
      for (const p of G.projects) if (p.apply && p.apply.id === n.id && (p.apply.t === 'node' || p.apply.t === 'splice')) dep = p.id;
      if (dep) t.set(i, dep); else if (!n.constructing) t.set(i, 0);
      continue;
    }
    t.set(i, 0);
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

// Walk from a home's service tile toward its serving node along the shortest street path (descending the
// node's street distance field) until the walk meets cable that is itself on a short route to the node
// (cable depth within 15% + 2 tiles of the street distance), a tile this plan already lays, or the node.
// Returns {tiles (build order), dep} or null when no street connects the home to its node.
function towardNode(S, o, targets, planned) {
  const M = S.map, W = M.W;
  const n = o.b.cnode != null ? S.nodeById.get(o.b.cnode) : null;
  if (!n) return null;
  const a = nodeAccess(S, n), ai = a[1] * W + a[0];
  const f = streetField(S, ai);
  let i = o.st[1] * W + o.st[0];
  if (f[i] === 65535) return null;
  const depth = cableTree(S, n).depth;
  const tiles = [], nb = [];
  let dep = 0;
  for (let g = 0; g < 2000; g++) {
    if (planned.has(i) || i === ai) break;
    if (targets.has(i)) {
      const t = targets.get(i);
      if (t) { dep = t; break; }
      const d = depth.get(i);
      if (d !== undefined && d <= f[i] * 1.15 + 20) break;
    } else tiles.push(i);
    streetNeighbors(M, i % W, (i / W) | 0, nb);
    let best = -1, bv = f[i];
    for (const k of nb) if (f[k] < bv) { bv = f[k]; best = k; }
    if (best < 0) return null;
    i = best;
  }
  return { tiles: tiles.reverse(), dep };
}

// Plan street cable + drops for buildings. Returns {steps, cost, dur, homes, tiles, after, skipped} or {error}.
// steps: [0, tileIndex, code] cable tile, [1, buildingId, ug] drop. Cable follows the shortest street path
// toward each home's serving node (so loops stay short, see towardNode), else the nearest cable. It only
// ever follows the streets (and arterial overpasses): a home no street connects is skipped.
export function planWire(S, bs, opts = {}) {
  const G = S.state, M = S.map;
  const ug = G.rules.buildStyle === 'underground';
  const targets = networkTargets(S);
  const planned = new Set();
  const steps = [], after = new Set();
  let cost = 0, dur = DIST.durSetup, tilesNew = 0, dropCost = 0;
  const left = bs.map(b => ({ b, st: serviceTile(S, b) })).filter(o => o.st);
  if (!left.length) return { error: 'No street next to that building' };
  const homes = [], skipped = [];
  // greedy: always wire the home closest to the (growing) network next
  while (left.length) {
    let bestK = -1, bestR = null;
    for (let k = 0; k < left.length; k++) {
      const r = towardNode(S, left[k], targets, planned) || bfsToNetwork(S, left[k].st, targets, planned, 14000);
      if (r && (!bestR || r.tiles.length < bestR.tiles.length)) { bestR = r; bestK = k; if (!r.tiles.length) break; }
    }
    if (bestK < 0) { for (const o of left) skipped.push(o.b.id); break; }
    const o = left.splice(bestK, 1)[0];
    if (bestR.dep) after.add(bestR.dep);
    for (const i of bestR.tiles) {
      if (planned.has(i) || targets.has(i)) continue;
      const c = distCodeFor(S, i, ug);
      steps.push([0, i, c]); planned.add(i); cost += tileCost(c); dur += tileDur(c); tilesNew++;
    }
    pushDrop(o);
  }
  if (!homes.length) return { error: 'No street connects that building to your cable (crews only run cable along the streets)' };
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
  return { steps, cost: Math.round(cost), dropCost: Math.round(dropCost), dur, homes, tiles, tilesNew, after: [...after], skipped };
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

// Fiber street cable passes every home in a fiber hub's area: from the hub's access tile along the
// streets (shortest-path tree) to every service tile in the area (visual, layer and particle route).
export function fiberPass(S, n) {
  const G = S.state, M = S.map;
  G.fdist = G.fdist || {};
  const a = nodeAccess(S, n), ai = M.idx(a[0], a[1]);
  G.fdist[ai] = 1;
  const want = new Set();
  for (const b of G.buildings) {
    if (!inArea(S, n, b.x, b.y)) continue;
    const st = serviceTile(S, b);
    if (st) want.add(M.idx(st[0], st[1]));
  }
  const r = areaBounds(S, n), m = 4;
  const prev = new Map([[ai, -1]]), q = [ai], nb = [];
  for (let h = 0; h < q.length && want.size; h++) {
    const c = q[h];
    if (want.has(c)) { for (let i = c; i !== -1 && !G.fdist[i]; i = prev.get(i)) G.fdist[i] = 1; G.fdist[c] = 1; want.delete(c); }
    streetNeighbors(M, c % M.W, (c / M.W) | 0, nb);
    for (const k of nb) {
      if (prev.has(k)) continue;
      const kx = k % M.W, ky = (k / M.W) | 0;
      if (kx < r.x0 - m || kx > r.x1 + m || ky < r.y0 - m || ky > r.y1 + m) continue;
      prev.set(k, c); q.push(k);
    }
  }
  for (const i of want) G.fdist[i] = 1; // homes no street reaches inside the area: still passed
  G._rev.plant = (G._rev.plant || 0) + 1;
}

// ---------- routes along our cable ----------
// Shortest-path tree over built cable (G.dist, or G.fdist for fiber) from a node's access tile.
// Weights: 10 per orthogonal step, 14 per diagonal (boulevard); depth in those units (÷10 = tiles).
// Cached per node; refreshed when the cable grows by LOOP.cableBatch tiles (S._cableBatch, set by
// assignServing) or the node's area changes. Restricted to the node's area plus a margin.
export function cableTree(S, n, fiber = false) {
  const G = S.state, M = S.map, W = M.W;
  const D = fiber ? (G.fdist || {}) : (G.dist || {});
  S._distTrees = S._distTrees || new Map();
  const r = areaBounds(S, n), mg = 16;
  const key = (fiber ? 'f' : 'c') + (fiber ? S._fiberBatch : S._cableBatch) + '|' + r.x0 + ',' + r.y0 + ',' + r.x1 + ',' + r.y1;
  const ck = (fiber ? 'f' : 'c') + n.id;
  const c = S._distTrees.get(ck);
  if (c && c.key === key) return c;
  const a = nodeAccess(S, n), root = M.idx(a[0], a[1]);
  const prev = new Map([[root, -1]]), depth = new Map([[root, 0]]);
  const heap = new Heap(); heap.push(root, 0);
  const nb = [];
  while (heap.size) {
    const [cur, d] = heap.pop();
    if (d > depth.get(cur)) continue;
    const cx = cur % W, cy = (cur / W) | 0;
    streetNeighbors(M, cx, cy, nb);
    for (const k of nb) {
      if (!D[k]) continue;
      const kx = k % W, ky = (k / W) | 0;
      if (kx < r.x0 - mg || kx > r.x1 + mg || ky < r.y0 - mg || ky > r.y1 + mg) continue;
      const nd = d + (kx !== cx && ky !== cy ? 14 : 10);
      const od = depth.get(k);
      if (od === undefined || nd < od) { depth.set(k, nd); prev.set(k, cur); heap.push(k, nd); }
    }
  }
  const res = { key, prev, depth };
  S._distTrees.set(ck, res);
  return res;
}

// Street-cable route from a building to its serving node (tile centres, service tile → access tile),
// or null if the building is not on our cable. Fiber homes follow the fiber street cable (G.fdist).
export function distRoute(S, b, n) {
  const M = S.map;
  if (!n || !(b.wired || b.fiber)) return null;
  const st = serviceTile(S, b);
  if (!st) return null;
  const tree = cableTree(S, n, !!b.fiber).prev;
  let i = M.idx(st[0], st[1]);
  if (!tree.has(i)) return null;
  const pts = [];
  for (let g = 0; i !== -1 && g < 1200; g++) { pts.push([i % M.W, (i / M.W) | 0]); i = tree.get(i); }
  return pts;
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
  const r = n.rect ? areaBounds(S, n) : null;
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
        q.length = 0; break;
      }
      q.push(k);
    }
  }
  rehome(S, n);
  G._rev.plant = (G._rev.plant || 0) + 1;
}
// The splice crew re-terminates the wired homes in the node's area on it: distribution cable along the
// shortest street path from the node to each of them (so their loops run node → home, not back around
// the old cable to the CO). Only adds tiles.
function rehome(S, n) {
  const G = S.state, M = S.map, W = M.W;
  const a = nodeAccess(S, n), ai = a[1] * W + a[0];
  const r = areaBounds(S, n), mg = 6;
  const want = new Set();
  for (const b of G.buildings) {
    if (!b.wired || b.fiber || !inArea(S, n, b.x, b.y)) continue;
    const st = serviceTile(S, b);
    if (st) want.add(st[1] * W + st[0]);
  }
  if (!want.size) return;
  const ug = G.rules.buildStyle === 'underground';
  const prev = new Map([[ai, -1]]), q = [ai], nb = [];
  for (let h = 0; h < q.length && want.size; h++) {
    const c = q[h];
    if (want.has(c)) { want.delete(c); for (let i = c; i !== -1; i = prev.get(i)) if (!G.dist[i]) G.dist[i] = distCodeFor(S, i, ug); }
    streetNeighbors(M, c % W, (c / W) | 0, nb);
    for (const k of nb) {
      if (prev.has(k)) continue;
      const kx = k % W, ky = (k / W) | 0;
      if (kx < r.x0 - mg || kx > r.x1 + mg || ky < r.y0 - mg || ky > r.y1 + mg) continue;
      prev.set(k, c); q.push(k);
    }
  }
}
