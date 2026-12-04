// Tiny low-poly geometry builder (flat-shaded, non-indexed) with per-vertex colour,
// part id (0 fixed colour, 1 wall tint, 2 roof/accent tint) and a per-window random (aRnd).
import * as THREE from 'three';
import { lin } from './materials.js';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _n = new THREE.Vector3();

export class GB {
  constructor() { this.p = []; this.n = []; this.c = []; this.part = []; this.rnd = []; this.r = 0; }
  // triangle; hint = approximate outward normal [x,y,z] (winding auto-fixed)
  tri(a, b, c, col, part = 0, hint = null) {
    _a.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    _b.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    _n.crossVectors(_a, _b);
    if (hint && _n.x * hint[0] + _n.y * hint[1] + _n.z * hint[2] < 0) { const t = b; b = c; c = t; _n.negate(); }
    _n.normalize();
    for (const v of [a, b, c]) {
      this.p.push(v[0], v[1], v[2]); this.n.push(_n.x, _n.y, _n.z);
      this.c.push(col[0], col[1], col[2]); this.part.push(part); this.rnd.push(this.r);
    }
  }
  quad(a, b, c, d, col, part = 0, hint = null) { this.tri(a, b, c, col, part, hint); this.tri(a, c, d, col, part, hint); }
  // axis-aligned box. faces: skip bottom by default
  box(x0, y0, z0, x1, y1, z1, col, part = 0, top = null, topPart = null) {
    const tc = top || col, tp = topPart === null ? part : topPart;
    this.quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], tc, tp, [0, 1, 0]);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col, part, [0, 0, 1]);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], col, part, [0, 0, -1]);
    this.quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], col, part, [1, 0, 0]);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col, part, [-1, 0, 0]);
  }
  // parapet ring around a flat roof
  parapet(x0, z0, x1, z1, y, h, t, col, part = 0) {
    this.box(x0, y, z0, x1, y + h, z0 + t, col, part); this.box(x0, y, z1 - t, x1, y + h, z1, col, part);
    this.box(x0, y, z0 + t, x0 + t, y + h, z1 - t, col, part); this.box(x1 - t, y, z0 + t, x1, y + h, z1 - t, col, part);
  }
  // flat ground quad
  flat(x0, z0, x1, z1, y, col, part = 0) { this.quad([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], col, part, [0, 1, 0]); }
  // gable roof over rect; ridge along x (axis 'x') or z; overhang o
  gable(x0, z0, x1, z1, y, h, col, part = 2, axis = 'x', o = 0.03, gcol = null, gpart = 1) {
    x0 -= o; z0 -= o; x1 += o; z1 += o;
    const g = gcol || col;
    if (axis === 'x') {
      const zm = (z0 + z1) / 2;
      this.quad([x0, y, z1], [x1, y, z1], [x1, y + h, zm], [x0, y + h, zm], col, part, [0, 1, 1]);
      this.quad([x0, y, z0], [x1, y, z0], [x1, y + h, zm], [x0, y + h, zm], col, part, [0, 1, -1]);
      this.tri([x0 + o, y, z0 + o], [x0 + o, y, z1 - o], [x0 + o, y + h, zm], g, gpart, [-1, 0, 0]);
      this.tri([x1 - o, y, z0 + o], [x1 - o, y, z1 - o], [x1 - o, y + h, zm], g, gpart, [1, 0, 0]);
    } else {
      const xm = (x0 + x1) / 2;
      this.quad([x1, y, z0], [x1, y, z1], [xm, y + h, z1], [xm, y + h, z0], col, part, [1, 1, 0]);
      this.quad([x0, y, z0], [x0, y, z1], [xm, y + h, z1], [xm, y + h, z0], col, part, [-1, 1, 0]);
      this.tri([x0 + o, y, z0 + o], [x1 - o, y, z0 + o], [xm, y + h, z0 + o], g, gpart, [0, 0, -1]);
      this.tri([x0 + o, y, z1 - o], [x1 - o, y, z1 - o], [xm, y + h, z1 - o], g, gpart, [0, 0, 1]);
    }
  }
  // hip roof
  hip(x0, z0, x1, z1, y, h, col, part = 2, o = 0.03) {
    x0 -= o; z0 -= o; x1 += o; z1 += o;
    const w = x1 - x0, d = z1 - z0;
    let r0, r1;
    if (w >= d) { const zm = (z0 + z1) / 2, i = d / 2; r0 = [x0 + i, y + h, zm]; r1 = [x1 - i, y + h, zm]; }
    else { const xm = (x0 + x1) / 2, i = w / 2; r0 = [xm, y + h, z0 + i]; r1 = [xm, y + h, z1 - i]; }
    const A = [x0, y, z0], B = [x1, y, z0], C = [x1, y, z1], D = [x0, y, z1];
    if (w >= d) {
      this.quad(D, C, r1, r0, col, part, [0, 1, 1]);
      this.quad(A, B, r1, r0, col, part, [0, 1, -1]);
      this.tri(A, D, r0, col, part, [-1, 1, 0]);
      this.tri(B, C, r1, col, part, [1, 1, 0]);
    } else {
      this.quad(B, C, r1, r0, col, part, [1, 1, 0]);
      this.quad(A, D, r1, r0, col, part, [-1, 1, 0]);
      this.tri(A, B, r0, col, part, [0, 1, -1]);
      this.tri(D, C, r1, col, part, [0, 1, 1]);
    }
  }
  // pyramid (cx,cz) half-size s, base y, height h
  pyramid(cx, cz, sx, sz, y, h, col, part = 0) {
    const A = [cx - sx, y, cz - sz], B = [cx + sx, y, cz - sz], C = [cx + sx, y, cz + sz], D = [cx - sx, y, cz + sz], T = [cx, y + h, cz];
    this.tri(A, B, T, col, part, [0, 1, -1]); this.tri(B, C, T, col, part, [1, 1, 0]);
    this.tri(C, D, T, col, part, [0, 1, 1]); this.tri(D, A, T, col, part, [-1, 1, 0]);
  }
  // vertical prism (cylinder) with n sides
  cyl(cx, cz, r0, r1, y0, y1, n, col, part = 0, cap = true, capCol = null) {
    for (let i = 0; i < n; i++) {
      const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
      const p0 = [cx + Math.cos(a0) * r0, y0, cz + Math.sin(a0) * r0], p1 = [cx + Math.cos(a1) * r0, y0, cz + Math.sin(a1) * r0];
      const q0 = [cx + Math.cos(a0) * r1, y1, cz + Math.sin(a0) * r1], q1 = [cx + Math.cos(a1) * r1, y1, cz + Math.sin(a1) * r1];
      const am = (a0 + a1) / 2;
      this.quad(p0, p1, q1, q0, col, part, [Math.cos(am), 0, Math.sin(am)]);
      if (cap && r1 > 0) this.tri([cx, y1, cz], q0, q1, capCol || col, part, [0, 1, 0]);
    }
  }
  // cone/spheroid-ish blob: ring stack (low-poly sphere)
  blob(cx, cy, cz, rx, ry, rz, col, part = 0, n = 6, rings = 3, jitter = null) {
    const pts = [];
    for (let j = 0; j <= rings; j++) {
      const v = j / rings, phi = -Math.PI / 2 + v * Math.PI;
      const row = [];
      for (let i = 0; i < n; i++) {
        const th = i / n * Math.PI * 2 + (j % 2) * Math.PI / n;
        const k = jitter ? 1 + (jitter() - 0.5) * 0.25 : 1;
        row.push([cx + Math.cos(th) * Math.cos(phi) * rx * k, cy + Math.sin(phi) * ry, cz + Math.sin(th) * Math.cos(phi) * rz * k]);
      }
      pts.push(row);
    }
    for (let j = 0; j < rings; j++) for (let i = 0; i < n; i++) {
      const a = pts[j][i], b = pts[j][(i + 1) % n], c = pts[j + 1][(i + 1) % n], d = pts[j + 1][i];
      const m = [(a[0] + c[0]) / 2 - cx, (a[1] + c[1]) / 2 - cy, (a[2] + c[2]) / 2 - cz];
      this.tri(a, b, c, col, part, m); this.tri(a, c, d, col, part, m);
    }
  }
  // window quads on a box face: face 'n','s','e','w'; rows/cols; ws/hs fraction of cell
  windows(x0, y0, z0, x1, y1, z1, face, rows, cols, col, ws = 0.55, hs = 0.55, rng = Math.random, part = 0) {
    const e = 0.006;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      this.r = rng();
      const ya = y0 + (y1 - y0) * (r + (1 - hs) / 2) / rows, yb = y0 + (y1 - y0) * (r + (1 + hs) / 2) / rows;
      if (face === 's' || face === 'n') {
        const z = face === 's' ? z1 + e : z0 - e;
        const xa = x0 + (x1 - x0) * (c + (1 - ws) / 2) / cols, xb = x0 + (x1 - x0) * (c + (1 + ws) / 2) / cols;
        this.quad([xa, ya, z], [xb, ya, z], [xb, yb, z], [xa, yb, z], col, part, [0, 0, face === 's' ? 1 : -1]);
      } else {
        const x = face === 'e' ? x1 + e : x0 - e;
        const za = z0 + (z1 - z0) * (c + (1 - ws) / 2) / cols, zb = z0 + (z1 - z0) * (c + (1 + ws) / 2) / cols;
        this.quad([x, ya, za], [x, ya, zb], [x, yb, zb], [x, yb, za], col, part, [face === 'e' ? 1 : -1, 0, 0]);
      }
    }
    this.r = 0;
  }
  merge(o) { this.p.push(...o.p); this.n.push(...o.n); this.c.push(...o.c); this.part.push(...o.part); this.rnd.push(...o.rnd); return this; }
  get count() { return this.p.length / 3; }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(this.part, 1));
    g.setAttribute('aRnd', new THREE.Float32BufferAttribute(this.rnd, 1));
    g.computeBoundingSphere();
    return g;
  }
}

export function seeded(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s % 100000) / 100000; };
}

// Common colours (linear)
export const K = {
  white: lin(0xffffff), wall: lin(0xf4efe6), trim: lin(0xe8e2d6),
  glass: lin(0x2d3a48), glassLight: lin(0x55708a), door: lin(0x6b4a33), garage: lin(0xdcd8d0),
  concrete: lin(0xb9b5ab), asphalt: lin(0x4b4d52), stripe: lin(0xf2f2ea), pool: lin(0x4fc3e8), deck: lin(0xe6dccb),
  hvac: lin(0x9a9c9e), dark: lin(0x3a3a3c), wood: lin(0xb88a55), woodDark: lin(0x8a6038),
  barn: lin(0xa33a2c), brick: lin(0xa8735a), brickDark: lin(0x7e5040), concreteCO: lin(0xc9bfa8),
  metal: lin(0x8d949a), metalDark: lin(0x5d6368), sign: lin(0xffffff), grassDark: lin(0x5f7a3a),
};
