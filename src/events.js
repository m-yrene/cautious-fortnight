// Timeline, disasters, the regulator and the bondholders.
import { HZ, TERRAIN, TOWER_GEN, REG, BOND, END_MONTH } from './config.js';
import { rand, randInt, pick, monthOf, money } from './util.js';
import { revealFor, inRect, tileFree, idx, buildingAt, removeBuilding } from './world.js';
import { pathTiles, cheb } from './network.js';
import { endGame } from './sim.js';

const news = (s, t, k = 'info') => s.news.push({ m: s.month, t, k });

// ------------------------------------------------------------------ the scripted timeline
// [year, month(0-11), fn]
const TIMELINE = [
  [1984, 0, (s) => news(s, 'Jan 1984: The Bell System is broken up. Your little independent telco keeps its franchise — and its universal service obligation.', 'era')],
  [1984, 1, (s) => news(s, 'Tip: subdivisions outside your blocks are waiting for dial tone. Extend with a Cabinet, or a cheap (noisy) Long Loop.', 'tip')],
  [1985, 5, (s) => { spawnTower(s, 1); news(s, 'A cellular carrier lights up an AMPS site. It needs a backhaul circuit — run a link from a CO to sell it one.', 'era'); }],
  [1986, 0, (s) => news(s, 'Digital switching and fiber are now available. Fiber is very expensive… for now.', 'unlock')],
  [1987, 3, (s) => spawnBBS(s)],
  [1988, 0, (s) => { news(s, 'T3 carrier is available for interoffice and toll trunks.', 'unlock'); spawnTower(s, 1); }],
  [1990, 0, (s) => news(s, 'High-voltage span powering lets passive cabinets sit farther from the CO.', 'unlock')],
  [1991, 7, (s) => { news(s, 'The NSF lifts the ban on commercial Internet traffic. Dial-up ISPs are coming. Modem banks and Meet-Me Rooms unlocked.', 'era'); spawnISP(s); }],
  [1992, 6, (s) => spawnTower(s, 1)],
  [1993, 3, (s) => { news(s, 'Mosaic ships. Everybody wants to "get on the Internet". Watch your switch load.', 'era'); spawnISP(s); }],
  [1994, 5, (s) => { news(s, 'America goes Online: free trial discs in every mailbox. Dial-up calls last for hours — busy signals ahead.', 'era'); spawnISP(s); }],
  [1995, 8, (s) => spawnISP(s)],
  [1996, 1, (s) => { s.flags.unbundling = true; news(s, 'Telecommunications Act of 1996: CLECs may now lease your local loops and collocate in your COs (local-loop unbundling).', 'era'); }],
  [1996, 6, (s) => { upgradeTowers(s, 2); spawnTower(s, 2); spawnTower(s, 2); news(s, 'PCS carriers roll out 2G digital cellular. More towers, more T1s.', 'era'); }],
  [1997, 2, (s) => spawnISP(s)],
  [1998, 0, (s) => news(s, 'Universal Service Fund high-cost support begins: you are paid for each rural line you serve.', 'era')],
  [1998, 5, (s) => news(s, 'Internet Exchange upgrade available at your hub.', 'unlock')],
  [1999, 2, (s) => news(s, 'The cable company launches DOCSIS 1.0 cable modems. Answer with DSL (DSLAM in your COs) or lose the online crowd.', 'era')],
  [2000, 5, (s) => news(s, 'California energy crisis: rolling blackouts. Anything powered without batteries will drop.', 'bad')],
  [2001, 2, (s) => { news(s, 'The dot-com bubble bursts. Transit prices crash and ISPs fold.', 'bad'); killISPs(s, 0.5); }],
  [2001, 6, (s) => news(s, 'BPON fiber-to-the-premises is available. Install an OLT in a CO, then build fiber areas.', 'unlock')],
  [2003, 1, (s) => news(s, 'FCC Triennial Review: new fiber-to-the-home is exempt from unbundling. Copper still must be shared.', 'era')],
  [2003, 6, (s) => { upgradeTowers(s, 3); spawnTower(s, 3); spawnTower(s, 3); news(s, '3G arrives: cell sites need T3-class backhaul now.', 'era'); }],
  [2004, 3, (s) => news(s, 'VoIP goes mainstream. Cable bundles phone service; landlines start to slip. Softswitches available.', 'era')],
  [2005, 5, (s) => fttnDecision(s)],
  [2006, 0, (s) => killISPs(s, 1)],
  [2007, 0, (s) => news(s, 'GPON is standardized and shipping. BPON areas can be upgraded at the CO.', 'unlock')],
  [2007, 6, (s) => news(s, 'A new phone with a touchscreen launches. Mobile data is going to explode.', 'era')],
  [2008, 8, (s) => news(s, 'The housing bubble pops. Subdivision construction stalls. CDN caches available at your hub.', 'bad')],
  [2010, 3, (s) => { upgradeTowers(s, 4); spawnTower(s, 4); spawnTower(s, 4); news(s, '4G LTE: each site wants hundreds of Mbps. Copper backhaul is done.', 'era'); }],
  [2012, 2, (s) => news(s, 'Earthquake early-warning pilot: host ShakeAlert sensors at your COs for a state grant.', 'unlock')],
  [2014, 0, (s) => news(s, 'VDSL2 vectoring doubles FTTN speeds.', 'unlock')],
  [2015, 0, (s) => cafOffer(s)],
  [2016, 3, (s) => news(s, 'XGS-PON (10G symmetric) is available for your OLTs.', 'unlock')],
  [2019, 3, (s) => { upgradeTowers(s, 5); spawnTower(s, 5); spawnTower(s, 5); news(s, '5G: carriers want dedicated fiber to every site. Fixed-wireless home internet now competes near modern towers.', 'era'); }],
  [2019, 9, (s) => news(s, 'Utilities begin Public Safety Power Shutoffs in fire country. Powered gear needs batteries.', 'bad')],
  [2020, 2, (s) => news(s, 'Pandemic: everyone works from home. Traffic jumps 40% overnight.', 'bad')],
  [2022, 0, (s) => cafAudit(s)],
  [2025, 11, (s) => news(s, 'Final month. Whatever you have built is your legacy.', 'era')],
];

