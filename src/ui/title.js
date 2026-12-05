// Title screen: New Game (seed + sandbox), Continue, How to Play.
import { h, icon } from './dom.js';
import { howToPlay } from './panels.js';
import { VERSION } from '../config.js';

const A = ['orange', 'citrus', 'mesa', 'arroyo', 'canyon', 'mission', 'palm', 'vista', 'rancho', 'laurel', 'jacaranda', 'sycamore', 'foothill', 'sunset'];
const B = ['grove', 'heights', 'valley', 'park', 'hills', 'gardens', 'ranch', 'springs', 'terrace', 'acres', 'flats', 'knolls'];
const OPTS_KEY = 'partyline.titleopts';
export const randomSeed = () => `${A[Math.random() * A.length | 0]}-${B[Math.random() * B.length | 0]}-${10 + (Math.random() * 90 | 0)}`;

export function createTitle(ui) {
  const seed = h('input.seed', { type: 'text', value: randomSeed(), spellcheck: 'false', 'aria-label': 'Map seed', maxlength: '40' });
  const reroll = h('button.icon-btn.reroll', { tip: 'Random seed', 'aria-label': 'Random seed', onclick: () => { seed.value = randomSeed(); } }, h('span', { text: '⟳' }));
  // the title options are remembered in this browser (testers start many games)
  let opts = {};
  try { opts = JSON.parse(localStorage.getItem(OPTS_KEY) || '{}') || {}; } catch (e) { opts = {}; }
  const remember = () => { try { localStorage.setItem(OPTS_KEY, JSON.stringify({ sandbox: sandbox.checked, tutorial: tutorial.checked, god: god.checked })); } catch (e) { /* storage blocked */ } };
  const sandbox = h('input', { type: 'checkbox', id: 'pl-sandbox', checked: !!opts.sandbox, onchange: () => remember() });
  const tutorial = h('input', { type: 'checkbox', id: 'pl-tutorial', checked: opts.tutorial !== false, onchange: () => remember() });
  const god = h('input', { type: 'checkbox', id: 'pl-god', checked: !!opts.god, onchange: () => remember() });
  const startNew = () => ui.startNew(seed.value.trim() || randomSeed(), sandbox.checked ? 'sandbox' : 'normal', { god: god.checked, tutorial: tutorial.checked });
  // New Game replaces the only save slot: ask first when there is a game to lose (also a save that
  // failed to load just now: it is still in the slot, and the player may want to keep it)
  const btnNew = h('button.btn.btn-primary.btn-big', { onclick: () => { if (saveInfo.ok || saveInfo.bad) askReplace(); else startNew(); } }, 'New Game');
  const askText = h('span');
  const btnReplace = h('button.btn.btn-danger.btn-small', { onclick: () => { askRow.hidden = true; startNew(); } }, 'Start new game');
  const askRow = h('div.title-ask', { role: 'alert' }, askText, h('div.btn-row', h('button.btn.btn-ghost.btn-small', { onclick: () => cancelAsk() }, 'Cancel'), btnReplace));
  askRow.hidden = true;
  const noteEl = h('p.title-note', { role: 'status' });
  noteEl.hidden = true;
  let saveInfo = { ok: false };
  function askReplace() {
    askText.textContent = saveInfo.bad ? 'This replaces the saved game that could not be loaded (it is still stored in this browser). Start a new game anyway?' : `This replaces your saved game${saveInfo.year ? ` (${saveInfo.year}${saveInfo.seed ? ', ' + saveInfo.seed : ''})` : ''}. Start a new game anyway?`;
    askRow.hidden = false;
    setTimeout(() => btnReplace.focus({ preventScroll: true }), 20);
  }
  function cancelAsk() { if (askRow.hidden) return false; askRow.hidden = true; btnNew.focus({ preventScroll: true }); return true; }
  function note(msg, tone) {
    noteEl.textContent = msg || '';
    noteEl.className = 'title-note' + (tone ? ' tone-' + tone : '');
    noteEl.hidden = !msg;
  }
  // a quick look at the save slot (no full load): its year, seed and whether this version can read it
  function peekSave() {
    let save = null;
    try { save = localStorage.getItem('partyline.save'); } catch (e) { save = null; }
    if (!save) return { ok: false };
    const head = save.slice(0, 4000);
    const v = /^\{"version":(\d+)/.exec(head);
    const m = /"time":\{"year":([0-9.]+)/.exec(head) || /"time":\{"year":([0-9.]+)/.exec(save);
    const sm = /"seed":"([^"]*)"/.exec(save.slice(0, 400));
    if (!v || +v[1] !== VERSION || !m) return { ok: false, stale: true };
    return { ok: true, year: Math.floor(+m[1]), seed: sm ? sm[1] : '' };
  }
  const contInfo = h('span.cont-info');
  const btnCont = h('button.btn.btn-big', { onclick: () => ui.continueGame() }, 'Continue', contInfo);
  const btnHelp = h('button.btn.btn-ghost.btn-big', { onclick: () => toggleHelp() }, icon('help'), 'How to Play');
  const help = h('div.title-help.panel', h('div.panel-head', h('h2', { text: 'How to Play' }), h('button.icon-btn', { 'aria-label': 'Close', onclick: () => toggleHelp(false) }, icon('close'))), h('div.panel-body', howToPlay()));
  help.hidden = true;
  const card = h('div.title-card.panel',
    h('div.title-kicker', { text: 'Independent telco · Southern California · 1984–2025' }),
    h('h1.title-logo', h('span.tl-1', { text: 'Party Line' }), h('span.tl-2', { text: 'Traffic Engineer' })),
    h('p.title-pitch', { text: 'Keep the calls connecting and the data flowing as your sleepy suburb grows up: from party lines and crossbar switches to dial-up, DSL, fiber and cell towers — through earthquakes, regulators and bondholders.' }),
    h('div.title-new',
      h('label.lab-small', { for: 'pl-seed', text: 'Map seed' }),
      h('div.seed-row', seed, reroll),
      h('div.title-checks',
        h('label.check', tutorial, h('span', { text: 'Tutorial ' }), h('span.muted', { text: '(wire your first home)' })),
        h('label.check', sandbox, h('span', { text: 'Sandbox ' }), h('span.muted', { text: '(no fines, money tap)' })),
        h('label.check', { tip: 'God mode (testing)\nJump to any era, add money and crews, trigger disasters. Ctrl+Shift+G in game.' }, god, h('span', { text: 'God mode ' }), h('span.muted', { text: '(testing)' })))),
    h('div.title-btns', btnNew, btnCont, btnHelp),
    askRow, noteEl,
    h('div.title-foot', h('span', { text: 'Press ' }), h('kbd', { text: 'H' }), h('span', { text: ' in game for controls · ' }), h('kbd', { text: 'Space' }), h('span', { text: ' pauses' })));
  seed.id = 'pl-seed';
  seed.addEventListener('keydown', e => { if (e.key === 'Enter') btnNew.click(); });
  const el = h('div.title', h('div.title-bg'), card, help);
  el.hidden = true;
  ui.root.appendChild(el);
  // bad: the save failed to load (damaged): stop offering it (New Game still asks before replacing it)
  function refresh(bad) {
    saveInfo = bad ? { ok: false, stale: true, bad: true } : peekSave();
    btnCont.disabled = !saveInfo.ok;
    contInfo.textContent = saveInfo.ok ? ` · ${saveInfo.year}` : '';
    btnCont.dataset.tip = saveInfo.ok ? `Continue your saved game${saveInfo.seed ? `\nMap seed: ${saveInfo.seed}` : ''}`
      : saveInfo.stale ? 'Your saved game is from an older version of Party Line and can\'t be continued.' : 'No saved game yet';
    if (saveInfo.stale && !bad) note('Your saved game is from an older version of Party Line (or damaged) and can\'t be continued. A new game will replace it.', 'warn');
  }
  function toggleHelp(on) { help.hidden = on === undefined ? !help.hidden : !on; card.classList.toggle('dim', !help.hidden); }

  return {
    el,
    get open() { return !el.hidden; },
    show() {
      note('');
      askRow.hidden = true;
      refresh();
      toggleHelp(false);
      el.hidden = false;
      setTimeout(() => (saveInfo.ok ? btnCont : btnNew).focus({ preventScroll: true }), 30);
    },
    refresh,
    note,
    hide() { el.hidden = true; },
    toggleGod() { god.checked = !god.checked; remember(); },
    escape() { if (!help.hidden) { toggleHelp(false); return true; } return cancelAsk(); },
  };
}
