// Read-only views for the UI: inspector, HUD summary, menus, reports, layer colours, scoring.
import {
  BUILDING_KINDS, SWITCHES, SWITCH_ORDER, POWER_TIERS, CABINETS, LINK_TIERS, LINK_TIER_ORDER, PON, PON_ORDER, ACCESS,
  RULE_DEFS, PALETTE, GRADES, gradeFor, curveAt, curveAtLog, DEMAND, TIMELINE, HAZARD, REGULATION, COSTS, CO_COST,
} from '../config.js';
import { fmtMoney, fmtNum, fmtMbps, fmtPct, fmtAvail, yearToDate, inRect, MONTHS } from './util.js';
import { coOf, bbCapability, isLive } from './network.js';
import { creditLimitOf } from './economy.js';
import { adslYear } from './actions.js';
import { isPowered } from './events.js';
import { ispInspect } from './isps.js';

const STREETS = ['Orange', 'Lemon', 'Jacaranda', 'Sepulveda', 'Mesa', 'Palm', 'Mission', 'Arroyo', 'Citrus', 'Olive', 'Pacific', 'Vista', 'Canyon', 'Sunset', 'Rancho', 'Valencia', 'Magnolia', 'Laurel', 'Cypress', 'Del Mar'];
const SUFFIX = ['Ave', 'St', 'Blvd', 'Dr', 'Way', 'Ln', 'Ct', 'Pl'];
function address(b) {
  const s = STREETS[(b.y * 7 + Math.floor(b.x / 20) * 3) % STREETS.length];
  const suf = SUFFIX[(b.y + b.x * 3) % SUFFIX.length];
  return `${100 + b.x * 20 + (b.y % 2) * 2} ${s} ${suf}`;
}

// "Orange Ave & Mesa St"-style landmark for a tile, from the arterial grid around it
export function nearPlace(x, y) {
  const ew = STREETS[(Math.round(y / 10) * 7 + 3) % STREETS.length], ns = STREETS[(Math.round(x / 10) * 3 + 11) % STREETS.length];
  return ns === ew ? `${ns} Ave` : `${ns} Ave & ${ew} Blvd`;
}

function act(S, label, action, args, tip) {
  const e = S.estimate(action, args);
  return { label, action, args, cost: e.cost || 0, enabled: !!e.ok, why: e.ok ? (e.msg || '') : e.msg, tip: tip || (e.ok ? e.msg : '') };
}
const tone = (v, warn, bad) => v >= bad ? 'bad' : v >= warn ? 'warn' : 'good';

export function nextLinkTier(S, l) {
  const y = S.state.time.year;
  // cell sites go straight from T1 bundles to fiber Ethernet (carriers skipped SONET for backhaul)
  const a = l.a != null && S.nodeById ? S.nodeById.get(l.a) : null;
  if (a && a.type === 'tower' && (l.tier === 't1' || l.tier === 't3' || l.tier === 'oc3' || l.tier === 'oc12') && y >= 2003) return 'ge10';
  const i = LINK_TIER_ORDER.indexOf(l.tier);
  for (let j = i + 1; j < LINK_TIER_ORDER.length; j++) {
    const t = LINK_TIERS[LINK_TIER_ORDER[j]];
    if (t.year <= y && LINK_TIER_ORDER[j] !== 'pairs') return LINK_TIER_ORDER[j];
  }
  return null;
}

// units of `tier` needed to carry at least `factor` × the current capacity
export function unitsFor(cur, units, tier, factor = 1.25) {
  const C = LINK_TIERS[cur], T = LINK_TIERS[tier];
  const needMb = (C.mbps || 0) * units * factor, needCh = C.ch * units * factor;
  const u = Math.max(1, Math.ceil(needMb / Math.max(0.001, T.mbps)), T.mbps ? 1 : Math.ceil(needCh / T.ch), Math.ceil(needCh / T.ch));
  return Math.min(T.maxUnits, u);
}

function linkActions(S, l, prefix = '') {
  const T = LINK_TIERS[l.tier];
  const out = [];
  if (l.units < T.maxUnits) out.push(act(S, `${prefix}+1 ${T.label}`, 'upgradeLink', { id: l.id, tier: l.tier, units: l.units + 1 }, `Add capacity: ${T.desc}`));
  const nt = nextLinkTier(S, l);
  if (nt) { const u = unitsFor(l.tier, l.units, nt); out.push(act(S, `${prefix}Upgrade to ${LINK_TIERS[nt].label}${u > 1 ? ' × ' + u : ''}`, 'upgradeLink', { id: l.id, tier: nt, units: u }, LINK_TIERS[nt].desc)); }
  if (!l.ug) out.push(act(S, `${prefix}Put underground`, 'undergroundLink', { id: l.id }, 'Undergrounding: expensive up front, but fire, wind and age mostly leave it alone.'));
  return out;
}

function linkRows(S, l) {
  const T = LINK_TIERS[l.tier];
  const ld = l._load || {};
  const rows = [
    ['Type', `${T.label} × ${l.units}`],
    ['Capacity', T.mbps ? `${T.ch * l.units} circuits · ${fmtMbps(T.mbps * l.units)}` : `${T.ch * l.units} pairs`],
    ['Cable', `${l.lenKft.toFixed(1)} kft ${l.medium}, ${l.ug ? 'underground' : 'aerial'}`],
    ['Condition', fmtPct(l.cond ?? 1, 0), tone(1 - (l.cond ?? 1), 0.4, 0.7)],
    ['Busy-hour load', `${fmtPct(Math.max(ld.peakUtil || 0, ld.voiceUtil || 0), 0)}`, tone(ld.peakUtil || 0, 0.8, 1)],
    ['Blocking (peak)', fmtPct(ld.peakBlock || 0, 2), tone(ld.peakBlock || 0, 0.005, 0.02)],
  ];
  if (l.constructing) rows.unshift(['Status', `Under construction ${Math.round((l.progress || 0) * 100)}%`, 'warn']);
  if (l.dmg > 0) rows.unshift(['Status', `${l.dmgCause || 'Damaged'} — repair in progress`, 'bad']);
  return rows;
}

