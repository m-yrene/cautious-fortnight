// Party Line: Traffic Engineer — shared constants and data tables.
// Everything tunable lives here. Sim, renderer and UI all read from this file.

export const VERSION = 1;

// ---------- World scale ----------
export const MAP_W = 160;
export const MAP_H = 160;
export const TILE_KFT = 0.25;          // one tile = 250 ft of cable
export const START_YEAR = 1984.0;
export const END_YEAR = 2026.0;        // game ends after 2025 is played out

// ---------- Clocks ----------
// One in-game day is one month: 00:00 → 23:59 on the clock is a calendar month, so a year is 12 days.
// A month takes 60 real seconds at 1× (a year 12 min at 1×, 4 min at 3×, 80 s at 9×, ~27 s at 27×).
// The year is derived from the day count (year = START_YEAR + (day + hour/24) / 12), so month
// boundaries are exactly midnight.
export const DAY_SECONDS_1X = 60;
export const YEAR_SECONDS_1X = DAY_SECONDS_1X * 12; // 720
export const SPEEDS = [0, 1, 3, 9, 27];
export const SIM_STEP_HOURS = 0.5;     // fixed traffic step on the day clock (48 per day/month)
export const SIM_MAX_STEPS_PER_UPDATE = 16; // per sim.update(dt ≤ 0.25 s): 27× needs ~5.4 steps
// busy-hour peaks (what month-end checks and the inspector read) fall to this fraction over one day (= a month);
// applied per step in traffic.js, so the month-end check at midnight still sees the day's busy hour
export const PEAK_HOLD_PER_DAY = 0.85;
// Pacing: builds, upgrades, wiring, cabinets, links and repairs keep the real-time durations they had when a
// year took 180 s at 1×, so in game time they are 4× shorter. Every project duration (addProject) and the
// repair rate are scaled by this one factor.
export const BUILD_TIME_SCALE = 180 / YEAR_SECONDS_1X; // 0.25

// ---------- Helpers for year-indexed curves ----------
// curve: [[year, value], ...] sorted. Linear interpolation, clamped.
export function curveAt(curve, year) {
  if (year <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    if (year <= curve[i][0]) {
      const [y0, v0] = curve[i - 1], [y1, v1] = curve[i];
      return v0 + (v1 - v0) * (year - y0) / (y1 - y0);
    }
  }
  return curve[curve.length - 1][1];
}
// Log-linear interpolation (for things that grow geometrically).
export function curveAtLog(curve, year) {
  if (year <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    if (year <= curve[i][0]) {
      const [y0, v0] = curve[i - 1], [y1, v1] = curve[i];
      const t = (year - y0) / (y1 - y0);
      return Math.exp(Math.log(v0) + (Math.log(v1) - Math.log(v0)) * t);
    }
  }
  return curve[curve.length - 1][1];
}

// ---------- Demand curves ----------
export const DEMAND = {
  // share of households that want a landline (includes 2nd lines for dial-up in the 90s)
  voiceDesire: [[1984, 0.93], [1994, 0.96], [1999, 1.12], [2003, 1.0], [2008, 0.78], [2013, 0.55], [2018, 0.38], [2025, 0.26]],
  // business lines per business "unit" multiplier over time
  bizVoice: [[1984, 1.0], [2000, 1.1], [2010, 0.8], [2020, 0.55], [2025, 0.5]],
  // share of households online via dial-up (any ISP)
  dialDesire: [[1984, 0.002], [1988, 0.01], [1991, 0.03], [1994, 0.08], [1996, 0.18], [1998, 0.38], [2000, 0.44], [2002, 0.36], [2005, 0.18], [2008, 0.06], [2012, 0.02], [2025, 0.003]],
  // share of households that want broadband (from any provider)
  // with DSL R&D funded the first ports go in early (ACCESS.adsl.rdYear): a small early-adopter market
  // that ramps up to meet bbDesire at bbLaunch. Without the R&D nobody wants broadband before bbLaunch.
  bbLaunch: 1998.9,
  bbDesireRd: [[1997.5, 0.0], [1998.9, 0.036]],
  bbDesire: [[1998, 0.0], [1999, 0.04], [2001, 0.12], [2003, 0.25], [2005, 0.4], [2008, 0.6], [2010, 0.68], [2015, 0.77], [2020, 0.86], [2025, 0.9]],
  // Mbps a broadband customer expects (plan speed) — satisfaction baseline
  bbExpect: [[1999, 0.5], [2002, 1.5], [2005, 3], [2008, 8], [2011, 18], [2014, 35], [2017, 75], [2020, 150], [2023, 300], [2025, 400]],
  // busy-hour average Mbps actually used per broadband subscriber
  bbUse: [[1999, 0.02], [2003, 0.06], [2006, 0.15], [2010, 0.45], [2014, 1.1], [2018, 2.2], [2020, 3.6], [2023, 5], [2025, 6]],
  // busy-hour Erlangs per voice line
  voiceErlRes: [[1984, 0.06], [1995, 0.07], [2005, 0.055], [2015, 0.035], [2025, 0.025]],
  voiceErlBiz: [[1984, 0.12], [2000, 0.14], [2010, 0.1], [2025, 0.06]],
  // dial-up busy-hour Erlangs per dial-up user (flat-rate pricing explodes holding times)
  dialErlMetered: 0.07,
  dialErlFlat: 0.32,
  // share of voice calls that are long distance (leave town via the hub)
  ldShare: [[1984, 0.14], [1995, 0.2], [2003, 0.22], [2010, 0.15], [2025, 0.1]],
};

