// Crews. Every line and repair crew is a persistent truck slot (G.crewSlots, saved) with a tile position.
// A crew that takes a job first DRIVES there along the streets (BFS over the street graph: never through
// the freeway except at arterial crossings, over the wash only on road/bridge tiles), then works; moving
// from step to step inside a job (cable tile to tile, house to house) is part of the work. Crews with
// nothing to do drive back to the nearest live CO yard. Repair crews drive to the damage the same way.
// crewStep() runs every sim step; workView() is the read-only picture for the renderer and UI.
// Positions are tile coordinates (tile (x, y) centre = x, y) in the state; world coordinates
// (centre = x + 0.5, y + 0.5) in workView.
import { CREWS, YEAR_SECONDS_1X, BUILD_TIME_SCALE, ROAD } from '../config.js';
import { workingProjects, stepWeights, readyQueue } from './actions.js';
import { nodeAccess, serviceTile, poleSpot, streetNeighbors } from './plant.js';
import { nodeCenter, isLive } from './network.js';

const STAGE_LABEL = {
  cable: 'Stringing street cable', drop: 'Installing drop', trench: 'Trenching', build: 'Building', upgrade: 'Upgrading',
  repair: 'Repairing', splice: 'Splicing homes', feeder: 'Stringing feeder', setup: 'Setting up',
  drive: 'Driving to the job', return: 'Heading back to the yard', idle: 'Parked at the yard',
};
// drive speed in tiles per game year (CREWS.driveTilesPerSec real seconds at 1×)
const drivePerYear = () => CREWS.driveTilesPerSec * YEAR_SECONDS_1X;

function headingOf(ax, ay, bx, by) { return Math.atan2(by - ay, bx - ax); }

// point at fraction t along a polyline of tile points: raw tile coords + heading
function pointAt(path, t) {
  if (!path || !path.length) return null;
  if (path.length === 1) return { x: path[0][0], y: path[0][1], heading: 0 };
  let L = 0;
  for (let i = 1; i < path.length; i++) L += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  let d = Math.max(0, Math.min(1, t)) * L;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const sl = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d <= sl || i === path.length - 1) {
      const u = sl ? Math.min(1, d / sl) : 0;
      return { x: a[0] + (b[0] - a[0]) * u, y: a[1] + (b[1] - a[1]) * u, heading: headingOf(a[0], a[1], b[0], b[1]) };
    }
    d -= sl;
  }
  return { x: path[0][0], y: path[0][1], heading: 0 };
}
// same in world coords (tile centres)
function along(path, t) {
  const p = pointAt(path, t);
  return p ? { x: p.x + 0.5, z: p.y + 0.5, heading: p.heading } : null;
}

function atNode(S, n) {
  const a = nodeAccess(S, n), c = nodeCenter(n);
  return { x: a[0] + 0.5, z: a[1] + 0.5, heading: Math.abs(c[0] - a[0]) > Math.abs(c[1] - a[1]) ? Math.PI / 2 : 0, target: [c[0] + 0.5, c[1] + 0.5] };
}