export function inspect(S, t) {
  const G = S.state, y = G.time.year;
  if (!t) return null;
  if (t.type === 'building') {
    const b = S.bById.get(t.id);
    if (!b) return null;
    const def = BUILDING_KINDS[b.kind];
    const n = b.node ? S.nodeById.get(b.node) : null;
    const rows = [];
    if (b.constructing) rows.push(['Status', 'Under construction', 'warn']);
    if (b.out) rows.push(['Status', `OUT: ${b.out}`, 'bad']);
    rows.push(['Units', String(b.units)]);
    rows.push(['Our phone lines', `${b.lines}${b.want ? ' of ' + b.want + ' wanted' : ''}`]);
    if (b.waiting) rows.push(['Waiting for service', `${b.waiting} (${b.waitMo} mo)`, 'bad']);
    if (b.lost) rows.push(['Lost to competitors', String(b.lost), 'warn']);
    if (b.clec) rows.push(['Leased to CLECs (LLU)', String(b.clec)]);
    if (b.dial) rows.push(['Dial-up users', String(b.dial)]);
    if (y >= 1998.9 || b.bb) rows.push(['Broadband', b.bb ? `${b.bb} subs · ${techLabel(b.bbTech)} ${fmtMbps(b.bbMbps)}` : (b.bbTech !== 'none' ? `Available: ${techLabel(b.bbTech)} ${fmtMbps(b.bbMbps)}` : 'Not available from us'), b.bbTech === 'none' && y > 2001 ? 'warn' : '']);
    rows.push(['Served by', n ? n.name : 'Nobody (outside any serving area)', n ? '' : 'bad']);
    const wjob = G.projects.find(p => p.kind === 'wire' && p.steps.some(s => s[0] === 1 && s[1] === b.id));
    if (!b.constructing) rows.push(['Drop wire', b.fiber ? 'Fiber drop' : b.wired ? (b.ug ? 'Wired (underground drop)' : 'Wired (aerial drop)') : wjob ? `Crew scheduled (${Math.round(wjob.progress * 100)}%)` : 'Not wired yet: use Wire Homes', b.wired || b.fiber ? '' : wjob ? 'warn' : 'bad']);
    if (n && !b.fiber) rows.push(['Loop length', `${b.loopKft.toFixed(1)} kft (reach ${b.reach.toFixed(0)} kft)`, b.voiceQ < 1 ? (b.voiceQ <= 0 ? 'bad' : 'warn') : '']);
    if (b.coiled) rows.push(['Load coils', 'Yes: voice reaches, DSL can\'t', 'warn']);
    if (b.fiber) rows.push(['Fiber', `Yes${b.ontBatt ? ' · ONT battery' : ' · no ONT battery'}`, b.ontBatt ? 'good' : 'warn']);
    if (!b.fiber && b.cnode) rows.push(['Copper condition', fmtPct(b.copperCond, 0), tone(1 - b.copperCond, 0.4, 0.6)]);
    rows.push(['Drop', b.ug ? 'Underground' : 'Aerial']);
    rows.push(['Satisfaction', fmtPct(b.sat, 0), tone(1 - b.sat, 0.25, 0.5)]);
    if (b.complaints > 0.05) rows.push(['Complaints', `${b.complaints.toFixed(1)}/mo — ${b.cause}`, 'bad']);
    if (b.usf) rows.push(['USF', `Subsidized rural line${b._usfShort ? ' — below promised speed!' : ''}`, b._usfShort ? 'bad' : 'good']);
    const actions = [];
    if (!b.wired && !b.fiber && !b.constructing && !wjob) actions.push(act(S, 'Wire this building', 'wire', { ids: [b.id] }, 'A line crew strings street cable from your network and drops a wire to it.'));
    if (!b.ug) actions.push(act(S, 'Underground this drop', 'brush', { rect: { x0: b.x, y0: b.y, x1: b.x, y1: b.y }, order: 'underground' }));
    if (b.fiber && !b.ontBatt) actions.push(act(S, 'Add ONT battery backup', 'brush', { rect: { x0: b.x, y0: b.y, x1: b.x, y1: b.y }, order: 'ontBattery' }));
    return { title: def.label, subtitle: `${address(b)} · built ${Math.floor(b.built)}`, rows, bars: [{ label: 'Satisfaction', value: b.sat, text: fmtPct(b.sat, 0) }], actions, interior: false, terms: b.coiled ? ['Load Coils'] : b.fiber ? ['FTTP'] : [], focus: { x: b.x, y: b.y }, nodeId: b.node };
  }
  if (t.type === 'link') {
    const l = S.linkById.get(t.id);
    if (!l) return null;
    const a = S.nodeById.get(l.a), b = S.nodeById.get(l.b);
    const actions = linkActions(S, l);
    actions.push(act(S, 'Remove cable', 'demolish', { id: l.id }));
    return { title: `${LINK_TIERS[l.tier].label} cable`, subtitle: `${a ? a.name : '?'} → ${b ? b.name : '?'}`, rows: linkRows(S, l), bars: [{ label: 'Load', value: Math.min(1, l._load ? l._load.peakUtil || 0 : 0), text: fmtPct(l._load ? l._load.peakUtil || 0 : 0, 0) }], actions, interior: false, terms: termsForTier(l.tier) };
  }
  const n = S.nodeById.get(t.id);
  if (!n) return null;
  const ld = n._load || {};
  const rows = [], actions = [], bars = [], terms = [];
  if (n.constructing) rows.push(['Status', `Under construction ${Math.round((n.progress || 0) * 100)}%`, 'warn']);
  if (n.out) rows.push(['Status', `OUT: ${n.out}`, 'bad']);
  else if (n.onBattery) rows.push(['Status', 'Grid down — running on battery', 'warn']);
  const projects = G.projects.filter(p => p.apply && p.apply.id === n.id && p.apply.t !== 'node');
  for (const p of projects) rows.push(['In progress', `${p.label} ${Math.round(p.progress * 100)}%`, 'warn']);
  const uplink = n.link ? S.linkById.get(n.link) : null;
  if (n.type === 'co') {
    const sw = SWITCHES[n.sw];
    const used = n._portLines || 0;
    rows.push(['Switch', sw.label]);
    rows.push(['Line ports', `${used} / ${n.ports} used`, tone(used / n.ports, 0.85, 0.98)]);
    rows.push(['Switch load (busy hour)', fmtPct(ld.voiceUtil || 0, 0), tone(ld.voiceUtil || 0, 0.7, 0.9)]);
    rows.push(['Calls blocked (peak)', fmtPct(ld.peakBlock || 0, 2), tone(ld.peakBlock || 0, 0.005, 0.02)]);
    rows.push(['Voice reach', `${POWER_TIERS[n.powerTier || 0].reachKft} kft (${POWER_TIERS[n.powerTier || 0].label})`]);
    rows.push(['Backup power', `${n.batteryHrs || 0} h battery${n.generator ? ' + generator' : ''}`, n.generator ? 'good' : (n.batteryHrs || 0) < 4 ? 'bad' : 'warn']);
    rows.push(['Seismic bracing', n.seismic ? 'Yes' : 'No', n.seismic ? 'good' : 'warn']);
    rows.push(['Copper plant', fmtPct(n.plantCond ?? 1, 0), tone(1 - (n.plantCond ?? 1), 0.4, 0.65)]);
    if (n.modems || y >= 1991) rows.push(['Modem bank', `${n.modems || 0} modems${n.modems ? ` · ${fmtPct(n._bModem || 0, 1)} busy` : ''}`, (n._bModem || 0) > 0.02 ? 'bad' : '']);
    if (n.dslPorts || y >= adslYear(G)) rows.push(['DSL ports', `${n._dslUse || 0} / ${n.dslPorts || 0} ${n.dslTech === 'adsl2' ? 'ADSL2+' : 'ADSL'}`, tone((n._dslUse || 0) / Math.max(1, n.dslPorts || 0), 0.85, 0.99)]);
    if (n.olt) rows.push(['OLT', `${PON[n.olt.tech].label} · ${n.olt.ports} ports`]);
    if (n.colo || y >= 1996) rows.push(['Colocation cages', String(n.colo || 0)]);
    if (n.coils) rows.push(['Load coils', 'On long loops', 'warn']);
    if (uplink) { rows.push(['Trunk', `${LINK_TIERS[uplink.tier].label} × ${uplink.units} · ${fmtPct(uplink._load ? uplink._load.peakUtil || 0 : 0, 0)} load`, tone(uplink._load ? uplink._load.peakUtil || 0 : 0, 0.8, 1)]); }
    bars.push({ label: 'Ports', value: used / n.ports, text: `${used}/${n.ports}` });
    bars.push({ label: 'Switch', value: Math.min(1, ld.voiceUtil || 0), text: fmtPct(ld.voiceUtil || 0, 0) });
    actions.push(act(S, '+100 line ports', 'upgradeNode', { id: n.id, what: 'ports', arg: 1 }));
    actions.push(act(S, '+500 line ports', 'upgradeNode', { id: n.id, what: 'ports', arg: 5 }));
    const nx = SWITCH_ORDER[SWITCH_ORDER.indexOf(n.sw) + 1];
    if (nx) actions.push(act(S, `Replace switch: ${SWITCHES[nx].label}`, 'upgradeNode', { id: n.id, what: 'switch' }, 'More paths per port, cheaper upkeep.'));
    if ((n.powerTier || 0) < POWER_TIERS.length - 1) actions.push(act(S, `Boost loop power (${POWER_TIERS[(n.powerTier || 0) + 1].reachKft} kft)`, 'upgradeNode', { id: n.id, what: 'power' }, 'Push the voltage further: longer loops without cabinets.'));
    actions.push(act(S, '+4 h batteries', 'upgradeNode', { id: n.id, what: 'battery' }));
    if (!n.generator) actions.push(act(S, 'Install generator', 'upgradeNode', { id: n.id, what: 'generator' }));
    if (!n.seismic) actions.push(act(S, 'Seismic retrofit', 'upgradeNode', { id: n.id, what: 'seismic' }));
    if (y >= 1991) actions.push(act(S, '+48 modems (our ISP)', 'upgradeNode', { id: n.id, what: 'modems', arg: 48 }, 'Modem Bank: answer dial-up calls for your own ISP.'));
    if (y >= adslYear(G)) actions.push(act(S, '+48 DSL ports', 'upgradeNode', { id: n.id, what: 'dsl', arg: 48 }, 'DSL: copper cables have so much space above 3.4 kHz… right?'));
    if (n.dslPorts && n.dslTech !== 'adsl2' && y >= ACCESS.adsl2.year) actions.push(act(S, 'Upgrade DSL to ADSL2+', 'upgradeNode', { id: n.id, what: 'dsl2' }));
    if (y >= PON.bpon.year) {
      if (n.olt) actions.push(act(S, `+4 ${PON[n.olt.tech].label} OLT ports`, 'upgradeNode', { id: n.id, what: 'olt', arg: n.olt.tech }));
      const cur = n.olt ? PON_ORDER.indexOf(n.olt.tech) : -1;
      for (let i = cur + 1; i < PON_ORDER.length; i++) if (PON[PON_ORDER[i]].year <= y) { actions.push(act(S, `${n.olt ? 'Upgrade' : 'Install'} ${PON[PON_ORDER[i]].label} OLT`, 'upgradeNode', { id: n.id, what: 'olt', arg: PON_ORDER[i] })); terms.push(PON_ORDER[i] === 'bpon' ? 'BPON' : PON_ORDER[i] === 'gpon' ? 'GPON' : PON_ORDER[i] === 'xgs' ? 'XGS-PON' : 'NG-PON2'); }
    }
    if (y >= 1996) actions.push(act(S, '+1 colocation cage', 'upgradeNode', { id: n.id, what: 'colo' }, 'LLU: competitors rent cage space in your CO.'));
    if (y >= 2016 && !n.shake) actions.push(act(S, 'Host ShakeAlert sensors', 'upgradeNode', { id: n.id, what: 'shake' }));
    actions.push(act(S, n.coils ? 'Pull load coils' : 'Load-coil long loops', 'upgradeNode', { id: n.id, what: 'coils', arg: !n.coils }, 'Load Coils: extend reach by blocking high-frequency noise.'));
    if (uplink) for (const a of linkActions(S, uplink, 'Trunk: ')) actions.push(a);
    terms.push('Central Office', 'Busy Hour');
    if (n.tracts && n.tracts.length) rows.push(['Added tracts', String(n.tracts.length)]);
    return { title: n.name, subtitle: `Central Office · since ${Math.floor(n.built)}`, rows, bars, actions, interior: true, terms, focus: { x: n.x, y: n.y }, rect: n.rect, tracts: n.tracts || [] };
  }
  if (n.type === 'cab') {
    const def = CABINETS[n.kind];
    const served = G.buildings.filter(b => b.node === n.id);
    const units = served.reduce((a, b) => a + b.lines, 0);
    const maxLoop = served.reduce((a, b) => Math.max(a, b.loopKft || 0), 0);
    rows.push(['Type', def.label]);
    rows.push(['Lines served', `${n._lineUse ?? units}${n.kind !== 'fdh' ? ' / ' + capLines(S, n) : ''}`, n.kind !== 'fdh' ? tone((n._lineUse ?? units) / Math.max(1, capLines(S, n)), 0.85, 0.99) : '']);
    rows.push(['Longest loop', `${maxLoop.toFixed(1)} kft`]);
    if (def.powered) rows.push(['Backup power', `${n.batteryHrs || 0} h battery`, (n.batteryHrs || 0) >= 8 ? 'good' : (n.batteryHrs || 0) >= 4 ? 'warn' : 'bad']);
    if (n.kind === 'dlc' || n.kind === 'fttn') rows.push(['DSL ports', `${n._dslUse || 0} / ${n.dslPorts || 0}`, tone((n._dslUse || 0) / Math.max(1, n.dslPorts || 0), 0.85, 0.99)]);
    if (n.kind === 'fdh') {
      const pt = PON[n.ponTech || 'bpon'];
      const subs = n._ponSubs || 0;
      rows.push(['PON', `${pt.label} · ${subs} subscribers`]);
      rows.push(['PON load (busy hour)', fmtPct(ld.peakUtil || 0, 0), tone(ld.peakUtil || 0, 0.7, 0.95)]);
      const cut = served.length, area = G.buildings.filter(b => b.fnode === n.id).length;
      rows.push(['Cut over to fiber', `${cut} of ${area} buildings`]);
    }
    if (n.coils) rows.push(['Load coils', 'On long loops — DSL blocked', 'warn']);
    if (n.kind === 'fttn' && n.vectoring) rows.push(['Vectoring', 'On']);
    rows.push(['Plant condition', fmtPct(n.plantCond ?? 1, 0), tone(1 - (n.plantCond ?? 1), 0.4, 0.65)]);
    if (uplink) for (const r of linkRows(S, uplink).map(r => ['Feeder ' + r[0].toLowerCase(), r[1], r[2]])) rows.push(r);
    if (n.kind === 'sai') actions.push(act(S, 'Convert to Digital Loop Carrier', 'upgradeNode', { id: n.id, what: 'convert', arg: 'dlc' }, CABINETS.dlc.desc));
    if (n.kind === 'dlc' && y >= CABINETS.fttn.year) actions.push(act(S, 'Convert to FTTN node', 'upgradeNode', { id: n.id, what: 'convert', arg: 'fttn' }, CABINETS.fttn.desc));
    if (def.powered) actions.push(act(S, '+4 h batteries', 'upgradeNode', { id: n.id, what: 'battery' }));
    if ((n.kind === 'dlc' || n.kind === 'fttn') && y >= adslYear(G)) actions.push(act(S, '+48 DSL ports', 'upgradeNode', { id: n.id, what: 'dsl', arg: 48 }));
    if (n.kind === 'dlc' && n.dslPorts && n.dslTech !== 'adsl2' && y >= ACCESS.adsl2.year) actions.push(act(S, 'Upgrade DSL to ADSL2+', 'upgradeNode', { id: n.id, what: 'dsl2' }));
    if (n.kind === 'fttn' && !n.vectoring) actions.push(act(S, 'Enable vectoring', 'upgradeNode', { id: n.id, what: 'vectoring' }));
    if (n.kind === 'sai') actions.push(act(S, n.coils ? 'Pull load coils' : 'Load-coil long loops', 'upgradeNode', { id: n.id, what: 'coils', arg: !n.coils }, 'Load Coils: extend reach by blocking high-frequency noise.'));
    if (n.kind === 'fttn' || n.kind === 'dlc' || n.kind === 'sai') actions.push(act(S, 'Overbuild this area with FTTP', 'brush', { rect: n.rect, order: 'fttp' }, 'Rip and Replace: two networks for the price of one until you finish.'));
    if (uplink) for (const a of linkActions(S, uplink, 'Feeder: ')) actions.push(a);
    actions.push(act(S, 'Remove cabinet', 'demolish', { id: n.id }));
    terms.push(n.kind === 'sai' ? 'Cross-Connect Cabinet' : n.kind === 'dlc' ? 'Digital Loop Carrier' : n.kind === 'fttn' ? 'FTTN' : 'FTTP');
    bars.push({ label: 'Load', value: Math.min(1, ld.peakUtil || 0), text: fmtPct(ld.peakUtil || 0, 0) });
    return { title: n.name, subtitle: def.label, rows, bars, actions, interior: false, terms, focus: { x: n.x, y: n.y }, rect: n.rect, tracts: n.tracts || [] };
  }
  if (n.type === 'isp') return ispInspect(S, n); // local ISP (isps.js)
  if (n.type === 'hub') {
    const T = LINK_TIERS[n.ldTier];
    rows.push(['Long-distance trunks', `${T.label} × ${n.ldUnits} = ${T.ch * n.ldUnits} circuits`]);
    rows.push(['LD load (busy hour)', fmtPct(ld.voiceUtil || 0, 0), tone(ld.voiceUtil || 0, 0.75, 0.92)]);
    rows.push(['LD blocking (peak)', fmtPct(ld.peakBlock || 0, 2), tone(ld.peakBlock || 0, 0.005, 0.02)]);
    if (y >= 1991) {
      const TT = LINK_TIERS[n.transitTier];
      rows.push(['Internet transit', TT ? `${TT.label} × ${n.transitUnits} = ${fmtMbps(TT.mbps * n.transitUnits)}` : 'None', TT ? '' : 'warn']);
      rows.push(['Transit load', fmtPct(ld.dataUtil || 0, 0), tone(ld.dataUtil || 0, 0.8, 1)]);
      rows.push(['Meet-Me Room', n.meetMe ? `Open · ${G.comp.rivalIsps || 0} ISPs` : 'Not built', n.meetMe ? 'good' : '']);
    }
    if (n.ldUnits < T.maxUnits) actions.push(act(S, `+1 ${T.label} LD trunk`, 'upgradeNode', { id: n.id, what: 'ld', arg: { tier: n.ldTier, units: n.ldUnits + 1 } }, T.desc));
    const nt = nextLinkTier(S, { tier: n.ldTier });
    if (nt) { const u = unitsFor(n.ldTier, n.ldUnits, nt); actions.push(act(S, `LD trunks → ${LINK_TIERS[nt].label}${u > 1 ? ' × ' + u : ''}`, 'upgradeNode', { id: n.id, what: 'ld', arg: { tier: nt, units: u } }, LINK_TIERS[nt].desc)); }
    if (y >= 1991) {
      const tt = n.transitTier || 't1';
      const TT = LINK_TIERS[tt];
      actions.push(act(S, n.transitTier ? `+1 ${TT.label} transit` : 'Buy T1 Internet transit', 'upgradeNode', { id: n.id, what: 'transit', arg: { tier: tt, units: n.transitTier ? n.transitUnits + 1 : 1 } }));
      const nt2 = n.transitTier ? nextLinkTier(S, { tier: n.transitTier }) : null;
      if (nt2) { const u = unitsFor(n.transitTier, n.transitUnits, nt2); actions.push(act(S, `Transit → ${LINK_TIERS[nt2].label}${u > 1 ? ' × ' + u : ''}`, 'upgradeNode', { id: n.id, what: 'transit', arg: { tier: nt2, units: u } }, LINK_TIERS[nt2].desc)); }
      if (!n.meetMe) actions.push(act(S, 'Open a Meet-Me Room', 'upgradeNode', { id: n.id, what: 'meetMe' }, 'Meet-Me Room: meet me at our spot, got some memes I want to show you…'));
    }
    terms.push('Meet-Me Room', 'T1', 'T3');
    bars.push({ label: 'LD', value: Math.min(1, ld.voiceUtil || 0), text: fmtPct(ld.voiceUtil || 0, 0) });
    return { title: n.name, subtitle: 'Toll connection to the National Telco', rows, bars, actions, interior: false, terms, focus: { x: n.x, y: n.y } };
  }
  if (n.type === 'tower') {
    const l = n.backhaul ? S.linkById.get(n.backhaul) : null;
    rows.push(['Carrier tech', n.gen]);
    rows.push(['Backhaul needed', fmtMbps(n.needMbps || 1.5)]);
    if (l) { rows.push(['Backhaul', `${LINK_TIERS[l.tier].label} × ${l.units} = ${fmtMbps(LINK_TIERS[l.tier].mbps * l.units)}`, LINK_TIERS[l.tier].mbps * l.units < n.needMbps ? 'bad' : 'good']); for (const a of linkActions(S, l, 'Backhaul: ')) actions.push(a); actions.push(act(S, 'Drop backhaul contract', 'demolish', { id: n.id })); }
    else {
      rows.push(['Backhaul', n.declined ? 'Bought from a competitor' : 'None (they\'re waiting on you)', 'warn']);
      let best = null, bd = Infinity;
      for (const c of G.nodes) if (c.type === 'co' && isLive(c)) { const d = Math.abs(c.x - n.x) + Math.abs(c.y - n.y); if (d < bd) { bd = d; best = c; } }
      if (best) actions.push(act(S, `Build backhaul from ${best.name}`, 'buildLink', { a: n.id, b: best.id }));
    }
    return { title: n.name, subtitle: 'Wireless carrier cell site', rows, bars, actions, interior: false, terms: ['Backhaul'], focus: { x: n.x, y: n.y } };
  }
  return null;
}

