// Procedural low-poly models. Origin = footprint centre at ground level, front faces +z (south).
// Each model returns { body: GB, win: GB|null }. Body parts: 0 fixed colour, 1 wall tint, 2 roof/accent tint.
import { GB, K, seeded } from './geo.js';
import { lin } from './materials.js';

const W1 = 1; // wall vertex colour multiplier part

function sfh(shape) {
  const b = new GB(), w = new GB(), r = seeded(11 + shape);
  const wall = K.wall;
  // foundation sink so hills don't show gaps
  if (shape === 0) {
    // ranch with hip roof + attached garage, driveway
    b.box(-0.34, -0.25, -0.26, 0.14, 0.22, 0.1, wall, 1);
    b.hip(-0.34, -0.26, 0.14, 0.1, 0.22, 0.13, wall, 2, 0.04);
    b.box(0.14, -0.25, -0.2, 0.4, 0.2, 0.14, wall, 1);
    b.gable(0.14, -0.2, 0.4, 0.14, 0.2, 0.1, wall, 2, 'z', 0.03);
    b.quad([0.18, 0.0, 0.142], [0.36, 0.0, 0.142], [0.36, 0.16, 0.142], [0.18, 0.16, 0.142], K.garage, 0, [0, 0, 1]);
    b.flat(0.17, 0.14, 0.37, 0.5, 0.012, K.concrete);
    b.quad([-0.14, 0.0, 0.102], [-0.07, 0.0, 0.102], [-0.07, 0.15, 0.102], [-0.14, 0.15, 0.102], K.door, 0, [0, 0, 1]);
    w.windows(-0.34, 0.04, -0.26, -0.14, 0.18, 0.1, 's', 1, 1, K.glass, 0.6, 0.6, r);
    w.windows(-0.06, 0.04, -0.26, 0.14, 0.18, 0.1, 's', 1, 1, K.glass, 0.6, 0.6, r);
    w.windows(-0.34, 0.04, -0.26, 0.14, 0.18, 0.1, 'n', 1, 3, K.glass, 0.5, 0.6, r);
    w.windows(-0.34, 0.04, -0.26, 0.14, 0.18, 0.1, 'w', 1, 2, K.glass, 0.5, 0.6, r);
  } else if (shape === 1) {
    // Spanish revival: L-plan, low clay-tile gables, chimney, arched-ish entry
    b.box(-0.32, -0.25, -0.24, 0.3, 0.24, 0.02, wall, 1);
    b.gable(-0.32, -0.24, 0.3, 0.02, 0.24, 0.09, wall, 2, 'x', 0.035);
    b.box(-0.32, -0.25, 0.02, -0.04, 0.24, 0.2, wall, 1);
    b.gable(-0.32, 0.02, -0.04, 0.2, 0.24, 0.09, wall, 2, 'z', 0.035);
    b.box(0.2, 0.2, -0.2, 0.26, 0.42, -0.13, wall, 1);
    b.quad([0.06, 0.0, 0.022], [0.14, 0.0, 0.022], [0.14, 0.17, 0.022], [0.06, 0.17, 0.022], K.door, 0, [0, 0, 1]);
    b.flat(0.04, 0.02, 0.16, 0.5, 0.012, K.concrete);
    b.flat(0.2, 0.02, 0.4, 0.5, 0.012, K.concrete);
    w.windows(-0.32, 0.05, 0.02, -0.04, 0.2, 0.2, 's', 1, 2, K.glass, 0.5, 0.6, r);
    w.windows(0.14, 0.05, -0.24, 0.3, 0.2, 0.02, 's', 1, 1, K.glass, 0.6, 0.6, r);
    w.windows(-0.32, 0.05, -0.24, 0.3, 0.2, 0.02, 'n', 1, 3, K.glass, 0.45, 0.6, r);
    w.windows(-0.32, 0.05, -0.24, 0.3, 0.2, 0.02, 'e', 1, 1, K.glass, 0.5, 0.6, r);
  } else {
    // long ranch with gable, carport, backyard pool
    b.box(-0.38, -0.25, -0.18, 0.3, 0.2, 0.12, wall, 1);
    b.gable(-0.38, -0.18, 0.3, 0.12, 0.2, 0.12, wall, 2, 'x', 0.045);
    b.box(0.3, -0.25, -0.14, 0.42, 0.18, 0.12, wall, 1);
    b.quad([0.31, 0.0, 0.122], [0.41, 0.0, 0.122], [0.41, 0.15, 0.122], [0.31, 0.15, 0.122], K.garage, 0, [0, 0, 1]);
    b.flat(0.3, 0.12, 0.42, 0.5, 0.012, K.concrete);
    b.flat(-0.3, -0.45, -0.02, -0.26, 0.014, K.deck);
    b.flat(-0.27, -0.42, -0.05, -0.29, 0.02, K.pool);
    b.quad([-0.02, 0.0, 0.122], [0.05, 0.0, 0.122], [0.05, 0.15, 0.122], [-0.02, 0.15, 0.122], K.door, 0, [0, 0, 1]);
    w.windows(-0.38, 0.04, -0.18, -0.04, 0.17, 0.12, 's', 1, 2, K.glass, 0.6, 0.6, r);
    w.windows(0.08, 0.04, -0.18, 0.3, 0.17, 0.12, 's', 1, 1, K.glass, 0.6, 0.6, r);
    w.windows(-0.38, 0.04, -0.18, 0.3, 0.17, 0.12, 'n', 1, 3, K.glass, 0.5, 0.6, r);
  }
  return { body: b, win: w };
}

