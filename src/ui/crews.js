// Crews (FIX_PLAN N14): the crew card shown in the inspector for a clicked truck, and the HUD crew list.
// Everything comes from sim.workView().crews (matched by slot); the UI only formats it. While a crew's
// card is open the renderer draws its route and destination (renderer.setCrewFocus, when it has it).
import { TILE_KFT } from '../config.js';
import { h, icon, setText, setTone, syncList } from './dom.js';

const STATE = {
  drive: ['Driving to the job', 'warn'],
  work: ['On site, working', 'good'],
  return: ['Heading back to the depot', ''],
  idle: ['Parked at the depot', ''],
};
const STATE_SHORT = { drive: 'Driving', work: 'Working', return: 'Returning', idle: 'Parked' };
// Crews are numbered per kind (Line crew 1, 2, 3 · Repair crew 1), not by the sim's global truck slot.
// A crew keeps its number for as long as it is employed (firing crew 2 leaves crew 3 as crew 3); a new
// hire takes the lowest free number. The numbers belong to one game (sim.state) and are display only.
const numbers = new WeakMap(); // sim.state -> { line: Map(slot -> n), repair: Map(slot -> n) }
function crewNumbers(sim, crews) {
  let N = numbers.get(sim.state);
  if (!N) { N = { line: new Map(), repair: new Map() }; numbers.set(sim.state, N); }
  for (const kind of ['line', 'repair']) {
    const m = N[kind], mine = crews.filter(c => (c.kind === 'repair' ? 'repair' : 'line') === kind).sort((a, b) => a.slot - b.slot);
    const live = new Set(mine.map(c => c.slot));
    for (const slot of [...m.keys()]) if (!live.has(slot)) m.delete(slot);
    const used = new Set(m.values());
    for (const c of mine) if (!m.has(c.slot)) { let n = 1; while (used.has(n)) n++; used.add(n); m.set(c.slot, n); }
  }
  return N;
}
function workCrews(sim) {
  let wv = null;
  try { wv = sim.workView ? sim.workView() : null; } catch (e) { wv = null; }
  return wv ? wv.crews : [];
}
export const crewName = (sim, c, crews) => {
  const kind = c.kind === 'repair' ? 'repair' : 'line';
  const n = crewNumbers(sim, crews || workCrews(sim))[kind].get(c.slot);
  return `${kind === 'repair' ? 'Repair' : 'Line'} crew ${n != null ? n : c.slot + 1}`;
};

// Length of a tile route (tile units) and how much of it is left at routeT.
function routeLeft(c) {
  const r = c.route;
  if (!r || r.length < 2) return 0;
  let L = 0;
  for (let i = 1; i < r.length; i++) L += Math.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]);
  return L * (1 - Math.max(0, Math.min(1, c.routeT ?? 1)));
}

function findCrew(sim, slot) {
  let wv = null;
  try { wv = sim.workView ? sim.workView() : null; } catch (e) { wv = null; }
  return wv ? wv.crews.find(c => c.slot === slot) || null : null;
}

// ETA while driving: measured from how fast routeT moves on screen (no game rules re-derived here).
const eta = new Map(); // slot -> {t, routeT, rate}
function etaText(sim, c) {
  if (!(c.state === 'drive' || c.state === 'return') || !c.route) { eta.delete(c.slot); return ''; }
  if (sim.state.time.paused) return 'paused';
  const now = performance.now() / 1000, e = eta.get(c.slot);
  if (!e || c.routeT < e.routeT || now - e.t > 5) { eta.set(c.slot, { t: now, routeT: c.routeT, rate: e && c.routeT >= e.routeT ? e.rate : 0 }); return ''; }
  const dt = now - e.t;
  if (dt > 0.4) {
    const r = (c.routeT - e.routeT) / dt;
    e.rate = e.rate ? e.rate * 0.6 + r * 0.4 : r;
    e.t = now; e.routeT = c.routeT;
  }
  if (!(e.rate > 1e-5)) return '';
  const s = (1 - c.routeT) / e.rate;
  return s < 1.5 ? 'arriving' : s < 90 ? `≈ ${Math.round(s)} s` : `≈ ${Math.round(s / 60)} min`;
}

