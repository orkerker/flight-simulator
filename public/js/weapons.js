// Fighter weapons: cannon with tracers, guided missiles, practice target drones, and
// hit detection against drones and other players. Hits on other players are decided by
// the shooter and sent over the network; the victim's simulator then crashes its aircraft.
import * as THREE from 'three';
import { SEA_LEVEL, AIRPORTS, makeRandom } from './terrain.js';

const G = 9.81;
const GUN = { speed: 950, rate: 18, life: 2.6, spread: 0.004 };
const MISSILE = { accel: 260, maxSpeed: 760, burn: 4.5, life: 14, turn: 0.5, fuse: 18, lockRange: 4500, lockCone: Math.cos(20 * Math.PI / 180) };
const DRONE_COUNT = 6;
export const PEER_KILL_DAMAGE = 10; // cannon hits needed to bring down another player

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4();
const Z_AXIS = new THREE.Vector3(0, 0, 1);

/** Distance from point p to segment ab. */
function segmentDistance(a, b, p) {
  const ab = _v.copy(b).sub(a), ap = _v2.copy(p).sub(a);
  const t = Math.max(0, Math.min(1, ap.dot(ab) / Math.max(ab.lengthSq(), 1e-9)));
  return ap.sub(ab.multiplyScalar(t)).length();
}

// ---------- visual effects ----------
class Effects {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.geo = new THREE.IcosahedronGeometry(1, 1);
    this.parts = [];
  }
  add(pos, { color, opacity = 1, size, grow, life, vel = null, fire = false, additive = false }) {
    if (this.parts.length > 600) return;
    const mat = additive || fire
      ? new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending })
      : new THREE.MeshLambertMaterial({ color, transparent: true, opacity, depthWrite: false });
    const mesh = new THREE.Mesh(this.geo, mat);
    mesh.position.copy(pos);
    mesh.scale.setScalar(size);
    this.group.add(mesh);
    this.parts.push({ mesh, vel: vel || new THREE.Vector3(), age: 0, life, size, grow, opacity, fire });
  }
  explosion(pos, size = 8) {
    for (let i = 0; i < 14; i++) {
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).normalize().multiplyScalar(size * (1.5 + Math.random() * 2));
      this.add(pos, { color: 0xffaa33, size: size * (0.3 + Math.random() * 0.4), grow: 2.5, life: 0.8 + Math.random() * 0.8, vel: v, fire: true });
    }
    for (let i = 0; i < 8; i++) {
      const v = new THREE.Vector3((Math.random() - 0.5) * 6, 4 + Math.random() * 6, (Math.random() - 0.5) * 6);
      this.add(pos, { color: 0x333333, opacity: 0.6, size: size * 0.4, grow: 4, life: 4 + Math.random() * 2, vel: v });
    }
  }
  puff(pos, color = 0x9c8a6a) { this.add(pos, { color, opacity: 0.7, size: 1.2, grow: 3, life: 1.2, vel: new THREE.Vector3(0, 2, 0) }); }
  spark(pos) { this.add(pos, { color: 0xffe08a, size: 0.8, grow: 2, life: 0.25, additive: true }); }
  smoke(pos) { this.add(pos, { color: 0xdddddd, opacity: 0.55, size: 0.8, grow: 5, life: 1.6 }); }
  update(dt) {
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i];
      p.age += dt;
      const k = p.age / p.life;
      if (k >= 1) { this.group.remove(p.mesh); p.mesh.material.dispose(); this.parts.splice(i, 1); continue; }
      p.mesh.position.addScaledVector(p.vel, dt);
      if (p.fire) { p.vel.multiplyScalar(Math.exp(-dt * 2.5)); p.mesh.material.color.setHSL(0.09 - k * 0.09, 1, 0.55 - k * 0.4); }
      p.mesh.scale.setScalar(p.size * (1 + k * p.grow));
      p.mesh.material.opacity = p.opacity * (1 - k);
    }
  }
}

