// Terrain (one merged mesh), structures (flood channel, sunken freeway with retaining/sound walls and
// overpasses, wash bridges, map-edge walls: one mesh), road markings (one mesh), hazard overlay,
// streetlight positions.
// groundH(x, z) is the height of the *visible surface* at a world point: bridge and overpass decks, the
// sunken freeway lanes, the channel's concrete profile, else the terrain. Everything that stands on or
// drives over the ground (poles, cable, trucks, particles, previews, lights) uses it.
import * as THREE from 'three';
import { TERRAIN, ROAD, ZONE, HAZARD, CHANNEL, FREEWAY } from '../config.js';
import { polyDistGrid } from '../sim/mapgen.js';
import { litMaterial, lin } from './materials.js';
import { Ribbon } from './ribbon.js';
import { GB } from './geo.js';

const FWY_H = FREEWAY.surfaceH;
const SKIRT_Y = -0.4;
const DECK_LIFT = 0.004; // wash-bridge decks sit a hair above the street they continue (no z-fighting)

// ---------- pure map helpers (no THREE; crews/particles use them through the terrain object too) ----------
const rd = (M, x, y) => (x >= 0 && y >= 0 && x < M.W && y < M.H) ? M.road[y * M.W + x] : 0;
// freeway tile carrying an arterial overpass deck (the deck runs north-south, across the freeway)
export function isOverpass(M, x, y) { return rd(M, x, y) === ROAD.FREEWAY && !!(M.overpass && M.overpass[y * M.W + x]); }
// can a vehicle be on this tile? streets, and freeway tiles only on an overpass deck (never the sunken lanes)
export function isDrivable(M, x, y) {
  const r = rd(M, x, y);
  return r === ROAD.LOCAL || r === ROAD.ARTERIAL || (r === ROAD.FREEWAY && isOverpass(M, x, y));
}
// can a vehicle step from tile (x0, y0) to the 8-neighbour (x1, y1)? Both drivable; overpass decks only
// straight through (north-south); diagonal steps only along a diagonal road (neither orthogonal tile drivable).
export function canDrive(M, x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0;
  if ((!dx && !dy) || Math.abs(dx) > 1 || Math.abs(dy) > 1) return false;
  if (!isDrivable(M, x0, y0) || !isDrivable(M, x1, y1)) return false;
  if (dx && (isOverpass(M, x0, y0) || isOverpass(M, x1, y1))) return false;
  if (dx && dy) return !isDrivable(M, x1, y0) && !isDrivable(M, x0, y1);
  return true;
}

