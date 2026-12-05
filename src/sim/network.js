// Network topology: serving areas, loop lengths, routes, auto-routing of cable.
import { TILE_KFT, CABINETS, POWER_TIERS, COIL_EXTRA_KFT, NOISE_MARGIN_KFT, ROAD, TERRAIN, LINK_TIERS, ACCESS, PON, LOOP, curveAt } from '../config.js';
import { manhattan, rectArea, simplifyPath, pathTiles } from './util.js';
import { inArea, ensureTracts } from './areas.js';
import { loopAlong, legsOf, flattenLegs, beginLoopPass, endLoopPass } from './routing.js';

export function rebuildIndex(S) {
  const G = S.state, M = S.map;
  S.nodeById = new Map(G.nodes.map(n => [n.id, n]));
  S.linkById = new Map(G.links.map(l => [l.id, l]));
  S.bById = new Map(G.buildings.map(b => [b.id, b]));
  S.bAt = new Int32Array(M.W * M.H).fill(-1);
  G.buildings.forEach((b, i) => {
    const f = b.foot || 1;
    for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) S.bAt[M.idx(b.x + dx, b.y + dy)] = i;
  });
  S.nAt = new Int32Array(M.W * M.H).fill(-1);
  G.nodes.forEach((n, i) => {
    const f = nodeFoot(n);
    for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) if (M.inb(n.x + dx, n.y + dy)) S.nAt[M.idx(n.x + dx, n.y + dy)] = i;
  });
}

export const nodeFoot = n => (n.type === 'co' || n.type === 'hub') ? 2 : 1;
export const isLive = o => o && !o.constructing;

// Walk to the CO that owns this node (cabinets → CO). Returns null if disconnected.
export function coOf(S, node, depth = 0) {
  if (!node || depth > 12) return null;
  if (node.type === 'co') return node;
  if (node.type === 'hub') return null;
  if (!node.link) return null;
  const l = S.linkById.get(node.link);
  if (!l || l.constructing) return null;
  return coOf(S, S.nodeById.get(node.parent), depth + 1);
}

// Is a node connected through live links all the way to a CO?
export function connected(S, node) { return !!coOf(S, node); }

// Is a CO connected (through any chain) to the hub?
export function coToHub(S, co, depth = 0) {
  if (!co || depth > 12) return null;
  if (co.type === 'hub') return [];
  if (!co.link) return null;
  const l = S.linkById.get(co.link);
  if (!l || l.constructing) return null;
  const up = coToHub(S, S.nodeById.get(co.parent), depth + 1);
  return up ? [l, ...up] : null;
}

// Voice reach (kft) for a loop served by `node` (co or cabinet).
export function reachFor(S, node, coiled) {
  let r;
  if (node.type === 'co') r = POWER_TIERS[node.powerTier || 0].reachKft;
  else if (node.kind === 'sai') {
    // a passive cross-connect only stretches reach if the CO pushes more loop voltage
    const co = coOf(S, node);
    const tier = co ? co.powerTier || 0 : 0;
    r = POWER_TIERS[tier].reachKft + CABINETS.sai.reachBonus * tier;
  } else r = 12;
  return r + (coiled ? COIL_EXTRA_KFT : 0);
}

// Loop length in kft from building to the line's electronics (CO, DLC, FTTN or FDH), along the real
// cable: drop + street cable (wired homes; the street path for unwired ones) + SAI feeder (routing.js).
export function loopKft(S, b, node) { return loopAlong(S, b, node); }
function cachedLoop(S, b, n, epoch) {
  const w = (b.wired ? 1 : 0) + (b.fiber ? 2 : 0);
  if (b._lkE === epoch && b._lkN === n.id && b._lkW === w) return b._lk;
  b._lkE = epoch; b._lkN = n.id; b._lkW = w;
  return (b._lk = loopAlong(S, b, n));
}

// Fill `grid` with the index of the first node in `list` whose service area covers each tile (-1: none).
function areaGrid(S, list, grid) {
  const M = S.map, W = M.W;
  grid.fill(-1);
  list.forEach((n, k) => {
    const r = n.rect;
    if (r) for (let y = Math.max(0, r.y0); y <= Math.min(M.H - 1, r.y1); y++) for (let x = Math.max(0, r.x0); x <= Math.min(W - 1, r.x1); x++) { const i = y * W + x; if (grid[i] < 0) grid[i] = k; }
    if (n.tracts) for (const t of n.tracts) {
      const T = M.tracts && M.tracts[t]; if (!T) continue;
      for (let y = T.y0; y <= T.y1; y++) for (let x = T.x0; x <= T.x1; x++) { const i = y * W + x; if (grid[i] < 0 && M.tractId[i] === t) grid[i] = k; }
    }
  });
  return grid;
}

