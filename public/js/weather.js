// Wind and turbulence.
//
// The mean wind follows the wall clock, so every player in the shared world feels the
// same wind. It blows mostly from the north (straight down the main runway, as airports
// are built), shifts a little in direction and strength over minutes, gusts, is weaker
// close to the ground, and gets bumpy near the ground, over mountains and around thermals.
import * as THREE from 'three';
import { makeNoise, SEA_LEVEL } from './terrain.js';

const DEG = Math.PI / 180;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const nSlow = makeNoise(901), nGust = makeNoise(902), nTurb = makeNoise(903);

export class Weather {
  constructor(terrain) {
    this.terrain = terrain;
    this.dirFrom = 0;          // degrees the mean wind blows from
    this.speed = 0;            // m/s, mean wind 100 m above the ground
    this.local = 0;            // m/s, wind at the aircraft (with gusts)
    this.turbulence = 0;       // m/s, strength of the bumps right now
    this.wind = new THREE.Vector3(); // air movement at the aircraft, world frame
    this.path = 0;             // distance flown, drives the turbulence pattern
    this.enabled = true;
  }

  /** Mean wind for display: { dirFrom, speed }. */
  get mean() { return { dirFrom: this.dirFrom, speed: this.speed }; }

  update(dt, fm) {
    const clock = Date.now() / 1000;
    this.dirFrom = (360 + 4 + 28 * nSlow(clock / 700, 0.37)) % 360;
    this.speed = clamp(5 + 3.2 * nSlow(clock / 1100, 4.1), 1.5, 9.5);
    if (!this.enabled || !fm) { this.wind.set(0, 0, 0); this.turbulence = 0; return this.wind; }

    const { x, y, z } = fm.pos;
    const ground = Math.max(SEA_LEVEL, this.terrain.heightAt(x, z));
    const agl = Math.max(0, y - ground);
    // weaker near the surface, a little stronger up high
    const profile = clamp(Math.pow(Math.max(agl, 3) / 100, 0.16), 0.55, 1.5);
    const gust = 1 + 0.35 * Math.max(0, nGust(clock / 9, 1.7)) + 0.12 * nGust(clock / 2.3, 5.2);
    this.local = this.speed * profile * gust;
    const to = (this.dirFrom + 180) * DEG; // direction the air moves toward
    this.wind.set(Math.sin(to) * this.local, 0, -Math.cos(to) * this.local);

    // turbulence: smooth random gusts in all three axes, strongest low over rough ground
    const slope = this.terrain.slopeAt(x, z);
    const low = 1 - smoothstep(0, 450, agl);
    const lift = Math.abs(this.terrain.liftAt(x, y, z));
    const sigma = 0.18
      + this.speed * 0.09 * low
      + 1.1 * smoothstep(0.12, 0.45, slope) * (1 - smoothstep(150, 900, agl)) * (this.speed / 6)
      + 0.22 * Math.min(lift, 4);
    this.turbulence = sigma;
    this.path += (fm.airspeed + 3) * dt;
    const s = this.path / 70; // gusts roughly every 70 m of flight
    const tx = nTurb(s, 0.5) + 0.5 * nTurb(s * 2.3, 3.5);
    const ty = nTurb(s, 7.5) + 0.5 * nTurb(s * 2.3, 9.5);
    const tz = nTurb(s, 13.5) + 0.5 * nTurb(s * 2.3, 15.5);
    const vertical = fm.onGround ? 0.2 : 0.8;
    this.wind.x += tx * sigma * 1.3;
    this.wind.z += tz * sigma * 1.3;
    this.wind.y += ty * sigma * 1.3 * vertical;
    return this.wind;
  }
}
