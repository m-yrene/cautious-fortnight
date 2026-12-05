// Party Line renderer: createRenderer(canvas, sim) → Renderer API (docs/ARCHITECTURE.md).
// Reads sim state, never mutates it. Rebuilds instance buffers only when G._rev counters change.
import * as THREE from 'three';
import { BUILDING_KINDS } from '../config.js';
import { createUniforms } from './materials.js';
import { createTerrain, isDrivable, canDrive } from './terrain.js';
import { createBuildings } from './buildings.js';
import { createTrees } from './trees.js';
import { createNetwork } from './network.js';
import { createParticles } from './particles.js';
import { createFX } from './fx.js';
import { createOverlays } from './overlays.js';
import { createCameraController, VIEW_BASE } from './camera.js';
import { createSky } from './sky.js';
import { openInterior as openInteriorImpl } from './interior.js';
import { createPoles } from './poles.js';
import { createCrews } from './crews.js';

export function createRenderer(canvas, sim) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.info.autoReset = true;
  const scene = new THREE.Scene();
  const U = createUniforms();
  const sky = createSky(scene);
  let world = null;           // per-map objects
  let camCtl = null;
  let layer = 'none';
  let quality = null;
  let time = 0;
  let interior = null;
  let crewFocus = null;       // crew slot highlighted by setCrewFocus
  const stats = { calls: 0, triangles: 0, frameMs: 0, jsMs: 0, particles: 0 };
  const last = { b: -1, n: -1, l: -1, unlocked: '', outKey: '', layerT: 0, litT: 0, constructT: 0, constructSig: '' };

  camCtl = createCameraController(canvas, sim, (x, z) => (world ? world.terrain.groundH(x, z) : 0));

  function buildWorld() {
    if (world) disposeWorld();
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;
    scene.add(group);
    const terrain = createTerrain(sim, U);
    group.add(terrain.skirt, terrain.mesh, terrain.channel, terrain.markMesh, terrain.hazardMesh);
    const buildings = createBuildings(sim, U, terrain, group);
    const trees = createTrees(sim, U, terrain, group);
    const network = createNetwork(sim, U, terrain, group);
    const heightOf = (type, o) => {
      if (type === 'node') return network.nodeHeight.get(o.id) ?? terrain.tileBase(o.x, o.y, 1) + 0.5;
      const h = buildings.heightOf(o.id);
      return h !== undefined ? h : terrain.tileBase(o.x, o.y, o.foot || 1) + (BUILDING_KINDS[o.kind] ? BUILDING_KINDS[o.kind].height : 0.5);
    };
    const fx = createFX(sim, U, terrain, group, heightOf);
    fx.onShake((v) => camCtl.shake(v));
    const overlays = createOverlays(sim, U, terrain, group, heightOf);
    const poles = createPoles(sim, U, terrain, group, { heightOf });
    const particles = createParticles(sim, terrain, group, 3200, { poles, network }); // ride the drawn wires
    const crews = createCrews(sim, U, terrain, group, { heightOf, camera: () => camCtl.camera, pxPerUnit: () => camCtl.pxPerUnit * renderer.getPixelRatio(), dpr: () => renderer.getPixelRatio() });
    world = { group, terrain, buildings, trees, network, particles, fx, overlays, poles, crews, heightOf, map: sim.map };
    crews.setFocus(crewFocus);
    last.b = last.n = last.l = -1; last.unlocked = '';
    applyLayer(); // a rebuilt world (new game / load) keeps the layer that is up
    quality = null;
    const co = sim.state.nodes.find(n => n.type === 'co');
    camCtl.snapTo(co ? co.x + 1 : 80, co ? co.y + 1 : 80);
    camCtl.reset();
  }
  function disposeWorld() {
    if (!world) return;
    world.buildings.dispose(); world.trees.dispose(); world.network.dispose(); world.poles.dispose(); world.crews.dispose();
    world.fx.dispose();
    for (const k of ['particles', 'overlays']) if (world[k] && world[k].dispose) world[k].dispose();
    scene.remove(world.group);
    // whatever is still in the group (terrain, structures, markings, overlays, particles): geometry + materials
    const mats = new Set();
    world.group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) for (const m of Array.isArray(o.material) ? o.material : [o.material]) mats.add(m);
    });
    for (const m of mats) m.dispose();
    world = null;
  }

  function applyQuality(q) {
    quality = q;
    const high = q !== 'low';
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, high ? 2 : 1));
    renderer.shadowMap.enabled = high;
    sky.sun.castShadow = high;
    if (high) {
      sky.sun.shadow.mapSize.set(2048, 2048);
      sky.sun.shadow.bias = -0.0008;
      sky.sun.shadow.normalBias = 0.02;
    }
    if (world) {
      world.buildings.setShadows(high); world.trees.setShadows(high); world.network.setShadows(high); world.poles.setShadows(high); world.crews.setShadows(high);
      world.terrain.mesh.receiveShadow = high;
    }
    // materials need recompiling when shadow maps toggle
    scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
    resize();
  }

  function resize() {
    const w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camCtl.setSize(w, h);
  }

  function setLayer(id) {
    id = id || 'none';
    if (id === layer) return;
    layer = id;
    applyLayer();
  }
  // everything that depends on the current layer, on the current world (also after a world rebuild)
  function applyLayer() {
    U.uDesat.value = layer === 'none' ? 0 : 1;
    if (!world) return;
    world.terrain.hazardMesh.visible = layer === 'hazard';
    world.buildings.updateLayer(layer);
    world.network.setLayer(layer);
    world.poles.setLayer(layer);
    world.fx.forceMarkers();
    last.layerT = 0;
  }

  function powerOutKey(G) {
    let k = '';
    for (const p of G.powerOut) if (p.until > G.time.year) k += p.x0 + ',' + p.y0 + ',' + p.x1 + ',' + p.y1 + ';';
    return k;
  }

  function sync(dt) {
    const G = sim.state;
    const R = G._rev || { buildings: 0, network: 0, layer: 0 };
    const W = world;
    let bChanged = false, nChanged = false;
    if (R.buildings !== last.b) { last.b = R.buildings; W.buildings.rebuild(); W.terrain.recolor(); bChanged = true; }
    if (R.network !== last.n) {
      last.n = R.network; W.network.rebuild(layer); W.particles.setCOs(W.network.coCenters); W.trees.rebuild(); nChanged = true;
    } else {
      // construction progress isn't rev-bumped: refresh twice a second while something is being built
      last.constructT -= dt;
      if (last.constructT <= 0) {
        last.constructT = 0.5;
        let sig = '';
        for (const n of G.nodes) if (n.constructing) sig += n.id + ':' + ((n.progress || 0) * 20 | 0) + ',';
        for (const l of G.links) if (l.constructing) sig += 'l' + l.id + ':' + ((l.progress || 0) * 20 | 0) + ',';
        if (sig !== last.constructSig) { last.constructSig = sig; W.network.rebuild(layer); nChanged = true; }
      }
    }
    const ul = G.unlocked, uv = U.uUnlock.value;
    if (uv.x !== ul.x0 || uv.y !== ul.y0 || uv.z !== ul.x1 + 1 || uv.w !== ul.y1 + 1) uv.set(ul.x0, ul.y0, ul.x1 + 1, ul.y1 + 1);
    const ok = G.powerOut.length ? powerOutKey(G) : '';
    const outChanged = ok !== last.outKey;
    if (outChanged) {
      last.outKey = ok;
      let i = 0;
      for (const p of G.powerOut) { if (p.until <= G.time.year || i >= 4) continue; U.uOut.value[i++].set(p.x0, p.y0, p.x1 + 1, p.y1 + 1); }
      for (; i < 4; i++) U.uOut.value[i].set(-9, -9, -9, -9);
    }
    // window glow
    last.litT -= dt;
    if (bChanged || outChanged || R.layer !== last.l || last.litT <= 0) { W.buildings.updateLit(); last.litT = 1.5; }
    // layer colours
    if (layer !== 'none') {
      last.layerT -= dt;
      const live = layer === 'traffic' || layer === 'sat' || layer === 'power';
      if (bChanged || nChanged || R.layer !== last.l || (live && last.layerT <= 0)) {
        W.buildings.updateLayer(layer);
        if (!nChanged) W.network.setLayer(layer); else W.network.setLayer(layer);
        last.layerT = 0.5;
      }
    } else if (bChanged) W.buildings.updateLayer('none');
    if (nChanged || bChanged) W.overlays.refreshSelection();
    last.l = R.layer;
  }

  function frame(dt) {
    const t0 = performance.now();
    const G = sim.state;
    if (!G || !sim.map) return;
    if (!world || world.map !== sim.map) buildWorld();
    if (G.settings.quality !== quality) applyQuality(G.settings.quality);
    dt = Math.min(0.1, Math.max(0, dt || 0));
    time += dt;
    U.uTime.value = time;
    sync(dt);
    camCtl.update(dt);
    const cs = camCtl.state;
    const viewH = VIEW_BASE / cs.zoom;
    const heat = world.fx.hasHeat();
    const env = sky.update(sim.visualHour(), cs, viewH, heat);
    U.uNight.value = env.night;
    U.uHaze.value.copy(env.haze);
    world.network.setNight(env.night);
    world.poles.setNight(env.night);
    world.poles.sync(dt, layer);
    world.crews.update(dt, time, env);
    // particles
    const paused = G.time.paused || !G.time.speed;
    const simDt = paused ? 0 : dt * G.time.speed;
    const low = G.settings.quality === 'low';
    const pxu = camCtl.pxPerUnit * renderer.getPixelRatio();
    const pm = world.particles.cloud.mat;
    pm.uniforms.uScale.value = pxu;
    pm.uniforms.uGlow.value = env.night;
    pm.uniforms.uMinPx.value = (3.5 + env.night * 1.5) * renderer.getPixelRatio();
    pm.uniforms.uMaxPx.value = 17 * renderer.getPixelRatio();
    world.particles.update(dt, simDt, { budget: low ? 1000 : 3000, rate: low ? 30 : 70, sizeMul: 1 + env.night * 0.25 });
    world.fx.update(dt, time, layer, env.night);
    setPointScale(pxu);
    world.overlays.update(time);
    const t1 = performance.now();
    renderer.render(scene, camCtl.camera);
    stats.jsMs = stats.jsMs * 0.9 + (t1 - t0) * 0.1;
    stats.calls = renderer.info.render.calls;
    stats.triangles = renderer.info.render.triangles;
    stats.particles = world.particles.live;
    stats.frameMs = stats.frameMs * 0.9 + (performance.now() - t0) * 0.1;
  }
  function setPointScale(pxu) {
    if (!world.points) { world.points = []; world.group.traverse(o => { if (o.isPoints && o.material.uniforms && o !== world.particles.cloud.obj) world.points.push(o.material); }); }
    for (const m of world.points) m.uniforms.uScale.value = pxu;
  }

  // ---- picking ----
  const pickTopCache = { b: -1, n: -1, v: 8 };
  function pickTop() {
    const R = sim.state._rev || {};
    if (pickTopCache.b === R.buildings && pickTopCache.n === R.network && last.b === R.buildings && last.n === R.network) return pickTopCache.v;
    let m = 0;
    const M = sim.map;
    for (let i = 0; i < M.elev.length; i++) if (M.elev[i] > m) m = M.elev[i];
    m += 0.6;
    for (const h of world.network.nodeHeight.values()) if (h > m) m = h;
    for (const b of sim.state.buildings) { const h = world.heightOf('building', b); if (h > m) m = h; }
    pickTopCache.b = R.buildings; pickTopCache.n = R.network; pickTopCache.v = m + 0.5;
    return pickTopCache.v;
  }
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  // crew trucks: screen-space pick against the drawn trucks (generous radius: they are small)
  function pickCrew(clientX, clientY) {
    if (!world) return null;
    const rc = canvas.getBoundingClientRect();
    camCtl.camera.updateMatrixWorld();
    const r = Math.max(14, Math.min(40, camCtl.pxPerUnit * 0.45));
    return world.crews.pick(clientX - rc.left, clientY - rc.top, rc.width, rc.height, camCtl.camera, r);
  }
  function pick(clientX, clientY) {
    if (!world) return null;
    const crew = pickCrew(clientX, clientY);
    const p = pickWorld(clientX, clientY);
    if (crew == null) return p ? Object.assign(p, { crew: null }) : null;
    if (p) return Object.assign(p, { crew });
    const c = world.crews.position(crew);
    const x = c ? Math.floor(c.x) : 0, y = c ? Math.floor(c.z) : 0;
    return { x, y, building: null, node: null, link: null, wx: (c ? c.x : 0) - 0.5, wy: (c ? c.z : 0) - 0.5, crew };
  }
  function pickWorld(clientX, clientY) {
    const rc = canvas.getBoundingClientRect();
    ndc.set(((clientX - rc.left) / rc.width) * 2 - 1, -((clientY - rc.top) / rc.height) * 2 + 1);
    camCtl.camera.updateMatrixWorld();
    ray.setFromCamera(ndc, camCtl.camera);
    const o = ray.ray.origin, d = ray.ray.direction;
    if (d.y > -1e-4) return null;
    const M = sim.map, T = world.terrain;
    // march from above the tallest object (towers on hills, office towers) down to the ground
    const top = pickTop();
    let t = (top - o.y) / d.y;
    const horiz = Math.hypot(d.x, d.z);
    const step = horiz > 1e-3 ? 0.12 / horiz : 1;
    const tEnd = (-1.6 - o.y) / d.y; // the channel floor dips to ~-1.2 at the freeway culvert
    let hitX = null, hitZ = null, objTile = null;
    for (let k = 0; k < 2000 && t <= tEnd; k++, t += Math.min(step, (tEnd - t) + 1e-3)) {
      const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
      const tx = Math.floor(x), tz = Math.floor(z);
      if (tx >= 0 && tz >= 0 && tx < M.W && tz < M.H && sim.bAt && sim.nAt) {
        const i = M.idx(tx, tz);
        const bi = sim.bAt[i], ni = sim.nAt[i];
        if (ni >= 0) { const n = sim.state.nodes[ni]; if (n && y <= world.heightOf('node', n)) { objTile = [tx, tz]; } }
        if (!objTile && bi >= 0) { const b = sim.state.buildings[bi]; if (b && y <= world.heightOf('building', b)) { objTile = [tx, tz]; } }
        if (objTile) { hitX = x; hitZ = z; break; }
      }
      const g = T.groundH(x, z);
      if (y <= g) {
        // refine
        let lo = t - step, hi = t;
        for (let r = 0; r < 6; r++) { const m = (lo + hi) / 2; const yy = o.y + d.y * m; if (yy <= T.groundH(o.x + d.x * m, o.z + d.z * m)) hi = m; else lo = m; }
        hitX = o.x + d.x * hi; hitZ = o.z + d.z * hi;
        break;
      }
    }
    if (hitX === null) return null;
    const x = objTile ? objTile[0] : Math.floor(hitX), y = objTile ? objTile[1] : Math.floor(hitZ);
    if (x < 0 || y < 0 || x >= M.W || y >= M.H) return null;
    const at = sim.at(x, y);
    let gx = hitX, gz = hitZ;
    if (objTile) { gx = x + 0.5; gz = y + 0.5; }
    // links: measured along the ray against the wires where they are drawn (pole line, sag height)
    let link = world.network.nearestLink(o, d, 0.45);
    if (!link && at.links && at.links.length) link = at.links[0];
    return { x, y, building: at.building || null, node: at.node || null, link: link || null, wx: gx - 0.5, wy: gz - 0.5 };
  }

  // ---- API ----
  const api = {
    frame(dt) { try { frame(dt); } catch (e) { console.error('[render]', e); } },
    resize,
    setLayer,
    pick,
    pickCrew,
    // highlight a crew truck (ring), draw its remaining route on the road and a pin at its destination
    setCrewFocus(slot) { crewFocus = slot == null ? null : slot; if (world) world.crews.setFocus(crewFocus); },
    get crewFocus() { return crewFocus; },
    // where the truck is drawn (world coords), e.g. to fly the camera to it; null when not on screen yet
    crewPosition(slot) { return world ? world.crews.position(slot) : null; },
    setPreview(p) { if (world) world.overlays.setPreview(p || null); },
    setSelection(s) { if (world) world.overlays.setSelection(s || null); },
    focus(x, y, zoom) { camCtl.focus(x + 0.5, y + 0.5, zoom); },
    setToolActive(v) { camCtl.setToolActive(v); },
    openInterior(nodeId, el) {
      api.closeInterior();
      try { interior = openInteriorImpl(nodeId, el, sim) || null; } catch (e) { console.error('[interior]', e); interior = null; }
      return interior;
    },
    closeInterior() { if (interior) { try { interior.close(); } catch (e) { console.error(e); } interior = null; } },
    shake(v) { camCtl.shake(v); },
    // world (tile units, y up) → client pixel coords, or null when behind the camera
    worldToScreen(x, y, z) {
      const v = new THREE.Vector3(x, y, z).project(camCtl.camera);
      if (v.z > 1) return null;
      const rc = canvas.getBoundingClientRect();
      return { x: rc.left + (v.x + 1) / 2 * rc.width, y: rc.top + (1 - v.y) / 2 * rc.height };
    },
    // visible surface height (decks, sunken freeway, channel) — the same as terrain.groundH / surfaceH
    groundH(x, z) { return world ? world.terrain.groundH(x, z) : 0; },
    isDrivable(x, y) { return isDrivable(sim.map, x, y); },
    canDrive(x0, y0, x1, y1) { return canDrive(sim.map, x0, y0, x1, y1); },
    getView() { return camCtl.getView(); },
    setView(v) { camCtl.setView(v); },
    onKey(e) { return camCtl.onKey(e); },
    resetCamera() { camCtl.reset(); },
    get layer() { return layer; },
    stats,
    get _world() { return world; },
    three: { renderer, scene, get camera() { return camCtl.camera; } },
  };
  sim.on('loaded', () => { if (world && world.map !== sim.map) buildWorld(); });
  resize();
  return api;
}