function capLines(S, n) {
  if (n.kind === 'sai') { const l = S.linkById.get(n.link); return l ? LINK_TIERS[l.tier].ch * l.units : 0; }
  return CABINETS[n.kind].capLines;
}
function termsForTier(t) { return t === 't1' ? ['T1'] : t === 't3' ? ['T3'] : []; }
export function techLabel(t) {
  return { none: 'None', isdn: 'ISDN', adsl: 'ADSL', adsl2: 'ADSL2+', vdsl: 'VDSL2', vdslv: 'VDSL2 vectored', fttp: 'Fiber' }[t] || t;
}

// ---------- HUD ----------
export function summary(S) {
  const G = S.state, y = G.time.year;
  const d = yearToDate(y);
  const st = G.stats;
  const avail = st.attempts > 0 ? 1 - st.failures / st.attempts : 1;
  const g = gradeFor(avail);
  const lm = G.fin.lastMonth || { R: 0, C: 0 };
  const era = [...TIMELINE].reverse().find(e => e.kind === 'era' && e.y <= y);
  return {
    year: y, yearInt: d.yr, monthName: MONTHS[d.m], dateLabel: d.label, hour: G.time.hour,
    cash: G.fin.cash, debt: G.fin.debt, revMo: lm.R, costMo: lm.C, netMo: lm.R - lm.C,
    lines: G._lines || 0, waiting: G._waiting || 0, bbSubs: G._bb || 0,
    avail, availText: fmtAvail(avail), monthAvail: st.lastMonthAvail ?? 1, grade: g.label, gradeName: g.name,
    complaints: G._complaints || 0, complaintIndex: G.reg.complaintIndex || 0,
    score: (st.dataBits / 8e12) * g.mult, dataTB: st.dataBits / 8e12,
    regime: G.bond ? 'Bondholders' : G.reg.regime === 'ror' ? 'Rate-of-Return' : 'Price Cap',
    bond: G.bond ? { owed: G.bond.owed, capex: G.bond.capex } : null,
    speed: G.time.speed, paused: G.time.paused, era: era ? era.title : 'Divestiture Day', over: !!G.over,
    projects: G.projects.length, crews: G.crews, outLines: G._outLines || 0,
    alerts: G.alerts.length, mode: G.mode, strikes: G.reg.strikes, decree: G.reg.decree,
  };
}

