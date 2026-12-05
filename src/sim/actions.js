// Player commands. Every action takes (S, args, dry) and returns {ok, msg, cost, id?}.
// dry=true computes cost/validity without side effects (used by sim.estimate for previews).
import {
  CO_COST, CO_BUILD_YEARS, CO_DEFAULT_RECT, CO_MAX_RECT, CABINETS, SWITCHES, SWITCH_ORDER, PORT_SHELF, POWER_TIERS, LINK_TIERS,
  LINK_TIER_ORDER, CABLE_COST, COSTS, CONNECT_COST, PON, PON_ORDER, ACCESS, CREWS, RULE_DEFS, TERRAIN, ROAD, TILE_KFT, curveAt, GLOSSARY,
  DIST, TOWER_FIBER_YEAR, START_YEAR, END_YEAR, BUILD_TIME_SCALE,
} from '../config.js';
import { planWire, fiberPass, serviceTile, straightTiles, nodeAccess, tieIn } from './plant.js';
import { clampRect, inRect, rectArea, fmtMoney, snapPath, clamp, rectIntersects } from './util.js';
import { autoRoute, linkLenKft, coOf, nodeCenter, isLive, assignServing, nodeFoot, vectoringYear } from './network.js';
import { creditLimitOf, bbPrice } from './economy.js';
import { removeLink, refreshOutages, isPowered, godDisaster } from './events.js';
import { registerSimRouting, cabinetFit } from './routing.js';
import { inArea } from './areas.js';
import { ispRehome } from './isps.js';

const ok = (cost, msg = '', extra = {}) => ({ ok: true, cost, msg, ...extra });
const no = (msg, cost = 0) => ({ ok: false, cost, msg });

export function bestSwitch(y) { return y >= SWITCHES.soft.year ? 'soft' : y >= SWITCHES.digital.year ? 'digital' : 'xbar'; }
export function bestTrunk(y) { return y >= 2012 ? 'ge100' : y >= 2003 ? 'ge10' : y >= 1997 ? 'oc48' : y >= 1994 ? 'oc12' : y >= 1990 ? 'oc3' : 't1'; }
export function adslYear(G) { return G.rd.dsl ? ACCESS.adsl.rdYear : ACCESS.adsl.year; }

// ---------- money ----------
export function affordable(S, cost) {
  const G = S.state;
  if (G.mode === 'sandbox') return true;
  if (G.bond) return cost <= (G.bond.capex || 0) + Math.max(0, G.fin.cash - 200000) * 0.25;
  const room = creditLimitOf(G) - G.fin.debt;
  return G.fin.cash + room >= cost;
}
// Pay for something. Callers check affordable() first; if cash runs out the treasurer draws on the credit line,
// but never past the limit: beyond it the bill stays unpaid (cash negative) and the month-end treasurer deals with
// it (a draw if room opens up, else the bondholders). Only network capex counts toward a consent decree.
export function spend(S, cost, area, capex = true) {
  const G = S.state;
  if (cost <= 0) return;
  if (G.mode === 'sandbox') { if (capex) G._monthCapex = (G._monthCapex || 0) + cost; return; }
  if (G.bond) G.bond.capex = Math.max(0, (G.bond.capex || 0) - cost);
  G.fin.cash -= cost;
  if (G.fin.cash < 0 && G.bond) { G.bond.owed += -G.fin.cash; G.fin.cash = 0; }
  if (G.fin.cash < 0) {
    const room = Math.max(0, creditLimitOf(G) - G.fin.debt);
    const need = Math.min(-G.fin.cash + 25000, room);
    if (need > 0) { G.fin.debt += need; G.fin.cash += need; S.news(`Drew ${fmtMoney(need)} on the credit line to pay contractors.`, 'finance'); }
    if (G.fin.cash < 0) S.news(`The credit line is maxed out: ${fmtMoney(-G.fin.cash)} owed to contractors until money comes in.`, 'warn');
  }
  if (capex) {
    G._monthCapex = (G._monthCapex || 0) + cost; G.fin.rateBase += cost;
    if (G.reg.decree) G.reg.decree.spent += cost;
  }
}
export function charge(S, cost, dry) {
  if (!affordable(S, cost)) return no(S.state.bond ? `The bondholders won't release ${fmtMoney(cost)} yet.` : `Not enough cash or credit (${fmtMoney(cost)}).`, cost);
  return null;
}

// ---------- projects ----------
// p.dur is given at the old pace (a year = 180 s at 1x); BUILD_TIME_SCALE keeps the real-time duration.
export function addProject(S, p) {
  const G = S.state;
  const proj = { id: G.nextId++, progress: 0, started: G.time.year, ...p };
  proj.dur = (proj.dur || 0.02) * BUILD_TIME_SCALE;
  if (!proj.apply) proj.apply = { t: 'none' };
  G.projects.push(proj);
  G._rev.work = (G._rev.work || 0) + 1;
  return proj;
}

// Drop queued or running jobs that would work on a link or node that is gone or replaced (a removed or
// re-parented link, a demolished site). Crews on them are released by the crew step (work.js).
export function cancelProjectsFor(S, { linkId, nodeId }) {
  const G = S.state;
  const id = linkId != null ? linkId : nodeId;
  if (id == null) return 0;
  const before = G.projects.length;
  G.projects = G.projects.filter(p => {
    const a = p.apply || {};
    if (a.id === id) return false;
    if (nodeId != null && a.t === 'batt' && a.ids) { a.ids = a.ids.filter(x => x !== nodeId); if (!a.ids.length) return false; }
    if (nodeId != null && a.nodes) a.nodes = a.nodes.filter(x => x !== nodeId);
    return true;
  });
  const n = before - G.projects.length;
  if (n) G._rev.work = (G._rev.work || 0) + 1;
  return n;
}

const resetPeaks = o => { if (o && o._load) { o._load.peakBlock = 0; o._load.peakUtil = 0; o._load.peakData = 0; o._load.peakVoice = 0; } };
export function applyProject(S, p) {
  const G = S.state;
  const a = p.apply;
  const n = a.id != null ? S.nodeById.get(a.id) : null;
  resetPeaks(n); resetPeaks(a.id != null ? S.linkById.get(a.id) : null);
  switch (a.t) {
    case 'node': if (n) {
      n.constructing = false; n.progress = 1; S.news(`${n.name} is in service.`, 'build', n.x, n.y);
      S._access && S._access.delete(n.id);
      if (n.type === 'cab' && n.kind === 'fdh') fiberPass(S, n); else tieIn(S, n);
    } break;
    case 'splice': if (n) {
      n.spliced = true;
      // then the crew wires any homes in the new area that have never had service
      const want = G.buildings.filter(b => !b.wired && !b.constructing && inArea(S, n, b.x, b.y));
      if (want.length) { assignServing(S); const r = ACTIONS.wire(S, { ids: want.map(b => b.id), quiet: true, after: [] }, false); if (r.ok) S.news(`${n.name}: crews are wiring ${r.homes} new homes in its area.`, 'build', n.x, n.y); }
    } break;
    // a fiber hub's crew has passed a tract's homes (routing.js addTract): the tract joins its area
    case 'tractPass': if (n) {
      if (!(n.tracts || []).includes(a.tract)) n.tracts = [...(n.tracts || []), a.tract];
      if (!n.constructing) fiberPass(S, n);
      S.news(`${n.name}: fiber now passes the added tract.`, 'build', n.x, n.y);
    } break;
    case 'batt': for (const id of a.ids) { const c = S.nodeById.get(id); if (c) c.batteryHrs = Math.max(c.batteryHrs || 0, a.hrs || 8); } break;
    case 'link': { const l = S.linkById.get(a.id); if (l) { l.constructing = false; l.progress = 1; } break; }
    case 'upNode': if (n) applyNodeUpgrade(S, n, a.what, a.arg); break;
    case 'upLink': { const l = S.linkById.get(a.id); if (l) { if (LINK_TIERS[a.tier].medium !== l.medium) { l.medium = LINK_TIERS[a.tier].medium; l.cond = 1; } l.tier = a.tier; l.units = a.units; } break; }
    case 'ug': { const l = S.linkById.get(a.id); if (l) { l.ug = true; l.cond = Math.max(l.cond, 0.85); } break; }
    case 'brushUg': for (const i of (a.tiles || [])) if (G.dist[i] === 1 || G.dist[i] === 2) G.dist[i] = 4; G._rev.plant = (G._rev.plant || 0) + 1;
      for (const id of a.ids) { const b = S.bById.get(id); if (b) b.ug = true; } for (const id of (a.nodes || [])) { const nn = S.nodeById.get(id); if (nn) { nn.plantUG = true; nn.plantCond = Math.max(nn.plantCond ?? 1, 0.9); } } break;
    case 'coils': if (n) { n.coils = a.arg; } break;
    case 'ontBatt': for (const id of a.ids) { const b = S.bById.get(id); if (b) b.ontBatt = true; } break;
    case 'none': break;
  }
  G._rev.network++; G._rev.layer++;
  assignServing(S);
  refreshOutages(S);
}

