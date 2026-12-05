// Traffic particles: calls (dots), dial-up (triangles), data (diamonds) ride the cables (N11/B15).
// Each flow's legs (drop → street cable → feeders/trunks, sim.sampleFlows) are turned into the world
// polyline of the drawn wires (wirepath.legToWorld: the same geometry poles.js / network.js draw), so a
// particle runs along the drop, the pole line, the trunk, underground runs just above the sidewalk (dim).
// Blocked flows stop at the end of their serving CO leg (`coLeg`) and flash there (B20).
// Allocation-free hot path: paths live in a ring pool (x, y, z, cum, flag per point; a particle whose
// path the ring has wrapped over is dropped); particles are swap-removed from packed typed arrays.
import { PALETTE } from '../config.js';
import { PointCloud } from './points.js';
import { srgb } from './materials.js';
import { WirePath, legToWorld, F_HID, F_DROP, isFlag } from './wirepath.js';

const STRIDE = 5;
const POOL = (1 << 22) - ((1 << 22) % STRIDE); // floats in the path ring pool
const MAX_PTS = 6000;          // points in one particle path (caps the cost of a very long route)
const BASE_SPEED = 4.2;        // tiles per second at 1x
const HEIGHT = 0.36;           // legacy flows without legs: above the ground
const TOL2 = 0.025 * 0.025;    // path simplification tolerance (world units, squared; a dot is ~0.3 across)
const DROP_SLOW = 2.5;         // a particle crosses a drop this many times slower
const JOIN_GAP = 0.06;         // legs whose ends are further apart than this (sum of |dx|,|dy|,|dz|) are joined by a hidden hop
const CO_HALF = 0.8;           // half the CO / hub building footprint (poles.js lead-ins end on this wall)

// squared distance of the point at A[s..] from the segment that starts at (lx, ly, lz) and runs (nx, ny, nz)
function chordDev2(A, s, lx, ly, lz, nx, ny, nz, nn) {
  const cx = A[s] - lx, cy = A[s + 1] - ly, cz = A[s + 2] - lz;
  let u = nn > 0 ? (cx * nx + cy * ny + cz * nz) / nn : 0; u = u < 0 ? 0 : u > 1 ? 1 : u;
  const ex = cx - nx * u, ey = cy - ny * u, ez = cz - nz * u;
  return ex * ex + ey * ey + ez * ez;
}

