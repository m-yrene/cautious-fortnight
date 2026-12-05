// Routing along the street graph: street distance fields, loop length along the real cable (N5),
// hand-drawn wiring routes (N4, action `wireRoute` / `wire {route}`), service-area tracts (N6,
// actions `addTract` / `removeTract`) and flow legs that ride the cables (N11).
// Pure sim (no DOM/THREE). See docs/ARCHITECTURE.md "Routing, tracts, power grid and ISPs".
import { TILE_KFT, LOOP, ROUTE, DIST, NOISE_MARGIN_KFT, COIL_EXTRA_KFT, POWER_TIERS, CABINETS, TRACTS, ROAD, PON } from '../config.js';
import {
  streetNeighbors, serviceTile, nodeAccess, distCodeFor, tileCost, tileDur, isUgCode, isCrossing, Heap,
  networkTargets, cableTree, distRoute, DIST_AERIAL, DIST_OWNPOLE,
} from './plant.js';
import { reachFor, coOf, isLive, bCenter, nodeCenter, assignServing } from './network.js';
import { ensureTracts, tractIdAt, inArea, areaBounds, tractCovered } from './areas.js';
import { spend, addProject, stepWeights, charge, fiberPassCost } from './actions.js';
import { inRect, rectIntersects, fmtMoney } from './util.js';
import { ispBackhaul } from './isps.js';

const U16 = 65535;
const isStreetT = (M, i) => { const r = M.road[i]; return r === ROAD.LOCAL || r === ROAD.ARTERIAL; };
const isGraphXY = (M, x, y) => M.inb(x, y) && (isStreetT(M, y * M.W + x) || isCrossing(M, x, y));

// ---------- street distance fields ----------
// Dijkstra over the street graph from tile `src`: Uint16Array of distances in tenths of a tile
// (10 per straight step, 14 per diagonal boulevard step); 65535 = unreachable. Cached on the map (LRU).
export function streetField(S, src) {
  const M = S.map, W = M.W;
  const C = M._sf || (M._sf = new Map());
  const c = C.get(src);
  if (c) { if (c._use !== S._sfUse) { c._use = S._sfUse; C.delete(src); C.set(src, c); } return c; }
  const f = new Uint16Array(W * M.H).fill(U16);
  f[src] = 0;
  const heap = new Heap(); heap.push(src, 0);
  const nb = [];
  while (heap.size) {
    const [cur, d] = heap.pop();
    if (d > f[cur]) continue;
    const cx = cur % W, cy = (cur / W) | 0;
    streetNeighbors(M, cx, cy, nb);
    for (const k of nb) {
      const nd = d + ((k % W) !== cx && ((k / W) | 0) !== cy ? 14 : 10);
      if (nd < f[k]) { f[k] = nd; heap.push(k, nd); }
    }
  }
  C.set(src, f);
  if (C.size > LOOP.cacheFields) C.delete(C.keys().next().value);
  return f;
}
// Street distance in kft between two tiles (null if no street connects them).
export function streetKft(S, a, b) { const u = streetField(S, a)[b]; return u < U16 ? u / 10 * TILE_KFT : null; }

// Shortest street path a → b (tile indices, inclusive), A* with octile heuristic; null if none.
export function streetPathTiles(S, a, b, limit = 30000) {
  const M = S.map, W = M.W;
  if (a === b) return [a];
  const bx = b % W, by = (b / W) | 0;
  const h = (i) => { const dx = Math.abs(i % W - bx), dy = Math.abs(((i / W) | 0) - by); return 10 * Math.max(dx, dy) + 4 * Math.min(dx, dy); };
  const g = new Map([[a, 0]]), prev = new Map([[a, -1]]);
  const heap = new Heap(); heap.push(a, h(a));
  const nb = [];
  let it = 0;
  while (heap.size && it++ < limit) {
    const [cur] = heap.pop();
    if (cur === b) break;
    const gc = g.get(cur), cx = cur % W, cy = (cur / W) | 0;
    streetNeighbors(M, cx, cy, nb);
    for (const k of nb) {
      const nd = gc + ((k % W) !== cx && ((k / W) | 0) !== cy ? 14 : 10);
      const od = g.get(k);
      if (od === undefined || nd < od) { g.set(k, nd); prev.set(k, cur); heap.push(k, nd + h(k)); }
    }
  }
  if (!prev.has(b)) return null;
  const out = [];
  for (let k = b; k !== -1; k = prev.get(k)) out.push(k);
  return out.reverse();
}

