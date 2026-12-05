// Timeline, disasters (quake, fire, flood, heat/blackouts, wind), warnings, power outages,
// damage & repairs, cell towers, competitor milestones.
import { TIMELINE, HAZARD, CREWS, WIRELESS, LINK_TIERS, REGULATION, PRICES, curveAt, CABINETS, TERRAIN, TOWER_FIBER_YEAR, usfSpeedAt } from '../config.js';
import { inRect, clamp, fmtMoney, rectIntersects } from './util.js';
import { coOf, coToHub, isLive, nodeCenter } from './network.js';
import { distToPolyline } from './mapgen.js';

const H_PER_YEAR = 8760;

// ---------- outages: recompute which buildings are out and why ----------
export function refreshOutages(S) {
  const G = S.state, y = G.time.year;
  // node-level status
  const pOut = (n) => G.powerOut.some(p => inRect(p, n.x, n.y) && y < p.until);
  for (const n of G.nodes) {
    let out = '';
    if (n.dmg > 0) out = n.dmgCause || 'Damaged';
    if (!out && n.powerFailUntil && y < n.powerFailUntil) out = 'Power outage (batteries drained)';
    n.onBattery = isPowered(n) && pOut(n) && !(n.generator);
    n.out = out;
  }
  const chainOut = new Map();
  const statusOf = (n, depth = 0) => {
    if (!n || depth > 12) return 'Disconnected';
    if (chainOut.has(n.id)) return chainOut.get(n.id);
    let s = n.out;
    if (!s && n.type === 'cab') {
      const l = S.linkById.get(n.link);
      if (!l) s = 'Disconnected';
      else if (l.dmg > 0) s = l.dmgCause || 'Cable cut';
      else if (l.constructing) s = 'Disconnected'; // re-homing: the old feeder is gone, the new one is not in yet
      else s = statusOf(S.nodeById.get(n.parent), depth + 1);
    }
    chainOut.set(n.id, s || '');
    return s || '';
  };
  let outLines = 0;
  for (const b of G.buildings) {
    let s = '';
    if (b.node) s = statusOf(S.nodeById.get(b.node));
    if (!s && b.outUntil > y) s = b.out || 'Line trouble';
    if (!s && b.fiber && b.lines > 0 && !b.ontBatt && G.powerOut.some(p => inRect(p, b.x, b.y) && y < p.until)) s = 'Power outage (ONT has no battery)';
    if (!s && b.dropDmgUntil > y) s = 'Drop wire down';
    if (s !== b.out) { b.out = s; G._rev.layer++; }
    if (s) outLines += b.lines;
  }
  G._outLines = outLines;
}

export const isPowered = n => n.type === 'co' || n.type === 'tower' || (n.type === 'cab' && CABINETS[n.kind] && CABINETS[n.kind].powered);

// ---------- repairs (continuous, called from update) ----------
export function repairs(S, dy) {
  const G = S.state;
  const crews = G.crews.repair + (G._prestaged > G.time.year ? 3 : 0);
  let capacity = crews * CREWS.repairRatePerCrew * 52 * dy; // damage units this tick
  if (capacity <= 0) return;
  const items = [];
  for (const n of G.nodes) if (n.dmg > 0) items.push(n);
  for (const l of G.links) if (l.dmg > 0) items.push(l);
  if (!items.length) return;
  // repair the things that knock out the most customers first (COs, feeders, then the rest)
  items.sort((a, b) => priority(b) - priority(a));
  let changed = false;
  for (const it of items) {
    if (capacity <= 0) break;
    it.dmgMax = Math.max(it.dmgMax || 0, it.dmg);
    const d = Math.min(it.dmg, capacity, S.repairCap ? S.repairCap(it, dy) : Infinity); // only where a repair crew is on site
    it.dmg -= d; capacity -= d;
    if (it.dmg <= 1e-6) { it.dmg = 0; it.dmgCause = ''; it.dmgMax = 0; changed = true; }
  }
  // accumulate outage hours for customers that are out
  const hrs = dy * H_PER_YEAR;
  for (const b of G.buildings) if (b.out) b.outHrs = (b.outHrs || 0) + hrs;
  if (changed) { refreshOutages(S); G._rev.network++; G._rev.layer++; }
}
function priority(o) { return o.type === 'co' ? 100 : o.type === 'hub' ? 90 : o.a ? 50 : 30; }

