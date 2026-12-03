// All tuning lives here so balance passes don't have to hunt through the sim.
// Money is nominal dollars. One map tile ≈ 1,500 ft of cable.

export const MAP_W = 60;
export const MAP_H = 40;
export const END_MONTH = (2026 - 1984) * 12; // the game ends after Dec 2025
export const DAYS = 30;
export const START_CASH = 1_400_000;

export const TERRAIN = { LAND: 0, OCEAN: 1, HILLS: 2 };
export const HZ = { FAULT: 1, FIRE: 2, FLOOD: 4 };

/** The map "pulls out" over the years (Mini Metro style). */
export const REVEAL_STEPS = [
  [1984, 22, 15],
  [1987, 28, 19],
  [1990, 34, 23],
  [1993, 42, 28],
  [1996, 50, 34],
  [2000, 60, 40],
];

/** Service areas are rectangular blocks (Chebyshev half-size), not radii. */
export const BLOCK = { co: 4, cab: 2, ext: 1 };

// ---------------------------------------------------------------- buildings
export const BUILDING = {
  house: { name: 'Subdivision', units: [18, 36], erl: 0.07, online: 1 },
  town: { name: 'Townhomes', units: [40, 70], erl: 0.07, online: 1 },
  apt: { name: 'Apartments', units: [120, 260], erl: 0.06, online: 1 },
  biz: { name: 'Business park', units: [30, 140], erl: 0.18, online: 1.3 },
  ranch: { name: 'Rural ranch', units: [1, 4], erl: 0.06, online: 0.8 },
};
/** New building tiles per month (Poisson mean), by year. SoCal boom, '90s dip, 2008 bust. */
export const GROWTH = [
  [1984, 2.0], [1989, 2.3], [1991, 1.3], [1995, 1.8], [2000, 2.3], [2006, 1.9], [2008, 0.4], [2012, 0.7], [2016, 1.0], [2025, 0.9],
];

// ---------------------------------------------------------------- demand curves
export const C = {
  // share of households that still want a landline at all
  wireline: [[1984, 1], [1999, 1], [2003, 0.96], [2007, 0.84], [2011, 0.67], [2015, 0.5], [2019, 0.38], [2025, 0.28]],
  secondLine: [[1984, 0.02], [1991, 0.04], [1995, 0.14], [1999, 0.26], [2002, 0.18], [2006, 0.05], [2010, 0.01], [2025, 0]],
  online: [[1984, 0.004], [1988, 0.012], [1991, 0.03], [1994, 0.1], [1996, 0.2], [1998, 0.35], [2000, 0.46], [2003, 0.6], [2008, 0.75], [2015, 0.85], [2025, 0.94]],
  broadbandFrac: [[1998.9, 0], [1999.5, 0.04], [2001, 0.15], [2003, 0.36], [2005, 0.6], [2007, 0.8], [2010, 0.95], [2025, 1]],
  // speed a household considers "fine" (Mbps, geometric)
  demandMbps: [[1984, 0.0012], [1990, 0.0096], [1995, 0.028], [1998, 0.05], [2000, 0.6], [2003, 1.5], [2006, 4], [2009, 10], [2012, 20], [2015, 50], [2018, 100], [2021, 250], [2025, 500]],
  // busy-hour average Mbps per broadband sub (geometric) — this is what loads backhaul
  bhMbps: [[1999, 0.02], [2002, 0.05], [2005, 0.15], [2008, 0.4], [2011, 0.8], [2014, 1.5], [2017, 2.5], [2020, 4], [2025, 6]],
  dialErl: [[1984, 0.15], [1994, 0.22], [1997, 0.3], [2002, 0.25], [2008, 0.2]],
  localRate: [[1984, 13], [2000, 21], [2025, 27]],
  ldRate: [[1984, 12], [1990, 10], [2000, 6], [2010, 2], [2025, 0.5]],
  dialupRate: [[1991, 20], [2005, 15], [2012, 10]],
  dslRate: [[1999, 45], [2005, 35], [2015, 40], [2025, 45]],
  fttnRate: [[2005, 50], [2025, 60]],
  fttpRate: [[2001, 55], [2025, 70]],
  cablePrice: [[1999, 45], [2010, 55], [2025, 70]],
  transitPrice: [[1991, 1200], [1995, 600], [1998, 250], [2001, 120], [2005, 20], [2010, 5], [2015, 1.2], [2025, 0.25]],
  fiberTile: [[1986, 45000], [1995, 22000], [2005, 13000], [2015, 9000], [2025, 8000]],
  fttpUnit: [[2001, 900], [2010, 600], [2020, 450]],
  interest: [[1984, 0.13], [1990, 0.1], [2000, 0.08], [2009, 0.05], [2021, 0.035], [2023, 0.07]],
  cableSpeed: [[1999, 5], [2002, 10], [2008, 50], [2012, 100], [2016, 300], [2020, 1000]],
  fwaSpeed: [[2019, 50], [2022, 200], [2025, 300]],
  clec: [[1996, 0], [1998, 0.08], [2000, 0.15], [2002, 0.08], [2005, 0.04], [2010, 0.02], [2025, 0.01]],
  cableVoip: [[2004, 0], [2008, 0.18], [2012, 0.26], [2025, 0.3]],
  // fraction of wireless substitution that is "sticky" for the badly served
  cellPull: [[1984, 0], [1992, 0.05], [2000, 0.2], [2010, 0.5], [2025, 0.8]],
};

