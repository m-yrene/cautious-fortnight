// Everything the player can do. Each quote/upgrade returns {ok, cost, reason} so the
// UI and the test bot share the same rules.
import {
  C, CO_COST, CO_LOT_COST, CAB_COST, EXT_COST, SWITCHES, PORT_STEP, POWER, MODEM_STEP, MODEM_COST,
  PON, PON_ORDER, MEDIA, CAB_PAIRS, PAIR_STEP, MAX_PAIRS, PAIRS_TILE, COIL_COST, BURY_TILE, OPTICS_REFRESH,
  HUB_UPLINK, HUB_EXTRAS, HARDEN, CAB_DSL, CO_DSLAM_COST, REHAB_UNIT, ONT_BATT_UNIT, RETIRE_UNIT, FTTP_MONTHS,
  BOND, LOAN_STEP, TERRAIN, REG,
} from './config.js';
import { curve, yearOf, money, clamp } from './util.js';
import { octPath, pathLength, linkKind, opticsFor, nodeById, linksOf, other, parentFeeder, feederChain, inBlock, NODE_LABEL } from './network.js';
import { inRect, idx, buildingAt, removeBuilding } from './world.js';
import { endGame } from './sim.js';
import { checkFranchise } from './events.js';

const yr = (s) => yearOf(s.month);
const fiberTile = (s) => curve(C.fiberTile, yr(s));
const no = (reason, cost = 0) => ({ ok: false, reason, cost });

// ------------------------------------------------------------------ spending

export function costMult(s) {
  return s.mode === 'bondholder' ? BOND.costMult : 1;
}
export function capexCap(s) {
  if (s.mode !== 'bondholder') return Infinity;
  const h = s.history.revenue.slice(-12);
  const avg = h.length ? h.reduce((a, b) => a + b, 0) / h.length : 50000;
  return Math.max(150000, avg * BOND.capexFrac);
}
/** Can we afford `cost` now? Returns null if yes, else a reason. */
function blocker(s, cost) {
  if (s.over) return 'Game over';
  if (cost > s.cash && cost > 0) return `Need ${money(cost)} (have ${money(s.cash)})`;
  const cap = capexCap(s);
  if ((s.capexThisMonth || 0) + cost > cap) return `Bondholders veto: capex cap ${money(cap)}/month`;
  return null;
}
function spend(s, cost, x, y) {
  s.cash -= cost;
  s.capexThisMonth = (s.capexThisMonth || 0) + cost;
  s.capexTotal = (s.capexTotal || 0) + cost;
  const d = s.reg.decree;
  if (d && x != null && inRect(d.rect, x, y)) d.spent += cost;
}
function priced(s, base) {
  return Math.round(base * costMult(s));
}

// ------------------------------------------------------------------ placing nodes

function nodeName(s, type) {
  s.counters[type] = (s.counters[type] || 0) + 1;
  const n = s.counters[type];
  return type === 'co' ? `CO-${n}` : type === 'cab' ? `Cab ${n}` : `Loop ${n}`;
}

/** Best automatic connection for a new node. */
function autoParent(s, type, x, y, flip) {
  const want = type === 'co' ? ['co', 'hub'] : type === 'cab' ? ['co'] : ['co', 'cab'];
  let best = null;
  for (const n of s.nodes) {
    if (!want.includes(n.type)) continue;
    if (type === 'ext' && n.type === 'cab' && !parentFeeder(s, n)) continue;
    const path = octPath(n.x, n.y, x, y, flip);
    const len = pathLength(path);
    if (!best || len < best.len) best = { parent: n, path, len };
  }
  return best;
}

