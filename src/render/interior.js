// Central Office interior: a small 3D cutaway diorama of one CO that evolves with its upgrades.
// openInterior(nodeId, containerEl, sim) → { close() }
// Reads the node live from sim.state every frame and rebuilds when relevant fields change.
// Never mutates game state.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SWITCHES, PON, POWER_TIERS, PALETTE } from '../config.js';

// ---------------------------------------------------------------- constants
const PON_COLORS = { bpon: 0xffa94d, gpon: 0x3ecf6a, xgs: 0x4fa3ff, ng2: 0xff5fd2 };
const COMP_COLORS = [0xd94141, 0x2f9e58, 0xe08a1e, 0x2b8fd6, 0xc9b02a, 0x1fa39a];
const SW_SHORT = { sxs: 'Step-by-Step switch', xbar: 'Crossbar switch', digital: 'Digital switch', soft: 'Softswitch / IMS' };
const COL = {
  frame: 0xb7bdc0, frameDark: 0x5a6067, panel: 0x9aa1a6, stepper: 0x4b4e53, brass: 0xb08a3e, wiper: 0xf3d26e,
  xbarPanel: 0x7b8c80, xbarBack: 0x1f2522, silver: 0xeef1f2, holdBar: 0x4d5550,
  cream: 0xdcd4c0, charcoal: 0x33363b, rack: 0x24272d, rackPost: 0x16181c,
  concrete: 0xa29e95, concreteDark: 0x7d7a73, soil: 0x70503a, soilDark: 0x5a3d2b, soilLight: 0x84604a, grass: 0x8ea452, grassDark: 0x6f8a3c,
  brace: 0xf0c419, ladder: 0x5d636b, cable: 0x8d8a80, cableDark: 0x2a2a2c,
  copper: PALETTE.copper, fiber: PALETTE.fiber, purple: 0x8a2be2,
};
// Building footprint (world units; 1 unit ≈ 5 ft). Ground floor y 0..3, basement y -2.6..-0.2.
const BX0 = -6, BX1 = 6, BZ0 = -4, BZ1 = 4.2, WALL_H = 3.0, BASE_Y = -2.6;

// ---------------------------------------------------------------- small utils
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const frac = (x) => x - Math.floor(x);
const hash01 = (n) => frac(Math.sin(n * 12.9898 + 78.233) * 43758.5453);
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function canvasTex(w, h, draw, repeat = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
// BoxGeometry whose UVs are in world units / tile (so one texture tiles evenly on any size).
function worldUVBox(sx, sy, sz, tile) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  const uv = g.attributes.uv;
  const dims = [[sz, sy], [sz, sy], [sx, sz], [sx, sz], [sx, sy], [sx, sy]]; // px nx py ny pz nz
  for (let f = 0; f < 6; f++) for (let v = 0; v < 4; v++) {
    const i = f * 4 + v;
    uv.setXY(i, uv.getX(i) * dims[f][0] / tile, uv.getY(i) * dims[f][1] / tile);
  }
  return g;
}

// ---------------------------------------------------------------- builder
// Collects instances into layers; everything repeated becomes one InstancedMesh per layer.
function makeBuilder(seed) {
  const b = { L: {}, xf: null, rng: mulberry32(seed), jumpers: [], cords: [], leds: [] };
  const lay = (k) => (b.L[k] || (b.L[k] = []));
  const eul = new THREE.Euler();
  b.box = (k, cx, cy, cz, sx, sy, sz, c, rx = 0, ry = 0, rz = 0, extra) => {
    const it = { p: new THREE.Vector3(cx, cy, cz), s: new THREE.Vector3(sx, sy, sz), q: null, c, xf: b.xf };
    if (rx || ry || rz) it.q = new THREE.Quaternion().setFromEuler(eul.set(rx, ry, rz));
    if (extra) Object.assign(it, extra);
    lay(k).push(it);
    return it;
  };
  b.mm = (k, x0, y0, z0, x1, y1, z1, c, extra) =>
    b.box(k, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0), c, 0, 0, 0, extra);
  // thin box from point a to point b (struts, pipes)
  const up = new THREE.Vector3(0, 1, 0);
  b.strut = (k, ax, ay, az, bx, by, bz, t, c) => {
    const d = new THREE.Vector3(bx - ax, by - ay, bz - az); const len = d.length();
    const it = b.box(k, (ax + bx) / 2, (ay + by) / 2, (az + bz) / 2, t, len, t, c);
    it.q = new THREE.Quaternion().setFromUnitVectors(up, d.normalize());
    return it;
  };
  // LED: mode 0 steady, 1 blink, 2 data flicker, 3 relay spark, 4 pulse, 5 alarm, 6 on-battery alarm, 7 screen
  b.led = (cx, cy, cz, sx, sy, sz, c, mode = 0, rate = 1, eq = true) => {
    const it = b.box('led', cx, cy, cz, sx, sy, sz, c);
    it.mode = mode; it.rate = rate; it.ph = b.rng(); it.seed = Math.floor(b.rng() * 100000); it.eq = eq;
    return it;
  };
  return b;
}

// ---------------------------------------------------------------- shared helpers for equipment
function ladder(b, x0, x1, z, y, w = 0.32) {
  // overhead cable ladder along x
  b.mm('box', x0, y, z - w / 2, x1, y + 0.05, z - w / 2 + 0.03, COL.ladder);
  b.mm('box', x0, y, z + w / 2 - 0.03, x1, y + 0.05, z + w / 2, COL.ladder);
  for (let x = x0 + 0.1; x < x1; x += 0.35) b.mm('box', x - 0.015, y, z - w / 2, x + 0.015, y + 0.03, z + w / 2, COL.ladder);
  // a cable bundle riding on it
  b.mm('box', x0 + 0.05, y + 0.03, z - w / 4, x1 - 0.05, y + 0.1, z + w / 6, COL.cable);
}
function ladderZ(b, x, z0, z1, y, w = 0.32) {
  b.mm('box', x - w / 2, y, z0, x - w / 2 + 0.03, y + 0.05, z1, COL.ladder);
  b.mm('box', x + w / 2 - 0.03, y, z0, x + w / 2, y + 0.05, z1, COL.ladder);
  for (let z = z0 + 0.1; z < z1; z += 0.35) b.mm('box', x - w / 2, y, z - 0.015, x + w / 2, y + 0.03, z + 0.015, COL.ladder);
  b.mm('box', x - w / 4, y + 0.03, z0 + 0.05, x + w / 6, y + 0.1, z1 - 0.05, COL.cable);
}
// X-bracing + anchors on the end of a row (row runs along x, ends at xEnd, centred at z, depth d, height h)
function braceRowEnd(b, xEnd, z, d, h, side) {
  const x = xEnd + side * 0.03;
  b.strut('box', x, 0.05, z - d / 2, x, h, z + d / 2, 0.035, COL.brace);
  b.strut('box', x, 0.05, z + d / 2, x, h, z - d / 2, 0.035, COL.brace);
  b.mm('box', x - 0.08, 0, z - d / 2 - 0.08, x + 0.08, 0.03, z + d / 2 + 0.08, COL.brace);
}
function braceTop(b, x, z, h, toZ, toY) {
  b.strut('box', x, h, z, x, toY, toZ, 0.03, COL.brace);
}

// ---------------------------------------------------------------- shell: floors, walls, soil, yard
function buildShell(b, ctx) {
  const { node } = ctx;
  // plinth soil under everything + basement floor slab
  b.mm('box', -6.5, -3.15, -4.5, 11.9, BASE_Y - 0.15, BZ1, COL.soilDark);
  b.mm('box', BX0, BASE_Y - 0.15, BZ0, 5.8, BASE_Y, BZ1, COL.concreteDark);
  // safety lines on basement floor
  b.mm('box', 0.45, BASE_Y, -3.8, 0.55, BASE_Y + 0.006, BZ1 - 0.05, 0xd8b52a);
  // soil behind the two back walls (with grass tops)
  b.mm('box', -6.5, BASE_Y - 0.15, -4.5, -6.2, -0.02, BZ1, COL.soil);
  b.mm('box', -6.5, BASE_Y - 0.15, -4.5, 6.0, -0.02, -4.2, COL.soil);
  b.mm('box', -6.5, -0.02, -4.5, -6.2, 0.04, BZ1, COL.grass);
  b.mm('box', -6.5, -0.02, -4.5, 6.0, 0.04, -4.2, COL.grass);
  // right yard (soil block with grass) — the basement's right wall is inside it
  b.mm('box', 6.0, BASE_Y - 0.15, -4.5, 11.9, -0.02, BZ1, COL.soil);
  b.mm('box', 6.0, -0.02, -4.5, 11.9, 0.06, BZ1, COL.grass);
  // soil strata on the cut face
  for (let i = 0; i < 5; i++) {
    const y = -0.5 - i * 0.55 - b.rng() * 0.15;
    b.mm('box', 6.0, y, BZ1, 11.9, y + 0.06 + b.rng() * 0.05, BZ1 + 0.01, i % 2 ? COL.soilLight : COL.soilDark);
  }
  b.mm('box', -6.5, -3.15, BZ1, 11.9, -2.95, BZ1 + 0.01, COL.soilLight);
  // ground floor slab (tile plane sits on top)
  b.mm('box', BX0, -0.2, BZ0, BX1, -0.005, BZ1, COL.concrete);
  // right-side columns of the open (cutaway) side
  b.mm('box', 5.8, 0, -4.2, 6.05, WALL_H, -3.95, COL.concrete);
  // baseboards
  b.mm('box', BX0, 0, BZ0, BX1 - 0.2, 0.12, BZ0 + 0.03, 0x6f6658);
  b.mm('box', BX0, 0, BZ0, BX0 + 0.03, 0.12, BZ1, 0x6f6658);
  // wall caps (top of the cut walls)
  b.mm('box', -6.25, WALL_H, -4.25, 6.05, WALL_H + 0.06, -3.98, 0xbdb3a0);
  b.mm('box', -6.25, WALL_H, -4.25, -5.98, WALL_H + 0.06, BZ1, 0xbdb3a0);
  // basement ceiling fixtures
  for (const x of [-4.2, -1.6, 2.4]) {
    b.mm('box', x - 0.55, -0.26, 2.6, x + 0.55, -0.2, 2.8, 0x8e8b84);
    b.led(x, -0.275, 2.7, 1.0, 0.02, 0.12, 0xfff1cf, 8, 1, false);
  }
  // ground floor wall-mounted bits: clock, fire extinguisher, alarm beacon
  b.box('cyl', 4.2, 2.5, -3.97, 0.36, 0.04, 0.36, 0xf4f1ea, Math.PI / 2);
  b.box('box', 4.2, 2.55, -3.94, 0.02, 0.12, 0.01, 0x111111);
  b.box('box', 4.24, 2.5, -3.94, 0.1, 0.02, 0.01, 0x111111);
  b.box('cyl', -5.82, 0.35, 3.95, 0.14, 0.5, 0.14, 0xc8281e);
  b.box('cyl', 1.4, 2.55, -3.95, 0.16, 0.08, 0.16, 0x444444, Math.PI / 2);
  b.led(1.4, 2.66, -3.92, 0.13, 0.14, 0.1, 0xff2a1a, 5, 2.4, false);
  // basement on-battery strobe (amber)
  b.led(5.6, -0.55, -0.5, 0.1, 0.12, 0.1, 0xffb020, 6, 1.6, false);
  b.box('cyl', 5.68, -0.55, -0.5, 0.12, 0.06, 0.12, 0x444444, 0, 0, Math.PI / 2);
  void node;
}

