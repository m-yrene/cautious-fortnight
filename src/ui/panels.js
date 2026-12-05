// Side sheets (one at a time): Company, Rules, Reports, Finance, Glossary, Settings, How to Play.
import { h, icon, setText, setTone, syncList, money, titleCase, glossText, fmtNum, speedSteps } from './dom.js';
import { GLOSSARY, GRADES } from '../config.js';
import { createBlock } from './inspector.js';
import { drawLineChart, drawSparkBars } from './charts.js';

const TITLES = { company: 'Company', rules: 'VP of Network Architecture', reports: 'Reports', finance: 'Finance', glossary: 'Glossary', settings: 'Settings', help: 'How to Play' };

export function createPanels(ui) {
  const title = h('h2.sheet-title');
  const body = h('div.panel-body.sheet-body');
  const closeBtn = h('button.icon-btn', { tip: 'Close (Esc)', 'aria-label': 'Close', onclick: () => close() }, icon('close'));
  const el = h('section.sheet.panel', { role: 'dialog', 'aria-label': 'Panel' },
    h('div.panel-head', title, closeBtn), body);
  el.hidden = true;
  ui.layer.appendChild(el);
  let id = null, view = null, t = 0;

  function open(pid) {
    id = pid; t = 0;
    setText(title, TITLES[pid] || pid);
    el.dataset.panel = pid;
    view = BUILD[pid](ui);
    body.replaceChildren(view.el);
    body.scrollTop = 0;
    el.hidden = false;
    if (view.update) view.update();
    if (ui.panelChanged) ui.panelChanged();
  }
  // the one way a sheet closes (X, Esc, HUD button, menus, new game): the UI is told every time
  function close() {
    const was = id;
    id = null; view = null; el.hidden = true; body.replaceChildren();
    if (was && ui.panelChanged) ui.panelChanged();
  }
  return {
    el, open, close,
    focus() { if (!el.hidden) closeBtn.focus({ preventScroll: true }); },
    get id() { return id; },
    toggle(pid) { if (id === pid) close(); else open(pid); },
    refresh() { if (view && view.update) view.update(); },
    month() { if (view && view.month) view.month(); },
    frame(dt) { if (!view || !view.update) return; t += dt; if (t > (view.rate || 1)) { t = 0; view.update(); } },
  };
}

// ---------- Company ----------
function company(ui) {
  const { sim } = ui;
  const wrap = h('div.company');
  function update() {
    const v = sim.companyView();
    const secs = v.sections || [];
    syncList(wrap, secs, () => {
      const blk = createBlock(ui, { after: update });
      const head = h('h3.sec-title');
      const bd = h('div.breakdown');
      const s = h('section.sec', head, blk.el, bd);
      s._blk = blk; s._bd = bd;
      return s;
    }, (s, sec) => {
      setText(s.firstChild, sec.title);
      s._blk.update(sec);
      if (sec.breakdown) renderBreakdown(s._bd, sec.breakdown); else s._bd.replaceChildren();
    });
  }
  return { el: wrap, update, rate: 1 };
}
function renderBreakdown(el, bd) {
  const col = (label, obj, tone) => {
    const items = Object.entries(obj || {}).filter(([, v]) => Math.abs(v) >= 1).sort((a, b) => b[1] - a[1]);
    const total = items.reduce((a, [, v]) => a + v, 0);
    const max = Math.max(1, ...items.map(([, v]) => v));
    return h('div.bd-col', h('div.bd-head', h('span', { text: label }), h('span.mono', { text: money(total) })),
      items.length ? items.map(([k, v]) => h('div.bd-row', h('span.bd-k', { text: titleCase(k) }), h('span.bd-bar', h('span', { class: 'bd-fill ' + tone, style: { width: (v / max * 100).toFixed(1) + '%' } })), h('span.bd-v.mono', { text: money(v) })))
        : h('div.muted', { text: 'No data yet' }));
  };
  el.replaceChildren(h('h4.bd-title', { text: 'Last month, by category' }), h('div.bd-grid', col('Revenue', bd.rev, 'f-rev'), col('Costs', bd.cost, 'f-cost')));
}

