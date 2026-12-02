// Ribbon trails behind the aircraft: white vapor from the wingtips when pulling hard,
// and contrails behind jet engines at high altitude. One draw call per trail; the
// ribbon always faces the camera and fades with age.
import * as THREE from 'three';

export class Trail {
  constructor(scene, { max = 160, width = 0.5, grow = 0, life = 1.2, opacity = 0.6, minStep = 0 } = {}) {
    this.max = max; this.width = width; this.grow = grow; this.life = life; this.opacity = opacity; this.minStep = minStep;
    this.pts = [];
    const pos = new Float32Array(max * 2 * 3), col = new Float32Array(max * 2 * 4);
    const index = [];
    for (let i = 0; i < max - 1; i++) { const a = i * 2; index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    this.geo = new THREE.BufferGeometry();
    this.geo.setIndex(index);
    this.geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(col, 4).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    mat.color.setScalar(1.6);
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    scene.add(this.mesh);
  }

  /** Add the current emitter position with a strength 0..1 (0 = not emitting). */
  push(p, strength, dt) {
    for (const q of this.pts) q.age += dt;
    while (this.pts.length && this.pts[0].age > this.life) this.pts.shift();
    const last = this.pts[this.pts.length - 1];
    if (strength > 0.01 || (last && last.s > 0.01)) {
      if (!last || last.p.distanceToSquared(p) >= this.minStep * this.minStep || strength <= 0.01) {
        this.pts.push({ p: p.clone(), age: 0, s: strength });
        if (this.pts.length > this.max) this.pts.shift();
      } else {
        last.p.copy(p); last.s = strength;
      }
    }
  }

  clear() { this.pts.length = 0; this.geo.setDrawRange(0, 0); }

  update(camera) {
    const n = this.pts.length;
    if (n < 2) { this.geo.setDrawRange(0, 0); return; }
    const pos = this.geo.attributes.position.array, col = this.geo.attributes.color.array;
    const dir = new THREE.Vector3(), toCam = new THREE.Vector3(), side = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const q = this.pts[i];
      const a = this.pts[Math.max(0, i - 1)].p, b = this.pts[Math.min(n - 1, i + 1)].p;
      dir.subVectors(b, a);
      toCam.subVectors(camera.position, q.p);
      side.crossVectors(dir, toCam);
      const len = side.length();
      const k = q.age / this.life;
      const half = (this.width + this.grow * q.age) / 2;
      if (len > 1e-6) side.multiplyScalar(half / len); else side.set(half, 0, 0);
      pos[i * 6] = q.p.x + side.x; pos[i * 6 + 1] = q.p.y + side.y; pos[i * 6 + 2] = q.p.z + side.z;
      pos[i * 6 + 3] = q.p.x - side.x; pos[i * 6 + 4] = q.p.y - side.y; pos[i * 6 + 5] = q.p.z - side.z;
      const alpha = this.opacity * q.s * (1 - k) * Math.min(1, i / 3) * Math.min(1, (n - 1 - i) / 2 + 0.3);
      for (const o of [0, 4]) { col[i * 8 + o] = 1; col[i * 8 + o + 1] = 1; col[i * 8 + o + 2] = 1; col[i * 8 + o + 3] = alpha; }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
    this.geo.setDrawRange(0, (n - 1) * 6);
  }
}