// ---------- build menu ----------
export function buildMenu(S) {
  const G = S.state, y = G.time.year;
  const m = [];
  const add = (group, id, label, tool, extra = {}) => m.push({ group, id, label, tool, unlocked: true, cost: 0, desc: '', ...extra });
  add('Select', 'inspect', 'Inspect', 'inspect', { desc: 'Click anything to see how it\'s doing. Drag to pan.' });
  add('Build', 'co', 'Central Office', 'place', { action: 'buildCO', args: {}, cost: CO_COST, foot: 2, desc: 'The building where every phone line in the area meets the switch. Comes with a trunk to the network.' });
  for (const k of ['sai', 'dlc', 'fttn', 'fdh']) {
    const c = CABINETS[k];
    const yr = k === 'fdh' ? 2001 : c.year;
    add('Build', k, c.label, 'place', { action: 'buildCabinet', args: { kind: k }, cost: c.cost, foot: 1, unlocked: y >= yr, why: y >= yr ? '' : `Available ${Math.floor(yr)}`, desc: c.desc, rectSize: c.maxRect });
  }
  add('Cable', 'wire', 'Wire Homes', 'wire', { action: 'wire', desc: 'Click a home, or drag along a street, and a line crew strings cable from your network along the poles and drops a wire to each home. Homes on a street that already has your cable only need the drop.' });
  add('Cable', 'route', 'Route Cable', 'route', { action: 'wireRoute', desc: 'Draw the street cable yourself: click your cable, a CO or a cabinet, then click or drag along the streets. Shows the new cable, the cost and every home\'s loop length to the switch before you build (Enter).' });
  add('Cable', 'link', 'Run Cable', 'link', { action: 'buildLink', desc: 'Click a site, click waypoints (45°/90° runs), then click the CO or hub it should connect to. Click a cell site first to sell it backhaul.' });
  add('Cable', 'tract', 'Service Area', 'tract', { action: 'addTract', desc: 'Select a CO or cabinet, then click blocks of homes (tracts) to add them to its service area. Shows the homes and the worst loop against its reach; click a tract it already serves to drop it.' });
  add('Cable', 'rect', 'Area Rectangle', 'rect', { action: 'setRect', desc: 'Select a CO or cabinet, then drag a rectangle to set the block it serves.' });
  add('Brush', 'b_fttp', 'Paint FTTP', 'brush', { action: 'brush', args: { order: 'fttp' }, unlocked: y >= 2001, why: 'Available 2001', desc: 'You paint, the crews build: fiber hubs and fiber to every premises in the area.' });
  add('Brush', 'b_fttn', 'Paint FTTN', 'brush', { action: 'brush', args: { order: 'fttn' }, unlocked: y >= CABINETS.fttn.year, why: 'Available 2006', desc: CABINETS.fttn.desc });
  add('Brush', 'b_dlc', 'Paint DLC', 'brush', { action: 'brush', args: { order: 'dlc' }, desc: CABINETS.dlc.desc });
  add('Brush', 'b_ug', 'Underground', 'brush', { action: 'brush', args: { order: 'underground' }, desc: 'Bury drops and cables in the area: fire, wind and age mostly leave them alone.' });
  add('Brush', 'b_coils', 'Remove Coils', 'brush', { action: 'brush', args: { order: 'removeCoils' }, desc: 'Hire a crew to pull load coils so DSL can work.' });
  add('Brush', 'b_batt', 'Cabinet Batteries', 'brush', { action: 'brush', args: { order: 'batteries' }, desc: 'Top up powered cabinets to 8 hours of battery.' });
  add('Brush', 'b_ont', 'ONT Batteries', 'brush', { action: 'brush', args: { order: 'ontBattery' }, unlocked: y >= 2001, why: 'Fiber era', desc: 'Fiber phones die when the house loses power, unless the ONT has a battery.' });
  add('Brush', 'b_usf', 'USF Bid', 'brush', { action: 'usfBid', args: {}, unlocked: y >= 1998, why: 'Available 1998', desc: 'Universal Service Fund: subsidy for costly rural lines, if you actually upgrade them.' });
  add('Edit', 'demolish', 'Remove', 'demolish', { action: 'demolish', desc: 'Remove a cabinet, cable or backhaul contract.' });
  return m;
}

