// Semi-realistic flight model.
//
// Forces: lift (with stall), drag (parasitic, induced, flaps, gear, speed brakes,
// transonic), side force, thrust (falls with air density), gravity, ground contact.
// Moments: control authority, aerodynamic damping and static stability per axis,
// all scaled with dynamic pressure, so the aircraft is sluggish when slow and crisp when fast.
//
// Body axes (three.js convention): forward = -Z, up = +Y, right = +X.
// Angular velocity `omega` is in body axes: x = pitch-up, -y = nose-right, -z = roll-right.

import * as THREE from 'three';
import { SEA_LEVEL } from './terrain.js';

export const G = 9.81;
const RHO0 = 1.225;

export const airDensity = (h) => RHO0 * Math.pow(Math.max(0.1, 1 - 2.25577e-5 * h), 4.2559);
export const speedOfSound = (h) => Math.max(295, 340.3 - 0.0041 * h);

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const approach = (x, target, maxStep) => (x < target ? Math.min(target, x + maxStep) : Math.max(target, x - maxStep));

const _fwd = new THREE.Vector3(), _up = new THREE.Vector3(), _right = new THREE.Vector3();
const _air = new THREE.Vector3(), _dir = new THREE.Vector3(), _lift = new THREE.Vector3();
const _F = new THREE.Vector3(), _tmp = new THREE.Vector3(), _dq = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');

export class FlightModel {
  constructor(def, terrain) {
    this.def = def;
    this.terrain = terrain;
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.omega = new THREE.Vector3();
    this.wind = new THREE.Vector3(); // moving air (m/s, world frame), set from outside
    // pilot commands (set from outside every frame)
    this.ctrl = { pitch: 0, roll: 0, yaw: 0, throttle: 0, brakes: false, afterburner: false };
    this.reset();
  }

  reset() {
    this.elev = 0; this.ail = 0; this.rud = 0;
    this.flapIndex = 0; this.flap = 0;
    this.gearDown = true; this.gear = 1;
    this.spoolPos = 0; this.abPos = 0; this.speedBrake = 0;
    this.onGround = false; this.crashed = false; this.crashReason = '';
    this.alpha = 0; this.beta = 0; this.airspeed = 0; this.gLoad = 1; this.lift = 0;
    this.thrust = 0; this.stall = false; this.time = 0; this.onRunway = null;
    this.omega.set(0, 0, 0);
    this.vel.set(0, 0, 0);
  }

  /** Place the aircraft at an airport, on the runway threshold or on approach in the air. */
  spawn(airport, inAir = false) {
    const d = this.def;
    this.reset();
    let heading = airport.heading;
    let dir = airport.dir;
    if (inAir || d.startInAir) {
      const back = d.startInAir ? 2500 : 7000;
      // Approach from whichever end has lower terrain, and stay well above it.
      const highest = (s) => {
        let m = -Infinity;
        for (let t = 0; t <= back + 3000; t += 100) {
          m = Math.max(m, this.terrain.heightAt(airport.x - dir.x * s * t, airport.z - dir.z * s * t));
        }
        return m;
      };
      const hFwd = highest(1), hRev = highest(-1);
      if (hRev < hFwd) { heading = (heading + 180) % 360; dir = { x: -dir.x, z: -dir.z }; }
      const terrainMax = Math.min(hFwd, hRev);
      const agl = Math.max((d.startInAir ? 650 : 750) + airport.elevation, terrainMax + 300) - airport.elevation;
      this.pos.set(airport.x - dir.x * back, airport.elevation + agl, airport.z - dir.z * back);
      const v = d.vRef;
      this.vel.set(dir.x * v, 0, dir.z * v);
      if (d.gearRetractable) { this.gearDown = false; this.gear = 0; }
      this.ctrl.throttle = d.engine === 'none' ? 0 : d.cruiseThrottle;
      this.spoolPos = this.ctrl.throttle;
      this.setAttitude(heading, d.alphaTrim, 0);
    } else {
      const along = airport.length / 2 - 70;
      this.pos.set(airport.x - dir.x * along, airport.elevation + d.gearHeight, airport.z - dir.z * along);
      this.flapIndex = d.takeoffFlaps || 0;
      this.flap = d.flapSteps[this.flapIndex];
      this.ctrl.throttle = 0;
      this.onGround = true;
      this.setAttitude(heading, d.groundPitch, 0);
    }
  }