// ---------- Rules ----------
function rules(ui) {
  const { sim } = ui;
  const list = h('div.rules');
  const intro = h('p.lede', { text: 'Set the rules your crews and engineers build by. Automation saves clicks; alerts keep you in charge.' });
  function update() {
    const rv = sim.rulesView();
    syncList(list, rv, () => {
      const seg = h('div.seg');
      const r = h('div.rule', h('div.rule-head', h('span.rule-lab'), h('span.rule-lock')), h('div.rule-tip'), seg);
      return r;
    }, (r, rule) => {
      setText(r.querySelector('.rule-lab'), rule.label);
      setText(r.querySelector('.rule-lock'), rule.unlocked ? '' : `unlocks in ${Math.floor(rule.unlockYear || 0)}`);
      setText(r.querySelector('.rule-tip'), rule.tip || '');
      r.classList.toggle('locked', !rule.unlocked);
      const seg = r.querySelector('.seg');
      syncList(seg, rule.options, () => {
        const b = h('button.seg-btn');
        b.addEventListener('click', () => { if (b.getAttribute('aria-disabled') === 'true') return; const res = sim.act('rule', { key: b._k, value: b._v }); ui.result(res); update(); });
        return b;
      }, (b, opt) => {
        b._k = rule.key; b._v = opt;
        setText(b, opt);
        b.disabled = false; b.setAttribute('aria-disabled', rule.unlocked ? 'false' : 'true');
        b.classList.toggle('on', rule.value === opt);
        b.setAttribute('aria-pressed', rule.value === opt ? 'true' : 'false');
      });
    });
  }
  return { el: h('div', intro, list), update, rate: 2 };
}

// ---------- Reports ----------
function reports(ui) {
  const { sim } = ui;
  const big = h('div.rep-big.mono'), grade = h('span.grade.big'), gname = h('div.rep-gname'), lastMo = h('div.rep-last');
  const ladder = h('div.ladder');
  for (const g of GRADES) ladder.append(h('div.rung', { 'data-g': g.label }, h('span.grade.g-' + g.label.replace('+', 'p'), { text: g.label }), h('span.rung-name', { text: g.name }), h('span.rung-min.mono', { text: g.min ? (g.min * 100).toFixed(g.min >= 0.9999 ? 3 : 1) + '%' : '<99%' }), h('span.rung-mult.mono', { text: '×' + g.mult })));
  const fail = h('div.barlist'), cmpl = h('div.barlist'), probs = h('div.problems');
  const cmpIdx = h('span.mono');
  const spark = h('canvas.spark', { width: 440, height: 90 });
  const sparkWrap = h('div.spark-wrap', spark);
  const el = h('div.reports',
    h('section.sec', h('h3.sec-title', { text: 'Reliability' }),
      h('div.rep-hero', h('div', h('div.lab', { text: 'All-time availability' }), big, lastMo), h('div.rep-grade', grade, gname)),
      ladder,
      h('p.blk-note', { text: 'Share of call attempts that connected. 99.9% wins, 99.99% earns a bonus, 99.999% is the legendary five nines.' })),
    h('section.sec', h('h3.sec-title', { text: 'Problems right now' }), h('p.blk-note', { text: 'Click one to fly there.' }), probs),
    h('section.sec', h('h3.sec-title', { text: 'Why calls failed (last month)' }), fail),
    h('section.sec', h('h3.sec-title', h('span', { text: 'Complaint causes · index ' }), cmpIdx, h('span', { text: ' / 10' })), cmpl),
    h('section.sec', h('h3.sec-title', { text: 'Availability by year' }), sparkWrap));
  function barList(container, items, tone) {
    const max = Math.max(1, ...items.map(i => i[1]));
    if (!items.length) { container.replaceChildren(h('div.muted', { text: 'Nothing to report. Nice.' })); container._empty = true; return; }
    if (container._empty) { container.replaceChildren(); container._empty = false; }
    syncList(container, items.slice(0, 8), () => h('div.bl-row', h('span.bl-k'), h('span.bl-bar', h('span.bl-fill')), h('span.bl-v.mono')), (r, [k, v]) => {
      setText(r.children[0], titleCase(String(k))); setText(r.children[2], v >= 10 || Number.isInteger(v) ? fmtNum(v) : v.toFixed(1));
      r.children[1].firstChild.style.width = (v / max * 100).toFixed(1) + '%';
      r.children[1].firstChild.className = 'bl-fill ' + tone;
    });
  }
  function update() {
    const r = sim.reportView();
    setText(big, r.availText);
    setText(grade, r.grade); grade.className = 'grade big g-' + r.grade.replace('+', 'p');
    setText(gname, r.gradeName);
    setText(lastMo, `Last month: ${(r.monthAvail * 100).toFixed(3)}%`);
    for (const rung of ladder.children) rung.classList.toggle('on', rung.dataset.g === r.grade);
    barList(fail, r.failCauses || [], 'f-cost');
    barList(cmpl, r.byCause || [], 'f-warn');
    setText(cmpIdx, (r.complaintIndex || 0).toFixed(1));
    setTone(cmpIdx, r.complaintIndex >= 10 ? 'bad' : r.complaintIndex >= 6 ? 'warn' : '');
    const ps = r.problems || [];
    if (!ps.length) { if (!probs._empty) { probs.replaceChildren(h('div.muted', { text: 'No problems detected.' })); probs._empty = true; } }
    else {
      if (probs._empty) { probs.replaceChildren(); probs._empty = false; }
      syncList(probs, ps, () => {
        const b = h('button.prob', h('span.sev'), h('span.prob-t'));
        b.addEventListener('click', () => { const p = b._p; if (!p) return; ui.focus(p.x, p.y, 1.4); if (p.id != null && p.type) ui.select({ type: p.type, id: p.id }); });
        return b;
      }, (b, p) => { b._p = p; b.children[0].className = 'sev s' + p.severity; setText(b.children[1], p.text); });
    }
    const years = r.years || [];
    sparkWrap.hidden = !years.length;
    if (years.length) drawSparkBars(spark, years.map(y => ({ label: String(y.y), v: y.avail })), ui.cb);
  }
  return { el, update, rate: 1 };
}