export function rulesView(S) {
  const G = S.state, y = G.time.year;
  return RULE_DEFS.map(r => ({ key: r.key, label: r.label, options: r.options, value: G.rules[r.key], unlocked: y >= r.unlock, unlockYear: r.unlock, tip: r.tip }));
}

// crews with a job (driving to it or on site): the same count as sim.workView().busy and the HUD
const crewBusy = (G, kind) => (G.crewSlots || []).filter(c => c.kind === kind && (kind === 'line' ? c.projectId != null : c.targetId != null)).length;

export function companyView(S) {
  const G = S.state, y = G.time.year;
  const lm = G.fin.lastMonth || { rev: {}, cost: {}, R: 0, C: 0 };
  const sections = [];
  sections.push({
    title: 'Crews', rows: [['Line crews', `${G.crews.line} (${crewBusy(G, 'line')} busy)`, ''], ['Repair crews (on call)', `${G.crews.repair} (${crewBusy(G, 'repair')} out on repairs)`, ''], ['Projects queued', String(G.projects.length), G.projects.length > G.crews.line * 2 ? 'warn' : ''], ['Wiring jobs', String(G.projects.filter(p => p.kind === 'wire').length)], ['Homes waiting for a drop', String(G.buildings.filter(b => !b.wired && !b.fiber && !b.constructing && b.cnode && b.want > 0).length)]],
    actions: [act(S, '+1 line crew', 'crews', { kind: 'line', delta: 1 }), act(S, '−1 line crew', 'crews', { kind: 'line', delta: -1 }), act(S, '+1 repair crew', 'crews', { kind: 'repair', delta: 1 }), act(S, '−1 repair crew', 'crews', { kind: 'repair', delta: -1 })],
    note: 'Line crews build projects and connect customers. Repair crews fix outages; more of them means shorter outages.',
  });
  const isp = { title: 'Our Dial-Up ISP', rows: [], actions: [] };
  if (y >= 1991) {
    isp.rows.push(['Status', G.isp.enabled ? 'Open' : 'Closed', G.isp.enabled ? 'good' : '']);
    isp.rows.push(['Price', `${Math.round((G.isp.priceMult || 1) * 100)}% of market`]);
    isp.rows.push(['Our share of dial-up', fmtPct(G._dialOurs || 0, 0)]);
    isp.actions.push(act(S, G.isp.enabled ? 'Close ISP' : 'Open ISP', 'isp', { enabled: !G.isp.enabled }));
    isp.actions.push(act(S, 'Lower prices 10%', 'isp', { priceMult: (G.isp.priceMult || 1) - 0.1 }));
    isp.actions.push(act(S, 'Raise prices 10%', 'isp', { priceMult: (G.isp.priceMult || 1) + 0.1 }));
    isp.note = 'Each customer on our ISP is worth far more than a phone line. Build modem banks in each CO.';
  } else isp.note = 'Available when America goes online (1991).';
  sections.push(isp);
  sections.push({
    title: 'Advertising', rows: [['Budget', `${G.ads || 0} / 5 (${fmtMoney((G.ads || 0) * COSTS.advertisingUnit)}/mo)`]],
    actions: [act(S, 'More advertising', 'ads', { level: (G.ads || 0) + 1 }), act(S, 'Less advertising', 'ads', { level: (G.ads || 0) - 1 })],
    note: 'Advertising may work, but money talks. Helps win and keep customers.',
  });
  const rd = { title: 'Research & Development', rows: [], actions: [] };
  rd.rows.push(['Twisted-pair DSL', G.rd.dsl ? 'Funded' : y < 1993 ? 'Opens 1993' : y > 1998.4 ? 'Closed' : 'Available', G.rd.dsl ? 'good' : '']);
  rd.rows.push(['Fiber deployment', G.rd.fiber ? 'Funded' : y < 2000 ? 'Opens 2000' : 'Available', G.rd.fiber ? 'good' : '']);
  rd.rows.push(['VDSL2 vectoring', G.rd.vector ? 'Funded' : y < 2010 ? 'Opens 2010' : 'Available', G.rd.vector ? 'good' : '']);
  if (!G.rd.dsl) rd.actions.push(act(S, 'Fund DSL research', 'rd', { key: 'dsl' }, 'DSL a year early and 30% cheaper ports.'));
  if (!G.rd.fiber) rd.actions.push(act(S, 'Fund fiber research', 'rd', { key: 'fiber' }, 'FTTP builds 15% cheaper.'));
  if (!G.rd.vector) rd.actions.push(act(S, 'Fund vectoring research', 'rd', { key: 'vector' }, 'Vectoring two years early.'));
  sections.push(rd);
  const limit = creditLimitOf(G);
  sections.push({
    title: 'Finance', rows: [
      ['Cash', fmtMoney(G.fin.cash), G.fin.cash < 0 ? 'bad' : ''], ['Debt', fmtMoney(G.fin.debt)], ['Credit limit', fmtMoney(limit)],
      ['Revenue last month', fmtMoney(lm.R || 0)], ['Costs last month', fmtMoney(lm.C || 0)], ['Net', fmtMoney((lm.R || 0) - (lm.C || 0)), (lm.R || 0) - (lm.C || 0) < 0 ? 'bad' : 'good'],
      ['Rate base', fmtMoney(G.fin.rateBase)],
    ],
    actions: [act(S, 'Borrow $1M', 'borrow', { amount: 1e6 }), act(S, 'Borrow $5M', 'borrow', { amount: 5e6 }), act(S, 'Repay $1M', 'repay', { amount: 1e6 }), act(S, 'Repay all', 'repay', { amount: 1e12 })],
    breakdown: { rev: lm.rev || {}, cost: lm.cost || {} },
  });
  const R = G.reg;
  sections.push({
    title: 'Regulator', rows: [
      ['Regime', R.regime === 'ror' ? 'Rate-of-Return' : 'Price Cap'], ['Complaints', `${(R.complaintIndex || 0).toFixed(1)} per 1,000 lines/mo (limit 10)`, tone(R.complaintIndex || 0, 6, 10)],
      ['Strikes', `${R.strikes} of 3`, R.strikes >= 2 ? 'bad' : R.strikes ? 'warn' : 'good'], ['Standing', fmtPct(R.standing, 0)],
      ...(R.decree ? [['Consent agreement', `${fmtMoney(R.decree.spent)} of ${fmtMoney(R.decree.amount)} by ${Math.floor(R.decree.deadline)}`, R.decree.spent >= R.decree.amount ? 'good' : 'warn']] : []),
      ...(R.llu ? [['Local-loop unbundling', 'In force']] : []),
      ...(R.fttnShared !== null && R.fttnShared !== undefined ? [['FTTN sharing', R.fttnShared ? 'Must share' : 'Exempt']] : []),
    ], actions: [], terms: [R.regime === 'ror' ? 'Rate-of-Return' : 'Price Cap', 'Universal Service'],
  });
  if (G.bond) sections.push({ title: 'Bondholders', rows: [['Owed', fmtMoney(G.bond.owed), 'bad'], ['Released capital budget', fmtMoney(G.bond.capex || 0)], ['Months under bondholders', String(G.bond.months || 0)]], actions: [], note: 'Pay them back quickly and you might earn better terms.' });
  return { sections };
}

