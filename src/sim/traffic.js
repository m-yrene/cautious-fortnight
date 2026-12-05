// Busy-hour traffic engineering: aggregate demand per node, Erlang B blocking on switches,
// trunks and modem banks, utilisation on data links and PONs, reliability accounting.
import { DEMAND, DIURNAL, curveAt, curveAtLog, SWITCHES, LINK_TIERS, PON, MODEM_KBPS, WIRELESS, BUILDING_KINDS, REGULATION, PEAK_HOLD_PER_DAY, SIM_STEP_HOURS } from '../config.js';
import { erlangB } from './util.js';
import { coOf, nodeCenter, coToHub } from './network.js';
import { legsOf, upLegs, reverseLegs, flattenLegs } from './routing.js';
import { ispTraffic } from './isps.js';

const CALLS_PER_ERL_HOUR = 20;
// busy-hour peaks hold for about a day (= a month) so month-end checks see that month's busy hour
export const PEAK_DECAY = Math.pow(PEAK_HOLD_PER_DAY, SIM_STEP_HOURS / 24);

function diurnal(arr, hour) {
  const h0 = Math.floor(hour) % 24, h1 = (h0 + 1) % 24, t = hour - Math.floor(hour);
  return arr[h0] * (1 - t) + arr[h1] * t;
}

export function econFactor(G) { return G._econ ?? 1; }

// Precompute per-year demand constants once per step
function yearConsts(G) {
  const y = G.time.year;
  return {
    y,
    erlRes: curveAt(DEMAND.voiceErlRes, y),
    erlBiz: curveAt(DEMAND.voiceErlBiz, y),
    dialErl: y >= REGULATION.flatRateYear ? DEMAND.dialErlFlat : DEMAND.dialErlMetered,
    bbUse: curveAtLog(DEMAND.bbUse, Math.max(1999, y)),
    ld: curveAt(DEMAND.ldShare, y),
    modemKbps: curveAt(MODEM_KBPS, y),
    wfh: y >= 2020.2,
  };
}