export function quoteNode(s, type, x, y, flip = false) {
  if (!['co', 'cab', 'ext'].includes(type)) return no('Unknown');
  if (!inRect(s.reveal, x, y)) return no('Outside your franchise area');
  if (s.map.terrain[idx(x, y)] === TERRAIN.OCEAN) return no('That is the Pacific Ocean');
  if (s.nodes.some((n) => n.x === x && n.y === y)) return no('Occupied');
  let base = type === 'co' ? CO_COST : type === 'cab' ? CAB_COST : EXT_COST;
  let sw = 'analog';
  if (type === 'co') {
    if (yr(s) >= SWITCHES.soft.year) { sw = 'soft'; base += 150000; }
    else if (yr(s) >= SWITCHES.digital.year) { sw = 'digital'; base += 150000; }
    if (buildingAt(s, x, y)) base += CO_LOT_COST;
  }
  const auto = autoParent(s, type, x, y, flip);
  let linkCost = 0;
  if (auto) linkCost = Math.round(auto.len * MEDIA.copper.tile);
  const cost = priced(s, base + linkCost);
  const why = blocker(s, cost);
  return { ok: !why, reason: why, cost, auto, sw, base: priced(s, base) };
}

export function buildNode(s, type, x, y, flip = false) {
  const q = quoteNode(s, type, x, y, flip);
  if (!q.ok) return q;
  spend(s, q.cost, x, y);
  if (type === 'co') { const b = buildingAt(s, x, y); if (b) removeBuilding(s, b); }
  const n = { id: s.nextNodeId++, type, x, y, built: s.month, name: nodeName(s, type), copperBuilt: yr(s) };
  if (type === 'co') Object.assign(n, { sw: q.sw, ports: 1000, power: 0, modems: 0, dslam: false, olt: null, gen: false, hardened: false, sealed: false, eew: false });
  if (type === 'cab') Object.assign(n, { dsl: null, battery: false, hardened: false, sealed: false });
  s.nodes.push(n);
  s._.nodeById.set(n.id, n);
  if (q.auto) addLink(s, q.auto.parent, n, q.auto.path, 'copper');
  return { ok: true, node: n, cost: q.cost };
}

function addLink(s, a, b, path, media) {
  const kind = linkKind(a, b);
  const l = {
    id: s.nextLinkId++, a: a.id, b: b.id, kind, path, len: Math.max(1, pathLength(path)), media,
    pairs: CAB_PAIRS, coils: false, buried: false, optics: media === 'fiber' ? opticsFor(yr(s)) : 0, built: s.month, cut: 0,
  };
  s.links.push(l);
  s._.linkById.set(l.id, l);
  return l;
}

// ------------------------------------------------------------------ drawing runs

export function quoteLink(s, aId, bId, flip = false, media = 'copper') {
  const a = nodeById(s, aId), b = nodeById(s, bId);
  if (!a || !b || a === b) return no('Pick two different sites');
  const kind = linkKind(a, b);
  if (!kind) return no(`Can't connect ${NODE_LABEL[a.type]} to ${NODE_LABEL[b.type]}`);
  if (s.links.some((l) => (l.a === a.id && l.b === b.id) || (l.a === b.id && l.b === a.id))) return no('Already connected');
  if (kind === 'feeder') {
    const child = a.type === 'co' ? b : b.type === 'co' ? a : a.type === 'ext' ? a : b;
    const par = child === a ? b : a;
    if (child.type === 'cab' && par.type !== 'co') return no('Cabinets are fed from a Central Office');
    if (child.type === 'ext' && par.type === 'ext') return no('Long loops hang off a CO or cabinet');
    if (parentFeeder(s, child)) return no(`${child.name} already has a feeder`);
  }
  if ((a.type === 'tower' || b.type === 'tower') && s.links.some((l) => l.a === (a.type === 'tower' ? a : b).id || l.b === (a.type === 'tower' ? a : b).id))
    return no('That cell site already has backhaul');
  if (media === 'fiber' && yr(s) < MEDIA.fiber.year) return no('Fiber is not available yet');
  const path = octPath(a.x, a.y, b.x, b.y, flip);
  const len = Math.max(1, pathLength(path));
  const per = media === 'fiber' ? fiberTile(s) : MEDIA.copper.tile;
  const cost = priced(s, len * per);
  const why = blocker(s, cost);
  return { ok: !why, reason: why, cost, path, len, kind };
}

