// What the crews are doing right now, for the renderer (trucks + progress bars) and the UI.
// Read-only. Positions are world coordinates in tile units (tile (x, y) centre = x + 0.5, y + 0.5).
import { workingProjects, stepWeights } from './actions.js';
import { nodeAccess, serviceTile, poleSpot } from './plant.js';
import { nodeCenter } from './network.js';

const STAGE_LABEL = { cable: 'Stringing street cable', drop: 'Installing drop', trench: 'Trenching', build: 'Building', upgrade: 'Upgrading', repair: 'Repairing', splice: 'Splicing homes', feeder: 'Stringing feeder', setup: 'Setting up' };

function headingOf(ax, ay, bx, by) { return Math.atan2(by - ay, bx - ax); }

// point at fraction t along a tile polyline (tile centres)
function along(path, t) {
  if (!path || !path.length) return null;
  let L = 0;
  for (let i = 1; i < path.length; i++) L += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  let d = Math.max(0, Math.min(1, t)) * L;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const sl = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d <= sl || i === path.length - 1) {
      const u = sl ? Math.min(1, d / sl) : 0;
      return { x: a[0] + (b[0] - a[0]) * u + 0.5, z: a[1] + (b[1] - a[1]) * u + 0.5, heading: headingOf(a[0], a[1], b[0], b[1]) };
    }
    d -= sl;
  }
  return { x: path[0][0] + 0.5, z: path[0][1] + 0.5, heading: 0 };
}

function atNode(S, n) {
  const a = nodeAccess(S, n), c = nodeCenter(n);
  return { x: a[0] + 0.5, z: a[1] + 0.5, heading: Math.abs(c[0] - a[0]) > Math.abs(c[1] - a[1]) ? Math.PI / 2 : 0, target: [c[0] + 0.5, c[1] + 0.5] };
}

