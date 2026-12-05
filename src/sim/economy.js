// Monthly processing: growth, demand, competition & churn, connections, satisfaction & complaints,
// revenue & costs (rate-of-return → price caps), regulator, bondholders, aging & faults.
import {
  DEMAND, PRICES, COSTS, CONNECT_COST, DIST, SWITCHES, CABINETS, CABLE_COST, BUILDING_KINDS, CABLE, WIRELESS, REGULATION,
  ECONOMY, UNLOCK_STAGES, MAP_W, MAP_H, LINK_TIERS, PON, curveAt, curveAtLog, HAZARD, gradeFor,
} from '../config.js';
import { clamp, inRect, fmtMoney } from './util.js';
import { assignServing, bbCapability, coOf, isLive } from './network.js';
import { refreshOutages, usfPromised } from './events.js';
import { computePower } from './plant.js';
import { ispMonthly } from './isps.js';

const DAY_HOURS_EQUIV = 6; // erlang busy-hour → daily erlang-hours
export const hash01 = (n) => { let x = Math.imul(n ^ 0x5bd1e995, 0x27d4eb2d); x ^= x >>> 15; x = Math.imul(x, 0x165667b1); x ^= x >>> 13; return ((x >>> 0) % 10000) / 10000; };

export function unlockHalf(year) {
  let h = UNLOCK_STAGES[0][1];
  for (const [y, v] of UNLOCK_STAGES) if (year >= y) h = v;
  return h;
}
export function unlockRect(year) {
  const h = unlockHalf(year), cx = 80, cy = 80;
  return { x0: Math.max(0, cx - h), y0: Math.max(0, cy - h), x1: Math.min(MAP_W - 1, cx + h - 1), y1: Math.min(MAP_H - 1, cy + h - 1) };
}

function lotUnlockYear(lot) {
  for (const [yy, h] of UNLOCK_STAGES) {
    const r = { x0: 80 - h, y0: 80 - h, x1: 80 + h - 1, y1: 80 + h - 1 };
    if (inRect(r, lot.x, lot.y) && inRect(r, lot.x + lot.w - 1, lot.y + lot.h - 1)) return yy;
  }
  return 9999;
}

export function makeBuilding(S, lot, year, constructing) {
  const G = S.state;
  const kind = lot.curKind || lot.kind;
  const def = BUILDING_KINDS[kind];
  const r = hash01(lot.i * 7 + 3);
  const units = Math.round(def.units[0] + (def.units[1] - def.units[0]) * r);
  return {
    id: G.nextId++, lot: lot.i, x: lot.x, y: lot.y, foot: lot.w, kind, style: lot.style, face: lot.face, units,
    biz: def.biz, built: year, constructing, doneAt: constructing ? year + 0.15 + r * 0.15 : 0,
    node: null, cnode: null, fnode: null, loopKft: 0, coiled: false, reach: 0, voiceQ: 0,
    want: 0, lines: 0, waiting: 0, waitMo: 0, dial: 0, bb: 0, bbWant: 0, bbTech: 'none', bbMbps: 0,
    fiber: false, lost: 0, clec: 0, shareV: 1, shareB: 0.5, sat: 0.8, complaints: 0, cause: '', out: '', outUntil: 0,
    copperCond: 1, ug: false, ontBatt: false, usf: false, cable: hash01(lot.i * 13 + 1),
  };
}

// ----- Growth: new development and redevelopment -----
export function growth(S, initial = false) {
  const G = S.state, M = S.map, y = G.time.year;
  const U = G.unlocked;
  const econ = G._econ ?? 1;
  const lag = econ < 0.95 ? 1.2 : 0; // recessions delay construction
  let changed = false;
  if (!S.builtLots) S.builtLots = new Set(G.buildings.map(b => b.lot));
  const blocked = new Set(G.blockedLots || []);
  let budget = initial ? 1e9 : 260; // max new buildings per month (keeps frames smooth)
  for (const lot of M.lots) {
    if (budget <= 0) break;
    if (lot.cut || S.builtLots.has(lot.i) || blocked.has(lot.i)) continue;
    if (lot.devYear + lag > y) continue;
    if (!inRect(U, lot.x, lot.y) || !inRect(U, lot.x + lot.w - 1, lot.y + lot.h - 1)) continue;
    // land revealed by a map pull-out develops over the next couple of years, not all at once
    if (!initial) { const uy = lotUnlockYear(lot); if (uy > 1984 && y < uy + hash01(lot.i * 5 + 2) * 2.5) continue; }
    // a node built on this lot blocks it
    let clash = false;
    for (let dy = 0; dy < lot.h && !clash; dy++) for (let dx = 0; dx < lot.w; dx++) if (S.nAt[M.idx(lot.x + dx, lot.y + dy)] >= 0) { clash = true; break; }
    if (clash) { (G.blockedLots = G.blockedLots || []).push(lot.i); continue; }
    lot.curKind = lot.kind;
    const b = makeBuilding(S, lot, y, !initial);
    G.buildings.push(b);
    S.builtLots.add(lot.i);
    budget--; changed = true;
  }
  // redevelopment (density upgrades)
  for (const b of G.buildings) {
    const lot = M.lots[b.lot];
    if (!lot || !lot.upKind || b.kind === lot.upKind || lot.upYear + lag > y || b.constructing) continue;
    if (b.upgraded) continue;
    b.upgraded = true;
    lot.curKind = lot.upKind;
    const def = BUILDING_KINDS[lot.upKind];
    const r = hash01(lot.i * 11 + 5);
    b.kind = lot.upKind; b.biz = def.biz;
    b.units = Math.round(def.units[0] + (def.units[1] - def.units[0]) * r);
    b.constructing = true; b.doneAt = y + 0.25;
    b.lines = 0; b.bb = 0; b.dial = 0; b.fiber = false;
    changed = true;
    S.news(`${BUILDING_KINDS[lot.upKind].label} going up where a ${lot.kind === 'sfh' ? 'house' : 'smaller building'} used to be.`, 'growth', b.x, b.y, 0.02);
  }
  if (changed) { S.reindex(); G._rev.buildings++; }
}