// ---------- timeline ----------
export function timeline(S) {
  const G = S.state, y = G.time.year;
  while (G.tl < TIMELINE.length && TIMELINE[G.tl].y <= y) {
    const ev = TIMELINE[G.tl++];
    if (ev.kind === 'news') { S.news(ev.text, 'era'); continue; }
    if (ev.kind === 'era') {
      eraEffects(S, ev);
      if (ev.y > 1984) {
        S.alert({ kind: 'era', title: ev.title, text: ev.text, terms: termsIn(ev.text), choices: eraChoices(S, ev) });
        S.autopause('era');
      }
      continue;
    }
    if (!G.settings.historical) continue;
    // scripted disaster: issue a warning first for fire/flood
    if (ev.kind === 'quake') quake(S, ev.mag, ev.text);
    else if (ev.kind === 'fire' || ev.kind === 'flood') warn(S, ev.kind, ev.text, 0.012);
    else if (ev.kind === 'heat') heat(S, ev.text);
  }
}

function termsIn(text) {
  const keys = ['LLU', 'DSL', 'FTTP', 'FTTN', 'BPON', 'GPON', 'DOCSIS', 'PSPS', 'WFH', 'ISDN', 'Meet-Me Room', 'Price Cap', 'Rate-of-Return', 'Busy Hour', 'Modem Bank', 'Churn', 'Load Coils'];
  return keys.filter(k => text.includes(k) || (k === 'Price Cap' && text.includes('price caps')) || (k === 'Rate-of-Return' && text.includes('rate-of-return')) || (k === 'Load Coils' && text.toLowerCase().includes('coil')));
}

function eraEffects(S, ev) {
  const G = S.state;
  switch (ev.title) {
    case 'Price Caps Arrive': G.reg.regime = 'pricecap'; break;
    case 'Telecom Act of 1996': G.reg.llu = true; break;
    case 'America Goes Online': G.comp.rivalIsps = 2; break;
    case 'FTTN and Competition': G.reg.fttnShared = S.rng() < 0.5; break;
    case 'Public Safety Power Shutoffs': G.flags.psps = true; break;
  }
}

function eraChoices(S, ev) {
  const G = S.state;
  switch (ev.title) {
    case 'America Goes Online': return [
      { key: 'isp_on', label: 'Launch our own dial-up ISP', hint: 'Build modem banks in your COs to capture the full value of each customer.' },
      { key: 'ok', label: 'Just sell trunks to local ISPs for now' }];
    case 'R&D: Twisted Pair': return [
      { key: 'rd_dsl', label: 'Fund DSL research ($400k)', hint: 'DSL launches a year early and ports cost 30% less.' },
      { key: 'ok', label: 'Not now' }];
    case 'FTTN and Competition': return [{ key: 'ok', label: G.reg.fttnShared ? 'The state says FTTN copper must be shared. Noted.' : 'The state lets you keep FTTN to yourself. Nice.' }];
    case 'Telecom Act of 1996': return [{ key: 'ok', label: 'Build colocation cages (COs → Colocation)' }];
    default: return [{ key: 'ok', label: 'Continue' }];
  }
}

// ---------- random disasters (rolled monthly) ----------
export function rollDisasters(S) {
  const G = S.state, y = G.time.year, rng = S.rng;
  if (G.mode === 'sandbox' && !G.settings.sandboxDisasters) return;
  if (G.god && G.godOpts && G.godOpts.noDisasters) return;
  const m = Math.floor((y - Math.floor(y)) * 12);
  const pending = G.warnings.length > 0;
  if (pending) return;
  const late = y > 2010 ? 1.6 : 1;
  if (rng() < 0.004) quake(S, 4.8 + rng() * 1.6, 'Earthquake! The ground shakes.');
  else if ((m >= 8 && m <= 11) && rng() < 0.035 * late && fireZoneUnlocked(S)) warn(S, 'fire', 'Santa Ana winds and low humidity. Wildfire is possible in the hills.', 0.01 + rng() * 0.008);
  else if ((m <= 2 || m === 11) && rng() < 0.03) warn(S, 'flood', 'A strong winter storm is forecast. The wash may run high.', 0.008);
  else if ((m >= 9 || m <= 1) && rng() < 0.025) warn(S, 'wind', 'High wind warning. Poles and aerial cable at risk.', 0.006);
  else if (m >= 6 && m <= 8 && rng() < 0.025) heat(S, 'Heat wave: the grid is strained and blackouts are rolling through.');
  // PSPS events in fire season once they exist
  if (G.flags.psps && m >= 8 && m <= 11 && rng() < 0.12 && fireZoneUnlocked(S)) psps(S);
}