// ---------- practice drones ----------
function buildDroneMesh() {
  const g = new THREE.Group();
  const orange = new THREE.MeshLambertMaterial({ color: 0xff6a1a, flatShading: true });
  const white = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.25, 4.5, 8), orange);
  body.rotation.x = Math.PI / 2;
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.35, 0.9, 8), white);
  nose.rotation.x = -Math.PI / 2; nose.position.z = -2.7;
  const wing = new THREE.Mesh(new THREE.BoxGeometry(5, 0.1, 0.9), orange);
  const tail = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.08, 0.5), white); tail.position.z = 2;
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.9, 0.6), orange); fin.position.set(0, 0.45, 2);
  g.add(body, nose, wing, tail, fin);
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  return g;
}

class Drone {
  constructor(scene, terrain, rnd) {
    this.terrain = terrain; this.rnd = rnd;
    this.mesh = buildDroneMesh();
    scene.add(this.mesh);
    this.pos = new THREE.Vector3(); this.vel = new THREE.Vector3();
    this.respawn();
  }
  respawn() {
    const r = this.rnd, a = AIRPORTS[0] || { x: 0, z: 0 };
    this.cx = a.x + (r() - 0.5) * 9000; this.cz = a.z + (r() - 0.5) * 9000;
    this.radius = 700 + r() * 1300;
    this.speed = 55 + r() * 35;
    this.dir = r() < 0.5 ? -1 : 1;
    this.phase = r() * Math.PI * 2;
    let top = SEA_LEVEL;
    for (let i = 0; i < 16; i++) {
      const t = (i / 16) * Math.PI * 2;
      top = Math.max(top, this.terrain.heightAt(this.cx + Math.cos(t) * this.radius, this.cz + Math.sin(t) * this.radius));
    }
    this.alt = top + 300 + r() * 700;
    this.hp = 4;
    this.alive = true;
    this.mesh.visible = true;
    this.update(0);
  }
  update(dt) {
    if (!this.alive) { this.respawnTimer -= dt; if (this.respawnTimer <= 0) this.respawn(); return; }
    this.phase += (this.dir * this.speed / this.radius) * dt;
    const c = Math.cos(this.phase), s = Math.sin(this.phase);
    this.pos.set(this.cx + this.radius * c, this.alt + 15 * Math.sin(this.phase * 3), this.cz + this.radius * s);
    this.vel.set(-s, 0, c).multiplyScalar(this.dir * this.speed);
    _m.lookAt(this.pos, _v.copy(this.pos).add(this.vel), THREE.Object3D.DEFAULT_UP);
    this.mesh.quaternion.setFromRotationMatrix(_m);
    // bank toward the circle's center
    const right = _v.set(1, 0, 0).applyQuaternion(this.mesh.quaternion);
    const toCenter = _v2.set(this.cx - this.pos.x, 0, this.cz - this.pos.z);
    this.mesh.quaternion.multiply(_q.setFromAxisAngle(Z_AXIS, toCenter.dot(right) > 0 ? -0.45 : 0.45));
    this.mesh.position.copy(this.pos);
  }
  destroy() { this.alive = false; this.mesh.visible = false; this.respawnTimer = 25; }
}

// ---------- missiles ----------
function buildMissileMesh() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 2.8, 8), new THREE.MeshLambertMaterial({ color: 0xe8e8e8 }));
  body.rotation.x = Math.PI / 2;
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.35, 8), new THREE.MeshLambertMaterial({ color: 0x444444 }));
  nose.rotation.x = -Math.PI / 2; nose.position.z = -1.55;
  const flame = new THREE.Mesh(new THREE.ConeGeometry(0.14, 1.4, 8, 1, true), new THREE.MeshBasicMaterial({ color: 0xffc070, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }));
  flame.rotation.x = Math.PI / 2; flame.position.z = 2.1;
  g.add(body, nose, flame);
  g.userData.flame = flame;
  return g;
}

