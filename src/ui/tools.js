// Left toolbar (from sim.buildMenu()) and the canvas tool interactions.
import { h, icon, setText, money, syncList } from './dom.js';
import { snapPath } from '../sim/util.js';
import { createRouteCard, createTractChooser } from './toolcards.js';

const ICONS = { inspect: 'inspect', wire: 'wire', co: 'co', sai: 'sai', dlc: 'dlc', fttn: 'fttn', fdh: 'fdh', link: 'link', rect: 'rect', route: 'route', tract: 'tract', b_fttp: 'fttp', b_fttn: 'fttn', b_dlc: 'b_dlc', b_ug: 'ug', b_coils: 'coils', b_batt: 'batt', b_ont: 'ont', b_usf: 'usf', demolish: 'demolish' };
const GROUPS = ['Select', 'Build', 'Cable', 'Brush', 'Edit'];
const KEYS = { inspect: 'I', wire: 'L', route: 'K' };
const SHORT = { sai: 'Cross-Connect', dlc: 'Loop Carrier (DLC)', fttn: 'FTTN Node', fdh: 'Fiber Hub (PON)' };
const footOf = n => n && n.type === 'co' ? 2 : 1;
const centerOf = n => { const f = footOf(n); return [Math.round(n.x + f / 2 - 0.5), Math.round(n.y + f / 2 - 0.5)]; };
const inRect = (r, x, y) => !!r && x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
const AREA_HINT = 'Select a CO or cabinet first (click one), then click the blocks of homes to add to its service area.';
const normRect = (a, b) => ({ x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) });