// ---------- the street graph ----------
const isStreet = (M, x, y) => M.inb(x, y) && (M.road[M.idx(x, y)] === ROAD.LOCAL || M.road[M.idx(x, y)] === ROAD.ARTERIAL);
function nearestStreet(M, x, y, rmax = 8) {
  x = Math.round(x); y = Math.round(y);
  for (let r = 0; r <= rmax; r++) {
    let best = null, bd = Infinity;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r || !isStreet(M, x + dx, y + dy)) continue;
      const d = Math.abs(dx) + Math.abs(dy);
      if (d < bd) { bd = d; best = [x + dx, y + dy]; }
    }
    if (best) return best;
  }
  return null;
}
let bfsSeen = new Int32Array(0), bfsPrev = new Int32Array(0), bfsGen = 0;
const bfsNb = [], bfsQ = [];
function streetBfs(M, s, t) {
  const N = M.W * M.H;
  if (bfsSeen.length !== N) { bfsSeen = new Int32Array(N); bfsPrev = new Int32Array(N); bfsGen = 0; }
  const gen = ++bfsGen;
  const si = M.idx(s[0], s[1]), ti = M.idx(t[0], t[1]);
  bfsQ.length = 0; bfsQ.push(si); bfsSeen[si] = gen; bfsPrev[si] = -1;
  let found = si === ti;
  for (let h = 0; h < bfsQ.length && !found; h++) {
    const c = bfsQ[h];
    streetNeighbors(M, c % M.W, (c / M.W) | 0, bfsNb);
    for (const n of bfsNb) {
      if (bfsSeen[n] === gen) continue;
      bfsSeen[n] = gen; bfsPrev[n] = c;
      if (n === ti) { found = true; break; }
      bfsQ.push(n);
    }
  }
  if (!found) return null;
  const out = [];
  for (let i = ti; i !== -1; i = bfsPrev[i]) out.push([i % M.W, (i / M.W) | 0]);
  return out.reverse();
}
// Route from a (possibly fractional) position to a tile: a short hop onto the nearest street, the streets,
// then a short hop to the destination. Collinear points are dropped. Returns {pts, len}.
export function planRoute(S, from, to) {
  const M = S.map;
  const pts = [[from[0], from[1]]];
  const s = nearestStreet(M, from[0], from[1]), t = nearestStreet(M, to[0], to[1]);
  const mid = s && t ? streetBfs(M, s, t) : null;
  if (mid) for (const q of mid) pts.push(q);
  pts.push([to[0], to[1]]);
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (q && Math.abs(q[0] - p[0]) < 1e-6 && Math.abs(q[1] - p[1]) < 1e-6) continue;
    if (out.length >= 2) {
      const a = out[out.length - 2];
      const ux = q[0] - a[0], uy = q[1] - a[1], vx = p[0] - q[0], vy = p[1] - q[1];
      if (Math.abs(ux * vy - uy * vx) < 1e-6 && ux * vx + uy * vy > 0) { out[out.length - 1] = [p[0], p[1]]; continue; }
    }
    out.push([p[0], p[1]]);
  }
  let len = 0;
  for (let i = 1; i < out.length; i++) len += Math.hypot(out[i][0] - out[i - 1][0], out[i][1] - out[i - 1][1]);
  return { pts: out.map(p => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100]), len };
}

// ---------- where jobs are ----------
// the tile a crew drives to before starting (or resuming) a project
function jobSite(S, p) {
  const M = S.map, a = p.apply || {};
  if (p.kind === 'wire' && p.steps) {
    const s = p.steps[Math.min(p.steps.length - 1, p.done || 0)];
    if (s && s[0] === 0) return [s[1] % M.W, (s[1] / M.W) | 0];
    const b = s && S.bById.get(s[1]);
    if (b) return serviceTile(S, b) || [b.x, b.y];
  } else if (a.t === 'link' || a.t === 'ug' || a.t === 'upLink') {
    const l = S.linkById.get(a.id);
    if (l) {
      const A = S.nodeById.get(l.a);
      if ((p.progress || 0) <= 0 && A) return nodeAccess(S, A);
      const q = pointAt(l.path, linkMoving(p) ? p.progress : 0);
      if (q) return [Math.round(q.x), Math.round(q.y)];
    }
  } else if (a.id != null && S.nodeById.get(a.id)) return nodeAccess(S, S.nodeById.get(a.id));
  else if (a.t === 'batt' && a.ids && a.ids.length) { const n = S.nodeById.get(a.ids[0]); if (n) return nodeAccess(S, n); }
  else if ((a.t === 'brushUg' || a.t === 'ontBatt') && a.ids && a.ids.length) { const b = S.bById.get(a.ids[0]); if (b) return serviceTile(S, b) || [b.x, b.y]; }
  return [p.x || 0, p.y || 0];
}
// where the crew stands when the project is done (the next drive starts there)
function jobEnd(S, p) {
  const M = S.map, a = p.apply || {};
  if (p.kind === 'wire' && p.steps && p.steps.length) {
    const s = p.steps[p.steps.length - 1];
    if (s[0] === 0) return [s[1] % M.W, (s[1] / M.W) | 0];
    const b = S.bById.get(s[1]);
    if (b) return serviceTile(S, b) || [b.x, b.y];
  } else if (a.t === 'link' || a.t === 'ug' || a.t === 'upLink') {
    const l = S.linkById.get(a.id);
    if (l) { const q = pointAt(l.path, linkMoving(p) ? 1 : 0); if (q) return [Math.round(q.x), Math.round(q.y)]; }
  } else if ((a.t === 'batt' || a.t === 'brushUg' || a.t === 'ontBatt') && a.ids && a.ids.length) {
    const id = a.ids[a.ids.length - 1];
    const n = a.t === 'batt' ? S.nodeById.get(id) : null, b = n ? null : S.bById.get(id);
    if (n) return nodeAccess(S, n);
    if (b) return serviceTile(S, b) || [b.x, b.y];
  }
  return jobSite(S, p);
}
// short trunk upgrades happen at the near end; new cable and long re-cabling move along the route
const linkMoving = p => p.apply.t !== 'upLink' || p.dur > 0.035 * BUILD_TIME_SCALE;