// ---------- loop length along the real cable (N5) ----------
const stOf = (S, b) => { if (b._st === undefined) b._st = serviceTile(S, b); return b._st; };
// kft from a building to node n's access tile: along our built cable for wired homes (fiber homes:
// the fiber street cable), otherwise the shortest street path; null if neither reaches.
// Per-node lookups (cable trees, street field, feeder offset); memoised for one assignServing pass.
function nodeCtx(S, n) {
  const P = S._loopPass;
  let c = P && P.get(n.id);
  if (c) return c;
  const M = S.map, a = nodeAccess(S, n);
  c = { n, field: null, ai: a[1] * M.W + a[0], cable: null, fiber: null, off: nodeOffsetKft(S, n) };
  if (P) P.set(n.id, c);
  return c;
}
export function homeKft(S, b, n) {
  const M = S.map, st = stOf(S, b);
  if (!st) return null;
  const si = st[1] * M.W + st[0];
  const c = nodeCtx(S, n);
  if (b.wired || b.fiber) {
    const fiber = !!b.fiber && n.kind === 'fdh';
    if (fiber || !b.fiber) {
      const t = fiber ? (c.fiber || (c.fiber = cableTree(S, n, true))) : (c.cable || (c.cable = cableTree(S, n, false)));
      const d = t.depth.get(si); if (d !== undefined) return d / 10 * TILE_KFT;
    }
  }
  const u = (c.field || (c.field = streetField(S, c.ai)))[si];
  return u < U16 ? u / 10 * TILE_KFT : null;
}
// assignServing brackets its pass with these so per-node work is done once per pass.
export function beginLoopPass(S) { S._loopPass = new Map(); S._sfUse = (S._sfUse || 0) + 1; }
export function endLoopPass(S) { S._loopPass = null; }
// Feeder length a cabinet adds to its loops (passive SAI: loops run through to the CO).
export function nodeOffsetKft(S, node, depth = 0) {
  if (!node || node.type !== 'cab' || node.kind !== 'sai' || depth > 8) return 0;
  let d = 0;
  const l = S.linkById.get(node.link);
  if (l) d += l.lenKft;
  const p = S.nodeById.get(node.parent);
  if (p && p.type === 'cab' && p.kind === 'sai') {
    const a = nodeAccess(S, node), pa = nodeAccess(S, p);
    d += (streetKft(S, pa[1] * S.map.W + pa[0], a[1] * S.map.W + a[0]) ?? (Math.abs(a[0] - pa[0]) + Math.abs(a[1] - pa[1])) * TILE_KFT) + nodeOffsetKft(S, p, depth + 1);
  }
  return d;
}
// Loop length (kft) from building b to the line's electronics at `node` (CO, DLC, FTTN or FDH):
// drop + street cable (or street path for unwired homes) + feeder for passive cross-connects.
export function loopAlong(S, b, node) {
  let d = homeKft(S, b, node);
  if (d == null) { const f = b.foot || 1; d = (Math.abs(b.x + f / 2 - node.x - 0.5) + Math.abs(b.y + f / 2 - node.y - 0.5)) * TILE_KFT; }
  return d + LOOP.dropKft + nodeCtx(S, node).off;
}
// Voice reach for a node's loops, and whether load coils would be on a loop of `kft`.
export function reachInfo(S, n, kft) {
  const base = reachFor(S, n, false);
  const coilHost = n.type === 'co' || n.kind === 'sai';
  let coils = coilHost && n.coils;
  if (n.kind === 'sai' && !coils) { const co = coOf(S, n); coils = co && co.coils; }
  const coiled = !!(coils && kft > base);
  return { base, coiled, reach: coiled ? reachFor(S, n, true) : base };
}

// ---------- hand-wired routes (N4) ----------
// Snap a clicked tile to the street graph: itself, a clicked building's service tile, or a neighbour.
export function snapToStreet(S, x, y) {
  const M = S.map; x = Math.round(x); y = Math.round(y);
  if (!M.inb(x, y)) return -1;
  if (isGraphXY(M, x, y)) return M.idx(x, y);
  const bi = S.bAt ? S.bAt[M.idx(x, y)] : -1;
  if (bi >= 0) { const st = serviceTile(S, S.state.buildings[bi]); if (st) return M.idx(st[0], st[1]); }
  for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) if (isGraphXY(M, x + dx, y + dy)) return M.idx(x + dx, y + dy);
  return -1;
}

