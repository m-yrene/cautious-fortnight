// Alert cards: the first pending decision of sim.state.alerts as a modal, else its first compact card
// (a compact card never hides a required decision queued behind it), plus the game-over results screen.
import { h, icon, glossText, termChip, money, fmtNum } from './dom.js';
import { GLOSSARY, GRADES } from '../config.js';

const COMPACT = new Set(['tower', 'auto']);
const KIND_LABEL = {
  era: 'Era shift', disaster: 'Disaster', warning: 'Warning', fine: 'Public Utilities Commission', reg: 'Public Utilities Commission',
  bond: 'Notice from the Bondholders', tower: 'Business opportunity', auto: 'Network engineering', saturation: 'Traffic alert',
};

export function createAlerts(ui) {
  const { sim } = ui;
  const backdrop = h('div.modal-back.alert-back'); backdrop.hidden = true;
  const compactHost = h('div.alert-compact-host');
  ui.layer.append(backdrop, compactHost);
  let shownId = null, card = null;
  // the results card of a finished game that was loaded after its game-over alert had been answered
  let results = null;
  const isModal = a => !COMPACT.has(a.kind || 'auto');
  const queue = () => (sim.state && sim.state.alerts) || [];
  const current = () => queue().find(isModal) || results || queue()[0] || null;

  function close() {
    if (card) card.remove();
    card = null; shownId = null;
    backdrop.hidden = true;
    backdrop.replaceChildren();
  }

  function choose(al, c) {
    if (al.synthetic) { results = null; close(); ui.afterAlert(); return; }
    const r = sim.act('alert', { id: al.id, choice: c.key });
    if (r && r.ok === false && r.msg) ui.toast(r.msg, 'bad');
    if (al.focus && /show me/i.test(c.label || '')) ui.focus(al.focus.x, al.focus.y);
    close();
    ui.afterAlert();
    ui.refreshInspector(true);
  }

  function build(al) {
    const kind = al.kind || 'auto';
    if (kind === 'gameover') return buildGameOver(al);
    const compact = COMPACT.has(kind);
    const yr = Math.floor(al.y || sim.state.time.year);
    const more = queue().length - 1;
    const head = h('div.al-head',
      h('div.al-kicker', kind === 'era' ? `Era shift · ${yr}` : (KIND_LABEL[kind] || 'Notice')),
      more > 0 ? h('div.al-more', { text: `+${more} more` }) : null);
    if (kind === 'fine' || kind === 'reg') head.prepend(h('div.al-seal', h('span', { text: 'PUC' })));
    if (kind === 'disaster' || kind === 'warning') head.prepend(icon('warn', 'al-ico'));
    const termsInText = new Set();
    const body = h('p.al-text', glossText(al.text || ''));
    body.querySelectorAll('[data-term]').forEach(s => termsInText.add(s.dataset.term));
    const extraTerms = (al.terms || []).filter(t => GLOSSARY[t] && !termsInText.has(t));
    const choices = h('div.al-choices');
    for (const c of al.choices || [{ key: 'ok', label: 'OK' }]) {
      choices.append(h('button.al-choice', { onclick: () => choose(al, c) }, h('span.al-c-lab', { text: c.label }), c.hint ? h('span.al-c-hint', { text: c.hint }) : null));
    }
    const showMe = al.focus && !(al.choices || []).some(c => /show me/i.test(c.label || ''))
      ? h('button.btn.btn-ghost', { onclick: () => ui.focus(al.focus.x, al.focus.y) }, icon('target'), 'Show me') : null;
    const c = h(`section.alert.panel.al-${kind}${compact ? '.al-compact' : ''}`, { role: 'dialog', 'aria-modal': compact ? 'false' : 'true', 'aria-label': al.title },
      head,
      h('h2.al-title', { text: al.title }),
      body,
      extraTerms.length ? h('div.chips', extraTerms.map(termChip)) : null,
      h('div.al-foot', showMe, choices));
    if (compact) { compactHost.appendChild(c); backdrop.hidden = true; }
    else { backdrop.appendChild(c); backdrop.hidden = false; }
    const first = choices.querySelector('button');
    if (first && !compact) setTimeout(() => first.focus({ preventScroll: true }), 30);
    return c;
  }

  function buildGameOver(al) {
    let r = al.result;
    if (!r) { try { r = sim.finalScore(); } catch (e) { r = {}; } }
    const g = r.grade || 'F';
    const years = (r.years || []).slice();
    const yl = h('div.go-years');
    for (const y of years) {
      const v = Math.max(0, Math.min(1, (-Math.log10(Math.max(1e-7, 1 - y.avail)) - 1) / 4.5));
      const gy = GRADES.find(G => y.avail >= G.min) || GRADES[GRADES.length - 1];
      yl.append(h('div.go-yr', { tip: `${y.y}\n${(y.avail * 100).toFixed(3)}% of calls connected (${gy.label})` },
        h('span.go-yr-bar', { class: 'g-' + gy.label.replace('+', 'p'), style: { height: Math.max(4, v * 56) + 'px' } }), h('span.go-yr-lab', { text: String(y.y).slice(2) })));
    }
    const stat = (k, v) => h('div.go-stat', h('div.go-k', { text: k }), h('div.go-v', { text: v }));
    const c = h('section.gameover.panel', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Final results' },
      h('div.go-kicker', { text: 'Final results · 1984 – 2025' }),
      h('h1.go-title', { text: al.title || 'You Made It' }),
      h('p.go-sub', { text: r.won ? 'You kept three nines or better. The town never stopped talking.' : 'You made it to the end, but the network wasn\'t reliable enough to win (99.9% needed).' }),
      h('div.go-hero', h('div.go-score', h('div.go-k', { text: 'Score' }), h('div.go-big', { text: fmtNum(r.score || 0) })),
        h('div.go-grade', h('span.grade.big.g-' + g.replace('+', 'p'), { text: g }), h('div.go-gname', { text: r.gradeName || '' }), h('div.go-mult', { text: `× ${r.mult || 1} multiplier` }))),
      h('div.go-stats', stat('Availability', r.availText || '—'), stat('Data moved', fmtNum(r.dataTB || 0) + ' TB'), stat('Lines', fmtNum(r.lines || 0)), stat('Broadband subs', fmtNum(r.bb || 0)), stat('Cash', money(r.cash || 0)), stat('Debt', money(r.debt || 0))),
      years.length ? h('div.go-years-wrap', h('div.go-k', { text: 'Availability by year' }), yl) : null,
      h('div.go-foot',
        h('button.btn.btn-ghost', { onclick: () => choose(al, { key: 'ok', label: '' }) }, 'Look around the map'),
        h('button.btn.btn-primary', { onclick: () => { choose(al, { key: 'ok', label: '' }); ui.showTitle(); } }, 'New Game')));
    backdrop.appendChild(c); backdrop.hidden = false;
    return c;
  }

  return {
    get open() { return !!card && !card.classList.contains('al-compact'); },
    get id() { return shownId; },
    // a required decision (anything but a compact card) is waiting, shown yet or not
    get pendingModal() { return !!results || queue().some(isModal); },
    showResults() { results = { id: 'results', kind: 'gameover', synthetic: true }; },
    close,
    reset() { results = null; close(); },
    frame() {
      const al = current();
      const id = al ? al.id : null;
      if (id === shownId) return;
      close();
      if (al) { shownId = id; card = build(al); }
    },
  };
}
