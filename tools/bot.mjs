// A reasonably competent scripted player, for balancing. node tools/bot.mjs [endYear] [seed]
import { createSim } from '../src/sim/index.js';
import { CABINETS, LINK_TIERS } from '../src/config.js';
import { clusters } from '../src/sim/automation.js';
const endYear = +(process.argv[2] || 2026), seed = process.argv[3] || 'party-line';
const S = createSim();
S.newGame({ seed });
const G = S.state;
const log = [];
const alertCount = {}, pauseCount = {};
S.on('alert', a => { const k = a.kind + ': ' + a.title.replace(/[0-9.]+/g, '#').replace(/^(.*?)(CO|DLC|FTTN|SAI|FDH|Cell Site).*?:/, '$2:'); alertCount[k] = (alertCount[k] || 0) + 1; });
S.on('autopause', r => { const k = String(r).slice(0, 30); pauseCount[k] = (pauseCount[k] || 0) + 1; });
S.on('news', n => { if (process.env.NEWS) console.log('  news', n.y.toFixed(2), n.text); });
let fails = {};
const spendBy = {};
S.on('acted', ({ name, args, r }) => { if (!r.cost) return;
  if (process.env.LINKS && name === 'upgradeLink') { const l = S.linkById.get(args.id); const a = S.nodeById.get(l.a); console.log('   upLink', G.time.year.toFixed(2), a.type + (a.kind||''), l.tier + 'x' + l.units, '->', args.tier + 'x' + args.units, '$' + Math.round(r.cost/1000) + 'k', 'len', l.lenKft.toFixed(1), 'peakU', (l._load?.peakUtil||0).toFixed(2), 'blk', (l._load?.peakBlock||0).toFixed(3)); } const y = Math.floor(G.time.year); const k = name + ':' + (args.what || args.order || args.kind || ''); spendBy[y] = spendBy[y] || {}; spendBy[y][k] = (spendBy[y][k] || 0) + Math.round(r.cost / 1000); });
const act = (name, args) => { const r = S.act(name, args); if (!r.ok) fails[name + ':' + (args.what || args.order || args.kind || '')] = r.msg; return r; };

function resolveAlerts() {
  while (G.alerts.length) {
    const a = G.alerts[0];
    const pick = (G.fin.cash > 600000 && a.choices.find(c => c.action)) || a.choices.find(c => ['decree', 'tower_build', 'isp_on', 'rd_dsl', 'prestage', 'refi'].includes(c.key)) || a.choices[0];
    if (process.env.ALERTS) console.log('  ALERT', G.time.year.toFixed(2), a.title, '->', pick.key);
    S.act('alert', { id: a.id, choice: pick.key });
  }
}
function free(x, y, foot = 1) {
  const M = S.map;
  for (let dy = 0; dy < foot; dy++) for (let dx = 0; dx < foot; dx++) {
    const X = x + dx, Y = y + dy;
    if (!M.inb(X, Y)) return false;
    const i = M.idx(X, Y);
    if (S.nAt[i] >= 0 || S.bAt[i] >= 0 || M.road[i] || M.terrain[i] === 2 || M.terrain[i] === 1) return false;
    const U = G.unlocked; if (X < U.x0 || X > U.x1 || Y < U.y0 || Y > U.y1) return false;
  }
  return true;
}
function nearFree(x, y, foot = 1) {
  for (let r = 0; r < 12; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (Math.max(Math.abs(dx), Math.abs(dy)) === r && free(x + dx, y + dy, foot)) return [x + dx, y + dy];
  return null;
}

let lastMonth = -1;
function monthlyPlay() {
  const y = G.time.year;
  // rules
  G.rules.autoPorts = 'auto'; G.rules.autoTrunks = 'auto';
  if (y >= 1995) { G.rules.longLoops = 'auto-cabinet'; G.rules.newCO = 'auto-co'; G.rules.autoBatteries = 'auto'; }
  if (y >= 2008) G.rules.autoFttp = '$5k/mo';
  const cos = G.nodes.filter(n => n.type === 'co');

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
    if (!done && !cos.some(c => c.constructing) && G.fin.debt < 4e6) { const s = nearFree(uc.x, uc.y, 2); if (s) act('buildCO', { x: s[0], y: s[1] }); }
  }
  const noisy = G.buildings.filter(b => !b.constructing && b.node && b.voiceQ < 1 && !b.fiber);
  const nc = clusters(noisy, 12)[0];
  if (nc && nc.units > 6 && G.fin.cash > 200000 && !G.nodes.some(n => n.type === 'cab' && n.kind !== 'fdh' && Math.abs(n.x - nc.x) + Math.abs(n.y - nc.y) < 8)) {
    const s = nearFree(nc.x, nc.y); if (s) act('buildCabinet', { kind: y >= 2006 ? 'fttn' : 'dlc', x: s[0], y: s[1] });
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
  }
  for (const c of G.nodes) if (c.type === 'cab' && c.kind === 'dlc' && y >= 1998.6 && (c.dslPorts || 0) < 48 && G.fin.cash > 500000) act('upgradeNode', { id: c.id, what: 'dsl', arg: 48 });
  for (const c of G.nodes) if (c.type === 'cab' && c.kind === 'fttn' && y >= 2013 && !c.vectoring) act('upgradeNode', { id: c.id, what: 'vectoring' });
  const hub = G.nodes.find(n => n.type === 'hub');
  if (y >= 1991.2 && !hub.meetMe) act('upgradeNode', { id: hub.id, what: 'meetMe' });
  if (y >= 1991.2 && !hub.transitTier) act('upgradeNode', { id: hub.id, what: 'transit', arg: { tier: 't1', units: 2 } });
  if (y >= 1991 && !G.isp.enabled) act('isp', { enabled: true });
  // fiber: from 2003, overbuild one dense area per year where copper is oldest
  if (y >= 2004 && G.fin.cash > 1.5e6 && G.fin.debt < 10e6 && Math.floor(y * 12) % 4 === 0) {
    const cands = G.nodes.filter(n => (n.type === 'cab' && n.kind !== 'fdh') || n.type === 'co').filter(n => !G.nodes.some(f => f.type === 'cab' && f.kind === 'fdh' && Math.abs(f.x - n.x) + Math.abs(f.y - n.y) < 12));
    cands.sort((a, b) => (a.plantCond ?? 1) - (b.plantCond ?? 1));
    const c = cands[0];
    if (c) { const r = c.type === 'co' ? { x0: c.x - 15, y0: c.y - 15, x1: c.x + 15, y1: c.y + 15 } : c.rect; act('brush', { rect: r, order: 'fttp' }); }
  }
  // crews scale with network
  const wantCrews = Math.min(30, 3 + Math.floor(G.projects.length / 2));
  if (G.crews.line < wantCrews && G.fin.cash > 1.5e6) act('crews', { kind: 'line', delta: 1 });
  if (G.crews.repair < 2 + Math.floor(G.buildings.length / 900) && G.fin.cash > 5e5) act('crews', { kind: 'repair', delta: 1 });
  if (G.fin.debt > 0 && G.fin.cash > 2e6) act('repay', { amount: G.fin.cash - 1.5e6 });
}

