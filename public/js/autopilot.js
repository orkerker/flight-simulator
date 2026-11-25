// Autopilot: heading hold (through bank), altitude hold (through vertical speed),
// and auto-throttle (airspeed hold). For aircraft without an engine, the pitch
// channel holds airspeed instead of altitude.
//
// The control laws invert the flight model's steady-state response (elevator ->
// angle of attack, aileron -> roll rate), so the same gains work for every aircraft.

import { airDensity, G } from './physics.js';

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const wrap180 = (a) => ((a + 540) % 360) - 180;
const DEG = Math.PI / 180;

export class Autopilot {
  constructor() {
    this.engaged = false;
    this.autoThrottle = false;
    this.targetHeading = 0;   // degrees
    this.targetAlt = 0;       // meters MSL
    this.targetSpeed = 0;     // m/s
    this.gammaInt = 0;
    this.thrInt = 0;
  }

  engage(fm) {
    if (fm.onGround || fm.crashed) return false;
    this.engaged = true;
    this.targetHeading = Math.round(fm.heading);
    this.targetAlt = Math.round(fm.pos.y / 30.48) * 30.48; // nearest 100 ft
    this.targetSpeed = Math.max(fm.airspeed, fm.def.vApproach * 1.1);
    this.gammaInt = 0;
    this.thrInt = fm.ctrl.throttle;
    return true;
  }

  disengage() { this.engaged = false; this.autoThrottle = false; }

  setAutoThrottle(on, fm) {
    if (fm.def.engine === 'none') { this.autoThrottle = false; return; }
    this.autoThrottle = on;
    if (on) { this.targetSpeed = Math.max(fm.airspeed, fm.def.vApproach * 1.1); this.thrInt = fm.ctrl.throttle; }
  }

  adjust({ heading = 0, alt = 0, speed = 0 }) {
    this.targetHeading = (this.targetHeading + heading + 360) % 360;
    this.targetAlt = Math.max(150, this.targetAlt + alt);
    this.targetSpeed = Math.max(10, this.targetSpeed + speed);
  }

  /** Writes pitch/roll/yaw (and throttle when auto-throttle is on) into `out`. */
  update(fm, dt, out) {
    if (!this.engaged) return;
    if (fm.onGround || fm.crashed) { this.disengage(); return; }
    const d = fm.def;
    const V = Math.max(fm.airspeed, 5);
    const rho = airDensity(fm.pos.y);
    const qbar = 0.5 * rho * V * V;
    const qf = clamp(qbar / (0.5 * 1.225 * d.vRef * d.vRef), 0.05, 2.5);
    const bank = fm.bank;

    // ---- lateral: heading -> bank -> roll rate -> aileron ----
    const hdgErr = wrap180(this.targetHeading - fm.heading);
    // turn rate proportional to the heading error, up to a standard-rate turn (3°/s)
    const turnRate = clamp(hdgErr * 0.12, -3, 3) * DEG;
    const bankCmd = clamp(Math.atan((V * turnRate) / G), -d.apMaxBank * DEG, d.apMaxBank * DEG);
    const maxRate = (d.rollAuth / d.rollDamp) * Math.sqrt(qf);
    const pCmd = clamp((bankCmd - bank) * 1.0, -0.25, 0.25);
    out.roll = clamp(pCmd / maxRate + 0.6 * (pCmd - fm.rollRate) / maxRate, -1, 1);
    out.yaw = 0;

    // ---- longitudinal: altitude (or airspeed) -> flight path -> angle of attack -> elevator ----
    const gamma = Math.asin(clamp(fm.verticalSpeed / V, -1, 1));
    let gammaCmd;
    if (d.engine === 'none') {
      // glider: trade height for the target speed
      // too fast -> raise the nose, too slow -> lower it
      const glide = -0.04;
      gammaCmd = glide + clamp((V - this.targetSpeed) * 0.02, -0.15, 0.1);
    } else {
      const vsCmd = clamp((this.targetAlt - fm.pos.y) * 0.1, -d.apVS, d.apVS);
      gammaCmd = Math.asin(clamp(vsCmd / V, -0.5, 0.5));
    }
    const gErr = gammaCmd - gamma;
    this.gammaInt = clamp(this.gammaInt + gErr * dt * 0.5, -0.1, 0.1);
    const nCmd = Math.cos(gamma) / Math.max(0.5, Math.cos(bank)) + (V / G) * (1.2 * gErr + this.gammaInt);
    const clCmd = (nCmd * d.mass * G) / (qbar * d.wingArea);
    let alphaCmd = (clCmd - d.cl0 - d.flapCL * fm.flap) / d.clAlpha;
    alphaCmd = clamp(alphaCmd, -0.1, fm.stallAngle - 0.06);
    out.pitch = clamp(((alphaCmd - d.alphaTrim) * d.pitchStab) / d.pitchAuth + 0.25 * (alphaCmd - fm.alpha) * d.pitchStab / d.pitchAuth, -1, 1);

    // ---- auto-throttle ----
    if (this.autoThrottle) {
      const err = this.targetSpeed - V;
      this.thrInt = clamp(this.thrInt + err * dt * 0.01, 0, 1);
      out.throttle = clamp(this.thrInt + err * 0.04, 0, 1);
    }
  }
}