export function makeDisasters(s) {
  const list = [];
  const quakes = [[1987, 9, 0.55, 'Whittier Narrows'], [1992, 5, 0.6, 'Landers'], [1994, 0, 1.0, 'Northridge'], [1999, 9, 0.5, 'Hector Mine'], [2008, 6, 0.45, 'Chino Hills'], [2014, 2, 0.5, 'La Habra'], [2019, 6, 0.6, 'Ridgecrest']];
  for (const [y, m, sev, name] of quakes) list.push({ type: 'quake', m: monthOf(y, m), sev, name });
  const fires = [[1993, 9], [2003, 9], [2007, 9], [2008, 10], [2017, 11], [2018, 10], [2020, 8], [2025, 0]];
  for (const [y, m] of fires) list.push({ type: 'fire', m: monthOf(y, m), sev: y >= 2017 ? 1 : 0.7 });
  const floods = [[1992, 1], [1995, 0], [1998, 1], [2005, 0], [2010, 0], [2017, 1], [2023, 0]];
  for (const [y, m] of floods) list.push({ type: 'flood', m: monthOf(y, m), sev: 0.8 });
  for (let y = 1986; y <= 2025; y++) {
    if (rand(s) < 0.1) list.push({ type: 'quake', m: monthOf(y, randInt(s, 0, 11)), sev: 0.3, name: 'a moderate' });
    if (y > 1989 && rand(s) < 0.12) list.push({ type: 'fire', m: monthOf(y, randInt(s, 8, 11)), sev: 0.45 });
  }
  return list.filter((d) => d.m > 2 && d.m < END_MONTH).sort((a, b) => a.m - b.m);
}

