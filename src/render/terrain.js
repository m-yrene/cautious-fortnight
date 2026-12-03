// Terrain (one merged mesh), road markings/diagonal fills/bridges (one mesh), hazard overlay,
// streetlight positions. Ground height sampler shared with everything else.
import * as THREE from 'three';
import { TERRAIN, ROAD, ZONE, HAZARD } from '../config.js';
import { litMaterial, lin } from './materials.js';
import { Ribbon } from './ribbon.js';

const WASH_DEPTH = -0.32;

export function createTerrain(sim, U) {
  const M = sim.map, W = M.W, H = M.H;
  // ---- corner heights ----
  const ch = new Float32Array((W + 1) * (H + 1));
  const tileH = (x, y) => {
    const i = y * W + x;
    if (M.terrain[i] === TERRAIN.WASH && !M.road[i]) return WASH_DEPTH;
    return M.elev[i];
  };
  for (let cy = 0; cy <= H; cy++) for (let cx = 0; cx <= W; cx++) {
    let s = 0, n = 0, rs = 0, rn = 0;
    for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const h = tileH(x, y);
      s += h; n++;
      if (M.road[y * W + x]) { rs += h; rn++; }
    }
    ch[cy * (W + 1) + cx] = rn ? rs / rn : n ? s / n : 0;
  }
  const corner = (cx, cy) => ch[Math.max(0, Math.min(H, cy)) * (W + 1) + Math.max(0, Math.min(W, cx))];
  // bilinear ground height at world (x, z)
  function groundH(x, z) {
    if (x < 0 || z < 0 || x >= W || z >= H) return 0;
    const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
    const a = corner(ix, iz), b = corner(ix + 1, iz), c = corner(ix, iz + 1), d = corner(ix + 1, iz + 1);
    return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz;
  }
  // tile-centre height (for placing buildings): min corner so nothing floats
  function tileBase(x, y, foot = 1) {
    let m = Infinity;
    for (let dy = 0; dy <= foot; dy++) for (let dx = 0; dx <= foot; dx++) m = Math.min(m, corner(x + dx, y + dy));
    return m === Infinity ? 0 : m;
  }

  // ---- terrain geometry: 4 verts per tile (crisp per-tile colours), per-tile facet normal ----
  const N = W * H;
  const pos = new Float32Array(N * 12), nor = new Float32Array(N * 12), col = new Float32Array(N * 12);
  const idx = new Uint32Array(N * 6);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const t = y * W + x, o = t * 12;
    const h00 = corner(x, y), h10 = corner(x + 1, y), h01 = corner(x, y + 1), h11 = corner(x + 1, y + 1);
    pos.set([x, h00, y, x + 1, h10, y, x + 1, h11, y + 1, x, h01, y + 1], o);
    const dx = (h10 + h11 - h00 - h01) / 2, dz = (h01 + h11 - h00 - h10) / 2;
    const l = Math.hypot(dx, 1, dz);
    for (let k = 0; k < 4; k++) { nor[o + k * 3] = -dx / l; nor[o + k * 3 + 1] = 1 / l; nor[o + k * 3 + 2] = -dz / l; }
    const v = t * 4, j = t * 6;
    idx[j] = v; idx[j + 1] = v + 2; idx[j + 2] = v + 1; idx[j + 3] = v; idx[j + 4] = v + 3; idx[j + 5] = v + 2;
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
  const C = {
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
    if (r === ROAD.FREEWAY) return mixc(C.fwy, C.fwy, 0);
    if (r === ROAD.ARTERIAL) return mixc(C.art, C.local, n * 0.12);
    if (r === ROAD.LOCAL) return mixc(C.local, C.art, n * 0.15);
    if (tr === TERRAIN.WASH) return mixc(C.wash, C.washDark, n * 0.35);
    if (tr === TERRAIN.PARK) return mixc(C.park, C.park2, n * 0.6);
    if (tr === TERRAIN.HILL) {
      const e = Math.min(1, M.elev[i] / 3.5);
      const base = mixc(C.chap, C.chapHi, e * 0.8 + n * 0.15);
      const b0 = [base[0], base[1], base[2]];
      return mixc(b0, C.chapDry, sn > 0.6 ? (sn - 0.6) * 1.6 : 0);
    }
    const built = sim.bAt && sim.bAt[i] >= 0;
    const z = M.zone[i];
    if (built) {
      const b = sim.state.buildings[sim.bAt[i]];
      if (b && (b.kind === 'sfh' || b.kind === 'townhome' || b.kind === 'apartment')) return mixc(C.lawn, C.lawn2, n * 0.7);
      if (b && b.kind === 'rural') return mixc(C.rural, C.dry2, n * 0.6);
      return mixc(C.com, C.dry, n * 0.2);
    }
    if (M.lotAt && M.lotAt[i] >= 0) return mixc(C.dirt, C.dry2, n * 0.5);
    if (z === ZONE.RES) return mixc(C.yard, C.yard2, n * 0.6 + sn * 0.3);
    if (z === ZONE.COM) return mixc(C.com, C.dry, n * 0.4);
    return mixc(C.dry, C.dry2, n * 0.5 + sn * 0.4);
  }
  function recolor() {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const c = tileColor(x, y), o = (y * W + x) * 12;
      for (let k = 0; k < 4; k++) { col[o + k * 3] = c[0]; col[o + k * 3 + 1] = c[1]; col[o + k * 3 + 2] = c[2]; }
    }
    colAttr.needsUpdate = true;
  }
  recolor();

  // ---- skirt: big plane around the map so edges don't float ----
  const skirtGeo = new THREE.PlaneGeometry(2000, 2000);
  skirtGeo.rotateX(-Math.PI / 2);
  const skirtCol = new Float32Array(skirtGeo.attributes.position.count * 3).fill(0);
  const sc = lin(0xb8a77c);
  for (let i = 0; i < skirtCol.length; i += 3) { skirtCol[i] = sc[0]; skirtCol[i + 1] = sc[1]; skirtCol[i + 2] = sc[2]; }
  skirtGeo.setAttribute('color', new THREE.BufferAttribute(skirtCol, 3));
  const skirt = new THREE.Mesh(skirtGeo, litMaterial(U));
  skirt.position.set(W / 2, -0.4, H / 2);
  skirt.renderOrder = -1;

  // ---- markings: curbs/sidewalks, centre lines, freeway lanes, diagonal fills, bridge rails ----
  const mk = new Ribbon();
  const isRoad = (x, y) => x >= 0 && y >= 0 && x < W && y < H && M.road[y * W + x] > 0;
  const roadAt = (x, y) => (x >= 0 && y >= 0 && x < W && y < H) ? M.road[y * W + x] : 0;
  const E = 0.018;
  const side = lin(0xe2ddd2), yellow = lin(0xe8c547), white = lin(0xefefe8), barrier = lin(0xd0cdc4), asph = lin(0x56585d);
  const gq = (x0, z0, x1, z1, c, lift = E) => {
    mk.quad([x0, groundH(x0, z0) + lift, z0], [x1, groundH(x1, z0) + lift, z0], [x1, groundH(x1, z1) + lift, z1], [x0, groundH(x0, z1) + lift, z1], c);
  };
  const diagPairs = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = roadAt(x, y);
    if (!r) continue;
    // sidewalk / curb strips along non-road edges (not for freeway)
    if (r !== ROAD.FREEWAY) {
      const sw = 0.07;
      const wash = M.terrain[y * W + x] === TERRAIN.WASH;
      if (!isRoad(x, y - 1)) gq(x, y, x + 1, y + sw, side);
      if (!isRoad(x, y + 1)) gq(x, y + 1 - sw, x + 1, y + 1, side);
      if (!isRoad(x - 1, y)) gq(x, y, x + sw, y + 1, side);
      if (!isRoad(x + 1, y)) gq(x + 1 - sw, y, x + 1, y + 1, side);
      if (wash) {
        // bridge rails
        const hh = groundH(x + 0.5, y + 0.5);
        if (!isRoad(x, y - 1)) mk.box(x, hh, y, x + 1, hh + 0.08, y + 0.05, barrier);
        if (!isRoad(x, y + 1)) mk.box(x, hh, y + 0.95, x + 1, hh + 0.08, y + 1, barrier);
        if (!isRoad(x - 1, y)) mk.box(x, hh, y, x + 0.05, hh + 0.08, y + 1, barrier);
        if (!isRoad(x + 1, y)) mk.box(x + 0.95, hh, y, x + 1, hh + 0.08, y + 1, barrier);
      }
    }
    if (r === ROAD.ARTERIAL) {
      const ew = roadAt(x - 1, y) >= 2 && roadAt(x + 1, y) >= 2, ns = roadAt(x, y - 1) >= 2 && roadAt(x, y + 1) >= 2;
      if (ew && !ns) { gq(x, y + 0.47, x + 1, y + 0.49, yellow, E + 0.003); gq(x, y + 0.51, x + 1, y + 0.53, yellow, E + 0.003); }
      if (ns && !ew) { gq(x + 0.47, y, x + 0.49, y + 1, yellow, E + 0.003); gq(x + 0.51, y, x + 0.53, y + 1, yellow, E + 0.003); }
      if (ew && !ns && (x % 2 === 0)) { gq(x + 0.1, y + 0.24, x + 0.6, y + 0.26, white, E + 0.003); gq(x + 0.1, y + 0.74, x + 0.6, y + 0.76, white, E + 0.003); }
      if (ns && !ew && (y % 2 === 0)) { gq(x + 0.24, y + 0.1, x + 0.26, y + 0.6, white, E + 0.003); gq(x + 0.74, y + 0.1, x + 0.76, y + 0.6, white, E + 0.003); }
      // diagonal continuations
      for (const [dx, dy] of [[1, 1], [1, -1]]) {
        if (roadAt(x + dx, y + dy) === ROAD.ARTERIAL && !isRoad(x + dx, y) && !isRoad(x, y + dy)) diagPairs.push([x, y, dx, dy]);
      }
    }
    if (r === ROAD.FREEWAY) {
      const up = roadAt(x, y - 1) === ROAD.FREEWAY, dn = roadAt(x, y + 1) === ROAD.FREEWAY;
      if (dn) gq(x, y + 0.96, x + 1, y + 1.04, barrier, E + 0.03); // median barrier
      if (!up) gq(x, y + 0.04, x + 1, y + 0.07, white);
      if (!dn) gq(x, y + 0.93, x + 1, y + 0.96, white);
      if (x % 2 === 0) { gq(x + 0.1, y + 0.49, x + 0.55, y + 0.51, white); }
    }
  }
  for (const [x, y, dx, dy] of diagPairs) {
    // fill the half-tiles of the two corner tiles so the 45° boulevard is continuous
    const Px = x + (dx > 0 ? 1 : 0), Py = y + (dy > 0 ? 1 : 0);
    for (const [tx, ty, shareA] of [[x + dx, y, 'v'], [x, y + dy, 'h']]) {
      // corners of tile tx,ty
      const cs = [[tx, ty], [tx + 1, ty], [tx + 1, ty + 1], [tx, ty + 1]];
      // the triangle: P plus the two corners adjacent to P (excluding the far corner)
      const far = cs.reduce((best, c) => (Math.abs(c[0] - Px) + Math.abs(c[1] - Py) > Math.abs(best[0] - Px) + Math.abs(best[1] - Py) ? c : best));
      const others = cs.filter(c => !(c[0] === Px && c[1] === Py) && c !== far);
      void shareA;
      const v = c => [c[0], groundH(c[0], c[1]) + 0.006, c[1]];
      mk.tri(v([Px, Py]), v(others[0]), v(others[1]), asph);
    }
    // diagonal double-yellow
    const ax = x + 0.5, az = y + 0.5, bx = x + dx + 0.5, bz = y + dy + 0.5;
    mk.strip([[ax, groundH(ax, az) + E + 0.004, az], [bx, groundH(bx, bz) + E + 0.004, bz]], 0.05, yellow);
  }
  const markMesh = mk.mesh(new THREE.MeshLambertMaterial({ vertexColors: true }), U);

  // ---- hazard overlay (hazard layer) ----
  const hz = new Ribbon();
  const fault = lin(0x9b59ff), fire = lin(0xff7a1a), flood = lin(0x2f86ff);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const h = M.hazard[y * W + x];
    if (!h) continue;
    let r = 0, g = 0, b = 0, n = 0;
    if (h & HAZARD.FAULT) { r += fault[0]; g += fault[1]; b += fault[2]; n++; }
    if (h & HAZARD.FIRE) { r += fire[0]; g += fire[1]; b += fire[2]; n++; }
    if (h & HAZARD.FLOOD) { r += flood[0]; g += flood[1]; b += flood[2]; n++; }
    const c = [r / n, g / n, b / n];
    hz.quad([x, corner(x, y) + 0.04, y], [x + 1, corner(x + 1, y) + 0.04, y], [x + 1, corner(x + 1, y + 1) + 0.04, y + 1], [x, corner(x, y + 1) + 0.04, y + 1], c);
  }
  const fl = M.faultLine.map(([x, y]) => [x, y]);
  const fpts = [];
  for (let i = 0; i < fl.length; i++) fpts.push([fl[i][0], groundH(fl[i][0], fl[i][1]) + 0.08, fl[i][1]]);
  hz.strip(fpts, 0.35, lin(0xd04dff));
  const hazardMesh = hz.mesh(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.42, depthWrite: false }));
  hazardMesh.visible = false;
  hazardMesh.renderOrder = 2;

  // ---- streetlights along arterials ----
  const lights = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = roadAt(x, y);
    if (r !== ROAD.ARTERIAL && r !== ROAD.FREEWAY) continue;
    if ((x * 7 + y * 13) % 3 !== 0) continue;
    if (r === ROAD.FREEWAY && (x % 3 !== 0 || roadAt(x, y - 1) === ROAD.FREEWAY)) continue;
    const ew = roadAt(x - 1, y) && roadAt(x + 1, y);
    const ox = ew ? 0.5 : 0.08, oz = ew ? 0.08 : 0.5;
    lights.push([x + ox, groundH(x + ox, y + oz) + 0.5, y + oz]);
  }

  return { mesh, skirt, markMesh, hazardMesh, groundH, tileBase, recolor, lights, corner };
}