// sim.inspect-shaped data for the inspector: {title, subtitle, rows, bars, focus}
export function crewInspect(sim, slot, routeShown) {
  const c = findCrew(sim, slot);
  if (!c) return null;
  const [st, tone] = STATE[c.state] || [c.state, ''];
  const busy = c.projectId != null || c.targetId != null;
  const rows = [['State', st, tone]];
  if (busy) rows.push(['Job', c.label || '—']);
  if (c.state === 'work' && c.stageLabel) rows.push(['Stage', c.stageLabel]);
  if (c.dest && c.dest.label && c.dest.label !== c.label) rows.push([c.state === 'work' ? 'Site' : c.state === 'idle' ? 'Parked at' : 'Heading to', c.dest.label]);
  const left = routeLeft(c);
  if ((c.state === 'drive' || c.state === 'return') && left > 0.05) {
    const e = etaText(sim, c);
    rows.push(['Still to drive', `${left.toFixed(0)} tiles · ${(left * TILE_KFT).toFixed(2)} kft${e ? ' · ' + e : ''}`]);
  }
  const bars = busy ? [{ label: c.kind === 'repair' ? 'Repaired' : 'Progress', value: c.progress || 0, text: Math.round((c.progress || 0) * 100) + '%', tone: 'good' }] : [];
  return {
    title: crewName(sim, c), subtitle: `${c.kind === 'repair' ? 'Repair truck' : 'Line truck (bucket)'} · ${STATE_SHORT[c.state] || c.state}`,
    rows, bars, actions: [], terms: [], focus: { x: c.x - 0.5, y: c.z - 0.5 }, crew: c,
    note: routeShown && (c.state === 'drive' || c.state === 'return') ? 'Its route and where it is heading are drawn on the map.' : '',
  };
}

// HUD popover: every truck with its state, job and progress. Click a row: camera to the truck + its card.
export function createCrewList(ui) {
  const { sim } = ui;
  const list = h('div.crl-list', { role: 'list' });
  const sum = h('div.crl-sum');
  const el = h('div.crew-list.panel', { role: 'dialog', 'aria-label': 'Crews' },
    h('div.panel-head', icon('truck'), h('h2', { text: 'Crews' }), h('button.icon-btn', { 'aria-label': 'Close', tip: 'Close (Esc)', onclick: () => close() }, icon('close'))),
    h('div.crl-body', sum, list,
      h('div.btn-row.crl-foot', h('button.btn.btn-small', { onclick: () => { close(); ui.openPanel('company'); } }, icon('company'), 'Hire or lay off crews…'))));
  el.hidden = true;
  ui.layer.appendChild(el);
  let anchor = null, t = 0;

  function open(a) {
    anchor = a || anchor;
    el.hidden = false;
    update();
    place();
  }
  function close() { el.hidden = true; }
  function place() {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect(), lr = ui.layer.getBoundingClientRect();
    const w = el.offsetWidth || 340;
    el.style.left = Math.max(8, Math.min(lr.width - w - 8, r.left - lr.left + r.width / 2 - w / 2)) + 'px';
    el.style.top = (r.bottom - lr.top + 6) + 'px';
  }
  function update() {
    let wv = null;
    try { wv = sim.workView ? sim.workView() : null; } catch (e) { wv = null; }
    if (!wv) return;
    const crews = [...wv.crews].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'line' ? -1 : 1) || a.slot - b.slot);
    setText(sum, `${wv.busy.line} of ${crews.filter(c => c.kind === 'line').length} line crews busy · ${wv.busy.repair} repair crews out · ${wv.queued.length} project${wv.queued.length === 1 ? '' : 's'} queued`);
    const sel = ui.selection && ui.selection.type === 'crew' ? ui.selection.id : null;
    syncList(list, crews, () => {
      const b = h('button.crl-row', { role: 'listitem' },
        h('span.crl-ico'), h('span.crl-name'), h('span.crl-state'), h('span.crl-job'), h('span.crl-bar', h('span')));
      b.addEventListener('click', () => {
        const c = findCrew(sim, b._slot);
        if (!c) return;
        ui.focus(c.x - 0.5, c.z - 0.5, 1.8);
        ui.select({ type: 'crew', id: c.slot });
      });
      return b;
    }, (b, c) => {
      if (b._kind !== c.kind) { b._kind = c.kind; b.children[0].replaceChildren(icon(c.kind === 'repair' ? 'bolt' : 'truck')); }
      b._slot = c.slot;
      const name = crewName(sim, c, wv.crews);
      setText(b.children[1], name);
      setText(b.children[2], STATE_SHORT[c.state] || c.state);
      setTone(b.children[2], (STATE[c.state] || [])[1] || '');
      const busy = c.projectId != null || c.targetId != null;
      setText(b.children[3], busy ? (c.label || '') + (c.stageLabel && c.state === 'work' ? ` · ${c.stageLabel}` : '') : (c.dest && c.dest.label ? c.dest.label : '—'));
      b.children[4].hidden = !busy;
      b.children[4].firstChild.style.width = ((busy ? c.progress || 0 : 0) * 100).toFixed(1) + '%';
      b.classList.toggle('on', sel === c.slot);
      b.dataset.tip = `${name}: ${(STATE[c.state] || [c.state])[0]}${busy ? `\n${c.label} · ${Math.round((c.progress || 0) * 100)}%` : ''}\nClick to look at the truck and open its card.`;
    });
  }
  return {
    el,
    get open() { return !el.hidden; },
    toggle(a) { if (el.hidden) open(a); else close(); },
    close,
    frame(dt) { if (el.hidden) return; t += dt; if (t > 0.25) { t = 0; update(); place(); } },
  };
}