export function runEvents(s, year) {
  const m = s.month;
  for (const [y, mo, fn] of TIMELINE) if (monthOf(y, mo) === m) fn(s);
  // the map pulls out
  const r = revealFor(year, s.map.town);
  if (r.x0 !== s.reveal.x0 || r.x1 !== s.reveal.x1 || r.y0 !== s.reveal.y0 || r.y1 !== s.reveal.y1) {
    if (m > 0) news(s, 'The suburbs sprawl outward. Your franchise area grows — more homes, and more Central Offices needed.', 'era');
    s.reveal = r;
  }
  // disaster warnings, a month ahead for fires and storms
  for (const d of s.disasters) {
    if (d.m - 1 === m && (d.type === 'fire' || d.type === 'flood')) issueWarning(s, d);
  }
  // PSPS season, 2019+
  if (year >= 2019 && (m % 12 === 9 || m % 12 === 10) && rand(s) < 0.55) {
    const area = fireArea(s, 40);
    if (area) {
      s.warnings.push({ type: 'psps', m: m + 1, tiles: area.tiles, rect: area.rect, text: 'PSPS power shutoff scheduled next month' });
      news(s, `Utility announces a Public Safety Power Shutoff for the hills next month. Batteries and generators, now.`, 'warn');
    }
  }
  if (year >= 2000.4 && year < 2001.5 && rand(s) < 0.35) {
    s.powerEvent = { ...s.reveal, days: 0.25, kind: 'blackout' };
    applyPower(s, s.powerEvent);
  }
}

function issueWarning(s, d) {
  if (d.type === 'fire') {
    const area = fireArea(s, 24 + Math.round(d.sev * 20));
    if (!area) return;
    d.tiles = area.tiles;
    d.rect = area.rect;
    s.warnings.push({ type: 'fire', m: d.m, tiles: area.tiles, rect: area.rect, text: 'Red Flag Warning: fire danger next month' });
    news(s, 'RED FLAG WARNING: Santa Ana winds forecast next month in the highlighted hills. Bury lines, harden cabinets, add batteries.', 'warn');
  } else {
    const tiles = [];
    for (let y = s.reveal.y0; y <= s.reveal.y1; y++)
      for (let x = s.reveal.x0; x <= s.reveal.x1; x++) if (s.map.hazard[idx(x, y)] & HZ.FLOOD) tiles.push([x, y]);
    d.tiles = tiles;
    s.warnings.push({ type: 'flood', m: d.m, tiles, rect: s.reveal, text: 'Storm warning: river flooding next month' });
    news(s, 'STORM WARNING: an atmospheric river is coming. Equipment in the flood plain should be sealed.', 'warn');
  }
}

/** Pick a burnable patch of hills in the revealed area. */
function fireArea(s, size) {
  const seeds = [];
  for (let y = s.reveal.y0; y <= s.reveal.y1; y++)
    for (let x = s.reveal.x0; x <= s.reveal.x1; x++) if (s.map.terrain[idx(x, y)] === TERRAIN.HILLS) seeds.push([x, y]);
  if (!seeds.length) return null;
  const start = pick(s, seeds);
  const seen = new Set([start.join()]);
  const tiles = [start];
  for (let i = 0; i < tiles.length && tiles.length < size; i++) {
    const [x, y] = tiles[i];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]]) {
      const nx = x + dx, ny = y + dy, k = nx + ',' + ny;
      if (seen.has(k) || !inRect(s.reveal, nx, ny)) continue;
      seen.add(k);
      if (s.map.hazard[idx(nx, ny)] & HZ.FIRE && rand(s) < 0.85) tiles.push([nx, ny]);
    }
  }
  const xs = tiles.map((t) => t[0]), ys = tiles.map((t) => t[1]);
  return { tiles, rect: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } };
}

// ------------------------------------------------------------------ damage

const repair = (s, amt, what) => { s.cash -= amt; s.repairs = (s.repairs || 0) + amt; return what; };
const powered = (s, n) => n.type === 'cab' && (n.dsl || n.fttp?.progress > 0 || s.links.some((l) => l.kind === 'feeder' && (l.a === n.id || l.b === n.id) && l.media === 'fiber'));

