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
export const crewName = c => `${c.kind === 'repair' ? 'Repair' : 'Line'} crew ${c.slot + 1}`;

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
    title: crewName(c), subtitle: `${c.kind === 'repair' ? 'Repair truck' : 'Line truck (bucket)'} · ${STATE_SHORT[c.state] || c.state}`,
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
      h('div.btn-row.crl-foot', h('button.btn.btn-small', { onclick: () => { close(); ui.togglePanel('company'); } }, icon('company'), 'Hire or lay off crews…'))));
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
      setText(b.children[1], crewName(c));
      setText(b.children[2], STATE_SHORT[c.state] || c.state);
      setTone(b.children[2], (STATE[c.state] || [])[1] || '');
      const busy = c.projectId != null || c.targetId != null;
      setText(b.children[3], busy ? (c.label || '') + (c.stageLabel && c.state === 'work' ? ` · ${c.stageLabel}` : '') : (c.dest && c.dest.label ? c.dest.label : '—'));
      b.children[4].hidden = !busy;
      b.children[4].firstChild.style.width = ((busy ? c.progress || 0 : 0) * 100).toFixed(1) + '%';
      b.classList.toggle('on', sel === c.slot);
      b.dataset.tip = `${crewName(c)}: ${(STATE[c.state] || [c.state])[0]}${busy ? `\n${c.label} · ${Math.round((c.progress || 0) * 100)}%` : ''}\nClick to look at the truck and open its card.`;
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