// ---------------------------------------------------------------- MDF (left wall)
function buildMDF(b, ctx) {
  const z0 = -3.8, z1 = ctx.colo > 0 ? 2.15 : 3.4, h = 2.25;
  const xw = -5.88, xh = -5.42; // vertical (wall) side, horizontal (room) side
  b.mm('box', -5.98, 0, z0, -5.32, 0.08, z1, COL.frameDark);
  b.mm('box', -5.98, h, z0, -5.32, h + 0.05, z1, COL.frameDark);
  for (let z = z0; z <= z1 + 0.01; z += 0.45) {
    b.mm('box', xw - 0.03, 0, z - 0.025, xw + 0.03, h, z + 0.025, COL.frameDark);
    b.mm('box', xh - 0.03, 0, z - 0.025, xh + 0.03, h, z + 0.025, COL.frameDark);
    // protector blocks on the vertical side
    if (z < z1 - 0.2) for (let k = 0; k < 9; k++) {
      const y = 0.25 + k * 0.215;
      b.mm('box', xw + 0.03, y, z + 0.05, xw + 0.1, y + 0.17, z + 0.4, k % 3 === 0 ? 0x5e6660 : 0x6f776f);
    }
  }
  // terminal-block shelves on the horizontal side
  for (let k = 0; k < 7; k++) {
    const y = 0.3 + k * 0.28;
    b.mm('box', xh - 0.02, y, z0, xh + 0.04, y + 0.03, z1, COL.frameDark);
    for (let z = z0 + 0.05; z < z1 - 0.2; z += 0.45) b.mm('box', xh + 0.02, y + 0.03, z, xh + 0.07, y + 0.14, z + 0.36, 0xc7c9c0);
  }
  // copper jumpers: sagging orange wires between the two sides
  const n = clamp(Math.round(ctx.ports / 28), 18, 140);
  for (let i = 0; i < n; i++) {
    const za = z0 + 0.1 + b.rng() * (z1 - z0 - 0.3), zb = clamp(za + (b.rng() - 0.5) * 2.4, z0 + 0.1, z1 - 0.15);
    const ya = 0.35 + b.rng() * 1.8, yb = clamp(ya + (b.rng() - 0.5) * 0.9, 0.3, 2.15);
    const sag = 0.15 + b.rng() * 0.35;
    b.jumpers.push([
      new THREE.Vector3(xw + 0.1, ya, za),
      new THREE.Vector3(xh + 0.1 + b.rng() * 0.12, Math.min(ya, yb) - sag, (za + zb) / 2),
      new THREE.Vector3(xh + 0.07, yb, zb),
    ]);
  }
  if (ctx.seismic) {
    for (let z = z0 + 0.4; z < z1; z += 1.8) braceTop(b, xh, z, h, z, WALL_H - 0.2), b.strut('box', xh, h, z, BX0 + 0.02, WALL_H - 0.3, z, 0.03, COL.brace);
    b.strut('box', xh + 0.05, 0.05, z0, xh + 0.05, h, z0 + 1.2, 0.035, COL.brace);
    b.strut('box', xh + 0.05, 0.05, z1, xh + 0.05, h, z1 - 1.2, 0.035, COL.brace);
  }
}

// ---------------------------------------------------------------- switch room
// Rows run along x (fronts face +z, toward the camera). Returns the row layout used.
function rowLayout(zone, bayW, nLineups, pitch) {
  const width = zone.x1 - zone.x0;
  const cols = width > 5.2 ? 2 : 1;
  const bpl = Math.max(1, Math.floor((width - (cols - 1) * 0.6 - 0.1) / cols / bayW));
  const rowsAvail = Math.max(1, Math.floor((zone.z1 - zone.z0 - 0.3) / pitch));
  const n = Math.min(nLineups, rowsAvail * cols);
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols), c = i % cols;
    const x0 = zone.x0 + c * (bpl * bayW + 0.6);
    out.push({ x0, x1: x0 + bpl * bayW, z: zone.z0 + 0.45 + r * pitch, bays: bpl, row: r });
  }
  return out;
}
function tiltFor(b, ctx, row) {
  // earthquake damage: a few lineups lean over
  if (!ctx.quake || b.rng() > 0.5) { b.xf = null; return; }
  const a = (b.rng() < 0.6 ? 1 : -1) * (0.1 + b.rng() * 0.12);
  const m = new THREE.Matrix4().makeTranslation(0, 0, row.z).multiply(new THREE.Matrix4().makeRotationX(a)).multiply(new THREE.Matrix4().makeTranslation(0, 0, -row.z));
  b.xf = m;
}

function buildSxS(b, ctx, zone) {
  const bayW = 0.4, d = 0.42, h = 2.3;
  const rows = rowLayout(zone, bayW, clamp(Math.ceil(ctx.ports / 135), 2, 40), 0.98);
  for (const r of rows) {
    tiltFor(b, ctx, r);
    const zf = r.z + d / 2;
    b.mm('box', r.x0 - 0.05, 0, r.z - d / 2, r.x1 + 0.05, 0.1, r.z + d / 2, COL.frameDark);   // base channel
    b.mm('box', r.x0 - 0.05, h, r.z - d / 2, r.x1 + 0.05, h + 0.06, r.z + d / 2, COL.frameDark); // top
    b.mm('box', r.x0 - 0.06, 0, r.z - d / 2 - 0.02, r.x0 - 0.02, h, r.z + d / 2 + 0.02, COL.panel);  // end guards
    b.mm('box', r.x1 + 0.02, 0, r.z - d / 2 - 0.02, r.x1 + 0.06, h, r.z + d / 2 + 0.02, COL.panel);
    b.mm('box', r.x0, 0.1, r.z - 0.04, r.x1, h, r.z + 0.04, COL.panel);                        // centre panel
    for (let i = 0; i < r.bays; i++) {
      const bx = r.x0 + i * bayW;
      b.mm('box', bx, 0.1, zf - 0.04, bx + 0.03, h, zf, COL.frame);
      for (let s = 0; s < 7; s++) {
        const y = 0.24 + s * 0.29;
        b.mm('box', bx + 0.03, y - 0.02, r.z + 0.04, bx + bayW, y, zf, COL.frame);                // shelf
        for (let k = 0; k < 4; k++) {
          const sx = bx + 0.075 + k * 0.088;
          b.box('box', sx, y + 0.11, zf - 0.07, 0.07, 0.2, 0.1, COL.stepper);                     // switch body
          b.box('box', sx, y + 0.235, zf - 0.08, 0.075, 0.045, 0.08, COL.brass);                  // contact bank
          if (b.rng() < 0.75) b.box('anim', sx, y + 0.04, zf - 0.015, 0.03, 0.03, 0.025, COL.wiper,
            0, 0, 0, { kind: 'wiper', step: 0.016, maxL: 2 + Math.floor(b.rng() * 9), period: 1.2 + b.rng() * 4, ph: b.rng(), seed: Math.floor(b.rng() * 1e5) });
        }
      }
      // relay sparks along the top
      b.led(bx + 0.12, h - 0.05, zf + 0.005, 0.03, 0.03, 0.01, 0xffe9a8, 3, 9 + b.rng() * 6);
      b.led(bx + 0.28, h - 0.05, zf + 0.005, 0.03, 0.03, 0.01, 0xffd27a, 3, 9 + b.rng() * 6);
    }
    b.xf = null;
    ladder(b, Math.min(r.x0, -5.3), r.x1 + 0.1, r.z, h + 0.16);
    if (ctx.seismic) { braceRowEnd(b, r.x0 - 0.06, r.z, d, h, -1); braceRowEnd(b, r.x1 + 0.06, r.z, d, h, 1); braceTop(b, r.x1 - 0.2, r.z, h + 0.16, r.z - 0.9, WALL_H - 0.1); }
  }
  return rows;
}