  setAttitude(headingDeg, pitch, bankRight) {
    _euler.set(pitch, (-headingDeg * Math.PI) / 180, -bankRight, 'YXZ');
    this.quat.setFromEuler(_euler);
  }

  // ---------- pilot actions ----------
  setFlapIndex(i) { this.flapIndex = clamp(i, 0, this.def.flapSteps.length - 1); }
  flapsDown() { this.setFlapIndex(this.flapIndex + 1); }
  flapsUp() { this.setFlapIndex(this.flapIndex - 1); }
  toggleGear() {
    if (!this.def.gearRetractable) return false;
    if (this.onGround && this.gearDown) return false; // squat switch: no retracting on the ground
    this.gearDown = !this.gearDown;
    return true;
  }

  // ---------- derived values ----------
  get heading() { // degrees 0..360, 0 = north
    _fwd.set(0, 0, -1).applyQuaternion(this.quat);
    const h = (Math.atan2(_fwd.x, -_fwd.z) * 180) / Math.PI;
    return (h + 360) % 360;
  }
  get pitchAngle() { _euler.setFromQuaternion(this.quat, 'YXZ'); return _euler.x; }
  get bank() { _euler.setFromQuaternion(this.quat, 'YXZ'); return -_euler.z; } // + = right wing down
  get verticalSpeed() { return this.vel.y; }
  get groundSpeed() { return Math.hypot(this.vel.x, this.vel.z); }
  get altitudeAGL() { return this.pos.y - Math.max(SEA_LEVEL, this.terrain.heightAt(this.pos.x, this.pos.z)) - this.def.gearHeight; }
  get stallAngle() { return this.def.stallAlpha + this.def.flapStall * this.flap; }
  get rollRate() { return -this.omega.z; }
  get pitchRate() { return this.omega.x; }

  liftCoef(alpha, stall) {
    const d = this.def;
    const negStall = -0.8 * stall;
    if (alpha <= stall && alpha >= negStall) return d.cl0 + d.clAlpha * alpha;
    const edge = alpha > 0 ? stall : negStall;
    const peak = d.cl0 + d.clAlpha * edge;
    const over = Math.abs(alpha - edge);
    if (over < 0.12) return peak * (1 - 0.35 * (over / 0.12));
    const t = smoothstep(0.12, 0.5, over);
    return lerp(0.65 * peak, 1.1 * Math.sin(2 * alpha), t);
  }

  update(dt) {
    if (this.crashed) return;
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / steps;
    for (let i = 0; i < steps && !this.crashed; i++) this.step(h);
  }

