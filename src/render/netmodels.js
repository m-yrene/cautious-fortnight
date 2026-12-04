// Network node models (CO, hub, cabinets, cell towers, poles) and trees.
import { GB, K, seeded } from './geo.js';
import { lin } from './materials.js';

export function coModel() {
  const b = new GB(), w = new GB(), r = seeded(77);
  const H = 1.05;
  b.flat(-0.98, -0.98, 0.98, 0.98, 0.012, K.concrete);
  // main exchange block (brick), darker plinth
  b.box(-0.84, -0.3, -0.84, 0.58, H, 0.5, K.brick, 0, lin(0x8e8c86), 0);
  b.box(-0.86, -0.3, -0.86, 0.6, 0.14, 0.52, K.brickDark, 0);
  b.parapet(-0.87, -0.87, 0.61, 0.53, H, 0.06, 0.04, K.concreteCO, 0); // coping
  // entrance canopy + door
  b.box(-0.33, 0.22, 0.5, 0.07, 0.26, 0.66, K.concreteCO, 0);
  b.quad([-0.23, 0, 0.502], [-0.03, 0, 0.502], [-0.03, 0.2, 0.502], [-0.23, 0.2, 0.502], K.dark, 0, [0, 0, 1]);
  // loading dock door on east
  b.quad([0.582, 0, -0.5], [0.582, 0, -0.2], [0.582, 0.3, -0.2], [0.582, 0.3, -0.5], lin(0x9a9a94), 0, [1, 0, 0]);
  // rooftop HVAC + cable vault hatch + whip antenna
  b.box(-0.6, H + 0.06, -0.6, -0.25, H + 0.22, -0.3, K.hvac, 0);
  b.box(-0.1, H + 0.06, -0.6, 0.25, H + 0.22, -0.3, K.hvac, 0);
  b.cyl(-0.42, -0.45, 0.07, 0.07, H + 0.22, H + 0.26, 6, K.metalDark, 0);
  b.cyl(0.08, -0.45, 0.07, 0.07, H + 0.22, H + 0.26, 6, K.metalDark, 0);
  b.box(0.25, H + 0.06, 0.0, 0.5, H + 0.14, 0.3, K.metal, 0);
  b.cyl(0.45, -0.6, 0.015, 0.01, H + 0.06, H + 0.7, 4, K.metal, 0);
  // signature narrow vertical windows (exchange buildings have few windows)
  w.windows(-0.84, 0.3, -0.84, 0.58, H - 0.1, 0.5, 's', 2, 6, K.glass, 0.35, 0.7, r);
  w.windows(-0.84, 0.3, -0.84, 0.58, H - 0.1, 0.5, 'w', 2, 6, K.glass, 0.35, 0.7, r);
  w.windows(-0.84, 0.3, -0.84, 0.58, H - 0.1, 0.5, 'n', 2, 6, K.glass, 0.35, 0.7, r);
  w.windows(-0.84, 0.55, -0.84, 0.58, H - 0.1, 0.5, 'e', 1, 6, K.glass, 0.35, 0.7, r);
  return { body: b, win: w };
}

export function generatorModel() {
  const b = new GB();
  b.box(-0.22, 0, -0.12, 0.22, 0.03, 0.12, K.concrete, 0);
  b.box(-0.2, 0.03, -0.1, 0.2, 0.2, 0.1, lin(0x4f6b4a), 0);
  b.box(-0.2, 0.2, -0.1, 0.2, 0.22, 0.1, lin(0x3d5338), 0);
  b.cyl(0.12, 0, 0.018, 0.018, 0.22, 0.34, 5, K.metalDark, 0);
  b.quad([-0.16, 0.06, 0.102], [0.02, 0.06, 0.102], [0.02, 0.16, 0.102], [-0.16, 0.16, 0.102], K.dark, 0, [0, 0, 1]);
  return b;
}