const zeroBD = () => ({ cable: 0, poles: 0, trench: 0, drops: 0 });
// Expand waypoints along the streets, find the homes beside the route, price the new cable and drops and
// measure every home's loop along the cable it will actually be on. Returns the estimate fields plus
// `steps`, `after` and `dropCost` for the job, or {ok:false, msg, path, loops...} when invalid.
export function planRoute(S, route, opts = {}) {
  const G = S.state, M = S.map, W = M.W;
  const pt = i => [i % W, (i / W) | 0];
  const path = [];
  const fail = (msg, extra = {}) => ({ ok: false, msg, cost: 0, path: path.map(pt), tiles: [], homes: [], loops: [], dur: 0, lenKft: 0, breakdown: zeroBD(), ...extra });
  if (!Array.isArray(route) || !route.length) return fail('Draw a route along the streets');
  if (route.length > ROUTE.maxWaypoints) return fail(`Too many waypoints (max ${ROUTE.maxWaypoints})`);
  for (const wp of route) {
    const x = wp[0], y = wp[1];
    const t = snapToStreet(S, x, y);
    if (t < 0) return fail(`Off the street at ${Math.round(x)}, ${Math.round(y)}: street cable follows the streets`);
    if (!path.length) { path.push(t); continue; }
    const last = path[path.length - 1];
    if (t === last) continue;
    const seg = streetPathTiles(S, last, t);
    if (!seg) return fail(`Gap: no street connects ${pt(last).join(', ')} to ${Math.round(x)}, ${Math.round(y)}`);
    for (let j = 1; j < seg.length; j++) path.push(seg[j]);
    if (path.length > ROUTE.maxTiles) return fail(`Too long for one wiring job (max ${ROUTE.maxTiles} tiles)`);
  }
  for (const i of path) { const [x, y] = pt(i); if (!inRect(G.unlocked, x, y)) return fail('Part of the route is outside the area you can build in yet'); }
  const targets = networkTargets(S);
  // distance along the route from the nearest point that already is our network (build order)
  const L = path.length, ordK = new Array(L).fill(Infinity);
  let last = -Infinity;
  for (let k = 0; k < L; k++) { if (targets.has(path[k])) last = k; ordK[k] = k - last; }
  last = Infinity;
  for (let k = L - 1; k >= 0; k--) { if (targets.has(path[k])) last = k; ordK[k] = Math.min(ordK[k], last - k); }
  if (!isFinite(Math.min(...ordK))) return fail('Start the route at your street cable or at a CO / cabinet');
  const ord = new Map();
  for (let k = 0; k < L; k++) { const i = path[k]; if (!ord.has(i) || ord.get(i) > ordK[k]) ord.set(i, ordK[k]); }
  const pathSet = new Set(path), after = new Set();
  for (const i of pathSet) { const d = targets.get(i); if (d) after.add(d); }
  // homes beside the route: their drop comes off a route tile
  const pending = new Set();
  for (const p of G.projects) if (p.kind === 'wire') for (const s of p.steps) if (s[0] === 1) pending.add(s[1]);
  const only = opts.ids && opts.ids.length ? new Set(opts.ids) : null;
  const seen = new Set(), cands = [], why = {};
  for (const i of pathSet) {
    const x = i % W, y = (i / W) | 0;
    for (let dy = -2; dy <= 1; dy++) for (let dx = -2; dx <= 1; dx++) {
      if (!M.inb(x + dx, y + dy)) continue;
      const bi = S.bAt[M.idx(x + dx, y + dy)];
      if (bi < 0 || seen.has(bi)) continue;
      const b = G.buildings[bi], st = stOf(S, b);
      if (!st || st[1] * W + st[0] !== i) continue;
      seen.add(bi);
      if (only && !only.has(b.id)) continue;
      const r = b.wired || b.fiber ? 'already wired' : b.constructing ? 'under construction' : pending.has(b.id) ? 'already scheduled' : !b.cnode ? 'outside every serving area' : '';
      if (r) { why[r] = (why[r] || 0) + 1; continue; }
      cands.push(b);
    }
  }
  // loops along the cable the homes will be on: built cable + pending jobs + this route
  const cableHas = (k) => G.dist[k] || pathSet.has(k) || targets.has(k);
  const trees = new Map();
  const treeFor = (n) => {
    let t = trees.get(n.id);
    if (t) return t;
    const a = nodeAccess(S, n), root = a[1] * W + a[0], r = areaBounds(S, n), mg = 24;
    t = new Map([[root, 0]]);
    const heap = new Heap(); heap.push(root, 0); const nb = [];
    while (heap.size) {
      const [c, d] = heap.pop();
      if (d > t.get(c)) continue;
      const cx = c % W, cy = (c / W) | 0;
      streetNeighbors(M, cx, cy, nb);
      for (const k of nb) {
        if (!cableHas(k)) continue;
        const kx = k % W, ky = (k / W) | 0;
        if (kx < r.x0 - mg || kx > r.x1 + mg || ky < r.y0 - mg || ky > r.y1 + mg) continue;
        const nd = d + (kx !== cx && ky !== cy ? 14 : 10), od = t.get(k);
        if (od === undefined || nd < od) { t.set(k, nd); heap.push(k, nd); }
      }
    }
    trees.set(n.id, t);
    return t;
  };
  const loops = [], homesB = [];
  let farOut = 0;
  for (const b of cands) {
    const n = S.nodeById.get(b.cnode);
    if (!n) continue;
    const st = stOf(S, b), si = st[1] * W + st[0];
    let u = treeFor(n).get(si), est = false;
    let kft;
    if (u !== undefined) kft = u / 10 * TILE_KFT;
    else { est = true; const a = nodeAccess(S, n); const v = streetField(S, a[1] * W + a[0])[si]; kft = v < U16 ? v / 10 * TILE_KFT : 99; }
    kft += LOOP.dropKft + nodeOffsetKft(S, n);
    const ri = reachInfo(S, n, kft);
    const tone = kft <= ri.reach + NOISE_MARGIN_KFT;
    loops.push({ id: b.id, kft: Math.round(kft * 100) / 100, reachKft: ri.reach, ok: kft <= ri.reach, coiled: ri.coiled, dialTone: tone, est, nodeId: n.id });
    if (!tone) { farOut++; continue; }
    if (homesB.length < ROUTE.maxHomes) homesB.push(b);
  }
  if (cands.length && !homesB.length) return fail(`Beyond reach: ${farOut} home${farOut > 1 ? 's' : ''} on this route would be too far from the switch for a dial tone (add a cabinet or more loop power)`, { loops });
  // cable tiles and drops in build order (outward from our network)
  const ug = G.rules.buildStyle === 'underground';
  const items = [];
  const bd = zeroBD();
  let cost = 0, dur = DIST.durSetup, dropCost = 0, nNew = 0;
  for (const i of pathSet) {
    if (targets.has(i)) continue;
    const c = distCodeFor(S, i, ug), tc = tileCost(c);
    items.push([ord.get(i) * 2, [0, i, c]]);
    cost += tc; dur += tileDur(c); nNew++;
    if (c === DIST_AERIAL) bd.cable += tc; else if (c === DIST_OWNPOLE) bd.poles += tc; else bd.trench += tc;
  }
  for (const b of homesB) {
    const st = stOf(S, b), si = st[1] * W + st[0];
    const dug = ug || (S.power && S.power[si] === 2) || isUgCode(G.dist[si] || 0) || (!G.dist[si] && isUgCode(distCodeFor(S, si, ug))) ? 1 : 0;
    const dc = dug ? DIST.dropUG : DIST.dropAerial;
    items.push([ord.get(si) * 2 + 1, [1, b.id, dug]]);
    cost += dc; dropCost += dc; bd.drops += dc; dur += dug ? DIST.durDropUG : DIST.durDropAerial;
  }
  if (!items.length) return fail(Object.keys(why).length ? `Nothing to build: the route runs on your cable and its homes are ${Object.keys(why).sort((a, b) => why[b] - why[a])[0]}` : 'Nothing to build: the route runs on your cable and passes no homes', { loops });
  items.sort((a, b) => a[0] - b[0]);
  if (opts.auto) { const m = 1 + DIST.autoPremium; cost *= m; dropCost *= m; for (const k in bd) bd[k] *= m; }
  for (const k in bd) bd[k] = Math.round(bd[k]);
  const steps = items.map(x => x[1]);
  const tiles = steps.filter(s => s[0] === 0).map(s => pt(s[1]));
  const homes = homesB.map(b => b.id);
  const lenKft = Math.round(nNew * TILE_KFT * 100) / 100;
  const worst = loops.filter(l => homes.includes(l.id)).reduce((a, l) => l.kft > a.kft ? l : a, { kft: 0, reachKft: 0 });
  const noisy = loops.filter(l => homes.includes(l.id) && !l.ok).length;
  const msg = `${homes.length} home${homes.length === 1 ? '' : 's'}${nNew ? ` · ${lenKft.toFixed(2)} kft of new street cable` : ''}${homes.length ? ` · longest loop ${worst.kft.toFixed(1)} kft (reach ${worst.reachKft} kft)` : ''}${noisy ? ` · ${noisy} noisy (beyond reach)` : ''}${farOut ? ` · ${farOut} too far for a dial tone, skipped` : ''}${opts.auto ? ' (incl. 30% engineering overhead)' : ''}`;
  return { ok: true, msg, cost: Math.round(cost), dropCost: Math.round(dropCost), dur, steps, after: [...after], tiles, path: path.map(pt), homes, loops, lenKft, breakdown: bd };
}