/** Lit capacity of a fiber pair by the year its optics were installed (Mbps). */
export const OPTICS = [[1986, 155], [1993, 622], [1997, 2488], [2003, 10000], [2012, 100000], [2020, 400000]];

// ---------------------------------------------------------------- central office
export const SWITCHES = {
  analog: { name: 'Crossbar (electromechanical)', year: 1984, maxPorts: 6000, conc: 0.12, opex: 6000, portCost: 45000 },
  digital: { name: 'Digital switch (5ESS-class)', year: 1986, maxPorts: 24000, conc: 0.2, opex: 3500, portCost: 25000, cost: 450000 },
  soft: { name: 'Softswitch / IMS core', year: 2004, maxPorts: 80000, conc: 0.5, opex: 2000, portCost: 8000, cost: 500000 },
};
export const PORT_STEP = 1000;
export const CO_COST = 300000;
export const CO_LOT_COST = 60000; // extra if you bulldoze a built tile
export const POWER = [
  { name: '48V standard', reach: 7, cost: 0 },
  { name: 'Boosted loop voltage', reach: 11, cost: 110000, year: 1984 },
  { name: 'High-voltage span power', reach: 15, cost: 180000, year: 1990 },
];
export const DSL_MAX_LOOP = 12; // tiles (~18 kft)
export const MODEM_STEP = 96;
export const MODEM_COST = 28000;

export const PON = {
  bpon: { name: 'BPON', year: 2001, cap: 622, maxTier: 30, cost: 420000 },
  gpon: { name: 'GPON', year: 2007, cap: 2488, maxTier: 1000, cost: 360000 },
  xgs: { name: 'XGS-PON', year: 2016, cap: 10000, maxTier: 2000, cost: 320000 },
};
export const PON_ORDER = ['bpon', 'gpon', 'xgs'];
export const PON_SPLIT = 32;
export const PON_PEAK = 0.25; // share of a segment's homes pulling full speed at peak

