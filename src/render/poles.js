// Outside plant rendering: the power company's poles and lines, our street cable, drops, planned routes.
// Everything pole-mounted attaches at poleSpot() (src/sim/plant.js), so poles stand on the sidewalk.
//   power part : wooden power poles (crossarm, insulators, the odd transformer can) on every S.power==1
//                road tile, three sagging conductors to powered neighbours; pad-mount boxes on S.power==2.
//   comm part  : our street cable G.dist (aerial on the poles in the communications space, own poles where
//                there are no power poles, dashed + handholes underground), fiber G.fdist, leads into the
//                nodes, drops to wired homes (aerial wire or a pedestal for underground drops).
//   plan part  : planned wiring jobs (survey stakes, dashed ghost cable, markers over homes awaiting a drop).
// Few draw calls: one InstancedMesh per model, one LineSegments per part (colours by kind in the shader,
// so layer/night changes are uniform updates, not rebuilds). Rebuilds are rev-driven and throttled.
import * as THREE from 'three';
import { ROAD, TERRAIN } from '../config.js';
import { litMaterial } from './materials.js';
import { Inst } from './instpool.js';
import { Ribbon } from './ribbon.js';
import { powerPoleModel, poleModel, padMountModel, handholeModel, pedestalModel, stakeModel, dropMarkerModel, POWER_ATTACH } from './netmodels.js';
import { poleSpot, streetNeighbors, serviceTile, nodeAccess, isUgCode, isCrossing } from '../sim/plant.js';
import { spanY, groundSteps, F_AIR, F_UG, F_HID } from './wirepath.js';

export const COMM_H = 0.465, FIBER_H = 0.438; // attachment heights above the pole foot
const GROUND_LIFT = 0.026;                     // dashed underground marks sit just above the sidewalk
const REBUILD_GAP = 0.25;                      // seconds between throttled rebuilds

// line kinds (aKD.x): 0 power, 1 copper aerial, 2 copper drop, 3 fiber aerial, 4 fiber drop,
// 5 copper underground (dashed), 6 fiber underground (dashed), 8 planned (active job), 9 planned (queued)
export const K_POWER = 0, K_CU = 1, K_CUDROP = 2, K_FI = 3, K_FIDROP = 4, K_CUUG = 5, K_FIUG = 6, K_PLAN = 8, K_PLANQ = 9;
const LAYER_ID = { none: 0, copper: 1, fiber: 2, power: 3 };

