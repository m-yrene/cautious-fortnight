// Network topology: serving areas, loop lengths, routes, auto-routing of cable.
import { TILE_KFT, CABINETS, POWER_TIERS, COIL_EXTRA_KFT, NOISE_MARGIN_KFT, ROAD, TERRAIN, LINK_TIERS, ACCESS, PON, curveAt } from '../config.js';
import { manhattan, inRect, rectArea, simplifyPath, pathTiles } from './util.js';
import { distRoute } from './plant.js';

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

// Loop length in kft from building to the line's electronics (CO, DLC, FTTN or FDH)
export function loopKft(S, b, node) {
  const cx = b.x + (b.foot || 1) / 2, cy = b.y + (b.foot || 1) / 2;
  let d = (Math.abs(cx - node.x - 0.5) + Math.abs(cy - node.y - 0.5)) * TILE_KFT + 0.1;
  if (node.type === 'cab' && node.kind === 'sai') {
    const l = S.linkById.get(node.link);
    if (l) d += l.lenKft;
    const p = S.nodeById.get(node.parent);
    if (p && p.type === 'cab' && p.kind === 'sai') d += loopKft(S, { x: node.x, y: node.y, foot: 1 }, p) - 0.1;
  }
  return d;
}

// Assign each building its copper serving node (cnode) and fiber node (fnode); compute loop.
export function assignServing(S) {
  const G = S.state;
  const cos = G.nodes.filter(n => n.type === 'co' && isLive(n));
  const cabs = G.nodes.filter(n => n.type === 'cab' && isLive(n) && connected(S, n));
  const copperCabs = cabs.filter(c => c.kind !== 'fdh' && !c.retired && c.spliced !== false).sort((a, b) => rectArea(a.rect) - rectArea(b.rect));
  const fdhs = cabs.filter(c => c.kind === 'fdh');
  for (const b of G.buildings) {
    let cn = null;
    for (const c of copperCabs) if (inRect(c.rect, b.x, b.y)) { cn = c; break; }
    if (!cn) {
      let best = Infinity;
      for (const c of cos) if (!c.retired && inRect(c.rect, b.x, b.y)) {
        const d = manhattan(b.x, b.y, c.x, c.y); if (d < best) { best = d; cn = c; }
      }
    }
    let fn = null;
    for (const f of fdhs) if (inRect(f.rect, b.x, b.y)) { fn = f; break; }
    b.cnode = cn ? cn.id : null;
    b.fnode = fn ? fn.id : null;
    if (!fn) b.fiber = false;
    if (b.fiber && fn) {
      b.node = fn.id; b.loopKft = loopKft(S, b, fn); b.coiled = false; b.reach = 99; b.voiceQ = 1;
      continue;
    }
    b.node = cn ? cn.id : null;
    if (!cn) { b.loopKft = 0; b.coiled = false; b.reach = 0; b.voiceQ = 0; continue; }
    const L = loopKft(S, b, cn);
    b.loopKft = L;
    const base = reachFor(S, cn, false);
    const coilHost = cn.type === 'co' || cn.kind === 'sai';
    let coilFlag = coilHost && cn.coils;
    if (cn.kind === 'sai' && !coilFlag) { const co = coOf(S, cn); coilFlag = co && co.coils; }
    b.coiled = !!(coilFlag && L > base);
    b.reach = reachFor(S, cn, b.coiled);
    // voice quality 1 = clear, falls to 0 at reach + margin
    b.voiceQ = L <= b.reach ? 1 : Math.max(0, 1 - (L - b.reach) / NOISE_MARGIN_KFT);
  }
}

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
  if (host.kind === 'fttn') tech = host.vectoring && y >= ACCESS.vdslv.year ? 'vdslv' : 'vdsl';
  const age = 1 + (1 - (b.copperCond ?? 1)) * 0.5;
  const mbps = curveAt(ACCESS[tech].curve, b.loopKft * age);
  return { tech: mbps > 0 ? tech : 'none', mbps, host };
}

// ---------- Routes (for particles and for traffic accounting) ----------
function lPath(ax, ay, bx, by) {
  // L-shaped street path from building to node (x first, then y)
  return [[ax, ay], [bx, ay], [bx, by]];
}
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

export function routeOf(S, b) {
  if (!b || !b.node) return null;
  const n = S.nodeById.get(b.node);
  if (!n) return null;
  const [bx, by] = bCenter(b), [nx, ny] = nodeCenter(n);
  // along our street cable when the home is on it; otherwise as the crow walks (L-shaped)
  const d = !b.fiber ? distRoute(S, b, n) : null;
  const pts = d ? simplifyPath([[bx, by], ...d, [nx, ny]]) : lPath(bx, by, nx, ny);
  if (n.type !== 'co') for (const p of upPath(S, n)) pts.push(p);
  return pts;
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