function rural() {
  const b = new GB(), w = new GB(), r = seeded(5);
  b.box(-0.38, -0.3, -0.12, 0.04, 0.18, 0.16, K.wall, 1);
  b.gable(-0.38, -0.12, 0.04, 0.16, 0.18, 0.1, K.wall, 2, 'x', 0.04);
  b.box(-0.38, 0.0, 0.16, 0.04, 0.012, 0.24, K.wood, 0); // porch
  // barn with gambrel-ish roof
  b.box(0.1, -0.3, -0.4, 0.42, 0.2, -0.04, K.barn, 0);
  b.gable(0.1, -0.4, 0.42, -0.04, 0.2, 0.14, lin(0x6e6a64), 0, 'z', 0.02, K.barn, 0);
  b.quad([0.2, 0.0, -0.035], [0.32, 0.0, -0.035], [0.32, 0.15, -0.035], [0.2, 0.15, -0.035], lin(0xf0ece0), 0, [0, 0, 1]);
  // fence posts
  for (let i = 0; i < 6; i++) b.box(-0.45 + i * 0.18, 0, 0.42, -0.43 + i * 0.18, 0.06, 0.44, K.woodDark, 0);
  b.box(-0.45, 0.035, 0.425, 0.47, 0.05, 0.435, K.woodDark, 0);
  w.windows(-0.38, 0.04, -0.12, 0.04, 0.15, 0.16, 's', 1, 2, K.glass, 0.5, 0.6, r);
  w.windows(-0.38, 0.04, -0.12, 0.04, 0.15, 0.16, 'n', 1, 2, K.glass, 0.5, 0.6, r);
  return { body: b, win: w };
}

