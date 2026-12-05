// Deterministic procedural Southern California suburb.
// Foothills (fire country) to the north & east, a concrete flood-control wash running NE→SW,
// a fault line running NW→SE, a freeway, a mile-ish arterial grid with one old diagonal boulevard,
// subdivisions of single-family homes, strip malls at corners, apartments, and a downtown core.
import { makeRng, makeNoise } from '../rng.js';
import { MAP_W, MAP_H, TERRAIN, ROAD, HAZARD, ZONE, CHANNEL } from '../config.js';

// The street graph our cable runs on (same rules as plant.js streetNeighbors): local and arterial tiles,
// 4-connected, diagonal steps where neither orthogonal tile is street, and freeway tiles only where an
// arterial crosses on an overpass. Marks lots whose service tile (plant.js serviceTile) is not on the
// largest street component as cut, and frees their tiles.
function cutOffLots(M, lots, lotAt) {
  const { W, H, road, idx, inb } = M;
  const isStreet = (x, y) => inb(x, y) && (road[idx(x, y)] === ROAD.LOCAL || road[idx(x, y)] === ROAD.ARTERIAL);
  const isArt = (x, y) => inb(x, y) && road[idx(x, y)] === ROAD.ARTERIAL;
  const isCrossing = (x, y) => inb(x, y) && road[idx(x, y)] === ROAD.FREEWAY && (isArt(x, y - 1) || isArt(x, y - 2)) && (isArt(x, y + 1) || isArt(x, y + 2));
  const comp = new Int32Array(W * H).fill(-1), sizes = [];
  const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (let s = 0; s < W * H; s++) {
    const sx = s % W, sy = (s / W) | 0;
    if (comp[s] >= 0 || !(isStreet(sx, sy) || isCrossing(sx, sy))) continue;
    const c = sizes.length, q = [s];
    comp[s] = c;
    for (let h = 0; h < q.length; h++) {
      const x = q[h] % W, y = (q[h] / W) | 0;
      for (const [dx, dy] of D8) {
        const nx = x + dx, ny = y + dy;
        if (!(isStreet(nx, ny) || isCrossing(nx, ny))) continue;
        if (dx && dy && (isCrossing(nx, ny) || isStreet(x + dx, y) || isStreet(x, y + dy))) continue;
        const k = idx(nx, ny);
        if (comp[k] < 0) { comp[k] = c; q.push(k); }
      }
    }
    sizes.push(q.length);
  }
  let main = 0;
  for (let c = 1; c < sizes.length; c++) if (sizes[c] > sizes[main]) main = c;
  for (const lot of lots) {
    const f = lot.w, cands = [];
    for (let k = 0; k < f; k++) cands.push([lot.x + k, lot.y - 1, 0], [lot.x + f, lot.y + k, 1], [lot.x + k, lot.y + f, 2], [lot.x - 1, lot.y + k, 3]);
    let best = null, bs = -1;
    for (const [x, y, d] of cands) {
      if (!isStreet(x, y)) continue;
      const sc = (d === (lot.face & 3) ? 10 : 0) + (road[idx(x, y)] === ROAD.LOCAL ? 2 : 1);
      if (sc > bs) { bs = sc; best = [x, y]; }
    }
    if (!best) for (const [x, y] of [[lot.x - 1, lot.y - 1], [lot.x + f, lot.y - 1], [lot.x - 1, lot.y + f], [lot.x + f, lot.y + f]]) if (isStreet(x, y)) { best = [x, y]; break; }
    if (best && comp[idx(best[0], best[1])] === main) continue;
    lot.cut = true;
    for (let dy = 0; dy < lot.h; dy++) for (let dx = 0; dx < lot.w; dx++) lotAt[idx(lot.x + dx, lot.y + dy)] = -1;
  }
}