function fireZoneUnlocked(S) {
  const G = S.state, M = S.map, U = G.unlocked;
  for (let y = U.y0; y <= U.y1; y += 4) for (let x = U.x0; x <= U.x1; x += 4) if (M.hazard[M.idx(x, y)] & HAZARD.FIRE) return true;
  return false;
}

// A warning gives the player time to prepare before the event lands.
function warn(S, kind, text, lead) {
  const G = S.state;
  const w = { id: G.nextId++, kind, at: G.time.year + lead, text };
  G.warnings.push(w);
  const names = { fire: 'Red Flag Warning', flood: 'Storm Warning', wind: 'High Wind Warning' };
  const prep = {
    fire: 'Fire tends to burn aerial cable and cabinets in the hills. Underground plant survives. The power company may cut power in fire areas.',
    flood: 'Water gets into underground copper splices and cabinets in the flood zone (see Hazards layer).',
    wind: 'Wind brings down aerial drops and poles.',
  };
  S.alert({
    kind: 'warning', title: names[kind], text: `${text} ${prep[kind]} You have a few days.`, terms: kind === 'fire' ? ['PSPS', 'Undergrounding'] : ['Undergrounding'],
    choices: [
      { key: 'prestage', label: 'Pre-stage repair crews ($60k)', hint: '+3 repair crews for a month after it hits.' },
      { key: 'generators', label: 'Rent portable generators ($90k)', hint: 'Powered cabinets in the hazard area ride out power cuts.' },
      { key: 'ok', label: 'Hope the weather cooperates' },
    ], focus: hazardFocus(S, kind), warningId: w.id,
  });
  S.autopause('disaster');
}

function hazardFocus(S, kind) {
  const M = S.map, U = S.state.unlocked;
  const bit = kind === 'fire' ? HAZARD.FIRE : kind === 'flood' ? HAZARD.FLOOD : 0;
  if (!bit) return { x: 80, y: 80 };
  const pts = [];
  for (let y = U.y0; y <= U.y1; y += 2) for (let x = U.x0; x <= U.x1; x += 2) if (M.hazard[M.idx(x, y)] & bit) pts.push([x, y]);
  if (!pts.length) return null;
  const p = pts[Math.floor(S.rng() * pts.length)];
  return { x: p[0], y: p[1] };
}

export function processWarnings(S) {
  const G = S.state, y = G.time.year;
  const due = G.warnings.filter(w => y >= w.at);
  if (!due.length) return;
  G.warnings = G.warnings.filter(w => y < w.at);
  for (const w of due) {
    if (w.kind === 'fire') fire(S, w);
    else if (w.kind === 'flood') flood(S, w);
    else if (w.kind === 'wind') wind(S, w);
  }
}

