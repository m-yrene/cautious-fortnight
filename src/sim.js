// The monthly simulation step. Pure data in, pure data out — no DOM.
import {
  C, BUILDING, SWITCHES, POWER, DSL_MAX_LOOP, PON, PON_PEAK, EXT_CAP, MEDIA, HUB_UPLINK,
  TOWER_GEN, GRACE_MONTHS, REG, BOND, OVERDRAFT_RATE, SOFT_OPEX_FTTN, DAYS, END_MONTH,
} from './config.js';
import { curve, clamp, erlangB, hash01, yearOf, rand } from './util.js';
import {
  inBlock, cheb, feederChain, routeToHub, pathLinks, linkMbps, hubUplinkMbps, nodeById, reindex,
} from './network.js';
import { growWorld } from './world.js';
import { runEvents, regulatorMonth, financeChecks, rollDamage } from './events.js';

const KIND_RANK = { fttp: 50, fttn: 30, co: 20, cab: 18, ext: 5 };

/** Advance one month. Returns the month's summary. */
export function stepMonth(s) {
  if (s.over) return null;
  reindex(s);
  const year = yearOf(s.month);
  runEvents(s, year);
  growWorld(s);
  reindex(s);
  rollDamage(s, year);

  const env = environment(s, year);
  assignService(s, env);
  marketAndDemand(s, env);
  const traffic = trafficAndQuality(s, env);
  const fin = finances(s, env, traffic);
  regulatorMonth(s, env);
  financeChecks(s, env);
  record(s, env, traffic, fin);

  // tick down damage clocks
  for (const n of s.nodes) n.down = Math.max(0, (n.down || 0) - DAYS);
  for (const l of s.links) l.cut = Math.max(0, (l.cut || 0) - DAYS);
  for (const n of s.nodes) if (n.pspsDays) n.pspsDays = 0;
  s.powerEvent = null;

  s.month++;
  if (s.month >= END_MONTH && !s.over) endGame(s, 'survived');
  return s.last;
}

/** Re-run service assignment without advancing time (instant feedback after building). */
export function refreshService(s) {
  reindex(s);
  assignService(s, environment(s, yearOf(s.month)));
}

function environment(s, year) {
  const pandemic = year >= 2020.2 && year < 2022 ? 1.4 : 1;
  return {
    year,
    W: curve(C.wireline, year),
    second: curve(C.secondLine, year),
    online: curve(C.online, year),
    bbFrac: curve(C.broadbandFrac, year),
    demand: curve(C.demandMbps, year, true),
    bh: (year < 1999 ? 0 : curve(C.bhMbps, year, true)) * pandemic,
    dialErl: curve(C.dialErl, year) * pandemic,
    clec: s.flags.unbundling ? curve(C.clec, year) : 0,
    cableSpeed: year >= 1999 ? curve(C.cableSpeed, year) * 0.6 : 0,
    fwa: year >= 2019 ? curve(C.fwaSpeed, year) : 0,
    cableVoip: year >= 2004 ? curve(C.cableVoip, year) : 0,
    cellPull: curve(C.cellPull, year),
    pandemic,
    ad: adBoost(s),
  };
}

function adBoost(s) {
  if (s.mode === 'bondholder') return 0;
  const units = Math.max(1000, s.last?.units || 1000);
  return 0.08 * (1 - Math.exp(-s.adBudget / (units * 1.2)));
}

// ------------------------------------------------------------------ service assignment

/** Outage fraction of a node this month, 0..1. */
const downFrac = (n) => Math.min(1, ((n.down || 0) + (n.pspsDays || 0)) / DAYS);

