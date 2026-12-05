// Party Line UI: DOM only. Renders what the Sim returns and sends Sim actions; calls the Renderer for
// picking, previews and the camera. createUI(root, sim, renderer) → { frame(dt) }.
import { LAYERS, PALETTE } from '../config.js';
import { h, icon, setText, money, hexCss, createTooltip, glossText, speedSteps } from './dom.js';
import { createHud } from './hud.js';
import { createTools } from './tools.js';
import { createInspector } from './inspector.js';
import { createPanels } from './panels.js';
import { createAlerts } from './alerts.js';
import { createMinimap } from './minimap.js';
import { createTitle } from './title.js';
import { createTutorial } from './tutorial.js';
import { createGod } from './god.js';
import { createCrewList } from './crews.js';

const SAVE_KEY = 'partyline.save';

export function createUI(root, sim, renderer) {
  const R = (fn, ...a) => { try { return renderer && renderer[fn] ? renderer[fn](...a) : undefined; } catch (e) { console.warn('renderer.' + fn, e); } };
  root.classList.add('pl-ui');
  const layer = h('div.game-layer');
  root.appendChild(layer);
  const canvas = document.getElementById('world') || (root.parentElement && root.parentElement.querySelector('canvas')) || document.querySelector('canvas');

  const ui = {
    sim, renderer, root, layer, canvas,
    selection: null, autoPaused: false, prevSpeed: 1, cb: false,
    // running: the clock was running as of the last frame / speed change (tells an autopause that
    // interrupted play from one that hit a game the player had paused). inGame: a real game was
    // started or loaded (the boot world behind the title screen is a placeholder, never saved).
    running: false, inGame: false,
  };
  const tooltip = createTooltip(root);

  // ---------- toasts ----------
  const toasts = h('div.toasts', { 'aria-live': 'polite' });
  layer.appendChild(toasts);
  ui.toast = (msg, tone = 'info', ms = 3600) => {
    if (!msg) return;
    const t = h('div.toast.t-' + tone, { text: msg });
    toasts.appendChild(t);
    while (toasts.children.length > 4) toasts.firstChild.remove();
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
  };
  ui.result = (r, cost) => {
    if (!r) return;
    if (r.ok) ui.toast((r.msg || 'Done') + (cost ? ` · ${money(cost)}` : ''), 'ok');
    else ui.toast(r.msg || 'Can\'t do that', 'bad');
  };

  // ---------- selection / camera ----------
  // zoomMin: zoom in to at least this level (never zooms the player out)
  ui.focus = (x, y, zoomMin) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    let z;
    if (zoomMin) { const v = R('getView'); z = v && Number.isFinite(v.zoom) ? Math.max(v.zoom, zoomMin) : zoomMin; }
    R('focus', x, y, z);
  };
  // {type: 'crew', id: slot} opens the crew card; the renderer draws that truck's route meanwhile
  ui.select = (s) => {
    const wasCrew = ui.selection && ui.selection.type === 'crew';
    ui.selection = s || null;
    const crew = !!ui.selection && ui.selection.type === 'crew';
    R('setSelection', crew ? null : ui.selection);
    if (crew) R('setCrewFocus', ui.selection.id);
    else if (wasCrew) R('setCrewFocus', null);
    inspector.open(ui.selection);
  };
  ui.refreshInspector = () => inspector.refresh(true);
  ui.runAction = (a, after) => {
    const go = () => { const r = sim.act(a.action, a.args); if (r && r.ok && r.msg && a.label) r.msg = `${a.label}: ${r.msg}`; ui.result(r, a.cost); if (after) after(); inspector.refresh(true); tools.refreshMenu(); };
    if (a.action === 'demolish') ui.confirm(a.label + '?', a.tip || a.why || 'This cannot be undone.', 'Remove', go);
    else go();
  };

  // ---------- speed ----------
  ui.setSpeed = (sp) => {
    const G = sim.state;
    if (!G || ui.busy || title.open) return;
    // a finished game has no clock to run: the speed controls do nothing
    if (G.over) { hud.update(); return; }
    // a required decision card holds the game: never resume behind it (remember the speed for after)
    if (G.time.paused && alerts.open) {
      if (sp > 0 && ui.autoPaused) ui.prevSpeed = sp;
      hud.update();
      return;
    }
    ui.autoPaused = false;
    if (sp === 0) sim.togglePause(); // pause button / Space toggle, keeping the chosen speed
    else sim.setSpeed(sp);
    ui.running = !G.time.paused;
    hud.update();
  };
  ui.afterAlert = () => {
    const G = sim.state;
    if (!alerts.pendingModal && ui.autoPaused && !G.over) {
      ui.autoPaused = false;
      if (G.time.paused) sim.setSpeed(ui.prevSpeed || 1);
      ui.running = !G.time.paused;
    }
    hud.update();
  };

  // ---------- modals: confirm + interior ----------
  const modalBack = h('div.modal-back'); modalBack.hidden = true;
  layer.appendChild(modalBack);
  let modal = null;
  function openModal(node, onClose) { closeModal(); modal = { node, onClose }; modalBack.replaceChildren(node); modalBack.hidden = false; }
  function closeModal() { if (!modal) return; const m = modal; modal = null; modalBack.hidden = true; modalBack.replaceChildren(); if (m.onClose) m.onClose(); }
  modalBack.addEventListener('pointerdown', e => { if (e.target === modalBack) closeModal(); });
  ui.confirm = (title, text, okLabel, fn) => {
    const ok = h('button.btn.btn-danger', { onclick: () => { closeModal(); fn(); } }, okLabel || 'OK');
    openModal(h('div.confirm.panel', { role: 'alertdialog', 'aria-label': title },
      h('h2', { text: title }), h('p', { text: text || '' }),
      h('div.btn-row.right', h('button.btn.btn-ghost', { onclick: closeModal }, 'Cancel'), ok)));
    setTimeout(() => ok.focus(), 20);
  };
  ui.openInterior = (nodeId, title) => {
    const host = h('div.interior-host', h('div.interior-ph', { text: 'Opening the cutaway…' }));
    const card = h('div.interior.panel', { role: 'dialog', 'aria-label': 'Interior' },
      h('div.panel-head', h('h2', { text: (title || 'Central Office') + ' — inside' }), h('button.icon-btn', { 'aria-label': 'Close', tip: 'Close (Esc)', onclick: closeModal }, icon('close'))),
      host);
    openModal(card, () => R('closeInterior'));
    requestAnimationFrame(() => R('openInterior', nodeId, host));
  };

  // ---------- persistence ----------
  // Saves only a real game, never the placeholder world behind the title screen or a world in the
  // middle of a god-mode fast-forward.
  // Nor a state that is not a whole game (a load that failed half-way must never reach the save slot).
  const playable = G => !!G && !!G.time && Number.isFinite(G.time.year) && Array.isArray(G.buildings) && Array.isArray(G.nodes)
    && Array.isArray(G.links) && Array.isArray(G.alerts) && !!G.fin && Number.isFinite(G.fin.cash) && !!G.crews && !!G.settings;
  ui.canSave = () => playable(sim.state) && ui.inGame && !title.open && !ui.busy;
  let actCount = 0, saveDue = 0, stamp = null;
  const stampNow = () => ({ year: sim.state.time.year, acts: actCount, state: sim.state });
  ui.saveGame = (announce) => {
    if (!ui.canSave()) return false;
    try {
      localStorage.setItem(SAVE_KEY, sim.save());
      stamp = stampNow(); saveDue = 0;
      if (announce) ui.toast('Game saved', 'ok', 2000);
      return true;
    } catch (e) {
      ui.toast('Could not save: browser storage is full or blocked. Try Export save in Settings.', 'bad', 6000);
      return false;
    }
  };
  ui.exportSave = () => {
    const data = sim.save();
    const G = sim.state;
    const a = h('a', { href: URL.createObjectURL(new Blob([data], { type: 'application/json' })), download: `party-line-${String(G.seed).replace(/[^\w-]+/g, '_')}-${Math.floor(G.time.year)}.json` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    ui.toast('Save exported', 'ok');
  };
  // Load a save without risking the game in memory: if the load fails and left the sim on a broken
  // state, the game that was running is put back exactly as it was (same clock, same pause).
  function tryLoad(txt) {
    const before = sim.state;
    let backup = null, ok = false;
    try { if (playable(before)) backup = sim.save(); } catch (e) { backup = null; }
    try { ok = !!sim.load(txt); } catch (e) { console.warn('load failed', e); ok = false; }
    if (ok && !playable(sim.state)) ok = false;
    if (!ok && sim.state !== before && backup) {
      const keep = { paused: before.time.paused, autoPaused: ui.autoPaused, prevSpeed: ui.prevSpeed, panel: panels.id };
      let back = false;
      try { back = !!sim.load(backup); } catch (e) { back = false; }
      if (back) {
        sim.state.time.paused = keep.paused;
        ui.autoPaused = keep.autoPaused; ui.prevSpeed = keep.prevSpeed;
        ui.running = !keep.paused && !title.open;
        if (keep.panel && !title.open) panels.open(keep.panel);
      }
    }
    return ok;
  }
  // A loaded game starts running at 1×, unless it is finished (results card again, clock stopped) or a
  // required decision card is pending: then it stays paused and resumes after the card, as a live one does.
  function startLoaded() {
    const G = sim.state;
    if (G.over) {
      G.time.paused = true; ui.autoPaused = false; ui.running = false;
      if (!G.alerts.some(a => a.kind === 'gameover')) alerts.showResults();
    } else if (alerts.pendingModal) {
      G.time.paused = true; ui.autoPaused = true; ui.prevSpeed = 1; ui.running = false;
    } else { sim.setSpeed(1); ui.running = true; }
    hud.update();
  }
  ui.importSave = (txt) => {
    const wasTitle = title.open;
    if (tryLoad(txt)) {
      ui.inGame = true; title.hide(); layer.hidden = false;
      if (wasTitle) resetUI();
      startLoaded();
      ui.toast('Save loaded', 'ok');
    } else {
      const msg = 'That file is not a Party Line save (or it is from another version). Your game is unchanged.';
      if (title.open) title.note(msg, 'bad'); else ui.toast(msg, 'bad', 7000);
    }
  };

  // ---------- settings ----------
  ui.applySettings = () => {
    const s = sim.state.settings || {};
    ui.cb = !!s.colorblind;
    root.classList.toggle('cb', ui.cb);
    renderLegend();
    panels.refresh();
  };
  ui.chartColors = () => ui.cb ? ['#0072b2', '#d55e00'] : ['#257de0', '#e0601c'];

  // ---------- components ----------
  const hud = createHud(ui);
  const tools = createTools(ui); ui.tools = tools;
  const inspector = createInspector(ui);
  const panels = createPanels(ui);
  const alerts = createAlerts(ui);
  const minimap = createMinimap(ui);
  const tutorial = createTutorial(ui); ui.tutorial = tutorial;
  const god = createGod(ui); ui.god = god;
  const crewList = createCrewList(ui); ui.crewList = crewList;
  ui.replayTutorial = () => {
    if (title.open || sim.state.over) return;
    if (hints) { hints.remove(); hints = null; }
    tools.setTool('inspect');
    tutorial.start();
    hud.update();
  };
  ui.onTutorialEnd = (how) => { if (how === 'done') showHints(); };
  // after a god-mode jump: everything on screen is stale
  ui.afterJump = () => {
    if (tutorial.active) tutorial.end('skipped');
    tools.refreshMenu();
    resetNews();
    minimap.redraw();
    panels.refresh();
    inspector.refresh(true);
    lastSaveYear = Math.floor(sim.state.time.year);
    ui.running = false;
    ui.saveGame(false); // one save at the end of the jump (none on the way)
    hud.update();
  };
  // The open side sheet. Every way of closing it (its X, Esc, a HUD button, the shell's menus) ends in
  // panels.close(), which reports here: ui.panelId is always the sheet on screen.
  Object.defineProperty(ui, 'panelId', { get: () => panels.id, enumerable: true });
  ui.panelChanged = () => { if (playable(sim.state)) hud.update(); };
  ui.togglePanel = (id) => panels.toggle(id);
  ui.openPanel = (id) => { if (panels.id !== id) panels.open(id); panels.focus(); };
  ui.closePanel = () => panels.close();

  // ---------- layers bar ----------
  let layerId = 'none';
  const legend = h('div.legend-row');
  const layerBtns = LAYERS.map(L => {
    const b = h('button.layer-btn', { tip: `${L.label} layer (${L.key})`, onclick: () => setLayer(layerId === L.id && L.id !== 'none' ? 'none' : L.id) }, h('kbd', { text: L.key }), h('span', { text: L.label }));
    b._id = L.id; return b;
  });
  const layersEl = h('div.layers.panel', legend, h('div.layer-btns', h('span.layer-ico', icon('layers')), layerBtns));
  layer.appendChild(layersEl);
  function setLayer(id) {
    layerId = id;
    R('setLayer', id);
    for (const b of layerBtns) b.classList.toggle('on', b._id === id);
    renderLegend();
  }
  function renderLegend() {
    const P = ui.cb ? { ...PALETTE, ...PALETTE.cb } : PALETTE;
    const c = n => hexCss(n);
    const grad = (a, b, label) => h('span.lg', h('span.lg-grad', { style: { background: `linear-gradient(90deg, ${c(P.good)}, ${c(P.warn)}, ${c(P.bad)})` } }), h('span.lg-ends', h('span', { text: a }), h('span', { text: b })), label ? h('span.lg-l', { text: label }) : null);
    const sw = (col, label) => h('span.lg', h('span.lg-sw', { style: { '--c': typeof col === 'number' ? c(col) : col } }), h('span.lg-l', { text: label }));
    const L = {
      copper: [h('span.lg-t', { text: 'Loop quality' }), grad('clear', 'noisy'), sw(0xa05cff, 'Load coils'), sw(P.bad, 'No dial tone / unserved'), sw(PALETTE.copper, 'Copper cable')],
      fiber: [sw(PALETTE.fiber, 'Fiber cable & FTTP homes'), sw(0x1f6f80, 'Passed by fiber'), sw(0x666666, 'Cell site, no backhaul'), sw(P.bad, 'Saturated / cut')],
      power: [h('span.lg-t', { text: 'Battery hours' }), grad('12 h+', 'none'), sw(0x4fa3ff, 'On battery now'), sw(P.good, 'Generator'), sw(P.bad, 'Out: no power')],
      sat: [h('span.lg-t', { text: 'Satisfaction' }), grad('happy', 'angry'), sw(0x8b0000, 'Out of service')],
      traffic: [h('span.lg-t', { text: 'Busy-hour load' }), grad('idle', 'overloaded'), sw(PALETTE.dataHi, 'Busy buildings')],
      hazard: [sw('#8e4fd6', 'Fault zone'), sw('#f08a24', 'Fire zone'), sw('#3d8be0', 'Flood zone'), sw(P.good, 'Underground / braced'), sw(P.bad, 'Aerial in a risky area')],
    }[layerId];
    legend.replaceChildren(...(L || []));
    legend.hidden = !L;
  }

  // ---------- news ticker ----------
  const news = [];
  const feed = h('div.feed-list');
  const feedToggle = h('button.feed-more', { tip: 'Show more news', 'aria-label': 'Toggle news history', onclick: () => { feedEl.classList.toggle('open'); renderFeed(); } }, icon('news'));
  const feedEl = h('div.feed.panel', feedToggle, feed);
  layer.appendChild(feedEl);
  function pushNews(n) { news.push(n); if (news.length > 60) news.shift(); renderFeed(); }
  function renderFeed() {
    const open = feedEl.classList.contains('open');
    const items = news.slice(open ? -14 : -3).reverse();
    feed.replaceChildren(...items.map((n, i) => {
      const can = Number.isFinite(n.x) && Number.isFinite(n.ty);
      const el = h(can ? 'button.news' : 'div.news', { class: 'k-' + (n.kind || 'news') + (i === 0 ? ' newest' : ''), onclick: can ? () => ui.focus(n.x, n.ty, 1.2) : null, tip: can ? 'Click to look' : null },
        h('span.news-y', { text: String(Math.floor(n.y)) }), h('span.news-t', { text: n.text }));
      return el;
    }));
    feedEl.hidden = !news.length;
  }
  function resetNews() { news.length = 0; for (const e of (sim.state.events || []).slice(-20)) news.push(e); renderFeed(); }

  // ---------- getting started ----------
  let hints = null;
  function showHints() {
    if (hints) hints.remove();
    const co = sim.state.nodes.find(n => n.type === 'co');
    const steps = [
      ['Universal service', 'Your Main Street CO serves the rectangle shown — homes outside it are waiting for service. Select the CO and use Extend service area (the Service Area tool) to add blocks of homes.'],
      ['Wiring', 'New homes need a drop wire before they get dial tone: Wire Homes (L), click a home or drag along a street. Or set the Rules panel to wire them automatically (+30%).'],
      ['Route Cable', 'Want to pick the streets yourself? Route Cable (K): click your cable, then click along the streets. It shows the cost and every home\'s loop length before you press Enter.'],
      ['Busy Hour', 'Watch the Busy Hour: evenings for homes, mid-morning for offices.'],
      ['Ports', 'Add line ports before they run out — waiting customers complain.'],
      ['Long loops', 'Long loops get noisy. Cabinets (a Digital Loop Carrier) fix that.'],
      ['Layers', 'Layers (1–7) show what\'s wrong: copper, power, satisfaction, traffic…'],
    ];
    hints = h('aside.hints.panel', { 'aria-label': 'Getting started' },
      h('div.panel-head', h('h2', { text: 'Getting started' }), h('button.icon-btn', { 'aria-label': 'Dismiss', tip: 'Dismiss', onclick: () => { hints.remove(); hints = null; } }, icon('close'))),
      h('ol.hint-list', steps.map(([, t]) => h('li', glossText(t)))),
      h('div.btn-row',
        co ? h('button.btn.btn-small', { onclick: () => { ui.select({ type: 'node', id: co.id }); ui.focus(co.x + 0.5, co.y + 0.5, 1.4); } }, icon('co'), 'Select Main Street CO') : null,
        h('button.btn.btn-small.btn-ghost', { onclick: () => { hints.remove(); hints = null; } }, 'Got it')));
    layer.appendChild(hints);
  }

  // ---------- title / game lifecycle ----------
  const title = createTitle(ui);
  let lastSaveYear = null;
  function resetUI() {
    ui.autoPaused = false;
    alerts.reset();
    panels.close();
    crewList.close();
    tools.reset();
    ui.select(null);
    tools.refreshMenu();
    resetNews();
    minimap.redraw();
    lastSaveYear = Math.floor(sim.state.time.year);
    ui.applySettings();
    if (hints) { hints.remove(); hints = null; }
    god.reset();
    tutorial.resume();
    hud.update();
  }
  ui.showTitle = () => {
    sim.state.time.paused = true;
    ui.running = false; saveDue = 0;
    closeModal();
    panels.close();
    layer.hidden = true;
    title.show();
  };
  ui.startNew = (seed, mode, opts = {}) => {
    sim.newGame({ seed, mode, god: !!opts.god });
    ui.inGame = true;
    sim.state.flags.tutorial = opts.tutorial === false ? 'skipped' : undefined;
    title.hide(); layer.hidden = false;
    resetUI();
    sim.setSpeed(1);
    if (opts.tutorial === false) showHints();
    else tutorial.start();
    const co = sim.state.nodes.find(n => n.type === 'co');
    if (co && !tutorial.active) ui.focus(co.x, co.y);
    ui.running = !sim.state.time.paused;
    ui.saveGame(false);
  };
  ui.continueGame = () => {
    let s = null;
    try { s = localStorage.getItem(SAVE_KEY); } catch (e) { s = null; }
    if (!s) { title.note('No saved game found.', 'bad'); title.refresh(); return; }
    if (!tryLoad(s)) { title.refresh(true); title.note('That saved game can\'t be loaded: it is damaged or from an older version of Party Line. It is still in this browser; starting a new game replaces it.', 'bad'); return; }
    ui.inGame = true;
    title.hide(); layer.hidden = false;
    resetUI();
    startLoaded();
  };
  ui.blocked = () => title.open || !!modal || alerts.open || !!ui.busy;

  // ---------- sim events ----------
  sim.on('news', n => pushNews(n));
  // Only an autopause that interrupted play resumes after the card: a game the player had paused
  // (or a god-mode jump) stays paused.
  sim.on('autopause', () => {
    if (ui.autoPaused || ui.busy || !ui.running) return;
    ui.autoPaused = true; ui.prevSpeed = sim.state.time.speed || 1; ui.running = false;
  });
  // autosave: a few seconds after a player action made while paused, and when the page is hidden/closed
  sim.on('acted', () => {
    if (ui.busy || !ui.inGame || title.open) return;
    actCount++;
    if (sim.state.time.paused) saveDue = performance.now() + 3000;
  });
  // the finished game is saved once, when it ends (the results come back with Continue)
  sim.on('gameover', () => { if (!ui.busy) ui.saveGame(false); });
  const saveIfChanged = () => {
    if (!ui.canSave()) return;
    const n = stampNow();
    if (stamp && stamp.state === n.state && stamp.year === n.year && stamp.acts === n.acts) return; // nothing new
    ui.saveGame(false);
  };
  addEventListener('pagehide', saveIfChanged);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveIfChanged(); });
  sim.on('month', () => panels.month());
  sim.on('loaded', () => { if (!title.open) resetUI(); });
  sim.on('disaster', () => minimap.redraw()); // the renderer shakes the camera itself on quakes

  // ---------- keyboard ----------
  addEventListener('keydown', e => {
    const tg = e.target;
    if (e.ctrlKey && e.shiftKey && !e.altKey && (e.code === 'KeyG' || e.key === 'G' || e.key === 'g')) {
      // god mode (testing): on the title screen it ticks the checkbox, in game it toggles the panel
      e.preventDefault();
      if (title.open) title.toggleGod();
      else if (!god.running) god.toggle();
      return;
    }
    if (tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA' || tg.tagName === 'SELECT' || tg.isContentEditable)) {
      if (e.key === 'Escape') { tg.blur(); if (ui.busy && god.cancel()) e.preventDefault(); } // Esc also stops a running fast-forward
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (title.open) { if (e.key === 'Escape') title.escape(); return; }
    if (ui.busy) { if (e.key === 'Escape') { god.cancel(); e.preventDefault(); } return; }
    const k = e.key;
    if (k === 'Escape') {
      tooltip.hide();
      if (modal) closeModal();
      else if (alerts.open) { /* a decision is required */ }
      else if (crewList.open) crewList.close();
      else if (tools.cancel()) { /* cancelled gesture/tool */ }
      else if (panels.id) ui.togglePanel(panels.id);
      else if (god.open) god.close();
      else if (ui.selection) ui.select(null);
      else if (hints) { hints.remove(); hints = null; }
      e.preventDefault();
      return;
    }
    if (modal || alerts.open) return;
    // Enter / Backspace belong to a focused button or link (Enter presses it), not to the Route Cable tool
    const onControl = !!(tg && tg.closest && tg.closest('button, a[href], summary, [role="button"]'));
    if ((k === 'Enter' || k === 'Backspace') && !onControl && tools.key(k)) { e.preventDefault(); return; }
    if (k === ' ') { e.preventDefault(); if (document.activeElement && document.activeElement.tagName === 'BUTTON') document.activeElement.blur(); ui.setSpeed(0); return; }
    const lk = k.toLowerCase();
    const sp = speedSteps().find(s => s.key.toLowerCase() === lk);
    if (sp) ui.setSpeed(sp.v);
    else if (lk === 'i') tools.setTool('inspect');
    else if (lk === 'l') tools.setTool('wire');
    else if (lk === 'k') tools.setTool('route');
    else if (lk === 'g') ui.togglePanel('glossary');
    else if (lk === 'h' || k === '?') ui.togglePanel('help');
    else { const L = LAYERS.find(L => L.key === k); if (L) setLayer(layerId === L.id && L.id !== 'none' ? 'none' : L.id); }
  });

  // ---------- start ----------
  tools.refreshMenu();
  tools.setTool('inspect');
  resetNews();
  ui.applySettings();
  renderLegend();
  setLayer('none');
  sim.state.time.paused = true;
  layer.hidden = true;
  title.show();

  let tHud = 0, tMenu = 0, tPoke = 0;
  return {
    frame(dt) {
      if (title.open || !sim.state) return;
      god.frame(dt);
      tHud += dt; tMenu += dt; tPoke += dt;
      if (tHud > 0.25) { tHud = 0; hud.update(); }
      if (tMenu > 2) { tMenu = 0; tools.refreshMenu(); }
      if (tPoke > 0.2) { tPoke = 0; tools.poke(); }
      tools.frame();
      crewList.frame(dt);
      alerts.frame();
      tutorial.frame();
      inspector.frame(dt);
      panels.frame(dt);
      minimap.frame(dt);
      const y = Math.floor(sim.state.time.year);
      if (lastSaveYear !== y) { if (lastSaveYear != null && !sim.state.over && !ui.busy) ui.saveGame(false); lastSaveYear = y; }
      if (saveDue && performance.now() >= saveDue) { saveDue = 0; ui.saveGame(false); }
      ui.running = !sim.state.time.paused && !sim.state.over && !ui.busy;
    },
    setLayer, select: ui.select, tutorial, god, setTool: id => tools.setTool(id), toast: ui.toast, showTitle: ui.showTitle, _ui: ui,
  };
}