export function workView(S) {
  const G = S.state, M = S.map;
  const crews = [], plans = [];
  const active = workingProjects(S);
  const activeIds = new Set(active.map(p => p.id));
  for (const p of active) {
    const a = p.apply || {};
    let pos = null, stage = 'build', targetType = null, targetId = null;
    if (p.kind === 'wire') {
      const w = p.w || (p.w = stepWeights(p));
      const k = Math.min(p.steps.length - 1, p.done || 0);
      const s = p.steps[k];
      if (!s) continue;
      if (s[0] === 0) {
        const x = s[1] % M.W, y = (s[1] / M.W) | 0;
        const prev = k > 0 && p.steps[k - 1][0] === 0 ? p.steps[k - 1][1] : s[1];
        const px = prev % M.W, py = (prev / M.W) | 0;
        const sp = poleSpot(M, x, y);
        pos = { x: x + 0.5, z: y + 0.5, heading: prev === s[1] ? 0 : headingOf(px, py, x, y), target: sp };
        stage = s[2] === 3 || s[2] === 4 ? 'trench' : 'cable';
        if ((p.done || 0) === 0 && p.progress < (w[0] || 0) * 0.3) stage = 'setup';
      } else {
        const b = S.bById.get(s[1]);
        if (!b) continue;
        const st = serviceTile(S, b) || [b.x, b.y];
        const f = b.foot || 1;
        pos = { x: st[0] + 0.5, z: st[1] + 0.5, heading: Math.abs(st[0] - b.x) > Math.abs(st[1] - b.y) ? Math.PI / 2 : 0, target: [b.x + f / 2, b.y + f / 2] };
        stage = 'drop'; targetType = 'building'; targetId = b.id; pos.ug = !!s[2];
      }
    } else if (a.t === 'link' || a.t === 'ug' || (a.t === 'upLink')) {
      const l = S.linkById.get(a.id);
      if (!l) continue;
      const moving = a.t !== 'upLink' || (p.dur > 0.035);
      pos = moving ? along(l.path, p.progress) : along(l.path, 0);
      // aim at the pole line of the tile the crew is on
      if (pos && !l.ug && a.t !== 'ug') { const tx = Math.floor(pos.x), ty = Math.floor(pos.z); pos.target = poleSpot(M, tx, ty); }
      stage = a.t === 'ug' ? 'trench' : a.t === 'link' ? (p.kind === 'feeder' ? 'feeder' : 'cable') : 'upgrade';
      targetType = 'link'; targetId = l.id;
    } else if (a.id != null && S.nodeById.get(a.id)) {
      const n = S.nodeById.get(a.id);
      pos = atNode(S, n);
      stage = a.t === 'node' ? 'build' : a.t === 'splice' ? 'splice' : 'upgrade';
      targetType = 'node'; targetId = n.id;
    } else if (a.t === 'batt' && a.ids && a.ids.length) {
      const n = S.nodeById.get(a.ids[Math.min(a.ids.length - 1, Math.floor(p.progress * a.ids.length))]);
      if (n) { pos = atNode(S, n); targetType = 'node'; targetId = n.id; }
      stage = 'upgrade';
    } else if ((a.t === 'brushUg' || a.t === 'ontBatt') && a.ids && a.ids.length) {
      const b = S.bById.get(a.ids[Math.min(a.ids.length - 1, Math.floor(p.progress * a.ids.length))]);
      if (b) { const st = serviceTile(S, b) || [b.x, b.y]; pos = { x: st[0] + 0.5, z: st[1] + 0.5, heading: 0, target: [b.x + 0.5, b.y + 0.5] }; targetType = 'building'; targetId = b.id; }
      stage = a.t === 'brushUg' ? 'trench' : 'upgrade';
    }
    if (!pos) pos = { x: (p.x || 0) + 0.5, z: (p.y || 0) + 0.5, heading: 0 };
    crews.push({ id: 'p' + p.id, kind: 'line', projectId: p.id, stage, stageLabel: STAGE_LABEL[stage] || 'Working', label: p.label, progress: Math.max(0, Math.min(1, p.progress)), x: pos.x, z: pos.z, heading: pos.heading || 0, target: pos.target || null, targetType, targetId, ug: !!pos.ug });
  }
  // repair crews go to the worst damage first (same order repairs() uses)
  const dmg = [];
  for (const n of G.nodes) if (n.dmg > 0) dmg.push(n);
  for (const l of G.links) if (l.dmg > 0) dmg.push(l);
  const pr = o => o.type === 'co' ? 100 : o.type === 'hub' ? 90 : o.a ? 50 : 30;
  dmg.sort((a, b) => pr(b) - pr(a));
  const rc = G.crews.repair + (G._prestaged > G.time.year ? 3 : 0);
  for (let i = 0; i < Math.min(rc, dmg.length); i++) {
    const o = dmg[i];
    const pos = o.path ? along(o.path, 0.5) : atNode(S, o);
    const prog = o.dmgMax ? Math.max(0, Math.min(1, 1 - o.dmg / o.dmgMax)) : 0;
    crews.push({ id: 'r' + o.id, kind: 'repair', projectId: null, stage: 'repair', stageLabel: STAGE_LABEL.repair, label: `Repair: ${o.dmgCause || 'damage'}`, progress: prog, x: pos.x, z: pos.z, heading: pos.heading || 0, target: pos.target || null, targetType: o.path ? 'link' : 'node', targetId: o.id });
  }
  // idle crews park at the first CO
  const co = G.nodes.find(n => n.type === 'co' && !n.constructing);
  const depot = co ? atNode(S, co) : null;
  const idleLine = Math.max(0, G.crews.line - active.length);
  const idleRepair = Math.max(0, G.crews.repair - Math.min(G.crews.repair, dmg.length));
  // planned work: survey stakes for street cable that isn't built yet, and homes waiting for a drop
  for (const p of G.projects) {
    if (p.kind !== 'wire') continue;
    const tiles = [], drops = [];
    for (let k = p.done || 0; k < p.steps.length; k++) {
      const s = p.steps[k];
      if (s[0] === 0) tiles.push([s[1] % M.W, (s[1] / M.W) | 0, s[2]]); else drops.push(s[1]);
    }
    plans.push({ projectId: p.id, active: activeIds.has(p.id), auto: !!p.auto, tiles, drops, progress: p.progress });
  }
  const queued = G.projects.filter(p => !activeIds.has(p.id)).map(p => {
    // markers stand on the street: node work at the node's access tile
    const n = p.apply && p.apply.id != null && p.apply.t !== 'link' && p.apply.t !== 'upLink' && p.apply.t !== 'ug' ? S.nodeById.get(p.apply.id) : null;
    const at = n ? nodeAccess(S, n) : [p.x || 0, p.y || 0];
    return { projectId: p.id, label: p.label, x: at[0] + 0.5, z: at[1] + 0.5, kind: p.kind || p.apply.t, blocked: !!(p.after && p.after.length) };
  });
  return { crews, plans, queued, idle: { line: idleLine, repair: idleRepair, depot }, rev: (G._rev.work || 0) };
}