// Assign each building its copper serving node (cnode) and fiber node (fnode); compute loop.
export function assignServing(S) {
  const G = S.state;
  // cable trees used for loop lengths refresh every LOOP.cableBatch new tiles of street cable
  if (S._cntRev !== G._rev.plant || S._cableBatch === undefined) {
    S._cntRev = G._rev.plant;
    let nd = 0, nf = 0; for (const k in G.dist) nd++; for (const k in G.fdist || {}) nf++;
    S._cableBatch = Math.floor(nd / LOOP.cableBatch); S._fiberBatch = Math.floor(nf / LOOP.cableBatch);
  }
  // loops only need recomputing when the cable batch, a node, its kind (only a passive cross-connect adds
  // its feeder to the loop), its link (and that feeder's length) or its area (rect, tracts) changed
  let ep = S._cableBatch * 7919 + S._fiberBatch * 104729;
  const mix = v => { ep = (ep * 31 + v) % 2147483647; };
  for (const n of G.nodes) if (n.type === 'co' || n.type === 'cab') {
    const r = n.rect;
    mix(n.id * 17 + (n.link || 0) * 13 + (n.parent || 0) + (n.constructing ? 7 : 0) + (r ? r.x0 + r.y0 * 3 + r.x1 * 5 + r.y1 * 11 : 0));
    const kind = n.kind || n.type;
    for (let i = 0; i < kind.length; i++) mix(kind.charCodeAt(i));
    if (n.tracts) for (const t of n.tracts) mix(t * 101 + 3);
    if (n.kind === 'sai') { const l = S.linkById.get(n.link); if (l) mix(Math.round((l.lenKft || 0) * 100)); }
  }
  const epoch = ep;
  beginLoopPass(S);
  const cos = G.nodes.filter(n => n.type === 'co' && isLive(n));
  const cabs = G.nodes.filter(n => n.type === 'cab' && isLive(n) && connected(S, n));
  const copperCabs = cabs.filter(c => c.kind !== 'fdh' && !c.retired && c.spliced !== false).sort((a, b) => rectArea(a.rect) - rectArea(b.rect));
  // Fiber hubs: connected ones first (they pass homes: fnode, cutover). A hub that still stands but has no
  // live feeder right now (re-homing, feeder demolished) keeps the homes already cut over to it: they stay
  // on fiber, out of service (refreshOutages: 'Disconnected'), until it is fed again.
  const fdhLive = cabs.filter(c => c.kind === 'fdh'), nFdhLive = fdhLive.length;
  const fdhs = fdhLive.concat(G.nodes.filter(n => n.type === 'cab' && n.kind === 'fdh' && isLive(n) && !connected(S, n)));
  // tile → first cabinet (in precedence order) whose area (rect + tracts, see inArea) covers it
  const W = S.map.W;
  ensureTracts(S.map);
  const cabAt = areaGrid(S, copperCabs, S._cabAt || (S._cabAt = new Int16Array(W * S.map.H)));
  const fdhAt = areaGrid(S, fdhs, S._fdhAt || (S._fdhAt = new Int16Array(W * S.map.H)));
  for (const b of G.buildings) {
    const bi = b.y * W + b.x;
    let cn = cabAt[bi] >= 0 ? copperCabs[cabAt[bi]] : null;
    if (!cn) {
      let best = Infinity;
      for (const c of cos) if (!c.retired && inArea(S, c, b.x, b.y)) {
        const d = manhattan(b.x, b.y, c.x, c.y); if (d < best) { best = d; cn = c; }
      }
    }
    let fn = fdhAt[bi] >= 0 ? fdhs[fdhAt[bi]] : null;
    if (fn && fdhAt[bi] >= nFdhLive && !b.fiber) fn = null; // a disconnected hub passes no new homes
    b.cnode = cn ? cn.id : null;
    b.fnode = fn ? fn.id : null;
    if (!fn) b.fiber = false; // hub gone, or its area no longer covers this home: back to copper
    if (b.fiber && fn) {
      b.node = fn.id; b.loopKft = cachedLoop(S, b, fn, epoch); b.coiled = false; b.reach = 99; b.voiceQ = 1;
      continue;
    }
    if (!cn) { b.node = null; b.loopKft = 0; b.coiled = false; b.reach = 0; b.voiceQ = 0; continue; }
    let q = loopQuality(S, cn, cachedLoop(S, b, cn, epoch));
    if (q.L > q.reach) {
      // Overlapping areas: the precedence node (smallest cabinet area, else nearest CO) leaves this loop
      // out of reach — the street path to it can run far around a block. Take whichever other covering
      // node gives the clearest loop (another cabinet, or a CO), so a cabinet placed beside noisy homes
      // actually picks them up.
      for (const alt of copperCabs.concat(cos)) {
        if (alt === cn || alt.retired || !inArea(S, alt, b.x, b.y)) continue;
        const qa = loopQuality(S, alt, altLoop(S, b, alt, epoch));
        if (qa.L - qa.reach < q.L - q.reach - 0.05) { cn = alt; q = qa; if (q.L <= q.reach) break; }
      }
      b.cnode = cn.id;
    }
    b.node = cn.id;
    b.loopKft = q.L; b.coiled = q.coiled; b.reach = q.reach;
    // voice quality 1 = clear, falls to 0 at reach + margin
    b.voiceQ = q.L <= q.reach ? 1 : Math.max(0, 1 - (q.L - q.reach) / NOISE_MARGIN_KFT);
  }
  endLoopPass(S);
}
function loopQuality(S, cn, L) {
  const base = reachFor(S, cn, false);
  const coilHost = cn.type === 'co' || cn.kind === 'sai';
  let coilFlag = coilHost && cn.coils;
  if (cn.kind === 'sai' && !coilFlag) { const co = coOf(S, cn); coilFlag = co && co.coils; }
  const coiled = !!(coilFlag && L > base);
  return { L, coiled, reach: reachFor(S, cn, coiled) };
}
// Loops to the other nodes that cover a noisy home (few homes): cached per building and epoch.
function altLoop(S, b, n, epoch) {
  const w = (b.wired ? 1 : 0) + (b.fiber ? 2 : 0);
  if (!b._lkAlt || b._lkAlt.e !== epoch || b._lkAlt.w !== w) b._lkAlt = { e: epoch, w, m: new Map() };
  let v = b._lkAlt.m.get(n.id);
  if (v === undefined) { v = loopAlong(S, b, n); b._lkAlt.m.set(n.id, v); }
  return v;
}