function applyPower(s, ev) {
  for (const n of s.nodes) {
    if (n.x < ev.x0 || n.x > ev.x1 || n.y < ev.y0 || n.y > ev.y1) continue;
    if (n.type === 'co' && !n.gen && ev.days > 0.34) n.pspsDays = Math.max(n.pspsDays || 0, ev.days - 0.33);
    if (powered(s, n) && !n.battery) n.pspsDays = Math.max(n.pspsDays || 0, ev.days);
  }
}

export function rollDamage(s, year) {
  const m = s.month;
  // backhoe fade
  for (const l of s.links) {
    if (rand(s) < l.len * 0.0009 * (l.buried ? 0.6 : 1)) {
      const days = randInt(s, 1, 3);
      l.cut = Math.max(l.cut || 0, days);
      repair(s, 2500, null);
      if (l.kind !== 'feeder') news(s, `Backhoe! A ${l.kind} run was cut for ${days} day${days > 1 ? 's' : ''}. A second path would have rerouted around it.`, 'info');
    }
  }
  // scheduled PSPS
  for (const w of s.warnings) {
    if (w.type === 'psps' && w.m === m) {
      s.powerEvent = { ...w.rect, x0: w.rect.x0 - 2, y0: w.rect.y0 - 2, x1: w.rect.x1 + 2, y1: w.rect.y1 + 2, days: randInt(s, 2, 5), kind: 'psps' };
      applyPower(s, s.powerEvent);
      news(s, `PSPS: power is cut across the hills for ${s.powerEvent.days} days.`, 'bad');
    }
  }
  s.warnings = s.warnings.filter((w) => w.m > m);
  for (const b of s.buildings) if (b.wet) b.wet = b.wet - 1 > 0 ? b.wet - 1 : 0;

  for (const d of s.disasters) {
    if (d.m !== m) continue;
    if (d.type === 'quake') quake(s, d);
    if (d.type === 'fire') fire(s, d);
    if (d.type === 'flood') flood(s, d);
  }
}

function quake(s, d) {
  const [a, b] = s.map.fault;
  // epicenter: somewhere on the fault inside (or near) the revealed area
  let ex = 0, ey = 0;
  for (let i = 0; i < 20; i++) {
    const t = rand(s);
    ex = Math.round(a[0] + (b[0] - a[0]) * t);
    ey = Math.round(a[1] + (b[1] - a[1]) * t);
    if (inRect(s.reveal, ex, ey)) break;
  }
  const R = 5 + 9 * d.sev;
  const warned = s.nodes.some((n) => n.eew);
  let hits = 0, cost = 0;
  for (const n of s.nodes) {
    if (!['co', 'cab', 'ext'].includes(n.type)) continue;
    const dist = Math.hypot(n.x - ex, n.y - ey);
    if (dist > R) continue;
    const onFault = s.map.hazard[idx(n.x, n.y)] & HZ.FAULT;
    let p = d.sev * (1 - dist / R) * (n.hardened ? 0.1 : 0.85) * (onFault ? 1.4 : 1) * (warned ? 0.75 : 1);
    if (rand(s) < p) {
      const days = Math.round((n.type === 'co' ? randInt(s, 4, 18) : randInt(s, 3, 12)) * (0.5 + d.sev));
      n.down = Math.max(n.down || 0, days);
      cost += n.type === 'co' ? 120000 * d.sev : 9000;
      hits++;
    }
  }
  for (const l of s.links) {
    const crosses = pathTiles(l.path).some(([x, y]) => s.map.hazard[idx(x, y)] & HZ.FAULT && Math.hypot(x - ex, y - ey) < R);
    if (crosses && rand(s) < 0.55 * d.sev) { l.cut = Math.max(l.cut || 0, randInt(s, 2, 9)); cost += 3000 * l.len; hits++; }
  }
  repair(s, cost);
  s.powerEvent = { x0: ex - R, y0: ey - R, x1: ex + R, y1: ey + R, days: 1.5 * d.sev, kind: 'quake' };
  applyPower(s, s.powerEvent);
  s.effects.push({ type: 'quake', x: ex, y: ey, r: R, m: s.month });
  news(s, `EARTHQUAKE: the ${d.name} quake (${(5 + d.sev * 1.7).toFixed(1)}) shakes the region. ${hits} pieces of plant damaged, ${money(cost)} in repairs.${warned ? ' ShakeAlert gave crews a head start.' : ''}`, 'bad');
}

