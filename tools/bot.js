// A simple heuristic player. Used by tests (balance + crash checks) and `npm run sim`.
import { stepMonth } from '../src/sim.js';
import { buildNode, buildLink, upgradeOptions, applyUpgrade, resolveDialog, borrow, repay, quoteNode } from '../src/actions.js';
import { nodeById, cheb, parentFeeder, linkMbps } from '../src/network.js';
import { yearOf } from '../src/util.js';
import { SWITCHES } from '../src/config.js';

const up = (s, ent, key) => {
  const o = upgradeOptions(s, ent).find((x) => x.key === key);
  return o && o.ok ? applyUpgrade(s, ent, key).ok : false;
};
const has = (s, ent, key) => upgradeOptions(s, ent).some((x) => x.key === key);

export function botTurn(s, opts = {}) {
  const y = yearOf(s.month);
  const cos = s.nodes.filter((n) => n.type === 'co');
  const hub = s.nodes.find((n) => n.type === 'hub');
  const reserve = opts.reserve ?? 150000;

  // dialogs
  while (s.dialogs.length) {
    const d = s.dialogs[0];
    if (d.kind === 'case') resolveDialog(s, s.cash > d.options[0].args.amount * 0.5 ? 0 : 1);
    else if (d.kind === 'caf') resolveDialog(s, 0);
    else if (d.kind === 'refi') resolveDialog(s, 1);
    else resolveDialog(s, 0);
  }
  if (s.over) return;
  if (s.cash < 80000 && s.mode === 'normal') borrow(s);

  // 1. trunk, hub, switch capacity
  for (const l of s.links) {
    if (l.kind === 'feeder') {
      if ((l._util || 0) > 0.85) up(s, l, 'pairs') || up(s, l, 'fiber');
      continue;
    }
    if ((l._util || 0) > 0.6) {
      if (l.media === 'copper') up(s, l, 't1');
      else if (l.media === 't1') up(s, l, 't3') || up(s, l, 'fiber');
      else if (l.media === 't3') up(s, l, 'fiber');
      else up(s, l, 'optics');
    }
  }
  if ((hub._util || 0) > 0.6) {
    const order = ['up-t1', 'up-t3', 'up-fiber', 'up-optics'];
    for (const k of order) if (up(s, hub, k)) break;
  }
  if (y >= 1991.6) up(s, hub, 'meetme');
  if (y >= 1998.5 && s.cash > 1e6) up(s, hub, 'ix');
  if (y >= 2008.7 && s.cash > 1e6) up(s, hub, 'cdn');

  for (const co of cos) {
    const a = co._agg;
    if (!a) continue;
    if (co.sw === 'analog' && y >= 1986 && (a.swUtil > 0.6 || a.lines > co.ports * 0.8)) up(s, co, 'sw-digital');
    if (co.sw !== 'soft' && y >= 2006 && s.cash > 2e6) up(s, co, 'sw-soft');
    if (a.lines > co.ports * 0.8 || a.swBlock > 0.005) up(s, co, 'ports');
    if (y >= 1991.6 && (co.modems === 0 || a.modemUtil > 0.7)) up(s, co, 'modems');
    if (y >= 1999.2) up(s, co, 'dslam');
    if (y >= 2003 && s.cash > reserve * 3) up(s, co, 'gen');
    if (y >= 2005 && s.cash > reserve * 6) { up(s, co, 'olt'); }
    if (co.olt && !co.fttp && s.cash > reserve * 10) up(s, co, 'fttp');
    if (co.fttp?.progress >= 1) { up(s, co, 'ontbatt'); up(s, co, 'retire'); }
    if (co.olt && y >= 2012 && co.olt === 'bpon') up(s, co, 'olt');
    if (co.olt === 'gpon' && y >= 2019) up(s, co, 'olt');
    if (y >= 2012 && !co.eew) up(s, co, 'eew');
    if (s.cash > reserve * 4 && (co.copperBuilt < y - 40)) up(s, co, 'rehab');
  }

  // 2. cell towers and ISPs: connect them
  for (const n of s.nodes) {
    if ((n.type === 'tower' && !n.lost) || (n.type === 'isp' && n.alive && hub.meetme)) {
      const connected = s.links.some((l) => l.a === n.id || l.b === n.id);
      if (!connected) {
        const near = [...cos, hub].sort((p, q) => cheb(p.x, p.y, n.x, n.y) - cheb(q.x, q.y, n.x, n.y))[0];
        if (cheb(near.x, near.y, n.x, n.y) < 10) buildLink(s, near.id, n.id, false, n.type === 'tower' && n.gen >= 5 ? 'fiber' : 'copper');
      } else if (n.type === 'tower') {
        const l = s.links.find((x) => x.a === n.id || x.b === n.id);
        if ((n._ratio ?? 1) < 1) {
          if (l.media === 'copper') up(s, l, 't1');
          else if (l.media === 't1') up(s, l, 't3') || up(s, l, 'fiber');
          else if (l.media === 't3') up(s, l, 'fiber');
          else up(s, l, 'optics');
        }
      }
    }
  }

  // 3. coverage: chase held orders
  const held = s.buildings.filter((b) => b.svc && b.svc.held > 0);
  held.sort((a, b) => b.svc.held - a.svc.held);
  let builds = 0;
  for (const b of held) {
    if (builds >= 2) break;
    if (b.svc.coverable) {
      // capacity problem: try to add ports/pairs at the serving node
      const n = nodeById(s, b.svc.node);
      if (n?.type === 'cab') { const f = parentFeeder(s, n); if (f) up(s, f, 'pairs') || up(s, f, 'fiber'); }
      if (n?.type === 'ext') up(s, n, 'to-cab');
      continue;
    }
    const nearCo = cos.map((c) => cheb(c.x, c.y, b.x, b.y)).sort((p, q) => p - q)[0] ?? 99;
    let type = b.type === 'ranch' ? 'ext' : nearCo <= 8 ? 'cab' : 'co';
    if (type === 'co' && s.cash < 700000) type = 'cab';
    let spots = [[b.x, b.y]];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) spots.push([b.x + dx, b.y + dy]);
    for (const [x, yy] of spots) {
      const q = quoteNode(s, type, x, yy);
      if (q.ok && s.cash - q.cost > reserve * 0.3) {
        const r = buildNode(s, type, x, yy);
        if (r.ok) { builds++; break; }
      }
    }
  }

  // 4. noisy cabinets → more power
  for (const co of cos) {
    const noisy = s.buildings.some((b) => b.svc?.co === co.id && b.svc.tech === 'noisy' && nodeById(s, b.svc.node)?.type === 'cab');
    if (noisy) up(s, co, 'power');
  }
  // 5. ditch debt when flush
  if (s.cash > 3e6) repay(s, 1e6);
}

export function playGame(s, opts = {}) {
  while (!s.over) {
    botTurn(s, opts);
    if (s.over) break;
    stepMonth(s);
    if (opts.onMonth) opts.onMonth(s);
  }
  return s.result;
}
