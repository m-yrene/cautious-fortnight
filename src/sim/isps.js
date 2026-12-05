// Local ISPs (N16): from the online boom (1991) rival ISPs set up shop in the downtown corridor, in
// existing commercial buildings. Each is a node {type:'isp'} on its building's tile. Rival dial-up calls
// (traffic.js) terminate on their PRI lines (B-channels on our CO line ports) instead of riding the
// long-distance trunks; their modem data rides the backhaul they order from us (ISP → serving CO, T1s then
// fiber) and our trunks to the hub. They pay per channel (PRICES.rivalTrunkPerCh) and for backhaul.
// How many are in business follows G.comp.rivalIsps (events.js yearly); they close as dial-up fades.
import { ISPS, PRICES, LINK_TIERS, CABLE_COST, MODEM_KBPS, TILE_KFT, curveAt } from '../config.js';
import { coOf, bCenter, nodeCenter, linkLenKft } from './network.js';
import { nodeAccess, serviceTile } from './plant.js';
import { streetPathTiles } from './routing.js';
import { spend, addProject, charge } from './actions.js';
import { removeLink } from './events.js';
import { hash01 } from './economy.js';
import { simplifyPath, fmtMoney, fmtPct, clamp } from './util.js';
import { nextLinkTier, unitsFor } from './views.js';

export const ispNodes = (S) => S.state.nodes.filter(n => n.type === 'isp');

// The downtown corridor: commercial buildings closest to the old downtown core.
function pickBuilding(S) {
  const G = S.state, M = S.map;
  const taken = new Set(ispNodes(S).map(n => n.bId));
  const cx = M.coSite ? M.coSite.x : 80, cy = M.coSite ? M.coSite.y : 80;
  let best = null, bs = Infinity;
  for (const b of G.buildings) {
    if (!b.biz || taken.has(b.id) || !b.cnode) continue;
    if (S.nAt[M.idx(b.x, b.y)] >= 0) continue;
    const d = Math.abs(b.x - cx) + Math.abs(b.y - cy) + (b.wired || b.fiber ? 0 : 6) + (b.kind === 'strip' ? 3 : 0) + hash01(b.id * 31 + 7) * 6;
    if (d < bs) { bs = d; best = b; }
  }
  return best;
}
function openIsp(S) {
  const G = S.state;
  const b = pickBuilding(S);
  if (!b) return null;
  const k = G.ispSeq = (G.ispSeq || 0) + 1;
  const n = { id: G.nextId++, type: 'isp', x: b.x, y: b.y, name: ISPS.names[(k - 1) % ISPS.names.length], bId: b.id, built: G.time.year, cond: 1, dmg: 0, out: '',
    weight: 0.6 + 0.8 * hash01(k * 7919 + 13), lines: 0, want: 0, co: null, backhaul: null, needMbps: 0, askedAt: 0 };
  G.nodes.push(n);
  S.reindex(); G._rev.network++;
  S.news(`${n.name} opened a dial-up ISP downtown. Its modems will want PRI lines from your switch.`, 'comp', b.x, b.y);
  return n;
}
function closeIsp(S, n) {
  const G = S.state;
  if (n.backhaul) { const id = n.backhaul; G.projects = G.projects.filter(p => !(p.apply && p.apply.id === id)); removeLink(S, id); }
  G.nodes = G.nodes.filter(x => x !== n);
  S.reindex(); G._rev.network++; G._rev.work = (G._rev.work || 0) + 1;
  S.news(`${n.name} closed its modem racks: dial-up is fading.`, 'comp', n.x, n.y);
}