export function hubModel() {
  const b = new GB(), w = new GB(), r = seeded(88);
  const H = 1.25;
  b.flat(-0.98, -0.98, 0.98, 0.98, 0.012, K.concrete);
  // brutalist toll building (windowless concrete with vertical fins)
  b.box(-0.9, -0.3, -0.2, 0.9, H, 0.7, lin(0xcfc8b6), 0, lin(0x9c9a94), 0);
  for (let i = 0; i < 9; i++) b.box(-0.88 + i * 0.22, 0, 0.7, -0.84 + i * 0.22, H, 0.76, lin(0xbab3a2), 0);
  b.box(-0.92, H, -0.22, 0.92, H + 0.08, 0.78, lin(0xb8b1a0), 0);
  w.windows(-0.9, 0.2, -0.2, 0.9, 0.5, 0.7, 's', 1, 8, K.glass, 0.5, 0.8, r);
  w.windows(-0.9, 0.2, -0.2, 0.9, H - 0.1, 0.7, 'e', 3, 3, K.glass, 0.3, 0.6, r);
  // microwave relay tower behind (north): tapered 4-leg lattice
  const tx = 0.35, tz = -0.6, base = 0.32, top = 0.12, TH = 3.6;
  const st = lin(0xb0b4b8), red = lin(0xc4402e);
  const legs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [sx, sz] of legs) {
    const a = [tx + sx * base, 0, tz + sz * base], c = [tx + sx * top, TH, tz + sz * top];
    const t = 0.02;
    b.quad([a[0] - t, 0, a[2]], [a[0] + t, 0, a[2]], [c[0] + t, TH, c[2]], [c[0] - t, TH, c[2]], st, 0, [sx, 0, sz]);
    b.quad([a[0], 0, a[2] - t], [a[0], 0, a[2] + t], [c[0], TH, c[2] + t], [c[0], TH, c[2] - t], st, 0, [sx, 0, sz]);
  }
  // cross braces (horizontal rings) alternating red/white bands near top
  for (let k = 1; k <= 6; k++) {
    const y = TH * k / 6, s = base + (top - base) * k / 6;
    const col = k >= 5 ? red : st;
    b.box(tx - s, y - 0.02, tz - s, tx + s, y + 0.02, tz - s + 0.03, col, 0);
    b.box(tx - s, y - 0.02, tz + s - 0.03, tx + s, y + 0.02, tz + s, col, 0);
    b.box(tx - s, y - 0.02, tz - s, tx - s + 0.03, y + 0.02, tz + s, col, 0);
    b.box(tx + s - 0.03, y - 0.02, tz - s, tx + s, y + 0.02, tz + s, col, 0);
  }
  // platform + classic horn-reflector antennas pointing out in 4 directions
  b.box(tx - 0.24, TH, tz - 0.24, tx + 0.24, TH + 0.04, tz + 0.24, K.metalDark, 0);
  const horn = lin(0xe8e6de);
  const horns = [[0, 1], [1, 0], [0, -1], [-1, 0]];
  horns.forEach(([dx, dz], i) => {
    const y0 = TH + 0.04 + (i % 2) * 0.05;
    const cx = tx + dx * 0.12, cz = tz + dz * 0.12;
    // tapered horn body (vertical), with an angled aperture face pointing out
    b.cyl(cx, cz, 0.045, 0.09, y0, y0 + 0.42, 4, horn, 0, true, horn);
    const ax = cx + dx * 0.095, az = cz + dz * 0.095, px = -dz * 0.09, pz = dx * 0.09;
    b.quad([ax + px, y0 + 0.28, az + pz], [ax - px, y0 + 0.28, az - pz], [ax - px, y0 + 0.44, az - pz], [ax + px, y0 + 0.44, az + pz], lin(0x55585c), 0, [dx, 0, dz]);
  });
  // drum dish
  b.cyl(tx, tz, 0.11, 0.11, TH + 0.55, TH + 0.62, 8, horn, 0);
  b.cyl(tx, tz, 0.01, 0.006, TH + 0.62, TH + 0.95, 4, red, 0);
  return { body: b, win: w };
}