// Repair order: offices first, then whatever knocks out the most customers (a fiber hub serving
// hundreds of homes before a cable run nobody hangs off). `cust` = customers behind each node/link.
const damagePriority = (o, cust) => o.type === 'co' ? 1e6 : o.type === 'hub' ? 9e5 : (cust.get(o.id) || 0) + (o.a ? 5 : 3) + (o.type === 'tower' ? 50 : 0);
function customersBehind(S) {
  const G = S.state, m = new Map();
  for (const b of G.buildings) {
    const v = Math.max(b.lines || 0, b.bb || 0);
    if (!v || !b.node) continue;
    let n = S.nodeById.get(b.node);
    for (let g = 0; n && g < 12; g++) {
      m.set(n.id, (m.get(n.id) || 0) + v);
      if (n.link != null) m.set(n.link, (m.get(n.link) || 0) + v); // its uplink
      n = n.parent != null ? S.nodeById.get(n.parent) : null;
    }
  }
  return m;
}
function damageSite(S, o) {
  if (o.path) { const q = pointAt(o.path, 0.5); return [Math.round(q.x), Math.round(q.y)]; }
  return nodeAccess(S, o);
}

// ---------- crew slots ----------
function depotFor(S, from) {
  const G = S.state;
  let best = null, bd = Infinity;
  for (const n of G.nodes) {
    if (n.type !== 'co' || !isLive(n)) continue;
    const a = nodeAccess(S, n);
    const d = from ? Math.abs(a[0] - from[0]) + Math.abs(a[1] - from[1]) : 0;
    if (d < bd) { bd = d; best = a; }
    if (!from) break;
  }
  if (best) return best;
  const hub = G.nodes.find(n => n.type === 'hub');
  return hub ? nodeAccess(S, hub) : [Math.floor(S.map.W / 2), Math.floor(S.map.H / 2)];
}
const newSlot = (slot, kind, at) => ({ slot, kind, state: 'idle', x: at[0], y: at[1], projectId: null, targetId: null, targetType: null, route: null, routeT: 1, routeLen: 0, dest: null, end: null });

// Keep one slot per crew (line crews, repair crews plus any pre-staged extra repair crews). Firing a crew
// lets go of a parked truck first; a busy crew's job goes back to the queue with its progress kept.
export function syncCrewSlots(S) {
  const G = S.state;
  if (!G.crewSlots) G.crewSlots = [];
  const want = { line: Math.max(1, G.crews.line), repair: Math.max(0, G.crews.repair + (G._prestaged > G.time.year ? 3 : 0)) };
  for (const kind of ['line', 'repair']) {
    const mine = G.crewSlots.filter(c => c.kind === kind);
    if (mine.length === want[kind]) continue;
    if (mine.length < want[kind]) {
      const used = new Set(G.crewSlots.map(c => c.slot));
      const at = depotFor(S, null);
      for (let k = mine.length; k < want[kind]; k++) { let id = 0; while (used.has(id)) id++; used.add(id); G.crewSlots.push(newSlot(id, kind, at)); }
    } else {
      const rank = c => c.state === 'idle' ? 0 : c.state === 'return' ? 1 : c.state === 'drive' ? 2 : 3;
      const drop = new Set(mine.slice().sort((a, b) => rank(a) - rank(b) || b.slot - a.slot).slice(0, mine.length - want[kind]));
      G.crewSlots = G.crewSlots.filter(c => !drop.has(c));
    }
    G._rev.work = (G._rev.work || 0) + 1;
  }
}