function townhome(shape) {
  const b = new GB(), w = new GB(), r = seeded(21 + shape);
  const n = 3, x0 = -0.44, x1 = 0.44, uw = (x1 - x0) / n;
  for (let i = 0; i < n; i++) {
    const a = x0 + i * uw, c = a + uw, off = (i % 2) * 0.04;
    b.box(a, -0.25, -0.26 + off, c, 0.5, 0.18 + off, K.wall, 1);
    if (shape === 0) b.gable(a, -0.26 + off, c, 0.18 + off, 0.5, 0.16, K.wall, 2, 'z', 0.02);
    else { b.hip(a, -0.26 + off, c, 0.18 + off, 0.5, 0.1, K.wall, 2, 0.03); }
    b.quad([a + 0.03, 0, 0.182 + off], [a + 0.09, 0, 0.182 + off], [a + 0.09, 0.15, 0.182 + off], [a + 0.03, 0.15, 0.182 + off], K.door, 0, [0, 0, 1]);
    b.quad([a + 0.12, 0, 0.182 + off], [c - 0.02, 0, 0.182 + off], [c - 0.02, 0.15, 0.182 + off], [a + 0.12, 0.15, 0.182 + off], K.garage, 0, [0, 0, 1]);
    b.flat(a + 0.11, 0.18 + off, c - 0.01, 0.5, 0.012, K.concrete);
    // balcony
    b.box(a + 0.04, 0.27, 0.18 + off, c - 0.04, 0.29, 0.24 + off, K.wall, 2);
    w.windows(a, 0.28, -0.26 + off, c, 0.48, 0.18 + off, 's', 1, 2, K.glass, 0.55, 0.7, r);
    w.windows(a, 0.05, -0.26 + off, c, 0.48, 0.18 + off, 'n', 2, 2, K.glass, 0.5, 0.55, r);
  }
  w.windows(x0, 0.05, -0.26, x1, 0.48, 0.18, 'w', 2, 2, K.glass, 0.4, 0.55, r);
  w.windows(x0, 0.05, -0.22, x1, 0.48, 0.22, 'e', 2, 2, K.glass, 0.4, 0.55, r);
  return { body: b, win: w };
}

function apartment(shape) {
  const b = new GB(), w = new GB(), r = seeded(31 + shape);
  const H = 0.84, fl = 3;
  if (shape === 0) {
    // U-shaped courtyard block with pool
    const bars = [[-0.86, -0.86, 0.86, -0.36], [-0.86, -0.36, -0.42, 0.62], [0.42, -0.36, 0.86, 0.62]];
    for (const [a, c, d, e] of bars) {
      b.box(a, -0.3, c, d, H, e, K.wall, 1);
      b.hip(a, c, d, e, H, 0.16, K.wall, 2, 0.04);
    }
    b.flat(-0.42, -0.36, 0.42, 0.62, 0.012, K.deck);
    b.flat(-0.26, -0.2, 0.26, 0.3, 0.02, K.pool);
    b.box(-0.44, 0, 0.6, 0.44, 0.08, 0.64, K.wall, 1); // low courtyard wall
    // palms in planters are trees elsewhere; add stair towers
    w.windows(-0.86, 0.04, -0.86, 0.86, H - 0.04, -0.36, 'n', fl, 8, K.glass, 0.5, 0.5, r);
    w.windows(-0.42, 0.04, -0.86, 0.42, H - 0.04, -0.36, 's', fl, 4, K.glass, 0.5, 0.5, r);
    w.windows(-0.86, 0.04, -0.36, -0.42, H - 0.04, 0.62, 'w', fl, 4, K.glass, 0.5, 0.5, r);
    w.windows(0.42, 0.04, -0.36, 0.86, H - 0.04, 0.62, 'e', fl, 4, K.glass, 0.5, 0.5, r);
    w.windows(-0.86, 0.04, -0.36, -0.42, H - 0.04, 0.62, 's', fl, 2, K.glass, 0.5, 0.5, r);
    w.windows(0.42, 0.04, -0.36, 0.86, H - 0.04, 0.62, 's', fl, 2, K.glass, 0.5, 0.5, r);
    w.windows(-0.86, 0.04, -0.36, -0.42, H - 0.04, 0.62, 'e', fl, 4, K.glass, 0.45, 0.5, r);
    w.windows(0.42, 0.04, -0.36, 0.86, H - 0.04, 0.62, 'w', fl, 4, K.glass, 0.45, 0.5, r);
  } else {
    // two flat-roofed "dingbat" bars with carports between
    const H2 = 0.62;
    for (const [z0, z1] of [[-0.88, -0.36], [0.2, 0.7]]) {
      b.box(-0.84, -0.3, z0, 0.84, H2, z1, K.wall, 1, K.concrete, 0);
      b.parapet(-0.86, z0 - 0.02, 0.86, z1 + 0.02, H2, 0.05, 0.04, K.wall, 2); // parapet band (accent)
      w.windows(-0.84, 0.05, z0, 0.84, H2 - 0.03, z1, 's', 2, 7, K.glass, 0.55, 0.55, r);
      w.windows(-0.84, 0.05, z0, 0.84, H2 - 0.03, z1, 'n', 2, 7, K.glass, 0.55, 0.55, r);
      w.windows(-0.84, 0.05, z0, 0.84, H2 - 0.03, z1, 'e', 2, 2, K.glass, 0.5, 0.55, r);
      w.windows(-0.84, 0.05, z0, 0.84, H2 - 0.03, z1, 'w', 2, 2, K.glass, 0.5, 0.55, r);
      for (let i = 0; i < 6; i++) b.box(-0.8 + i * 0.3, 0.37, z1 + 0.0, -0.7 + i * 0.3, 0.39, z1 + 0.06, K.dark, 0);
    }
    b.flat(-0.9, -0.36, 0.9, 0.2, 0.012, K.asphalt);
    b.box(-0.84, 0.2, -0.3, 0.84, 0.24, 0.12, lin(0x8f8a80), 0); // carport roof
    for (let i = 0; i < 5; i++) b.box(-0.82 + i * 0.41, 0, 0.08, -0.79 + i * 0.41, 0.2, 0.11, K.metal, 0);
  }
  return { body: b, win: w };
}