// The Central Office an ISP's PRI lines come from: the one serving its building.
function servingCO(S, n) {
  const b = S.bById.get(n.bId);
  const node = b && b.node ? S.nodeById.get(b.node) : null;
  return node ? (node.type === 'co' ? node : coOf(S, node)) : null;
}
// A Central Office was removed (actions.js demolish, after assignServing): ISPs whose office is gone move
// to the office that serves their building now (or to none). Their PRI lines are re-provisioned at the next
// month-end, and backhaul that ran to the old office is gone (they order again when they need it).
export function ispRehome(S) {
  const G = S.state;
  for (const n of ispNodes(S)) {
    if (n.co != null && S.nodeById.get(n.co)) continue;
    const co = servingCO(S, n);
    n.co = co ? co.id : null; n.lines = 0;
    const l = n.backhaul ? S.linkById.get(n.backhaul) : null;
    if (n.backhaul && (!l || !S.nodeById.get(l.b))) { if (l) removeLink(S, l.id); n.backhaul = null; }
    if (!n.backhaul) n.askedAt = 0;
    G._rev.network++;
  }
}

// Monthly (called from economy.monthly right after rev.isps is computed): open/close ISPs, size their PRI
// lines from last month's rival dial-up peak, take CO ports, book revenue (replaces rev.isps' per-Erlang
// estimate), and order backhaul when their modem data outgrows their own leased lines.
export function ispMonthly(S, rev) {
  const G = S.state, y = G.time.year;
  if (y < ISPS.year) return;
  const target = G.comp.rivalIsps || 0;
  let isps = ispNodes(S);
  while (isps.length < target) { const n = openIsp(S); if (!n) break; isps.push(n); }
  if (isps.length > target) {
    isps.sort((a, b) => a.weight - b.weight);
    while (isps.length > target) closeIsp(S, isps.shift());
  }
  if (!isps.length) return;
  const E = Math.max(G._rivalDialPeakNow || 0, G._rivalDialPeak || 0);
  const wsum = isps.reduce((a, n) => a + n.weight, 0) || 1;
  const kbps = curveAt(MODEM_KBPS, y);
  let ch = 0, bh = 0;
  for (const n of isps) {
    const co = servingCO(S, n);
    const Ei = E * n.weight / wsum;
    n.want = Math.ceil((Ei * ISPS.headroom + ISPS.spare) / ISPS.priChannels) * ISPS.priChannels;
    n.co = co ? co.id : null;
    n.needMbps = Ei * kbps / 1000;
    if (!co || co.constructing) { n.lines = 0; continue; }
    // PRI channels take line ports; homes and businesses were connected first this month
    const room = co.ports - (co._portLines || 0);
    const lines = Math.max(0, Math.min(n.want, room));
    if (lines < n.want) co._portsFull = true;
    co._portLines = (co._portLines || 0) + lines;
    n.lines = lines; ch += lines;
    const l = n.backhaul ? S.linkById.get(n.backhaul) : null;
    if (l && !l.constructing && !l.dmg) bh += LINK_TIERS[l.tier].medium === 'fiber' ? ISPS.backhaulFiber * l.units : ISPS.backhaulPerT1 * l.units;
    // their own leased lines can't carry the modem data any more: they order backhaul from us
    if (!n.backhaul && n.needMbps > ISPS.ownMbps && y - (n.askedAt || 0) > 1.5) {
      n.askedAt = y;
      const est = S.estimate('ispBackhaul', { id: n.id });
      if (G.rules.autoTrunks === 'auto' && S.act('ispBackhaul', { id: n.id }).ok) S.news(`Engineering built backhaul for ${n.name} (${fmtMoney(est.cost || 0)}).`, 'auto', n.x, n.y);
      else if (est.ok || est.cost) S.alert({ kind: 'isp', title: `${n.name} Orders Backhaul`, text: `${n.name}'s modem banks push ${n.needMbps.toFixed(1)} Mbit/s at the busy hour, more than its own leased lines carry. It wants a circuit from its building to ${co.name}. You earn monthly revenue for carrying it.`, terms: ['Backhaul', 'T1'], focus: { x: n.x, y: n.y }, nodeId: n.id, choices: [{ key: 'fix', label: `Build it: ${est.msg} (${fmtMoney(est.cost || 0)})`, action: 'ispBackhaul', args: { id: n.id } }, { key: 'ok', label: 'Decline' }] });
    }
  }
  const hub = G.nodes.find(n => n.type === 'hub');
  rev.isps = ch * PRICES.rivalTrunkPerCh + (hub && hub.meetMe ? (G._rivalMbPeak || 0) * curveAt(PRICES.transitPerMbps, y) : 0);
  if (bh) rev.ispBackhaul = bh;
  G._ispLines = ch;
}