function posOf(c) {
  if ((c.state === 'drive' || c.state === 'return') && c.route) { const q = pointAt(c.route, c.routeT); if (q) return [q.x, q.y]; }
  return [c.x, c.y];
}
function driveTo(S, c, at, label, state = 'drive') {
  const from = posOf(c);
  const r = planRoute(S, from, at);
  c.x = from[0]; c.y = from[1];
  c.route = r.pts; c.routeLen = r.len; c.routeT = 0;
  c.dest = { x: at[0], y: at[1], label };
  c.state = state;
  if (r.len < 0.05) arrive(c);
}
function arrive(c) {
  c.routeT = 1;
  if (c.dest) { c.x = c.dest.x; c.y = c.dest.y; }
  c.state = c.state === 'drive' ? 'work' : 'idle';
}
// a crew's job is over (done, cancelled or repaired): it stands where the work ended
function release(c) {
  const p = c.state === 'work' && c.end ? c.end : posOf(c);
  c.x = p[0]; c.y = p[1];
  c.projectId = null; c.targetId = null; c.targetType = null; c.end = null;
  c.state = 'free';
}
// Repair crews are based at different offices (round robin over the live COs), so the nearest one is
// never far from a failure; line crews go back to the nearest yard.
function repairYard(S, c) {
  const G = S.state;
  const cos = G.nodes.filter(n => n.type === 'co' && isLive(n));
  if (!cos.length) return null;
  const rs = (G.crewSlots || []).filter(s => s.kind === 'repair').sort((a, b) => a.slot - b.slot);
  const k = Math.max(0, rs.indexOf(c));
  return nodeAccess(S, cos[k % cos.length]);
}
function goHome(S, c) {
  const from = posOf(c);
  const d = (c.kind === 'repair' && repairYard(S, c)) || depotFor(S, from);
  if (Math.abs(d[0] - from[0]) + Math.abs(d[1] - from[1]) < 0.05) { c.x = d[0]; c.y = d[1]; c.state = 'idle'; c.dest = { x: d[0], y: d[1], label: 'Yard' }; return; }
  if (c.state === 'return' && c.dest && c.dest.x === d[0] && c.dest.y === d[1]) return;
  c.state = 'free';
  driveTo(S, c, d, 'Back to the yard', 'return');
}