// ---------- reports ----------
export function reportView(S) {
  const G = S.state, st = G.stats;
  const avail = st.attempts > 0 ? 1 - st.failures / st.attempts : 1;
  const g = gradeFor(avail);
  const problems = [];
  for (const n of G.nodes) {
    if (n.out) problems.push({ text: `${n.name} is OUT: ${n.out}`, x: n.x, y: n.y, severity: 3, id: n.id, type: 'node' });
    if (n.type === 'co' && !n.constructing) {
      const u = (n._portLines || 0) / n.ports;
      if (u > 0.95) problems.push({ text: `${n.name}: line ports ${fmtPct(u, 0)} full — new customers are waiting`, x: n.x, y: n.y, severity: 2, id: n.id, type: 'node' });
      if ((n._load?.peakBlock || 0) > 0.01) problems.push({ text: `${n.name}: ${fmtPct(n._load.peakBlock, 1)} of calls blocked at the busy hour`, x: n.x, y: n.y, severity: 2, id: n.id, type: 'node' });
      if ((n._bModem || 0) > 0.02) problems.push({ text: `${n.name}: modem bank full (${fmtPct(n._bModem, 0)} busy signals)`, x: n.x, y: n.y, severity: 1, id: n.id, type: 'node' });
      if (n._dslFull) problems.push({ text: `${n.name}: DSL ports full`, x: n.x, y: n.y, severity: 1, id: n.id, type: 'node' });
    }
    if (n.type === 'cab' && (n._load?.peakUtil || 0) > 0.95) problems.push({ text: `${n.name}: congested at the busy hour`, x: n.x, y: n.y, severity: 1, id: n.id, type: 'node' });
    if (n.type === 'cab' && n._full) problems.push({ text: `${n.name}: no spare lines`, x: n.x, y: n.y, severity: 2, id: n.id, type: 'node' });
    if (n.type === 'hub') {
      if ((n._load?.peakBlock || 0) > 0.01) problems.push({ text: `Long-distance trunks blocking ${fmtPct(n._load.peakBlock, 1)} of calls`, x: n.x, y: n.y, severity: 2, id: n.id, type: 'node' });
      if ((n._load?.dataUtil || 0) > 0.95) problems.push({ text: 'Internet transit is saturated', x: n.x, y: n.y, severity: 2, id: n.id, type: 'node' });
    }
    if (n.type === 'tower' && !n.backhaul && !n.declined) problems.push({ text: `${n.name} wants backhaul (revenue!)`, x: n.x, y: n.y, severity: 0, id: n.id, type: 'node' });
  }
  for (const l of G.links) {
    if (l.dmg > 0) problems.push({ text: `Cable down: ${l.dmgCause || 'damage'}`, x: l.path[0][0], y: l.path[0][1], severity: 3, id: l.id, type: 'link' });
    else if ((l._load?.peakBlock || 0) > 0.01) problems.push({ text: `Trunk blocking ${fmtPct(l._load.peakBlock, 1)}: ${LINK_TIERS[l.tier].label} × ${l.units}`, x: l.path[0][0], y: l.path[0][1], severity: 2, id: l.id, type: 'link' });
    else if ((l._load?.peakUtil || 0) > 0.95) problems.push({ text: `Cable saturated: ${LINK_TIERS[l.tier].label} × ${l.units}`, x: l.path[0][0], y: l.path[0][1], severity: 1, id: l.id, type: 'link' });
  }
  // clusters of unserved / noisy homes
  const grid = new Map();
  for (const b of G.buildings) {
    if (b.constructing) continue;
    let k = '';
    if (!b.node) k = 'Outside every serving area';
    else if (b.voiceQ <= 0) k = 'Too far for a dial tone';
    else if (b.voiceQ < 1) k = 'Noisy long loops';
    else if (b.waiting > 0) k = 'Waiting for a line';
    if (!k) continue;
    const key = k + ':' + Math.floor(b.x / 12) + ',' + Math.floor(b.y / 12);
    const g = grid.get(key) || { k, n: 0, x: b.x, y: b.y };
    g.n += b.waiting || b.units; grid.set(key, g);
  }
  for (const g of grid.values()) if (g.n >= 3) problems.push({ text: `${g.k}: ${g.n} units near ${nearPlace(g.x, g.y)}`, x: g.x, y: g.y, severity: g.k === 'Noisy long loops' ? 1 : 2 });
  problems.sort((a, b) => b.severity - a.severity);
  const byCause = Object.entries(G._causes || {}).sort((a, b) => b[1] - a[1]).map(([c, v]) => [c, Math.round(v)]);
  const failTot = Object.values(st.lastCauses || {}).reduce((a, v) => a + v, 0) || 1;
  const failCauses = Object.entries(st.lastCauses || {}).filter(([, v]) => v > 0).map(([c, v]) => [c, Math.round(v / failTot * 100)]);
  return { avail, availText: fmtAvail(avail), monthAvail: st.lastMonthAvail ?? 1, grade: g.label, gradeName: g.name, grades: GRADES, byCause, failCauses, problems: problems.slice(0, 40), years: st.years, complaintIndex: G.reg.complaintIndex || 0 };
}

