// Orthographic "2.5D" camera controller: orbit (azimuth), tilt, zoom-to-cursor, pan; smooth fly-to; shake.
// zoom: view height in world units = VIEW_BASE / zoom (zoom 1 = default neighbourhood view, 0.3 = whole map, 5.5 = a few houses).
import * as THREE from 'three';

export const VIEW_BASE = 36;
const DEG = Math.PI / 180;
export const DEFAULTS = { az: 45 * DEG, el: 55 * DEG, zoom: 1 };
const ZMIN = 0.22, ZMAX = 5.5, ELMIN = 25 * DEG, ELMAX = 85 * DEG, DIST = 400;

export function createCameraController(canvas, sim, groundH) {
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 1600);
  const cur = { x: 80, z: 80, y: 0, zoom: DEFAULTS.zoom, az: DEFAULTS.az, el: DEFAULTS.el };
  const des = { ...cur };
  let shakeAmp = 0, shakeT = 0;
  let toolActive = false;
  const keys = new Set();
  const seenEv = new WeakSet();
  let aspect = 1, heightPx = 1;
  const f = new THREE.Vector3(), r = new THREE.Vector3(), u = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);

  function clampDes() {
    const U = sim.state && sim.state.unlocked;
    const M = 14;
    const x0 = U ? U.x0 - M : 0, x1 = U ? U.x1 + 1 + M : 160, z0 = U ? U.y0 - M : 0, z1 = U ? U.y1 + 1 + M : 160;
    des.x = Math.max(Math.max(0, x0), Math.min(Math.min(160, x1), des.x));
    des.z = Math.max(Math.max(0, z0), Math.min(Math.min(160, z1), des.z));
    des.zoom = Math.max(ZMIN, Math.min(ZMAX, des.zoom));
    des.el = Math.max(ELMIN, Math.min(ELMAX, des.el));
  }
  // basis for given params
  function basis(p) {
    const ce = Math.cos(p.el);
    f.set(-ce * Math.sin(p.az), -Math.sin(p.el), -ce * Math.cos(p.az));
    r.crossVectors(f, up).normalize();
    u.crossVectors(r, f).normalize();
  }
  // ground point (at height h) under normalised device coords for params p
  function ndcToGround(nx, ny, p, h, out) {
    basis(p);
    const halfH = VIEW_BASE / p.zoom / 2, halfW = halfH * aspect;
    const ce = Math.cos(p.el);
    const ox = p.x + ce * Math.sin(p.az) * DIST + r.x * nx * halfW + u.x * ny * halfH;
    const oy = p.y + Math.sin(p.el) * DIST + r.y * nx * halfW + u.y * ny * halfH;
    const oz = p.z + ce * Math.cos(p.az) * DIST + r.z * nx * halfW + u.z * ny * halfH;
    const t = (h - oy) / f.y;
    out.x = ox + f.x * t; out.z = oz + f.z * t;
    return out;
  }
  const g0 = { x: 0, z: 0 }, g1 = { x: 0, z: 0 };
  function ndc(clientX, clientY) {
    const rc = canvas.getBoundingClientRect();
    return [((clientX - rc.left) / rc.width) * 2 - 1, -((clientY - rc.top) / rc.height) * 2 + 1];
  }

  function zoomAt(factor, clientX, clientY) {
    const before = { ...des };
    des.zoom = Math.max(ZMIN, Math.min(ZMAX, des.zoom * factor));
    if (clientX !== undefined) {
      const [nx, ny] = ndc(clientX, clientY);
      ndcToGround(nx, ny, before, before.y, g0);
      ndcToGround(nx, ny, des, des.y, g1);
      des.x += g0.x - g1.x; des.z += g0.z - g1.z;
    }
    clampDes();
  }
  function panPx(dx, dy) {
    // drag by pixels: content follows the cursor
    const wpp = VIEW_BASE / cur.zoom / heightPx;
    basis(cur);
    const gx = f.x, gz = f.z, gl = Math.hypot(gx, gz) || 1;
    const fwdScale = 1 / Math.max(0.2, Math.sin(cur.el));
    const mx = -r.x * dx * wpp + (gx / gl) * dy * wpp * fwdScale;
    const mz = -r.z * dx * wpp + (gz / gl) * dy * wpp * fwdScale;
    des.x += mx; des.z += mz; clampDes();
    cur.x = des.x; cur.z = des.z;
  }

  // ---- pointer ----
  let drag = null;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    const mode = e.button === 2 ? 'pan' : e.button === 1 ? 'rot' : (e.button === 0 && !toolActive && !e.shiftKey) ? 'pan' : null;
    if (!mode) return;
    if (e.button === 1) e.preventDefault();
    drag = { mode, x: e.clientX, y: e.clientY, id: e.pointerId, button: e.button };
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    if (drag.mode === 'pan') panPx(dx, dy);
    else { des.az -= dx * 0.006; des.el += dy * 0.005; clampDes(); }
  });
  const endDrag = (e) => { if (drag && e.pointerId === drag.id) { drag = null; try { canvas.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ } } };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const d = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
    zoomAt(Math.exp(-d * 0.0016), e.clientX, e.clientY);
  }, { passive: false });

  // ---- keys ----
  const CAM_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract', 'Home']);
  function ignorable(e) {
    const t = e.target;
    if (e.ctrlKey || e.metaKey || e.altKey) return true;
    if (!t || !t.tagName) return false;
    const tag = t.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
  }
  function onKey(e) {
    if (!e || seenEv.has(e)) return false;
    seenEv.add(e);
    const code = e.code || '';
    if (e.type === 'keyup') { keys.delete(code); return CAM_KEYS.has(code); }
    if (ignorable(e) || !CAM_KEYS.has(code)) return false;
    if (code === 'Home') { reset(); return true; }
    if (!e.repeat) {
      if (code === 'Equal' || code === 'NumpadAdd') zoomAt(1.25);
      if (code === 'Minus' || code === 'NumpadSubtract') zoomAt(0.8);
    }
    keys.add(code);
    return true;
  }
  addEventListener('keydown', onKey);
  addEventListener('keyup', onKey);
  addEventListener('blur', () => keys.clear());

  function firstCO() {
    const n = sim.state && sim.state.nodes.find(q => q.type === 'co');
    return n ? { x: n.x + 1, z: n.y + 1 } : { x: 80, z: 80 };
  }
  function reset() {
    const c = firstCO();
    des.x = c.x; des.z = c.z; des.az = DEFAULTS.az; des.el = DEFAULTS.el; des.zoom = DEFAULTS.zoom;
    clampDes();
  }
  function snapTo(x, z, zoom) {
    des.x = cur.x = x; des.z = cur.z = z;
    if (zoom) des.zoom = cur.zoom = zoom;
    clampDes(); Object.assign(cur, { x: des.x, z: des.z, zoom: des.zoom });
  }
  function focus(x, z, zoom) {
    des.x = x; des.z = z;
    if (zoom) des.zoom = zoom;
    clampDes();
  }

  function setSize(w, h) {
    aspect = w / Math.max(1, h); heightPx = Math.max(1, h);
  }

  function update(dt) {
    // continuous keys
    if (keys.size) {
      const pan = 520 * dt;
      let dx = 0, dy = 0;
      if (keys.has('KeyW') || keys.has('ArrowUp')) dy += pan;
      if (keys.has('KeyS') || keys.has('ArrowDown')) dy -= pan;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) dx += pan;
      if (keys.has('KeyD') || keys.has('ArrowRight')) dx -= pan;
      if (dx || dy) panPx(dx, dy);
      if (keys.has('KeyQ')) des.az += 1.6 * dt;
      if (keys.has('KeyE')) des.az -= 1.6 * dt;
      if (keys.has('KeyR')) des.el += 0.9 * dt;
      if (keys.has('KeyF')) des.el -= 0.9 * dt;
      if (keys.has('Equal') || keys.has('NumpadAdd')) des.zoom *= Math.exp(1.4 * dt);
      if (keys.has('Minus') || keys.has('NumpadSubtract')) des.zoom *= Math.exp(-1.4 * dt);
      clampDes();
    }
    const k = 1 - Math.exp(-dt * 9);
    cur.x += (des.x - cur.x) * k; cur.z += (des.z - cur.z) * k;
    cur.az += (des.az - cur.az) * k; cur.el += (des.el - cur.el) * k;
    cur.zoom = Math.exp(Math.log(cur.zoom) + (Math.log(des.zoom) - Math.log(cur.zoom)) * k);
    const gy = groundH(cur.x, cur.z);
    des.y = gy; cur.y += (gy - cur.y) * (1 - Math.exp(-dt * 4));
    // apply
    const halfH = VIEW_BASE / cur.zoom / 2, halfW = halfH * aspect;
    cam.left = -halfW; cam.right = halfW; cam.top = halfH; cam.bottom = -halfH;
    cam.updateProjectionMatrix();
    const ce = Math.cos(cur.el);
    let sx = 0, sz = 0;
    if (shakeAmp > 0.001) {
      shakeT += dt;
      sx = Math.sin(shakeT * 47) * shakeAmp * 0.6; sz = Math.cos(shakeT * 39) * shakeAmp * 0.6;
      shakeAmp *= Math.exp(-dt * 1.6);
    }
    cam.position.set(cur.x + sx + ce * Math.sin(cur.az) * DIST, cur.y + Math.sin(cur.el) * DIST, cur.z + sz + ce * Math.cos(cur.az) * DIST);
    cam.lookAt(cur.x + sx, cur.y, cur.z + sz);
    cam.updateMatrixWorld();
  }

  return {
    camera: cam, update, setSize, focus, snapTo, reset, onKey, zoomAt,
    setView(v) {
      if (!v) return;
      if (Number.isFinite(v.azimuth)) des.az = v.azimuth;
      if (Number.isFinite(v.elevation)) des.el = v.elevation;
      if (Number.isFinite(v.zoom)) des.zoom = v.zoom;
      if (v.target && Number.isFinite(v.target.x) && Number.isFinite(v.target.y)) { des.x = v.target.x + 0.5; des.z = v.target.y + 0.5; }
      clampDes();
      if (v.instant) Object.assign(cur, des);
    },
    setToolActive(v) { toolActive = !!v; if (toolActive && drag && drag.button === 0) drag = null; },
    shake(v) { shakeAmp = Math.min(3, Math.max(shakeAmp, v || 0.6)); },
    getView() {
      // corners: viewport corners projected onto the y=0 ground plane, in tile coords (BL, BR, TR, TL)
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([nx, ny]) => { ndcToGround(nx, ny, cur, 0, g0); return [g0.x - 0.5, g0.z - 0.5]; });
      return { zoom: cur.zoom, target: { x: cur.x - 0.5, y: cur.z - 0.5 }, radius: VIEW_BASE / cur.zoom / 2, azimuth: cur.az, elevation: cur.el, corners };
    },
    get pxPerUnit() { return heightPx / (VIEW_BASE / cur.zoom); },
    state: cur,
  };
}