// Diurnal multipliers (24 hourly values, busy hour = 1.0)
export const DIURNAL = {
  res:   [0.08,0.05,0.03,0.03,0.04,0.08,0.18,0.35,0.45,0.5,0.52,0.55,0.58,0.55,0.55,0.6,0.7,0.82,0.95,1.0,0.95,0.8,0.5,0.22],
  biz:   [0.02,0.02,0.02,0.02,0.02,0.04,0.12,0.45,0.85,1.0,0.98,0.9,0.75,0.9,0.95,0.88,0.7,0.4,0.18,0.1,0.07,0.05,0.04,0.03],
  dial:  [0.45,0.3,0.18,0.1,0.06,0.05,0.08,0.12,0.15,0.18,0.2,0.22,0.25,0.25,0.28,0.35,0.45,0.6,0.75,0.88,0.97,1.0,0.92,0.7],
  bb:    [0.45,0.3,0.18,0.1,0.08,0.08,0.12,0.2,0.3,0.38,0.42,0.45,0.48,0.48,0.5,0.55,0.62,0.72,0.85,0.95,1.0,0.98,0.85,0.65],
  // Work-from-home shape (2020+): residential data flattens into the daytime
  bbWfh: [0.45,0.3,0.18,0.1,0.08,0.1,0.25,0.55,0.8,0.9,0.92,0.92,0.88,0.9,0.92,0.9,0.85,0.85,0.9,0.95,1.0,0.98,0.85,0.65],
};

// ---------- Building kinds ----------
// units = potential subscriber lines/households.  biz = business traffic profile.
export const BUILDING_KINDS = {
  rural:     { label: 'Rural Ranch',       units: [1, 1],    biz: false, foot: 1, height: 0.5, upgradeTo: null },
  sfh:       { label: 'Single-Family Home', units: [1, 1],   biz: false, foot: 1, height: 0.55, upgradeTo: 'townhome' },
  townhome:  { label: 'Townhomes',         units: [4, 8],    biz: false, foot: 1, height: 0.9, upgradeTo: 'apartment' },
  apartment: { label: 'Apartments',        units: [24, 60],  biz: false, foot: 2, height: 1.4, upgradeTo: null },
  strip:     { label: 'Strip Mall',        units: [3, 8],   biz: true,  foot: 2, height: 0.5, upgradeTo: 'office' },
  office:    { label: 'Office Building',   units: [12, 36],  biz: true,  foot: 2, height: 2.2, upgradeTo: 'tower' },
  tower:     { label: 'Office Tower',      units: [70, 160], biz: true, foot: 2, height: 5.5, upgradeTo: null },
};

// ---------- Switches (CO line switching) ----------
// conc: switching paths per line port.  maint: $/line/month.  maxPorts per CO.
export const SWITCHES = {
  sxs:     { label: 'Step-by-Step (Electromechanical)', year: 1900, conc: 0.14, maint: 3.2, maxPorts: 4000,  portCost: 300, digital: false },
  xbar:    { label: 'Crossbar (Electromechanical)',     year: 1950, conc: 0.17, maint: 2.6, maxPorts: 8000,  portCost: 260, digital: false, upgradeCost: 600000 },
  digital: { label: 'Digital Switch',                  year: 1986, conc: 0.26, maint: 1.1, maxPorts: 40000, portCost: 140, digital: true,  upgradeCost: 1400000 },
  soft:    { label: 'Softswitch / IMS',                year: 2006, conc: 0.6,  maint: 0.4, maxPorts: 80000, portCost: 40,  digital: true,  upgradeCost: 900000 },
};
export const SWITCH_ORDER = ['sxs', 'xbar', 'digital', 'soft'];
export const PORT_SHELF = 100; // ports are bought in shelves of 100

// CO power: higher tiers push loop voltage further (longer voice reach).
export const POWER_TIERS = [
  { label: '-48V Standard', reachKft: 12, cost: 0 },
  { label: 'Boosted Loop Battery', reachKft: 15, cost: 180000, year: 1984 },
  { label: 'Long-Loop Range Extenders', reachKft: 18, cost: 320000, year: 1986 },
];
export const COIL_EXTRA_KFT = 12;     // load coils add voice reach…and kill DSL
export const NOISE_MARGIN_KFT = 6;    // beyond reach+margin: no usable dial tone