function strip(shape) {
  const b = new GB(), w = new GB(), r = seeded(41 + shape);
  const H = 0.3;
  b.flat(-0.98, -0.98, 0.98, 0.98, 0.01, K.asphalt);
  b.box(-0.94, -0.3, -0.94, 0.94, H, -0.2, K.wall, 1, K.concrete, 0);
  // fascia / sign band (accent colour)
  b.box(-0.95, H - 0.08, -0.2, 0.95, H + 0.05, -0.12, K.white, 2);
  // canopy columns
  for (let i = 0; i < 7; i++) b.box(-0.9 + i * 0.3, 0, -0.14, -0.88 + i * 0.3, H - 0.08, -0.12, K.trim, 1);
  // roof HVAC
  for (let i = 0; i < 4; i++) b.box(-0.7 + i * 0.45, H, -0.7, -0.58 + i * 0.45, H + 0.06, -0.58, K.hvac, 0);
  // parking stripes
  for (let i = 0; i < 12; i++) {
    const x = -0.9 + i * 0.165;
    b.flat(x, 0.05, x + 0.012, 0.3, 0.016, K.stripe);
    b.flat(x, 0.55, x + 0.012, 0.8, 0.016, K.stripe);
  }
  // pylon sign
  const sx = shape === 0 ? 0.8 : -0.8;
  b.box(sx - 0.015, 0, 0.85, sx + 0.015, 0.45, 0.88, K.metal, 0);
  b.box(sx - 0.12, 0.45, 0.84, sx + 0.12, 0.62, 0.89, K.white, 2);
  // storefront glass (lit at night)
  for (let i = 0; i < 8; i++) {
    r();
    w.windows(-0.94 + i * 0.235, 0.0, -0.94, -0.94 + (i + 1) * 0.235, 0.2, -0.2, 's', 1, 1, K.glassLight, 0.82, 0.86, r);
  }
  return { body: b, win: w };
}