// Free line crews (G.crewSlots, see work.js) take projects in queue order; a project waits until the projects
// it is `after` are done. Jobs the auto-wiring rule ordered only get crews nothing more urgent needs.
export function readyQueue(S, taken) {
  const G = S.state;
  const ids = new Set(G.projects.map(p => p.id));
  const out = [];
  for (const pass of [0, 1]) for (const p of G.projects) {
    if (taken && taken.has(p.id)) continue;
    if ((pass === 0) === !!(p.kind === 'wire' && p.auto)) continue;
    if (p.after && p.after.some(id => ids.has(id))) continue;
    out.push(p);
  }
  return out;
}
// Projects with their crew on site (driving there doesn't count): only these make progress.
export function workingProjects(S) {
  const on = new Set();
  for (const c of S.state.crewSlots || []) if (c.kind === 'line' && c.state === 'work' && c.projectId != null) on.add(c.projectId);
  return on.size ? S.state.projects.filter(p => on.has(p.id)) : [];
}
// Ids of projects a crew has taken (driving to it or on site).
export function assignedProjects(S) {
  const on = new Set();
  for (const c of S.state.crewSlots || []) if (c.kind === 'line' && c.projectId != null) on.add(c.projectId);
  return on;
}

export function progressProjects(S, dy) {
  const G = S.state;
  if (!G.projects.length) return;
  const active = workingProjects(S);
  const speed = G.mode === 'sandbox' ? 6 : 1;
  const instant = G.god && G.godOpts && G.godOpts.instant;
  const done = [];
  for (const p of active) {
    p.progress = instant ? 1 : p.progress + dy / Math.max(0.002 * BUILD_TIME_SCALE, p.dur) * speed;
    const tgt = p.apply.t === 'node' ? S.nodeById.get(p.apply.id) : p.apply.t === 'link' ? S.linkById.get(p.apply.id) : null;
    if (tgt) tgt.progress = Math.min(1, p.progress);
    if (p.kind === 'wire') wireSteps(S, p);
    if (p.progress >= 1) done.push(p);
  }
  if (done.length) {
    G.projects = G.projects.filter(p => !done.includes(p));
    G._rev.work = (G._rev.work || 0) + 1;
    for (const p of done) { applyProject(S, p); S.emit('projectDone', p); }
  }
}

// Apply a wiring job's steps as the crew works through them: street cable tile by tile, then each drop.
function wireSteps(S, p) {
  const G = S.state;
  if (!p.w) p.w = stepWeights(p);
  const f = Math.min(1, p.progress);
  let changed = false;
  while ((p.done || 0) < p.steps.length && p.w[p.done || 0] <= f + 1e-9) {
    const s = p.steps[p.done || 0];
    p.done = (p.done || 0) + 1;
    if (s[0] === 0) { if (!G.dist[s[1]]) G.dist[s[1]] = s[2]; changed = true; }
    else {
      const b = S.bById.get(s[1]);
      if (b && !b.wired) { b.wired = true; b.ug = b.ug || !!s[2]; connectNow(S, b); G._monthInstall = (G._monthInstall || 0) + DIST.installFee * (b.biz ? 2 : 1); S.emit('wired', { id: b.id, x: b.x, y: b.y }); G._rev.buildings++; }
      changed = true;
    }
  }
  if (changed) { G._rev.plant = (G._rev.plant || 0) + 1; G._rev.work = (G._rev.work || 0) + 1; G._rev.layer++; }
}
// cumulative end-fraction of each step (setup first)
export function stepWeights(p) {
  const d = s => s[0] === 0 ? (s[2] === 3 || s[2] === 4 ? DIST.durTrenchTile : DIST.durAerialTile) : (s[2] ? DIST.durDropUG : DIST.durDropAerial);
  let tot = DIST.durSetup; for (const s of p.steps) tot += d(s);
  let acc = DIST.durSetup; const w = [];
  for (const s of p.steps) { acc += d(s); w.push(acc / tot); }
  return w;
}
// Dial tone right away when the drop goes in (as far as switch ports allow)
function connectNow(S, b) {
  const G = S.state;
  const n = b.node ? S.nodeById.get(b.node) : null;
  if (!n || b.voiceQ <= 0 || b.out) return;
  const want = Math.max(b.want || 0, b.waiting || 0, b.lines);
  if (b.fiber) { b.lines = want; b.waiting = 0; return; }
  const co = n.type === 'co' ? n : coOf(S, n);
  if (!co) return;
  if (co._portLines == null) countPorts(S); // transient: recount after a load
  const used = (co._portLines || 0) + (co._newLines || 0); // ports counted at the last month-end, plus since
  const add = Math.max(0, Math.min(want - b.lines, co.ports - used));
  co._newLines = (co._newLines || 0) + add;
  b.lines += add; b.waiting = Math.max(0, want - b.lines); if (!b.waiting) b.waitMo = 0;
}

// Copper lines on each CO's switch ports and each cabinet (normally counted at month-end by monthly()),
// plus the local ISPs' PRI channels on their office's ports (isps.js ispMonthly adds them at month-end).
export function countPorts(S) {
  const G = S.state;
  for (const n of G.nodes) { if (n.type === 'co') { n._portLines = 0; n._newLines = 0; } if (n.type === 'cab') n._lineUse = 0; }
  for (const b of G.buildings) {
    if (!b.node || !b.lines || b.fiber) continue;
    const n = S.nodeById.get(b.node); if (!n) continue;
    const co = n.type === 'co' ? n : coOf(S, n);
    if (co) co._portLines += b.lines;
    if (n.type === 'cab') n._lineUse += b.lines;
  }
  for (const n of G.nodes) if (n.type === 'isp' && n.lines > 0 && n.co != null) { const co = S.nodeById.get(n.co); if (co && co.type === 'co') co._portLines += n.lines; }
}

// Auto-routed cable path (A* over the map), cached so estimate() and act() price the same path cheaply.
function routeFor(S, from, to) {
  const G = S.state;
  const key = from[0] + ',' + from[1] + '>' + to[0] + ',' + to[1] + '@' + G._rev.buildings + ':' + G.buildings.length + ':' + G.nodes.length;
  const C = S._routeCache || (S._routeCache = new Map());
  let r = C.get(key);
  if (!r) { r = autoRoute(S, from, to); if (C.size > 64) C.clear(); C.set(key, r); }
  return r.map(p => p.slice());
}
// A requested serving rect, clamped to the map, the unlocked area and the cabinet's max size.
function fitRect(S, rect, max) {
  const U = S.state.unlocked;
  let r = clampRect(rect, S.map.W, S.map.H);
  r = { x0: Math.max(r.x0, U.x0), y0: Math.max(r.y0, U.y0), x1: Math.min(r.x1, U.x1), y1: Math.min(r.y1, U.y1) };
  if (r.x1 - r.x0 + 1 > max) r.x1 = r.x0 + max - 1;
  if (r.y1 - r.y0 + 1 > max) r.y1 = r.y0 + max - 1;
  return r;
}

// ---------- validity helpers ----------
function tileFree(S, x, y, allowRoad) {
  const M = S.map, G = S.state;
  if (!M.inb(x, y) || !inRect(G.unlocked, x, y)) return 'Outside the area you can build in yet';
  const i = M.idx(x, y);
  if (S.nAt[i] >= 0) return 'Something is already here';
  if (S.bAt[i] >= 0) return 'A building is in the way';
  if (M.road[i] === ROAD.FREEWAY) return 'Not on the freeway';
  if (!allowRoad && M.road[i]) return 'Not in the street';
  if (M.terrain[i] === TERRAIN.WASH) return 'Not in the flood channel';
  if (M.clear && M.clear[i]) return 'Not on the boulevard\'s paved corner';
  return '';
}
function nearestNode(S, x, y, types, filter = () => true) {
  let best = null, bd = Infinity;
  for (const n of S.state.nodes) {
    if (!types.includes(n.type) || !filter(n)) continue;
    const d = Math.abs(n.x - x) + Math.abs(n.y - y);
    if (d < bd) { bd = d; best = n; }
  }
  return best;
}
function cableCost(S, lenKft, medium, ug) {
  const c = CABLE_COST[medium];
  return lenKft * (ug ? c.ugPerKft : c.aerialPerKft);
}
function linkDur(lenKft, ug) { return 0.02 + lenKft * (ug ? 0.012 : 0.004); }
function defaultRect(S, x, y, size) {
  const h = Math.floor(size / 2);
  const r = clampRect({ x0: x - h, y0: y - h, x1: x - h + size - 1, y1: y - h + size - 1 }, S.map.W, S.map.H);
  const U = S.state.unlocked;
  return { x0: Math.max(r.x0, U.x0), y0: Math.max(r.y0, U.y0), x1: Math.min(r.x1, U.x1), y1: Math.min(r.y1, U.y1) };
}
function unitsInRect(S, r) {
  let u = 0;
  for (const b of S.state.buildings) if (inRect(r, b.x, b.y)) u += b.units;
  return u;
}
function newLinkRecord(S, a, b, path, tier, units, ug) {
  const G = S.state;
  const t = LINK_TIERS[tier];
  return { id: G.nextId++, a: a.id, b: b.id, path, tier, units, medium: t.medium, ug: !!ug, built: G.time.year, constructing: true, progress: 0, cond: 1, dmg: 0, lenKft: linkLenKft(path) };
}
// What it costs a fiber hub to take in `units` homes: the fiber pass per unit (cheaper with fiber R&D) plus
// OLT ports on its CO sized for 60% take-up at 32 homes a port (at least `minPorts`). Used when a hub is
// built (buildCabinet) and when a tract is added to one (routing.js addTract), so both charge the same.
export function fiberPassCost(S, co, units, minPorts = 0) {
  const pass = units * CONNECT_COST.fttpPassPerUnit * (S.state.rd.fiber ? 0.85 : 1);
  const ports = Math.max(minPorts, Math.ceil(units * 0.6 / 32));
  const tech = co && co.olt ? co.olt.tech : 'bpon';
  return { pass, ports, tech, cost: pass + ports * PON[tech].oltPortCost };
}
function cabName(S, kind) {
  const n = S.state.nodes.filter(x => x.type === 'cab' && x.kind === kind).length + 1;
  return `${CABINETS[kind].short} ${n}`;
}
const CO_NAMES = ['Main Street CO', 'Orange Grove CO', 'Mesa Verde CO', 'Sycamore CO', 'Rancho Vista CO', 'Arroyo CO', 'Palm Court CO', 'Foothill CO', 'Mission CO', 'Laguna Seca CO', 'Citrus Heights CO', 'Canyon CO'];