// ---------- Access technologies (broadband speed by loop length in kft) ----------
// Each entry: year available, label, curve [[kft, Mbps]] (copper) or fixed share math (PON)
export const ACCESS = {
  isdn:   { label: 'ISDN', year: 1988, curve: [[0, 0.128], [18, 0.128], [18.01, 0]] },
  adsl:   { label: 'ADSL', year: 1998.5, rdYear: 1997.5, curve: [[0, 8], [6, 8], [12, 3], [15, 1.5], [18, 0.768], [18.01, 0]] },
  adsl2:  { label: 'ADSL2+', year: 2004, curve: [[0, 24], [3, 20], [6, 12], [9, 6], [12, 3], [15, 1.5], [18, 0.768], [18.01, 0]] },
  vdsl:   { label: 'VDSL2 (FTTN)', year: 2006, curve: [[0, 100], [1, 75], [2, 45], [3, 25], [4, 15], [5, 9], [6, 8], [9, 6], [12, 3], [18.01, 0]] },
  vdslv:  { label: 'VDSL2 Vectored', year: 2013, rdYear: 2011, curve: [[0, 150], [1, 110], [2, 70], [3, 40], [4, 22], [5, 12], [6, 9], [9, 6], [12, 3], [18.01, 0]] },
};
export const PON = {
  bpon:  { label: 'BPON',   year: 2001, mbps: 622,   split: 32, oltPortCost: 9000, plan: 30 },
  gpon:  { label: 'GPON',   year: 2008, mbps: 2488,  split: 32, oltPortCost: 6000, plan: 300 },
  xgs:   { label: 'XGS-PON', year: 2017, mbps: 10000, split: 32, oltPortCost: 7000, plan: 2000 },
  ng2:   { label: 'NG-PON2', year: 2021, mbps: 40000, split: 32, oltPortCost: 14000, plan: 5000 },
};
export const PON_ORDER = ['bpon', 'gpon', 'xgs', 'ng2'];
// Dial-up modem speed (kbps) by year
export const MODEM_KBPS = [[1984, 1.2], [1985, 2.4], [1988, 9.6], [1991, 14.4], [1994, 28.8], [1996, 33.6], [1997.5, 53]];

// ---------- Links (feeder, trunk, backhaul) ----------
// ch = voice circuits per unit, mbps = data per unit, unitCost = electronics per unit.
// medium: what physical cable it rides on. perKft = cable placing cost per kft (aerial).
export const LINK_TIERS = {
  pairs: { label: 'Copper Pairs',  medium: 'copper', year: 1900, ch: 100, mbps: 0,     unitCost: 2500,  maxUnits: 36, desc: 'Bundles of 100 twisted pairs. One pair, one call.' },
  t1:    { label: 'T1 Carrier',    medium: 'copper', year: 1962, ch: 24,  mbps: 1.5,   unitCost: 9000,  maxUnits: 28, desc: '1.5 Mbit/s. Well, actually, it\'s just 24 single lines in a trenchcoat.' },
  t3:    { label: 'T3 Carrier',    medium: 'fiber',  year: 1986, ch: 672, mbps: 45,    unitCost: 70000, maxUnits: 12, desc: '45 Mbit/s. Ok this is getting out of hand, now there are 672 of them.' },
  oc3:   { label: 'OC-3 SONET',    medium: 'fiber',  year: 1990, ch: 2016, mbps: 155,  unitCost: 140000, maxUnits: 8, desc: '155 Mbit/s of light on a SONET ring. Very orderly photons.' },
  oc12:  { label: 'OC-12 SONET',   medium: 'fiber',  year: 1994, ch: 8064, mbps: 622,  unitCost: 260000, maxUnits: 8, desc: '622 Mbit/s. Four OC-3s holding hands.' },
  oc48:  { label: 'OC-48 SONET',   medium: 'fiber',  year: 1997, ch: 32256, mbps: 2488, unitCost: 420000, maxUnits: 8, desc: '2.5 Gbit/s. The backbone of the dot-com boom.' },
  ge10:  { label: '10G Ethernet',  medium: 'fiber',  year: 2003, ch: 60000, mbps: 10000, unitCost: 120000, maxUnits: 16, desc: '10 Gbit/s Ethernet. Packets won; circuits are just packets that sit still.' },
  ge100: { label: '100G Ethernet', medium: 'fiber',  year: 2012, ch: 600000, mbps: 100000, unitCost: 220000, maxUnits: 16, desc: '100 Gbit/s on one wavelength.' },
  ge400: { label: '400G Coherent', medium: 'fiber',  year: 2020, ch: 2400000, mbps: 400000, unitCost: 300000, maxUnits: 16, desc: '400 Gbit/s. Light, but fancier.' },
};
export const LINK_TIER_ORDER = ['pairs', 't1', 't3', 'oc3', 'oc12', 'oc48', 'ge10', 'ge100', 'ge400'];
export const CABLE_COST = {
  copper: { aerialPerKft: 9000, ugPerKft: 26000, maintPerKftMo: 22 },
  fiber:  { aerialPerKft: 12000, ugPerKft: 30000, maintPerKftMo: 8 },
  trenchRetrofitPerKft: 30000, // converting aerial to underground
};

// ---------- Cabinets ----------
// powered: needs grid + batteries.  reset: loop length restarts at the cabinet (electronics).
// passive SAI just extends the CO's reach if CO power tier supports (see reachBonus).
export const CABINETS = {
  sai:  { label: 'Cross-Connect Cabinet', short: 'SAI', year: 1960, cost: 28000, maint: 40, powered: false, reset: false, reachBonus: 3, capLines: 600, maxRect: 24,
          desc: 'A passive box of copper: keeps lines tidy, and stretches reach further for every CO power upgrade.' },
  dlc:  { label: 'Digital Loop Carrier', short: 'DLC', year: 1984, cost: 95000, maint: 220, powered: true, reset: true, capLines: 672, maxRect: 22,
          desc: 'A tiny powered switch outpost. Loops start fresh here; it needs grid power.' },
  fttn: { label: 'FTTN Node (VDSL2)', short: 'FTTN', year: 2006, cost: 135000, maint: 320, powered: true, reset: true, capLines: 384, maxRect: 14,
          desc: 'Fiber to the Node: maximize copper for all its worth. A fiber in the cabinet is worth two in the home.' },
  fdh:  { label: 'Fiber Hub (PON Splitters)', short: 'FDH', year: 2001, cost: 45000, maint: 30, powered: false, reset: true, capLines: 432, maxRect: 30,
          desc: 'Passive optical splitters. No power needed; the light does the walking.' },
};
export const CO_DEFAULT_RECT = 30;    // default serving rectangle size (tiles)
export const CO_MAX_RECT = 72;
export const CO_COST = 1600000;
export const CO_BUILD_YEARS = 0.5;
export const HUB_RECT = 0;