/** Work out, for each building, which of your nodes can serve it and how well. */
function assignService(s, env) {
  const { year } = env;
  // coverage index: tile → candidate nodes
  const cover = new Map();
  const route = routeToHub(s);
  s._.route = route;
  for (const n of s.nodes) {
    if (n.type !== 'co' && n.type !== 'cab' && n.type !== 'ext') continue;
    const fc = n.type === 'co' ? { co: n, chain: [], loop: 0 } : feederChain(s, n);
    n._chain = fc;
    if (!fc.co) continue;
    const h = n.type === 'co' ? 4 : n.type === 'cab' ? 2 : 1;
    for (let y = n.y - h; y <= n.y + h; y++)
      for (let x = n.x - h; x <= n.x + h; x++) {
        const k = y * s.map.w + x;
        if (!cover.has(k)) cover.set(k, []);
        cover.get(k).push(n);
      }
  }
  // capacities
  const ports = new Map(), pairs = new Map();
  for (const n of s.nodes) {
    if (n.type === 'co') ports.set(n.id, n.ports);
    if (n.type === 'cab' || n.type === 'ext') {
      const l = n._chain?.chain[0];
      let cap = n.type === 'ext' ? EXT_CAP : l ? (l.media === 'fiber' ? 1e9 : l.pairs) : 0;
      if (n.type === 'cab' && n.fttp?.progress > 0) cap = 1e9;
      pairs.set(n.id, cap);
    }
  }

  // Closest buildings get first claim on capacity.
  const order = [...s.buildings].sort((a, b) => nearestDist(a, cover, s) - nearestDist(b, cover, s));
  for (const b of order) {
    const want = b.wantLines ?? Math.round(b.units * env.W);
    const cands = (cover.get(b.y * s.map.w + b.x) || []).map((n) => describe(s, n, b, env)).filter(Boolean);
    cands.sort((p, q) => q.value - p.value);
    let left = want;
    let best = null;
    const parts = [];
    for (const c of cands) {
      if (left <= 0) break;
      const co = c.co;
      let cap = ports.get(co.id);
      if (c.node.type !== 'co') cap = Math.min(cap, pairs.get(c.node.id));
      const take = Math.max(0, Math.min(left, cap));
      if (take <= 0) continue;
      ports.set(co.id, ports.get(co.id) - take);
      if (c.node.type !== 'co') pairs.set(c.node.id, pairs.get(c.node.id) - take);
      left -= take;
      parts.push({ c, take });
      if (!best) best = c;
    }
    if (!best && cands.length) best = cands[0];
    const served = want - left;
    b.svc = best
      ? { ...best, node: best.node.id, co: best.co.id, served, want, held: left, coverable: true }
      : { kind: null, node: null, co: null, served: 0, want, held: want, coverable: false, q: 0, speed: 0, tech: 'none' };
    if (left > 0 && want > 0) { if (b.heldSince < 0) b.heldSince = s.month; }
    else b.heldSince = -1;
  }
  s._.cover = cover;
}

function nearestDist(b, cover, s) {
  const c = cover.get(b.y * s.map.w + b.x);
  if (!c) return 99;
  let d = 99;
  for (const n of c) d = Math.min(d, cheb(n.x, n.y, b.x, b.y) + (n.type === 'co' ? 0 : 0.5));
  return d;
}

/** Describe the service a node gives a particular building. */
function describe(s, n, b, env) {
  const { year } = env;
  const fc = n._chain;
  if (!fc?.co) return null;
  const co = fc.co;
  const d = cheb(n.x, n.y, b.x, b.y);
  const loop = fc.loop + d;
  const coiled = fc.chain.some((l) => l.coils);
  const fiberFeed = fc.chain.length > 0 && fc.chain.every((l) => l.media === 'fiber');
  const reach = POWER[co.power].reach;
  let kind = n.type, q = 1, tech = 'copper', speed = 0, dslOk = false;

  // FTTP (staged cut-over by deterministic hash, so the map fills in progressively)
  const area = n.fttp;
  if (area && area.progress > 0 && co.olt && hash01(b.id * 7 + n.id) < area.progress) {
    const gen = PON[co.olt];
    speed = Math.min(gen.maxTier, gen.cap / (32 * PON_PEAK));
    return { node: n, co, kind: 'fttp', q: 1, tech: 'fttp', speed, loop: 0, d, coiled: false, value: 200 + speed / 10, ontBatt: !!area.ontBatt };
  }

  if (n.type === 'ext') {
    q = 0.62; tech = 'noisy';
  } else if (n.type === 'cab') {
    if (fiberFeed) {
      q = 1; // powered remote terminal: clean regardless of distance
      if (n.dsl === 'vdsl') { kind = 'fttn'; tech = 'fttn'; speed = (year >= 2014 ? 100 : 50) * (d <= 1 ? 1 : 0.6); }
      else if (n.dsl === 'adsl') { tech = 'dsl'; speed = (year >= 2005 ? 20 : 8) * (d <= 1 ? 1 : 0.75); }
    } else if (loop <= reach) q = 1;
    else if (coiled) q = 0.9;
    else { q = loop > reach + 5 ? 0.45 : 0.62; tech = 'noisy'; }
    if (!fiberFeed && q >= 0.9 && !coiled && co.dslam && loop <= DSL_MAX_LOOP) dslOk = true;
  } else {
    if (co.dslam && loop <= DSL_MAX_LOOP) dslOk = true;
  }
  if (dslOk) {
    const max = year >= 2005 ? 20 : 8;
    speed = max * clamp(1 - (loop - 2) / 12, 0.12, 1);
    tech = 'dsl';
  }
  if (tech === 'copper' || tech === 'noisy') {
    // dial-up only; noisy lines halve modem speed
    speed = 0;
  }
  const value = (KIND_RANK[kind] || 0) + q * 20 + Math.log2(1 + speed) * 3 - d * 0.3;
  return { node: n, co, kind, q, tech, speed, loop, d, coiled, value, ontBatt: false };
}

