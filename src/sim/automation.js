// "VP of Network Architecture": the rules crews build by. Runs monthly.
// Each rule can be off, alert the player (with a one-click fix), or act automatically.
import { CABINETS, LINK_TIERS, PORT_SHELF, SWITCHES, CO_MAX_RECT } from '../config.js';
import { inRect, fmtMoney, fmtPct } from './util.js';
import { inArea } from './areas.js';
import { coOf, isLive } from './network.js';
import { nextLinkTier, unitsFor } from './views.js';

function cooldown(G, key, years) {
  G.flags.cd = G.flags.cd || {};
  const t = G.flags.cd[key];
  if (t && G.time.year < t) return false;
  G.flags.cd[key] = G.time.year + years;
  return true;
}

function fixOrAlert(S, mode, key, years, alertDef, action, args) {
  const G = S.state;
  if (mode === 'off') return;
  // never stack a second fix on something already being worked on
  if (args && args.id != null && G.projects.some(p => p.apply && p.apply.id === args.id)) return;
  if (mode === 'auto') {
    const r = S.act(action, args);
    if (r.ok) { if (cooldown(G, 'auto:' + key, 0.25)) S.news(`Engineering: ${alertDef.title.toLowerCase()} — ${r.msg} (${fmtMoney(r.cost || 0)}).`, 'auto'); return; }
    // couldn't afford: fall through to an alert
  }
  if (!cooldown(G, key, years)) return;
  const est = S.estimate(action, args);
  S.alert({ ...alertDef, choices: [{ key: 'fix', label: `${alertDef.fix} (${fmtMoney(est.cost || 0)})`, action, args }, { key: 'ok', label: 'Later' }] });
}

