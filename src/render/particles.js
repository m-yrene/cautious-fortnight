// Traffic particles: calls (dots), dial-up (triangles), data (diamonds). Allocation-free hot path:
// paths live in a ring pool; particles are swap-removed from packed typed arrays.
import { PALETTE } from '../config.js';
import { PointCloud } from './points.js';
import { srgb } from './materials.js';

const POOL = 1 << 21;          // floats in the path ring pool (x,z,cum triples)
const BASE_SPEED = 4.2;        // tiles per second at 1x
const HEIGHT = 0.36;

export function createParticles(sim, terrain, group, maxCap = 3200) {
  const cloud = new PointCloud(maxCap, { minPx: 3, maxPx: 22, renderOrder: 6 });
  group.add(cloud.obj);
  const pool = new Float32Array(POOL);
  let poolHead = 0;
  // per particle state
  const off = new Int32Array(maxCap), len = new Int32Array(maxCap), seg = new Int32Array(maxCap);
  const dist = new Float32Array(maxCap), total = new Float32Array(maxCap), kind = new Uint8Array(maxCap);
  const blocked = new Uint8Array(maxCap), flash = new Float32Array(maxCap), inten = new Float32Array(maxCap), spd = new Float32Array(maxCap);
  let live = 0;
  let acc = 0;
  let cb = false;
  const colors = { call: [1, 1, 0], dial: [0, 0, 1], lo: [0, 0, 1], hi: [1, 0, 1], bad: [1, 0, 0] };
  function setPalette(colorblind) {
    cb = colorblind;
    const P = colorblind ? PALETTE.cb : PALETTE;
    colors.call = srgb(P.call); colors.dial = srgb(P.dial); colors.lo = srgb(P.dataLo); colors.hi = srgb(P.dataHi); colors.bad = srgb(P.bad);
  }
  setPalette(false);
  const tmpCol = [0, 0, 0];
  let coKeys = new Set();
  function setCOs(centers) {
    coKeys = new Set();
    for (let i = 0; i < centers.length; i += 2) coKeys.add(Math.round(centers[i] * 2) * 8192 + Math.round(centers[i + 1] * 2));
  }

  function spawn(f) {
    if (live >= maxCap) return;
    const p = f.path;
    if (!p || p.length < 2) return;
    let n = p.length;
    if (f.blocked) {
      // stop at the serving CO
      for (let i = 1; i < p.length; i++) if (coKeys.has(Math.round(p[i][0] * 2) * 8192 + Math.round(p[i][1] * 2))) { n = i + 1; break; }
    }
    if (n * 3 > 60000) n = 20000;
    if (poolHead + n * 3 > POOL) poolHead = 0;
    const o = poolHead;
    const rev = f.kind === 'data' && !f.blocked && Math.random() < 0.65;
    let cum = 0, px = 0, pz = 0, m = 0;
    for (let k = 0; k < n; k++) {
      const q = p[rev ? n - 1 - k : k];
      const x = q[0] + 0.5, z = q[1] + 0.5;
      if (m > 0) { const d = Math.hypot(x - px, z - pz); if (d < 1e-4) continue; cum += d; }
      pool[o + m * 3] = x; pool[o + m * 3 + 1] = z; pool[o + m * 3 + 2] = cum;
      px = x; pz = z; m++;
    }
    if (m < 2) return;
    poolHead = o + m * 3;
    const i = live++;
    off[i] = o; len[i] = m; seg[i] = 1; dist[i] = 0; total[i] = cum;
    kind[i] = f.kind === 'call' ? 0 : f.kind === 'dial' ? 1 : 2;
    blocked[i] = f.blocked ? 1 : 0; flash[i] = 0; inten[i] = f.intensity || 0.5;
    spd[i] = BASE_SPEED * (0.85 + Math.random() * 0.3) * (kind[i] === 2 ? 1.25 : 1);
  }

  function kill(i) {
    const j = --live;
    if (i !== j) {
      off[i] = off[j]; len[i] = len[j]; seg[i] = seg[j]; dist[i] = dist[j]; total[i] = total[j]; kind[i] = kind[j];
      blocked[i] = blocked[j]; flash[i] = flash[j]; inten[i] = inten[j]; spd[i] = spd[j];
    }
  }

  // dt: real seconds, simDt: dt*speed (0 when paused)
  function update(dt, simDt, opts) {
    const G = sim.state;
    if (G.settings.colorblind !== cb) setPalette(G.settings.colorblind);
    const budget = Math.min(maxCap, opts.budget);
    // spawn
    if (simDt > 0) {
      acc += dt;
      if (acc >= 0.1) {
        acc = 0;
        const sp = G.time.speed || 1;
        const want = Math.min(budget - live, Math.round(opts.rate * Math.sqrt(sp)));
        if (want > 4) {
          const flows = sim.sampleFlows(want);
          for (let k = 0; k < flows.length; k++) spawn(flows[k]);
        }
      }
    }
    while (live > budget) kill(live - 1);
    // advance + write
    const sizeMul = opts.sizeMul;
    for (let i = 0; i < live; i++) {
      let x, z;
      if (flash[i] > 0) {
        flash[i] -= dt;
        if (flash[i] <= 0) { kill(i); i--; continue; }
        const o = off[i] + (len[i] - 1) * 3;
        x = pool[o]; z = pool[o + 1];
        const t = flash[i] / 0.6;
        cloud.set(i, x, terrain.groundH(x, z) + HEIGHT, z, colors.bad, (0.35 + (1 - t) * 0.9) * sizeMul, 8, t);
        continue;
      }
      dist[i] += spd[i] * simDt;
      if (dist[i] >= total[i]) {
        if (blocked[i]) { flash[i] = 0.6; dist[i] = total[i]; i--; continue; }
        kill(i); i--; continue;
      }
      const o = off[i], d = dist[i];
      let s = seg[i];
      while (s < len[i] - 1 && pool[o + s * 3 + 2] < d) s++;
      seg[i] = s;
      const a = o + (s - 1) * 3, b = o + s * 3;
      const sl = pool[b + 2] - pool[a + 2];
      const u = sl > 0 ? (d - pool[a + 2]) / sl : 0;
      x = pool[a] + (pool[b] - pool[a]) * u; z = pool[a + 1] + (pool[b + 1] - pool[a + 1]) * u;
      const y = terrain.groundH(x, z) + HEIGHT;
      const k = kind[i];
      let col, size, shape;
      if (k === 0) { col = colors.call; size = 0.3; shape = 0; }
      else if (k === 1) { col = colors.dial; size = 0.5; shape = 1; }
      else {
        const t = inten[i], lo = colors.lo, hi = colors.hi;
        tmpCol[0] = lo[0] + (hi[0] - lo[0]) * t; tmpCol[1] = lo[1] + (hi[1] - lo[1]) * t; tmpCol[2] = lo[2] + (hi[2] - lo[2]) * t;
        col = tmpCol; size = 0.36 + t * 0.14; shape = 2;
      }
      // fade in/out at ends
      const fa = Math.min(1, d * 2.5, (total[i] - d) * 2.5 + (blocked[i] ? 1 : 0));
      cloud.set(i, x, y, z, col, size * sizeMul, shape, 0.25 + 0.75 * fa);
    }
    cloud.commit(live);
  }

  function clear() { live = 0; cloud.commit(0); }
  return { update, setCOs, clear, cloud, get live() { return live; } };
}