const PLANT_VS = `
attribute vec2 aKD;
varying float vK;
varying float vD;
void main() { vK = aKD.x; vD = aKD.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const PLANT_FS = `
uniform float uLayer;
uniform float uNight;
uniform float uTime;
varying float vK;
varying float vD;
vec3 rgb(float r, float g, float b) { return vec3(r, g, b) / 255.0; }
void main() {
  int k = int(vK + 0.5);
  vec3 c; float a;
  bool power = k == 0;
  bool fiber = k == 3 || k == 4 || k == 6;
  bool ug = k == 5 || k == 6;
  bool drop = k == 2 || k == 4;
  bool lit = false;
  if (k >= 8) {
    if (fract(vD * 2.2 - uTime * 0.9) > 0.55) discard;
    c = k == 8 ? rgb(255.0, 150.0, 40.0) : rgb(235.0, 196.0, 120.0);
    a = k == 8 ? 1.0 : 0.7;
    gl_FragColor = vec4(c, a);
    return;
  }
  if (ug && fract(vD * 3.0) > 0.55) discard;
  if (uLayer < 0.5) {
    if (power) { c = rgb(92.0, 88.0, 82.0); a = 0.8; }
    else if (k == 1) { c = rgb(26.0, 24.0, 22.0); a = 0.95; }
    else if (k == 2) { c = rgb(40.0, 36.0, 32.0); a = 0.85; }
    else if (k == 3) { c = rgb(22.0, 44.0, 52.0); a = 0.95; }
    else if (k == 4) { c = rgb(30.0, 56.0, 64.0); a = 0.85; }
    else if (k == 5) { c = rgb(120.0, 96.0, 70.0); a = 0.6; }
    else { c = rgb(60.0, 130.0, 146.0); a = 0.6; }
  } else if (power) { c = rgb(150.0, 150.0, 150.0); a = 0.28; } else if (fiber) {
    if (uLayer > 1.5 && uLayer < 2.5) { c = rgb(53.0, 224.0, 255.0); a = drop ? 0.85 : 1.0; lit = true; }
    else { c = rgb(130.0, 130.0, 130.0); a = uLayer < 1.5 ? 0.3 : 0.5; }
  } else {
    if (uLayer < 1.5) { c = rgb(236.0, 138.0, 58.0); a = drop ? 0.85 : 1.0; lit = true; }
    else { c = rgb(130.0, 130.0, 130.0); a = uLayer < 2.5 ? 0.3 : 0.5; }
  }
  if (!lit) c *= 1.0 - uNight * 0.35;
  gl_FragColor = vec4(c, a);
}`;
export function plantLineMaterial(U) {
  return new THREE.ShaderMaterial({
    vertexShader: PLANT_VS, fragmentShader: PLANT_FS,
    uniforms: { uTime: U.uTime, uLayer: { value: 0 }, uNight: { value: 0 } },
    transparent: true, depthWrite: false,
  });
}

// Growable LineSegments buffer: position + (kind, dash distance); only the used range is uploaded.
export class PlantLines {
  constructor(group, mat, renderOrder = 3) {
    this.group = group; this.mat = mat; this.cap = 0; this.n = 0; this.mesh = null;
    this.renderOrder = renderOrder;
    this._grow(8192);
  }
  _grow(cap) {
    const p = new Float32Array(cap * 3), kd = new Float32Array(cap * 2);
    if (this.mesh) { p.set(this.p.subarray(0, this.n * 3)); kd.set(this.kd.subarray(0, this.n * 2)); }
    this.p = p; this.kd = kd; this.cap = cap;
    const g = new THREE.BufferGeometry();
    this.pa = new THREE.BufferAttribute(p, 3); this.pa.setUsage(THREE.DynamicDrawUsage);
    this.ka = new THREE.BufferAttribute(kd, 2); this.ka.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.pa); g.setAttribute('aKD', this.ka);
    if (!this.mesh) {
      this.mesh = new THREE.LineSegments(g, this.mat);
      this.mesh.frustumCulled = false; this.mesh.renderOrder = this.renderOrder; this.mesh.matrixAutoUpdate = false;
      this.group.add(this.mesh);
    } else { this.mesh.geometry.dispose(); this.mesh.geometry = g; }
  }
  begin() { this.n = 0; }
  v(x, y, z, k, d) {
    if (this.n >= this.cap) this._grow(this.cap * 2);
    const i = this.n++;
    this.p[i * 3] = x; this.p[i * 3 + 1] = y; this.p[i * 3 + 2] = z;
    this.kd[i * 2] = k; this.kd[i * 2 + 1] = d;
  }
  seg(ax, ay, az, bx, by, bz, k, d0 = 0, d1 = 0) { this.v(ax, ay, az, k, d0); this.v(bx, by, bz, k, d1); }
  // sagging span (parabola), `steps` straight pieces
  span(ax, ay, az, bx, by, bz, sag, steps, k, d0 = 0) {
    const L = Math.hypot(bx - ax, bz - az);
    let px = ax, py = ay, pz = az;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const x = ax + (bx - ax) * t, z = az + (bz - az) * t, y = spanY(ay, by, sag, t);
      this.seg(px, py, pz, x, y, z, k, d0 + L * (t - 1 / steps), d0 + L * t);
      px = x; py = y; pz = z;
    }
  }
  // line draped on the ground (dashed kinds), following the terrain
  ground(terrain, ax, az, bx, bz, k, lift = GROUND_LIFT, d0 = 0) {
    const L = Math.hypot(bx - ax, bz - az), steps = groundSteps(L);
    let px = ax, pz = az, py = terrain.groundH(ax, az) + lift;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps, x = ax + (bx - ax) * t, z = az + (bz - az) * t, y = terrain.groundH(x, z) + lift;
      // under the sunken freeway the conduit is out of sight (no marks down the cut walls)
      if (!(terrain.underFreeway && terrain.underFreeway((px + x) / 2, (pz + z) / 2))) this.seg(px, py, pz, x, y, z, k, d0 + L * (t - 1 / steps), d0 + L * t);
      px = x; py = y; pz = z;
    }
  }
  end() {
    const g = this.mesh.geometry;
    this.pa.clearUpdateRanges(); this.ka.clearUpdateRanges();
    this.pa.addUpdateRange(0, this.n * 3); this.ka.addUpdateRange(0, this.n * 2);
    this.pa.needsUpdate = true; this.ka.needsUpdate = true;
    g.setDrawRange(0, this.n);
    this.mesh.visible = this.n > 0;
  }
  dispose() { this.group.remove(this.mesh); this.mesh.geometry.dispose(); }
}

const ihash = (n) => { let h = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; return (h >>> 0) / 4294967296; };

// Per-map spot cache: pole spot (x, z), ground height, outward direction (tile centre → spot).
export function createSpotCache(sim, terrain) {
  const M = sim.map, W = M.W, N = M.W * M.H;
  const sx = new Float32Array(N), sz = new Float32Array(N), sy = new Float32Array(N), ox = new Float32Array(N), oz = new Float32Array(N);
  const have = new Uint8Array(N);
  const nb = new Array(N);
  const tmp = [];
  const street = (i) => { const r = M.road[i]; return r === ROAD.LOCAL || r === ROAD.ARTERIAL; };
  function spot(i) {
    if (!have[i]) {
      const x = i % W, y = (i / W) | 0;
      const s = poleSpot(M, x, y);
      sx[i] = s[0]; sz[i] = s[1]; sy[i] = terrain.groundH(s[0], s[1]);
      let dx = s[0] - (x + 0.5), dz = s[1] - (y + 0.5);
      const l = Math.hypot(dx, dz);
      if (l > 1e-4) { dx /= l; dz /= l; } else { dx = 0; dz = 0; }
      ox[i] = dx; oz[i] = dz;
      have[i] = 1;
    }
    return i;
  }
  function streetNb(i) {
    let a = nb[i];
    if (!a) { streetNeighbors(M, i % W, (i / W) | 0, tmp); a = nb[i] = Int32Array.from(tmp); }
    return a;
  }
  // neighbours of tile i among tiles in `has(j)`: street pairs follow streetNeighbors; off-street
  // (cross-country) tiles connect 8-way, diagonals only when no orthogonal step exists.
  function cableNb(i, has, out) {
    out.length = 0;
    const x = i % W, y = (i / W) | 0, si = street(i);
    if (si) { const a = streetNb(i); for (let k = 0; k < a.length; k++) if (has(a[k])) out.push(a[k]); }
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= M.H) continue;
      const j = ny * W + nx;
      if (si && street(j)) continue; // handled above
      if (!has(j)) continue;
      if (dx && dy && (has(y * W + nx) || has(ny * W + x))) continue;
      out.push(j);
    }
    return out;
  }
  function reset() { have.fill(0); }
  return { sx, sz, sy, ox, oz, spot, streetNb, cableNb, street, reset };
}

export function createPoles(sim, U, terrain, group, opts = {}) {
  const heightOf = opts.heightOf || (() => 0);
  const M = sim.map, W = M.W, N = M.W * M.H;
  const SP = createSpotCache(sim, terrain);
  const { sx, sz, sy } = SP;

  // ---- materials ----
  const powerMat = litMaterial(U);
  const commMat = litMaterial(U);
  const markMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const bobMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  bobMat.onBeforeCompile = (sh) => { // markers over homes bob gently (no per-frame matrix updates)
    sh.uniforms.uTime = U.uTime;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n#ifdef USE_INSTANCING\n  transformed.y += 0.035 * sin(uTime * 3.0 + instanceMatrix[3].x * 1.7 + instanceMatrix[3].z);\n#endif');
  };
  bobMat.customProgramCacheKey = () => 'pl:bob';
  const lineMat = plantLineMaterial(U);
  const planMat = plantLineMaterial(U); planMat.depthTest = false;

  // ---- instanced models ----
  const powerI = new Inst(group, powerPoleModel(false).build(), powerMat, { cap: 1024 });
  const xfI = new Inst(group, powerPoleModel(true).build(), powerMat, { cap: 256 });
  const padI = new Inst(group, padMountModel().build(), powerMat, { cap: 128 });
  const ownI = new Inst(group, poleModel().build(), commMat, { cap: 256 });
  const hhI = new Inst(group, handholeModel().build(), commMat, { cap: 256 });
  const pedI = new Inst(group, pedestalModel().build(), commMat, { cap: 256 });
  const stakeI = new Inst(group, stakeModel().build(), markMat, { cap: 64, renderOrder: 5 });
  const markI = new Inst(group, dropMarkerModel().build(), bobMat, { cap: 32, renderOrder: 5 });
  const shadowInst = [powerI, xfI, ownI, padI];
  const allInst = [powerI, xfI, padI, ownI, hhI, pedI, stakeI, markI];

  const powerLines = new PlantLines(group, lineMat, 3);
  const commLines = new PlantLines(group, lineMat, 3);
  const dropLines = new PlantLines(group, lineMat, 3);
  const planLines = new PlantLines(group, planMat, 6);

  const m4 = new THREE.Matrix4(), s4 = new THREE.Matrix4();
  function place(inst, x, y, z, rot, s = 1) {
    m4.makeRotationY(rot);
    if (s !== 1) { s4.makeScale(s, s, s); m4.multiply(s4); }
    m4.setPosition(x, y, z);
    return inst.add(m4);
  }

  // ---------- power company plant ----------
  const armX = new Float32Array(N), armZ = new Float32Array(N);
  let powerCopy = null;
  const ovp = M.overpass || new Uint8Array(N);
  const fwyLane = (i) => M.road[i] === ROAD.FREEWAY && !ovp[i];
  // overpass crossings (an arterial over the freeway): their pole stands on the deck edge (poleSpot)
  const cross = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (M.road[i] === ROAD.FREEWAY && isCrossing(M, i % W, (i / W) | 0)) cross[i] = 1;
  const poleTile = (i) => SP.street(i) || cross[i] === 1;
  // the pole a power span from tile i reaches through neighbour j: j itself, or across an overpass deck
  // without a pole of its own (straight through, north-south) the street tile beyond it; -1 otherwise
  function spanEnd(i, j, P) {
    if (poleTile(j) && P[j] === 1) return j;
    if (!ovp[j] || (j % W) !== (i % W)) return -1;
    const step = j > i ? W : -W;
    let k = j, g = 0;
    while (k >= 0 && k < N && ovp[k] && P[k] !== 1 && g++ < 8) k += step;
    return k >= 0 && k < N && poleTile(k) && P[k] === 1 ? k : -1;
  }
  // three conductors between the poles on tiles i and j (crossarm ends, sagging)
  function conductors(i, j, steps) {
    SP.spot(j);
    const dx = sx[j] - sx[i], dz = sz[j] - sz[i];
    const L = Math.hypot(dx, dz) || 1;
    const px = -dz / L, pz = dx / L;
    const si = armX[i] * px + armZ[i] * pz >= 0 ? 1 : -1, sj = armX[j] * px + armZ[j] * pz >= 0 ? 1 : -1;
    const sag = Math.min(0.2, 0.012 + 0.03 * L);
    for (let c = 0; c < 3; c++) {
      const o = POWER_ATTACH[c][0], h = POWER_ATTACH[c][1];
      powerLines.span(sx[i] + armX[i] * o * si, sy[i] + h, sz[i] + armZ[i] * o * si,
        sx[j] + armX[j] * o * sj, sy[j] + h, sz[j] + armZ[j] * o * sj, sag, steps, K_POWER);
    }
  }
  const padForce = new Uint8Array(N);
  function rebuildPower() {
    const P = sim.power;
    powerI.begin(); xfI.begin(); padI.begin(); powerLines.begin();
    padForce.fill(0);
    if (P) {
      // power-line spans over the freeway / the wash (sim: S.powerSpans), between two real poles
      const spans = [];
      const spanNb = new Map();
      for (const sp of sim.powerSpans || []) {
        const a = sp[0], b = sp[1];
        if (!(P[a] === 1 && P[b] === 1 && poleTile(a) && poleTile(b))) continue;
        spans.push(a, b);
        (spanNb.get(a) || spanNb.set(a, []).get(a)).push(b);
        (spanNb.get(b) || spanNb.set(b, []).get(b)).push(a);
      }
      // riser poles: an overhead line feeding an underground-power street drops down the pole to a pad-mount
      const riser = new Uint8Array(N);
      for (let i = 0; i < N; i++) {
        if (P[i] !== 1 || !SP.street(i)) continue;
        const a = SP.streetNb(i);
        for (let k = 0; k < a.length; k++) if (P[a[k]] === 2 && SP.street(a[k])) { riser[i] = 1; if (!padForce[a[k]]) padForce[a[k]] = 1; break; }
      }
      for (let i = 0; i < N; i++) {
        const p = P[i];
        if (!p || !poleTile(i)) continue;
        SP.spot(i);
        if (p === 1) {
          // crossarm across the line: average of span directions (doubled angles so ±d agree)
          const a = SP.streetNb(i), xs = spanNb.get(i);
          let c2 = 0, s2 = 0, any = 0;
          const dir = (j) => { SP.spot(j); const th = Math.atan2(sz[j] - sz[i], sx[j] - sx[i]); c2 += Math.cos(2 * th); s2 += Math.sin(2 * th); any++; };
          for (let k = 0; k < a.length; k++) if (P[a[k]] === 1) dir(a[k]);
          if (xs) for (const j of xs) dir(j);
          if (!any) for (let k = 0; k < a.length; k++) dir(a[k]);
          const th = Math.hypot(c2, s2) > 0.3 ? Math.atan2(s2, c2) / 2 : Math.PI / 4;
          const ax = -Math.sin(th), az = Math.cos(th); // perpendicular to the line
          armX[i] = ax; armZ[i] = az;
          const rot = Math.atan2(-az, ax);
          place(riser[i] || (!cross[i] && ihash(i * 3 + 1) < 0.14) ? xfI : powerI, sx[i], sy[i], sz[i], rot);
          if (riser[i]) {
            // riser conduit down the pole (on the street side of the pole, below the crossarm)
            const ox = -SP.ox[i] * 0.02, oz = -SP.oz[i] * 0.02;
            powerLines.seg(sx[i] + ox, sy[i] + POWER_ATTACH[0][1] - 0.02, sz[i] + oz, sx[i] + ox, sy[i] + 0.01, sz[i] + oz, K_POWER);
          }
        } else if (p === 2 && SP.street(i) && (padForce[i] || ihash(i * 5 + 2) < 0.28)) {
          // pad-mount transformer just behind the sidewalk
          const ox = SP.ox[i], oz = SP.oz[i];
          if (ox || oz) {
            const x = sx[i] + ox * 0.075, z = sz[i] + oz * 0.075;
            place(padI, x, terrain.groundH(x, z), z, Math.atan2(-oz, ox) + Math.PI / 2);
          }
        }
      }
      // conductors: only between two real poles (never to a tile without one); across the freeway
      // only along an overpass deck or as one of the sim's power spans
      for (let i = 0; i < N; i++) {
        if (P[i] !== 1 || !poleTile(i)) continue;
        const a = SP.streetNb(i);
        for (let k = 0; k < a.length; k++) {
          const j = spanEnd(i, a[k], P);
          if (j <= i) continue;
          conductors(i, j, 4);
        }
      }
      for (let k = 0; k < spans.length; k += 2) {
        const i = spans[k], j = spans[k + 1];
        SP.spot(j);
        const L = Math.hypot(sx[j] - sx[i], sz[j] - sz[i]);
        conductors(i, j, Math.max(4, Math.ceil(L * 2.5)));
      }
    }
    powerI.end(); xfI.end(); padI.end(); powerLines.end();
    powerCopy = P ? P.slice() : null;
  }

  // ---------- our plant: street cable, fiber, leads into nodes, drops ----------
  // The wire shapes below (aerialSpan, ugEdge, lead, dropWire) are emitted into a sink: PlantLines when
  // drawing, a WirePath (wirepath.js) when legPath() turns a flow leg into the polyline its particles ride.
  const own = new Uint8Array(N);
  const nbT = [];
  const EMPTY = new Uint8Array(N), EMPTY_OBJ = {};
  const stCache = new Map(); // building id → [key, tileIndex]
  function svcTile(b) {
    const key = b.x * 4096 + b.y * 8 + (b.foot || 1) + (b.face & 3) * 0.1;
    const c = stCache.get(b.id);
    if (c && c[0] === key) return c[1];
    const st = serviceTile(sim, b);
    const i = st ? st[1] * W + st[0] : -1;
    stCache.set(b.id, [key, i]);
    return i;
  }
  // where a lead-in cable ends at a node: CO/hub wall facing the pole, or the cabinet at the curb
  const NT = { co: false, cx: 0, cz: 0, base: 0, half: 0.8, x: 0, z: 0 };
  const roadAt = (tx, ty) => M.inb(tx, ty) ? M.road[M.idx(tx, ty)] : 0;
  function nodeTarget(n) {
    if (n.type === 'co' || n.type === 'hub') {
      NT.co = true; NT.cx = n.x + 1; NT.cz = n.y + 1; NT.base = terrain.tileBase(n.x, n.y, 2);
      return NT;
    }
    let x = n.x + 0.5, z = n.y + 0.5;
    if (roadAt(n.x, n.y)) {
      if (!roadAt(n.x, n.y - 1)) z -= 0.36; else if (!roadAt(n.x + 1, n.y)) x += 0.36;
      else if (!roadAt(n.x, n.y + 1)) z += 0.36; else if (!roadAt(n.x - 1, n.y)) x -= 0.36;
    }
    NT.co = false; NT.x = x; NT.z = z;
    return NT;
  }
  // cable nets: copper (G.dist) and fiber (G.fdist: a little lower on the poles, toward the road in the trench)
  const CU = { h: COMM_H, kA: K_CU, kU: K_CUUG, off: 0, air: (i) => { const c = sim.state.dist[i]; return c !== undefined && !isUgCode(c); } };
  const fUg = (i) => { const P = sim.power; return (P && P[i] === 2) || isUgCode(sim.state.dist[i] || 0); };
  const FI = { h: FIBER_H, kA: K_FI, kU: K_FIUG, off: 0.02, air: (i) => !fUg(i) };
  // aerial span between two supports (pole spots of tiles i and j)
  function aerialSpan(sink, i, j, net) {
    const L = Math.hypot(sx[j] - sx[i], sz[j] - sz[i]);
    sink.span(sx[i], sy[i] + net.h, sz[i], sx[j], sy[j] + net.h, sz[j], Math.min(0.1, 0.01 + 0.028 * L), Math.max(3, Math.ceil(L * 3)), net.kA);
  }
  // cable edge i → j with at least one end underground: down the riser at an aerial support end, along the
  // trench (dashed on the sidewalk), up the riser at the other end
  function ugEdge(sink, i, j, net, ai, aj) {
    const off = net.off;
    if (ai && supportTile(i)) sink.seg(sx[i], sy[i] + net.h, sz[i], sx[i], sy[i] + 0.02, sz[i], net.kA);
    sink.ground(terrain, sx[i] - SP.ox[i] * off, sz[i] - SP.oz[i] * off, sx[j] - SP.ox[j] * off, sz[j] - SP.oz[j] * off, net.kU, GROUND_LIFT + off * 0.1);
    if (aj && supportTile(j)) sink.seg(sx[j], sy[j] + 0.02, sz[j], sx[j], sy[j] + net.h, sz[j], net.kA);
  }
  // lead from the pole/trench at tile i into node n
  function lead(sink, i, n, aerial, net) {
    const t = nodeTarget(n);
    const x0 = sx[i], z0 = sz[i];
    if (t.co) {
      const tx = Math.max(t.cx - t.half, Math.min(t.cx + t.half, x0)), tz = Math.max(t.cz - t.half, Math.min(t.cz + t.half, z0));
      if (aerial) sink.span(x0, sy[i] + net.h, z0, tx, t.base + 0.42, tz, 0.02, 3, net.kA);
      else sink.ground(terrain, x0, z0, tx, tz, net.kU, GROUND_LIFT);
    } else {
      if (aerial) sink.seg(x0, sy[i] + net.h, z0, x0, sy[i] + 0.02, z0, net.kA); // riser down the pole
      sink.ground(terrain, x0, z0, t.x, t.z, net.kU, GROUND_LIFT);
    }
  }
  // drop geometry of building b off street tile i (pole spot cached) → DG
  const DG = { ug: false, fib: false, ax: 0, ah: 0, az: 0, px: 0, pz: 0, rot: 0 };
  function dropGeo(b, i) {
    const P = sim.power || EMPTY, D = sim.state.dist || {};
    const f = b.foot || 1, bx = b.x + f / 2, bz = b.y + f / 2;
    const stx = (i % W) + 0.5, stz = ((i / W) | 0) + 0.5;
    let dx = stx - bx, dz = stz - bz;
    const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
    const r = ihash(b.id * 13 + 7) - 0.5;
    DG.ug = !!(b.ug || P[i] === 2 || isUgCode(D[i] || 0));
    DG.fib = !!b.fiber;
    // pedestal at the back of the sidewalk in front of the home (underground drops)
    DG.px = stx - dx * 0.43 - dz * r * 0.5; DG.pz = stz - dz * 0.43 + dx * r * 0.5; DG.rot = r * 3;
    // attachment on the house wall facing the street
    const base = terrain.tileBase(b.x, b.y, f);
    const top = heightOf('building', b);
    DG.ah = base + Math.min(0.21, Math.max(0.08, (top - base) * 0.45));
    DG.ax = bx + dx * 0.25 * f - dz * r * 0.22 * f; DG.az = bz + dz * 0.25 * f + dx * r * 0.22 * f;
    return DG;
  }
  // the aerial drop wire between the pole at tile i and the house, as drawn
  function dropWire(sink, i, g, toHouse) {
    const h = g.fib ? FIBER_H : COMM_H, k = g.fib ? K_FIDROP : K_CUDROP;
    if (toHouse) sink.span(sx[i], sy[i] + h, sz[i], g.ax, g.ah, g.az, 0.025, 3, k);
    else sink.span(g.ax, g.ah, g.az, sx[i], sy[i] + h, sz[i], 0.025, 3, k);
  }
  const nbA = [];
  const ownD = new Uint8Array(N); // own poles needed only by drops
  let pedCount = 0;
  function placeOwnPoles() {
    ownI.begin();
    for (let i = 0; i < N; i++) if (own[i] || ownD[i]) place(ownI, sx[i], sy[i], sz[i], 0);
    ownI.end();
  }
  // Off-street cable tiles (cross-country runs) get our own pole at the tile centre, unless the tile is a
  // road (freeway), a building or a node: those are passed through, the span runs on to the next support.
  // An overpass crossing with a power pole on its deck carries our cable on that pole.
  const supportTile = (i) => SP.street(i) || (cross[i] ? !!(sim.power && sim.power[i] === 1) : !(M.road[i] || M.terrain[i] === TERRAIN.WASH || (sim.bAt && sim.bAt[i] >= 0) || (sim.nAt && sim.nAt[i] >= 0)));
  const nbW = [];
  // are street tiles i and j already joined by cable along the street (adjacent, or via one corner tile)?
  function streetLinked(i, j, has) {
    const a = SP.streetNb(i), b = SP.streetNb(j);
    for (let p = 0; p < a.length; p++) {
      if (a[p] === j) return true;
      if (has(a[p])) for (let q = 0; q < b.length; q++) if (b[q] === a[p]) return true;
    }
    return false;
  }
  // Draw one cable network (copper or fiber). has(i): tile carries it; net.air(i): aerial there.
  function drawNet(keys, has, net, ownNeed) {
    const air = net.air;
    for (const key in keys) {
      const i = +key;
      SP.spot(i);
      const ai = air(i), real = supportTile(i);
      if (ai && real && ownNeed(i)) own[i] = 1;
      if (ai && !real) continue; // pass-through: spans are drawn by the walks from real supports
      SP.cableNb(i, has, nbA);
      for (let k = 0; k < nbA.length; k++) {
        let j = nbA[k];
        if (ai && air(j)) {
          // walk through pass-through tiles to the next support (never over the sunken freeway lanes:
          // aerial cable crosses the freeway only along an overpass)
          let prev = i, g = 0, lane = fwyLane(j);
          while (!supportTile(j) && air(j) && g++ < 200) {
            SP.cableNb(j, has, nbW);
            let next = -1, cnt = 0;
            for (let q = 0; q < nbW.length; q++) if (nbW[q] !== prev) { next = nbW[q]; cnt++; }
            if (cnt !== 1) break;
            prev = j; j = next;
            if (fwyLane(j)) lane = true;
          }
          if (lane || !supportTile(j) || !air(j)) continue; // no span over the freeway or to nowhere
          if (j === i || j < i) continue; // each span once (from its lower end)
          if (g > 0 && g < 4 && SP.street(i) && SP.street(j) && streetLinked(i, j, has)) continue; // detour of the street cable
          SP.spot(j);
          aerialSpan(commLines, i, j, net);
          continue;
        }
        if (j < i && (SP.street(i) && SP.street(j) || SP.cableNb(j, has, nbT).indexOf(i) >= 0)) continue; // each edge once
        SP.spot(j);
        ugEdge(commLines, i, j, net, ai, air(j));
      }
    }
  }
  function rebuildCable() {
    const G = sim.state, P = sim.power || EMPTY;
    const D = G.dist || {}, F = G.fdist || {};
    own.fill(0);
    hhI.begin(); commLines.begin();
    const hasD = (j) => D[j] !== undefined;
    const hasF = (j) => F[j] !== undefined;
    // copper street cable: on the power poles (code 1) or our own poles (code 2), else underground
    drawNet(D, hasD, CU, (i) => P[i] !== 1);
    for (const key in D) {
      const i = +key;
      if (!isUgCode(D[key]) || ihash(i * 7 + 5) >= 0.5) continue;
      // handhole beside the pole spot, along the sidewalk
      const ox = SP.ox[i], oz = SP.oz[i];
      if (ox || oz) { const x = sx[i] - oz * 0.24 + ox * 0.01, z = sz[i] + ox * 0.24 + oz * 0.01; place(hhI, x, terrain.groundH(x, z), z, Math.atan2(-oz, ox)); }
    }
    // fiber street cable: shares the pole line (a little lower) or the trench (a little toward the road)
    drawNet(F, hasF, FI, (i) => P[i] !== 1 && !(D[i] && !isUgCode(D[i])));
    // leads into the nodes
    for (const n of G.nodes) {
      if (n.type === 'tower') continue;
      const a = nodeAccess(sim, n);
      if (!a) continue;
      const copperNode = n.type === 'co' || (n.type === 'cab' && n.kind !== 'fdh');
      const fiberNode = n.type === 'hub' || n.type === 'co' || (n.type === 'cab' && (n.kind === 'fdh' || n.kind === 'fttn'));
      // the access tile, else the nearest cable tile next to it (the sim may not have laid cable to the node)
      const near = (has) => {
        const i0 = a[1] * W + a[0];
        if (has(i0)) return i0;
        let best = -1, bd = 9;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const x = a[0] + dx, y = a[1] + dy;
          if (x < 0 || y < 0 || x >= W || y >= M.H) continue;
          const j = y * W + x, d = Math.abs(dx) + Math.abs(dy);
          if (d < bd && has(j)) { bd = d; best = j; }
        }
        return best;
      };
      if (copperNode) { const i = near(hasD); if (i >= 0) { SP.spot(i); lead(commLines, i, n, CU.air(i), CU); } }
      if (fiberNode) { const i = near(hasF); if (i >= 0) { SP.spot(i); lead(commLines, i, n, FI.air(i), FI); } }
    }
    hhI.end(); commLines.end();
  }
  function rebuildDrops() {
    const G = sim.state, P = sim.power || EMPTY;
    const D = G.dist || {};
    ownD.fill(0);
    pedI.begin(); dropLines.begin();
    pedCount = 0;
    for (const b of G.buildings) {
      if (!(b.wired || b.fiber) || b.constructing) continue;
      const i = svcTile(b);
      if (i < 0) continue;
      SP.spot(i);
      const g = dropGeo(b, i);
      if (g.ug) { place(pedI, g.px, terrain.groundH(g.px, g.pz), g.pz, g.rot); pedCount++; continue; }
      if (P[i] !== 1 && !own[i] && !(D[i] && !isUgCode(D[i]))) ownD[i] = 1;
      dropWire(dropLines, i, g, true);
    }
    pedI.end(); dropLines.end();
  }

  // ---------- flow legs → world polyline (what the traffic particles ride) ----------
  // Same shapes as drawn above: the drop (house wall ↔ pole, or house → pedestal → trench underground),
  // the street cable along the leg's tiles (spans between supports, risers, trench), the lead into the node.
  const isTileXY = (p) => Number.isInteger(p[0]) && Number.isInteger(p[1]) && M.inb(p[0], p[1]);
  const isStreetXY = (p) => isTileXY(p) && SP.street(p[1] * W + p[0]);
  function dropPath(leg, out) {
    const pts = leg.pts, n = pts.length;
    if (n < 2) return false;
    const fwd = isStreetXY(pts[n - 1]); // house → street
    const st = fwd ? pts[n - 1] : pts[0], bc = fwd ? pts[0] : pts[n - 1];
    if (!isStreetXY(st)) return false;
    const bi = sim.bAt ? sim.bAt[M.idx(Math.floor(bc[0]), Math.floor(bc[1]))] : -1;
    const b = bi >= 0 ? sim.state.buildings[bi] : null;
    if (!b) return false;
    const i = st[1] * W + st[0];
    SP.spot(i);
    const g = dropGeo(b, i);
    const start = out.n;
    if (g.ug) {
      const off = g.fib ? FI.off : 0, k = g.fib ? K_FIUG : K_CUUG;
      out.ground(terrain, g.ax, g.az, g.px, g.pz, k, GROUND_LIFT);
      out.ground(terrain, g.px, g.pz, sx[i] - SP.ox[i] * off, sz[i] - SP.oz[i] * off, k, GROUND_LIFT + off * 0.1);
      if (!fwd) out.reverseFrom(start);
    } else dropWire(out, i, g, !fwd);
    // no drop is drawn for this building (rebuildDrops: not wired yet, or still a building site): hidden
    if (!(b.wired || b.fiber) || b.constructing) for (let k = start; k < out.n; k++) out.a[k * 4 + 3] = F_HID;
    return true;
  }
  function distPath(leg, out) {
    const pts = leg.pts, np = pts.length;
    if (np < 2) return false;
    const n = sim.nodeById ? sim.nodeById.get(leg.nodeId) : null;
    const fdh = !!(n && n.type === 'cab' && n.kind === 'fdh');
    const f = n ? (n.type === 'co' || n.type === 'hub' ? 2 : 1) : 1;
    const ncx = n ? n.x + f / 2 - 0.5 : NaN, ncy = n ? n.y + f / 2 - 0.5 : NaN;
    const isNc = (p) => p[0] === ncx && p[1] === ncy;
    // canonical order: service tile → node; a leg coming back from the node is built forward, then reversed
    const rev = isNc(pts[0]) && !isNc(pts[np - 1]);
    const start = out.n;
    // A dot is only shown on cable that is drawn, on the net that is drawn there: copper (G.dist) where
    // both tiles of a step carry it, else fiber (G.fdist; always fiber into an FDH). A piece of the leg
    // with no drawn cable is crossed hidden (F_HID, as in the freeway conduit): a step between tiles that
    // are not neighbours (the sim's [service tile, access tile] fallback when no street path exists) or
    // that share no cable, a point off the street grid, and a lead that is not drawn.
    const D = sim.state.dist || EMPTY_OBJ, F = sim.state.fdist || EMPTY_OBJ;
    const has = (net, t) => (net === CU ? D[t] : F[t]) !== undefined;
    const netAt = (t) => fdh || (D[t] === undefined && F[t] !== undefined) ? FI : CU;
    const netFor = (a, b) => !fdh && has(CU, a) && has(CU, b) ? CU : has(FI, a) && has(FI, b) ? FI : null;
    const adjacent = (a, b) => Math.abs((a % W) - (b % W)) <= 1 && Math.abs(((a / W) | 0) - ((b / W) | 0)) <= 1;
    // where net's cable is on tile t (pole top, or the trench), reached by a segment with flag `fl`
    const tilePt = (net, t, fl) => {
      if (net.air(t) && supportTile(t)) out.pt(sx[t], sy[t] + net.h, sz[t], fl ?? F_AIR);
      else { const x = sx[t] - SP.ox[t] * net.off, z = sz[t] - SP.oz[t] * net.off; out.pt(x, terrain.groundH(x, z) + GROUND_LIFT + net.off * 0.1, z, fl ?? F_UG); }
    };
    let prev = -1, prevAir = false, lastT = -1, net = CU;
    for (let q = 0; q < np; q++) {
      const p = pts[rev ? np - 1 - q : q];
      if (q === np - 1 && n && isNc(p) && prev >= 0) {
        const s0 = out.n;
        lead(out, prev, n, prevAir && supportTile(prev), net);
        // rebuildCable draws a copper lead into COs and copper cabinets, a fiber lead into COs, hubs, FDH and FTTN
        const drawn = has(net, lastT) && (net === CU ? n.type === 'co' || (n.type === 'cab' && n.kind !== 'fdh')
          : n.type === 'hub' || n.type === 'co' || (n.type === 'cab' && (n.kind === 'fdh' || n.kind === 'fttn')));
        if (!drawn) for (let k = s0; k < out.n; k++) out.a[k * 4 + 3] = F_HID;
        break;
      }
      const t = isTileXY(p) ? p[1] * W + p[0] : -1;
      if (t < 0 || !(SP.street(t) || cross[t])) {
        const x = p[0] + 0.5, z = p[1] + 0.5; // off the street grid: nothing is drawn there
        out.pt(x, terrain.groundH(x, z) + GROUND_LIFT, z, F_HID);
        prev = -1; lastT = -1;
        continue;
      }
      SP.spot(t);
      if (prev < 0) {
        net = netAt(t);
        tilePt(net, t, lastT < 0 && q > 0 ? F_HID : undefined);
        prev = t; prevAir = net.air(t); lastT = t;
        continue;
      }
      if (t === lastT) continue;
      const en = adjacent(lastT, t) ? netFor(lastT, t) : null;
      if (!en) {
        // no drawn cable between the last tile and this one: hidden hop to this tile's cable
        net = netAt(t);
        tilePt(net, t, F_HID);
        prev = t; prevAir = net.air(t); lastT = t;
        continue;
      }
      if (en !== net) { net = en; tilePt(net, prev); prevAir = net.air(prev); } // onto the other cable on the same pole / in the same trench
      lastT = t;
      const a = net.air(t);
      if (prevAir && a) {
        if (!supportTile(t)) continue; // pass-through (an overpass without a pole): the span runs on
        aerialSpan(out, prev, t, net);
      } else ugEdge(out, prev, t, net, prevAir && supportTile(prev), a);
      prev = t; prevAir = a;
      if (out.full) break;
    }
    if (rev) out.reverseFrom(start);
    return out.n > start;
  }
  // flow leg → world points appended to `out` (a WirePath) in the leg's direction; false: not a plant leg
  function legPath(leg, out) {
    if (leg.kind === 'drop') return dropPath(leg, out);
    if (leg.kind === 'dist') return distPath(leg, out);
    return false;
  }

  // ---------- planned work ----------
  const ACT = [1.0, 0.55, 0.12], QUE = [0.95, 0.8, 0.5];
  // survey paint on the sidewalk along the planned route (one translucent mesh)
  const paintMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
  const paint = new THREE.Mesh(new THREE.BufferGeometry(), paintMat);
  paint.frustumCulled = false; paint.renderOrder = 4; paint.matrixAutoUpdate = false; paint.visible = false;
  group.add(paint);
  function rebuildPlans() {
    const G = sim.state, P = sim.power || new Uint8Array(N), D = G.dist || {};
    const wv = sim.workView ? sim.workView() : null;
    let nT = 0, nD = 0;
    if (wv) for (const pl of wv.plans) { nT += pl.tiles.length; nD += pl.drops.length; }
    stakeI.begin(nT); markI.begin(nD); planLines.begin(); // pre-size: Inst growth drops instance colours
    const rb = new Ribbon();
    const gp = (x, z) => [x, terrain.groundH(x, z) + 0.03, z];
    if (wv) {
      for (const pl of wv.plans) {
        const kind = pl.active ? K_PLAN : K_PLANQ, col = pl.active ? ACT : QUE;
        const codes = new Map();
        for (const t of pl.tiles) codes.set(t[1] * W + t[0], t[2]);
        const has = (j) => codes.has(j) || D[j] !== undefined;
        for (const [i, c] of codes) {
          SP.spot(i);
          const ug = isUgCode(c);
          // survey stake beside the pole spot (along the sidewalk)
          const ox = SP.ox[i], oz = SP.oz[i];
          const x = sx[i] - oz * 0.09 + ox * 0.01, z = sz[i] + ox * 0.09 + oz * 0.01;
          if (supportTile(i)) {
            const j0 = place(stakeI, x, terrain.groundH(x, z), z, Math.atan2(-oz, ox) + 0.6);
            stakeI.setColor(j0, col[0], col[1], col[2]);
          }
          SP.cableNb(i, has, nbA);
          for (let k = 0; k < nbA.length; k++) {
            const j = nbA[k];
            if (codes.has(j) && j < i) continue; // edge drawn from the other end
            if (fwyLane(i) || fwyLane(j)) continue; // not over the sunken freeway lanes
            SP.spot(j);
            const cj = codes.has(j) ? codes.get(j) : D[j];
            rb.strip([gp(sx[i], sz[i]), gp((sx[i] + sx[j]) / 2, (sz[i] + sz[j]) / 2), gp(sx[j], sz[j])], 0.09, col);
            if (ug || isUgCode(cj)) planLines.ground(terrain, sx[i], sz[i], sx[j], sz[j], kind, 0.05);
            else planLines.span(sx[i], sy[i] + COMM_H, sz[i], sx[j], sy[j] + COMM_H, sz[j], 0.03, 3, kind);
          }
        }
        for (const id of pl.drops) {
          const b = sim.bById ? sim.bById.get(id) : G.buildings.find(q => q.id === id);
          if (!b) continue;
          const f = b.foot || 1, top = heightOf('building', b);
          const j = place(markI, b.x + f / 2, top + 0.2, b.y + f / 2, 0, f > 1 ? 1.4 : 1);
          markI.setColor(j, col[0], col[1], col[2]);
          const i = svcTile(b);
          if (i < 0) continue;
          SP.spot(i);
          const base = terrain.tileBase(b.x, b.y, f);
          const bx = b.x + f / 2, bz = b.y + f / 2;
          const dl = Math.max(0.3, Math.hypot(sx[i] - bx, sz[i] - bz));
          const ex = bx + (sx[i] - bx) * 0.25 * f / dl, ez = bz + (sz[i] - bz) * 0.25 * f / dl;
          rb.strip([gp(sx[i], sz[i]), gp(ex, ez)], 0.05, col);
          const ug = P[i] === 2 || isUgCode(D[i] || codes.get(i) || 0) || G.rules.buildStyle === 'underground';
          if (ug) planLines.ground(terrain, sx[i], sz[i], ex, ez, kind, 0.05);
          else planLines.span(sx[i], sy[i] + COMM_H, sz[i], ex, base + 0.2, ez, 0.02, 3, kind);
        }
      }
    }
    stakeI.end(); markI.end(); planLines.end();
    paint.geometry.dispose(); paint.geometry = rb.geometry(); paint.visible = rb.size > 0;
  }

  // ---------- change tracking ----------
  // power: only when S.power really changed (monthly growth); cable: when the street-cable tile counts or
  // the nodes change; drops: on any building/plant change. Throttled to one rebuild per REBUILD_GAP.
  const last = { plant: -1, b: -1, n: -1, work: -1, cableSig: '', first: true };
  const dirty = { power: true, powerCheck: false, cable: true, cableCheck: false, drops: true, plans: true };
  let wait = 0;
  const timing = { power: 0, cable: 0, drops: 0, plans: 0, rebuilds: 0 }; // last rebuild cost per part (ms)
  function powerChanged() {
    const P = sim.power;
    if (!P || !powerCopy || P.length !== powerCopy.length) return P !== powerCopy;
    for (let i = 0; i < P.length; i++) if (P[i] !== powerCopy[i]) return true;
    return false;
  }
  function cableSig() {
    const G = sim.state;
    let a = 0, b = 0;
    for (const k in G.dist) a++;
    for (const k in G.fdist) b++;
    return a + ',' + b + ',' + G.nodes.length + ',' + last.n;
  }
  const PARTS = ['power', 'cable', 'drops', 'plans'];
  let curLayer = 'none';
  function sync(dt, layer) {
    const G = sim.state;
    if (!G) return;
    if (layer !== undefined && layer !== curLayer) setLayer(layer);
    const R = G._rev || {};
    if (R.network !== last.n) { last.n = R.network; dirty.cableCheck = dirty.drops = dirty.plans = true; }
    if (R.plant !== last.plant) { last.plant = R.plant; dirty.powerCheck = dirty.cableCheck = dirty.drops = dirty.plans = true; }
    if (R.buildings !== last.b) { last.b = R.buildings; dirty.powerCheck = dirty.drops = true; }
    if (R.work !== last.work) { last.work = R.work; dirty.plans = true; }
    wait -= dt;
    if (wait > 0 && !last.first) return;
    if (dirty.powerCheck) { dirty.powerCheck = false; if (powerChanged()) dirty.power = true; }
    if (dirty.cableCheck) { dirty.cableCheck = false; const s = cableSig(); if (s !== last.cableSig) { last.cableSig = s; dirty.cable = true; } }
    if (!(dirty.power || dirty.cable || dirty.drops || dirty.plans)) return;
    // one part per frame (spreads the cost; the first build does everything at once); the gap
    // starts once every part is clean, so a rev that changes every frame can't rebuild every frame
    const all = last.first;
    last.first = false;
    for (const part of PARTS) {
      if (!dirty[part]) continue;
      const t = performance.now();
      dirty[part] = false;
      if (part === 'power') { rebuildPower(); dirty.drops = dirty.cable = true; }
      else if (part === 'cable') { rebuildCable(); placeOwnPoles(); }
      else if (part === 'drops') { rebuildDrops(); placeOwnPoles(); }
      else rebuildPlans();
      timing[part] = performance.now() - t;
      if (!all) break;
    }
    if (!(dirty.power || dirty.cable || dirty.drops || dirty.plans)) wait = REBUILD_GAP;
    timing.rebuilds++;
  }

  function setLayer(layer) {
    curLayer = layer || 'none';
    const id = LAYER_ID[layer] ?? (layer && layer !== 'none' ? 4 : 0);
    lineMat.uniforms.uLayer.value = id;
    // the power company's plant recedes (grey, dim) when a layer is up; our poles take the copper tint
    const pDim = id === 0 ? 1 : 0.72;
    powerMat.color.setRGB(pDim, pDim, pDim);
    if (id === 1) commMat.color.setRGB(1.35, 0.85, 0.5); else commMat.color.setRGB(1, 1, 1);
  }
  function setShadows(on) { for (const i of shadowInst) i.setShadow(on); }
  function setNight(v) { lineMat.uniforms.uNight.value = v; }
  function dispose() {
    for (const i of allInst) i.dispose();
    powerLines.dispose(); commLines.dispose(); dropLines.dispose(); planLines.dispose();
    group.remove(paint); paint.geometry.dispose();
    for (const m of [powerMat, commMat, markMat, bobMat, paintMat, lineMat, planMat]) m.dispose();
  }
  return {
    sync, setLayer, setShadows, setNight, dispose, legPath,
    timing,
    get stats() { return { power: powerI.n + xfI.n, own: ownI.n, pads: padI.n, handholes: hhI.n, pedestals: pedCount, lines: (powerLines.n + commLines.n + dropLines.n + planLines.n) / 2, stakes: stakeI.n, markers: markI.n }; },
  };
}