export function automation(S) {
  const G = S.state, y = G.time.year, R = G.rules;
  autoWire(S);
  // ---- CO ports ----
  for (const co of G.nodes) {
    if (co.type !== 'co' || co.constructing) continue;
    const used = co._portLines || 0;
    if (used / co.ports > 0.93 || co._portsFull) {
      const sw = SWITCHES[co.sw];
      const shelves = Math.max(1, Math.ceil((used * 1.12 - co.ports) / PORT_SHELF));
      if (co.ports + shelves * PORT_SHELF <= sw.maxPorts) {
        fixOrAlert(S, R.autoPorts, 'ports' + co.id, 1, { kind: 'auto', title: `${co.name} Is Running Out of Ports`, text: `${used} of ${co.ports} line ports are in use. When they run out, new customers wait (and the regulator hears about it).`, terms: ['Universal Service', 'Central Office'], focus: { x: co.x, y: co.y }, fix: `Add ${shelves * PORT_SHELF} ports` }, 'upgradeNode', { id: co.id, what: 'ports', arg: shelves });
      } else if (cooldown(G, 'swmax' + co.id, 2)) {
        S.alert({ kind: 'auto', title: `${co.name}'s Switch Is Maxed Out`, text: `A ${sw.label} can't take more than ${sw.maxPorts} ports. Replace the switch or move customers to a new CO or DLC cabinets.`, focus: { x: co.x, y: co.y }, choices: [{ key: 'ok', label: 'OK' }] });
      }
      co._portsFull = false;
    }
    // modem bank
    if (G.isp.enabled && co.modems > 0 && (co._bModem || 0) > 0.03) {
      fixOrAlert(S, R.autoPorts, 'modem' + co.id, 1, { kind: 'auto', title: `${co.name}: Modem Bank Busy`, text: `Our ISP customers are getting busy signals ${fmtPct(co._bModem, 0)} of the time. They will leave for a rival ISP.`, terms: ['Modem Bank'], focus: { x: co.x, y: co.y }, fix: 'Add 96 modems' }, 'upgradeNode', { id: co.id, what: 'modems', arg: 96 });
    }
    // OLT: fiber hubs need a PON port per 32 subscribers; when they're all spoken for, cutovers stall
    if (co.olt && co.olt.ports) {
      let need = 0;
      for (const f of G.nodes) if (f.type === 'cab' && f.kind === 'fdh' && coOf(S, f) === co) need += Math.ceil(((f._ponSubs || 0) + 1) / 32);
      if (need >= co.olt.ports) {
        fixOrAlert(S, R.autoPorts, 'olt' + co.id, 1, { kind: 'auto', title: `${co.name}: PON Ports Full`, text: `Fiber subscribers fill ${need} of ${co.olt.ports} OLT ports (each feeds 32 homes). Homes waiting to move to fiber stay on copper until there is room.`, terms: ['FTTP'], focus: { x: co.x, y: co.y }, fix: 'Add 4 PON ports' }, 'upgradeNode', { id: co.id, what: 'olt', arg: co.olt.tech });
      }
    }
    if (co._dslFull && co.dslPorts > 0) {
      fixOrAlert(S, R.autoPorts, 'dsl' + co.id, 1, { kind: 'auto', title: `${co.name}: DSL Ports Full`, text: 'Customers want DSL and the DSLAM is full.', terms: ['DSL'], focus: { x: co.x, y: co.y }, fix: 'Add 96 DSL ports' }, 'upgradeNode', { id: co.id, what: 'dsl', arg: 96 });
      co._dslFull = false;
    }
  }
  for (const c of G.nodes) if (c.type === 'cab' && c._dslFull && c.dslPorts > 0) {
    fixOrAlert(S, R.autoPorts, 'dsl' + c.id, 1, { kind: 'auto', title: `${c.name}: DSL Ports Full`, text: 'Customers want DSL and the cabinet DSLAM is full.', terms: ['DSL'], focus: { x: c.x, y: c.y }, fix: 'Add 48 DSL ports' }, 'upgradeNode', { id: c.id, what: 'dsl', arg: 48 });
    c._dslFull = false;
  }
  // ---- trunks & backhaul ----
  for (const l of G.links) {
    if (l.constructing || l.dmg) continue;
    const a = S.nodeById.get(l.a);
    if (a && a.type === 'cab' && (a.kind === 'sai' || a.kind === 'fdh')) continue;
    const ld = l._load || {};
    if ((ld.peakBlock || 0) > 0.01 || (ld.peakUtil || 0) > 0.8) {
      const T = LINK_TIERS[l.tier];
      const want = Math.max(1.6, (ld.peakUtil || 0) * 1.6);
      let args;
      const more = Math.min(T.maxUnits, Math.max(l.units + 1, Math.ceil(l.units * want)));
      if (more > l.units && more * T.mbps >= l.units * T.mbps * 1.3 || (T.mbps === 0 && more > l.units)) args = { id: l.id, tier: l.tier, units: more };
      else { const nt = nextLinkTier(S, l); if (!nt) continue; args = { id: l.id, tier: nt, units: unitsFor(l.tier, l.units, nt, want) }; }
      const name = a ? a.name : 'cable';
      fixOrAlert(S, R.autoTrunks, 'trunk' + l.id, 0.75, { kind: 'auto', title: `${name}: Uplink Saturated`, text: `The ${T.label} × ${l.units} uplink is ${ld.peakBlock > 0.01 ? `blocking ${fmtPct(ld.peakBlock, 1)} of calls` : `running at ${fmtPct(ld.peakUtil, 0)}`} at the busy hour.`, terms: ['Busy Hour', 'Backhaul'], focus: { x: l.path[0][0], y: l.path[0][1] }, fix: `Upgrade to ${LINK_TIERS[args.tier].label} × ${args.units}` }, 'upgradeLink', args);
    }
  }
  const hub = G.nodes.find(n => n.type === 'hub');
  if (hub && hub._load) {
    if ((hub._load.peakBlock || 0) > 0.01) {
      const T = LINK_TIERS[hub.ldTier];
      const ntl = nextLinkTier(S, { tier: hub.ldTier });
      const args = hub.ldUnits < T.maxUnits ? { id: hub.id, what: 'ld', arg: { tier: hub.ldTier, units: Math.min(T.maxUnits, hub.ldUnits + Math.max(1, Math.ceil(hub.ldUnits * 0.5))) } } : { id: hub.id, what: 'ld', arg: { tier: ntl || hub.ldTier, units: ntl ? unitsFor(hub.ldTier, hub.ldUnits, ntl, 1.5) : hub.ldUnits } };
      fixOrAlert(S, R.autoTrunks, 'ld', 0.75, { kind: 'auto', title: 'Long-Distance Trunks Full', text: `Long-distance callers hear "all circuits are busy" ${fmtPct(hub._load.peakBlock, 1)} of the time at the busy hour.${y >= 1991 && !hub.meetMe ? ' Dial-up calls to rival ISPs ride these trunks too — a Meet-Me Room would take them off.' : ''}`, terms: ['T1', 'Busy Hour', 'Meet-Me Room'], focus: { x: hub.x, y: hub.y }, fix: 'Add long-distance trunks' }, 'upgradeNode', args);
    }
    if (y >= 1991 && ((hub._load.peakData || 0) > 0.8 || (!hub.transitTier && (G._transitMb || 0) > 0.05))) {
      const tt = hub.transitTier || 't1';
      const T = LINK_TIERS[tt];
      const want = Math.max(1.6, (hub._load.peakData || 0) * 1.6);
      const more = Math.min(T.maxUnits, Math.max(hub.transitUnits + 1, Math.ceil(hub.transitUnits * want)));
      const ntt = nextLinkTier(S, { tier: tt });
      const args = !hub.transitTier ? { id: hub.id, what: 'transit', arg: { tier: 't1', units: 2 } } : more > hub.transitUnits && more * T.mbps >= hub.transitUnits * T.mbps * 1.3 ? { id: hub.id, what: 'transit', arg: { tier: tt, units: more } } : { id: hub.id, what: 'transit', arg: { tier: ntt || tt, units: ntt ? unitsFor(tt, hub.transitUnits, ntt, want) : hub.transitUnits } };
      fixOrAlert(S, R.autoTrunks, 'transit', 0.75, { kind: 'auto', title: 'Internet Transit Saturated', text: 'Your connection to the wider Internet is full at the busy hour. Everyone\'s data slows down.', terms: ['Meet-Me Room', 'Backhaul'], focus: { x: hub.x, y: hub.y }, fix: 'Buy more transit' }, 'upgradeNode', args);
    }
  }
  // ---- long loops & unserved areas ----
  if (y >= 1984.2) {
    let noisy = [], unserved = [];
    for (const b of G.buildings) {
      if (b.constructing) continue;
      if (!b.node) unserved.push(b); else if (b.voiceQ < 1 && !b.fiber) noisy.push(b);
    }
    if (noisy.length >= 4) {
      // skip clusters an active cabinet already covers or one is being built for: placing another
      // beside it every few weeks (before the first is even spliced) only piles up debt
      const fixing = cl => G.nodes.some(n => n.type === 'cab' && n.kind !== 'fdh' && (n.constructing || n.kind !== 'sai') && Math.abs(n.x - cl.x) + Math.abs(n.y - cl.y) < 8);
      const all = clusters(noisy, 12);
      const free = all.find(cl => !fixing(cl)), c = free || all[0];
      const kind = y >= 2006 && R.longLoops === 'auto-cabinet' ? 'fttn' : 'dlc';
      if (free && R.longLoops === 'auto-cabinet' && y >= 1995) {
        const site = nearFree(S, c.x, c.y);
        if (site && cooldown(G, 'autocab', 0.1)) { const r = S.act('buildCabinet', { kind, x: site[0], y: site[1] }); if (r.ok) S.news(`Engineering placed ${S.nodeById.get(r.id).name} for ${noisy.length} noisy long loops.`, 'auto', site[0], site[1]); }
      } else if (R.longLoops !== 'off' && cooldown(G, 'noisy', 1.5)) {
        S.alert({ kind: 'auto', title: 'Long, Noisy Loops', text: `${noisy.length} buildings are on loops longer than your switch can push a clear signal. Modems hate noisy lines. Options: a Digital Loop Carrier cabinet near them, a cross-connect cabinet, boosting CO loop power, or (if your rules allow) load coils.`, terms: ['Digital Loop Carrier', 'Cross-Connect Cabinet', 'Load Coils'], focus: c, choices: [{ key: 'ok', label: 'Show me' }] });
      }
    }
    if (unserved.length >= 6) {
      const c = clusters(unserved, 16)[0];
      const coNear = G.nodes.find(n => n.type === 'co' && isLive(n) && Math.abs(n.x - c.x) + Math.abs(n.y - c.y) < 34);
      if (R.newCO === 'auto-co' && y >= 1995 && coNear && c.units > 10 && cooldown(G, 'autorect', 0.2)) {
        // stretch the nearby CO's serving area to take them in
        const r = coNear.rect, nr = { x0: Math.min(r.x0, c.x - 3), y0: Math.min(r.y0, c.y - 3), x1: Math.max(r.x1, c.x + 3), y1: Math.max(r.y1, c.y + 3) };
        const res = S.act('setRect', { id: coNear.id, rect: nr });
        if (res.ok) S.news(`Engineering stretched ${coNear.name}'s serving area to take in ${c.units} waiting units.`, 'auto', c.x, c.y);
      } else if (R.newCO === 'auto-co' && y >= 1995 && !coNear && c.units > 30) {
        const site = nearFree(S, c.x, c.y, 2);
        if (site && cooldown(G, 'autoco', 1)) { const r = S.act('buildCO', { x: site[0], y: site[1] }); if (r.ok) S.news(`Engineering broke ground on ${S.nodeById.get(r.id).name}.`, 'auto', site[0], site[1]); }
      } else if (R.newCO !== 'off' && cooldown(G, 'unserved', 1.2)) {
        const units = unserved.reduce((a, b) => a + b.units, 0);
        S.alert({ kind: 'auto', title: 'Homes Outside Your Serving Areas', text: `${units} units have no serving area at all. Everyone who wants a line must get one. Stretch a CO's serving area (Serving Area tool), drop a cabinet nearby, or build a new Central Office.`, terms: ['Universal Service', 'Central Office'], focus: c, choices: [{ key: 'ok', label: 'Show me' }] });
      }
    }
  }
  // ---- batteries ----
  if (R.autoBatteries === 'auto' && cooldown(G, 'batt', 0.5)) {
    const r = S.act('brush', { rect: { x0: 0, y0: 0, x1: 159, y1: 159 }, order: 'batteries' });
    if (r.ok) S.news(`Engineering topped up cabinet batteries (${fmtMoney(r.cost)}).`, 'auto');
  }
  // ---- auto FTTN → FTTP ----
  if (R.autoFttp && R.autoFttp !== 'off' && y >= 2008) {
    const thr = { '$2k/mo': 2000, '$5k/mo': 5000, '$10k/mo': 10000 }[R.autoFttp];
    for (const c of G.nodes) {
      if (c.type !== 'cab' || c.kind !== 'fttn' || c.constructing) continue;
      if (G.nodes.some(f => f.type === 'cab' && f.kind === 'fdh' && inArea(S, f, c.x, c.y))) continue;
      const bs = G.buildings.filter(b => b.cnode === c.id && !b.fiber);
      const units = bs.reduce((a, b) => a + b.units, 0);
      const cond = c.plantCond ?? 1;
      const maint = units * 1.15 * (1 + 2.2 * Math.pow(1 - cond, 2)) + CABINETS.fttn.maint;
      if (maint > thr && cooldown(G, 'fttp' + c.id, 2)) {
        const r = S.act('brush', { rect: c.rect, order: 'fttp' });
        if (r.ok) S.news(`Copper upkeep at ${c.name} hit ${fmtMoney(maint)}/mo. Engineering ordered a fiber overbuild.`, 'auto', c.x, c.y);
      }
    }
  }
}

