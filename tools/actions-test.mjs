// Exercise every action path once, each in the era it unlocks, plus regression checks for past bugs.
// node tools/actions-test.mjs    (exits 1 on any failure; prints "total errors N")
//   t(name, args)        the action must succeed: an exception OR an unexpected ok:false is an error
//   x(name, args, /re/)  the action must be refused, with a message matching the pattern
//   check(label, cond)   a regression assertion
import { createSim } from '../src/sim/index.js';
import { ROAD } from '../src/config.js';
const T0 = Date.now();
const S = createSim();
S.newGame({ seed: 'actions', mode: 'sandbox' });
const G = S.state, M = S.map;
let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const show = (r, name, args, e, tag = '') => console.log((r.ok ? 'ok  ' : 'no  ') + tag + name, JSON.stringify(args).slice(0, 70), '→', r.msg, e && e.cost ? '$' + Math.round(e.cost) : '');
const call = (sim, name, args) => {
  try { const e = sim.estimate(name, args); const r = sim.act(name, args); return { e, r }; }
  catch (err) { fail(name, JSON.stringify(args).slice(0, 70), err.stack.split('\n').slice(0, 3).join(' | ')); return null; }
};
const t = (name, args, sim = S) => {
  const c = call(sim, name, args); if (!c) return { ok: false };
  show(c.r, name, args, c.e);
  if (!c.r.ok) fail('expected ok:', name, JSON.stringify(args).slice(0, 70), '→', c.r.msg);
  else if (!c.e.ok) fail('estimate refused what act accepted:', name, c.e.msg);
  return c.r;
};
const x = (name, args, re, sim = S) => {
  const c = call(sim, name, args); if (!c) return { ok: false };
  show(c.r, name, args, null, '(expected) ');
  if (c.r.ok) fail('expected a refusal:', name, JSON.stringify(args).slice(0, 70));
  else if (re && !re.test(c.r.msg || '')) fail('refused for the wrong reason:', name, '→', c.r.msg, 'wanted', String(re));
  return c.r;
};
const check = (label, cond, detail = '') => { console.log((cond ? 'ok  ' : 'BAD ') + 'check: ' + label, detail); if (!cond) fail('check:', label, detail); };
// time: step to a year (alerts dismissed), or finish every queued job at once (god mode)
const to = (year, sim = S) => { const g = sim.state; while (g.time.year < year && !g.over) { g.alerts.length = 0; g.time.paused = false; sim.stepOnce(); } g.alerts.length = 0; };
const month = (sim = S) => { const g = sim.state, d = g.time.day; while (g.time.day === d) { g.alerts.length = 0; sim.stepOnce(); } g.alerts.length = 0; };
const finish = (sim = S) => { const r = sim.act('god', { op: 'finish' }); if (!r.ok) fail('god finish', r.msg); sim.state.alerts.length = 0; };
t('god', { op: 'enable' });