// act('wireRoute', {route, ids?, auto?, quiet?, after?}) (also reached through act('wire', {route})).
function wireRoute(S, args, dry) {
  const G = S.state;
  const plan = planRoute(S, args.route, { ids: args.ids, auto: args.auto });
  const view = { tiles: plan.tiles, path: plan.path, homes: plan.homes, loops: plan.loops, dur: plan.dur, lenKft: plan.lenKft, breakdown: plan.breakdown };
  if (!plan.ok) return { ok: false, cost: plan.cost || 0, msg: plan.msg, ...view };
  const e = charge(S, plan.cost, dry); if (e) return { ...e, ...view };
  if (dry) return { ok: true, cost: plan.cost, msg: plan.msg, ...view };
  // street cable is plant (capital); drops are expensed as connection work (same as `wire`)
  spend(S, plan.cost - plan.dropCost);
  spend(S, plan.dropCost, null, false); G._monthConn = (G._monthConn || 0) + plan.dropCost;
  const n = plan.homes.length;
  const p0 = plan.path[0];
  const tut = G.flags.tutorial && typeof G.flags.tutorial === 'object' ? 2.5 : 1;
  const p = addProject(S, { kind: 'wire', label: n ? `Wire ${n} home${n > 1 ? 's' : ''}` : `Street cable (${plan.lenKft.toFixed(2)} kft)`, dur: plan.dur * tut, steps: plan.steps, homes: plan.homes, auto: !!args.auto, route: true, x: p0[0], y: p0[1], after: [...(args.after || []), ...plan.after], apply: { t: 'none' } });
  p.w = stepWeights(p);
  G._rev.work = (G._rev.work || 0) + 1;
  return { ok: true, cost: plan.cost, msg: args.quiet ? '' : `Line crew scheduled: ${plan.msg}`, id: p.id, ...view };
}

// ---------- service-area tracts (N6) ----------
// Tract summary for node n: homes/units in it and the worst loop from n (street path to its far homes;
// unbuilt lots count when the tract is still empty) against n's reach.
export function tractInfo(S, tid, n) {
  const G = S.state, M = S.map;
  ensureTracts(M);
  const t = M.tracts[tid];
  if (!t) return null;
  const bs = G.buildings.filter(b => tractIdAt(M, b.x, b.y) === tid);
  const units = bs.reduce((a, b) => a + b.units, 0);
  const info = { id: tid, rect: { x0: t.x0, y0: t.y0, x1: t.x1, y1: t.y1 }, homes: bs.length, units, worstKft: 0, reachKft: 0, lots: 0 };
  if (!n) return info;
  const far = bs.length ? bs : M.lots.filter(l => !l.cut && tractIdAt(M, l.x, l.y) === tid).map(l => ({ x: l.x, y: l.y, foot: l.w, face: l.face }));
  info.lots = far.length;
  const a = nodeAccess(S, n), f = streetField(S, a[1] * M.W + a[0]);
  let worst = 0, unreach = 0;
  for (const b of far) {
    const st = b.id != null ? stOf(S, b) : serviceTile(S, b);
    if (!st) continue;
    const u = f[st[1] * M.W + st[0]];
    if (u >= U16) { unreach++; continue; }
    worst = Math.max(worst, u / 10 * TILE_KFT);
  }
  info.worstKft = Math.round((worst + LOOP.dropKft + nodeOffsetKft(S, n)) * 10) / 10;
  info.unreachable = unreach;
  const ri = reachInfo(S, n, info.worstKft);
  info.reachKft = n.kind === 'fdh' ? 60 : ri.reach;
  info.coiled = ri.coiled;
  return info;
}

