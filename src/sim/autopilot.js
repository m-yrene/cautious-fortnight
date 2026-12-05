// The autopilot: a reasonably competent scripted engineer. Used by tools/bot.mjs for balancing and by
// god mode's "jump to year" to build the network on the way. Plays only through S.act like a player.
import { clusters } from './automation.js';
import { vectoringYear } from './network.js';

export function autopilotAlerts(S) {
  const G = S.state;
  while (G.alerts.length) {
    const a = G.alerts[0];
    const pick = (G.fin.cash > 600000 && a.choices.find(c => c.action)) || a.choices.find(c => ['decree', 'tower_build', 'isp_on', 'rd_dsl', 'prestage', 'refi'].includes(c.key)) || a.choices[0];
    if (S._apLog) S._apLog('alert', a, pick);
    S.act('alert', { id: a.id, choice: pick.key });
  }
}
function free(S, x, y, foot = 1) {
  const G = S.state;
  const M = S.map;
  for (let dy = 0; dy < foot; dy++) for (let dx = 0; dx < foot; dx++) {
    const X = x + dx, Y = y + dy;
    if (!M.inb(X, Y)) return false;
    const i = M.idx(X, Y);
    if (S.nAt[i] >= 0 || S.bAt[i] >= 0 || M.road[i] || M.terrain[i] === 2 || M.terrain[i] === 1 || (M.clear && M.clear[i])) return false;
    const U = G.unlocked; if (X < U.x0 || X > U.x1 || Y < U.y0 || Y > U.y1) return false;
  }
  return true;
}
function nearFree(S, x, y, foot = 1) {
  for (let r = 0; r < 12; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (Math.max(Math.abs(dx), Math.abs(dy)) === r && free(S, x + dx, y + dy, foot)) return [x + dx, y + dy];
  return null;
}

// The network rules the autopilot plays with. It sets them on G.rules; a caller that borrows the player's
// game (god mode's jump, sim.fastForward) puts the player's own rules back afterwards.
export function autopilotRules(S) {
  const G = S.state, y = G.time.year;
  G.rules.autoPorts = 'auto'; G.rules.autoTrunks = 'auto'; G.rules.autoConnect = 'auto';
  if (y >= 1995) { G.rules.longLoops = 'auto-cabinet'; G.rules.newCO = 'auto-co'; G.rules.autoBatteries = 'auto'; }
  if (y >= 2008) G.rules.autoFttp = '$5k/mo';
}

export function autopilotMonth(S) {
  const G = S.state, y = G.time.year;
  const act = (name, args) => { const r = S.act(name, args); if (!r.ok && S._apFail) S._apFail(name, args, r); return r; };
  if (S._apTurn) S._apTurn(G.time.day); // test hook (like _apLog / _apFail): one call per month played
  autopilotRules(S);
  const cos = G.nodes.filter(n => n.type === 'co');

  // day one: most of the served town is waiting for its first drop. Wire it by hand (no auto-wiring premium),
  // block by block nearest the serving office first, keeping about two jobs per line crew in the queue.
  const pendingDrop = new Set();
  for (const p of G.projects) if (p.kind === 'wire') for (const st of p.steps) if (st[0] === 1) pendingDrop.add(st[1]);
  const waitingHomes = G.buildings.filter(b => !b.wired && !b.fiber && !b.constructing && b.cnode && b.voiceQ > 0 && b.want > 0 && !pendingDrop.has(b.id));
  if (waitingHomes.length >= 6 && G.fin.cash > 400000) {
    let budget = 2 * G.crews.line - G.projects.filter(p => p.kind === 'wire').length;
    const groups = new Map();
    for (const b of waitingHomes) { const k = b.cnode + ':' + Math.floor(b.x / 6) + ',' + Math.floor(b.y / 6); let g = groups.get(k); if (!g) groups.set(k, g = []); g.push(b); }
    const dist = g => { const n = S.nodeById.get(g[0].cnode); return n ? g.reduce((a, b) => a + Math.abs(b.x - n.x) + Math.abs(b.y - n.y), 0) / g.length : 99; };
    for (const g of [...groups.values()].sort((a, b) => dist(a) - dist(b))) {
      if (budget <= 0) break;
      const r = act('wire', { ids: g.slice(0, 12).map(b => b.id), quiet: true });
      if (r.ok) budget -= (r.ids || [r.id]).length; else if (/cash|bondholders/i.test(r.msg)) break;
    }
  }

  // unserved clusters → stretch a CO or build a new one; noisy clusters → DLC cabinet
  const unserved = G.buildings.filter(b => !b.constructing && !b.node);
  const uc = clusters(unserved, 16)[0];
  if (uc && uc.units > 12) {
    const co = cos.filter(c => !c.constructing).sort((a, b) => (Math.abs(a.x - uc.x) + Math.abs(a.y - uc.y)) - (Math.abs(b.x - uc.x) + Math.abs(b.y - uc.y)))[0];
    let done = false;
    if (co && Math.abs(co.x - uc.x) <= 34 && Math.abs(co.y - uc.y) <= 34) {
      const r = co.rect, nr = { x0: Math.min(r.x0, uc.x - 4), y0: Math.min(r.y0, uc.y - 4), x1: Math.max(r.x1, uc.x + 4), y1: Math.max(r.y1, uc.y + 4) };
      if (nr.x1 - nr.x0 < 72 && nr.y1 - nr.y0 < 72) done = act('setRect', { id: co.id, rect: nr }).ok;
    }
    // one new office at a time, and not within a year of the last (crews build them in a few months now)
    if (!done && !cos.some(c => c.constructing || y - c.built < 1) && G.fin.debt < 6e6) { const s = nearFree(S, uc.x, uc.y, 2); if (s) act('buildCO', { x: s[0], y: s[1] }); }
  }
  const noisy = G.buildings.filter(b => !b.constructing && b.node && b.voiceQ < 1 && !b.fiber);
  const nc = clusters(noisy, 12)[0];
  if (nc && nc.units > 6 && G.fin.cash > 200000 && !G.nodes.some(n => n.type === 'cab' && n.kind !== 'fdh' && Math.abs(n.x - nc.x) + Math.abs(n.y - nc.y) < 8)) {
    const s = nearFree(S, nc.x, nc.y); if (s) act('buildCabinet', { kind: y >= 2006 ? 'fttn' : 'dlc', x: s[0], y: s[1] });
  }
  for (const co of cos) {
    if (co.constructing) continue;
    if (y >= 1988 && co.sw !== 'digital' && co.sw !== 'soft' && G.fin.cash > 3e6 && G.fin.debt < 1e6) act('upgradeNode', { id: co.id, what: 'switch' });
    if (y >= 2008 && co.sw === 'digital' && G.fin.cash > 5e6) act('upgradeNode', { id: co.id, what: 'switch' });
    if (co.batteryHrs < 8 && G.fin.cash > 1e6) act('upgradeNode', { id: co.id, what: 'battery' });
    if (!co.generator && G.fin.cash > 2e6 && G.fin.debt < 1e6) act('upgradeNode', { id: co.id, what: 'generator' });
    if (!co.seismic && G.fin.cash > 3e6 && G.fin.debt < 1e6) act('upgradeNode', { id: co.id, what: 'seismic' });
    if (y >= 1991 && (co.modems || 0) < 48) act('upgradeNode', { id: co.id, what: 'modems', arg: 96 });
    if (y >= 1996.5 && (co.colo || 0) < 1) act('upgradeNode', { id: co.id, what: 'colo' });
    if (y >= 1998.6 && (co.dslPorts || 0) < 96) act('upgradeNode', { id: co.id, what: 'dsl', arg: 96 });
    if (y >= 2004.2 && co.dslPorts && co.dslTech !== 'adsl2') act('upgradeNode', { id: co.id, what: 'dsl2' });
    if (y >= 2008 && co.olt && co.olt.tech === 'bpon') act('upgradeNode', { id: co.id, what: 'olt', arg: 'gpon' });
    if (y >= 2017.2 && co.olt && co.olt.tech === 'gpon') act('upgradeNode', { id: co.id, what: 'olt', arg: 'xgs' });
    if (y >= 2016 && !co.shake) act('upgradeNode', { id: co.id, what: 'shake' });
    // fiber hubs need OLT ports at the CO as take-up grows (a PON port per 32 subscribers)
    if (co.olt && co.olt.ports && !G.projects.some(p => p.apply && p.apply.id === co.id && p.apply.what === 'olt')) {
      let need = 0;
      for (const f of G.nodes) if (f.type === 'cab' && f.kind === 'fdh' && f.parent === co.id) need += Math.ceil(((f._ponSubs || 0) + 1) / 32);
      if (need >= co.olt.ports) act('upgradeNode', { id: co.id, what: 'olt', arg: co.olt.tech });
    }
  }
  for (const c of G.nodes) if (c.type === 'cab' && c.kind === 'dlc' && y >= 1998.6 && (c.dslPorts || 0) < 48 && G.fin.cash > 500000) act('upgradeNode', { id: c.id, what: 'dsl', arg: 48 });
  for (const c of G.nodes) if (c.type === 'cab' && c.kind === 'fttn' && y >= vectoringYear(G) && !c.vectoring) act('upgradeNode', { id: c.id, what: 'vectoring' });
  const hub = G.nodes.find(n => n.type === 'hub');
  if (y >= 1991.2 && !hub.meetMe) act('upgradeNode', { id: hub.id, what: 'meetMe' });
  if (y >= 1991.2 && !hub.transitTier) act('upgradeNode', { id: hub.id, what: 'transit', arg: { tier: 't1', units: 2 } });
  if (y >= 1991 && !G.isp.enabled) act('isp', { enabled: true });
  // fiber: from 2003, overbuild one dense area per year where copper is oldest
  if (y >= 2004 && G.fin.cash > 1.0e6 && G.fin.debt < 12e6 && Math.floor(y * 12) % 4 === 0) {
    const cands = G.nodes.filter(n => (n.type === 'cab' && n.kind !== 'fdh') || n.type === 'co').filter(n => !G.nodes.some(f => f.type === 'cab' && f.kind === 'fdh' && Math.abs(f.x - n.x) + Math.abs(f.y - n.y) < 12));
    cands.sort((a, b) => (a.plantCond ?? 1) - (b.plantCond ?? 1));
    // the oldest copper first; skip areas fiber hubs already cover (else the overbuild stalls on one pick for good)
    let tries = 0;
    for (const c of cands) {
      const rect = c.type === 'co' ? { x0: c.x - 15, y0: c.y - 15, x1: c.x + 15, y1: c.y + 15 } : c.rect;
      if (!S.estimate('brush', { rect, order: 'fttp' }).ok) { if (++tries >= 6) break; continue; }
      act('brush', { rect, order: 'fttp' });
      break;
    }
  }
  // fiber phones die with the house power unless the ONT has a battery: fit them twice a year
  if (y >= 2004 && G.fin.cash > 1.0e6 && Math.floor(y * 12) % 6 === 2 && G.buildings.some(b => b.fiber && !b.ontBatt && !b.constructing)) act('brush', { rect: { x0: 0, y0: 0, x1: S.map.W - 1, y1: S.map.H - 1 }, order: 'ontBattery' });
  // crews scale with network
  // wiring jobs queue by design (auto-wiring keeps a short backlog): count them gently
  const wireJobs = G.projects.filter(p => p.kind === 'wire').length;
  const backlog = G.buildings.filter(b => !b.wired && !b.fiber && !b.constructing && b.cnode && b.waitMo > 3).length;
  // the day-one backlog of homes waiting for a drop gets extra crews for the first years
  const dayOne = y < 1988 ? (waitingHomes.length > 200 ? 2 : waitingHomes.length > 60 ? 1 : 0) : 0;
  const wantCrews = Math.min(30, 3 + Math.floor((G.projects.length - wireJobs) / 2) + (backlog > 40 ? 1 : 0) + dayOne);
  if (G.crews.line < wantCrews && G.fin.cash > 1.5e6) act('crews', { kind: 'line', delta: 1 });
  else if (G.crews.line > wantCrews + 2 && G.projects.length <= G.crews.line) act('crews', { kind: 'line', delta: -1 });
  if (G.crews.repair < 2 + Math.floor(G.buildings.length / 900) && G.fin.cash > 5e5) act('crews', { kind: 'repair', delta: 1 });
  if (G.fin.debt > 0 && G.fin.cash > 2e6) act('repay', { amount: G.fin.cash - 1.5e6 });
}