function finishConstruction(S) {
  const G = S.state, y = G.time.year;
  let changed = false;
  for (const b of G.buildings) if (b.constructing && y >= b.doneAt) { b.constructing = false; changed = true; }
  if (changed) G._rev.buildings++;
}

// ----- Market & competition -----
function cableCoverage(y) { return clamp(0.45 + (y - 1984) * 0.05, 0, 0.97); }

function bbScore(speed, expect, reliab, price) {
  if (speed <= 0) return -9;
  return 1.3 * Math.log(1 + speed / expect) + 1.4 * reliab - price / 70;
}

export function monthly(S) {
  const G = S.state, M = S.map, y = G.time.year;
  const st = G.stats;
  // ---- macro economy ----
  const inRec = ECONOMY.recessions.some(([a, b]) => y >= a && y <= b);
  G._econ = (inRec ? 0.88 : 1.0) + 0.05 * Math.sin(y * 1.7 + (G.seedNum % 7));
  // ---- unlock ----
  const ur = unlockRect(y);
  if (ur.x0 !== G.unlocked.x0) {
    G.unlocked = ur; G._rev.buildings++; G._rev.network++;
    S.news('The map pulls out: new subdivisions are being platted at the edge of town.', 'era');
  }
  finishConstruction(S);
  growth(S);
  computePower(S);
  assignServing(S);

  // ---- demand constants ----
  const vDes = curveAt(DEMAND.voiceDesire, y), bizV = curveAt(DEMAND.bizVoice, y);
  const dDes = curveAt(DEMAND.dialDesire, y), bDes = y >= DEMAND.bbLaunch ? curveAt(DEMAND.bbDesire, y) : G.rd.dsl ? curveAt(DEMAND.bbDesireRd, y) : 0;
  const expect = curveAtLog(DEMAND.bbExpect, Math.max(1999, y));
  const cableSpd = y >= 1999 ? curveAt(CABLE.speed, y) : 0;
  const cablePrice = curveAt(CABLE.price, y);
  const wSub = curveAt(WIRELESS.voiceSubstitution, y);
  const fwa = y >= WIRELESS.fwaYear ? curveAt(WIRELESS.fwaSpeed, y) : 0;
  const cableVoice = y >= CABLE.voiceYear ? clamp((y - CABLE.voiceYear) * 0.035, 0, 0.25) : 0;
  const churnRate = y >= 2007 ? 0.07 : y >= 1999 ? 0.045 : 0.03;
  const lluOn = y >= REGULATION.lluYear;
  const cleTarget = lluOn ? (y < 2005 ? 0.06 : Math.max(0.01, 0.06 - (y - 2005) * 0.01)) : 0;
  const adsBoost = (G.ads || 0) * 0.06;
  const pm = G.isp.priceMult || 1;
  const bondPenalty = G.bond ? 0.05 : 0;
  G._dialOurs = G.isp.enabled ? clamp(0.38 + adsBoost + (1 - pm) * 0.8, 0.05, 0.8) : 0;

  // ---- per-CO capacity accounting ----
  const coPortUse = new Map(), cabLineUse = new Map(), dslUse = new Map(), ponSubs = new Map();
  const capOf = (n) => {
    if (n.type === 'cab') {
      if (n.kind === 'sai') { const l = S.linkById.get(n.link); return l ? LINK_TIERS[l.tier].ch * l.units : 0; }
      return CABINETS[n.kind].capLines;
    }
    return Infinity;
  };
  for (const b of G.buildings) {
    if (!b.node || !b.lines) continue;
    const n = S.nodeById.get(b.node); if (!n) continue;
    if (!b.fiber) {
      const co = n.type === 'co' ? n : coOf(S, n);
      if (co) coPortUse.set(co.id, (coPortUse.get(co.id) || 0) + b.lines);
      if (n.type === 'cab') cabLineUse.set(n.id, (cabLineUse.get(n.id) || 0) + b.lines);
    }
    if (b.bb > 0) {
      if (b.fiber) ponSubs.set(n.id, (ponSubs.get(n.id) || 0) + b.bb);
      else { const cap = b._bbHost; if (cap) dslUse.set(cap, (dslUse.get(cap) || 0) + b.bb); }
    }
  }
  // ---- connections, churn, satisfaction ----
  let crewConnect = Math.max(30, 160 * G.crews.line - 60 * Math.min(G.crews.line, activeProjects(G)));
  if (G.mode === 'sandbox') crewConnect = 1e9;
  let connCost = 0, waitingTotal = 0, lines = 0, bbSubs = 0, complaintsTotal = 0, fiberCut = 0;
  const causeCount = {};
  const cutover = G.rules.autoCutover !== 'manual';
  const usfPromise = usfPromised(S); // each home is held to the speed its bid promised, while the bid is audited
  for (const b of G.buildings) {
    if (b.constructing) { b.complaints = 0; continue; }
    const def = BUILDING_KINDS[b.kind];
    const n = b.node ? S.nodeById.get(b.node) : null;
    // fiber cutover (rip and replace): move customers onto fiber once an FDH covers them
    if (!b.fiber && b.fnode && cutover && crewConnect > 0) {
      const f = S.nodeById.get(b.fnode);
      const co = f && coOf(S, f);
      if (co && f && isLive(f) && oltRoom(S, co, ponSubs)) {
        b.fiber = true; b.wired = true; fiberCut++;
        if (b.bb > 0) ponSubs.set(f.id, (ponSubs.get(f.id) || 0) + b.bb); // later cutovers this month see it
        const cost = CONNECT_COST.fttp * Math.max(1, b.lines + b.bb * 0.5) * (G.rd.fiber ? 0.85 : 1);
        connCost += cost; crewConnect -= Math.max(1, b.units * 0.3);
        b.node = f.id; G._rev.network++;
      }
    }
    // target demand
    const wantV = b.biz ? b.units * bizV : b.units * vDes;
    const cap = bbCapability(S, b);
    b._bbHost = cap.host ? cap.host.id : null;
    const ourBBspeed = cap.mbps * (b.fiber ? 1 : 1) / Math.max(1, (n && n._load ? Math.max(1, n._load.peakUtil || 0) : 1));
    b.bbTech = cap.tech; b.bbMbps = cap.mbps;
    // shares
    const reliab = clamp(b.sat, 0, 1);
    const hasCable = b.cable < cableCoverage(y);
    // voiceDesire already includes cord-cutting; unhappy customers leave faster for cable/wireless
    let targetV = 1 - wSub * Math.max(0, 0.9 - reliab) * 1.6 - cableVoice * (hasCable ? 1 : 0) * (1.1 - reliab) - bondPenalty;
    if (b.fiber) targetV += 0.08;
    targetV = clamp(targetV + adsBoost * 0.5, 0.05, 1);
    b.shareV += (targetV - b.shareV) * churnRate;
    // broadband share (logit over us / cable / fixed wireless)
    if (bDes > 0) {
      const price = bbPrice(b.bbTech, y) * pm;
      const sUs = bbScore(ourBBspeed, expect, reliab, price) + adsBoost * 2 + (b.fiber ? 0.25 : 0);
      const sCab = hasCable && cableSpd > 0 ? bbScore(cableSpd * (1 - CABLE.busySlowdown * 0.5), expect, CABLE.reliab, cablePrice) : -9;
      const sFwa = fwa > 0 ? bbScore(fwa, expect, 0.55, 50) : -9;
      const e = [Math.exp(2.2 * sUs), Math.exp(2.2 * sCab), Math.exp(2.2 * sFwa)];
      let targetB = e[0] / (e[0] + e[1] + e[2]);
      if (ourBBspeed <= 0) targetB = 0;
      const rate = targetB > b.shareB ? 0.12 : churnRate * 1.5;
      b.shareB += (targetB - b.shareB) * rate;
    }
    b.clecFrac = b.clecFrac ?? 0;
    b.clecFrac += (cleTarget * (b.biz ? 1.6 : 0.6) * (1.2 - reliab) - b.clecFrac) * 0.05;
    // dithered rounding: a stable per-building threshold so small buildings don't all flip at once
    const dz = hash01(b.lot * 31 + 7);
    const targetLines = Math.max(0, Math.floor(wantV * b.shareV * (1 - b.clecFrac) + dz));
    b.clec = Math.floor(wantV * b.shareV * b.clecFrac + dz);
    b.want = targetLines;
    b.lost = Math.max(0, Math.floor(wantV + dz) - targetLines - b.clec);
    // connect / disconnect voice
    if (b.lines > targetLines) { b.lines = targetLines; }
    else if (b.lines < targetLines) {
      let need = targetLines - b.lines;
      let ok = 0;
      // a home needs a drop (wired) before crews can jumper lines to it; fiber homes come with one
      if (n && b.voiceQ > 0 && (b.wired || b.fiber) && !b.out) {
        if (b.fiber) ok = need;
        else {
          const co = n.type === 'co' ? n : coOf(S, n);
          const used = co ? (coPortUse.get(co.id) || 0) : 0;
          const portRoom = co ? co.ports - used : 0;
          const cabRoom = n.type === 'cab' ? capOf(n) - (cabLineUse.get(n.id) || 0) : Infinity;
          ok = Math.max(0, Math.min(need, portRoom, cabRoom, Math.floor(crewConnect)));
          if (co) coPortUse.set(co.id, used + ok);
          if (n.type === 'cab') cabLineUse.set(n.id, (cabLineUse.get(n.id) || 0) + ok);
          if (portRoom <= 0 && co) co._portsFull = true;
          if (cabRoom <= 0 && n.type === 'cab') n._full = true;
        }
        crewConnect -= ok;
        connCost += ok * (b.fiber ? CONNECT_COST.copper * 0.3 : DIST.lineJumper);
      }
      b.lines += ok;
    }
    b.waiting = Math.max(0, targetLines - b.lines);
    b.waitMo = b.waiting > 0 ? b.waitMo + 1 : 0;
    // dial-up users (share of our lines; flat-rate & 2nd-line boom baked into desires)
    b.dial = Math.min(b.lines, Math.floor(b.units * dDes * (b.biz ? 0.6 : 1) * b.shareV + hash01(b.lot * 17 + 3)));
    // broadband subs
    const wantB = b.units * bDes * (b.biz ? 1.2 : 1);
    let tB = Math.floor(wantB * b.shareB + hash01(b.lot * 23 + 11));
    if (b.bbTech === 'none' || !n) tB = 0;
    if (tB > b.bb) {
      // provision: DSL ports / PON capacity
      let room = Infinity;
      if (b.fiber) room = Infinity;
      else if (cap.host) { room = (cap.host.dslPorts || 0) - (dslUse.get(cap.host.id) || 0); if (cap.tech === 'isdn') room = Infinity; }
      const add = Math.max(0, Math.min(tB - b.bb, room));
      if (cap.host && !b.fiber) dslUse.set(cap.host.id, (dslUse.get(cap.host.id) || 0) + add);
      if (room <= 0 && cap.host) cap.host._dslFull = true;
      b.bb += add;
      b._bbWait = tB - b.bb;
    } else { b.bb = tB; b._bbWait = 0; }
    if (b.bb > 0) b.dial = Math.max(0, b.dial - b.bb);
    b.bbWant = Math.floor(wantB + hash01(b.lot * 23 + 11));
    // usf obligation tracking
    const promised = b.usf ? usfPromise.get(b.id) : undefined;
    b._usfShort = promised !== undefined && b.bbMbps < promised;

    // ---- satisfaction & complaints ----
    const comp = {};
    const L = Math.max(1, b.lines);
    if (b.waiting > 0 && b.waitMo > 1) comp['Waiting for a phone line'] = b.waiting * 0.12 * Math.min(2.5, b.waitMo / 2);
    if (b.lines > 0 && b.voiceQ < 1) comp['Noisy line'] = L * (1 - b.voiceQ) * 0.04;
    if (n && n._load) {
      const co = n.type === 'co' ? n : coOf(S, n);
      const pb = Math.max(n._load.peakBlock || 0, co && co._load ? co._load.peakBlock || 0 : 0);
      if (pb > 0.005) comp['Busy signals'] = L * Math.min(1, pb * 4) * 0.06;
      const pu = Math.max(n._load.peakUtil || 0, co && co._load ? (co._uData || 0) : 0);
      if (b.bb > 0 && pu > 0.95) comp['Slow at night (congestion)'] = b.bb * Math.min(1, (pu - 0.9)) * 0.08;
    }
    if (b.outHrs > 0) comp['Outage'] = L * Math.min(1, b.outHrs / 24) * 0.25;
    if (b.bb > 0 && bDes > 0) {
      const ratio = ourBBspeed / expect;
      if (ratio < 0.6) comp['Internet too slow'] = b.bb * (0.6 - ratio) * 0.06;
    }
    if (b._bbWait > 0 && b.bbTech !== 'none') comp['Can\'t get broadband'] = b._bbWait * 0.04;
    if (b.lines > 0 && b.copperCond < 0.45 && !b.fiber) comp['Crackling old copper'] = L * (0.45 - b.copperCond) * 0.05;
    let c = 0, top = '', topV = 0;
    for (const k in comp) { c += comp[k]; if (comp[k] > topV) { topV = comp[k]; top = k; } }
    b.complaints = c; b.cause = c > 0.05 ? top : '';
    if (top && c > 0.05) causeCount[top] = (causeCount[top] || 0) + c;
    const per = c / Math.max(1, b.units);
    const sNow = clamp(1 - per * 6, 0, 1);
    b.sat = b.sat * 0.6 + sNow * 0.4;
    b.outHrs = 0;
    complaintsTotal += c;
    lines += b.lines; bbSubs += b.bb; waitingTotal += b.waiting;
  }
  for (const n of G.nodes) if (n.type === 'co') { n._portLines = coPortUse.get(n.id) || 0; n._newLines = 0; }
  for (const n of G.nodes) if (n.type === 'cab') n._lineUse = cabLineUse.get(n.id) || 0;
  for (const n of G.nodes) n._dslUse = dslUse.get(n.id) || 0;
  for (const [id, v] of ponSubs) { const n = S.nodeById.get(id); if (n) n._ponSubs = v; }
  if (fiberCut) G._rev.buildings++;
  G._lines = lines; G._bb = bbSubs; G._waiting = waitingTotal; G._complaints = complaintsTotal;
  G._causes = causeCount;

  // ---- finances ----
  const rev = {}, cost = {};
  let resLines = 0, bizLines = 0, ldErl = 0, ourDial = 0, clec = 0, usfLines = 0;
  const erlRes = curveAt(DEMAND.voiceErlRes, y), erlBiz = curveAt(DEMAND.voiceErlBiz, y), ld = curveAt(DEMAND.ldShare, y);
  const bbRev = {};
  let copperPassed = 0, fiberPassed = 0, copperCondSum = 0;
  // copper plant is retired automatically once every customer in a copper serving area is on fiber
  const copperLive = new Map();
  for (const b of G.buildings) if (b.cnode && !b.fiber && !b.constructing) copperLive.set(b.cnode, (copperLive.get(b.cnode) || 0) + 1);
  for (const n of G.nodes) if ((n.type === 'cab' || n.type === 'co') && !n.constructing && n.kind !== 'fdh') {
    const live = copperLive.get(n.id) || 0;
    const had = G.buildings.some(b => b.cnode === n.id);
    if (had && !live && !n.copperRetired) { n.copperRetired = true; S.news(`${n.name}: every customer is on fiber. The old copper is retired.`, 'build', n.x, n.y); }
    else if (live && n.copperRetired) n.copperRetired = false;
  }
  for (const b of G.buildings) {
    if (b.constructing) continue;
    if (b.biz) bizLines += b.lines; else resLines += b.lines;
    ldErl += b.lines * (b.biz ? erlBiz : erlRes) * ld;
    ourDial += b.dial * G._dialOurs;
    if (b.bb > 0) { const p = bbPrice(b.bbTech, y) * pm * (b.biz ? PRICES.bizBbMult : 1); bbRev[b.bbTech] = (bbRev[b.bbTech] || 0) + p * b.bb; }
    clec += b.clec;
    if (b.usf) usfLines += b.lines + b.bb;
    if (b.cnode && !b.fiber) { copperPassed += b.units; copperCondSum += b.units * b.copperCond; }
    else if (b.cnode && b.fiber && copperLive.get(b.cnode)) copperPassed += b.units * 0.5; // two networks until the job's done
    if (b.fnode) fiberPassed += b.units;
  }
  rev.local = (resLines * curveAt(PRICES.resLine, y) + bizLines * curveAt(PRICES.bizLine, y));
  rev.features = (resLines + bizLines) * curveAt(PRICES.features, y) * (y >= REGULATION.priceCapYear ? 1 : 0.5);
  if (G.reg.regime === 'pricecap') {
    // price caps froze what rate-of-return had been paying as access charges & support, which then erode:
    // slowly through the 90s, faster with VoIP, and steeply after the 2011 intercarrier-compensation reform.
    if (!G.reg.supportBase) G.reg.supportBase = G.reg.rorAvg || 60000;
    rev.access = G.reg.supportBase * curveAt([[1990, 1], [2000, 0.85], [2008, 0.65], [2011, 0.55], [2016, 0.22], [2025, 0.08]], y);
  }
  rev.longDistance = ldErl * DAY_HOURS_EQUIV * 30.4 * 60 * curveAt(PRICES.ldPerMin, y);
  const flat = y >= REGULATION.flatRateYear;
  rev.dialup = ourDial * (flat ? curveAt(PRICES.dialFlat, y) * pm : PRICES.dialHourly * 5.5 * pm);
  for (const k in bbRev) rev['bb_' + k] = bbRev[k];
  const hub = G.nodes.find(n => n.type === 'hub');
  const rivalPeak = G._rivalDialPeak || 0;
  rev.isps = rivalPeak * PRICES.rivalTrunkPerCh * (hub && hub.meetMe ? 1.3 : 1) + (hub && hub.meetMe ? (G._rivalMbPeak || 0) * curveAt(PRICES.transitPerMbps, y) : 0);
  ispMonthly(S, rev); // local ISPs: PRI lines on CO ports, backhaul orders (isps.js); replaces rev.isps once they exist
  let cages = 0; for (const n of G.nodes) if (n.type === 'co') cages += n.colo || 0;
  rev.wholesale = clec * curveAt(PRICES.lluWholesale, y) + (lluOn ? Math.min(cages, Math.ceil(clec / 150) + 1) * PRICES.coloPerCage : 0);
  if (G.reg.fttnShared) {
    let fttnBB = 0; for (const b of G.buildings) if (b.bbTech === 'vdsl' || b.bbTech === 'vdslv') fttnBB += b.bb;
    rev.wholesale += fttnBB * 0.15 * 20; // wholesale access on shared FTTN
  }
  let cell = 0;
  for (const t of G.nodes) if (t.type === 'tower' && t.backhaul) {
    const l = S.linkById.get(t.backhaul);
    if (l && !l.constructing && !l.dmg) cell += LINK_TIERS[l.tier].medium === 'fiber' ? PRICES.cellBackhaul.fiber * Math.max(1, Math.log2(1 + LINK_TIERS[l.tier].mbps * l.units / 100)) : PRICES.cellBackhaul.t1 * l.units;
  }
  rev.cellBackhaul = cell;
  rev.usf = usfLines * PRICES.usfPerLine;
  if (G._monthInstall) { rev.installs = G._monthInstall; G._monthInstall = 0; }
  let shake = 0; for (const n of G.nodes) if (n.type === 'co' && n.shake) shake += 1500;
  rev.shakeAlert = shake;

  // costs
  const crewCost = curveAt(COSTS.crewPerMo, y);
  cost.crews = (G.crews.line + G.crews.repair) * crewCost;
  let coCost = 0, cabCost = 0, linkCost = 0;
  for (const n of G.nodes) {
    if (n.type === 'co' && !n.constructing) {
      const sw = SWITCHES[n.sw] || SWITCHES.sxs;
      coCost += COSTS.coBaseMo + sw.maint * n.ports + (n.modems || 0) * 4 + (n.dslPorts || 0) * 1.2 + (n.olt ? n.olt.ports * 40 : 0) + (n.batteryHrs || 0) * 60 + (n.generator ? 600 : 0) + (n.colo || 0) * 300;
    } else if (n.type === 'cab' && !n.constructing) {
      cabCost += CABINETS[n.kind].maint * (1 + (1 - (n.cond ?? 1)) * 1.5) + (n.dslPorts || 0) * 1.5 + (n.batteryHrs || 0) * 8;
    } else if (n.type === 'hub') {
      coCost += 3000 + (hub.meetMe ? 4000 : 0);
    }
  }
  for (const l of G.links) {
    if (l.constructing) continue;
    const c = CABLE_COST[l.medium] || CABLE_COST.copper;
    const age = 1 + 2 * Math.pow(1 - (l.cond ?? 1), 2);
    linkCost += l.lenKft * c.maintPerKftMo * age * (l.ug ? 0.7 : 1.3) + LINK_TIERS[l.tier].unitCost * l.units * 0.004;
  }
  const avgCopperCond = copperPassed > 0 ? copperCondSum / copperPassed : 1;
  cost.centralOffices = coCost; cost.cabinets = cabCost; cost.cable = linkCost;
  cost.copperPlant = copperPassed * 1.15 * (1 + 2.2 * Math.pow(1 - avgCopperCond, 2));
  cost.fiberPlant = fiberPassed * 0.35;
  // Spending charged to cash when it happened (spend(), paid fines, …) is collected in the G._month* buckets.
  // It shows in this month's report but must not leave cash a second time below.
  const paid = { construction: G._monthCapex || 0, connections: G._monthConn || 0, fines: G._monthFines || 0, other: G._monthOther || 0 };
  G._monthCapex = 0; G._monthConn = 0; G._monthFines = 0; G._monthOther = 0;
  cost.connections = connCost + paid.connections;
  cost.interest = G.fin.debt * curveAt(COSTS.interestRate, y) / 12 * (G.bond ? 1.4 : 1);
  cost.advertising = (G.ads || 0) * COSTS.advertisingUnit;
  if (paid.construction) cost.construction = paid.construction;
  if (paid.fines) cost.fines = paid.fines;
  if (paid.other) cost.other = paid.other;

  // regulation: rate-of-return true-up
  const regulated = rev.local + rev.longDistance + (rev.features || 0);
  const opex = Object.entries(cost).filter(([k]) => k !== 'construction' && k !== 'fines' && k !== 'connections').reduce((a, [, v]) => a + v, 0);
  const depreciation = G.fin.rateBase / (COSTS.depreciationLife * 12);
  // connection work (jumpers, fiber cutovers, drops) is capitalised like the old service orders;
  // construction joined the rate base when it was ordered (spend()); fines are never recoverable
  G.fin.rateBase = Math.max(0, G.fin.rateBase - depreciation) + cost.connections;
  if (G.reg.regime === 'ror') {
    const requirement = opex + depreciation + PRICES.rorAllowed / 12 * G.fin.rateBase;
    const other = Object.entries(rev).filter(([k]) => k !== 'local' && k !== 'longDistance' && k !== 'features').reduce((a, [, v]) => a + v, 0);
    const gap = requirement - (regulated + other);
    if (gap > 0) rev.rateCase = Math.min(gap, regulated * 1.2);
    else rev.rateCase = Math.max(gap * 0.5, -regulated * 0.3);
    // remember the average true-up: it becomes frozen access/support revenue under price caps
    G.reg.rorAvg = G.reg.rorAvg ? G.reg.rorAvg * 0.9 + Math.max(0, rev.rateCase) * 0.1 : Math.max(0, rev.rateCase);
  }
  const R = Object.values(rev).reduce((a, v) => a + v, 0);
  const C = Object.values(cost).reduce((a, v) => a + v, 0);
  const prepaid = paid.construction + paid.connections + paid.fines + paid.other;
  const net = R - (C - prepaid); // cash movement now: every dollar leaves cash exactly once
  G.fin.cash += net;
  G.fin.lastMonth = { rev, cost, net: R - C, R, C };
  G.fin.ytdRev = (G.fin.ytdRev || 0) + R;

  // ---- bondholders ----
  if (G.bond) {
    const surplus = Math.max(0, net);
    const pay = Math.min(G.bond.owed, surplus * 0.75 + 30000);
    G.bond.owed -= pay; G.fin.cash -= pay;
    G.bond.capex = (G.bond.capex || 0) + surplus * 0.2;
    G.bond.months = (G.bond.months || 0) + 1;
    if (G.bond.owed <= 0) {
      const quick = G.bond.months < 60;
      G.bond = null;
      S.alert({ kind: 'bond', title: 'You\'re Free of the Bondholders', text: quick ? 'Paid back quickly. Lenders are impressed and offer a fresh loan on better terms for upgrades.' : 'The bondholders have their money back. The company is yours again.', choices: quick ? [{ key: 'refi', label: 'Take a $3M upgrade loan at a good rate' }, { key: 'ok', label: 'No thanks' }] : [{ key: 'ok', label: 'Back to work' }], terms: [] });
    }
  }
  // auto-borrow to cover overdrafts; trigger bondholders if credit runs out
  const creditLimit = creditLimitOf(G);
  if (G.bond && G.fin.cash < 0) { G.bond.owed += -G.fin.cash; G.fin.cash = 0; }
  if (G.fin.cash < 0 && G.mode !== 'sandbox') {
    const need = -G.fin.cash + 50000;
    if (G.fin.debt + need <= creditLimit && !G.bond) {
      G.fin.debt += need; G.fin.cash += need;
      S.news(`Cash ran dry: the treasurer drew ${fmtMoney(need)} on the credit line.`, 'finance');
    } else {
      G._broke = (G._broke || 0) + 1;
      if (G._broke >= 2 && !G.bond) { G._bondWhy = 'broke'; bondholders(S, 'Out of cash and out of credit.'); }
    }
  } else G._broke = 0;
  if (G.mode === 'sandbox' && G.fin.cash < 1e6) G.fin.cash += 5e6;

  // ---- aging ----
  aging(S);

  // ---- regulator (quarterly) ----
  G._qComplaints = (G._qComplaints || 0) + complaintsTotal;
  G._qMonths = (G._qMonths || 0) + 1;
  if (G._qMonths >= 3) { regulator(S, G._qComplaints / 3, Math.max(1, lines)); G._qComplaints = 0; G._qMonths = 0; }

  // ---- monthly stats & history ----
  const mAvail = st.mAtt > 0 ? 1 - st.mFail / st.mAtt : 1;
  st.lastMonthAvail = mAvail;
  st.lastCauses = Object.assign({}, st.mCause);
  st.mAtt = 0; st.mFail = 0; st.mCause = {};
  const totalAvail = st.attempts > 0 ? 1 - st.failures / st.attempts : 1;
  G.fin.history.push({ y: +y.toFixed(3), rev: Math.round(R), cost: Math.round(C), cash: Math.round(G.fin.cash), debt: Math.round(G.fin.debt), lines, bb: bbSubs, avail: mAvail, totalAvail, complaints: Math.round(complaintsTotal), waiting: waitingTotal, data: st.dataBits, rev_parts: compact(rev), cost_parts: compact(cost) });
  if (G.fin.history.length > 600) G.fin.history.shift();
  // year rollover
  const yr = Math.floor(y);
  if (G._lastYear !== yr) {
    if (G._lastYear) {
      const ya = st.yAtt > 0 ? 1 - st.yFail / st.yAtt : 1;
      st.years.push({ y: G._lastYear, avail: ya, causes: Object.fromEntries(Object.entries(st.yCause || {}).map(([k, v]) => [k, v / Math.max(1, st.yAtt)])) });
      st.yAttPrev = st.yAtt; st.yAtt = 0; st.yFail = 0; st.yCause = {};
    }
    G._lastYear = yr;
  }
  // rival ISP peaks reset monthly (tracked by traffic step)
  G._rivalDialPeak = G._rivalDialPeakNow || 0; G._rivalDialPeakNow = 0;
  G._rivalMbPeak = G._rivalMbPeakNow || 0; G._rivalMbPeakNow = 0;
  refreshOutages(S);
}

