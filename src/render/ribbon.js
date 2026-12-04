// Growable position+colour triangle soup for overlays (ribbons, flat quads, boxes).
import * as THREE from 'three';
import { patchMaterial } from './materials.js';

export class Ribbon {
  constructor() { this.p = []; this.c = []; this.a = null; }
  tri(a, b, c, col, alpha) {
    // ensure upward-facing winding (double-sided materials flip normals on back faces)
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    if (ny < 0) { const t = b; b = c; c = t; }
    this.p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (let i = 0; i < 3; i++) this.c.push(col[0], col[1], col[2]);
    if (alpha !== undefined) { if (!this.a) this.a = []; this.a.push(alpha, alpha, alpha); }
  }
  quad(a, b, c, d, col, alpha) { this.tri(a, b, c, col, alpha); this.tri(a, c, d, col, alpha); }
  box(x0, y0, z0, x1, y1, z1, col) {
    this.quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], col);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], col);
    this.quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], col);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col);
  }
  // flat strip along a 3D polyline (pts [[x,y,z]...]), width w
  strip(pts, w, col, alpha) {
    const h = w / 2;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      let dx = b[0] - a[0], dz = b[2] - a[2];
      const l = Math.hypot(dx, dz);
      if (l < 1e-6) continue;
      const px = -dz / l * h, pz = dx / l * h;
      // extend ends a little to hide joints
      const ex = dx / l * h * 0.9, ez = dz / l * h * 0.9;
      this.quad([a[0] + px - ex, a[1], a[2] + pz - ez], [b[0] + px + ex, b[1], b[2] + pz + ez], [b[0] - px + ex, b[1], b[2] - pz + ez], [a[0] - px - ex, a[1], a[2] - pz - ez], col, alpha);
    }
  }
  get size() { return this.p.length / 3; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    if (this.a) g.setAttribute('alpha', new THREE.Float32BufferAttribute(this.a, 1));
    g.computeVertexNormals();
    // flat overlays: force normals up (lighting consistency)
    const n = g.attributes.normal.array;
    for (let i = 0; i < n.length; i += 3) { n[i] = 0; n[i + 1] = 1; n[i + 2] = 0; }
    g.computeBoundingSphere();
    return g;
  }
  mesh(mat, U) {
    if (U) patchMaterial(mat, U);
    mat.side = THREE.DoubleSide;
    const m = new THREE.Mesh(this.geometry(), mat);
    m.matrixAutoUpdate = false;
    m.frustumCulled = false;
    return m;
  }
}