function buildXbar(b, ctx, zone) {
  const bayW = 0.86, d = 0.5, h = 2.2;
  const rows = rowLayout(zone, bayW, clamp(Math.ceil(ctx.ports / 550), 1, 24), 1.15);
  for (const r of rows) {
    tiltFor(b, ctx, r);
    const zf = r.z + d / 2;
    b.mm('box', r.x0 - 0.05, 0, r.z - d / 2, r.x1 + 0.05, 0.1, r.z + d / 2, COL.frameDark);
    b.mm('box', r.x0 - 0.05, h, r.z - d / 2, r.x1 + 0.05, h + 0.07, r.z + d / 2, COL.frameDark);
    b.mm('box', r.x0 - 0.07, 0, r.z - d / 2 - 0.02, r.x0 - 0.02, h, r.z + d / 2 + 0.02, COL.xbarPanel);
    b.mm('box', r.x1 + 0.02, 0, r.z - d / 2 - 0.02, r.x1 + 0.07, h, r.z + d / 2 + 0.02, COL.xbarPanel);
    b.mm('box', r.x0, 0.1, r.z - d / 2, r.x1, h, zf - 0.06, COL.xbarPanel);
    for (let i = 0; i < r.bays; i++) {
      const bx = r.x0 + i * bayW;
      b.mm('box', bx, 0.1, zf - 0.06, bx + 0.035, h, zf, COL.frameDark);
      for (let cx = 0; cx < 2; cx++) for (let cy = 0; cy < 3; cy++) {
        const ux0 = bx + 0.06 + cx * 0.4, uy0 = 0.28 + cy * 0.58, uw = 0.36, uh = 0.5;
        b.mm('box', ux0, uy0, zf - 0.05, ux0 + uw, uy0 + uh, zf - 0.03, COL.xbarBack);
        for (let v = 0; v < 9; v++) b.mm('box', ux0 + 0.02 + v * 0.04, uy0 + 0.02, zf - 0.03, ux0 + 0.035 + v * 0.04, uy0 + uh - 0.02, zf - 0.015, COL.holdBar);
        for (let hh = 0; hh < 5; hh++) b.box('anim', ux0 + uw / 2, uy0 + 0.06 + hh * 0.095, zf + 0.0, uw + 0.04, 0.03, 0.03, COL.silver,
          0, 0, 0, { kind: 'bar', rate: 0.6 + b.rng() * 1.8, ph: b.rng(), seed: Math.floor(b.rng() * 1e5), last: 0 });
      }
      // relay row on top
      for (let k = 0; k < 6; k++) b.box('box', bx + 0.1 + k * 0.13, h - 0.12, zf - 0.03, 0.08, 0.12, 0.06, 0x3c3f3a);
      b.led(bx + 0.3, h - 0.2, zf + 0.01, 0.03, 0.03, 0.01, 0xffe0a0, 3, 7 + b.rng() * 4);
      b.led(bx + 0.6, h - 0.2, zf + 0.01, 0.03, 0.03, 0.01, 0xffe0a0, 3, 7 + b.rng() * 4);
    }
    b.xf = null;
    ladder(b, Math.min(r.x0, -5.3), r.x1 + 0.1, r.z, h + 0.18);
    if (ctx.seismic) { braceRowEnd(b, r.x0 - 0.07, r.z, d, h, -1); braceRowEnd(b, r.x1 + 0.07, r.z, d, h, 1); braceTop(b, r.x1 - 0.2, r.z, h + 0.18, r.z - 1.0, WALL_H - 0.1); }
  }
  return rows;
}

// faint marks on the floor where the old electromechanical frames stood
function ghostFootprints(b, zone, nRows) {
  for (let r = 0; r < nRows; r++) {
    const z = zone.z0 + 0.45 + r * 0.98;
    if (z > zone.z1 - 0.3) break;
    b.mm('box', zone.x0 + 0.1, 0.002, z - 0.22, zone.x1 - 0.3, 0.008, z + 0.22, 0xb4aa94);
    for (let x = zone.x0 + 0.2; x < zone.x1 - 0.4; x += 0.8) b.mm('box', x, 0.002, z - 0.24, x + 0.06, 0.01, z - 0.18, 0x8c8474); // anchor bolt marks
  }
}

function console_(b, x, z, crt) {
  // operator desk with a terminal
  b.mm('box', x - 0.5, 0.68, z - 0.3, x + 0.5, 0.74, z + 0.3, 0x8a6a48);
  b.mm('box', x - 0.47, 0, z - 0.27, x - 0.42, 0.68, z + 0.27, COL.frameDark);
  b.mm('box', x + 0.42, 0, z - 0.27, x + 0.47, 0.68, z + 0.27, COL.frameDark);
  if (crt) {
    b.mm('box', x - 0.2, 0.74, z - 0.22, x + 0.2, 1.08, z + 0.12, 0xd7cfb9);
    b.led(x, 0.92, z + 0.125, 0.3, 0.22, 0.01, 0x55ff88, 7, 1, false);
    b.mm('box', x - 0.22, 0.74, z + 0.14, x + 0.22, 0.78, z + 0.28, 0xcfc7b0);
  } else {
    b.mm('box', x - 0.03, 0.74, z - 0.1, x + 0.03, 0.95, z - 0.06, 0x222222);
    b.mm('box', x - 0.26, 0.9, z - 0.08, x + 0.26, 1.22, z - 0.05, 0x1a1a1e);
    b.led(x, 1.06, z - 0.045, 0.48, 0.28, 0.01, 0x7cc7ff, 7, 1, false);
  }
  // chair
  b.mm('box', x - 0.18, 0.42, z + 0.45, x + 0.18, 0.47, z + 0.8, 0x3b4a6b);
  b.mm('box', x - 0.18, 0.47, z + 0.78, x + 0.18, 0.85, z + 0.82, 0x3b4a6b);
  b.box('cyl', x, 0.21, z + 0.62, 0.05, 0.42, 0.05, 0x222222);
}

function buildDigital(b, ctx, zone) {
  const n = clamp(Math.ceil(ctx.ports / 3000) + 1, 2, 12);
  const w = 0.72, d = 0.62, h = 1.5;
  const perRow = Math.max(1, Math.floor((zone.x1 - zone.x0 - 0.4) / (w + 0.04)));
  const rows = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / perRow), c = i % perRow;
    const x0 = zone.x0 + 0.2 + c * (w + 0.04), z = zone.z0 + 0.5 + r * 1.6;
    if (!rows[r]) rows[r] = { x0, x1: x0 + w, z, row: r };
    rows[r].x1 = x0 + w;
    const zf = z + d / 2;
    b.mm('box', x0, 0, z - d / 2, x0 + w, 0.1, z + d / 2, COL.charcoal);
    b.mm('box', x0, 0.1, z - d / 2, x0 + w, h, z + d / 2, COL.cream);
    b.mm('box', x0, h, z - d / 2, x0 + w, h + 0.06, z + d / 2, COL.charcoal);
    b.mm('box', x0 + 0.04, 0.2, zf, x0 + w - 0.04, h - 0.12, zf + 0.012, 0x3a4250); // smoked door
    b.mm('box', x0 + 0.02, h - 0.1, zf, x0 + w - 0.02, h - 0.03, zf + 0.012, 0x2f5f9e); // blue stripe
    for (let s = 0; s < 4; s++) for (let k = 0; k < 8; k++) {
      const col = k === 7 ? 0xffb030 : (b.rng() < 0.12 ? 0xff4040 : 0x4dff7a);
      b.led(x0 + 0.1 + k * 0.073, 0.38 + s * 0.27, zf + 0.016, 0.03, 0.03, 0.01, col, k === 7 ? 4 : (b.rng() < 0.5 ? 1 : 2), 0.5 + b.rng() * 3);
    }
    if (ctx.seismic && c === 0) braceRowEnd(b, x0 - 0.02, z, d, h, -1);
  }
  for (const r of rows) {
    ladder(b, -5.3, r.x1 + 0.1, r.z, 2.4);
    for (let x = r.x0 + 0.2; x < r.x1; x += 1.4) b.mm('box', x, h + 0.06, r.z - 0.03, x + 0.04, 2.4, r.z + 0.03, COL.ladder);
    if (ctx.seismic) { braceRowEnd(b, r.x1 + 0.02, r.z, d, h, 1); braceTop(b, r.x1 - 0.2, r.z, 2.4, r.z - 0.9, WALL_H - 0.1); }
  }
  ghostFootprints(b, { x0: zone.x0, x1: zone.x1, z0: zone.z0 + 1.6 * rows.length, z1: zone.z1 - 1.2 }, 5);
  console_(b, zone.x0 + 1.4, Math.min(zone.z1 - 0.9, zone.z0 + 1.6 * rows.length + 0.8), true);
  return rows;
}

function buildSoft(b, ctx, zone) {
  const n = clamp(1 + Math.ceil(ctx.ports / 30000), 2, 3);
  const w = 0.64, d = 0.9, h = 1.5, z = zone.z0 + 0.7;
  for (let i = 0; i < n; i++) {
    const x0 = zone.x0 + 0.6 + i * (w + 0.05), zf = z + d / 2;
    b.mm('box', x0, 0, z - d / 2, x0 + w, h, z + d / 2, COL.rack);
    b.mm('box', x0, h, z - d / 2, x0 + w, h + 0.04, z + d / 2, COL.rackPost);
    for (let s = 0; s < 12; s++) {
      const y = 0.12 + s * 0.11;
      b.mm('box', x0 + 0.04, y, zf, x0 + w - 0.04, y + 0.085, zf + 0.012, s % 4 === 3 ? 0x3a3f48 : 0x4a505a);
      b.led(x0 + 0.08, y + 0.042, zf + 0.016, 0.022, 0.022, 0.01, 0x3aa0ff, 2, 4 + b.rng() * 8);
      b.led(x0 + 0.13, y + 0.042, zf + 0.016, 0.022, 0.022, 0.01, 0x3aa0ff, 1, 0.3 + b.rng());
      if (b.rng() < 0.4) b.led(x0 + w - 0.1, y + 0.042, zf + 0.016, 0.022, 0.022, 0.01, 0x4dff7a, 0, 1);
    }
    if (ctx.seismic && i === 0) braceRowEnd(b, x0 - 0.02, z, d, h, -1);
    if (ctx.seismic && i === n - 1) braceRowEnd(b, x0 + w + 0.02, z, d, h, 1);
  }
  ladder(b, -5.3, zone.x0 + 0.6 + n * (w + 0.05), z, 2.4);
  ghostFootprints(b, { x0: zone.x0, x1: zone.x1, z0: zone.z0 + 1.4, z1: zone.z1 - 1.0 }, 6);
  console_(b, zone.x0 + 3.2, z + 0.2, false);
  return [{ x0: zone.x0 + 0.6, x1: zone.x0 + 0.6 + n * (w + 0.05), z }];
}