export function createParticles(sim, terrain, group, maxCap = 3200, wires = null) {
  const cloud = new PointCloud(maxCap, { minPx: 3, maxPx: 22, renderOrder: 6 });
  group.add(cloud.obj);
  const pool = new Float32Array(POOL);
  let poolHead = 0, poolGen = 0;
  const wp = new WirePath(2048, MAX_PTS);
  // per particle state
  const off = new Int32Array(maxCap), len = new Int32Array(maxCap), seg = new Int32Array(maxCap), gen = new Int32Array(maxCap);
  const dist = new Float32Array(maxCap), total = new Float32Array(maxCap), kind = new Uint8Array(maxCap);
  const blocked = new Uint8Array(maxCap), flash = new Float32Array(maxCap), inten = new Float32Array(maxCap), spd = new Float32Array(maxCap);
  let live = 0;
  let acc = 0;                 // flows owed to the spawner
  let cb = false;
  const colors = { call: [1, 1, 0], dial: [0, 0, 1], lo: [0, 0, 1], hi: [1, 0, 1], bad: [1, 0, 0] };
  function setPalette(colorblind) {
    cb = colorblind;
    const P = colorblind ? PALETTE.cb : PALETTE;
    colors.call = srgb(P.call); colors.dial = srgb(P.dial); colors.lo = srgb(P.dataLo); colors.hi = srgb(P.dataHi); colors.bad = srgb(P.bad);
  }
  setPalette(false);
  const tmpCol = [0, 0, 0];
  const timing = { spawnMs: 0, updateMs: 0, pts: 0, spawned: 0, dropSegs: 0 }; // ms/frame (smoothed), path points, paths, slowed drop segments
  // kept for the renderer's call; blocked flows now stop at their CO leg (coLeg), not at CO coordinates
  function setCOs() {}

  // the flow's world polyline into wp
  function build(f) {
    wp.begin();
    const legs = f.legs;
    if (legs && legs.length && wires) {
      const nl = f.blocked ? Math.max(1, Math.min(legs.length, f.coLeg ?? legs.length)) : legs.length;
      for (let k = 0; k < nl && !wp.full; k++) {
        const n0 = wp.n;
        legToWorld(legs[k], wp, wires.poles, wires.network, terrain);
        // where one leg's wire ends and the next begins there may be no wire (a lead ends on the CO wall, the
        // feeder starts inside the building; a cabinet at the kerb): that hop is not shown
        if (n0 > 0 && wp.n > n0) {
          const A = wp.a, a = (n0 - 1) * 4, b = n0 * 4;
          if (Math.abs(A[b] - A[a]) + Math.abs(A[b + 1] - A[a + 1]) + Math.abs(A[b + 2] - A[a + 2]) > JOIN_GAP) A[b + 3] = F_HID;
        }
      }
      if (f.blocked) stopAtCO(legs[nl - 1]);
      return;
    }
    const p = f.path;
    if (!p) return;
    let n = p.length;
    if (f.blocked && f.coIndex != null) n = Math.min(n, f.coIndex + 1);
    for (let k = 0; k < n && !wp.full; k++) { const x = p[k][0] + 0.5, z = p[k][1] + 0.5; wp.pt(x, terrain.groundH(x, z) + HEIGHT, z, 1); }
  }

  // a blocked flow ends where its wire reaches the serving CO's wall (the lead ends there; a feeder runs
  // on into the building): cut the path at the first point inside the CO, on the wall
  function stopAtCO(leg) {
    let id = leg.nodeId;
    if (leg.kind === 'link') { const l = sim.linkById && sim.linkById.get(leg.linkId); if (!l) return; id = l.a === leg.nodeId ? l.b : l.a; }
    const co = sim.nodeById && sim.nodeById.get(id);
    if (!co || (co.type !== 'co' && co.type !== 'hub')) return;
    const cx = co.x + 1, cz = co.y + 1, A = wp.a;
    const inside = (k) => Math.abs(A[k * 4] - cx) <= CO_HALF + 1e-4 && Math.abs(A[k * 4 + 2] - cz) <= CO_HALF + 1e-4;
    for (let k = 1; k < wp.n; k++) {
      if (!inside(k)) continue;
      const a = (k - 1) * 4, b = k * 4;
      // where segment k-1 → k crosses the wall (largest t that is still outside, by bisection)
      let lo = 0, hi = 1;
      for (let it = 0; it < 12; it++) {
        const t = (lo + hi) / 2, x = A[a] + (A[b] - A[a]) * t, z = A[a + 2] + (A[b + 2] - A[a + 2]) * t;
        if (Math.abs(x - cx) <= CO_HALF && Math.abs(z - cz) <= CO_HALF) hi = t; else lo = t;
      }
      const t = lo;
      A[b] = A[a] + (A[b] - A[a]) * t; A[b + 1] = A[a + 1] + (A[b + 1] - A[a + 1]) * t; A[b + 2] = A[a + 2] + (A[b + 2] - A[a + 2]) * t;
      wp.n = k + 1;
      return;
    }
  }

  function spawn(f) {
    if (live >= maxCap) return;
    build(f);
    const m0 = wp.n;
    if (m0 < 2) return;
    if (poolHead + m0 * STRIDE > POOL) { poolHead = 0; poolGen++; }
    const o = poolHead;
    const rev = f.kind === 'data' && !f.blocked && Math.random() < 0.65; // downloads run toward the home
    const A = wp.a;
    // copy in travel order, dropping points within TOL of the chord between their neighbours (flat
    // trench runs, straight pieces): far below the size of a particle, and it keeps paths short
    const P = (k) => (rev ? m0 - 1 - k : k) * 4;
    const F = (k) => rev ? A[Math.min(m0 - 1, m0 - k) * 4 + 3] : A[k * 4 + 3];
    let s = P(0);
    pool[o] = A[s]; pool[o + 1] = A[s + 1]; pool[o + 2] = A[s + 2]; pool[o + 3] = 0; pool[o + 4] = F(0);
    let m = 1, cum = 0, lx = A[s], ly = A[s + 1], lz = A[s + 2], lk = 0;
    for (let k = 1; k < m0; k++) {
      s = P(k);
      const x = A[s], y = A[s + 1], z = A[s + 2], fl = F(k);
      if (k < m0 - 1 && fl === F(k + 1)) {
        // drop k when it lies on the chord from the last kept point to k + 1 — and so does the point half
        // way back (k alone is always near the chord's end: a sagging span would flatten into a straight line)
        const t = P(k + 1), nx = A[t] - lx, ny = A[t + 1] - ly, nz = A[t + 2] - lz;
        const nn = nx * nx + ny * ny + nz * nz, mid = (lk + k + 1) >> 1;
        if (chordDev2(A, s, lx, ly, lz, nx, ny, nz, nn) < TOL2 && (mid === k || mid <= lk || chordDev2(A, P(mid), lx, ly, lz, nx, ny, nz, nn) < TOL2)) continue;
      }
      lk = k;
      // particles slow down along a drop (the last few metres to the house stay readable)
      // (flags come back from a Float32Array: 0.9 reads as 0.89999998, so never compare with ===)
      const slow = isFlag(fl, F_DROP);
      if (slow) timing.dropSegs++;
      cum += Math.hypot(x - lx, y - ly, z - lz) * (slow ? DROP_SLOW : 1);
      const q = o + m * STRIDE;
      pool[q] = x; pool[q + 1] = y; pool[q + 2] = z; pool[q + 3] = cum; pool[q + 4] = fl;
      lx = x; ly = y; lz = z; m++;
    }
    if (cum < 1e-3) return;
    poolHead = o + m * STRIDE;
    const i = live++;
    off[i] = o; len[i] = m; seg[i] = 1; dist[i] = 0; total[i] = cum; gen[i] = poolGen;
    kind[i] = f.kind === 'call' ? 0 : f.kind === 'dial' ? 1 : 2;
    blocked[i] = f.blocked ? 1 : 0; flash[i] = 0; inten[i] = f.intensity || 0.5;
    spd[i] = BASE_SPEED * (0.85 + Math.random() * 0.3) * (kind[i] === 2 ? 1.25 : 1);
    timing.pts += m; timing.spawned++;
  }

  function kill(i) {
    const j = --live;
    if (i !== j) {
      off[i] = off[j]; len[i] = len[j]; seg[i] = seg[j]; dist[i] = dist[j]; total[i] = total[j]; kind[i] = kind[j];
      blocked[i] = blocked[j]; flash[i] = flash[j]; inten[i] = inten[j]; spd[i] = spd[j]; gen[i] = gen[j];
    }
  }

  // dt: real seconds, simDt: dt*speed (0 when paused)
  function update(dt, simDt, opts) {
    const G = sim.state;
    if (G.settings.colorblind !== cb) setPalette(G.settings.colorblind);
    const budget = Math.min(maxCap, opts.budget);
    // spawn
    const t0 = performance.now();
    if (simDt > 0) {
      // opts.rate flows per 0.1 s (× √speed), spawned a few per frame rather than in bursts
      const rate = opts.rate * Math.sqrt(G.time.speed || 1);
      acc = Math.min(rate, acc + rate * dt * 10);
      const want = Math.min(budget - live, Math.floor(acc));
      if (want > 4) {
        acc -= want;
        const flows = sim.sampleFlows(want);
        for (let k = 0; k < flows.length; k++) spawn(flows[k]);
      }
    }
    const t1 = performance.now();
    while (live > budget) kill(live - 1);
    // advance + write
    const sizeMul = opts.sizeMul;
    for (let i = 0; i < live; i++) {
      // the ring wrapped over this particle's path: drop it
      if (gen[i] !== poolGen && (gen[i] !== poolGen - 1 || off[i] < poolHead)) { kill(i); i--; continue; }
      if (flash[i] > 0) {
        flash[i] -= dt;
        if (flash[i] <= 0) { kill(i); i--; continue; }
        // at the end of the path, nudged back along the wire (off the CO wall)
        const o = off[i] + (len[i] - 1) * STRIDE, q = o - STRIDE;
        const sl = pool[o + 3] - pool[q + 3], u = sl > 0.08 ? 0.08 / sl : 1;
        const t = flash[i] / 0.6;
        cloud.set(i, pool[o] + (pool[q] - pool[o]) * u, pool[o + 1] + (pool[q + 1] - pool[o + 1]) * u, pool[o + 2] + (pool[q + 2] - pool[o + 2]) * u, colors.bad, (0.35 + (1 - t) * 0.9) * sizeMul, 8, t);
        continue;
      }
      dist[i] += spd[i] * simDt;
      if (dist[i] >= total[i]) {
        if (blocked[i]) { flash[i] = 0.6; dist[i] = total[i]; i--; continue; }
        kill(i); i--; continue;
      }
      const o = off[i], d = dist[i], n = len[i];
      let s = seg[i];
      while (s < n - 1 && pool[o + s * STRIDE + 3] < d) s++;
      seg[i] = s;
      const a = o + (s - 1) * STRIDE, b = o + s * STRIDE;
      const sl = pool[b + 3] - pool[a + 3];
      const u = sl > 0 ? (d - pool[a + 3]) / sl : 0;
      const x = pool[a] + (pool[b] - pool[a]) * u, y = pool[a + 1] + (pool[b + 1] - pool[a + 1]) * u, z = pool[a + 2] + (pool[b + 2] - pool[a + 2]) * u;
      const fl = pool[b + 4];
      const k = kind[i];
      let col, size, shape;
      if (k === 0) { col = colors.call; size = 0.3; shape = 0; }
      else if (k === 1) { col = colors.dial; size = 0.5; shape = 1; }
      else {
        const t = inten[i], lo = colors.lo, hi = colors.hi;
        tmpCol[0] = lo[0] + (hi[0] - lo[0]) * t; tmpCol[1] = lo[1] + (hi[1] - lo[1]) * t; tmpCol[2] = lo[2] + (hi[2] - lo[2]) * t;
        col = tmpCol; size = 0.36 + t * 0.14; shape = 2;
      }
      // fade in/out at the ends; underground runs dim and a little smaller, hidden in the freeway conduit
      const fa = Math.min(1, d * 6, (total[i] - d) * 6 + (blocked[i] ? 1 : 0));
      const ug = fl < 0.75;
      const vis = isFlag(fl, F_HID) ? 0 : ug ? 0.45 : 1;
      cloud.set(i, x, y, z, col, size * sizeMul * (ug ? 0.8 : 1), shape, (0.25 + 0.75 * fa) * vis);
    }
    cloud.commit(live);
    const t2 = performance.now();
    timing.spawnMs = timing.spawnMs * 0.95 + (t1 - t0) * 0.05;
    timing.updateMs = timing.updateMs * 0.95 + (t2 - t1) * 0.05;
  }

  function clear() { live = 0; cloud.commit(0); }
  // the world polyline a flow's particle would ride (x, y, z, flag per point), for tests and debugging
  function pathOf(f) { build(f); return { a: wp.a.slice(0, wp.n * 4), n: wp.n }; }
  return { update, setCOs, clear, cloud, timing, pathOf, get live() { return live; } };
}
