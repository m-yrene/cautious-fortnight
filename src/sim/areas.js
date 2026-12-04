// Service areas: a CO's or cabinet's area = its rectangle PLUS the tracts it has taken in.
// A tract is a superblock between arterials (split at the freeway), the unit the player adds to an area.
// Pure sim (no DOM/THREE). All serving-membership checks go through inArea().
import { ROAD } from '../config.js';
import { inRect } from './util.js';

// ---------- tracts (derived from the map, never saved) ----------
// M.tracts = [{id, x0, y0, x1, y1, cx, cy}] (inclusive rect of the superblock interior);
// M.tractId = Int16Array(W*H): tract id per tile, -1 on arterials/freeway.
export function ensureTracts(M) {
  if (M.tracts) return M.tracts;
  const W = M.W, H = M.H;
  // arterial lines: columns / rows that are mostly arterial
  const colArt = [], rowArt = [];
  for (let x = 0; x < W; x++) { let n = 0; for (let y = 0; y < H; y++) if (M.road[y * W + x] === ROAD.ARTERIAL) n++; if (n > H * 0.3) colArt.push(x); }
  for (let y = 0; y < H; y++) { let n = 0; for (let x = 0; x < W; x++) if (M.road[y * W + x] === ROAD.ARTERIAL) n++; if (n > W * 0.3) rowArt.push(y); }
  const fwy = M.freewayY;
  // band edges: arterials (and the freeway) separate tracts
  const cuts = (lines, max, extra) => {
    const c = [...new Set([...lines, ...extra])].sort((a, b) => a - b);
    const bands = []; let s = 0;
    for (const v of c) { if (v - 1 >= s) bands.push([s, v - 1]); s = v + 1; }
    if (s <= max - 1) bands.push([s, max - 1]);
    return bands.filter(([a, b]) => b - a >= 1);
  };
  const xs = cuts(colArt, W, []);
  const ys = cuts(rowArt, H, fwy != null ? [fwy, fwy + 1] : []);
  const tracts = [];
  const tractId = new Int16Array(W * H).fill(-1);
  for (const [y0, y1] of ys) for (const [x0, x1] of xs) {
    const id = tracts.length;
    tracts.push({ id, x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 });
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (M.road[y * W + x] !== ROAD.ARTERIAL && M.road[y * W + x] !== ROAD.FREEWAY) tractId[y * W + x] = id;
  }
  M.tracts = tracts; M.tractId = tractId;
  return tracts;
}
export function tractIdAt(M, x, y) {
  if (!M.tractId) ensureTracts(M);
  return M.inb(x, y) ? M.tractId[y * M.W + x] : -1;
}
export function tractAt(S, x, y) { const id = tractIdAt(S.map, x, y); return id >= 0 ? S.map.tracts[id] : null; }

// ---------- serving membership ----------
// Is tile (x, y) inside node n's service area (rect + tracts)?
export function inArea(S, n, x, y) {
  if (!n) return false;
  if (n.rect && inRect(n.rect, x, y)) return true;
  if (n.tracts && n.tracts.length) { const t = tractIdAt(S.map, x, y); return t >= 0 && n.tracts.includes(t); }
  return false;
}
// Bounding box of a node's whole service area.
export function areaBounds(S, n) {
  const r = n.rect ? { ...n.rect } : { x0: n.x, y0: n.y, x1: n.x, y1: n.y };
  if (n.tracts) for (const id of n.tracts) {
    const t = S.map.tracts && S.map.tracts[id]; if (!t) continue;
    r.x0 = Math.min(r.x0, t.x0); r.y0 = Math.min(r.y0, t.y0); r.x1 = Math.max(r.x1, t.x1); r.y1 = Math.max(r.y1, t.y1);
  }
  return r;
}
// Tracts wholly inside the node's rectangle count as included too.
export function tractCovered(S, n, t) {
  if (n.tracts && n.tracts.includes(t.id)) return true;
  return !!n.rect && t.x0 >= n.rect.x0 && t.x1 <= n.rect.x1 && t.y0 >= n.rect.y0 && t.y1 <= n.rect.y1;
}