// Group buildings into grid cells and return clusters sorted by units (largest first).
export function clusters(bs, cell = 16) {
  const m = new Map();
  for (const b of bs) {
    const k = Math.floor(b.x / cell) + ',' + Math.floor(b.y / cell);
    let c = m.get(k);
    if (!c) { c = { units: 0, n: 0, sx: 0, sy: 0, bs: [] }; m.set(k, c); }
    c.units += Math.max(1, b.waiting || b.units); c.n++; c.sx += b.x; c.sy += b.y; c.bs.push(b);
  }
  return [...m.values()].map(c => ({ ...c, x: Math.round(c.sx / c.n), y: Math.round(c.sy / c.n) })).sort((a, b) => b.units - a.units);
}

function centroid(bs) {
  let x = 0, y = 0;
  for (const b of bs) { x += b.x; y += b.y; }
  return { x: Math.round(x / bs.length), y: Math.round(y / bs.length) };
}
function nearFree(S, cx, cy, foot = 1) {
  const M = S.map, G = S.state;
  for (let r = 0; r < 14; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
    const x = cx + dx, y = cy + dy;
    let ok = true;
    for (let fy = 0; fy < foot && ok; fy++) for (let fx = 0; fx < foot; fx++) {
      const tx = x + fx, ty = y + fy;
      if (!M.inb(tx, ty) || !inRect(G.unlocked, tx, ty)) { ok = false; break; }
      const i = M.idx(tx, ty);
      if (S.nAt[i] >= 0 || S.bAt[i] >= 0 || M.road[i] === 3 || M.terrain[i] === 2 || (M.clear && M.clear[i]) || (foot > 1 && M.road[i])) { ok = false; break; }
    }
    if (ok) return [x, y];
  }
  return null;
}