export class Weapons {
  /**
   * hooks: sendFx(msg), sendHit(targetId, weapon, dmg), message(text), sound
   */
  constructor(scene, terrain, hooks) {
    this.scene = scene;
    this.terrain = terrain;
    this.hooks = hooks;
    this.fx = new Effects(scene);
    this.maxBullets = 700;
    const tracerGeo = new THREE.BoxGeometry(0.15, 0.15, 6);
    this.tracers = new THREE.InstancedMesh(tracerGeo, new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }), this.maxBullets);
    this.tracers.frustumCulled = false;
    this.tracers.count = 0;
    scene.add(this.tracers);
    this.bullets = [];
    this.missiles = [];
    this.drones = [];
    const rnd = makeRandom(4242);
    for (let i = 0; i < DRONE_COUNT; i++) this.drones.push(new Drone(scene, terrain, rnd));
    this.armed = false;
    this.lock = null;
    this.kills = 0;
    this.gunTimer = 0;
    this.setArmed(false);
  }

  /** Called when a flight starts: rearm if this aircraft carries weapons. */
  setAircraft(fm, model) {
    const w = fm.def.weapons;
    this.armed = !!w;
    this.gunAmmo = w ? w.gun : 0;
    this.missileCount = w ? w.missiles : 0;
    this.model = model;
    this.lock = null;
    this.firing = false;
    this.setArmed(this.armed);
    this.updateRails();
  }

  /** The world was rebuilt somewhere else: drones and shells follow the new ground. */
  setTerrain(terrain) {
    this.terrain = terrain;
    for (const d of this.drones) { d.terrain = terrain; if (d.alive) d.respawn(); }
    for (const m of this.missiles) this.scene.remove(m.mesh);
    this.missiles.length = 0; this.bullets.length = 0; this.lock = null;
    this.setArmed(this.armed);
  }

  setArmed(on) { for (const d of this.drones) d.mesh.visible = on && d.alive; }

  updateRails() {
    const rails = this.model?.parts.missiles || [];
    const fired = this.model && this.armed ? rails.length - this.missileCount : 0;
    rails.forEach((m, i) => { m.visible = i >= fired; });
  }

  /** Lock candidates: practice drones and other players' aircraft. */
  candidates(peers) {
    const out = [];
    if (this.armed) for (const d of this.drones) if (d.alive) out.push({ kind: 'drone', ref: d, pos: d.pos, vel: d.vel, radius: 6, name: 'מטרה' });
    for (const p of peers.targets()) if (p.alive) out.push({ kind: 'peer', id: p.id, pos: p.pos, vel: p.vel, radius: p.radius, name: p.name });
    return out;
  }

  findLock(fm, peers) {
    const fwd = _v.set(0, 0, -1).applyQuaternion(fm.quat);
    let best = null, bestDot = MISSILE.lockCone;
    for (const c of this.candidates(peers)) {
      const to = _v2.copy(c.pos).sub(fm.pos);
      const dist = to.length();
      if (dist > MISSILE.lockRange || dist < 60) continue;
      const dot = to.divideScalar(dist).dot(fwd);
      if (dot > bestDot) { bestDot = dot; best = { ...c, dist }; }
    }
    return best;
  }

  fireMissile(fm) {
    if (!this.armed || this.missileCount <= 0 || fm.crashed) return false;
    const w = fm.def.weapons;
    const rail = w.rails[(w.missiles - this.missileCount) % w.rails.length];
    this.missileCount--;
    this.updateRails();
    const pos = new THREE.Vector3(...rail).applyQuaternion(fm.quat).add(fm.pos);
    const vel = fm.vel.clone().add(new THREE.Vector3(0, -6, 0));
    const target = this.lock ? (this.lock.kind === 'drone' ? { kind: 'drone', ref: this.lock.ref } : { kind: 'peer', id: this.lock.id }) : null;
    this.spawnMissile(pos, vel, fm.quat, target, true);
    this.hooks.sendFx({ kind: 'missile', p: pos.toArray().map((x) => Math.round(x * 10) / 10), v: vel.toArray().map((x) => Math.round(x)), target: target?.kind === 'peer' ? target.id : null });
    this.hooks.sound?.whoosh();
    return true;
  }

  spawnMissile(pos, vel, quat, target, mine) {
    const mesh = buildMissileMesh();
    mesh.position.copy(pos);
    if (quat) mesh.quaternion.copy(quat);
    this.scene.add(mesh);
    this.missiles.push({ mesh, pos: pos.clone(), vel: vel.clone(), target, mine, age: 0, smoke: 0 });
  }

  /** Another player's missile (visual only; the shooter decides hits). */
  remoteMissile(msg, myId, peers) {
    let target = null;
    if (msg.target === myId) target = { kind: 'me' };
    else if (msg.target && peers.map.has(msg.target)) target = { kind: 'peer', id: msg.target };
    const v = new THREE.Vector3().fromArray(msg.v);
    _m.lookAt(_v.fromArray(msg.p), _v2.fromArray(msg.p).add(v), THREE.Object3D.DEFAULT_UP);
    this.spawnMissile(new THREE.Vector3().fromArray(msg.p), v, new THREE.Quaternion().setFromRotationMatrix(_m), target, false);
    if (target?.kind === 'me') this.hooks.message('⚠ טיל בדרך אליך!');
  }

  targetState(t, fm, peers) {
    if (!t) return null;
    if (t.kind === 'drone') return t.ref.alive ? { pos: t.ref.pos, vel: t.ref.vel } : null;
    if (t.kind === 'me') return fm && !fm.crashed ? { pos: fm.pos, vel: fm.vel } : null;
    const p = peers.map.get(t.id);
    return p && !p.surf.crashed ? { pos: p.pos, vel: p.netVel } : null;
  }

  spawnBullet(pos, vel, mine) {
    if (this.bullets.length >= this.maxBullets) this.bullets.shift();
    this.bullets.push({ pos, vel, life: GUN.life, mine });
  }

  /** Tracers from another player's cannon (visual only). */
  remoteGun(peer, dt) {
    peer.gunTimer = (peer.gunTimer || 0) + dt;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(peer.quat);
    while (peer.gunTimer > 1 / 10) {
      peer.gunTimer -= 1 / 10;
      const pos = peer.pos.clone().addScaledVector(fwd, 8);
      this.spawnBullet(pos, fwd.clone().multiplyScalar(GUN.speed).add(peer.netVel), false);
    }
  }

  hitPeer(id, weapon, dmg, point) {
    this.hooks.sendHit(id, weapon, dmg);
    this.fx.spark(point);
  }

  update(dt, fm, peers, firing) {
    this.firing = this.armed && firing && fm && !fm.crashed && this.gunAmmo > 0;
    this.lock = this.armed && fm && !fm.crashed ? this.findLock(fm, peers) : null;

    // ---- own cannon ----
    if (this.firing) {
      this.gunTimer += dt;
      const w = fm.def.weapons;
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(fm.quat);
      while (this.gunTimer > 1 / GUN.rate && this.gunAmmo > 0) {
        this.gunTimer -= 1 / GUN.rate;
        this.gunAmmo--;
        const pos = new THREE.Vector3(...w.gunOffset).applyQuaternion(fm.quat).add(fm.pos);
        const dir = fwd.clone().add(new THREE.Vector3((Math.random() - 0.5) * GUN.spread, (Math.random() - 0.5) * GUN.spread, 0)).normalize();
        this.spawnBullet(pos, dir.multiplyScalar(GUN.speed).add(fm.vel), true);
      }
    } else this.gunTimer = 0;
    this.hooks.sound?.gun(this.firing);

    // ---- other players' cannons ----
    for (const p of peers.map.values()) if (p.gun && !p.surf.crashed) this.remoteGun(p, dt);

    // ---- bullets ----
    const targets = this.candidates(peers);
    const prev = new THREE.Vector3();
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      prev.copy(b.pos);
      b.vel.y -= G * dt;
      b.pos.addScaledVector(b.vel, dt);
      b.life -= dt;
      let dead = b.life <= 0;
      if (!dead && b.mine) {
        for (const t of targets) {
          if (segmentDistance(prev, b.pos, t.pos) > t.radius) continue;
          dead = true;
          if (t.kind === 'drone') {
            this.fx.spark(t.pos);
            if (--t.ref.hp <= 0) this.killDrone(t.ref);
          } else this.hitPeer(t.id, 'gun', 1, t.pos);
          break;
        }
      }
      if (!dead) {
        const ground = Math.max(SEA_LEVEL, this.terrain.heightAt(b.pos.x, b.pos.z));
        if (b.pos.y < ground) { dead = true; this.fx.puff(new THREE.Vector3(b.pos.x, ground + 0.5, b.pos.z), ground <= SEA_LEVEL + 0.5 ? 0xe8f2ff : 0x9c8a6a); }
      }
      if (dead) this.bullets.splice(i, 1);
    }
    const scale = new THREE.Vector3(1, 1, 1);
    this.bullets.forEach((b, i) => {
      _q.setFromUnitVectors(Z_AXIS, _v.copy(b.vel).normalize());
      _m.compose(b.pos, _q, scale);
      this.tracers.setMatrixAt(i, _m);
    });
    this.tracers.count = this.bullets.length;
    this.tracers.instanceMatrix.needsUpdate = true;

    // ---- missiles ----
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i];
      m.age += dt;
      const speed = m.vel.length();
      const dir = _v.copy(m.vel).divideScalar(Math.max(speed, 1));
      // motor: accelerate along the current direction while burning
      let newSpeed = m.age < MISSILE.burn ? Math.min(MISSILE.maxSpeed, speed + MISSILE.accel * dt) : speed * Math.exp(-dt * 0.08);
      const ts = this.targetState(m.target, fm, peers);
      if (ts && m.age > 0.4) {
        // lead the target, then turn toward it at a limited rate
        const tgo = ts.pos.distanceTo(m.pos) / Math.max(newSpeed, 100);
        const aim = _v2.copy(ts.pos).addScaledVector(ts.vel, tgo).sub(m.pos).normalize();
        const angle = Math.acos(Math.max(-1, Math.min(1, dir.dot(aim))));
        const maxTurn = MISSILE.turn * dt;
        if (angle > 1e-4) dir.lerp(aim, Math.min(1, maxTurn / angle)).normalize();
      }
      if (m.age < 0.4) newSpeed = Math.max(newSpeed, speed); // just dropped from the rail
      m.vel.copy(dir).multiplyScalar(newSpeed);
      if (m.age < 0.4) m.vel.y -= G * dt * 3;
      m.pos.addScaledVector(m.vel, dt);
      m.mesh.position.copy(m.pos);
      _m.lookAt(m.pos, _v2.copy(m.pos).add(m.vel), THREE.Object3D.DEFAULT_UP);
      m.mesh.quaternion.setFromRotationMatrix(_m);
      m.mesh.userData.flame.visible = m.age < MISSILE.burn;
      m.smoke -= dt;
      if (m.smoke <= 0 && m.age < MISSILE.burn + 1) { m.smoke = 0.05; this.fx.smoke(m.pos); }

      let boom = m.age > MISSILE.life;
      if (ts && ts.pos.distanceTo(m.pos) < MISSILE.fuse) {
        boom = true;
        if (m.mine) {
          if (m.target.kind === 'drone') this.killDrone(m.target.ref);
          else if (m.target.kind === 'peer') this.hitPeer(m.target.id, 'missile', PEER_KILL_DAMAGE, ts.pos);
        }
      }
      const ground = Math.max(SEA_LEVEL, this.terrain.heightAt(m.pos.x, m.pos.z));
      if (m.pos.y < ground) boom = true;
      if (boom) {
        this.fx.explosion(m.pos, 6);
        this.hooks.sound?.boom(0.5);
        this.scene.remove(m.mesh);
        this.missiles.splice(i, 1);
      }
    }

    for (const d of this.drones) { d.update(dt); if (!this.armed) d.mesh.visible = false; }
    this.fx.update(dt);
  }

  killDrone(d) {
    if (!d.alive) return;
    d.destroy();
    this.fx.explosion(d.pos.clone(), 7);
    this.hooks.sound?.boom(0.6);
    this.kills++;
    this.hooks.message(`💥 פגיעה! הפלת מטרה (${this.kills})`);
  }

  /** Drones for the minimap. */
  droneList() { return this.armed ? this.drones.filter((d) => d.alive).map((d) => ({ x: d.pos.x, z: d.pos.z })) : []; }
}
