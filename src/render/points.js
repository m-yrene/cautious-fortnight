// One Points shader for particles, markers, glows and smoke. Shapes are drawn in the fragment shader.
// Shapes: 0 dot, 1 triangle, 2 diamond, 3 soft blob, 4 outage marker, 5 battery, 6 speech bubble,
//         7 beacon (pulsing glow), 8 ring (blocked flash), 9 lamp (streetlight glow)
import * as THREE from 'three';

const VS = `
attribute vec3 aColor;
attribute float aSize;
attribute float aShape;
attribute float aAlpha;
uniform float uScale;
uniform float uMinPx;
uniform float uMaxPx;
uniform float uTime;
varying vec3 vColor;
varying float vShape;
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float s = aSize * uScale;
  float pulse = 1.0;
  if (aShape > 3.5 && aShape < 4.5) pulse = 1.0 + 0.18 * sin(uTime * 6.0 + position.x * 3.0);
  if (aShape > 6.5 && aShape < 7.5) pulse = 1.0 + 0.35 * sin(uTime * 5.0 + position.z * 2.0);
  gl_PointSize = clamp(s, uMinPx, uMaxPx) * pulse;
  vColor = aColor; vShape = aShape; vAlpha = aAlpha;
}`;

const FS = `
varying vec3 vColor;
varying float vShape;
varying float vAlpha;
uniform float uTime;
uniform float uGlow;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  p.y = -p.y;
  float a = 0.0;
  vec3 c = vColor;
  float sh = vShape;
  if (sh < 0.5) {                       // dot with dark rim
    float d = length(p);
    a = 1.0 - smoothstep(0.78, 0.98, d);
    c = mix(c, c * 0.35, smoothstep(0.55, 0.8, d));
  } else if (sh < 1.5) {                // triangle pointing up
    vec2 q = vec2(abs(p.x), p.y);
    float e = max(q.x * 0.866 + q.y * 0.5, -q.y) - 0.42;
    a = 1.0 - smoothstep(-0.04, 0.06, e);
    c = mix(c, c * 0.35, smoothstep(-0.2, -0.04, e));
  } else if (sh < 2.5) {                // diamond
    float e = abs(p.x) + abs(p.y);
    a = 1.0 - smoothstep(0.86, 0.98, e);
    c = mix(c, c * 0.4, smoothstep(0.62, 0.86, e));
    c += vec3(0.25) * (1.0 - smoothstep(0.0, 0.4, length(p - vec2(-0.15, 0.2))));
  } else if (sh < 3.5) {                // soft blob
    float d = length(p);
    a = pow(max(0.0, 1.0 - d), 1.6);
  } else if (sh < 4.5) {                // outage marker: red disc with white bang
    float d = length(p);
    a = 1.0 - smoothstep(0.82, 0.95, d);
    c = vec3(0.92, 0.18, 0.16);
    if (abs(p.x) < 0.12 && p.y > -0.15 && p.y < 0.58) c = vec3(1.0);
    if (length(p - vec2(0.0, -0.4)) < 0.13) c = vec3(1.0);
    if (d > 0.82) c = vec3(0.3, 0.0, 0.0);
  } else if (sh < 5.5) {                // battery
    vec2 q = abs(p - vec2(0.0, -0.08));
    float body = max(q.x - 0.42, q.y - 0.62);
    vec2 n = abs(p - vec2(0.0, 0.66));
    float nub = max(n.x - 0.18, n.y - 0.1);
    float e = min(body, nub);
    a = 1.0 - smoothstep(0.0, 0.06, e);
    c = vec3(0.15, 0.5, 1.0);
    if (body < -0.1 && p.y < -0.08 + 0.5 * (0.5 + 0.5 * sin(uTime * 3.0))) c = vec3(0.75, 0.95, 1.0);
    if (body > -0.08 && body < 0.0) c = vec3(0.04, 0.12, 0.3);
  } else if (sh < 6.5) {                // speech bubble with complaint squiggle
    vec2 q = abs(p - vec2(0.0, 0.15));
    float box = max(q.x - 0.82, q.y - 0.55);
    box = length(max(vec2(q.x - 0.62, q.y - 0.35), 0.0)) - 0.2;
    float tail = max(max(-(p.y + 0.4) + 0.0, p.y + 0.4 - 0.25), abs(p.x + 0.35 - (p.y + 0.4) * 0.6) - 0.12 * (1.0 - (p.y + 0.15)));
    float e = min(box, tail);
    a = 1.0 - smoothstep(0.0, 0.06, e);
    c = vec3(1.0);
    if (e > -0.07) c = vec3(0.2);
    float dots = min(min(length(p - vec2(-0.38, 0.15)), length(p - vec2(0.0, 0.15))), length(p - vec2(0.38, 0.15)));
    if (dots < 0.11) c = vColor;
  } else if (sh < 7.5) {                // beacon
    float d = length(p);
    a = pow(max(0.0, 1.0 - d), 1.2) + (1.0 - smoothstep(0.2, 0.3, d));
    c = mix(vColor, vec3(1.0), 1.0 - smoothstep(0.0, 0.3, d));
  } else if (sh < 8.5) {                // ring
    float d = length(p);
    a = (1.0 - smoothstep(0.08, 0.16, abs(d - 0.72))) + 0.5 * (1.0 - smoothstep(0.0, 0.35, d));
  } else {                              // lamp glow
    float d = length(p);
    a = pow(max(0.0, 1.0 - d), 2.2) * 0.9 + (1.0 - smoothstep(0.06, 0.12, d));
    c = mix(vColor, vec3(1.0, 0.98, 0.9), 1.0 - smoothstep(0.0, 0.15, d));
  }
  a *= vAlpha;
  if (a < 0.02) discard;
  gl_FragColor = vec4(c * (1.0 + uGlow * 0.35), a);
}`;