// ---------- Finance ----------
function finance(ui) {
  const { sim } = ui;
  const charts = [
    { title: 'Revenue vs. cost per month', fmt: money, series: [{ key: 'rev', label: 'Revenue' }, { key: 'cost', label: 'Cost', dash: true }] },
    { title: 'Cash & debt', fmt: money, series: [{ key: 'cash', label: 'Cash' }, { key: 'debt', label: 'Debt', dash: true }], zero: true },
    { title: 'Lines & broadband subscribers', fmt: v => Math.round(v).toLocaleString(), series: [{ key: 'lines', label: 'Phone lines' }, { key: 'bb', label: 'Broadband', dash: true }] },
    { title: 'Monthly availability (nines scale)', fmt: v => (v * 100).toFixed(3) + '%', series: [{ key: 'avail', label: 'Availability' }], ref: { v: 0.999, label: 'win line' }, avail: true },
  ];
  const empty = h('p.muted', { text: 'No history yet. Charts fill in as the months go by.' });
  const grid = h('div.fin-grid');
  for (const c of charts) {
    c.canvas = h('canvas.chart');
    c.legend = h('div.legend');
    c.when = h('span.chart-when.mono');
    c.canvas.addEventListener('pointermove', e => { const r = c.canvas.getBoundingClientRect(); c.hover = (e.clientX - r.left) / r.width; draw(c); });
    c.canvas.addEventListener('pointerleave', () => { c.hover = null; draw(c); });
    grid.append(h('figure.chart-card', h('figcaption.chart-head', h('span', { text: c.title }), c.when), c.legend, c.canvas));
  }
  let data = [];
  function draw(c) {
    const P = ui.chartColors();
    const idx = drawLineChart(c.canvas, data, c.series.map((s, i) => ({ ...s, color: P[i] })), { fmt: c.fmt, hover: c.hover, ref: c.ref, zero: c.zero, avail: c.avail, colors: P });
    const row = data[idx] || data[data.length - 1];
    if (!row) return;
    const y = row.y, yr = Math.floor(y), m = Math.min(11, Math.floor((y - yr) * 12));
    setText(c.when, ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m] + ' ' + yr);
    syncList(c.legend, c.series, () => h('span.lg', h('span.lg-sw'), h('span.lg-l'), h('span.lg-v.mono')), (el, s, i) => {
      el.children[0].className = 'lg-sw' + (s.dash ? ' dash' : '');
      el.children[0].style.setProperty('--c', P[i]);
      setText(el.children[1], s.label);
      setText(el.children[2], c.fmt(row[s.key] || 0));
    });
  }
  function update() {
    data = sim.financeHistory() || [];
    empty.hidden = data.length > 0;
    grid.hidden = data.length === 0;
    if (data.length) requestAnimationFrame(() => charts.forEach(draw));
  }
  return { el: h('div.finance', empty, grid), update, month: update, rate: 1e9 };
}