// ------------------------------------------------------------------ demand and market share

function marketAndDemand(s, env) {
  const { year, W, second, online, bbFrac, demand } = env;
  const monopoly = year < 1996;
  const pV = s.prices.voice, pB = s.prices.bb;
  const modern = s.nodes.filter((n) => n.type === 'tower' && n.gen >= 4);
  for (const b of s.buildings) {
    b.nearTower = modern.some((n) => cheb(n.x, n.y, b.x, b.y) <= 6);
    const def = BUILDING[b.type];
    const biz = b.type === 'biz';
    const w = biz ? 1 - (1 - W) * 0.4 : W;
    const onl = Math.min(1, online * def.online);
    const svc = b.svc;
    const yourSpeed = svc?.speed || 0;
    const ownDial = !!(svc?.co && nodeById(s, svc.co)?.modems > 0 && year >= 1991);

    // --- broadband choice (you vs cable vs fixed wireless)
    const opts = [];
    if (yourSpeed > 0) opts.push({ who: 'you', u: util(yourSpeed, demand, b.youRel ?? 0.999, pB, b.sat) + env.ad * 8 });
    const cableHere = env.cableSpeed > 0 && s.month >= b.cableAt;
    if (cableHere) opts.push({ who: 'cable', u: util(env.cableSpeed, demand, 0.985, 1.0, 70) });
    if (env.fwa > 0 && b.nearTower) opts.push({ who: 'fwa', u: util(env.fwa, demand, 0.98, 0.95, 70) - 0.5 });
    let bTarget = 0;
    if (opts.length) {
      const sum = opts.reduce((a, o) => a + Math.exp(o.u), 0);
      const you = opts.find((o) => o.who === 'you');
      bTarget = you ? Math.exp(you.u) / sum : 0;
    }
    const churn = 0.05 + env.ad * 0.3;
    b.bShare += (bTarget - b.bShare) * (bTarget < b.bShare && !yourSpeed ? 0.5 : churn);
    if (!yourSpeed) b.bShare = Math.min(b.bShare, 0);

    // --- own dial-up ISP vs third-party
    const dTarget = ownDial ? clamp(0.4 + env.ad * 2 - (pB - 1) * 0.6 + (b.sat - 70) / 300, 0.05, 0.85) : 0;
    b.dShare += (dTarget - b.dShare) * 0.08;

    // --- voice
    let vTarget = 1;
    if (!monopoly) {
      if (cableHere) vTarget -= env.cableVoip * (1 - 0.6 * b.bShare) * (1 + (pV - 1) * 2);
      vTarget *= 1 - env.cellPull * clamp((70 - b.sat) / 70, 0, 1) * 0.6;
      vTarget += env.ad * 0.5;
      vTarget -= (pV - 1) * 0.35;
    }
    vTarget = clamp(vTarget, 0.05, 1);
    b.vShare += (vTarget - b.vShare) * (monopoly ? 0.2 : 0.04 + env.ad * 0.2);
    const uneT = env.clec * (b.type === 'apt' || biz ? 1 : b.type === 'town' ? 0.5 : b.type === 'house' ? 0.2 : 0);
    b.une += (uneT - b.une) * 0.06;

    // --- quantities
    const hh = b.units;
    const voiceWant = hh * w * (1 + (biz ? 0.5 : second));
    const bbWant = hh * onl * bbFrac;
    const dialWant = hh * onl * (1 - bbFrac) + bbWant * (opts.length ? 0 : 1);
    b.voiceLines = voiceWant * b.vShare;
    b.bbSubs = bbWant * b.bShare;
    b.dialUsers = dialWant;
    b.online = hh * onl;
    b.ownDial = dialWant * b.dShare;
    b.wantLines = Math.round(b.voiceLines + b.bbSubs * (1 - w));
    if (b.bbs && year >= 1987 && year < 1999) b.wantLines += 4;
  }
}