// ---------------------------------------------------------------- data zone: modems, DSLAM, OLT
function buildData(b, ctx, zone) {
  let ms = ctx.modems > 0 ? Math.ceil(ctx.modems / 48) : 0;
  let ds = ctx.dsl > 0 ? Math.ceil(ctx.dsl / 48) : 0;
  let os = ctx.olt ? Math.max(1, Math.ceil((ctx.olt.ports || 1) / 8)) : 0;
  const rackW = 0.66, perRow = Math.max(1, Math.floor((zone.x1 - zone.x0 + 0.08) / (rackW + 0.08)));
  const pitch = 1.45, rowsAvail = Math.max(1, Math.floor((zone.z1 - zone.z0 - 0.2) / pitch));
  const maxShelves = rowsAvail * perRow * 4;
  const tot = ms + ds + os;
  if (tot > maxShelves) { const f = maxShelves / tot; ms = Math.floor(ms * f); ds = Math.floor(ds * f); os = Math.max(ctx.olt ? 1 : 0, Math.floor(os * f)); }
  // racks list: [{kind, shelves}] ; modems at the back (oldest), OLT at the front (newest)
  const racks = [];
  const pushKind = (kind, shelves) => { while (shelves > 0) { racks.push({ kind, shelves: Math.min(4, shelves) }); shelves -= 4; } };
  pushKind('modem', ms);
  // new row for each kind keeps them visually grouped
  pushKind('dsl', ds);
  pushKind('olt', os);
  // fill from the front row backwards so the newest kit is in plain view
  racks.reverse();
  const h = 1.5, d = 0.6;
  const rowsUsed = new Map();
  racks.forEach((rk, i) => {
    if (!rk) return;
    const r = Math.floor(i / perRow), c = i % perRow;
    if (r >= rowsAvail) return;
    const x0 = zone.x0 + c * (rackW + 0.08), z = zone.z1 - 0.55 - r * pitch, zf = z + d / 2;
    const rr = rowsUsed.get(r) || { x0, x1: x0, z, kinds: new Set() }; rr.x1 = x0 + rackW; rr.kinds.add(rk.kind); rowsUsed.set(r, rr);
    // rack frame
    b.mm('box', x0, 0, z - d / 2, x0 + 0.04, h, z + d / 2, COL.rackPost);
    b.mm('box', x0 + rackW - 0.04, 0, z - d / 2, x0 + rackW, h, z + d / 2, COL.rackPost);
    b.mm('box', x0, h, z - d / 2, x0 + rackW, h + 0.05, z + d / 2, COL.rackPost);
    b.mm('box', x0, 0, z - d / 2, x0 + rackW, 0.06, z + d / 2, COL.rackPost);
    b.mm('box', x0 + 0.04, 0.06, z - d / 2, x0 + rackW - 0.04, h, z - d / 2 + 0.03, 0x3a3d42);
    for (let s = 0; s < rk.shelves; s++) {
      const y0 = 0.1 + s * 0.35, y1 = y0 + 0.3, sx0 = x0 + 0.045, sx1 = x0 + rackW - 0.045;
      if (rk.kind === 'modem') {
        b.mm('box', sx0, y0, z - d / 2 + 0.05, sx1, y1, zf, 0xd2cab4);
        for (let k = 0; k < 12; k++) {
          const cx = sx0 + 0.03 + k * 0.047;
          b.mm('box', cx - 0.018, y0 + 0.03, zf, cx + 0.018, y1 - 0.03, zf + 0.012, 0xb9b09a);
          b.led(cx, y1 - 0.07, zf + 0.016, 0.02, 0.02, 0.01, 0x4dff7a, 2, 0.6 + b.rng());
          b.led(cx, y1 - 0.12, zf + 0.016, 0.02, 0.02, 0.01, 0x4fa3ff, 2, 6 + b.rng() * 10);
        }
      } else if (rk.kind === 'dsl') {
        b.mm('box', sx0, y0, z - d / 2 + 0.05, sx1, y1, zf, 0x4c5058);
        b.mm('box', sx0, y1 - 0.045, zf, sx1, y1 - 0.005, zf + 0.014, COL.purple);
        for (let k = 0; k < 14; k++) {
          const cx = sx0 + 0.025 + k * 0.04;
          b.mm('box', cx - 0.015, y0 + 0.02, zf, cx + 0.015, y1 - 0.06, zf + 0.01, 0x666b75);
          b.led(cx, y1 - 0.09, zf + 0.014, 0.018, 0.018, 0.01, 0x4dff7a, 0, 1);
          b.led(cx, y0 + 0.08, zf + 0.014, 0.018, 0.018, 0.01, 0xd16bff, 2, 5 + b.rng() * 10);
        }
      } else {
        const tc = ctx.ponColor;
        b.mm('box', sx0, y0, z - d / 2 + 0.05, sx1, y1, zf, 0x353840);
        b.mm('box', sx0, y1 - 0.05, zf, sx0 + 0.2, y1 - 0.01, zf + 0.014, tc); // tech label
        for (let k = 0; k < 8; k++) {
          const cx = sx0 + 0.05 + k * 0.07;
          b.mm('box', cx - 0.02, y0 + 0.05, zf, cx + 0.02, y0 + 0.12, zf + 0.012, 0x15171a);
          b.led(cx, y0 + 0.17, zf + 0.014, 0.02, 0.02, 0.01, tc, 2, 3 + b.rng() * 6);
        }
        // fiber patch cords: up to the overhead trough
        for (let k = 0; k < 4; k++) {
          const cx = sx0 + 0.05 + (k * 2 + (s % 2)) * 0.07;
          const a = new THREE.Vector3(cx, y0 + 0.09, zf + 0.02);
          b.cords.push([a, new THREE.Vector3(cx + 0.02, y0 + 0.02, zf + 0.12), new THREE.Vector3(cx + 0.05, (y0 + 2.1) / 2, zf + 0.1 + b.rng() * 0.05), new THREE.Vector3(cx + 0.03, 2.1, z + 0.05)]);
        }
      }
    }
  });
  for (const [, rr] of rowsUsed) {
    if (rr.kinds.has('olt')) { // yellow-free dark fiber trough with cyan cords
      b.mm('box', rr.x0 - 0.05, 2.08, rr.z - 0.1, rr.x1 + 0.05, 2.18, rr.z + 0.2, 0x2a2d33);
      b.mm('box', rr.x1 + 0.05, 2.08, rr.z - 0.1, rr.x1 + 0.2, 2.18, rr.z + 0.2, 0x2a2d33);
      b.strut('box', rr.x1 + 0.12, 2.1, rr.z + 0.05, rr.x1 + 0.12, 0.0, rr.z + 0.05, 0.12, 0x2a2d33);
    }
    ladder(b, rr.x0 - 0.1, rr.x1 + 0.1, rr.z - 0.1, 2.35);
    for (const x of [rr.x0 + 0.05, rr.x1 - 0.05]) b.mm('box', x - 0.02, 1.55, rr.z - 0.12, x + 0.02, 2.35, rr.z - 0.08, COL.ladder);
    if (ctx.seismic) { braceRowEnd(b, rr.x0 - 0.02, rr.z, d, h, -1); braceRowEnd(b, rr.x1 + 0.02, rr.z, d, h, 1); }
  }
  return racks.filter(Boolean).length;
}

// ---------------------------------------------------------------- colocation cages (front-left)
function buildColo(b, ctx) {
  const n = Math.min(ctx.colo, 4), z0 = 2.45, z1 = 4.05, h = 2.2, w = 1.5;
  for (let i = 0; i < n; i++) {
    const x0 = BX0 + 0.1 + i * (w + 0.05), x1 = x0 + w, cc = COMP_COLORS[(i + ctx.id) % COMP_COLORS.length];
    // posts
    for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) b.mm('box', x - 0.03, 0, z - 0.03, x + 0.03, h, z + 0.03, 0x55595e);
    b.mm('box', x0, h - 0.03, z1 - 0.02, x1, h + 0.02, z1 + 0.02, 0x55595e);
    b.mm('box', x0, h - 0.03, z0 - 0.02, x1, h + 0.02, z0 + 0.02, 0x55595e);
    // chain-link panels (front, back, sides)
    b.box('chain', (x0 + x1) / 2, h / 2, z1, w, h, 1, 0xffffff);
    b.box('chain', (x0 + x1) / 2, h / 2, z0, w, h, 1, 0xffffff);
    b.box('chain', x1, h / 2, (z0 + z1) / 2, z1 - z0, h, 1, 0xffffff, 0, Math.PI / 2, 0);
    if (i === 0) b.box('chain', x0, h / 2, (z0 + z1) / 2, z1 - z0, h, 1, 0xffffff, 0, Math.PI / 2, 0);
    // door frame + padlock + competitor sign
    b.mm('box', x0 + 0.95, 0, z1 - 0.025, x0 + 0.99, 2.0, z1 + 0.025, 0x55595e);
    b.mm('box', x0 + 0.92, 1.0, z1 + 0.02, x0 + 0.98, 1.08, z1 + 0.05, 0xe8c040);
    b.mm('box', x0 + 0.2, 1.7, z1 + 0.02, x0 + 0.8, 1.92, z1 + 0.04, cc);
    // someone else's equipment
    for (let k = 0; k < 2; k++) {
      const rx0 = x0 + 0.15 + k * 0.65, rz = z0 + 0.65;
      b.mm('box', rx0, 0, rz - 0.3, rx0 + 0.55, 1.4, rz + 0.3, 0x1e2024);
      b.mm('box', rx0, 1.4, rz - 0.3, rx0 + 0.55, 1.45, rz + 0.3, cc);
      for (let s = 0; s < 6; s++) {
        const y = 0.2 + s * 0.2;
        b.mm('box', rx0 + 0.04, y, rz + 0.3, rx0 + 0.51, y + 0.15, rz + 0.31, 0x34373d);
        b.led(rx0 + 0.1, y + 0.075, rz + 0.315, 0.025, 0.025, 0.01, s % 2 ? 0xffb030 : 0x4dff7a, 2, 3 + b.rng() * 6);
        b.led(rx0 + 0.16, y + 0.075, rz + 0.315, 0.025, 0.025, 0.01, 0x4dff7a, 1, 0.5 + b.rng());
      }
    }
  }
}