// ---------- Outside plant: the power company's poles and our street cable ----------
// The power company puts up poles along a street as soon as buildings go up beside it.
// From about 1990 a growing share of brand-new subdivisions get underground power instead
// (no poles): there our cable has to go into the joint trench too. Arterials keep poles.
export const POWER = {
  ugShare: [[1984, 0.0], [1988, 0.05], [1990, 0.15], [1995, 0.3], [2000, 0.45], [2010, 0.6], [2025, 0.7]],
};
// Distribution ("street") cable from a CO/cabinet to the homes, one road tile at a time, plus the drop.
// cost per road tile (250 ft); dur in years at the old pace (one year = 180 s at 1×), see BUILD_TIME_SCALE.
export const DIST = {
  aerialPerTile: 700,       // lashed to the power company's poles (pole-attachment rights)
  ownPolePerTile: 1200,     // aerial where there are no power poles yet: we set our own poles
  jointTrenchPerTile: 1000, // underground-power subdivision: share the developer's trench
  trenchPerTile: 4500,      // our choice to bury it on a street that has poles
  dropAerial: 300, dropUG: 600,
  lineJumper: 150,          // each extra line in a home that already has its drop (pairs jumpered at the terminal)
  installFee: 200,          // the customer's one-time installation charge per home (businesses pay double)
  // job durations below are in years at the old pace; addProject scales them by BUILD_TIME_SCALE
  durAerialTile: 0.005, durTrenchTile: 0.012, durDropAerial: 0.006, durDropUG: 0.01, durSetup: 0.01,
  autoPremium: 0.3,         // auto-wiring rule: engineering overhead on every job it orders
  maxHomesPerJob: 12,       // a bigger order becomes several jobs (block by block) …
  maxJobsPerOrder: 20,      // … up to this many per order
};
// Day one (1984): only the old core around Main Street CO has drops; the rest of the served town is built and
// waiting for its first drop, so the opening loop is wiring homes. The core is filled nearest-first
// (businesses count as `bizDistMult` × closer) until `share` of the served units are wired, always everything
// within `minRadius` tiles and nothing beyond `maxRadius`. Homes waiting for that first drop get a grace period
// (months, staggered per home between the two values) before they start complaining.
export const START_WIRED = { share: 0.3, bizDistMult: 0.7, minRadius: 5, maxRadius: 14, graceMonths: [6, 18] };
// Cell-tower backhaul: carriers bought T1 bundles until the 4G-LTE era moved them to fiber Ethernet.
export const TOWER_FIBER_YEAR = 2008;

// ---------- Per-line connection costs ----------
export const CONNECT_COST = { copper: 450, fttp: 750, fttpPassPerUnit: 900, dslPort: [[1998, 320], [2004, 120], [2012, 60]], vdslPort: [[2006, 220], [2015, 90]] };

// ---------- Prices / revenue (nominal $ per month) ----------
export const PRICES = {
  resLine: [[1984, 11], [1990, 12], [2000, 16], [2010, 22], [2025, 28]],
  bizLine: [[1984, 32], [2000, 38], [2025, 45]],
  // vertical features per line: call waiting, caller ID (1988+), voicemail, *69 …
  features: [[1984, 0.6], [1988, 1.5], [1992, 4], [1997, 6.5], [2003, 6], [2010, 3.5], [2020, 1.5]],
  ldPerMin: [[1984, 0.16], [1990, 0.12], [1997, 0.08], [2003, 0.04], [2008, 0.015], [2015, 0.0]],
  dialHourly: 2.95, // before flat rate: per hour online
  dialFlat: [[1996.9, 19.95], [2002, 14.95], [2008, 9.95]],
  bb: { adsl: [[1998, 49], [2004, 35], [2010, 40]], adsl2: [[2004, 40], [2012, 45]], vdsl: [[2006, 55], [2015, 60]], vdslv: [[2013, 60], [2025, 65]], fttp: [[2001, 55], [2010, 65], [2025, 75]], isdn: [[1988, 90], [2000, 60]] },
  bizBbMult: 2.5,
  lluWholesale: [[1996, 18], [2005, 14], [2025, 10]],
  coloPerCage: 2500,
  transitPerMbps: [[1992, 1500], [1998, 400], [2002, 120], [2006, 20], [2010, 5], [2015, 1.2], [2020, 0.4], [2025, 0.2]],
  rivalTrunkPerCh: 22, // per voice circuit rented to rival ISPs (PRI lines)
  cellBackhaul: { t1: 450, fiber: 1800 },
  usfPerLine: 18,
  rorAllowed: 0.115, // annual allowed rate of return on rate base
};
export const REGULATION = {
  priceCapYear: 1990,        // California New Regulatory Framework
  lluYear: 1996.1,           // Telecom Act of 1996
  flatRateYear: 1996.9,      // flat-rate dial-up
  lineSharingEndYear: 2003.5,
  ftthExemptYear: 2003.5,
  fttnSharingDecisionYear: 2005.5,
  usfBidStart: 1998,
  // USF broadband speed (Mbit/s) a bid promises; a bid is held to the target in force when it was won
  usfSpeed: [[1998, 4], [2012, 10], [2018, 25]],
  // audits after a bid's deadline: a yearly roll within the window; always audited once before the window
  // closes; a failed audit is re-checked once more; then the bid retires (subsidy continues, audits stop)
  usfAudit: { chance: 0.4, windowYears: 4, maxAudits: 2, failShare: 0.1, clawbackMonths: 24 },
};
export function usfSpeedAt(year) {
  let v = REGULATION.usfSpeed[0][1];
  for (const [y, s] of REGULATION.usfSpeed) if (year >= y) v = s;
  return v;
}