function util(speed, demand, rel, price, sat) {
  const x = clamp(Math.log2(speed / demand), -4, 1.5);
  return 1.6 * x + (rel - 0.99) * 90 - (price - 1) * 3 + (sat - 70) / 25;
}

// ------------------------------------------------------------------ traffic and service quality

function trafficAndQuality(s, env) {
  const { year } = env;
  const cos = s.nodes.filter((n) => n.type === 'co');
  const agg = new Map(cos.map((c) => [c.id, { voiceErl: 0, dialErl: 0, ownErl: 0, ownData: 0, bb: 0, lines: 0, voice: 0 }]));
  for (const b of s.buildings) {
    if (!b.svc?.co) continue;
    const a = agg.get(b.svc.co);
    if (!a) continue;
    const share = b.svc.want > 0 ? b.svc.served / b.svc.want : 0;
    const erl = BUILDING[b.type].erl;
    a.voiceErl += b.voiceLines * share * erl + (b.bbs && year < 1999 && year >= 1987 ? 3 : 0);
    a.dialErl += (b.dialUsers - b.ownDial) * share * env.dialErl;
    a.ownErl += b.ownDial * share * env.dialErl;
    a.bb += b.bbSubs * share * env.bh;
    a.lines += b.svc.served;
  }

  // switch + modem blocking, per CO
  for (const co of cos) {
    const a = agg.get(co.id);
    const sw = SWITCHES[co.sw];
    const circuits = co.ports * sw.conc;
    const offered = a.voiceErl + a.dialErl + a.ownErl;
    a.swBlock = erlangB(offered, circuits);
    a.swUtil = offered / Math.max(1, circuits);
    a.modemBlock = a.ownErl > 0 ? erlangB(a.ownErl, co.modems) : 0;
    a.modemUtil = a.ownErl / Math.max(1, co.modems);
    a.ownData = a.ownErl * 0.045;
    // what the CO sends toward the hub (Mbps)
    a.trunk = (a.voiceErl * 0.3 + a.dialErl) * 0.064 + a.ownData + a.bb;
    co._agg = a;
  }

  // towers and ISPs load the trunk network too
    for (const n of s.nodes) {
    n._need = 0;
    if (n.type === 'tower' && n.gen) n._need = TOWER_GEN[n.gen].need * (year >= 2020.2 && year < 2022 ? 1.2 : 1);
    if (n.type === 'isp' && n.alive) n._need = n.subs * 0.006 + (year > 1999 ? n.subs * env.bh * 0.3 : 0);
  }

  // route everything to the hub; collect link loads
  const route = s._.route;
  const linkLoad = new Map();
  const add = (ids, mbps) => { for (const id of ids) linkLoad.set(id, (linkLoad.get(id) || 0) + mbps); };
  const sources = [...cos.map((c) => [c, c._agg.trunk]), ...s.nodes.filter((n) => (n.type === 'tower' || n.type === 'isp') && n._need).map((n) => [n, n._need])];
  let hubLoad = 0, transitMbps = 0;
  for (const [n, mbps] of sources) {
    const p = pathLinks(s, route, n.id);
    n._path = p;
    if (!p) continue;
    add(p, mbps);
    hubLoad += mbps;
    if (n.type === 'isp') transitMbps += mbps;
  }
  const hub = route.hub;
  if (hub.cdn) hubLoad -= 0.3 * cos.reduce((t, c) => t + c._agg.bb, 0);
  const upCap = hubUplinkMbps(hub);
  hub._load = hubLoad;
  hub._util = hubLoad / upCap;
  const congest = (u) => (u <= 0.85 ? 0 : u <= 1 ? ((u - 0.85) / 0.15) ** 3 * 0.03 : 1 - 1 / u + 0.03);
  const upBlock = congest(hub._util);

  for (const l of s.links) {
    l._load = linkLoad.get(l.id) || 0;
    if (l.kind === 'feeder') {
      // fiber feeders carry the cabinet's data
      l._util = 0;
      continue;
    }
    l._util = l._load / linkMbps(l);
    l._block = congest(l._util);
  }
  // fiber feeders: load = subs behind them
  for (const n of s.nodes) n._bbHere = 0;
  for (const b of s.buildings) if (b.svc?.node) { const n = nodeById(s, b.svc.node); if (n) n._bbHere += b.bbSubs * env.bh; }
  for (const n of s.nodes) {
    if (n.type !== 'cab' && n.type !== 'ext') continue;
    const l = n._chain?.chain[0];
    if (!l) continue;
    if (l.media === 'fiber') { l._load = n._bbHere; l._util = n._bbHere / l.optics; }
    else { const used = s.buildings.reduce((t, b) => t + (b.svc?.node === n.id ? b.svc.served : 0), 0); l._util = used / (n.type === 'ext' ? EXT_CAP : l.pairs); l._load = used; }
  }

  // availability: failures along each CO's path to the hub
  const failed = new Set();
  for (const l of s.links) if (l.cut > 0) failed.add(l.id);
  for (const n of s.nodes) if (downFrac(n) > 0 && n.type !== 'hub') failed.add(n.id);
  const alt = failed.size ? routeToHub(s, failed) : null;
  for (const co of cos) {
    const a = co._agg;
    const p = co._path;
    let pathBlock = 0, pathCut = 0, speedFactor = 1;
    if (!p) { pathCut = 1; }
    else {
      for (const id of p) {
        const l = s._.linkById.get(id);
        pathBlock = 1 - (1 - pathBlock) * (1 - (l._block || 0));
        speedFactor = Math.min(speedFactor, l._util > 1 ? 1 / l._util : 1);
        const mid = [l.a, l.b].map((x) => nodeById(s, x)).filter((x) => x.type !== 'hub' && x.id !== co.id);
        let f = Math.min(1, (l.cut || 0) / DAYS);
        for (const m of mid) f = Math.max(f, downFrac(m));
        if (f > 0 && alt && pathLinks(s, alt, co.id)) f = 0; // rerouted around it
        pathCut = Math.max(pathCut, f);
      }
    }
    pathBlock = 1 - (1 - pathBlock) * (1 - upBlock);
    speedFactor = Math.min(speedFactor, hub._util > 1 ? 1 / hub._util : 1);
    a.pathBlock = pathBlock;
    a.pathCut = pathCut;
    a.speedFactor = speedFactor;
    a.voiceBlock = a.swBlock + (1 - a.swBlock) * 0.3 * pathBlock;
  }

  // per-building outcome
  let totLines = 0, unavail = 0, heldCount = 0, bbSubs = 0, voice = 0, ownDial = 0, dataMbps = 0;
  const reasonsAll = {};
  for (const b of s.buildings) {
    const svc = b.svc;
    const reasons = {};
    let outage = 0, block = 0;
    if (svc?.co) {
      const co = nodeById(s, svc.co);
      const a = co._agg;
      const n = nodeById(s, svc.node);
      outage = Math.max(downFrac(co), a.pathCut * 0.6);
      if (n !== co) {
        outage = Math.max(outage, downFrac(n));
        for (const l of n._chain.chain) outage = Math.max(outage, Math.min(1, (l.cut || 0) / DAYS));
      }
      // fiber needs power at the home; copper is line-powered from the CO
      if (svc.tech === 'fttp' && !svc.ontBatt && s.powerEvent && inRectish(s.powerEvent, b)) outage = Math.max(outage, s.powerEvent.days / DAYS);
      if ((svc.tech === 'fttn' || (n.type === 'cab' && n._chain.chain[0]?.media === 'fiber')) && !n.battery && s.powerEvent && inRectish(s.powerEvent, b))
        outage = Math.max(outage, s.powerEvent.days / DAYS);
      // aging copper: trouble tickets
      const copperAge = svc.tech === 'fttp' ? 0 : year - (n.copperBuilt ?? co.copperBuilt);
      b.copperAge = copperAge;
      const trouble = Math.max(0, copperAge - 30) * 0.0004 + (b.wet ? 0.01 : 0);
      outage = Math.min(1, outage + trouble);
      block = a.voiceBlock;
      if (b.ownDial > 0) block = Math.max(block, a.modemBlock * (b.ownDial / Math.max(1, b.voiceLines)));
      if (a.swBlock > 0.01) reasons.busy = a.swBlock;
      if (a.pathBlock > 0.01) reasons.trunk = a.pathBlock;
      if (a.modemBlock > 0.02 && b.ownDial > 0.5) reasons.modem = a.modemBlock;
      if (outage > 0.01) reasons.outage = outage;
      if (copperAge > 32) reasons.aging = copperAge;
      if (svc.q < 0.8 && b.dialUsers > 0.5) reasons.noisy = 1;
      const eff = svc.speed * a.speedFactor;
      b.effSpeed = eff;
      b.youRel = 1 - outage - block;
      if (b.bbSubs > 0.2 && eff < env.demand * 0.8) reasons.slow = eff / env.demand;
    } else b.effSpeed = 0;
    const lines = svc?.served || 0;
    const late = svc?.held > 0 && b.heldSince >= 0 && s.month - b.heldSince >= GRACE_MONTHS;
    if (svc?.held > 0) reasons.held = svc.held;
    // ranches with no service also want broadband by the 2010s
    if (b.type === 'ranch' && env.year > 2010 && (b.effSpeed || 0) < 10 && b.units > 0) reasons.rural = 1;

    // availability bookkeeping (line-weighted)
    totLines += lines + (late ? svc.held : 0);
    unavail += lines * Math.min(1, outage + (1 - outage) * block) + (late ? svc.held : 0);
    if (late) heldCount += svc.held;

    // satisfaction
    let target = 92;
    target -= outage * 300 + block * 400;
    if (svc?.held > 0) target -= late ? 45 * (svc.held / Math.max(1, svc.want)) + 15 : 6;
    if (reasons.noisy) target -= 14;
    if (reasons.aging) target -= Math.min(30, (reasons.aging - 30) * 0.9);
    if (reasons.slow !== undefined) target -= 25 * (1 - clamp(reasons.slow, 0, 1)) * (b.bbSubs / Math.max(1, b.units));
    if (reasons.rural) target -= 10;
    target -= Math.max(0, s.prices.voice - 1) * 30 + Math.max(0, s.prices.bb - 1) * 15;
    target += env.ad * 40;
    b.sat = clamp(b.sat * 0.65 + target * 0.35, 0, 100);
    const people = lines + (svc?.held || 0);
    b.complaints = b.sat < 72 ? people * 0.012 * ((72 - b.sat) / 22) ** 2 : 0;
    b.reasons = reasons;
    for (const k in reasons) reasonsAll[k] = (reasonsAll[k] || 0) + b.complaints;

    const served = svc?.want > 0 ? svc.served / svc.want : 0;
    bbSubs += b.bbSubs * served;
    voice += b.voiceLines * served;
    ownDial += b.ownDial * served;
  }
  for (const co of cos) dataMbps += co._agg.trunk;
  for (const n of s.nodes) if (n._need && n._path) dataMbps += n._need;
  const localVoiceMbps = cos.reduce((t, c) => t + c._agg.voiceErl * 0.7 * 0.064, 0);

  return {
    totLines, unavail, heldCount, bbSubs, voice, ownDial, transitMbps, reasons: reasonsAll,
    avail: totLines > 0 ? 1 - unavail / totLines : 1,
    mbps: dataMbps + localVoiceMbps,
  };
}

