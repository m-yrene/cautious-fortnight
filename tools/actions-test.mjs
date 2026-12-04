// Exercise every action path once at several eras; fail loudly on exceptions.
import { createSim } from '../src/sim/index.js';
const S = createSim();
S.newGame({ seed: 'actions', mode: 'sandbox' });
const G = S.state;
let bad = 0;
const t = (name, args) => {
  try { const e = S.estimate(name, args); const r = S.act(name, args); console.log((r.ok ? 'ok  ' : 'no  ') + name, JSON.stringify(args).slice(0, 60), '→', r.msg, e.cost ? '$' + Math.round(e.cost) : ''); return r; }
  catch (err) { bad++; console.log('ERR ', name, err.stack.split('\n').slice(0, 3).join(' | ')); return { ok: false }; }
};
const run = (years) => { const end = G.time.year + years; while (G.time.year < end) { G.alerts.length = 0; G.time.paused = false; S.stepOnce(); } };
const co = G.nodes.find(n => n.type === 'co'), hub = G.nodes.find(n => n.type === 'hub');
const free = () => { for (let r = 3; r < 30; r++) for (let dx = -r; dx <= r; dx++) { const x = co.x + dx, y = co.y + r; const i = S.map.idx(x, y); if (S.bAt[i] < 0 && S.nAt[i] < 0 && !S.map.road[i] && S.map.terrain[i] === 0) return [x, y]; } };
// wiring: one home, a dragged street, a home that is already wired
{ const tt = S.tutorialTarget(); if (!tt) { bad++; console.log('ERR no tutorial target'); }
  else { t('wire', { ids: [tt.id] }); t('wire', { path: [[tt.x - 5, tt.y], [tt.x + 5, tt.y]] }); t('wire', { ids: [tt.id] }); } }
const wired0 = G.buildings.find(b => b.wired); t('wire', { ids: [wired0.id] });
t('setRect', { id: co.id, rect: { x0: 50, y0: 50, x1: 110, y1: 110 } });
t('upgradeNode', { id: co.id, what: 'ports', arg: 2 });
t('upgradeNode', { id: co.id, what: 'power' });
t('upgradeNode', { id: co.id, what: 'battery' });
t('upgradeNode', { id: co.id, what: 'generator' });
t('upgradeNode', { id: co.id, what: 'seismic' });
let [x, y] = free(); const sai = t('buildCabinet', { kind: 'sai', x, y });
[x, y] = free(); const dlc = t('buildCabinet', { kind: 'dlc', x, y });
G.rules.allowCoils = 'yes';
run(0.3);
t('upgradeNode', { id: sai.id, what: 'coils', arg: true });
t('upgradeNode', { id: sai.id, what: 'convert', arg: 'dlc' });
t('upgradeLink', { id: co.link, tier: 't1', units: 4 });
t('undergroundLink', { id: co.link });
t('brush', { rect: { x0: 60, y0: 60, x1: 80, y1: 80 }, order: 'underground' });
run(2.5);
t('upgradeNode', { id: co.id, what: 'switch' });
[x, y] = [co.x + 30, co.y - 20]; t('buildCO', { x, y });
run(5);
t('upgradeNode', { id: co.id, what: 'modems', arg: 96 });
t('isp', { enabled: true, priceMult: 0.9 });
t('upgradeNode', { id: hub.id, what: 'meetMe' });
t('upgradeNode', { id: hub.id, what: 'transit', arg: { tier: 't1', units: 2 } });
t('upgradeNode', { id: hub.id, what: 'ld', arg: { tier: 't1', units: 6 } });
t('rd', { key: 'dsl' });
const tower = G.nodes.find(n => n.type === 'tower');
if (tower) t('buildLink', { a: tower.id, b: co.id });
run(6);
t('upgradeNode', { id: co.id, what: 'colo' });
t('upgradeNode', { id: co.id, what: 'dsl', arg: 96 });
t('upgradeNode', { id: dlc.id, what: 'dsl', arg: 48 });
t('usfBid', { rect: { x0: 0, y0: 0, x1: 159, y1: 60 } });
run(4);
t('upgradeNode', { id: co.id, what: 'dsl', arg: 96 });
t('brush', { rect: { x0: 70, y0: 70, x1: 95, y1: 95 }, order: 'fttp' });
t('upgradeNode', { id: co.id, what: 'olt', arg: 'bpon' });
run(5);
console.log('fiber bldgs after BPON', G.buildings.filter(b => b.fiber).length, 'bb', G._bb);
t('brush', { rect: { x0: 50, y0: 85, x1: 70, y1: 100 }, order: 'fttn' });
t('upgradeNode', { id: co.id, what: 'dsl2' });
run(4);
t('brush', { rect: { x0: 70, y0: 70, x1: 95, y1: 95 }, order: 'ontBattery' });
t('brush', { rect: { x0: 0, y0: 0, x1: 159, y1: 159 }, order: 'batteries' });
t('upgradeNode', { id: co.id, what: 'olt', arg: 'gpon' });
run(6);
t('upgradeNode', { id: co.id, what: 'shake' });
const fttn = G.nodes.find(n => n.kind === 'fttn'); if (fttn) t('upgradeNode', { id: fttn.id, what: 'vectoring' });
t('upgradeNode', { id: co.id, what: 'shake' });
t('brush', { rect: { x0: 40, y0: 40, x1: 120, y1: 120 }, order: 'removeCoils' });
t('crews', { kind: 'line', delta: 2 }); t('crews', { kind: 'repair', delta: 1 });
t('borrow', { amount: 1e6 }); t('repay', { amount: 5e5 });
t('ads', { level: 2 });
t('rule', { key: 'autoFttp', value: '$5k/mo' });
run(4);
t('upgradeNode', { id: co.id, what: 'olt', arg: 'xgs' });
const c2 = G.nodes.find(n => n.type === 'cab' && n.kind === 'dlc'); if (c2) t('demolish', { id: c2.id });
run(10);
for (const n of G.nodes.slice(0, 6)) S.inspect({ type: 'node', id: n.id });
for (const b of G.buildings.slice(0, 50)) S.inspect({ type: 'building', id: b.id });
for (const l of G.links) S.inspect({ type: 'link', id: l.id });
S.summary(); S.reportView(); S.companyView(); S.rulesView(); S.buildMenu(); S.sampleFlows(200);
for (const L of ['copper', 'fiber', 'power', 'sat', 'traffic', 'hazard']) { for (const b of G.buildings.slice(0, 100)) S.layerColor(L, b); for (const n of G.nodes) S.layerColor(L, n); for (const l of G.links) S.layerColor(L, l); }
const saved = S.save(); const SR = (await import('../src/sim/index.js')).createSim(); console.log('reload', SR.load(saved), 'year', SR.state.time.year.toFixed(2), 'bld', SR.state.buildings.length);
console.log('year', G.time.year.toFixed(2), 'over', !!G.over, 'nodes', G.nodes.length, 'fiber bldgs', G.buildings.filter(b => b.fiber).length, 'errors', bad);