// ---------- Costs ----------
export const COSTS = {
  crewPerMo: [[1984, 5200], [2000, 7600], [2025, 12500]], // per crew
  coBaseMo: 9000,
  batteryPerHourCO: 6000,
  batteryPerHourCab: 900,
  generator: 140000,
  seismicRetrofit: 380000,
  powerOutageFuelMo: 2000,
  ontBatteryPerUnit: 90,
  modemPort: [[1988, 450], [1995, 220], [2000, 80]],
  coloCage: 60000,
  coilsPerLoop: 120,
  coilRemovalPerLoop: 900,
  advertisingUnit: 25000,
  interestRate: [[1984, 0.12], [1990, 0.1], [2000, 0.075], [2010, 0.055], [2022, 0.06]],
  depreciationLife: 22,
};

export const CREWS = {
  startLine: 2, startRepair: 1, maxLine: 40, maxRepair: 30,
  // damage units repaired per crew per game-week while on site (4 at the old 180 s/year pace; scaled so a
  // repair takes the same real time as before)
  repairRatePerCrew: 4 / BUILD_TIME_SCALE,
  // trucks drive along the streets (never through the freeway except at arterial crossings) from job to job
  driveTilesPerSec: 3,      // tiles per real second at 1× (converted to game time with YEAR_SECONDS_1X)
  hireCost: 8000, severance: 4000,
};

// ---------- Reliability grading ----------
export const GRADES = [
  { min: 0.99999, label: 'S+', name: 'Five Nines', mult: 3.0 },
  { min: 0.9999,  label: 'A',  name: 'Four Nines', mult: 2.0 },
  { min: 0.999,   label: 'B',  name: 'Three Nines (Win)', mult: 1.5 },
  { min: 0.99,    label: 'C',  name: 'Two Nines', mult: 1.0 },
  { min: 0,       label: 'F',  name: 'Unreliable', mult: 0.5 },
];
export function gradeFor(avail) { return GRADES.find(g => avail >= g.min) || GRADES[GRADES.length - 1]; }

// ---------- Competitors ----------
export const CABLE = {
  // advertised speed (Mbps) by year, 0 = no data
  speed: [[1998.9, 0], [1999, 1.5], [2002, 3], [2005, 6], [2008, 20], [2010, 50], [2014, 105], [2017, 300], [2020, 1000], [2025, 1200]],
  docsis: [[1999, '1.0'], [2002, '2.0'], [2008, '3.0'], [2016, '3.1'], [2024, '4.0']],
  voiceYear: 2005,
  price: [[1999, 45], [2010, 60], [2025, 75]],
  busySlowdown: 0.5, // shared node slowdown at busy hour
  reliab: 0.6,
};
export const WIRELESS = {
  gens: [[1984, 'AMPS'], [1995, '2G'], [2003, '3G'], [2011, '4G LTE'], [2019, '5G']],
  voiceSubstitution: [[2003, 0.0], [2008, 0.12], [2013, 0.3], [2018, 0.45], [2025, 0.55]],
  fwaYear: 2021, fwaSpeed: [[2021, 100], [2025, 300]],
  towerBackhaulMbps: [[1984, 1.5], [1995, 3], [2003, 6], [2008, 20], [2011, 100], [2016, 400], [2019, 2000], [2025, 5000]],
};

// ---------- Macro economy (national recessions + local noise) ----------
export const ECONOMY = {
  recessions: [[1990.5, 1991.3], [2001.2, 2001.9], [2007.95, 2009.5], [2020.15, 2020.45]],
  growthBase: 1.0,
};

// ---------- Map unlock stages (the map pulls out) ----------
// half-size of the unlocked square around map center
export const UNLOCK_STAGES = [[1984, 26], [1988, 36], [1992, 48], [1997, 60], [2003, 70], [2010, 80]];