function inRectish(ev, b) {
  return b.x >= ev.x0 && b.x <= ev.x1 && b.y >= ev.y0 && b.y <= ev.y1;
}

// ------------------------------------------------------------------ money

function finances(s, env, t) {
  const { year } = env;
  const rev = { local: 0, ld: 0, wholesale: 0, dialup: 0, broadband: 0, towers: 0, transit: 0, usf: 0, colo: 0 };
  const cost = { plant: 0, offices: 0, network: 0, staff: 0, taxes: 0, ads: 0, interest: 0, power: 0 };
  const local = curve(C.localRate, year) * s.prices.voice;
  const ld = curve(C.ldRate, year);
  const infl = 1 + (year - 1984) * 0.018;
  const coHasUne = new Set();
  for (const b of s.buildings) {
    const svc = b.svc;
    if (!svc?.co || svc.served <= 0) continue;
    const frac = svc.served / Math.max(1, svc.want);
    const up = clamp(b.youRel ?? 1, 0, 1); // outage credits
    const vl = b.voiceLines * frac * up;
    const retail = vl * (1 - b.une), whole = vl * b.une;
    rev.local += retail * local;
    rev.ld += retail * ld + (year < 1995 ? b.units * env.online * 0.6 * 25 * frac : 0);
    rev.wholesale += whole * local * 0.55;
    if (whole > 0.5) coHasUne.add(svc.co);
    rev.dialup += b.ownDial * frac * curve(C.dialupRate, year) * s.prices.bb;
    const bbRate = svc.tech === 'fttp' ? C.fttpRate : svc.tech === 'fttn' ? C.fttnRate : C.dslRate;
    let bbRev = b.bbSubs * frac * curve(bbRate, year) * s.prices.bb;
    if (svc.tech === 'fttn' && s.flags.fttnShared) bbRev *= 0.8;
    if (svc.tech === 'fttp' && s.flags.fttpShared) bbRev *= 0.88;
    rev.broadband += bbRev;
    if (b.type === 'ranch' && year >= 1998) rev.usf += vl * 9;
    // plant maintenance (copper ages; fiber barely costs anything)
    const n = nodeById(s, svc.node);
    const co = nodeById(s, svc.co);
    if (svc.tech === 'fttp') {
      cost.plant += svc.served * 0.6;
      if (!n.fttp?.retired) cost.plant += svc.served * copperMaint(year - (n.copperBuilt ?? co.copperBuilt)); // still running both plants
    } else cost.plant += svc.served * copperMaint(b.copperAge || 0) * (b.type === 'ranch' ? 2.5 : 1);
    cost.plant += b.bbSubs * frac * (svc.tech === 'fttp' ? 5 : 9) * infl + b.ownDial * frac * 5;
  }
  rev.colo = coHasUne.size * 1500;
  for (const n of s.nodes) {
    if (n.type === 'co') {
      cost.offices += SWITCHES[n.sw].opex + n.ports * 0.25 + (n.modems ? n.modems * 4 : 0) + (n.dslam ? 1500 : 0) + (n.olt ? 2000 : 0);
    }
    if (n.type === 'cab' && (n.dsl || n._chain?.chain[0]?.media === 'fiber')) cost.power += n.dsl === 'vdsl' ? SOFT_OPEX_FTTN : 250;
    if (n.type === 'tower' && n.gen && n._path && !n.lost) {
      const need = n._need;
      const cap = Math.min(...n._path.map((id) => linkMbps(s._.linkById.get(id))));
      const first = s._.linkById.get(n._path[0]);
      let ratio = Math.min(1, cap / need);
      if (TOWER_GEN[n.gen].fiberOnly && first.media !== 'fiber') ratio = 0;
      n._ratio = ratio;
      rev.towers += TOWER_GEN[n.gen].rev * ratio;
      n.unmet = ratio < 0.5 ? (n.unmet || 0) + 1 : 0;
      if (n.unmet >= 18) {
        n.lost = true;
        s.news.push({ m: s.month, t: `${n.name} gave up on your backhaul and built microwave links instead.`, k: 'bad' });
      }
    } else if (n.type === 'tower') n._ratio = 0;
    if (n.type === 'hub') cost.network += HUB_UPLINK[n.uplink].opex + (n.meetme ? 2000 : 0) + (n.ix ? 3000 : 0) + (n.cdn ? 2500 : 0);
  }
  const hub = s.nodes.find((n) => n.type === 'hub');
  if (hub.meetme) {
    for (const n of s.nodes) {
      if (n.type === 'isp' && n.alive && n._path) {
        rev.transit += n._need * curve(C.transitPrice, year, true) * (hub.ix ? 1.5 : 1) + 1200;
      }
    }
  }
  for (const l of s.links) cost.network += l.len * MEDIA[l.media].maint * (l.buried ? 0.7 : 1);
  cost.staff = (6000 + t.totLines * 8) * infl;
  cost.taxes = revenueSoFar(rev) * 0.07;
  cost.ads = s.mode === 'bondholder' ? 0 : s.adBudget;
  if (s.cafAccepted && s.month < s.cafAccepted.until) rev.usf += s.cafAccepted.monthly;

  // debt service
  for (const L of s.loans) {
    const i = L.principal * L.rate / 12;
    cost.interest += i;
    if (L.kind === 'bond') {
      const pay = Math.min(L.principal, L.principal * BOND.payPct + 5000);
      L.principal -= pay;
      s.cash -= pay;
      s.bondPaid = (s.bondPaid || 0) + pay;
    }
  }
  if (s.cash < 0) cost.interest += -s.cash * OVERDRAFT_RATE / 12;

  // construction in progress (fiber-to-the-premises builds)
  let capexCIP = 0;
  for (const n of s.nodes) {
    const f = n.fttp;
    if (f && f.progress < 1) {
      const co = n.type === 'co' ? n : n._chain?.co;
      if (!co?.olt) continue;
      const chunk = f.cost / f.months;
      const cap = s.mode === 'bondholder' ? Math.max(150000, (s.history.revenue.slice(-12).reduce((a, b) => a + b, 0) / Math.max(1, Math.min(12, s.history.revenue.length))) * 0.6) : Infinity;
      if (s.cash - chunk < 0 || capexCIP + chunk > cap) {
        if (!f.stalled) s.news.push({ m: s.month, t: `Fiber construction at ${n.name} has stalled: ${s.mode === 'bondholder' ? 'the bondholders won’t fund it' : 'not enough cash'}.`, k: 'warn' });
        f.stalled = true;
        continue;
      }
      f.stalled = false;
      s.cash -= chunk;
      const dec = s.reg.decree;
      if (dec && n.x >= dec.rect.x0 && n.x <= dec.rect.x1 && n.y >= dec.rect.y0 && n.y <= dec.rect.y1) dec.spent += chunk;
      capexCIP += chunk;
      f.spent += chunk;
      f.progress = Math.min(1, f.progress + 1 / f.months);
      if (f.progress >= 1) s.news.push({ m: s.month, t: `Fiber build complete at ${n.name}. Copper there can now be retired.`, k: 'good' });
    }
  }
  s.capexThisMonth = (s.capexThisMonth || 0) + capexCIP;

  const revenue = Object.values(rev).reduce((a, b) => a + b, 0);
  const costs = Object.values(cost).reduce((a, b) => a + b, 0);
  s.cash += revenue - costs;
  return { rev, cost, revenue, costs, net: revenue - costs };
}