export function createTools(ui) {
  const { sim, renderer } = ui;
  const R = (fn, ...a) => { try { return renderer[fn] ? renderer[fn](...a) : undefined; } catch (e) { console.warn('renderer.' + fn, e); } };

  // ---------- toolbar ----------
  const groups = {};
  const list = h('div.tb-list');
  for (const g of GROUPS) { groups[g] = h('div.tb-items'); list.append(h('div.tb-group', h('div.tb-head', { text: g }), groups[g])); }
  const el = h('nav.toolbar.panel', { 'aria-label': 'Build tools' }, list);
  ui.layer.appendChild(el);
  const buttons = new Map();
  let menu = [];

  function refreshMenu() {
    menu = sim.buildMenu();
    for (const g of GROUPS) {
      const items = menu.filter(m => m.group === g);
      syncList(groups[g], items, it => {
        const cost = h('span.tb-cost');
        const b = h('button.tb-btn', { onclick: () => { const cur = buttons.get(b._id); if (cur && cur.unlocked) setTool(cur); } },
          h('span.tb-ico'), h('span.tb-lab'), cost);
        return b;
      }, (b, it) => {
        if (b._id !== it.id) {
          b._id = it.id;
          b.children[0].replaceChildren(icon(ICONS[it.id] || 'help'));
          setText(b.children[1], SHORT[it.id] || it.label);
        }
        buttons.set(it.id, it);
        b.classList.toggle('locked', !it.unlocked);
        b.setAttribute('aria-disabled', it.unlocked ? 'false' : 'true'); // not `disabled`: keep the "why" tooltip hoverable
        b.classList.toggle('on', tool && tool.id === it.id);
        setText(b.children[2], it.cost ? money(it.cost) : '');
        b.dataset.tip = `${it.label}${KEYS[it.id] ? ` (${KEYS[it.id]})` : ''}\n${it.unlocked ? it.desc : 'Locked: ' + (it.why || 'not yet available') + '. ' + it.desc}`;
        b.setAttribute('aria-label', it.label);
      });
    }
  }

  // ---------- tool state ----------
  let tool = null;            // build-menu item
  let st = {};                // per-tool interaction state
  const tipEl = h('div.cursor-tip'); tipEl.hidden = true; ui.root.appendChild(tipEl);
  const tipTitle = h('div.ct-title'), tipCost = h('div.ct-cost'), tipMsg = h('div.ct-msg');
  tipEl.append(tipTitle, tipCost, tipMsg);
  const routeCard = createRouteCard(ui, {
    build: () => routeBuild(), undo: () => routeUndo(), clear: () => { if (st.rt) { st.rt = null; R('setPreview', null); routeCard.show(null, 0); } },
    close: () => setTool('inspect'),
  });
  const chooser = createTractChooser(ui);

  // keep: select the tool even if it is already active (a toolbar click on the active tool toggles it off)
  function setTool(item, keep) {
    if (typeof item === 'string') item = menu.find(m => m.id === item) || sim.buildMenu().find(m => m.id === item);
    if (!item) return;
    if (tool && tool.id === item.id && keep) { if (tool.tool === 'rect' && !rectTarget()) ui.toast('Select a CO or cabinet first, then drag its new serving area.', 'info'); if (tool.tool === 'tract' && !rectTarget()) ui.toast(AREA_HINT, 'info'); return; }
    if (tool && tool.id === item.id && item.id !== 'inspect') item = menu.find(m => m.id === 'inspect');
    tool = item; st = {};
    chooser.close();
    if (tool.tool === 'route') routeCard.show(null, 0); else routeCard.hide();
    R('setPreview', null);
    R('setToolActive', tool.tool !== 'inspect');
    tipEl.hidden = true;
    document.body.dataset.tool = tool.tool;
    if (tool.tool === 'rect' && !rectTarget()) ui.toast('Select a CO or cabinet first, then drag its new serving area.', 'info');
    if (tool.tool === 'tract' && !rectTarget()) ui.toast(AREA_HINT, 'info');
    for (const [, b] of buttonsEls()) b.classList.toggle('on', b._id === tool.id);
    mouse.dirty = true;
  }
  function* buttonsEls() { for (const g of GROUPS) for (const b of groups[g].children) yield [b._id, b]; }
  function cancel() {
    // Esc: first cancel an in-progress gesture, then drop the tool. Returns true if it did something.
    if (chooser.isOpen) { chooser.close(); return true; }
    if (!tool || tool.tool === 'inspect') return false;
    if ((tool.tool === 'link' && st.a) || st.drag || st.wd || (st.rt && (st.rt.wps.length || st.rt.down))) { st = {}; R('setPreview', null); if (tool.tool === 'route') routeCard.show(null, 0); mouse.dirty = true; return true; }
    setTool('inspect');
    return true;
  }
  function rectTarget() {
    const s = ui.selection;
    if (!s || s.type !== 'node') return null;
    const n = nodeById(s.id);
    return n && (n.type === 'co' || n.type === 'cab') ? n : null;
  }
  const nodeById = id => (sim.nodeById && sim.nodeById.get(id)) || sim.state.nodes.find(n => n.id === id);

  // ---------- picking ----------
  function resolve(v, kind) {
    if (v == null) return null;
    if (typeof v === 'object') return v;
    const map = kind === 'node' ? sim.nodeById : kind === 'link' ? sim.linkById : sim.bById;
    const arr = kind === 'node' ? sim.state.nodes : kind === 'link' ? sim.state.links : sim.state.buildings;
    return (map && map.get(v)) || arr.find(o => o.id === v) || null;
  }
  function pick(cx, cy) {
    let p = null;
    try { p = renderer.pick ? renderer.pick(cx, cy) : null; } catch (e) { p = null; }
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    const x = Math.floor(p.x), y = Math.floor(p.y);
    let at = null;
    try { at = sim.at(x, y); } catch (e) { at = null; }
    const node = resolve(p.node, 'node') || (at && at.node) || null;
    const building = resolve(p.building, 'building') || (at && at.building) || null;
    const link = resolve(p.link, 'link') || (at && at.links && at.links[0]) || null;
    return { x, y, node, building, link, crew: p.crew != null ? p.crew : null };
  }
  // the crew truck under the cursor (renderer.pick's `crew`, or renderer.pickCrew), else null
  function crewAt(cx, cy) {
    let slot = null;
    try { slot = renderer.pickCrew ? renderer.pickCrew(cx, cy) : null; } catch (e) { slot = null; }
    if (slot == null) { try { const p = renderer.pick ? renderer.pick(cx, cy) : null; slot = p && p.crew != null ? p.crew : null; } catch (e) { slot = null; } }
    return slot != null ? slot : null;
  }

  // ---------- mouse ----------
  const mouse = { x: 0, y: 0, over: false, dirty: false, down: null };
  const canvas = ui.canvas;
  canvas.addEventListener('pointermove', e => { mouse.x = e.clientX; mouse.y = e.clientY; mouse.over = true; mouse.dirty = true; });
  canvas.addEventListener('pointerleave', () => { mouse.over = false; tipEl.hidden = true; if (!st.drag && !st.wd) { R('setPreview', null); st.key = null; st.wKey = null; } });
  canvas.addEventListener('pointerdown', e => {
    if (ui.blocked()) return;
    // working on the map takes the keyboard back from whatever button was clicked last (so Enter and
    // Backspace reach the Route Cable tool, and never re-press a toolbar or card button)
    const ae = document.activeElement;
    if (ae && ae !== document.body && ae.blur && ui.layer.contains(ae)) ae.blur();
    mouse.down = { x: e.clientX, y: e.clientY, b: e.button, t: performance.now() };
    if (chooser.isOpen && e.button === 0) { chooser.close(); mouse.down = null; return; } // that click only closes the card
    if (e.button !== 0 || !tool) return;
    if (tool.tool === 'route') {
      const p = pick(e.clientX, e.clientY);
      if (!p) return;
      rt().down = { cx: e.clientX, cy: e.clientY, w: wpOf(p), dragging: false };
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      return;
    }
    if (tool.tool === 'wire') {
      // press: maybe a click on a home, maybe the start of a drag along a street (decided on move)
      const p = pick(e.clientX, e.clientY);
      if (!p) return;
      st.wd = { cx: e.clientX, cy: e.clientY, a: [p.x, p.y], verts: [[p.x, p.y]], cur: [p.x, p.y], dragging: false };
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      return;
    }
    if (tool.tool === 'rect' || tool.tool === 'brush') {
      const p = pick(e.clientX, e.clientY);
      if (!p) return;
      if (tool.tool === 'rect' && p.node && (p.node.type === 'co' || p.node.type === 'cab') && (!rectTarget() || rectTarget().id !== p.node.id)) {
        ui.select({ type: 'node', id: p.node.id }); st = {}; return;
      }
      if (tool.tool === 'rect' && !rectTarget()) { ui.toast('Select a CO or cabinet first (click one).', 'warn'); return; }
      st.drag = { a: { x: p.x, y: p.y }, b: { x: p.x, y: p.y } };
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      mouse.dirty = true;
    }
  });
  canvas.addEventListener('pointerup', e => {
    const d = mouse.down; mouse.down = null;
    if (!d) return;
    if (ui.blocked()) { dropGesture(); return; }
    const moved = Math.hypot(e.clientX - d.x, e.clientY - d.y);
    if (d.b === 2) { if (moved < 5 && tool && tool.tool === 'link' && st.a) { st = {}; R('setPreview', null); ui.toast('Cable cancelled', 'info'); } return; }
    if (d.b !== 0 || !tool) return;
    if (tool.tool === 'wire' && st.wd) { finishWire(e.clientX, e.clientY); return; }
    if (tool.tool === 'route' && st.rt && st.rt.down) { routeUp(e.clientX, e.clientY); return; }
    if (st.drag) { finishDrag(); return; }
    if (moved > 5) return; // that was a camera drag
    click(e.clientX, e.clientY);
  });
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  // double-click finishes a route (its two clicks only added the same point once)
  canvas.addEventListener('dblclick', e => { if (tool && tool.tool === 'route' && !ui.blocked() && st.rt && st.rt.wps.length) { e.preventDefault(); routeBuild(); } });

  function click(cx, cy) {
    const t = tool.tool;
    if (t === 'inspect') {
      const slot = crewAt(cx, cy);
      if (slot != null) { ui.select({ type: 'crew', id: slot }); return; }
    }
    const p = pick(cx, cy);
    if (t === 'inspect') {
      if (!p) return;
      if (p.node) ui.select({ type: 'node', id: p.node.id });
      else if (p.building) ui.select({ type: 'building', id: p.building.id });
      else if (p.link) ui.select({ type: 'link', id: p.link.id });
      else ui.select(null);
      return;
    }
    if (!p) return;
    if (t === 'place') {
      const hint = st.hint;
      if (hint && !inRect(hint.rect, p.x, p.y)) { ui.toast(`Place the cabinet inside the highlighted tract (${hint.tract}).`, 'warn'); return; }
      // a cabinet placed for a tract is built FOR that tract (the same order the automatic option
      // gives, with the player's site; fit: the sim refuses a site whose loops would not reach the
      // tract's homes): the sim says before any money moves whether the spot works
      const args = { ...(tool.args || {}), x: p.x, y: p.y, ...(hint ? { tract: hint.tract, fit: true } : {}) };
      if (hint) {
        const e = sim.estimate(tool.action, args);
        if (!e.ok) { ui.toast(`Can't put the cabinet there: ${e.msg || 'that spot will not work'}. Nothing was built; pick another spot in tract ${hint.tract} (Esc cancels).`, 'bad', 6000); st.key = null; mouse.dirty = true; return; }
      }
      const r = sim.act(tool.action, args);
      if (!hint || !r.ok) ui.result(r, r.cost);
      if (r.ok) {
        refreshMenu();
        if (hint && r.id != null) {
          const cab = nodeById(r.id);
          if (cab && (cab.tracts || []).includes(hint.tract)) {
            // belt and braces: say so if its loops still will not all reach (the sim's own summary for
            // this cabinet and tract; a cross-connect's reach is only known once its feeder is built)
            let info = null;
            try { info = cab.kind === 'sai' ? null : sim.tractInfo(hint.tract, r.id); } catch (e) { info = null; }
            const cut = info && info.lots > 0 && info.unreachable >= info.lots, far = info && !cut && info.worstKft > info.reachKft;
            if (cut) ui.toast(`${cab.name} is being built for tract ${hint.tract} (${money(r.cost)}), but no street connects it to the tract's homes: move it (Remove, then place it beside a street) or they stay unserved.`, 'warn', 9000);
            else if (far) ui.toast(`${cab.name} is being built for tract ${hint.tract} (${money(r.cost)}), but its far homes are ${info.worstKft.toFixed(1)} kft away and its loops reach ${info.reachKft} kft: those lines will be noisy.`, 'warn', 9000);
            else ui.toast(`${cab.name} will serve tract ${hint.tract} · ${money(r.cost)}`, 'ok', 5000);
          } else ui.toast(`${cab ? cab.name : 'The cabinet'} is being built (${money(r.cost)}), but tract ${hint.tract} is NOT in its service area. Select it and click the tract with the Service Area tool to see why.`, 'warn', 9000);
          setTool('inspect');
        }
        if (r.id != null) ui.select({ type: 'node', id: r.id });
      }
      st.key = null; mouse.dirty = true;
      return;
    }
    if (t === 'tract') return tractClick(p, cx, cy);
    if (t === 'link') return linkClick(p);
    if (t === 'demolish') {
      const target = p.node || p.link;
      if (!target) { ui.toast('Click a cabinet, cable or cell-site backhaul to remove it.', 'info'); return; }
      const est = sim.estimate('demolish', { id: target.id });
      if (!est.ok) { ui.toast(est.msg, 'bad'); return; }
      ui.confirm(`Remove ${target.name || 'this cable'}?`, est.msg || 'This cannot be undone.', 'Remove', () => {
        const r = sim.act('demolish', { id: target.id });
        ui.result(r);
        if (r.ok && ui.selection && ui.selection.id === target.id) ui.select(null);
      });
    }
  }

  function linkClick(p) {
    if (!st.a) {
      if (!p.node) { ui.toast('Start on a site: a cabinet, CO or cell tower.', 'info'); return; }
      if (p.node.type === 'hub') { ui.toast('Start from the site that needs the uplink, then finish on the hub.', 'warn'); return; }
      st.a = p.node; st.wps = [];
      ui.select({ type: 'node', id: p.node.id });
      mouse.dirty = true;
      return;
    }
    if (p.node && p.node.id !== st.a.id) {
      const args = { a: st.a.id, b: p.node.id, path: [centerOf(st.a), ...st.wps, centerOf(p.node)] };
      const r = sim.act('buildLink', args);
      ui.result(r, r.cost || (sim.estimate('buildLink', args).cost));
      if (r.ok) { st = {}; R('setPreview', null); if (r.id != null) ui.select({ type: 'link', id: r.id }); }
      return;
    }
    // waypoint (snapped to 45°/90° from the previous point)
    const prev = st.wps.length ? st.wps[st.wps.length - 1] : centerOf(st.a);
    const s = snap45(prev, [p.x, p.y]);
    if (s[0] !== prev[0] || s[1] !== prev[1]) st.wps.push(s);
    mouse.dirty = true;
  }
  function snap45(from, to) {
    const dx = to[0] - from[0], dy = to[1] - from[1], ax = Math.abs(dx), ay = Math.abs(dy);
    if (ax > ay * 2) return [to[0], from[1]];
    if (ay > ax * 2) return [from[0], to[1]];
    const d = Math.round((ax + ay) / 2);
    return [from[0] + Math.sign(dx) * d, from[1] + Math.sign(dy) * d];
  }

  // ---------- wire tool ----------
  // A click wires the home under the cursor; a press-and-drag collects the street tiles under the drag
  // (tile-snapped, 45°/90° runs with automatic bends) and wires every home beside them.
  function wirePath(wd) {
    const out = [];
    for (const v of [...wd.verts, wd.cur]) { const l = out[out.length - 1]; if (!l || l[0] !== v[0] || l[1] !== v[1]) out.push(v); }
    return out;
  }
  function wireDragTo(p) {
    const wd = st.wd;
    const last = wd.verts[wd.verts.length - 1];
    const s = snap45(last, [p.x, p.y]);
    // the cursor left the current straight run by 2+ tiles: bend at the last on-line point
    if (Math.max(Math.abs(s[0] - p.x), Math.abs(s[1] - p.y)) >= 2 && (wd.cur[0] !== last[0] || wd.cur[1] !== last[1])) {
      wd.verts.push(wd.cur);
      wd.cur = snap45(wd.cur, [p.x, p.y]);
    } else wd.cur = s;
    if (wd.verts.length > 24) wd.verts.splice(1, wd.verts.length - 24);
  }
  // estimates plan a BFS along the streets: only when the target changed, and at most every 80 ms
  function wireEstimate(key, args, force) {
    const now = performance.now();
    if (st.wKey === key && !force) return;
    if (!force && now - (st.wT || 0) < 80) { st.wPending = true; return; }
    st.wKey = key; st.wT = now; st.wPending = false;
    st.est = args ? sim.estimate('wire', args) : null;
    const e = st.est;
    R('setPreview', e && (e.ok || (e.tiles && e.tiles.length)) ? { wire: { tiles: e.tiles || [], homes: e.homes || [] }, ok: !!e.ok, label: e.ok ? money(e.cost) : '' } : null);
  }
  function finishWire(cx, cy) {
    const wd = st.wd;
    let args = null;
    if (wd.dragging) args = { path: wirePath(wd) };
    else {
      const p = pick(cx, cy);
      if (p && p.building) args = { ids: [p.building.id] };
      else if (p) args = { path: [[p.x, p.y]] };
    }
    st = {}; R('setPreview', null); mouse.dirty = true;
    if (!args) return;
    const r = sim.act('wire', args);
    ui.result(r, r.cost);
    if (r.ok) ui.refreshInspector(true);
  }

  // ---------- route cable tool (hand-drawn street cable, N4) ----------
  // Waypoints are clicked or dragged along the streets; the sim joins them by the shortest street path
  // (sim.estimate('wireRoute')) and the card shows its cable, cost and every home's loop to the switch.
  const rt = () => st.rt || (st.rt = { wps: [], est: null, key: '', t: 0, pending: false, down: null });
  // a clicked CO / cabinet starts at the street tile its cable leaves from
  function wpOf(p) {
    if (p.node && (p.node.type === 'co' || p.node.type === 'cab')) {
      let a = null;
      try { a = sim.nodeAccess ? sim.nodeAccess(p.node.id) : null; } catch (e) { a = null; }
      if (a) return [a[0], a[1]];
    }
    return [p.x, p.y];
  }
  // add a waypoint; a point straight on from the last two replaces the middle one
  function wpAdd(w) {
    const W = rt().wps, n = W.length, a = W[n - 1];
    if (a && a[0] === w[0] && a[1] === w[1]) return false;
    if (n >= 2) {
      const o = W[n - 2], dx1 = a[0] - o[0], dy1 = a[1] - o[1], dx2 = w[0] - a[0], dy2 = w[1] - a[1];
      if (dx1 * dy2 - dy1 * dx2 === 0 && dx1 * dx2 + dy1 * dy2 > 0) { W[n - 1] = w; return true; }
    }
    W.push(w);
    return true;
  }
  function onStreet(x, y) {
    const M = sim.map;
    if (!M || !M.inb(x, y)) return false;
    const r = M.road[M.idx(x, y)];
    return r === 1 || r === 2;
  }
  function routeUp(cx, cy) {
    const r = rt(), d = r.down;
    r.down = null;
    if (!d) return;
    if (d.dragging) { const p = pick(cx, cy); if (p && onStreet(p.x, p.y)) wpAdd([p.x, p.y]); }
    else wpAdd(d.w);
    routeEstimate(true);
  }
  function routeUndo() {
    const r = st.rt;
    if (!r || !r.wps.length) return false;
    r.wps.pop();
    routeEstimate(true);
    return true;
  }
  // estimate the committed waypoints: when they changed, at most every 80 ms while dragging
  function routeEstimate(force) {
    const r = rt();
    const key = JSON.stringify(r.wps);
    if (r.key === key && !force) return;
    const now = performance.now();
    if (!force && now - r.t < 80) { r.pending = true; return; }
    r.key = key; r.t = now; r.pending = false;
    r.est = r.wps.length ? sim.estimate('wireRoute', { route: r.wps }) : null;
    const e = r.est;
    if (!e) { R('setPreview', null); routeCard.show(null, 0); return; }
    const path = e.path && e.path.length ? e.path : r.wps;
    const prev = { ok: !!e.ok, label: e.ok ? money(e.cost) : '' };
    if (path.length > 1) prev.path = path;
    else prev.point = { x: path[0][0], y: path[0][1], foot: 1 };
    if (e.ok || (e.tiles && e.tiles.length) || (e.homes && e.homes.length)) prev.wire = { tiles: e.tiles || [], homes: e.homes || [] };
    R('setPreview', prev);
    routeCard.show(e, r.wps.length);
  }
  function routeBuild() {
    const r = st.rt;
    if (!r || !r.wps.length) { ui.toast('Click your street cable, a CO or a cabinet to start a route.', 'info'); return false; }
    const res = sim.act('wireRoute', { route: r.wps });
    if (!res.ok) { ui.toast(res.msg || 'Can\'t build this route', 'bad', 5000); routeEstimate(true); return true; }
    ui.result(res, res.cost);
    st.rt = null;
    R('setPreview', null);
    routeCard.show(null, 0);
    ui.refreshInspector(true);
    mouse.dirty = true;
    return true;
  }

  // ---------- service area tool (tracts, N6) ----------
  function tractClick(p, cx, cy) {
    if (p.node && (p.node.type === 'co' || p.node.type === 'cab') && (!rectTarget() || rectTarget().id !== p.node.id)) {
      ui.select({ type: 'node', id: p.node.id }); st.key = null; mouse.dirty = true; return;
    }
    const n = rectTarget();
    if (!n) { ui.toast(AREA_HINT, 'warn'); return; }
    const tr = sim.tractAt ? sim.tractAt(p.x, p.y) : null;
    if (!tr) { ui.toast('Arterials and the freeway belong to no tract: click a block of homes.', 'info'); return; }
    if ((n.tracts || []).includes(tr.id)) {
      const e = sim.estimate('removeTract', { id: n.id, tract: tr.id });
      ui.confirm(`Drop tract ${tr.id} from ${n.name}?`, e.msg || 'Its homes will need another serving site.', 'Remove', () => {
        ui.result(sim.act('removeTract', { id: n.id, tract: tr.id }));
        st.key = null; mouse.dirty = true; ui.refreshInspector(true);
      });
      return;
    }
    const est = sim.estimate('addTract', { id: n.id, tract: tr.id });
    if (est.ok) {
      const r = sim.act('addTract', { id: n.id, tract: tr.id });
      ui.result(r, r.cost);
    } else if (est.options && est.options.length) {
      chooser.open(est, n, cx, cy, o => tractOption(o, n, tr.id));
    } else ui.toast(est.msg || 'Can\'t add that tract', 'warn');
    st.key = null; mouse.dirty = true;
    ui.refreshInspector(true);
  }
  // run the option chosen on the chooser card
  function tractOption(o, n, tid) {
    if (o.kind === 'cabinetHand' || (o.tool && !o.action)) {
      const kind = o.cabinet || 'dlc';
      const item = menu.find(m => m.id === kind);
      if (!item || !item.unlocked) { ui.toast(`${item ? item.label : 'That cabinet'} is not available yet${item && item.why ? ': ' + item.why : ''}.`, 'warn'); return; }
      let info = null;
      try { info = sim.tractInfo(o.tract != null ? o.tract : tid); } catch (e) { info = null; }
      setTool(item, true);
      if (info) {
        st.hint = { tract: info.id, rect: info.rect, nodeId: n.id };
        ui.focus((info.rect.x0 + info.rect.x1) / 2, (info.rect.y0 + info.rect.y1) / 2);
      }
      ui.toast(`Place the ${item.label} inside the highlighted tract. Esc cancels.`, 'info', 5000);
      return;
    }
    const r = sim.act(o.action, o.args);
    if (!r.ok) { ui.toast(r.msg || 'Can\'t do that', 'bad'); return; }
    if (o.action === 'addTract') ui.result(r, r.cost || o.cost);
    else {
      // an upgrade was ordered: add the tract now if it already reaches (instant builds), else later
      const e2 = sim.estimate('addTract', { id: n.id, tract: tid });
      if (e2.ok) { const r2 = sim.act('addTract', { id: n.id, tract: tid }); ui.toast(`${o.label.replace(/ \(.*$/, '').replace(/\. .*$/, '')}: ${(r.msg || 'ordered').toLowerCase()} · ${r2.msg || ''}`, r2.ok ? 'ok' : 'warn', 5000); }
      else ui.toast(`${o.label.replace(/ \(.*$/, '').replace(/\. .*$/, '')}: ${(r.msg || 'ordered').toLowerCase()}${o.cost ? ' · ' + money(o.cost) : ''}. When the crew is done, click the tract again to add it.`, 'ok', 6500);
    }
    refreshMenu();
    st.key = null; mouse.dirty = true;
    ui.refreshInspector(true);
  }

  function finishDrag() {
    const d = st.drag; st.drag = null;
    const rect = normRect(d.a, d.b);
    let r;
    if (tool.tool === 'rect') {
      const n = rectTarget();
      if (!n) return;
      r = sim.act('setRect', { id: n.id, rect });
    } else {
      const est = estimateBrush(rect);
      r = tool.action === 'usfBid' ? sim.act('usfBid', { rect }) : sim.act('brush', { rect, order: tool.args.order });
      if (r.ok && !r.cost) r.cost = est.cost;
    }
    ui.result(r, r.cost);
    R('setPreview', null);
    ui.refreshInspector(true);
    mouse.dirty = true;
  }
  function estimateBrush(rect) {
    return tool.action === 'usfBid' ? sim.estimate('usfBid', { rect }) : sim.estimate('brush', { rect, order: tool.args.order });
  }

  // A modal (alert card, confirm, fast-forward) opened mid-gesture: drop the wire/brush/rect drag so
  // no phantom drag keeps following the cursor afterwards. The two-click cable tool keeps its start.
  function dropGesture() {
    mouse.down = null;
    if (st.rt && st.rt.down) { st.rt.down = null; mouse.dirty = true; }
    if (!st.drag && !st.wd) return;
    st.drag = null; st.wd = null; st.key = null; st.wKey = null; st.est = null; st.wPending = false;
    R('setPreview', null);
    tipEl.hidden = true;
    mouse.dirty = true;
  }

  // ---------- hover / preview (once per frame at most) ----------
  function showTip(title, est, extra) {
    tipEl.hidden = false;
    setText(tipTitle, title);
    const cost = est && est.cost ? money(est.cost) : '';
    setText(tipCost, cost); tipCost.hidden = !cost;
    const msg = (est && est.msg) || extra || '';
    setText(tipMsg, msg); tipMsg.hidden = !msg;
    tipEl.classList.toggle('bad', !!est && !est.ok);
    let x = mouse.x + 18, y = mouse.y + 18;
    const w = tipEl.offsetWidth, hh = tipEl.offsetHeight;
    if (x + w > innerWidth - 8) x = mouse.x - w - 14;
    if (y + hh > innerHeight - 8) y = mouse.y - hh - 14;
    tipEl.style.transform = `translate(${x}px, ${y}px)`;
  }
  function hover() {
    if (!tool || !mouse.over || ui.blocked() || chooser.isOpen) { tipEl.hidden = true; return; }
    const t = tool.tool;
    if (t === 'inspect') { tipEl.hidden = true; return; }
    const p = pick(mouse.x, mouse.y);
    if (!p) { tipEl.hidden = true; if (!st.drag && !(st.rt && st.rt.wps.length)) R('setPreview', null); return; }
    if (t === 'route') {
      const r = rt(), d = r.down;
      if (d && !d.dragging && Math.hypot(mouse.x - d.cx, mouse.y - d.cy) > 6) { d.dragging = true; wpAdd(d.w); }
      if (d && d.dragging && onStreet(p.x, p.y)) wpAdd([p.x, p.y]);
      if (r.wps.length) routeEstimate(false);
      else {
        const w = wpOf(p);
        R('setPreview', { point: { x: p.node ? p.node.x : w[0], y: p.node ? p.node.y : w[1], foot: p.node ? footOf(p.node) : 1 }, ok: true });
      }
      const e = r.est;
      showTip(r.wps.length && e && e.ok ? `Route: ${e.homes.length} home${e.homes.length === 1 ? '' : 's'}` : 'Route Cable', null,
        d && d.dragging ? 'Drag along the streets · release to stop' : r.wps.length ? 'Click to add a point · Enter or double-click builds · Backspace undoes' : 'Click your street cable, a CO or a cabinet to start');
      return;
    }
    if (t === 'tract') {
      const n = rectTarget();
      const tr = sim.tractAt ? sim.tractAt(p.x, p.y) : null;
      const key = (n ? n.id : '-') + ':' + (tr ? tr.id : -1) + ':' + (n && n.tracts ? n.tracts.join(',') : '') + ':' + (p.node ? p.node.id : '');
      if (st.key !== key) {
        st.key = key;
        st.trMode = null; st.est = null;
        if (p.node && (p.node.type === 'co' || p.node.type === 'cab') && (!n || n.id !== p.node.id)) st.trMode = 'select';
        else if (n && tr && (n.tracts || []).includes(tr.id)) { st.trMode = 'remove'; st.est = sim.estimate('removeTract', { id: n.id, tract: tr.id }); }
        else if (n && tr) { st.trMode = 'add'; st.est = sim.estimate('addTract', { id: n.id, tract: tr.id }); }
        const rect = tr ? ((st.est && st.est.tract && st.est.tract.rect) || { x0: tr.x0, y0: tr.y0, x1: tr.x1, y1: tr.y1 }) : null;
        if (st.trMode === 'select') R('setPreview', { point: { x: p.node.x, y: p.node.y, foot: footOf(p.node) }, ok: true });
        else R('setPreview', rect && n ? { rect, ok: st.trMode === 'add' ? !!(st.est && st.est.ok) : st.trMode !== 'remove' } : null);
      }
      const e = st.est, ti = e && e.tract;
      const facts = ti ? `${ti.homes} building${ti.homes === 1 ? '' : 's'} · ${ti.units} units\nWorst loop ${(ti.worstKft || 0).toFixed(1)} kft · reach ${ti.reachKft} kft${ti.coiled ? ' (with coils)' : ''}` : '';
      if (st.trMode === 'select') showTip(`Select ${p.node.name}`, null, 'Click to extend this site\'s service area');
      else if (!n) showTip('Service Area', { ok: false }, AREA_HINT);
      else if (!tr) showTip('Service Area', null, 'Arterials and the freeway belong to no tract: point at a block of homes');
      else if (st.trMode === 'remove') showTip(`Tract ${tr.id} · served by ${n.name}`, { ok: false, msg: 'Click to drop it from the service area' });
      else if (e && e.ok) showTip(`Add tract ${tr.id} to ${n.name}`, { ok: true, cost: e.cost, msg: `${facts}\nClick to add it` });
      else if (e && e.options && e.options.length) showTip(`Tract ${tr.id}: beyond reach`, { ok: false, msg: `${e.msg}\n${facts}\nClick for options: ${e.options.map(o => o.kind === 'power' ? 'more loop power' : o.kind === 'coils' ? 'load coils' : o.kind === 'cabinet' ? 'auto cabinet' : 'place a cabinet').join(' · ')}` });
      else showTip(`Tract ${tr.id}`, { ok: true, msg: `${(e && e.msg) || ''}${facts ? '\n' + facts : ''}` });
      return;
    }
    if (t === 'place') {
      const key = p.x + ',' + p.y;
      if (st.key !== key) {
        st.key = key;
        st.est = sim.estimate(tool.action, { ...(tool.args || {}), x: p.x, y: p.y, ...(st.hint ? { tract: st.hint.tract, fit: true } : {}) });
        const inHint = !st.hint || inRect(st.hint.rect, p.x, p.y);
        R('setPreview', { point: { x: p.x, y: p.y, foot: tool.foot || (tool.id === 'co' ? 2 : 1) }, rect: st.hint ? st.hint.rect : st.est.rect || null, ok: !!st.est.ok && inHint, label: tool.label });
      }
      if (st.hint && !inRect(st.hint.rect, p.x, p.y)) showTip(tool.label, { ok: false, msg: `Place it inside the highlighted tract (${st.hint.tract})` });
      else if (st.hint && st.est && !st.est.ok) showTip(tool.label, { ok: false, msg: `Not here: ${st.est.msg || 'this spot will not work'}\nPick another spot in tract ${st.hint.tract}` });
      else if (st.hint && st.est) showTip(`${tool.label} for tract ${st.hint.tract}`, { ok: true, cost: st.est.cost, msg: `${st.est.msg || ''}\nClick to build it for the tract` });
      else showTip(tool.label, st.est);
    } else if (t === 'link') {
      if (!st.a) {
        R('setPreview', p.node ? { point: { x: p.node.x, y: p.node.y, foot: footOf(p.node) }, ok: p.node.type !== 'hub' } : null);
        showTip('Run Cable', null, p.node ? `Start at ${p.node.name}` : 'Click a cabinet, CO or cell site to start');
        return;
      }
      const start = centerOf(st.a);
      const endNode = p.node && p.node.id !== st.a.id ? p.node : null;
      const key = p.x + ',' + p.y + ':' + st.wps.length;
      if (st.key !== key) {
        st.key = key;
        if (endNode) {
          st.est = sim.estimate('buildLink', { a: st.a.id, b: endNode.id, path: [start, ...st.wps, centerOf(endNode)] });
          st.path = st.est.path || snapPath([start, ...st.wps, centerOf(endNode)]);
        } else {
          st.est = null;
          const last = st.wps.length ? st.wps[st.wps.length - 1] : start;
          st.path = snapPath([start, ...st.wps, snap45(last, [p.x, p.y])]);
        }
        R('setPreview', { path: st.path, ok: endNode ? !!st.est.ok : true, label: endNode ? endNode.name : '' });
      }
      showTip(endNode ? `${st.a.name} → ${endNode.name}` : `From ${st.a.name}`, st.est, endNode ? '' : 'Click to add a bend · click a CO or hub to finish · right-click to cancel');
    } else if (t === 'rect' || t === 'brush') {
      if (st.drag) st.drag.b = { x: p.x, y: p.y };
      const rect = st.drag ? normRect(st.drag.a, st.drag.b) : { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
      const key = JSON.stringify(rect);
      if (st.key !== key) {
        st.key = key;
        if (t === 'rect') {
          const n = rectTarget();
          st.est = n ? (st.drag ? sim.estimate('setRect', { id: n.id, rect }) : { ok: true, msg: `Drag to set ${n.name}'s serving area` }) : { ok: false, msg: 'Select a CO or cabinet first' };
        } else st.est = st.drag ? estimateBrush(rect) : { ok: true, msg: 'Drag a rectangle to paint' };
        R('setPreview', { rect: (st.est && st.est.rect) || rect, ok: !!(st.est && st.est.ok), label: tool.label });
      }
      showTip(tool.label, st.est);
    } else if (t === 'wire') {
      const wd = st.wd;
      if (wd && !wd.dragging && Math.hypot(mouse.x - wd.cx, mouse.y - wd.cy) > 6) wd.dragging = true;
      if (wd && wd.dragging) {
        wireDragTo(p);
        const path = wirePath(wd);
        wireEstimate('p' + JSON.stringify(path), { path });
        const n = st.est && st.est.homes ? st.est.homes.length : 0;
        showTip(n ? `Wire ${n} home${n > 1 ? 's' : ''} along this street` : 'Drag along a street', st.est && (st.est.ok || n) ? st.est : null, st.est && !st.est.ok ? st.est.msg : 'Release to order the job · Esc cancels');
        return;
      }
      if (p.building) {
        wireEstimate('b' + p.building.id, { ids: [p.building.id] });
        showTip('Wire this ' + (p.building.biz ? 'building' : 'home'), st.est);
      } else {
        wireEstimate('t' + p.x + ',' + p.y, { path: [[p.x, p.y]] });
        const ok = st.est && st.est.ok;
        showTip('Wire Homes', ok ? st.est : null, ok ? '' : 'Click a home, or press and drag along a street to wire every home beside it');
        if (!ok) R('setPreview', null);
      }
    } else if (t === 'demolish') {
      const target = p.node || p.link;
      const key = target ? 'd' + target.id : 'none';
      if (st.key !== key) {
        st.key = key;
        st.est = target ? sim.estimate('demolish', { id: target.id }) : null;
        R('setPreview', target ? (p.node ? { point: { x: p.node.x, y: p.node.y, foot: footOf(p.node) }, ok: !!st.est.ok } : { path: target.path, ok: !!st.est.ok }) : null);
      }
      showTip('Remove', st.est, target ? '' : 'Point at a cabinet, cable or backhaul');
    }
  }

  return {
    el, refreshMenu, setTool, cancel,
    get tool() { return tool; },
    frame() {
      if ((st.drag || st.wd || mouse.down || (st.rt && st.rt.down)) && ui.blocked()) dropGesture();
      if (st.wPending && performance.now() - (st.wT || 0) >= 80) mouse.dirty = true; // a throttled wire estimate is due
      if (st.rt && st.rt.pending && performance.now() - st.rt.t >= 80) routeEstimate(true);
      if (mouse.dirty) { mouse.dirty = false; hover(); }
      if (routeCard.open) routeCard.frame(); // its loop labels follow the camera
    },
    // Enter builds the route; Backspace removes its last point. Returns true when the key was used.
    key(k) {
      if (!tool || tool.tool !== 'route' || ui.blocked()) return false;
      if (k === 'Enter') return routeBuild();
      if (k === 'Backspace') return routeUndo();
      return false;
    },
    poke() { if (mouse.over && tool && tool.tool !== 'inspect') mouse.dirty = true; },
    reset() { st = {}; tool = null; setTool('inspect'); },
  };
}
