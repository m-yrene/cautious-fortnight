// Headless sim runner for balancing: node tools/headless.mjs [years] [seed] [bot]
import { createSim } from '../src/sim/index.js';
const years = +(process.argv[2] || 3), seed = process.argv[3] || 'party-line', bot = process.argv[4] || 'none';
const S = createSim();
const t0 = Date.now();
S.newGame({ seed });
const G = S.state;
G.time.paused = false; G.time.speed = 1;
let alerts = 0;
S.on('alert', a => { alerts++; if (process.env.V) console.log('  ALERT', a.title); });
S.on('autopause', () => { G.time.paused = false; });
const end = 1984 + years;
let lastY = 0;
let steps = 0;
while (G.time.year < end && !G.over) {
  // auto-resolve alerts with first choice (bot) or ok
  while (G.alerts.length) { const a = G.alerts[0]; const c = bot === 'fix' ? (a.choices.find(c => c.action) || a.choices.find(c => c.key==='decree') || a.choices.find(c=>c.key==='tower_build') || a.choices.find(c=>c.key==='isp_on') || a.choices[0]) : a.choices[a.choices.length-1]; S.act('alert', { id: a.id, choice: c.key }); }
  G.time.paused = false;
  S.stepOnce(); steps++;
  if (Math.floor(G.time.year) !== lastY) {
    lastY = Math.floor(G.time.year);
    const s = S.summary();
    console.log(lastY, 'cash', (s.cash/1e6).toFixed(2)+'M', 'debt', (s.debt/1e6).toFixed(1), 'rev', (s.revMo/1e3).toFixed(0)+'k', 'cost', (s.costMo/1e3).toFixed(0)+'k',
      'lines', s.lines, 'wait', s.waiting, 'bb', s.bbSubs, 'avail', s.availText, 'mAv', (s.monthAvail*100).toFixed(2), s.grade, 'cmpl', s.complaintIndex.toFixed(1), 'bldg', G.buildings.length, 'nodes', G.nodes.length, s.regime, 'TB', s.dataTB.toFixed(1));
  }
}
console.log('steps', steps, 'ms', Date.now() - t0, 'alerts', alerts, 'ms/step', ((Date.now()-t0)/steps).toFixed(2));
console.log(JSON.stringify(G.fin.lastMonth && G.fin.lastMonth.rev), JSON.stringify(G.fin.lastMonth && G.fin.lastMonth.cost));
console.log('save size KB', (S.save().length/1024).toFixed(0));
