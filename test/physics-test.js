// Headless checks of the flight model: takeoff, cruise, autopilot, stall, gliding, landing.
// Run: npm test
import { Terrain, AIRPORTS } from '../public/js/terrain.js';
import { AIRCRAFT, AIRCRAFT_ORDER } from '../public/js/aircraft.js';
import { FlightModel } from '../public/js/physics.js';
import { Autopilot } from '../public/js/autopilot.js';
import { Weather } from '../public/js/weather.js';

const KT = 1.94384, FT = 3.28084;
let failures = 0;
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures++; };

const t0 = performance.now();
const terrain = new Terrain();
console.log(`terrain built in ${(performance.now() - t0).toFixed(0)} ms`);
let min = Infinity, max = -Infinity;
for (const h of terrain.heights) { min = Math.min(min, h); max = Math.max(max, h); }
console.log(`  heights ${min.toFixed(0)} .. ${max.toFixed(0)} m, thermals: ${terrain.thermals.length}`);
for (const a of AIRPORTS) {
  check(a.elevation > 5, `${a.id} airport elevation ${a.elevation} m`);
  const ends = [-1, 1].map((s) => terrain.heightAt(a.x + a.dir.x * s * a.length / 2, a.z + a.dir.z * s * a.length / 2));
  check(ends.every((e) => Math.abs(e - a.elevation) < 0.01), `${a.id} runway flat`);
}

const DT = 1 / 60;
function run(fm, seconds, fn) { for (let t = 0; t < seconds; t += DT) { fn?.(t); fm.update(DT); if (fm.crashed) break; } }