function fire(s, d) {
  if (!d.tiles) { const a = fireArea(s, 24 + Math.round(d.sev * 20)); if (!a) return; d.tiles = a.tiles; d.rect = a.rect; }
  const burnt = new Set(d.tiles.filter(() => rand(s) < 0.8).map((t) => t.join()));
  let cost = 0, cut = 0, down = 0, lost = 0;
  for (const l of s.links) {
    if (l.buried) continue;
    if (pathTiles(l.path).some((t) => burnt.has(t.join()))) { l.cut = Math.max(l.cut || 0, randInt(s, 14, 40)); cost += l.len * 2500; cut++; }
  }
  for (const n of s.nodes) {
    if (!burnt.has(n.x + ',' + n.y) || !['co', 'cab', 'ext'].includes(n.type)) continue;
    if (!n.hardened) { n.down = Math.max(n.down || 0, n.type === 'co' ? randInt(s, 7, 20) : randInt(s, 20, 45)); cost += n.type === 'co' ? 200000 : 15000; down++; }
  }
  for (const k of burnt) {
    const [x, y] = k.split(',').map(Number);
    const b = buildingAt(s, x, y);
    if (b && rand(s) < 0.35) { s.burned.push({ x, y, type: b.type, at: s.month + randInt(s, 18, 36) }); removeBuilding(s, b); lost++; }
  }
  repair(s, cost);
  const r = d.rect;
  s.powerEvent = { x0: r.x0 - 2, y0: r.y0 - 2, x1: r.x1 + 2, y1: r.y1 + 2, days: randInt(s, 3, 7), kind: 'fire' };
  applyPower(s, s.powerEvent);
  s.effects.push({ type: 'fire', tiles: [...burnt], m: s.month });
  news(s, `WILDFIRE in the hills: ${cut} aerial runs burned, ${down} sites damaged, ${lost} blocks of homes lost. ${money(cost)} in repairs.`, 'bad');
}

function flood(s, d) {
  let cost = 0, hit = 0;
  for (const n of s.nodes) {
    if (!['co', 'cab', 'ext'].includes(n.type) || !inRect(s.reveal, n.x, n.y)) continue;
    if (!(s.map.hazard[idx(n.x, n.y)] & HZ.FLOOD) || n.sealed) continue;
    if (rand(s) < 0.8 * d.sev) {
      n.down = Math.max(n.down || 0, n.type === 'co' ? randInt(s, 3, 10) : randInt(s, 7, 20));
      cost += n.type === 'co' ? 90000 : 8000;
      hit++;
    }
  }
  for (const b of s.buildings) if (s.map.hazard[idx(b.x, b.y)] & HZ.FLOOD && b.svc?.tech !== 'fttp') b.wet = 2;
  repair(s, cost);
  s.effects.push({ type: 'flood', tiles: d.tiles || [], m: s.month });
  news(s, `FLOODING along the river: ${hit} sites underwater, ${money(cost)} in repairs. Wet copper in the flood plain is crackling.`, 'bad');
}

// ------------------------------------------------------------------ entities

function freeSpotNear(s, x0, y0, rmin, rmax) {
  for (let i = 0; i < 60; i++) {
    const x = x0 + randInt(s, -rmax, rmax), y = y0 + randInt(s, -rmax, rmax);
    if (Math.max(Math.abs(x - x0), Math.abs(y - y0)) < rmin) continue;
    if (inRect(s.reveal, x, y) && tileFree(s, x, y)) return [x, y];
  }
  return null;
}

