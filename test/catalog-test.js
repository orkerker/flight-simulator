// Every real aircraft in the catalog must fly: take off from a long runway, climb,
// fly hands-off at its cruise throttle, hold altitude on the autopilot, and land.
// Run: node test/catalog-test.js [id ...]
import { AIRCRAFT, CATALOG_ORDER } from '../public/js/aircraft.js';
import { FlightModel } from '../public/js/physics.js';
import { Autopilot } from '../public/js/autopilot.js';

const KT = 1.94384, FT = 3.28084, DT = 1 / 60;
const ELEV = 50;
// flat ground with one long runway along -Z (heading north)
const flat = {
  heightAt: () => ELEV, slopeAt: () => 0, liftAt: () => 0,
  runwayAt: (x, z) => (Math.abs(x) < 40 && Math.abs(z) < 2100 ? airport : null),
};
const airport = { id: 'test', x: 0, z: 0, heading: 0, length: 4000, width: 60, elevation: ELEV, dir: { x: 0, z: -1 }, side: { x: 1, z: 0 } };

const only = process.argv.slice(2);
const ids = only.length ? only : CATALOG_ORDER;
let failures = 0;
const problems = [];
function run(fm, seconds, fn) { for (let t = 0; t < seconds; t += DT) { fn?.(t); fm.update(DT); if (fm.crashed) break; } }

for (const id of ids) {
  const def = AIRCRAFT[id];
  const fails = [];
  const fm = new FlightModel(def, flat);
  let info = '';
  if (!def.startInAir) {
    fm.spawn(airport);
    const start = fm.pos.clone();
    fm.ctrl.throttle = 1;
    let lift = null;
    run(fm, 120, () => {
      fm.ctrl.pitch = fm.airspeed > def.vRotate ? 0.6 : 0;
      if (fm.altitudeAGL > 30) fm.ctrl.pitch = 0.15;
      if (fm.altitudeAGL > 60 && def.gearRetractable && fm.gearDown) fm.toggleGear();
      if (fm.altitudeAGL > 150 && fm.flapIndex > 0) fm.setFlapIndex(0);
      if (lift === null && !fm.onGround) lift = fm.pos.distanceTo(start);
    });
    if (fm.crashed) fails.push(`takeoff crash: ${fm.crashReason}`);
    else if (lift === null || lift > 3700) fails.push(`no liftoff within the runway (${lift === null ? '-' : Math.round(lift)} m)`);
    else if (fm.altitudeAGL < (def.real.maxKt < 60 ? 60 : 150)) fails.push(`weak climb: ${Math.round(fm.altitudeAGL * FT)} ft after 2 min`);
    info += `liftoff ${lift === null ? '-' : Math.round(lift)} m, ${Math.round(fm.altitudeAGL * FT)} ft after 120 s`;
  }
  // hands-off at cruise throttle, from the in-air start
  const c = new FlightModel(def, flat);
  c.spawn(airport, true);
  c.pos.y += 1500;
  const y0 = c.pos.y;
  run(c, 60);
  if (c.crashed) fails.push(`hands-off crash: ${c.crashReason}`);
  else if (Math.abs(c.bank) > 1.0) fails.push(`hands-off rolls over (bank ${(c.bank * 57.3).toFixed(0)}°)`);
  info += ` · hands-off ${Math.round(c.airspeed * KT)} kt ${Math.round((c.pos.y - y0) * FT)} ft`;

  // autopilot with auto-throttle
  const a = new FlightModel(def, flat);
  a.spawn(airport, true);
  a.pos.y += 1500;
  const ap = new Autopilot();
  run(a, 2);
  ap.engage(a); ap.setAutoThrottle(def.engine !== 'none', a);
  const out = { ...a.ctrl };
  let maxErr = 0;
  run(a, 90, (t) => {
    ap.update(a, DT, out);
    a.ctrl.pitch = out.pitch; a.ctrl.roll = out.roll; a.ctrl.yaw = out.yaw; if (def.engine !== 'none') a.ctrl.throttle = out.throttle;
    if (t > 30) maxErr = Math.max(maxErr, Math.abs(a.pos.y - ap.targetAlt));
  });
  if (a.crashed) fails.push(`autopilot crash: ${a.crashReason}`);
  else if (def.engine !== 'none' && maxErr > 60) fails.push(`autopilot altitude error ${Math.round(maxErr * FT)} ft`);

  // touchdown from just above the runway at approach speed, flaring as it sinks (as physics-test.js)
  const l = new FlightModel(def, flat);
  l.spawn(airport);
  l.setFlapIndex(def.flapSteps.length - 1); l.flap = 1;
  const v = def.vApproach * 1.1;
  l.pos.y = ELEV + def.gearHeight + 8;
  l.vel.set(0, -1.5, -v);
  l.onGround = false;
  l.setAttitude(0, 0.06, 0);
  l.ctrl.throttle = 0;
  let touched = null;
  run(l, 60, () => {
    l.ctrl.pitch = l.onGround ? 0 : Math.max(-1, Math.min(1, (1.2 + l.verticalSpeed) * -0.8 + 0.2));
    if (l.onGround && !touched) touched = { vs: l.verticalSpeed, v: l.airspeed };
    l.ctrl.brakes = l.onGround;
  });
  if (l.crashed) fails.push(`landing crash: ${l.crashReason}`);
  else if (l.groundSpeed > 0.5) fails.push('did not stop after landing');
  if (touched) info += ` · touchdown ${Math.round(touched.v * KT)} kt`;

  const ok = fails.length === 0;
  if (!ok) { failures++; problems.push(`${id}: ${fails.join('; ')}`); }
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${id.padEnd(13)} ${info}${ok ? '' : '  <-- ' + fails.join('; ')}`);
}
if (problems.length) console.log('\nProblems:\n' + problems.join('\n'));
console.log(failures ? `\n${failures} of ${ids.length} aircraft failed` : `\nall ${ids.length} aircraft fly`);
process.exitCode = failures ? 1 : 0;