export function buildLink(s, aId, bId, flip = false, media = 'copper') {
  const q = quoteLink(s, aId, bId, flip, media);
  if (!q.ok) return q;
  const a = nodeById(s, aId), b = nodeById(s, bId);
  spend(s, q.cost, (a.x + b.x) >> 1, (a.y + b.y) >> 1);
  const l = addLink(s, a, b, q.path, media);
  return { ok: true, link: l, cost: q.cost };
}

// ------------------------------------------------------------------ upgrade menus

/** Units of demand served by copper from this node (for per-line jobs). */
function unitsAt(s, n, filter = () => true) {
  let u = 0;
  for (const b of s.buildings) if (b.svc?.node === n.id && filter(b)) u += Math.max(b.svc.served, 0);
  return Math.round(u);
}
function unitsInBlock(s, n) {
  let u = 0;
  for (const b of s.buildings) if (inBlock(n, b.x, b.y)) u += b.units;
  return u;
}

/** Upgrade options for a node or link: [{key, label, desc, cost, ok, reason}] */
export function upgradeOptions(s, ent) {
  const y = yr(s);
  const out = [];
  const opt = (key, label, base, desc, lock = null, x = ent.x, yy = ent.y) => {
    const cost = priced(s, base);
    const reason = lock || blocker(s, cost);
    out.push({ key, label, desc, cost, ok: !reason, reason, locked: !!lock });
  };
  const era = (yr0) => (y < yr0 ? `Available in ${yr0}` : null);

  if (ent.a != null) {
    // a link
    const l = ent;
    if (l.kind !== 'feeder') {
      if (l.media === 'copper') opt('t1', 'Upgrade to T1 carrier', l.len * MEDIA.t1.tile, '8×T1: 192 voice circuits / 12 Mbps on the same copper.');
      if (l.media === 'copper' || l.media === 't1') opt('t3', 'Upgrade to T3', l.len * MEDIA.t3.tile, '45 Mbps — 672 circuits.', era(MEDIA.t3.year));
    } else if (l.media === 'copper') {
      if (l.pairs < MAX_PAIRS) opt('pairs', `Add ${PAIR_STEP} pairs (${l.pairs} now)`, l.len * PAIRS_TILE, 'More lines through this feeder.');
      if (!l.coils) opt('coils', 'Install load coils', COIL_COST, 'Clears voice on long copper beyond your power reach. PERMANENT: blocks DSL on every line through here until you replace the run with fiber.');
    }
    if (l.media !== 'fiber') opt('fiber', 'Retrench as fiber', l.len * fiberTile(s), l.kind === 'feeder' ? 'Fiber feeder: clean lines at any distance, unlimited lines, enables remote DSLAM / FTTN / FTTP at the cabinet. Needs power at the cabinet.' : `Fiber at today's optics (${opticsFor(y)} Mbps).`, era(MEDIA.fiber.year));
    else if (l.optics < opticsFor(y)) opt('optics', `Refresh optics (${l.optics} → ${opticsFor(y)} Mbps)`, OPTICS_REFRESH, 'New lasers on the same glass.');
    if (!l.buried) opt('bury', 'Underground this run', l.len * BURY_TILE, 'Buried plant survives wildfires and fewer backhoe hits.');
    out.push({ key: 'demolish', label: 'Remove run', desc: 'Pull the cable.', cost: 1000, ok: true, danger: true });
    return out;
  }

  const n = ent;
  if (n.type === 'co') {
    const sw = SWITCHES[n.sw];
    if (n.sw === 'analog') opt('sw-digital', 'Replace switch: Digital (5ESS-class)', SWITCHES.digital.cost, `${SWITCHES.digital.maxPorts} ports max, 20% call concurrency (crossbar: 12%).`, era(1986));
    if (n.sw !== 'soft') opt('sw-soft', 'Replace switch: Softswitch', SWITCHES.soft.cost, `${SWITCHES.soft.maxPorts} ports, VoIP-native, 50% concurrency.`, era(2004));
    if (n.ports < sw.maxPorts) opt('ports', `Add ${PORT_STEP} line ports (${n.ports}/${sw.maxPorts})`, sw.portCost, 'More lines and more simultaneous calls.');
    if (n.power < POWER.length - 1) {
      const p = POWER[n.power + 1];
      opt('power', `Power plant: ${p.name}`, p.cost, `Passive cabinets stay clear out to ${p.reach} tiles of loop.`, era(p.year));
    }
    opt('modems', `Add ${MODEM_STEP} dial-up modems (${n.modems})`, MODEM_COST, 'Run your own dial-up ISP from this CO. Keeps the data off your voice trunks.', era(1991));
    if (!n.dslam) opt('dslam', 'Install DSLAM (ADSL)', CO_DSLAM_COST, `DSL on copper loops up to ${12} tiles that aren’t load-coiled.`, era(1999));
    const curIdx = n.olt ? PON_ORDER.indexOf(n.olt) : -1;
    if (curIdx < PON_ORDER.length - 1) {
      const g = PON_ORDER[curIdx + 1], G = PON[g];
      opt('olt', `${n.olt ? 'Upgrade' : 'Install'} OLT: ${G.name}`, G.cost, `Fiber-to-the-premises for this CO and its fiber-fed cabinets. ${Math.round(Math.min(G.maxTier, G.cap / 8))} Mbps per home at peak.`, era(G.year));
    }
    fiberAreaOpts(s, n, opt, era);
    copperOpts(s, n, opt);
    if (!n.gen) opt('gen', 'Backup generator', HARDEN.co.gen, 'Batteries last ~8 hours. A generator rides out PSPS shutoffs.');
    if (!n.hardened) opt('hardened', 'Seismic + fire hardening', HARDEN.co.hardened, 'Bracing and fire-rated building.');
    if (!n.sealed) opt('sealed', 'Flood-proof (raise equipment)', HARDEN.co.sealed, 'For offices in the flood plain.');
    if (!n.eew) opt('eew', 'Host ShakeAlert sensors', HARDEN.co.eew, 'Earthquake early warning: less quake damage everywhere, and a $60k state grant.', era(2012));
  }
  if (n.type === 'cab') {
    const feed = parentFeeder(s, n);
    const fiberFed = feed?.media === 'fiber';
    if (!n.dsl) opt('adsl', 'Remote DSLAM (ADSL)', CAB_DSL.adsl.cost, 'DSL from the cabinet itself. Needs a fiber feeder and power.', era(1999) || (!fiberFed ? 'Needs a fiber feeder' : null));
    if (n.dsl !== 'vdsl') opt('vdsl', 'FTTN: VDSL node', CAB_DSL.vdsl.cost, 'Fiber to the node — 25–100 Mbps over short copper. Cheaper than FTTP, but powered and copper keeps corroding.', era(2005) || (!fiberFed ? 'Needs a fiber feeder' : null));
    fiberAreaOpts(s, n, opt, era);
    copperOpts(s, n, opt);
    if (!n.battery) opt('battery', 'Battery backup', HARDEN.cab.battery, 'Powered cabinets die in a blackout without it.');
    if (!n.hardened) opt('hardened', 'Hardened enclosure', HARDEN.cab.hardened, 'Survives quakes and fire better.');
    if (!n.sealed) opt('sealed', 'Flood-sealed / raised', HARDEN.cab.sealed, 'For cabinets in the flood plain.');
  }
  if (n.type === 'ext') {
    const feed = parentFeeder(s, n);
    const par = feed && nodeById(s, other(feed, n.id));
    opt('to-cab', 'Upgrade to a cabinet', CAB_COST - EXT_COST, 'Bigger block (5×5), clear lines within reach.', par && par.type !== 'co' ? 'Must be fed directly from a CO' : null);
    copperOpts(s, n, opt);
  }
  if (n.type === 'hub') {
    for (const k of ['t1', 't3', 'fiber']) {
      const u = HUB_UPLINK[k];
      const order = ['copper', 't1', 't3', 'fiber'];
      if (order.indexOf(k) > order.indexOf(n.uplink)) opt('up-' + k, `Toll trunk → ${u.name}`, k === 'fiber' ? Math.max(250000, u.cost * (curve(C.fiberTile, y) / 45000)) : u.cost, k === 'fiber' ? `Long-haul fiber to the national network (${opticsFor(y)} Mbps).` : `${u.mbps} Mbps to the national network.`, era(u.year));
    }
    if (n.uplink === 'fiber' && n.optics < opticsFor(y)) opt('up-optics', `Refresh long-haul optics (${n.optics} → ${opticsFor(y)} Mbps)`, 150000, 'More lambdas on the same glass.');
    for (const [k, e] of Object.entries(HUB_EXTRAS)) if (!n[k]) opt(k, e.name, e.cost, e.desc, era(e.year) || (k !== 'meetme' && !n.meetme ? 'Needs the Meet-Me Room' : null));
  }
  if (['co', 'cab', 'ext'].includes(n.type)) out.push({ key: 'demolish', label: `Demolish ${n.name}`, desc: 'Removes the site and its runs.', cost: 5000, ok: true, danger: true });
  return out;
}