// ---------- actions ----------
export const ACTIONS = {
  buildCO(S, { x, y }, dry) {
    const G = S.state, yr = G.time.year;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) { const e = tileFree(S, x + dx, y + dy, false); if (e) return no(e); }
    if (G.nodes.some(n => n.type === 'co' && Math.abs(n.x - x) + Math.abs(n.y - y) < 16)) return no('Too close to another Central Office');
    const parent = nearestNode(S, x, y, ['co', 'hub'], n => n.type === 'hub' || isLive(n));
    if (!parent) return no('No hub to connect to');
    const sw = bestSwitch(yr), ports = 600;
    const tier = bestTrunk(yr);
    const [px, py] = nodeCenter(parent);
    const path = routeFor(S, [x, y], [Math.round(px), Math.round(py)]);
    const len = linkLenKft(path);
    const ug = G.rules.buildStyle === 'underground';
    const units = tier === 't1' ? 8 : 1;
    const cost = CO_COST + SWITCHES[sw].portCost * ports + cableCost(S, len, LINK_TIERS[tier].medium, ug) + LINK_TIERS[tier].unitCost * units;
    const e = charge(S, cost, dry); if (e) return e;
    if (dry) return ok(cost, `New Central Office with a ${SWITCHES[sw].label}, ${ports} ports, ${LINK_TIERS[tier].label} trunk`);
    const name = CO_NAMES[G.nodes.filter(n => n.type === 'co').length % CO_NAMES.length];
    const co = { id: G.nextId++, type: 'co', x, y, name, built: yr, constructing: true, progress: 0, cond: 1, dmg: 0, out: '', plantCond: 1,
      rect: defaultRect(S, x + 1, y + 1, CO_DEFAULT_RECT), parent: parent.id, link: null, sw, ports, powerTier: 0, modems: 0, dslPorts: 0, dslTech: 'adsl', olt: null,
      colo: 0, seismic: yr > 1995, shake: false, coils: false, batteryHrs: 4, generator: false };
    const l = newLinkRecord(S, co, parent, path, tier, units, ug);
    co.link = l.id;
    G.nodes.push(co); G.links.push(l);
    spend(S, cost);
    addProject(S, { label: `Build ${name}`, dur: CO_BUILD_YEARS, apply: { t: 'node', id: co.id }, x, y });
    addProject(S, { label: `Trunk for ${name}`, dur: linkDur(len, ug), apply: { t: 'link', id: l.id }, x, y });
    S.reindex(); G._rev.network++;
    return ok(cost, `${name} under construction`, { id: co.id });
  },

  buildCabinet(S, { kind, x, y, rect: wantRect, tract, fit }, dry) {
    const G = S.state, yr = G.time.year, def = CABINETS[kind];
    if (!def) return no('Unknown cabinet');
    const avail = kind === 'fdh' ? 2001 : def.year;
    if (yr < avail) return no(`${def.label} isn't available until ${Math.floor(avail)}`);
    const e0 = tileFree(S, x, y, true); if (e0) return no(e0);
    const parent = nearestNode(S, x, y, ['co'], n => isLive(n));
    if (!parent) return no('Needs a working Central Office to connect to');
    // the brush hands each cabinet the chunk it paints; otherwise a default square around the site
    // addTract via:'cabinet' hands it a whole tract (its area is the tract, sized and priced as such)
    const T = tract != null && S.map.tracts ? S.map.tracts[tract] : null, U = G.unlocked;
    const rect = T ? { x0: Math.max(T.x0, U.x0), y0: Math.max(T.y0, U.y0), x1: Math.min(T.x1, U.x1), y1: Math.min(T.y1, U.y1) }
      : wantRect ? fitRect(S, wantRect, def.maxRect) : defaultRect(S, x, y, def.maxRect);
    const units = unitsInRect(S, rect);
    let tier, nUnits, medium;
    if (kind === 'sai') { tier = 'pairs'; nUnits = clamp(Math.ceil(units * 1.3 / 100) + 1, 2, 24); }
    else if (kind === 'dlc') { tier = yr >= 1994 ? 'oc3' : 't1'; nUnits = tier === 't1' ? clamp(Math.ceil(units * 0.12 / 24) + 2, 4, 28) : 1; }
    else if (kind === 'fttn') { tier = yr >= 2008 ? 'ge10' : 'oc12'; nUnits = 1; }
    else { tier = yr >= 2003 ? 'ge10' : 'oc12'; nUnits = 1; }
    medium = LINK_TIERS[tier].medium;
    const [px, py] = nodeCenter(parent);
    const path = routeFor(S, [x, y], [Math.round(px), Math.round(py)]);
    const len = linkLenKft(path);
    // fit: a cabinet the player sites by hand for a tract is refused where its loops would not reach
    if (T && fit) { const why = cabinetFit(S, kind, x, y, tract, parent, len); if (why) return no(why); }
    const ug = G.rules.buildStyle === 'underground';
    let cost = def.cost + cableCost(S, len, medium, ug) + LINK_TIERS[tier].unitCost * nUnits;
    let extra = 0, oltPorts = 0;
    if (kind === 'fdh') {
      // fiber passes every home in the area; OLT ports at the CO
      const fp = fiberPassCost(S, parent, units, 1);
      extra = fp.cost; oltPorts = fp.ports;
    }
    if (kind === 'fttn') extra = 96 * curveAt(CONNECT_COST.vdslPort, yr);
    cost += extra;
    const e = charge(S, cost, dry); if (e) return e;
    if (dry) return ok(cost, `${def.label}: serves ${units} units in its area, ${len.toFixed(1)} kft ${LINK_TIERS[tier].label} feeder${kind === 'fdh' ? `, passes ${units} homes with fiber` : '. Crews string the feeder, set the cabinet, then splice the homes over'}`, { rect, path });
    const cab = { id: G.nextId++, type: 'cab', kind, x, y, name: cabName(S, kind), built: yr, constructing: true, progress: 0, cond: 1, dmg: 0, out: '',
      rect, parent: parent.id, link: null, coils: false, dslPorts: kind === 'fttn' ? 96 : 0, dslTech: kind === 'fttn' ? 'vdsl' : 'adsl', vectoring: false,
      ponTech: kind === 'fdh' ? (parent.olt ? parent.olt.tech : 'bpon') : null, batteryHrs: def.powered ? 4 : 0, plantCond: 1 };
    if (T) cab.tracts = [tract];
    if (kind === 'fdh') {
      if (!parent.olt) parent.olt = { tech: cab.ponTech, ports: 0 };
      parent.olt.ports += oltPorts;
      cab.oltPorts = oltPorts; // handed back to the CO if the hub is demolished
    }
    const l = newLinkRecord(S, cab, parent, path, tier, nUnits, ug);
    cab.link = l.id;
    G.nodes.push(cab); G.links.push(l);
    spend(S, cost);
    const dur = (kind === 'fdh' ? 0.08 + units * 0.0006 : 0.05) + 0;
    // in order: string the feeder, set the cabinet, then splice the homes in its area over to it
    const pf = addProject(S, { label: `Feeder for ${cab.name}`, kind: 'feeder', dur: linkDur(len, ug), apply: { t: 'link', id: l.id }, x, y });
    const pn = addProject(S, { label: `Set ${cab.name}`, kind: 'cabinet', dur, apply: { t: 'node', id: cab.id }, x, y, after: [pf.id] });
    if (kind !== 'fdh') {
      cab.spliced = false;
      const homes = S.state.buildings.filter(b => inArea(S, cab, b.x, b.y) && b.wired).length;
      addProject(S, { label: `Splice homes to ${cab.name}`, kind: 'splice', dur: 0.006 + homes * 0.0004, apply: { t: 'splice', id: cab.id }, x, y, after: [pn.id] });
    }
    S.reindex(); G._rev.network++;
    return ok(cost, `${cab.name} under construction`, { id: cab.id });
  },

  setRect(S, { id, rect }, dry) {
    const G = S.state, n = S.nodeById.get(id);
    if (!n || !(n.type === 'co' || n.type === 'cab')) return no('Only Central Offices and cabinets have serving areas');
    const max = n.type === 'co' ? CO_MAX_RECT : CABINETS[n.kind].maxRect;
    let r = clampRect(rect, S.map.W, S.map.H);
    const U = G.unlocked;
    r = { x0: Math.max(r.x0, U.x0), y0: Math.max(r.y0, U.y0), x1: Math.min(r.x1, U.x1), y1: Math.min(r.y1, U.y1) };
    if (r.x1 - r.x0 + 1 > max) r.x1 = r.x0 + max - 1;
    if (r.y1 - r.y0 + 1 > max) r.y1 = r.y0 + max - 1;
    // the node must sit inside its own area
    if (!inRect({ x0: r.x0 - 2, y0: r.y0 - 2, x1: r.x1 + 2, y1: r.y1 + 2 }, n.x, n.y)) return no('The serving area has to include the site itself');
    if (dry) return ok(0, `${r.x1 - r.x0 + 1}×${r.y1 - r.y0 + 1} tiles, ${unitsInRect(S, r)} units`, { rect: r });
    n.rect = r;
    assignServing(S); G._rev.network++; G._rev.layer++;
    return ok(0, 'Serving area updated');
  },

  buildLink(S, { a, b, path, tier }, dry) {
    const G = S.state;
    const A = S.nodeById.get(a), B = S.nodeById.get(b);
    if (!A || !B || A === B) return no('Pick two different sites');
    if (B.type === 'tower' || (B.type === 'cab' && B.kind !== 'dlc' && A.type !== 'tower')) return no('Cable has to run toward a Central Office or the hub');
    const towerMode = A.type === 'tower';
    if (towerMode && A.backhaul) return no('That cell site already has backhaul');
    if (!towerMode && A.type === 'hub') return no('Start from the site that needs the uplink');
    // detect loops in the tree
    if (!towerMode) { let p = B, g = 0; while (p && g++ < 20) { if (p.id === A.id) return no('That would create a loop'); p = S.nodeById.get(p.parent); } }
    const [ax, ay] = nodeCenter(A), [bx, by] = nodeCenter(B);
    let pts;
    if (path && path.length >= 2) pts = snapPath([[Math.round(ax), Math.round(ay)], ...path.slice(1, -1), [Math.round(bx), Math.round(by)]]);
    else pts = routeFor(S, [Math.round(ax), Math.round(ay)], [Math.round(bx), Math.round(by)]);
    const yr = G.time.year;
    let t = tier;
    if (!t) {
      // carriers bought bundles of T1s until the 4G era (TOWER_FIBER_YEAR); only then fiber Ethernet
      if (towerMode) t = yr >= TOWER_FIBER_YEAR ? (yr >= 2003 ? 'ge10' : bestTrunk(yr)) : A.needMbps > 40 ? 't3' : 't1';
      else if (A.type === 'co') t = bestTrunk(yr);
      else t = A.kind === 'sai' ? 'pairs' : A.kind === 'dlc' ? (yr >= 1994 ? 'oc3' : 't1') : (yr >= 2003 ? 'ge10' : 'oc12');
    }
    if (LINK_TIERS[t].year > yr) return no(`${LINK_TIERS[t].label} isn't available yet`);
    let units = t === 't1' ? (towerMode ? clamp(Math.ceil(A.needMbps * 1.15 / 1.5), 1, LINK_TIERS.t1.maxUnits) : 4) : t === 'pairs' ? 6 : 1;
    const len = linkLenKft(pts);
    const ug = G.rules.buildStyle === 'underground';
    const cost = cableCost(S, len, LINK_TIERS[t].medium, ug) + LINK_TIERS[t].unitCost * units;
    const e = charge(S, cost, dry); if (e) return e;
    if (dry) return ok(cost, `${len.toFixed(1)} kft of ${LINK_TIERS[t].label} (${ug ? 'underground' : 'aerial'})`, { path: pts });
    const l = newLinkRecord(S, A, B, pts, t, units, ug);
    if (towerMode) { A.backhaul = l.id; A.declined = false; }
    else {
      if (A.link) removeLink(S, A.link);
      A.link = l.id; A.parent = B.id;
    }
    G.links.push(l);
    spend(S, cost);
    addProject(S, { label: `Cable ${A.name} → ${B.name}`, dur: linkDur(len, ug), apply: { t: 'link', id: l.id }, x: A.x, y: A.y });
    S.reindex(); G._rev.network++;
    return ok(cost, 'Cable crew dispatched', { id: l.id });
  },

  upgradeLink(S, { id, tier, units }, dry) {
    const G = S.state, l = S.linkById.get(id);
    if (!l) return no('No such cable');
    const T = LINK_TIERS[tier];
    if (!T) return no('Unknown tier');
    if (T.year > G.time.year) return no(`${T.label} arrives in ${Math.floor(T.year)}`);
    units = clamp(Math.round(units || 1), 1, T.maxUnits);
    if (tier === l.tier && units <= l.units) return no('Already at that capacity');
    let cost = tier === l.tier ? T.unitCost * (units - l.units) : T.unitCost * units;
    let msg = `${T.label} × ${units}`;
    if (T.medium !== l.medium) { cost += cableCost(S, l.lenKft, T.medium, l.ug); msg += ` (new ${T.medium} cable, ${l.lenKft.toFixed(1)} kft)`; }
    const e = charge(S, cost, dry); if (e) return e;
    if (dry) return ok(cost, msg);
    spend(S, cost);
    addProject(S, { label: `Upgrade cable to ${T.label}`, dur: T.medium !== l.medium ? linkDur(l.lenKft, l.ug) : 0.03, apply: { t: 'upLink', id, tier, units }, x: l.path[0][0], y: l.path[0][1] });
    return ok(cost, 'Upgrade scheduled');
  },

  undergroundLink(S, { id }, dry) {
    const l = S.linkById.get(id);
    if (!l) return no('No such cable');
    if (l.ug) return no('Already underground');
    const cost = l.lenKft * CABLE_COST.trenchRetrofitPerKft;
    const e = charge(S, cost, dry); if (e) return e;
    if (dry) return ok(cost, `Trench ${l.lenKft.toFixed(1)} kft`);
    spend(S, cost);
    addProject(S, { label: 'Underground cable', dur: linkDur(l.lenKft, true), apply: { t: 'ug', id }, x: l.path[0][0], y: l.path[0][1] });
    return ok(cost, 'Trenching crew scheduled');
  },

  upgradeNode(S, { id, what, arg }, dry) {
    const G = S.state, n = S.nodeById.get(id), yr = G.time.year;
    if (!n) return no('Nothing selected');
    const r = nodeUpgradeCost(S, n, what, arg);
    if (!r.ok) return r;
    const e = charge(S, r.cost, dry); if (e) return e;
    if (dry) return r;
    spend(S, r.cost, null, !(what === 'coils' && r.arg === false)); // pulling coils is maintenance, not plant
    if (r.instant) { applyNodeUpgrade(S, n, what, r.arg ?? arg); G._rev.network++; assignServing(S); refreshOutages(S); }
    else addProject(S, { label: r.label || `${n.name}: ${what}`, dur: r.dur || 0.03, apply: { t: 'upNode', id, what, arg: r.arg ?? arg }, x: n.x, y: n.y });
    return ok(r.cost, r.instant ? 'Done' : 'Scheduled');
  },

  brush(S, { rect, order }, dry) {
    const G = S.state, yr = G.time.year;
    const r = clampRect(rect, S.map.W, S.map.H);
    const bs = G.buildings.filter(b => inRect(r, b.x, b.y) && !b.constructing);
    if (order === 'underground') {
      const target = bs.filter(b => !b.ug);
      const links = G.links.filter(l => !l.ug && l.path.some(p => inRect(r, p[0], p[1])));
      const nodes = G.nodes.filter(n => (n.type === 'co' || n.type === 'cab') && rectIntersects(n.rect || { x0: n.x, y0: n.y, x1: n.x, y1: n.y }, r));
      const M = S.map, street = [];
      for (const k in G.dist) { const c = G.dist[k]; if (c !== 1 && c !== 2) continue; const i = +k, x = i % M.W, y = (i / M.W) | 0; if (inRect(r, x, y)) street.push(i); }
      const cost = target.reduce((a, b) => a + 1400 * Math.sqrt(b.units), 0) + links.reduce((a, l) => a + l.lenKft * CABLE_COST.trenchRetrofitPerKft, 0) + street.length * TILE_KFT * CABLE_COST.trenchRetrofitPerKft;
      if (!target.length && !links.length && !street.length) return no('Nothing aerial here');
      const e = charge(S, cost, dry); if (e) return e;
      if (dry) return ok(cost, `Underground ${target.length} drops, ${(street.length * TILE_KFT).toFixed(1)} kft of street cable and ${links.length} cable runs`);
      spend(S, cost);
      for (const l of links) addProject(S, { label: 'Underground cable', dur: linkDur(l.lenKft, true), apply: { t: 'ug', id: l.id }, x: l.path[0][0], y: l.path[0][1] });
      addProject(S, { label: `Underground ${target.length} drops`, dur: 0.02 + target.length * 0.0015 + street.length * 0.004, apply: { t: 'brushUg', ids: target.map(b => b.id), nodes: nodes.map(n => n.id), tiles: street }, x: r.x0, y: r.y0 });
      return ok(cost, 'Undergrounding scheduled');
    }
    if (order === 'ontBattery') {
      const target = bs.filter(b => b.fiber && !b.ontBatt);
      if (!target.length) return no('No fiber homes without battery backup here');
      const cost = target.reduce((a, b) => a + b.units * COSTS.ontBatteryPerUnit, 0);
      const e = charge(S, cost, dry); if (e) return e;
      if (dry) return ok(cost, `Battery backup for ${target.length} fiber premises`);
      spend(S, cost);
      addProject(S, { label: 'ONT batteries', dur: 0.02 + target.length * 0.0004, apply: { t: 'ontBatt', ids: target.map(b => b.id) }, x: r.x0, y: r.y0 });
      return ok(cost, 'Scheduled');
    }
    if (order === 'batteries') {
      const target = G.nodes.filter(n => n.type === 'cab' && CABINETS[n.kind].powered && inRect(r, n.x, n.y) && (n.batteryHrs || 0) < 8 && !G.projects.some(p => p.apply.t === 'batt' && p.apply.ids.includes(n.id)));
      if (!target.length) return no('No powered cabinets under 8 hours here');
      const cost = target.reduce((a, n) => a + (8 - (n.batteryHrs || 0)) * COSTS.batteryPerHourCab, 0);
      const e = charge(S, cost, dry); if (e) return e;
      if (dry) return ok(cost, `Top up ${target.length} cabinets to 8 h`);
      spend(S, cost);
      addProject(S, { label: `Batteries for ${target.length} cabinets`, dur: 0.005 + target.length * 0.003, apply: { t: 'batt', ids: target.map(n => n.id), hrs: 8 }, x: target[0].x, y: target[0].y });
      return ok(cost, 'Battery crew scheduled');
    }
    if (order === 'removeCoils') {
      const target = G.nodes.filter(n => n.coils && inRect(r, n.x, n.y));
      if (!target.length) return no('No load coils in this area');
      let cost = 0;
      for (const n of target) cost += nodeUpgradeCost(S, n, 'coils', false).cost;
      const e = charge(S, cost, dry); if (e) return e;
      if (dry) return ok(cost, `Pull load coils from ${target.length} areas`);
      spend(S, cost);
      for (const n of target) addProject(S, { label: `Remove coils: ${n.name}`, dur: 0.06, apply: { t: 'coils', id: n.id, arg: false }, x: n.x, y: n.y });
      return ok(cost, 'Coil removal crew scheduled');
    }
    if (order === 'fttp' || order === 'fttn' || order === 'dlc' || order === 'sai') {
      // tile the brushed area with cabinets of that kind, one per max-rect chunk
      const kind = order === 'fttp' ? 'fdh' : order;
      const def = CABINETS[kind];
      const avail = kind === 'fdh' ? 2001 : def.year;
      if (yr < avail) return no(`${def.label} isn't available until ${Math.floor(avail)}`);
      const size = def.maxRect;
      const plan = [];
      for (let y0 = r.y0; y0 <= r.y1; y0 += size) for (let x0 = r.x0; x0 <= r.x1; x0 += size) {
        const cr = { x0, y0, x1: Math.min(r.x1, x0 + size - 1), y1: Math.min(r.y1, y0 + size - 1) };
        if (!G.buildings.some(b => inRect(cr, b.x, b.y))) continue;
        if (G.nodes.some(n => n.type === 'cab' && n.kind === kind && inRect(cr, n.x, n.y))) continue;
        // a same-kind cabinet whose area already contains the whole chunk covers it (its site may sit outside a sliver)
        if (G.nodes.some(n => n.type === 'cab' && n.kind === kind && n.rect && n.rect.x0 <= cr.x0 && n.rect.y0 <= cr.y0 && n.rect.x1 >= cr.x1 && n.rect.y1 >= cr.y1)) continue;
        const site = findSite(S, cr);
        if (site) plan.push({ site, cr });
      }
      if (!plan.length) return no('Nothing to build here (already covered or no buildings)');
      let cost = 0;
      for (const p of plan) { const est = ACTIONS.buildCabinet(S, { kind, x: p.site[0], y: p.site[1], rect: p.cr }, true); if (!est.ok) return est; cost += est.cost; }
      const e = charge(S, cost, dry); if (e) return e;
      if (dry) return ok(cost, `${plan.length} × ${def.label}`);
      for (const p of plan) {
        ACTIONS.buildCabinet(S, { kind, x: p.site[0], y: p.site[1], rect: p.cr }, false);
      }
      assignServing(S); G._rev.network++;
      return ok(cost, `Crews are building ${plan.length} ${def.short} cabinets`);
    }
    return no('Unknown brush');
  },

  demolish(S, { id }, dry) {
    const G = S.state;
    const n = S.nodeById.get(id), l = S.linkById.get(id);
    if (l) {
      const a = S.nodeById.get(l.a);
      if (a && a.type === 'co' && a.link === l.id && G.nodes.some(x => x.parent === a.id)) { /* fine */ }
      if (dry) return ok(0, 'Remove this cable (customers beyond it lose service)');
      removeLink(S, id); assignServing(S); refreshOutages(S);
      return ok(0, 'Cable removed');
    }
    if (!n) return no('Nothing to remove');
    if (n.type === 'hub') return no('The hub is your link to the world');
    if (n.type === 'isp') return no('That ISP is a customer, not your plant');
    if (n.type === 'tower') { if (!n.backhaul) return no('Not yours to remove'); if (dry) return ok(0, 'Drop this backhaul contract'); removeLink(S, n.backhaul); return ok(0, 'Backhaul removed'); }
    if (n.type === 'co' && G.buildings.some(b => b.cnode === n.id && b.lines > 0)) return no('Move its customers to another serving area first');
    if (G.nodes.some(x => x.parent === n.id && x.type !== 'tower')) return no('Other sites hang off this one');
    if (dry) return ok(0, `Remove ${n.name}`);
    // every cable that ends here goes with the site: its own uplink, and cell-site / ISP backhaul that
    // terminated on it (removeLink cancels their jobs and clears the far end's backhaul)
    const lost = [];
    for (const k of G.links.slice()) {
      if (k.a !== id && k.b !== id) continue;
      const far = S.nodeById.get(k.a === id ? k.b : k.a);
      if (far && far.backhaul === k.id) lost.push(far);
      removeLink(S, k.id);
    }
    // wiring jobs that were waiting to start from this cabinet (plant.js networkTargets) are called off with
    // it, and so is anything queued behind them: their cable would hang off a site that no longer exists
    const gone = new Set(G.projects.filter(p => p.apply && p.apply.id === id).map(p => p.id));
    G.nodes = G.nodes.filter(x => x.id !== id);
    cancelProjectsFor(S, { nodeId: id });
    let called = 0;
    for (let g = 0; g < 50; g++) {
      const dep = G.projects.filter(p => p.kind === 'wire' && p.after && p.after.some(a => gone.has(a)));
      if (!dep.length) break;
      for (const p of dep) gone.add(p.id);
      G.projects = G.projects.filter(p => !dep.includes(p));
      called += dep.length;
    }
    if (called) { G._rev.work = (G._rev.work || 0) + 1; S.news(`${called} wiring job${called > 1 ? 's' : ''} waiting on ${n.name} ${called > 1 ? 'were' : 'was'} called off.`, 'warn', n.x, n.y); }
    // a fiber hub hands its OLT ports back to the CO
    if (n.type === 'cab' && n.kind === 'fdh') { const co = S.nodeById.get(n.parent); if (co && co.olt) co.olt.ports = Math.max(0, co.olt.ports - (n.oltPorts ?? Math.max(1, Math.ceil(unitsInRect(S, n.rect) * 0.6 / 32)))); }
    S.reindex(); assignServing(S);
    if (n.type === 'co') ispRehome(S); // local ISPs on its ports move to whichever office serves their building now
    // cell sites that lost their backhaul ask for it again
    const liveCO = G.nodes.some(x => x.type === 'co' && isLive(x));
    for (const t of lost) if (t.type === 'tower') {
      t.short = 0; t.declined = false;
      if (liveCO) S.alert({ kind: 'tower', title: `${t.name} Lost Its Backhaul`, text: `${n.name} is gone and so is the circuit that carried ${t.name}. The carrier still needs ${(t.needMbps || 0).toFixed(1)} Mbit/s of backhaul and will pay for it again.`,
        choices: [{ key: 'tower_build', label: 'Build backhaul from the nearest CO' }, { key: 'ok', label: 'Decline' }], terms: ['Backhaul', 'T1'], focus: { x: t.x, y: t.y }, nodeId: t.id });
    }
    refreshOutages(S); G._rev.network++; G._rev.layer++;
    return ok(0, `${n.name} removed`);
  },

  crews(S, { kind, delta }, dry) {
    const G = S.state;
    const k = kind === 'repair' ? 'repair' : 'line';
    const max = k === 'repair' ? CREWS.maxRepair : CREWS.maxLine;
    const v = clamp(G.crews[k] + delta, k === 'line' ? 1 : 0, max);
    if (v === G.crews[k]) return no('No change');
    if (delta > 0 && G.bond) return no('The bondholders won\'t approve new hires');
    const cost = delta > 0 ? CREWS.hireCost * delta : CREWS.severance * -delta; // hiring / severance
    if (delta > 0) { const e = charge(S, cost, dry); if (e) return e; }
    if (dry) return ok(cost, `${k} crews → ${v}`);
    spend(S, cost, null, false); G._monthOther = (G._monthOther || 0) + cost;
    G.crews[k] = v;
    return ok(cost, `${v} ${k} crews`);
  },

  rule(S, { key, value }, dry) {
    const def = RULE_DEFS.find(r => r.key === key);
    if (!def || !def.options.includes(value)) return no('Unknown rule');
    if (S.state.time.year < def.unlock) return no(`Unlocks in ${def.unlock}`);
    if (dry) return ok(0, '');
    S.state.rules[key] = value;
    return ok(0, `${def.label}: ${value}`);
  },

  borrow(S, { amount }, dry) {
    const G = S.state;
    if (G.bond) return no('The bondholders say no');
    const room = creditLimitOf(G) - G.fin.debt;
    amount = Math.min(amount, room);
    if (amount <= 0) return no('No credit left');
    if (dry) return ok(0, `Borrow ${fmtMoney(amount)}`);
    G.fin.debt += amount; G.fin.cash += amount;
    return ok(0, `Borrowed ${fmtMoney(amount)}`);
  },
  repay(S, { amount }, dry) {
    const G = S.state;
    amount = Math.min(amount, G.fin.debt, G.fin.cash);
    if (amount <= 0) return no('Nothing to repay');
    if (dry) return ok(0, `Repay ${fmtMoney(amount)}`);
    G.fin.debt -= amount; G.fin.cash -= amount;
    return ok(0, `Repaid ${fmtMoney(amount)}`);
  },
  isp(S, { enabled, priceMult }, dry) {
    const G = S.state;
    if (enabled && G.time.year < 1991) return no('The online boom hasn\'t started yet (1991)');
    if (dry) return ok(0, '');
    if (enabled !== undefined) G.isp.enabled = !!enabled;
    if (priceMult !== undefined) G.isp.priceMult = clamp(priceMult, 0.7, 1.4);
    return ok(0, 'ISP settings updated');
  },
  ads(S, { level }, dry) {
    if (dry) return ok(level * COSTS.advertisingUnit, '');
    S.state.ads = clamp(Math.round(level), 0, 5);
    return ok(0, 'Advertising budget set');
  },
  rd(S, { key }, dry) {
    const G = S.state, y = G.time.year;
    const defs = { dsl: { cost: 400000, from: 1993, to: 1998.4 }, fiber: { cost: 800000, from: 2000, to: 2015 }, vector: { cost: 500000, from: 2010, to: 2016 } };
    const d = defs[key];
    if (!d) return no('Unknown program');
    if (G.rd[key]) return no('Already funded');
    if (y < d.from || y > d.to) return no(`Available ${d.from}–${Math.floor(d.to)}`);
    const e = charge(S, d.cost, dry); if (e) return e;
    if (dry) return ok(d.cost, '');
    spend(S, d.cost, null, false); G._monthOther = (G._monthOther || 0) + d.cost;
    G.rd[key] = 1;
    S.news(key === 'dsl' ? 'Your engineers have DSL modems singing over twisted pair in the lab.' : key === 'fiber' ? 'Fiber R&D: cheaper splicing, cheaper drops.' : 'Vectoring R&D: crosstalk cancelled.', 'rd');
    return ok(d.cost, 'Research funded');
  },
  usfBid(S, { rect }, dry) {
    const G = S.state;
    if (G.time.year < 1998) return no('USF support bidding opens in 1998');
    const r = clampRect(rect, S.map.W, S.map.H);
    const bs = G.buildings.filter(b => inRect(r, b.x, b.y) && b.kind === 'rural' && !b.usf);
    if (!bs.length) return no('No unsubsidized rural homes here');
    if (dry) return ok(0, `${bs.length} rural homes: subsidy if you deliver broadband within 3 years`);
    for (const b of bs) b.usf = true;
    (G.usfBids = G.usfBids || []).push({ rect: r, at: G.time.year, deadline: G.time.year + 3 });
    S.news(`Won USF support for ${bs.length} rural homes. Better upgrade them…`, 'reg');
    return ok(0, 'Bid won');
  },
  // Wire homes: street cable from our network along the streets, then a drop to each home.
  // args: ids (building ids) or path (tiles the player dragged over); auto (ordered by the rule: +30%).
  wire(S, { ids, path, auto, quiet, after, route }, dry) {
    if (route) return ACTIONS.wireRoute(S, arguments[1], dry); // hand-drawn route (routing.js)
    const G = S.state, M = S.map;
    let cands = [];
    if (ids && ids.length) cands = ids.map(id => S.bById.get(id)).filter(Boolean);
    else if (path && path.length) {
      const seen = new Set();
      const tiles = [];
      for (let k = 0; k < path.length; k++) { if (k === 0) tiles.push(path[0]); else tiles.push(...straightTiles(path[k - 1], path[k]).slice(1)); }
      for (const [tx, ty] of tiles) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (Math.abs(dx) + Math.abs(dy) > 1 || !M.inb(tx + dx, ty + dy)) continue;
        const bi = S.bAt[M.idx(tx + dx, ty + dy)];
        if (bi >= 0 && !seen.has(bi)) { seen.add(bi); cands.push(G.buildings[bi]); }
      }
    }
    if (!cands.length) return no('Pick a building (or drag along a street)');
    const pending = new Set();
    for (const p of G.projects) if (p.kind === 'wire') for (const st of p.steps) if (st[0] === 1) pending.add(st[1]);
    const why = {};
    const bs = cands.filter(b => {
      const r = b.wired || b.fiber ? 'Already wired' : b.constructing ? 'Still under construction' : pending.has(b.id) ? 'A crew is already scheduled' : !b.cnode ? 'Outside every serving area (stretch a serving area or add a cabinet)' : b.voiceQ <= 0 ? 'Too far from the switch for a dial tone' : '';
      if (r) why[r] = (why[r] || 0) + 1;
      return !r;
    });
    if (!bs.length) return no(Object.keys(why).sort((a, b) => why[b] - why[a])[0] || 'Nothing to wire here');
    // big orders become several jobs of at most DIST.maxHomesPerJob homes (block by block); each job plans its
    // cable from the network plus the jobs before it and waits for the ones it hangs off
    const per = Math.max(1, DIST.maxHomesPerJob), maxHomes = per * DIST.maxJobsPerOrder;
    let list = bs;
    if (ids && ids.length && bs.length > per) list = bs.slice().sort((a, b) => (a.cnode - b.cnode) || (Math.floor(a.y / 8) - Math.floor(b.y / 8)) || (Math.floor(a.x / 8) - Math.floor(b.x / 8)) || (a.y - b.y) || (a.x - b.x));
    const capped = list.length > maxHomes;
    if (capped) list = list.slice(0, maxHomes);
    const chunks = [];
    for (let k = 0; k < list.length; k += per) chunks.push(list.slice(k, k + per));
    // plan chunk by chunk; later chunks see earlier ones as pending network (dry runs use stand-ins, removed after)
    const plans = [], temp = [];
    let tmpId = -1;
    try {
      for (const c of chunks) {
        const plan = planWire(S, c, { auto });
        if (plan.error) { if (!plans.length) return no(plan.error); continue; }
        plans.push(plan);
        if (chunks.length > 1) { const t = { id: tmpId--, kind: 'wire', steps: plan.steps, apply: { t: 'none' }, _tmp: true }; temp.push(t); G.projects.push(t); }
      }
    } finally { if (temp.length) G.projects = G.projects.filter(p => !p._tmp); }
    let cost = 0, dropCost = 0, dur = 0, tilesNew = 0;
    const tiles = [], homes = [];
    for (const pl of plans) { cost += pl.cost; dropCost += pl.dropCost; dur += pl.dur; tilesNew += pl.tilesNew; tiles.push(...pl.tiles); homes.push(...pl.homes); }
    const e = charge(S, cost, dry); if (e) return e;
    const n = homes.length;
    const msg = `${n} home${n > 1 ? 's' : ''}: ${tilesNew ? `${(tilesNew * TILE_KFT).toFixed(2)} kft of street cable + ` : ''}${n} drop${n > 1 ? 's' : ''}${plans.length > 1 ? ` in ${plans.length} jobs` : ''}${auto ? ' (incl. 30% engineering overhead)' : ''}${capped ? ` (the first ${n} homes; order the rest after)` : ''}`;
    if (dry) return ok(cost, msg, { tiles, homes, dur: dur * BUILD_TIME_SCALE, jobs: plans.length });
    // street cable is plant (capital); drops are expensed as connection work, like the old service orders
    spend(S, cost - dropCost);
    spend(S, dropCost, null, false); G._monthConn = (G._monthConn || 0) + dropCost;
    // while the tutorial runs, crews work slowly enough to watch every stage
    const tut = G.flags.tutorial && typeof G.flags.tutorial === 'object' ? 2.5 : 1;
    const made = [];
    for (let k = 0; k < plans.length; k++) {
      const plan = plans[k], m = plan.homes.length;
      const first = S.bById.get(plan.homes[0]);
      const st = serviceTile(S, first) || [first.x, first.y];
      // a later job that strings cable off an earlier one's tiles waits for it
      const dep = k ? jobDeps(plan, plans.slice(0, k), made) : [];
      const p = addProject(S, { kind: 'wire', label: `Wire ${m} home${m > 1 ? 's' : ''}`, dur: plan.dur * tut, steps: plan.steps, homes: plan.homes, auto: !!auto, x: st[0], y: st[1], after: [...(after || []), ...plan.after.filter(id => id > 0), ...dep], apply: { t: 'none' } });
      p.w = stepWeights(p);
      made.push(p.id);
    }
    G._rev.work = (G._rev.work || 0) + 1;
    return ok(cost, quiet ? '' : `Line crew${plans.length > 1 ? 's' : ''} scheduled: ${msg}`, { id: made[0], ids: made, homes: n });
  },

  // God mode (testing): op = cash | crews | finish | repair | disaster | tower | opt | wireAll
  god(S, args, dry) {
    const G = S.state;
    if (args.op === 'enable') { if (dry) return ok(0, ''); G.god = args.value !== false; G.godOpts = G.godOpts || { instant: false, noDisasters: false }; return ok(0, G.god ? 'God mode on' : 'God mode off'); }
    if (!G.god) return no('God mode is off');
    if (dry) return ok(0, '');
    switch (args.op) {
      case 'cash': G.fin.cash += args.amount || 10e6; return ok(0, `+${fmtMoney(args.amount || 10e6)}`);
      case 'crews': if (args.line != null) G.crews.line = clamp(args.line, 1, 99); if (args.repair != null) G.crews.repair = clamp(args.repair, 0, 99); return ok(0, `${G.crews.line} line / ${G.crews.repair} repair crews`);
      case 'finish': {
        let k = 0;
        while (G.projects.length && k++ < 5000) { const p = G.projects[0]; p.progress = 1; if (p.kind === 'wire') wireSteps(S, p); G.projects.shift(); applyProject(S, p); S.emit('projectDone', p); }
        G._rev.work = (G._rev.work || 0) + 1;
        return ok(0, `Finished ${k} projects`);
      }
      case 'repair': for (const o of [...G.nodes, ...G.links]) { o.dmg = 0; o.dmgCause = ''; o.powerFailUntil = 0; } for (const b of G.buildings) { b.outUntil = 0; b.dropDmgUntil = 0; } G.powerOut = []; refreshOutages(S); G._rev.network++; G._rev.layer++; return ok(0, 'Everything repaired');
      case 'disaster': return godDisaster(S, args.kind) ? ok(0, `Triggered: ${args.kind}`) : no('Unknown disaster');
      case 'opt': G.godOpts[args.key] = !!args.value; return ok(0, `${args.key}: ${args.value ? 'on' : 'off'}`);
      case 'wireAll': {
        const bs = G.buildings.filter(b => !b.wired && !b.fiber && !b.constructing && b.cnode && b.voiceQ > 0);
        for (const b of bs) { b.wired = true; connectNow(S, b); }
        G._rev.buildings++; G._rev.plant = (G._rev.plant || 0) + 1;
        return ok(0, `Wired ${bs.length} buildings (no street cable drawn)`);
      }
    }
    return no('Unknown god op');
  },

  setting(S, { key, value }, dry) {
    if (dry) return ok(0, '');
    const G = S.state;
    if (key.startsWith('autopause.')) G.settings.autopause[key.split('.')[1]] = !!value;
    else G.settings[key] = value;
    G._rev.layer++;
    return ok(0, '');
  },
  alert(S, { id, choice }, dry) {
    if (dry) return ok(0, '');
    return S.resolveAlert(id, choice);
  },
};