// One sim step: free crews whose job ended, hand out ready work (nearest free crew to each job), send idle
// crews home, move trucks along their routes. dy = game years this step.
export function crewStep(S, dy) {
  const G = S.state;
  syncCrewSlots(S);
  const slots = G.crewSlots;
  const instant = G.god && G.godOpts && G.godOpts.instant;
  const speed = G.mode === 'sandbox' ? 6 : 1;
  let changed = false;
  let haveIds = null;
  // 1) jobs that ended (done, cancelled, repaired)
  for (const c of slots) {
    if (c.kind === 'line' && c.projectId != null) {
      if (!haveIds) { haveIds = new Set(); for (const p of G.projects) haveIds.add(p.id); }
      if (!haveIds.has(c.projectId)) { release(c); changed = true; }
    } else if (c.kind === 'repair' && c.targetId != null) {
      const o = c.targetType === 'link' ? S.linkById.get(c.targetId) : S.nodeById.get(c.targetId);
      if (!o || !(o.dmg > 0)) { release(c); changed = true; }
    }
  }
  // 2) line crews take ready projects in queue order
  const free = slots.filter(c => c.kind === 'line' && c.projectId == null);
  if (free.length && G.projects.length) {
    const taken = new Set();
    for (const c of slots) if (c.kind === 'line' && c.projectId != null) taken.add(c.projectId);
    if (taken.size < G.projects.length) {
      for (const p of readyQueue(S, taken)) {
        if (!free.length) break;
        const site = jobSite(S, p);
        let bi = 0, bd = Infinity;
        for (let i = 0; i < free.length; i++) { const q = posOf(free[i]); const d = Math.abs(q[0] - site[0]) + Math.abs(q[1] - site[1]); if (d < bd) { bd = d; bi = i; } }
        const c = free.splice(bi, 1)[0];
        c.projectId = p.id; c.end = jobEnd(S, p);
        driveTo(S, c, site, p.label);
        changed = true;
      }
    }
  }
  // 3) repair crews spread over the damage, most important first, then double up
  const freeR = slots.filter(c => c.kind === 'repair' && c.targetId == null);
  if (freeR.length) {
    const items = [];
    for (const n of G.nodes) if (n.dmg > 0) items.push(n);
    for (const l of G.links) if (l.dmg > 0) items.push(l);
    if (items.length) {
      const count = new Map();
      for (const c of slots) if (c.kind === 'repair' && c.targetId != null) count.set(c.targetId, (count.get(c.targetId) || 0) + 1);
      const sites = new Map(items.map(o => [o, damageSite(S, o)]));
      const cust = customersBehind(S);
      for (const c of freeR) {
        const q = posOf(c);
        let best = null, bk = Infinity;
        for (const o of items) {
          const s = sites.get(o);
          const k = (count.get(o.id) || 0) * 1e12 - damagePriority(o, cust) * 1e3 + Math.abs(q[0] - s[0]) + Math.abs(q[1] - s[1]);
          if (k < bk) { bk = k; best = o; }
        }
        count.set(best.id, (count.get(best.id) || 0) + 1);
        c.targetId = best.id; c.targetType = best.path ? 'link' : 'node';
        driveTo(S, c, sites.get(best), `Repair: ${best.dmgCause || 'damage'}`);
      }
      changed = true;
    }
  }
  // 4) nothing to do: back to the nearest CO yard
  for (const c of slots) if (c.state === 'free') { goHome(S, c); changed = true; }
  // parked repair crews move to their own yard (a new office joins the round robin)
  for (const c of slots) if (c.kind === 'repair' && c.state === 'idle' && c.targetId == null) {
    const d = repairYard(S, c);
    if (d && (Math.abs(d[0] - c.x) + Math.abs(d[1] - c.y)) >= 0.05) { goHome(S, c); changed = true; }
  }
  // 5) trucks on the road
  const per = drivePerYear() * speed * dy;
  for (const c of slots) {
    if (c.state !== 'drive' && c.state !== 'return') continue;
    c.routeT = instant ? 1 : Math.min(1, c.routeT + per / Math.max(1e-6, c.routeLen));
    if (c.routeT >= 1) { arrive(c); changed = true; }
  }
  // repair crews on site per damaged item: events.repairs() caps each item's repair rate by this
  const on = S._repairOnSite || (S._repairOnSite = new Map());
  on.clear();
  for (const c of slots) if (c.kind === 'repair' && c.state === 'work' && c.targetId != null) on.set(c.targetId, (on.get(c.targetId) || 0) + 1);
  if (changed) G._rev.work = (G._rev.work || 0) + 1;
}
// damage units the crews on site can fix on this item in dy game years (S.repairCap, read by events.repairs)
export function repairCapFor(S, o, dy) {
  const n = S._repairOnSite ? S._repairOnSite.get(o.id) || 0 : 0;
  return n * CREWS.repairRatePerCrew * 52 * dy;
}