// --- damage helpers ---
function damageLinksIn(S, test, pAerial, pUg, cause, dmg = 1) {
  const G = S.state, rng = S.rng;
  let n = 0;
  for (const l of G.links) {
    if (l.constructing) continue;
    let hit = false;
    for (const p of l.path) if (test(p[0], p[1])) { hit = true; break; }
    if (!hit) {
      // check midpoints of long segments
      for (let i = 1; i < l.path.length && !hit; i++) { const a = l.path[i - 1], b = l.path[i]; if (test((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) hit = true; }
    }
    if (!hit) continue;
    const p = l.ug ? pUg : pAerial;
    if (rng() < p) { l.dmg = Math.max(l.dmg || 0, dmg * (0.5 + l.lenKft * 0.15)); l.dmgCause = cause; n++; }
  }
  return n;
}
function damageNodesIn(S, test, p, cause, filter = () => true, dmg = 2) {
  const G = S.state, rng = S.rng;
  let n = 0;
  for (const nd of G.nodes) {
    if (nd.constructing || nd.type === 'hub' || !filter(nd)) continue;
    if (!test(nd.x, nd.y)) continue;
    if (rng() < p(nd)) { nd.dmg = Math.max(nd.dmg || 0, nd.type === 'co' ? dmg * 3 : dmg); nd.dmgCause = cause; n++; }
  }
  return n;
}
function dropsDown(S, test, p, years) {
  const G = S.state, rng = S.rng, y = G.time.year;
  let n = 0;
  for (const b of G.buildings) {
    if (b.ug || b.fiber && rng() < 0.4) continue;
    if (test(b.x, b.y) && rng() < p) { b.dropDmgUntil = y + years * (0.5 + rng()); b.outHrs = (b.outHrs || 0) + 24; n++; }
  }
  return n;
}

export function powerCut(S, rect, hours, kind) {
  const G = S.state, y = G.time.year;
  const until = y + hours / H_PER_YEAR;
  G.powerOut.push({ ...rect, until, kind, hours });
  // which powered elements die?
  let died = 0;
  for (const n of G.nodes) {
    if (!isPowered(n) || n.constructing) continue;
    if (!inRect(rect, n.x, n.y)) continue;
    if (n.generator || n.tempGen > y) continue;
    const batt = n.batteryHrs || (n.type === 'co' ? 3 : 0);
    if (hours > batt) { n.powerFailUntil = y + (hours - batt) / H_PER_YEAR; died++; }
  }
  G._rev.layer++;
  refreshOutages(S);
  return died;
}

export function quake(S, mag, text) {
  const G = S.state, M = S.map, rng = S.rng;
  // epicenter on the fault line, biased toward the town
  const U = G.unlocked;
  let ex = 80, ey = 80, best = Infinity;
  for (let i = 0; i < 20; i++) {
    const p = M.faultLine[Math.floor(rng() * M.faultLine.length)];
    const d = Math.hypot(p[0] - 80, p[1] - 80) + rng() * 30;
    if (d < best) { best = d; ex = p[0]; ey = p[1]; }
  }
  const r = clamp((mag - 4.4) * 14, 6, 45);
  const test = (x, y) => Math.hypot(x - ex, y - ey) <= r;
  const k = clamp((mag - 4.8) / 2, 0.1, 1);
  const nl = damageLinksIn(S, (x, y) => test(x, y) && rng() < 1.2 - Math.hypot(x - ex, y - ey) / r, 0.32 * k, 0.08 * k, 'Earthquake damage', 1.5);
  const nn = damageNodesIn(S, test, nd => nd.type === 'co' ? (nd.seismic ? 0.03 : 0.5 * k) : 0.25 * k, 'Earthquake damage', () => true, 2);
  const nd = dropsDown(S, test, 0.08 * k, 0.006);
  const rect = { x0: Math.floor(ex - r), y0: Math.floor(ey - r), x1: Math.ceil(ex + r), y1: Math.ceil(ey + r) };
  if (mag > 5.4) powerCut(S, rect, 6 + mag * 6 * rng(), 'quake');
  G.disasters.push({ kind: 'quake', x: ex, y: ey, r, mag, until: G.time.year + 0.03, start: G.time.year });
  const shakeAlert = G.nodes.some(n => n.type === 'co' && n.shake);
  const extra = shakeAlert ? ' ShakeAlert sensors gave seconds of warning: crews were clear and switches rode it out better.' : '';
  if (shakeAlert) for (const n of G.nodes) if (n.type === 'co' && n.dmg) n.dmg *= 0.5;
  S.disaster({ kind: 'quake', title: `M${mag.toFixed(1)} Earthquake`, text: `${text} ${nl} cable runs and ${nn} sites damaged, ${nd} drop wires down.${extra} Repair crews are rolling.`, x: ex, y: ey, r, mag, minor: nl + nn === 0 && nd < 15 && mag < 6 });
  refreshOutages(S);
  G._rev.network++; G._rev.layer++;
}

function fire(S, w) {
  const G = S.state, M = S.map, rng = S.rng;
  const f = hazardFocusFor(S, HAZARD.FIRE);
  if (!f) return;
  const r = 6 + rng() * 10;
  const test = (x, y) => Math.hypot(x - f.x, y - f.y) <= r && (M.hazard[M.idx(Math.floor(clamp(x, 0, M.W - 1)), Math.floor(clamp(y, 0, M.H - 1)))] & HAZARD.FIRE || Math.hypot(x - f.x, y - f.y) < r * 0.5);
  const nl = damageLinksIn(S, test, 0.85, 0.03, 'Burned in wildfire', 2.5);
  const nn = damageNodesIn(S, test, nd => nd.type === 'cab' ? 0.55 : nd.type === 'tower' ? 0.5 : 0.08, 'Burned in wildfire', () => true, 2);
  const nd = dropsDown(S, test, 0.7, 0.02);
  const rect = { x0: Math.floor(f.x - r * 1.6), y0: Math.floor(f.y - r * 1.6), x1: Math.ceil(f.x + r * 1.6), y1: Math.ceil(f.y + r * 1.6) };
  powerCut(S, rect, 24 + rng() * 72, 'fire');
  G.disasters.push({ kind: 'fire', x: f.x, y: f.y, r, until: G.time.year + 0.025, start: G.time.year });
  S.disaster({ kind: 'fire', title: 'Wildfire', text: `${w.text.split('.')[0]}. Fire burned through ${nl} aerial cable runs and ${nn} sites; ${nd} homes lost their drop wire. Underground plant came through.`, x: f.x, y: f.y, r, minor: nl + nn === 0 && nd < 10 });
  if (G.time.year > 2003) G._ugHint = true;
  refreshOutages(S);
  G._rev.network++; G._rev.layer++; // the renderer draws damaged cable and sites from the network revision
}

function hazardFocusFor(S, bit) {
  const G = S.state, M = S.map, U = G.unlocked, rng = S.rng;
  const pts = [];
  // prefer hazard tiles near our plant
  for (let y = U.y0; y <= U.y1; y += 2) for (let x = U.x0; x <= U.x1; x += 2) if (M.hazard[M.idx(x, y)] & bit) pts.push([x, y]);
  if (!pts.length) return null;
  const p = pts[Math.floor(rng() * pts.length)];
  return { x: p[0], y: p[1] };
}

function flood(S, w) {
  const G = S.state, M = S.map, rng = S.rng;
  const test = (x, y) => M.inb(Math.floor(x), Math.floor(y)) && (M.hazard[M.idx(Math.floor(x), Math.floor(y))] & HAZARD.FLOOD);
  // underground COPPER floods; aerial mostly fine
  let nl = 0;
  for (const l of G.links) {
    if (l.constructing) continue;
    if (!l.path.some(p => test(p[0], p[1]))) continue;
    const p = l.ug ? (l.medium === 'copper' ? 0.55 : 0.12) : 0.08;
    if (rng() < p) { l.dmg = Math.max(l.dmg || 0, 1.2); l.dmgCause = 'Flooded splices'; nl++; }
  }
  const nn = damageNodesIn(S, test, nd => nd.type === 'cab' ? 0.45 : nd.type === 'co' ? 0.15 : 0.05, 'Flooded', () => true, 1.5);
  let minX = 999, minY = 999, maxX = 0, maxY = 0;
  for (const [x, y] of M.wash) { if (inRect(G.unlocked, x, y)) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); } }
  if (maxX > 0) powerCut(S, { x0: Math.floor(minX - 5), y0: Math.floor(minY - 5), x1: Math.ceil(maxX + 5), y1: Math.ceil(maxY + 5) }, 12 + rng() * 24, 'flood');
  G.disasters.push({ kind: 'flood', x: (minX + maxX) / 2, y: (minY + maxY) / 2, r: 6, until: G.time.year + 0.02, start: G.time.year });
  S.disaster({ kind: 'flood', title: 'Flooding', text: `${w.text.split('.')[0]}. Water found ${nl} underground cable runs and ${nn} cabinets in the flood zone.`, x: (minX + maxX) / 2, y: (minY + maxY) / 2, r: 8, minor: nl + nn === 0 });
  refreshOutages(S);
  G._rev.network++; G._rev.layer++;
}