function compact(o) { const r = {}; for (const k in o) r[k] = Math.round(o[k]); return r; }

export function creditLimitOf(G) {
  const annual = G.fin.history.slice(-12).reduce((a, h) => a + h.rev, 0) || 1.2e6;
  return Math.max(4e6, annual * 3.5);
}

export function bbPrice(tech, y) {
  const p = PRICES.bb[tech === 'vdsl' ? 'vdsl' : tech];
  return p ? curveAt(p, y) : 0;
}

function oltRoom(S, co, ponSubs) {
  if (!co.olt || !co.olt.ports) return false;
  let pons = 0;
  const G = S.state;
  for (const n of G.nodes) if (n.type === 'cab' && n.kind === 'fdh' && coOf(S, n) === co) pons += Math.ceil(((ponSubs.get(n.id) || 0) + 1) / 32);
  return pons <= co.olt.ports;
}

export function activeProjects(G) { return G.projects.filter(p => !p.repair).length; }

// ----- Aging and random faults -----
function aging(S) {
  const G = S.state, M = S.map;
  const rng = S.rng;
  for (const l of G.links) {
    if (l.constructing) continue;
    let rate = l.medium === 'fiber' ? 0.006 : l.ug ? 0.014 : 0.021;
    const mid = l.path[(l.path.length / 2) | 0];
    if (mid && (M.hazard[M.idx(mid[0], mid[1])] & HAZARD.FLOOD) && l.medium === 'copper') rate *= 1.5;
    l.cond = Math.max(0.02, (l.cond ?? 1) - rate / 12);
    const p = l.lenKft * 0.0035 * Math.pow(1 - l.cond, 2) * (l.ug ? 0.6 : 1.4);
    if (!l.dmg && rng() < p) { l.dmg = 1; l.dmgCause = 'Cable fault'; G._rev.network++; G._rev.layer++; S.news(`Cable fault on the ${linkName(S, l)}. Repair crew dispatched.`, 'fault', l.path[0][0], l.path[0][1]); }
  }
  for (const n of G.nodes) {
    if (n.constructing || n.type === 'tower' || n.type === 'hub') continue;
    // distribution plant (copper in the neighborhood) ages too
    n.plantCond = Math.max(0.05, (n.plantCond ?? 1) - (n.plantUG ? 0.013 : 0.02) / 12);
    if (n.type === 'cab') {
      n.cond = Math.max(0.05, (n.cond ?? 1) - 0.025 / 12);
      if (!n.dmg && rng() < 0.004 * Math.pow(1 - n.cond, 2) * 4) { n.dmg = 1; n.dmgCause = 'Cabinet failure'; G._rev.network++; G._rev.layer++; S.news(`${n.name} failed. Crews are on it.`, 'fault', n.x, n.y); }
    }
  }
  // per-building copper condition follows its serving plant
  for (const b of G.buildings) {
    if (!b.cnode) continue;
    const n = S.nodeById.get(b.cnode);
    if (!n) continue;
    let c = n.plantCond ?? 1;
    if (n.type === 'cab' && n.kind === 'sai') { const co = coOf(S, n); if (co) c = Math.min(c, (co.plantCond ?? 1) * 0.5 + c * 0.5); }
    b.copperCond = b.fiber ? 1 : c;
    // individual loop trouble
    if (!b.fiber && b.lines > 0 && !b.out && rng() < 0.0025 * Math.pow(1 - c, 2) * Math.min(4, b.units)) {
      b.outUntil = G.time.year + 0.008; b.out = 'Line trouble'; b.outHrs = (b.outHrs || 0) + 36;
    }
  }
}

