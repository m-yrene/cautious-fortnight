// Mini-map (bottom-right): terrain/roads cached per map, network overlay redrawn every ~1.5 s.
import { h } from './dom.js';

const SIZE = 180;
export function createMinimap(ui) {
  const { sim, renderer } = ui;
  const cv = h('canvas.mm-canvas', { width: SIZE, height: SIZE, 'aria-label': 'Mini-map: click to move the camera' });
  const el = h('div.minimap.panel', cv);
  ui.layer.appendChild(el);
  let base = null, baseMap = null, t = 99, dragging = false;

  function buildBase(M) {
    const c = document.createElement('canvas'); c.width = M.W; c.height = M.H;
    const g = c.getContext('2d');
    const img = g.createImageData(M.W, M.H);
    for (let i = 0; i < M.W * M.H; i++) {
      const tr = M.terrain[i], rd = M.road[i];
      let col = tr === 1 ? [148, 140, 108] : tr === 2 ? [120, 150, 176] : tr === 3 ? [126, 160, 104] : [206, 199, 178];
      if (tr === 1) { const e = Math.min(1, (M.elev ? M.elev[i] : 0) / 4); col = col.map(v => v - e * 30); }
      if (rd === 3) col = [242, 232, 205]; else if (rd === 2) col = [236, 228, 210]; else if (rd === 1) col = [224, 218, 202];
      img.data.set([col[0], col[1], col[2], 255], i * 4);
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  function draw() {
    const M = sim.map, G = sim.state;
    if (!M || !G) return;
    if (baseMap !== M) { base = buildBase(M); baseMap = M; }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== SIZE * dpr) { cv.width = SIZE * dpr; cv.height = SIZE * dpr; }
    const g = cv.getContext('2d');
    const s = SIZE / M.W * dpr;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(base, 0, 0, SIZE * dpr, SIZE * dpr);
    g.setTransform(s, 0, 0, s, 0, 0);
    // locked area dimmed
    const U = G.unlocked;
    g.fillStyle = 'rgba(30,36,42,0.55)';
    g.fillRect(0, 0, M.W, U.y0); g.fillRect(0, U.y1 + 1, M.W, M.H - U.y1 - 1);
    g.fillRect(0, U.y0, U.x0, U.y1 - U.y0 + 1); g.fillRect(U.x1 + 1, U.y0, M.W - U.x1 - 1, U.y1 - U.y0 + 1);
    // buildings: served (slate) / unserved or waiting (red)
    for (const b of G.buildings) {
      if (b.constructing) continue;
      g.fillStyle = b.out ? '#8b0000' : (!b.node || b.waiting > 0) ? '#d64235' : '#56606a';
      g.fillRect(b.x, b.y, 1, 1);
    }
    // links
    g.lineWidth = 1 / s * dpr * 1.2;
    for (const l of G.links) {
      if (!l.path || l.path.length < 2) continue;
      g.strokeStyle = l.dmg ? '#d64235' : l.medium === 'fiber' ? '#1aa6c4' : '#c46f1f';
      g.beginPath();
      l.path.forEach(([x, y], i) => i ? g.lineTo(x + 0.5, y + 0.5) : g.moveTo(x + 0.5, y + 0.5));
      g.stroke();
    }
    // nodes
    for (const n of G.nodes) {
      const f = n.type === 'co' ? 2 : 1;
      if (n.type === 'co') { g.fillStyle = n.out ? '#d64235' : '#1f2a33'; g.fillRect(n.x - 1, n.y - 1, f + 2, f + 2); g.fillStyle = '#ffb000'; g.fillRect(n.x, n.y, f, f); }
      else if (n.type === 'hub') { g.fillStyle = '#1f2a33'; g.fillRect(n.x - 1.5, n.y - 1.5, 4, 4); g.fillStyle = '#35e0ff'; g.fillRect(n.x - 0.5, n.y - 0.5, 2, 2); }
      else if (n.type === 'tower') { g.fillStyle = n.backhaul ? '#2b3138' : '#8a8f94'; g.fillRect(n.x - 0.5, n.y - 0.5, 2, 2); }
      else { g.fillStyle = n.out ? '#d64235' : '#2b3138'; g.fillRect(n.x - 0.5, n.y - 0.5, 2, 2); }
    }
    // camera marker
    let v = null;
    try { v = renderer.getView ? renderer.getView() : null; } catch (e) { v = null; }
    if (v) {
      const cx = v.x ?? (v.target && v.target.x), cy = v.y ?? (v.target && (v.target.y ?? v.target.z));
      if (Number.isFinite(cx) && Number.isFinite(cy)) {
        const r = Number.isFinite(v.radius) ? v.radius : Number.isFinite(v.zoom) ? Math.max(6, 40 / v.zoom) : 12;
        const az = Number.isFinite(v.azimuth) ? v.azimuth : 0;
        g.save(); g.translate(cx, cy); g.rotate(-az + Math.PI / 4);
        g.strokeStyle = 'rgba(255,255,255,0.95)'; g.lineWidth = 2.2 / s * dpr;
        g.strokeRect(-r * 1.3, -r, r * 2.6, r * 2);
        g.strokeStyle = '#ffb000'; g.lineWidth = 1 / s * dpr;
        g.strokeRect(-r * 1.3, -r, r * 2.6, r * 2);
        g.restore();
      }
    }
  }
  function focusAt(e) {
    const r = cv.getBoundingClientRect(), M = sim.map;
    if (!M) return;
    const x = (e.clientX - r.left) / r.width * M.W, y = (e.clientY - r.top) / r.height * M.H;
    ui.focus(Math.max(0, Math.min(M.W - 1, x)), Math.max(0, Math.min(M.H - 1, y)));
    t = 1.3;
  }
  cv.addEventListener('pointerdown', e => { if (e.button !== 0) return; dragging = true; try { cv.setPointerCapture(e.pointerId); } catch (_) { /* */ } focusAt(e); });
  cv.addEventListener('pointermove', e => { if (dragging) focusAt(e); });
  cv.addEventListener('pointerup', () => { dragging = false; });
  return {
    el,
    frame(dt) { t += dt; if (t > 1.5) { t = 0; draw(); } },
    redraw() { t = 99; },
  };
}
