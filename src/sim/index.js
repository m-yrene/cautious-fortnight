// Party Line sim: createSim() → the Sim API described in docs/ARCHITECTURE.md.
import {
  VERSION, START_YEAR, END_YEAR, DAY_SECONDS_1X, SIM_STEP_HOURS, SIM_MAX_STEPS_PER_UPDATE, BUILD_TIME_SCALE, RULE_DEFS, CREWS, CO_DEFAULT_RECT,
  LINK_TIERS, gradeFor, curveAt, PRICES, START_WIRED, MAP_W, MAP_H, BUILDING_KINDS,
} from '../config.js';
import { makeRng, hashSeed } from '../rng.js';
import { generateMap } from './mapgen.js';
import { rebuildIndex, assignServing, autoRoute, linkLenKft, routeOf, coOf, isLive, nodeCenter } from './network.js';
import { trafficStep, sampleFlows } from './traffic.js';
import { monthly, growth, unlockRect, creditLimitOf, hash01 } from './economy.js';
import { timeline, rollDisasters, processWarnings, repairs, expirePower, yearly, refreshOutages, powerCut } from './events.js';
import { ACTIONS, progressProjects, spend, addProject, affordable, cancelProjectsFor, countPorts } from './actions.js';
import { automation } from './automation.js';
import { computePower, prewire, serviceTile, nodeAccess } from './plant.js';
import { tractAt, ensureTracts } from './areas.js';
import { tractInfo, legsOf } from './routing.js';
import { workView, crewStep, syncCrewSlots, repairCapFor } from './work.js';
import { autopilotMonth, autopilotAlerts, autopilotRules } from './autopilot.js';
import * as V from './views.js';
import { fmtMoney, inRect } from './util.js';