export function cabinetModel(kind) {
  const b = new GB();
  b.flat(-0.2, -0.16, 0.2, 0.16, 0.012, K.concrete);
  if (kind === 'sai') {
    const c = lin(0x6f7a3e);
    b.box(-0.14, 0, -0.08, 0.14, 0.3, 0.08, c, 0, lin(0x5e6834), 0);
    b.quad([-0.001, 0.02, 0.082], [0.003, 0.02, 0.082], [0.003, 0.28, 0.082], [-0.001, 0.28, 0.082], lin(0x4a522a), 0, [0, 0, 1]);
  } else if (kind === 'dlc') {
    const c = lin(0xd9cdb0);
    b.flat(-0.24, -0.16, 0.24, 0.16, 0.012, K.concrete);
    b.box(-0.2, 0, -0.1, 0.2, 0.34, 0.1, c, 0, lin(0xc4b89a), 0);
    for (let i = 0; i < 4; i++) b.quad([-0.16, 0.06 + i * 0.05, 0.102], [0.16, 0.06 + i * 0.05, 0.102], [0.16, 0.08 + i * 0.05, 0.102], [-0.16, 0.08 + i * 0.05, 0.102], lin(0x8a8070), 0, [0, 0, 1]);
    b.box(0.2, 0, -0.06, 0.24, 0.16, 0.06, lin(0x8f8f8a), 0); // power meter
  } else if (kind === 'fttn') {
    const c = lin(0x9aa0a6);
    b.box(-0.17, 0, -0.1, 0.17, 0.36, 0.1, c, 0, lin(0x8a9096), 0);
    b.cyl(0.07, 0.102, 0.06, 0.06, 0.16, 0.161, 8, lin(0x3a3e42), 0, false);
    b.quad([0.01, 0.1, 0.103], [0.13, 0.1, 0.103], [0.13, 0.22, 0.103], [0.01, 0.22, 0.103], lin(0x30343a), 0, [0, 0, 1]);
    b.quad([-0.14, 0.05, 0.103], [-0.03, 0.05, 0.103], [-0.03, 0.3, 0.103], [-0.14, 0.3, 0.103], lin(0x7e848a), 0, [0, 0, 1]);
  } else {
    const c = lin(0x2f5a3a);
    b.box(-0.08, 0, -0.08, 0.08, 0.24, 0.08, c, 0, lin(0x274a30), 0);
    b.pyramid(0, 0, 0.08, 0.08, 0.24, 0.04, lin(0x274a30), 0);
  }
  return b;
}

// Cell tower; gen 0 AMPS .. 4 5G — returns one model per style (monopole / lattice)
export function cellTowerModel(lattice) {
  const b = new GB();
  const st = lin(0xa9adb2), pan = lin(0xe9e9e4);
  b.flat(-0.42, -0.42, 0.42, 0.42, 0.01, lin(0xb3aa96));
  // chain-link compound + equipment shelter
  b.box(-0.36, 0, 0.1, -0.06, 0.14, 0.34, lin(0xd8d2c2), 0);
  const H = 2.6;
  if (!lattice) {
    b.cyl(0, 0, 0.05, 0.03, 0, H, 6, st, 0);
  } else {
    const base = 0.22, top = 0.06;
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const t = 0.014;
      b.quad([sx * base - t, 0, sz * base], [sx * base + t, 0, sz * base], [sx * top + t, H, sz * top], [sx * top - t, H, sz * top], st, 0, [sx, 0, sz]);
      b.quad([sx * base, 0, sz * base - t], [sx * base, 0, sz * base + t], [sx * top, H, sz * top + t], [sx * top, H, sz * top - t], st, 0, [sx, 0, sz]);
    }
    for (let k = 1; k <= 5; k++) {
      const y = H * k / 6, s = base + (top - base) * k / 6;
      b.box(-s, y - 0.012, -s, s, y + 0.012, s, st, 0);
    }
  }
  // antenna triangle platform with 3 sectors × panels (scaled per gen via instance)
  b.box(-0.16, H - 0.04, -0.16, 0.16, H, 0.16, st, 0);
  for (let s = 0; s < 3; s++) {
    const a = s / 3 * Math.PI * 2 + 0.3, cx = Math.cos(a) * 0.17, cz = Math.sin(a) * 0.17;
    const px = -Math.sin(a) * 0.05, pz = Math.cos(a) * 0.05, nx = Math.cos(a) * 0.02, nz = Math.sin(a) * 0.02;
    for (const o of [-1, 1]) {
      const ox = cx + px * o, oz = cz + pz * o;
      b.box(ox - 0.03, H - 0.22, oz - 0.03, ox + 0.03, H + 0.12, oz + 0.03, pan, 0);
    }
    b.box(cx - nx - 0.01, H - 0.15, cz - nz - 0.01, cx - nx + 0.01, H + 0.05, cz - nz + 0.01, st, 0);
  }
  b.cyl(0, 0, 0.012, 0.006, H, H + 0.4, 4, lin(0xc4402e), 0);
  return b;
}

