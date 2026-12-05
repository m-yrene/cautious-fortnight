// Disaster & status FX: outage markers, node beacons/batteries, complaint bubbles, quake rings,
// fire glow + smoke, flood water, wind streaks, streetlights. Few draw calls, pooled buffers.
import * as THREE from 'three';
import { HAZARD } from '../config.js';
import { PointCloud } from './points.js';
import { srgb } from './materials.js';

export function createFX(sim, U, terrain, group, getHeight) {
  const markers = new PointCloud(2400, { minPx: 10, maxPx: 30, renderOrder: 8, depthTest: false });
  group.add(markers.obj);
  const glow = new PointCloud(700, { minPx: 2, maxPx: 260, additive: true, renderOrder: 7 });
  group.add(glow.obj);
  const smoke = new PointCloud(500, { minPx: 2, maxPx: 200, renderOrder: 7 });
  group.add(smoke.obj);
  const lamps = new PointCloud(Math.max(1, terrain.lights.length), { minPx: 2, maxPx: 34, additive: true, renderOrder: 6 });
  group.add(lamps.obj);
  {
    const c = srgb(0xffc56a);
    terrain.lights.forEach((p, i) => lamps.set(i, p[0], p[1], p[2], c, 0.9, 9, 1));
    lamps.commit(terrain.lights.length);
  }

  // quake rings (pooled meshes)
  const ringGeo = new THREE.RingGeometry(0.93, 1, 64, 1);
  ringGeo.rotateX(-Math.PI / 2);
  const rings = [];
  for (let i = 0; i < 4; i++) {
    const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffe0b0, transparent: true, opacity: 0, depthWrite: false, depthTest: false, side: THREE.DoubleSide }));
    m.visible = false; m.renderOrder = 9; group.add(m);
    rings.push({ m, t: -1, r: 10, x: 0, z: 0 });
  }
  // flood water mesh
  const waterMat = new THREE.MeshBasicMaterial({ color: 0x3f8fd8, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
  const water = new THREE.Mesh(new THREE.BufferGeometry(), waterMat);
  water.visible = false; water.renderOrder = 2; water.frustumCulled = false; group.add(water);
  let floodKey = '';
  // wind streaks
  const NW = 160;
  const windPos = new Float32Array(NW * 6);
  const windGeo = new THREE.BufferGeometry();
  windGeo.setAttribute('position', new THREE.BufferAttribute(windPos, 3).setUsage(THREE.DynamicDrawUsage));
  const wind = new THREE.LineSegments(windGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false }));
  wind.visible = false; wind.frustumCulled = false; wind.renderOrder = 8; group.add(wind);
  const windSeed = new Float32Array(NW * 3);
  for (let i = 0; i < NW; i++) { windSeed[i * 3] = Math.random(); windSeed[i * 3 + 1] = Math.random(); windSeed[i * 3 + 2] = Math.random(); }

  const seen = new Set();
  let shakeCb = null;
  // one quake: one ring, one echo ring half a second later, one camera shake.
  // A ring is free only at t === -1 (an echo waiting to start has -1 < t < 0 and is taken).
  function quake(d) {
    const r = rings.find(q => q.t === -1) || rings[0];
    r.t = 0; r.r = (d.r || 20) * 1.4; r.x = d.x + 0.5; r.z = d.y + 0.5; r.m.visible = true;
    const r2 = rings.find(q => q.t === -1);
    if (r2) { r2.t = -0.5; r2.r = r.r * 0.8; r2.x = r.x; r2.z = r.z; r2.m.visible = false; }
    if (shakeCb) shakeCb(Math.min(1.5, 0.35 + ((d.mag || 6) - 5) * 0.45));
  }
  // Each quake is played once, keyed by its G.disasters entry (kind:start). The 'disaster' event payload
  // has no `start`, so the event is matched to its state entry (same epicentre, newest first); the
  // per-frame scan of G.disasters in update() covers quakes that arrive without an event (a loaded save).
  const quakeKey = (d) => 'quake:' + d.start + ':' + d.x + ':' + d.y;
  function onDisaster(d) {
    if (!d || d.kind !== 'quake') return;
    const list = sim.state.disasters || [];
    let e = null;
    for (let i = list.length - 1; i >= 0; i--) { const q = list[i]; if (q.kind === 'quake' && q.x === d.x && q.y === d.y) { e = q; break; } }
    const key = e ? quakeKey(e) : 'quake:ev:' + d.x + ',' + d.y + ',' + sim.state.time.year;
    if (seen.has(key)) return;
    seen.add(key); quake(e || d);
  }
  const offDisaster = sim.on('disaster', onDisaster);
  // another game in the same world (a save of the same map): forget what was played, stop the rings
  const offLoaded = sim.on('loaded', () => { seen.clear(); fireSpots.clear(); for (const r of rings) { r.t = -1; r.m.visible = false; } });

  // ---- markers ----
  const RED = srgb(0xff4040), BLUE = srgb(0x4fa3ff), ORANGE = srgb(0xff9a3c), REDDOT = srgb(0xd53030);
  let markerTimer = 0, lampNight = -1;
  function rebuildMarkers(layer) {
    const G = sim.state;
    let n = 0;
    const cap = markers.cap;
    for (const nd of G.nodes) {
      if (n >= cap) break;
      const h = getHeight('node', nd);
      const f = nd.type === 'co' || nd.type === 'hub' ? 1 : 0.5;
      if (nd.out) markers.set(n++, nd.x + f, h + 0.45, nd.y + f, RED, 1.1, 7, 1);
      else if (nd.onBattery) markers.set(n++, nd.x + f, h + 0.4, nd.y + f, BLUE, 0.6, 5, 1);
    }
    let outs = 0;
    for (const b of G.buildings) {
      if (n >= cap || outs > 1500) break;
      if (b.out && !b.constructing) {
        const f = (b.foot || 1) / 2;
        markers.set(n++, b.x + f, getHeight('building', b) + 0.3, b.y + f, RED, 0.42, 4, 1);
        outs++;
      }
    }
    if (layer === 'sat') {
      let k = 0;
      for (const b of G.buildings) {
        if (n >= cap || k > 400) break;
        if (b.complaints > 0.5 && !b.out) {
          const f = (b.foot || 1) / 2;
          markers.set(n++, b.x + f, getHeight('building', b) + 0.45, b.y + f, b.complaints > 2 ? REDDOT : ORANGE, 0.5, 6, 1);
          k++;
        }
      }
    }
    markers.commit(n);
  }

  // ---- fire / smoke ----
  const fireCols = [srgb(0xff6a1a), srgb(0xffa030), srgb(0xff3a10)];
  const smokeCol = srgb(0x6b625a);
  const fireSpots = new Map(); // key -> [[x,z]...] candidate burning tiles
  function spotsFor(d) {
    const key = d.kind + ':' + d.start;
    let s = fireSpots.get(key);
    if (s) return s;
    const M = sim.map; s = [];
    const r = d.r || 8;
    for (let y = Math.floor(d.y - r); y <= d.y + r; y++) for (let x = Math.floor(d.x - r); x <= d.x + r; x++) {
      if (!M.inb(x, y) || Math.hypot(x - d.x, y - d.y) > r) continue;
      const i = M.idx(x, y);
      if ((M.hazard[i] & HAZARD.FIRE) || M.terrain[i] === 1) s.push([x + 0.5, y + 0.5]);
    }
    if (!s.length) s.push([d.x + 0.5, d.y + 0.5]);
    for (let i = s.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; const t = s[i]; s[i] = s[j]; s[j] = t; }
    fireSpots.set(key, s);
    return s;
  }
  const smokeT = new Float32Array(smoke.cap), smokeX = new Float32Array(smoke.cap), smokeZ = new Float32Array(smoke.cap), smokeY = new Float32Array(smoke.cap);
  let smokeN = 0;

  function update(dt, t, layer, night) {
    const G = sim.state;
    // markers refresh ~3×/s
    markerTimer -= dt;
    if (markerTimer <= 0) { markerTimer = 0.33; rebuildMarkers(layer); }
    markers.mat.uniforms.uTime.value = t;
    // lamps
    lamps.obj.visible = night > 0.05 && terrain.lights.length > 0;
    if (lamps.obj.visible && Math.abs(night - lampNight) > 0.01) {
      lampNight = night;
      for (let i = 0; i < lamps.cap; i++) lamps.alpha[i] = night;
      lamps.commit(terrain.lights.length, false);
    }

    // disasters
    const year = G.time.year;
    let fires = 0, gN = 0, floodK = '', windD = null;
    const active = G.disasters;
    for (let di = 0; di < active.length; di++) {
      const d = active[di];
      if (!(d.until > year)) continue;
      const key = d.kind + ':' + d.start;
      if (d.kind === 'quake' && !seen.has(quakeKey(d))) { seen.add(quakeKey(d)); quake(d); }
      if (d.kind === 'fire') {
        fires++;
        const s = spotsFor(d);
        const m = Math.min(s.length, 120);
        for (let k = 0; k < m && gN < glow.cap; k++) {
          const [x, z] = s[k];
          const fl = 0.7 + 0.3 * Math.sin(t * 9 + k * 1.7) * Math.sin(t * 5.3 + k);
          glow.set(gN++, x, terrain.groundH(x, z) + 0.25, z, fireCols[k % 3], 1.6 * fl, 3, 0.75);
        }
        if (gN < glow.cap) glow.set(gN++, d.x + 0.5, terrain.groundH(d.x + 0.5, d.y + 0.5) + 1, d.y + 0.5, fireCols[0], (d.r || 8) * 1.6, 3, 0.35);
        // emit smoke
        if (smokeN < smoke.cap && Math.random() < dt * 40) {
          const [x, z] = s[(Math.random() * Math.min(s.length, 120)) | 0];
          const i = smokeN++;
          smokeT[i] = 0; smokeX[i] = x; smokeZ[i] = z; smokeY[i] = terrain.groundH(x, z) + 0.4;
        }
      }
      if (d.kind === 'flood') floodK += key + ';';
      if (d.kind === 'wind' || d.kind === 'psps') windD = d.kind === 'wind' ? d : (windD || null);
    }
    for (const r of rings) {
      if (r.t === -1) continue;
      r.t += dt;
      if (r.t < 0) continue;
      const k = r.t / 2.6;
      if (k >= 1) { r.t = -1; r.m.visible = false; continue; }
      r.m.visible = true;
      const s = Math.max(0.01, r.r * (0.05 + k));
      r.m.scale.set(s, 1, s);
      r.m.position.set(r.x, 0.3 + terrain.groundH(r.x, r.z), r.z);
      r.m.material.opacity = 0.85 * (1 - k);
    }
    glow.mat.uniforms.uTime.value = t;
    glow.commit(gN);
    // smoke advance (wind drift SW)
    for (let i = 0; i < smokeN; i++) {
      smokeT[i] += dt;
      if (smokeT[i] > 5 || (fires === 0 && smokeT[i] > 2.5)) {
        const j = --smokeN;
        smokeT[i] = smokeT[j]; smokeX[i] = smokeX[j]; smokeZ[i] = smokeZ[j]; smokeY[i] = smokeY[j]; i--; continue;
      }
      const a = smokeT[i];
      smokeX[i] -= dt * 0.5; smokeZ[i] += dt * 0.35; smokeY[i] += dt * 0.7;
      smoke.set(i, smokeX[i], smokeY[i], smokeZ[i], smokeCol, 0.8 + a * 0.9, 3, Math.min(1, a * 2) * (1 - a / 5) * 0.55);
    }
    smoke.commit(smokeN);
    // flood water
    if (floodK !== floodKey) {
      floodKey = floodK;
      const M = sim.map, pos = [];
      for (const d of active) {
        if (d.kind !== 'flood' || !(d.until > year)) continue;
        const r = (d.r || 6) * 2.2;
        for (let y = Math.floor(d.y - r); y <= d.y + r; y++) for (let x = Math.floor(d.x - r); x <= d.x + r; x++) {
          if (!M.inb(x, y) || Math.hypot(x - d.x, y - d.y) > r) continue;
          if (!(M.hazard[M.idx(x, y)] & HAZARD.FLOOD)) continue;
          const h = 0.1;
          pos.push(x, h, y, x + 1, h, y, x + 1, h, y + 1, x, h, y, x + 1, h, y + 1, x, h, y + 1);
        }
      }
      water.geometry.dispose();
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      water.geometry = g;
      water.visible = pos.length > 0;
    }
    if (water.visible) waterMat.opacity = 0.45 + 0.1 * Math.sin(t * 2);
    // wind streaks
    if (windD) {
      wind.visible = true;
      const r = Math.max(12, windD.r || 20);
      for (let i = 0; i < NW; i++) {
        const ph = (windSeed[i * 3 + 2] + t * 0.45) % 1;
        const cx = windD.x + (windSeed[i * 3] - 0.5) * r * 2 - (ph - 0.5) * 12, cz = windD.y + (windSeed[i * 3 + 1] - 0.5) * r * 2 + (ph - 0.5) * 12;
        const y = terrain.groundH(cx, cz) + 0.8 + windSeed[i * 3] * 0.8;
        const o = i * 6;
        windPos[o] = cx; windPos[o + 1] = y; windPos[o + 2] = cz; windPos[o + 3] = cx - 0.9; windPos[o + 4] = y; windPos[o + 5] = cz + 0.9;
      }
      windGeo.attributes.position.needsUpdate = true;
      wind.material.opacity = 0.35 + 0.15 * Math.sin(t * 3);
    } else wind.visible = false;
  }

  function onShake(cb) { shakeCb = cb; }
  function forceMarkers() { markerTimer = 0; }
  // world rebuild / renderer teardown: drop the sim subscription (it would keep this world alive) and GPU objects
  function dispose() {
    if (typeof offDisaster === 'function') offDisaster();
    if (typeof offLoaded === 'function') offLoaded();
    shakeCb = null;
    for (const pc of [markers, glow, smoke, lamps]) { group.remove(pc.obj); pc.geo.dispose(); pc.mat.dispose(); }
    for (const r of rings) { group.remove(r.m); r.m.material.dispose(); }
    ringGeo.dispose();
    for (const o of [water, wind]) { group.remove(o); o.geometry.dispose(); o.material.dispose(); }
    fireSpots.clear(); seen.clear();
  }
  return { markers, update, onShake, forceMarkers, dispose, hasHeat: () => sim.state.disasters.some(d => d.kind === 'heat' && d.until > sim.state.time.year) };
}