const CARRIERS = ['Pacific Cellular', 'SoCal Mobile', 'Sunbelt Wireless', 'Coastal PCS', 'Mesa Mobility', 'Canyon Wireless'];
const ISPS = ['NetCom Valley', 'OrangeNet', 'Surf Online', 'InfoBahn SoCal', 'Mission Dialup', 'PalmNet', 'Desert.net'];

function spawnTower(s, gen) {
  const towers = s.nodes.filter((n) => n.type === 'tower');
  for (let i = 0; i < 40; i++) {
    const b = s.buildings[Math.floor(rand(s) * s.buildings.length)];
    const spot = b && freeSpotNear(s, b.x, b.y, 1, 3);
    if (!spot) continue;
    if (towers.some((t) => cheb(t.x, t.y, spot[0], spot[1]) < 6)) continue;
    const n = { id: s.nextNodeId++, type: 'tower', x: spot[0], y: spot[1], gen, built: s.month, name: `${CARRIERS[(s.nameIdx++) % CARRIERS.length]} site` };
    s.nodes.push(n);
    s._.nodeById.set(n.id, n);
    news(s, `${n.name} (${TOWER_GEN[gen].name}) went up and is shopping for ${TOWER_GEN[gen].need >= 1000 ? 'fiber' : 'backhaul'}.`, 'opp');
    return n;
  }
}
function upgradeTowers(s, gen) {
  for (const n of s.nodes) if (n.type === 'tower' && n.gen < gen) { n.gen = gen; n.lost = false; n.unmet = 0; }
}
function spawnISP(s) {
  const biz = s.buildings.filter((b) => b.type === 'biz');
  const b = biz.length ? biz[Math.floor(rand(s) * biz.length)] : s.buildings[0];
  const spot = freeSpotNear(s, b.x, b.y, 1, 3);
  if (!spot) return;
  const n = { id: s.nextNodeId++, type: 'isp', x: spot[0], y: spot[1], alive: true, subs: 0, built: s.month, name: ISPS[(s.nameIdx++) % ISPS.length] };
  s.nodes.push(n);
  s._.nodeById.set(n.id, n);
  news(s, `${n.name} opens a dial-up POP. Connect it to your hub (with a Meet-Me Room) to sell it transit.`, 'opp');
}
function killISPs(s, frac) {
  for (const n of s.nodes) if (n.type === 'isp' && n.alive && rand(s) < frac) { n.alive = false; news(s, `${n.name} has gone out of business.`, 'bad'); }
}
function spawnBBS(s) {
  const homes = s.buildings.filter((b) => b.type === 'house' && b.svc?.served > 0);
  if (!homes.length) return;
  const b = homes[Math.floor(rand(s) * homes.length)];
  b.bbs = true;
  news(s, 'A teenager in one of your subdivisions starts "The Party Line BBS" — 4 lines, ringing all night.', 'opp');
}

/** ISPs split the third-party dial-up market between them. */
export function updateISPs(s) {
  const alive = s.nodes.filter((n) => n.type === 'isp' && n.alive);
  if (!alive.length) return;
  let third = 0;
  for (const b of s.buildings) third += Math.max(0, (b.dialUsers || 0) - (b.ownDial || 0));
  for (const n of alive) n.subs = (third * 0.7) / alive.length;
}

function fttnDecision(s) {
  const r = rand(s);
  if (r < 0.45) { s.flags.fttnShared = true; news(s, 'The state PUC rules: FTTN copper must be shared with competing ISPs (open access). Fiber-to-the-home stays yours.', 'era'); }
  else if (r < 0.85) { news(s, 'The state PUC forbears: you keep all the fiber glass — and the FTTN — for yourself.', 'good'); }
  else { s.flags.fttnShared = true; s.flags.fttpShared = true; news(s, 'The state PUC goes full open access: FTTN AND fiber-to-the-home must be wholesaled to competitors.', 'bad'); }
}