function wind(S, w) {
  const G = S.state, rng = S.rng;
  const U = G.unlocked;
  const cx = U.x0 + rng() * (U.x1 - U.x0), cy = U.y0 + rng() * (U.y1 - U.y0), r = 18 + rng() * 16;
  const test = (x, y) => Math.hypot(x - cx, y - cy) < r;
  const nl = damageLinksIn(S, test, 0.3, 0.0, 'Wind damage', 0.8);
  const nd = dropsDown(S, test, 0.05, 0.005);
  powerCut(S, { x0: Math.floor(cx - r), y0: Math.floor(cy - r), x1: Math.ceil(cx + r), y1: Math.ceil(cy + r) }, 6 + rng() * 18, 'wind');
  G.disasters.push({ kind: 'wind', x: cx, y: cy, r, until: G.time.year + 0.015, start: G.time.year });
  S.disaster({ kind: 'wind', title: 'Windstorm', text: `Gusts took down ${nl} aerial cable spans and ${nd} drop wires.`, x: cx, y: cy, r, minor: nl === 0 && nd < 15 });
  refreshOutages(S);
  G._rev.network++; G._rev.layer++;
}

function heat(S, text) {
  const G = S.state, rng = S.rng, U = G.unlocked;
  let total = 0;
  for (let i = 0; i < 4; i++) {
    const w = 14 + rng() * 18, h = 14 + rng() * 18;
    const x0 = U.x0 + rng() * (U.x1 - U.x0 - w), y0 = U.y0 + rng() * (U.y1 - U.y0 - h);
    total += powerCut(S, { x0: Math.floor(x0), y0: Math.floor(y0), x1: Math.ceil(x0 + w), y1: Math.ceil(y0 + h) }, 2 + rng() * 5, 'heat');
  }
  G.disasters.push({ kind: 'heat', x: 80, y: 80, r: 60, until: G.time.year + 0.02, start: G.time.year });
  S.disaster({ kind: 'heat', title: 'Rolling Blackouts', text: `${text} ${total ? total + ' powered sites ran out of battery.' : 'Your batteries held.'}`, x: 80, y: 80, r: 40, minor: !total });
}

