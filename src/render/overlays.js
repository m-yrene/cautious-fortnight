// Tool previews (rect / path / point ghost) and selection highlights (serving rect, route, box).
import * as THREE from 'three';
import { Ribbon } from './ribbon.js';
import { rectOutline } from './network.js';
import { poleModel } from './netmodels.js';
import { lin } from './materials.js';
import { createSpotCache } from './poles.js';

export function createOverlays(sim, U, terrain, group, getHeight) {
  const OK = lin(0x3ecf6a), BAD = lin(0xff4a4a), SEL = lin(0xffe36e), ROUTE = lin(0x35e0ff);
  const basic = (opacity, depthTest = false) => new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity, depthWrite: false, depthTest, side: THREE.DoubleSide });
  // --- preview ---
  const prevFill = new THREE.Mesh(new THREE.BufferGeometry(), basic(0.28));
  const prevLine = new THREE.Mesh(new THREE.BufferGeometry(), basic(0.9));
  prevFill.renderOrder = 10; prevLine.renderOrder = 11;
  prevFill.frustumCulled = prevLine.frustumCulled = false;
  const ghostMat = new THREE.MeshBasicMaterial({ color: 0x3ecf6a, transparent: true, opacity: 0.45, depthWrite: false });
  const ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), ghostMat);
  ghost.renderOrder = 10;
  const ghostEdges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }));
  ghost.add(ghostEdges);
  const tickMat = new THREE.MeshBasicMaterial({ color: 0x3ecf6a, transparent: true, opacity: 0.7, depthWrite: false });
  const ticks = new THREE.InstancedMesh(poleModel().build(), tickMat, 400);
  ticks.frustumCulled = false; ticks.renderOrder = 11;
  for (const o of [prevFill, prevLine, ghost, ticks]) { o.visible = false; group.add(o); }
  // wire tool: planned street cable along the pole spots, pole ticks, highlighted homes + drops
  const wireLine = new THREE.Mesh(new THREE.BufferGeometry(), basic(0.92));
  const wireHomes = new THREE.Mesh(new THREE.BufferGeometry(), basic(0.9));
  wireLine.renderOrder = 11; wireHomes.renderOrder = 11;
  wireLine.frustumCulled = wireHomes.frustumCulled = false;
  const WT_CAP = 1024;
  const wireTicks = new THREE.InstancedMesh(poleModel().build(), new THREE.MeshBasicMaterial({ color: 0x3ecf6a, transparent: true, opacity: 0.85, depthWrite: false }), WT_CAP);
  wireTicks.frustumCulled = false; wireTicks.renderOrder = 11;
  for (const o of [wireLine, wireHomes, wireTicks]) { o.visible = false; group.add(o); }
  let SP = null;

  const m4 = new THREE.Matrix4();
  function setPreview(p) {
    prevFill.visible = prevLine.visible = ghost.visible = ticks.visible = false;
    wireLine.visible = wireHomes.visible = wireTicks.visible = false;
    if (!p) return;
    const col = p.ok === false ? BAD : OK;
    const hex = p.ok === false ? 0xff4a4a : 0x3ecf6a;
    if (p.wire) wirePreview(p.wire, col, hex);
    if (p.rect) {
      const r = normRect(p.rect);
      const fill = new Ribbon();
      for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) {
        const c = (x, z) => [x, terrain.groundH(x, z) + 0.12, z];
        fill.quad(c(x, y), c(x + 1, y), c(x + 1, y + 1), c(x, y + 1), col);
        if (fill.size > 200000) break;
      }
      setGeo(prevFill, fill); prevFill.visible = true;
      const ol = new Ribbon(); rectOutline(ol, terrain, r, 0.14, col, 0.14);
      setGeo(prevLine, ol); prevLine.visible = true;
    }
    if (p.path && p.path.length) {
      const pts = densify(p.path.map(q => [q[0] + 0.5, q[1] + 0.5]), terrain, 0.2);
      const ol = new Ribbon(); ol.strip(pts, 0.16, col);
      setGeo(prevLine, ol); prevLine.visible = true;
      // pole ticks every ~1.7 tiles
      tickMat.color.setHex(hex);
      let L = 0; const P = p.path;
      for (let i = 1; i < P.length; i++) L += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
      const n = Math.min(399, Math.max(1, Math.round(L / 1.7)));
      let k = 0;
      for (let s = 0; s <= n; s++) {
        const [x, z] = along(P, L * s / n);
        m4.makeTranslation(x + 0.5, terrain.groundH(x + 0.5, z + 0.5), z + 0.5);
        ticks.setMatrixAt(k++, m4);
      }
      ticks.count = k; ticks.instanceMatrix.needsUpdate = true; ticks.visible = true;
    }
    if (p.point) {
      const f = p.point.foot || 1;
      const x = p.point.x, y = p.point.y;
      const h = f === 2 ? 1.1 : 0.45;
      ghost.scale.set(f * 0.96, h, f * 0.96);
      ghost.position.set(x + f / 2, terrain.tileBase(x, y, f), y + f / 2);
      ghostMat.color.setHex(hex);
      ghost.visible = true;
      if (!p.rect) {
        const ol = new Ribbon(); rectOutline(ol, terrain, { x0: x, y0: y, x1: x + f - 1, y1: y + f - 1 }, 0.08, col, 0.06);
        setGeo(prevLine, ol); prevLine.visible = true;
      }
    }
  }

  function wirePreview(w, col, hex) {
    const M = sim.map, W = M.W, G = sim.state, D = G.dist || {};
    if (!SP || SP.map !== M) { SP = createSpotCache(sim, terrain); SP.map = M; }
    SP.reset(); // nodes may have moved the access tiles; cheap for a preview
    const set = new Set();
    for (const t of w.tiles || []) if (M.inb(t[0], t[1])) set.add(t[1] * W + t[0]);
    const has = (j) => set.has(j) || D[j] !== undefined;
    const line = new Ribbon(), nb = [];
    const P = sim.power;
    const lift = 0.09;
    const pt = (x, z) => [x, terrain.groundH(x, z) + lift, z];
    let k = 0;
    for (const i of set) {
      SP.spot(i);
      const x = SP.sx[i], z = SP.sz[i];
      // a tick where we'd need our own pole (no power pole there, aerial)
      const ug = (P && P[i] === 2) || G.rules.buildStyle === 'underground';
      if (k < WT_CAP && !(P && P[i] === 1) && !ug) { m4.makeTranslation(x, terrain.groundH(x, z), z); wireTicks.setMatrixAt(k++, m4); }
      const q = 0.07;
      line.quad(pt(x - q, z - q), pt(x + q, z - q), pt(x + q, z + q), pt(x - q, z + q), col);
      SP.cableNb(i, has, nb);
      for (const j of nb) {
        if (set.has(j) && j < i) continue;
        SP.spot(j);
        line.strip([pt(x, z), pt((x + SP.sx[j]) / 2, (z + SP.sz[j]) / 2), pt(SP.sx[j], SP.sz[j])], 0.11, col);
      }
    }
    wireTicks.material.color.setHex(hex);
    wireTicks.count = k; wireTicks.instanceMatrix.needsUpdate = true; wireTicks.visible = k > 0;
    setGeo(wireLine, line); wireLine.visible = line.size > 0;
    const hb = new Ribbon();
    for (const id of w.homes || []) {
      const b = sim.bById ? sim.bById.get(id) : G.buildings.find(q => q.id === id);
      if (!b) continue;
      const f = b.foot || 1;
      rectOutline(hb, terrain, { x0: b.x, y0: b.y, x1: b.x + f - 1, y1: b.y + f - 1 }, 0.09, col, 0.07);
      const st = sim.serviceTile ? sim.serviceTile(b.id) : null;
      if (!st) continue;
      const i = st[1] * W + st[0];
      SP.spot(i);
      const bx = b.x + f / 2, bz = b.y + f / 2;
      const dl = Math.hypot(SP.sx[i] - bx, SP.sz[i] - bz) || 1;
      const ex = bx + (SP.sx[i] - bx) / dl * 0.3 * f, ez = bz + (SP.sz[i] - bz) / dl * 0.3 * f;
      hb.strip([pt(SP.sx[i], SP.sz[i]), pt(ex, ez)], 0.06, col);
    }
    setGeo(wireHomes, hb); wireHomes.visible = hb.size > 0;
  }

  // --- selection ---
  const selRect = new THREE.Mesh(new THREE.BufferGeometry(), basic(0.85));
  const selRoute = new THREE.Mesh(new THREE.BufferGeometry(), basic(0.95));
  selRect.renderOrder = 9; selRoute.renderOrder = 9;
  selRect.frustumCulled = selRoute.frustumCulled = false;
  const boxEdges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)), new THREE.LineBasicMaterial({ color: 0xffe36e, transparent: true, opacity: 1, depthTest: false }));
  boxEdges.renderOrder = 12;
  for (const o of [selRect, selRoute, boxEdges]) { o.visible = false; group.add(o); }
  let sel = null;
  function setSelection(s) { sel = s ? { type: s.type, id: s.id } : null; refreshSelection(); }
  function refreshSelection() {
    selRect.visible = selRoute.visible = boxEdges.visible = false;
    if (!sel) return;
    const G = sim.state;
    if (sel.type === 'node') {
      const n = G.nodes.find(q => q.id === sel.id);
      if (!n) return;
      if (n.rect) { const rb = new Ribbon(); rectOutline(rb, terrain, n.rect, 0.2, SEL, 0.13); setGeo(selRect, rb); selRect.visible = true; }
      const f = n.type === 'co' || n.type === 'hub' ? 2 : 1;
      const h = getHeight('node', n) - terrain.tileBase(n.x, n.y, f);
      boxEdges.scale.set(f * 1.02, Math.max(0.3, h + 0.05), f * 1.02);
      boxEdges.position.set(n.x + f / 2, terrain.tileBase(n.x, n.y, f), n.y + f / 2);
      boxEdges.visible = true;
      // uplink path
      const l = G.links.find(q => q.id === n.link);
      if (l && l.path) routeRibbon(l.path, ROUTE);
    } else if (sel.type === 'building') {
      const b = G.buildings.find(q => q.id === sel.id);
      if (!b) return;
      const f = b.foot || 1;
      const base = terrain.tileBase(b.x, b.y, f);
      boxEdges.scale.set(f * 1.0, Math.max(0.3, getHeight('building', b) - base + 0.05), f * 1.0);
      boxEdges.position.set(b.x + f / 2, base, b.y + f / 2);
      boxEdges.visible = true;
      const r = sim.routeOf(b.id);
      if (r && r.length > 1) routeRibbon(r, ROUTE);
    } else if (sel.type === 'link') {
      const l = G.links.find(q => q.id === sel.id);
      if (l && l.path) routeRibbon(l.path, SEL);
    }
  }
  function routeRibbon(path, col) {
    const pts = densify(path.map(q => [q[0] + 0.5, q[1] + 0.5]), terrain, 0.42);
    const rb = new Ribbon(); rb.strip(pts, 0.14, col);
    setGeo(selRoute, rb); selRoute.visible = true;
  }
  function update(t) {
    selRoute.material.opacity = 0.65 + 0.3 * Math.sin(t * 4);
  }
  return { setPreview, setSelection, refreshSelection, update, get selection() { return sel; } };
}

function setGeo(mesh, rb) { mesh.geometry.dispose(); mesh.geometry = rb.geometry(); }
function normRect(r) { return { x0: Math.min(r.x0, r.x1), y0: Math.min(r.y0, r.y1), x1: Math.max(r.x0, r.x1), y1: Math.max(r.y0, r.y1) }; }
function along(P, d) {
  for (let i = 1; i < P.length; i++) {
    const sl = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
    if (d <= sl || i === P.length - 1) { const u = sl ? Math.min(1, d / sl) : 0; return [P[i - 1][0] + (P[i][0] - P[i - 1][0]) * u, P[i - 1][1] + (P[i][1] - P[i - 1][1]) * u]; }
    d -= sl;
  }
  return P[0];
}
// subdivide a 2D polyline (world x,z) into ~1-tile steps with ground height + lift
export function densify(pts, terrain, lift) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) { out.push([pts[0][0], terrain.groundH(pts[0][0], pts[0][1]) + lift, pts[0][1]]); continue; }
    const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
    for (let k = 1; k <= n; k++) { const x = ax + (bx - ax) * k / n, z = az + (bz - az) * k / n; out.push([x, terrain.groundH(x, z) + lift, z]); }
  }
  return out;
}