function fiberAreaOpts(s, n, opt, era) {
  const co = n.type === 'co' ? n : feederChain(s, n).co;
  const feed = n.type === 'cab' ? parentFeeder(s, n) : null;
  const f = n.fttp;
  if (!f) {
    const units = unitsInBlock(s, n);
    const blockTiles = n.type === 'co' ? 81 : 25;
    const cost = units * curve(C.fttpUnit, yr(s)) + blockTiles * 1500;
    const lock = era(2001) || (!co?.olt ? `Install an OLT at ${co?.name || 'the CO'} first` : null) || (n.type === 'cab' && feed?.media !== 'fiber' ? 'Needs a fiber feeder' : null);
    opt('fttp', `Build fiber-to-the-premises (${units} homes)`, cost, `Rip and replace over ${FTTP_MONTHS} months (cost spread monthly). Copper keeps running — and costing — until you retire it.`, lock);
  } else {
    const units = unitsInBlock(s, n);
    if (!f.ontBatt) opt('ontbatt', 'ONT battery backup for this area', units * ONT_BATT_UNIT, 'Fiber phones die when the power does — unless the ONT has a battery.');
    if (f.progress >= 1 && !f.retired) opt('retire', 'Retire the copper here', units * RETIRE_UNIT, 'Stop maintaining the old copper in this fiber area.');
  }
}
function copperOpts(s, n, opt) {
  const units = unitsAt(s, n, (b) => b.svc.tech !== 'fttp');
  const age = Math.round(yr(s) - n.copperBuilt);
  if (units > 0 && age > 15) opt('rehab', `Recable aging copper (${age} yrs, ${units} lines)`, units * REHAB_UNIT, 'Fresh copper: fewer trouble tickets and lower maintenance. Or… just build fiber.');
}

