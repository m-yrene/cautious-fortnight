// Crew trucks with progress bars (SimCity-4 style "crews at work" indicator).
// Animated purely from sim.workView() (every crew is a persistent slot), never mutates state.
// * line crews: white bucket truck (boom folded on the road; on site the bucket rises to the pole top, then
//   comes down to the house attachment for a drop; never longer than the boom), yellow trencher for
//   underground work, flatbed crane truck for construction; repair crews: orange service truck + amber beacon.
// * trucks follow the sim's own route (route/routeT) in the right-hand lane with rounded corners, at the
//   sim's speed; heights from terrain.groundH (bridge and overpass decks). A truck that would have to cross
//   lots to reach a new position fades out and in instead of sliding. Idle trucks park in yard spaces on
//   real street tiles near their CO (one per curb per straight street tile, nearest first).
// * one progress bar per working crew (constant screen size, faces the camera) and a hollow
//   "waiting for a crew" bar + cone at every queued project, all in ONE instanced draw call.
// * focus (renderer.setCrewFocus): pulsing ring at the truck, its remaining route dashed on the road, a pin at
//   the destination. pick() finds the truck nearest a screen point.
// Draw calls: one InstancedMesh per model (8, only those with instances are drawn), bars 1, lights 1, dust 1,
// focus 4 (only while focused).
import * as THREE from 'three';
import { GB } from './geo.js';
import { litMaterial, lin, srgb } from './materials.js';
import { Inst } from './instpool.js';
import { PointCloud } from './points.js';
import { CREWS, ROAD, TERRAIN } from '../config.js';
import { isDrivable, canDrive } from './terrain.js';
import { poleSpot } from '../sim/plant.js';
import { COMM_H } from './poles.js';

// ---------------------------------------------------------------- models (local: +x forward, +z right, y up)
const C = {
  white: lin(0xf3f3ef), whiteShade: lin(0xdad9d3), tyre: lin(0x1f2023), frame: lin(0x3a3b40), glass: lin(0x26323f),
  blue: lin(0x2a5fae), amber: lin(0xffb020), red: lin(0xb8231c), headl: lin(0xfff6d0), grey: lin(0x8f969c),
  yellow: lin(0xf1b51a), yellowDark: lin(0xb88a12), orange: lin(0xee6f1c), orangeDark: lin(0xb9540f),
  hiVis: lin(0xd4ea36), jeans: lin(0x2c3c63), skin: lin(0xd7a27a), hat: lin(0xfff3c0), cone: lin(0xff5a0a),
  fiber: lin(0xf1d64a), deck: lin(0x8a6a48), cab: lin(0xd9cdb0), cabTop: lin(0xc4b89a), dirt: lin(0x8c6c48),
};
const HW = 0.088; // truck half width

function chassis(b, wheelX) {
  for (const x of wheelX) for (const s of [-1, 1]) {
    const z0 = s > 0 ? HW - 0.026 : -HW - 0.004, z1 = s > 0 ? HW + 0.004 : -HW + 0.026;
    b.box(x - 0.038, 0, z0, x + 0.038, 0.07, z1, C.tyre);
    b.quad([x - 0.016, 0.02, s * (HW + 0.0045)], [x + 0.016, 0.02, s * (HW + 0.0045)], [x + 0.016, 0.05, s * (HW + 0.0045)], [x - 0.016, 0.05, s * (HW + 0.0045)], C.grey, 0, [0, 0, s]);
  }
  b.box(-0.23, 0.032, -0.06, 0.23, 0.052, 0.06, C.frame);
}
// conventional cab (x 0.085..0.235): cab box, hood, windshield, side windows, grille, headlights, bumper
function cab(b, col, stripe) {
  const x0 = 0.085, x1 = 0.18;
  b.box(x0, 0.045, -HW, x1, 0.182, HW, col);
  b.box(x1, 0.045, -HW + 0.006, 0.235, 0.112, HW - 0.006, col);
  b.quad([x1 + 0.001, 0.122, -HW + 0.01], [x1 + 0.001, 0.122, HW - 0.01], [x1 + 0.001, 0.175, HW - 0.01], [x1 + 0.001, 0.175, -HW + 0.01], C.glass, 0, [1, 0, 0]);
  for (const s of [-1, 1]) {
    const z = s * (HW + 0.001);
    b.quad([x0 + 0.03, 0.122, z], [x1 - 0.01, 0.122, z], [x1 - 0.01, 0.172, z], [x0 + 0.03, 0.172, z], C.glass, 0, [0, 0, s]);
    if (stripe) b.quad([x0, 0.09, z], [0.235, 0.09, s * (HW - 0.005)], [0.235, 0.102, s * (HW - 0.005)], [x0, 0.102, z], stripe, 0, [0, 0, s]);
    b.quad([0.2365, 0.072, s * 0.058 - 0.016], [0.2365, 0.072, s * 0.058 + 0.016], [0.2365, 0.096, s * 0.058 + 0.016], [0.2365, 0.096, s * 0.058 - 0.016], C.headl, 0, [1, 0, 0]);
  }
  b.quad([0.236, 0.066, -0.036], [0.236, 0.066, 0.036], [0.236, 0.104, 0.036], [0.236, 0.104, -0.036], C.frame, 0, [1, 0, 0]);
  b.box(0.232, 0.034, -HW, 0.25, 0.058, HW, C.grey);
}
function tail(b, x = -0.236) {
  for (const s of [-1, 1]) b.quad([x, 0.075, s * 0.07 - 0.012], [x, 0.075, s * 0.07 + 0.012], [x, 0.1, s * 0.07 + 0.012], [x, 0.1, s * 0.07 - 0.012], C.red, 0, [-1, 0, 0]);
}
// compartment door lines on a utility body side
function doors(b, x0, x1, y0, y1, col, n) {
  for (const s of [-1, 1]) for (let i = 1; i < n; i++) {
    const x = x0 + (x1 - x0) * i / n, z = s * (HW + 0.0015);
    b.quad([x - 0.002, y0 + 0.008, z], [x + 0.002, y0 + 0.008, z], [x + 0.002, y1 - 0.008, z], [x - 0.002, y1 - 0.008, z], col, 0, [0, 0, s]);
  }
}
// a beam of square section between two points in the local x-y plane (z centred)
function beam(b, x0, y0, x1, y1, hz, t, col) {
  let nx = -(y1 - y0), ny = x1 - x0; const l = Math.hypot(nx, ny) || 1; nx *= t / 2 / l; ny *= t / 2 / l;
  const A = [x0 + nx, y0 + ny], B = [x1 + nx, y1 + ny], Cc = [x1 - nx, y1 - ny], D = [x0 - nx, y0 - ny];
  b.quad([A[0], A[1], -hz], [B[0], B[1], -hz], [B[0], B[1], hz], [A[0], A[1], hz], col, 0, [nx, ny, 0]);
  b.quad([D[0], D[1], -hz], [Cc[0], Cc[1], -hz], [Cc[0], Cc[1], hz], [D[0], D[1], hz], col, 0, [-nx, -ny, 0]);
  b.quad([A[0], A[1], hz], [B[0], B[1], hz], [Cc[0], Cc[1], hz], [D[0], D[1], hz], col, 0, [0, 0, 1]);
  b.quad([A[0], A[1], -hz], [B[0], B[1], -hz], [Cc[0], Cc[1], -hz], [D[0], D[1], -hz], col, 0, [0, 0, -1]);
}
function lineman(b, x, y, z, s = 1) { // tiny figure (bucket / cab occupant)
  b.box(x - 0.012 * s, y, z - 0.016 * s, x + 0.012 * s, y + 0.03 * s, z + 0.016 * s, C.hiVis);
  b.box(x - 0.009 * s, y + 0.03 * s, z - 0.009 * s, x + 0.009 * s, y + 0.046 * s, z + 0.009 * s, C.skin);
  b.box(x - 0.012 * s, y + 0.044 * s, z - 0.012 * s, x + 0.013 * s, y + 0.056 * s, z + 0.012 * s, C.hat);
}

