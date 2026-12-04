// Cards for the Route Cable tool (live readout of sim.estimate('wireRoute')) and the Service Area tool
// (chooser for a tract beyond reach: the options sim.estimate('addTract') offers). DOM only: they show
// what the sim returned and hand the chosen action back to the tool.
import { h, icon, setText, setTone, syncList, money } from './dom.js';

const BD = [['cable', 'Cable on power poles'], ['poles', 'Own poles'], ['trench', 'Trench'], ['drops', 'Drops']];
const MAX_ROWS = 10, MAX_LABELS = 60;

// ---------- Route Cable readout ----------
export function createRouteCard(ui, on) {
  const { sim, renderer } = ui;
  const status = h('p.rc-msg');
  const rows = h('dl.rows.rc-rows');
  const cost = h('div.rc-cost');
  const bd = h('dl.rows.rc-bd');
  const loopHead = h('div.rc-lh');
  const loops = h('div.rc-loops');
  const more = h('div.rc-more');
  const bBuild = h('button.btn.btn-primary.btn-small', { onclick: () => on.build() }, icon('check'), 'Build', h('kbd', { text: 'Enter' }));
  const bUndo = h('button.btn.btn-small', { onclick: () => on.undo() }, 'Undo point', h('kbd', { text: 'Bksp' }));
  const bClear = h('button.btn.btn-small.btn-ghost', { onclick: () => on.clear() }, 'Clear', h('kbd', { text: 'Esc' }));
  const el = h('aside.route-card.panel', { 'aria-label': 'Route Cable', 'aria-live': 'polite' },
    h('div.panel-head', icon('route'), h('h2', { text: 'Route Cable' }), h('button.icon-btn', { 'aria-label': 'Close tool', tip: 'Close the tool', onclick: () => on.close() }, icon('close'))),
    h('div.rc-body', status, h('div.rc-money', cost, bd), rows, loopHead, loops, more, h('div.btn-row.rc-btns', bBuild, bUndo, bClear)));
  el.hidden = true;
  ui.layer.appendChild(el);
  // loop length labels over the homes on the map
  const labels = h('div.rc-labels');
  ui.layer.appendChild(labels);
  let marks = []; // [{b, el}]

  function setMarks(list) {
    const want = list.slice(0, MAX_LABELS);
    syncList(labels, want, () => h('span.rc-lab'), (e, l) => {
      setText(e, l.kft.toFixed(1));
      e.className = 'rc-lab ' + (!l.dialTone ? 'no' : !l.ok ? 'bad' : l.coiled ? 'coil' : 'ok');
    });
    marks = want.map((l, i) => ({ b: sim.bById ? sim.bById.get(l.id) : null, el: labels.children[i] }));
  }

  function show(est, n, busy) {
    el.hidden = false;
    const e = est || null;
    bUndo.disabled = !n; bClear.disabled = !n;
    bBuild.disabled = !(e && e.ok) || busy;
    if (!n || !e) {
      status.replaceChildren('Click ', h('b', { text: 'your street cable, a CO or a cabinet' }), ' to start, then click (or drag) along the streets toward the homes. Every home beside the route gets a drop.');
      setTone(status, '');
      rows.hidden = bd.hidden = loopHead.hidden = loops.hidden = more.hidden = true;
      setText(cost, ''); cost.hidden = true;
      setMarks([]);
      return;
    }
    setText(status, e.msg || (e.ok ? 'Ready to build' : 'Can\'t build this route'));
    setTone(status, e.ok ? 'good' : 'bad');
    cost.hidden = false;
    setText(cost, e.ok ? money(e.cost) : '—');
    setTone(cost, e.ok ? '' : 'bad');
    const B = e.breakdown || {};
    const bdRows = BD.filter(([k]) => B[k] > 0).map(([k, l]) => [l, money(B[k])]);
    bd.hidden = !e.ok || !bdRows.length;
    syncList(bd, bdRows, () => h('div.row', h('dt'), h('dd')), (r, [a, b]) => { setText(r.children[0], a); setText(r.children[1], b); });
    const tiles = e.tiles ? e.tiles.length : 0, homes = e.homes ? e.homes.length : 0;
    const rr = [
      ['Waypoints', String(n)],
      ['Route length', e.path && e.path.length ? `${e.path.length} tiles` : '—'],
      ['New street cable', `${(e.lenKft || 0).toFixed(2)} kft (${tiles} tile${tiles === 1 ? '' : 's'})`],
      ['Homes getting a drop', String(homes)],
    ];
    rows.hidden = false;
    syncList(rows, rr, () => h('div.row', h('dt'), h('dd')), (r, [a, b]) => { setText(r.children[0], a); setText(r.children[1], b); });
    // per-home loops, longest first (the ones that matter)
    const L = [...(e.loops || [])].sort((a, b) => b.kft - a.kft);
    setMarks(L);
    loopHead.hidden = loops.hidden = !L.length;
    const bad = L.filter(l => l.dialTone && !l.ok).length, none = L.filter(l => !l.dialTone).length, coil = L.filter(l => l.coiled).length;
    setText(loopHead, `Loop to the switch (kft) vs reach${bad ? ` · ${bad} noisy` : ''}${coil ? ` · ${coil} on load coils` : ''}${none ? ` · ${none} too far, skipped` : ''}`);
    setTone(loopHead, none || bad ? 'bad' : '');
    syncList(loops, L.slice(0, MAX_ROWS), () => h('div.rc-loop', h('span.rl-k'), h('span.rl-bar', h('span'), h('i')), h('span.rl-f')), (r, l) => {
      setText(r.children[0], `${l.est ? '≈' : ''}${l.kft.toFixed(1)} / ${l.reachKft}`);
      const f = Math.min(1.4, l.kft / Math.max(0.1, l.reachKft));
      r.children[1].firstChild.style.width = (f / 1.4 * 100).toFixed(1) + '%';
      r.children[1].lastChild.style.left = (1 / 1.4 * 100).toFixed(1) + '%';
      const tone = !l.dialTone ? 'bad' : !l.ok ? 'bad' : l.coiled ? 'warn' : 'good';
      r.className = 'rc-loop t-' + tone;
      setText(r.children[2], !l.dialTone ? 'no dial tone: skipped' : !l.ok ? 'beyond reach: noisy' : l.coiled ? 'needs load coils' : 'ok');
      const b = sim.bById ? sim.bById.get(l.id) : null;
      r.dataset.tip = `${b && b.biz ? 'Business' : 'Home'} at ${b ? b.x + ', ' + b.y : '?'}: ${l.kft.toFixed(2)} kft along the cable to the switch; reach ${l.reachKft} kft.${l.est ? '\nPart of the path is not cable yet: estimated along the streets.' : ''}`;
    });
    more.hidden = L.length <= MAX_ROWS;
    setText(more, `+ ${L.length - MAX_ROWS} more home${L.length - MAX_ROWS > 1 ? 's' : ''} (labels on the map)`);
  }
  function hide() { el.hidden = true; setMarks([]); }
  // place the map labels (once per frame)
  function frame() {
    if (el.hidden || !marks.length) { labels.hidden = true; return; }
    labels.hidden = false;
    for (const m of marks) {
      const b = m.b;
      if (!b || !m.el) continue;
      const f = b.foot || 1, wx = b.x + f / 2, wz = b.y + f / 2;
      let p = null;
      try { p = renderer.worldToScreen ? renderer.worldToScreen(wx, (renderer.groundH ? renderer.groundH(wx, wz) : 0) + 0.9, wz) : null; } catch (e) { p = null; }
      if (p && Number.isFinite(p.x)) { m.el.hidden = false; m.el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -100%)`; } else m.el.hidden = true;
    }
  }
  return { el, show, hide, frame, get open() { return !el.hidden; } };
}

// ---------- Service Area: chooser for a tract beyond reach ----------
export function createTractChooser(ui) {
  const title = h('h2');
  const msg = h('p.tc-msg');
  const info = h('dl.rows');
  const opts = h('div.actions.tc-opts');
  const el = h('div.tract-card.panel', { role: 'dialog', 'aria-label': 'Extend the service area' },
    h('div.panel-head', icon('tract'), title, h('button.icon-btn', { 'aria-label': 'Close', tip: 'Close (Esc)', onclick: () => close() }, icon('close'))),
    h('div.tc-body', msg, info, h('div.tc-lab', { text: 'How do you want to reach it?' }), opts,
      h('div.btn-row.right', h('button.btn.btn-small.btn-ghost', { onclick: () => close() }, 'Cancel'))));
  el.hidden = true;
  ui.layer.appendChild(el);

  // est: sim.estimate('addTract') result with options; pick(option) runs the chosen one
  function open(est, node, cx, cy, pick) {
    const t = est.tract || {};
    setText(title, `Tract ${t.id != null ? t.id : ''} · ${node.name}`);
    setText(msg, est.msg || 'Beyond reach');
    const rows = [['Buildings', `${t.homes || 0} (${t.units || 0} units)`], ['Worst loop', `${(t.worstKft || 0).toFixed(1)} kft`, t.worstKft > t.reachKft ? 'bad' : ''], [`${node.name} reaches`, `${t.reachKft || 0} kft`]];
    if (t.unreachable) rows.push(['Lots no street reaches', String(t.unreachable), 'warn']);
    syncList(info, rows, () => h('div.row', h('dt'), h('dd')), (r, [a, b, tone]) => { setText(r.children[0], a); setText(r.children[1], b); setTone(r.children[1], tone || ''); });
    opts.replaceChildren(...(est.options || []).map(o => {
      const enabled = o.kind === 'cabinetHand' || o.enabled !== false;
      const note = !enabled ? (o.why || 'Not available') : o.kind === 'coils' ? 'Load coils extend voice reach but block DSL on those loops until a crew pulls them.' : o.kind === 'power' && o.covers === false ? 'Not enough on its own: you will still need a cabinet or coils.' : o.kind === 'cabinet' && o.site ? `${o.cabinet ? o.cabinet.toUpperCase() + ' ' : ''}at ${o.site[0]}, ${o.site[1]}; serves just this tract.` : o.kind === 'cabinetHand' ? 'Pick the spot inside the tract with the cabinet tool.' : '';
      const b = h('button.act.tc-opt' + (enabled ? '' : '.dis'), { 'aria-disabled': enabled ? 'false' : 'true' },
        h('span.tc-ol', h('span.act-lab', { text: o.label }), note ? h('span.tc-note', { text: note }) : null),
        h('span.act-cost', { text: o.cost ? money(o.cost) : o.kind === 'cabinetHand' ? '' : 'free' }));
      if (o.kind === 'coils') b.classList.add('warnopt');
      b.addEventListener('click', () => { if (!enabled) return; close(); pick(o); });
      return b;
    }));
    el.hidden = false;
    const lr = ui.layer.getBoundingClientRect();
    const w = el.offsetWidth, hh = el.offsetHeight;
    let x = cx - lr.left + 16, y = cy - lr.top - 20;
    if (x + w > lr.width - 8) x = cx - lr.left - w - 16;
    y = Math.max(60, Math.min(lr.height - hh - 8, y));
    el.style.left = Math.max(8, x) + 'px'; el.style.top = y + 'px';
    const first = opts.querySelector('.act:not(.dis)');
    if (first) setTimeout(() => first.focus(), 20);
  }
  function close() { el.hidden = true; }
  return { el, open, close, get isOpen() { return !el.hidden; } };
}