// Year VDSL2 vectoring works from: funded R&D brings it forward (ACCESS.vdslv.rdYear).
export function vectoringYear(G) { return G.rd && G.rd.vector ? ACCESS.vdslv.rdYear : ACCESS.vdslv.year; }

// What broadband tech and speed (Mbps) can this building get from us right now?
export function bbCapability(S, b) {
  const G = S.state, y = G.time.year;
  if (!b.node) return { tech: 'none', mbps: 0, host: null };
  const n = S.nodeById.get(b.node);
  if (!n) return { tech: 'none', mbps: 0, host: null };
  if (b.fiber && n.kind === 'fdh') {
    const pt = n.ponTech || 'bpon';
    return { tech: 'fttp', mbps: PON[pt].plan * (PON[pt].mbps >= 10000 ? 1 : 1), host: n, pon: pt };
  }
  if (b.coiled) return { tech: 'none', mbps: 0, host: null, why: 'Load coils block DSL on this loop' };
  // which DSLAM serves: the serving node if it has DSL ports, or the CO for passive SAI loops
  let host = null;
  if (n.type === 'co' && n.dslPorts > 0) host = n;
  else if (n.type === 'cab' && (n.kind === 'dlc' || n.kind === 'fttn') && n.dslPorts > 0) host = n;
  else if (n.type === 'cab' && n.kind === 'sai') { const co = coOf(S, n); if (co && co.dslPorts > 0 && !n.coils) host = co; }
  if (!host) {
    if (n.type === 'co' || n.kind === 'sai') {
      const co = n.type === 'co' ? n : coOf(S, n);
      if (co && co.sw && co.sw !== 'sxs' && co.sw !== 'xbar' && y >= ACCESS.isdn.year && b.biz) return { tech: 'isdn', mbps: 0.128, host: co };
    }
    return { tech: 'none', mbps: 0, host: null };
  }
  let tech = host.dslTech || 'adsl';
  if (host.kind === 'fttn') tech = host.vectoring && y >= vectoringYear(G) ? 'vdslv' : 'vdsl';
  const age = 1 + (1 - (b.copperCond ?? 1)) * 0.5;
  const mbps = curveAt(ACCESS[tech].curve, b.loopKft * age);
  return { tech: mbps > 0 ? tech : 'none', mbps, host };
}

