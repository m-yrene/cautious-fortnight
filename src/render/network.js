// Network rendering: COs, hub, cabinets, cell towers, poles, wires, layer ribbons, serving rects.
import * as THREE from 'three';
import { WIRELESS, PALETTE } from '../config.js';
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

  const wireMat = linkMaterial(U, 0.9);
  const wires = new THREE.LineSegments(new THREE.BufferGeometry(), wireMat);
  wires.frustumCulled = false; wires.renderOrder = 3;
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
  const WIRE = srgb(0x2a2724), UGC = srgb(0x9a6a3a), UGF = srgb(0x33b8d6);
  let poleKeys = new Map();
  function rebuildLinks(layer) {
    const G = sim.state;
    poleI.begin(G.links.length * 8);
    poleKeys = new Map();
    const wb = new Buf();
    const segs = [];
    linkSegIds = [];
    const poleAt = (x, z) => {
      const k = Math.round(x * 2) * 4096 + Math.round(z * 2);
      let p = poleKeys.get(k);
      if (!p) {
        const y = terrain.groundH(x, z);
        p = [x, y, z];
        poleKeys.set(k, p);
        place(poleI, x, z, y, (Math.round(x) + Math.round(z)) % 2 ? 0 : Math.PI / 2, 1, 1, 1);
      }
      return p;
    };
    G.links.forEach((l, li) => {
      const path = l.path;
      if (!path || path.length < 2) return;
      // pick segments
      for (let i = 1; i < path.length; i++) { segs.push(path[i - 1][0] + 0.5, path[i - 1][1] + 0.5, path[i][0] + 0.5, path[i][1] + 0.5); linkSegIds.push(l); }
      let col;
      if (layer !== 'none') {
        const c = sim.layerColor(layer, l);
        col = c === null || c === undefined ? srgb(0x9a9a9a) : srgb(c);
      } else col = l.ug ? (l.medium === 'fiber' ? UGF : UGC) : l.medium === 'fiber' ? srgb(0x1d3b44) : WIRE;
      const dmg = l.dmg > 0 ? 1 : 0;
      // cumulative length
      let L = 0;
      for (let i = 1; i < path.length; i++) L += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
      const prog = l.constructing ? Math.max(0, Math.min(1, l.progress || 0)) : 1;
      const mode = l.constructing ? 2 : l.ug ? 1 : 0;
      if (l.ug) {
        // dashed line on the ground
        let d = 0;
        for (let i = 1; i < path.length; i++) {
          const ax = path[i - 1][0] + 0.5, az = path[i - 1][1] + 0.5, bx = path[i][0] + 0.5, bz = path[i][1] + 0.5;
          const sl = Math.hypot(bx - ax, bz - az), steps = Math.max(1, Math.ceil(sl));
          for (let s = 0; s < steps; s++) {
            const t0 = s / steps, t1 = (s + 1) / steps;
            const x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0, x1 = ax + (bx - ax) * t1, z1 = az + (bz - az) * t1;
            if ((d + sl * t1) > L * prog + 0.01) break;
            wb.v(x0, terrain.groundH(x0, z0) + 0.05, z0, col, dmg, mode === 2 ? 2 : 1, d + sl * t0);
            wb.v(x1, terrain.groundH(x1, z1) + 0.05, z1, col, dmg, mode === 2 ? 2 : 1, d + sl * t1);
          }
          d += sl;
        }
        return;
      }
      // aerial: poles at even spacing, offset to the side of the street
      const n = Math.max(1, Math.round(L / 1.7)), sp = L / n;
      const limit = L * prog + 1e-3;
      let seg = 1, segStart = 0;
      let prev = null;
      const lift = 0.555 + (li % 3) * 0.018;
      for (let k = 0; k <= n; k++) {
        const t = k * sp;
        if (t > limit) break;
        while (seg < path.length - 1) {
          const sl = Math.hypot(path[seg][0] - path[seg - 1][0], path[seg][1] - path[seg - 1][1]);
          if (segStart + sl >= t - 1e-6) break;
          segStart += sl; seg++;
        }
        const a = path[seg - 1], b = path[seg];
        const sl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const u = Math.min(1, Math.max(0, (t - segStart) / sl));
        let dx = (b[0] - a[0]) / sl, dz = (b[1] - a[1]) / sl;
        let px = -dz, pz = dx;
        if (px + pz < 0 || (px + pz === 0 && px < 0)) { px = -px; pz = -pz; }
        // endpoints at nodes: no offset
        const off = (k === 0 || k === n) ? 0.0 : 0.38;
        const x = a[0] + 0.5 + (b[0] - a[0]) * u + px * off, z = a[1] + 0.5 + (b[1] - a[1]) * u + pz * off;
        const p = (k === 0 || k === n) ? [x, terrain.groundH(x, z), z] : poleAt(x, z);
        if (prev) {
          // catenary between prev and p
          const ax = prev[0], ay = prev[1] + lift, az = prev[2], bx = p[0], by = p[1] + lift, bz = p[2];
          const span = Math.hypot(bx - ax, bz - az), sag = Math.min(0.12, span * 0.045);
          const S = 4;
          for (let s = 0; s < S; s++) {
            const t0 = s / S, t1 = (s + 1) / S;
            const y0 = ay + (by - ay) * t0 - sag * 4 * t0 * (1 - t0), y1 = ay + (by - ay) * t1 - sag * 4 * t1 * (1 - t1);
            wb.v(ax + (bx - ax) * t0, y0, az + (bz - az) * t0, col, dmg, mode, t - sp + sp * t0);
            wb.v(ax + (bx - ax) * t1, y1, az + (bz - az) * t1, col, dmg, mode, t - sp + sp * t1);
          }
        }
        prev = p;
      }
    });
    poleI.end();
    wires.geometry.dispose();
    wires.geometry = wb.geo();
    wires.visible = wb.p.length > 0;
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
      if (!n.rect || (n.type !== 'co' && n.type !== 'cab')) continue;
      if (layer === 'copper' && n.type === 'cab' && n.kind === 'fdh') continue;
      if (layer === 'fiber' && n.type === 'cab' && n.kind !== 'fdh' && n.kind !== 'fttn') continue;
      const c = sim.layerColor(layer, n);
      const col = srgbLin(c === null || c === undefined ? 0xffffff : c);
      rectOutline(rb, terrain, n.rect, n.type === 'co' ? 0.14 : 0.08, col);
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

  function nearestLink(px, pz, maxD = 0.6) {
    let best = null, bd = maxD * maxD;
    for (let i = 0, k = 0; i < linkSegs.length; i += 4, k++) {
      const ax = linkSegs[i], az = linkSegs[i + 1], bx = linkSegs[i + 2], bz = linkSegs[i + 3];
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
      let t = ((px - ax) * dx + (pz - az) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + dx * t - px, ez = az + dz * t - pz, d = ex * ex + ez * ez;
      if (d < bd) { bd = d; best = linkSegIds[k]; }
    }
    return best;
  }

  function setShadows(on) { for (const i of allInst) i.setShadow(on && i !== poleI); }
  function setNight(v) { wireMat.uniforms.uNight.value = v; }
  function dispose() {
    for (const i of allInst) i.dispose();
    for (const o of [wires, ribbons, rects]) { group.remove(o); o.geometry.dispose(); }
  }

  return { rebuild, setLayer, nearestLink, setShadows, setNight, dispose, nodeHeight, get coCenters() { return coCenters; }, get layer() { return lastLayer; } };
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

export { PALETTE };
