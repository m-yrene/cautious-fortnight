// Right-hand inspector (sim.inspect) and the reusable rows/bars/actions block used by panels.
import { h, icon, setText, setTone, syncList, money, termChip } from './dom.js';

// A block that renders {rows, bars, actions, terms, note} and updates in place.
export function createBlock(ui, opts = {}) {
  const note = h('p.blk-note'); note.hidden = true;
  const rows = h('dl.rows'), bars = h('div.bars'), actions = h('div.actions'), terms = h('div.chips');
  const el = h('div.blk', note, bars, rows, actions, terms);
  function update(d) {
    setText(note, d.note || ''); note.hidden = !d.note;
    syncList(rows, d.rows || [], () => h('div.row', h('dt'), h('dd')), (r, [label, value, tone]) => {
      setText(r.children[0], label); setText(r.children[1], value); setTone(r.children[1], tone || '');
    });
    syncList(bars, d.bars || [], () => h('div.bar', h('span.bar-lab'), h('span.bar-track', h('span.bar-fill')), h('span.bar-txt')), (b, it) => {
      setText(b.children[0], it.label); setText(b.children[2], it.text || '');
      const v = Math.max(0, Math.min(1, it.value || 0));
      b.children[1].firstChild.style.width = (v * 100).toFixed(1) + '%';
      setTone(b.children[1].firstChild, v >= 0.95 ? 'bad' : v >= 0.8 ? 'warn' : 'good');
    });
    syncList(actions, d.actions || [], () => {
      const b = h('button.act', h('span.act-lab'), h('span.act-cost'));
      b.addEventListener('click', () => { if (b._a && b._a.enabled) ui.runAction(b._a, opts.after); });
      return b;
    }, (b, a) => {
      b._a = a;
      setText(b.children[0], a.label);
      setText(b.children[1], a.cost ? money(a.cost) : '');
      b.classList.toggle('dis', !a.enabled);
      b.setAttribute('aria-disabled', a.enabled ? 'false' : 'true');
      const tip = a.enabled ? (a.tip || a.why || '') : (a.why || 'Not available');
      if (tip) b.dataset.tip = `${a.label}\n${a.enabled ? '' : 'Unavailable: '}${tip}`; else delete b.dataset.tip;
    });
    actions.hidden = !(d.actions && d.actions.length);
    const tk = (d.terms || []).join('|');
    if (terms._k !== tk) { terms._k = tk; terms.replaceChildren(...(d.terms || []).map(termChip)); }
    terms.hidden = !tk;
  }
  return { el, update };
}

export function createInspector(ui) {
  const { sim, renderer } = ui;
  const title = h('h2.insp-title'), sub = h('div.insp-sub');
  const btnGo = h('button.icon-btn', { tip: 'Go to', 'aria-label': 'Go to', onclick: () => { if (cur && cur.focus) ui.focus(cur.focus.x, cur.focus.y, 1.6); } }, icon('target'));
  const btnClose = h('button.icon-btn', { tip: 'Close (Esc)', 'aria-label': 'Close', onclick: () => ui.select(null) }, icon('close'));
  const extra = h('div.insp-extra');
  const bInterior = h('button.btn.btn-small', { onclick: () => sel && ui.openInterior(sel.id, cur ? cur.title : '') }, icon('eye'), 'View interior');
  const bResize = h('button.btn.btn-small', { tip: 'Drag a new rectangle on the map for this site\'s serving area.', onclick: () => ui.tools.setTool('rect') }, icon('rect'), 'Resize serving area');
  const bServer = h('button.btn.btn-small', { onclick: () => cur && cur.nodeId && ui.select({ type: 'node', id: cur.nodeId }) }, icon('co'), 'Serving site');
  extra.append(bInterior, bResize, bServer);
  const block = createBlock(ui, { after: () => refresh(true) });
  const el = h('aside.inspector.panel', { 'aria-label': 'Inspector' },
    h('div.panel-head', h('div.insp-heading', title, sub), btnGo, btnClose),
    h('div.panel-body', extra, block.el));
  el.hidden = true;
  ui.layer.appendChild(el);

  let sel = null, cur = null, t = 0;
  function open(s) {
    sel = s;
    if (!s) { el.hidden = true; cur = null; return; }
    el.hidden = false;
    refresh(true);
  }
  function refresh(force) {
    if (!sel) return;
    let d = null;
    try { d = sim.inspect(sel); } catch (e) { console.error(e); }
    if (!d) { ui.select(null); return; }
    cur = d;
    setText(title, d.title); setText(sub, d.subtitle || '');
    bInterior.hidden = !d.interior;
    let isArea = false;
    if (sel.type === 'node') { const n = sim.state.nodes.find(n => n.id === sel.id); isArea = !!n && (n.type === 'co' || n.type === 'cab'); }
    bResize.hidden = !isArea;
    bServer.hidden = !(sel.type === 'building' && d.nodeId);
    extra.hidden = bInterior.hidden && bResize.hidden && bServer.hidden;
    btnGo.hidden = !d.focus;
    block.update(d);
  }
  return {
    el, open, refresh,
    get sel() { return sel; },
    frame(dt) { if (!sel) return; t += dt; if (t > 0.5) { t = 0; refresh(); } },
  };
}
