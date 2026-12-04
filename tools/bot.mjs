// A reasonably competent scripted player, for balancing. node tools/bot.mjs [endYear] [seed]
import { createSim } from '../src/sim/index.js';
import { CABINETS, LINK_TIERS } from '../src/config.js';
import { autopilotMonth, autopilotAlerts } from '../src/sim/autopilot.js';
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
S._apFail = (name, args, r) => { fails[name + ':' + (args.what || args.order || args.kind || '')] = r.msg; };
S._apLog = (k, a, pick) => { if (process.env.ALERTS) console.log('  ALERT', G.time.year.toFixed(2), a.title, '->', pick.key); };

let lastMonth = -1;
const t0 = Date.now();
let lastY = 0;
G.time.paused = false;
while (G.time.year < endYear && !G.over) {
  autopilotAlerts(S);
  G.time.paused = false;
  const m = G.time.day; // one day = one month
  if (m !== lastMonth) {
    lastMonth = m; autopilotMonth(S);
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
autopilotAlerts(S);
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