for (const id of AIRCRAFT_ORDER) {
  const def = AIRCRAFT[id];
  console.log(`\n== ${id} ==`);
  const fm = new FlightModel(def, terrain);
  const ap = new Autopilot();

  if (!def.startInAir) {
    // ---- takeoff ----
    fm.spawn(AIRPORTS[0]);
    const start = fm.pos.clone();
    fm.ctrl.throttle = 1; fm.ctrl.afterburner = false;
    let liftoff = null, t = 0;
    run(fm, 90, (tt) => {
      t = tt;
      fm.ctrl.pitch = fm.airspeed > def.vRotate ? 0.6 : 0;
      if (!liftoff && !fm.onGround) liftoff = { t: tt, v: fm.airspeed, d: fm.pos.distanceTo(start) };
      if (fm.altitudeAGL > 60) { fm.ctrl.pitch = 0.1; if (def.gearRetractable && fm.gearDown) fm.toggleGear(); }
      if (fm.altitudeAGL > 150 && fm.flapIndex > 0) fm.setFlapIndex(0);
    });
    check(!fm.crashed, `no crash during takeoff ${fm.crashReason}`);
    check(liftoff, liftoff ? `liftoff after ${liftoff.t.toFixed(1)} s, ${liftoff.d.toFixed(0)} m, ${(liftoff.v * KT).toFixed(0)} kt` : 'liftoff');
    check(liftoff && liftoff.d < AIRPORTS[0].length - 200, 'liftoff within runway');
    console.log(`  after 90 s: alt ${(fm.altitudeAGL * FT).toFixed(0)} ft AGL, ${(fm.airspeed * KT).toFixed(0)} kt, vs ${(fm.verticalSpeed * 196.85).toFixed(0)} fpm, pitch ${(fm.pitchAngle * 57.3).toFixed(1)}°`);

    // ---- hands-off cruise at 60% throttle ----
    fm.ctrl.pitch = 0; fm.ctrl.throttle = def.cruiseThrottle;
    fm.pos.y += 1500; // clear of the hills while we watch it
    run(fm, 60);
    console.log(`  hands-off ${def.cruiseThrottle * 100}% thr: ${(fm.airspeed * KT).toFixed(0)} kt, vs ${(fm.verticalSpeed * 196.85).toFixed(0)} fpm, alpha ${(fm.alpha * 57.3).toFixed(1)}°, bank ${(fm.bank * 57.3).toFixed(1)}°`);
    check(!fm.crashed, `still flying ${fm.crashReason}`);
  } else {
    fm.spawn(AIRPORTS[0]);
    console.log(`  spawned at ${(fm.altitudeAGL * FT).toFixed(0)} ft AGL`);
  }

  // ---- roll rate ----
  {
    const probe = new FlightModel(def, terrain);
    probe.spawn(AIRPORTS[0], true);
    probe.pos.y += 1500; probe.ctrl.roll = 1;
    let maxRate = 0;
    run(probe, 1.5, () => { maxRate = Math.max(maxRate, probe.rollRate); });
    console.log(`  full-aileron roll rate ${(maxRate * 57.3).toFixed(0)}°/s at ${(probe.airspeed * KT).toFixed(0)} kt`);
  }

  // ---- autopilot hold, then turn & climb ----
  if (fm.altitudeAGL < 300) { fm.pos.y += 600; }
  check(ap.engage(fm), 'autopilot engages');
  ap.setAutoThrottle(true, fm);
  const out = { ...fm.ctrl };
  const step = (n) => run(fm, n, () => { ap.update(fm, DT, out); fm.ctrl.pitch = out.pitch; fm.ctrl.roll = out.roll; fm.ctrl.yaw = out.yaw; if (ap.autoThrottle) fm.ctrl.throttle = out.throttle; });
  step(30);
  console.log(`  AP hold 30 s: alt err ${((fm.pos.y - ap.targetAlt) * FT).toFixed(0)} ft, hdg err ${(fm.heading - ap.targetHeading).toFixed(1)}°, ${(fm.airspeed * KT).toFixed(0)} kt (target ${(ap.targetSpeed * KT).toFixed(0)})`);
  if (def.engine !== 'none') check(Math.abs(fm.pos.y - ap.targetAlt) < 30, 'AP holds altitude');
  const startHdg = ap.targetHeading;
  ap.adjust({ heading: 90, alt: def.engine === 'none' ? 0 : 152.4 });
  step(90);
  const hErr = ((fm.heading - (startHdg + 90) + 540) % 360) - 180;
  console.log(`  AP turn+climb 90 s: hdg err ${hErr.toFixed(1)}°, alt err ${((fm.pos.y - ap.targetAlt) * FT).toFixed(0)} ft, bank ${(fm.bank * 57.3).toFixed(1)}°, ${(fm.airspeed * KT).toFixed(0)} kt`);
  check(Math.abs(hErr) < 3, 'AP turned to new heading');
  if (def.engine !== 'none') check(Math.abs(fm.pos.y - ap.targetAlt) < 30, 'AP reached new altitude');
  check(!fm.crashed, `no crash under autopilot ${fm.crashReason}`);
  ap.disengage();

  // ---- glide performance ----
  if (def.engine === 'none') {
    const g = new FlightModel(def, terrain);
    g.spawn(AIRPORTS[0], true);
    g.pos.x += 8000; g.pos.y += 800; // away from thermals near the field
    for (const th of terrain.thermals) th.strength *= 0; // still air for the measurement
    run(g, 90);
    const y0 = g.pos.y, p0 = g.pos.clone();
    run(g, 60);
    const vs = (g.pos.y - y0) / 60, gs = Math.hypot(g.pos.x - p0.x, g.pos.z - p0.z) / 60;
    const v = g.airspeed;
    console.log(`  hands-off glide: ${(v * KT).toFixed(0)} kt, sink ${vs.toFixed(2)} m/s, L/D ${(gs / -vs).toFixed(1)}`);
    const fresh = new Terrain(); terrain.thermals = fresh.thermals;
    check(-vs > 0.4 && -vs < 1.5, 'glider sink rate is plausible');
    // thermal
    const th = terrain.thermals.at(-1);
    g.pos.set(th.x, terrain.heightAt(th.x, th.z) + 500, th.z);
    console.log(`  air lift in thermal core: ${terrain.liftAt(g.pos.x, g.pos.y, g.pos.z).toFixed(2)} m/s`);
  }

  // ---- stall ----
  {
    const s = new FlightModel(def, terrain);
    s.spawn(AIRPORTS[0], true);
    s.pos.y += 1500; s.ctrl.throttle = 0;
    let stalled = false, maxAlpha = 0, minV = Infinity;
    // slowly bring the stick back, as a pilot entering a stall would
    run(s, 30, (t) => { s.ctrl.pitch = Math.min(1, t / 20); stalled ||= s.stall; maxAlpha = Math.max(maxAlpha, s.alpha); minV = Math.min(minV, s.airspeed); });
    console.log(`  full-back stick idle: max alpha ${(maxAlpha * 57.3).toFixed(1)}° (stall ${(def.stallAlpha * 57.3).toFixed(1)}°), min speed ${(minV * KT).toFixed(0)} kt`);
    check(stalled, 'stall warning triggers');
    // recovery
    s.ctrl.pitch = 0; s.ctrl.throttle = 1;
    run(s, 15);
    check(!s.stall, 'recovers from stall with stick neutral');
  }

  // ---- landing ----
  {
    const l = new FlightModel(def, terrain);
    l.spawn(AIRPORTS[0]);
    const a = AIRPORTS[0];
    l.setFlapIndex(def.flapSteps.length - 1); l.flap = 1;
    const v = def.vApproach * 1.1;
    l.pos.y = a.elevation + def.gearHeight + 8;
    l.vel.set(a.dir.x * v, -1.5, a.dir.z * v);
    l.onGround = false;
    l.setAttitude(a.heading, 0.06, 0);
    l.ctrl.throttle = 0;
    let touched = null;
    run(l, 60, () => {
      // simple flare: pull as we get close
      l.ctrl.pitch = l.onGround ? 0 : clamp01((1.2 + l.verticalSpeed) * -0.8 + 0.2);
      if (l.onGround && !touched) touched = { vs: l.verticalSpeed, v: l.airspeed };
      l.ctrl.brakes = l.onGround;
    });
    check(!l.crashed, `landing without crash ${l.crashReason}`);
    check(l.groundSpeed < 0.5, `stopped on the ground (${l.groundSpeed.toFixed(1)} m/s)`);
  }
}
function clamp01(x) { return Math.max(-1, Math.min(1, x)); }