// ---------- Routes (for particles and for traffic accounting) ----------
export function nodeCenter(n) { const f = nodeFoot(n); return [n.x + f / 2 - 0.5, n.y + f / 2 - 0.5]; }
export function bCenter(b) { const f = b.foot || 1; return [b.x + f / 2 - 0.5, b.y + f / 2 - 0.5]; }

// node → CO polyline (through uplink paths)
export function upPath(S, node, untilType = 'co') {
  const pts = [];
  let n = node, guard = 0;
  while (n && n.type !== untilType && guard++ < 12) {
    const l = S.linkById.get(n.link);
    if (!l) break;
    const p = l.a === n.id ? l.path : l.path.slice().reverse();
    for (const pt of p) pts.push(pt);
    n = S.nodeById.get(n.parent);
    if (untilType === 'hub' && n && n.type === 'hub') break;
  }
  return pts;
}

// Building → serving node → ... → CO as one polyline: the concatenated legs (drop, street cable,
// feeders) from routing.legsOf. Fiber homes follow the fiber street cable.
export function routeOf(S, b) {
  const legs = legsOf(S, b);
  return legs ? flattenLegs(legs) : null;
}

// ---------- Auto-routing for new cable (A* on the tile grid, prefers streets) ----------
export function autoRoute(S, from, to) {
  const M = S.map, W = M.W, H = M.H;
  const [sx, sy] = from, [tx, ty] = to;
  const N = W * H;
  const g = new Float32Array(N).fill(Infinity);
  const came = new Int32Array(N).fill(-1);
  const open = new MinHeap();
  const si = sy * W + sx, ti = ty * W + tx;
  g[si] = 0; open.push(si, 0);
  const dirs = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.42], [1, -1, 1.42], [-1, 1, 1.42], [-1, -1, 1.42]];
  const h = (x, y) => { const dx = Math.abs(x - tx), dy = Math.abs(y - ty); return (Math.max(dx, dy) - Math.min(dx, dy)) + Math.min(dx, dy) * 1.42; };
  let iters = 0;
  while (open.size && iters++ < 60000) {
    const cur = open.pop();
    if (cur === ti) break;
    const cx = cur % W, cy = (cur / W) | 0;
    for (const [dx, dy, c] of dirs) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      const r = M.road[ni];
      let cost = c * (r === ROAD.LOCAL || r === ROAD.ARTERIAL ? 1 : r === ROAD.FREEWAY ? 2.5 : 2.2);
      if (M.terrain[ni] === TERRAIN.HILL) cost *= 1.6;
      if (M.terrain[ni] === TERRAIN.WASH) cost *= 1.5;
      if (S.bAt[ni] >= 0 && ni !== ti) cost *= 4; // avoid cutting through yards/buildings
      // penalize diagonal moves off diagonal roads so paths look orderly
      if (dx && dy && !(r && M.road[cy * W + nx] === 0 && M.road[ny * W + cx] === 0)) cost *= 1.15;
      const ng = g[cur] + cost;
      if (ng < g[ni]) { g[ni] = ng; came[ni] = cur; open.push(ni, ng + h(nx, ny)); }
    }
  }
  if (came[ti] < 0 && si !== ti) return [[sx, sy], [tx, ty]];
  const pts = [];
  for (let c = ti; c >= 0; c = c === si ? -1 : came[c]) pts.push([c % W, (c / W) | 0]);
  pts.reverse();
  return simplifyPath(pts);
}

class MinHeap {
  constructor() { this.k = []; this.p = []; }
  get size() { return this.k.length; }
  push(k, p) {
    const K = this.k, P = this.p; K.push(k); P.push(p);
    let i = K.length - 1;
    while (i > 0) { const j = (i - 1) >> 1; if (P[j] <= P[i]) break; [K[i], K[j]] = [K[j], K[i]]; [P[i], P[j]] = [P[j], P[i]]; i = j; }
  }
  pop() {
    const K = this.k, P = this.p, top = K[0], lk = K.pop(), lp = P.pop();
    if (K.length) {
      K[0] = lk; P[0] = lp; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < K.length && P[l] < P[m]) m = l;
        if (r < K.length && P[r] < P[m]) m = r;
        if (m === i) break;
        [K[i], K[m]] = [K[m], K[i]]; [P[i], P[m]] = [P[m], P[i]]; i = m;
      }
    }
    return top;
  }
}

export function linkLenKft(path) { return pathTiles(path) * TILE_KFT; }
export function linkCapacity(l) {
  const t = LINK_TIERS[l.tier];
  return { ch: t.ch * l.units, mbps: t.mbps * l.units };
}