// ---------------------------------------------------------------- seismometer
function buildShake(b) {
  const x = 5.25, z = 3.6;
  b.mm('box', x - 0.3, 0, z - 0.25, x + 0.3, 0.05, z + 0.25, COL.concreteDark);
  b.mm('box', x - 0.18, 0.05, z - 0.13, x + 0.18, 0.3, z + 0.13, 0x3d5b7a);
  b.box('cyl', x + 0.05, 0.36, z, 0.14, 0.12, 0.14, 0xd8d8d8);
  b.mm('box', x - 0.15, 0.3, z - 0.02, x - 0.13, 0.75, z + 0.0, 0x222222);
  b.led(x - 0.08, 0.2, z + 0.135, 0.06, 0.06, 0.01, 0x4dff7a, 4, 1.0, false);
  b.led(x - 0.14, 0.77, z - 0.01, 0.04, 0.04, 0.04, 0xff5050, 1, 0.8, false);
}

// ---------------------------------------------------------------- basement power plant
function buildBasement(b, ctx) {
  const Y = BASE_Y;
  // battery strings run front-to-back so every string is visible from the cutaway
  const strings = clamp(Math.ceil((ctx.batteryHrs || 0) / 4), ctx.batteryHrs > 0 ? 1 : 0, 6);
  for (let i = 0; i < strings; i++) {
    const cx = -4.85 + i * 0.95, zFront = 3.95, cells = 12, pitch = 0.4;
    const zBack = zFront - cells * pitch;
    // step stand
    b.mm('box', cx - 0.44, Y, zBack, cx - 0.4, Y + 0.18, zFront, 0x3b3f45);
    b.mm('box', cx + 0.4, Y, zBack, cx + 0.44, Y + 0.62, zFront, 0x3b3f45);
    b.mm('box', cx - 0.44, Y + 0.14, zBack, cx + 0.02, Y + 0.18, zFront, 0x4a4f57);
    b.mm('box', cx - 0.02, Y + 0.58, zBack, cx + 0.44, Y + 0.62, zFront, 0x4a4f57);
    b.mm('box', cx - 0.02, Y, zBack, cx + 0.02, Y + 0.62, zFront, 0x3b3f45);
    for (let t = 0; t < 2; t++) {
      const tx = t ? cx + 0.21 : cx - 0.21, ty = t ? Y + 0.62 : Y + 0.18;
      for (let k = 0; k < cells; k++) {
        const z = zFront - 0.2 - k * pitch;
        b.box('cell', tx, ty + 0.21, z, 0.36, 0.42, 0.34, 0xe7dfc6);
        b.box('box', tx, ty + 0.44, z, 0.38, 0.05, 0.36, 0x2b2b2b);
        b.box('box', tx - 0.09, ty + 0.49, z - 0.1, 0.05, 0.05, 0.05, 0xc0392b);
        b.box('box', tx - 0.09, ty + 0.49, z + 0.1, 0.05, 0.05, 0.05, 0x1b1b1b);
      }
      b.mm('box', tx - 0.11, ty + 0.5, zBack + 0.1, tx - 0.07, ty + 0.52, zFront - 0.1, 0x9a9a9a); // inter-cell straps
    }
    // drop from the busbar
    b.mm('box', cx - 0.03, Y + 1.2, 3.62, cx + 0.03, -0.45, 3.68, COL.copper);
    if (ctx.seismic) { b.strut('box', cx - 0.44, Y + 0.18, zFront, cx + 0.44, Y + 0.62, zFront, 0.03, COL.brace); b.strut('box', cx - 0.44, Y + 0.18, zBack, cx + 0.44, Y + 0.62, zBack, 0.03, COL.brace); }
  }
  // busbar overhead
  b.mm('box', -5.5, -0.5, 3.6, 1.15, -0.42, 3.7, COL.copper);
  // power plant row (faces +z): rectifier bays, boosters, transfer switch
  const z0 = 3.25, z1 = 3.9, h = 1.75;
  for (let i = 0; i < 3; i++) {
    const x0 = 0.75 + i * 0.66, x1 = x0 + 0.62;
    b.mm('box', x0, Y, z0, x1, Y + h, z1, 0xd3ccb6);
    b.mm('box', x0, Y + h, z0, x1, Y + h + 0.05, z1, COL.charcoal);
    for (let m = 0; m < 3; m++) {
      const y = Y + 0.15 + m * 0.36;
      b.mm('box', x0 + 0.06, y, z1, x1 - 0.06, y + 0.3, z1 + 0.02, 0x8b8676);
      for (let v = 0; v < 5; v++) b.mm('box', x0 + 0.1, y + 0.04 + v * 0.05, z1 + 0.02, x1 - 0.2, y + 0.06 + v * 0.05, z1 + 0.03, 0x55524a);
      b.led(x1 - 0.12, y + 0.22, z1 + 0.03, 0.03, 0.03, 0.01, 0x4dff7a, 0, 1);
    }
    // meters
    b.mm('box', x0 + 0.1, Y + 1.32, z1, x0 + 0.28, Y + 1.5, z1 + 0.02, 0xf5f2e8);
    b.mm('box', x0 + 0.34, Y + 1.32, z1, x0 + 0.52, Y + 1.5, z1 + 0.02, 0xf5f2e8);
    b.box('box', x0 + 0.19, Y + 1.4, z1 + 0.025, 0.012, 0.1, 0.005, 0x111111, 0, 0, 0.5);
    b.box('box', x0 + 0.43, Y + 1.4, z1 + 0.025, 0.012, 0.1, 0.005, 0x111111, 0, 0, -0.3);
  }
  b.mm('box', 1.0, Y + h + 0.05, 3.55, 1.1, -0.42, 3.65, COL.copper); // riser to busbar
  // loop-voltage boosters, one per power tier
  const tierCol = [0x4a6fa5, 0x8a4fa5];
  for (let t = 0; t < Math.min(ctx.powerTier || 0, 2); t++) {
    const x0 = 2.85 + t * 0.72, x1 = x0 + 0.62;
    b.mm('box', x0, Y, z0, x1, Y + 1.55, z1, tierCol[t]);
    b.mm('box', x0, Y + 1.55, z0, x1, Y + 1.6, z1, COL.charcoal);
    for (let k = 0; k < 6; k++) b.mm('box', x0 + 0.04 + k * 0.09, Y + 1.32, z1, x0 + 0.09 + k * 0.09, Y + 1.42, z1 + 0.02, k % 2 ? 0x111111 : 0xf0c419);
    b.mm('box', x0 + 0.12, Y + 0.4, z1, x1 - 0.12, Y + 1.15, z1 + 0.02, 0x2a2d33);
    b.led(x0 + 0.31, Y + 0.95, z1 + 0.03, 0.05, 0.05, 0.01, 0xffb030, 4, 0.7);
    b.led(x0 + 0.31, Y + 0.6, z1 + 0.03, 0.18, 0.06, 0.01, 0x66ffcc, 0, 1);
  }
  // transfer switch for the generator
  if (ctx.generator) {
    b.mm('box', 4.4, Y + 0.5, z0 + 0.1, 4.95, Y + 1.5, z1 - 0.1, 0x7d8288);
    b.mm('box', 4.48, Y + 1.0, z1 - 0.1, 4.87, Y + 1.35, z1 - 0.08, 0x2a2d33);
    b.mm('box', 4.5, Y + 0.6, z1 - 0.1, 4.85, Y + 0.68, z1 - 0.07, 0xf0c419);
    b.led(4.67, Y + 1.2, z1 - 0.07, 0.05, 0.05, 0.01, 0x4dff7a, 0, 1);
    b.mm('box', 4.62, Y + 1.5, z0 + 0.3, 4.72, -0.2, z0 + 0.4, 0x333333);
  }
  // lead-sheathed cables entering through the right wall, splice cases
  for (let k = 0; k < 4; k++) {
    const z = -1.0 - k * 0.3, y = -0.55 - (k % 2) * 0.12;
    b.box('cyl', 0.2, y, z, 0.11, 11.1, 0.11, COL.cableDark, 0, 0, Math.PI / 2);
    b.box('cyl', 4.2 - k * 0.6, y, z, 0.22, 0.6, 0.22, 0x3a3a3c, 0, 0, Math.PI / 2);
    b.box('cyl', -5.4, (y - 0.2) / 2 + 0.1, z, 0.11, Math.abs(y) + 0.2, 0.11, COL.cableDark); // riser to MDF
  }
  // fiber conduit through the basement and up into the switch room
  if (ctx.fiber) {
    b.box('cyl', 5.45, -1.0, 4.0, 0.12, 0.7, 0.12, COL.fiber, 0, 0, Math.PI / 2);
    b.box('cyl', 5.15, -0.6, 4.0, 0.12, 0.8, 0.12, COL.fiber);
  }
}

