// New game, save/load.
import { START_CASH, MAP_W, MAP_H } from './config.js';
import { yearOf } from './util.js';
import { generateMap, revealFor, seedTown } from './world.js';
import { reindex, octPath, pathLength } from './network.js';
import { makeDisasters } from './events.js';

export function newGame(seed = (Math.random() * 2 ** 31) | 0) {
  const s = {
    version: 1,
    seed,
    rng: seed,
    month: 0,
    over: false,
    result: null,
    cash: START_CASH,
    loans: [],
    mode: 'normal',
    insolvent: 0,
    prices: { voice: 1, bb: 1 },
    adBudget: 0,
    buildings: [],
    bAt: new Array(MAP_W * MAP_H).fill(0),
    devs: [],
    burned: [],
    nodes: [],
    links: [],
    nextId: 1,
    nextNodeId: 1,
    nextLinkId: 1,
    nextLoanId: 1,
    nameIdx: seed & 7,
    counters: {},
    flags: { unbundling: false, fttnShared: false, fttpShared: false },
    reg: { heat: 0, threshold: 50, strikes: 0, cooldown: 0, cases: 0, finesPaid: 0, decree: null, lastStrike: -999 },
    warnings: [],
    effects: [],
    dialogs: [],
    news: [],
    history: { cash: [], avail: [], lines: [], bb: [], revenue: [], net: [], complaints: [], mbps: [] },
    capexLog: [],
    score: { bits: 0, availSum: 0, months: 0, lineMonths: 0, unavailLineMonths: 0 },
    last: null,
  };
  s._ = { nodeById: new Map(), linkById: new Map(), bById: new Map() };
  s.map = generateMap(s);
  s.reveal = revealFor(yearOf(0), s.map.town);
  const { town } = s.map;

  // Your starting plant: one crossbar CO downtown and a copper toll trunk to the National Telco.
  const co = {
    id: s.nextNodeId++, type: 'co', x: town.x, y: town.y, built: -300, name: 'CO-1', copperBuilt: 1958,
    sw: 'analog', ports: 3000, power: 0, modems: 0, dslam: false, olt: null, gen: true, hardened: false, sealed: false, eew: false,
  };
  s.counters.co = 1;
  const hub = {
    id: s.nextNodeId++, type: 'hub', x: Math.min(s.reveal.x1 - 1, town.x + 8), y: town.y - 3, built: -300, name: 'Toll Point',
    uplink: 'copper', optics: 0, meetme: false, ix: false, cdn: false,
  };
  s.nodes.push(co, hub);
  const path = octPath(co.x, co.y, hub.x, hub.y);
  s.links.push({ id: s.nextLinkId++, a: co.id, b: hub.id, kind: 'trunk', path, len: pathLength(path), media: 'copper', pairs: 400, coils: false, buried: false, optics: 0, built: -300, cut: 0 });
  reindex(s);
  seedTown(s);
  s.disasters = makeDisasters(s);
  return s;
}

export function serialize(s) {
  return JSON.stringify(s, (k, v) => (k === '_' || (typeof k === 'string' && k.startsWith('_')) ? undefined : v));
}
export function deserialize(json) {
  const s = JSON.parse(json);
  reindex(s);
  return s;
}

const KEY = 'partyline.save.v1';
export function saveLocal(s) {
  try { localStorage.setItem(KEY, serialize(s)); return true; } catch { return false; }
}
export function loadLocal() {
  try { const j = localStorage.getItem(KEY); return j ? deserialize(j) : null; } catch { return null; }
}
export function hasSave() {
  try { return !!localStorage.getItem(KEY); } catch { return false; }
}
