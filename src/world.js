// Terrain, hazard zones and the suburb that grows on top of them.
import { MAP_W, MAP_H, TERRAIN, HZ, REVEAL_STEPS, BUILDING, GROWTH } from './config.js';
import { rand, randInt, randRange, curve, clamp, poisson, yearOf } from './util.js';

const idx = (x, y) => y * MAP_W + x;
export const inMap = (x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H;

export function generateMap(h) {
  const terrain = new Array(MAP_W * MAP_H).fill(TERRAIN.LAND);
  const hazard = new Array(MAP_W * MAP_H).fill(0);
  const town = { x: 25, y: 21 };

  // Pacific coast on the west edge.
  const phase = rand(h) * 6;
  for (let y = 0; y < MAP_H; y++) {
    const coast = Math.round(2.5 + 1.8 * Math.sin(y / 6 + phase) + rand(h) * 0.8);
    for (let x = 0; x < coast; x++) terrain[idx(x, y)] = TERRAIN.OCEAN;
  }

  // Hills (wildland-urban interface) — blobs along the north and east, a couple inland.
  const blobs = [];
  for (let i = 0; i < 4; i++) blobs.push([randInt(h, 8, 56), randInt(h, 0, 6), randRange(h, 3, 6.5)]);
  for (let i = 0; i < 3; i++) blobs.push([randInt(h, 46, 59), randInt(h, 8, 36), randRange(h, 3, 6)]);
  for (let i = 0; i < 2; i++) blobs.push([randInt(h, 10, 40), randInt(h, 31, 39), randRange(h, 2.5, 5)]);
  for (const [bx, by, r] of blobs) {
    for (let y = 0; y < MAP_H; y++)
      for (let x = 0; x < MAP_W; x++) {
        const d = Math.hypot(x - bx, (y - by) * 1.2) + rand(h) * 1.4;
        if (d < r && terrain[idx(x, y)] === TERRAIN.LAND && Math.max(Math.abs(x - town.x), Math.abs(y - town.y)) > 7)
          terrain[idx(x, y)] = TERRAIN.HILLS;
      }
  }
  for (let y = 0; y < MAP_H; y++)
    for (let x = 0; x < MAP_W; x++) {
      if (terrain[idx(x, y)] !== TERRAIN.LAND) continue;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++)
          if (inMap(x + dx, y + dy) && terrain[idx(x + dx, y + dy)] === TERRAIN.HILLS) hazard[idx(x, y)] |= HZ.FIRE;
    }
  for (let i = 0; i < terrain.length; i++) if (terrain[i] === TERRAIN.HILLS) hazard[i] |= HZ.FIRE;

  // River from the eastern hills to the sea: the flood plain.
  const river = [];
  let rx = MAP_W - 1, ry = randInt(h, 6, 14);
  const targetY = randInt(h, 28, 34);
  while (rx > 0) {
    river.push([rx, ry]);
    rx -= 1;
    const pull = (targetY - ry) / Math.max(8, rx);
    ry = clamp(Math.round(ry + pull * 2.2 + (rand(h) - 0.5) * 1.6), 2, MAP_H - 3);
    if (terrain[idx(rx, ry)] === TERRAIN.OCEAN) { river.push([rx, ry]); break; }
  }
  for (const [x0, y0] of river)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const x = x0 + dx, y = y0 + dy;
        if (inMap(x, y) && terrain[idx(x, y)] !== TERRAIN.OCEAN) hazard[idx(x, y)] |= HZ.FLOOD;
      }

  // A NW→SE fault line that passes a few tiles from town.
  let fault;
  for (let tries = 0; tries < 50; tries++) {
    const a = [randInt(h, 4, 24), 0];
    const b = [randInt(h, 38, 59), MAP_H - 1];
    const d = distToSeg(town.x, town.y, a, b);
    if (d > 4 && d < 8) { fault = [a, b]; break; }
    fault = [a, b];
  }
  for (let y = 0; y < MAP_H; y++)
    for (let x = 0; x < MAP_W; x++)
      if (distToSeg(x, y, fault[0], fault[1]) <= 1.1 && terrain[idx(x, y)] !== TERRAIN.OCEAN) hazard[idx(x, y)] |= HZ.FAULT;

  return { w: MAP_W, h: MAP_H, terrain, hazard, town, river, fault };
}