function ruralStats(s) {
  const rural = s.buildings.filter((b) => b.type === 'ranch' || s.map.terrain[idx(b.x, b.y)] === TERRAIN.HILLS);
  const units = rural.reduce((t, b) => t + b.units, 0);
  const ok = rural.filter((b) => (b.effSpeed || 0) >= 10).reduce((t, b) => t + b.units, 0);
  return { units, ok, frac: units ? ok / units : 1 };
}

function cafOffer(s) {
  const { units } = ruralStats(s);
  const monthly = Math.round(Math.max(20, units) * 16);
  s.dialogs.push({
    kind: 'caf', title: 'Connect America Fund — Phase II',
    body: `The FCC offers ${money(monthly)}/month for 7 years to bring rural customers (${units} homes in the hills and ranchland) up to 10 Mbps broadband. Deadline: Dec 2021, when 80% must be covered. Auditors check in 2022… mostly.`,
    options: [
      { label: `Accept ${money(monthly)}/mo`, act: 'caf-accept', args: { monthly } },
      { label: 'Decline', act: 'noop' },
    ],
  });
}
function cafAudit(s) {
  if (!s.cafAccepted) return;
  const st = ruralStats(s);
  if (st.frac >= 0.8) { news(s, `CAF II audit passed: ${(st.frac * 100).toFixed(0)}% of rural homes have 10 Mbps+. The regulator is pleased.`, 'good'); s.reg.heat *= 0.5; return; }
  if (rand(s) < 0.55) {
    const claw = s.cafAccepted.received;
    s.cash -= claw;
    s.reg.strikes++;
    s.reg.lastStrike = s.month;
    checkFranchise(s);
    news(s, `CAF II audit FAILED: only ${(st.frac * 100).toFixed(0)}% of rural homes upgraded. ${money(claw)} clawed back and a strike on your record.`, 'bad');
  } else news(s, `CAF II audit… somehow missed that only ${(st.frac * 100).toFixed(0)}% of rural homes were upgraded. Lucky.`, 'warn');
}

// ------------------------------------------------------------------ regulator

export function regulatorMonth(s) {
  updateISPs(s);
  const r = s.reg;
  if (s.cafAccepted && s.month < s.cafAccepted.until) s.cafAccepted.received += s.cafAccepted.monthly;
  let complaints = 0, lines = 0;
  for (const b of s.buildings) { complaints += b.complaints; lines += b.svc?.served || 0; }
  r.heat = r.heat * REG.heatDecay + complaints;
  r.threshold = REG.thresholdBase + REG.thresholdPerLine * lines;
  if (r.cooldown > 0) r.cooldown--;
  if (s.month - (r.lastStrike ?? -999) > 60 && r.strikes > 0) { r.strikes--; r.lastStrike = s.month; news(s, 'Your regulatory record improves: one strike expires.', 'good'); }

  const dec = r.decree;
  if (dec) {
    if (dec.spent >= dec.amount) {
      news(s, `Consent decree satisfied: ${money(dec.amount)} invested in the cited area. Case closed.`, 'good');
      r.decree = null;
    } else if (s.month >= dec.due) {
      const pen = Math.round((dec.amount - dec.spent) * 1.5);
      s.cash -= pen;
      r.strikes++;
      r.lastStrike = s.month;
      r.finesPaid += pen;
      news(s, `You missed the consent-decree deadline. Penalty ${money(pen)} and a strike.`, 'bad');
      r.decree = null;
      checkFranchise(s);
    }
  }

  if (!r.decree && r.cooldown <= 0 && r.heat > r.threshold && !s.dialogs.some((d) => d.kind === 'case')) openCase(s, lines);
}