// which earlier jobs of the same order a job's plan hangs off (planned against stand-ins with ids -1, -2, ...)
function jobDeps(plan, earlier, ids) {
  const out = [];
  for (let j = 0; j < earlier.length; j++) if (plan.after.includes(-(j + 1))) out.push(ids[j]);
  return out;
}
registerSimRouting(ACTIONS); // wireRoute, addTract, removeTract, ispBackhaul (routing.js / isps.js)

function findSite(S, r) {
  const cx = Math.floor((r.x0 + r.x1) / 2), cy = Math.floor((r.y0 + r.y1) / 2);
  for (let rad = 0; rad < 10; rad++) for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) !== rad) continue;
    const x = cx + dx, y = cy + dy;
    if (!tileFree(S, x, y, true)) return [x, y];
  }
  return null;
}

// ---------- node upgrades ----------
// units of an upgrade already ordered for this node (shelves of ports, 4-hour battery strings)
function pendingNodeOrders(S, n, what) {
  let k = 0;
  for (const p of S.state.projects) if (p.apply && p.apply.t === 'upNode' && p.apply.id === n.id && p.apply.what === what) k += what === 'ports' ? (p.apply.arg || 1) : 1;
  return k;
}
const ONE_TIME = new Set(['switch', 'power', 'generator', 'seismic', 'shake', 'meetMe', 'convert', 'vectoring', 'dsl2', 'coils']);
export function nodeUpgradeCost(S, n, what, arg) {
  const G = S.state, yr = G.time.year;
  if (ONE_TIME.has(what) && G.projects.some(p => p.apply && p.apply.id === n.id && (p.apply.what === what || (what === 'coils' && p.apply.t === 'coils')))) return no('Already in progress');
  if (what === 'olt' && G.projects.some(p => p.apply && p.apply.id === n.id && p.apply.what === 'olt' && p.apply.arg !== (n.olt && n.olt.tech))) return no('PON upgrade already in progress');
  const isCO = n.type === 'co', isCab = n.type === 'cab', isHub = n.type === 'hub';
  switch (what) {
    case 'ports': {
      if (!isCO) return no('Ports live in Central Offices');
      const sw = SWITCHES[n.sw];
      const shelves = arg || 1;
      if (n.ports + (pendingNodeOrders(S, n, 'ports') + shelves) * PORT_SHELF > sw.maxPorts) return no(`A ${sw.label} tops out at ${sw.maxPorts} ports (counting shelves on order)`);
      return ok(sw.portCost * PORT_SHELF * shelves, `+${shelves * PORT_SHELF} line ports`, { dur: 0.02, label: `${n.name}: +${shelves * PORT_SHELF} ports` });
    }
    case 'switch': {
      if (!isCO) return no('Switches live in Central Offices');
      const i = SWITCH_ORDER.indexOf(n.sw), next = SWITCH_ORDER[i + 1];
      if (!next) return no('Already the newest switch');
      const s = SWITCHES[next];
      if (yr < s.year) return no(`${s.label} arrives in ${s.year}`);
      return ok(s.upgradeCost + n.ports * s.portCost * 0.5, `Replace with ${s.label}`, { dur: 0.25, label: `${n.name}: cut over to ${s.label}`, arg: next });
    }
    case 'power': {
      if (!isCO) return no('CO only');
      const t = (n.powerTier || 0) + 1;
      if (t >= POWER_TIERS.length) return no('Already at max loop power');
      if (yr < (POWER_TIERS[t].year || 0)) return no(`Available ${POWER_TIERS[t].year}`);
      return ok(POWER_TIERS[t].cost, `${POWER_TIERS[t].label}: voice reach ${POWER_TIERS[t].reachKft} kft`, { dur: 0.06, arg: t });
    }
    case 'battery': {
      if (!(isCO || (isCab && CABINETS[n.kind].powered) || n.type === 'tower')) return no('Passive cabinets don\'t need power');
      const per = isCO ? COSTS.batteryPerHourCO : COSTS.batteryPerHourCab;
      if ((n.batteryHrs || 0) + 4 * pendingNodeOrders(S, n, 'battery') >= 24) return no('24 hours is plenty (counting batteries on order)');
      return ok(per * 4, '+4 hours of battery backup', { dur: 0.008, label: `${n.name}: +4 h batteries` });
    }
    case 'generator':
      if (!isCO) return no('Generators go at COs');
      if (n.generator) return no('Already has a generator');
      return ok(COSTS.generator, 'Diesel generator: rides out long power outages', { dur: 0.04 });
    case 'seismic':
      if (!isCO) return no('CO only');
      if (n.seismic) return no('Already braced');
      return ok(COSTS.seismicRetrofit, 'Seismic bracing for switch frames and battery racks', { dur: 0.1 });
    case 'modems': {
      if (!isCO) return no('Modem banks go in COs');
      if (yr < 1988) return no('Not yet');
      const k = arg || 48;
      return ok(curveAt(COSTS.modemPort, yr) * k, `+${k} modems for our dial-up ISP`, { dur: 0.02 });
    }
    case 'dsl': {
      const host = isCO || (isCab && (n.kind === 'dlc' || n.kind === 'fttn'));
      if (!host) return no('DSLAMs go in COs, DLC or FTTN cabinets');
      if (yr < adslYear(G)) return no(`DSL arrives in ${Math.floor(adslYear(G))}`);
      const k = arg || 48;
      const per = n.kind === 'fttn' ? curveAt(CONNECT_COST.vdslPort, yr) : curveAt(CONNECT_COST.dslPort, yr) * (G.rd.dsl ? 0.7 : 1);
      return ok(per * k, `+${k} ${n.kind === 'fttn' ? 'VDSL2' : 'DSL'} ports`, { dur: 0.02 });
    }
    case 'dsl2': {
      if (!(isCO || (isCab && n.kind === 'dlc'))) return no('No DSLAM here');
      if (yr < ACCESS.adsl2.year) return no('ADSL2+ arrives in 2004');
      if (n.dslTech === 'adsl2') return no('Already ADSL2+');
      if (!n.dslPorts) return no('Install DSL ports first');
      return ok(n.dslPorts * 45, 'Upgrade line cards to ADSL2+ (up to 24 Mbit/s on short loops)', { dur: 0.03 });
    }
    case 'vectoring':
      if (!(isCab && n.kind === 'fttn')) return no('FTTN only');
      if (yr < vectoringYear(G)) return no(`Vectoring arrives in ${ACCESS.vdslv.year}`);
      if (n.vectoring) return no('Already vectored');
      return ok(28000, 'VDSL2 vectoring: cancel crosstalk for up to 150 Mbit/s', { dur: 0.03 });
    case 'olt': {
      if (!isCO) return no('OLTs live in COs');
      const tech = arg || (n.olt ? n.olt.tech : 'bpon');
      if (!PON[tech]) return no('Unknown PON');
      if (yr < PON[tech].year) return no(`${PON[tech].label} arrives in ${PON[tech].year}`);
      if (n.olt && PON_ORDER.indexOf(tech) < PON_ORDER.indexOf(n.olt.tech)) return no(`Already on ${PON[n.olt.tech].label}`);
      if (n.olt && n.olt.tech === tech) return ok(PON[tech].oltPortCost * 4, `+4 ${PON[tech].label} ports (each feeds 32 homes)`, { dur: 0.02, arg: tech });
      const fdhs = S.state.nodes.filter(c => c.type === 'cab' && c.kind === 'fdh' && c.parent === n.id).length;
      const ports = n.olt ? n.olt.ports : 4;
      return ok(PON[tech].oltPortCost * ports + fdhs * 15000, `Upgrade PON to ${PON[tech].label} (${ports} ports, ${fdhs} fiber hubs re-splitted)`, { dur: 0.06, arg: tech });
    }
    case 'colo':
      if (!isCO) return no('CO only');
      if (yr < 1996) return no('Nobody\'s asking yet');
      return ok(COSTS.coloCage, 'Colocation cage for a competitor (rent income)', { dur: 0.04 });
    case 'shake':
      if (!isCO) return no('CO only');
      if (yr < 2016) return no('ShakeAlert hosting starts 2016');
      if (n.shake) return no('Already hosting');
      return ok(40000, 'Host earthquake early-warning sensors', { dur: 0.02 });
    case 'coils': {
      if (!(isCO || (isCab && n.kind === 'sai'))) return no('Load coils go on long copper loops (CO or cross-connect areas)');
      const want = arg !== undefined ? !!arg : !n.coils;
      const loops = S.state.buildings.filter(b => b.cnode === n.id && b.loopKft > (b.reach - (b.coiled ? 12 : 0)) && !b.fiber).reduce((a, b) => a + Math.max(1, b.lines), 0);
      if (want) {
        if (S.state.rules.allowCoils !== 'yes') return no('Network rules forbid load coils (Rules panel)');
        if (n.coils) return no('Already coiled');
        return ok(Math.max(5000, loops * COSTS.coilsPerLoop), `Load coils on ${loops} long loops: +${12} kft voice reach. Permanent unless you pay to pull them.`, { instant: true, arg: true });
      }
      if (!n.coils) return no('No coils here');
      return ok(Math.max(15000, loops * COSTS.coilRemovalPerLoop), `Hire a crew to pull coils from ${loops} loops`, { dur: 0.06, arg: false, label: `Remove coils: ${n.name}` });
    }
    case 'convert': {
      if (!isCab) return no('Cabinets only');
      const to = arg;
      const order = { sai: ['dlc'], dlc: ['fttn'], fttn: [], fdh: [] };
      if (!order[n.kind].includes(to)) return no('Can\'t convert that way');
      const def = CABINETS[to];
      if (yr < def.year) return no(`${def.label} arrives in ${def.year}`);
      const l = S.linkById.get(n.link);
      let cost = def.cost * 0.8;
      let msg = `Convert to ${def.label}`;
      if (to === 'fttn' && l && l.medium !== 'fiber') { cost += l.lenKft * CABLE_COST.fiber.aerialPerKft + LINK_TIERS.ge10.unitCost; msg += ' (pull fiber to the cabinet)'; }
      if (to === 'dlc' && l && l.tier === 'pairs') { cost += LINK_TIERS.t1.unitCost * 4; msg += ' (T1 carrier on the feeder)'; }
      return ok(cost, msg, { dur: 0.08, arg: to, label: `${n.name} → ${def.short}` });
    }
    case 'meetMe':
      if (!isHub) return no('Hub only');
      if (yr < 1991) return no('Opens in 1991');
      if (n.meetMe) return no('Already open');
      return ok(250000, 'Meet-Me Room: rival ISPs colocate here (no more long-distance dial-up) and buy transit from you', { dur: 0.1 });
    case 'ld': {
      if (!isHub) return no('Hub only');
      const tier = arg && arg.tier || n.ldTier, units = arg && arg.units || n.ldUnits + 1;
      const T = LINK_TIERS[tier];
      if (T.year > yr) return no(`${T.label} arrives in ${Math.floor(T.year)}`);
      if (units > T.maxUnits) return no('Max units for this tier');
      if (T.ch * units <= LINK_TIERS[n.ldTier].ch * n.ldUnits) return no('That would not add circuits');
      const cost = tier === n.ldTier ? T.unitCost * (units - n.ldUnits) : T.unitCost * units;
      if (cost <= 0) return no('No change');
      return ok(cost, `Long-distance trunks: ${T.label} × ${units} (${T.ch * units} circuits)`, { dur: 0.03, arg: { tier, units } });
    }
    case 'transit': {
      if (!isHub) return no('Hub only');
      if (yr < 1991) return no('Internet transit starts in 1991');
      const tier = arg && arg.tier || n.transitTier || 't1', units = arg && arg.units || (n.transitTier === tier ? n.transitUnits + 1 : 1);
      const T = LINK_TIERS[tier];
      if (T.year > yr) return no(`${T.label} arrives in ${Math.floor(T.year)}`);
      if (units > T.maxUnits) return no('Max units for this tier');
      if (n.transitTier && T.mbps * units <= LINK_TIERS[n.transitTier].mbps * n.transitUnits) return no('That would not add capacity');
      const cost = tier === n.transitTier ? T.unitCost * (units - n.transitUnits) : T.unitCost * units;
      if (cost <= 0) return no('No change');
      return ok(cost * 1.5, `Internet transit: ${T.label} × ${units} (${T.mbps * units} Mbit/s)`, { dur: 0.03, arg: { tier, units } });
    }
    case 'tempGen':
      if (!isPowered(n)) return no('Not powered');
      return ok(9000, 'Rent a portable generator for a month', { instant: true });
  }
  return no('Unknown upgrade');
}

