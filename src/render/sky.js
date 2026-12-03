// Day/night: sky colour, sun direction/colour, hemisphere ambient, fog, night factor.
import * as THREE from 'three';

// [hour, sky, sunColor, sunI, hemiSky, hemiGround, hemiI, night]
const KEYS = [
  [0, 0x0b1530, 0x8fa8ff, 0.35, 0x223366, 0x161a22, 0.55, 1],
  [4.6, 0x101c3a, 0x8fa8ff, 0.35, 0x223366, 0x161a22, 0.55, 1],
  [5.6, 0x4a3f6b, 0xff9a6a, 0.7, 0x6a5a88, 0x3a3030, 0.7, 0.75],
  [6.4, 0xf2a46b, 0xffb27a, 1.5, 0xf0c0a0, 0x6a5a48, 0.9, 0.3],
  [7.5, 0xbfd8e8, 0xfff0dc, 2.3, 0xd8e8f8, 0x8a7a5a, 1.05, 0],
  [12, 0xa9d3f0, 0xfffaf0, 2.7, 0xdfeeff, 0x9a8a68, 1.15, 0],
  [16.5, 0xb6d4e6, 0xfff0d8, 2.4, 0xdfe8f0, 0x8a7a5a, 1.05, 0],
  [18.0, 0xf09a62, 0xffa060, 1.6, 0xf0b090, 0x6a5040, 0.9, 0.25],
  [19.0, 0x8a4f78, 0xff7050, 0.8, 0x8a6090, 0x3a2a30, 0.75, 0.65],
  [20.2, 0x1a2148, 0x9fb0ff, 0.4, 0x2a3570, 0x181a24, 0.6, 1],
  [24, 0x0b1530, 0x8fa8ff, 0.35, 0x223366, 0x161a22, 0.55, 1],
];

export function createSky(scene) {
  const sun = new THREE.DirectionalLight(0xffffff, 2.5);
  const hemi = new THREE.HemisphereLight(0xdfeeff, 0x9a8a68, 1.1);
  scene.add(sun); scene.add(sun.target); scene.add(hemi);
  scene.background = new THREE.Color();
  scene.fog = new THREE.Fog(0xffffff, 400, 900);
  const ca = new THREE.Color(), cb = new THREE.Color();
  const out = { night: 0, sky: new THREE.Color(), haze: new THREE.Color() };
  function lerpHex(a, b, t, target) { ca.setHex(a); cb.setHex(b); return target.copy(ca).lerp(cb, t); }

  function update(hour, target, viewH, heat) {
    hour = ((hour % 24) + 24) % 24;
    let i = 0;
    while (i < KEYS.length - 2 && KEYS[i + 1][0] <= hour) i++;
    const A = KEYS[i], B = KEYS[i + 1];
    const t = Math.max(0, Math.min(1, (hour - A[0]) / Math.max(1e-3, B[0] - A[0])));
    lerpHex(A[1], B[1], t, scene.background);
    if (heat) scene.background.lerp(ca.setHex(0xe8c08a), 0.25);
    lerpHex(A[2], B[2], t, sun.color);
    sun.intensity = A[3] + (B[3] - A[3]) * t;
    lerpHex(A[4], B[4], t, hemi.color);
    lerpHex(A[5], B[5], t, hemi.groundColor);
    hemi.intensity = A[6] + (B[6] - A[6]) * t;
    out.night = A[7] + (B[7] - A[7]) * t;
    // sun path: rises in the east (+x), sets west; moon overhead-ish at night
    const dayT = (hour - 6) / 12; // 0 sunrise, 1 sunset
    let dx, dy, dz;
    if (dayT >= -0.04 && dayT <= 1.04) {
      const th = Math.PI * Math.max(0, Math.min(1, dayT)), e = Math.sin(th) * 1.0 + 0.22;
      dx = Math.cos(th) * Math.cos(e); dy = Math.sin(e); dz = (0.35 + 0.5 * Math.sin(th)) * Math.cos(e);
    } else { dx = -0.35; dy = 0.85; dz = 0.45; }
    const d = 150;
    sun.position.set(target.x + dx * d, dy * d, target.z + dz * d);
    sun.target.position.set(target.x, 0, target.z);
    sun.target.updateMatrixWorld();
    // haze for locked-area dimming + fog
    out.haze.copy(scene.background).lerp(ca.setHex(0x9a9080), 0.5);
    scene.fog.color.copy(scene.background);
    scene.fog.near = 400 + viewH * 0.25;
    scene.fog.far = 400 + viewH * 2.6;
    // shadow frustum follows the view
    if (sun.castShadow) {
      const s = Math.min(110, viewH * 0.85);
      const c = sun.shadow.camera;
      if (c.right !== s) { c.left = -s; c.right = s; c.top = s; c.bottom = -s; c.near = 1; c.far = 400; c.updateProjectionMatrix(); }
    }
    return out;
  }
  return { sun, hemi, update };
}