// ---------- Historical timeline (news, era shifts) ----------
// kind: 'era' (auto-pause modal), 'news' (ticker), 'quake'/'fire'/'flood'/'heat'/'psps' (scripted disaster)
export const TIMELINE = [
  { y: 1984.0, kind: 'era', title: 'Divestiture Day', text: 'Ma Bell is broken up. You run a small independent telco in a growing Southern California suburb. Keep the phones ringing. Everyone who wants a line must get one.' },
  { y: 1984.4, kind: 'news', text: 'A local teenager has started a BBS called "The Rusty Modem." Tie up the line all night, why don\'t you.' },
  { y: 1986.0, kind: 'news', text: 'Digital switches now available. Rows of clacking relays could become a single quiet cabinet.' },
  { y: 1986.4, kind: 'news', text: 'A cellular carrier is putting up AMPS towers. They will need T1 backhaul from someone…' },
  { y: 1987.75, kind: 'quake', mag: 5.9, text: 'Earthquake! A 5.9 shakes the valley before dawn.' },
  { y: 1988.0, kind: 'news', text: 'ISDN offered to businesses. Integrated Services Digital Network. It Still Does Nothing (except hold over offices for a decade).' },
  { y: 1990.0, kind: 'era', title: 'Price Caps Arrive', text: 'The state replaces rate-of-return with price caps. Building plant no longer automatically raises your allowed revenue. Efficiency matters now.' },
  { y: 1991.0, kind: 'era', title: 'America Goes Online', text: 'Online services are booming. Modems everywhere want lines that stay up for hours. You can now build modem banks and sell dial-up yourself, or sell trunks to the local ISPs.' },
  { y: 1992.5, kind: 'quake', mag: 6.4, text: 'A desert earthquake rolls through. Poles sway.' },
  { y: 1993.0, kind: 'era', title: 'R&D: Twisted Pair', text: 'Engineers think copper has room above 3.4 kHz. Fund DSL research now for an earlier launch and cheaper ports later.' },
  { y: 1994.05, kind: 'quake', mag: 6.7, text: 'MAJOR EARTHQUAKE. A 6.7 strikes along the valley fault. Check every cabinet and pole.' },
  { y: 1995.0, kind: 'era', title: 'VP of Network Architecture', text: 'You\'ve been promoted. Set the rules your crews build by: trenching, load coils, auto-cabinets, auto-COs and auto-upgrades.' },
  { y: 1996.1, kind: 'era', title: 'Telecom Act of 1996', text: 'Local-Loop Unbundling. You keep the lines, but now you have to share them… "or else," say the Men in Black. Competitors will lease loops and rent cage space in your COs.' },
  { y: 1996.9, kind: 'era', title: 'Flat-Rate Dial-Up', text: 'Unlimited internet for $19.95 a month. Holding times explode. Your switches and trunks are about to find out what "busy hour" means.' },
  { y: 1997.9, kind: 'flood', text: 'El Niño storms bring flooding to the wash. Water finds every splice.' },
  { y: 1998.5, kind: 'era', title: 'DSL Ready', text: 'Digital Subscriber Line: copper cables have so much space above 3.4 kHz… right? Install DSLAM ports at COs and powered cabinets. Loops must be short and coil-free.' },
  { y: 1999.0, kind: 'era', title: 'DOCSIS Arrives', text: 'The cable company figured out how to send internet over cable lines. They\'re offering always-on broadband. Upgrade to DSL to keep up, or get left behind.' },
  { y: 2000.6, kind: 'heat', text: 'California electricity crisis: rolling blackouts. Powered cabinets are on battery.' },
  { y: 2001.0, kind: 'era', title: 'Fiber to the Premises', text: 'BPON is here: 622 Mbit/s, splitter-shared. The Best PON, if you will. Unlimited upgradability; the bondholders might not be happy about this one though.' },
  { y: 2003.5, kind: 'era', title: 'Fiber Exempt from Unbundling', text: 'Regulators rule that new fiber-to-the-home is yours alone. Line sharing on copper is winding down.' },
  { y: 2003.8, kind: 'fire', text: 'Santa Ana winds and a red flag warning. Wildfire races down the hills.' },
  { y: 2004.0, kind: 'news', text: 'Voice over IP startups are selling calling plans over broadband. Your long-distance revenue will feel it.' },
  { y: 2005.5, kind: 'era', title: 'FTTN and Competition', text: 'The state decides whether fiber-to-the-node copper must be shared with competitors.' },
  { y: 2007.0, kind: 'era', title: 'The Smartphone', text: 'From now on you fight for every customer. Churn is a fact of life if they don\'t get the speeds or reliability they need.' },
  { y: 2007.8, kind: 'fire', text: 'Firestorm. Red flag warnings across the county.' },
  { y: 2008.0, kind: 'news', text: 'GPON: 2,488 Mbit/s, splitter-shared. OK, there\'s a Greater PON… DOCSIS 3.0 lands at the cable co.' },
  { y: 2011.0, kind: 'news', text: '4G LTE is all data. Cell towers want fiber backhaul.' },
  { y: 2016.0, kind: 'news', text: 'Earthquake early warning (ShakeAlert) is looking for sensor hosts. COs make great sensor sites.' },
  { y: 2017.0, kind: 'news', text: 'XGS-PON: 10,000 Mbit/s symmetrical. X Fast, X Furious PON, both ways.' },
  { y: 2019.0, kind: 'era', title: 'Public Safety Power Shutoffs', text: 'PSPS: The power company is turning off power to not burn the mountains. Hope you bought batteries.' },
  { y: 2019.5, kind: 'quake', mag: 6.4, text: 'Earthquake in the high desert. A rolling 6.4.' },
  { y: 2020.2, kind: 'era', title: 'Work From Home', text: 'WFH: Welp, Fiber Here now! Data traffic jumps from offices to homes, all day long.' },
  { y: 2021.0, kind: 'news', text: 'NG-PON2: 40,000 Mbit/s. A Greater PON so good, they made it New and Improved, and a Sequel! Also: 5G fixed wireless is courting your broadband customers.' },
  { y: 2023.1, kind: 'flood', text: 'Atmospheric river. The wash runs high.' },
  { y: 2025.0, kind: 'era', title: 'The Final Year', text: 'Survive 2025 and your score is how much data your network moves, multiplied by how reliably it moved it.' },
];