export function trafficStep(S, dh, dy) {
  const G = S.state, M = S.map;
  const k = yearConsts(G);
  const hour = G.time.hour;
  const dRes = diurnal(DIURNAL.res, hour), dBiz = diurnal(DIURNAL.biz, hour), dDial = diurnal(DIURNAL.dial, hour);
  const dBB = diurnal(k.wfh ? DIURNAL.bbWfh : DIURNAL.bb, hour);
  const dBBbiz = diurnal(DIURNAL.biz, hour) * (k.wfh ? 0.55 : 1);
  const econ = econFactor(G);

  // reset node accumulators
  for (const n of G.nodes) {
    n._vE = 0; n._dE = 0; n._mb = 0; n._lines = 0; n._subs = 0; n._outE = 0; n._dataUnits = 0; n._outData = 0;
    n._upE = 0; n._upMb = 0; n._swE = 0;
    n._load = n._load || { voiceUtil: 0, dataUtil: 0, block: 0, lines: 0, peakBlock: 0, peakUtil: 0 };
  }
  for (const l of G.links) { l._E = 0; l._mb = 0; l._load = l._load || { voiceUtil: 0, dataUtil: 0, block: 0, peakBlock: 0, peakUtil: 0 }; }

  // Share of this step for which a node's serving chain is down (0 up … 1 down all step). Damage, a cut
  // or missing feeder and a dead parent last the whole step; a power failure that ends inside the step
  // only covers its part of it (outages start on step boundaries, so only their end needs prorating).
  const y0 = G.time.year - dy;
  const fracMemo = new Map();
  const outFrac = (n, depth = 0) => {
    if (!n || depth > 12) return 1;
    let f = fracMemo.get(n.id);
    if (f !== undefined) return f;
    f = !n.out ? 0 : !n.dmg && n.powerFailUntil ? Math.max(0, Math.min(1, (n.powerFailUntil - y0) / dy)) : 1;
    if (f < 1 && n.type === 'cab') {
      const l = S.linkById.get(n.link);
      f = !l || l.constructing || l.dmg > 0 || n.constructing ? 1 : Math.max(f, outFrac(S.nodeById.get(n.parent), depth + 1));
    }
    fracMemo.set(n.id, f);
    return f;
  };

  // 1) building demand → serving node. Traffic offered while the line is out of service is collected in
  // _outE/_outData (attempts that all fail); the rest is carried and may block further up.
  let totalLines = 0;
  for (const b of G.buildings) {
    if (!b.node || b.constructing) { b._act = null; continue; }
    const n = S.nodeById.get(b.node);
    if (!n) continue;
    const biz = b.biz;
    const voiceE = b.lines * (biz ? k.erlBiz * dBiz : k.erlRes * dRes) * econ;
    const dialE = b.dial * k.dialErl * dDial;
    const dataMb = b.bb * k.bbUse * (biz ? dBBbiz * 3 : dBB);
    if (!b._act) b._act = { voice: 0, dial: 0, data: 0 };
    b._act.voice = voiceE; b._act.dial = dialE; b._act.data = dataMb;
    totalLines += b.lines;
    const dataU = b.bb * (biz ? dBBbiz : dBB);
    let f = outFrac(n);
    // out for a reason of its own (line trouble, drop down, dead ONT): the whole step
    if (b.out && (f === 0 || b.outUntil > y0 || b.dropDmgUntil > y0)) f = 1;
    if (f > 0) { n._outE += (voiceE + dialE) * f; n._outData += dataU * f; if (f >= 1) continue; }
    const g = 1 - f;
    n._vE += voiceE * g; n._dE += dialE * g; n._mb += dataMb * g; n._lines += b.lines; n._subs += b.bb;
    n._dataUnits += dataU * g;
  }
  G._totalLines = totalLines;

  // 2) cabinets: compute their uplink loads and push to the CO
  const cos = [];
  // failed attempts behind a cabinet count at its CO (once); with no CO to count them, straight into the totals
  let orphanE = 0, orphanData = 0;
  const passOut = (n, co) => {
    if (!n._outE && !n._outData) return;
    for (let p = n, d = 0; !co && p && d < 12; d++) { p = S.nodeById.get(p.parent); if (p && p.type === 'co') co = p; }
    if (co && !co.constructing) { co._outE += n._outE; co._outData += n._outData; }
    else { orphanE += n._outE; orphanData += n._outData; }
  };
  for (const n of G.nodes) {
    if (n.type === 'co') { cos.push(n); continue; }
    if (n.type !== 'cab') continue;
    const co = coOf(S, n);
    const l = S.linkById.get(n.link);
    if (n.constructing || !co || !l || outFrac(n) >= 1) {
      // cabinet down or disconnected: whatever demand is still on it fails
      n._outE += n._vE + n._dE; n._outData += n._dataUnits; n._vE = n._dE = n._mb = 0; n._dataUnits = 0;
      passOut(n, co);
      if (!n.constructing) { n._load.block = 1; n._load.dataUtil = 0; }
      continue;
    }
    passOut(n, co);
    // power: powered cabinets on battery may die
    let block = 0, util = 0;
    if (n.kind === 'dlc' || n.kind === 'fttn') {
      // the uplink carries concentrated voice circuits + data
      const t = LINK_TIERS[l.tier];
      const ch = t.ch * l.units;
      const E = n._vE + n._dE;
      n._capBlock = erlangB(E, ch);
      block = l.dmg > 0 ? 1 : n._capBlock;
      const dataCap = Math.max(t.mbps * l.units * 0.05 + 0.001, t.mbps * l.units - (t.medium === 'copper' ? E * 0.064 : 0));
      util = n._mb / dataCap;
      l._E += E; l._mb += n._mb;
    } else if (n.kind === 'fdh') {
      const pt = PON[n.ponTech || 'bpon'];
      const pons = Math.max(1, Math.ceil(n._subs / pt.split));
      util = n._mb / (pons * pt.mbps);
      l._mb += n._mb;
      block = l.dmg > 0 ? 1 : 0;
    } else {
      // passive SAI: no electronics; feeder damage takes it down
      block = l.dmg > 0 ? 1 : 0;
    }
    n._load.block = block; n._load.dataUtil = util;
    n._blk = block;
    // pass to CO
    if (n.kind === 'fdh') { co._mb += n._mb; co._fiberE = (co._fiberE || 0) + n._vE; co._vEfiber = (co._vEfiber || 0) + n._vE; }
    else { co._swE += (n._vE + n._dE); co._mb += n._mb; }
    co._vE += n._vE; co._dE += n._dE; co._lines += n._lines; co._subs += n._subs; co._dataUnits += n._dataUnits;
    co._cabBlockE = (co._cabBlockE || 0) + (n._vE + n._dE) * block;
    co._cabCongest = (co._cabCongest || 0) + n._dataUnits * Math.max(0, 1 - 1 / Math.max(util, 1e-9)) * (util > 1 ? 1 : 0);
  }

  // 3) COs: switch, modem bank, uplink offered load
  const hub = G.nodes.find(n => n.type === 'hub');
  let ldE = 0, transitMb = 0, rivalDialE = 0;
  // local ISPs (1991+): rival dial-up calls terminate on their PRI lines (isps.js), not long distance
  const isps = k.y >= 1991 ? ispTraffic(S) : [];
  const chains = new Map();
  const chainOf = (c) => { if (!chains.has(c.id)) chains.set(c.id, coToHub(S, c)); return chains.get(c.id); };
  const pairLinks = (a, b) => { if (!a || !b) return null; const A = new Set(a), B = new Set(b); return [...a.filter(l => !B.has(l)), ...b.filter(l => !A.has(l))]; };
  let att = 0, fail = 0, bits = 0;
  const scaleH = dy * 8760; // era hours represented by this step
  const causes = G._stepCauses = { blocked: 0, outage: 0, congestion: 0, noise: 0 };
  for (const co of cos) {
    if (co.constructing) continue;
    const sw = SWITCHES[co.sw] || SWITCHES.sxs;
    // direct-served demand (not via cabinets) goes straight to the switch
    const direct = co._vE + co._dE; // includes cabinet-passed (set above) — compute switch load:
    const switchE = (direct - (co._vEfiber || 0));
    const paths = Math.max(1, co.ports * sw.conc);
    // an office that is down for part of the step carries its full load for the rest of it (step 1 already
    // counted the dead part as failed attempts); down all step, nothing gets through
    const coF = outFrac(co);
    const bSw = coF >= 1 ? 1 : erlangB(switchE / (1 - coF), paths);
    // dial-up split
    const ispOn = G.isp.enabled && co.modems > 0;
    const ourShare = ispOn ? (G._dialOurs ?? 0.3) : 0;
    // before the online boom most modem calls go to local BBSes (stay on the switch); some go long distance
    const ispEra = k.y >= 1991;
    const dialOurE = co._dE * ourShare, dialRivE = (co._dE - dialOurE) * (ispEra ? 1 : 0.3);
    const bModem = ispOn ? erlangB(dialOurE, co.modems) : 0;
    // uplink loads
    const othersFrac = totalLines > 0 ? Math.max(0, (totalLines - co._lines) / totalLines) : 0;
    const interE = co._vE * (1 - k.ld) * othersFrac * 0.6;
    const coLd = co._vE * k.ld;
    const upE = coLd + interE * 2 + (isps.length ? 0 : dialRivE);
    const ourDialMb = dialOurE * k.modemKbps / 1000;
    co._upE = upE; co._upMb = co._mb + ourDialMb;
    ldE += coLd; rivalDialE += dialRivE; transitMb += co._mb + ourDialMb;
    // walk uplinks to the hub, adding load
    const path = chainOf(co);
    let bPath = 0, uPath = 0;
    if (!path) { bPath = 1; }
    else for (const l of path) {
      l._E += upE; l._mb += co._upMb;
    }
    // rival dial-up: switched here, then over the interoffice trunks to each ISP's CO
    co._ispPaths = null;
    if (isps.length && dialRivE > 0) {
      co._ispPaths = [];
      for (const o of isps) {
        const e = dialRivE * o.share; o.E += e;
        const links = o.co === co ? [] : pairLinks(path, chainOf(o.co));
        if (links) for (const l of links) l._E += e;
        co._ispPaths.push(links);
      }
    }
    co._bSw = bSw; co._bModem = bModem; co._path = path;
    // utilisation display
    co._load.voiceUtil = switchE / paths;
    co._load.block = bSw;
    co._load.lines = co._lines;
    co._load.portsUsed = co._portLines || 0;
  }
  // ISPs: blocking on their PRI lines when our ports left them short; modem data on their backhaul
  for (const o of isps) {
    const n = o.n;
    o.block = n.out ? 1 : n.lines >= n.want ? 0 : erlangB(o.E, n.lines);
    n._E = o.E; n._block = o.block;
    const l = n.backhaul ? S.linkById.get(n.backhaul) : null;
    if (l && !l.constructing) {
      const mb = o.E * k.modemKbps / 1000;
      l._mb += mb;
      const p = chainOf(o.co); if (p) for (const x of p) x._mb += mb;
    }
  }
  // 4) link blocking / utilisation
  for (const l of G.links) {
    const t = LINK_TIERS[l.tier];
    if (!t) continue;
    if (l.constructing) continue;
    const ch = t.ch * l.units;
    const a = S.nodeById.get(l.a);
    const isFeeder = a && a.type === 'cab';
    if (isFeeder && (a.kind === 'sai' || a.kind === 'fdh')) { l._load.block = l.dmg > 0 ? 1 : 0; l._load.voiceUtil = a.kind === 'sai' ? (a._lines || 0) / Math.max(1, ch) : 0; l._load.dataUtil = 0; continue; }
    const capB = erlangB(l._E, ch);
    const b = l.dmg > 0 ? 1 : capB;
    const dataCap = Math.max(t.mbps * l.units * 0.05 + 0.001, t.mbps * l.units - (t.medium === 'copper' ? l._E * 0.064 : 0));
    l._load.block = b; l._load.voiceUtil = l._E / Math.max(1, ch); l._load.dataUtil = l._mb / dataCap;
    l._load.peakBlock = Math.max(l._load.peakBlock * PEAK_DECAY, capB);
    l._load.peakUtil = Math.max(l._load.peakUtil * PEAK_DECAY, l._load.dataUtil, l._load.voiceUtil);
  }
  // cell tower backhaul
  for (const n of G.nodes) if (n.type === 'tower' && n.backhaul) {
    const l = S.linkById.get(n.backhaul);
    if (!l || l.constructing) continue;
    const need = (n.needMbps || 1.5) * (0.5 + 0.5 * dBB);
    const t = LINK_TIERS[l.tier];
    l._load.dataUtil = need / Math.max(0.001, t.mbps * l.units);
    l._load.peakUtil = Math.max(l._load.peakUtil * PEAK_DECAY, l._load.dataUtil);
    transitMb += need * 0.2;
  }
  G._rivalDialPeakNow = Math.max(G._rivalDialPeakNow || 0, k.y >= 1991 ? rivalDialE : 0);
  // 5) hub: long distance and transit
  let bHubLd = 0, uTransit = 0;
  if (hub) {
    const ldT = LINK_TIERS[hub.ldTier] || LINK_TIERS.t1;
    const ldCh = ldT.ch * hub.ldUnits;
    const meetMe = hub.meetMe;
    const rivalOnHubE = meetMe || isps.length ? 0 : rivalDialE; // no local ISPs and no meet-me room: rival ISP calls go long-distance
    bHubLd = erlangB(ldE + rivalOnHubE, ldCh);
    const trT = LINK_TIERS[hub.transitTier];
    const trCap = trT ? trT.mbps * hub.transitUnits : 0;
    const rivalMb = meetMe ? rivalDialE * k.modemKbps / 1000 + (G._rivalTransitMb || 0) : 0;
    G._rivalMb = rivalMb;
    G._rivalMbPeakNow = Math.max(G._rivalMbPeakNow || 0, rivalMb);
    uTransit = trCap > 0 ? (transitMb + rivalMb) / trCap : (transitMb > 0.001 ? 9 : 0);
    hub._load.voiceUtil = (ldE + rivalOnHubE) / Math.max(1, ldCh);
    hub._load.block = bHubLd;
    hub._load.dataUtil = uTransit;
    hub._load.peakBlock = Math.max(hub._load.peakBlock * PEAK_DECAY, bHubLd);
    hub._load.peakUtil = Math.max(hub._load.peakUtil * PEAK_DECAY, uTransit, hub._load.voiceUtil);
    hub._load.peakData = Math.max((hub._load.peakData || 0) * PEAK_DECAY, trCap > 0 ? uTransit : 0);
    hub._load.peakVoice = Math.max((hub._load.peakVoice || 0) * PEAK_DECAY, hub._load.voiceUtil);
    G._hubLdE = ldE + rivalOnHubE; G._transitMb = transitMb + rivalMb;
  }
  const congestion = u => u > 1 ? (1 - 1 / u) : 0;

  // 6) reliability accounting per CO
  for (const co of cos) {
    if (co.constructing) continue;
    let bPath = 0, uPath = 0;
    if (!co._path) bPath = 1;
    else for (const l of co._path) { bPath = 1 - (1 - bPath) * (1 - l._load.block); uPath = Math.max(uPath, l._load.dataUtil); }
    const bLd = 1 - (1 - co._bSw) * (1 - bPath) * (1 - bHubLd);
    const bLocal = co._bSw;
    const vE = co._vE, dE = co._dE;
    const ourShare = G.isp.enabled && co.modems > 0 ? (G._dialOurs ?? 0.3) : 0;
    const voiceAtt = vE + co._outE;
    const voiceFail = vE * ((1 - k.ld) * bLocal + k.ld * bLd) + (co._cabBlockE || 0) + co._outE;
    let rivB = bLd;
    if (co._ispPaths) {
      rivB = 0;
      for (let i = 0; i < isps.length; i++) {
        const links = co._ispPaths[i];
        let bp = links ? 0 : 1;
        if (links) for (const l of links) bp = 1 - (1 - bp) * (1 - (l._load.block || 0));
        rivB += isps[i].share * (1 - (1 - co._bSw) * (1 - bp) * (1 - isps[i].block));
      }
    }
    const dialFail = dE * (ourShare * (1 - (1 - co._bSw) * (1 - co._bModem)) + (1 - ourShare) * rivB);
    const uData = Math.max(uPath, uTransit);
    const dataAtt = co._dataUnits + co._outData;
    const dataFail = co._dataUnits * congestion(uData) * 0.3 + (co._cabCongest || 0) * 0.3 + co._outData;
    const a = voiceAtt + dE + dataAtt;
    const f = voiceFail + dialFail + dataFail;
    att += a; fail += f;
    causes.blocked += vE * ((1 - k.ld) * bLocal + k.ld * bLd) + (co._cabBlockE || 0) + dialFail;
    causes.outage += co._outE + co._outData;
    causes.congestion += co._dataUnits * congestion(uData) * 0.3 + (co._cabCongest || 0) * 0.3;
    bits += (vE * 64e3 + dE * k.modemKbps * 1e3 + co._mb * 1e6 / Math.max(1, uData > 1 ? uData : 1)) * 3600;
    co._load.peakBlock = Math.max(co._load.peakBlock * PEAK_DECAY, co.out ? 0 : co._bSw, co._bModem || 0, co.out || !co._path ? 0 : (bLd - bHubLd));
    co._load.peakUtil = Math.max(co._load.peakUtil * PEAK_DECAY, co._load.voiceUtil, uPath);
    co._bLd = bLd; co._uData = uData;
    co._cabBlockE = 0; co._cabCongest = 0; co._fiberE = 0; co._vEfiber = 0;
  }
  att += orphanE + orphanData; fail += orphanE + orphanData; causes.outage += orphanE + orphanData;
  for (const n of G.nodes) if (n.type === 'cab') {
    n._load.peakBlock = Math.max(n._load.peakBlock * PEAK_DECAY, n._capBlock || 0);
    n._capBlock = 0;
    n._load.peakUtil = Math.max(n._load.peakUtil * PEAK_DECAY, n._load.dataUtil || 0);
  }
  // scale step to era time
  const st = G.stats;
  st.attempts += att * scaleH; st.failures += fail * scaleH; st.dataBits += bits * (scaleH);
  st.yAtt += att * scaleH; st.yFail += fail * scaleH;
  st.mAtt += att * scaleH; st.mFail += fail * scaleH;
  for (const c in causes) { st.mCause[c] = (st.mCause[c] || 0) + causes[c] * scaleH; st.yCause = st.yCause || {}; st.yCause[c] = (st.yCause[c] || 0) + causes[c] * scaleH; }
  G._live = { ldE, transitMb, bHubLd, uTransit, att, fail };

  // saturation auto-pause: any CO switch or hub LD blocking > 5% at this moment (an office that is out
  // is an outage with its own alerts, not congestion)
  if (G.settings.autopause.saturation && !G._satWarned) {
    const worst = Math.max(bHubLd, ...cos.map(c => c.out || c.constructing ? 0 : c._bSw || 0));
    if (worst > 0.05 && att > 5) {
      G._satWarned = G.time.year + 0.5;
      S.autopause('Line saturation: callers are hearing busy signals (' + (worst * 100).toFixed(1) + '% blocked). Check the Traffic layer.');
    }
  } else if (G._satWarned && G.time.year > G._satWarned) G._satWarned = 0;
}