const BUCKET_PIVOT = [0.035, 0.178], CRANE_PIVOT = [0.05, 0.168];
function bucketTruckModel() {
  const b = new GB();
  chassis(b, [0.15, -0.125]);
  cab(b, C.white, C.blue);
  b.box(-0.236, 0.05, -HW, 0.078, 0.136, HW, C.white, 0, C.whiteShade);
  doors(b, -0.236, 0.078, 0.05, 0.136, C.whiteShade, 4);
  for (const s of [-1, 1]) b.quad([-0.236, 0.09, s * (HW + 0.0016)], [0.078, 0.09, s * (HW + 0.0016)], [0.078, 0.1, s * (HW + 0.0016)], [-0.236, 0.1, s * (HW + 0.0016)], C.blue, 0, [0, 0, s]);
  b.cyl(BUCKET_PIVOT[0], 0, 0.034, 0.03, 0.136, BUCKET_PIVOT[1] - 0.004, 6, C.grey);
  b.box(-0.21, 0.136, -0.014, -0.195, 0.16, 0.014, C.frame); // boom rest
  for (const s of [-1, 1]) b.box(0.05, 0, s > 0 ? HW : -HW - 0.03, 0.07, 0.07, s > 0 ? HW + 0.03 : -HW, C.yellowDark); // outriggers
  b.box(0.115, 0.182, -0.05, 0.15, 0.198, 0.05, C.amber); // light bar
  tail(b);
  return b;
}
function armModel() { // unit length along +x from the pivot; scaled per instance
  const b = new GB();
  b.box(0, -0.014, -0.014, 0.55, 0.014, 0.014, C.white, 0, C.white);
  b.box(0.5, -0.011, -0.011, 1, 0.011, 0.011, C.fiber, 0, C.fiber);
  return b;
}
function basketModel() { // origin = boom tip; hangs below
  const b = new GB();
  b.box(-0.006, -0.03, -0.006, 0.006, 0.004, 0.006, C.frame);
  b.box(-0.03, -0.075, -0.03, 0.03, -0.018, 0.03, C.fiber, 0, C.yellowDark);
  lineman(b, 0, -0.03, 0, 1.15);
  return b;
}
function trencherModel() {
  const b = new GB();
  for (const s of [-1, 1]) b.box(-0.135, 0, s > 0 ? 0.052 : -0.098, 0.135, 0.056, s > 0 ? 0.098 : -0.052, C.tyre);
  b.box(-0.125, 0.056, -0.08, 0.1, 0.13, 0.08, C.yellow, 0, C.yellowDark);
  b.box(-0.125, 0.13, -0.055, -0.03, 0.155, 0.055, C.yellowDark);
  for (const x of [-0.005, 0.095]) for (const z of [-0.062, 0.062]) b.box(x - 0.006, 0.13, z - 0.006, x + 0.006, 0.245, z + 0.006, C.frame);
  b.box(-0.015, 0.245, -0.072, 0.105, 0.258, 0.072, C.yellow);
  b.box(0.03, 0.13, -0.022, 0.065, 0.16, 0.022, C.frame);
  lineman(b, 0.045, 0.16, 0, 1.2);
  // front backfill blade + push arms
  b.box(0.155, 0, -0.11, 0.178, 0.062, 0.11, C.yellowDark);
  for (const s of [-1, 1]) b.box(0.1, 0.035, s * 0.07 - 0.008, 0.16, 0.05, s * 0.07 + 0.008, C.yellowDark);
  // rear digging chain boom angled into the ground
  beam(b, -0.11, 0.12, -0.36, -0.04, 0.02, 0.045, C.frame);
  beam(b, -0.12, 0.16, -0.2, 0.06, 0.012, 0.024, C.yellowDark);
  b.cyl(-0.095, -0.04, 0.008, 0.008, 0.155, 0.225, 4, C.frame);
  // spoil pile beside the trench
  b.blob(-0.3, 0.0, 0.09, 0.08, 0.035, 0.04, C.dirt, 0, 6, 2);
  return b;
}
function craneModel() {
  const b = new GB();
  chassis(b, [0.15, -0.125]);
  cab(b, C.white, C.blue);
  b.box(-0.236, 0.05, -HW, 0.03, 0.072, HW, C.deck, 0, C.deck);
  b.box(0.03, 0.05, -0.07, 0.078, 0.13, 0.07, C.yellow, 0, C.yellowDark);
  b.cyl(CRANE_PIVOT[0], 0, 0.03, 0.028, 0.13, CRANE_PIVOT[1] - 0.004, 6, C.yellowDark);
  // the cabinet being delivered, strapped down
  b.box(-0.205, 0.072, -0.058, -0.05, 0.19, 0.058, C.cab, 0, C.cabTop);
  for (const x of [-0.17, -0.09]) for (const s of [-1, 1]) b.quad([x - 0.004, 0.072, s * 0.0595], [x + 0.004, 0.072, s * 0.0595], [x + 0.004, 0.19, s * 0.0595], [x - 0.004, 0.19, s * 0.0595], C.orange, 0, [0, 0, s]);
  for (const s of [-1, 1]) b.box(0.0, 0, s > 0 ? HW : -HW - 0.03, 0.02, 0.07, s > 0 ? HW + 0.03 : -HW, C.yellowDark);
  b.box(0.115, 0.182, -0.05, 0.15, 0.198, 0.05, C.amber);
  tail(b);
  return b;
}
function serviceModel() {
  const b = new GB();
  chassis(b, [0.15, -0.125]);
  cab(b, C.orange, C.white);
  b.box(-0.236, 0.05, -HW, 0.078, 0.168, HW, C.orange, 0, C.orangeDark);
  doors(b, -0.236, 0.078, 0.05, 0.168, C.orangeDark, 3);
  for (const s of [-1, 1]) b.quad([-0.236, 0.09, s * (HW + 0.0016)], [0.078, 0.09, s * (HW + 0.0016)], [0.078, 0.102, s * (HW + 0.0016)], [-0.236, 0.102, s * (HW + 0.0016)], C.white, 0, [0, 0, s]);
  // ladder rack
  for (const s of [-1, 1]) b.box(-0.22, 0.168, s * 0.05 - 0.006, 0.07, 0.18, s * 0.05 + 0.006, C.grey);
  for (let i = 0; i < 6; i++) b.box(-0.2 + i * 0.05, 0.172, -0.05, -0.192 + i * 0.05, 0.178, 0.05, C.grey);
  b.box(0.1, 0.182, -0.058, 0.14, 0.2, 0.058, C.amber);
  tail(b);
  return b;
}
function workerModel() { // origin at feet, facing +x
  const b = new GB();
  b.box(-0.009, 0, -0.017, 0.009, 0.046, -0.003, C.jeans);
  b.box(-0.009, 0, 0.003, 0.009, 0.046, 0.017, C.jeans);
  b.box(-0.012, 0.046, -0.02, 0.012, 0.088, 0.02, C.hiVis);
  b.box(-0.007, 0.05, -0.027, 0.007, 0.086, -0.02, C.hiVis);
  b.box(-0.007, 0.05, 0.02, 0.007, 0.086, 0.027, C.hiVis);
  b.box(-0.0095, 0.088, -0.0095, 0.0095, 0.107, 0.0095, C.skin);
  b.box(-0.0125, 0.104, -0.0125, 0.0145, 0.116, 0.0125, C.hat);
  return b;
}
function coneModel() {
  const b = new GB();
  b.box(-0.02, 0, -0.02, 0.02, 0.006, 0.02, C.frame);
  b.cyl(0, 0, 0.016, 0.003, 0.006, 0.07, 6, C.cone);
  b.cyl(0, 0, 0.0115, 0.0098, 0.03, 0.042, 6, C.white, 0, false);
  return b;
}

// ---------------------------------------------------------------- progress bars: one instanced quad, screen-space size
const BAR_VS = `
attribute vec3 iPos;
attribute vec4 iData;   // fill, mode (0 line, 1 repair, 2 queued, 3 queued-blocked), alpha, lift (css px)
attribute vec3 iCol;
uniform float uPxu;
uniform float uDpr;
uniform vec2 uSize;     // active bar size, device px
varying vec2 vPx;
varying vec2 vSize;
varying vec4 vData;
varying vec3 vCol;
void main() {
  vec2 sz = uSize;
  if (iData.y > 1.5) sz = vec2(floor(uSize.x * 0.62), max(4.0 * uDpr, floor(uSize.y * 0.8)));
  vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
  vec2 c = position.xy;
  mv.xy += vec2(c.x * sz.x * 0.5, (c.y * 0.5 + 0.5) * sz.y + iData.w * uDpr) / uPxu;
  gl_Position = projectionMatrix * mv;
  vPx = (c * 0.5 + 0.5) * sz; vSize = sz; vData = iData; vCol = iCol;
}`;
const BAR_FS = `
uniform float uTime;
uniform float uDpr;
varying vec2 vPx;
varying vec2 vSize;
varying vec4 vData;
varying vec3 vCol;
float sdBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
void main() {
  vec2 hs = vSize * 0.5;
  float d = sdBox(vPx - hs, hs, min(hs.y, 3.0 * uDpr));
  float a = 1.0 - smoothstep(-0.6, 0.6, d);
  if (a <= 0.01) discard;
  float bw = uDpr;
  float inner = d + bw;
  vec3 col; float al;
  if (vData.y < 1.5) {
    col = vec3(0.04, 0.05, 0.06); al = 0.92;
    if (inner < 0.0) {
      col = vec3(0.17, 0.19, 0.22);
      float fx = (vPx.x - bw) / max(1.0, vSize.x - 2.0 * bw);
      if (fx <= vData.x) {
        col = vCol;
        float st = mod(vPx.x - vPx.y - uTime * 12.0 * uDpr, 8.0 * uDpr);
        col *= 1.0 + 0.18 * step(4.0 * uDpr, st);
        col *= 0.8 + 0.35 * (vPx.y / vSize.y);
      }
    }
  } else {
    // waiting for a crew: hollow grey bar with three breathing dots
    if (inner >= 0.0) { col = vec3(0.86, 0.87, 0.89); al = 0.95; }
    else {
      col = vec3(0.12, 0.13, 0.15); al = 0.4;
      if (vData.y < 2.5) {
        for (int i = 0; i < 3; i++) {
          vec2 p = vec2(vSize.x * (0.3 + 0.2 * float(i)), hs.y);
          float k = 0.5 + 0.5 * sin(uTime * 3.0 - float(i) * 1.1);
          float dd = length(vPx - p) - max(1.0, vSize.y * 0.2);
          if (dd < 0.0) { col = vec3(0.86); al = 0.35 + 0.6 * k; }
        }
      }
    }
  }
  gl_FragColor = vec4(col, a * al * vData.z);
}`;

