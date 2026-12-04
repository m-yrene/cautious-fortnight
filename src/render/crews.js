// Crew trucks with progress bars (SimCity-4 style "crews at work" indicator).
// Reads sim.workView() every frame, never mutates state.
// * line crews: white bucket truck (boom raises to the pole / drop / aerial feeder), yellow trencher for
//   underground work, flatbed crane truck for construction; repair crews: orange service truck + amber beacon.
// * trucks drive along the streets (BFS over road tiles) in the right-hand lane, follow the terrain,
//   set out cones and workers at the site; idle crews park in rows at the depot (first CO).
// * one progress bar per active crew (constant screen size, faces the camera) and a hollow
//   "waiting for a crew" bar + cone at every queued project, all in ONE instanced draw call.
// Draw calls: one InstancedMesh per model (8, only those with instances are drawn), bars 1, lights 1, dust 1.
import * as THREE from 'three';
import { GB } from './geo.js';
import { litMaterial, lin, srgb } from './materials.js';
import { Inst } from './instpool.js';
import { PointCloud } from './points.js';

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

// ---------------------------------------------------------------- helpers
const TAU = Math.PI * 2;
const wrap = (a) => { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; };
const turnToward = (h, t, max) => { const d = wrap(t - h); return Math.abs(d) <= max ? t : h + Math.sign(d) * max; };
const clamp01 = (v) => v < 0 ? 0 : v > 1 ? 1 : v;
const ease = (v) => { v = clamp01(v); return v * v * (3 - 2 * v); };
const LANE = 0.2, IDLE_CAP = 10;
const VS = 1.3;       // vehicles are drawn a little larger than life so they read at the default zoom
const PS = 1.25;      // workers and cones
const BAR_LINE = srgb(0x45c8ff), BAR_REPAIR = srgb(0xffa832);
const L_HEAD = srgb(0xfff1c8), L_TAIL = srgb(0xff3020), L_AMBER = srgb(0xffa21a), L_WORK = srgb(0xffe9b8), DUST = srgb(0xb09670);
const AERIAL = { cable: 1, drop: 1, feeder: 1, upgrade: 1 };
const CONES_TRENCH = [[-0.6, -0.12], [-0.38, -0.17], [0.38, -0.16]], CONES_TRUCK = [[-0.46, -0.06], [-0.42, -0.18], [0.42, -0.16]];
const SIDES_HEAD = [-0.058, 0.058], SIDES_TAIL = [-0.07, 0.07];
const MOVING_STAGE = { cable: 1, trench: 1, feeder: 1 };