// Per traffic step: the live ISPs and how their calls reach them. Returns [] before the ISP era.
export function ispTraffic(S) {
  const G = S.state;
  const out = [];
  let wsum = 0;
  for (const n of G.nodes) if (n.type === 'isp' && n.co != null) {
    const co = S.nodeById.get(n.co);
    if (!co || co.constructing) continue;
    out.push({ n, co, share: n.weight, E: 0, block: 0 });
    wsum += n.weight;
  }
  for (const o of out) o.share /= wsum || 1;
  return out;
}

// ---------- backhaul order: act('ispBackhaul', {id}) ----------
function backhaulTier(y, need) {
  if (y >= 2003 && need > 120) return { tier: 'ge10', units: 1 };
  if (y >= 1990 && need > 30) return { tier: 'oc3', units: Math.min(LINK_TIERS.oc3.maxUnits, Math.max(1, Math.ceil(need * 1.4 / 155))) };
  if (y >= 1986 && need > 12) return { tier: 't3', units: Math.min(LINK_TIERS.t3.maxUnits, Math.max(1, Math.ceil(need * 1.4 / 45))) };
  return { tier: 't1', units: clamp(Math.ceil(need * 1.4 / 1.5), 1, LINK_TIERS.t1.maxUnits) };
}
export function ispBackhaul(S, { id }, dry) {
  const G = S.state, M = S.map, n = S.nodeById.get(id);
  if (!n || n.type !== 'isp') return { ok: false, cost: 0, msg: 'Pick a local ISP' };
  if (n.backhaul) return { ok: false, cost: 0, msg: 'That ISP already has backhaul' };
  const co = n.co != null ? S.nodeById.get(n.co) : null;
  if (!co) return { ok: false, cost: 0, msg: 'The ISP is not in any Central Office area yet' };
  const b = S.bById.get(n.bId);
  const st = b ? serviceTile(S, b) : null, a = nodeAccess(S, co);
  let pts;
  const sp = st ? streetPathTiles(S, M.idx(st[0], st[1]), M.idx(a[0], a[1]), 12000) : null;
  const bc = b ? bCenter(b) : [n.x, n.y], cc = nodeCenter(co);
  pts = sp ? [[Math.round(bc[0]), Math.round(bc[1])], ...sp.map(i => [i % M.W, (i / M.W) | 0]), [Math.round(cc[0]), Math.round(cc[1])]] : [[n.x, n.y], [Math.round(cc[0]), Math.round(cc[1])]];
  const path = simplifyPath(pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]));
  const { tier, units } = backhaulTier(G.time.year, Math.max(n.needMbps || 0, 1));
  const T = LINK_TIERS[tier];
  const ug = G.rules.buildStyle === 'underground';
  const lenKft = linkLenKft(path);
  const c = CABLE_COST[T.medium];
  const cost = Math.round(lenKft * (ug ? c.ugPerKft : c.aerialPerKft) + T.unitCost * units);
  const e = charge(S, cost, dry); if (e) return e;
  const msg = `${T.label} × ${units} to ${co.name}, ${lenKft.toFixed(1)} kft`;
  if (dry) return { ok: true, cost, msg, path };
  const l = { id: G.nextId++, a: n.id, b: co.id, path, tier, units, medium: T.medium, ug, built: G.time.year, constructing: true, progress: 0, cond: 1, dmg: 0, lenKft };
  G.links.push(l); n.backhaul = l.id;
  spend(S, cost);
  addProject(S, { label: `Backhaul for ${n.name}`, dur: 0.02 + lenKft * (ug ? 0.012 : 0.004), apply: { t: 'link', id: l.id }, x: n.x, y: n.y });
  S.reindex(); G._rev.network++;
  return { ok: true, cost, msg: `Backhaul for ${n.name}: ${msg}`, id: l.id };
}