const BAR_CAP = 1024;
function createBars(group) {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const pos = new Float32Array(BAR_CAP * 3), data = new Float32Array(BAR_CAP * 4), col = new Float32Array(BAR_CAP * 3);
  const aPos = new THREE.InstancedBufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
  const aData = new THREE.InstancedBufferAttribute(data, 4).setUsage(THREE.DynamicDrawUsage);
  const aCol = new THREE.InstancedBufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('iPos', aPos); geo.setAttribute('iData', aData); geo.setAttribute('iCol', aCol);
  const attrs = [aPos, aData, aCol];
  geo.instanceCount = 0;
  const mat = new THREE.ShaderMaterial({
    vertexShader: BAR_VS, fragmentShader: BAR_FS, transparent: true, depthTest: false, depthWrite: false,
    uniforms: { uPxu: { value: 20 }, uDpr: { value: 1 }, uSize: { value: new THREE.Vector2(40, 7) }, uTime: { value: 0 } },
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; mesh.renderOrder = 11; mesh.matrixAutoUpdate = false;
  group.add(mesh);
  let n = 0;
  return {
    mesh, mat,
    begin() { n = 0; },
    add(x, y, z, fill, mode, alpha, lift, rgb) {
      if (n >= BAR_CAP) return;
      pos[n * 3] = x; pos[n * 3 + 1] = y; pos[n * 3 + 2] = z;
      data[n * 4] = fill; data[n * 4 + 1] = mode; data[n * 4 + 2] = alpha; data[n * 4 + 3] = lift;
      col[n * 3] = rgb[0]; col[n * 3 + 1] = rgb[1]; col[n * 3 + 2] = rgb[2];
      n++;
    },
    end() {
      geo.instanceCount = n; mesh.visible = n > 0;
      if (!n) return;
      for (const a of attrs) { a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; }
    },
    dispose() { group.remove(mesh); geo.dispose(); mat.dispose(); },
  };
}

// ---------------------------------------------------------------- ground light decals (night): flat additive quads
const POOL_VS = `
attribute vec4 iA;   // x, y, z, rotation
attribute vec4 iB;   // half length, half width, alpha, shape (0 round pool, 1 headlight beam)
attribute vec3 iC;
varying vec2 vUv;
varying vec4 vB;
varying vec3 vC;
void main() {
  vec2 q = position.xy * iB.xy;
  float c = cos(iA.w), s = sin(iA.w);
  vec3 p = vec3(iA.x + q.x * c - q.y * s, iA.y, iA.z + q.x * s + q.y * c);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  vUv = position.xy; vB = iB; vC = iC;
}`;
const POOL_FS = `
varying vec2 vUv;
varying vec4 vB;
varying vec3 vC;
void main() {
  float a;
  if (vB.w < 0.5) { float d = length(vUv); a = pow(max(0.0, 1.0 - d), 1.6); }
  else {
    float t = vUv.x * 0.5 + 0.5;                       // 0 at the lamp, 1 at the far end
    float w = mix(0.22, 1.0, t);
    a = pow(1.0 - t, 1.3) * (1.0 - smoothstep(0.55 * w, w, abs(vUv.y))) * smoothstep(0.0, 0.12, t);
  }
  a *= vB.z;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vC * a, 1.0);
}`;
function createPools(group, cap) {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  geo.setIndex([0, 2, 1, 0, 3, 2]);
  const A = new Float32Array(cap * 4), B = new Float32Array(cap * 4), Cc = new Float32Array(cap * 3);
  const aA = new THREE.InstancedBufferAttribute(A, 4).setUsage(THREE.DynamicDrawUsage);
  const aB = new THREE.InstancedBufferAttribute(B, 4).setUsage(THREE.DynamicDrawUsage);
  const aC = new THREE.InstancedBufferAttribute(Cc, 3).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('iA', aA); geo.setAttribute('iB', aB); geo.setAttribute('iC', aC);
  const attrs = [aA, aB, aC];
  geo.instanceCount = 0;
  const mat = new THREE.ShaderMaterial({
    vertexShader: POOL_VS, fragmentShader: POOL_FS, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; mesh.renderOrder = 3; mesh.matrixAutoUpdate = false;
  group.add(mesh);
  let n = 0;
  return {
    begin() { n = 0; },
    add(x, y, z, rot, hl, hw, alpha, shape, rgb) {
      if (n >= cap || alpha < 0.01) return;
      A[n * 4] = x; A[n * 4 + 1] = y; A[n * 4 + 2] = z; A[n * 4 + 3] = rot;
      B[n * 4] = hl; B[n * 4 + 1] = hw; B[n * 4 + 2] = alpha; B[n * 4 + 3] = shape;
      Cc[n * 3] = rgb[0]; Cc[n * 3 + 1] = rgb[1]; Cc[n * 3 + 2] = rgb[2];
      n++;
    },
    end() {
      geo.instanceCount = n; mesh.visible = n > 0;
      if (!n) return;
      for (const a of attrs) { a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; }
    },
    dispose() { group.remove(mesh); geo.dispose(); mat.dispose(); },
  };
}

// ---------------------------------------------------------------- focus overlay: remaining route on the road surface
const ROUTE_VS = `
attribute float aS;
varying float vS;
void main() { vS = aS; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const ROUTE_FS = `
uniform float uS;
uniform float uEnd;
uniform float uTime;
uniform vec3 uCol;
varying float vS;
void main() {
  if (vS < uS || vS > uEnd) discard;
  float d = fract((vS - uTime * 1.6) / 0.55);
  float on = step(d, 0.62);
  float fadeIn = smoothstep(uS, uS + 0.4, vS);
  gl_FragColor = vec4(mix(uCol * 0.55, uCol, on), (0.55 + 0.4 * on) * fadeIn);
}`;
const ROUTE_STEP = 0.2, ROUTE_W = 0.12;

// ---------------------------------------------------------------- helpers
const TAU = Math.PI * 2;
const wrap = (a) => { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; };
const turnToward = (h, t, max) => { const d = wrap(t - h); return Math.abs(d) <= max ? t : h + Math.sign(d) * max; };
const clamp01 = (v) => v < 0 ? 0 : v > 1 ? 1 : v;
const ease = (v) => { v = clamp01(v); return v * v * (3 - 2 * v); };
const ihash = (n) => { let h = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
const LANE = 0.2;        // driving: right-hand lane, offset from the centre line
const PARK_LANE = 0.24;  // a working truck pulls over a little further
const CURB = 0.3;        // depot rows: parked along the curb
const CORNER_R = 0.38;   // corners are rounded over this distance (tiles) on either side
const JOIN_MAX = 2.5;    // a new route starting further than this from the truck: fade out and in
const GAP_PAD = 0.45;    // an off-street piece of a route is left / rejoined this far from its ends (clear of the rounded corner)
const GLIDE_MAX = 3.2;   // on-site moves up to this far are driven (straight along the street)
const VS = 1.3;          // vehicles are drawn a little larger than life so they read at the default zoom
const PS = 1.25;         // workers and cones
const BOOM_MAX = 0.85, BOOM_MIN = 0.2; // boom length (model units, ×VS in the world)
const MAX_SLOTS = 96;    // depot parking spaces per yard
const DROP_HOLD = 0.5;   // seconds (animation time) the bucket stays at the pole top before going to the house
const BAR_LINE = srgb(0x45c8ff), BAR_REPAIR = srgb(0xffa832);
const L_HEAD = srgb(0xfff1c8), L_TAIL = srgb(0xff3020), L_AMBER = srgb(0xffa21a), L_WORK = srgb(0xffe9b8), DUST = srgb(0xb09670);
const CONES_TRENCH = [[-0.6, -0.12], [-0.38, -0.17], [0.38, -0.16]], CONES_TRUCK = [[-0.46, -0.06], [-0.42, -0.18], [0.42, -0.16]];
const SIDES_HEAD = [-0.058, 0.058], SIDES_TAIL = [-0.07, 0.07];
const MOVING_STAGE = { cable: 1, trench: 1, feeder: 1 };
const STAGE_CODE = { drive: 1, setup: 2, cable: 3, trench: 4, drop: 5, feeder: 6, build: 7, upgrade: 8, splice: 9, repair: 10, idle: 11, return: 12 };

// A drive on screen: a polyline (world x, z) with the lane offset baked in and rounded corners. Distances
// are measured on the un-offset centre line, so the sim's routeT maps straight onto it.
class Track {
  constructor() { this.cap = 0; this.n = 0; this.len = 0; this.seg = 0; this.ver = 0; this._grow(32); }
  _grow(cap) {
    const raw = new Float32Array(cap * 2), off = new Float32Array(cap * 2), cum = new Float32Array(cap);
    if (this.raw) raw.set(this.raw.subarray(0, this.n * 2));
    this.raw = raw; this.off = off; this.cum = cum; this.cap = cap;
  }
  begin() { this.n = 0; this.len = 0; this.seg = 0; }
  push(x, z) {
    const r = this.raw; let n = this.n;
    if (n > 0 && Math.abs(r[n * 2 - 2] - x) < 1e-4 && Math.abs(r[n * 2 - 1] - z) < 1e-4) return;
    if (n >= 2) { // collinear, same direction: extend the last segment
      const ax = r[n * 2 - 4], az = r[n * 2 - 3], qx = r[n * 2 - 2], qz = r[n * 2 - 1];
      const ux = qx - ax, uz = qz - az, vx = x - qx, vz = z - qz;
      if (Math.abs(ux * vz - uz * vx) < 1e-5 && ux * vx + uz * vz > 0) { r[n * 2 - 2] = x; r[n * 2 - 1] = z; return; }
    }
    if (n >= this.cap) this._grow(this.cap * 2);
    this.raw[n * 2] = x; this.raw[n * 2 + 1] = z; this.n = n + 1;
  }
  // offsets: interior vertices mitred; the ends offset along their segment's normal unless told not to.
  // laneOf(ax, az, bx, bz) (optional): the lane offset a segment may take (0 where a diagonal step squeezes
  // between two lots); a vertex takes the smaller of its two segments' lanes.
  finish(lane, offStart, offEnd, laneOf) {
    const n = this.n, r = this.raw, o = this.off, c = this.cum;
    c[0] = 0;
    for (let i = 1; i < n; i++) c[i] = c[i - 1] + Math.hypot(r[i * 2] - r[i * 2 - 2], r[i * 2 + 1] - r[i * 2 - 1]);
    this.len = n ? c[n - 1] : 0;
    let lp = lane;
    for (let i = 0; i < n; i++) {
      let ax = 0, az = 0, bx = 0, bz = 0, ha = false, hb = false, ln = lane;
      if (i > 0) { const dx = r[i * 2] - r[i * 2 - 2], dz = r[i * 2 + 1] - r[i * 2 - 1], l = Math.hypot(dx, dz) || 1; ax = -dz / l; az = dx / l; ha = true; }
      if (i < n - 1) {
        const dx = r[i * 2 + 2] - r[i * 2], dz = r[i * 2 + 3] - r[i * 2 + 1], l = Math.hypot(dx, dz) || 1; bx = -dz / l; bz = dx / l; hb = true;
        if (laneOf) ln = laneOf(r[i * 2], r[i * 2 + 1], r[i * 2 + 2], r[i * 2 + 3]);
      }
      const lv = ha && hb ? Math.min(lp, ln) : hb ? ln : lp;
      lp = ln;
      let ox = 0, oz = 0;
      if (ha && hb) {
        const k2 = 1 + ax * bx + az * bz;
        if (k2 < 0.3) { ox = bx * lv; oz = bz * lv; } else { ox = (ax + bx) * lv / k2; oz = (az + bz) * lv / k2; }
      } else if (hb && offStart) { ox = bx * lv; oz = bz * lv; } else if (ha && offEnd) { ox = ax * lv; oz = az * lv; }
      o[i * 2] = r[i * 2] + ox; o[i * 2 + 1] = r[i * 2 + 1] + oz;
    }
    this.seg = 0; this.ver++;
  }
  // position + tangent at distance s → out[0..3]
  at(s, out) {
    const n = this.n, c = this.cum, o = this.off;
    if (n < 2) { out[0] = n ? o[0] : 0; out[1] = n ? o[1] : 0; out[2] = 1; out[3] = 0; return out; }
    s = s < 0 ? 0 : s > this.len ? this.len : s;
    let i = this.seg;
    if (i > n - 2) i = n - 2;
    while (i < n - 2 && c[i + 1] < s) i++;
    while (i > 0 && c[i] > s) i--;
    this.seg = i;
    const L = c[i + 1] - c[i];
    let k = -1, r = 0;
    if (i > 0) { r = Math.min(CORNER_R, L / 2, (c[i] - c[i - 1]) / 2); if (s - c[i] < r) k = i; }
    if (k < 0 && i + 1 < n - 1) { r = Math.min(CORNER_R, L / 2, (c[i + 2] - c[i + 1]) / 2); if (c[i + 1] - s < r) k = i + 1; }
    if (k < 0 || r < 1e-4) {
      const u = L > 0 ? (s - c[i]) / L : 0;
      const dx = o[i * 2 + 2] - o[i * 2], dz = o[i * 2 + 3] - o[i * 2 + 1];
      out[0] = o[i * 2] + dx * u; out[1] = o[i * 2 + 1] + dz * u; out[2] = dx; out[3] = dz;
      return out;
    }
    const Lp = c[k] - c[k - 1], Ln = c[k + 1] - c[k];
    const bx = o[k * 2], bz = o[k * 2 + 1];
    const fa = 1 - r / Lp, fc = r / Ln;
    const ax = o[k * 2 - 2] + (bx - o[k * 2 - 2]) * fa, az = o[k * 2 - 1] + (bz - o[k * 2 - 1]) * fa;
    const cx = bx + (o[k * 2 + 2] - bx) * fc, cz = bz + (o[k * 2 + 3] - bz) * fc;
    const t = clamp01((s - (c[k] - r)) / (2 * r)), mt = 1 - t;
    out[0] = mt * mt * ax + 2 * mt * t * bx + t * t * cx; out[1] = mt * mt * az + 2 * mt * t * bz + t * t * cz;
    out[2] = (bx - ax) * mt + (cx - bx) * t; out[3] = (bz - az) * mt + (cz - bz) * t;
    return out;
  }
}

export function createCrews(sim, U, terrain, group, opts = {}) {
  const M = sim.map, W = M.W, H = M.H, N = W * H;
  const mat = litMaterial(U);
  const mk = (b, cap) => new Inst(group, b.build(), mat, { cap });
  const I = {
    bucket: mk(bucketTruckModel(), 32), arm: mk(armModel(), 32), basket: mk(basketModel(), 32),
    trench: mk(trencherModel(), 8), crane: mk(craneModel(), 8), svc: mk(serviceModel(), 32),
    worker: mk(workerModel(), 32), cone: mk(coneModel(), 32),
  };
  const truckInst = [I.bucket, I.arm, I.trench, I.crane, I.svc];
  const bars = createBars(group);
  const pools = createPools(group, 512);
  const lights = new PointCloud(1024, { minPx: 1.5, maxPx: 90, additive: true, renderOrder: 7 });
  const dust = new PointCloud(192, { minPx: 2, maxPx: 70, renderOrder: 7 });
  group.add(lights.obj, dust.obj);
  const dpr = opts.dpr || (() => Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));
  const heightOf = opts.heightOf || null;

  // ---------- the map: where a truck may be ----------
  const drv = (x, y) => isDrivable(M, x, y);
  // tiles a truck never stands on: the sunken freeway lanes and the open channel (bridges are fine)
  const bad = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const r = M.road[i];
    if (r === ROAD.FREEWAY ? !(M.overpass && M.overpass[i]) : (terrain.band && terrain.band[i] && !(terrain.bridge && terrain.bridge[i]) && M.terrain[i] === TERRAIN.WASH)) bad[i] = 1;
  }
  const badAt = (x, z) => { const tx = Math.floor(x), tz = Math.floor(z); return tx >= 0 && tz >= 0 && tx < W && tz < H && bad[tz * W + tx] === 1; };
  // snap a heading to the road axis at a tile (the sim's heading is a hint)
  function alignHeading(tx, ty, h) {
    if (!drv(tx, ty)) return h;
    const hor = drv(tx - 1, ty) || drv(tx + 1, ty), ver = drv(tx, ty - 1) || drv(tx, ty + 1);
    if (!hor && !ver) return h;
    const c = Math.cos(h), s = Math.sin(h);
    if (hor && (!ver || Math.abs(c) >= Math.abs(s))) return c >= 0 ? 0 : Math.PI;
    return s >= 0 ? Math.PI / 2 : -Math.PI / 2;
  }

  // ---------- depot yards: parking spaces on real street tiles, filled nearest first ----------
  const yards = new Map(); // access tile index → { slots: [{x, z, h, path: Float32Array}], owner: Int32Array }
  const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  function buildYard(tx, ty) {
    const slots = [];
    // the access tile may not be drivable (a node on a lot): start from the nearest street tile
    if (!drv(tx, ty)) {
      let best = -1, bd = 1e9;
      for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) if (drv(tx + dx, ty + dy) && dx * dx + dy * dy < bd) { bd = dx * dx + dy * dy; best = (ty + dy) * W + tx + dx; }
      if (best >= 0) { tx = best % W; ty = (best / W) | 0; }
    }
    const prev = new Map(), order = [ty * W + tx];
    prev.set(ty * W + tx, -1);
    for (let h = 0; h < order.length && order.length < 600 && slots.length < MAX_SLOTS; h++) {
      const i = order[h], x = i % W, y = (i / W) | 0;
      if (h > 0) {
        // a straight piece of street (no intersection, no deck): two spaces, one along each curb
        const E = drv(x + 1, y), Wd = drv(x - 1, y), Nn = drv(x, y - 1), S = drv(x, y + 1);
        const hor = (E || Wd) && !Nn && !S, ver = (Nn || S) && !E && !Wd;
        const deck = M.road[i] === ROAD.FREEWAY || (terrain.bridge && terrain.bridge[i]);
        if ((hor || ver) && !deck) {
          const p = prev.get(i), px = p % W, py = (p / W) | 0;
          let ax = x - px, az = y - py;
          if (hor) { ax = ax >= 0 ? 1 : -1; az = 0; } else { az = az >= 0 ? 1 : -1; ax = 0; }
          if (ax === 0 && az === 0) ax = 1;
          const hd = Math.atan2(az, ax), rx = -az, rz = ax;
          // tile chain depot → parent
          const chain = [];
          for (let c = p; c !== -1; c = prev.get(c)) chain.push(c);
          for (const side of [1, -1]) {
            const path = new Float32Array(chain.length * 2 + 2);
            for (let k = 0; k < chain.length; k++) { const c = chain[chain.length - 1 - k]; path[k * 2] = (c % W) + 0.5; path[k * 2 + 1] = ((c / W) | 0) + 0.5; }
            const sx = x + 0.5 + rx * CURB * side, sz = y + 0.5 + rz * CURB * side;
            path[chain.length * 2] = sx; path[chain.length * 2 + 1] = sz;
            slots.push({ x: sx, z: sz, h: hd, path });
          }
        }
      }
      for (let k = 0; k < 8; k++) {
        const nx = x + D8[k][0], ny = y + D8[k][1];
        if (!canDrive(M, x, y, nx, ny)) continue;
        const j = ny * W + nx;
        if (prev.has(j)) continue;
        prev.set(j, i); order.push(j);
      }
    }
    return { slots, owner: new Int32Array(slots.length).fill(-1) };
  }
  function yardAt(wx, wz) {
    const tx = Math.floor(wx), ty = Math.floor(wz), key = ty * W + tx;
    let y = yards.get(key);
    if (!y) { y = buildYard(tx, ty); yards.set(key, y); }
    return y;
  }
  function takeSpace(v, yard) {
    if (v.yard === yard && v.space >= 0) return;
    freeSpace(v);
    for (let k = 0; k < yard.owner.length; k++) if (yard.owner[k] < 0) { yard.owner[k] = v.slot; v.yard = yard; v.space = k; return; }
  }
  function freeSpace(v) {
    if (v.yard && v.space >= 0 && v.yard.owner[v.space] === v.slot) v.yard.owner[v.space] = -1;
    v.yard = null; v.space = -1;
  }

  // ---------- vehicles: one per crew slot (stable), animated from workView alone ----------
  const vehicles = new Map(); // crew slot → vehicle
  let frameNo = 0, seed = 1, atime = 0, lastState = null;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  function newVehicle(c) {
    return {
      slot: c.slot, kind: c.kind, seen: 0, type: c.kind === 'repair' ? 'svc' : 'bucket', crew: c,
      x: 0, z: 0, h: 0, y: 0, placed: false, vis: 0, hideF: 1, scale: 0, gone: false,
      pend: false, px: 0, pz: 0, ph: 0,                     // a pending jump (applied when faded out)
      mode: 'rest', tr: new Track(), gaps: [], simRoute: null, pre: 0, simLen: 0, s: 0, sT: 0, s0: 0, autoTrack: false,
      gx: 0, gz: 0, gh: 0, haveGoal: false, glideOK: true, creep: false, moving: false,
      yard: null, space: -1,
      key: -1, jobT: 0, nGoal: 0, goal: new Float32Array(6), boomT: 0, wy: Math.PI, wp: -0.035, wl: 0.27, deploy: 0,
      fill: 0, pObs: -1, tObs: 0, rate: 0, gap: 1, rph: rnd() * TAU, dustT: 0,
      m: new THREE.Matrix4(), tip: [0, 0, 0], site: [0, 0], siteH: 0,
    };
  }
  function vehicleType(c) {
    if (c.kind === 'repair') return 'svc';
    if (c.state !== 'work') return 'bucket';
    if (c.stage === 'trench') return 'trench';
    if (c.stage === 'build') return 'crane';
    if (c.stage === 'drop') {
      if (c.ug) return 'trench';
      const code = sim.state.dist && sim.state.dist[Math.floor(c.z) * W + Math.floor(c.x)];
      if (code === 3 || code === 4) return 'trench';
    }
    return 'bucket';
  }
  // jump (fade out, move, fade in); immediate when not on screen yet
  function jump(v, x, z, h) {
    if (!v.placed || v.vis < 0.02) { v.x = x; v.z = z; v.h = h; v.placed = true; v.pend = false; v.boomT = 0; v.deploy = 0; return; }
    v.pend = true; v.px = x; v.pz = z; v.ph = h;
  }

  const _t = new Float32Array(4);
  // the sim handed this crew a new drive: build the track (yard exit + route + yard entry), join it smoothly
  function newRoute(v, c, vDrive) {
    v.simRoute = c.route;
    const tr = v.tr, R = c.route;
    tr.begin();
    // The sim's route may begin and end with a short hop off the street (from / to a point on a lot or a
    // cross-country link): the truck drives the street part [kA, kB] only and waits out the hops.
    const onSt = (k) => { const tx = Math.floor(R[k][0] + 0.5), ty = Math.floor(R[k][1] + 0.5); return drv(tx, ty) && !bad[ty * W + tx]; };
    let kA = 0, kB = R.length - 1;
    while (kA < kB && !onSt(kA)) kA++;
    while (kB > kA && !onSt(kB)) kB--;
    if (!onSt(kA)) { kA = 0; kB = R.length - 1; } // no street on it at all: as given
    let simLen = 0, lead = 0;
    for (let k = 1; k < R.length; k++) { simLen += Math.hypot(R[k][0] - R[k - 1][0], R[k][1] - R[k - 1][1]); if (k === kA) lead = simLen; }
    let pre = -lead, joined = false, k0 = kA;
    const r0x = R[kA][0] + 0.5, r0z = R[kA][1] + 0.5;
    const far = !v.placed || (c.routeT || 0) * simLen - lead > Math.max(8, vDrive * 1.5);
    // The track starts where the truck stands and reaches the route along the street (never across lots):
    // leaving a yard space: out along the street to the access tile first
    if (!far && v.yard && v.space >= 0 && v.mode !== 'track') {
      const sp = v.yard.slots[v.space], P = sp.path, n = P.length / 2;
      if (Math.hypot(v.x - sp.x, v.z - sp.z) < 0.3 && Math.hypot(P[0] - r0x, P[1] - r0z) < 0.75) {
        tr.push(v.x, v.z);
        for (let k = n - 2; k >= 0; k--) tr.push(P[k * 2], P[k * 2 + 1]);
        joined = true;
      }
    }
    // anywhere else on a street close by: along the street tiles to the route's first street tile
    if (!far && !joined && Math.hypot(v.x - r0x, v.z - r0z) <= JOIN_MAX) {
      const jp = streetPath(Math.floor(v.x), Math.floor(v.z), Math.floor(r0x), Math.floor(r0z), 5);
      if (jp) {
        tr.push(v.x, v.z);
        for (let k = 1; k < jp.length; k++) tr.push((jp[k] % W) + 0.5, ((jp[k] / W) | 0) + 0.5);
        // already on that tile: straight on to the next route point (no hook back to the tile centre)
        if (jp.length === 1 && kB > kA) k0 = kA + 1;
        joined = true;
      }
    }
    freeSpace(v);
    // distance along the centre line from the truck to the route point R[k0], less the route's own
    // distance to it: the sim's routeT then maps onto the track as pre + routeT * simLen
    if (joined) {
      const n = tr.n, r = tr.raw;
      for (let k = 1; k < n; k++) pre += Math.hypot(r[k * 2] - r[k * 2 - 2], r[k * 2 + 1] - r[k * 2 - 1]);
      pre += Math.hypot(R[k0][0] + 0.5 - r[n * 2 - 2], R[k0][1] + 0.5 - r[n * 2 - 1]);
      if (k0 > kA) pre -= Math.hypot(R[k0][0] - R[kA][0], R[k0][1] - R[kA][1]);
    }
    for (let k = k0; k <= kB; k++) tr.push(R[k][0] + 0.5, R[k][1] + 0.5);
    let offEnd = true;
    // heading back to the yard: the space is part of the drive
    if (c.state === 'return' && c.dest) {
      const yard = yardAt(c.dest.x, c.dest.z);
      takeSpace(v, yard);
      if (v.space >= 0) {
        const P = yard.slots[v.space].path, n = P.length / 2;
        for (let k = 1; k < n; k++) tr.push(P[k * 2], P[k * 2 + 1]);
        offEnd = n < 2;
      }
    }
    tr.finish(LANE, !joined, offEnd, laneOf);
    v.pre = pre; v.simLen = simLen; v.autoTrack = false;
    // pieces of the route that leave the street (the sim found no street path and went straight across):
    // the truck does not drive those, it fades out before and in after (see the track move in update)
    v.gaps.length = 0;
    for (let i = 0; i + 1 < tr.n; i++) {
      const r = tr.raw;
      if (straightOK(r[i * 2], r[i * 2 + 1], r[i * 2 + 2], r[i * 2 + 3])) continue;
      const a = Math.max(0, tr.cum[i] - GAP_PAD), b = Math.min(tr.len, tr.cum[i + 1] + GAP_PAD), g = v.gaps;
      if (g.length && a <= g[g.length - 1]) g[g.length - 1] = b; else g.push(a, b);
    }
    if (joined) v.s = v.s0 = 0; // the track's first point is the truck itself
    else {
      // too far (or not on a street that leads there): fade out, and in on the route
      const sT = Math.max(0, pre + (c.routeT || 0) * simLen);
      tr.at(sT, _t);
      jump(v, _t[0], _t[1], Math.atan2(_t[3], _t[2]));
      v.s = v.s0 = sT;
    }
    v.mode = 'track';
  }
  // the lane offset a track segment may take: a diagonal step between two street tiles that only touch at
  // a corner passes through that corner, so it keeps to the centre line unless the tile on its right is
  // paved too (a street, or a half-paved corner tile of the diagonal boulevard)
  const paved = (tx, ty) => drv(tx, ty) || !!(M.clear && tx >= 0 && ty >= 0 && tx < W && ty < H && M.clear[ty * W + tx]);
  function laneOf(ax, az, bx, bz) {
    const dx = bx - ax, dz = bz - az;
    if (Math.abs(Math.abs(dx) - Math.abs(dz)) > 0.05 || Math.abs(dx) < 0.5) return LANE;
    const sx = Math.sign(dx), sz = Math.sign(dz), n = Math.round(Math.abs(dx));
    let x = Math.floor(ax), y = Math.floor(az);
    for (let k = 0; k < n; k++, x += sx, y += sz) {
      // the two tiles beside this step: (x + sx, y) and (x, y + sz); the right-hand one is on the normal (-dz, dx)
      const right = (sx * 0.5) * -sz + (-sz * 0.5) * sx > 0 ? [x + sx, y] : [x, y + sz];
      if (!paved(right[0], right[1])) return 0;
    }
    return LANE;
  }
  // street tiles from (ax, ay) to (bx, by), at most `max` steps (canDrive: decks straight through, diagonals
  // only along a diagonal road); null when there is no such way. Breadth-first, a few dozen tiles at most.
  const spPrev = new Map(), spQ = [];
  function streetPath(ax, ay, bx, by, max) {
    if (!drv(ax, ay) || !drv(bx, by) || bad[ay * W + ax] || bad[by * W + bx]) return null;
    const a = ay * W + ax, b = by * W + bx;
    if (a === b) return [a];
    spPrev.clear(); spQ.length = 0;
    spPrev.set(a, -1); spQ.push(a, 0);
    for (let h = 0; h < spQ.length; h += 2) {
      const i = spQ[h], d = spQ[h + 1], x = i % W, y = (i / W) | 0;
      if (d >= max) continue;
      for (let k = 0; k < 8; k++) {
        const nx = x + D8[k][0], ny = y + D8[k][1];
        if (!canDrive(M, x, y, nx, ny)) continue;
        const j = ny * W + nx;
        if (spPrev.has(j) || bad[j]) continue;
        spPrev.set(j, i);
        if (j === b) { const out = []; for (let c = b; c !== -1; c = spPrev.get(c)) out.push(c); return out.reverse(); }
        spQ.push(j, d + 1);
      }
    }
    return null;
  }
  // a short private drive (yard entry when the crew arrived without a route)
  function privateTrack(v, P) {
    const tr = v.tr, n = P.length / 2;
    tr.begin();
    tr.push(v.x, v.z);
    for (let k = 0; k < n; k++) tr.push(P[k * 2], P[k * 2 + 1]);
    tr.finish(LANE, false, false);
    v.simRoute = null; v.pre = 0; v.simLen = 0; v.autoTrack = true; v.gaps.length = 0;
    v.s = v.s0 = 0;
    v.mode = 'track';
  }

  // ---------- the work site: where the truck parks, where the bucket goes ----------
  const _ps = [0, 0];
  function setGoal(v, k, x, y, z) { v.goal[k * 3] = x; v.goal[k * 3 + 1] = y; v.goal[k * 3 + 2] = z; }
  function workSite(v, c) {
    let x = c.x, z = c.z;
    let tx = Math.floor(x), ty = Math.floor(z);
    // the truck parks on a street: the work point's own tile, else the street tile nearest to it (a link
    // across lots, the channel, the sunken lanes). Workers, cones' site and the bucket aim at the work itself.
    if (!drv(tx, ty) || bad[ty * W + tx]) {
      const j = nearestStreet(x, z);
      if (j >= 0) { tx = j % W; ty = (j / W) | 0; x = tx + 0.5; z = ty + 0.5; }
    }
    // bucket goals: the pole top (communications space), then for an aerial drop the house attachment
    v.nGoal = 0;
    const t = c.target;
    const aerial = v.type === 'bucket';
    if (aerial && c.stage === 'drop') {
      const ps = poleSpot(M, tx, ty);
      setGoal(v, 0, ps[0], terrain.groundH(ps[0], ps[1]) + COMM_H - 0.05, ps[1]);
      const b = sim.bById && sim.bById.get(c.targetId);
      if (b) {
        const f = b.foot || 1, bx = b.x + f / 2, bz = b.y + f / 2;
        let dx = tx + 0.5 - bx, dz = ty + 0.5 - bz;
        const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
        const r = ihash(b.id * 13 + 7) - 0.5;
        const base = terrain.tileBase(b.x, b.y, f), top = heightOf ? heightOf('building', b) : base + 0.3;
        const ah = base + Math.min(0.21, Math.max(0.08, (top - base) * 0.45));
        setGoal(v, 1, bx + dx * 0.25 * f - dz * r * 0.22 * f, ah - 0.02, bz + dz * 0.25 * f + dx * r * 0.22 * f);
        v.nGoal = 2;
      } else v.nGoal = 1;
    } else if (aerial && t && (c.stage === 'cable' || c.stage === 'feeder' || (c.stage === 'upgrade' && c.targetType === 'link'))) {
      setGoal(v, 0, t[0], terrain.groundH(t[0], t[1]) + COMM_H - 0.05, t[1]);
      v.nGoal = 1;
    }
    // parked away from the work (a cross-country link): the boom stays folded, the crew walks over
    if (v.nGoal && Math.hypot(v.goal[0] - x, v.goal[2] - z) > 1.5) v.nGoal = 0;
    // park on the right-hand side facing along the street, the work on the kerb side
    let h = alignHeading(tx, ty, c.heading || 0);
    let rx = -Math.sin(h), rz = Math.cos(h);
    // the work point may be anywhere on the tile (a point along a link): keep its place along the street,
    // but measure the lane from the street's centre line
    { const cx = tx + 0.5, cz = ty + 0.5, al = Math.max(-0.4, Math.min(0.4, (x - cx) * rz - (z - cz) * rx)); x = cx + rz * al; z = cz - rx * al; }
    const moving = MOVING_STAGE[c.stage] || (c.stage === 'upgrade' && c.targetType === 'link');
    const sx = v.nGoal ? v.goal[0] : t ? t[0] : x, sz = v.nGoal ? v.goal[2] : t ? t[1] : z;
    if ((t || v.nGoal) && (!moving || c.stage === 'cable' || c.stage === 'feeder')) {
      const side = (sx - x) * rx + (sz - z) * rz;
      if (side < -0.02) { h += Math.PI; rx = -rx; rz = -rz; }
    }
    let px = x + rx * PARK_LANE, pz = z + rz * PARK_LANE;
    // slide along the street so the bucket reaches (beside the pole / the house)
    if (v.nGoal) {
      const ax = Math.cos(h), az = Math.sin(h), piv = BUCKET_PIVOT[0] * VS;
      let along = 0;
      for (let k = 0; k < v.nGoal; k++) along += (v.goal[k * 3] - px) * ax + (v.goal[k * 3 + 2] - pz) * az;
      along = along / v.nGoal - piv;
      along = Math.max(-0.42, Math.min(0.42, along));
      px += ax * along; pz += az * along;
    }
    v.gx = px; v.gz = pz; v.gh = wrap(h); v.haveGoal = true;
    v.creep = !!moving;
  }
  // the street tile (drivable, not the channel / sunken lanes) whose centre is nearest a world point; -1: none near
  function nearestStreet(x, z) {
    const tx = Math.floor(x), ty = Math.floor(z);
    let best = -1, bd = 1e9;
    for (let r = 1; r <= 12 && best < 0; r += r < 3 ? 2 : 3) {
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const nx = tx + dx, ny = ty + dy;
        if (!drv(nx, ny) || bad[ny * W + nx]) continue;
        const d = (nx + 0.5 - x) * (nx + 0.5 - x) + (ny + 0.5 - z) * (ny + 0.5 - z);
        if (d < bd) { bd = d; best = ny * W + nx; }
      }
    }
    return best;
  }
  // is a world point on a street tile (or within a hair of one: a glide may graze a tile corner)?
  const stTile = (x, z) => { const tx = Math.floor(x), tz = Math.floor(z); return drv(tx, tz) && !bad[tz * W + tx]; };
  const onStreet = (x, z) => stTile(x, z) || stTile(x + 0.08, z) || stTile(x - 0.08, z) || stTile(x, z + 0.08) || stTile(x, z - 0.08);
  // can the truck drive straight from where it is to (x1, z1) without leaving the street? Both ends and
  // every step between them on a street tile (a truck never crosses a lot: it fades out and in instead)
  function straightOK(x0, z0, x1, z1) {
    const d = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.ceil(d / 0.1));
    for (let k = 0; k <= n; k++) {
      const x = x0 + (x1 - x0) * k / n, z = z0 + (z1 - z0) * k / n, tx = Math.floor(x), tz = Math.floor(z);
      if (!drv(tx, tz) || bad[tz * W + tx]) return false;
    }
    return true;
  }
  // head for a parking pose: drive there if it is close and on the street, else jump
  function goTo(v, x, z, h, maxD) {
    v.gx = x; v.gz = z; v.gh = h; v.haveGoal = true;
    const d = Math.hypot(x - v.x, z - v.z);
    if (!v.placed) { jump(v, x, z, h); v.mode = 'rest'; return; }
    if (d < 0.01) { v.mode = 'rest'; return; }
    if (d > maxD || !straightOK(v.x, v.z, x, z)) { jump(v, x, z, h); v.mode = 'rest'; return; }
    v.mode = 'glide';
  }

  // ---------- matrices ----------
  const _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YZX'), _p = new THREE.Vector3(), _s = new THREE.Vector3();
  const _m = new THREE.Matrix4(), _armM = new THREE.Matrix4(), _tipM = new THREE.Matrix4();
  const _b1 = new THREE.Matrix4(), _b2 = new THREE.Matrix4();
  // ground under a wheel: the visible surface, except the sunken lanes / open channel (a wheel overhanging
  // a deck edge or a kerb by the channel takes the height under the truck's centre instead)
  function wheelH(x, z, hc) { return badAt(x, z) ? hc : terrain.groundH(x, z); }
  function vehicleMatrix(v, out, len = 0.22, wid = 0.1) {
    const x = v.x, z = v.z, h = v.h, s = v.scale;
    const c = Math.cos(h), sn = Math.sin(h);
    const hc = terrain.groundH(x, z);
    const hf = wheelH(x + c * len, z + sn * len, hc), hb = wheelH(x - c * len, z - sn * len, hc);
    const hr = wheelH(x - sn * wid, z + c * wid, hc), hl = wheelH(x + sn * wid, z - c * wid, hc);
    const y = Math.max((hf + hb) / 2, (hl + hr) / 2) + 0.003;
    _e.set(Math.atan((hl - hr) / (2 * wid)), -h, Math.atan((hf - hb) / (2 * len)));
    out.compose(_p.set(x, y, z), _q.setFromEuler(_e), _s.set(s * VS, s * VS, s * VS));
    v.y = y;
    return y;
  }
  // boom: vehicle matrix * T(pivot) * Ry(yaw) * Rz(pitch) [* S(len)]
  function boomMatrices(vm, piv, yaw, pitch, len, outArm, outTip) {
    _b1.makeTranslation(piv[0], piv[1], 0);
    _b2.makeRotationY(yaw); _b1.multiply(_b2);
    _b2.makeRotationZ(pitch); _b1.multiply(_b2);
    _b2.makeScale(len, 1, 1); _b1.multiply(_b2);
    outArm.multiplyMatrices(vm, _b1);
    _b1.makeTranslation(piv[0], piv[1], 0);
    _b2.makeRotationY(yaw); _b1.multiply(_b2);
    _b2.makeTranslation(Math.cos(pitch) * len, Math.sin(pitch) * len, 0); _b1.multiply(_b2);
    outTip.multiplyMatrices(vm, _b1);
  }
  function toLocal(v, wx, wz, out) {
    const dx = wx - v.x, dz = wz - v.z, c = Math.cos(v.h), s = Math.sin(v.h);
    out[0] = dx * c + dz * s; out[1] = -dx * s + dz * c; return out;
  }
  function toWorld(v, lx, lz, out) {
    const c = Math.cos(v.h), s = Math.sin(v.h);
    out[0] = v.x + lx * c - lz * s; out[1] = v.z + lx * s + lz * c; return out;
  }
  const _l = [0, 0], _w = [0, 0], _w2 = [0, 0];

  // what the crew works on, on the ground (for the worker on foot)
  function siteOf(v, c) {
    const t = c.target;
    let sx, sz;
    if (t) {
      sx = t[0]; sz = t[1];
      const dx = sx - v.x, dz = sz - v.z, d = Math.hypot(dx, dz) || 1;
      if (c.targetType === 'building') { const k = Math.min(d, 0.34); sx -= dx / d * k; sz -= dz / d * k; }
      else if (c.targetType === 'node') {
        const n = sim.nodeById && sim.nodeById.get(c.targetId);
        const big = n && (n.type === 'co' || n.type === 'hub');
        const k = Math.min(d * 0.9, big ? 0.85 : 0.2); sx -= dx / d * k; sz -= dz / d * k;
      } else { sx -= dx / d * 0.05; sz -= dz / d * 0.05; }
    } else { toWorld(v, 0, 0.4, _w); sx = _w[0]; sz = _w[1]; }
    v.site[0] = sx; v.site[1] = sz;
  }
  // boom pose toward a world point (tip where the basket floor reaches it), clamped to the boom's length
  const _pose = [0, 0, 0];
  function aimBoom(v, piv, gx, gy, gz, standoff) {
    toLocal(v, gx, gz, _l);
    let fx = _l[0] / VS - piv[0], rz = _l[1] / VS;
    const dy = (gy - v.y) / VS - piv[1] + 0.065;
    let hor = Math.hypot(fx, rz);
    const yaw = Math.atan2(-rz, fx);
    hor = Math.max(0.02, hor - standoff);
    const pitch = Math.atan2(dy, hor);
    _pose[0] = yaw; _pose[1] = pitch; _pose[2] = Math.max(BOOM_MIN, Math.min(BOOM_MAX, Math.hypot(hor, dy)));
    return _pose;
  }

  // ---------- focus: highlight ring, remaining route, destination marker ----------
  let focusSlot = null, focusVer = -1;
  const routeCap = { n: 4096 };
  const routeGeo = new THREE.BufferGeometry();
  let routePos = new Float32Array(routeCap.n * 2 * 3), routeS = new Float32Array(routeCap.n * 2);
  let routeIdx = new Uint32Array((routeCap.n - 1) * 6);
  function routeAttrs() {
    routeGeo.setAttribute('position', new THREE.BufferAttribute(routePos, 3));
    routeGeo.setAttribute('aS', new THREE.BufferAttribute(routeS, 1));
    routeGeo.setIndex(new THREE.BufferAttribute(routeIdx, 1));
  }
  routeAttrs();
  const routeMat = new THREE.ShaderMaterial({
    vertexShader: ROUTE_VS, fragmentShader: ROUTE_FS, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
    uniforms: { uS: { value: 0 }, uEnd: { value: 0 }, uTime: { value: 0 }, uCol: { value: new THREE.Color(1, 1, 1) } },
  });
  const routeMesh = new THREE.Mesh(routeGeo, routeMat);
  routeMesh.frustumCulled = false; routeMesh.renderOrder = 8; routeMesh.matrixAutoUpdate = false; routeMesh.visible = false;
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  const ringGeo = new THREE.RingGeometry(0.4, 0.48, 40).rotateX(-Math.PI / 2);
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.renderOrder = 10; ring.visible = false; ring.frustumCulled = false;
  const pinMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthWrite: false });
  const pinGeo = new THREE.ConeGeometry(0.13, 0.34, 12).rotateX(Math.PI).translate(0, 0.17, 0);
  const pin = new THREE.Mesh(pinGeo, pinMat);
  pin.renderOrder = 10; pin.visible = false; pin.frustumCulled = false;
  const destRing = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.27, 32).rotateX(-Math.PI / 2), ringMat);
  destRing.renderOrder = 10; destRing.visible = false; destRing.frustumCulled = false;
  group.add(routeMesh, ring, pin, destRing);
  function buildRouteGeo(v) {
    const tr = v.tr, L = tr.len;
    const n = Math.max(2, Math.ceil(L / ROUTE_STEP) + 1);
    if (n > routeCap.n) {
      routeCap.n = 1 << Math.ceil(Math.log2(n));
      routePos = new Float32Array(routeCap.n * 2 * 3); routeS = new Float32Array(routeCap.n * 2); routeIdx = new Uint32Array((routeCap.n - 1) * 6);
      routeAttrs();
    }
    const hw = ROUTE_W / 2;
    for (let k = 0; k < n; k++) {
      const s = Math.min(L, k * ROUTE_STEP);
      tr.at(s, _t);
      const tl = Math.hypot(_t[2], _t[3]) || 1, nx = -_t[3] / tl * hw, nz = _t[2] / tl * hw;
      const x = _t[0], z = _t[1];
      const y = (badAt(x, z) ? terrain.groundH(Math.floor(x) + 0.5, Math.floor(z) + 0.5) : terrain.groundH(x, z)) + 0.03;
      routePos[k * 6] = x + nx; routePos[k * 6 + 1] = y; routePos[k * 6 + 2] = z + nz;
      routePos[k * 6 + 3] = x - nx; routePos[k * 6 + 4] = y; routePos[k * 6 + 5] = z - nz;
      routeS[k * 2] = s; routeS[k * 2 + 1] = s;
      if (k < n - 1) { const a = k * 2, o = k * 6; routeIdx[o] = a; routeIdx[o + 1] = a + 1; routeIdx[o + 2] = a + 2; routeIdx[o + 3] = a + 1; routeIdx[o + 4] = a + 3; routeIdx[o + 5] = a + 2; }
    }
    routeGeo.attributes.position.needsUpdate = true; routeGeo.attributes.aS.needsUpdate = true; routeGeo.index.needsUpdate = true;
    routeGeo.setDrawRange(0, (n - 1) * 6);
    routeMat.uniforms.uEnd.value = L;
    tr.seg = 0;
  }
  function drawFocus(time) {
    const v = focusSlot != null ? vehicles.get(focusSlot) : null;
    if (!v || !v.placed || v.gone) { routeMesh.visible = ring.visible = pin.visible = destRing.visible = false; return; }
    const c = v.crew, col = v.kind === 'repair' ? BAR_REPAIR : BAR_LINE;
    ringMat.color.setRGB(col[0], col[1], col[2]); pinMat.color.setRGB(col[0], col[1], col[2]);
    routeMat.uniforms.uCol.value.setRGB(Math.min(1, col[0] * 1.15), Math.min(1, col[1] * 1.15), Math.min(1, col[2] * 1.15));
    const pulse = 1 + 0.08 * Math.sin(time * 5);
    const ry = terrain.groundH(v.x, v.z) + 0.02;
    ring.position.set(v.x, ry, v.z); ring.scale.setScalar(pulse * Math.max(0.3, v.scale)); ring.visible = true;
    // remaining route: the track ahead of the truck
    const driving = v.mode === 'track' && v.s < v.tr.len - 0.05;
    if (driving) {
      if (focusVer !== v.tr.ver) { focusVer = v.tr.ver; buildRouteGeo(v); }
      routeMat.uniforms.uS.value = v.s; routeMat.uniforms.uTime.value = time;
      routeMesh.visible = true;
    } else routeMesh.visible = false;
    // destination: where it is driving to, or the work it is doing
    let dx = null, dz = 0;
    if (c && (c.state === 'drive' || c.state === 'return') && c.dest) { dx = c.dest.x; dz = c.dest.z; }
    else if (c && c.state === 'work') { if (c.target) { dx = c.target[0]; dz = c.target[1]; } else { dx = c.x; dz = c.z; } }
    else if (driving) { v.tr.at(v.tr.len, _t); dx = _t[0]; dz = _t[1]; }
    if (dx !== null) {
      const gy = terrain.groundH(dx, dz);
      pin.position.set(dx, gy + 0.42 + 0.06 * Math.sin(time * 3), dz); pin.visible = true;
      destRing.position.set(dx, gy + 0.03, dz); destRing.visible = true;
    } else pin.visible = destRing.visible = false;
  }

  // ---------- queued markers scratch ----------
  const qStamp = new Uint32Array(N), qCount = new Uint8Array(N);
  let qStampN = 0;
  const stats = { ms: 0, last: 0, viewMs: 0, vehicles: 0 };

  function update(dt, time, env) {
    const G = sim.state;
    if (!G || !sim.workView) return;
    const tStart = performance.now();
    let wv;
    try { wv = sim.workView(); } catch (e) { return; }
    const tView = performance.now();
    frameNo++;
    // a new game / loaded save: start from scratch (every truck fades in where it is)
    if (G !== lastState) { lastState = G; for (const v of vehicles.values()) freeSpace(v); vehicles.clear(); yards.clear(); }
    const night = env ? env.night || 0 : 0;
    const paused = !!(G.time.paused || !G.time.speed || G.over);
    const speed = paused ? 0 : G.time.speed;
    // booms, workers, walking: game time (frozen while paused, a little quicker at high speed)
    const adt = paused ? 0 : dt * Math.min(3, Math.max(1, speed));
    atime += adt;
    // driving: the sim's own speed (tiles per real second)
    const vDrive = CREWS.driveTilesPerSec * speed * (G.mode === 'sandbox' ? 6 : 1);
    const vCap = vDrive * 1.6 + 0.3;                           // catching up after folding the boom
    const vCrawl = Math.max(2, Math.min(30, vDrive));         // on-site moves, yard manoeuvres
    const rdt = paused ? 0 : dt;
    const pxu = opts.pxPerUnit ? opts.pxPerUnit() : 20, d = dpr();

    for (const k in I) I[k].begin();
    bars.begin(); pools.begin();
    nl = 0;
    let nd = dust.count;

    for (let ci = 0; ci < wv.crews.length; ci++) {
      const c = wv.crews[ci];
      let v = vehicles.get(c.slot);
      if (!v) { v = newVehicle(c); vehicles.set(c.slot, v); }
      v.crew = c; v.seen = frameNo; v.gone = false;
      const type = vehicleType(c);
      if (type !== v.type) {
        // a different truck for this part of the job (trencher / crane): swap while folded
        if (v.boomT < 0.03) { v.type = type; v.key = -1; if (v.placed) v.vis = Math.min(v.vis, 0.5); }
      }
      // ---- where should it be? ----
      const st = c.state;
      if ((st === 'drive' || st === 'return') && c.route && c.route.length) {
        if (c.route !== v.simRoute) newRoute(v, c, vDrive);
        v.sT = v.pre + (c.routeT || 0) * v.simLen;
        v.key = -1;
      } else if (v.mode === 'track' && v.s < v.tr.len - 1e-3) {
        // arrived in the sim: finish the drive (and the way into the yard space) on screen
        v.sT = v.tr.len;
        if (st === 'idle' && !v.yard) { const y = yardAt(c.x, c.z); takeSpace(v, y); }
      } else if (st === 'work' && !liveWork(c)) {
        // a job that is over (the sim reports the slot as 'work' with no project for a step): stay put
        if (!v.placed) { v.vis = 0; v.scale = 0; continue; }
        v.key = -1;
      } else if (st === 'work') {
        // on site: park beside the pole / house (a new step of the job is a short drive along the street)
        freeSpace(v);
        const key = workKey(c);
        if (key !== v.key) { v.key = key; v.jobT = 0; workSite(v, c); if (!v.pend) goTo(v, v.gx, v.gz, v.gh, GLIDE_MAX); }
        else if (v.mode !== 'glide' && !v.pend && (Math.abs(v.x - v.gx) > 0.01 || Math.abs(v.z - v.gz) > 0.01)) goTo(v, v.gx, v.gz, v.gh, GLIDE_MAX);
      } else {
        // idle: a space in the yard nearest the crew's CO (into it along the street when just arrived)
        v.key = -1;
        const yard = yardAt(c.x, c.z);
        if (v.yard !== yard || v.space < 0) takeSpace(v, yard);
        const sp = v.space >= 0 ? yard.slots[v.space] : null;
        const gx = sp ? sp.x : c.x, gz = sp ? sp.z : c.z, gh = sp ? sp.h : c.heading || 0;
        // (a glide under way is re-checked when the space it was heading for changed)
        const moved = Math.abs(v.gx - gx) > 0.01 || Math.abs(v.gz - gz) > 0.01;
        if ((v.mode !== 'glide' || moved) && !v.pend && (Math.abs(v.x - gx) > 0.01 || Math.abs(v.z - gz) > 0.01)) {
          if (sp && v.placed && Math.hypot(v.x - (Math.floor(c.x) + 0.5), v.z - (Math.floor(c.z) + 0.5)) < 1.2) privateTrack(v, sp.path);
          else goTo(v, gx, gz, gh, GLIDE_MAX);
        }
        v.gx = gx; v.gz = gz; v.gh = gh; v.haveGoal = true;
      }
      // ---- move ----
      const folded = v.boomT < 0.03 && v.deploy < 0.12;
      v.moving = false;
      if (v.pend) {
        v.vis = Math.max(0, v.vis - dt * 6);
        if (v.vis <= 0) { v.x = v.px; v.z = v.pz; v.h = v.ph; v.pend = false; v.boomT = 0; v.deploy = 0; }
      } else {
        v.vis = Math.min(1, v.vis + dt * 4);
        if (v.mode === 'track') {
          if (folded && rdt > 0) {
            const cap = v.autoTrack ? vCrawl : vCap;
            const ds = Math.min(v.sT - v.s, cap * rdt);
            if (ds > 0) { v.s += ds; v.moving = true; }
          }
          // off the street ahead: hop to where the route is back on it (fade out and in)
          let hop = false;
          for (let k = 0; k < v.gaps.length; k += 2) if (v.s > v.gaps[k] + 1e-3 && v.s < v.gaps[k + 1]) { v.s = v.gaps[k + 1]; hop = true; }
          v.tr.at(v.s, _t);
          if (hop) { v.moving = false; jump(v, _t[0], _t[1], Math.atan2(_t[3], _t[2])); }
          else { v.x = _t[0]; v.z = _t[1]; }
          if (v.moving) v.h = turnToward(v.h, Math.atan2(_t[3], _t[2]), rdt * (8 + vDrive * 1.5));
          if (!v.autoTrack && v.simRoute && v.s >= v.tr.len - 1e-3 && st !== 'drive' && st !== 'return') v.mode = 'rest';
          if (v.autoTrack && v.s >= v.tr.len - 1e-3) { v.mode = 'rest'; v.autoTrack = false; }
        } else if (v.mode === 'glide') {
          const dx = v.gx - v.x, dz = v.gz - v.z, dd = Math.hypot(dx, dz);
          const canGo = folded || (v.creep && dd < 1.6);
          if (dd < 0.004) { v.x = v.gx; v.z = v.gz; v.mode = 'rest'; }
          else if (canGo && rdt > 0) {
            const step = Math.min(dd, vCrawl * rdt * Math.min(1, 0.25 + dd * 2));
            const nx = v.x + dx / dd * step, nz = v.z + dz / dd * step;
            if (!onStreet(nx, nz)) { jump(v, v.gx, v.gz, v.gh); v.mode = 'rest'; } // never across a lot: fade instead
            else {
              v.x = nx; v.z = nz; v.moving = true;
              const dh = Math.atan2(dz, dx);
              const back = dd < 1.7 && Math.abs(wrap(dh - v.h)) > 2.0; // short shuffle backwards: keep facing
              if (!back && dd > 0.06) v.h = turnToward(v.h, dh, rdt * 7);
              else v.h = turnToward(v.h, v.gh, rdt * 3);
            }
          }
        }
        if (v.mode === 'rest' && v.haveGoal && !v.moving) v.h = turnToward(v.h, v.gh, adt * 3.5);
      }
      // hidden while over the open channel / the sunken lanes (only short hops onto a street get there)
      v.hideF += ((badAt(v.x, v.z) ? 0 : 1) - v.hideF) * Math.min(1, dt * 10);
      v.scale = ease(v.vis) * v.hideF;
      drawVehicle(v, c, time, night, adt, paused, nd);
      nd = ndOut;
    }
    // crews that are gone (fired): fade out
    for (const v of vehicles.values()) {
      if (v.seen === frameNo) continue;
      if (!v.gone) { v.gone = true; freeSpace(v); }
      v.vis -= dt * 4; v.scale = ease(v.vis);
      if (v.vis <= 0) { vehicles.delete(v.slot); continue; }
      vehicleMatrix(v, v.m);
      instOf(v).add(v.m);
    }

    // queued projects: waiting-for-a-crew markers
    qStampN++;
    const many = wv.queued.length > 24;
    let qn = 0;
    for (let qi = 0; qi < wv.queued.length; qi++) {
      const q = wv.queued[qi];
      if (qn++ > 400) break;
      const tx = Math.floor(q.x), ty = Math.floor(q.z);
      if (tx < 0 || ty < 0 || tx >= W || ty >= H) continue;
      const i = ty * W + tx;
      if (qStamp[i] !== qStampN) { qStamp[i] = qStampN; qCount[i] = 0; }
      const k = qCount[i]++;
      if (k > 3) continue;
      let y = terrain.groundH(q.x, q.z), cone = true;
      const ni = sim.nAt ? sim.nAt[i] : -1, bi = sim.bAt ? sim.bAt[i] : -1;
      if (ni >= 0 && G.nodes[ni] && heightOf) { y = heightOf('node', G.nodes[ni]) + 0.05; cone = false; }
      else if (bi >= 0 && G.buildings[bi] && heightOf) { y = heightOf('building', G.buildings[bi]) + 0.05; cone = false; }
      if (cone && k === 0 && I.cone.n < 600) {
        const cx = q.x + 0.22, cz = q.z + 0.22;
        _m.compose(_p.set(cx, terrain.groundH(cx, cz), cz), _q.identity(), _s.set(1.5, 1.5, 1.5));
        I.cone.add(_m);
      }
      bars.add(q.x, y + (cone ? 0.12 : 0), q.z, 0, q.blocked ? 3 : 2, (many ? 0.6 : 0.9) * (q.blocked ? 0.7 : 1), 2 + k * 9, BAR_LINE);
    }

    for (const k in I) I[k].end();
    bars.end(); pools.end();
    bars.mat.uniforms.uTime.value = time;
    bars.mat.uniforms.uPxu.value = pxu;
    bars.mat.uniforms.uDpr.value = d;
    const css = pxu / d;
    const bw = Math.round(Math.max(26, Math.min(50, css * 1.1)) * d);
    bars.mat.uniforms.uSize.value.set(bw, Math.round(Math.max(6, Math.min(9, bw / d * 0.18)) * d));
    lights.commit(nl);
    lights.mat.uniforms.uScale.value = pxu; lights.mat.uniforms.uTime.value = time; lights.mat.uniforms.uGlow.value = night;
    dustStep(dt, nd, paused);
    dust.mat.uniforms.uScale.value = pxu;
    drawFocus(time);
    const tEnd = performance.now();
    stats.last = tEnd - tView;
    stats.ms = stats.ms * 0.95 + stats.last * 0.05;
    stats.viewMs = stats.viewMs * 0.95 + (tView - tStart) * 0.05;
    stats.vehicles = vehicles.size;
  }
  // is this crew really on a job? (a 'work' slot whose project / repair target is gone reports stage 'idle')
  function liveWork(c) {
    if (c.state !== 'work' || c.stage === 'idle' || c.stage === 'return' || c.stage === 'drive') return false;
    return c.kind !== 'line' || c.projectId != null;
  }
  function workKey(c) {
    const t = c.target;
    const i = Math.floor(c.z) * W + Math.floor(c.x);
    return (i * 16 + (STAGE_CODE[c.stage] || 0)) + (t ? (Math.round(t[0] * 8) * 4096 + Math.round(t[1] * 8) + 1) * N * 16 : 0);
  }
  const instOf = (v) => v.type === 'svc' ? I.svc : v.type === 'trench' ? I.trench : v.type === 'crane' ? I.crane : I.bucket;

  let ndOut = 0;
  function drawVehicle(v, c, time, night, adt, paused, nd) {
    ndOut = nd;
    const onJob = liveWork(c);
    const working = onJob && v.mode === 'rest' && !v.pend;
    // boom: bucket to the pole / drop, crane over the node; folded on the road
    const crane = v.type === 'crane';
    const boomStage = (v.type === 'bucket' && v.nGoal > 0) || crane;
    const wantBoom = onJob && boomStage && !v.pend && (working || (v.creep && v.mode === 'glide'));
    v.boomT = clamp01(v.boomT + (wantBoom ? adt * 1.4 : -adt * 2.2));
    v.deploy = clamp01(v.deploy + (working ? adt * 2.2 : -adt * 4));
    if (working && v.boomT > 0.95) v.jobT += adt;
    const vy = vehicleMatrix(v, v.m);
    if (v.scale <= 0.001) return;
    instOf(v).add(v.m);
    let barY = vy + 0.3 * VS;
    siteOf(v, c);
    if (v.type === 'bucket' || crane) {
      const piv = crane ? CRANE_PIVOT : BUCKET_PIVOT;
      const yawS = Math.PI, pitchS = crane ? 0.12 : -0.035, lenS = crane ? 0.22 : 0.27;
      if (v.boomT > 0 && onJob) {
        let P;
        if (crane) {
          const t = c.target || v.site;
          toLocal(v, t[0], t[1], _l);
          const px = piv[0] * VS, dd = Math.hypot(_l[0] - px, _l[1]) || 1, reach = Math.min(dd, 0.75);
          toWorld(v, px + (_l[0] - px) / dd * reach, _l[1] / dd * reach, _w);
          P = aimBoom(v, piv, _w[0], vy + 0.55 + 0.03 * Math.sin(atime * 0.9 + v.rph), _w[1], 0);
        } else {
          // drop: first up to the pole top, then down to the house attachment
          const k = v.nGoal === 2 && v.jobT > DROP_HOLD ? 1 : 0, g = v.goal;
          P = aimBoom(v, piv, g[k * 3], g[k * 3 + 1] + 0.012 * Math.sin(atime * 1.3 + v.rph), g[k * 3 + 2], k === 0 ? 0.07 : 0.05);
        }
        if (v.boomT <= 0.02) { v.wy = P[0]; v.wp = P[1]; v.wl = P[2]; }
        else {
          const f = 1 - Math.exp(-adt * 5);
          v.wy += wrap(P[0] - v.wy) * f; v.wp += (P[1] - v.wp) * f; v.wl += (P[2] - v.wl) * f;
        }
      }
      const T = v.boomT;
      const e1 = ease(T * 2), e2 = ease(T * 2 - 0.4), e3 = ease(T * 2 - 1);
      const yaw = yawS + wrap(v.wy - yawS) * e2, pitch = pitchS + (v.wp - pitchS) * e1, len = lenS + (v.wl - lenS) * e3;
      boomMatrices(v.m, piv, yaw, pitch, len, _armM, _tipM);
      const ai = I.arm.add(_armM);
      if (crane) I.arm.setColor(ai, 1, 0.72, 0.12); else I.arm.setColor(ai, 1, 1, 1);
      const te = _tipM.elements;
      v.tip[0] = te[12]; v.tip[1] = te[13]; v.tip[2] = te[14];
      if (!crane) { I.basket.add(_tipM); barY = Math.max(barY, v.tip[1] + 0.1); }
    }
    const idle = c.state === 'idle';
    headlights(v, vy, night * (v.moving ? 1 : idle ? 0 : 0.55));

    // cones + workers on site
    const dep = v.deploy * v.scale;
    if (dep > 0.02) {
      const cs = ease(dep);
      const conePos = v.type === 'trench' ? CONES_TRENCH : CONES_TRUCK;
      for (let ci = 0; ci < 3; ci++) {
        toWorld(v, conePos[ci][0], conePos[ci][1], _w);
        _m.compose(_p.set(_w[0], terrain.groundH(_w[0], _w[1]), _w[1]), _q.identity(), _s.set(cs * PS, cs * PS, cs * PS));
        I.cone.add(_m);
      }
      // worker A: at the site base (pole / house / node), facing the work; worker B walks truck ↔ site
      const up = v.boomT > 0.5 && v.type === 'bucket';
      const sx = v.site[0], sz = v.site[1];
      let ax, az, ah;
      if (v.type === 'trench') { toWorld(v, -0.68, 0.06, _w); ax = _w[0]; az = _w[1]; ah = v.h; }
      else if (up) { toWorld(v, -0.4, 0.16, _w); ax = _w[0]; az = _w[1]; ah = Math.atan2(v.tip[2] - az, v.tip[0] - ax); }
      else { ax = sx; az = sz; toWorld(v, 0, 0, _w2); ah = Math.atan2(sz - _w2[1], sx - _w2[0]); ax += Math.cos(ah) * -0.02; }
      addWorker(ax, az, ah, cs, atime * 2 + v.rph, 0);
      toWorld(v, -0.06, 0.17, _w2);
      // the truck is parked on the street away from the work: the second worker stays around the site
      { const fx = _w2[0] - sx, fz = _w2[1] - sz, fd = Math.hypot(fx, fz); if (fd > 1.6) { _w2[0] = sx + fx / fd * 0.45; _w2[1] = sz + fz / fd * 0.45; } }
      const ph = ((atime * 0.22 + v.rph) % 1 + 1) % 1, tri = ph < 0.5 ? ph * 2 : 2 - ph * 2, k = ease((tri - 0.15) / 0.7);
      const bx = _w2[0] + (sx - _w2[0]) * k, bz = _w2[1] + (sz - _w2[1]) * k;
      const walking = tri > 0.15 && tri < 0.85;
      const bh = Math.atan2(sz - _w2[1], sx - _w2[0]) + (ph < 0.5 ? 0 : Math.PI);
      addWorker(bx, bz, bh, cs, atime * 9 + v.rph, walking ? 1 : 0);
    }
    // dust from the trencher
    if (v.type === 'trench' && working && !paused) {
      v.dustT -= adt;
      if (v.dustT <= 0 && ndOut < dust.cap) {
        v.dustT = 0.12;
        toWorld(v, -0.44 + (rnd() - 0.5) * 0.08, 0.1 + (rnd() - 0.5) * 0.1, _w);
        dustSpawn(ndOut++, _w[0], terrain.groundH(_w[0], _w[1]) + 0.03, _w[1]);
      }
    }
    // lights: beacons, night headlights, work light
    const beaconOn = (v.type === 'svc' && !idle) || working;
    if (beaconOn) {
      const f = ((time * 1.4 + v.rph) % 1 + 1) % 1, on = f < 0.1 || (f > 0.2 && f < 0.3);
      toWorld(v, (v.type === 'svc' ? 0.12 : 0.132) * VS, 0, _w);
      const big = v.type === 'svc' ? 1 : 0.6;
      addLight(_w[0], vy + 0.205 * VS * v.scale, _w[1], L_AMBER, (0.2 + 0.4 * night) * big, 7, (on ? 1 : 0.1) * (0.65 + 0.35 * night) * big);
      if (on && night > 0.05 && v.type === 'svc') pools.add(_w[0], terrain.groundH(_w[0], _w[1]) + 0.02, _w[1], 0, 0.7, 0.7, 0.4 * night, 0, L_AMBER);
    }
    if (!onJob) return;
    if (night > 0.05 && working) {
      const wx = v.boomT > 0.5 ? v.tip[0] : v.site[0], wz = v.boomT > 0.5 ? v.tip[2] : v.site[1];
      pools.add(wx, terrain.groundH(wx, wz) + 0.02, wz, 0, 0.75, 0.75, 0.5 * night, 0, L_WORK);
      if (v.boomT > 0.5) addLight(v.tip[0], v.tip[1] + 0.02, v.tip[2], L_WORK, 0.12, 9, night);
    }
    // progress bar, only while working (fill extrapolated between the sim's steps)
    const p = c.progress;
    if (v.pObs < 0) { v.pObs = p; v.tObs = time; v.fill = p; v.rate = 0; }
    else if (p !== v.pObs) {
      const gap = time - v.tObs;
      if (p > v.pObs && gap > 0.03) { const r = (p - v.pObs) / gap; v.rate = v.rate > 0 ? v.rate * 0.5 + r * 0.5 : r; v.gap = Math.min(3, gap); }
      else if (p < v.pObs) { v.rate = 0; v.fill = p; }
      v.pObs = p; v.tObs = time;
    }
    const goal = Math.min(1, v.pObs + (paused ? 0 : Math.min(time - v.tObs, v.gap * 1.02) * v.rate));
    v.fill += (goal - v.fill) * (1 - Math.exp(-adt * 10 - 0.0001));
    bars.add(v.x, barY, v.z, v.fill, c.kind === 'repair' ? 1 : 0, Math.min(1, v.scale * 1.5), 4, c.kind === 'repair' ? BAR_REPAIR : BAR_LINE);
  }

  let nl = 0;
  function addLight(x, y, z, col, size, shape, alpha) { if (nl < lights.cap && alpha > 0.01) lights.set(nl++, x, y, z, col, size, shape, alpha); }
  function headlights(v, y, amt) {
    if (amt <= 0.02) return;
    const k = VS * v.scale;
    for (const s of SIDES_HEAD) { toWorld(v, 0.245 * k, s * k, _w); addLight(_w[0], y + 0.085 * k, _w[1], L_HEAD, 0.2, 9, amt); }
    toWorld(v, 0.32 * k + 0.55, 0, _w); pools.add(_w[0], terrain.groundH(_w[0], _w[1]) + 0.02, _w[1], v.h, 0.6, 0.32, 0.55 * amt, 1, L_HEAD);
    for (const s of SIDES_TAIL) { toWorld(v, -0.245 * k, s * k, _w); addLight(_w[0], y + 0.088 * k, _w[1], L_TAIL, 0.1, 9, 0.85 * amt); }
  }
  function addWorker(x, z, h, s, t, walk) {
    const y = terrain.groundH(x, z) + (walk ? Math.abs(Math.sin(t)) * 0.008 : 0);
    _e.set(0, -h, 0);
    _m.compose(_p.set(x, y, z), _q.setFromEuler(_e), _s.set(s * PS, s * PS, s * PS));
    I.worker.add(_m);
  }
  // dust puffs: age in a side array
  const dAge = new Float32Array(dust.cap), dX = new Float32Array(dust.cap), dY = new Float32Array(dust.cap), dZ = new Float32Array(dust.cap);
  function dustSpawn(i, x, y, z) { dAge[i] = 0; dX[i] = x; dY[i] = y; dZ[i] = z; }
  function dustStep(dt, n, paused) {
    for (let i = 0; i < n; i++) {
      dAge[i] += paused ? 0 : dt;
      if (dAge[i] > 1.4) {
        const j = --n;
        dAge[i] = dAge[j]; dX[i] = dX[j]; dY[i] = dY[j]; dZ[i] = dZ[j]; i--; continue;
      }
      const a = dAge[i];
      dY[i] += (paused ? 0 : dt) * 0.12;
      dust.set(i, dX[i], dY[i], dZ[i], DUST, 0.1 + a * 0.22, 3, Math.min(1, a * 5) * (1 - a / 1.4) * 0.7);
    }
    dust.commit(n);
  }

  // ---------- picking: nearest truck on screen ----------
  const _pv = new THREE.Vector3();
  // (px, py) relative to the canvas, (w, h) its CSS size; returns the crew slot or null
  function pick(px, py, w, h, camera, radiusPx) {
    let best = null, bd = radiusPx * radiusPx;
    for (const v of vehicles.values()) {
      if (v.gone || !v.placed || v.scale < 0.3) continue;
      _pv.set(v.x, v.y + 0.12 * VS, v.z).project(camera);
      if (_pv.z > 1 || _pv.z < -1) continue;
      const sx = (_pv.x + 1) / 2 * w, sy = (1 - _pv.y) / 2 * h;
      const dd = (sx - px) * (sx - px) + (sy - py) * (sy - py);
      if (dd < bd) { bd = dd; best = v.slot; }
    }
    return best;
  }
  function setFocus(slot) { focusSlot = slot == null ? null : slot; focusVer = -1; }
  function position(slot) { const v = vehicles.get(slot); return v && v.placed ? { x: v.x, y: v.y, z: v.z, heading: v.h } : null; }

  function setShadows(on) { for (const i of truckInst) i.setShadow(on); }
  function dispose() {
    for (const k in I) I[k].dispose();
    bars.dispose(); pools.dispose();
    group.remove(lights.obj, dust.obj, routeMesh, ring, pin, destRing);
    lights.geo.dispose(); lights.mat.dispose(); dust.geo.dispose(); dust.mat.dispose();
    routeGeo.dispose(); routeMat.dispose(); ringGeo.dispose(); ringMat.dispose(); pinGeo.dispose(); pinMat.dispose(); destRing.geometry.dispose();
    mat.dispose();
    vehicles.clear(); yards.clear();
  }
  return { update, setShadows, dispose, pick, setFocus, position, stats, get focus() { return focusSlot; }, _vehicles: vehicles, _yards: yards };
}