// Would a cabinet of `kind` at (x, y), fed from CO `parent` over `feederKft` of cable, reach every home of
// tract `tid`? '' when it would, else the reason: the test addTract makes for a built cabinet, asked for a
// site BEFORE anything is built (buildCabinet {tract, fit: true}: the Service Area tool's hand-placed cabinet).
export function cabinetFit(S, kind, x, y, tid, parent, feederKft) {
  if (kind === 'fdh') return '';
  const tmp = { id: -1, type: 'cab', kind, x, y };
  if (S._access) S._access.delete(-1);
  const info = tractInfo(S, tid, tmp); // loops from this site's street tile (no feeder, no CO behind it yet)
  if (S._access) S._access.delete(-1);
  if (!info) return 'Pick a tract';
  if (info.unreachable >= Math.max(1, info.lots)) return 'No street connects this spot to the tract\'s homes';
  let worst = info.worstKft, reach = info.reachKft;
  if (kind === 'sai') {
    // a passive cross-connect: the loop runs on to the CO, whose loop power (and coils) set the reach
    const tier = (parent && parent.powerTier) || 0;
    worst = Math.round((worst + feederKft) * 10) / 10;
    reach = POWER_TIERS[tier].reachKft + CABINETS.sai.reachBonus * tier;
    if (parent && parent.coils && worst > reach) reach += COIL_EXTRA_KFT;
  }
  return worst <= reach ? '' : `Too far: the tract's far homes would be ${worst.toFixed(1)} kft from a cabinet here; its loops reach ${reach} kft`;
}

// the ACTIONS table (set by registerSimRouting; `var` so it exists before this module has evaluated —
// actions.js registers while the import cycle is still being evaluated)
var A;

// Pick a cabinet site inside a tract: a free lot-less tile beside a street, nearest the tract centre.
function tractSite(S, t) {
  const G = S.state, M = S.map;
  let best = null, bd = Infinity;
  for (let y = t.y0; y <= t.y1; y++) for (let x = t.x0; x <= t.x1; x++) {
    if (!inRect(G.unlocked, x, y)) continue;
    const i = M.idx(x, y);
    if (S.nAt[i] >= 0 || S.bAt[i] >= 0 || M.road[i] === ROAD.FREEWAY || M.terrain[i] === 2 || (M.clear && M.clear[i])) continue;
    const street = isStreetT(M, i), beside = [[0, -1], [1, 0], [0, 1], [-1, 0]].some(([dx, dy]) => isGraphXY(M, x + dx, y + dy));
    if (!street && !beside) continue;
    const d = Math.abs(x - t.cx) + Math.abs(y - t.cy) + (street ? 6 : 0) + (M.lotAt && M.lotAt[i] >= 0 ? 4 : 0);
    if (d < bd) { bd = d; best = [x, y]; }
  }
  return best;
}
function cabinetPlan(S, t, info) {
  const G = S.state, M = S.map, y = G.time.year;
  const site = tractSite(S, t);
  if (!site) return { ok: false, msg: 'No free spot for a cabinet in that tract' };
  // a passive cross-connect is enough when the CO's loop power reaches through it; else a DLC (FTTN once VDSL2 exists)
  const co = G.nodes.filter(n => n.type === 'co' && isLive(n)).sort((a, b) => (Math.abs(a.x - site[0]) + Math.abs(a.y - site[1])) - (Math.abs(b.x - site[0]) + Math.abs(b.y - site[1])))[0];
  let kind = y >= CABINETS.fttn.year ? 'fttn' : 'dlc';
  if (co) {
    const tier = co.powerTier || 0;
    const sf = streetField(S, M.idx(site[0], site[1]));
    const ca = nodeAccess(S, co), feeder = (sf[ca[1] * M.W + ca[0]] < U16 ? sf[ca[1] * M.W + ca[0]] / 10 : Math.abs(ca[0] - site[0]) + Math.abs(ca[1] - site[1])) * TILE_KFT;
    let local = 0;
    for (const b of S.state.buildings) if (tractIdAt(M, b.x, b.y) === t.id) { const st = stOf(S, b); if (st) { const u = sf[st[1] * M.W + st[0]]; if (u < U16) local = Math.max(local, u / 10 * TILE_KFT); } }
    if (feeder + local + LOOP.dropKft <= POWER_TIERS[tier].reachKft + CABINETS.sai.reachBonus * tier) kind = 'sai';
  }
  const est = A.buildCabinet(S, { kind, x: site[0], y: site[1], tract: t.id }, true);
  return { ...est, kind, site };
}

