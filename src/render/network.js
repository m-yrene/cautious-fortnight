// Network rendering: COs, hub, cabinets, cell towers, poles, wires, layer ribbons, serving rects.
import * as THREE from 'three';
import { WIRELESS, PALETTE, ROAD, TERRAIN, LINK_TIER_ORDER } from '../config.js';
import { poleSpot, powerAt, isCrossing } from '../sim/plant.js';
import { WirePath, F_HID, isFlag } from './wirepath.js';
import { litMaterial, srgb } from './materials.js';
import { Inst } from './instpool.js';
import { coModel, hubModel, generatorModel, cabinetModel, cellTowerModel, poleModel } from './netmodels.js';
import { ARCHETYPES } from './models.js';
import { Ribbon } from './ribbon.js';

const ROT = [Math.PI, Math.PI / 2, 0, -Math.PI / 2];
const CAB_KINDS = ['sai', 'dlc', 'fttn', 'fdh'];
const GEN_IDX = Object.fromEntries(WIRELESS.gens.map((g, i) => [g[1], i]));

const LINK_VS = `
attribute vec3 aCol;
attribute vec3 aInfo;
varying vec3 vC;
varying vec3 vI;
void main() { vC = aCol; vI = aInfo; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const LINK_FS = `
uniform float uTime;
uniform float uAlpha;
uniform float uNight;
varying vec3 vC;
varying vec3 vI;
void main() {
  float a = uAlpha;
  vec3 c = vC;
  if (vI.y > 0.5 && vI.y < 1.5) { if (fract(vI.z * 2.0) > 0.6) discard; a *= 0.8; }
  else if (vI.y > 1.5) { if (fract(vI.z * 2.5 - uTime * 0.6) > 0.5) discard; a *= 0.6; }
  if (vI.x > 0.5) { float p = 0.5 + 0.5 * sin(uTime * 7.0); c = mix(c, vec3(1.0, 0.12, 0.08), 0.35 + 0.65 * p); a = max(a, 0.9); }
  c *= 1.0 - uNight * 0.35 * (1.0 - step(0.5, vI.x));
  gl_FragColor = vec4(c, a);
}`;
export function linkMaterial(U, alpha = 1, depthTest = true) {
  return new THREE.ShaderMaterial({
    vertexShader: LINK_VS, fragmentShader: LINK_FS,
    uniforms: { uTime: U.uTime, uAlpha: { value: alpha }, uNight: { value: 0 } },
    transparent: true, depthWrite: false, depthTest, side: THREE.DoubleSide,
  });
}
// Trunk/feeder/backhaul wires: segments widened in screen space (a few pixels, by tier), so they read
// thicker than the 1-px street cable and drops at every zoom. One draw call.
const WIDE_VS = `
attribute vec3 aCol;
attribute vec3 aInfo;
attribute vec3 aOther;
attribute vec2 aSW;   // x: side (-1/+1, sign flipped on the far end), y: width in device px
uniform vec2 uRes;
varying vec3 vC;
varying vec3 vI;
void main() {
  vC = aCol; vI = aInfo;
  vec4 a = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vec4 b = projectionMatrix * modelViewMatrix * vec4(aOther, 1.0);
  vec2 sa = a.xy / a.w * uRes * 0.5, sb = b.xy / b.w * uRes * 0.5;
  vec2 d = sb - sa;
  float l = length(d);
  d = l > 1e-4 ? d / l : vec2(1.0, 0.0);
  vec2 n = vec2(-d.y, d.x) * aSW.x * aSW.y * 0.5;
  a.xy += n / (uRes * 0.5) * a.w;
  gl_Position = a;
}`;
export function wideLinkMaterial(U, alpha = 1) {
  const m = new THREE.ShaderMaterial({
    vertexShader: WIDE_VS, fragmentShader: LINK_FS,
    uniforms: { uTime: U.uTime, uAlpha: { value: alpha }, uNight: { value: 0 }, uRes: { value: new THREE.Vector2(1280, 800) } },
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  return m;
}

// growable line/triangle buffers
class Buf {
  constructor() { this.p = []; this.c = []; this.i = []; }
  v(x, y, z, c, dmg, mode, dist) { this.p.push(x, y, z); this.c.push(c[0], c[1], c[2]); this.i.push(dmg, mode, dist); }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.i, 3));
    return g;
  }
}
// screen-widened segments: each seg() is a quad (two triangles) of `w` device px
class WideBuf {
  constructor() { this.p = []; this.o = []; this.s = []; this.c = []; this.i = []; }
  seg(ax, ay, az, bx, by, bz, c, dmg, mode, d0, d1, w) {
    const A = [ax, ay, az], B = [bx, by, bz];
    // corners: A-, A+, B+, B-  (on B the side sign flips because its "other" end points back to A)
    const vs = [[A, B, -1, d0], [A, B, 1, d0], [B, A, -1, d1], [A, B, -1, d0], [B, A, -1, d1], [B, A, 1, d1]];
    for (const [P, O, sd, d] of vs) {
      this.p.push(P[0], P[1], P[2]); this.o.push(O[0], O[1], O[2]); this.s.push(sd, w);
      this.c.push(c[0], c[1], c[2]); this.i.push(dmg, mode, d);
    }
  }
  get size() { return this.p.length / 3; }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('aOther', new THREE.Float32BufferAttribute(this.o, 3));
    g.setAttribute('aSW', new THREE.Float32BufferAttribute(this.s, 2));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.i, 3));
    return g;
  }
}
const TIER_RANK = Object.fromEntries(LINK_TIER_ORDER.map((k, i) => [k, i]));
// device-pixel width of a link wire: ~2× the 1-px street cable for copper pairs, up to ~3× for big fiber
export function linkWidthPx(l) {
  const r = TIER_RANK[l.tier] ?? 0;
  return 2.0 + r * 0.1 + Math.min(0.3, Math.log2(1 + (l.units || 1)) * 0.08);
}

export function createNetwork(sim, U, terrain, group) {
  const bodyMat = litMaterial(U);
  const winMat = litMaterial(U, { lit: true });
  const co = coModel(), hub = hubModel();
  const coI = new Inst(group, co.body.build(), bodyMat, { winGeo: co.win.build(), winMat, cap: 16 });
  const hubI = new Inst(group, hub.body.build(), bodyMat, { winGeo: hub.win.build(), winMat, cap: 4 });
  const genI = new Inst(group, generatorModel().build(), bodyMat, { cap: 16 });
  const scafI = new Inst(group, ARCHETYPES.find(a => a.key === 'scaf2').make().body.build(), bodyMat, { cap: 8 });
  const cabI = Object.fromEntries(CAB_KINDS.map(k => [k, new Inst(group, cabinetModel(k).build(), bodyMat, { cap: 64 })]));
  const cellI = [new Inst(group, cellTowerModel(false).build(), bodyMat, { cap: 16 }), new Inst(group, cellTowerModel(true).build(), bodyMat, { cap: 16 })];
  const poleI = new Inst(group, poleModel().build(), bodyMat, { cap: 512 });
  const allInst = [coI, hubI, genI, scafI, ...Object.values(cabI), ...cellI, poleI];

  const wireMat = wideLinkMaterial(U, 0.92);
  const wires = new THREE.Mesh(new THREE.BufferGeometry(), wireMat);
  wires.frustumCulled = false; wires.renderOrder = 3;
  const _res = new THREE.Vector2();
  wires.onBeforeRender = (r) => { r.getDrawingBufferSize(_res); wireMat.uniforms.uRes.value.copy(_res); };
  group.add(wires);
  const ribbonMat = linkMaterial(U, 0.95, false);
  const ribbons = new THREE.Mesh(new THREE.BufferGeometry(), ribbonMat);
  ribbons.frustumCulled = false; ribbons.renderOrder = 4; ribbons.visible = false;
  group.add(ribbons);
  const rectMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
  const rects = new THREE.Mesh(new THREE.BufferGeometry(), rectMat);
  rects.frustumCulled = false; rects.renderOrder = 3; rects.visible = false;
  group.add(rects);

  const m4 = new THREE.Matrix4(), s4 = new THREE.Matrix4();
  const M = sim.map;
  const roadAt = (x, y) => M.inb(x, y) ? M.road[M.idx(x, y)] : 0;
  function faceFor(x, y, f) {
    // direction of the first adjacent road (N,E,S,W) around a f×f footprint
    const sides = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    for (const d of [2, 1, 3, 0]) {
      for (let k = 0; k < f; k++) {
        const tx = d === 1 ? x + f : d === 3 ? x - 1 : x + k, ty = d === 0 ? y - 1 : d === 2 ? y + f : y + k;
        void sides;
        if (roadAt(tx, ty)) return d;
      }
    }
    return 2;
  }

  // node records for layer colouring: [inst, index, node]
  let nodeSlots = [];
  let linkSegs = new Float32Array(0), linkSegIds = [];
  let coCenters = [];
  const nodeHeight = new Map();
  let lastLayer = 'none';

  function place(inst, x, z, y, rot, sx, sy, sz, lit = 0) {
    m4.makeRotationY(rot); s4.makeScale(sx, sy, sz); m4.multiply(s4); m4.setPosition(x, y, z);
    return inst.add(m4, lit);
  }

  function rebuildNodes() {
    const G = sim.state;
    for (const i of allInst) if (i !== poleI) i.begin();
    nodeSlots = [];
    coCenters = [];
    nodeHeight.clear();
    for (const n of G.nodes) {
      if (n.type === 'co' || n.type === 'hub') {
        const base = terrain.tileBase(n.x, n.y, 2);
        const face = faceFor(n.x, n.y, 2);
        const inst = n.type === 'co' ? coI : hubI;
        const prog = n.constructing ? Math.max(0.06, n.progress || 0) : 1;
        const lit = n.constructing ? 0 : (n.out && /ower/.test(n.out) && !n.generator) ? 0 : 0.85;
        const j = place(inst, n.x + 1, n.y + 1, base, ROT[face], 1, prog, 1, lit);
        nodeSlots.push([inst, j, n]);
        if (n.constructing) place(scafI, n.x + 1, n.y + 1, base, ROT[face], 1.02, 1.25, 1.02);
        if (n.type === 'co') {
          coCenters.push(n.x + 0.5, n.y + 0.5);
          if (n.generator && !n.constructing) {
            const r = ROT[face], lx = 0.8, lz = -0.25;
            const gx = n.x + 1 + Math.cos(r) * lx + Math.sin(r) * lz, gz = n.y + 1 - Math.sin(r) * lx + Math.cos(r) * lz;
            const gj = place(genI, gx, gz, base, r + Math.PI / 2, 1.2, 1.2, 1.2);
            nodeSlots.push([genI, gj, n]);
          }
        }
        nodeHeight.set(n.id, base + (n.type === 'hub' ? 4.4 : 1.3) * prog);
      } else if (n.type === 'cab') {
        const inst = cabI[n.kind] || cabI.sai;
        let x = n.x + 0.5, z = n.y + 0.5, face = faceFor(n.x, n.y, 1);
        if (roadAt(n.x, n.y)) {
          // sits at the curb: push toward a non-road neighbour
          const opts = [[0, -1, 2], [1, 0, 3], [0, 1, 0], [-1, 0, 1]];
          for (const [dx, dy, f] of opts) if (!roadAt(n.x + dx, n.y + dy)) { x += dx * 0.36; z += dy * 0.36; face = f; break; }
        }
        const prog = n.constructing ? 0.25 + 0.75 * (n.progress || 0) : 1;
        const j = place(inst, x, z, terrain.groundH(x, z), ROT[face], 1.45, 1.45 * prog, 1.45);
        nodeSlots.push([inst, j, n]);
        nodeHeight.set(n.id, terrain.groundH(x, z) + 0.45);
      } else if (n.type === 'tower') {
        const gi = GEN_IDX[n.gen] ?? 0;
        const inst = cellI[gi >= 2 ? 1 : 0];
        const x = n.x + 0.5, z = n.y + 0.5;
        const j = place(inst, x, z, terrain.groundH(x, z), (n.id % 4) * 0.4, 1, 0.8 + gi * 0.12, 1);
        nodeSlots.push([inst, j, n]);
        nodeHeight.set(n.id, terrain.groundH(x, z) + 2.8 * (0.8 + gi * 0.12));
      }
    }
    for (const i of allInst) if (i !== poleI) i.end();
  }

  // ----- links: poles, wires, pick segments -----
  // Aerial feeders/trunks share the street pole line: on a street tile they hang at that tile's poleSpot
  // (on the power company's pole if there is one, else on our own pole); off-street they get our own
  // poles at tile centres (never on a freeway). A few cm between cables on the same poles.
  const WIRE = srgb(0x2a2724), UGC = srgb(0x9a6a3a), UGF = srgb(0x33b8d6);
  let poleKeys = new Map();
  // link id → the drawn wire as a world polyline {a: Float32Array (x, y, z, flag)*, n, start: path[0]}
  let polys = new Map();
  const wp = new WirePath(1024, 1 << 20);
  const isStreet = (x, y) => { const r = roadAt(x, y); return r === ROAD.LOCAL || r === ROAD.ARTERIAL; };
  // waypoint path (0/45/90 segments) → every tile it crosses
  function expandPath(path) {
    const out = [[path[0][0], path[0][1]]];
    for (let i = 1; i < path.length; i++) {
      let [x, y] = path[i - 1];
      const [bx, by] = path[i];
      for (let g = 0; (x !== bx || y !== by) && g < 600; g++) {
        const dx = Math.sign(bx - x), dy = Math.sign(by - y);
        // a diagonal corner cut between two streets follows the pole line round the corner instead
        if (dx && dy && isStreet(x, y) && isStreet(x + dx, y + dy)) {
          if (isStreet(x + dx, y)) out.push([x + dx, y]); else if (isStreet(x, y + dy)) out.push([x, y + dy]);
        }
        x += dx; y += dy; out.push([x, y]);
      }
    }
    return out;
  }
  // support points along a link: [x, z, groundY, poleKind (0 none/end, 1 own pole, 2 power pole)]
  function supports(tiles, ug) {
    const T = tiles.length, out = [];
    for (let k = 0; k < T; k++) {
      const [tx, ty] = tiles[k];
      const end = k === 0 || k === T - 1;
      if (end) { const x = tx + 0.5, z = ty + 0.5; out.push([x, z, terrain.groundH(x, z), 0]); continue; }
      // street tiles, and overpass crossings with a power pole on the deck: on the pole line
      if (isStreet(tx, ty) || (!ug && powerAt(sim, tx, ty) === 1 && isCrossing(M, tx, ty))) {
        const s = poleSpot(M, tx, ty);
        out.push([s[0], s[1], terrain.groundH(s[0], s[1]), powerAt(sim, tx, ty) === 1 ? 2 : 1]);
        continue;
      }
      if ((roadAt(tx, ty) || M.terrain[M.idx(tx, ty)] === TERRAIN.WASH) && !ug) continue; // freeway / channel: span over it
      if (!ug) {
        const pn = tiles[k - 1], nn = tiles[k + 1];
        const nearStreet = isStreet(pn[0], pn[1]) || isStreet(nn[0], nn[1]) || k === 1 || k === T - 2;
        if (!nearStreet && k % 2) continue; // own poles every other tile cross-country
      }
      const x = tx + 0.5, z = ty + 0.5;
      out.push([x, z, terrain.groundH(x, z), 1]);
    }
    return out;
  }
  function rebuildLinks(layer) {
    const G = sim.state;
    poleI.begin(G.links.length * 8);
    poleKeys = new Map();
    polys = new Map();
    const wb = new WideBuf();
    const segs = [];   // pick segments (3D, where the wire is drawn): ax, ay, az, bx, by, bz
    linkSegIds = [];
    const ownPole = (x, y, z) => {
      const k = Math.round(x * 50) * 65536 + Math.round(z * 50);
      if (poleKeys.has(k)) return;
      poleKeys.set(k, 1);
      place(poleI, x, z, y, 0, 1, 1, 1);
    };
    G.links.forEach((l, li) => {
      const path = l.path;
      if (!path || path.length < 2) return;
      // pick segments along the path centre at street level (where the layer ribbons are drawn)
      for (let i = 1; i < path.length; i++) {
        const ax = path[i - 1][0] + 0.5, az = path[i - 1][1] + 0.5, bx = path[i][0] + 0.5, bz = path[i][1] + 0.5;
        segs.push(ax, terrain.groundH(ax, az) + 0.09, az, bx, terrain.groundH(bx, bz) + 0.09, bz); linkSegIds.push(l);
      }
      const w = linkWidthPx(l);
      let col;
      if (layer !== 'none') {
        const c = sim.layerColor(layer, l);
        col = c === null || c === undefined ? srgb(0x9a9a9a) : srgb(c);
      } else col = l.ug ? (l.medium === 'fiber' ? UGF : UGC) : l.medium === 'fiber' ? srgb(0x1d3b44) : WIRE;
      const dmg = l.dmg > 0 ? 1 : 0;
      const prog = l.constructing ? Math.max(0, Math.min(1, l.progress || 0)) : 1;
      const mode = l.constructing ? 2 : l.ug ? 1 : 0;
      const sp = supports(expandPath(path), !!l.ug);
      if (sp.length < 2) return;
      // the wire as one polyline (shared with the traffic particles riding it: linkPoly)
      wp.begin();
      if (l.ug) {
        // on the ground along the sidewalk (dashed; hidden in conduit under the sunken freeway)
        for (let i = 1; i < sp.length; i++) {
          const ax = sp[i - 1][0], az = sp[i - 1][1], bx = sp[i][0], bz = sp[i][1];
          wp.ground(terrain, ax, az, bx, bz, 5 /* dashed underground kind */, 0.04);
          segs.push(ax, terrain.groundH(ax, az) + 0.04, az, bx, terrain.groundH(bx, bz) + 0.04, bz); linkSegIds.push(l);
        }
      } else {
        // aerial: below our street cable, a few cm apart per link
        const lift = 0.415 - (li % 3) * 0.022, endLift = 0.3;
        for (let i = 1; i < sp.length; i++) {
          const q = sp[i - 1], p = sp[i];
          const sl = Math.hypot(p[0] - q[0], p[1] - q[1]);
          const ay = q[2] + (i - 1 === 0 ? endLift : lift), by = p[2] + (i === sp.length - 1 ? endLift : lift);
          const sag = Math.min(0.12, 0.012 + sl * 0.03);
          wp.span(q[0], ay, q[1], p[0], by, p[1], sag, Math.max(3, Math.ceil(sl * 3)), 1 /* aerial kind */);
          segs.push(q[0], (ay + by) / 2 - sag, q[1], p[0], (ay + by) / 2 - sag, p[1]); linkSegIds.push(l);
        }
        // our own poles, as far as the line is built
        let ds = 0, Ls = 0;
        for (let i = 1; i < sp.length; i++) Ls += Math.hypot(sp[i][0] - sp[i - 1][0], sp[i][1] - sp[i - 1][1]);
        for (let i = 0; i < sp.length; i++) {
          if (i) ds += Math.hypot(sp[i][0] - sp[i - 1][0], sp[i][1] - sp[i - 1][1]);
          if (sp[i][3] === 1 && ds <= Ls * prog + 1e-3) ownPole(sp[i][0], sp[i][2], sp[i][1]);
        }
      }
      const A = wp.a, n = wp.n;
      polys.set(l.id, { a: A.slice(0, n * 4), n, start: path[0] });
      // draw it (constructing links: up to their progress along the ground distance)
      let L = 0;
      for (let i = 1; i < n; i++) L += Math.hypot(A[i * 4] - A[i * 4 - 4], A[i * 4 + 2] - A[i * 4 - 2]);
      const limit = L * prog + 1e-3, mode2 = mode === 2 ? 2 : l.ug ? 1 : mode;
      let d = 0;
      for (let i = 1; i < n && d < limit; i++) {
        const o = i * 4, ax = A[o - 4], ay = A[o - 3], az = A[o - 2];
        let bx = A[o], by = A[o + 1], bz = A[o + 2];
        const sl = Math.hypot(bx - ax, bz - az);
        let d1 = d + sl;
        if (d1 > limit) { const u = (limit - d) / (sl || 1); bx = ax + (bx - ax) * u; by = ay + (by - ay) * u; bz = az + (bz - az) * u; d1 = limit; }
        if (!isFlag(A[o + 3], F_HID)) wb.seg(ax, ay, az, bx, by, bz, col, dmg, mode2, d, d1, w);
        d += sl;
      }
    });
    poleI.end();
    wires.geometry.dispose();
    wires.geometry = wb.geo();
    wires.visible = wb.size > 0;
    linkSegs = new Float32Array(segs);
  }

  // ----- layer ribbons (fat, readable link lines) -----
  function rebuildRibbons(layer) {
    const G = sim.state;
    if (layer === 'none') { ribbons.visible = false; return; }
    const b = new Buf();
    for (const l of G.links) {
      const path = l.path;
      if (!path || path.length < 2) continue;
      const c = sim.layerColor(layer, l);
      const col = c === null || c === undefined ? srgb(0x8c8c8c) : srgb(c);
      const w = (c === null || c === undefined ? 0.1 : 0.2 + Math.min(0.2, Math.log2(1 + (l.units || 1)) * 0.04)) / 2;
      const dmg = l.dmg > 0 ? 1 : 0, mode = l.constructing ? 2 : l.ug ? 1 : 0;
      let d = 0;
      for (let i = 1; i < path.length; i++) {
        const ax = path[i - 1][0] + 0.5, az = path[i - 1][1] + 0.5, bx = path[i][0] + 0.5, bz = path[i][1] + 0.5;
        const sl = Math.hypot(bx - ax, bz - az);
        if (sl < 1e-6) continue;
        const px = -(bz - az) / sl * w, pz = (bx - ax) / sl * w, ex = (bx - ax) / sl * w, ez = (bz - az) / sl * w;
        const steps = Math.max(1, Math.ceil(sl / 2));
        for (let s = 0; s < steps; s++) {
          const t0 = s / steps, t1 = (s + 1) / steps;
          const x0 = ax + (bx - ax) * t0 - (s === 0 ? ex : 0), z0 = az + (bz - az) * t0 - (s === 0 ? ez : 0);
          const x1 = ax + (bx - ax) * t1 + (s === steps - 1 ? ex : 0), z1 = az + (bz - az) * t1 + (s === steps - 1 ? ez : 0);
          const y0 = terrain.groundH(x0, z0) + 0.09, y1 = terrain.groundH(x1, z1) + 0.09;
          const d0 = d + sl * t0, d1 = d + sl * t1;
          b.v(x0 + px, y0, z0 + pz, col, dmg, mode, d0); b.v(x1 + px, y1, z1 + pz, col, dmg, mode, d1); b.v(x1 - px, y1, z1 - pz, col, dmg, mode, d1);
          b.v(x0 + px, y0, z0 + pz, col, dmg, mode, d0); b.v(x1 - px, y1, z1 - pz, col, dmg, mode, d1); b.v(x0 - px, y0, z0 - pz, col, dmg, mode, d0);
        }
        d += sl;
      }
    }
    ribbons.geometry.dispose();
    ribbons.geometry = b.geo();
    ribbons.visible = b.p.length > 0;
  }

  // ----- serving rectangles (copper/fiber layers) -----
  function rebuildRects(layer) {
    const G = sim.state;
    if (layer !== 'copper' && layer !== 'fiber') { rects.visible = false; return; }
    const rb = new Ribbon();
    for (const n of G.nodes) {
      if (n.type !== 'co' && n.type !== 'cab') continue;
      if (!n.rect && !(n.tracts && n.tracts.length)) continue;
      if (layer === 'copper' && n.type === 'cab' && n.kind === 'fdh') continue;
      if (layer === 'fiber' && n.type === 'cab' && n.kind !== 'fdh' && n.kind !== 'fttn') continue;
      const c = sim.layerColor(layer, n);
      const col = srgbLin(c === null || c === undefined ? 0xffffff : c);
      areaOutline(rb, terrain, M, n, n.type === 'co' ? 0.14 : 0.08, col);
    }
    rects.geometry.dispose();
    rects.geometry = rb.geometry();
    rects.visible = rb.size > 0;
  }

  function updateLayerColors(layer) {
    const on = layer !== 'none';
    const tc = new THREE.Color();
    for (const [inst, j, n] of nodeSlots) {
      let r = 1, g = 1, b = 1;
      if (on) { const c = sim.layerColor(layer, n); if (c !== null && c !== undefined) { tc.setHex(c); r = tc.r * 1.45; g = tc.g * 1.45; b = tc.b * 1.45; } }
      inst.setColor(j, r, g, b);
    }
    for (const i of allInst) i.colorsDirty();
  }

  function rebuild(layer) {
    lastLayer = layer;
    rebuildNodes();
    rebuildLinks(layer);
    rebuildRibbons(layer);
    rebuildRects(layer);
    updateLayerColors(layer);
  }
  function setLayer(layer) {
    lastLayer = layer;
    rebuildLinks(layer);
    rebuildRibbons(layer);
    rebuildRects(layer);
    updateLayerColors(layer);
  }

  // nearest link wire to a pick ray (origin o, direction d): each segment is measured where the ray
  // crosses that segment's height, so aerial wires are picked where they are drawn, not at the ground
  function nearestLink(o, d, maxD = 0.6) {
    let best = null, bd = maxD * maxD;
    if (!(d.y < -1e-4)) return null;
    for (let i = 0, k = 0; i < linkSegs.length; i += 6, k++) {
      const ax = linkSegs[i], ay = linkSegs[i + 1], az = linkSegs[i + 2], bx = linkSegs[i + 3], by = linkSegs[i + 4], bz = linkSegs[i + 5];
      const t = ((ay + by) / 2 - o.y) / d.y;
      if (t < 0) continue;
      const px = o.x + d.x * t, pz = o.z + d.z * t;
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
      let u = ((px - ax) * dx + (pz - az) * dz) / l2; u = u < 0 ? 0 : u > 1 ? 1 : u;
      const ex = ax + dx * u - px, ez = az + dz * u - pz, dd = ex * ex + ez * ez;
      if (dd < bd) { bd = dd; best = linkSegIds[k]; }
    }
    return best;
  }

  function setShadows(on) { for (const i of allInst) i.setShadow(on && i !== poleI); }
  function setNight(v) { wireMat.uniforms.uNight.value = v; }
  function dispose() {
    for (const i of allInst) i.dispose();
    for (const o of [wires, ribbons, rects]) { group.remove(o); o.geometry.dispose(); }
    for (const m of [bodyMat, winMat, wireMat, ribbonMat, rectMat]) m.dispose();
  }

  const linkPoly = (id) => polys.get(id) || null;
  return { rebuild, setLayer, nearestLink, setShadows, setNight, dispose, nodeHeight, linkPoly, get coCenters() { return coCenters; }, get layer() { return lastLayer; } };
}

const _tc = new THREE.Color();
function srgbLin(hex) { _tc.setHex(hex); return [_tc.r, _tc.g, _tc.b]; }

// Outline of an inclusive tile rect, following the ground
export function rectOutline(rb, terrain, r, w, col, lift = 0.1) {
  const x0 = r.x0, y0 = r.y0, x1 = r.x1 + 1, y1 = r.y1 + 1;
  const pts = [];
  const push = (x, z) => pts.push([x, terrain.groundH(x, z) + lift, z]);
  for (let x = x0; x < x1; x++) push(x, y0);
  for (let z = y0; z < y1; z++) push(x1, z);
  for (let x = x1; x > x0; x--) push(x, y1);
  for (let z = y1; z >= y0; z--) push(x0, z);
  rb.strip(pts, w, col);
}

// Outline of a node's whole service area: its rectangle ∪ the tracts it has taken in (sim/areas.js inArea;
// a tract is drawn as its superblock rectangle M.tracts[id], streets inside it included). Traces the
// boundary of the union: one strip per straight run of boundary edges, following the ground.
export function areaOutline(rb, terrain, M, n, w, col, lift = 0.1) {
  const rs = [];
  if (n.rect) rs.push(n.rect);
  if (n.tracts && M.tracts) for (const id of n.tracts) { const t = M.tracts[id]; if (t) rs.push(t); }
  if (!rs.length) return;
  if (rs.length === 1) { rectOutline(rb, terrain, rs[0], w, col, lift); return; }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rs) { x0 = Math.min(x0, r.x0); y0 = Math.min(y0, r.y0); x1 = Math.max(x1, r.x1); y1 = Math.max(y1, r.y1); }
  // mask with a one-tile empty border
  const mw = x1 - x0 + 3, mh = y1 - y0 + 3, m = new Uint8Array(mw * mh);
  for (const r of rs) for (let y = r.y0; y <= r.y1; y++) m.fill(1, (y - y0 + 1) * mw + (r.x0 - x0 + 1), (y - y0 + 1) * mw + (r.x1 - x0 + 2));
  const P = (x, z) => [x, terrain.groundH(x, z) + lift, z];
  // horizontal boundary edges (between rows), then vertical ones (between columns), merged into runs
  for (let j = 1; j < mh; j++) {
    let run = null;
    for (let i = 0; i <= mw; i++) {
      const e = i < mw && m[j * mw + i] !== m[(j - 1) * mw + i];
      if (e) { if (!run) run = [P(x0 - 1 + i, y0 - 1 + j)]; run.push(P(x0 + i, y0 - 1 + j)); }
      else if (run) { rb.strip(run, w, col); run = null; }
    }
  }
  for (let i = 1; i < mw; i++) {
    let run = null;
    for (let j = 0; j <= mh; j++) {
      const e = j < mh && m[j * mw + i] !== m[j * mw + i - 1];
      if (e) { if (!run) run = [P(x0 - 1 + i, y0 - 1 + j)]; run.push(P(x0 - 1 + i, y0 + j)); }
      else if (run) { rb.strip(run, w, col); run = null; }
    }
  }
}

export { PALETTE };