  step(h) {
    const d = this.def, c = this.ctrl, m = d.mass;
    this.time += h;

    // ---- actuators ----
    this.elev = approach(this.elev, clamp(c.pitch, -1, 1), 5 * h);
    this.ail = approach(this.ail, clamp(c.roll, -1, 1), 5 * h);
    this.rud = approach(this.rud, clamp(c.yaw, -1, 1), 4 * h);
    this.flap = approach(this.flap, d.flapSteps[this.flapIndex], 0.3 * h);
    this.gear = d.gearRetractable ? approach(this.gear, this.gearDown ? 1 : 0, 0.22 * h) : 1;
    const thr = d.engine === 'none' ? 0 : clamp(c.throttle, 0, 1);
    this.spoolPos = approach(this.spoolPos, thr, d.spool * h);
    const abWanted = !!d.thrustAB && c.afterburner && thr > 0.85;
    this.abPos = approach(this.abPos, abWanted ? 1 : 0, 1.5 * h);
    this.speedBrake = approach(this.speedBrake, c.brakes && d.speedBrakeCD > 0 ? 1 : 0, 1.2 * h);

    // ---- axes & relative wind ----
    const fwd = _fwd.set(0, 0, -1).applyQuaternion(this.quat);
    const up = _up.set(0, 1, 0).applyQuaternion(this.quat);
    const right = _right.set(1, 0, 0).applyQuaternion(this.quat);
    const air = _air.copy(this.vel).sub(this.wind);
    air.y -= this.terrain.liftAt(this.pos.x, this.pos.y, this.pos.z);
    const V = air.length();
    const u = air.dot(fwd), bx = air.dot(right), by = air.dot(up);
    const alpha = V > 1 ? Math.atan2(-by, u) : 0;
    const beta = V > 1 ? Math.asin(clamp(bx / V, -1, 1)) : 0;
    this.alpha = alpha; this.beta = beta; this.airspeed = V;

    const rho = airDensity(this.pos.y);
    const qbar = 0.5 * rho * V * V;
    const S = d.wingArea;

    // ---- aerodynamic coefficients ----
    const stall = this.stallAngle;
    const stalledF = smoothstep(stall, stall + 0.08, Math.abs(alpha));
    const groundH = Math.max(SEA_LEVEL, this.terrain.heightAt(this.pos.x, this.pos.z));
    const agl = this.pos.y - groundH - d.gearHeight;
    const gef = clamp(1 - agl / d.wingSpan, 0, 1); // ground effect
    let CL = this.liftCoef(alpha, stall) + d.flapCL * this.flap * (1 - 0.5 * stalledF);
    CL *= 1 + 0.12 * gef;
    const mach = V / speedOfSound(this.pos.y);
    const CD = d.cd0 * (1 + 2.5 * smoothstep(0.82, 1.05, mach))
      + d.k * CL * CL * (1 - 0.45 * gef) * (1 - stalledF)
      + d.flapCD * this.flap + d.gearCD * this.gear + d.speedBrakeCD * this.speedBrake
      + 1.2 * stalledF * Math.sin(alpha) ** 2 + 0.5 * Math.sin(beta) ** 2;

    // ---- forces (world frame) ----
    const F = _F.set(0, -m * G, 0);
    let liftN = 0;
    if (V > 0.5) {
      const dir = _dir.copy(air).divideScalar(V);
      const lift = _lift.crossVectors(right, dir);
      if (lift.lengthSq() > 1e-8) lift.normalize();
      liftN = CL * qbar * S;
      F.addScaledVector(lift, liftN);
      F.addScaledVector(dir, -CD * qbar * S);
      F.addScaledVector(right, -d.cyBeta * beta * qbar * S);
    }
    const rhoRatio = rho / RHO0;
    let T = 0;
    if (d.engine === 'prop') {
      const uf = Math.max(0, u);
      T = d.thrust * this.spoolPos * Math.max(0, 1 - (uf / d.propVmax) ** 2) * rhoRatio;
    } else if (d.engine === 'jet') {
      T = (d.thrust * this.spoolPos + ((d.thrustAB || d.thrust) - d.thrust) * this.abPos) * Math.pow(rhoRatio, 0.75);
    }
    F.addScaledVector(fwd, T);
    this.thrust = T;
    this.lift = liftN;
    this.gLoad = (F.dot(up) + m * G * up.y) / (m * G);

    // ---- moments (angular accelerations, body frame) ----
    const qRef = 0.5 * RHO0 * d.vRef * d.vRef;
    const qf = clamp(qbar / qRef, 0, 2.5);
    const sq = Math.sqrt(qf);
    const p = -this.omega.z, q = this.omega.x, r = -this.omega.y;
    const aEff = clamp(alpha, -0.6, 0.6);
    const ailEff = 1 - 0.6 * stalledF; // ailerons go mushy in a stall
    // Mild flight-path stability: the hands-off angle of attack drops a little in a climb and
    // rises in a descent. This damps the long, slow pitch oscillation (phugoid) that would
    // otherwise make phone flying tiring, without changing how the controls feel.
    const gamma = !this.onGround && V > 5 ? Math.asin(clamp(this.vel.y / V, -1, 1)) : 0;
    const alphaRest = d.alphaTrim - (d.pathDamp ?? 0.35) * gamma;
    let dq = d.pitchAuth * this.elev * qf - d.pitchDamp * q * sq - d.pitchStab * (aEff - alphaRest) * qf - 0.4 * q;
    let dp = d.rollAuth * this.ail * ailEff * qf - d.rollDamp * p * sq - d.dihedral * beta * qf - 0.4 * p;
    const dr = d.yawAuth * this.rud * qf - d.yawDamp * r * sq + d.yawStab * beta * qf - 0.4 * r;
    // stalled wings rarely let go evenly: add a gentle wing drop
    dp += stalledF * d.rollAuth * 0.18 * Math.sin(this.time * 0.9 + 1.3) * qf;
    if (this.onGround) {
      // weight on the nose wheel until the wing carries the aircraft
      // (cancels the hands-off nose-up tendency, but the elevator can still rotate)
      const liftFrac = clamp(liftN / (m * G), 0, 1);
      dq -= (d.pitchStab * Math.max(0, d.alphaTrim) * qf + 0.15) * (1 - liftFrac);
    }

    this.omega.x += dq * h;
    this.omega.y += -dr * h;
    this.omega.z += -dp * h;

    // ---- integrate ----
    this.vel.addScaledVector(F, h / m);
    this.pos.addScaledVector(this.vel, h);
    const w = this.omega.length();
    if (w > 1e-9) {
      _tmp.copy(this.omega).divideScalar(w);
      _dq.setFromAxisAngle(_tmp, w * h);
      this.quat.multiply(_dq).normalize();
    }

    // ---- ground contact ----
    this.contact(h, F);

    this.stall = !this.onGround && V > 5 && alpha > stall - 0.035;
  }