// ---------- Particle sampling for the renderer ----------
// Each flow rides the cables: `legs` from the building outward (drop → street cable → feeders → trunks),
// `path` = the legs flattened into one polyline (kept for older callers). See ARCHITECTURE.md.
export function sampleFlows(S, n) {
  const G = S.state;
  const out = [];
  const bs = G.buildings;
  if (!bs.length) return out;
  const hub = G.nodes.find(x => x.type === 'hub');
  const isps = G.time.year >= 1991 ? G.nodes.filter(x => x.type === 'isp' && x.co != null && x.lines > 0) : [];
  let tries = 0;
  while (out.length < n && tries++ < n * 6) {
    const b = bs[(Math.random() * bs.length) | 0];
    const a = b._act;
    if (!a || !b.node) continue;
    const tot = a.voice + a.dial * 1.5 + Math.min(4, a.data);
    if (Math.random() > Math.min(1, tot * 1.2)) continue;
    let kind, r = Math.random() * tot;
    if (r < a.voice) kind = 'call'; else if (r < a.voice + a.dial * 1.5) kind = 'dial'; else kind = 'data';
    const base = legsCache(S, b);
    if (!base) continue;
    const node = S.nodeById.get(b.node);
    const co = node.type === 'co' ? node : coOf(S, node);
    if (!co) continue;
    const legs = base.slice();
    const coLeg = legs.length; // legs[0..coLeg) reach the CO (blocked flows stop there)
    let blocked = false;
    const blk = (co._bSw || 0) + (node._load ? node._load.block || 0 : 0);
    if (b.out) blocked = true;
    const toHub = () => { if (!hub) return; for (const l of upLegs(S, co, 'hub')) legs.push(l); };
    if (kind === 'call') {
      const ld = Math.random() < curveAt(DEMAND.ldShare, G.time.year);
      if (ld && hub) { toHub(); blocked = blocked || Math.random() < (co._bLd || 0) * 3; }
      else {
        // local: to another building on this CO
        const other = bs[(Math.random() * bs.length) | 0];
        const r2 = other && other.node ? legsCache(S, other) : null;
        if (r2) { const o2 = S.nodeById.get(other.node); const oc = o2 && (o2.type === 'co' ? o2 : coOf(S, o2)); if (oc === co) for (const l of reverseLegs(r2)) legs.push(l); }
        blocked = blocked || Math.random() < blk * 3;
      }
    } else if (kind === 'dial') {
      const ours = G.isp.enabled && co.modems > 0 && Math.random() < (G._dialOurs ?? 0.3);
      if (!ours && isps.length) {
        // a rival ISP downtown: across the interoffice trunks to its CO, then down its PRI lines
        let w = Math.random() * isps.reduce((s, x) => s + x.weight, 0), isp = isps[0];
        for (const x of isps) { w -= x.weight; if (w <= 0) { isp = x; break; } }
        const ic = S.nodeById.get(isp.co), ib = S.bById.get(isp.bId);
        if (ic && ic !== co) {
          const up = upLegs(S, co, 'hub'), down = upLegs(S, ic, 'hub');
          const ids = new Set(down.map(l => l.linkId)), common = new Set(up.filter(l => ids.has(l.linkId)).map(l => l.linkId));
          for (const l of up) if (!common.has(l.linkId)) legs.push(l);
          for (const l of reverseLegs(down.filter(l => !common.has(l.linkId)))) legs.push(l);
        }
        const il = ib ? legsCache(S, ib) : null;
        if (il) for (const l of reverseLegs(il)) legs.push(l);
        blocked = blocked || Math.random() < ((co._bSw || 0) + (isp._block || 0)) * 3;
      } else {
        if (!ours) toHub();
        blocked = blocked || Math.random() < (ours ? co._bModem || 0 : co._bLd || 0) * 3;
      }
    } else toHub();
    const intensity = kind === 'data' ? Math.min(1, Math.log10(1 + (b.bbMbps || 1)) / 3.3) : 0.5;
    const path = flattenLegs(legs);
    const coIndex = Math.max(0, flattenLegs(legs.slice(0, coLeg)).length - 1); // where the route reaches the CO
    out.push({ kind, path, legs, blocked, intensity, tech: b.bbTech, coIndex, coLeg });
  }
  return out;
}

function legsCache(S, b) {
  const R = S.state._rev, rev = R.network * 1000 + Math.floor((R.plant || 0) / 20);
  if (b._legsRev !== rev) { b._legs = legsOf(S, b); b._legsRev = rev; }
  return b._legs;
}