// ---------- Glossary: one sentence each, no jargon overload ----------
export const GLOSSARY = {
  'Central Office': 'The building where every phone line in the area meets the switch.',
  'Load Coils': 'Extend reach by blocking high-frequency noise.',
  'DSL': 'Digital Subscriber Line: copper cables have so much space above 3.4 kHz… right?',
  'FTTP': 'Fiber to the Premises: unlimited upgradability for all your internet needs. The bondholders might not be happy about this one though.',
  'FTTN': 'Fiber to the Node/Cabinet: maximize copper for all its worth. After all, a fiber cable in the cabinet is worth two in the home.',
  'T1': '1.5 Mbit/s. Well, actually, it\'s just 24 single lines in a trenchcoat.',
  'T3': '45 Mbit/s. Ok this is getting out of hand, now there are 672 of them.',
  'BPON': '622 Mbit/s, splitter-shared. Broadband Passive Optical Network. The Best PON, if you will.',
  'GPON': '2,488 Mbit/s, splitter-shared. Gigabit Passive Optical Network. OK, there\'s a Greater PON…',
  'XGS-PON': '10,000 Mbit/s, splitter-shared. 10-Gigabit Symmetrical PON. X Fast, X Furious PON, both ways.',
  'NG-PON2': '40,000 Mbit/s, splitter-shared. Next-Generation PON. A Greater PON so good, they made it New and Improved, and a Sequel!',
  'Meet-Me Room': 'Phone and Internet exchange point. Meet me at our spot, got some memes I want to show you…',
  'LLU': 'Local-Loop Unbundling. You get to keep the lines, but now you have to share them… "or else," say the Men in Black.',
  'DOCSIS': 'Data Over Cable Service Interface Specification. Someone figured out how to send internet over cable lines. We\'re gonna need a bigger internet pipe…',
  'PSPS': 'Public Safety Power Shutoff. The power company is turning off power to not burn the mountains. Hope you bought batteries.',
  'ISDN': 'Integrated Services Digital Network. It Still Does Nothing. (A dead end that holds over offices for a long time.)',
  'WFH': 'Work From Home. Welp, Fiber Here now! (Data spikes move from offices to homes.)',
  'Busy Hour': 'The single busiest hour of the day: build for it, or callers hear busy signals.',
  'Erlang': 'One phone circuit busy for one hour. Traffic engineers count in these.',
  'Cross-Connect Cabinet': 'A passive box where feeder cable meets neighborhood cable. Extends reach without power.',
  'Digital Loop Carrier': 'A powered cabinet that digitizes lines close to homes, so the loop starts fresh.',
  'Modem Bank': 'Racks of modems in your CO that answer dial-up calls for your own ISP.',
  'Backhaul': 'The big pipe from a neighborhood (or cell tower) back to the network core.',
  'Rate-of-Return': 'Regulators let you earn a fixed return on what you build, so building pays.',
  'Price Cap': 'Regulators cap your prices instead of your profits, so efficiency pays.',
  'Universal Service': 'Everyone who wants a line must get one. Unserved homes become complaints.',
  'USF': 'Universal Service Fund: subsidy for serving costly rural lines—if you actually upgrade them.',
  'Undergrounding': 'Bury the cable: expensive up front, but fire, wind and age mostly leave it alone.',
  'Rip and Replace': 'Build the new network beside the old one, cut customers over, then retire the old plant.',
  'Churn': 'Customers leaving for a competitor. They are fickle.',
  'ShakeAlert': 'Earthquake early warning: host sensors and get seconds of warning (and goodwill).',
};

// ---------- Hazards ----------
export const HAZARD = { FAULT: 1, FIRE: 2, FLOOD: 4 };
export const TERRAIN = { FLAT: 0, HILL: 1, WASH: 2, PARK: 3 };
export const ROAD = { NONE: 0, LOCAL: 1, ARTERIAL: 2, FREEWAY: 3 };
export const ZONE = { NONE: 0, RES: 1, COM: 2, RURAL: 3 };

// ---------- Map geometry shared by mapgen and the renderer (world units, 1 tile = 1) ----------
// The concrete flood channel is drawn along M.washLine; every tile the drawn band touches is WASH terrain,
// so no lot, tree or ordinary street sits on its walls. Half-widths from the centreline:
// lip (outer edge of the concrete apron), bank (top of the sloped wall), foot (bottom of the wall), water.
export const CHANNEL = { lip: 1.3, bank: 1.08, foot: 0.55, water: 0.2, bankH: 0.035, floorH: -0.36,
  dipFloorH: -1.22, dipRun: 6 };   // near the freeway the floor dips to dipFloorH (culvert under the cut)
export const FREEWAY = { surfaceH: -0.85, deckT: 0.16, wallH: 0.15 }; // sunken lanes; overpass deck thickness; sound wall

// ---------- Layers (map overlays) ----------
export const LAYERS = [
  { id: 'none',    label: 'Normal',        key: '1' },
  { id: 'copper',  label: 'Copper',        key: '2' },
  { id: 'fiber',   label: 'Fiber/Backhaul', key: '3' },
  { id: 'power',   label: 'Power/Battery', key: '4' },
  { id: 'sat',     label: 'Satisfaction',  key: '5' },
  { id: 'traffic', label: 'Traffic Load',  key: '6' },
  { id: 'hazard',  label: 'Hazards',       key: '7' },
];