export function applyUpgrade(s, ent, key) {
  const o = upgradeOptions(s, ent).find((x) => x.key === key);
  if (!o) return no('Not available');
  if (!o.ok) return o;
  if (key === 'demolish') return demolish(s, ent);
  const x = ent.x ?? nodeById(s, ent.a).x, y = ent.y ?? nodeById(s, ent.a).y;
  spend(s, o.cost, x, y);
  const Y = yr(s);
  const n = ent;
  switch (key) {
    case 't1': case 't3': n.media = key; break;
    case 'fiber': n.media = 'fiber'; n.optics = opticsFor(Y); n.coils = false; break;
    case 'optics': n.optics = opticsFor(Y); break;
    case 'pairs': n.pairs += PAIR_STEP; break;
    case 'coils': n.coils = true; break;
    case 'bury': n.buried = true; break;
    case 'sw-digital': n.sw = 'digital'; break;
    case 'sw-soft': n.sw = 'soft'; break;
    case 'ports': n.ports += PORT_STEP; break;
    case 'power': n.power++; break;
    case 'modems': n.modems += MODEM_STEP; break;
    case 'dslam': n.dslam = true; break;
    case 'olt': n.olt = PON_ORDER[n.olt ? PON_ORDER.indexOf(n.olt) + 1 : 0]; break;
    case 'gen': n.gen = true; break;
    case 'hardened': n.hardened = true; break;
    case 'sealed': n.sealed = true; break;
    case 'battery': n.battery = true; break;
    case 'eew': n.eew = true; s.cash += 60000; s.news.push({ m: s.month, t: `${n.name} now hosts ShakeAlert sensors. The state sends a $60k grant.`, k: 'good' }); break;
    case 'adsl': n.dsl = 'adsl'; break;
    case 'vdsl': n.dsl = 'vdsl'; break;
    case 'to-cab': n.type = 'cab'; Object.assign(n, { dsl: null, battery: false, hardened: false, sealed: false }); n.name = nodeName(s, 'cab'); for (const l of linksOf(s, n)) l.kind = linkKind(nodeById(s, l.a), nodeById(s, l.b)); break;
    case 'fttp': {
      // the quoted cost was the whole build; refund it and spend it monthly instead
      s.cash += o.cost;
      s.capexThisMonth -= o.cost;
      s.capexTotal -= o.cost;
      if (s.reg.decree && inRect(s.reg.decree.rect, x, y)) s.reg.decree.spent -= o.cost;
      n.fttp = { start: s.month, progress: 0, months: FTTP_MONTHS, cost: o.cost, spent: 0, ontBatt: false, retired: false };
      break;
    }
    case 'ontbatt': n.fttp.ontBatt = true; break;
    case 'retire': n.fttp.retired = true; break;
    case 'rehab': n.copperBuilt = Y; break;
    case 'up-t1': case 'up-t3': n.uplink = key.slice(3); break;
    case 'up-fiber': n.uplink = 'fiber'; n.optics = opticsFor(Y); break;
    case 'up-optics': n.optics = opticsFor(Y); break;
    case 'meetme': case 'ix': case 'cdn': n[key] = true; break;
    default: return no('Unknown upgrade');
  }
  return { ok: true, cost: o.cost };
}