// ---------------------------------------------------------------- outdoors: generator, vault, palm
function buildYard(b, ctx) {
  // generator pad
  b.mm('box', 7.0, 0.06, -3.7, 10.6, 0.16, -1.1, COL.concrete);
  if (ctx.generator) {
    const G = 'gen';
    b.mm(G, 7.2, 0.16, -3.4, 10.4, 0.42, -1.4, 0x3d3f42);              // fuel-tank skid
    b.mm(G, 7.3, 0.42, -3.3, 10.3, 1.75, -1.5, 0xe2b53a);              // enclosure
    b.mm(G, 7.3, 1.75, -3.3, 10.3, 1.82, -1.5, 0xc89a28);
    for (let k = 0; k < 7; k++) b.mm(G, 7.5 + k * 0.18, 0.7, -1.5, 7.6 + k * 0.18, 1.5, -1.47, 0x5a4a20); // louvers
    b.mm(G, 9.0, 0.9, -1.5, 9.8, 1.45, -1.47, 0x2a2d33);                // control panel
    b.mm(G, 9.1, 1.3, -1.47, 9.3, 1.38, -1.45, 0xd9281e);
    b.box('genCyl', 9.9, 2.15, -2.6, 0.16, 0.8, 0.16, 0x2a2a2a);       // exhaust stack
    b.box('genCyl', 9.9, 2.58, -2.6, 0.26, 0.05, 0.26, 0x2a2a2a);
  } else {
    // empty pad, a hookup box waiting for a portable generator
    b.mm('box', 7.2, 0.16, -1.6, 7.6, 0.75, -1.3, 0x7d8288);
    b.mm('box', 7.3, 0.5, -1.3, 7.5, 0.6, -1.28, 0xd9281e);
  }
  b.mm('box', 6.0, 0.06, -2.5, 7.2, 0.14, -2.3, 0x555555); // conduit to building
  // fiber vault + manhole + marker post (only when there is fiber here)
  if (ctx.fiber) {
    b.box('cyl', 8.4, 0.08, 3.55, 0.9, 0.04, 0.9, 0x6b6660);
    b.box('cyl', 8.4, 0.1, 3.55, 0.76, 0.03, 0.76, 0x3a3633);
    b.box('cyl', 9.5, 0.45, 3.1, 0.12, 0.8, 0.12, 0xf07a1a);
    b.box('cyl', 9.5, 0.88, 3.1, 0.13, 0.06, 0.13, 0xf5f5f5);
    // vault drawn on the cut face (cross-section)
    const zf = BZ1 + 0.012;
    b.mm('box', 7.75, -1.7, BZ1 - 0.1, 9.05, -0.0, zf, 0x9a968c);
    b.mm('box', 7.9, -1.55, BZ1 - 0.1, 8.9, -0.15, zf + 0.004, 0x241d18);
    b.mm('box', 6.0, -1.08, BZ1 - 0.1, 7.75, -0.92, zf + 0.02, COL.fiber); // conduit into the basement
    b.cords.push('coil');
  }
  // a palm tree and some shrubs (it's Southern California)
  let px = 11.0, py = 0.06, pz = -3.7;
  for (let k = 0; k < 7; k++) {
    const nx = px - 0.06, ny = py + 0.62, nz = pz + 0.03;
    b.strut('cyl', px, py, pz, nx, ny, nz, 0.22 - k * 0.012, k % 2 ? 0x8a6d4a : 0x7a5f40);
    px = nx; py = ny; pz = nz;
  }
  for (let k = 0; k < 9; k++) {
    const a = (k / 9) * Math.PI * 2;
    const it = b.box('box', px + Math.cos(a) * 0.55, py - 0.05, pz + Math.sin(a) * 0.55, 1.2, 0.04, 0.22, k % 2 ? 0x4f7d3a : 0x5d8c41, 0, -a, -0.45);
    it.q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -a, -0.4, 'YXZ'));
  }
  for (const [x, z, s] of [[10.8, 0.4, 0.55], [11.2, 1.3, 0.45], [6.6, 3.6, 0.4], [10.9, 3.5, 0.5]]) {
    b.box('ball', x, 0.06 + s * 0.4, z, s * 1.3, s, s * 1.3, COL.grassDark);
  }
}

// ---------------------------------------------------------------- the hash: what makes us rebuild
function nodeHash(n, fiber) {
  return [n.sw, Math.ceil((n.ports || 0) / 100), n.powerTier | 0, n.modems | 0, n.dslPorts | 0, n.olt ? n.olt.tech + n.olt.ports : '',
    n.colo | 0, n.seismic ? 1 : 0, n.shake ? 1 : 0, n.batteryHrs | 0, n.generator ? 1 : 0, fiber ? 1 : 0, n.name, /quake/i.test(n.out || '') ? 'q' : '', n.constructing ? 'c' : ''].join('|');
}
function hasFiber(sim, n) {
  if (n.olt) return true;
  const links = sim.state.links || [];
  for (const l of links) if (l.medium === 'fiber' && (l.a === n.id || l.b === n.id)) return true;
  return false;
}

function fmt(n) { return Math.round(n).toLocaleString('en-US'); }
function legendLines(n, fiber) {
  const l1 = [SW_SHORT[n.sw] || (SWITCHES[n.sw] && SWITCHES[n.sw].label) || 'Switch', `${fmt(n.ports || 0)} ports`,
    `${n.batteryHrs || 0} h batteries`, n.generator ? 'generator' : 'no generator'];
  const l2 = [];
  if (n.modems > 0) l2.push(`${fmt(n.modems)} modems`);
  if (n.dslPorts > 0) l2.push(`${fmt(n.dslPorts)} DSL ports`);
  if (n.olt) l2.push(`${(PON[n.olt.tech] && PON[n.olt.tech].label) || n.olt.tech} OLT`);
  else if (fiber) l2.push('fiber trunk');
  if (n.colo > 0) l2.push(`${n.colo} colo cage${n.colo > 1 ? 's' : ''}`);
  if (n.powerTier > 0) l2.push((POWER_TIERS[n.powerTier] && POWER_TIERS[n.powerTier].label) || 'loop boost');
  if (n.seismic) l2.push('seismic bracing');
  if (n.shake) l2.push('quake sensor');
  return [l1.join(' · '), l2.join(' · ')];
}