export function applyNodeUpgrade(S, n, what, arg) {
  const G = S.state;
  switch (what) {
    case 'ports': n.ports += (arg || 1) * PORT_SHELF; n._portsFull = false; break;
    case 'switch': n.sw = arg; S.news(`${n.name} cut over to a ${SWITCHES[arg].label}. ${arg === 'digital' ? 'The clatter of relays goes quiet.' : ''}`, 'build', n.x, n.y); break;
    case 'power': n.powerTier = arg; break;
    case 'battery': n.batteryHrs = (n.batteryHrs || 0) + 4; break;
    case 'generator': n.generator = true; break;
    case 'seismic': n.seismic = true; break;
    case 'modems': n.modems = (n.modems || 0) + (arg || 48); if (!G.isp.enabled && G.time.year >= 1991) { G.isp.enabled = true; S.news('Our dial-up ISP is open for business.', 'isp'); } break;
    case 'dsl': n.dslPorts = (n.dslPorts || 0) + (arg || 48); n._dslFull = false; break;
    case 'dsl2': n.dslTech = 'adsl2'; break;
    case 'vectoring': n.vectoring = true; break;
    case 'olt': {
      if (!n.olt) n.olt = { tech: arg, ports: 0 };
      if (n.olt.tech === arg) n.olt.ports += 4;
      else { n.olt.tech = arg; for (const c of G.nodes) if (c.type === 'cab' && c.kind === 'fdh' && c.parent === n.id) c.ponTech = arg; }
      break;
    }
    case 'colo': n.colo = (n.colo || 0) + 1; break;
    case 'shake': n.shake = true; break;
    case 'coils': n.coils = !!arg; break;
    case 'convert': {
      const l = S.linkById.get(n.link);
      n.kind = arg; n.name = n.name.replace(/^[A-Z]+/, CABINETS[arg].short);
      if (arg === 'dlc') { n.batteryHrs = Math.max(n.batteryHrs || 0, 4); if (l && l.tier === 'pairs') { l.tier = 't1'; l.units = 4; } }
      if (arg === 'fttn') { n.batteryHrs = Math.max(n.batteryHrs || 0, 4); n.dslPorts = Math.max(96, n.dslPorts || 0); n.dslTech = 'vdsl'; if (l) { l.tier = 'ge10'; l.units = 1; l.medium = 'fiber'; l.cond = 1; } n.coils = false; }
      const max = CABINETS[arg].maxRect;
      n.rect = { x0: n.rect.x0, y0: n.rect.y0, x1: Math.min(n.rect.x1, n.rect.x0 + max - 1), y1: Math.min(n.rect.y1, n.rect.y0 + max - 1) };
      break;
    }
    case 'meetMe': n.meetMe = true; S.news('The Meet-Me Room is open. Local ISPs are moving their racks in.', 'build', n.x, n.y); break;
    case 'ld': n.ldTier = arg.tier; n.ldUnits = arg.units; break;
    case 'transit': n.transitTier = arg.tier; n.transitUnits = arg.units; break;
    case 'tempGen': n.tempGen = G.time.year + 1 / 12; break;
  }
  G._rev.network++; G._rev.layer++;
}