// Inspector panel for an ISP node (views.inspect delegates here).
export function ispInspect(S, n) {
  const G = S.state;
  const co = n.co != null ? S.nodeById.get(n.co) : null;
  const l = n.backhaul ? S.linkById.get(n.backhaul) : null;
  const rows = [
    ['Business', 'Dial-up Internet provider (rival ISP)'],
    ['Served by', co ? co.name : 'No Central Office yet', co ? '' : 'bad'],
    ['PRI lines', `${n.lines} of ${n.want} channels (${Math.ceil(n.lines / ISPS.priChannels)} PRIs)`, n.lines < n.want ? 'bad' : ''],
    ['Busy-hour modem calls', `${(n._E || 0).toFixed(0)} Erlangs`],
    ['Calls blocked at its lines', fmtPct(n._block || 0, 1), (n._block || 0) > 0.01 ? 'bad' : ''],
    ['Modem data (busy hour)', `${(n.needMbps || 0).toFixed(1)} Mbit/s`],
    ['Backhaul', l ? `${LINK_TIERS[l.tier].label} × ${l.units}${l.constructing ? ' (under construction)' : ` · ${fmtPct(l._load ? l._load.peakUtil || 0 : 0, 0)} load`}` : 'None (own leased lines)', l ? '' : (n.needMbps > ISPS.ownMbps ? 'warn' : '')],
    ['Pays us', `${fmtMoney(n.lines * PRICES.rivalTrunkPerCh)}/mo for lines${l && !l.constructing ? ` + ${fmtMoney(LINK_TIERS[l.tier].medium === 'fiber' ? ISPS.backhaulFiber * l.units : ISPS.backhaulPerT1 * l.units)}/mo backhaul` : ''}`],
  ];
  const actions = [];
  if (!l) { const e = S.estimate('ispBackhaul', { id: n.id }); actions.push({ label: 'Build backhaul to its CO', action: 'ispBackhaul', args: { id: n.id }, cost: e.cost || 0, enabled: !!e.ok, why: e.ok ? '' : e.msg, tip: 'The ISP pays monthly for a circuit from its building to your network.' }); }
  else if (!l.constructing) {
    const nt = nextLinkTier(S, l);
    const more = Math.min(LINK_TIERS[l.tier].maxUnits, l.units + Math.max(1, Math.ceil(l.units * 0.5)));
    if (more > l.units) { const e = S.estimate('upgradeLink', { id: l.id, tier: l.tier, units: more }); actions.push({ label: `Backhaul: ${LINK_TIERS[l.tier].label} × ${more}`, action: 'upgradeLink', args: { id: l.id, tier: l.tier, units: more }, cost: e.cost || 0, enabled: !!e.ok, why: e.ok ? '' : e.msg }); }
    if (nt) { const u = unitsFor(l.tier, l.units, nt); const e = S.estimate('upgradeLink', { id: l.id, tier: nt, units: u }); actions.push({ label: `Backhaul: ${LINK_TIERS[nt].label} × ${u}`, action: 'upgradeLink', args: { id: l.id, tier: nt, units: u }, cost: e.cost || 0, enabled: !!e.ok, why: e.ok ? '' : e.msg }); }
  }
  return { title: n.name, subtitle: `Local ISP · since ${Math.floor(n.built)}`, rows, bars: [{ label: 'Lines', value: n.want ? n.lines / n.want : 1, text: `${n.lines}/${n.want}` }], actions, interior: false, terms: ['Backhaul', 'T1'], focus: { x: n.x, y: n.y } };
}