// ---------- what a crew on site is doing ----------
function workPos(S, p, prog) {
  const M = S.map, a = p.apply || {};
  let pos = null, stage = 'build', targetType = null, targetId = null;
  if (p.kind === 'wire') {
    const w = p.w || (p.w = stepWeights(p));
    const k = Math.min(p.steps.length - 1, p.done || 0);
    const s = p.steps[k];
    if (s && s[0] === 0) {
      const x = s[1] % M.W, y = (s[1] / M.W) | 0;
      const prev = k > 0 && p.steps[k - 1][0] === 0 ? p.steps[k - 1][1] : s[1];
      const px = prev % M.W, py = (prev / M.W) | 0;
      pos = { x: x + 0.5, z: y + 0.5, heading: prev === s[1] ? 0 : headingOf(px, py, x, y), target: poleSpot(M, x, y) };
      stage = s[2] === 3 || s[2] === 4 ? 'trench' : 'cable';
      if ((p.done || 0) === 0 && prog < (w[0] || 0) * 0.3) stage = 'setup';
    } else if (s) {
      const b = S.bById.get(s[1]);
      if (b) {
        const st = serviceTile(S, b) || [b.x, b.y];
        const f = b.foot || 1;
        pos = { x: st[0] + 0.5, z: st[1] + 0.5, heading: Math.abs(st[0] - b.x) > Math.abs(st[1] - b.y) ? Math.PI / 2 : 0, target: [b.x + f / 2, b.y + f / 2] };
        stage = 'drop'; targetType = 'building'; targetId = b.id; pos.ug = !!s[2];
      }
    }
  } else if (a.t === 'link' || a.t === 'ug' || a.t === 'upLink') {
    const l = S.linkById.get(a.id);
    if (l) {
      pos = along(l.path, linkMoving(p) ? prog : 0);
      // aim at the pole line of the tile the crew is on
      if (pos && !l.ug && a.t !== 'ug') pos.target = poleSpot(M, Math.floor(pos.x), Math.floor(pos.z));
      stage = a.t === 'ug' ? 'trench' : a.t === 'link' ? (p.kind === 'feeder' ? 'feeder' : 'cable') : 'upgrade';
      targetType = 'link'; targetId = l.id;
    }
  } else if (a.id != null && S.nodeById.get(a.id)) {
    const n = S.nodeById.get(a.id);
    pos = atNode(S, n);
    stage = a.t === 'node' ? 'build' : a.t === 'splice' ? 'splice' : 'upgrade';
    targetType = 'node'; targetId = n.id;
  } else if (a.t === 'batt' && a.ids && a.ids.length) {
    const n = S.nodeById.get(a.ids[Math.min(a.ids.length - 1, Math.floor(prog * a.ids.length))]);
    if (n) { pos = atNode(S, n); targetType = 'node'; targetId = n.id; }
    stage = 'upgrade';
  } else if ((a.t === 'brushUg' || a.t === 'ontBatt') && a.ids && a.ids.length) {
    const b = S.bById.get(a.ids[Math.min(a.ids.length - 1, Math.floor(prog * a.ids.length))]);
    if (b) { const st = serviceTile(S, b) || [b.x, b.y]; pos = { x: st[0] + 0.5, z: st[1] + 0.5, heading: 0, target: [b.x + 0.5, b.y + 0.5] }; targetType = 'building'; targetId = b.id; }
    stage = a.t === 'brushUg' ? 'trench' : 'upgrade';
  }
  if (!pos) pos = { x: (p.x || 0) + 0.5, z: (p.y || 0) + 0.5, heading: 0 };
  return { pos, stage, targetType, targetId };
}