export function demolish(s, ent) {
  if (ent.a != null) {
    s.links = s.links.filter((l) => l !== ent);
    s._.linkById.delete(ent.id);
    s.cash -= 1000;
    return { ok: true };
  }
  if (!['co', 'cab', 'ext'].includes(ent.type)) return no('You can’t demolish that');
  for (const l of linksOf(s, ent)) s._.linkById.delete(l.id);
  s.links = s.links.filter((l) => l.a !== ent.id && l.b !== ent.id);
  s.nodes = s.nodes.filter((n) => n !== ent);
  s._.nodeById.delete(ent.id);
  s.cash -= 5000;
  return { ok: true };
}

// ------------------------------------------------------------------ money levers

export function creditLimit(s) {
  if (s.mode === 'bondholder') return 0;
  const h = s.history.revenue.slice(-12);
  const avg = h.length ? h.reduce((a, b) => a + b, 0) / h.length : 30000;
  const owed = s.loans.filter((l) => l.kind !== 'bond').reduce((t, l) => t + l.principal, 0);
  return Math.max(0, 1_000_000 + avg * 30 - owed);
}
export const loanRate = (s) => curve(C.interest, yr(s)) + 0.015;
export function borrow(s, amount = LOAN_STEP) {
  if (s.mode === 'bondholder') return no('Bondholders forbid new borrowing');
  if (amount > creditLimit(s)) return no('Over your credit limit');
  s.loans.push({ id: s.nextLoanId++, kind: 'bank', principal: amount, rate: loanRate(s), taken: s.month });
  s.cash += amount;
  return { ok: true };
}
export function repay(s, amount = LOAN_STEP) {
  const bank = s.loans.filter((l) => l.kind !== 'bond').sort((a, b) => b.rate - a.rate);
  let left = Math.min(amount, Math.max(0, s.cash));
  if (left <= 0 || !bank.length) return no('Nothing to repay (or no cash)');
  for (const L of bank) {
    const p = Math.min(L.principal, left);
    L.principal -= p; left -= p; s.cash -= p;
    if (left <= 0) break;
  }
  s.loans = s.loans.filter((l) => l.principal > 0.5);
  return { ok: true };
}
export function payBonds(s, amount) {
  const bonds = s.loans.filter((l) => l.kind === 'bond');
  let left = Math.min(amount, Math.max(0, s.cash));
  for (const L of bonds) { const p = Math.min(L.principal, left); L.principal -= p; left -= p; s.cash -= p; }
  return { ok: true };
}
export function setPrice(s, which, v) { s.prices[which] = clamp(Math.round(v * 100) / 100, 0.8, 1.4); }
export function setAds(s, v) { s.adBudget = clamp(Math.round(v / 1000) * 1000, 0, 150000); }