export function generateMap(seed) {
  const W = MAP_W, H = MAP_H, N = W * H;
  const rng = makeRng('map:' + seed);
  const noise = makeNoise('n:' + seed);
  const noise2 = makeNoise('m:' + seed);
  const terrain = new Uint8Array(N), road = new Uint8Array(N), hazard = new Uint8Array(N), zone = new Uint8Array(N);
  const elev = new Float32Array(N);
  const reserved = new Uint8Array(N); // tiles that may not hold lots (sites, parks)
  const idx = (x, y) => y * W + x;
  const inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
  const CX = 80, CY = 80;

  // ---- Hills (north and east foothills) ----
  const hillScore = new Float32Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const n = noise.fbm(x / 26, y / 26, 4);
    const dn = y, de = W - 1 - x;
    let s = Math.max((30 - dn) / 30, (26 - de) / 26) + (n - 0.5) * 0.9;
    // keep the 1984 town core flat
    const dc = Math.hypot(x - CX, y - CY);
    if (dc < 34) s -= (34 - dc) / 34;
    hillScore[idx(x, y)] = s;
    if (s > 0.18) {
      terrain[idx(x, y)] = TERRAIN.HILL;
      elev[idx(x, y)] = Math.min(4.5, (s - 0.18) * 7 * (0.6 + 0.6 * noise2.fbm(x / 9, y / 9, 3)));
    }
  }

  // ---- Freeway (east-west at y=62..63) ----
  const FWY = 62;
  for (let x = 0; x < W; x++) for (const y of [FWY, FWY + 1]) {
    road[idx(x, y)] = ROAD.FREEWAY; terrain[idx(x, y)] = TERRAIN.FLAT; elev[idx(x, y)] = 0;
  }

  // ---- Wash (concrete flood channel) NE → SW with a gentle meander ----
  const wash = [];
  {
    const x0 = 142, y0 = 28, x1 = 36, y1 = 159;
    const steps = 400;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const wob = Math.sin(t * Math.PI * 3 + rng() * 0.05) * 5 + (noise.fbm(t * 6, 3.3) - 0.5) * 6;
      wash.push([x0 + (x1 - x0) * t + wob, y0 + (y1 - y0) * t]);
    }
    for (const [fx, fy] of wash) {
      for (let dy = -5; dy <= 5; dy++) for (let dx = -5; dx <= 5; dx++) {
        const x = Math.round(fx + dx), y = Math.round(fy + dy);
        if (!inb(x, y)) continue;
        const d = Math.hypot(dx, dy);
        if (d <= 1.1) { terrain[idx(x, y)] = TERRAIN.WASH; elev[idx(x, y)] = 0; }
        if (d <= 4.2) hazard[idx(x, y)] |= HAZARD.FLOOD;
      }
    }
  }
  // The drawn concrete channel follows washLine (world coords); every tile its band (out to the lip)
  // touches is wash too, so lots, trees and local streets keep clear of the channel walls.
  const washLine = wash.map(p => [p[0] + 0.5, p[1] + 0.5]);
  {
    const g = polyDistGrid(washLine, W, H, 2, CHANNEL.lip + 1);
    const GW = 2 * W + 1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let m = Infinity;
      for (let b = 0; b <= 2; b++) for (let a = 0; a <= 2; a++) m = Math.min(m, g[(2 * y + b) * GW + 2 * x + a]);
      if (m < CHANNEL.lip) { terrain[idx(x, y)] = TERRAIN.WASH; elev[idx(x, y)] = 0; }
    }
  }

  // ---- Fault line NW → SE ----
  const faultLine = [];
  {
    const x0 = -4, y0 = 54, x1 = 164, y1 = 150;
    for (let i = 0; i <= 60; i++) {
      const t = i / 60;
      faultLine.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t + (noise2.fbm(t * 5, 7.7) - 0.5) * 8]);
    }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (distToPolyline(x + 0.5, y + 0.5, faultLine) <= 4) hazard[idx(x, y)] |= HAZARD.FAULT;
    }
  }

  // ---- Arterial grid every 20 tiles + diagonal boulevard ----
  const ART = [10, 30, 50, 70, 90, 110, 130, 150];
  const setRoad = (x, y, r) => {
    if (!inb(x, y)) return;
    const i = idx(x, y);
    if (road[i] === ROAD.FREEWAY) return;
    if (terrain[i] === TERRAIN.HILL && r !== ROAD.ARTERIAL) return;
    road[i] = Math.max(road[i], r);
    if (terrain[i] === TERRAIN.HILL) { terrain[i] = TERRAIN.HILL; }
  };
  for (const a of ART) {
    for (let t = 0; t < W; t++) {
      // vertical arterial x=a ; horizontal y=a. Allow into hills a bit (winding roads fade out)
      if (hillScore[idx(a, t)] < 0.55) setRoad(a, t, ROAD.ARTERIAL);
      if (hillScore[idx(t, a)] < 0.55) setRoad(t, a, ROAD.ARTERIAL);
    }
  }
  // Old diagonal boulevard (45°) from the SW into downtown
  const diag = new Uint8Array(N); // boulevard tiles (render: 45° paint between consecutive ones)
  for (let i = 0; ; i++) {
    const x = 14 + i, y = 156 - i;
    if (x > CX - 8 || y < CY + 8) break;
    setRoad(x, y, ROAD.ARTERIAL);
    if (road[idx(x, y)] === ROAD.ARTERIAL) diag[idx(x, y)] = 1;
  }

  // ---- Reserve initial CO site and hub site ----
  const coSite = { x: 82, y: 81 };       // 2x2 footprint top-left
  const hubSite = { x: 58, y: 65 };      // near the freeway, west side of the 1984 town
  for (const s of [coSite, hubSite]) for (let dy = -1; dy <= 2; dy++) for (let dx = -1; dx <= 2; dx++) reserved[idx(s.x + dx, s.y + dy)] = 1;

  // ---- Superblocks: local streets, zoning ----
  const lots = [];
  const blocks = [];
  const lotAt = new Int32Array(N).fill(-1);
  const downtown = (bx, by) => bx === 70 && by === 70;
  for (let bi = 0; bi < ART.length - 1; bi++) for (let bj = 0; bj < ART.length - 1; bj++) {
    const ax = ART[bi], ay = ART[bj], bx = ART[bi + 1], by = ART[bj + 1];
    const mid = idx(ax + 10, ay + 10);
    const hilly = hillScore[mid] > 0.1;
    const r = rng();
    if (hilly) continue; // hills handled separately as rural
    const isDowntown = downtown(ax, ay);
    const isPark = !isDowntown && r < 0.06 && Math.hypot(ax + 10 - CX, ay + 10 - CY) > 15;
    if (isPark) {
      for (let y = ay + 3; y < by - 3; y++) for (let x = ax + 3; x < bx - 3; x++) { if (terrain[idx(x, y)] === TERRAIN.FLAT) terrain[idx(x, y)] = TERRAIN.PARK; reserved[idx(x, y)] = 1; }
    }
    const horiz = isDowntown ? true : rng() < 0.5;
    const layout = isDowntown ? 'grid' : (rng() < 0.35 ? 'cul' : 'grid');
    // local streets every 5 tiles across, one collector the other way
    for (const off of [5, 10, 15]) {
      for (let t = 1; t < 20; t++) {
        let gap = false;
        if (layout === 'cul') {
          // cul-de-sacs: alternate streets stop short of one arterial
          const stopShort = (off / 5) % 2 === 1 ? t > 16 : t < 4;
          gap = stopShort;
        }
        if (gap) continue;
        const x = horiz ? ax + t : ax + off, y = horiz ? ay + off : ay + t;
        if (terrain[idx(x, y)] === TERRAIN.WASH || terrain[idx(x, y)] === TERRAIN.PARK) continue;
        setRoad(x, y, ROAD.LOCAL);
      }
    }
    // collector perpendicular through the middle
    for (let t = 1; t < 20; t++) {
      const x = horiz ? ax + 10 : ax + t, y = horiz ? ay + t : ay + 10;
      if (terrain[idx(x, y)] === TERRAIN.WASH || terrain[idx(x, y)] === TERRAIN.PARK) continue;
      setRoad(x, y, ROAD.LOCAL);
    }
    for (let y = ay + 1; y < by; y++) for (let x = ax + 1; x < bx; x++) {
      if (!zone[idx(x, y)]) zone[idx(x, y)] = isDowntown ? ZONE.COM : ZONE.RES;
    }
    // record block info for parcel placement
    blocks.push({ ax, ay, bx, by, isDowntown, isPark });
  }

  // The boulevard's 45° paint covers the inner half of the two corner tiles between consecutive
  // boulevard tiles: keep those clear of lots, buildings and trees.
  const clear = new Uint8Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!diag[idx(x, y)]) continue;
    for (const [dx, dy] of [[1, 1], [1, -1]]) {
      if (!inb(x + dx, y + dy) || !diag[idx(x + dx, y + dy)]) continue;
      for (const [cx, cy] of [[x + dx, y], [x, y + dy]]) if (!road[idx(cx, cy)]) { clear[idx(cx, cy)] = 1; reserved[idx(cx, cy)] = 1; }
    }
  }
  // Freeway crossings: arterials go over the (sunken) freeway on overpass decks; local streets end at the wall.
  const overpass = new Uint8Array(N);
  for (let x = 0; x < W; x++) {
    if (road[idx(x, FWY - 1)] === ROAD.ARTERIAL && road[idx(x, FWY + 2)] === ROAD.ARTERIAL) { overpass[idx(x, FWY)] = 1; overpass[idx(x, FWY + 1)] = 1; }
  }
  // ---- Parcel placement ----
  const devYearAt = (x, y) => {
    const d = Math.hypot(x - CX, y - CY);
    const n = (noise2.fbm(x / 14, y / 14, 3) - 0.5) * 16;
    return 1957 + d * 0.86 + n;
  };
  const adjRoad = (x, y) => {
    // returns facing direction 0 N,1 E,2 S,3 W toward an adjacent road, or -1
    const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    let best = -1, bestR = 0;
    for (let d = 0; d < 4; d++) {
      const nx = x + dirs[d][0], ny = y + dirs[d][1];
      if (!inb(nx, ny)) continue;
      const rr = road[idx(nx, ny)];
      if (rr && rr !== ROAD.FREEWAY && (best < 0 || rr < bestR)) { best = d; bestR = rr; }
    }
    return best;
  };
  const free = (x, y) => inb(x, y) && !road[idx(x, y)] && lotAt[idx(x, y)] < 0 && !reserved[idx(x, y)] &&
    (terrain[idx(x, y)] === TERRAIN.FLAT);
  const addLot = (x, y, w, h, kind, devYear, extra = {}) => {
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) if (!free(x + dx, y + dy)) return null;
    const face = adjRoad(x, y) >= 0 ? adjRoad(x, y) : (adjRoad(x + w - 1, y + h - 1) >= 0 ? adjRoad(x + w - 1, y + h - 1) : 2);
    const lot = { i: lots.length, x, y, w, h, kind, devYear, face, style: rng.int(0, 7), upKind: null, upYear: 9999, ...extra };
    lots.push(lot);
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) lotAt[idx(x + dx, y + dy)] = lot.i;
    return lot;
  };

  // 1) Commercial & multifamily 2x2 parcels along arterials
  for (const b of blocks) {
    if (b.isPark) continue;
    const corners = [[b.ax + 1, b.ay + 1], [b.bx - 2, b.ay + 1], [b.ax + 1, b.by - 2], [b.bx - 2, b.by - 2]];
    const dCore = Math.hypot(b.ax + 10 - CX, b.ay + 10 - CY);
    for (const [x, y] of corners) {
      if (b.isDowntown || rng() < 0.45) {
        const dy = devYearAt(x, y) + rng.range(-3, 4);
        const lot = addLot(x, y, 2, 2, 'strip', dy);
        if (lot && (dCore < 32 || Math.abs(y - FWY) < 12) && rng() < 0.55) { lot.upKind = 'office'; lot.upYear = Math.max(dy + 8, 1994 + rng.range(0, 16)); }
      }
    }
    if (b.isDowntown) {
      // offices and towers fill downtown blocks along streets
      for (let y = b.ay + 1; y < b.by - 1; y++) for (let x = b.ax + 1; x < b.bx - 1; x++) {
        if (adjRoad(x, y) < 0) continue;
        const lot = addLot(x, y, 2, 2, rng() < 0.55 ? 'office' : 'strip', 1950 + rng.range(0, 30));
        if (lot) {
          if (lot.kind === 'strip') { lot.upKind = 'office'; lot.upYear = 1988 + rng.range(0, 14); }
          else if (rng() < 0.5) { lot.upKind = 'tower'; lot.upYear = 2002 + rng.range(0, 18); }
        }
      }
      continue;
    }
    // apartments along arterial frontage, more likely near the core
    const aptP = dCore < 45 ? 0.5 : 0.25;
    for (let k = 0; k < 4; k++) {
      if (rng() > aptP) continue;
      const side = rng.int(0, 3), t = rng.int(4, 14);
      const [x, y] = side === 0 ? [b.ax + t, b.ay + 1] : side === 1 ? [b.bx - 2, b.ay + t] : side === 2 ? [b.ax + t, b.by - 2] : [b.ax + 1, b.ay + t];
      addLot(x, y, 2, 2, 'apartment', devYearAt(x, y) + rng.range(2, 10));
    }
  }
  // 2) Single-family homes on every remaining street-facing tile
  for (const b of blocks) {
    if (b.isDowntown) continue;
    for (let y = b.ay + 1; y < b.by; y++) for (let x = b.ax + 1; x < b.bx; x++) {
      if (!free(x, y) || adjRoad(x, y) < 0) continue;
      if (rng() < 0.05) continue; // vacant lot
      const dy = devYearAt(x, y);
      const lot = addLot(x, y, 1, 1, 'sfh', dy);
      if (!lot) continue;
      const dCore = Math.hypot(x - CX, y - CY);
      // infill: some homes near the core / arterials become townhomes later
      const nearArt = ART.some(a => Math.abs(a - x) <= 2 || Math.abs(a - y) <= 2);
      if ((dCore < 40 && rng() < 0.12) || (nearArt && rng() < 0.18)) { lot.upKind = 'townhome'; lot.upYear = Math.max(dy + 12, 1992 + rng.range(0, 26)); }
    }
  }
  // 3) Rural ranches: winding hill roads with sparse homes (fire country)
  {
    const hr = makeRng('hills:' + seed);
    const starts = [];
    for (const a of ART) { starts.push([a, 0, 0, 1]); starts.push([W - 1, a, -1, 0]); }
    for (const [sx, sy, dx0, dy0] of starts) {
      if (hr() < 0.45) continue;
      let x = sx, y = sy, dx = dx0, dy = dy0;
      for (let s = 0; s < 70; s++) {
        if (!inb(x, y)) break;
        const i = idx(x, y);
        if (terrain[i] !== TERRAIN.HILL) { if (s > 3) break; }
        if (road[i] === ROAD.FREEWAY) break;
        if (!road[i]) road[i] = ROAD.LOCAL;
        // ranch next to the road
        if (hr() < 0.22) {
          for (const [ox, oy] of [[dy, dx], [-dy, -dx]]) {
            const lx = x + ox, ly = y + oy;
            if (!inb(lx, ly) || road[idx(lx, ly)] || lotAt[idx(lx, ly)] >= 0 || reserved[idx(lx, ly)]) continue;
            if (terrain[idx(lx, ly)] === TERRAIN.WASH) continue;
            const lot = { i: lots.length, x: lx, y: ly, w: 1, h: 1, kind: 'rural', devYear: 1962 + hr.range(0, 55), face: 0, style: hr.int(0, 7), upKind: null, upYear: 9999, rural: true };
            lot.face = ox === 1 ? 3 : ox === -1 ? 1 : oy === 1 ? 0 : 2;
            lots.push(lot); lotAt[idx(lx, ly)] = lot.i; zone[idx(lx, ly)] = ZONE.RURAL;
            break;
          }
        }
        // wander: mostly straight, sometimes 45°
        const turn = hr();
        if (turn < 0.12) { const t = dx; dx = dx === 0 ? (hr() < 0.5 ? 1 : -1) : dx; dy = t === 0 ? dy : 0; }
        if (turn > 0.9) { if (dx === 0) dx = hr() < 0.5 ? 1 : -1; else if (dy === 0) dy = hr() < 0.5 ? 1 : -1; else { if (hr() < 0.5) dx = 0; else dy = 0; } }
        x += dx; y += dy;
      }
    }
  }

  // Winding hill roads step diagonally too: the renderer paves the inner half of each free corner tile
  // there, so keep those clear of trees (a ranch already on one keeps its lot; that half stays unpaved).
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (road[idx(x, y)] !== ROAD.LOCAL) continue;
    for (const [dx, dy] of [[1, 1], [1, -1]]) {
      if (!inb(x + dx, y + dy) || road[idx(x + dx, y + dy)] !== ROAD.LOCAL || road[idx(x + dx, y)] || road[idx(x, y + dy)]) continue;
      for (const [cx, cy] of [[x + dx, y], [x, y + dy]]) if (lotAt[idx(cx, cy)] < 0) clear[idx(cx, cy)] = 1;
    }
  }

  // Lots whose drop would hang off a street stub the freeway or the wash cuts off from the street network
  // could never be wired: leave them undeveloped (kept in `lots` with cut:true so lot indices stay stable).
  cutOffLots({ W, H, road, idx, inb }, lots, lotAt);

  // ---- Fire hazard: hills + wildland-urban interface ----
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (hillScore[idx(x, y)] > 0.02) hazard[idx(x, y)] |= HAZARD.FIRE;
  }

  // ---- Trees ----
  const trees = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = idx(x, y);
    if (road[i] || lotAt[i] >= 0 || terrain[i] === TERRAIN.WASH || clear[i]) continue;
    if (reserved[i] && terrain[i] !== TERRAIN.PARK) continue;
    const t = terrain[i];
    const p = t === TERRAIN.HILL ? 0.35 : t === TERRAIN.PARK ? 0.3 : 0.12;
    if (rng() < p) {
      const kind = t === TERRAIN.HILL ? (rng() < 0.85 ? 2 : 1) : (rng() < 0.45 ? 0 : 1);
      trees.push([x + rng.range(0.15, 0.85), y + rng.range(0.15, 0.85), kind]);
    }
  }
  // Freeway-side palms
  for (let x = 2; x < W; x += 3) if (!road[idx(x, FWY - 1)] && terrain[idx(x, FWY - 1)] !== TERRAIN.WASH && rng() < 0.6) trees.push([x + 0.5, FWY - 0.6, 0]);

  return { W, H, seed, terrain, elev, road, hazard, zone, trees, faultLine, wash, washLine, diag, clear, overpass, lots, lotAt, hub: hubSite, coSite, freewayY: FWY, idx, inb };
}

// Distance from the points of a grid (spacing 1/sub tile, (W*sub+1) × (H*sub+1) points) to a polyline,
// computed only within maxD of it (Infinity elsewhere).
export function polyDistGrid(pts, W, H, sub, maxD) {
  const GW = W * sub + 1, GH = H * sub + 1;
  const g = new Float32Array(GW * GH).fill(Infinity);
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - maxD) * sub)), x1 = Math.min(GW - 1, Math.ceil((Math.max(ax, bx) + maxD) * sub));
    const y0 = Math.max(0, Math.floor((Math.min(ay, by) - maxD) * sub)), y1 = Math.min(GH - 1, Math.ceil((Math.max(ay, by) + maxD) * sub));
    for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) {
      const px = gx / sub, py = gy / sub;
      let t = ((px - ax) * dx + (py - ay) * dy) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      const k = gy * GW + gx;
      if (d < g[k]) g[k] = d;
    }
  }
  return g;
}

export function distToPolyline(px, py, pts) {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
    let t = ((px - ax) * dx + (py - ay) * dy) / l2; t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    if (d < best) best = d;
  }
  return best;
}
