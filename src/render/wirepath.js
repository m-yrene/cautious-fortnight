// Wire geometry shared by the plant drawing (poles.js, network.js) and the traffic particles (particles.js).
// Every wire is emitted through the same calls — seg / span (sagging parabola) / ground (draped on the
// visible surface) — into either a line buffer (PlantLines, drawn) or a WirePath (a polyline the particles
// ride), so a particle on a cable is exactly on the drawn wire.

// height of a sagging span at t (0..1) between end heights ay and by
export const spanY = (ay, by, sag, t) => ay + (by - ay) * t - sag * 4 * t * (1 - t);
// pieces of a wire draped on the ground between two points L apart
export const groundSteps = (L) => Math.max(1, Math.ceil(L * 2));

// per-point flag of the segment that ends at a point: aerial, aerial drop, underground (dashed), hidden
// (in conduit under the sunken freeway lanes)
export const F_AIR = 1, F_DROP = 0.9, F_UG = 0.5, F_HID = 0;
// a flag read back from a Float32Array is not the double it was written as (0.9 → 0.89999998): compare with this
export const isFlag = (v, f) => Math.abs(v - f) < 0.02;
// poles.js line kinds → flag: K_CUDROP / K_FIDROP drops, K_CUUG / K_FIUG dashed underground
const kFlag = (k) => k === 5 || k === 6 ? F_UG : k === 2 || k === 4 ? F_DROP : F_AIR;

// Growable polyline of world points, stride 4: x, y, z, flag. Consecutive duplicates are merged.
// Reused (no allocation once grown); `max` caps the cost of one path.
export class WirePath {
  constructor(cap = 2048, max = 16384) { this.a = new Float32Array(cap * 4); this.n = 0; this.max = max; }
  begin() { this.n = 0; }
  get full() { return this.n >= this.max; }
  pt(x, y, z, f) {
    let a = this.a, n = this.n;
    if (n) {
      const o = (n - 1) * 4;
      if (Math.abs(a[o] - x) + Math.abs(a[o + 1] - y) + Math.abs(a[o + 2] - z) < 1e-5) return;
    }
    if (n >= this.max) return;
    if ((n + 1) * 4 > a.length) { const b = new Float32Array(a.length * 2); b.set(a); this.a = a = b; }
    const o = n * 4;
    a[o] = x; a[o + 1] = y; a[o + 2] = z; a[o + 3] = f;
    this.n = n + 1;
  }
  seg(ax, ay, az, bx, by, bz, k) {
    const f = kFlag(k);
    this.pt(ax, ay, az, f); this.pt(bx, by, bz, f);
  }
  span(ax, ay, az, bx, by, bz, sag, steps, k) {
    const f = kFlag(k);
    this.pt(ax, ay, az, f);
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      this.pt(ax + (bx - ax) * t, spanY(ay, by, sag, t), az + (bz - az) * t, f);
    }
  }
  ground(terrain, ax, az, bx, bz, k, lift) {
    const f = kFlag(k);
    const L = Math.hypot(bx - ax, bz - az), steps = groundSteps(L);
    let px = ax, pz = az;
    this.pt(ax, terrain.groundH(ax, az) + lift, az, f);
    for (let s = 1; s <= steps; s++) {
      const t = s / steps, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      const hid = terrain.underFreeway && terrain.underFreeway((px + x) / 2, (pz + z) / 2);
      this.pt(x, terrain.groundH(x, z) + lift, z, hid ? F_HID : f);
      px = x; pz = z;
    }
  }
  // append another polyline (stride 4), forward or reversed
  append(src, n, rev) {
    for (let k = 0; k < n; k++) {
      const o = (rev ? n - 1 - k : k) * 4;
      // reversed: a point's flag describes the segment *ending* at it, i.e. now the one after it
      const fo = rev ? Math.min(n - 1, n - k) * 4 : o;
      this.pt(src[o], src[o + 1], src[o + 2], src[fo + 3]);
    }
  }
  // reverse the points [start, n) in place (flags shift with their segments)
  reverseFrom(start) {
    const a = this.a, n = this.n;
    if (n - start < 2) return;
    for (let i = start, j = n - 1; i < j; i++, j--) {
      for (let c = 0; c < 4; c++) { const t = a[i * 4 + c]; a[i * 4 + c] = a[j * 4 + c]; a[j * 4 + c] = t; }
    }
    // flags: a segment keeps its flag, which now belongs on the next point (the segment's new end)
    for (let i = n - 1; i > start; i--) a[i * 4 + 3] = a[(i - 1) * 4 + 3];
  }
}

// A flow leg ({kind: 'drop'|'dist'|'link', pts, ug, nodeId, linkId}) → world points along the drawn wire,
// appended to `out` in the leg's direction. drop/dist: poles.legPath; link: network.linkPoly.
export function legToWorld(leg, out, poles, network, terrain) {
  if (leg.kind === 'link') {
    const lp = network.linkPoly(leg.linkId);
    if (lp) {
      const p0 = leg.pts[0], s0 = lp.start;
      const rev = !(p0 && s0 && p0[0] === s0[0] && p0[1] === s0[1]);
      out.append(lp.a, lp.n, rev);
      return;
    }
  } else if (poles.legPath(leg, out)) return;
  // fallback: tile centres just above the ground
  for (const p of leg.pts) { const x = p[0] + 0.5, z = p[1] + 0.5; out.pt(x, terrain.groundH(x, z) + 0.05, z, F_UG); }
}