// act('addTract', {id, tract, via?}): take tract `tract` (id from M.tracts / sim.tractAt) into node `id`'s
// service area. Beyond reach → ok:false with `options` (power / coils / cabinet / cabinetHand).
// via:'cabinet' builds a cabinet for the tract instead (cross-connect or DLC/FTTN, auto-sited).
function addTract(S, args, dry) {
  const G = S.state, M = S.map;
  ensureTracts(M);
  const n = S.nodeById.get(args.id);
  if (!n || !(n.type === 'co' || n.type === 'cab')) return { ok: false, cost: 0, msg: 'Pick a Central Office or cabinet first' };
  let tid = args.tract;
  if (tid == null && args.x != null) tid = tractIdAt(M, args.x, args.y);
  const t = M.tracts[tid];
  if (!t) return { ok: false, cost: 0, msg: 'Pick a tract (a block of homes between the arterials)' };
  if (!rectIntersects(t, G.unlocked)) return { ok: false, cost: 0, msg: 'That tract is outside the area you can build in yet' };
  const info = tractInfo(S, tid, n);
  if (args.via === 'cabinet') {
    const cp = cabinetPlan(S, t, info);
    if (!cp.ok) return { ...cp, tract: info };
    if (dry) return { ok: true, cost: cp.cost, msg: `${CABINETS[cp.kind].label} at ${cp.site[0]}, ${cp.site[1]} to serve this tract (${info.homes} buildings, ${info.units} units)`, tract: info, site: cp.site, kind: cp.kind };
    const r = A.buildCabinet(S, { kind: cp.kind, x: cp.site[0], y: cp.site[1], tract: tid }, false);
    if (!r.ok) return { ...r, tract: info };
    const cab = S.nodeById.get(r.id);
    assignServing(S); G._rev.network++; G._rev.layer++;
    return { ok: true, cost: r.cost, msg: `${cab.name} will serve the tract`, id: cab.id, tract: info };
  }
  if (tractCovered(S, n, t)) return { ok: false, cost: 0, msg: 'Already in its service area', tract: info };
  if (n.kind === 'fdh') return addTractFiber(S, n, t, info, dry);
  // lots no street reaches can never be wired from anywhere: they don't block the tract
  const fits = info.unreachable < Math.max(1, info.lots) && info.worstKft <= info.reachKft;
  if (!fits) {
    const options = [];
    const host = n.type === 'co' ? n : n.kind === 'sai' ? coOf(S, n) : null;
    if (host && info.unreachable < info.lots) {
      // offer loop power only when a tier this year's catalogue has actually reaches the far homes:
      // the next tier (one upgrade), or a later one (say how many steps and what they cost in all)
      const cur = host.powerTier || 0, bonus = n.kind === 'sai' ? CABINETS.sai.reachBonus : 0;
      const reachAt = t => POWER_TIERS[t].reachKft + bonus * t + (info.coiled ? COIL_EXTRA_KFT : 0);
      let need = -1, total = 0;
      for (let t = cur + 1; t < POWER_TIERS.length && G.time.year >= (POWER_TIERS[t].year || 0); t++) { total += POWER_TIERS[t].cost; if (info.worstKft <= reachAt(t)) { need = t; break; } }
      if (need > 0) {
        const nt = cur + 1, steps = need - cur;
        const e = S.estimate('upgradeNode', { id: host.id, what: 'power' });
        const label = steps === 1 ? `Upgrade ${host.name} loop power: reach ${reachAt(nt)} kft covers the ${info.worstKft.toFixed(1)} kft loops`
          : `Upgrade ${host.name} loop power to ${reachAt(nt)} kft — still short by ${(info.worstKft - reachAt(nt)).toFixed(1)} kft; ${steps} upgrades (${fmtMoney(total)} in all) reach ${reachAt(need)} kft`;
        options.push({ kind: 'power', label, action: 'upgradeNode', args: { id: host.id, what: 'power' }, cost: e.cost || POWER_TIERS[nt].cost, covers: steps === 1, steps, totalCost: total, enabled: !!e.ok, why: e.ok ? '' : e.msg });
      }
    }
    const coilHost = n.type === 'co' ? n : n.kind === 'sai' ? n : null;
    if (G.rules.allowCoils === 'yes' && coilHost && !coilHost.coils && info.unreachable < info.lots && info.worstKft <= reachFor(S, n, false) + COIL_EXTRA_KFT) {
      const e = S.estimate('upgradeNode', { id: coilHost.id, what: 'coils', arg: true });
      options.push({ kind: 'coils', label: `Load-coil the long loops: reach ${reachFor(S, n, false) + COIL_EXTRA_KFT} kft covers the ${info.worstKft.toFixed(1)} kft loops. Coils block DSL later`, covers: true, action: 'upgradeNode', args: { id: coilHost.id, what: 'coils', arg: true }, cost: e.cost || 0, enabled: !!e.ok, why: e.ok ? '' : e.msg });
    }
    const cp = cabinetPlan(S, t, info);
    options.push({ kind: 'cabinet', label: 'Needs a cabinet: place one automatically', action: 'addTract', args: { id: n.id, tract: tid, via: 'cabinet' }, cost: cp.cost || 0, enabled: !!cp.ok, why: cp.ok ? '' : cp.msg, cabinet: cp.kind, site: cp.site || null });
    options.push({ kind: 'cabinetHand', label: 'Place the cabinet yourself', tool: 'cabinet', cabinet: cp.kind || 'dlc', tract: tid });
    const msg = info.unreachable >= info.lots ? `No street connects ${n.name} to this tract` : `Too far: the far homes are ${info.worstKft.toFixed(1)} kft from ${n.name}; its loops reach ${info.reachKft} kft`;
    return { ok: false, cost: 0, msg, tract: info, options };
  }
  const cost = TRACTS.addCost;
  const e = charge(S, cost, dry); if (e) return { ...e, tract: info };
  if (dry) return { ok: true, cost, msg: `Add ${info.homes} buildings (${info.units} units) · worst loop ${info.worstKft.toFixed(1)} kft of ${info.reachKft} kft reach${info.unreachable ? ` · ${info.unreachable} lots no street reaches` : ''}`, tract: info };
  if (cost > 0) spend(S, cost, null, false);
  n.tracts = [...(n.tracts || []), tid];
  assignServing(S); G._rev.network++; G._rev.layer++;
  return { ok: true, cost, msg: `${n.name} now serves this tract (${info.units} units)`, tract: info };
}
// A fiber hub taking in a tract is a build, priced like the hub's own area (actions.js buildCabinet): the
// fiber pass for the homes the tract adds plus OLT ports for them on the hub's CO. A crew then passes the
// homes (fiber street cable, plant.js fiberPass) and the tract joins the area when that job is done.
// Size limit: like setRect, the hub's whole area (rectangle + tracts, counting tracts on order) may span at
// most CABINETS.fdh.maxRect tiles each way.
const tractJobs = (S, n) => S.state.projects.filter(p => p.apply && p.apply.t === 'tractPass' && p.apply.id === n.id);
function addTractFiber(S, n, t, info, dry) {
  const G = S.state, M = S.map, max = CABINETS.fdh.maxRect;
  const no = (msg, extra = {}) => ({ ok: false, cost: 0, msg, tract: info, ...extra });
  const jobs = tractJobs(S, n);
  if (jobs.some(p => p.apply.tract === t.id)) return no('A crew is already passing that tract with fiber');
  const co = S.nodeById.get(n.parent);
  if (!co || co.type !== 'co') return no('This fiber hub has no Central Office to light it');
  const r = areaBounds(S, n);
  for (const q of [t, ...jobs.map(p => M.tracts[p.apply.tract])]) if (q) { r.x0 = Math.min(r.x0, q.x0); r.y0 = Math.min(r.y0, q.y0); r.x1 = Math.max(r.x1, q.x1); r.y1 = Math.max(r.y1, q.y1); }
  const w = r.x1 - r.x0 + 1, h = r.y1 - r.y0 + 1;
  if (w > max || h > max) {
    const U = G.unlocked, rect = { x0: Math.max(t.x0, U.x0), y0: Math.max(t.y0, U.y0), x1: Math.min(t.x1, U.x1), y1: Math.min(t.y1, U.y1) };
    const e = A.brush(S, { rect, order: 'fttp' }, true);
    return no(`Too big for one fiber hub: its area would span ${w} × ${h} tiles and a hub's splitters cover ${max} × ${max}. This tract needs a hub of its own`,
      { options: [{ kind: 'fiberHub', label: 'Build a fiber hub for this tract', action: 'brush', args: { rect, order: 'fttp' }, cost: e.cost || 0, enabled: !!e.ok, why: e.ok ? '' : e.msg }] });
  }
  let units = 0, homes = 0;
  for (const b of G.buildings) if (tractIdAt(M, b.x, b.y) === t.id && !inArea(S, n, b.x, b.y)) { units += b.units; homes++; }
  const fp = fiberPassCost(S, co, units), cost = fp.cost;
  const e = charge(S, cost, dry); if (e) return { ...e, tract: info };
  const what = `fiber pass for ${units} units in ${homes} buildings (${fmtMoney(fp.pass)})${fp.ports ? ` + ${fp.ports} ${PON[fp.tech].label} port${fp.ports > 1 ? 's' : ''} at ${co.name} (${fmtMoney(cost - fp.pass)})` : ''}`;
  if (dry) return { ok: true, cost, msg: `Add this tract: ${what}`, tract: info, units, oltPorts: fp.ports };
  spend(S, cost);
  if (fp.ports) {
    if (!co.olt) co.olt = { tech: fp.tech, ports: 0 };
    co.olt.ports += fp.ports;
    // hubs from old saves carry no port count: start from what demolishing one would have handed back
    if (n.oltPorts == null) n.oltPorts = Math.max(1, Math.ceil(G.buildings.reduce((a, b) => a + (inRect(n.rect, b.x, b.y) ? b.units : 0), 0) * 0.6 / 32));
    n.oltPorts += fp.ports; // handed back to the CO with the tract (removeTract) or the hub (demolish)
    (n.tractPorts = n.tractPorts || {})[t.id] = fp.ports;
  }
  const setJob = G.projects.find(p => p.apply && p.apply.t === 'node' && p.apply.id === n.id);
  addProject(S, { label: `Fiber pass for ${n.name}`, kind: 'cabinet', dur: 0.02 + units * 0.0006, apply: { t: 'tractPass', id: n.id, tract: t.id }, x: n.x, y: n.y, after: setJob ? [setJob.id] : [] });
  G._rev.network++; G._rev.layer++;
  return { ok: true, cost, msg: `${n.name}: crews will pass this tract with fiber (${units} units)`, tract: info, units, oltPorts: fp.ports };
}
// act('removeTract', {id, tract}): drop a tract from a node's service area (or call off a fiber hub's
// pass of it). A fiber hub hands the tract's OLT ports back to its CO; nothing is refunded.
function removeTract(S, { id, tract }, dry) {
  const G = S.state, n = S.nodeById.get(id);
  const job = n ? tractJobs(S, n).find(p => p.apply.tract === tract) : null;
  if (!n || !((n.tracts && n.tracts.includes(tract)) || job)) return { ok: false, cost: 0, msg: 'That tract is not part of this area' };
  if (dry) return { ok: true, cost: 0, msg: job ? 'Call off the fiber pass of this tract' : 'Remove this tract from the service area (its homes need another server)' };
  if (n.tracts) n.tracts = n.tracts.filter(t => t !== tract);
  if (job) { G.projects = G.projects.filter(p => p !== job); G._rev.work = (G._rev.work || 0) + 1; }
  const ports = n.tractPorts ? n.tractPorts[tract] || 0 : 0;
  if (ports) {
    const co = S.nodeById.get(n.parent);
    if (co && co.olt) co.olt.ports = Math.max(0, co.olt.ports - ports);
    n.oltPorts = Math.max(0, (n.oltPorts || 0) - ports);
    delete n.tractPorts[tract];
  }
  assignServing(S); G._rev.network++; G._rev.layer++;
  return { ok: true, cost: 0, msg: job ? 'Fiber pass called off' : 'Tract removed from the service area' };
}