function office(shape) {
  const b = new GB(), w = new GB(), r = seeded(51 + shape);
  const fl = 4, sh = 0.4, H = fl * sh;
  b.flat(-0.98, -0.98, 0.98, 0.98, 0.01, K.asphalt);
  for (let i = 0; i < 6; i++) b.flat(-0.9 + i * 0.3, 0.8, -0.89 + i * 0.3, 0.97, 0.016, K.stripe);
  if (shape === 0) {
    b.box(-0.66, -0.3, -0.66, 0.66, H, 0.6, K.wall, 1, K.concrete, 0);
    b.parapet(-0.68, -0.68, 0.68, 0.62, H, 0.06, 0.05, K.wall, 2);
    for (const [x, z] of [[-0.3, -0.3], [0.2, -0.2], [0.0, 0.25]]) b.box(x - 0.1, H, z - 0.08, x + 0.1, H + 0.12, z + 0.08, K.hvac, 0);
    // ribbon windows, split into panes per storey
    for (let f = 0; f < fl; f++) {
      const y0 = f * sh + 0.1, y1 = f * sh + 0.32;
      for (const face of ['s', 'n', 'e', 'w']) w.windows(-0.66, y0, -0.66, 0.66, y1, 0.6, face, 1, 5, K.glass, 0.98, 1, r);
    }
  } else {
    // two-tone: glass lobby base, setback upper block
    b.box(-0.7, -0.3, -0.7, 0.7, 0.34, 0.66, K.wall, 1, K.concrete, 0);
    b.box(-0.56, 0.34, -0.6, 0.56, H + 0.1, 0.5, K.wall, 1, K.concrete, 0);
    b.parapet(-0.58, -0.62, 0.58, 0.52, H + 0.1, 0.06, 0.05, K.wall, 2);
    b.box(-0.2, H + 0.16, -0.2, 0.2, H + 0.34, 0.1, K.hvac, 0);
    w.windows(-0.7, 0.03, -0.7, 0.7, 0.3, 0.66, 's', 1, 6, K.glassLight, 0.9, 0.85, r);
    w.windows(-0.7, 0.03, -0.7, 0.7, 0.3, 0.66, 'e', 1, 5, K.glassLight, 0.9, 0.85, r);
    w.windows(-0.7, 0.03, -0.7, 0.7, 0.3, 0.66, 'w', 1, 5, K.glassLight, 0.9, 0.85, r);
    for (const face of ['s', 'n', 'e', 'w']) w.windows(-0.56, 0.38, -0.6, 0.56, H + 0.08, 0.5, face, fl - 1, 6, K.glass, 0.6, 0.62, r);
  }
  return { body: b, win: w };
}

function tower(shape) {
  const b = new GB(), w = new GB(), r = seeded(61 + shape);
  const H = 5.4;
  b.flat(-0.98, -0.98, 0.98, 0.98, 0.01, K.concrete);
  if (shape === 0) {
    b.box(-0.62, -0.3, -0.62, 0.62, H, 0.62, K.white, 1, K.concrete, 0);
    b.parapet(-0.64, -0.64, 0.64, 0.64, H, 0.1, 0.06, K.white, 2);
    b.box(-0.2, H + 0.1, -0.2, 0.2, H + 0.3, 0.2, K.hvac, 0);
    for (const face of ['s', 'n', 'e', 'w']) w.windows(-0.62, 0.3, -0.62, 0.62, H - 0.05, 0.62, face, 20, 5, K.glassLight, 0.82, 0.72, r);
  } else {
    // setback crown + spire
    b.box(-0.66, -0.3, -0.66, 0.66, 3.6, 0.66, K.white, 1, K.concrete, 0);
    b.box(-0.48, 3.6, -0.48, 0.48, H, 0.48, K.white, 1, K.concrete, 0);
    b.pyramid(0, 0, 0.48, 0.48, H, 0.5, K.white, 2);
    b.cyl(0, 0, 0.02, 0.005, H + 0.4, H + 1.1, 4, K.metal, 0);
    for (const face of ['s', 'n', 'e', 'w']) w.windows(-0.66, 0.3, -0.66, 0.66, 3.55, 0.66, face, 13, 5, K.glassLight, 0.82, 0.72, r);
    for (const face of ['s', 'n', 'e', 'w']) w.windows(-0.48, 3.65, -0.48, 0.48, H - 0.05, 0.48, face, 6, 4, K.glassLight, 0.82, 0.72, r);
  }
  return { body: b, win: w };
}

