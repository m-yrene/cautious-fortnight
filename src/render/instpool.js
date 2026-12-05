// Growable InstancedMesh wrapper (optional paired window mesh sharing transforms + colours).
import * as THREE from 'three';

export class Inst {
  constructor(group, geo, mat, opts = {}) {
    this.group = group; this.geo = geo; this.mat = mat; this.winGeo = opts.winGeo || null; this.winMat = opts.winMat || null;
    this.cap = 0; this.n = 0; this.mesh = null; this.win = null; this.shadow = !!opts.shadow;
    this.renderOrder = opts.renderOrder || 0; this.ownMat = !!opts.ownMat;
    this._grow(opts.cap || 16);
  }
  _grow(cap) {
    const old = this.mesh, oldWin = this.win;
    this.cap = cap;
    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, cap);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
    this.mesh.frustumCulled = false; this.mesh.castShadow = this.shadow; this.mesh.receiveShadow = this.shadow;
    this.mesh.renderOrder = this.renderOrder;
    // growth keeps every per-instance attribute of the instances added so far: matrix, colour, aLit
    if (old) {
      const keep = Math.min(old.instanceMatrix.count, cap);
      this.mesh.instanceMatrix.array.set(old.instanceMatrix.array.subarray(0, keep * 16));
      this.mesh.instanceColor.array.set(old.instanceColor.array.subarray(0, keep * 3));
      this.group.remove(old); old.dispose();
    }
    this.group.add(this.mesh);
    if (this.winGeo) {
      const oldLit = this.lit;
      this.lit = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
      if (oldLit) this.lit.array.set(oldLit.array.subarray(0, Math.min(oldLit.array.length, cap)));
      this.winGeo.setAttribute('aLit', this.lit);
      this.win = new THREE.InstancedMesh(this.winGeo, this.winMat, cap);
      this.win.instanceMatrix = this.mesh.instanceMatrix;
      this.win.instanceColor = this.mesh.instanceColor;
      this.win.frustumCulled = false;
      if (oldWin) { this.group.remove(oldWin); oldWin.dispose(); }
      this.group.add(this.win);
    }
  }
  begin(expected = 0) { this.n = 0; if (expected > this.cap) this._grow(1 << Math.ceil(Math.log2(expected * 1.3 + 1))); }
  add(m4, lit = 0) {
    if (this.n >= this.cap) this._grow(this.cap * 2);
    this.mesh.setMatrixAt(this.n, m4);
    if (this.lit) this.lit.array[this.n] = lit;
    return this.n++;
  }
  setColor(i, r, g, b) { const a = this.mesh.instanceColor.array; a[i * 3] = r; a[i * 3 + 1] = g; a[i * 3 + 2] = b; }
  end() {
    this.mesh.count = this.n; this.mesh.visible = this.n > 0;
    this.mesh.instanceMatrix.needsUpdate = true; this.mesh.instanceColor.needsUpdate = true;
    if (this.win) { this.win.count = this.n; this.win.visible = this.n > 0; this.lit.needsUpdate = true; }
  }
  colorsDirty() { this.mesh.instanceColor.needsUpdate = true; }
  setShadow(on) { this.shadow = on; this.mesh.castShadow = on; this.mesh.receiveShadow = on; }
  // frees the instance buffers and the geometry (each Inst is built with its own geometry); materials are
  // shared between pools and disposed by their owner, unless opts.ownMat handed them over
  dispose() {
    this.group.remove(this.mesh); this.mesh.dispose(); this.geo.dispose();
    if (this.win) { this.group.remove(this.win); this.win.dispose(); this.winGeo.dispose(); }
    if (this.ownMat) { this.mat.dispose(); if (this.winMat) this.winMat.dispose(); }
  }
}
