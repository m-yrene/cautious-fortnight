// Title screen: New Game (seed + sandbox), Continue, How to Play.
import { h, icon } from './dom.js';
import { howToPlay } from './panels.js';

const A = ['orange', 'citrus', 'mesa', 'arroyo', 'canyon', 'mission', 'palm', 'vista', 'rancho', 'laurel', 'jacaranda', 'sycamore', 'foothill', 'sunset'];
const B = ['grove', 'heights', 'valley', 'park', 'hills', 'gardens', 'ranch', 'springs', 'terrace', 'acres', 'flats', 'knolls'];
export const randomSeed = () => `${A[Math.random() * A.length | 0]}-${B[Math.random() * B.length | 0]}-${10 + (Math.random() * 90 | 0)}`;

export function createTitle(ui) {
  const seed = h('input.seed', { type: 'text', value: randomSeed(), spellcheck: 'false', 'aria-label': 'Map seed', maxlength: '40' });
  const reroll = h('button.icon-btn.reroll', { tip: 'Random seed', 'aria-label': 'Random seed', onclick: () => { seed.value = randomSeed(); } }, h('span', { text: '⟳' }));
  const sandbox = h('input', { type: 'checkbox', id: 'pl-sandbox' });
  const btnNew = h('button.btn.btn-primary.btn-big', { onclick: () => ui.startNew(seed.value.trim() || randomSeed(), sandbox.checked ? 'sandbox' : 'normal') }, 'New Game');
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
      h('label.check', sandbox, h('span', { text: 'Sandbox ' }), h('span.muted', { text: '(no fines, money tap)' }))),
    h('div.title-btns', btnNew, btnCont, btnHelp),
    h('div.title-foot', h('span', { text: 'Press ' }), h('kbd', { text: 'H' }), h('span', { text: ' in game for controls · ' }), h('kbd', { text: 'Space' }), h('span', { text: ' pauses' })));
  seed.id = 'pl-seed';
  seed.addEventListener('keydown', e => { if (e.key === 'Enter') btnNew.click(); });
  const el = h('div.title', h('div.title-bg'), card, help);
  el.hidden = true;
  ui.root.appendChild(el);
  function toggleHelp(on) { help.hidden = on === undefined ? !help.hidden : !on; card.classList.toggle('dim', !help.hidden); }

  return {
    el,
    get open() { return !el.hidden; },
    show() {
      let save = null;
      try { save = localStorage.getItem('partyline.save'); } catch (e) { save = null; }
      btnCont.disabled = !save;
      contInfo.textContent = '';
      if (save) {
        const m = /"year":\s*([0-9.]+)/.exec(save.slice(0, 4000)) || /"time":\{"year":([0-9.]+)/.exec(save);
        const sm = /"seed":"([^"]*)"/.exec(save.slice(0, 400));
        if (m) contInfo.textContent = ` · ${Math.floor(+m[1])}`;
        btnCont.dataset.tip = sm ? `Continue your saved game\nMap seed: ${sm[1]}` : 'Continue your saved game';
      }
      toggleHelp(false);
      el.hidden = false;
      setTimeout(() => (save ? btnCont : btnNew).focus({ preventScroll: true }), 30);
    },
    hide() { el.hidden = true; },
    escape() { if (!help.hidden) { toggleHelp(false); return true; } return false; },
  };
}