// ---------------------------------------------------------------- outside plant
export const CAB_COST = 35000;
export const EXT_COST = 6000;
export const EXT_CAP = 120;
export const CAB_PAIRS = 400;
export const PAIR_STEP = 400;
export const MAX_PAIRS = 2400;
export const MEDIA = {
  copper: { name: 'Copper', short: 'Cu', color: '#c0773a', year: 1984, tile: 3500, mbps: 6.2, maint: 50 },
  t1: { name: 'T1 carrier (8×T1)', short: 'T1', color: '#8a59b8', year: 1984, tile: 2200, mbps: 12.4, maint: 60 },
  t3: { name: 'T3', short: 'T3', color: '#356ad6', year: 1988, tile: 4500, mbps: 45, maint: 70 },
  fiber: { name: 'Fiber', short: 'Fi', color: '#12a88c', year: 1986, mbps: null, maint: 15 },
};
export const MEDIA_ORDER = ['copper', 't1', 't3', 'fiber'];
export const BURY_TILE = 6000;
export const COIL_COST = 9000;
export const PAIRS_TILE = 1500;
export const OPTICS_REFRESH = 25000;

// ---------------------------------------------------------------- hub (toll point → meet-me room)
export const HUB_UPLINK = {
  copper: { name: 'Analog toll trunk', mbps: 6.2, cost: 0, year: 1984, opex: 1500 },
  t1: { name: 'T1 toll trunk', mbps: 12.4, cost: 90000, year: 1984, opex: 2500 },
  t3: { name: 'T3 toll trunk', mbps: 45, cost: 260000, year: 1988, opex: 4000 },
  fiber: { name: 'Fiber long-haul', mbps: null, cost: 750000, year: 1986, opex: 5000 },
};
export const HUB_EXTRAS = {
  meetme: { name: 'Meet-Me Room', year: 1991, cost: 150000, desc: 'Lets ISPs collocate and buy IP transit from you.' },
  ix: { name: 'Internet Exchange', year: 1998, cost: 300000, desc: '+50% transit sales; ISPs peer in your building.' },
  cdn: { name: 'CDN cache nodes', year: 2008, cost: 220000, desc: 'Caches video locally: 30% less uplink load.' },
};

// ---------------------------------------------------------------- upgrades (per node)
export const HARDEN = {
  co: { hardened: 160000, sealed: 90000, gen: 70000, eew: 40000 },
  cab: { hardened: 20000, sealed: 15000, battery: 12000 },
};
export const CAB_DSL = {
  adsl: { name: 'Remote DSLAM (ADSL)', year: 1999, cost: 60000 },
  vdsl: { name: 'FTTN / VDSL node', year: 2005, cost: 110000 },
};
export const CO_DSLAM_COST = 140000;
export const SOFT_OPEX_FTTN = 450;
export const REHAB_UNIT = 140; // $ per line to recable aging copper
export const ONT_BATT_UNIT = 45;
export const RETIRE_UNIT = 40;
export const FTTP_MONTHS = 10;

// ---------------------------------------------------------------- wireless + ISPs
export const TOWER_GEN = [
  null,
  { name: 'AMPS (1G)', need: 1.5, rev: 1500, year: 1985 },
  { name: '2G GSM/CDMA', need: 3, rev: 2000, year: 1996 },
  { name: '3G', need: 20, rev: 4000, year: 2003 },
  { name: '4G LTE', need: 300, rev: 6500, year: 2010 },
  { name: '5G', need: 3000, rev: 9000, year: 2019, fiberOnly: true },
];

// ---------------------------------------------------------------- regulator / money
export const GRACE_MONTHS = 4; // held service orders before USO complaints start
export const REG = {
  heatDecay: 0.8,
  thresholdBase: 35,
  thresholdPerLine: 0.0035,
  fineBase: 40000,
  finePerLine: 12,
  decreeMult: 1.25,
  decreeMonths: 18,
  cooldown: 8,
};
export const BOND = { rate: 0.14, payPct: 0.03, capexFrac: 0.6, costMult: 1.25, cushion: 750000 };
export const OVERDRAFT_RATE = 0.2;
export const LOAN_STEP = 250000;

export const PALETTE = {
  co: '#24303f',
  cab: '#24303f',
  ext: '#24303f',
  tech: { none: '#b7b1a5', copper: '#46505e', noisy: '#9c7a5b', dsl: '#e08a2c', fttn: '#8a59b8', fttp: '#12a88c', held: '#d8453b' },
};