// Our own (telephone company) pole: shorter than a power pole, no crossarm, a cable clamp at
// communications height. Rotationally near-symmetric so duplicates at one spot are invisible.
export function poleModel() {
  const b = new GB();
  const wood = lin(0x7a5a3c);
  b.cyl(0, 0, 0.017, 0.012, -0.2, 0.54, 5, wood, 0);
  b.box(-0.016, 0.455, -0.016, 0.016, 0.475, 0.016, lin(0x4a4a48), 0); // strand clamp
  return b;
}

// Power company pole (origin at the foot, crossarm along local x): conductors attach at
// (±0.11, 0.722) on the crossarm and (0, 0.79) on the top pin (see POWER_ATTACH).
export const POWER_ATTACH = [[-0.11, 0.722], [0.11, 0.722], [0, 0.79]];
export function powerPoleModel(xfmr = false) {
  // kept lean (~40 triangles): there is one on every powered street tile
  const b = new GB();
  const wood = lin(0x6c5034), arm = lin(0x7b5c3c), ins = lin(0x9fb3ad);
  b.cyl(0, 0, 0.021, 0.015, -0.2, 0.77, 5, wood, 0, false);
  b.box(-0.13, 0.69, -0.011, 0.13, 0.71, 0.011, arm, 0); // crossarm
  for (const x of [-0.11, 0.11]) b.cyl(x, 0, 0.008, 0.006, 0.71, 0.726, 3, ins, 0, false);
  b.cyl(0, 0, 0.008, 0.005, 0.77, 0.795, 3, ins, 0, false); // top pin
  if (xfmr) {
    const can = lin(0x9aa0a4);
    b.cyl(0, 0.04, 0.032, 0.032, 0.52, 0.63, 6, can, 0, true, lin(0x868c90));
  }
  return b;
}

// Pad-mount transformer (underground-power subdivisions), on a little concrete pad.
export function padMountModel() {
  const b = new GB();
  b.flat(-0.065, -0.05, 0.065, 0.05, 0.008, K.concrete);
  b.box(-0.05, 0, -0.038, 0.05, 0.075, 0.038, lin(0x4e6b4c), 0, lin(0x45603f), 0);
  b.quad([-0.035, 0.012, 0.039], [0.035, 0.012, 0.039], [0.035, 0.06, 0.039], [-0.035, 0.06, 0.039], lin(0x3f573d), 0, [0, 0, 1]);
  return b;
}

// Handhole / splice box lid flush with the sidewalk (underground street cable).
export function handholeModel() {
  const b = new GB();
  b.box(-0.03, -0.01, -0.022, 0.03, 0.012, 0.022, lin(0x5f615e), 0, lin(0x6c6e6a), 0);
  return b;
}

// Telephone pedestal (underground drop): small beige-green post with a domed top.
export function pedestalModel() {
  const b = new GB();
  const c = lin(0xa7ad86);
  b.box(-0.014, 0, -0.014, 0.014, 0.06, 0.014, c, 0);
  b.pyramid(0, 0, 0.014, 0.014, 0.06, 0.014, lin(0x969c74), 0);
  return b;
}

// Survey stake with a flag (planned street cable). White: tinted per instance.
export function stakeModel() {
  const b = new GB();
  const w = lin(0xffffff);
  b.box(-0.008, 0, -0.008, 0.008, 0.22, 0.008, lin(0xe8dcc4), 0);
  b.tri([0.008, 0.22, 0], [0.008, 0.15, 0], [0.1, 0.185, 0], w, 0, [0, 0, 1]);
  b.tri([0.008, 0.22, 0], [0.1, 0.185, 0], [0.008, 0.15, 0], w, 0, [0, 0, -1]);
  return b;
}