// ---------- the picture for the renderer and UI ----------
export function workView(S) {
  const G = S.state, M = S.map;
  const crews = [], plans = [];
  const slots = G.crewSlots || [];
  const projById = new Map();
  for (const p of G.projects) projById.set(p.id, p);
  // interpolate between sim steps (S._accH: game hours accumulated but not yet stepped)
  const ey = !G.time.paused && S._accH ? S._accH / 24 / 12 : 0;
  const speed = G.mode === 'sandbox' ? 6 : 1;
  let busyL = 0, busyR = 0, idleL = 0, idleR = 0;
  const assigned = new Set();
  for (const c of slots) {
    let p = c.kind === 'line' && c.projectId != null ? projById.get(c.projectId) : null;
    const o = c.kind === 'repair' && c.targetId != null ? (c.targetType === 'link' ? S.linkById.get(c.targetId) : S.nodeById.get(c.targetId)) : null;
    const onRoad = (c.state === 'drive' || c.state === 'return') && c.route;
    const routeT = onRoad ? Math.min(1, c.routeT + ey * drivePerYear() * speed / Math.max(1e-6, c.routeLen)) : (c.routeT ?? 1);
    let pos, stage, label, progress = 0, targetType = null, targetId = null;
    let state = c.state === 'free' ? 'idle' : c.state;
    if (onRoad) { const q = along(c.route, routeT); pos = { x: q.x, z: q.z, heading: q.heading, target: null }; }
    if (p) {
      busyL++; assigned.add(p.id);
      const prog = Math.max(0, Math.min(1, p.progress + (c.state === 'work' ? ey * speed / Math.max(1e-9, p.dur) : 0)));
      progress = prog; label = p.label;
      if (c.state === 'work') { const w = workPos(S, p, prog); pos = w.pos; stage = w.stage; targetType = w.targetType; targetId = w.targetId; }
      else { stage = 'drive'; const w = workPos(S, p, prog); targetType = w.targetType; targetId = w.targetId; }
    } else if (o) {
      busyR++;
      label = `Repair: ${o.dmgCause || 'damage'}`;
      progress = o.dmgMax ? Math.max(0, Math.min(1, 1 - o.dmg / o.dmgMax)) : 0;
      targetType = o.path ? 'link' : 'node'; targetId = o.id;
      if (c.state === 'work') { pos = o.path ? along(o.path, 0.5) : atNode(S, o); stage = 'repair'; }
      else stage = 'drive';
    } else {
      if (c.kind === 'line') idleL++; else idleR++;
      // A slot whose project or repair is gone (finished or cancelled since the last crew step: projects
      // complete after crewStep in a sim step) is not released until the next crewStep. Report it as that
      // release will leave it: standing where the work ended (not back at the job's first tile), or still
      // on the road if it was driving there; never as 'work' / 'drive' with nothing to do.
      if (c.state === 'work') { state = 'idle'; if (c.kind === 'line' && c.end) pos = { x: c.end[0] + 0.5, z: c.end[1] + 0.5, heading: 0, target: null }; }
      else if (c.state === 'drive') state = 'return';
      stage = state === 'return' ? 'return' : 'idle';
      label = STAGE_LABEL[stage];
      p = null;
    }
    if (!pos) {
      const last = c.route && c.route.length > 1 ? pointAt(c.route, 1) : null;
      pos = { x: c.x + 0.5, z: c.y + 0.5, heading: last ? last.heading : 0, target: null };
    }
    crews.push({
      id: 'c' + c.slot, slot: c.slot, kind: c.kind, state,
      projectId: p ? p.id : null, stage, stageLabel: STAGE_LABEL[stage] || 'Working', label, progress,
      x: pos.x, z: pos.z, heading: pos.heading || 0, target: pos.target || null, targetType, targetId, ug: !!pos.ug,
      route: c.route || null, routeT, dest: c.dest ? { x: c.dest.x + 0.5, z: c.dest.y + 0.5, label: c.dest.label } : null,
    });
  }
  const co = G.nodes.find(n => n.type === 'co' && !n.constructing);
  const depot = co ? atNode(S, co) : null;
  const working = new Set(workingProjects(S).map(p => p.id));
  // planned work: survey stakes for street cable that isn't built yet, and homes waiting for a drop
  for (const p of G.projects) {
    if (p.kind !== 'wire') continue;
    const tiles = [], drops = [];
    for (let k = p.done || 0; k < p.steps.length; k++) {
      const s = p.steps[k];
      if (s[0] === 0) tiles.push([s[1] % M.W, (s[1] / M.W) | 0, s[2]]); else drops.push(s[1]);
    }
    plans.push({ projectId: p.id, active: working.has(p.id), auto: !!p.auto, tiles, drops, progress: p.progress });
  }
  const queued = G.projects.filter(p => !assigned.has(p.id)).map(p => {
    // markers stand on the street: node work at the node's access tile
    const n = p.apply && p.apply.id != null && p.apply.t !== 'link' && p.apply.t !== 'upLink' && p.apply.t !== 'ug' ? S.nodeById.get(p.apply.id) : null;
    const at = n ? nodeAccess(S, n) : [p.x || 0, p.y || 0];
    return { projectId: p.id, label: p.label, x: at[0] + 0.5, z: at[1] + 0.5, kind: p.kind || p.apply.t, blocked: !!(p.after && p.after.length && p.after.some(id => projById.has(id))) };
  });
  return { crews, plans, queued, busy: { line: busyL, repair: busyR }, idle: { line: idleL, repair: idleR, depot }, rev: (G._rev.work || 0) };
}
