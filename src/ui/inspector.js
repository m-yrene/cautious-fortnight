// Right-hand inspector (sim.inspect) and the reusable rows/bars/actions block used by panels.
import { h, icon, setText, setTone, syncList, money, fmtNum, termChip } from './dom.js';
import { crewInspect } from './crews.js';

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
      setTone(b.children[1].firstChild, it.tone || (v >= 0.95 ? 'bad' : v >= 0.8 ? 'warn' : 'good'));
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
  const { sim } = ui;
  const title = h('h2.insp-title'), sub = h('div.insp-sub');
  const btnGo = h('button.icon-btn', { tip: 'Go to', 'aria-label': 'Go to', onclick: () => { if (cur && cur.focus) ui.focus(cur.focus.x, cur.focus.y, 1.6); } }, icon('target'));
  const btnClose = h('button.icon-btn', { tip: 'Close (Esc)', 'aria-label': 'Close', onclick: () => ui.select(null) }, icon('close'));
  const extra = h('div.insp-extra');
  const bInterior = h('button.btn.btn-small', { onclick: () => sel && ui.openInterior(sel.id, cur ? cur.title : '') }, icon('eye'), 'View interior');
  const bExtend = h('button.btn.btn-small', { tip: 'Service Area tool: click blocks of homes (tracts) on the map to add them to this site\'s service area.', onclick: () => ui.tools.setTool('tract', true) }, icon('tract'), 'Extend service area');
  const bResize = h('button.btn.btn-small', { tip: 'Drag a new rectangle on the map for this site\'s serving area.', onclick: () => ui.tools.setTool('rect', true) }, icon('rect'), 'Resize rectangle');
  const bServer = h('button.btn.btn-small', { onclick: () => cur && cur.nodeId && ui.select({ type: 'node', id: cur.nodeId }) }, icon('co'), 'Serving site');
  extra.append(bInterior, bExtend, bResize, bServer);
  // tracts added to a CO's / cabinet's service area (besides its rectangle)
  const tractList = h('div.tract-list');
  const tractHead = h('div.tract-head');
  const tractBox = h('div.insp-tracts', tractHead, tractList);
  tractBox.hidden = true;
  let tractKey = '';
  function renderTracts(nodeId, ids) {
    const key = nodeId + ':' + ids.join(',');
    if (key === tractKey) return;
    tractKey = key;
    setText(tractHead, ids.length ? `Service area: rectangle + ${ids.length} tract${ids.length > 1 ? 's' : ''}` : 'Service area: rectangle only');
    tractList.replaceChildren(...ids.map(tid => {
      let info = null;
      try { info = sim.tractInfo ? sim.tractInfo(tid) : null; } catch (e) { info = null; }
      const r = info && info.rect;
      const go = h('button.tr-name', { tip: 'Show this tract', onclick: () => { if (r) { ui.focus((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, 1.2); try { ui.renderer.setPreview({ rect: r, ok: true }); setTimeout(() => { if (!ui.tools.tool || ui.tools.tool.tool === 'inspect') ui.renderer.setPreview(null); }, 1600); } catch (e) { /* ignore */ } } } },
        icon('target'), h('span', { text: `Tract ${tid}` }), h('span.tr-sub', { text: info ? `${fmtNum(info.homes)} bldg · ${fmtNum(info.units)} units` : '' }));
      const rm = h('button.icon-btn.tr-rm', { 'aria-label': `Remove tract ${tid}`, tip: 'Drop this tract from the service area', onclick: () => {
        const e = sim.estimate('removeTract', { id: nodeId, tract: tid });
        ui.confirm(`Remove tract ${tid}?`, e.msg || 'Its homes will need another serving site.', 'Remove', () => { ui.result(sim.act('removeTract', { id: nodeId, tract: tid })); refresh(true); });
      } }, icon('close'));
      return h('div.tr-row', go, rm);
    }));
  }
  const block = createBlock(ui, { after: () => refresh(true) });
  const el = h('aside.inspector.panel', { 'aria-label': 'Inspector' },
    h('div.panel-head', h('div.insp-heading', title, sub), btnGo, btnClose),
    h('div.panel-body', extra, tractBox, block.el));
  el.hidden = true;
  ui.layer.appendChild(el);

  let sel = null, cur = null, t = 0;
  function open(s) {
    sel = s;
    tractKey = '';
    if (!s) { el.hidden = true; cur = null; el.classList.remove('crew-card'); return; }
    el.hidden = false;
    refresh(true);
  }
  function refresh(force) {
    if (!sel) return;
    let d = null;
    try { d = sel.type === 'crew' ? crewInspect(sim, sel.id, !!(ui.renderer && ui.renderer.setCrewFocus)) : sim.inspect(sel); } catch (e) { console.error(e); }
    if (!d) { ui.select(null); return; }
    cur = d;
    el.classList.toggle('crew-card', sel.type === 'crew');
    setText(title, d.title); setText(sub, d.subtitle || '');
    bInterior.hidden = !d.interior;
    let isArea = false;
    if (sel.type === 'node') { const n = sim.state.nodes.find(n => n.id === sel.id); isArea = !!n && (n.type === 'co' || n.type === 'cab'); }
    bResize.hidden = bExtend.hidden = !isArea;
    tractBox.hidden = !isArea;
    if (isArea) renderTracts(sel.id, d.tracts || []);
    bServer.hidden = !(sel.type === 'building' && d.nodeId);
    extra.hidden = bInterior.hidden && bResize.hidden && bServer.hidden;
    btnGo.hidden = !d.focus;
    btnGo.dataset.tip = sel.type === 'crew' ? 'Look at the truck' : 'Go to';
    block.update(d);
  }
  return {
    el, open, refresh,
    get sel() { return sel; },
    // a crew card follows a moving truck: refresh it more often
    frame(dt) { if (!sel) return; t += dt; if (t > (sel.type === 'crew' ? 0.2 : 0.5)) { t = 0; refresh(); } },
  };
}
