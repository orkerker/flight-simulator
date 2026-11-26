// Other players in the shared world: their aircraft, smoothed between network updates,
// with a name tag. Positions arrive ~10 times a second; between updates each aircraft
// keeps moving along its last known velocity, and the drawn position eases toward that.
import * as THREE from 'three';
import { buildAircraftModel, animateModel } from './models.js';
import { AIRCRAFT } from './aircraft.js';

const STALE_MS = 4000;
const COLORS = ['#ffd24a', '#5dd6ff', '#ff7ab6', '#9dff6a', '#ffa64d', '#c59bff'];

function nameTag(text, color) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = 'bold 30px "Segoe UI", Arial, sans-serif';
  const w = Math.min(250, g.measureText(text).width + 28);
  g.fillStyle = 'rgba(8,14,22,0.7)';
  g.beginPath(); g.roundRect((256 - w) / 2, 8, w, 46, 14); g.fill();
  g.fillStyle = color; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, sizeAttenuation: false }));
  sprite.scale.set(0.16, 0.04, 1);
  sprite.renderOrder = 10;
  return sprite;
}

export class Peers {
  constructor(scene, onCrash = () => {}) {
    this.scene = scene;
    this.onCrash = onCrash; // (position) when another player's aircraft goes down
    this.map = new Map(); // id -> peer
  }

  get count() { return this.map.size; }

  /** Network update from another player. */
  receive(msg) {
    if (msg.gone) { this.remove(msg.id); return; }
    if (!AIRCRAFT[msg.ac]) return;
    let p = this.map.get(msg.id);
    if (!p || p.ac !== msg.ac || p.name !== msg.name) {
      if (p) this.remove(msg.id);
      const model = buildAircraftModel(msg.ac);
      const color = COLORS[msg.id % COLORS.length];
      const tag = nameTag(`${msg.name} · ${AIRCRAFT[msg.ac].name}`, color);
      tag.position.y = AIRCRAFT[msg.ac].wingSpan * 0.25 + 3;
      model.root.add(tag);
      p = {
        id: msg.id, ac: msg.ac, name: msg.name, color, model, tag,
        pos: new THREE.Vector3(...msg.p), quat: new THREE.Quaternion(...msg.q),
        netPos: new THREE.Vector3(), netVel: new THREE.Vector3(), netQuat: new THREE.Quaternion(),
        surf: { elev: 0, ail: 0, rud: 0, flap: 0, gear: 1, spoolPos: 0, abPos: 0, speedBrake: 0, crashed: false },
      };
      this.scene.add(model.root);
      this.map.set(msg.id, p);
    }
    p.netPos.fromArray(msg.p);
    p.netVel.fromArray(msg.v);
    p.netQuat.fromArray(msg.q);
    p.heading = msg.h;
    p.gun = !!msg.gun;
    p.recv = performance.now();
    if (msg.crashed && !p.surf.crashed) this.onCrash(p.netPos.clone(), p.id, p.name);
    const [elev, ail, rud, flap, gear, spool, ab, sb] = msg.s;
    Object.assign(p.surf, { elev, ail, rud, flap, gear, spoolPos: spool, abPos: ab, speedBrake: sb, crashed: !!msg.crashed });
  }

  remove(id) {
    const p = this.map.get(id);
    if (!p) return;
    this.scene.remove(p.model.root);
    p.model.root.traverse((o) => { if (o.isMesh || o.isSprite) { o.geometry?.dispose(); if (o.material.map) o.material.map.dispose(); } });
    this.map.delete(id);
  }

  update(dt) {
    const now = performance.now();
    const target = new THREE.Vector3();
    for (const p of this.map.values()) {
      if (now - p.recv > STALE_MS) { this.remove(p.id); continue; }
      const age = Math.min(1, (now - p.recv) / 1000);
      target.copy(p.netPos).addScaledVector(p.netVel, age); // where it should be by now
      const far = p.pos.distanceTo(target) > 200;
      if (far) p.pos.copy(target); else p.pos.lerp(target, 1 - Math.exp(-dt * 10));
      p.quat.slerp(p.netQuat, far ? 1 : 1 - Math.exp(-dt * 10));
      p.model.root.position.copy(p.pos);
      p.model.root.quaternion.copy(p.quat);
      p.model.root.visible = !p.surf.crashed;
      animateModel(p.model, p.surf, dt, false);
    }
  }

  /** For weapons: other players' aircraft that can be locked onto and hit. */
  targets() {
    return [...this.map.values()].map((p) => ({
      id: p.id, name: p.name, pos: p.pos, vel: p.netVel, alive: !p.surf.crashed,
      radius: Math.max(5, AIRCRAFT[p.ac].wingSpan * 0.55),
    }));
  }

  /** For the minimap. */
  list() {
    return [...this.map.values()].map((p) => ({ x: p.pos.x, z: p.pos.z, heading: p.heading || 0, color: p.color, name: p.name }));
  }
}