// ---------- Glossary ----------
function glossary() {
  const input = h('input.search', { type: 'search', placeholder: 'Search terms…', 'aria-label': 'Search glossary' });
  const list = h('dl.gloss');
  const keys = Object.keys(GLOSSARY).sort((a, b) => a.localeCompare(b));
  const items = keys.map(k => { const d = h('div.gl-item', h('dt', { text: k }), h('dd', { text: GLOSSARY[k] })); d._s = (k + ' ' + GLOSSARY[k]).toLowerCase(); return d; });
  list.append(...items);
  const none = h('p.muted', { text: 'No matching terms.' }); none.hidden = true;
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase(); let n = 0;
    for (const it of items) { const on = !q || it._s.includes(q); it.hidden = !on; if (on) n++; }
    none.hidden = n > 0;
  });
  setTimeout(() => input.focus(), 30);
  return { el: h('div', h('p.lede', { text: 'Every bit of telephone jargon, in one sentence.' }), input, list, none) };
}

// ---------- Settings ----------
function settings(ui) {
  const { sim } = ui;
  const rows = [];
  const seg = (label, key, opts, get, tip) => {
    const s = h('div.seg');
    for (const [val, lab] of opts) {
      const b = h('button.seg-btn', { text: lab, onclick: () => { sim.act('setting', { key, value: val }); update(); ui.applySettings(); } });
      b._v = val; s.append(b);
    }
    const r = h('div.set-row', h('div.set-lab', h('span', { text: label }), tip ? h('span.set-tip', { text: tip }) : null), s);
    rows.push(() => { const v = get(); for (const b of s.children) b.classList.toggle('on', b._v === v); });
    return r;
  };
  const S = () => sim.state.settings;
  const file = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } });
  file.addEventListener('change', () => { const f = file.files && file.files[0]; if (f) f.text().then(txt => ui.importSave(txt)); file.value = ''; });
  const el = h('div.settings',
    h('section.sec', h('h3.sec-title', { text: 'Display' }),
      seg('Time of day', 'timeOfDay', [['cycle', 'Cycle'], ['day', 'Day'], ['dusk', 'Dusk'], ['night', 'Night']], () => S().timeOfDay, 'Visuals only: the sim clock keeps running.'),
      seg('Colour-blind palette', 'colorblind', [[false, 'Off'], [true, 'On']], () => !!S().colorblind, 'Okabe-Ito colours for particles, layers and charts.'),
      seg('Graphics quality', 'quality', [['high', 'High'], ['low', 'Low']], () => S().quality)),
    h('section.sec', h('h3.sec-title', { text: 'Auto-pause on…' }),
      seg('Disasters', 'autopause.disaster', [[true, 'On'], [false, 'Off']], () => !!S().autopause.disaster),
      seg('Fines & regulator', 'autopause.fine', [[true, 'On'], [false, 'Off']], () => !!S().autopause.fine),
      seg('Busy signals', 'autopause.saturation', [[true, 'On'], [false, 'Off']], () => !!S().autopause.saturation)),
    h('section.sec', h('h3.sec-title', { text: 'Gameplay' }),
      seg('Historical disasters', 'historical', [[true, 'On'], [false, 'Off']], () => S().historical !== false, 'Scripted quakes, fires and floods from the real timeline.')),
    h('section.sec', h('h3.sec-title', { text: 'Saves' }),
      h('div.btn-row',
        h('button.btn', { onclick: () => ui.saveGame(true) }, icon('save'), 'Save now'),
        h('button.btn', { onclick: () => ui.exportSave() }, 'Export .json'),
        h('button.btn', { onclick: () => file.click() }, 'Import .json'), file),
      h('p.blk-note', { text: 'The game autosaves to this browser every in-game year.' })),
    h('section.sec', h('div.btn-row', h('button.btn.btn-danger', { onclick: () => ui.confirm('Back to the title screen?', 'Your current game is autosaved first.', 'Leave', () => { ui.saveGame(false); ui.showTitle(); }) }, 'New Game…'))));
  function update() { rows.forEach(f => f()); }
  return { el, update, rate: 2 };
}

