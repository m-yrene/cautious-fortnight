// Windows 2000 shell for Party Line: desktop, window chrome, menu bar, Start menu, message
// boxes, status bar and taskbar tray. Shell-only behavior: it drives the game through the same
// Sim/UI/Renderer calls the standard edition's buttons use, and never changes game rules.
import { speedSteps, monthDial } from '../ui/dom.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function installShell(api) {
  const { sim, renderer } = api;
  const U = api.ui._ui; // UI internals: togglePanel, setSpeed, saveGame, showTitle, openInterior …
  const main = $('mainwin'), client = $('client');

  // ---------------- message boxes ----------------
  // Modal over the game: while one is open no key reaches the game or the shell's accelerators
  // (so F2 cannot stack a second box), and the backdrop takes every click.
  let dialogs = 0;
  function msgBox({ title = 'Party Line', icon = 'info', html, buttons = [{ label: 'OK', def: true }], width }) {
    closeMenus();
    dialogs++;
    const back = document.createElement('div'); back.className = 'w2back';
    const d = document.createElement('div'); d.className = 'window active w2dlg'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', title);
    if (width) d.style.maxWidth = d.style.width = width + 'px';
    d.innerHTML = `<div class="titlebar"><span class="ttext">${esc(title)}</span><span class="tbtns"><button class="tb close" aria-label="Close"></button></span></div>
      <div class="dbody"><div class="dicon32 ${icon}"></div><div class="dtext">${html}</div></div><div class="dbtns"></div>`;
    let closed = false;
    const done = (b) => { if (closed) return; closed = true; dialogs--; back.remove(); d.remove(); document.removeEventListener('keydown', onKey, true); if (b && b.action) b.action(); };
    const bar = d.querySelector('.dbtns');
    for (const b of buttons) {
      const el = document.createElement('button'); el.className = 'pb' + (b.def ? ' def' : ''); el.textContent = b.label;
      el.onclick = () => done(b); bar.appendChild(el); b.el = el;
    }
    const cancel = buttons.find(b => b.cancel) || buttons[buttons.length - 1];
    d.querySelector('.tb.close').onclick = () => done(cancel);
    function onKey(e) {
      e.stopPropagation(); // the game underneath never sees a key while the box is up
      if (e.key === 'Escape') { e.preventDefault(); done(cancel); }
      else if (e.key === 'Enter') { e.preventDefault(); done(buttons.find(b => b.el === document.activeElement) || buttons.find(b => b.def) || buttons[0]); }
      else if (e.key === 'Tab' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        // keep focus inside the box
        e.preventDefault();
        const els = buttons.map(b => b.el), i = els.indexOf(document.activeElement), back_ = e.shiftKey || e.key === 'ArrowLeft';
        els[((i < 0 ? 0 : i) + (back_ ? els.length - 1 : 1)) % els.length].focus();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') e.preventDefault(); // not the browser's Save Page
    }
    document.addEventListener('keydown', onKey, true);
    back.onmousedown = e => { e.preventDefault(); d.animate?.([{ filter: 'brightness(1)' }, { filter: 'brightness(1.4)' }, { filter: 'brightness(1)' }], { duration: 160, iterations: 2 }); };
    $('dlgroot').append(back, d);
    const r = main.getBoundingClientRect();
    d.style.left = Math.max(4, r.left + (r.width - d.offsetWidth) / 2) + 'px';
    d.style.top = Math.max(4, r.top + (r.height - d.offsetHeight) / 2.4) + 'px';
    dragBy(d.querySelector('.titlebar'), d);
    (buttons.find(b => b.def) || buttons[0]).el.focus();
  }
  const about = () => msgBox({
    title: 'About Party Line', icon: 'app', width: 420,
    html: `<b style="font-size:13px">Party Line: Traffic Engineer</b>Windows 2000 edition<br>Version 0.1 · 1984–2025
      <div class="about-rule"></div>This edition is generated from the same game as the standard page: identical
      traffic engineering, economy and history, in a classic desktop shell.<br><br>Licensed to:<br>&nbsp;&nbsp;Independent Telephone Co.<br>&nbsp;&nbsp;Southern California
      <div class="about-rule"></div>All artwork is drawn for this game. No Microsoft artwork is reproduced.`,
  });
  const titleOpen = () => !!document.querySelector('.pl-ui .title:not([hidden])');
  const gameLive = () => !!sim.state && !titleOpen();
  // speed and pause go through the same UI call as the standard buttons, and not while a required
  // decision card, a confirm box or a god-mode fast-forward holds the game
  const canControl = () => gameLive() && !sim.state.over && !(U.blocked && U.blocked());
  // on the title screen there is no game to save or leave: New Game just points at the title's button
  const toTitleNew = () => { setHidden(false); const b = [...document.querySelectorAll('.pl-ui .title .btn-primary')][0]; if (b) b.focus(); };
  const newGame = () => titleOpen() ? toTitleNew() : msgBox({
    title: 'Party Line', icon: 'ask',
    html: '<b>Start a new game?</b>Your current game is saved first, and you can continue it from the title screen.',
    buttons: [{ label: 'Yes', def: true, action: () => { U.saveGame(false); U.showTitle(); } }, { label: 'No', cancel: true }],
  });
  const closeGame = () => titleOpen() ? msgBox({
    title: 'Party Line', icon: 'info',
    html: '<b>Party Line is at the title screen.</b>Start a new game or continue your saved one. There is nothing to close.',
  }) : msgBox({
    title: 'Party Line', icon: 'warn',
    html: '<b>Close Party Line?</b>Your game is saved first. Closing returns you to the title screen.',
    buttons: [{ label: 'Yes', action: () => { U.saveGame(false); U.showTitle(); } }, { label: 'No', def: true, cancel: true }],
  });

  // ---------------- window: activate, minimize, maximize, move ----------------
  let wasRunning = false, wasState = null;
  const setActive = on => main.classList.toggle('active', on);
  main.addEventListener('mousedown', () => setActive(true), true);
  $('desk').addEventListener('mousedown', e => { if (e.target === $('desk')) setActive(false); });
  function setHidden(h) {
    if (h === main.classList.contains('hidden')) return;
    main.classList.toggle('hidden', h);
    $('task-main').classList.toggle('on', !h);
    if (h) { wasRunning = !!sim.state && !sim.state.time.paused && gameLive(); if (wasRunning) { wasState = sim.state; sim.state.time.paused = true; } setActive(false); }
    else {
      // resume only the same game, still live, with nothing (title, card, dialog) in front of it
      if (wasRunning && sim.state === wasState && canControl() && !dialogs && sim.state.time.paused) sim.state.time.paused = false;
      wasRunning = false; wasState = null; setActive(true); requestAnimationFrame(() => renderer.resize());
    }
  }
  $('main-min').onclick = () => setHidden(true);
  $('task-main').onclick = () => main.classList.contains('hidden') ? setHidden(false) : (main.classList.contains('active') ? setHidden(true) : setActive(true));
  function setMax(m) {
    main.classList.toggle('maximized', m);
    const b = $('main-max'); b.className = 'tb ' + (m ? 'res' : 'max'); b.title = m ? 'Restore' : 'Maximize'; b.setAttribute('aria-label', b.title);
    if (m) { main.style.left = main.style.top = ''; }
  }
  $('main-max').onclick = () => setMax(!main.classList.contains('maximized'));
  $('titlebar').addEventListener('dblclick', e => { if (!e.target.closest('.tb')) $('main-max').click(); });
  $('main-close').onclick = closeGame;
  function dragBy(handle, win) {
    handle.addEventListener('mousedown', e => {
      if (e.button !== 0 || e.target.closest('.tb') || win.classList.contains('maximized')) return;
      const r = win.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
      const move = ev => { win.style.left = Math.max(-r.width + 80, Math.min(innerWidth - 80, ev.clientX - ox)) + 'px'; win.style.top = Math.max(0, Math.min(innerHeight - 60, ev.clientY - oy)) + 'px'; };
      const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); };
      addEventListener('mousemove', move); addEventListener('mouseup', up); e.preventDefault();
    });
  }
  dragBy($('titlebar'), main);
  new ResizeObserver(() => renderer.resize()).observe(client);

  // ---------------- menus (menu bar + Start menu share one component) ----------------
  let openMenu = null, menuAnchor = null;
  function closeMenus() {
    $('menuroot').innerHTML = '';
    document.querySelectorAll('.menubar>button.open,.startbtn.open').forEach(b => b.classList.remove('open'));
    openMenu = null; menuAnchor = null;
  }
  const item = (label, action, opt = {}) => ({ label, action, ...opt });
  const panel = id => () => {
    setHidden(false);
    if (titleOpen()) { if (id === 'help') [...document.querySelectorAll('.pl-ui .title button')].find(b => /how to play/i.test(b.textContent))?.click(); return; }
    U.openPanel(id); // opens it, or keeps it open (never toggles it shut)
  };
  // the standard toolbar's tools (same call as its buttons and hotkeys)
  const useTool = id => () => { setHidden(false); if (!titleOpen() && U.tools) U.tools.setTool(id, true); };
  const firstCO = () => sim.state && sim.state.nodes.find(n => n.type === 'co' && !n.constructing);
  // one entry per speed in config SPEEDS (a 4th speed appears on its own)
  const speedName = (i, n) => i === 0 ? 'Normal' : i === n - 1 ? 'Fastest' : i === 1 ? 'Fast' : 'Faster';
  const speedItems = () => { const t = sim.state.time, st = speedSteps(); return st.map((s, i) => item(`${speedName(i, st.length)} (${s.label})`, () => U.setSpeed(s.v), { radio: true, checked: !t.paused && t.speed === s.v, acc: s.key, disabled: !canControl() })); };
  const LAYERS = [['none', 'Normal'], ['copper', 'Copper'], ['fiber', 'Fiber/Backhaul'], ['power', 'Power/Battery'], ['sat', 'Satisfaction'], ['traffic', 'Traffic Load'], ['hazard', 'Hazards']];
  const MENUS = {
    file: () => [item('New Game…', newGame, { acc: 'F2' }), item('Save Game', () => U.saveGame(true), { acc: 'Ctrl+S', disabled: !gameLive() }),
      item('Export Save…', () => U.exportSave(), { disabled: !gameLive() }), '-', item('Exit', closeGame, { acc: 'Alt+F4' })],
    game: () => [item(sim.state.time.paused ? 'Resume' : 'Pause', () => U.setSpeed(0), { acc: 'Space', disabled: !canControl() }), '-', ...speedItems(), '-',
      item(`Inside ${firstCO() ? firstCO().name : 'the CO'}…`, () => { const c = firstCO(); if (c) U.openInterior(c.id, c.name); }, { disabled: !firstCO() || !gameLive() }),
      item('Go to Main Street CO', () => { const c = firstCO(); if (c) { U.select({ type: 'node', id: c.id }); U.focus(c.x + 0.5, c.y + 0.5, 1.3); } }, { disabled: !firstCO() || !gameLive() }), '-',
      item('God Mode…', () => { setHidden(false); U.god && U.god.toggle(true); }, { acc: 'Ctrl+Shift+G', checked: !!sim.state.god, disabled: !gameLive() || !U.god || !!U.busy })],
    view: () => {
      const s = sim.state.settings, cur = renderer.layer || 'none';
      return [...LAYERS.map(([id, l], i) => item(l + ' Layer', () => api.ui.setLayer(id), { radio: true, checked: cur === id, acc: String(i + 1) })), '-',
        ...[['cycle', 'Day and Night'], ['day', 'Always Day'], ['dusk', 'Always Dusk'], ['night', 'Always Night']].map(([v, l]) => item(l, () => setting('timeOfDay', v), { radio: true, checked: s.timeOfDay === v })), '-',
        item('Colour-Blind Palette', () => setting('colorblind', !s.colorblind), { checked: !!s.colorblind }),
        item('Low Graphics Quality', () => setting('quality', s.quality === 'low' ? 'high' : 'low'), { checked: s.quality === 'low' }), '-',
        item('Reset Camera', () => renderer.resetCamera?.(), { acc: 'Home' })];
    },
    network: () => [item('Route Cable', useTool('route'), { acc: 'K' }), item('Service Area by Tract', useTool('tract')), item('Crews…', () => { setHidden(false); const c = document.querySelector('.hud-crews'); if (U.crewList && c) U.crewList.toggle(c); }), '-',
      item('Company…', panel('company')), item('Network Rules…', panel('rules')), item('Reports…', panel('reports')), item('Finance…', panel('finance')), '-', item('Settings…', panel('settings'))].map(i => i === '-' ? i : ({ ...i, disabled: !gameLive() })),
    help: () => [item('How to Play', panel('help'), { acc: 'H' }), item('Tutorial', () => { setHidden(false); U.replayTutorial && U.replayTutorial(); }, { disabled: !gameLive() || !U.replayTutorial }), item('Glossary', panel('glossary'), { acc: 'G' }), '-', item('About Party Line', about)],
    start: () => [item('New Game…', newGame, { ic: '--i-app' }), item('Save Game', () => U.saveGame(true), { ic: '--i-rep32', disabled: !gameLive() }), '-',
      item('Company', panel('company'), { disabled: !gameLive() }), item('Line Reports', panel('reports'), { ic: '--i-rep32', disabled: !gameLive() }), item('Finance', panel('finance'), { disabled: !gameLive() }), '-',
      item('Help', panel('help'), { ic: '--i-help32' }), item('Settings', panel('settings'), { disabled: !gameLive() }), item('About Party Line', about, { ic: '--i-info' }), '-',
      item('Shut Down…', closeGame, { ic: '--i-err' })],
  };
  function setting(key, value) { sim.act('setting', { key, value }); U.applySettings?.(); }
  function showMenu(name, anchor, above) {
    closeMenus(); openMenu = name; menuAnchor = anchor; anchor.classList.add('open');
    const m = document.createElement('div'); m.className = 'menu' + (name === 'start' ? ' startmenu' : ''); m.setAttribute('role', 'menu');
    const list = name === 'start' ? Object.assign(document.createElement('div'), { className: 'items' }) : m;
    if (name === 'start') m.insertAdjacentHTML('afterbegin', '<div class="banner"><b>Party Line</b> <span>2000</span></div>');
    for (const it of MENUS[name]()) {
      if (it === '-') { list.appendChild(document.createElement('hr')); continue; }
      const b = document.createElement('button'); b.setAttribute('role', 'menuitem'); b.disabled = !!it.disabled;
      if (it.checked) b.classList.add('checked'); if (it.radio) b.classList.add('radio');
      b.innerHTML = (it.ic ? `<i style="background-image:var(${it.ic})"></i>` : '') + `<span>${esc(it.label)}</span>` + (it.acc ? `<span class="acc">${esc(it.acc)}</span>` : '');
      b.onclick = () => { closeMenus(); it.action(); };
      list.appendChild(b);
    }
    if (name === 'start') m.appendChild(list);
    $('menuroot').appendChild(m);
    const r = anchor.getBoundingClientRect(), mh = m.offsetHeight;
    m.style.left = Math.max(0, Math.min(r.left, innerWidth - m.offsetWidth - 4)) + 'px';
    m.style.top = Math.max(2, above ? r.top - mh : Math.min(r.bottom, innerHeight - mh - 2)) + 'px';
    const first = m.querySelector('button:not(:disabled)'); if (first) first.focus();
  }
  const bar = [...document.querySelectorAll('.menubar>button')];
  for (const b of bar) {
    b.addEventListener('click', e => { e.stopPropagation(); openMenu === b.dataset.menu ? closeMenus() : showMenu(b.dataset.menu, b); });
    b.addEventListener('mouseenter', () => { if (openMenu && openMenu !== 'start' && openMenu !== b.dataset.menu) showMenu(b.dataset.menu, b); });
  }
  $('startbtn').addEventListener('click', e => { e.stopPropagation(); openMenu === 'start' ? closeMenus() : showMenu('start', $('startbtn'), true); });
  let swallowClick = false;
  addEventListener('pointerdown', e => {
    swallowClick = false;
    if (!openMenu || e.target.closest('.menu,.menubar,.startbtn')) return;
    closeMenus(); swallowClick = true;
    e.preventDefault(); e.stopPropagation();
  }, true);
  addEventListener('click', e => { if (swallowClick) { swallowClick = false; e.preventDefault(); e.stopPropagation(); } }, true);
  addEventListener('mousedown', e => { if (openMenu && !e.target.closest('.menu,.menubar,.startbtn')) closeMenus(); }, true);

  // keyboard: menus and shell accelerators; the game's own keys keep working underneath, except while
  // a message box is up (it takes every key itself) or a menu is open (the menu takes every key).
  // The Start menu opens on a bare Windows key press-and-release, not on Cmd/Win shortcuts.
  let metaAlone = false;
  addEventListener('keyup', e => {
    if (e.key === 'Meta' && metaAlone && !dialogs && !openMenu) showMenu('start', $('startbtn'), true);
    if (e.key === 'Meta') metaAlone = false;
  }, true);
  addEventListener('blur', () => { metaAlone = false; });
  addEventListener('keydown', e => {
    metaAlone = e.key === 'Meta' && !e.repeat && !e.ctrlKey && !e.altKey && !e.shiftKey;
    if (dialogs) return;
    const typing = e.target.closest && e.target.closest('input,textarea,select');
    if (openMenu) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); const a = menuAnchor; closeMenus(); a && a.focus(); return; }
      const items = [...document.querySelectorAll('.menu button:not(:disabled)')], i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); const n = items.length; items[(i + (e.key === 'ArrowDown' ? 1 : n - 1) + n) % n]?.focus(); return; }
      if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && openMenu !== 'start') { e.preventDefault(); e.stopImmediatePropagation(); const j = bar.findIndex(b => b.dataset.menu === openMenu); const nb = bar[(j + (e.key === 'ArrowRight' ? 1 : bar.length - 1)) % bar.length]; showMenu(nb.dataset.menu, nb); return; }
      if (e.key === ' ' || e.key === 'Enter') { e.stopImmediatePropagation(); return; }
      e.stopImmediatePropagation(); return;
    }
    if (typing) return;
    if (e.altKey && !e.ctrlKey) {
      const k = e.key.toLowerCase(), b = bar.find(x => x.textContent.trim()[0].toLowerCase() === k);
      if (b) { e.preventDefault(); e.stopImmediatePropagation(); showMenu(b.dataset.menu, b); return; }
      if (e.key === 'F4') { e.preventDefault(); closeGame(); return; }
    }
    if (e.key === 'F2') { e.preventDefault(); newGame(); }
    else if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); if (gameLive()) U.saveGame(true); }
    else if (e.ctrlKey && e.key === 'Escape') { e.preventDefault(); showMenu('start', $('startbtn'), true); }
  }, true);

  // ---------------- desktop icons ----------------
  const open = {
    'di-app': () => { setHidden(false); setActive(true); },
    'di-co': () => { setHidden(false); const c = firstCO(); if (c && gameLive()) U.openInterior(c.id, c.name); else msgBox({ title: 'Main Street CO', icon: 'info', html: 'Start or continue a game to look inside the Central Office.' }); },
    'di-reports': () => { setHidden(false); if (gameLive()) panel('reports')(); else msgBox({ title: 'Line Reports', icon: 'info', html: 'Start or continue a game to see your network\'s reports.' }); },
    'di-help': () => { setHidden(false); panel('help')(); },
  };
  for (const id in open) { const el = $(id); el.addEventListener('dblclick', open[id]); el.addEventListener('keydown', e => { if (e.key === 'Enter') open[id](); }); }

  // ---------------- status bar, title, tray clock ----------------
  let lastNews = 'Ready';
  sim.on('news', n => { lastNews = n.text; });
  sim.on('loaded', () => { lastNews = 'Ready'; });
  const clock = $('clock'), clockDial = document.createElement('i'), clockText = document.createElement('span');
  clockDial.className = 'mdial'; clock.replaceChildren(clockDial, clockText);
  const money = v => (v < 0 ? '-' : '') + '$' + (Math.abs(v) >= 1e6 ? (Math.abs(v) / 1e6).toFixed(2) + 'M' : Math.round(Math.abs(v) / 1e3) + 'k');
  function tick() {
    if (!sim.state) return;
    const s = sim.summary(), live = gameLive();
    $('sb-msg').textContent = live ? lastNews : 'Ready';
    $('sb-date').textContent = s.dateLabel;
    $('sb-cash').textContent = 'Cash ' + money(s.cash);
    $('sb-rel').textContent = `Reliability ${s.availText} (${s.grade})`;
    $('sb-speed').textContent = s.paused ? 'Paused' : `Speed ${s.speed}×`;
    $('ttext').textContent = live ? `Party Line: Traffic Engineer - ${s.era}` : 'Party Line: Traffic Engineer';
    const md = monthDial(s.year);
    if (clockText.textContent !== md.label) clockText.textContent = md.label;
    clockDial.style.setProperty('--p', Math.round(md.frac * 360) + 'deg');
    clock.title = md.tip;
    const out = sim.state._outLines || 0;
    const net = $('tray-net'); net.classList.toggle('x', out > 0);
    net.title = out > 0 ? `Network: ${out.toLocaleString()} lines out of service` : 'Network: all lines in service';
    const warn = (s.complaintIndex > 10) || s.waiting > 0 && s.complaintIndex > 6;
    $('tray-warn').hidden = !warn;
    $('tray-warn').title = warn ? `Complaints are running at ${s.complaintIndex.toFixed(1)} per 1,000 lines (limit 10)` : '';
  }
  setInterval(tick, 250); tick();
}
