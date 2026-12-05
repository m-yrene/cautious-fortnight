// God mode (testing): jump to any era (with or without the autopilot building on the way), money,
// crews, instant build, disasters, and a live performance line. Title-screen checkbox or Ctrl+Shift+G.
// Everything goes through sim.act('god', …) and sim.fastForward(); the UI computes no game rules.
import { h, icon, setText, money } from './dom.js';
import { TIMELINE } from '../config.js';

const DISASTERS = [['quake', 'Quake'], ['fire', 'Wildfire'], ['flood', 'Flood'], ['wind', 'Wind'], ['heat', 'Heat'], ['psps', 'PSPS'], ['tower', 'Cell tower'], ['fault', 'Cable fault']];

export function createGod(ui) {
  const { sim, renderer } = ui;
  const G = () => sim.state;
  const act = (args) => {
    const r = sim.act('god', args);
    ui.result(r);
    ui.tools.refreshMenu();
    ui.refreshInspector(true);
    update();
    return r;
  };

  // ---------- panel ----------
  const autopilot = h('input', { type: 'checkbox', checked: true });
  const yearIn = h('input.god-year', { type: 'number', min: '1984', max: '2025', step: '1', value: '2005', 'aria-label': 'Year to jump to' });
  const eras = TIMELINE.filter(t => t.kind === 'era' && t.y > 1984.01);
  const eraBtns = eras.map(t => {
    const b = h('button.god-era', { tip: `${t.title}\n${(t.text || '').slice(0, 160)}`, onclick: () => jump(t.y - 0.004) }, h('b', { text: String(Math.floor(t.y)) }), h('span', { text: t.title }));
    b._y = t.y;
    return b;
  });
  yearIn.addEventListener('keydown', e => { if (e.key === 'Enter') jump(+yearIn.value); });
  const lineIn = h('input.god-num', { type: 'number', min: '1', max: '99', step: '1', 'aria-label': 'Line crews' });
  const repIn = h('input.god-num', { type: 'number', min: '0', max: '99', step: '1', 'aria-label': 'Repair crews' });
  // a crew number the player has typed stays as typed until Set applies it (the refresh leaves it alone)
  for (const f of [lineIn, repIn]) f.addEventListener('input', () => { f._edited = true; });
  const setCrews = () => {
    const args = { op: 'crews', line: Math.round(+lineIn.value || 1), repair: Math.round(+repIn.value || 0) };
    lineIn._edited = repIn._edited = false;
    act(args);
  };
  for (const f of [lineIn, repIn]) f.addEventListener('keydown', e => { if (e.key === 'Enter') setCrews(); });
  const instant = h('input', { type: 'checkbox', onchange: () => act({ op: 'opt', key: 'instant', value: instant.checked }) });
  const noDis = h('input', { type: 'checkbox', onchange: () => act({ op: 'opt', key: 'noDisasters', value: noDis.checked }) });
  const stats = h('div.god-stats.mono');
  const btn = (label, fn, tip) => h('button.btn.btn-small', { onclick: fn, tip }, label);
  const sec = (label, ...kids) => h('section.god-sec', h('h3.god-h', { text: label }), ...kids);

  const el = h('aside.godp.panel', { role: 'dialog', 'aria-label': 'God mode' },
    h('div.panel-head', icon('bolt'), h('h2', { text: 'God Mode (testing)' }), h('button.icon-btn', { 'aria-label': 'Close', tip: 'Close (Ctrl+Shift+G)', onclick: () => close() }, icon('close'))),
    h('div.panel-body.god-body',
      sec('Jump to',
        h('div.god-eras', eraBtns),
        h('div.god-row', h('label.god-lab', { text: 'Year' }), yearIn, h('button.btn.btn-small.god-go', { onclick: () => jump(+yearIn.value), tip: 'Jump to the start of that year' }, 'Go')),
        h('label.check.god-check', autopilot, h('span', { text: 'Autopilot builds the network on the way' })),
        h('p.blk-note', { text: 'Off: time-skip only (alerts take their default answer; nothing gets built).' })),
      sec('Company',
        h('div.btn-row', btn('+$10M cash', () => act({ op: 'cash', amount: 10e6 })),
          btn('Finish all projects', () => act({ op: 'finish' }), 'Completes every queued and active project now'),
          btn('Repair everything', () => act({ op: 'repair' })),
          btn('Wire all homes', () => act({ op: 'wireAll' }), 'Gives every reachable home a drop at once (no street cable drawn)')),
        h('div.god-row', h('label.god-lab', { text: 'Line crews' }), lineIn, h('label.god-lab', { text: 'Repair' }), repIn,
          btn('Set', setCrews)),
        h('label.check.god-check', instant, h('span', { text: 'Instant build' }), h('span.muted', { text: ' (projects finish at once)' })),
        h('label.check.god-check', noDis, h('span', { text: 'No disasters' }))),
      sec('Trigger a disaster',
        h('div.god-dis', DISASTERS.map(([k, l]) => btn(l, () => act({ op: 'disaster', kind: k }))))),
      stats));
  el.hidden = true;
  ui.layer.appendChild(el);

  // ---------- fast-forward progress overlay ----------
  const ffTitle = h('h2', { text: 'Fast-forward' });
  const ffBar = h('div.ff-bar', h('span'));
  const ffFrom = h('span.mono'), ffNow = h('span.mono.ff-now'), ffTo = h('span.mono');
  const ffNote = h('p.blk-note');
  const ffCard = h('div.ff-card.panel', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Fast-forward' },
    h('div.panel-head', icon('bolt'), ffTitle),
    h('div.panel-body', ffNote, ffBar, h('div.ff-years', ffFrom, ffNow, ffTo),
      h('div.btn-row.right', h('button.btn', { onclick: () => stopFF(true) }, 'Cancel'))));
  const ffBack = h('div.modal-back.ff-back', ffCard);
  ffBack.hidden = true;
  ui.layer.appendChild(ffBack);
  let ff = null;

  function jump(year) {
    const now = G().time.year;
    if (!Number.isFinite(year)) return;
    year = Math.max(1984, Math.min(2025.99, year));
    if (year <= now + 0.005) { ui.toast(`Already past ${Math.floor(year)}. Jumps only go forward (start a new game to go back).`, 'warn', 4500); return; }
    if (!G().god) sim.act('god', { op: 'enable', value: true });
    // a jump ends the first-game tutorial for good (the autopilot's wiring is not the player's)
    if (ui.tutorial && ui.tutorial.active) ui.tutorial.end('skipped');
    ff = { from: now, to: year, autopilot: autopilot.checked, t0: performance.now() };
    sim.state.time.paused = true;
    ui.busy = true;
    ui.tools.cancel();
    setText(ffTitle, `Jumping to ${Math.floor(year)}`);
    setText(ffNote, ff.autopilot ? 'The autopilot engineer builds and upgrades the network on the way.' : 'Time-skip only: nothing gets built, alerts take their default answer.');
    setText(ffFrom, Math.floor(now)); setText(ffTo, Math.floor(year));
    ffBack.hidden = false;
  }
  function stepFF() {
    let r;
    try { r = sim.fastForward(ff.to, { autopilot: ff.autopilot, budgetMs: 40 }); } catch (e) { console.error(e); ui.toast('Fast-forward failed: ' + e.message, 'bad', 6000); stopFF(true); return; }
    const y = r.year;
    ffBar.firstChild.style.width = (Math.max(0, Math.min(1, (y - ff.from) / (ff.to - ff.from))) * 100).toFixed(1) + '%';
    setText(ffNow, y.toFixed(1));
    if (r.done) stopFF(false);
  }
  function stopFF(cancelled) {
    if (!ff) return;
    const secs = ((performance.now() - ff.t0) / 1000).toFixed(1);
    ff = null;
    if (cancelled && sim.cancelFastForward) sim.cancelFastForward();
    ffBack.hidden = true;
    ui.busy = false;
    ui.autoPaused = false; // the jump answered (or skipped) every alert on the way
    sim.state.time.paused = true;
    ui.afterJump();
    ui.toast(cancelled ? `Fast-forward stopped in ${Math.floor(G().time.year)}. Paused.` : `Arrived: ${Math.floor(G().time.year)} (${secs} s). Paused: press Space to play.`, cancelled ? 'warn' : 'ok', 5000);
  }

  // ---------- state ----------
  let fps = 60, tStats = 0;
  function update() {
    const g = G();
    if (!g) return;
    if (!lineIn._edited) lineIn.value = g.crews.line;
    if (!repIn._edited) repIn.value = g.crews.repair;
    instant.checked = !!(g.godOpts && g.godOpts.instant);
    noDis.checked = !!(g.godOpts && g.godOpts.noDisasters);
    for (const b of eraBtns) b.classList.toggle('past', b._y <= g.time.year);
  }
  function open() {
    if (!G().god) { const r = sim.act('god', { op: 'enable', value: true }); if (r.ok) ui.toast('God mode on (testing). Ctrl+Shift+G toggles this panel.', 'warn', 4000); }
    const y = Math.floor(G().time.year) + 1;
    if (+yearIn.value <= G().time.year) yearIn.value = String(Math.min(2025, y));
    lineIn._edited = repIn._edited = false;
    update();
    el.hidden = false;
  }
  function close() { el.hidden = true; }

  return {
    el,
    get open() { return !el.hidden; },
    get running() { return !!ff; },
    toggle(on) { if (on === true || (on === undefined && el.hidden)) open(); else close(); },
    close,
    cancel() { if (ff) { stopFF(true); return true; } return false; },
    reset() { if (ff) { ff = null; ffBack.hidden = true; ui.busy = false; } close(); },
    frame(dt) {
      if (ff) stepFF();
      if (dt > 0) fps = fps * 0.92 + (1 / dt) * 0.08;
      if (el.hidden) return;
      tStats += dt;
      if (tStats < 0.5) return;
      tStats = 0;
      update();
      const st = (renderer && renderer.stats) || {};
      let busy = 0, q = 0;
      try { const wv = sim.workView(); busy = wv.busy.line; q = wv.queued.length; } catch (e) { /* ignore */ }
      const g = G();
      setText(stats, `${Math.round(fps)} fps · ${st.calls ?? '–'} calls · ${st.triangles != null ? (st.triangles / 1000).toFixed(0) + 'k tris' : '–'} · JS ${st.jsMs != null ? st.jsMs.toFixed(1) : '–'} ms\n${g.projects.length} projects · crews ${busy}/${g.crews.line} busy · ${q} queued · ${money(g.fin.cash)}`);
    },
  };
}