export function createTerrain(sim, U) {
  const M = sim.map, W = M.W, H = M.H, N = W * H, CW = W + 1;
  const C = CHANNEL;
  const ovp = M.overpass || new Uint8Array(N);
  const isFwy = (i) => M.road[i] === ROAD.FREEWAY;
  const roadAt = (x, y) => rd(M, x, y);
  const isRoad = (x, y) => roadAt(x, y) > 0;
  const fwyAt = (x, y) => roadAt(x, y) === ROAD.FREEWAY;
  const ovpAt = (x, y) => isOverpass(M, x, y);

  // ---- the flood channel: distance field to its centreline, band tiles, exact distance buckets ----
  const line = M.washLine || (M.wash || []).map(p => [p[0] + 0.5, p[1] + 0.5]);
  const GW2 = 2 * W + 1;
  const g2 = line.length > 1 ? polyDistGrid(line, W, H, 2, C.lip + 2.6) : new Float32Array(GW2 * (2 * H + 1)).fill(Infinity);
  const cDist = (cx, cy) => g2[(2 * cy) * GW2 + 2 * cx];
  const band = new Uint8Array(N);   // tiles the drawn channel (out to its lip) touches
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let m = Infinity;
    for (let b = 0; b <= 2; b++) for (let a = 0; a <= 2; a++) m = Math.min(m, g2[(2 * y + b) * GW2 + 2 * x + a]);
    if (m < C.lip) band[y * W + x] = 1;
  }
  const bridge = new Uint8Array(N); // street tiles over the channel: a deck at street level
  for (let i = 0; i < N; i++) if (band[i] && M.road[i] && !isFwy(i)) bridge[i] = 1;
  const segs = new Map();           // band tile → indices of nearby centreline segments
  for (let s = 1; s < line.length; s++) {
    const [ax, az] = line[s - 1], [bx, bz] = line[s], r = C.lip + 1;
    for (let y = Math.max(0, Math.floor(Math.min(az, bz) - r)); y <= Math.min(H - 1, Math.floor(Math.max(az, bz) + r)); y++)
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - r)); x <= Math.min(W - 1, Math.floor(Math.max(ax, bx) + r)); x++) {
        const i = y * W + x;
        if (!band[i]) continue;
        let a = segs.get(i); if (!a) segs.set(i, a = []);
        a.push(s);
      }
  }
  const chanDist = (x, z) => chanDistT(Math.floor(z) * W + Math.floor(x), x, z);
  function chanDistT(i, x, z) {
    const a = segs.get(i);
    if (!a) return Infinity;
    let best = Infinity;
    for (const s of a) {
      const [ax, az] = line[s - 1], [bx, bz] = line[s];
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
      let t = ((x - ax) * dx + (z - az) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(x - ax - t * dx, z - az - t * dz);
      if (d < best) best = d;
    }
    return best;
  }
  // the freeway cut (rows fz0..fz1 in world z); the channel floor dips to pass under it in a culvert
  const fz0 = M.freewayY ?? -99, fz1 = M.freewayY !== undefined ? M.freewayY + 2 : -99;
  const inCut = (z) => z > fz0 + 1e-6 && z < fz1 - 1e-6;
  function floorAt(z) {
    const dz = z < fz0 ? fz0 - z : z > fz1 ? z - fz1 : 0;
    const t = Math.min(1, dz / C.dipRun), k = 1 - t * t * (3 - 2 * t);
    return C.floorH + (C.dipFloorH - C.floorH) * k;
  }
  // channel surface at distance d (< lip) from the centreline
  function profile(d, z) {
    if (d >= C.lip - 0.1) return C.bankH * Math.max(0, (C.lip - d) / 0.1); // bevelled lip, flush with the ground
    if (d >= C.bank) return C.bankH;
    const f = floorAt(z);
    if (d <= C.foot) return f;
    return f + (C.bankH - f) * (d - C.foot) / (C.bank - C.foot);
  }

  // ---- corner heights (ground without the channel cut; the freeway's own verts are sunken) ----
  const dry = new Float32Array(CW * (H + 1));
  for (let cy = 0; cy <= H; cy++) for (let cx = 0; cx <= W; cx++) {
    let s = 0, ws = 0, rs = 0, rn = 0;
    for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const i = y * W + x;
      if (isFwy(i)) continue;
      if (M.terrain[i] === TERRAIN.WASH && !M.road[i]) continue;
      const h = M.elev[i];
      ws += h; s++;
      if (M.road[i]) { rs += h; rn++; }
    }
    let h = rn ? rs / rn : s ? ws / s : 0;
    const d = cDist(cx, cy);
    if (d < C.lip + 2.6) h = Math.min(h, C.bankH - 0.005 + Math.max(0, d - C.lip) * 0.9); // slope down to the lip
    dry[cy * CW + cx] = h;
  }
  const ch = dry;
  const corner = (cx, cy) => ch[Math.max(0, Math.min(H, cy)) * CW + Math.max(0, Math.min(W, cx))];
  // height on a tile's two triangles (exactly as the terrain mesh is triangulated: diagonal (x,y)-(x+1,y+1))
  function triH(arr, x, z) {
    const ix = Math.max(0, Math.min(W - 1, Math.floor(x))), iz = Math.max(0, Math.min(H - 1, Math.floor(z)));
    const fx = x - ix, fz = z - iz, o = iz * CW + ix;
    const a = arr[o], b = arr[o + 1], c = arr[o + CW], d = arr[o + CW + 1];
    return fx >= fz ? a + (b - a) * fx + (d - b) * fz : a + (d - c) * fx + (c - a) * fz;
  }
  // Channel tiles get a finer terrain grid (SUB×SUB quads) carved just under the channel's concrete,
  // so the ground neither pokes through the steep walls nor leaves a hollow beyond the lip.
  const SUB = 4, SV = SUB + 1;
  const subOff = new Int32Array(N).fill(-1);
  let subCount = 0;
  for (let i = 0; i < N; i++) if (band[i] && !isFwy(i)) subOff[i] = (subCount++) * SV * SV;
  const subH = new Float32Array(subCount * SV * SV);
  for (let i = 0; i < N; i++) {
    const o = subOff[i];
    if (o < 0) continue;
    const x = i % W, y = (i / W) | 0;
    for (let b = 0; b <= SUB; b++) for (let a = 0; a <= SUB; a++) {
      const sx = x + a / SUB, sz = y + b / SUB;
      let h = triH(dry, sx, sz);
      const d = chanDistT(i, sx, sz);
      if (d < C.lip) h = Math.min(h, profile(d, sz) - (d >= C.bank ? 0.02 : 0.2));
      else h = Math.min(h, -0.03 + Math.max(0, d - C.lip - 0.05) * 0.6);
      subH[o + b * SV + a] = h;
    }
  }
  function subAt(i, x, z) {
    const o = subOff[i], tx = i % W, tz = (i / W) | 0;
    const gx = Math.min(SUB - 1e-6, Math.max(0, (x - tx) * SUB)), gz = Math.min(SUB - 1e-6, Math.max(0, (z - tz) * SUB));
    const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz, k = o + iz * SV + ix;
    const a = subH[k], b = subH[k + 1], c = subH[k + SV], d = subH[k + SV + 1];
    return fx >= fz ? a + (b - a) * fx + (d - b) * fz : a + (d - c) * fx + (c - a) * fz;
  }
  // overpass decks: per tile, the freeway rows they span (north edge zN, south edge zS)
  const ovN = new Int16Array(N), ovS = new Int16Array(N);
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
    if (!ovpAt(x, y) || ovpAt(x, y - 1)) continue;
    let y1 = y; while (ovpAt(x, y1 + 1)) y1++;
    for (let k = y; k <= y1; k++) { ovN[k * W + x] = y; ovS[k * W + x] = y1 + 1; }
  }
  const edgeH = (x, cz) => { const ix = Math.max(0, Math.min(W - 1, Math.floor(x))), f = x - ix; return dry[cz * CW + ix] * (1 - f) + dry[cz * CW + ix + 1] * f; };
  function deckH(x, z) {
    const i = Math.floor(z) * W + Math.floor(x), zN = ovN[i], zS = ovS[i];
    const hN = edgeH(x, zN), hS = edgeH(x, zS);
    return hN + (hS - hN) * Math.max(0, Math.min(1, (z - zN) / (zS - zN)));
  }
  // the visible surface
  function groundH(x, z) {
    if (!(x >= 0 && z >= 0 && x < W && z < H)) return 0;
    const i = Math.floor(z) * W + Math.floor(x);
    if (isFwy(i)) return ovp[i] ? deckH(x, z) : FWY_H;
    if (bridge[i]) return triH(dry, x, z) + DECK_LIFT;
    if (subOff[i] >= 0) { const d = chanDistT(i, x, z); return d < C.lip ? profile(d, z) : subAt(i, x, z); }
    return triH(dry, x, z);
  }
  // the terrain mesh itself (under decks and the channel)
  function terrainH(x, z) {
    if (!(x >= 0 && z >= 0 && x < W && z < H)) return 0;
    const i = Math.floor(z) * W + Math.floor(x);
    return isFwy(i) ? FWY_H : subOff[i] >= 0 ? subAt(i, x, z) : triH(dry, x, z);
  }
  // tile-centre height (for placing buildings): min corner so nothing floats
  function tileBase(x, y, foot = 1) {
    let m = Infinity;
    for (let dy = 0; dy <= foot; dy++) for (let dx = 0; dx <= foot; dx++) m = Math.min(m, corner(x + dx, y + dy));
    const e = (x >= 0 && y >= 0 && x < W && y < H) ? M.elev[y * W + x] : 0;
    return m === Infinity ? 0 : Math.max(m, e - 0.12);
  }

  // ---- terrain geometry: 4 verts per tile (crisp per-tile colours, facet normal); channel tiles a SUB grid ----
  const nV = (N - subCount) * 4 + subCount * SV * SV, nI = (N - subCount) * 6 + subCount * SUB * SUB * 6;
  const pos = new Float32Array(nV * 3), nor = new Float32Array(nV * 3), col = new Float32Array(nV * 3);
  const idx = new Uint32Array(nI);
  const vStart = new Uint32Array(N + 1);
  {
    let v = 0, j = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const t = y * W + x;
      vStart[t] = v;
      if (subOff[t] >= 0) {
        const so = subOff[t];
        for (let b = 0; b <= SUB; b++) for (let a = 0; a <= SUB; a++) {
          const k = so + b * SV + a, h = subH[k], o = (v + b * SV + a) * 3;
          pos[o] = x + a / SUB; pos[o + 1] = h; pos[o + 2] = y + b / SUB;
          const hx0 = subH[so + b * SV + Math.max(0, a - 1)], hx1 = subH[so + b * SV + Math.min(SUB, a + 1)];
          const hz0 = subH[so + Math.max(0, b - 1) * SV + a], hz1 = subH[so + Math.min(SUB, b + 1) * SV + a];
          const gx = (hx1 - hx0) / ((Math.min(SUB, a + 1) - Math.max(0, a - 1)) / SUB), gz = (hz1 - hz0) / ((Math.min(SUB, b + 1) - Math.max(0, b - 1)) / SUB);
          const l = Math.hypot(gx, 1, gz);
          nor[o] = -gx / l; nor[o + 1] = 1 / l; nor[o + 2] = -gz / l;
        }
        for (let b = 0; b < SUB; b++) for (let a = 0; a < SUB; a++) {
          const q = v + b * SV + a;
          idx[j++] = q; idx[j++] = q + SV + 1; idx[j++] = q + 1; idx[j++] = q; idx[j++] = q + SV; idx[j++] = q + SV + 1;
        }
        v += SV * SV;
        continue;
      }
      const f = isFwy(t), o = v * 3;
      const h00 = f ? FWY_H : corner(x, y), h10 = f ? FWY_H : corner(x + 1, y), h01 = f ? FWY_H : corner(x, y + 1), h11 = f ? FWY_H : corner(x + 1, y + 1);
      pos.set([x, h00, y, x + 1, h10, y, x + 1, h11, y + 1, x, h01, y + 1], o);
      const dx = (h10 + h11 - h00 - h01) / 2, dz = (h01 + h11 - h00 - h10) / 2;
      const l = Math.hypot(dx, 1, dz);
      for (let k = 0; k < 4; k++) { nor[o + k * 3] = -dx / l; nor[o + k * 3 + 1] = 1 / l; nor[o + k * 3 + 2] = -dz / l; }
      idx[j++] = v; idx[j++] = v + 2; idx[j++] = v + 1; idx[j++] = v; idx[j++] = v + 3; idx[j++] = v + 2;
      v += 4;
    }
    vStart[N] = v;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  const colAttr = new THREE.BufferAttribute(col, 3);
  geo.setAttribute('color', colAttr);
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, litMaterial(U));
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;

  // deterministic per-tile noise
  const hash = (x, y) => { let h = (x * 374761393 + y * 668265263) ^ 0x5bd1e995; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  const smooth = (x, y, s) => {
    const fx = x / s, fy = y / s, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
    const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
  };
  const Cc = {
    dry: lin(0xcbb88a), dry2: lin(0xb8a876), dirt: lin(0xc9ad84), lawn: lin(0x8ea55a), lawn2: lin(0x7c9a4c),
    chap: lin(0x9a9262), chapHi: lin(0x6f6b45), chapDry: lin(0xb3a578), wash: lin(0xc3c0b8), washDark: lin(0xa9a7a0),
    park: lin(0x79a24e), park2: lin(0x6c9645), local: lin(0x86888c), art: lin(0x77797e), fwy: lin(0x6b6d71), yard: lin(0xa3a866), yard2: lin(0x8f9c58),
    com: lin(0xb5ae9f), rural: lin(0xbfa874),
  };
  const tmp = [0, 0, 0];
  const mixc = (a, b, t) => { tmp[0] = a[0] + (b[0] - a[0]) * t; tmp[1] = a[1] + (b[1] - a[1]) * t; tmp[2] = a[2] + (b[2] - a[2]) * t; return tmp; };
  function tileColor(x, y) {
    const i = y * W + x, r = M.road[i], tr = M.terrain[i];
    const n = hash(x, y), sn = smooth(x, y, 7);
    if (r === ROAD.FREEWAY) return mixc(Cc.fwy, Cc.fwy, 0);
    if (r === ROAD.ARTERIAL) return mixc(Cc.art, Cc.local, n * 0.12);
    if (r === ROAD.LOCAL) return mixc(Cc.local, Cc.art, n * 0.15);
    if (tr === TERRAIN.WASH) return mixc(Cc.wash, Cc.washDark, n * 0.25);
    if (tr === TERRAIN.PARK) return mixc(Cc.park, Cc.park2, n * 0.6);
    if (tr === TERRAIN.HILL) {
      const e = Math.min(1, M.elev[i] / 3.5);
      const base = mixc(Cc.chap, Cc.chapHi, e * 0.8 + n * 0.15);
      const b0 = [base[0], base[1], base[2]];
      return mixc(b0, Cc.chapDry, sn > 0.6 ? (sn - 0.6) * 1.6 : 0);
    }
    const built = sim.bAt && sim.bAt[i] >= 0;
    const z = M.zone[i];
    if (built) {
      const b = sim.state.buildings[sim.bAt[i]];
      if (b && (b.kind === 'sfh' || b.kind === 'townhome' || b.kind === 'apartment')) return mixc(Cc.lawn, Cc.lawn2, n * 0.7);
      if (b && b.kind === 'rural') return mixc(Cc.rural, Cc.dry2, n * 0.6);
      return mixc(Cc.com, Cc.dry, n * 0.2);
    }
    if (M.lotAt && M.lotAt[i] >= 0) return mixc(Cc.dirt, Cc.dry2, n * 0.5);
    if (z === ZONE.RES) return mixc(Cc.yard, Cc.yard2, n * 0.6 + sn * 0.3);
    if (z === ZONE.COM) return mixc(Cc.com, Cc.dry, n * 0.4);
    return mixc(Cc.dry, Cc.dry2, n * 0.5 + sn * 0.4);
  }
  function recolor() {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const t = y * W + x, c = tileColor(x, y);
      for (let k = vStart[t] * 3, e = vStart[t + 1] * 3; k < e; k += 3) { col[k] = c[0]; col[k + 1] = c[1]; col[k + 2] = c[2]; }
    }
    colAttr.needsUpdate = true;
  }
  recolor();

  // ---- skirt: a ring of ground around the map (nothing under it, so the freeway cut and channel show) ----
  const skirtGeo = new THREE.BufferGeometry();
  {
    const R = 1000, Y = SKIRT_Y, p = [];
    const q = (x0, z0, x1, z1) => p.push(x0, Y, z0, x1, Y, z1, x1, Y, z0, x0, Y, z0, x0, Y, z1, x1, Y, z1);
    q(-R, -R, 0, H + R); q(W, -R, W + R, H + R); q(0, -R, W, 0); q(0, H, W, H + R);
    skirtGeo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    const n = new Float32Array(p.length), c = new Float32Array(p.length), sc = lin(0xb8a77c);
    for (let i = 0; i < p.length; i += 3) { n[i + 1] = 1; c[i] = sc[0]; c[i + 1] = sc[1]; c[i + 2] = sc[2]; }
    skirtGeo.setAttribute('normal', new THREE.BufferAttribute(n, 3));
    skirtGeo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  }
  const skirt = new THREE.Mesh(skirtGeo, litMaterial(U, { mat: { side: THREE.DoubleSide } }));
  skirt.renderOrder = -1;
  skirt.matrixAutoUpdate = false;

  // ======== structures: channel, freeway cut, overpasses, wash bridges, edge walls (one mesh) ========
  const st = new GB();
  const UP = [0, 1, 0];
  const K = {
    lip: lin(0xd8d5cc), bank: lin(0xc9c6bd), wall: lin(0xb4b1a8), floor: lin(0xa9a69e), water: lin(0x6f9fb8),
    culvert: lin(0x2c2b29), retain: lin(0xbdb6a6), sound: lin(0xcbbd9f), soundCap: lin(0xa89a7e), deckSide: lin(0xbcb8ae),
    deckUnder: lin(0x8c8a84), rail: lin(0xd6d2c8), pier: lin(0xb3afa5), barrier: lin(0xd0cdc4), soil: lin(0x9b8160), soilDark: lin(0x7d6648),
  };
  const roadCol = (r) => r === ROAD.ARTERIAL ? Cc.art : r === ROAD.FREEWAY ? Cc.fwy : Cc.local;
  // convex polygon clipped to z <= c (below) or z >= c (!below)
  function clipZ(poly, c, below) {
    const out = [];
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k], b = poly[(k + 1) % poly.length];
      const ina = below ? a[2] <= c : a[2] >= c, inb = below ? b[2] <= c : b[2] >= c;
      if (ina) out.push(a);
      if (ina !== inb) { const t = (c - a[2]) / (b[2] - a[2]); out.push(a.map((v, j) => j === 2 ? c : v + (b[j] - v) * t)); }
    }
    return out;
  }
  // triangle with optional per-vertex normals ([x,y,z,nx,ny,nz]); wound to face up
  function triN(a, b, c, colr) {
    if (a.length < 6) { st.tri(a, b, c, colr, 0, UP); return; }
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    if (ny < 0) { const t = b; b = c; c = t; }
    for (const v of [a, b, c]) { st.p.push(v[0], v[1], v[2]); st.n.push(v[3], v[4], v[5]); st.c.push(colr[0], colr[1], colr[2]); st.part.push(0); st.rnd.push(0); }
  }
  // polygon outside the freeway cut (the channel runs through a culvert under it)
  function polyOutsideCut(poly, colr) {
    const zs = poly.map(p => p[2]);
    const zmin = Math.min(...zs), zmax = Math.max(...zs);
    const emit = (q) => { for (let k = 1; k + 1 < q.length; k++) triN(q[0], q[k], q[k + 1], colr); };
    if (zmax <= fz0 || zmin >= fz1) { emit(poly); return; }
    const a = clipZ(poly, fz0, true); if (a.length >= 3) emit(a);
    const b = clipZ(poly, fz1, false); if (b.length >= 3) emit(b);
  }

  // ---- concrete flood-control channel ----
  if (line.length > 1) {
    const X = [[-C.lip, 'lip'], [-C.lip + 0.1, 'bank'], [-C.bank, 'wall'], [-C.foot, 'floor'], [-C.water, 'water'], [C.water, 'floor'], [C.foot, 'wall'], [C.bank, 'bank'], [C.lip - 0.1, 'lip'], [C.lip, null]];
    const hAt = (o, z) => { const a = Math.abs(o); return a >= C.lip - 1e-6 ? 0 : a >= C.bank ? C.bankH : a <= C.water + 1e-6 ? floorAt(z) + 0.004 : profile(a, z); };
    let prev = null;
    const rows = [];
    for (let i = 0; i < line.length; i++) {
      const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
      let dx = b[0] - a[0], dz = b[1] - a[1];
      const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      const px = -dz, pz = dx;
      const row = X.map(([o]) => { const x = line[i][0] + px * o, z = line[i][1] + pz * o; return [x, hAt(o, z), z]; });
      // smooth shading along the channel, crisp across it: each cross-section segment's normal in this row
      const nrm = [];
      for (let k = 0; k < X.length - 1; k++) {
        const dw = X[k + 1][0] - X[k][0], dh = row[k + 1][1] - row[k][1], l2 = Math.hypot(dw, dh) || 1;
        nrm.push([px * -dh / l2, dw / l2, pz * -dh / l2]);
      }
      row.nrm = nrm;
      if (prev) for (let k = 0; k < X.length - 1; k++) {
        const n0 = prev.nrm[k], n1 = nrm[k];
        polyOutsideCut([[...prev[k], ...n0], [...prev[k + 1], ...n0], [...row[k + 1], ...n1], [...row[k], ...n1]], K[X[k][1]]);
      }
      prev = row; rows.push(row);
    }
    // end caps (debris-basin headwall at the upstream end, the map edge downstream)
    for (const row of [rows[0], rows[rows.length - 1]]) {
      for (let k = 0; k < row.length - 1; k++) {
        const a = row[k], b = row[k + 1];
        if (a[1] >= C.bankH - 1e-4 && b[1] >= C.bankH - 1e-4) continue;
        polyOutsideCut([a, b, [b[0], C.bankH, b[2]], [a[0], C.bankH, a[2]]], K.wall);
      }
    }
  }

  // ---- freeway cut: retaining walls (culvert headwalls where the channel passes under), sound walls ----
  const wallQuad = (x0, x1, z, y0a, y0b, y1a, y1b, colr) => st.quad([x0, y0a, z], [x1, y0b, z], [x1, y1b, z], [x0, y1a, z], colr, 0, [0, 0, 1]);
  const soundSeg = (x0, x1, za, zb, colr) => {
    // a sound wall segment along x from x0..x1 between za..zb, base following the ground
    const b0 = groundH(x0, (za + zb) / 2) - 0.02, b1 = groundH(x1, (za + zb) / 2) - 0.02, t0 = b0 + 0.02 + FREEWAY.wallH, t1 = b1 + 0.02 + FREEWAY.wallH;
    wallQuad(x0, x1, za, b0, b1, t0, t1, colr); wallQuad(x0, x1, zb, b0, b1, t0, t1, colr);
    st.quad([x0, t0, za], [x1, t1, za], [x1, t1, zb], [x0, t0, zb], K.soundCap, 0, UP);
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!fwyAt(x, y)) continue;
    for (const [side, oy, z] of [[0, y - 1, y], [1, y + 1, y + 1]]) {
      if (oy < 0 || oy >= H || fwyAt(x, oy)) continue;
      const zo = side ? z + 1e-3 : z - 1e-3;
      for (let s = 0; s < 4; s++) {
        const xa = x + s / 4, xb = xa + 0.25;
        const ta = groundH(xa, zo), tb = groundH(xb, zo);
        const deep = (ta + tb) / 2 < FWY_H;
        wallQuad(xa, xb, z, Math.min(ta, FWY_H), Math.min(tb, FWY_H), Math.max(ta, FWY_H), Math.max(tb, FWY_H), deep ? K.culvert : K.retain);
      }
      const oi = oy * W + x;
      if (!band[oi] && !ovp[y * W + x]) soundSeg(x, x + 1, side ? z : z - 0.07, side ? z + 0.07 : z, K.sound);
    }
    // median barrier (not under an overpass: the pier stands there)
    if (fwyAt(x, y + 1) && !ovp[y * W + x]) st.box(x, FWY_H, y + 1 - 0.035, x + 1, FWY_H + 0.06, y + 1 + 0.035, K.barrier);
  }
  // ---- overpass decks: slab at street level, railings, a pier in the median ----
  const railZ = (x0, x1, zN, zS, hN, hS, ht, colr) => {
    st.quad([x0, hN, zN], [x0, hS, zS], [x0, hS + ht, zS], [x0, hN + ht, zN], colr, 0, [-1, 0, 0]);
    st.quad([x1, hN, zN], [x1, hS, zS], [x1, hS + ht, zS], [x1, hN + ht, zN], colr, 0, [1, 0, 0]);
    st.quad([x0, hN + ht, zN], [x1, hN + ht, zN], [x1, hS + ht, zS], [x0, hS + ht, zS], colr, 0, UP);
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (!ovp[i] || ovN[i] !== y) continue;
    const zN = ovN[i], zS = ovS[i], T = FREEWAY.deckT;
    const a = edgeH(x, zN), b = edgeH(x + 1, zN), c = edgeH(x, zS), d = edgeH(x + 1, zS);
    st.quad([x, a, zN], [x + 1, b, zN], [x + 1, d, zS], [x, c, zS], Cc.art, 0, UP);
    st.quad([x, a - T, zN], [x + 1, b - T, zN], [x + 1, d - T, zS], [x, c - T, zS], K.deckUnder, 0, [0, -1, 0]);
    st.quad([x, a - T, zN], [x, c - T, zS], [x, c, zS], [x, a, zN], K.deckSide, 0, [-1, 0, 0]);
    st.quad([x + 1, b - T, zN], [x + 1, d - T, zS], [x + 1, d, zS], [x + 1, b, zN], K.deckSide, 0, [1, 0, 0]);
    railZ(x, x + 0.05, zN, zS, a, c, 0.08, K.rail);
    railZ(x + 0.95, x + 1, zN, zS, b, d, 0.08, K.rail);
    for (let zm = zN + 1; zm < zS; zm++) {
      st.box(x + 0.25, FWY_H, zm - 0.06, x + 0.75, deckH(x + 0.5, zm) - T, zm + 0.06, K.pier);
    }
  }
  // ---- wash bridges: deck at street level over the channel, side fascia and railings ----
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (!bridge[i]) continue;
    const T = 0.14, r = M.road[i];
    const h = (cx, cy) => dry[cy * CW + cx] + DECK_LIFT;
    const a = h(x, y), b = h(x + 1, y), c = h(x, y + 1), d = h(x + 1, y + 1);
    st.quad([x, a, y], [x + 1, b, y], [x + 1, d, y + 1], [x, c, y + 1], roadCol(r), 0, UP);
    st.quad([x, a - T, y], [x + 1, b - T, y], [x + 1, d - T, y + 1], [x, c - T, y + 1], K.deckUnder, 0, [0, -1, 0]);
    // open edges (no road beyond): fascia + railing; edges toward more road stay open
    const edges = [[0, -1, [x, y, a], [x + 1, y, b]], [1, 0, [x + 1, y, b], [x + 1, y + 1, d]], [0, 1, [x, y + 1, c], [x + 1, y + 1, d]], [-1, 0, [x, y, a], [x, y + 1, c]]];
    for (const [ex, ey, p, q] of edges) {
      const nx = x + ex, ny = y + ey;
      if (isRoad(nx, ny)) continue; // more deck, or the street at grade
      st.quad([p[0], p[2] - T, p[1]], [q[0], q[2] - T, q[1]], [q[0], q[2], q[1]], [p[0], p[2], p[1]], K.deckSide, 0, [ex, 0, ey]);
      // railing just inside the edge
      const ix = -ex * 0.05, iz = -ey * 0.05;
      const p2 = [p[0] + ix, p[1] + iz], q2 = [q[0] + ix, q[1] + iz];
      st.quad([p[0], p[2], p[1]], [q[0], q[2], q[1]], [q[0], q[2] + 0.08, q[1]], [p[0], p[2] + 0.08, p[1]], K.rail, 0, [ex, 0, ey]);
      st.quad([p2[0], p[2], p2[1]], [q2[0], q[2], q2[1]], [q2[0], q[2] + 0.08, q2[1]], [p2[0], p[2] + 0.08, p2[1]], K.rail, 0, [-ex, 0, -ey]);
      st.quad([p[0], p[2] + 0.08, p[1]], [q[0], q[2] + 0.08, q[1]], [q2[0], q[2] + 0.08, q2[1]], [p2[0], p[2] + 0.08, p2[1]], K.rail, 0, UP);
    }
  }
  // ---- diorama side walls along the map edge (soil; concrete where the freeway cut ends) ----
  {
    const B = SKIRT_Y, e = 1e-3;
    const edge = (xa, za, xb, zb, ia, ib, darkSide) => {
      const ta = groundH(ia[0], ia[1]), tb = groundH(ib[0], ib[1]);
      const lo = (ta + tb) / 2 < B;
      st.quad([xa, B, za], [xb, B, zb], [xb, tb, zb], [xa, ta, za], lo ? K.retain : darkSide ? K.soilDark : K.soil);
    };
    for (let k = 0; k < W * 4; k++) {
      const a = k / 4, b = (k + 1) / 4;
      edge(a, 0, b, 0, [a + e, e], [b - e, e], false);
      edge(a, H, b, H, [a + e, H - e], [b - e, H - e], true);
    }
    for (let k = 0; k < H * 4; k++) {
      const a = k / 4, b = (k + 1) / 4;
      edge(0, a, 0, b, [e, a + e], [e, b - e], false);
      edge(W, a, W, b, [W - e, a + e], [W - e, b - e], true);
    }
  }
  const structMat = litMaterial(U, { mat: { side: THREE.DoubleSide } });
  const channel = new THREE.Mesh(st.build(), structMat);
  channel.receiveShadow = true; channel.castShadow = true;
  channel.matrixAutoUpdate = false;

  // ======== markings: curbs/sidewalks, centre lines, freeway lanes, diagonal fills ========
  const mk = new Ribbon();
  const E = 0.018;
  const side = lin(0xe2ddd2), yellow = lin(0xe8c547), white = lin(0xefefe8);
  // flat on a planar tile; split into short pieces on sloped tiles so marks never dip under the surface
  const flatTile = (x, z) => {
    const tx = Math.max(0, Math.min(W - 1, Math.floor(x))), tz = Math.max(0, Math.min(H - 1, Math.floor(z))), i = tz * W + tx;
    if (isFwy(i)) return true;
    const arr = bridge[i] ? dry : ch, o = tz * CW + tx;
    const a = arr[o], b = arr[o + 1], c = arr[o + CW], d = arr[o + CW + 1];
    return Math.abs(a + d - b - c) < 0.01;
  };
  const gq = (x0, z0, x1, z1, colr, lift = E) => {
    const n = flatTile((x0 + x1) / 2, (z0 + z1) / 2) ? 1 : Math.max(1, Math.ceil(Math.max(x1 - x0, z1 - z0) / 0.2));
    const alongX = x1 - x0 >= z1 - z0;
    for (let k = 0; k < n; k++) {
      const ax = alongX ? x0 + (x1 - x0) * k / n : x0, bx = alongX ? x0 + (x1 - x0) * (k + 1) / n : x1;
      const az = alongX ? z0 : z0 + (z1 - z0) * k / n, bz = alongX ? z1 : z0 + (z1 - z0) * (k + 1) / n;
      // sample just inside the quad so a mark on a tile edge takes that tile's surface
      const h = (x, z) => groundH(Math.min(Math.max(x, x0 + 1e-3), x1 - 1e-3), Math.min(Math.max(z, z0 + 1e-3), z1 - 1e-3)) + lift;
      mk.quad([ax, h(ax, az), az], [bx, h(bx, az), az], [bx, h(bx, bz), bz], [ax, h(ax, bz), bz], colr);
    }
  };
  const fq = (x0, z0, x1, z1, colr, lift = E) => mk.quad([x0, FWY_H + lift, z0], [x1, FWY_H + lift, z0], [x1, FWY_H + lift, z1], [x0, FWY_H + lift, z1], colr);
  const isDiag = (x, y) => !!(M.diag && x >= 0 && y >= 0 && x < W && y < H && M.diag[y * W + x]);
  // a diagonal pair: consecutive boulevard tiles (x,y) → (x+dx, y+dy); legacy maps: the old geometric rule
  // (also the 45° steps of winding local roads in the hills)
  const diagPair = (x, y, dx, dy) => {
    if (M.diag && isDiag(x, y) && isDiag(x + dx, y + dy)) return !isRoad(x + dx, y) || !isRoad(x, y + dy);
    const a = roadAt(x, y), b = roadAt(x + dx, y + dy);
    return a && a === b && a !== ROAD.FREEWAY && (a === ROAD.LOCAL || !M.diag) && !isRoad(x + dx, y) && !isRoad(x, y + dy);
  };
  const freeCorner = (x, y) => !isRoad(x, y) && !(M.lotAt && M.lotAt[y * W + x] >= 0 && !(M.clear && M.clear[y * W + x])) && !(sim.bAt && sim.bAt[y * W + x] >= 0);
  const diagPairs = [];
  const diagTile = new Uint8Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (const [dx, dy] of [[1, 1], [1, -1]]) {
    if (!diagPair(x, y, dx, dy)) continue;
    diagPairs.push([x, y, dx, dy]);
    if (!isRoad(x + dx, y) && !isRoad(x, y + dy)) { diagTile[y * W + x] = 1; diagTile[(y + dy) * W + x + dx] = 1; }
  }
  // a road tile's neighbour counts as "more road" (no curb) unless it is the sunken freeway; the arterial
  // continues onto its overpass deck in line
  const openTo = (x, y, nx, ny) => {
    const r = roadAt(nx, ny);
    if (!r) return false;
    if (r === ROAD.FREEWAY) return ovpAt(nx, ny) && nx === x;
    return true;
  };
  const art = (x, y) => roadAt(x, y) === ROAD.ARTERIAL || ovpAt(x, y);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = roadAt(x, y);
    if (!r) continue;
    const ov = ovpAt(x, y);
    // sidewalk / curb strips along non-road edges (not for freeway / diagonal boulevard / overpass decks)
    if (r !== ROAD.FREEWAY && !diagTile[y * W + x]) {
      const sw = 0.07;
      if (!openTo(x, y, x, y - 1)) gq(x, y, x + 1, y + sw, side);
      if (!openTo(x, y, x, y + 1)) gq(x, y + 1 - sw, x + 1, y + 1, side);
      if (!openTo(x, y, x - 1, y)) gq(x, y, x + sw, y + 1, side);
      if (!openTo(x, y, x + 1, y)) gq(x + 1 - sw, y, x + 1, y + 1, side);
    }
    if (r === ROAD.ARTERIAL || ov) {
      const ew = art(x - 1, y) && art(x + 1, y) && !ov, ns = art(x, y - 1) && art(x, y + 1);
      if (ew && !ns) { gq(x, y + 0.47, x + 1, y + 0.49, yellow, E + 0.003); gq(x, y + 0.51, x + 1, y + 0.53, yellow, E + 0.003); }
      if (ns && !ew) { gq(x + 0.47, y, x + 0.49, y + 1, yellow, E + 0.003); gq(x + 0.51, y, x + 0.53, y + 1, yellow, E + 0.003); }
      if (ew && !ns && (x % 2 === 0)) { gq(x + 0.1, y + 0.24, x + 0.6, y + 0.26, white, E + 0.003); gq(x + 0.1, y + 0.74, x + 0.6, y + 0.76, white, E + 0.003); }
      if (ns && !ew && (y % 2 === 0)) { gq(x + 0.24, y + 0.1, x + 0.26, y + 0.6, white, E + 0.003); gq(x + 0.74, y + 0.1, x + 0.76, y + 0.6, white, E + 0.003); }
    }
    if (r === ROAD.FREEWAY) {
      // lane paint on the sunken roadway (edge lines run under the overpasses; lane dashes stop there)
      const up = fwyAt(x, y - 1), dn = fwyAt(x, y + 1);
      if (!up) fq(x, y + 0.04, x + 1, y + 0.07, white);
      if (!dn) fq(x, y + 0.93, x + 1, y + 0.96, white);
      if (x % 2 === 0 && !ov) fq(x + 0.1, y + 0.49, x + 0.55, y + 0.51, white);
    }
  }
  for (const [x, y, dx, dy] of diagPairs) {
    // fill the inner half of each free corner tile so the 45° boulevard is continuous
    const Px = x + (dx > 0 ? 1 : 0), Py = y + (dy > 0 ? 1 : 0);
    const fill = roadAt(x, y) === ROAD.LOCAL ? Cc.local : Cc.art;
    for (const [tx, ty] of [[x + dx, y], [x, y + dy]]) {
      if (!freeCorner(tx, ty)) continue;
      const cs = [[tx, ty], [tx + 1, ty], [tx + 1, ty + 1], [tx, ty + 1]];
      const far = cs.reduce((best, c) => (Math.abs(c[0] - Px) + Math.abs(c[1] - Py) > Math.abs(best[0] - Px) + Math.abs(best[1] - Py) ? c : best));
      const others = cs.filter(c => !(c[0] === Px && c[1] === Py) && c !== far);
      const v = c => [c[0], groundH(c[0] + (c[0] > tx ? -1e-3 : 1e-3), c[1] + (c[1] > ty ? -1e-3 : 1e-3)) + 0.006, c[1]];
      mk.tri(v([Px, Py]), v(others[0]), v(others[1]), fill);
      // curb along the hypotenuse
      const o0 = others[0], o1 = others[1], ix = (Px - (o0[0] + o1[0]) / 2) * 0.05, iz = (Py - (o0[1] + o1[1]) / 2) * 0.05;
      mk.strip([[o0[0] + ix, v(o0)[1] + E - 0.006, o0[1] + iz], [o1[0] + ix, v(o1)[1] + E - 0.006, o1[1] + iz]], 0.07, side);
    }
    if (roadAt(x, y) !== ROAD.ARTERIAL) continue;
    // diagonal double-yellow (two strips either side of the centre line)
    const ax = x + 0.5, az = y + 0.5, bx = x + dx + 0.5, bz = y + dy + 0.5;
    const ox = -dy * 0.022, oz = dx * 0.022;
    for (const s of [-1, 1]) mk.strip([[ax + ox * s, groundH(ax, az) + E + 0.004, az + oz * s], [bx + ox * s, groundH(bx, bz) + E + 0.004, bz + oz * s]], 0.028, yellow);
  }
  const markMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const markMesh = mk.mesh(markMat, U);

  // ---- hazard overlay (hazard layer) ----
  const hz = new Ribbon();
  const fault = lin(0x9b59ff), fire = lin(0xff7a1a), flood = lin(0x2f86ff);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, h = M.hazard[i];
    if (!h) continue;
    let r = 0, g = 0, b = 0, n = 0;
    if (h & HAZARD.FAULT) { r += fault[0]; g += fault[1]; b += fault[2]; n++; }
    if (h & HAZARD.FIRE) { r += fire[0]; g += fire[1]; b += fire[2]; n++; }
    if (h & HAZARD.FLOOD) { r += flood[0]; g += flood[1]; b += flood[2]; n++; }
    const c = [r / n, g / n, b / n];
    const f = isFwy(i);
    const hc = (a, bb) => f ? FWY_H + 0.04 : Math.max(corner(a, bb), 0.05) + 0.04;
    hz.quad([x, hc(x, y), y], [x + 1, hc(x + 1, y), y], [x + 1, hc(x + 1, y + 1), y + 1], [x, hc(x, y + 1), y + 1], c);
  }
  const fpts = [];
  for (const [x, z] of M.faultLine) fpts.push([x, groundH(x, z) + 0.08, z]);
  hz.strip(fpts, 0.35, lin(0xd04dff));
  const hazardMesh = hz.mesh(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.42, depthWrite: false }));
  hazardMesh.visible = false;
  hazardMesh.renderOrder = 2;

  // ---- streetlights along arterials (on the sidewalk edge, never in the roadway) ----
  const lights = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = roadAt(x, y);
    if (r !== ROAD.ARTERIAL && r !== ROAD.FREEWAY) continue;
    if ((x * 7 + y * 13) % 3 !== 0) continue;
    if (diagTile[y * W + x]) continue; // the boulevard's lights stand in its corner tiles (below)
    if (r === ROAD.FREEWAY && (x % 3 !== 0 || fwyAt(x, y - 1) || ovp[y * W + x])) continue;
    const ew = isRoad(x - 1, y) && isRoad(x + 1, y);
    const ox = ew ? 0.5 : 0.08, oz = ew ? 0.08 : 0.5;
    lights.push([x + ox, groundH(x + ox, y + oz) + 0.5, y + oz]);
  }
  diagPairs.forEach(([x, y, dx, dy], k) => {
    if (k % 2) return;
    const Px = x + (dx > 0 ? 1 : 0), Py = y + (dy > 0 ? 1 : 0);
    const [tx, ty] = (k >> 1) % 2 ? [x + dx, y] : [x, y + dy];
    if (roadAt(x, y) !== ROAD.ARTERIAL || !freeCorner(tx, ty)) return;
    // hypotenuse midpoint of that corner tile's fill, stepped 0.1 outward (toward the far corner)
    const cx = tx + 0.5, cz = ty + 0.5, ux = cx - Px, uz = cz - Py, l = Math.hypot(ux, uz) || 1;
    const lx = cx + ux / l * 0.1, lz = cz + uz / l * 0.1;
    lights.push([lx, groundH(lx, lz) + 0.5, lz]);
  });

  function dispose() {
    for (const o of [mesh, skirt, channel, markMesh, hazardMesh]) { o.geometry.dispose(); o.material.dispose(); }
  }

  return {
    mesh, skirt, markMesh, hazardMesh, channel, groundH, surfaceH: groundH, terrainH, tileBase, recolor, lights, corner, dispose,
    isDrivable: (x, y) => isDrivable(M, x, y), canDrive: (x0, y0, x1, y1) => canDrive(M, x0, y0, x1, y1), isOverpass: (x, y) => ovpAt(x, y),
    // world point over the sunken freeway lanes (not an overpass deck): cable crosses there only in conduit
    underFreeway: (x, z) => { const tx = Math.floor(x), tz = Math.floor(z); return fwyAt(tx, tz) && !ovpAt(tx, tz); },
    bridge, band,
  };
}