function psps(S) {
  const G = S.state, M = S.map, U = G.unlocked;
  let minX = 999, minY = 999, maxX = -1, maxY = -1;
  for (let y = U.y0; y <= U.y1; y++) for (let x = U.x0; x <= U.x1; x++) if (M.hazard[M.idx(x, y)] & HAZARD.FIRE) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  if (maxX < 0) return;
  const hours = 24 + S.rng() * 72;
  const died = powerCut(S, { x0: minX, y0: minY, x1: maxX, y1: maxY }, hours, 'psps');
  G.disasters.push({ kind: 'psps', x: (minX + maxX) / 2, y: (minY + maxY) / 2, r: 10, until: G.time.year + hours / H_PER_YEAR, start: G.time.year });
  S.disaster({ kind: 'psps', title: 'Public Safety Power Shutoff', text: `The power company cut power to the fire-prone hills for ${Math.round(hours)} hours. ${died ? died + ' powered sites ran their batteries flat.' : 'Your batteries and generators carried the load.'}`, x: (minX + maxX) / 2, y: (minY + maxY) / 2, r: 12, minor: !died });
}

export function expirePower(S) {
  const G = S.state, y = G.time.year;
  const before = G.powerOut.length;
  G.powerOut = G.powerOut.filter(p => y < p.until);
  G.disasters = G.disasters.filter(d => y < d.until);
  let changed = before !== G.powerOut.length;
  for (const n of G.nodes) if (n.powerFailUntil && y >= n.powerFailUntil) { n.powerFailUntil = 0; changed = true; }
  for (const b of G.buildings) {
    if (b.outUntil && y >= b.outUntil && b.out) { b.outUntil = 0; changed = true; }
    if (b.dropDmgUntil && y >= b.dropDmgUntil) { b.dropDmgUntil = 0; changed = true; } // the drop is back up on time
  }
  if (changed) refreshOutages(S);
}