export function finalScore(S) {
  const G = S.state, st = G.stats;
  const avail = st.attempts > 0 ? 1 - st.failures / st.attempts : 1;
  const g = gradeFor(avail);
  const tb = st.dataBits / 8e12;
  const score = tb * g.mult;
  return { avail, availText: fmtAvail(avail), grade: g.label, gradeName: g.name, mult: g.mult, dataTB: tb, score, scoreText: `${fmtNum(score)} points (${fmtNum(tb)} TB moved × ${g.mult} for ${g.name})`, won: avail >= 0.999, years: st.years, cash: G.fin.cash, debt: G.fin.debt, lines: G._lines, bb: G._bb, bond: !!G.bond };
}

// ---------- layers ----------
function grad(t, cb) {
  // 0 = good (green) → 1 = bad (red)
  const P = cb ? PALETTE.cb : PALETTE;
  t = Math.max(0, Math.min(1, t));
  const a = t < 0.5 ? P.good : P.warn, b = t < 0.5 ? P.warn : P.bad, u = t < 0.5 ? t * 2 : (t - 0.5) * 2;
  return mix(a, b, u);
}
export function mix(a, b, t) {
  const ar = a >> 16 & 255, ag = a >> 8 & 255, ab = a & 255, br = b >> 16 & 255, bg = b >> 8 & 255, bb = b & 255;
  return (Math.round(ar + (br - ar) * t) << 16) | (Math.round(ag + (bg - ag) * t) << 8) | Math.round(ab + (bb - ab) * t);
}