export function createSim() {
  const listeners = {};
  const S = {
    map: null, state: null, rng: null,
    on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); return () => { listeners[ev] = listeners[ev].filter(f => f !== fn); }; },
    emit(ev, data) { for (const fn of listeners[ev] || []) { try { fn(data); } catch (e) { console.error(e); } } },
  };

  // ---------- internal helpers exposed to modules ----------
  S.reindex = () => rebuildIndex(S);
  // hooks for events.js (owned elsewhere): jobs on a removed link go away; repairs only where a crew is on site
  S.cancelProjectsFor = (q) => cancelProjectsFor(S, q);
  S.repairCap = (o, dy) => repairCapFor(S, o, dy);
  S.news = (text, kind = 'news', x, y, chance = 1) => {
    if (chance < 1 && S.rng() > chance) return;
    const G = S.state;
    G.events.push({ y: G.time.year, text, kind, x, ty: y });
    if (G.events.length > 250) G.events.shift();
    S.emit('news', { y: G.time.year, text, kind, x, ty: y });
  };
  S.alert = (a) => {
    const G = S.state;
    const al = { id: G.nextId++, terms: [], choices: [{ key: 'ok', label: 'OK' }], focus: null, ...a, y: G.time.year };
    G.alerts.push(al);
    S.emit('alert', al);
    return al;
  };
  S.autopause = (reason) => {
    const G = S.state;
    const kind = reason === 'disaster' ? 'disaster' : reason === 'fine' ? 'fine' : reason === 'era' ? 'era' : 'saturation';
    if (kind === 'disaster' && !G.settings.autopause.disaster) return;
    if (kind === 'fine' && !G.settings.autopause.fine) return;
    if (kind === 'saturation' && !G.settings.autopause.saturation) return;
    G.time.paused = true;
    if (kind === 'saturation') S.alert({ kind: 'saturation', title: 'Busy Signals!', text: reason, terms: ['Busy Hour', 'Erlang'], choices: [{ key: 'ok', label: 'Show me' }], focus: worstNodePos() });
    S.emit('autopause', reason);
  };
  S.disaster = (d) => {
    S.news(d.title + ': ' + d.text, 'disaster', d.x, d.y);
    // minor events go to the news ticker only; real damage gets a card and a pause
    if (!d.minor) {
      S.alert({ kind: 'disaster', title: d.title, text: d.text, terms: d.kind === 'psps' ? ['PSPS'] : [], choices: [{ key: 'ok', label: 'Send the crews' }], focus: { x: d.x, y: d.y } });
      S.autopause('disaster');
    }
    S.emit('disaster', d);
  };
  function worstNodePos() {
    let best = null, bv = -1;
    for (const n of S.state.nodes) { const v = n._load ? Math.max(n._load.block || 0, n._bSw || 0) : 0; if (v > bv) { bv = v; best = n; } }
    return best ? { x: best.x, y: best.y } : null;
  }

  S.resolveAlert = (id, choice) => {
    const G = S.state;
    const al = G.alerts.find(a => a.id === id);
    if (!al) return { ok: false, msg: 'No such alert' };
    G.alerts = G.alerts.filter(a => a !== al);
    const c = (al.choices || []).find(c => c.key === choice) || {};
    if (c.action) { const r = S.act(c.action, c.args || {}); if (!r.ok) S.news(r.msg, 'warn'); }
    switch (choice) {
      case 'isp_on': G.isp.enabled = true; {
        const co = G.nodes.find(n => n.type === 'co' && isLive(n));
        if (co && !co.modems) { const r = S.act('upgradeNode', { id: co.id, what: 'modems', arg: 48 }); if (!r.ok) S.news(r.msg, 'warn'); }
      } break;
      case 'rd_dsl': { const r = S.act('rd', { key: 'dsl' }); if (!r.ok) S.news(r.msg, 'warn'); } break;
      case 'decree': G.reg.decree = { amount: G.reg.pendingFine || 0, spent: 0, deadline: G.time.year + 2 }; S.news(`Consent agreement signed: invest ${fmtMoney(G.reg.decree.amount)} in the network by ${Math.floor(G.reg.decree.deadline)}.`, 'reg'); break;
      case 'pay': { const f = G.reg.pendingFine || 0; G.fin.cash -= f; G._monthFines = (G._monthFines || 0) + f; G.reg.strikes++; S.news(`Paid a ${fmtMoney(f)} fine. Strike ${G.reg.strikes}.`, 'reg'); break; }
      case 'contest': if (S.rng() < 0.35) S.news('The commission dropped the fine after hearings.', 'reg'); else { const f = (G.reg.pendingFine || 0) * 1.25; G.fin.cash -= f; G._monthFines = (G._monthFines || 0) + f; G.reg.strikes++; S.news(`Lost the hearing: ${fmtMoney(f)} fine plus legal costs.`, 'reg'); } break;
      case 'prestage':
        if (!affordable(S, 60000)) { S.news('Not enough cash or credit to pre-stage repair crews.', 'warn'); break; }
        spend(S, 60000, null, false); G._monthOther = (G._monthOther || 0) + 60000; G._prestaged = G.time.year + 0.1; break;
      case 'generators': {
        if (!affordable(S, 90000)) { S.news('Not enough cash or credit to rent generators.', 'warn'); break; }
        spend(S, 90000, null, false); G._monthOther = (G._monthOther || 0) + 90000;
        for (const n of G.nodes) if (n.type === 'cab' || n.type === 'tower') n.tempGen = G.time.year + 0.06;
        break;
      }
      case 'tower_build': {
        const t = S.nodeById.get(al.nodeId);
        if (t) {
          const co = nearestLiveCO(t.x, t.y);
          if (co) { const r = S.act('buildLink', { a: t.id, b: co.id }); S.news(r.ok ? `Backhaul to ${t.name} under construction.` : r.msg, r.ok ? 'build' : 'warn'); }
        }
        break;
      }
      case 'refi': G.fin.debt += 3e6; G.fin.cash += 3e6; break;
    }
    G._rev.layer++;
    return { ok: true, msg: '' };
  };
  function nearestLiveCO(x, y) {
    let best = null, bd = Infinity;
    for (const n of S.state.nodes) if (n.type === 'co' && isLive(n)) { const d = Math.abs(n.x - x) + Math.abs(n.y - y); if (d < bd) { bd = d; best = n; } }
    return best;
  }

  // ---------- new game ----------
  S.newGame = ({ seed = 'party-line', mode = 'normal', god = false } = {}) => {
    S.map = generateMap(seed);
    S.rng = makeRng('sim:' + seed);
    S.builtLots = null; S._access = null; S._distTrees = null; S.power = null;
    const M = S.map;
    const rules = {}; for (const r of RULE_DEFS) rules[r.key] = r.def;
    acc = 0; lastYearInt = -1;
    const G = S.state = {
      version: VERSION, seed, seedNum: hashSeed(seed), mode,
      time: { year: START_YEAR, hour: 7, day: 0, speed: 1, paused: true, clock: 2 },
      settings: { timeOfDay: 'cycle', colorblind: false, autopause: { disaster: true, fine: true, saturation: true }, quality: 'high', historical: true },
      unlocked: unlockRect(START_YEAR),
      buildings: [], nodes: [], links: [], projects: [],
      crews: { line: CREWS.startLine + 1, repair: CREWS.startRepair }, crewSlots: [],
      rules,
      fin: { cash: 2.5e6, debt: 0, rateBase: 4.5e6, lastMonth: null, history: [] },
      reg: { regime: 'ror', complaintIndex: 0, strikes: 0, standing: 1, decree: null, llu: false, fttnShared: null, notices: 0 },
      bond: null,
      comp: { cableSpeed: 0, rivalIsps: 0 },
      isp: { enabled: false, priceMult: 1 },
      ads: 0, rd: { dsl: 0, fiber: 0, vector: 0 }, usfBids: [],
      stats: { attempts: 0, failures: 0, dataBits: 0, yAtt: 0, yFail: 0, mAtt: 0, mFail: 0, mCause: {}, years: [] },
      events: [], alerts: [], disasters: [], powerOut: [], warnings: [],
      nextId: 1, tl: 0, blockedLots: [], flags: {},
      dist: {}, fdist: {}, god: !!god, godOpts: { instant: false, noDisasters: false },
      _rev: { buildings: 1, network: 1, layer: 1, plant: 1, work: 1 },
    };
    G.time.year = yearOf(G.time);
    rebuildIndex(S);
    // hub + first CO + trunk
    const hub = { id: G.nextId++, type: 'hub', x: M.hub.x, y: M.hub.y, name: 'Long-Distance Hub', built: 1960, cond: 1, dmg: 0, out: '', ldTier: 't1', ldUnits: 2, transitTier: null, transitUnits: 0, meetMe: false, rivalIsps: 0 };
    const cs = M.coSite;
    const co = { id: G.nextId++, type: 'co', x: cs.x, y: cs.y, name: 'Main Street CO', built: 1958, cond: 1, dmg: 0, out: '', plantCond: 0.82,
      rect: { x0: cs.x - 22, y0: cs.y - 22, x1: cs.x + 23, y1: cs.y + 23 }, parent: hub.id, link: null,
      sw: 'sxs', ports: 1300, powerTier: 0, modems: 0, dslPorts: 0, dslTech: 'adsl', olt: null, colo: 0, seismic: false, shake: false, coils: false, batteryHrs: 4, generator: false };
    G.nodes.push(hub, co);
    rebuildIndex(S);
    const [hx, hy] = nodeCenter(hub), [cx, cy] = nodeCenter(co);
    const path = autoRoute(S, [Math.round(cx), Math.round(cy)], [Math.round(hx), Math.round(hy)]);
    const l = { id: G.nextId++, a: co.id, b: hub.id, path, tier: 't1', units: 2, medium: 'copper', ug: false, built: 1975, constructing: false, progress: 1, cond: 0.85, dmg: 0, lenKft: linkLenKft(path) };
    co.link = l.id; G.links.push(l);
    rebuildIndex(S);
    growth(S, true);
    assignServing(S);
    // Day one: only the old core around Main Street CO has drops (nearest first, businesses count as closer, up to
    // START_WIRED.share of the served units). The rest of the served town is built and waiting for its first drop;
    // those homes get a staggered grace period before they complain (waitMo starts negative).
    const lineWant = b => Math.round(b.units * (b.biz ? 1 : 0.93));
    for (const b of G.buildings) { b.constructing = false; b.wired = false; b.lines = 0; }
    const served = G.buildings.filter(b => b.node && b.voiceQ > 0);
    const [ccx, ccy] = nodeCenter(co);
    const coreDist = b => { const f = b.foot || 1; const d = Math.hypot(b.x + f / 2 - 0.5 - ccx, b.y + f / 2 - 0.5 - ccy); return b.biz ? d * START_WIRED.bizDistMult : d; };
    const order = served.map(b => ({ b, d: coreDist(b) })).sort((a, b) => a.d - b.d);
    const servedUnits = served.reduce((a, b) => a + b.units, 0);
    let coreUnits = 0;
    for (const o of order) {
      if (o.d > START_WIRED.maxRadius) break;
      if (o.d > START_WIRED.minRadius && coreUnits >= START_WIRED.share * servedUnits) break;
      o.b.wired = true; o.b.lines = lineWant(o.b); o.b.copperCond = 0.82; coreUnits += o.b.units;
    }
    const [g0, g1] = START_WIRED.graceMonths;
    for (const b of G.buildings) if (!b.wired) b.waitMo = -Math.round(g0 + (g1 - g0) * hash01(b.lot * 7 + 5)); // also homes we can't reach yet
    computePower(S);
    prewire(S, served.filter(b => b.wired));
    let used = G.buildings.reduce((a, b) => a + b.lines, 0);
    // enough switch ports for the whole served town once it is wired (so wiring a home gives dial tone)
    const allWant = served.reduce((a, b) => a + lineWant(b), 0);
    co.ports = Math.max(co.ports, Math.ceil(allWant / 100) * 100 + 100);
    if (used > co.ports) {
      // trim to port capacity (leaves a waiting list from day one)
      for (const b of G.buildings.slice().sort((a, b) => b.loopKft - a.loopKft)) { if (used <= co.ports) break; const d = Math.min(b.lines, used - co.ports); b.lines -= d; used -= d; }
    }
    G._lastYear = 1984;
    G.flags.started = true;
    syncCrewSlots(S);
    timeline(S);
    monthlyWrapped(true);
    S.emit('loaded');
    return G;
  };

  // ---------- save / load ----------
  // derived per-building fields are recomputed on load: keep saves small for localStorage
  const DERIVED = new Set(['node', 'cnode', 'fnode', 'loopKft', 'coiled', 'reach', 'voiceQ', 'bbTech', 'bbMbps', 'want', 'bbWant', 'complaints', 'cause', 'cable']);
  // transient month/quarter bookkeeping that must survive a save (otherwise a reload loses or replays it)
  const KEEP_G = new Set(['_lastYear', '_qComplaints', '_qMonths', '_monthInstall', '_monthCapex', '_monthConn', '_monthOther', '_monthFines',
    '_prestaged', '_broke', '_econ', '_dialOurs', '_rivalDialPeak', '_rivalMbPeak', '_rivalDialPeakNow', '_rivalMbPeakNow', '_lines', '_waiting', '_bb', '_complaints', '_outLines']);
  const KEEP_ZERO = new Set(['lot', 'id', 'x', 'y', 'lines', 'units']);
  // what a building field missing from a save comes back as. A value equal to its default is left out of
  // the save; a 0 whose default is not 0 (sat, shareB, shareV, copperCond) has to be written.
  const BLD_DEFAULTS = { wired: false, lines: 0, waiting: 0, waitMo: 0, dial: 0, bb: 0, lost: 0, clec: 0, out: '', outUntil: 0, fiber: false, ug: false, ontBatt: false, usf: false, constructing: false, doneAt: 0, copperCond: 1, shareV: 1, shareB: 0.5, sat: 0.8, biz: false, upgraded: false };
  S.save = () => {
    const G = S.state;
    return JSON.stringify(G, function (k, v) {
      const bld = this && this.lot !== undefined && this.units !== undefined;
      if (k.startsWith('_') && k !== '_rev' && !(this === G && KEEP_G.has(k)) && !(bld && k === '_bbHost')) return undefined;
      if (bld) {
        if (DERIVED.has(k)) return undefined;
        // per-building numbers (thousands of them) are kept to 4 decimals to fit localStorage; everything
        // else (availability, money, the clock, plant condition…) is saved at full precision
        if (typeof v === 'number' && !Number.isInteger(v)) v = Math.round(v * 1e4) / 1e4;
        if (v === false || v === '' || v === null) return undefined;
        if (v === 0 && !KEEP_ZERO.has(k) && !BLD_DEFAULTS[k]) return undefined;
      }
      return v;
    });
  };
  // Does a parsed save have the shape load() and the sim rely on? (checked before anything is replaced)
  function validSave(G) {
    const obj = o => !!o && typeof o === 'object' && !Array.isArray(o), num = Number.isFinite;
    if (!obj(G) || G.version !== VERSION) return false;
    if (typeof G.seed !== 'string' && typeof G.seed !== 'number') return false;
    if (!obj(G.time) || !num(G.time.year) || (G.time.clock === 2 && !(num(G.time.day) && num(G.time.hour)))) return false;
    for (const k of ['buildings', 'nodes', 'links', 'projects', 'events', 'alerts', 'disasters', 'powerOut', 'warnings']) if (!Array.isArray(G[k])) return false;
    for (const k of ['settings', 'unlocked', 'crews', 'rules', 'fin', 'reg', 'comp', 'isp', 'rd', 'stats', 'flags']) if (!obj(G[k])) return false;
    if (!obj(G.settings.autopause) || !Array.isArray(G.fin.history) || !Array.isArray(G.stats.years) || !num(G.fin.cash) || !num(G.nextId)) return false;
    for (const k of ['crewSlots', 'usfBids', 'blockedLots']) if (G[k] != null && !Array.isArray(G[k])) return false;
    for (const k of ['dist', 'fdist', 'grid', 'bond', 'godOpts']) if (G[k] != null && !obj(G[k])) return false;
    for (const k of ['x0', 'y0', 'x1', 'y1']) if (!num(G.unlocked[k])) return false;
    const W = MAP_W, H = MAP_H, at = o => Number.isInteger(o.x) && Number.isInteger(o.y) && o.x >= 0 && o.y >= 0 && o.x < W && o.y < H;
    const ids = new Set();
    for (const b of G.buildings) if (!obj(b) || !num(b.id) || !at(b) || !Number.isInteger(b.lot) || !num(b.units) || !BUILDING_KINDS[b.kind]) return false;
    for (const n of G.nodes) { if (!obj(n) || !num(n.id) || !at(n) || typeof n.type !== 'string') return false; ids.add(n.id); }
    for (const l of G.links) if (!obj(l) || !num(l.id) || !ids.has(l.a) || !ids.has(l.b) || !LINK_TIERS[l.tier] || !Array.isArray(l.path) || !l.path.length || !l.path.every(p => Array.isArray(p) && num(p[0]) && num(p[1]))) return false;
    for (const p of G.projects) if (!obj(p)) return false;
    return true;
  }
  // Loading is all-or-nothing: on any failure the running game (map, rng, state, indexes, derived caches,
  // the clock) is put back exactly as it was, nothing is emitted, and false is returned.
  S.load = (json) => {
    if (!json) return false;
    let G;
    try { G = JSON.parse(json); } catch (e) { return false; }
    if (!validSave(G)) return false;
    const keep = { ...S }, keepAcc = acc, keepYearInt = lastYearInt, emit = S.emit, queued = [];
    try {
      S.emit = (ev, data) => { queued.push([ev, data]); }; // held back until the load has succeeded
      // every derived cache is rebuilt for the new game (none is reused, so the old ones stay intact)
      for (const k of Object.keys(S)) if (k.startsWith('_')) delete S[k];
      S.map = generateMap(G.seed);
      S.rng = makeRng('sim:' + G.seed + ':' + G.time.year);
      S.state = G;
      // saves from the old clock (a day was half a year): rebuild day/hour from the year, scale queued jobs
      if (G.time.clock !== 2) {
        const m = (G.time.year - START_YEAR) * 12;
        G.time.day = Math.max(0, Math.floor(m + 1e-7));
        G.time.hour = Math.min(24 - SIM_STEP_HOURS, Math.round((m - G.time.day) * 24 / SIM_STEP_HOURS) * SIM_STEP_HOURS);
        G.time.clock = 2;
        for (const p of G.projects || []) p.dur = (p.dur || 0.02) * BUILD_TIME_SCALE;
      }
      G.time.year = yearOf(G.time);
      G._rev = { buildings: 1, network: 1, layer: 1, plant: 1, work: 1 };
      S._access = null; S._distTrees = null; S.power = null; S.powerSpans = null; S.powerStats = null;
      for (const b of G.buildings) {
        for (const k in BLD_DEFAULTS) if (b[k] === undefined) b[k] = BLD_DEFAULTS[k];
        const lot = S.map.lots[b.lot]; if (lot) lot.curKind = b.kind;
        b.cable = hash01(b.lot * 13 + 1);
      }
      S.builtLots = null;
      rebuildIndex(S);
      assignServing(S);
      computePower(S);
      G.godOpts = G.godOpts || { instant: false, noDisasters: false };
      if (!G.dist) {
        // saves from before street cable existed: everyone with service is wired, cable follows the streets
        G.dist = {}; G.fdist = {};
        for (const b of G.buildings) if (b.lines > 0 || b.fiber) b.wired = true;
        prewire(S, G.buildings.filter(b => b.wired && !b.fiber));
      }
      G.fdist = G.fdist || {};
      // transient totals the HUD reads (normally set at month-end)
      G._lines = 0; G._waiting = 0; G._bb = 0;
      for (const b of G.buildings) { G._lines += b.lines || 0; G._waiting += b.waiting || 0; G._bb += b.bb || 0; }
      countPorts(S); // switch-port use (wiring checks it between month-ends)
      if (G._lastYear == null) G._lastYear = Math.floor(G.time.year);
      // the clock carries on from here: no month or year replays
      acc = 0; lastYearInt = Math.floor(G.time.year);
      syncCrewSlots(S);
      refreshOutages(S);
      G.time.paused = true;
    } catch (e) {
      console.error(e);
      for (const k of Object.keys(S)) if (!(k in keep)) delete S[k];
      Object.assign(S, keep);
      acc = keepAcc; lastYearInt = keepYearInt;
      return false;
    }
    S.emit = emit;
    for (const [ev, data] of queued) S.emit(ev, data);
    S.emit('loaded');
    return true;
  };

  // ---------- time ----------
  // acc: game hours not yet stepped (also used to interpolate crews between steps)
  let acc = 0, lastYearInt = -1;
  function monthlyWrapped(first) {
    const G = S.state;
    monthly(S);
    if (!first) { rollDisasters(S); automation(S); }
    const yi = Math.floor(G.time.year);
    if (yi !== lastYearInt) { lastYearInt = yi; yearly(S); }
    S.emit('month');
  }
  S.update = (dt) => {
    const G = S.state;
    if (!G || G.time.paused || G.time.speed === 0 || G.over) return;
    dt = Math.min(dt, 0.25);
    acc += dt * G.time.speed * 24 / DAY_SECONDS_1X;
    let steps = 0;
    while (acc >= SIM_STEP_HOURS && steps < SIM_MAX_STEPS_PER_UPDATE && !G.time.paused) {
      acc -= SIM_STEP_HOURS; steps++;
      step(SIM_STEP_HOURS);
    }
    if (steps >= SIM_MAX_STEPS_PER_UPDATE) acc = 0;
    S._accH = acc;
  };
  // One day = one month: the day counter is the month index, the hour is the time of day.
  function step(dh) {
    const G = S.state;
    const dy = dh / 24 / 12;
    G.time.hour += dh;
    const newMonth = G.time.hour >= 24 - 1e-9;
    if (newMonth) { G.time.hour = Math.max(0, G.time.hour - 24); G.time.day++; }
    G.time.year = yearOf(G.time);
    trafficStep(S, dh, dy);
    crewStep(S, dy);
    progressProjects(S, dy);
    repairs(S, dy);
    expirePower(S);
    processWarnings(S);
    timeline(S);
    if (newMonth) monthlyWrapped(false);
    if (G.time.year >= END_YEAR && !G.over) gameOver();
  }
  S.stepOnce = () => step(SIM_STEP_HOURS); // for tests
  function gameOver() {
    const G = S.state;
    G.over = true; G.time.paused = true;
    const r = V.finalScore(S);
    S.alert({ kind: 'gameover', title: 'You Made It to 2026', text: `Your network survived to the present day. Score: ${r.scoreText}.`, choices: [{ key: 'ok', label: 'See results' }], result: r });
    S.emit('gameover', r);
  }

  S.setSpeed = (s) => { const G = S.state; G.time.speed = s; G.time.paused = s === 0; };
  S.togglePause = () => { const G = S.state; G.time.paused = !G.time.paused; if (!G.time.paused && G.time.speed === 0) G.time.speed = 1; };
  S.visualHour = () => {
    const G = S.state, m = G.settings.timeOfDay;
    if (m === 'day') return 13; if (m === 'night') return 22.5; if (m === 'dusk') return 18.6;
    if (typeof m === 'number') return m;
    return (G.time.hour + (G.time.paused ? 0 : Math.min(acc, SIM_STEP_HOURS))) % 24; // smooth between steps
  };

  // ---------- API ----------
  S.act = (name, args = {}) => {
    const f = ACTIONS[name];
    if (!f) return { ok: false, msg: 'Unknown action ' + name };
    if (S.state.over && name !== 'setting' && name !== 'alert') return { ok: false, msg: 'The game is over' };
    const r = f(S, args, false);
    if (r.ok) S.emit('acted', { name, args, r });
    return r;
  };
  S.estimate = (name, args = {}) => {
    const f = ACTIONS[name];
    if (!f) return { ok: false, msg: 'Unknown action' };
    try { return f(S, args, true); } catch (e) { return { ok: false, msg: e.message }; }
  };
  S.at = (x, y) => {
    const M = S.map;
    if (!M.inb(x, y)) return { building: null, node: null, links: [] };
    const i = M.idx(x, y);
    const bi = S.bAt[i], ni = S.nAt[i];
    const links = S.state.links.filter(l => onPath(l.path, x, y));
    return { building: bi >= 0 ? S.state.buildings[bi] : null, node: ni >= 0 ? S.state.nodes[ni] : null, links };
  };
  S.inspect = (t) => V.inspect(S, t);
  S.summary = () => V.summary(S);
  S.buildMenu = () => V.buildMenu(S);
  S.rulesView = () => V.rulesView(S);
  S.companyView = () => V.companyView(S);
  S.reportView = () => V.reportView(S);
  S.financeHistory = () => S.state.fin.history;
  S.layerColor = (layer, obj) => V.layerColor(S, layer, obj);
  S.sampleFlows = (n) => sampleFlows(S, n);
  S.routeOf = (id) => routeOf(S, S.bById.get(id));
  S.projectsFor = (id) => S.state.projects.filter(p => p.apply && (p.apply.id === id));
  S.finalScore = () => V.finalScore(S);
  S.workView = () => workView(S);
  S.serviceTile = (id) => { const b = S.bById.get(id); return b ? serviceTile(S, b) : null; };
  S.nodeAccess = (id) => { const n = S.nodeById.get(id); return n ? nodeAccess(S, n) : null; };
  // service-area tracts and cable legs (routing.js / areas.js, see ARCHITECTURE.md)
  S.tractAt = (x, y) => { ensureTracts(S.map); return tractAt(S, x, y); };
  S.tractInfo = (tract, nodeId) => tractInfo(S, tract, nodeId != null ? S.nodeById.get(nodeId) : null);
  S.legsOf = (id) => legsOf(S, S.bById.get(id));
  // the tutorial's first job: an unwired home near the first CO that a crew can reach
  S.tutorialTarget = () => {
    const G = S.state;
    const co = G.nodes.find(n => n.type === 'co' && isLive(n));
    const pending = new Set();
    for (const p of G.projects) if (p.kind === 'wire') for (const st of p.steps) if (st[0] === 1) pending.add(st[1]);
    const cands = G.buildings.filter(b => !(b.wired || b.fiber || b.constructing || !b.cnode || b.voiceQ <= 0 || pending.has(b.id)));
    const d = b => (co ? Math.abs(b.x - co.x) + Math.abs(b.y - co.y) : 0) + (b.kind === 'sfh' ? 0 : 12);
    cands.sort((a, b) => d(a) - d(b));
    // best first job shows every stage: a few tiles of new street cable, then the drop
    let best = null, fallback = null, bs = Infinity;
    for (const b of cands.slice(0, 40)) {
      const e = S.estimate('wire', { ids: [b.id] });
      if (!e.ok) continue;
      if (!fallback) fallback = b;
      const n = e.tiles.length, score = n >= 3 && n <= 8 ? d(b) : n >= 1 && n <= 16 ? 1000 + d(b) : Infinity;
      if (score < bs) { bs = score; best = b; }
    }
    best = best || fallback;
    return best ? { id: best.id, x: best.x, y: best.y } : null;
  };

  // ---------- god mode: fast-forward ----------
  // Steps the sim toward `year` for at most budgetMs of real time; call repeatedly until done.
  // autopilot: a scripted engineer builds the network on the way; otherwise time simply passes
  // (alerts get their default answer). Returns {done, year}.
  // The autopilot plays once every month: G._ffMonth (the last month it played) carries over between
  // calls, so a month whose first step ended one call still gets its turn at the start of the next.
  // The autopilot's network rules apply only while a call is stepping: every call hands G.rules back as
  // the player set them, so a jump (finished, cancelled, or saved half-way) never changes the player's rules.
  S.fastForward = (year, { autopilot = true, budgetMs = 40 } = {}) => {
    const G = S.state;
    const target = Math.min(year, END_YEAR - 0.02);
    const t0 = Date.now();
    const playerRules = autopilot ? { ...G.rules } : null;
    try {
      if (autopilot) autopilotRules(S);
      if (G._ffStart == null || G._ffTarget !== target) { G._ffStart = G.time.year; G._ffTarget = target; G._ffMonth = null; }
      while (G.time.year < target && Date.now() - t0 < budgetMs && !G.over) {
        if (autopilot) autopilotAlerts(S); else skipAlerts();
        if (autopilot && G._ffMonth !== G.time.day) { G._ffMonth = G.time.day; autopilotMonth(S); }
        step(SIM_STEP_HOURS);
      }
      const done = G.time.year >= target || G.over;
      if (done) {
        if (autopilot) autopilotAlerts(S); else skipAlerts();
        endFastForward();
        S.emit('fastforward', { year: G.time.year });
      }
      return { done, year: G.time.year };
    } finally {
      if (playerRules) { for (const k in G.rules) if (!(k in playerRules)) delete G.rules[k]; Object.assign(G.rules, playerRules); }
    }
  };
  function endFastForward() {
    const G = S.state;
    G._ffStart = null; G._ffTarget = null; G._ffMonth = null; G.time.paused = true;
    G._rev.buildings++; G._rev.network++; G._rev.layer++; G._rev.plant = (G._rev.plant || 0) + 1; G._rev.work = (G._rev.work || 0) + 1;
  }
  S.cancelFastForward = () => endFastForward();
  function skipAlerts() {
    const G = S.state;
    while (G.alerts.length) {
      const a = G.alerts[0];
      const c = (a.choices || []).find(c => c.key === 'ok') || (a.choices || []).find(c => c.key === 'decree') || (a.choices || [])[0] || { key: 'ok' };
      S.resolveAlert(a.id, c.key);
    }
  }
  return S;
}

// The year follows the day count exactly (one day = one month), so month boundaries are midnight. The tiny
// offset keeps floor(year * 12) and the month-of-year on the right side of a boundary despite rounding.
function yearOf(t) { return START_YEAR + (t.day + t.hour / 24) / 12 + 1e-9; }

function onPath(path, x, y) {
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1], [bx, by] = path[i];
    const dx = Math.sign(bx - ax), dy = Math.sign(by - ay);
    let cx = ax, cy = ay, g = 0;
    while (g++ < 400) {
      if (cx === x && cy === y) return true;
      if (cx === bx && cy === by) break;
      cx += dx; cy += dy;
    }
  }
  return false;
}
