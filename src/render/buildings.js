// Buildings: one InstancedMesh per archetype (body) + one per archetype (windows, night glow).
import * as THREE from 'three';
import { BUILDING_KINDS } from '../config.js';
import { litMaterial, lin } from './materials.js';
import { ARCHETYPES, SFH_STYLE, TOWN_STYLE, APT_STYLE, STRIP_ACCENT, OFFICE_STYLE, TOWER_STYLE } from './models.js';

const ROT = [Math.PI, Math.PI / 2, 0, -Math.PI / 2];
const AK = Object.fromEntries(ARCHETYPES.map((a, i) => [a.key, i]));
const hash = (n) => { let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
const STRIP_WALL = [0xf1ead8, 0xe8dcc2, 0xf4f0e8, 0xdcd2bc];

export function createBuildings(sim, U, terrain, group) {
  const bodyMat = litMaterial(U, { parts: true });
  const winMat = litMaterial(U, { lit: true });
  const arch = ARCHETYPES.map((a) => {
    const m = a.make();
    const body = m.body.build();
    const win = m.win && m.win.count ? m.win.build() : null;
    return { key: a.key, body, win, bodyMesh: null, winMesh: null, cap: 0, n: 0, wall: null, roof: null, lit: null };
  });
  // per-building records (index aligned with order[])
  let order = [];                 // buildings in instance order
  let slotA = new Int16Array(0), slotI = new Int32Array(0);
  const heightById = new Map();
  let shadows = false;

  function ensure(a, need) {
    if (a.cap >= need && a.bodyMesh) return;
    const cap = Math.max(16, 1 << Math.ceil(Math.log2(need * 1.3 + 1)));
    if (a.bodyMesh) { group.remove(a.bodyMesh); a.bodyMesh.dispose(); }
    if (a.winMesh) { group.remove(a.winMesh); a.winMesh.dispose(); }
    a.wall = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    a.roof = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    a.body.setAttribute('aWall', a.wall); a.body.setAttribute('aRoof', a.roof);
    a.bodyMesh = new THREE.InstancedMesh(a.body, bodyMat, cap);
    a.bodyMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
    a.bodyMesh.frustumCulled = false;
    a.bodyMesh.castShadow = shadows; a.bodyMesh.receiveShadow = shadows;
    group.add(a.bodyMesh);
    if (a.win) {
      a.lit = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
      a.win.setAttribute('aLit', a.lit);
      a.winMesh = new THREE.InstancedMesh(a.win, winMat, cap);
      a.winMesh.instanceMatrix = a.bodyMesh.instanceMatrix; // share transforms
      a.winMesh.instanceColor = a.bodyMesh.instanceColor;
      a.winMesh.frustumCulled = false;
      group.add(a.winMesh);
    }
    a.cap = cap;
  }

  const m4 = new THREE.Matrix4(), s4 = new THREE.Matrix4();
  const tmpC = new THREE.Color();
  function setCol(attr, i, hex, jit = 1) {
    tmpC.setHex(hex);
    attr.array[i * 3] = tmpC.r * jit; attr.array[i * 3 + 1] = tmpC.g * jit; attr.array[i * 3 + 2] = tmpC.b * jit;
  }

  function pick(b) {
    const s = b.style | 0;
    if (b.constructing) {
      const f = b.foot || 1;
      const hk = BUILDING_KINDS[b.kind] ? BUILDING_KINDS[b.kind].height : 0.6;
      return { a: f === 1 ? AK.scaf1 : AK.scaf2, wall: 0xffffff, roof: 0xffffff, sy: f === 1 ? hk / 0.55 : Math.min(3.2, hk / 1.1), h: hk };
    }
    switch (b.kind) {
      case 'sfh': { const st = SFH_STYLE[s & 7]; return { a: AK['sfh' + st[2]], wall: st[0], roof: st[1], sy: 1, h: 0.5 }; }
      case 'rural': return { a: AK.rural, wall: SFH_STYLE[s & 7][0], roof: SFH_STYLE[(s + 3) & 7][1], sy: 1, h: 0.4 };
      case 'townhome': { const st = TOWN_STYLE[s & 3]; return { a: AK['town' + (s >> 2 & 1)], wall: st[0], roof: st[1], sy: 1, h: 0.75 }; }
      case 'apartment': { const st = APT_STYLE[(s >> 1) & 3]; return { a: AK['apt' + (s & 1)], wall: st[0], roof: st[1], sy: 1, h: 1.0 }; }
      case 'strip': return { a: AK['strip' + (s & 1)], wall: STRIP_WALL[(s >> 1) & 3], roof: STRIP_ACCENT[s & 7], sy: 1, h: 0.4 };
      case 'office': { const st = OFFICE_STYLE[(s >> 1) & 3]; const sy = (3 + (s % 4)) / 4; return { a: AK['off' + (s & 1)], wall: st[0], roof: st[1], sy, h: 1.7 * sy }; }
      case 'tower': { const st = TOWER_STYLE[(s >> 1) & 3]; const sy = 0.85 + (s % 4) * 0.08; return { a: AK['tow' + (s & 1)], wall: st[0], roof: st[1], sy, h: 5.6 * sy }; }
    }
    return { a: AK.sfh0, wall: 0xffffff, roof: 0x996655, sy: 1, h: 0.5 };
  }

  function rebuild() {
    const bs = sim.state.buildings;
    order = bs.slice();
    slotA = new Int16Array(order.length); slotI = new Int32Array(order.length);
    heightById.clear();
    const picks = new Array(order.length);
    const counts = new Int32Array(arch.length);
    for (let i = 0; i < order.length; i++) { const p = pick(order[i]); picks[i] = p; counts[p.a]++; }
    for (let k = 0; k < arch.length; k++) { ensure(arch[k], counts[k]); arch[k].n = 0; }
    for (let i = 0; i < order.length; i++) {
      const b = order[i], p = picks[i], a = arch[p.a];
      const j = a.n++;
      slotA[i] = p.a; slotI[i] = j;
      const f = b.foot || 1;
      const base = terrain.tileBase(b.x, b.y, f);
      const hr = hash(b.id || i);
      m4.makeRotationY(ROT[b.face & 3] + (b.kind === 'rural' ? (hr - 0.5) * 0.5 : 0));
      const sxz = b.constructing ? 1 : (f === 1 ? 0.94 + hr * 0.1 : 1);
      s4.makeScale(sxz, p.sy, sxz);
      m4.multiply(s4);
      m4.setPosition(b.x + f / 2, base, b.y + f / 2);
      a.bodyMesh.setMatrixAt(j, m4);
      const jit = 0.93 + hash((b.id || i) * 3 + 1) * 0.09;
      setCol(a.wall, j, p.wall, jit);
      setCol(a.roof, j, p.roof, 0.92 + hr * 0.12);
      heightById.set(b.id, base + p.h);
    }
    for (const a of arch) {
      a.bodyMesh.count = a.n; a.bodyMesh.visible = a.n > 0;
      a.bodyMesh.instanceMatrix.needsUpdate = true; a.wall.needsUpdate = true; a.roof.needsUpdate = true;
      a.bodyMesh.instanceColor.needsUpdate = true;
      if (a.winMesh) { a.winMesh.count = a.n; a.winMesh.visible = a.n > 0; }
    }
  }

  // Layer colours: white in normal mode (pure vertex colours), layer colour or grey otherwise
  function updateLayer(layer) {
    const on = layer !== 'none';
    for (let i = 0; i < order.length; i++) {
      const a = arch[slotA[i]], j = slotI[i], arr = a.bodyMesh.instanceColor.array;
      let r = 1, g = 1, bl = 1;
      if (on) {
        const c = sim.layerColor(layer, order[i]);
        if (c !== null && c !== undefined) { tmpC.setHex(c); r = tmpC.r * 1.45; g = tmpC.g * 1.45; bl = tmpC.b * 1.45; }
      }
      arr[j * 3] = r; arr[j * 3 + 1] = g; arr[j * 3 + 2] = bl;
    }
    for (const a of arch) if (a.bodyMesh) a.bodyMesh.instanceColor.needsUpdate = true;
  }

  // Window glow: fraction of windows lit; 0 for power outages
  function updateLit() {
    const G = sim.state, y = G.time.year;
    const outs = G.powerOut.filter(p => p.until > y);
    for (let i = 0; i < order.length; i++) {
      const b = order[i], a = arch[slotA[i]];
      if (!a.lit) continue;
      let v;
      if (b.constructing) v = 0;
      else if (b.out && /ower/.test(b.out)) v = 0;
      else {
        let po = false;
        for (const p of outs) if (b.x >= p.x0 && b.x <= p.x1 && b.y >= p.y0 && b.y <= p.y1) { po = true; break; }
        if (po) v = 0;
        else {
          const h = hash((b.id || i) * 7 + 5);
          v = b.kind === 'office' || b.kind === 'tower' ? 0.25 + h * 0.4 : b.kind === 'strip' ? 0.9 : 0.35 + h * 0.55;
        }
      }
      a.lit.array[slotI[i]] = v;
    }
    for (const a of arch) if (a.lit) a.lit.needsUpdate = true;
  }

  function setShadows(on) {
    shadows = on;
    for (const a of arch) if (a.bodyMesh) { a.bodyMesh.castShadow = on; a.bodyMesh.receiveShadow = on; }
  }

  function dispose() {
    for (const a of arch) {
      if (a.bodyMesh) { group.remove(a.bodyMesh); a.bodyMesh.dispose(); }
      if (a.winMesh) { group.remove(a.winMesh); a.winMesh.dispose(); }
      a.body.dispose(); if (a.win) a.win.dispose();
    }
    bodyMat.dispose(); winMat.dispose();
  }

  return { rebuild, updateLayer, updateLit, setShadows, dispose, heightOf: (id) => heightById.get(id), get order() { return order; }, drawables: () => arch.length };
}

export { lin };