// ---------- flows ride the cables (N11) ----------
// Legs from a building outward to its serving node: drop, then street cable (split into aerial /
// underground runs), ending at the node. Fiber homes follow the fiber street cable.
export function legsToNode(S, b, n) {
  const G = S.state, M = S.map, W = M.W;
  const legs = [];
  const st = stOf(S, b);
  const bc = bCenter(b), nc = nodeCenter(n);
  if (!st) { legs.push({ kind: 'dist', pts: [bc, nc], ug: false, nodeId: n.id }); return legs; }
  const si = st[1] * W + st[0];
  const D = b.fiber ? (G.fdist || {}) : G.dist;
  legs.push({ kind: 'drop', pts: [bc, st], ug: !!(b.ug || (S.power && S.power[si] === 2) || isUgCode(G.dist[si] || 0)), nodeId: n.id });
  let pts = distRoute(S, b, n);
  if (!pts) {
    const a = nodeAccess(S, n), path = streetPathTiles(S, si, a[1] * W + a[0], 8000);
    pts = path ? path.map(i => [i % W, (i / W) | 0]) : [st, a];
  }
  // split into runs by aerial/underground
  const ugAt = (p) => { const i = p[1] * W + p[0], c = D[i]; return b.fiber ? (S.power ? S.power[i] === 2 : false) : isUgCode(c || 0) || (!c && S.power && S.power[i] === 2); };
  let cur = null;
  for (const p of pts) {
    const u = ugAt(p);
    if (!cur || cur.ug !== u) { const prevPt = cur ? cur.pts[cur.pts.length - 1] : null; cur = { kind: 'dist', pts: prevPt ? [prevPt] : [], ug: u, nodeId: n.id }; legs.push(cur); }
    cur.pts.push(p);
  }
  if (cur) cur.pts.push(nc); else legs.push({ kind: 'dist', pts: [st, nc], ug: false, nodeId: n.id });
  return legs;
}
// Link legs from node n up to the first node of type `until` ('co' or 'hub').
export function upLegs(S, n, until = 'co') {
  const legs = [];
  let m = n, g = 0;
  while (m && m.type !== until && g++ < 12) {
    const l = S.linkById.get(m.link);
    if (!l) break;
    legs.push({ kind: 'link', pts: l.a === m.id ? l.path.slice() : l.path.slice().reverse(), ug: !!l.ug, linkId: l.id, nodeId: m.id });
    m = S.nodeById.get(m.parent);
    if (until === 'hub' && m && m.type === 'hub') break;
  }
  return legs;
}
// Every leg from building b to its CO: drop → street cable → feeder(s).
export function legsOf(S, b) {
  if (!b || !b.node) return null;
  const n = S.nodeById.get(b.node);
  if (!n) return null;
  const legs = legsToNode(S, b, n);
  if (n.type !== 'co') for (const l of upLegs(S, n, 'co')) legs.push(l);
  return legs;
}
export const reverseLegs = (legs) => legs.slice().reverse().map(l => ({ ...l, pts: l.pts.slice().reverse() }));
export function flattenLegs(legs) {
  const out = [];
  for (const l of legs) for (const p of l.pts) { const q = out[out.length - 1]; if (!q || q[0] !== p[0] || q[1] !== p[1]) out.push(p); }
  return out;
}

// ---------- registration ----------
// Called once from actions.js: adds this module's actions to the ACTIONS table.
export function registerSimRouting(ACTIONS) {
  A = ACTIONS;
  ACTIONS.wireRoute = wireRoute;
  ACTIONS.addTract = addTract;
  ACTIONS.removeTract = removeTract;
  ACTIONS.ispBackhaul = ispBackhaul;
}