export function pointsMaterial(opts = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: VS, fragmentShader: FS,
    uniforms: { uScale: { value: 10 }, uMinPx: { value: opts.minPx ?? 2 }, uMaxPx: { value: opts.maxPx ?? 40 }, uTime: { value: 0 }, uGlow: { value: 0 } },
    transparent: true, depthWrite: false, depthTest: opts.depthTest !== false,
    blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
}

// Fixed-capacity point cloud with typed arrays the caller writes directly.
export class PointCloud {
  constructor(cap, opts = {}) {
    this.cap = cap; this.count = 0;
    this.pos = new Float32Array(cap * 3); this.col = new Float32Array(cap * 3);
    this.size = new Float32Array(cap); this.shape = new Float32Array(cap); this.alpha = new Float32Array(cap);
    const g = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage);
    this.aShape = new THREE.BufferAttribute(this.shape, 1).setUsage(THREE.DynamicDrawUsage);
    this.aAlpha = new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.aPos); g.setAttribute('aColor', this.aCol); g.setAttribute('aSize', this.aSize);
    g.setAttribute('aShape', this.aShape); g.setAttribute('aAlpha', this.aAlpha);
    g.setDrawRange(0, 0);
    this.geo = g;
    this.mat = pointsMaterial(opts);
    this.obj = new THREE.Points(g, this.mat);
    this.obj.frustumCulled = false;
    this.obj.matrixAutoUpdate = false;
    this.obj.renderOrder = opts.renderOrder ?? 5;
  }
  set(i, x, y, z, rgb, size, shape, alpha = 1) {
    const o = i * 3;
    this.pos[o] = x; this.pos[o + 1] = y; this.pos[o + 2] = z;
    this.col[o] = rgb[0]; this.col[o + 1] = rgb[1]; this.col[o + 2] = rgb[2];
    this.size[i] = size; this.shape[i] = shape; this.alpha[i] = alpha;
  }
  commit(n, all = true) {
    this.count = n;
    this.geo.setDrawRange(0, n);
    this.obj.visible = n > 0;
    if (n === 0) return;
    for (const a of all ? [this.aPos, this.aCol, this.aSize, this.aShape, this.aAlpha] : [this.aPos, this.aAlpha]) {
      a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true;
    }
  }
}