// ---------- Network rules (automation) ----------
export const RULE_DEFS = [
  { key: 'buildStyle', label: 'New cable', options: ['aerial', 'underground'], def: 'aerial', unlock: 1984, tip: 'Aerial is cheap; underground shrugs off fire, wind and age.' },
  { key: 'autoConnect', label: 'Crews wire new customers', options: ['off', 'auto'], def: 'off', unlock: 1984, tip: 'Off: you wire homes yourself with the Wire tool (base price). Auto: engineering orders the street cable and drops for every home that asks for service (+30% overhead).' },
  { key: 'autoPorts', label: 'Add CO port shelves', options: ['alert', 'auto', 'off'], def: 'alert', unlock: 1984, tip: 'When a switch runs out of line ports.' },
  { key: 'autoTrunks', label: 'Add trunk/backhaul capacity', options: ['alert', 'auto', 'off'], def: 'alert', unlock: 1988, tip: 'When a link blocks calls or saturates.' },
  { key: 'allowCoils', label: 'Load coils on long loops', options: ['no', 'yes'], def: 'no', unlock: 1984, tip: 'Extend reach by blocking high-frequency noise.' },
  { key: 'longLoops', label: 'When loops are too long', options: ['alert', 'auto-cabinet', 'off'], def: 'alert', unlock: 1995, tip: 'Engineers can place cabinets for you.' },
  { key: 'newCO', label: 'Unserved neighborhoods', options: ['alert', 'auto-co', 'off'], def: 'alert', unlock: 1995, tip: 'Engineers can site and build new Central Offices.' },
  { key: 'autoBatteries', label: 'Keep 8h batteries in powered cabinets', options: ['off', 'auto'], def: 'off', unlock: 1995, tip: 'Grid outages will happen. Batteries are cheap insurance.' },
  { key: 'autoCutover', label: 'Cut customers over to new fiber', options: ['auto', 'manual'], def: 'auto', unlock: 2001, tip: 'Move customers to fiber as soon as it is lit, then retire copper.' },
  { key: 'autoFttp', label: 'Auto-upgrade FTTN to FTTP when copper maint. exceeds', options: ['off', '$2k/mo', '$5k/mo', '$10k/mo'], def: 'off', unlock: 2008, tip: 'Rip and replace once copper becomes more trouble than it\'s worth.' },
];

export const PALETTE = {
  call: 0xffe36e,      // voice call dots (warm yellow)
  dial: 0x4fa3ff,      // dial-up triangles (blue)
  dataLo: 0x8a2be2,    // broadband diamonds gradient low → high
  dataHi: 0xff2bd6,
  copper: 0xd9822b,
  fiber: 0x35e0ff,
  aerial: 0x333333,
  good: 0x3ecf6a, warn: 0xffc93c, bad: 0xff4a4a,
  // colorblind-safe alternates (Okabe-Ito)
  cb: { call: 0xf0e442, dial: 0x0072b2, dataLo: 0x56b4e9, dataHi: 0xe69f00, good: 0x009e73, warn: 0xf0e442, bad: 0xd55e00 },
};

// ---------- Routing, power grid, service-area tracts and local ISPs (sim-routing) ----------
// Power company feeds: new powered streets connect back to the grid along the streets.
// Costs are path weights per road tile (feeder lines prefer the arterials).
// costSpan: a power-line span over the freeway or the wash, up to spanMax tiles (power only, never our
// cable); outsideMult: ties outside the unlocked area cost more (feeds stay in town unless a road only
// reaches the map edge).
export const POWER_GRID = { costArterial: 2, costLocal: 3, costCrossing: 2, costSpan: 6, spanMax: 5, outsideMult: 2 };
// Loop length along the real cable: the drop from the pole/pedestal to the house (kft); street
// distance fields cached per source tile (LRU size); cable trees refresh every `cableBatch` new tiles.
export const LOOP = { dropKft: 0.1, cacheFields: 96, cableBatch: 48 };
// Hand-wired routes (wire {route}): limits per job.
export const ROUTE = { maxWaypoints: 400, maxTiles: 900, maxHomes: 60 };
// Service areas by tract (superblocks between arterials): engineering cost to add one.
export const TRACTS = { addCost: 0 };
// Local ISPs (1991+): rival dial-up calls terminate on their PRI lines in the downtown corridor.
// count: ISPs in business by year. Lines are PRI B-channels (23 per PRI) sized for the busy-hour
// Erlangs × headroom + spare; they take CO line ports and pay PRICES.rivalTrunkPerCh per channel.
// When their modem traffic outgrows their own leased lines (ownMbps) they order backhaul from their
// building to the serving CO (T1s, then OC-3); we earn backhaulPerT1 per T1 or backhaulFiber per fiber unit.
export const ISPS = {
  year: 1991,
  count: [[1991, 2], [1995, 5], [1998, 7], [2002, 4], [2008, 2], [2015, 1]],
  priChannels: 23, headroom: 1.25, spare: 8,
  ownMbps: 0.6, orderAt: 0.85,
  backhaulPerT1: 380, backhaulFiber: 1600,
  names: ['Valley.net', 'SoCal Online', 'Inland Dial-Up', 'PacificNet', 'Orange Grove Online', 'Desert Modem Co.', 'NetZone', 'Mission Internet', 'Arroyo Access', 'Citrus.com'],
};