export function createCrews(sim, U, terrain, group, opts = {}) {
  const M = sim.map, W = M.W, H = M.H;
  const mat = litMaterial(U);
  const mk = (b, cap) => new Inst(group, b.build(), mat, { cap });
  const I = {
    bucket: mk(bucketTruckModel(), 16), arm: mk(armModel(), 16), basket: mk(basketModel(), 16),
    trench: mk(trencherModel(), 8), crane: mk(craneModel(), 8), svc: mk(serviceModel(), 16),
    worker: mk(workerModel(), 32), cone: mk(coneModel(), 32),
  };
  const truckInst = [I.bucket, I.arm, I.trench, I.crane, I.svc];
  const bars = createBars(group);
  const pools = createPools(group, 512);
  const lights = new PointCloud(1024, { minPx: 1.5, maxPx: 90, additive: true, renderOrder: 7 });
  const dust = new PointCloud(192, { minPx: 2, maxPx: 70, renderOrder: 7 });
  group.add(lights.obj, dust.obj);
  const dpr = opts.dpr || (() => Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));

  // ---------- road routing (BFS over road tiles; typed scratch, no per-call clearing) ----------
  const N = W * H;
  const prev = new Int32Array(N), stamp = new Uint32Array(N), queue = new Int32Array(N);
  let stampN = 0;
  const isRoad = (x, y) => x >= 0 && y >= 0 && x < W && y < H && M.road[y * W + x] > 0;
  const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  function bfs(sx, sy, gx, gy, maxVisit) {
    if (sx === gx && sy === gy) return [sy * W + sx];
    stampN++;
    const s = sy * W + sx, g = gy * W + gx;
    let qh = 0, qt = 0;
    queue[qt++] = s; stamp[s] = stampN; prev[s] = -1;
    while (qh < qt && qt < maxVisit) {
      const i = queue[qh++], x = i % W, y = (i / W) | 0;
      for (let k = 0; k < 8; k++) {
        const dx = D8[k][0], dy = D8[k][1], nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const j = ny * W + nx;
        if (stamp[j] === stampN) continue;
        if (j !== g && !isRoad(nx, ny)) continue;
        if (dx && dy && (isRoad(x + dx, y) || isRoad(x, y + dy))) continue; // diagonals only along diagonal roads
        stamp[j] = stampN; prev[j] = i;
        if (j === g) {
          const out = [];
          for (let c = j; c !== -1; c = prev[c]) out.push(c);
          return out.reverse();
        }
        queue[qt++] = j;
      }
    }
    return null;
  }
  // tile path → lane-offset corner waypoints, ending at the park spot
  function routeTo(v, park) {
    const sx = Math.floor(v.x), sy = Math.floor(v.z), gx = Math.floor(park.x), gy = Math.floor(park.z);
    const far = Math.abs(sx - gx) + Math.abs(sy - gy);
    const path = far <= 90 ? bfs(sx, sy, gx, gy, 14000) : null;
    if (!path) return null;
    const pts = [];
    for (let k = 1; k < path.length - 1; k++) {
      const a = path[k - 1], c = path[k], d = path[k + 1];
      const ax = (c % W) - (a % W), ay = ((c / W) | 0) - ((a / W) | 0), bx = (d % W) - (c % W), by = ((d / W) | 0) - ((c / W) | 0);
      if (ax === bx && ay === by) continue; // straight: no waypoint needed
      const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
      const rax = -ay / la, raz = ax / la, rbx = -by / lb, rbz = bx / lb;
      const k2 = 1 + rax * rbx + raz * rbz;
      const cx = (c % W) + 0.5, cz = ((c / W) | 0) + 0.5;
      if (k2 < 0.3) pts.push([cx + rax * LANE, cz + raz * LANE]);
      else pts.push([cx + (rax + rbx) * LANE / k2, cz + (raz + rbz) * LANE / k2]);
    }
    pts.push([park.x, park.z]);
    return pts;
  }
  function setRoute(v, pts, vmin = 1.4) {
    v.route = pts; v.wp = 0;
    let L = 0, px = v.x, pz = v.z;
    const rest = new Float32Array(pts.length);
    for (let i = 0; i < pts.length; i++) { L += Math.hypot(pts[i][0] - px, pts[i][1] - pz); px = pts[i][0]; pz = pts[i][1]; }
    let acc = 0;
    for (let i = pts.length - 1; i >= 0; i--) { rest[i] = acc; if (i > 0) acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); }
    v.rest = rest;
    v.vmax = Math.min(18, Math.max(vmin, L / 1.8)); // long trips take ~2 s: jobs are short at 1×
  }
  // snap a heading to the road axis at a tile (the sim's headings are only a hint at node sites / first tiles)
  function alignHeading(x, z, h) {
    const tx = Math.floor(x), ty = Math.floor(z);
    if (!isRoad(tx, ty)) return h;
    const hor = isRoad(tx - 1, ty) || isRoad(tx + 1, ty), ver = isRoad(tx, ty - 1) || isRoad(tx, ty + 1);
    if (!hor && !ver) return h;
    const c = Math.cos(h), s = Math.sin(h);
    if (hor && (!ver || Math.abs(c) >= Math.abs(s))) return c >= 0 ? 0 : Math.PI;
    return s >= 0 ? Math.PI / 2 : -Math.PI / 2;
  }

  // ---------- vehicles ----------
  const vehicles = new Map(); // crew id → vehicle
  let frameNo = 0, seed = 1, atime = 0;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  function newVehicle(kind, x, z, h) {
    return {
      id: '', kind, crew: null, state: 'work', seen: 0, type: kind === 'repair' ? 'svc' : 'bucket',
      x, z, h, y: terrain.groundH(x, z), spd: 0, route: null, wp: 0, rest: null, vmax: 2, moving: false, wait: null,
      park: { x, z, h, key: '' }, scale: 1, boomT: 0, deploy: 0, fill: 0, pObs: -1, tObs: 0, rate: 0, gap: 1,
      ph: rnd() * TAU, stage: '', life: 0, dustT: 0, slot: 0,
      m: new THREE.Matrix4(), tip: [0, 0, 0], site: [0, 0], siteH: 0,
    };
  }
  function vehicleType(c) {
    if (c.kind === 'repair') return 'svc';
    if (c.stage === 'trench') return 'trench';
    if (c.stage === 'build') return 'crane';
    if (c.stage === 'drop') {
      const code = sim.state.dist && sim.state.dist[Math.floor(c.z) * W + Math.floor(c.x)];
      if (code === 3 || code === 4) return 'trench';
    }
    return 'bucket';
  }
  // where a crew parks: right-hand lane; stationary jobs park on the side nearest their target
  function parkFor(c, out) {
    let h = alignHeading(c.x, c.z, c.heading || 0);
    let rx = -Math.sin(h), rz = Math.cos(h);
    const moving = MOVING_STAGE[c.stage] || (c.stage === 'upgrade' && c.targetType === 'link');
    if (c.target) {
      const side = (c.target[0] - c.x) * rx + (c.target[1] - c.z) * rz;
      if (side < -0.02 && (!moving || c.stage === 'cable')) { h += Math.PI; rx = -rx; rz = -rz; }
    }
    out.x = c.x + rx * LANE; out.z = c.z + rz * LANE; out.h = wrap(h);
    return out;
  }
  const tmpPark = { x: 0, z: 0, h: 0 };
  function retarget(v, c) {
    parkFor(c, tmpPark);
    const dx = tmpPark.x - v.park.x, dz = tmpPark.z - v.park.z;
    v.park.h = tmpPark.h;
    if (dx * dx + dz * dz < 0.0004) return; // same spot: keep driving / waiting as planned
    v.park.x = tmpPark.x; v.park.z = tmpPark.z;
    const d = Math.hypot(tmpPark.x - v.x, tmpPark.z - v.z);
    if (d < 0.02) { v.route = null; return; }
    if (d < 1.6) { setRoute(v, [[tmpPark.x, tmpPark.z]], 0.9); v.creep = true; v.wait = null; return; }
    v.creep = false;
    const pts = routeTo(v, tmpPark);
    if (pts) { v.route = null; v.wait = pts; } // stow the boom first, then drive
    else { v.x = tmpPark.x; v.z = tmpPark.z; v.h = tmpPark.h; v.route = null; v.wait = null; v.scale = 0; v.boomT = 0; v.deploy = 0; }
  }
  function drive(v, dt) {
    if (v.wait) {
      if (v.boomT > 0.04 || v.deploy > 0.05) { v.moving = false; return; }
      setRoute(v, v.wait); v.wait = null;
    }
    if (v.route && v.wp < v.route.length) {
      const p = v.route[v.wp];
      const dx = p[0] - v.x, dz = p[1] - v.z, d = Math.hypot(dx, dz);
      const rem = d + v.rest[v.wp];
      const want = Math.min(v.vmax, 0.35 + rem * 3.2);
      const acc = Math.max(5, v.vmax * 2.5);
      v.spd += Math.max(-dt * acc * 1.5, Math.min(dt * acc, want - v.spd));
      const step = Math.max(0.05 * dt, v.spd * dt);
      if (d > 1e-4) {
        const dh = Math.atan2(dz, dx);
        const back = v.creep && Math.abs(wrap(dh - v.h)) > 2.0; // short shuffle backwards: keep facing
        if (!back) v.h = turnToward(v.h, dh, dt * 7);
      }
      if (d <= step) { v.x = p[0]; v.z = p[1]; v.wp++; } else { v.x += dx / d * step; v.z += dz / d * step; }
      v.moving = true;
      if (v.wp >= v.route.length) { v.route = null; v.creep = false; }
    } else {
      v.spd = 0; v.moving = false;
      v.h = turnToward(v.h, v.park.h, dt * 3.5);
    }
  }

  // ---------- matrices ----------
  const _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YZX'), _p = new THREE.Vector3(), _s = new THREE.Vector3();
  const _m = new THREE.Matrix4(), _pm = new THREE.Matrix4(), _armM = new THREE.Matrix4(), _tipM = new THREE.Matrix4();
  const _b1 = new THREE.Matrix4(), _b2 = new THREE.Matrix4();
  function vehicleMatrix(v, out, x = v.x, z = v.z, h = v.h, s = v.scale, len = 0.22, wid = 0.1) {
    const c = Math.cos(h), sn = Math.sin(h);
    const hf = terrain.groundH(x + c * len, z + sn * len), hb = terrain.groundH(x - c * len, z - sn * len);
    const hr = terrain.groundH(x - sn * wid, z + c * wid), hl = terrain.groundH(x + sn * wid, z - c * wid);
    const y = Math.max((hf + hb) / 2, (hl + hr) / 2) + 0.003;
    _e.set(Math.atan((hl - hr) / (2 * wid)), -h, Math.atan((hf - hb) / (2 * len)));
    out.compose(_p.set(x, y, z), _q.setFromEuler(_e), _s.set(s * VS, s * VS, s * VS));
    return y;
  }
  // boom: vehicle matrix * T(pivot) * Ry(yaw) * Rz(pitch) [* S(len)]
  function boomMatrices(vm, piv, yaw, pitch, len, outArm, outTip) {
    _b1.makeTranslation(piv[0], piv[1], 0);
    _b2.makeRotationY(yaw); _b1.multiply(_b2);
    _b2.makeRotationZ(pitch); _b1.multiply(_b2);
    _b2.makeScale(len, 1, 1); _b1.multiply(_b2);
    outArm.multiplyMatrices(vm, _b1);
    // tip: upright basket at the end of the arm (yaw only)
    _b1.makeTranslation(piv[0], piv[1], 0);
    _b2.makeRotationY(yaw); _b1.multiply(_b2);
    _b2.makeTranslation(Math.cos(pitch) * len, Math.sin(pitch) * len, 0); _b1.multiply(_b2);
    outTip.multiplyMatrices(vm, _b1);
  }

  // world → vehicle-local (yaw only)
  function toLocal(v, wx, wz, out) {
    const dx = wx - v.x, dz = wz - v.z, c = Math.cos(v.h), s = Math.sin(v.h);
    out[0] = dx * c + dz * s; out[1] = -dx * s + dz * c; return out;
  }
  function toWorld(v, lx, lz, out) {
    const c = Math.cos(v.h), s = Math.sin(v.h);
    out[0] = v.x + lx * c - lz * s; out[1] = v.z + lx * s + lz * c; return out;
  }
  const _l = [0, 0], _w = [0, 0], _w2 = [0, 0];

  // what the crew works on, on the ground (for workers) and in the air (for the boom)
  function siteOf(v, c) {
    const t = c.target;
    let sx, sz, air = 0.47;
    if (t) {
      sx = t[0]; sz = t[1];
      const dx = sx - v.x, dz = sz - v.z, d = Math.hypot(dx, dz) || 1;
      if (c.targetType === 'building') { const k = Math.min(d, 0.34); sx -= dx / d * k; sz -= dz / d * k; air = 0.42; }
      else if (c.targetType === 'node') {
        const n = sim.nodeById && sim.nodeById.get(c.targetId);
        const big = n && (n.type === 'co' || n.type === 'hub');
        const k = Math.min(d * 0.9, big ? 0.85 : 0.2); sx -= dx / d * k; sz -= dz / d * k;
      } else { sx -= dx / d * 0.05; sz -= dz / d * 0.05; }
    } else { toWorld(v, 0, 0.4, _w); sx = _w[0]; sz = _w[1]; air = 0.5; }
    v.site[0] = sx; v.site[1] = sz; v.siteH = air;
  }

  // ---------- idle rows at the depot ----------
  let depotKey = '', slots = { line: [], repair: [] };
  function buildSlots(dep) {
    slots = { line: [], repair: [] };
    if (!dep) return;
    const h = alignHeading(dep.x, dep.z, dep.heading || 0);
    const ax = Math.round(Math.cos(h)), az = Math.round(Math.sin(h));
    const tx = Math.floor(dep.x), ty = Math.floor(dep.z);
    // the access tile itself stays free for crews working at the CO; the rows start beside it
    const tiles = [];
    for (let k = 1; k < 7 && tiles.length < 5 && isRoad(tx + ax * k, ty + az * k); k++) tiles.push([tx + ax * k, ty + az * k, 1]);
    for (let k = 1; k < 7 && tiles.length < 5 && isRoad(tx - ax * k, ty - az * k); k++) tiles.push([tx - ax * k, ty - az * k, -1]);
    for (let k = 1; tiles.length < 5; k++) tiles.push([tx + ax * (6 + k), ty + az * (6 + k), 1]);
    const rx = -az, rz = ax;
    for (const [x, y, sgn] of tiles) for (const o of [-0.25 * sgn, 0.25 * sgn]) {
      const cx = x + 0.5 + ax * o, cz = y + 0.5 + az * o;
      slots.line.push({ x: cx + rx * LANE, z: cz + rz * LANE, h });
      slots.repair.push({ x: cx - rx * LANE, z: cz - rz * LANE, h: wrap(h + Math.PI) });
    }
  }

  // ---------- queued markers scratch ----------
  const qStamp = new Uint32Array(N), qCount = new Uint8Array(N);
  let qStampN = 0;

  const parkTmp = { x: 0, z: 0, h: 0 };
  const newcomers = [], free = [];

  function update(dt, time, env) {
    const G = sim.state;
    if (!G || !sim.workView) return;
    let wv;
    try { wv = sim.workView(); } catch (e) { return; }
    frameNo++;
    const night = env ? env.night || 0 : 0;
    const paused = G.time.paused || !G.time.speed;
    // trucks, booms and workers run on game time (frozen while paused, quicker at 3×/9× so they keep up)
    const adt = paused ? 0 : dt * Math.min(3, Math.max(1, G.time.speed));
    atime += adt;
    const pxu = opts.pxPerUnit ? opts.pxPerUnit() : 20, d = dpr();
    // depot
    const dep = wv.idle.depot;
    const dk = dep ? Math.floor(dep.x) + ',' + Math.floor(dep.z) : '';
    if (dk !== depotKey) { depotKey = dk; buildSlots(dep); }
    const idleLine = Math.min(IDLE_CAP, wv.idle.line), idleRep = Math.min(IDLE_CAP, wv.idle.repair);

    // ---- match crews to vehicles ----
    newcomers.length = 0;
    for (const c of wv.crews) {
      const v = vehicles.get(c.id);
      if (v) { v.crew = c; v.seen = frameNo; if (v.state !== 'work') v.state = 'work'; }
      else newcomers.push(c);
    }
    free.length = 0;
    for (const v of vehicles.values()) if (v.seen !== frameNo) free.push(v);
    let spawnLine = 0, spawnRep = 0;
    for (const c of newcomers) {
      let best = null, bd = Infinity;
      for (const v of free) {
        if (v.kind !== c.kind || v.seen === frameNo) continue;
        const dd = Math.abs(v.x - c.x) + Math.abs(v.z - c.z);
        if (dd < bd) { bd = dd; best = v; }
      }
      let v = best;
      if (v) { vehicles.delete(v.id); }
      else {
        // roll out of the depot row (the slot the idle count just gave up), else appear on site
        const row = c.kind === 'repair' ? slots.repair : slots.line;
        const k = Math.min(row.length - 1, (c.kind === 'repair' ? idleRep + spawnRep++ : idleLine + spawnLine++));
        const s = row.length ? row[Math.max(0, k)] : null;
        if (s) v = newVehicle(c.kind, s.x, s.z, s.h);
        else { parkFor(c, parkTmp); v = newVehicle(c.kind, parkTmp.x, parkTmp.z, parkTmp.h); v.scale = 0; }
        v.park.x = v.x; v.park.z = v.z; v.park.h = v.h;
      }
      v.id = c.id; v.crew = c; v.seen = frameNo; v.state = 'work'; v.pObs = -1; v.rate = 0; v.fill = c.progress; v.life = 0;
      vehicles.set(c.id, v);
    }
    // crews that finished: drive back to the depot row and merge into it
    let retLine = 0, retRep = 0;
    for (const v of vehicles.values()) {
      if (v.seen === frameNo) continue;
      if (v.state === 'work') {
        v.state = 'return'; v.life = 0; v.crew = null;
        const row = v.kind === 'repair' ? slots.repair : slots.line;
        if (!row.length) { vehicles.delete(v.id); continue; }
        v.slot = -1;
      }
      if (v.state === 'return') {
        const row = v.kind === 'repair' ? slots.repair : slots.line;
        const shown = v.kind === 'repair' ? idleRep : idleLine;
        const k = Math.min(row.length - 1, Math.max(0, shown - 1 - (v.kind === 'repair' ? retRep++ : retLine++)));
        if (k !== v.slot && row.length) {
          v.slot = k; const s = row[k];
          v.park.x = s.x; v.park.z = s.z; v.park.h = s.h;
          const pts = routeTo(v, s);
          if (pts) { v.route = null; v.wait = pts; v.creep = false; } else { vehicles.delete(v.id); continue; }
        }
        v.life += adt;
        if ((!v.route && !v.wait && v.life > 0.3) || v.life > 14) vehicles.delete(v.id);
      }
    }
    const retL = retLine, retR = retRep;

    // ---- simulate + draw ----
    for (const k in I) I[k].begin();
    bars.begin(); pools.begin();
    nl = 0;
    let nd = dust.count;
    const L = lights;

    for (const v of vehicles.values()) {
      const c = v.crew;
      v.scale = Math.min(1, v.scale + dt * 3.5);
      if (c) {
        const type = vehicleType(c);
        if (type !== v.type) { v.type = type; v.scale = Math.min(v.scale, 0.6); v.boomT = 0; }
        if (v.stage !== c.stage) v.stage = c.stage;
        retarget(v, c);
      }
      drive(v, adt);
      const working = !!c && !v.moving && !v.wait && !v.route;
      // boom
      const boomStage = c && ((v.type === 'bucket' && AERIAL[c.stage] && !(c.stage === 'upgrade' && c.targetType === 'node')) || v.type === 'crane');
      const wantBoom = boomStage && !v.wait && (working || v.creep);
      v.boomT = clamp01(v.boomT + (wantBoom ? adt * 0.9 : -adt * 1.8));
      v.deploy = clamp01(v.deploy + (working ? adt * 2.2 : -adt * 4));
      const vy = vehicleMatrix(v, v.m);
      const inst = v.type === 'svc' ? I.svc : v.type === 'trench' ? I.trench : v.type === 'crane' ? I.crane : I.bucket;
      inst.add(v.m);
      let barY = vy + 0.3 * VS;
      if (c) siteOf(v, c);
      // boom + basket
      if (v.type === 'bucket' || v.type === 'crane') {
        const crane = v.type === 'crane';
        const piv = crane ? CRANE_PIVOT : BUCKET_PIVOT;
        let yawW = Math.PI, pitchW = 0, lenW = 0.27;
        if (c && v.boomT > 0) {
          let tx, tz, ty;
          if (crane) {
            const t = c.target || v.site;
            toLocal(v, t[0], t[1], _l);
            const px = piv[0] * VS, dd = Math.hypot(_l[0] - px, _l[1]) || 1, reach = Math.min(dd, 0.75);
            toWorld(v, px + (_l[0] - px) / dd * reach, _l[1] / dd * reach, _w);
            tx = _w[0]; tz = _w[1]; ty = vy + 0.62 + 0.03 * Math.sin(atime * 0.9 + v.ph);
          } else if (c.stage === 'drop' && c.target) {
            toLocal(v, c.target[0], c.target[1], _l);
            const px = piv[0] * VS, dd = Math.hypot(_l[0] - px, _l[1]) || 1, reach = Math.max(0.25, Math.min(dd - 0.3, 0.7));
            toWorld(v, px + (_l[0] - px) / dd * reach, _l[1] / dd * reach, _w);
            tx = _w[0]; tz = _w[1]; ty = terrain.groundH(tx, tz) + 0.42;
          } else if (c.target && c.targetType !== 'node') {
            tx = c.target[0]; tz = c.target[1]; ty = terrain.groundH(tx, tz) + 0.47;
          } else {
            toWorld(v, 0.0, 0.45, _w); tx = _w[0]; tz = _w[1]; ty = terrain.groundH(tx, tz) + 0.5;
          }
          toLocal(v, tx, tz, _l);
          const fx = _l[0] / VS - piv[0], rz = _l[1] / VS, dy = (ty - vy) / VS - piv[1] + 0.065 + 0.012 * Math.sin(atime * 1.3 + v.ph);
          const hor = Math.hypot(fx, rz);
          yawW = Math.atan2(-rz, fx); pitchW = Math.atan2(dy, hor); lenW = Math.max(0.2, Math.min(0.85, Math.hypot(hor, dy)));
        }
        const T = v.boomT;
        const yawS = crane ? Math.PI : Math.PI, pitchS = crane ? 0.12 : -0.035, lenS = crane ? 0.22 : 0.27;
        const e1 = ease(T * 2), e2 = ease(T * 2 - 0.4), e3 = ease(T * 2 - 1);
        const yaw = yawS + wrap(yawW - yawS) * e2, pitch = pitchS + (pitchW - pitchS) * e1, len = lenS + (lenW - lenS) * e3;
        boomMatrices(v.m, piv, yaw, pitch, len, _armM, _tipM);
        const ai = I.arm.add(_armM);
        if (crane) I.arm.setColor(ai, 1, 0.72, 0.12); else I.arm.setColor(ai, 1, 1, 1);
        const te = _tipM.elements;
        v.tip[0] = te[12]; v.tip[1] = te[13]; v.tip[2] = te[14];
        if (!crane) { I.basket.add(_tipM); barY = Math.max(barY, v.tip[1] + 0.1); }
      }
      if (!c) { headlights(v, vy, Math.max(night, 0) * (v.moving ? 1 : 0)); continue; }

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
        addWorker(ax, az, ah, cs, atime * 2 + v.ph, 0);
        toWorld(v, -0.06, 0.17, _w2);
        const ph = ((atime * 0.22 + v.ph) % 1 + 1) % 1, tri = ph < 0.5 ? ph * 2 : 2 - ph * 2, k = ease((tri - 0.15) / 0.7);
        const bx = _w2[0] + (sx - _w2[0]) * k, bz = _w2[1] + (sz - _w2[1]) * k;
        const walking = tri > 0.15 && tri < 0.85;
        const bh = Math.atan2(sz - _w2[1], sx - _w2[0]) + (ph < 0.5 ? 0 : Math.PI);
        addWorker(bx, bz, bh, cs, atime * 9 + v.ph, walking ? 1 : 0);
      }
      // dust from the trencher
      if (v.type === 'trench' && working && !paused) {
        v.dustT -= adt;
        if (v.dustT <= 0 && nd < dust.cap) {
          v.dustT = 0.12;
          toWorld(v, -0.44 + (rnd() - 0.5) * 0.08, 0.1 + (rnd() - 0.5) * 0.1, _w);
          dustSpawn(nd++, _w[0], terrain.groundH(_w[0], _w[1]) + 0.03, _w[1]);
        }
      }
      // lights: beacons, night headlights, work light
      const beaconOn = v.type === 'svc' || working;
      if (beaconOn) {
        const f = ((time * 1.4 + v.ph) % 1 + 1) % 1, on = f < 0.1 || (f > 0.2 && f < 0.3);
        toWorld(v, (v.type === 'svc' ? 0.12 : 0.132) * VS, 0, _w);
        const big = v.type === 'svc' ? 1 : 0.6;
        addLight(_w[0], vy + 0.205 * VS * v.scale, _w[1], L_AMBER, (0.2 + 0.4 * night) * big, 7, (on ? 1 : 0.1) * (0.65 + 0.35 * night) * big);
        if (on && night > 0.05 && v.type === 'svc') pools.add(_w[0], terrain.groundH(_w[0], _w[1]) + 0.02, _w[1], 0, 0.7, 0.7, 0.4 * night, 0, L_AMBER);
      }
      headlights(v, vy, night * (v.moving ? 1 : 0.55));
      if (night > 0.05 && working) {
        const wx = v.boomT > 0.5 ? v.tip[0] : v.site[0], wz = v.boomT > 0.5 ? v.tip[2] : v.site[1];
        pools.add(wx, terrain.groundH(wx, wz) + 0.02, wz, 0, 0.75, 0.75, 0.5 * night, 0, L_WORK);
        if (v.boomT > 0.5) addLight(v.tip[0], v.tip[1] + 0.02, v.tip[2], L_WORK, 0.12, 9, night);
      }
      // progress bar (fill extrapolated between the sim's ~1 s steps)
      const p = c.progress;
      if (v.pObs < 0) { v.pObs = p; v.tObs = time; v.fill = p; v.rate = 0; }
      else if (p !== v.pObs) {
        const gap = time - v.tObs;
        if (p > v.pObs && gap > 0.03) { const r = (p - v.pObs) / gap; v.rate = v.rate > 0 ? v.rate * 0.5 + r * 0.5 : r; v.gap = Math.min(3, gap); }
        else if (p < v.pObs) { v.rate = 0; v.fill = p; }
        v.pObs = p; v.tObs = time;
      }
      const goal = Math.min(1, v.pObs + (paused ? 0 : Math.min(time - v.tObs, v.gap * 1.02) * v.rate));
      v.fill += (goal - v.fill) * (1 - Math.exp(-dt * 10));
      bars.add(v.x, barY, v.z, v.fill, c.kind === 'repair' ? 1 : 0, Math.min(1, v.scale * 1.5), 4, c.kind === 'repair' ? BAR_REPAIR : BAR_LINE);
    }

    // idle rows at the depot
    const showL = Math.max(0, idleLine - retL), showR = Math.max(0, idleRep - retR);
    for (let i = 0; i < showL && i < slots.line.length; i++) parked(slots.line[i], I.bucket, true);
    for (let i = 0; i < showR && i < slots.repair.length; i++) parked(slots.repair[i], I.svc, false);

    // queued projects: waiting-for-a-crew markers
    qStampN++;
    const many = wv.queued.length > 24;
    let qn = 0;
    for (const q of wv.queued) {
      if (qn++ > 400) break;
      const tx = Math.floor(q.x), ty = Math.floor(q.z);
      if (tx < 0 || ty < 0 || tx >= W || ty >= H) continue;
      const i = ty * W + tx;
      if (qStamp[i] !== qStampN) { qStamp[i] = qStampN; qCount[i] = 0; }
      const k = qCount[i]++;
      if (k > 3) continue;
      let y = terrain.groundH(q.x, q.z), cone = true;
      const ni = sim.nAt ? sim.nAt[i] : -1, bi = sim.bAt ? sim.bAt[i] : -1;
      if (ni >= 0 && G.nodes[ni] && opts.heightOf) { y = opts.heightOf('node', G.nodes[ni]) + 0.05; cone = false; }
      else if (bi >= 0 && G.buildings[bi] && opts.heightOf) { y = opts.heightOf('building', G.buildings[bi]) + 0.05; cone = false; }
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
    // lights + dust
    L.commit(nl);
    L.mat.uniforms.uScale.value = pxu; L.mat.uniforms.uTime.value = time; L.mat.uniforms.uGlow.value = night;
    dustStep(dt, nd, paused);
    dust.mat.uniforms.uScale.value = pxu;
  }

  const parkedV = { x: 0, z: 0, h: 0, scale: 1 };
  let nl = 0;
  function addLight(x, y, z, col, size, shape, alpha) { if (nl < lights.cap && alpha > 0.01) lights.set(nl++, x, y, z, col, size, shape, alpha); }
  function headlights(v, y, amt) {
    if (amt <= 0.02) return;
    const k = VS * v.scale;
    for (const s of SIDES_HEAD) { toWorld(v, 0.245 * k, s * k, _w); addLight(_w[0], y + 0.085 * k, _w[1], L_HEAD, 0.2, 9, amt); }
    toWorld(v, 0.32 * k + 0.55, 0, _w); pools.add(_w[0], terrain.groundH(_w[0], _w[1]) + 0.02, _w[1], v.h, 0.6, 0.32, 0.55 * amt, 1, L_HEAD);
    for (const s of SIDES_TAIL) { toWorld(v, -0.245 * k, s * k, _w); addLight(_w[0], y + 0.088 * k, _w[1], L_TAIL, 0.1, 9, 0.85 * amt); }
  }
  function parked(s, inst, line) {
    const pv = parkedV; pv.x = s.x; pv.z = s.z; pv.h = s.h; pv.scale = 1;
    vehicleMatrix(pv, _pm);
    inst.add(_pm);
    if (line) {
      boomMatrices(_pm, BUCKET_PIVOT, Math.PI, -0.035, 0.27, _armM, _tipM);
      I.arm.setColor(I.arm.add(_armM), 1, 1, 1); I.basket.add(_tipM);
    }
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

  function setShadows(on) { for (const i of truckInst) i.setShadow(on); }
  function dispose() {
    for (const k in I) I[k].dispose();
    bars.dispose(); pools.dispose();
    group.remove(lights.obj, dust.obj);
    lights.geo.dispose(); lights.mat.dispose(); dust.geo.dispose(); dust.mat.dispose();
    mat.dispose();
    vehicles.clear();
  }
  return { update, setShadows, dispose, _vehicles: vehicles };
}