// ---------- yearly: cell towers & rival ISPs ----------
export function yearly(S) {
  const G = S.state, y = G.time.year, rng = S.rng;
  // cell towers
  const target = y < 1986.4 ? 0 : Math.round(curveAt([[1986.4, 1], [1990, 3], [1995, 6], [2003, 10], [2011, 15], [2019, 24], [2025, 30]], y));
  const towers = G.nodes.filter(n => n.type === 'tower');
  const need = target - towers.length;
  for (let i = 0; i < need; i++) spawnTower(S);
  const gen = WIRELESS.gens.filter(g => y >= g[0]).pop()[1];
  for (const t of towers) {
    if (t.gen !== gen) G._rev.network++; // the renderer's tower model follows the generation
    t.gen = gen;
    t.needMbps = curveAt(WIRELESS.towerBackhaulMbps, y) * (0.6 + 0.8 * ((t.id * 37) % 10) / 10);
    if (t.backhaul) {
      const l = S.linkById.get(t.backhaul);
      const cap = l ? LINK_TIERS[l.tier].mbps * l.units : 0;
      if (l && !l.constructing && cap < t.needMbps * 0.9) {
        t.short = (t.short || 0) + 1;
        if (t.short === 1) S.alert({ kind: 'tower', title: `${t.name} Needs More Backhaul`, text: `The carrier's ${gen} site needs ${t.needMbps.toFixed(0)} Mbit/s; your link carries ${cap.toFixed(1)}. Upgrade it within a year or they'll buy backhaul elsewhere.`, choices: [{ key: 'ok', label: 'Got it' }], terms: ['Backhaul'], focus: { x: t.x, y: t.y }, nodeId: t.id });
        if (t.short >= 3) {
          S.news(`The carrier moved ${t.name} to a competitor's backhaul.`, 'comp', t.x, t.y);
          removeLink(S, t.backhaul); t.backhaul = null; t.short = 0; t.declined = true;
        }
      } else t.short = 0;
    }
  }
  // rival ISPs
  if (y >= 1991) G.comp.rivalIsps = Math.round(curveAt([[1991, 2], [1995, 5], [1998, 7], [2002, 4], [2008, 2], [2015, 1]], y));
  G.comp.cableSpeed = curveAt([[1998.9, 0], [1999, 1.5], [2002, 3], [2005, 6], [2008, 20], [2010, 50], [2014, 105], [2017, 300], [2020, 1000], [2025, 1200]], y);
  // USF audits: each bid is audited on its own homes, against the speed it promised, a limited number of times
  const A = REGULATION.usfAudit;
  for (const bid of usfBids(S)) {
    if (bid.done || y < bid.deadline) continue;
    if (y >= bid.deadline + A.windowYears) { bid.done = true; continue; } // window closed: retire
    const last = y >= bid.deadline + A.windowYears - 1; // final year of the window: audit for sure
    if (!last && rng() >= A.chance) continue;
    bid.audits = (bid.audits || 0) + 1;
    const homes = bid.ids.map(id => S.bById.get(id)).filter(b => b && b.usf && !b.constructing);
    const short = homes.filter(b => (b.bbMbps || 0) < bid.mbps).length;
    const fail = short > 0 && short > homes.length * A.failShare;
    if (short > 0) {
      const claw = short * PRICES.usfPerLine * A.clawbackMonths;
      G.fin.cash -= claw; G._monthFines = (G._monthFines || 0) + claw;
      if (fail) G.reg.strikes++;
      S.alert({ kind: 'fine', title: 'USF Audit', text: `Auditors checked the ${homes.length} rural homes from your ${Math.floor(bid.at)} bid: ${short} still lack the promised ${bid.mbps} Mbit/s. ${fmtMoney(claw)} clawed back${fail ? ' and a strike on your record' : ''}.${fail && bid.audits < A.maxAudits && !last ? ' They will be back to check again.' : ''}`, choices: [{ key: 'ok', label: 'Ouch' }], terms: ['USF'] });
    } else S.news(`USF audit of the ${Math.floor(bid.at)} bid passed. The rural upgrades were real.`, 'reg');
    if (!fail || bid.audits >= A.maxAudits) bid.done = true;
  }
}