const t0 = Date.now();
let lastY = 0;
G.time.paused = false;
while (G.time.year < endYear && !G.over) {
  resolveAlerts();
  G.time.paused = false;
  const m = Math.floor(G.time.year * 12);
  if (m !== lastMonth) {
    lastMonth = m; monthlyPlay();
    if (process.env.DIAG && G.time.year > +process.env.DIAG) {
      const h = G.nodes.find(n => n.type === 'hub');
      const c = G.stats.lastCauses || {};
      const tot = Object.values(c).reduce((a, v) => a + v, 0);
      console.log('  m', G.time.year.toFixed(2), 'mAvail', ((G.stats.lastMonthAvail||1)*100).toFixed(2), 'causes', Object.entries(c).map(([k,v])=>k+':'+(v/Math.max(1,tot)*100).toFixed(0)+'%').join(' '), 'hubU', (h._load?.peakUtil||0).toFixed(2), 'transit', h.transitTier, h.transitUnits, 'outLines', G._outLines, 'dmg', G.links.filter(l=>l.dmg>0).length + G.nodes.filter(n=>n.dmg>0).length);
    }
  }
  S.stepOnce();
  if (process.env.OUTS && G.time.year > +process.env.OUTS && G.time.year < +process.env.OUTS + 1) {
    const outs = G.nodes.filter(n => n.out || n.dmg).map(n => n.name + '[' + n.out + ' dmg=' + (n.dmg||0).toFixed(2) + ' pf=' + (n.powerFailUntil||0).toFixed(4) + ']');
    const lo = G.links.filter(l => l.dmg).map(l => 'link' + l.id + ':' + l.dmgCause);
    if (outs.length || lo.length) console.log('   out', G.time.year.toFixed(4), outs.join(' '), lo.join(' '), 'outLines', G._outLines, 'att', G._live.att.toFixed(1), 'fail', G._live.fail.toFixed(1), JSON.stringify(G._stepCauses), lo.length ? JSON.stringify(G.links.filter(l=>l.dmg).map(l=>[S.nodeById.get(l.a).name, S.nodeById.get(l.b).name])) : '');
  }
  if (Math.floor(G.time.year) !== lastY) {
    lastY = Math.floor(G.time.year);
    const s = S.summary();
    const lm = G.fin.lastMonth;
    console.log(lastY, `cash ${(s.cash / 1e6).toFixed(1)}M debt ${(s.debt / 1e6).toFixed(1)}M net ${(s.netMo / 1e3).toFixed(0)}k/mo lines ${s.lines} wait ${s.waiting} bb ${s.bbSubs} avail ${s.availText} m ${(s.monthAvail * 100).toFixed(3)} ${s.grade} cmpl ${s.complaintIndex.toFixed(1)} bld ${G.buildings.length} co ${G.nodes.filter(n => n.type === 'co').length} cab ${G.nodes.filter(n => n.type === 'cab').length} ${s.regime} TB ${s.dataTB.toFixed(0)} crews ${G.crews.line}/${G.crews.repair} proj ${G.projects.length}`);
    if (process.env.SHARE) { let sv=0, n=0, want=0, units=0, sat=0, out=0; for (const b of G.buildings) { if (b.constructing) continue; sv+=b.shareV; sat+=b.sat; n++; want+=b.want; units+=b.units; if (b.out) out+=b.units; } const byK={}; for (const b of G.buildings) { if (b.constructing) continue; const k=b.kind+(b.fiber?'F':''); byK[k]=byK[k]||{u:0,w:0,l:0,cl:0}; byK[k].u+=b.units; byK[k].w+=b.want; byK[k].l+=b.lines; byK[k].cl+=(b.clecFrac||0)*b.units; } console.log('   byKind', JSON.stringify(byK));
      console.log('   shareV', (sv/n).toFixed(3), 'sat', (sat/n).toFixed(3), 'want', want, 'units', units, 'outUnits', out, 'constructing', G.buildings.filter(b=>b.constructing).length); }
    if (process.env.HOT) { const hot = [...G.nodes.map(n => ({ k: n.type + (n.kind || '') + ' ' + n.name, u: n._load?.peakUtil || 0, d: n._load?.dataUtil || 0 })), ...G.links.map(l => { const a = S.nodeById.get(l.a); return { k: 'link ' + (a ? a.type + (a.kind || '') : '') + ' ' + l.tier + 'x' + l.units, u: l._load?.peakUtil || 0, d: l._load?.dataUtil || 0 }; })].sort((a, b) => b.u - a.u).slice(0, 5); console.log('   hot', hot.map(h => h.k + ' ' + h.u.toFixed(2)).join(' | ')); }
    if (process.env.CAUSES) console.log('   causes', JSON.stringify(Object.fromEntries(Object.entries(G.stats.yCause || {}).map(([k, v]) => [k, (v / Math.max(1, G.stats.yAttPrev || 1) * 100).toFixed(3) + '%']))));
    if (process.env.MONEY) console.log('   rev', JSON.stringify(G.fin.history.at(-1).rev_parts), '\n   cost', JSON.stringify(G.fin.history.at(-1).cost_parts));
  }
}
resolveAlerts();
const fsc = S.finalScore(); console.log('final', fsc.availText, fsc.grade, fsc.scoreText);
console.log('worst years'); for (const y of fsc.years.filter(y => y.avail < 0.9995)) console.log('  ', y.y, (y.avail * 100).toFixed(2), JSON.stringify(Object.fromEntries(Object.entries(y.causes || {}).map(([k, v]) => [k, (v * 100).toFixed(2)]))));
console.log('time', Date.now() - t0, 'ms');
console.log('fails', fails);
if (process.env.ALERTSUM) { console.log('alerts', Object.entries(alertCount).sort((a, b) => b[1] - a[1]).map(([k, v]) => v + '× ' + k).join('\n  ')); console.log('autopauses', pauseCount); }
if (process.env.SPEND) for (const y in spendBy) console.log(y, JSON.stringify(spendBy[y]));
console.log('save KB', (S.save().length / 1024).toFixed(0));
if (process.env.CABLE) {
  const rows = G.links.map(l => { const a = S.nodeById.get(l.a); return [a ? a.type + ':' + (a.kind || '') : '?', l.tier, l.units, l.lenKft.toFixed(1), (l.cond ?? 1).toFixed(2), l.ug]; });
  const agg = {};
  for (const l of G.links) { const a = S.nodeById.get(l.a); const k = (a ? a.type + (a.kind || '') : '?') + ':' + l.tier; agg[k] = agg[k] || { n: 0, kft: 0, units: 0 }; agg[k].n++; agg[k].kft += l.lenKft; agg[k].units += l.units; }
  console.log(agg);
}
if (process.env.WAIT) {
  const r = {};
  for (const b of G.buildings) if (b.waiting > 0) {
    const n = b.node ? S.nodeById.get(b.node) : null;
    let k = !n ? 'no-node' : b.voiceQ <= 0 ? 'too-far' : b.out ? 'out' : n.type === 'cab' && n._full ? 'cab-full:' + n.kind : 'other:' + (n.type === 'co' ? 'co' : n.kind);
    r[k] = (r[k] || 0) + b.waiting;
  }
  console.log('waiting by reason', r);
  for (const n of G.nodes) if (n.type === 'co') console.log(n.name, 'ports', n.ports, 'used', n._portLines, n.sw, JSON.stringify(n.rect));
  console.log('crewConnect cap', 160 * G.crews.line, 'projects', G.projects.length);
}