// ---------------------------------------------------------------- main entry
export function openInterior(nodeId, containerEl, sim) {
  let closed = false, raf = 0;
  const getNode = () => (sim.nodeById && sim.nodeById.get ? sim.nodeById.get(nodeId) : null) || (sim.state && sim.state.nodes ? sim.state.nodes.find(n => n.id === nodeId) : null);

  // --- DOM
  if (getComputedStyle(containerEl).position === 'static') containerEl.style.position = 'relative';
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block;touch-action:none;cursor:grab;outline:none;';
  containerEl.appendChild(canvas);
  const legend = document.createElement('div');
  legend.style.cssText = 'position:absolute;left:8px;bottom:8px;max-width:calc(100% - 16px);padding:4px 8px;border-radius:4px;' +
    'background:rgba(18,16,22,0.72);color:#efe8dc;font:11px/1.45 system-ui,sans-serif;pointer-events:none;';
  containerEl.appendChild(legend);
  const hint = document.createElement('div');
  hint.style.cssText = 'position:absolute;right:8px;top:6px;color:rgba(255,255,255,0.55);font:10px system-ui,sans-serif;pointer-events:none;transition:opacity 1s;';
  hint.textContent = 'drag to rotate · wheel to zoom';
  containerEl.appendChild(hint);
  const hintTimer = setTimeout(() => { hint.style.opacity = '0'; }, 5000);

  // --- renderer, scene, camera
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  const scene = new THREE.Scene();
  const bgTex = canvasTex(4, 256, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, '#463a52'); gr.addColorStop(0.6, '#2a2430'); gr.addColorStop(1, '#16131a');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
  }, false);
  scene.background = bgTex;
  const camera = new THREE.PerspectiveCamera(34, 1.5, 0.5, 200);

  // lights
  const hemi = new THREE.HemisphereLight(0xfff0dc, 0x4a3a30, 1.1);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xffe2b8, 2.0);
  key.position.set(9, 16, 12); key.target.position.set(1.5, 0, -1);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 60 });
  key.shadow.bias = -0.0008; key.shadow.normalBias = 0.02;
  scene.add(key, key.target);
  const fill = new THREE.DirectionalLight(0xbfd4ff, 0.45);
  fill.position.set(-10, 8, 14);
  scene.add(fill);
  const baseLight = new THREE.PointLight(0xffd9a0, 14, 14, 1.6);
  baseLight.position.set(-1.0, -0.8, 2.6);
  scene.add(baseLight);
  const alarmLight = new THREE.PointLight(0xff2010, 0, 16, 1.4);
  alarmLight.position.set(1.4, 2.4, -3.2);
  scene.add(alarmLight);

  // --- shared geometry & materials (disposed on close)
  const geoBox = new THREE.BoxGeometry(1, 1, 1);
  const geoCyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 14);
  const geoBall = new THREE.IcosahedronGeometry(0.5, 1);
  const geoPlane = new THREE.PlaneGeometry(1, 1);
  const matStd = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0.08 });
  const matFlat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.0, flatShading: true });
  const matAnim = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.55 });
  const matCell = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.0, emissive: 0x000000 });
  const matLed = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const matCopper = new THREE.MeshStandardMaterial({ color: COL.copper, roughness: 0.5, metalness: 0.3, emissive: 0x3a1800 });
  const matFiber = new THREE.MeshStandardMaterial({ color: COL.fiber, roughness: 0.4, emissive: COL.fiber, emissiveIntensity: 0.55 });
  const matPuff = new THREE.MeshStandardMaterial({ color: 0x8a8a8a, roughness: 1, transparent: true, opacity: 0.55, depthWrite: false });
  const chainTex = canvasTex(64, 64, (g, w, h) => {
    g.clearRect(0, 0, w, h); g.strokeStyle = '#ffffff'; g.lineWidth = 7;
    g.beginPath(); g.moveTo(0, 0); g.lineTo(w, h); g.moveTo(w, 0); g.lineTo(0, h); g.stroke();
    g.beginPath(); g.moveTo(-w / 2, h / 2); g.lineTo(0, 0); g.moveTo(w / 2, -h / 2); g.stroke();
  });
  chainTex.repeat.set(7, 10);
  const matChain = new THREE.MeshStandardMaterial({ color: 0xc9ced3, map: chainTex, alphaTest: 0.45, side: THREE.DoubleSide, metalness: 0.5, roughness: 0.45 });
  const floorTex = canvasTex(256, 256, (g, w, h) => {
    const t = w / 4;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      g.fillStyle = (x + y) % 2 ? '#d8cdb4' : '#cbbfa4'; g.fillRect(x * t, y * t, t, t);
      for (let k = 0; k < 40; k++) { g.fillStyle = Math.random() < 0.5 ? 'rgba(90,70,50,0.18)' : 'rgba(255,255,255,0.18)'; g.fillRect(x * t + Math.random() * t, y * t + Math.random() * t, 2, 2); }
    }
    g.strokeStyle = 'rgba(80,70,55,0.35)'; g.lineWidth = 2;
    for (let i = 0; i <= 4; i++) { g.beginPath(); g.moveTo(i * t, 0); g.lineTo(i * t, h); g.moveTo(0, i * t); g.lineTo(w, i * t); g.stroke(); }
  });
  const wallTex = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#e2d7bf'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#c2b497'; g.lineWidth = 4;
    const rh = h / 4;
    for (let r = 0; r < 4; r++) {
      g.beginPath(); g.moveTo(0, r * rh); g.lineTo(w, r * rh); g.stroke();
      const off = r % 2 ? w / 4 : 0;
      for (let c = 0; c < 3; c++) { const x = off + c * w / 2; g.beginPath(); g.moveTo(x % w, r * rh); g.lineTo(x % w, (r + 1) * rh); g.stroke(); }
    }
    for (let k = 0; k < 500; k++) { g.fillStyle = 'rgba(120,100,70,0.12)'; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
  });
  const matWall = new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.92 });
  const matFloor = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.7 });
  // walls: back + left (full height incl. basement) and the basement's right wall, one merged geometry
  const wallParts = [
    worldUVBox(12.2, WALL_H - BASE_Y, 0.2, 1.1).translate(-0.1, (WALL_H + BASE_Y) / 2, BZ0 - 0.1),
    worldUVBox(0.2, WALL_H - BASE_Y, BZ1 - BZ0 + 0.2, 1.1).translate(BX0 - 0.1, (WALL_H + BASE_Y) / 2, (BZ0 + BZ1) / 2 - 0.1),
    worldUVBox(0.2, -0.2 - BASE_Y, BZ1 - BZ0, 1.1).translate(5.9, (BASE_Y - 0.2) / 2, (BZ0 + BZ1) / 2),
  ];
  const geoWalls = mergeGeometries(wallParts); wallParts.forEach(g => g.dispose());
  const walls = new THREE.Mesh(geoWalls, matWall); walls.receiveShadow = true; walls.castShadow = true;
  scene.add(walls);
  const geoFloor = new THREE.PlaneGeometry(BX1 - BX0, BZ1 - BZ0).rotateX(-Math.PI / 2);
  { const uv = geoFloor.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (BX1 - BX0) / 2, uv.getY(i) * (BZ1 - BZ0) / 2); }
  const floor = new THREE.Mesh(geoFloor, matFloor);
  floor.position.set((BX0 + BX1) / 2, 0, (BZ0 + BZ1) / 2); floor.receiveShadow = true;
  scene.add(floor);
  const shared = [geoBox, geoCyl, geoBall, geoPlane, geoWalls, geoFloor, matStd, matFlat, matAnim, matCell, matLed, matCopper, matFiber, matPuff, matChain, matWall, matFloor, chainTex, floorTex, wallTex, bgTex];

  // --- per-build state
  let D = null; // { group, disposables, leds, ledMesh, anim, animMesh, genMesh, genCylMesh, puffMesh, water, ... }
  let lastHash = '', lastFiberCheck = -1, fiber = false;

  const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), qx = new THREE.Quaternion(), ident = new THREE.Quaternion(), tmpC = new THREE.Color();
  function instanced(geo, mat, items, cast, receive, dynamic) {
    if (!items || !items.length) return null;
    const m = new THREE.InstancedMesh(geo, mat, items.length);
    items.forEach((it, i) => {
      tmpM.compose(it.p, it.q || ident, it.s);
      if (it.xf) tmpM.premultiply(it.xf);
      m.setMatrixAt(i, tmpM);
      m.setColorAt(i, tmpC.setHex(it.c));
    });
    if (dynamic) m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.castShadow = cast; m.receiveShadow = receive; m.frustumCulled = false;
    return m;
  }

  function disposeBuild() {
    if (!D) return;
    scene.remove(D.group);
    D.group.traverse(o => { if (o.isInstancedMesh) o.dispose(); });
    for (const d of D.disposables) d.dispose();
    D = null;
  }

  function build(n) {
    disposeBuild();
    const ctx = {
      node: n, id: n.id | 0, sw: n.sw || 'sxs', ports: n.ports || 0, modems: n.modems || 0, dsl: n.dslPorts || 0, olt: n.olt || null,
      colo: n.colo || 0, seismic: !!n.seismic, shake: !!n.shake, batteryHrs: n.batteryHrs || 0, generator: !!n.generator,
      powerTier: n.powerTier || 0, fiber, quake: /quake/i.test(n.out || ''),
    };
    ctx.ponColor = n.olt ? ((PON[n.olt.tech] && PON[n.olt.tech].color) || PON_COLORS[n.olt.tech] || COL.fiber) : COL.fiber;
    const b = makeBuilder(1234 + (n.id | 0) * 7919);
    buildShell(b, ctx);
    buildMDF(b, ctx);
    const hasData = ctx.modems > 0 || ctx.dsl > 0 || !!ctx.olt;
    const zone = { x0: -5.05, x1: hasData ? 2.35 : 5.55, z0: -3.95, z1: ctx.colo > 0 ? 2.3 : 4.0 };
    if (ctx.sw === 'xbar') buildXbar(b, ctx, zone);
    else if (ctx.sw === 'digital') buildDigital(b, ctx, zone);
    else if (ctx.sw === 'soft') buildSoft(b, ctx, zone);
    else buildSxS(b, ctx, zone);
    if (hasData) buildData(b, ctx, { x0: 2.75, x1: 5.75, z0: -3.95, z1: 4.0 });
    if (ctx.colo > 0) buildColo(b, ctx);
    if (ctx.shake) buildShake(b);
    buildBasement(b, ctx);
    buildYard(b, ctx);
    if (n.constructing) { // crates & a ladder while the CO is being built
      for (let k = 0; k < 5; k++) b.mm('box', 3.2 + k * 0.5, 0, 2.6 + (k % 2) * 0.5, 3.6 + k * 0.5, 0.4, 3.0 + (k % 2) * 0.5, 0xa77b4a);
    }

    const group = new THREE.Group();
    const disposables = [];
    const L = b.L;
    const add = (m) => { if (m) group.add(m); return m; };
    add(instanced(geoBox, matStd, L.box, true, true));
    add(instanced(geoCyl, matStd, L.cyl, true, true));
    add(instanced(geoBall, matFlat, L.ball, true, true));
    const cellMesh = add(instanced(geoBox, matCell, L.cell, true, true));
    const animMesh = add(instanced(geoBox, matAnim, L.anim, false, true, true));
    const ledMesh = add(instanced(geoBox, matLed, L.led, false, false));
    add(instanced(geoPlane, matChain, L.chain, false, true));
    let genGroup = null;
    if (L.gen) {
      genGroup = new THREE.Group();
      const gm = instanced(geoBox, matStd, L.gen, true, true); if (gm) genGroup.add(gm);
      const gc = instanced(geoCyl, matStd, L.genCyl, true, true); if (gc) genGroup.add(gc);
      group.add(genGroup);
    }
    // jumpers (copper) and cords (fiber), merged tubes
    if (b.jumpers.length) {
      const gs = b.jumpers.map(p => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(p), 10, 0.022, 4, false));
      const g = mergeGeometries(gs); gs.forEach(x => x.dispose());
      const m = new THREE.Mesh(g, matCopper); m.castShadow = true; group.add(m); disposables.push(g);
    }
    const cordGeos = [];
    for (const c of b.cords) {
      if (c === 'coil') { // slack loop in the fiber vault
        for (let k = 0; k < 3; k++) cordGeos.push(new THREE.TorusGeometry(0.26 + k * 0.06, 0.03, 4, 20).translate(8.4, -0.85, BZ1 + 0.05));
      } else cordGeos.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(c), 12, 0.014, 4, false));
    }
    if (cordGeos.length) {
      const g = mergeGeometries(cordGeos); cordGeos.forEach(x => x.dispose());
      group.add(new THREE.Mesh(g, matFiber)); disposables.push(g);
    }
    // sign with the CO's name on the back wall
    const signTex = canvasTex(512, 64, (g, w, h) => {
      g.fillStyle = '#2b3d5c'; g.fillRect(0, 0, w, h);
      g.strokeStyle = '#d9c9a0'; g.lineWidth = 4; g.strokeRect(4, 4, w - 8, h - 8);
      g.fillStyle = '#f2e6c8'; g.font = 'bold 34px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(String(n.name || 'Central Office').toUpperCase(), w / 2, h / 2 + 2);
    }, false);
    const signMat = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.6 });
    const sign = new THREE.Mesh(geoPlane, signMat);
    sign.scale.set(3.6, 0.45, 1); sign.position.set(-2.2, 2.68, BZ0 + 0.012);
    group.add(sign); disposables.push(signTex, signMat);
    // exhaust puffs
    let puffMesh = null;
    if (ctx.generator) {
      puffMesh = new THREE.InstancedMesh(geoBall, matPuff, 6);
      puffMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); puffMesh.frustumCulled = false; puffMesh.visible = false;
      group.add(puffMesh);
    }
    // flood water in the basement
    let water = null;
    if (/flood/i.test(n.out || '')) {
      const wm = new THREE.MeshStandardMaterial({ color: 0x3d6f8f, transparent: true, opacity: 0.6, roughness: 0.15, metalness: 0.2 });
      water = new THREE.Mesh(geoBox, wm);
      water.scale.set(11.8, 0.7, BZ1 - BZ0); water.position.set(-0.1, BASE_Y + 0.35, (BZ0 + BZ1) / 2);
      group.add(water); disposables.push(wm);
    }
    scene.add(group);

    // LED animation tables
    const leds = L.led || [];
    const ledBase = new Float32Array(leds.length * 3);
    leds.forEach((it, i) => { tmpC.setHex(it.c); ledBase[i * 3] = tmpC.r; ledBase[i * 3 + 1] = tmpC.g; ledBase[i * 3 + 2] = tmpC.b; });
    // animated parts: wipers translate along local up; bars rotate about x
    const anim = (L.anim || []).map(it => {
      const up = new THREE.Vector3(0, 1, 0); if (it.xf) up.transformDirection(it.xf);
      const p = it.p.clone(); if (it.xf) p.applyMatrix4(it.xf);
      return { ...it, wp: p, up };
    });
    D = { group, disposables, leds, ledBase, ledMesh, anim, animMesh, cellMesh, genGroup, puffMesh, water };
    const [a, c] = legendLines(n, fiber);
    legendBase = `<div>${esc(a)}</div>` + (c ? `<div style="opacity:.8">${esc(c)}</div>` : '') + (n.constructing ? '<div style="color:#ffc93c">Under construction</div>' : '');
    lastStatus = null;
  }
  let legendBase = '', lastStatus = null;
  const esc = (s) => String(s).replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));

  // --- camera controls (custom orbit: drag rotate, wheel zoom, idle auto-rotate)
  const target = new THREE.Vector3(2.2, -0.2, 0.2);
  const TH_MIN = -0.75, TH_MAX = 1.35, PH_MIN = 0.35, PH_MAX = 1.45;
  let theta = 0.38, phi = 1.04, radius = 24, idle = 0, autoDir = 1, dragging = false, px = 0, py = 0;
  const onDown = (e) => { dragging = true; px = e.clientX; py = e.clientY; idle = 0; canvas.style.cursor = 'grabbing'; try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ } };
  const onMove = (e) => {
    if (!dragging) return;
    theta = clamp(theta - (e.clientX - px) * 0.008, TH_MIN, TH_MAX);
    phi = clamp(phi - (e.clientY - py) * 0.006, PH_MIN, PH_MAX);
    px = e.clientX; py = e.clientY; idle = 0;
  };
  const onUp = (e) => { dragging = false; canvas.style.cursor = 'grab'; try { canvas.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ } };
  const onWheel = (e) => { e.preventDefault(); radius = clamp(radius * Math.exp(e.deltaY * 0.0012), 9, 38); idle = 0; };
  const onDbl = () => { theta = 0.38; phi = 1.04; radius = 24; };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('dblclick', onDbl);

  // --- sizing
  let W = 0, H = 0;
  function resize() {
    const w = Math.max(1, containerEl.clientWidth | 0), h = Math.max(1, containerEl.clientHeight | 0);
    if (w === W && h === H) return;
    W = w; H = h;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // keep the whole diorama in view on narrow containers
    camera.fov = w / h < 1.3 ? 34 * clamp(1.3 / (w / h), 1, 1.6) : 34;
    camera.updateProjectionMatrix();
  }
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(containerEl);
  resize();

  // --- per-frame
  let t = 0, last = performance.now();
  const e3 = new THREE.Vector3();
  function frame(now) {
    if (closed) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000); last = now; t += dt;
    resize();
    const n = getNode();
    if (n) {
      if (t - lastFiberCheck > 0.5 || lastFiberCheck < 0) { fiber = hasFiber(sim, n); lastFiberCheck = t; }
      const h = nodeHash(n, fiber);
      if (h !== lastHash) { lastHash = h; build(n); }
    } else if (!D) { legend.textContent = 'Central Office not found'; }
    if (D) animate(n, dt);
    // camera
    idle += dt;
    if (!dragging && idle > 3) {
      theta += autoDir * dt * 0.07;
      if (theta > 1.0) autoDir = -1; else if (theta < -0.3) autoDir = 1;
    }
    camera.position.set(target.x + radius * Math.sin(phi) * Math.sin(theta), target.y + radius * Math.cos(phi), target.z + radius * Math.sin(phi) * Math.cos(theta));
    camera.lookAt(target);
    if (W > 1 && H > 1) renderer.render(scene, camera);
  }

  function animate(n, dt) {
    const out = !!(n && n.out), onBatt = !!(n && n.onBattery);
    const G = sim.state || {};
    const yr = G.time ? G.time.year : 0;
    const gridDown = !!(n && (G.powerOut || []).some(p => n.x >= p.x0 && n.x <= p.x1 && n.y >= p.y0 && n.y <= p.y1 && yr < p.until));
    const genRun = !!(n && n.generator && gridDown);
    const ld = (n && n._load) || {};
    const busy = out ? 0 : clamp(0.3 + (ld.voiceUtil != null ? ld.voiceUtil : 0.45), 0, 1);
    const act = out ? 0.05 : clamp(0.35 + (ld.dataUtil != null ? ld.dataUtil : 0.4) * 0.6, 0, 1);
    const alarmOn = frac(t * 1.6) < 0.5;

    // lighting
    const dim = onBatt ? 0.45 : out ? 0.55 : 1;
    hemi.intensity = 1.1 * dim; key.intensity = 2.0 * dim; fill.intensity = 0.45 * dim;
    hemi.color.setHex(out ? 0xff9a88 : onBatt ? 0xd8e0ff : 0xfff0dc);
    key.color.setHex(out ? 0xffb0a0 : onBatt ? 0xd0d8ff : 0xffe2b8);
    baseLight.intensity = (onBatt ? 4 : 14) * (out ? 0.6 : 1);
    alarmLight.intensity = out ? (0.5 + 0.5 * Math.sin(t * 10)) * 60 : 0;
    alarmLight.color.setHex(0xff2010);
    matCell.emissive.setRGB(onBatt ? 1.0 : 0, onBatt ? 0.6 : 0, onBatt ? 0.15 : 0);
    matCell.emissiveIntensity = onBatt ? 0.7 + 0.35 * Math.sin(t * 3) : 0;

    // LEDs
    const { leds, ledBase, ledMesh } = D;
    if (ledMesh) {
      const arr = ledMesh.instanceColor.array;
      const tick = Math.floor(t * 8);
      for (let i = 0; i < leds.length; i++) {
        const L = leds[i]; let k = 1, r = ledBase[i * 3], g = ledBase[i * 3 + 1], bb = ledBase[i * 3 + 2];
        switch (L.mode) {
          case 1: k = frac(t * L.rate + L.ph) < 0.5 ? 1 : 0.1; break;
          case 2: k = hash01(Math.floor(t * L.rate) + L.seed) < act ? 1 : 0.12; break;
          case 3: k = hash01(Math.floor(t * L.rate) * 1.37 + L.seed) < 0.12 * busy ? 1.8 : 0.03; break;
          case 4: k = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin((t * L.rate + L.ph) * 6.283)); break;
          case 5: k = out ? (alarmOn ? 2.2 : 0.12) : 0.12; break;
          case 6: k = onBatt ? (frac(t * L.rate) < 0.5 ? 2 : 0.1) : 0.06; break;
          case 7: k = 0.85 + 0.15 * hash01(tick + L.seed); if (out) k *= 0.5; break;
          case 8: k = out ? (alarmOn ? 0.25 : 0.12) : onBatt ? 0.45 : 1; if (out) { r = 1; g = 0.25; bb = 0.2; } break;
          default: k = 1;
        }
        if (out && L.eq && (L.seed % 4) === 0) { r = 1; g = 0.08; bb = 0.05; k = alarmOn ? 1.4 : 0.1; }
        arr[i * 3] = r * k; arr[i * 3 + 1] = g * k; arr[i * 3 + 2] = bb * k;
      }
      ledMesh.instanceColor.needsUpdate = true;
    }
    // stepper wipers / crossbar select bars
    const { anim, animMesh } = D;
    if (animMesh) {
      const a = animMesh.instanceMatrix.array;
      let dirty = false;
      for (let i = 0; i < anim.length; i++) {
        const it = anim[i];
        if (it.kind === 'wiper') {
          const cyc = t / it.period + it.ph, ci = Math.floor(cyc), u = cyc - ci;
          let lvl = 0;
          if (hash01(ci * 3.1 + it.seed) < busy) lvl = u < 0.35 ? Math.floor(u / 0.35 * (it.maxL + 1)) : u < 0.85 ? it.maxL : 0;
          const dy = lvl * it.step;
          a[i * 16 + 12] = it.wp.x + it.up.x * dy; a[i * 16 + 13] = it.wp.y + it.up.y * dy; a[i * 16 + 14] = it.wp.z + it.up.z * dy;
          dirty = true;
        } else {
          const s = hash01(Math.floor(t * it.rate + it.ph) * 2.3 + it.seed);
          const ang = s < busy * 0.25 ? 0.45 : s > 1 - busy * 0.25 ? -0.45 : 0;
          if (ang !== it.last) {
            it.last = ang;
            qx.setFromAxisAngle(e3.set(1, 0, 0), ang);
            tmpQ.copy(it.q || ident).multiply(qx);
            tmpM.compose(it.p, tmpQ, it.s); if (it.xf) tmpM.premultiply(it.xf);
            animMesh.setMatrixAt(i, tmpM); dirty = true;
          }
        }
      }
      if (dirty) animMesh.instanceMatrix.needsUpdate = true;
    }
    // generator rumble + exhaust
    if (D.genGroup) D.genGroup.position.set(genRun ? Math.sin(t * 61) * 0.012 : 0, genRun ? Math.abs(Math.sin(t * 47)) * 0.01 : 0, 0);
    if (D.puffMesh) {
      D.puffMesh.visible = genRun;
      if (genRun) {
        for (let k = 0; k < 6; k++) {
          const u = frac(t * 0.45 + k / 6), s = 0.18 + u * 0.55;
          tmpM.compose(e3.set(9.9 + u * 0.6, 2.65 + u * 1.6, -2.6 - u * 0.3), ident, new THREE.Vector3(s, s, s));
          D.puffMesh.setMatrixAt(k, tmpM);
        }
        D.puffMesh.instanceMatrix.needsUpdate = true;
      }
    }
    if (D.water) D.water.position.y = BASE_Y + 0.35 + Math.sin(t * 1.3) * 0.015;
    // legend status line
    const status = n ? (n.out ? `<div style="color:#ff7a6a;font-weight:600">ALARM: ${esc(n.out)}</div>`
      : onBatt ? '<div style="color:#ffc93c">Grid down: running on batteries</div>'
        : genRun ? '<div style="color:#ffc93c">Grid down: generator running</div>' : '') : '';
    if (status !== lastStatus) { lastStatus = status; legend.innerHTML = legendBase + status; }
  }

  raf = requestAnimationFrame(frame);

  function close() {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(raf);
    clearTimeout(hintTimer);
    if (ro) ro.disconnect();
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointercancel', onUp);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('dblclick', onDbl);
    disposeBuild();
    for (const d of shared) d.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove(); legend.remove(); hint.remove();
  }
  return { close, stats: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }) };
}