// USF bids with their homes and promised speed. Bids saved before these were recorded get them here:
// the action flags only homes no earlier bid holds, so a bid's homes are the flagged ones in its rect
// that no earlier bid claims.
export function usfBids(S) {
  const G = S.state;
  const bids = G.usfBids || [];
  if (bids.some(b => !b.ids)) {
    const claimed = new Set();
    for (const bid of bids) {
      if (!bid.ids) bid.ids = G.buildings.filter(b => b.usf && inRect(bid.rect, b.x, b.y) && !claimed.has(b.id)).map(b => b.id);
      for (const id of bid.ids) claimed.add(id);
    }
  }
  for (const bid of bids) if (bid.mbps === undefined) bid.mbps = usfSpeedAt(bid.at);
  return bids;
}

// Promised speed per subsidized home, for bids still under audit
export function usfPromised(S) {
  const m = new Map();
  for (const bid of usfBids(S)) if (!bid.done) for (const id of bid.ids) m.set(id, bid.mbps);
  return m;
}

function spawnTower(S) {
  const G = S.state, M = S.map, rng = S.rng, U = G.unlocked;
  for (let tries = 0; tries < 200; tries++) {
    const x = U.x0 + 2 + Math.floor(rng() * (U.x1 - U.x0 - 4)), y = U.y0 + 2 + Math.floor(rng() * (U.y1 - U.y0 - 4));
    const i = M.idx(x, y);
    if (M.road[i] || S.bAt[i] >= 0 || S.nAt[i] >= 0 || M.terrain[i] === TERRAIN.WASH) continue;
    if (G.nodes.some(n => n.type === 'tower' && Math.hypot(n.x - x, n.y - y) < 14)) continue;
    const t = { id: G.nextId++, type: 'tower', x, y, name: `Cell Site ${G.nodes.filter(n => n.type === 'tower').length + 1}`, built: G.time.year, gen: 'AMPS', needMbps: curveAt(WIRELESS.towerBackhaulMbps, G.time.year), backhaul: null, cond: 1, dmg: 0, out: '' };
    G.nodes.push(t);
    S.reindex(); G._rev.network++;
    S.alert({ kind: 'tower', title: 'A Carrier Wants Backhaul', text: `A wireless carrier built ${t.name} and needs ${t.needMbps.toFixed(1)} Mbit/s of backhaul. You earn monthly revenue for carrying it. (Careful: the same carrier will compete for your callers someday.)`, choices: [{ key: 'tower_build', label: G.time.year < TOWER_FIBER_YEAR ? `Build T1 backhaul from the nearest CO (${Math.min(28, Math.ceil(t.needMbps * 1.15 / 1.5))} × T1)` : 'Build fiber Ethernet backhaul from the nearest CO' }, { key: 'ok', label: 'Decline' }], terms: ['Backhaul', 'T1'], focus: { x, y }, nodeId: t.id });
    return t;
  }
  return null;
}

export function removeLink(S, id) {
  const G = S.state;
  G.links = G.links.filter(l => l.id !== id);
  if (S.cancelProjectsFor) S.cancelProjectsFor({ linkId: id }); // its cable/upgrade jobs go with it
  for (const n of G.nodes) { if (n.link === id) { n.link = null; } if (n.backhaul === id) n.backhaul = null; }
  S.reindex(); G._rev.network++;
}

// God mode: set off a disaster right now (no warning)
export function godDisaster(S, kind) {
  const G = S.state, rng = S.rng;
  switch (kind) {
    case 'quake': quake(S, 6.2 + rng() * 0.6, 'Earthquake (god mode)!'); return true;
    case 'fire': fire(S, { text: 'Wildfire (god mode). Santa Ana winds.' }); return true;
    case 'flood': flood(S, { text: 'Flooding (god mode). The wash runs high.' }); return true;
    case 'wind': wind(S, { text: 'Windstorm (god mode).' }); return true;
    case 'heat': heat(S, 'Heat wave (god mode).'); return true;
    case 'psps': psps(S); return true;
    case 'tower': return !!spawnTower(S);
    case 'fault': {
      const live = G.links.filter(l => !l.constructing);
      const l = live[Math.floor(rng() * live.length)];
      if (!l) return false;
      l.dmg = 1; l.dmgCause = 'Cable fault (god mode)'; refreshOutages(S); G._rev.network++; G._rev.layer++; return true;
    }
  }
  return false;
}