// god mode + fast-forward on a fresh game
{
  const S2 = createSim(); S2.newGame({ seed: 'god', god: true });
  const t2 = (name, args) => { try { const r = S2.act(name, args); console.log((r.ok ? 'ok  ' : 'no  ') + 'god ' + JSON.stringify(args), '→', r.msg); return r; } catch (err) { bad++; console.log('ERR god', err.stack.split('\n').slice(0, 3).join(' | ')); return { ok: false }; } };
  t2('god', { op: 'cash', amount: 5e6 }); t2('god', { op: 'crews', line: 8, repair: 4 }); t2('god', { op: 'opt', key: 'instant', value: true });
  for (const k of ['quake', 'fire', 'flood', 'wind', 'heat', 'psps', 'tower', 'fault']) t2('god', { op: 'disaster', kind: k });
  t2('god', { op: 'repair' }); t2('god', { op: 'wireAll' }); t2('god', { op: 'finish' }); t2('god', { op: 'opt', key: 'instant', value: false });
  try {
    let r, n = 0; do { r = S2.fastForward(1992, { autopilot: true, budgetMs: 200 }); n++; } while (!r.done && n < 400);
    console.log('fastForward autopilot →', r.year.toFixed(2), 'lines', S2.state._lines, 'wired', S2.state.buildings.filter(b => b.wired).length);
    do { r = S2.fastForward(1996, { autopilot: false, budgetMs: 200 }); n++; } while (!r.done && n < 800);
    console.log('fastForward skip →', r.year.toFixed(2));
    const S3 = createSim(); const ok = S3.load(S2.save());
    console.log('god reload', ok, 'dist tiles', Object.keys(S3.state.dist).length, 'wired', S3.state.buildings.filter(b => b.wired).length);
    if (!ok) bad++;
  } catch (err) { bad++; console.log('ERR fastForward', err.stack.split('\n').slice(0, 4).join(' | ')); }
}
console.log('total errors', bad);
process.exit(bad ? 1 : 0);