// ---------- How to play ----------
export function howToPlay() {
  const li = (k, v) => h('li', h('b', { text: k }), ' ', glossText(v));
  return h('div.howto',
    h('section.sec', h('h3.sec-title', { text: 'The loop' }),
      h('ol.loop', li('Watch', 'the Busy Hour: evenings for homes, mid-morning for offices.'), li('Spot', 'overloads and complaints: red gauges, busy signals, the Satisfaction layer.'), li('Build', 'or upgrade: ports, cabinets, cable, switches.'), li('Pay', 'for it, keep the regulator happy, and repeat until 2026.'))),
    h('section.sec', h('h3.sec-title', { text: 'What moves on the wires' }),
      h('div.legend-shapes',
        h('span.shape', h('i.sh-dot'), 'Voice calls'),
        h('span.shape', h('i.sh-tri'), 'Dial-up'),
        h('span.shape', h('i.sh-dia'), 'Broadband'),
        h('span.shape', h('i.sh-dot.sh-red'), 'Blocked call'))),
    h('section.sec', h('h3.sec-title', { text: 'Controls' }),
      h('div.keys',
        ...[['Left-click', 'Select / use tool'], ['Left-drag', 'Pan (Inspect tool) · wire a street (Wire Homes)'], ['Right-drag', 'Pan'], ['Wheel', 'Zoom'], ['W A S D / arrows', 'Pan'], ['Q / E', 'Rotate'], ['R / F', 'Tilt'], ['Home', 'Reset camera'],
          ['Space', 'Pause / resume'], [speedSteps().map(st => st.key).join('  '), 'Speed ' + speedSteps().map(st => st.label).join(' ')], ['1 – 7', 'Map layers'], ['I', 'Inspect tool'], ['L', 'Wire Homes tool'], ['G', 'Glossary'], ['H', 'This help'], ['Esc', 'Cancel / close'], ['Ctrl+Shift+G', 'God mode (testing)']]
          .map(([k, v]) => h('div.key', h('kbd', { text: k }), h('span', { text: v }))))),
    h('section.sec', h('h3.sec-title', { text: 'Winning' }),
      h('p', glossText('Survive to 2026. Your score is the data your network moved, multiplied by reliability: 99.9% of calls connected to win, 99.99% for a bonus, 99.999% for S+. Keep complaints under 10 per 1,000 lines or the regulator comes calling.'))));
}

const BUILD = {
  company, rules, reports, finance, glossary, settings,
  help: (ui) => ({ el: h('div', h('section.sec.replay',
    h('div.replay-row', h('div', h('b', { text: 'Tutorial: wiring a home' }), h('div.blk-note', { text: 'Wire a house, watch the crew install it, then choose manual or automatic wiring.' })),
      h('button.btn.btn-small', { onclick: () => ui.replayTutorial() }, icon('wire'), 'Replay tutorial'))), howToPlay()) }),
};