// ---- every powered aircraft must get off both runways and climb clear ----
console.log('\n== takeoff from every runway ==');
for (const id of AIRCRAFT_ORDER.filter((x) => !AIRCRAFT[x].startInAir)) {
  const def = AIRCRAFT[id];
  for (const a of AIRPORTS) {
    const fm = new FlightModel(def, terrain);
    fm.spawn(a);
    const start = fm.pos.clone();
    let lift = null;
    fm.ctrl.throttle = 1;
    run(fm, 70, () => {
      fm.ctrl.pitch = fm.airspeed > def.vRotate ? 0.6 : 0;
      if (fm.altitudeAGL > 60) fm.ctrl.pitch = 0.15;
      if (!lift && !fm.onGround) lift = fm.pos.distanceTo(start);
    });
    const left = a.length - 70; // runway ahead of the start spot
    check(!fm.crashed && lift !== null && lift < left, `${id} @ ${a.id}: airborne after ${lift ? Math.round(lift) : '-'} m of ${left} m ${fm.crashReason}`);
  }
}

// ---- every in-air start must have room to fly hands-off toward the runway ----
console.log('\n== in-air starts ==');
for (const id of AIRCRAFT_ORDER) {
  for (const a of AIRPORTS) {
    const fm = new FlightModel(AIRCRAFT[id], terrain);
    fm.spawn(a, true);
    let minAgl = Infinity;
    run(fm, 45, () => { minAgl = Math.min(minAgl, fm.altitudeAGL); });
    check(!fm.crashed && minAgl > 120, `${id} @ ${a.id}: min ${Math.round(minAgl * FT)} ft AGL over 45 s ${fm.crashReason}`);
  }
}

// ---- wind and turbulence: crosswind takeoff from the north runway, then autopilot ----
console.log('\n== wind and turbulence ==');
for (const id of AIRCRAFT_ORDER.filter((x) => !AIRCRAFT[x].startInAir)) {
  const def = AIRCRAFT[id];
  const fm = new FlightModel(def, terrain);
  const w = new Weather(terrain);
  fm.spawn(AIRPORTS[1]);
  fm.ctrl.throttle = 1;
  let maxTurb = 0;
  const windy = (fn) => (t) => { w.update(DT, fm); fm.wind.copy(w.wind); maxTurb = Math.max(maxTurb, w.turbulence); fn?.(t); };
  run(fm, 60, windy(() => {
    fm.ctrl.pitch = fm.airspeed > def.vRotate ? 0.6 : 0;
    if (fm.altitudeAGL > 60) fm.ctrl.pitch = 0.15;
    fm.ctrl.roll = -fm.bank * 1.5; // keep wings level against the bumps
  }));
  check(!fm.crashed, `${id}: crosswind takeoff (wind ${Math.round(w.dirFrom)}° ${(w.speed * KT).toFixed(0)} kt) ${fm.crashReason}`);
  fm.pos.y += 600;
  const ap = new Autopilot();
  ap.engage(fm); ap.setAutoThrottle(true, fm);
  const out = { ...fm.ctrl };
  let maxErr = 0;
  run(fm, 90, windy((t) => {
    ap.update(fm, DT, out); fm.ctrl.pitch = out.pitch; fm.ctrl.roll = out.roll; fm.ctrl.yaw = out.yaw; fm.ctrl.throttle = out.throttle;
    if (t > 20) maxErr = Math.max(maxErr, Math.abs(fm.pos.y - ap.targetAlt));
  }));
  check(!fm.crashed && maxErr < 45, `${id}: autopilot in turbulence holds altitude within ${(maxErr * FT).toFixed(0)} ft (turbulence up to ${maxTurb.toFixed(2)} m/s) ${fm.crashReason}`);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exitCode = failures ? 1 : 0;
