// Shared materials and the shader patch used by every lit world object.
// One patch gives: layer desaturation (uDesat), per-part wall/roof tinting (instanced),
// locked-area dimming (uUnlock), power-outage darkening (uOut), window night glow (uNight).
import * as THREE from 'three';

export function createUniforms() {
  return {
    uDesat: { value: 0 },
    uUnlock: { value: new THREE.Vector4(0, 0, 160, 160) },
    uNight: { value: 0 },
    uTime: { value: 0 },
    uHaze: { value: new THREE.Color(0x888888) },
    uOut: { value: [new THREE.Vector4(-9, -9, -9, -9), new THREE.Vector4(-9, -9, -9, -9), new THREE.Vector4(-9, -9, -9, -9), new THREE.Vector4(-9, -9, -9, -9)] },
  };
}

// opts: { parts: per-vertex aPart + instanced aWall/aRoof, lit: window glow (aLit instanced + aRnd per vertex),
//         noDim: skip locked-area dimming }
export function patchMaterial(mat, U, opts = {}) {
  const key = 'pl:' + (opts.parts ? 'p' : '') + (opts.lit ? 'l' : '') + (opts.noDim ? 'n' : '');
  mat.customProgramCacheKey = () => key;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uDesat = U.uDesat; sh.uniforms.uUnlock = U.uUnlock; sh.uniforms.uNight = U.uNight;
    sh.uniforms.uOut = U.uOut; sh.uniforms.uHaze = U.uHaze;
    let vdecl = '\nvarying vec3 vWPos;\nuniform float uDesat;\n';
    if (opts.parts) vdecl += 'attribute float aPart;\nattribute vec3 aWall;\nattribute vec3 aRoof;\n';
    if (opts.lit) vdecl += 'attribute float aLit;\nattribute float aRnd;\nvarying float vGlow;\n';
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>' + vdecl)
      .replace('#include <color_vertex>', `
#if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
  vColor = vec3(1.0);
#endif
#ifdef USE_COLOR
  vColor *= color.rgb;
#endif
${opts.parts ? `
  if (aPart > 0.5 && aPart < 1.5) vColor *= aWall; else if (aPart > 1.5) vColor *= aRoof;
` : ''}
#if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
  { float l = dot(vColor, vec3(0.299, 0.587, 0.114)); vColor = mix(vColor, vec3(0.42 + 0.5 * sqrt(l)), uDesat); }
#endif
#ifdef USE_INSTANCING_COLOR
  vColor *= instanceColor.rgb;
#endif
${opts.lit ? '  vGlow = step(aRnd, aLit);' : ''}
`)
      .replace('#include <project_vertex>', `#include <project_vertex>
  { vec4 wp = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
    wp = instanceMatrix * wp;
#endif
    vWPos = (modelMatrix * wp).xyz; }
`);
    let fdecl = '\nvarying vec3 vWPos;\nuniform vec4 uUnlock;\nuniform float uNight;\nuniform float uDesat;\nuniform vec4 uOut[4];\nuniform vec3 uHaze;\n';
    if (opts.lit) fdecl += 'varying float vGlow;\n';
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>' + fdecl);
    if (opts.lit) {
      sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
  totalEmissiveRadiance += vec3(1.0, 0.66, 0.28) * vGlow * uNight * (1.6 - uDesat);
`);
    }
    sh.fragmentShader = sh.fragmentShader.replace('#include <fog_fragment>', `
  {
    float po = 0.0;
    for (int i = 0; i < 4; i++) { vec4 r = uOut[i]; if (vWPos.x >= r.x && vWPos.x <= r.z && vWPos.z >= r.y && vWPos.z <= r.w) po = 1.0; }
    gl_FragColor.rgb *= 1.0 - po * (0.12 + 0.45 * uNight);
${opts.noDim ? '' : `
    float ox = max(uUnlock.x - vWPos.x, vWPos.x - uUnlock.z);
    float oz = max(uUnlock.y - vWPos.z, vWPos.z - uUnlock.w);
    float o = smoothstep(-0.2, 2.0, max(ox, oz));
    float l = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
    gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(vec3(l) * 0.62, uHaze, 0.35), o * 0.78);
`}
  }
#include <fog_fragment>`);
  };
  return mat;
}

export function litMaterial(U, opts = {}) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: false, ...(opts.mat || {}) });
  return patchMaterial(m, U, opts);
}

// sRGB hex -> linear [r,g,b]
const _c = new THREE.Color();
export function lin(hex) { _c.setHex(hex); return [_c.r, _c.g, _c.b]; }
export function srgb(hex) { return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]; }
