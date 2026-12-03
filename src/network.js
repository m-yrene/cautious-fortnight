// Network topology: nodes, Mini Metro-style octilinear runs, service blocks, routing.
import { BLOCK, MEDIA, OPTICS, HUB_UPLINK } from './config.js';
import { step } from './util.js';

export const NODE_LABEL = { co: 'Central Office', cab: 'Cabinet', ext: 'Long Loop', hub: 'Toll Point', tower: 'Cell Site', isp: 'ISP POP' };

export const blockHalf = (n) => BLOCK[n.type] ?? -1;
export function inBlock(n, x, y) {
  const h = blockHalf(n);
  return h >= 0 && Math.abs(x - n.x) <= h && Math.abs(y - n.y) <= h;
}
export const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));

/**
 * Octilinear route between two grid points: one diagonal leg and one straight leg,
 * like a Mini Metro line. flip=false → diagonal first.
 */
export function octPath(ax, ay, bx, by, flip = false) {
  const dx = bx - ax, dy = by - ay;
  const adx = Math.abs(dx), ady = Math.abs(dy);
  const d = Math.min(adx, ady);
  const sx = Math.sign(dx), sy = Math.sign(dy);
  let mid;
  if (d === 0 || adx === ady) return [[ax, ay], [bx, by]];
  if (!flip) mid = [ax + sx * d, ay + sy * d];
  else mid = [bx - sx * d, by - sy * d];
  return [[ax, ay], mid, [bx, by]];
}
export function pathLength(path) {
  let L = 0;
  for (let i = 1; i < path.length; i++) {
    const dx = Math.abs(path[i][0] - path[i - 1][0]), dy = Math.abs(path[i][1] - path[i - 1][1]);
    L += Math.min(dx, dy) * Math.SQRT2 + Math.abs(dx - dy);
  }
  return Math.round(L * 10) / 10;
}
/** Integer tiles a path passes through (for fire/quake damage). */
export function pathTiles(path) {
  const out = [];
  for (let i = 1; i < path.length; i++) {
    let [x, y] = path[i - 1];
    const [bx, by] = path[i];
    const sx = Math.sign(bx - x), sy = Math.sign(by - y);
    out.push([x, y]);
    while (x !== bx || y !== by) {
      if (x !== bx) x += sx;
      if (y !== by) y += sy;
      out.push([x, y]);
    }
  }
  return out;
}

/** What a run between two node types *is*. */
export function linkKind(a, b) {
  const t = [a.type, b.type].sort().join('-');
  switch (t) {
    case 'cab-co': case 'co-ext': case 'cab-ext': return 'feeder';
    case 'co-co': case 'co-hub': return 'trunk';
    case 'co-tower': case 'hub-tower': return 'backhaul';
    case 'co-isp': case 'hub-isp': return 'transit';
    default: return null;
  }
}

export const opticsFor = (year) => step(OPTICS, year);
export function linkMbps(l) {
  if (l.media === 'fiber') return l.optics;
  return MEDIA[l.media].mbps;
}
export function hubUplinkMbps(hub) {
  return hub.uplink === 'fiber' ? hub.optics : HUB_UPLINK[hub.uplink].mbps;
}

export const nodeById = (s, id) => s._.nodeById.get(id);
export function linksOf(s, node) {
  return s.links.filter((l) => l.a === node.id || l.b === node.id);
}
export const other = (l, id) => (l.a === id ? l.b : l.a);

/** The feeder that connects a cabinet / long loop up toward its CO. */
export function parentFeeder(s, node) {
  if (node.type !== 'cab' && node.type !== 'ext') return null;
  for (const l of s.links) {
    if (l.kind !== 'feeder') continue;
    if (l.a !== node.id && l.b !== node.id) continue;
    const o = nodeById(s, other(l, node.id));
    if (!o) continue;
    if (node.type === 'cab' && o.type === 'co') return l;
    if (node.type === 'ext' && (o.type === 'co' || o.type === 'cab')) return l;
  }
  return null;
}
/** Walk feeders to the serving CO. Returns {co, chain: [links...], loop: tiles}. */
export function feederChain(s, node) {
  const chain = [];
  let cur = node, loop = 0;
  for (let i = 0; i < 4 && cur.type !== 'co'; i++) {
    const l = parentFeeder(s, cur);
    if (!l) return { co: null, chain, loop };
    chain.push(l);
    loop += l.len;
    cur = nodeById(s, other(l, cur.id));
  }
  return { co: cur.type === 'co' ? cur : null, chain, loop };
}

/**
 * Shortest paths (by cable length) from every trunk-graph node to the hub.
 * `skip` is a Set of link ids / node ids treated as failed.
 */
export function routeToHub(s, skip = new Set()) {
  const hub = s.nodes.find((n) => n.type === 'hub');
  const dist = new Map(), via = new Map();
  const adj = new Map();
  for (const l of s.links) {
    if (l.kind === 'feeder' || skip.has(l.id)) continue;
    if (!adj.has(l.a)) adj.set(l.a, []);
    if (!adj.has(l.b)) adj.set(l.b, []);
    adj.get(l.a).push(l);
    adj.get(l.b).push(l);
  }
  dist.set(hub.id, 0);
  const open = [hub.id];
  while (open.length) {
    open.sort((a, b) => dist.get(a) - dist.get(b));
    const u = open.shift();
    for (const l of adj.get(u) || []) {
      const v = other(l, u);
      if (skip.has(v)) continue;
      const vn = nodeById(s, v);
      // towers and ISPs are leaves: traffic never transits through them
      const un = nodeById(s, u);
      if (un && (un.type === 'tower' || un.type === 'isp')) continue;
      const nd = dist.get(u) + l.len + 0.5;
      if (!dist.has(v) || nd < dist.get(v)) {
        dist.set(v, nd);
        via.set(v, l.id);
        if (!open.includes(v) && vn) open.push(v);
      }
    }
  }
  return { hub, dist, via };
}
/** List of link ids from node to hub given a routing result. */
export function pathLinks(s, route, nodeId) {
  const out = [];
  let cur = nodeId, guard = 0;
  while (cur !== route.hub.id && guard++ < 200) {
    const lid = route.via.get(cur);
    if (lid == null) return null;
    out.push(lid);
    cur = other(s._.linkById.get(lid), cur);
  }
  return out;
}

export function reindex(s) {
  s._ = s._ || {};
  s._.nodeById = new Map(s.nodes.map((n) => [n.id, n]));
  s._.linkById = new Map(s.links.map((l) => [l.id, l]));
  s._.bById = new Map(s.buildings.map((b) => [b.id, b]));
}