// Wood frame scaffold, unit height 1 (scaled by kind height), foot 1 or 2
function scaffold(foot) {
  const b = new GB();
  const h = foot === 1 ? 0.42 : 0.9;
  const x0 = -0.38 * foot, x1 = 0.38 * foot;
  b.flat(-0.46 * foot, -0.46 * foot, 0.46 * foot, 0.46 * foot, 0.012, lin(0xb89a74));
  b.box(x0, -0.2, x0, x1, 0.035, x1, K.concrete, 0);
  const n = foot === 1 ? 3 : 5, t = 0.012 * foot;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (i !== 0 && i !== n - 1 && j !== 0 && j !== n - 1) continue;
    const x = x0 + (x1 - x0) * i / (n - 1), z = x0 + (x1 - x0) * j / (n - 1);
    b.box(x - t, 0, z - t, x + t, h, z + t, K.wood, 0);
  }
  const levels = foot === 1 ? 2 : 3;
  for (let l = 1; l <= levels; l++) {
    const y = h * l / levels;
    b.box(x0 - t, y - t, x0 - t, x1 + t, y + t, x0 + t, K.wood, 0);
    b.box(x0 - t, y - t, x1 - t, x1 + t, y + t, x1 + t, K.wood, 0);
    b.box(x0 - t, y - t, x0 - t, x0 + t, y + t, x1 + t, K.wood, 0);
    b.box(x1 - t, y - t, x0 - t, x1 + t, y + t, x1 + t, K.wood, 0);
  }
  // partial plywood decks + a stack of lumber
  const ply = lin(0xc9a774);
  for (let l = 1; l < levels; l++) { const y = h * l / levels; b.box(x0, y + t, x0, x0 + (x1 - x0) * 0.6, y + t * 2.2, x1, ply, 0); }
  b.box(x1 - 0.1 * foot, 0.035, x1 + 0.02, x1 + 0.04, 0.08, x1 + 0.08 * foot, K.wood, 0);
  return { body: b, win: null };
}

// Archetype table: key → { kind, shape, foot }
export const ARCHETYPES = [
  { key: 'sfh0', make: () => sfh(0) }, { key: 'sfh1', make: () => sfh(1) }, { key: 'sfh2', make: () => sfh(2) },
  { key: 'rural', make: rural },
  { key: 'town0', make: () => townhome(0) }, { key: 'town1', make: () => townhome(1) },
  { key: 'apt0', make: () => apartment(0) }, { key: 'apt1', make: () => apartment(1) },
  { key: 'strip0', make: () => strip(0) }, { key: 'strip1', make: () => strip(1) },
  { key: 'off0', make: () => office(0) }, { key: 'off1', make: () => office(1) },
  { key: 'tow0', make: () => tower(0) }, { key: 'tow1', make: () => tower(1) },
  { key: 'scaf1', make: () => scaffold(1) }, { key: 'scaf2', make: () => scaffold(2) },
];

// Wall / roof palettes by style 0..7 (sRGB hex)
export const SFH_STYLE = [
  // [wall, roof, shape]
  [0xf6f1e7, 0xb5523b, 1], [0xefe1c4, 0x6e5a4a, 0], [0xf2c9a8, 0xb85c3c, 1], [0xe4cfa6, 0x7a7c80, 2],
  [0xf7f5ef, 0x6d6f73, 0], [0xf2e2a6, 0x7b5d45, 2], [0xf0d3c4, 0xc46a45, 1], [0xd8c09a, 0x5a4636, 0],
];
export const TOWN_STYLE = [[0xf1e6d2, 0xb5523b], [0xe9d6bd, 0x6e6a64], [0xf5efe2, 0xa8553f], [0xdcc7a8, 0x5d5a55]];
export const APT_STYLE = [[0xf4ede0, 0xb85a3e], [0xeed9bf, 0x8f4f3a], [0xf6f1ea, 0x4a7f9c], [0xe7d0b0, 0xa14a35]];
export const STRIP_ACCENT = [0xc8402e, 0x2a7f8f, 0x2f4f8f, 0xe08a2e, 0x7a3e8f, 0x3f8f4f, 0xd2b13a, 0xb03a5c];
export const OFFICE_STYLE = [[0xd9d4c8, 0x8a8f96], [0xc8b8a0, 0x6f5f4f], [0xe6e2da, 0x3f6f8f], [0xbfc4c8, 0x4f5f6f]];
export const TOWER_STYLE = [[0x6f97b5, 0xc0c8d0], [0x7fa6a0, 0xa8b0b0], [0xa08a6f, 0xd0c8b8], [0x5f7f9f, 0x9fb0c0]];