export function layerColor(S, layer, o) {
  const G = S.state, cb = G.settings.colorblind;
  const P = cb ? PALETTE.cb : PALETTE;
  if (!o || layer === 'none') return null;
  const isB = o.units !== undefined && o.lot !== undefined;
  const isL = o.path !== undefined;
  switch (layer) {
    case 'copper':
      if (isB) {
        if (!o.node) return o.constructing ? null : P.bad;
        if (o.fiber) return null;
        if (o.coiled) return 0xa05cff;
        if (o.voiceQ <= 0) return P.bad;
        if (o.voiceQ < 1) return mix(P.warn, P.bad, 1 - o.voiceQ);
        return grad(Math.max(0, o.loopKft / Math.max(1, o.reach) - 0.5), cb);
      }
      if (isL) return o.medium === 'copper' ? (o.dmg ? P.bad : mix(PALETTE.copper, 0x553311, 1 - (o.cond ?? 1))) : null;
      if (o.type === 'co') return PALETTE.copper;
      if (o.type === 'cab' && o.kind !== 'fdh') return o.coils ? 0xa05cff : PALETTE.copper;
      return null;
    case 'fiber':
      if (isB) { if (o.fiber) return PALETTE.fiber; if (o.fnode) return 0x1f6f80; return null; }
      if (isL) return o.medium === 'fiber' ? (o.dmg ? P.bad : mix(PALETTE.fiber, P.bad, Math.max(0, (o._load?.peakUtil || 0) - 0.6) * 2.5)) : null;
      if (o.type === 'co' || o.type === 'hub') return PALETTE.fiber;
      if (o.type === 'cab' && (o.kind === 'fdh' || o.kind === 'fttn')) return PALETTE.fiber;
      if (o.type === 'tower') return o.backhaul ? PALETTE.fiber : 0x666666;
      return null;
    case 'power':
      if (isB) {
        if (o.out && /[Pp]ower/.test(o.out)) return P.bad;
        if (o.fiber) return o.ontBatt ? P.good : P.warn;
        return null;
      }
      if (isL) return null;
      if (!isPowered(o)) return null;
      if (o.out && /[Pp]ower/.test(o.out)) return P.bad;
      if (o.onBattery) return 0x4fa3ff;
      if (o.generator) return P.good;
      if (o.type === 'tower') return 0x999999;
      return grad(1 - Math.min(1, (o.batteryHrs || 0) / 12), cb);
    case 'sat':
      if (isB) {
        if (o.constructing) return null;
        if (o.out) return 0x8b0000;
        if (o.waiting > 0 && o.waitMo > 1) return P.bad;
        return grad(1 - o.sat, cb);
      }
      return null;
    case 'traffic':
      if (isB) {
        const a = o._act; if (!a) return null;
        const v = a.voice + a.dial + a.data * 0.3;
        return v > 0.01 ? mix(0x333355, PALETTE.dataHi, Math.min(1, v / Math.max(1, o.units) * 3)) : null;
      }
      if (isL) { const ld = o._load || {}; if (o.dmg) return P.bad; return grad(Math.max((ld.peakUtil || 0) * 0.9, (ld.peakBlock || 0) * 30), cb); }
      { const ld = o._load || {}; if (o.out) return P.bad; return grad(Math.max(ld.peakUtil || 0, ld.voiceUtil || 0, (ld.peakBlock || 0) * 30) * 0.95, cb); }
    case 'hazard':
      if (isL) {
        if (o.ug) return P.good;
        const M = S.map;
        const risky = o.path.some(p => M.hazard[M.idx(p[0], p[1])] & (HAZARD.FIRE | HAZARD.FAULT));
        return risky ? P.bad : P.warn;
      }
      if (isB) return o.ug ? P.good : null;
      if (o.type === 'co') return o.seismic ? P.good : P.warn;
      return null;
  }
  return null;
}