// "Crews wire new customers" = auto: engineering orders wiring jobs (street cable + drops) for homes
// that want service, a few street-sized jobs at a time so line crews aren't buried. +30% overhead.
export function autoWire(S) {
  const G = S.state;
  if (G.rules.autoConnect !== 'auto') {
    // manual wiring: nudge the player when homes pile up waiting for their first drop
    if (G.flags.tutorial && G.flags.tutorial !== 'done' && G.flags.tutorial !== 'skipped') return;
    const waiting = G.buildings.filter(b => !b.wired && !b.fiber && !b.constructing && b.cnode && b.voiceQ > 0 && b.waitMo > 2);
    if (waiting.length >= 15 && cooldown(G, 'drops', 1.5)) {
      const c = clusters(waiting, 12)[0];
      S.alert({ kind: 'auto', title: 'Homes Waiting for a Drop', text: `${waiting.length} homes in your serving areas have asked for service and have no drop wire yet. Wire them with the Wire Homes tool (drag along a street), or let engineering order the wiring for you (+30% overhead).`, terms: ['Universal Service'], focus: c ? { x: c.x, y: c.y } : null, choices: [{ key: 'fix', label: 'Turn on auto-wiring', action: 'rule', args: { key: 'autoConnect', value: 'auto' } }, { key: 'ok', label: 'I\'ll wire them myself' }] });
    }
    return;
  }
  const queued = G.projects.filter(p => p.kind === 'wire').length;
  let budget = Math.max(2, G.crews.line + 1) - queued;
  if (budget <= 0) return;
  const pending = new Set();
  for (const p of G.projects) if (p.kind === 'wire') for (const st of p.steps) if (st[0] === 1) pending.add(st[1]);
  const cands = G.buildings.filter(b => !b.wired && !b.fiber && !b.constructing && b.cnode && b.voiceQ > 0 && (b.want > 0 || b.waiting > 0) && !pending.has(b.id));
  if (!cands.length) return;
  const groups = new Map();
  for (const b of cands) {
    const k = b.cnode + ':' + Math.floor(b.x / 6) + ',' + Math.floor(b.y / 6);
    let g = groups.get(k); if (!g) { g = []; groups.set(k, g); } g.push(b);
  }
  const list = [...groups.values()].sort((a, b) => b.reduce((s, x) => s + x.units, 0) - a.reduce((s, x) => s + x.units, 0));
  let n = 0, cost = 0;
  for (const g of list) {
    if (budget-- <= 0) break;
    const r = S.act('wire', { ids: g.slice(0, 12).map(b => b.id), auto: true, quiet: true });
    if (r.ok) { n += r.homes; cost += r.cost; }
    else if (/cash|bondholders/i.test(r.msg)) break;
  }
  if (n && cooldown(G, 'autowire-news', 0.5)) S.news(`Engineering ordered wiring for ${n} homes (${fmtMoney(cost)}).`, 'auto');
}