// ------------------------------------------------------------------ dialogs

export function resolveDialog(s, optIndex) {
  const d = s.dialogs.shift();
  if (!d) return;
  const o = d.options[optIndex] || d.options[0];
  const r = s.reg;
  const a = o.args || {};
  switch (o.act) {
    case 'decree':
      r.decree = { amount: a.amount, spent: 0, due: s.month + REG.decreeMonths, rect: a.rect };
      r.heat = 0;
      s.news.push({ m: s.month, t: `Consent decree signed: invest ${money(a.amount)} in the highlighted area within ${REG.decreeMonths} months.`, k: 'warn' });
      break;
    case 'fine':
      s.cash -= a.fine;
      r.finesPaid += a.fine;
      r.strikes++;
      r.lastStrike = s.month;
      r.heat *= 0.3;
      s.news.push({ m: s.month, t: `Paid a ${money(a.fine)} fine. Strike ${r.strikes} of 3.`, k: 'bad' });
      checkFranchise(s);
      break;
    case 'bond-rescue': {
      const hole = Math.max(0, -s.cash);
      const settle = d.kind === 'franchise' ? 500000 : 0;
      const principal = hole + BOND.cushion + settle;
      s.loans.push({ id: s.nextLoanId++, kind: 'bond', principal, rate: BOND.rate, taken: s.month });
      s.cash = BOND.cushion + Math.max(0, s.cash);
      s.mode = 'bondholder';
      s.insolvent = 0;
      if (d.kind === 'franchise') r.strikes = 1;
      s.bondEntries = (s.bondEntries || 0) + 1;
      s.news.push({ m: s.month, t: `The bondholders now own your capital budget: ${money(principal)} at ${(BOND.rate * 100).toFixed(0)}%. Pay them back fast.`, k: 'bad' });
      break;
    }
    case 'surrender': endGame(s, 'franchise'); break;
    case 'caf-accept': s.cafAccepted = { monthly: a.monthly, until: s.month + 84, received: 0 }; break;
    case 'refi':
      s.loans.push({ id: s.nextLoanId++, kind: 'bank', principal: a.amount, rate: curve(C.interest, yr(s)) + 0.01, taken: s.month });
      s.cash += a.amount;
      break;
    default: break;
  }
}