// Floating marker over a home that waits for a drop: a pin pointing down (white: tinted per instance).
export function dropMarkerModel() {
  const b = new GB();
  const w = lin(0xffffff), d = lin(0xc8c8c8);
  b.pyramid(0, 0, 0.07, 0.07, 0.13, -0.13, d, 0); // point down
  b.pyramid(0, 0, 0.07, 0.07, 0.13, 0.05, w, 0);
  return b;
}

// Trees: unit size, scaled per instance
export function palmModel() {
  const b = new GB();
  const trunk = lin(0x8b7355), frond = lin(0x4f7a32), frondDark = lin(0x3d6328);
  // slightly curved tall trunk in 3 sections
  const segs = [[0, 0, 0.035], [0.02, 0.5, 0.03], [0.05, 0.95, 0.026], [0.07, 1.35, 0.022]];
  for (let i = 0; i < segs.length - 1; i++) {
    const [x0, y0, r0] = segs[i], [x1, y1, r1] = segs[i + 1];
    for (let k = 0; k < 5; k++) {
      const a0 = k / 5 * Math.PI * 2, a1 = (k + 1) / 5 * Math.PI * 2, am = (a0 + a1) / 2;
      b.quad([x0 + Math.cos(a0) * r0, y0, Math.sin(a0) * r0], [x0 + Math.cos(a1) * r0, y0, Math.sin(a1) * r0],
        [x1 + Math.cos(a1) * r1, y1, Math.sin(a1) * r1], [x1 + Math.cos(a0) * r1, y1, Math.sin(a0) * r1], trunk, 0, [Math.cos(am), 0, Math.sin(am)]);
    }
  }
  // frond crown: 8 drooping leaves
  const cx = 0.07, cy = 1.36;
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * Math.PI * 2 + (i % 2) * 0.2, L = 0.32 + (i % 2) * 0.06;
    const dx = Math.cos(a), dz = Math.sin(a), px = -dz * 0.06, pz = dx * 0.06;
    const m = [cx + dx * L * 0.5, cy + 0.06, dx * L * 0.5], t = [cx + dx * L, cy - 0.14, dz * L];
    m[2] = dz * L * 0.5;
    const col = i % 2 ? frond : frondDark;
    b.tri([cx, cy, 0], [m[0] + px, m[1], m[2] + pz], [m[0] - px, m[1], m[2] - pz], col, 0, [0, 1, 0]);
    b.tri([m[0] + px, m[1], m[2] + pz], t, [m[0] - px, m[1], m[2] - pz], col, 0, [0, 1, 0]);
    // underside so it reads from low angles
    b.tri([cx, cy - 0.005, 0], [m[0] - px, m[1] - 0.005, m[2] - pz], [m[0] + px, m[1] - 0.005, m[2] + pz], frondDark, 0, [0, -1, 0]);
  }
  b.blob(cx, cy, 0, 0.04, 0.04, 0.04, lin(0x6b5a3a), 0, 5, 2);
  return b;
}

export function oakModel() {
  const b = new GB(), r = seeded(9);
  b.cyl(0, 0, 0.03, 0.025, 0, 0.18, 5, lin(0x6b5138), 0);
  b.blob(0, 0.32, 0, 0.2, 0.17, 0.2, lin(0x5c7d3a), 0, 7, 3, r);
  b.blob(0.08, 0.42, 0.04, 0.12, 0.1, 0.12, lin(0x6a8c44), 0, 6, 2, r);
  return b;
}

export function shrubModel() {
  const b = new GB(), r = seeded(19);
  b.blob(0, 0.06, 0, 0.13, 0.09, 0.12, lin(0x77744a), 0, 6, 2, r);
  b.blob(0.07, 0.05, 0.05, 0.08, 0.06, 0.08, lin(0x8a8250), 0, 5, 2, r);
  return b;
}

export function streetLightModel() { return null; }