const copperMaint = (age) => 2.2 * (1 + (Math.max(0, age) / 32) ** 2);
const revenueSoFar = (rev) => Object.values(rev).reduce((a, b) => a + b, 0);

// ------------------------------------------------------------------ stats

function record(s, env, t, fin) {
  const secs = DAYS * 86400 * 0.3; // busy hour → average day
  const bitsMonth = t.mbps * 1e6 * secs;
  s.score.bits += bitsMonth;
  s.score.availSum += t.avail;
  s.score.months += 1;
  s.score.lineMonths += t.totLines;
  s.score.unavailLineMonths += t.unavail;
  let complaints = 0, units = 0;
  for (const b of s.buildings) { complaints += b.complaints; units += b.units; }
  const h = s.history;
  h.cash.push(Math.round(s.cash));
  h.avail.push(t.avail);
  h.lines.push(Math.round(t.voice));
  h.bb.push(Math.round(t.bbSubs));
  h.revenue.push(Math.round(fin.revenue));
  h.net.push(Math.round(fin.net));
  h.complaints.push(Math.round(complaints * 10) / 10);
  h.mbps.push(t.mbps);
  const capex = s.capexThisMonth || 0;
  s.capexLog.push(capex);
  if (s.capexLog.length > 12) s.capexLog.shift();
  s.capexThisMonth = 0;
  s.last = {
    month: s.month, avail: t.avail, lines: t.voice, bb: t.bbSubs, ownDial: t.ownDial, held: t.heldCount, complaints, units,
    revenue: fin.revenue, costs: fin.costs, net: fin.net, rev: fin.rev, cost: fin.cost, mbps: t.mbps, transit: t.transitMbps,
    reasons: t.reasons, totLines: t.totLines, capex,
  };
}

export function endGame(s, why) {
  s.over = true;
  const avg = s.score.months ? s.score.availSum / s.score.months : 1;
  let grade = 'Survived';
  if (why === 'survived') {
    if (avg >= 0.99999) grade = 'S+';
    else if (avg >= 0.9999) grade = 'S';
    else if (avg >= 0.999) grade = 'A';
    else if (avg >= 0.995) grade = 'B';
    else if (avg >= 0.99) grade = 'C';
    else grade = 'D';
  } else grade = 'F';
  s.result = { why, avail: avg, grade, bits: s.score.bits, cash: s.cash, month: s.month };
}

export { rand };