function linkName(S, l) {
  const a = S.nodeById.get(l.a), b = S.nodeById.get(l.b);
  return `${a ? a.name : '?'} – ${b ? b.name : '?'} cable`;
}

// ----- Regulator -----
function regulator(S, complaintsMo, lines) {
  const G = S.state, R = G.reg;
  const idx = complaintsMo / lines * 1000; // complaints per 1000 lines per month
  R.complaintIndex = idx;
  if (G.mode === 'sandbox') return;
  // consent decree tracking
  if (R.decree) {
    if (G.time.year > R.decree.deadline) {
      if (R.decree.spent >= R.decree.amount) {
        S.news('The regulator accepts your build-out. Consent agreement satisfied.', 'reg');
        R.standing = Math.min(1, R.standing + 0.2);
      } else {
        const owed = R.decree.amount - R.decree.spent;
        R.strikes++;
        G.fin.cash -= owed; G._monthFines = (G._monthFines || 0) + owed;
        S.alert({ kind: 'fine', title: 'Consent Agreement Broken', text: `You promised to build and didn't. The remaining ${fmtMoney(owed)} is due as a fine, and the commission is keeping score (${R.strikes} strike${R.strikes > 1 ? 's' : ''}).`, choices: [{ key: 'ok', label: 'Understood' }], terms: [] });
        S.autopause('fine');
      }
      R.decree = null;
    }
  }
  const thresh = 10;
  if (idx > thresh) {
    R.notices = (R.notices || 0) + 1;
    R.standing = Math.max(0, R.standing - 0.1);
    if (R.notices === 1) {
      S.alert({ kind: 'reg', title: 'Letter from the Utilities Commission', text: `Complaints are running at ${idx.toFixed(1)} per 1,000 lines a month. The commission expects that to come down. Check the Satisfaction layer and the Reports panel to see why people are complaining.`, choices: [{ key: 'ok', label: 'We\'re on it' }], terms: ['Universal Service'], focus: worstArea(S) });
    } else if (!R.decree && R.notices >= 3) {
      const fine = Math.round(clamp(lines * 30 * Math.min(3, idx / thresh), 100000, 3e6) / 1000) * 1000;
      R.pendingFine = fine;
      S.alert({
        kind: 'fine', title: 'Regulatory Fine', text: `After repeated complaints the commission proposes a ${fmtMoney(fine)} fine. They would rather see the money go into the network. Too many fines and competitors will bid for your franchise.`, terms: ['Universal Service'],
        choices: [
          { key: 'decree', label: `Consent agreement: invest ${fmtMoney(fine)} in buildouts within 2 years`, hint: 'No fine if you build. Every construction dollar counts.' },
          { key: 'pay', label: `Pay the ${fmtMoney(fine)} fine`, hint: 'Counts as a strike.' },
          { key: 'contest', label: 'Contest it in hearings', hint: 'Lawyers are cheaper than cable…sometimes. 35% chance it goes away.' },
        ], focus: worstArea(S),
      });
      S.autopause('fine');
      R.notices = 0;
    }
  } else {
    R.notices = Math.max(0, (R.notices || 0) - 1);
    R.standing = Math.min(1, R.standing + 0.03);
    if (R.strikes > 0 && S.rng() < 0.04) R.strikes--;
  }
  if (R.strikes >= 3 && !G.bond) {
    G._bondWhy = 'strikes';
    bondholders(S, 'The commission put your franchise up for review. To keep it, your bondholders stepped in.');
    R.strikes = 0;
  }
}

export function worstArea(S) {
  let best = null, bv = 0;
  for (const b of S.state.buildings) if (b.complaints > bv) { bv = b.complaints; best = b; }
  return best ? { x: best.x, y: best.y } : null;
}

export function bondholders(S, why) {
  const G = S.state;
  const owed = Math.max(2e6, G.fin.debt * 1.1 + Math.max(0, -G.fin.cash));
  G.bond = { owed, since: G.time.year, capex: 0, months: 0 };
  G.fin.cash = Math.max(G.fin.cash, 250000);
  G.fin.debt = 0;
  G._rev.layer++;
  S.alert({ kind: 'bond', title: 'Hard Mode: The Bondholders', text: `${why} They bailed you out, and now they want their money back (${fmtMoney(owed)}). Upgrades are limited to a capital budget they release from your profits. Cut costs, white-knuckle it, and pay them back quickly to earn better terms.`, choices: [{ key: 'ok', label: 'Tighten the belt' }], terms: [] });
  S.autopause('fine');
}
