// Trees: palm / oak / chaparral shrub, one InstancedMesh each.
import * as THREE from 'three';
import { litMaterial } from './materials.js';
import { palmModel, oakModel, shrubModel } from './netmodels.js';

export function createTrees(sim, U, terrain, group) {
  const mat = litMaterial(U);
  const geos = [palmModel().build(), oakModel().build(), shrubModel().build()];
  const meshes = [];
  const M = sim.map;
  const byKind = [[], [], []];
  for (const t of M.trees) byKind[t[2]].push(t);
  // extra render-only backyard trees (deterministic) so the suburbs feel leafy
  {
    let hs = 777;
    const r = () => { hs = (hs * 48271) % 2147483647; return hs / 2147483647; };
    for (let y = 0; y < M.H; y++) for (let x = 0; x < M.W; x++) {
      const i = M.idx(x, y);
      const a = r(), b = r(), c = r(), d = r();
      if (M.zone[i] !== 1 || M.road[i] || M.terrain[i] !== 0 || (M.lotAt && M.lotAt[i] >= 0) || (M.clear && M.clear[i])) continue;
      if (a > 0.3) continue;
      byKind[b < 0.3 ? 0 : 1].push([x + 0.2 + c * 0.6, y + 0.2 + d * 0.6, b < 0.3 ? 0 : 1]);
    }
  }
  const m4 = new THREE.Matrix4(), s4 = new THREE.Matrix4();
  for (let k = 0; k < 3; k++) {
    const mesh = new THREE.InstancedMesh(geos[k], mat, Math.max(1, byKind[k].length));
    mesh.frustumCulled = false;
    meshes.push(mesh); group.add(mesh);
  }
  let h = 1;
  const rnd = () => { h = (h * 16807) % 2147483647; return h / 2147483647; };
  function rebuild() {
    const nAt = sim.nAt;
    h = 12345;
    for (let k = 0; k < 3; k++) {
      const mesh = meshes[k];
      let n = 0;
      for (const [x, y] of byKind[k]) {
        const r1 = rnd(), r2 = rnd();
        const tx = Math.floor(x), ty = Math.floor(y);
        if (nAt && M.inb(tx, ty) && nAt[M.idx(tx, ty)] >= 0) continue;
        const s = k === 0 ? 0.85 + r1 * 0.5 : k === 1 ? 0.8 + r1 * 0.6 : 0.7 + r1 * 0.8;
        m4.makeRotationY(r2 * Math.PI * 2);
        s4.makeScale(s, k === 0 ? s * (0.9 + r2 * 0.3) : s, s);
        m4.multiply(s4);
        m4.setPosition(x, terrain.groundH(x, y) - 0.02, y);
        mesh.setMatrixAt(n++, m4);
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
  rebuild();
  function setShadows(on) { for (const m of meshes) m.castShadow = on; }
  function dispose() { for (const m of meshes) { group.remove(m); m.dispose(); } for (const g of geos) g.dispose(); mat.dispose(); }
  return { rebuild, setShadows, dispose, meshes };
}