export function distToSeg(px, py, a, b) {
  const [ax, ay] = a, [bx, by] = b;
  const dx = bx - ax, dy = by - ay;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function revealFor(year, town) {
  let w = REVEAL_STEPS[0][1], hh = REVEAL_STEPS[0][2];
  for (const [y, rw, rh] of REVEAL_STEPS) if (year >= y) { w = rw; hh = rh; }
  let x0 = Math.round(town.x - w / 2), y0 = Math.round(town.y - hh / 2);
  x0 = clamp(x0, 0, MAP_W - w);
  y0 = clamp(y0, 0, MAP_H - hh);
  return { x0, y0, x1: x0 + w - 1, y1: y0 + hh - 1 };
}
export const inRect = (r, x, y) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;

// ---------------------------------------------------------------- buildings

export function makeBuilding(s, x, y, type, born, startFill = 0.35) {
  const def = BUILDING[type];
  const full = randInt(s, def.units[0], def.units[1]);
  const b = {
    id: s.nextId++, x, y, type, born,
    full, units: Math.max(1, Math.round(full * startFill)),
    cableAt: type === 'ranch' ? (rand(s) < 0.3 ? born + randInt(s, 60, 200) : 99999) : Math.max(born, 0) + randInt(s, 2, 40),
    vShare: 1, bShare: 0, dShare: 0, une: 0,
    sat: 80, complaints: 0, heldSince: -1,
    svc: null,
  };
  s.buildings.push(b);
  s.bAt[idx(x, y)] = b.id;
  s._.bById.set(b.id, b);
  return b;
}

export function buildingAt(s, x, y) {
  if (!inMap(x, y)) return null;
  const id = s.bAt[idx(x, y)];
  return id ? s._.bById.get(id) || null : null;
}

export function removeBuilding(s, b) {
  s.buildings = s.buildings.filter((o) => o !== b);
  s.bAt[idx(b.x, b.y)] = 0;
  s._.bById.delete(b.id);
}

export function tileFree(s, x, y) {
  if (!inMap(x, y)) return false;
  if (s.map.terrain[idx(x, y)] === TERRAIN.OCEAN) return false;
  if (s.bAt[idx(x, y)]) return false;
  if (s.nodes.some((n) => n.x === x && n.y === y)) return false;
  return true;
}

export function seedTown(s) {
  const { town } = s.map;
  // Downtown: a few business tiles, a ring of established subdivisions.
  for (let y = town.y - 4; y <= town.y + 4; y++)
    for (let x = town.x - 5; x <= town.x + 5; x++) {
      if (!tileFree(s, x, y) || (x === town.x && y === town.y)) continue;
      const d = Math.max(Math.abs(x - town.x), Math.abs(y - town.y));
      const r = rand(s);
      if (d <= 1 && r < 0.75) makeBuilding(s, x, y, 'biz', -200, 1);
      else if (d <= 3 && r < 0.62) makeBuilding(s, x, y, r < 0.08 ? 'apt' : r < 0.18 ? 'town' : 'house', -200, 1);
      else if (d <= 5 && r < 0.22) makeBuilding(s, x, y, 'house', -200, 0.9);
    }
  // One subdivision already going up just past the CO's block.
  startDevelopment(s, town.x + (rand(s) < 0.5 ? -7 : 7), town.y + randInt(s, -3, 3), 'house', 2.2);
  for (let i = 0; i < 7; i++) {
    const x = randInt(s, s.reveal.x0, s.reveal.x1), y = randInt(s, s.reveal.y0, s.reveal.y1);
    if (tileFree(s, x, y) && Math.max(Math.abs(x - town.x), Math.abs(y - town.y)) > 6) makeBuilding(s, x, y, 'ranch', -100, 1);
  }
}

function startDevelopment(s, cx, cy, kind, radius) {
  cx = clamp(Math.round(cx), 0, MAP_W - 1);
  cy = clamp(Math.round(cy), 0, MAP_H - 1);
  s.devs.push({ x: cx, y: cy, kind, r: radius, left: Math.round(radius * radius * 2.2 + 2) });
}

function revealedLand(s, x, y) {
  return inRect(s.reveal, x, y) && inMap(x, y) && s.map.terrain[idx(x, y)] !== TERRAIN.OCEAN;
}

/** Monthly growth: subdivisions fill in, new ones sprout, the core densifies. */
export function growWorld(s) {
  const year = yearOf(s.month);
  // existing buildings fill up toward full occupancy
  for (const b of s.buildings) if (b.units < b.full) b.units = Math.min(b.full, b.units + Math.max(1, Math.round(b.full * 0.07)));

  const n = poisson(s, curve(GROWTH, year));
  for (let i = 0; i < n; i++) {
    let dev = s.devs.find((d) => d.left > 0 && rand(s) < 0.75);
    if (!dev || rand(s) < 0.12) dev = newDevelopment(s, year);
    if (!dev) continue;
    for (let t = 0; t < 12; t++) {
      const x = dev.x + Math.round(randRange(s, -dev.r, dev.r));
      const y = dev.y + Math.round(randRange(s, -dev.r, dev.r));
      if (!revealedLand(s, x, y) || !tileFree(s, x, y)) continue;
      const hills = s.map.terrain[idx(x, y)] === TERRAIN.HILLS;
      let type = dev.kind;
      if (type === 'house') {
        const r = rand(s);
        if (hills) type = r < 0.5 ? 'ranch' : 'house';
        else if (year > 1995 && r < 0.12) type = 'town';
        else if (r < 0.06) type = 'biz';
      }
      makeBuilding(s, x, y, type, s.month);
      dev.left--;
      break;
    }
    if (dev.left <= 0) dev.done = true;
  }
  s.devs = s.devs.filter((d) => d.left > 0);

  // scattered rural ranches
  if (rand(s) < 0.25) {
    const x = randInt(s, s.reveal.x0, s.reveal.x1), y = randInt(s, s.reveal.y0, s.reveal.y1);
    const d = Math.max(Math.abs(x - s.map.town.x), Math.abs(y - s.map.town.y));
    if (revealedLand(s, x, y) && tileFree(s, x, y) && d > 9) makeBuilding(s, x, y, 'ranch', s.month);
  }

  // densification near downtown and along busy areas
  if (year > 1990) {
    for (const b of s.buildings) {
      if (b.units < b.full) continue;
      const d = Math.max(Math.abs(b.x - s.map.town.x), Math.abs(b.y - s.map.town.y));
      const near = d <= 8 ? 1 : d <= 14 ? 0.35 : 0.08;
      if (b.type === 'house' && rand(s) < 0.0025 * near) upgradeBuilding(s, b, rand(s) < 0.25 ? 'biz' : 'town');
      else if (b.type === 'town' && year > 1997 && rand(s) < 0.002 * near) upgradeBuilding(s, b, 'apt');
    }
  }

  // rebuild burned tiles after a couple of years
  if (s.burned?.length) {
    s.burned = s.burned.filter((r) => {
      if (s.month < r.at) return true;
      if (tileFree(s, r.x, r.y)) makeBuilding(s, r.x, r.y, r.type, s.month, 0.3);
      return false;
    });
  }
}

function upgradeBuilding(s, b, type) {
  const def = BUILDING[type];
  b.type = type;
  b.full = Math.max(b.full, randInt(s, def.units[0], def.units[1]));
}

function newDevelopment(s, year) {
  const built = s.buildings.filter((b) => b.type !== 'ranch');
  for (let tries = 0; tries < 30; tries++) {
    let x, y;
    if (built.length && rand(s) < 0.78) {
      const b = built[Math.floor(rand(s) * built.length)];
      const jump = rand(s) < 0.25 ? 9 : 5;
      x = b.x + randInt(s, -jump, jump);
      y = b.y + randInt(s, -jump, jump);
    } else {
      x = randInt(s, s.reveal.x0, s.reveal.x1);
      y = randInt(s, s.reveal.y0, s.reveal.y1);
    }
    if (!revealedLand(s, x, y) || !tileFree(s, x, y)) continue;
    const near = Math.max(Math.abs(x - s.map.town.x), Math.abs(y - s.map.town.y));
    let kind = 'house';
    if (year > 1994 && near < 9 && rand(s) < 0.35) kind = rand(s) < 0.5 ? 'apt' : 'biz';
    else if (year > 1998 && rand(s) < 0.15) kind = 'town';
    const r = kind === 'house' ? randRange(s, 1.6, 3) : randRange(s, 1, 1.8);
    startDevelopment(s, x, y, kind, r);
    return s.devs[s.devs.length - 1];
  }
  return null;
}

export { idx };