  crash(reason) {
    this.crashed = true;
    this.crashReason = reason;
    this.crashSpeed = this.vel.length();
    this.vel.set(0, 0, 0);
    this.omega.set(0, 0, 0);
    this.onGround = true;
  }

  contact(h, F) {
    const d = this.def, c = this.ctrl, m = d.mass;
    const terrainH = this.terrain.heightAt(this.pos.x, this.pos.z);
    const water = terrainH < SEA_LEVEL + 0.5;
    const surf = Math.max(terrainH, SEA_LEVEL);
    const gearOut = this.gear > 0.97;
    const offset = gearOut ? d.gearHeight : d.bellyHeight;
    const contactY = surf + offset;

    if (this.pos.y > contactY) { this.onGround = false; this.onRunway = null; return; }

    _euler.setFromQuaternion(this.quat, 'YXZ');
    const pitch = _euler.x, bank = -_euler.z, yaw = _euler.y;
    const speed = this.vel.length();
    const firstTouch = !this.onGround;

    if (water) return this.crash('נפלת למים');
    const slope = this.terrain.slopeAt(this.pos.x, this.pos.z);
    if (slope > 0.2 && speed > 4) return this.crash('התנגשת במדרון');
    this.onRunway = this.terrain.runwayAt(this.pos.x, this.pos.z);
    if (!this.onRunway && speed > d.vApproach * 1.6) return this.crash('התנגשת בקרקע מחוץ למסלול');
    if (this.vel.y < -d.maxSink) return this.crash(`נחיתה קשה מדי (${Math.round(-this.vel.y * 196.85)} רגל לדקה)`);
    if (!gearOut && speed > 3) return this.crash(d.gearRetractable && this.gear < 0.03 ? 'נחיתת גחון: הגלגלים לא היו למטה' : 'הגלגלים לא היו נעולים');
    if (Math.abs(bank) > 0.3) return this.crash('כנף פגעה בקרקע');
    if (pitch < d.groundPitch - 0.12) return this.crash('האף פגע בקרקע');
    if (firstTouch && pitch > d.groundPitch + d.maxRotate + 0.1) return this.crash('הזנב פגע בקרקע');

    this.onGround = true;
    this.pos.y = contactY;
    if (this.vel.y < 0) this.vel.y = 0;

    // keep wings level and the nose within gear geometry
    const lo = d.groundPitch, hi = d.groundPitch + d.maxRotate;
    const p = clamp(pitch, lo, hi);
    _euler.set(p, yaw, 0, 'YXZ');
    this.quat.setFromEuler(_euler);
    this.omega.z = 0;
    if ((p <= lo && this.omega.x < 0) || (p >= hi && this.omega.x > 0)) this.omega.x = 0;

    // nose wheel steering
    const gs = Math.hypot(this.vel.x, this.vel.z);
    const steerRate = this.rud * d.steer * clamp(gs / 4, 0, 1) / (1 + gs / 25);
    this.omega.y = -steerRate;

    // tires: kill sideways sliding, rolling friction and brakes along the track
    const hx = -Math.sin(yaw), hz = -Math.cos(yaw); // forward on the ground plane
    let vf = this.vel.x * hx + this.vel.z * hz;
    let lx = this.vel.x - hx * vf, lz = this.vel.z - hz * vf;
    const grip = Math.exp(-h * 6);
    lx *= grip; lz *= grip;
    const N = Math.max(0, -F.y);
    const mu = d.rollingFriction + (this.onRunway ? 0 : 0.06) + (c.brakes ? 0.45 : 0);
    const dv = (mu * N / m) * h;
    vf = Math.abs(vf) <= dv ? 0 : vf - Math.sign(vf) * dv;
    this.vel.x = hx * vf + lx;
    this.vel.z = hz * vf + lz;
  }
}