const co = G.nodes.find(n => n.type === 'co'), hub = G.nodes.find(n => n.type === 'hub');
const isStreet = (px, py) => M.inb(px, py) && (M.road[M.idx(px, py)] === ROAD.LOCAL || M.road[M.idx(px, py)] === ROAD.ARTERIAL);
// nearest tile to (cx, cy) where `ok(x, y)` holds
const near = (cx, cy, ok, rmax = 60) => { for (let r = 0; r <= rmax; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (Math.max(Math.abs(dx), Math.abs(dy)) === r && M.inb(cx + dx, cy + dy) && ok(cx + dx, cy + dy)) return [cx + dx, cy + dy]; return null; };
const cabSpot = (kind, cx = co.x, cy = co.y + 4) => near(cx, cy, (px, py) => !M.road[M.idx(px, py)] && S.estimate('buildCabinet', { kind, x: px, y: py }).ok);
const tractsWhere = (node, pred) => { S.tractAt(0, 0); return M.tracts.map(tr => ({ tr, e: S.estimate('addTract', { id: node.id, tract: tr.id }) })).filter(o => o.e.tract && pred(o.e, o.tr)); };
let x0, y0;

// ---------- 1984: wiring ----------
{ const tt = S.tutorialTarget(); if (!tt) fail('no tutorial target');
  else { t('wire', { ids: [tt.id] }); t('wire', { path: [[tt.x - 5, tt.y], [tt.x + 5, tt.y]] }); x('wire', { ids: [tt.id] }, /already scheduled/); } }
x('wire', { ids: [G.buildings.find(b => b.wired).id] }, /Already wired/);
// a hand-drawn route: from an unwired home's street back to the office (wireRoute, and through wire {route})
{ const t1 = S.tutorialTarget(), a = S.nodeAccess(co.id);
  const r = t('wireRoute', { route: [S.serviceTile(t1.id), a] });
  check('wireRoute wires homes along the route', r.ok && r.homes.length > 0 && r.homes.includes(t1.id), `${r.homes && r.homes.length} homes, ${r.lenKft} kft`);
  const t2 = S.tutorialTarget();
  const r2 = t('wire', { route: [S.serviceTile(t2.id), a] });
  check('wire {route} reaches wireRoute', r2.ok && Array.isArray(r2.loops));
  x('wireRoute', { route: [[co.x - 30, co.y - 30], [co.x - 25, co.y - 30]] }, /./);
  x('wireRoute', { route: [] }, /Draw a route/); }

// ---------- 1984: service-area tracts (plain, loop-power option, cabinet option, remove) ----------
{ const plain = tractsWhere(co, e => e.ok && e.tract.homes > 0)[0];
  if (!plain) fail('no tract within reach to add');
  else {
    t('addTract', { id: co.id, tract: plain.tr.id });
    x('addTract', { id: co.id, tract: plain.tr.id }, /Already in its service area/);
    t('removeTract', { id: co.id, tract: plain.tr.id });
    x('removeTract', { id: co.id, tract: plain.tr.id }, /not part of this area/);
  }
  // too far for the office's loops: the refusal offers ways out (a cabinet for the tract, more loop power)
  const far = tractsWhere(co, e => !e.ok && e.options && e.tract.homes > 0);
  const viaPower = far.find(o => o.e.options.some(p => p.kind === 'power' && p.enabled && p.covers));
  const viaCab = far.find(o => o !== viaPower && o.e.options.some(p => p.kind === 'cabinet' && p.enabled));
  if (!viaCab) fail('no tract that needs a cabinet');
  else {
    x('addTract', { id: co.id, tract: viaCab.tr.id }, /Too far/);
    const opt = viaCab.e.options.find(p => p.kind === 'cabinet');
    const r = t(opt.action, opt.args); finish();
    const cab = S.nodeById.get(r.id);
    check('addTract via cabinet built a cabinet serving the tract', !!cab && cab.type === 'cab' && (cab.tracts || []).includes(viaCab.tr.id) && !cab.constructing, cab && cab.name);
    if (cab) { t('removeTract', { id: cab.id, tract: viaCab.tr.id }); t('demolish', { id: cab.id }); }
  }
  if (!viaPower) fail('no tract a loop-power upgrade would cover');
  else {
    x('addTract', { id: co.id, tract: viaPower.tr.id }, /Too far/);
    const opt = viaPower.e.options.find(p => p.kind === 'power');
    t(opt.action, opt.args); finish();
    t('addTract', { id: co.id, tract: viaPower.tr.id });
    check('the tract is in the area after the loop-power option', (co.tracts || []).includes(viaPower.tr.id) && co.powerTier === 1);
  }
  x('addTract', { id: hub.id, tract: 0 }, /Central Office or cabinet/); }

// ---------- 1984: the first office and its cabinets ----------
t('setRect', { id: co.id, rect: { x0: 50, y0: 50, x1: 110, y1: 110 } });
t('upgradeNode', { id: co.id, what: 'ports', arg: 2 });
if (!co.powerTier) t('upgradeNode', { id: co.id, what: 'power' });
t('upgradeNode', { id: co.id, what: 'battery' });
t('upgradeNode', { id: co.id, what: 'generator' });
t('upgradeNode', { id: co.id, what: 'seismic' });
[x0, y0] = cabSpot('sai'); const sai = t('buildCabinet', { kind: 'sai', x: x0, y: y0 });
[x0, y0] = cabSpot('dlc', co.x + 6, co.y - 6); const dlc = t('buildCabinet', { kind: 'dlc', x: x0, y: y0 });
// B4: cable drawn from a cabinet that is still being built waits for it, and goes when the cabinet does
{ const s = near(co.x - 14, co.y + 14, (px, py) => isStreet(px, py) && isStreet(px + 3, py) && !G.dist[M.idx(px, py)] && S.estimate('buildCabinet', { kind: 'dlc', x: px, y: py }).ok);
  const c = t('buildCabinet', { kind: 'dlc', x: s[0], y: s[1] });
  const cab = S.nodeById.get(c.id), a = S.nodeAccess(c.id);
  const far = near(a[0], a[1], (px, py) => isStreet(px, py) && !G.dist[M.idx(px, py)] && Math.abs(px - a[0]) + Math.abs(py - a[1]) >= 3);
  const w = S.act('wire', { route: [a, far] });
  if (w.ok) {
    const job = G.projects.find(p => p.id === w.id), cabJobs = G.projects.filter(p => p.apply.id === cab.id).map(p => p.id);
    check('B4 setup: no cable at the new cabinet yet', !G.dist[M.idx(a[0], a[1])]);
    check('B4 a route off a cabinet under construction waits for its jobs', (job.after || []).some(id => cabJobs.includes(id)), `after ${JSON.stringify(job.after)} cabinet jobs ${cabJobs}`);
    for (let k = 0; k < 6; k++) S.stepOnce();
    check('B4 no cable or drops laid before the cabinet is in service', !(job.done > 0));
    t('demolish', { id: cab.id });
    check('B4 demolishing the cabinet calls the waiting job off', !G.projects.includes(job));
  } else { fail('B4 setup: route from the new cabinet refused:', w.msg); t('demolish', { id: cab.id }); }
}
t('rule', { key: 'allowCoils', value: 'yes' });
to(1984.3); finish();
t('upgradeNode', { id: sai.id, what: 'coils', arg: true });
t('upgradeNode', { id: sai.id, what: 'convert', arg: 'dlc' });
t('upgradeLink', { id: co.link, tier: 't1', units: 4 });
t('undergroundLink', { id: co.link });
t('brush', { rect: { x0: 60, y0: 60, x1: 80, y1: 80 }, order: 'underground' });
t('crews', { kind: 'line', delta: 2 }); t('crews', { kind: 'repair', delta: 1 });
t('ads', { level: 2 });
x('rd', { key: 'dsl' }, /Available 1993/);
x('usfBid', { rect: { x0: 0, y0: 0, x1: 159, y1: 159 } }, /opens in 1998/);
x('buildCabinet', { kind: 'fttn', x: x0, y: y0 + 1 }, /isn't available until/);

// ---------- 1987: digital switch, a second office ----------
to(1987); finish();
t('upgradeNode', { id: co.id, what: 'switch' });
const coSite = near(co.x + 26, co.y - 20, (px, py) => S.estimate('buildCO', { x: px, y: py }).ok);
const co2r = coSite ? t('buildCO', { x: coSite[0], y: coSite[1] }) : (fail('no site for a second Central Office'), {});
x('buildCO', { x: co.x + 3, y: co.y + 3 }, /./);
finish();

// ---------- 1991–1992: the online boom, ISPs, cell backhaul ----------
to(1991.3); finish();
t('upgradeNode', { id: co.id, what: 'modems', arg: 96 });
t('isp', { enabled: true, priceMult: 0.9 });
t('upgradeNode', { id: hub.id, what: 'meetMe' });
t('upgradeNode', { id: hub.id, what: 'transit', arg: { tier: 't1', units: 2 } });
t('upgradeNode', { id: hub.id, what: 'ld', arg: { tier: 't1', units: 6 } });
finish(); to(1992.5);
if (!G.nodes.some(n => n.type === 'tower')) t('god', { op: 'disaster', kind: 'tower' });
G.alerts.length = 0;
const tower = G.nodes.find(n => n.type === 'tower');
t('buildLink', { a: tower.id, b: co.id });
x('buildLink', { a: tower.id, b: co.id }, /already has backhaul/);
t('demolish', { id: tower.id }); // drops the backhaul contract
x('demolish', { id: hub.id }, /hub/);
// B7: switch ports after a load include the local ISPs' PRI lines, as at month-end
{ month();
  const isps = G.nodes.filter(n => n.type === 'isp');
  const ispLines = isps.reduce((a, n) => a + (n.lines || 0), 0);
  const running = G.nodes.filter(n => n.type === 'co').map(n => n.name + ' ' + n._portLines).join(', ');
  const L = createSim(); L.load(S.save());
  const loaded = L.state.nodes.filter(n => n.type === 'co').map(n => n.name + ' ' + n._portLines).join(', ');
  check('B7 setup: ISPs hold PRI lines', isps.length > 0 && ispLines > 0, `${isps.length} ISPs, ${ispLines} lines`);
  check('B7 port count after load equals the month-end count', running === loaded, `running [${running}] loaded [${loaded}]`); }
// B6: removing a Central Office takes every cable that ends on it; towers and ISPs are not left pointing at it
{ const s = near(co.x - 30, co.y + 26, (px, py) => S.estimate('buildCO', { x: px, y: py }).ok);
  const r = t('buildCO', { x: s[0], y: s[1] }); const c3 = S.nodeById.get(r.id);
  t('setRect', { id: c3.id, rect: { x0: c3.x, y0: c3.y, x1: c3.x + 1, y1: c3.y + 1 } }); // serves nobody
  finish();
  t('buildLink', { a: tower.id, b: c3.id });
  const isp = G.nodes.find(n => n.type === 'isp');
  const home = isp.co;
  isp.co = c3.id; // as if its building were in the new office's area
  t('ispBackhaul', { id: isp.id });
  finish(); month();
  isp.co = c3.id;
  const cell = G.fin.lastMonth.rev.cellBackhaul;
  check('B6 setup: backhaul to the new office earns', cell > 0 && tower.backhaul != null && isp.backhaul != null, `cell backhaul $${Math.round(cell)}/mo`);
  t('demolish', { id: c3.id });
  const dangling = G.links.filter(l => !S.nodeById.get(l.a) || !S.nodeById.get(l.b)).length;
  check('B6 no cable is left with a missing end', dangling === 0, `${dangling} dangling`);
  check('B6 the tower has no backhaul and asks again', tower.backhaul == null && G.alerts.some(a => a.nodeId === tower.id && a.choices.some(c => c.key === 'tower_build')));
  check('B6 the ISP is re-homed with no stale backhaul', isp.co === home && isp.backhaul == null, `co ${isp.co} (was ${home})`);
  const al = G.alerts.find(a => a.nodeId === tower.id); if (al) t('alert', { id: al.id, choice: 'tower_build' });
  check('B6 the tower can be connected again', tower.backhaul != null && !!S.nodeById.get(S.linkById.get(tower.backhaul).b));
  finish(); month(); month();
  check('B6 the ISP gets its lines back from the office that serves it', isp.lines > 0 && isp.co === home, `${isp.lines} lines`);
  // a cabinet too: nothing may be left hanging off a removed site
  const cs = cabSpot('dlc', co.x - 8, co.y - 8), cr = t('buildCabinet', { kind: 'dlc', x: cs[0], y: cs[1] }); finish();
  t('demolish', { id: tower.id }); t('buildLink', { a: tower.id, b: cr.id }); finish();
  t('demolish', { id: cr.id });
  check('B6 demolishing a cabinet leaves no dangling cable', G.links.every(l => S.nodeById.get(l.a) && S.nodeById.get(l.b)) && tower.backhaul == null);
  G.alerts.length = 0; }

// ---------- 1994–1998: DSL research, colocation, DSL, USF ----------
to(1994);
t('rd', { key: 'dsl' });
x('rd', { key: 'dsl' }, /Already funded/);
x('upgradeNode', { id: co.id, what: 'dsl', arg: 96 }, /DSL arrives/);
to(1998.5); finish();
t('upgradeNode', { id: co.id, what: 'colo' });
t('upgradeNode', { id: co.id, what: 'dsl', arg: 96 });
t('upgradeNode', { id: dlc.id, what: 'dsl', arg: 48 });
t('usfBid', { rect: { x0: 0, y0: 0, x1: 159, y1: 159 } });
x('usfBid', { rect: { x0: 0, y0: 0, x1: 159, y1: 159 } }, /No unsubsidized/);

// ---------- 2002: fiber to the home ----------
to(2002); finish();
t('rd', { key: 'fiber' });
t('upgradeNode', { id: co.id, what: 'dsl', arg: 96 });
t('brush', { rect: { x0: 70, y0: 70, x1: 95, y1: 95 }, order: 'fttp' });
t('upgradeNode', { id: co.id, what: 'olt', arg: 'bpon' });
finish();
// B3: a tract added to a fiber hub is paid for (fiber pass + OLT ports), limited in size, and lays fiber cable
{ const big = G.nodes.find(n => n.type === 'cab' && n.kind === 'fdh');
  const tooBig = tractsWhere(big, e => !e.ok && /Too big/.test(e.msg))[0];
  check('B3 a full-size hub is refused more tracts', !!tooBig);
  const r0 = tooBig ? x('addTract', { id: big.id, tract: tooBig.tr.id }, /Too big for one fiber hub/) : {};
  check('B3 the refusal offers a hub for the tract', (r0.options || []).some(o => o.kind === 'fiberHub'));
  // a small hub beside an unlit tract it can take in whole
  let pick = null;
  for (const tr of M.tracts) {
    if (pick) break;
    if (tr.x1 - tr.x0 > 28 || tr.y1 - tr.y0 > 28 || S.tractInfo(tr.id).units < 40) continue;
    if (G.buildings.some(b => b.fiber && b.x >= tr.x0 && b.x <= tr.x1 && b.y >= tr.y0 && b.y <= tr.y1)) continue;
    const s = near(Math.round(tr.cx), Math.round(tr.cy), (px, py) => px > tr.x0 && px < tr.x1 && py > tr.y0 && py < tr.y1 && !M.road[M.idx(px, py)] && S.estimate('buildCabinet', { kind: 'fdh', x: px, y: py, rect: { x0: px, y0: py, x1: px + 1, y1: py + 1 } }).ok, 8);
    if (s) pick = { tr, s };
  }
  if (!pick) fail('B3 setup: no tract for a small fiber hub');
  else {
    const { tr, s } = pick;
    const h = t('buildCabinet', { kind: 'fdh', x: s[0], y: s[1], rect: { x0: s[0], y0: s[1], x1: s[0] + 1, y1: s[1] + 1 } }); finish();
    const fdh = S.nodeById.get(h.id), pco = S.nodeById.get(fdh.parent);
    const e = S.estimate('addTract', { id: fdh.id, tract: tr.id });
    const olt0 = pco.olt.ports, hub0 = fdh.oltPorts, cap0 = G._monthCapex || 0, fd0 = Object.keys(G.fdist).length;
    const r = t('addTract', { id: fdh.id, tract: tr.id });
    const wantCost = e.units * 900 * 0.85 + e.oltPorts * 9000; // fttpPassPerUnit with fiber R&D + BPON ports
    check('B3 adding a tract to a fiber hub costs the fiber pass and OLT ports', r.cost > 0 && Math.abs(r.cost - wantCost) < 1, `$${Math.round(r.cost)} for ${e.units} units, ${e.oltPorts} ports`);
    check('B3 estimate equals charge', r.cost === e.cost && Math.abs((G._monthCapex || 0) - cap0 - e.cost) < 1e-6);
    check('B3 OLT ports are added at the CO and counted on the hub', pco.olt.ports === olt0 + e.oltPorts && fdh.oltPorts === hub0 + e.oltPorts && e.oltPorts === Math.ceil(e.units * 0.6 / 32));
    check('B3 the tract joins the area only when the crew has passed it', !(fdh.tracts || []).includes(tr.id) && G.projects.some(p => p.apply.t === 'tractPass'));
    x('addTract', { id: fdh.id, tract: tr.id }, /already passing/);
    finish();
    check('B3 fiber street cable is laid in the tract', (fdh.tracts || []).includes(tr.id) && Object.keys(G.fdist).length > fd0, `${fd0} → ${Object.keys(G.fdist).length} fiber tiles`);
    const more = tractsWhere(fdh, ee => ee.ok);
    check('B3 a hub cannot take tracts without limit', more.length === 0, `${more.length} more tracts would be accepted`);
    t('removeTract', { id: fdh.id, tract: tr.id });
    check('B3 removeTract hands the OLT ports back', pco.olt.ports === olt0 && fdh.oltPorts === hub0);
    t('addTract', { id: fdh.id, tract: tr.id });
    t('demolish', { id: fdh.id });
    check('B3 demolishing the hub hands back all its ports and drops the job', pco.olt.ports === olt0 - hub0 && !G.projects.some(p => p.apply.t === 'tractPass'), `${olt0} → ${pco.olt.ports}`);
  } }
to(2004.5);
console.log('fiber bldgs', G.buildings.filter(b => b.fiber).length, 'bb', G._bb);
t('upgradeNode', { id: co.id, what: 'dsl2' });

// ---------- 2006–2017: FTTN, GPON, vectoring, XGS ----------
to(2006.2); finish();
t('brush', { rect: { x0: 50, y0: 85, x1: 70, y1: 100 }, order: 'fttn' });
to(2008.2); finish();
t('brush', { rect: { x0: 70, y0: 70, x1: 95, y1: 95 }, order: 'ontBattery' });
t('brush', { rect: { x0: 0, y0: 0, x1: 159, y1: 159 }, order: 'batteries' });
t('upgradeNode', { id: co.id, what: 'olt', arg: 'gpon' });
t('rule', { key: 'autoFttp', value: '$5k/mo' });
x('rule', { key: 'autoFttp', value: 'sometimes' }, /Unknown rule/);
to(2011); finish();
t('rd', { key: 'vector' });
const fttn = G.nodes.find(n => n.kind === 'fttn');
if (!fttn) fail('no FTTN cabinet to vector'); else t('upgradeNode', { id: fttn.id, what: 'vectoring' });
to(2016.1); finish();
t('upgradeNode', { id: co.id, what: 'shake' });
x('upgradeNode', { id: co.id, what: 'shake' }, /Already in progress/);
if (G.nodes.some(n => n.coils)) t('brush', { rect: { x0: 0, y0: 0, x1: 159, y1: 159 }, order: 'removeCoils' }); else x('brush', { rect: { x0: 0, y0: 0, x1: 159, y1: 159 }, order: 'removeCoils' }, /No load coils/);
t('borrow', { amount: 1e6 }); t('repay', { amount: 5e5 });
t('setting', { key: 'colorblind', value: true });
to(2017.5); finish();
t('upgradeNode', { id: co.id, what: 'olt', arg: 'xgs' });
t('demolish', { id: dlc.id });
x('demolish', { id: dlc.id }, /Nothing to remove/);
x('nonsense', {}, /Unknown action/);
to(2026.5);
check('the game ends in 2026', !!G.over);

// ---------- views, layers, save/load ----------
try {
  for (const n of G.nodes) S.inspect({ type: 'node', id: n.id });
  for (const b of G.buildings.slice(0, 50)) S.inspect({ type: 'building', id: b.id });
  for (const l of G.links) S.inspect({ type: 'link', id: l.id });
  S.summary(); S.reportView(); S.companyView(); S.rulesView(); S.buildMenu(); S.sampleFlows(200); S.workView();
  for (const L of ['copper', 'fiber', 'power', 'sat', 'traffic', 'hazard']) { for (const b of G.buildings.slice(0, 100)) S.layerColor(L, b); for (const n of G.nodes) S.layerColor(L, n); for (const l of G.links) S.layerColor(L, l); }
} catch (err) { fail('views', err.stack.split('\n').slice(0, 3).join(' | ')); }
{ const SR = createSim(); const okL = SR.load(S.save());
  check('save → load', okL && SR.state.buildings.length === G.buildings.length && SR.state.nodes.length === G.nodes.length, `year ${SR.state && SR.state.time.year.toFixed(2)} bld ${SR.state && SR.state.buildings.length}`); }
check('no cable with a missing end anywhere', G.links.every(l => S.nodeById.get(l.a) && S.nodeById.get(l.b)));
console.log('year', G.time.year.toFixed(2), 'over', !!G.over, 'nodes', G.nodes.length, 'fiber bldgs', G.buildings.filter(b => b.fiber).length, 'errors so far', bad);

// ---------- god mode and fast-forward on a fresh game ----------
{
  const S2 = createSim(); S2.newGame({ seed: 'god', god: true });
  const g = (args) => t('god', args, S2);
  g({ op: 'cash', amount: 5e6 }); g({ op: 'crews', line: 8, repair: 4 }); g({ op: 'opt', key: 'instant', value: true });
  for (const k of ['quake', 'fire', 'flood', 'wind', 'heat', 'psps', 'tower', 'fault']) g({ op: 'disaster', kind: k });
  g({ op: 'repair' }); g({ op: 'wireAll' }); g({ op: 'finish' }); g({ op: 'opt', key: 'instant', value: false });
  x('god', { op: 'disaster', kind: 'locusts' }, /Unknown disaster/, S2);
  try {
    // B1 + B2: the autopilot plays every month whatever the per-call budget, and the player's rules come back
    S2.state.rules.autoConnect = 'off'; S2.state.rules.autoPorts = 'alert';
    const rules0 = JSON.stringify(S2.state.rules);
    for (const [budget, until] of [[3, 1986], [40, 1988], [200, 1992]]) {
      let turns = 0, calls = 0, r, rulesKept = true, saveKept = true;
      const seen = new Set(), d0 = S2.state.time.day;
      S2._apTurn = (d) => { turns++; seen.add(d); };
      do {
        r = S2.fastForward(until, { autopilot: true, budgetMs: budget }); calls++;
        if (JSON.stringify(S2.state.rules) !== rules0) rulesKept = false;
        if (calls === 3 && JSON.stringify(JSON.parse(S2.save()).rules) !== rules0) saveKept = false;
      } while (!r.done && calls < 100000);
      const months = S2.state.time.day - d0;
      check(`B1 autopilot played every month (budget ${budget} ms)`, r.done && turns === months && seen.size === months, `${turns} turns in ${months} months over ${calls} calls`);
      check(`B2 the player's rules survive the jump (budget ${budget} ms)`, rulesKept && saveKept && JSON.stringify(S2.state.rules) === rules0);
    }
    S2.fastForward(1993, { autopilot: true, budgetMs: 5 }); S2.cancelFastForward();
    check('B2 the player\'s rules survive a cancelled jump', JSON.stringify(S2.state.rules) === rules0 && S2.state.time.paused);
    console.log('fastForward autopilot →', S2.state.time.year.toFixed(2), 'lines', S2.state._lines, 'wired', S2.state.buildings.filter(b => b.wired).length);
    let r, n = 0; do { r = S2.fastForward(1996, { autopilot: false, budgetMs: 200 }); n++; } while (!r.done && n < 800);
    check('fastForward without the autopilot', r.done && r.year >= 1996, r.year.toFixed(2));
    const S3 = createSim(); const okL = S3.load(S2.save());
    check('god reload', okL, `dist tiles ${okL && Object.keys(S3.state.dist).length} wired ${okL && S3.state.buildings.filter(b => b.wired).length}`);
  } catch (err) { fail('fastForward', err.stack.split('\n').slice(0, 4).join(' | ')); }
}
console.log('total errors', bad, '·', ((Date.now() - T0) / 1000).toFixed(1), 's');
process.exit(bad ? 1 : 0);