function openCase(s, lines) {
  const r = s.reg;
  // where are the complaints?
  let wx = 0, wy = 0, tot = 0;
  const reasons = {};
  for (const b of s.buildings) {
    if (b.complaints <= 0) continue;
    wx += b.x * b.complaints; wy += b.y * b.complaints; tot += b.complaints;
    for (const k in b.reasons) reasons[k] = (reasons[k] || 0) + b.complaints;
  }
  if (tot <= 0) return;
  const cx = Math.round(wx / tot), cy = Math.round(wy / tot);
  const rect = { x0: cx - 7, y0: cy - 6, x1: cx + 7, y1: cy + 6 };
  const fine = Math.round((REG.fineBase + REG.finePerLine * lines) * (1 + r.cases * 0.25) / 1000) * 1000;
  const top = Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => REASON_TEXT[k] || k);
  r.cases++;
  r.cooldown = REG.cooldown;
  s.dialogs.push({
    kind: 'case', title: 'Public Utilities Commission: complaint docket',
    body: `${Math.round(r.heat)} complaints and counting. Top issues: ${top.join('; ')}. The Commission proposes a fine of ${money(fine)}. Regulators rarely want the money — they'd rather you fix it.`,
    rect,
    options: [
      { label: `Consent decree: invest ${money(fine * REG.decreeMult)} in the area within ${REG.decreeMonths} months`, act: 'decree', args: { amount: Math.round(fine * REG.decreeMult), rect } },
      { label: `Pay the ${money(fine)} fine (strike ${r.strikes + 1} of 3)`, act: 'fine', args: { fine } },
    ],
  });
}

export const REASON_TEXT = {
  held: 'waiting for dial tone (held orders)',
  busy: 'busy signals (switch overloaded)',
  trunk: 'all circuits busy (trunks overloaded)',
  modem: 'busy signals dialing your ISP (not enough modems)',
  outage: 'outages',
  aging: 'crackling, failing old copper',
  noisy: 'noisy lines (modems hate them)',
  slow: 'slow internet',
  rural: 'no real broadband out in the country',
};

export function checkFranchise(s) {
  const r = s.reg;
  if (r.strikes < 3 || s.dialogs.some((d) => d.kind === 'franchise')) return;
  if (s.mode === 'bondholder') { endGame(s, 'franchise'); news(s, 'Three strikes while already under bondholder control. The state hands your franchise to a competitor.', 'bad'); return; }
  s.dialogs.push({
    kind: 'franchise', title: 'Franchise review',
    body: 'Three strikes. Competitors are lining up to bid for your franchise rights. Your bondholders will bail you out and keep the franchise alive — in exchange for running the show until you pay them back.',
    options: [
      { label: 'Accept the bondholder rescue (hard mode)', act: 'bond-rescue' },
      { label: 'Surrender the franchise (game over)', act: 'surrender' },
    ],
  });
}

// ------------------------------------------------------------------ insolvency and bondholders

export function financeChecks(s) {
  if (s.over) return;
  s.insolvent = s.cash < 0 ? (s.insolvent || 0) + 1 : 0;
  if (s.insolvent >= 3 && !s.dialogs.some((d) => d.kind === 'bailout')) {
    if (s.mode === 'bondholder') { endGame(s, 'bankrupt'); news(s, 'Insolvent again under bondholder control. The company is liquidated.', 'bad'); return; }
    s.dialogs.push({
      kind: 'bailout', title: 'Insolvency',
      body: `Three months in the red. Your bondholders step in: they cover the ${money(-s.cash)} hole plus a ${money(BOND.cushion)} cushion at ${(BOND.rate * 100).toFixed(0)}% — and from now on they approve every dollar of capex.`,
      options: [{ label: 'Accept the bondholders’ terms', act: 'bond-rescue' }],
    });
  }
  if (s.mode === 'bondholder') {
    const owed = s.loans.filter((l) => l.kind === 'bond').reduce((t, l) => t + l.principal, 0);
    if (owed <= 1) {
      s.loans = s.loans.filter((l) => l.kind !== 'bond');
      s.mode = 'normal';
      s.dialogs.push({
        kind: 'refi', title: 'Bondholders paid off',
        body: 'You paid the bondholders back. Your bank, impressed, offers an upgrade loan on much better terms.',
        options: [
          { label: 'Take a $2M upgrade loan at prime + 1%', act: 'refi', args: { amount: 2000000 } },
          { label: 'No thanks', act: 'noop' },
        ],
      });
      news(s, 'Free of the bondholders!', 'good');
    }
  }
}

