// Simulator entry point: scene, game loop, input (phone + keyboard), cameras, menu, telemetry.
import * as THREE from 'three';
import { Terrain, AIRPORTS, SEA_LEVEL } from './terrain.js';
import { AIRCRAFT, AIRCRAFT_ORDER } from './aircraft.js';
import { FlightModel, airDensity } from './physics.js';
import { Autopilot } from './autopilot.js';
import { buildAircraftModel, animateModel } from './models.js';
import { buildWorld } from './world.js';
import { Hud } from './hud.js';
import { SoundEngine } from './audio.js';
import { Connection } from './net.js';
import { Peers } from './peers.js';
import { Weapons, PEER_KILL_DAMAGE } from './weapons.js';
import { Weather } from './weather.js';
import { Cockpit } from './cockpit.js';
import { Trail } from './trails.js';

const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const KT = 1.94384, FT = 3.28084;
const CAMERAS = [
  { id: 'chase', label: 'מצלמה: מאחור' },
  { id: 'cockpit', label: 'מצלמה: תא טייס' },
  { id: 'flyby', label: 'מצלמה: חיצונית' },
];

// ---------- scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
const quality = { ratio: Math.min(window.devicePixelRatio, 2), frames: 0, time: 0 };
renderer.setPixelRatio(quality.ratio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.domElement.id = 'view';
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.3, 400000);
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const terrain = new Terrain();
const world = buildWorld(scene, terrain, renderer);
const weather = new Weather(terrain);
const hud = new Hud(world.minimap);
const sound = new SoundEngine();
const peers = new Peers(scene, (pos, id, name) => {
  weapons.fx.explosion(pos, 10);
  sound.boom(0.7);
  // credit the kill if we hit this player in the last few seconds
  if (recentHits.get(id) > performance.now() - 4000) { weapons.kills++; flash(`🏆 הפלת את ${name}!`); }
});
const recentHits = new Map(); // peer id -> time of our last hit on them
let myId = null;              // this screen's id in the shared world (sent by the server)
let damage = 0, pendingKill = null;
const weapons = new Weapons(scene, terrain, {
  sendFx: (m) => conn.send({ type: 'fx', ...m }),
  sendHit: (target, weapon, dmg) => {
    conn.send({ type: 'hit', target, weapon, dmg, by: pilotName() });
    const now = performance.now();
    if (!(recentHits.get(target) > now - 600)) flash(`🎯 פגעת ב-${peers.map.get(target)?.name || 'מטוס'}`);
    recentHits.set(target, now);
  },
  message: (t) => flash(t),
  sound,
});
let flashTimer = null;
function flash(text) {
  const el = document.getElementById('hit-msg');
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => el.classList.remove('on'), 2500);
}
$('loading').remove();

// ---------- state ----------
let state = 'menu';             // 'menu' | 'flying' | 'crashed'
let flightActive = false;       // a flight exists that can be resumed
let selectedId = 'trainer';
let selectedStart = 'main';
let fm = null, model = null, cockpit = null;
const ap = new Autopilot();
const apOut = { pitch: 0, roll: 0, yaw: 0, throttle: 0 };
let camIndex = 0;
const pilot = { pitch: 0, roll: 0, yaw: 0, throttle: 0, brakes: false, afterburner: false };
const phone = { connected: false, input: null, lastInput: 0 };

// ---------- aircraft setup ----------
function setModel(id, withCockpit = false) {
  if (model) scene.remove(model.root);
  model = buildAircraftModel(id);
  scene.add(model.root);
  cockpit = withCockpit ? new Cockpit(AIRCRAFT[id], model) : null;
}

// vapor from the wingtips in hard turns, contrails behind jets up high
const vapor = [0, 1].map(() => new Trail(scene, { width: 0.3, life: 0.9, opacity: 0.5, max: 90 }));
const contrails = [0, 1].map(() => new Trail(scene, { width: 1.5, grow: 2.2, life: 14, opacity: 0.65, max: 220, minStep: 30 }));
function clearTrails() { for (const t of [...vapor, ...contrails]) t.clear(); }

function airportFor(start) { return start === 'north' ? AIRPORTS[1] : AIRPORTS[0]; }

function startFlight() {
  const def = AIRCRAFT[selectedId];
  setModel(selectedId, true);
  clearTrails();
  fm = new FlightModel(def, terrain);
  const airport = airportFor(selectedStart);
  fm.spawn(airport, selectedStart === 'air');
  // Shared world: if another player is sitting on the start spot, start a little further on.
  for (let k = 0; k < 6; k++) {
    const taken = peers.list().some((o) => Math.hypot(o.x - fm.pos.x, o.z - fm.pos.z) < 70);
    if (!taken) break;
    if (fm.onGround) { fm.pos.x += airport.dir.x * 110; fm.pos.z += airport.dir.z * 110; }
    else { fm.pos.x += airport.dir.z * 250; fm.pos.z -= airport.dir.x * 250; }
  }
  ap.disengage();
  pilot.throttle = fm.ctrl.throttle;
  pilot.afterburner = false;
  explosion.clear();
  weapons.setAircraft(fm, model);
  damage = 0; pendingKill = null;
  flybyPos = null;
  camSmooth.copy(fm.quat);
  flightTime = 0;
  state = 'flying';
  flightActive = true;
  sound.start();
  showScreen();
  sendState(true);
}

function showScreen() {
  $('menu').classList.toggle('hidden', state !== 'menu');
  $('hud').classList.toggle('hidden', state === 'menu');
  $('crash').classList.toggle('hidden', state !== 'crashed');
  $('btn-resume').classList.toggle('hidden', !flightActive || !fm || fm.crashed);
}

function openMenu() {
  conn.send({ type: 'pos', gone: true }); // leave the shared world while in the menu
  weapons.armed = false; weapons.setArmed(false);
  state = 'menu';
  previewDirty = true;
  showScreen();
  sendState(true);
}

function resume() {
  if (!flightActive || !fm) return;
  state = fm.crashed ? 'crashed' : 'flying';
  setModel(fm.def.id, true);
  model.root.visible = !fm.crashed;
  weapons.armed = !!fm.def.weapons; weapons.model = model;
  weapons.setArmed(weapons.armed); weapons.updateRails();
  sound.start();
  showScreen();
  sendState(true);
}

// ---------- menu ----------
function buildMenu() {
  const list = $('aircraft-list');
  const dots = (n) => '●'.repeat(n) + '○'.repeat(5 - n);
  for (const id of AIRCRAFT_ORDER) {
    const d = AIRCRAFT[id];
    const b = document.createElement('button');
    b.className = 'ac-card';
    b.dataset.id = id;
    b.innerHTML = `<b>${d.name}</b><span class="tag">${d.tagline}</span><p>${d.description}</p>
      <div class="stats"><span>מהירות</span><span class="dots">${dots(d.stats.speed)}</span>
      <span>זריזות</span><span class="dots">${dots(d.stats.agility)}</span>
      <span>קלות הטסה</span><span class="dots">${dots(d.stats.ease)}</span></div>`;
    b.onclick = () => selectAircraft(id);
    list.appendChild(b);
  }
  for (const b of $('start-list').querySelectorAll('button')) b.onclick = () => selectStart(b.dataset.start);
  nameInput().value = localStorage.getItem('pilotName') || '';
  nameInput().placeholder = pilotName();
  nameInput().addEventListener('input', () => localStorage.setItem('pilotName', nameInput().value.trim()));
  nameInput().addEventListener('keydown', (e) => e.stopPropagation()); // typing a name is not flying
  $('btn-start').onclick = startFlight;
  $('btn-resume').onclick = resume;
  $('btn-retry').onclick = startFlight;
  $('btn-menu').onclick = openMenu;
  selectAircraft(selectedId);
}

function selectAircraft(id) {
  if (!AIRCRAFT[id]) return;
  selectedId = id;
  for (const b of document.querySelectorAll('.ac-card')) b.classList.toggle('on', b.dataset.id === id);
  const def = AIRCRAFT[id];
  for (const b of $('start-list').querySelectorAll('button')) b.disabled = !!def.startInAir && b.dataset.start !== 'air';
  if (def.startInAir) selectedStart = 'air';
  selectStart(selectedStart);
  previewDirty = true;
  sendState(true);
}

function selectStart(s) {
  if (AIRCRAFT[selectedId].startInAir) s = 'air';
  selectedStart = s;
  for (const b of $('start-list').querySelectorAll('button')) b.classList.toggle('on', b.dataset.start === s);
  $('start-note').textContent = AIRCRAFT[selectedId].startInAir
    ? 'לדאון אין מנוע, לכן הוא מתחיל באוויר מעל השדה הראשי.'
    : s === 'air' ? 'תתחיל באוויר כ-7 ק"מ לפני המסלול, מכוון אליו. הורד גלגלים ודשים לפני הנחיתה.' : '';
  sendState(true);
}

// Menu background: the selected aircraft parked on the runway, slowly circled by the camera.
let previewDirty = true;
let previewFm = null;
function updatePreview(t) {
  if (previewDirty) {
    previewDirty = false;
    setModel(selectedId);
    previewFm = new FlightModel(AIRCRAFT[selectedId], terrain);
    previewFm.spawn(AIRPORTS[0], false);
    previewFm.pos.addScaledVector(new THREE.Vector3(AIRPORTS[0].dir.x, 0, AIRPORTS[0].dir.z), 250);
  }
  const p = previewFm.pos;
  model.root.position.copy(p);
  model.root.quaternion.copy(previewFm.quat);
  animateModel(model, previewFm, 0.016, false);
  const span = previewFm.def.wingSpan;
  const r = span * 1.5 + 8, a = t * 0.15;
  camera.position.set(p.x + Math.cos(a) * r, p.y + span * 0.25 + 1.5, p.z + Math.sin(a) * r);
  camera.up.set(0, 1, 0);
  camera.lookAt(p.x, p.y + 0.5, p.z);
  camera.fov = 50; camera.updateProjectionMatrix();
}

async function loadPhoneInfo() {
  try {
    const info = await (await fetch(`/api/info?room=${room}`)).json();
    if (info.qr) $('qr').src = info.qr; else $('qr').classList.add('hidden');
    $('phone-url').textContent = info.urls[0] || 'לא נמצאה רשת מקומית: חבר את המחשב ל-WiFi';
    if (info.urls.length > 1) $('phone-url').title = 'כתובות נוספות: ' + info.urls.slice(1).join('  ');
    $('room-code').textContent = room;
    $('share-box').classList.toggle('hidden', !info.shareUrl);
    if (info.shareUrl) $('share-url').textContent = info.shareUrl;
    // through the public link the certificate is valid, so there is no warning to explain
    const viaTunnel = !!info.shareUrl && info.urls[0].startsWith(info.shareUrl);
    $('cert-step').classList.toggle('hidden', viaTunnel);
    $('wifi-step').classList.toggle('hidden', viaTunnel); // the public link works from any network
  } catch {
    $('phone-url').textContent = 'השרת לא זמין';
  }
}

let phoneStatusKey = '';
function setPhoneStatus() {
  const active = phone.connected && performance.now() - phone.lastInput < 1500;
  const key = `${phone.connected}${active}`;
  if (key === phoneStatusKey) return;
  phoneStatusKey = key;
  const el = $('phone-status');
  el.textContent = !phone.connected ? 'ממתין לטלפון…' : active ? '✅ הטלפון מחובר ושולט' : '📱 הטלפון מחובר. לחץ "התחל" בטלפון כדי להפעיל את החיישנים.';
  el.classList.toggle('ok', phone.connected);
  hud.setPhone(phone.connected, active);
}

// ---------- shared world ----------
const nameInput = () => document.getElementById('pilot-name');
function pilotName() { return (localStorage.getItem('pilotName') || '').trim() || `טייס ${room}`; }
let lastPosSent = 0;
function broadcastPosition() {
  const now = performance.now();
  if (now - lastPosSent < 100) return;
  lastPosSent = now;
  const r = (x, n = 1) => Math.round(x * 10 ** n) / 10 ** n;
  conn.send({
    type: 'pos', name: pilotName().slice(0, 20), ac: fm.def.id,
    p: [r(fm.pos.x), r(fm.pos.y, 2), r(fm.pos.z)],
    q: [r(fm.quat.x, 4), r(fm.quat.y, 4), r(fm.quat.z, 4), r(fm.quat.w, 4)],
    v: [r(fm.vel.x), r(fm.vel.y), r(fm.vel.z)], h: Math.round(fm.heading),
    s: [fm.elev, fm.ail, fm.rud, fm.flap, fm.gear, fm.spoolPos, fm.abPos, fm.speedBrake].map((x) => r(x, 2)),
    crashed: fm.crashed, gun: weapons.firing,
  });
}

// ---------- weapons display ----------
const _proj = new THREE.Vector3();
function toScreen(pos) {
  _proj.copy(pos).project(camera);
  if (_proj.z > 1) return null;
  return { x: ((_proj.x + 1) / 2) * window.innerWidth, y: ((1 - _proj.y) / 2) * window.innerHeight };
}
function updateWeaponHud() {
  const armed = weapons.armed && !fm.crashed;
  $('weap-col').classList.toggle('hidden', !weapons.armed);
  if (weapons.armed) {
    $('w-gun').textContent = weapons.gunAmmo;
    $('w-msl').textContent = weapons.missileCount;
    $('w-kills').textContent = weapons.kills;
    $('w-dmg').textContent = `${Math.round((damage / PEER_KILL_DAMAGE) * 100)}%`;
  }
  // aiming cross where the cannon points, and a box around the locked target
  const cross = $('gun-cross'), box = $('lock-box');
  const aim = armed && CAMERAS[camIndex].id !== 'flyby' ? toScreen(_v.set(0, 0, -600).applyQuaternion(fm.quat).add(fm.pos)) : null;
  cross.style.display = aim ? 'block' : 'none';
  if (aim) { cross.style.left = `${aim.x}px`; cross.style.top = `${aim.y}px`; }
  const lk = armed && weapons.lock ? toScreen(weapons.lock.pos) : null;
  box.style.display = lk ? 'block' : 'none';
  if (lk) {
    box.style.left = `${lk.x}px`; box.style.top = `${lk.y}px`;
    box.dataset.label = `${weapons.lock.name} · ${(weapons.lock.dist / 1000).toFixed(1)} ק"מ`;
  }
}

// ---------- network ----------
// Pairing code for this screen; kept for the tab's lifetime so a reload keeps the phone paired.
const room = sessionStorage.getItem('room') || String(Math.floor(1000 + Math.random() * 9000));
sessionStorage.setItem('room', room);
const conn = new Connection('sim', room, onMessage, () => {});
function onMessage(msg) {
  if (msg.type === 'peer') { peers.receive(msg); return; }
  if (msg.type === 'welcome') { myId = msg.id; return; }
  if (msg.type === 'fx') { if (msg.kind === 'missile') weapons.remoteMissile(msg, myId, peers); return; }
  if (msg.type === 'hit') {
    if (!fm || fm.crashed || state !== 'flying') return;
    damage += msg.dmg;
    if (damage >= PEER_KILL_DAMAGE) pendingKill = `הופלת על ידי ${msg.by} (${msg.weapon === 'missile' ? 'טיל' : 'תותח'})`;
    else flash(`⚠ נפגעת! נזק ${Math.round((damage / PEER_KILL_DAMAGE) * 100)}%`);
    return;
  }
  if (msg.type === 'peer-leave') { peers.remove(msg.id); return; }
  if (msg.type === 'status') { phone.connected = msg.phones > 0; setPhoneStatus(); if (phone.connected) sendState(true); return; }
  if (msg.type === 'input') {
    phone.input = msg;
    phone.lastInput = performance.now();
    // the phone only includes `throttle` when the pilot moved the slider
    if (typeof msg.throttle === 'number') {
      pilot.throttle = clamp(msg.throttle, 0, 1);
      if (ap.autoThrottle) ap.autoThrottle = false;
    }
    return;
  }
  if (msg.type === 'cmd') command(msg.name, msg);
}

function command(name, msg = {}) {
  if (name === 'select') { if (msg.aircraft) selectAircraft(msg.aircraft); if (msg.start) selectStart(msg.start); return; }
  if (name === 'start') { startFlight(); return; }
  if (name === 'menu') { if (state !== 'menu') openMenu(); return; }
  if (name === 'resume') { resume(); return; }
  if (name === 'reset') { startFlight(); return; }
  if (name === 'camera') { camIndex = (camIndex + 1) % CAMERAS.length; flybyPos = null; sendState(true); return; }
  if (!fm || state !== 'flying') return;
  switch (name) {
    case 'gear': fm.toggleGear(); break;
    case 'flapsDown': fm.flapsDown(); break;
    case 'flapsUp': fm.flapsUp(); break;
    case 'ab': pilot.afterburner = !pilot.afterburner; break;
    case 'missile': if (!weapons.fireMissile(fm) && weapons.armed) flash('אין טילים'); break;
    case 'ap': if (ap.engaged) ap.disengage(); else ap.engage(fm); break;
    case 'at':
      if (!ap.engaged && !ap.autoThrottle && !ap.engage(fm)) break; // auto-throttle runs with the autopilot
      ap.setAutoThrottle(!ap.autoThrottle, fm);
      break;
    case 'apHdg': ap.adjust({ heading: Number(msg.delta) || 0 }); break;
    case 'apAlt': ap.adjust({ alt: (Number(msg.delta) || 0) / FT }); break;
    case 'apSpd': ap.adjust({ speed: (Number(msg.delta) || 0) / KT }); break;
  }
  sendState(true);
}

let lastSent = 0;
function sendState(force = false) {
  const now = performance.now();
  if (!force && now - lastSent < 100) return;
  lastSent = now;
  if (!phone.connected) return;
  const base = { type: 'state', screen: state, selected: selectedId, start: selectedStart, canResume: flightActive && !!fm && !fm.crashed, cam: CAMERAS[camIndex].label };
  if (!fm || state === 'menu') { conn.send(base); return; }
  const d = fm.def;
  conn.send({
    ...base,
    ac: d.id, acName: d.name,
    ias: Math.round(ias(fm) * KT), alt: Math.round(fm.pos.y * FT), agl: Math.round(Math.max(0, fm.altitudeAGL) * FT),
    vs: Math.round(fm.verticalSpeed * 196.85), hdg: Math.round(fm.heading) % 360,
    thr: fm.ctrl.throttle, engine: d.engine, hasAB: !!d.thrustAB, ab: pilot.afterburner,
    flaps: d.flapLabels[fm.flapIndex], flapIndex: fm.flapIndex, flapCount: d.flapSteps.length,
    gearRetractable: d.gearRetractable, gear: fm.gearDown ? (fm.gear > 0.99 ? 'down' : 'moving') : (fm.gear < 0.01 ? 'up' : 'moving'),
    onGround: fm.onGround, stall: fm.stall, pullUp: warnings.pullUp, gearWarn: warnings.gear,
    crashed: fm.crashed, crashReason: fm.crashReason,
    armed: weapons.armed, gunAmmo: weapons.gunAmmo, missiles: weapons.missileCount, locked: !!weapons.lock, kills: weapons.kills,
    ap: { on: ap.engaged, at: ap.autoThrottle, hdg: Math.round(ap.targetHeading) % 360, alt: Math.round(ap.targetAlt * FT), spd: Math.round(ap.targetSpeed * KT) },
  });
}

// ---------- keyboard ----------
const keys = new Set();
window.addEventListener('keydown', (e) => {
  if (e.repeat) { if (['KeyR', 'KeyF'].includes(e.code)) e.preventDefault(); return; }
  keys.add(e.code);
  if (state === 'menu') {
    if (e.code === 'Enter') startFlight();
    if (e.code === 'Escape' && flightActive) resume();
    return;
  }
  sound.start();
  switch (e.code) {
    case 'KeyG': command('gear'); break;
    case 'KeyV': case 'BracketRight': command('flapsDown'); break;
    case 'KeyB': case 'BracketLeft': command('flapsUp'); break;
    case 'KeyC': command('camera'); break;
    case 'KeyP': command('ap'); break;
    case 'KeyT': command('at'); break;
    case 'KeyX': command('ab'); break;
    case 'ShiftLeft': case 'ShiftRight': command('missile'); break;
    case 'KeyM': sound.setMuted(!sound.muted); break;
    case 'Escape': openMenu(); break;
    case 'Enter': if (state === 'crashed') startFlight(); break;
    case 'Space': e.preventDefault(); break;
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());
const kb = { pitch: 0, roll: 0, yaw: 0 };
function keyAxis(neg, pos) { return (keys.has(pos[0]) || keys.has(pos[1]) ? 1 : 0) - (keys.has(neg[0]) || keys.has(neg[1]) ? 1 : 0); }

// ---------- mouse look ----------
const look = { yaw: 0, pitch: 0, dragging: false, lx: 0, ly: 0 };
renderer.domElement.addEventListener('pointerdown', (e) => { look.dragging = true; look.lx = e.clientX; look.ly = e.clientY; sound.start(); });
window.addEventListener('pointerup', () => { look.dragging = false; });
window.addEventListener('pointermove', (e) => {
  if (!look.dragging) return;
  look.yaw -= (e.clientX - look.lx) * 0.005;
  look.pitch = clamp(look.pitch - (e.clientY - look.ly) * 0.004, -1.2, 1.2);
  look.lx = e.clientX; look.ly = e.clientY;
});

function gatherInput(dt) {
  const kp = keyAxis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']);   // S / down = pull (nose up)
  const kr = keyAxis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']);
  const ky = keyAxis(['KeyQ', 'KeyQ'], ['KeyE', 'KeyE']);
  const follow = (v, target, rate) => v + clamp(target - v, -rate * dt, rate * dt);
  kb.pitch = follow(kb.pitch, kp, kp ? 2.5 : 4);
  kb.roll = follow(kb.roll, kr, kr ? 3 : 5);
  kb.yaw = follow(kb.yaw, ky, 3);
  const keyActive = kp || kr || ky;
  const phoneFresh = phone.input && performance.now() - phone.lastInput < 1000;

  if (keys.has('KeyR') || keys.has('Equal') || keys.has('NumpadAdd')) pilot.throttle = clamp(pilot.throttle + dt * 0.5, 0, 1);
  if (keys.has('KeyF') || keys.has('Minus') || keys.has('NumpadSubtract')) pilot.throttle = clamp(pilot.throttle - dt * 0.5, 0, 1);

  if (phoneFresh && !keyActive) {
    pilot.pitch = clamp(phone.input.pitch || 0, -1, 1);
    pilot.roll = clamp(phone.input.roll || 0, -1, 1);
    pilot.yaw = clamp((phone.input.yaw || 0) + kb.yaw, -1, 1);
  } else {
    pilot.pitch = kb.pitch; pilot.roll = kb.roll; pilot.yaw = kb.yaw;
  }
  pilot.brakes = keys.has('Space') || (phoneFresh && !!phone.input.brakes);
  if (keyActive && ap.engaged && (kp || kr)) ap.disengage();
}

// ---------- warnings ----------
const warnings = { pullUp: false, gear: false, t: 0 };
const _p = new THREE.Vector3();
function updateWarnings(dt) {
  warnings.t -= dt;
  if (warnings.t > 0) return;
  warnings.t = 0.25;
  const d = fm.def;
  const landingConfig = (fm.gearDown || !d.gearRetractable) && fm.flap > 0.2 && fm.airspeed < d.vApproach * 1.7;
  let pull = false;
  if (!fm.onGround && !fm.crashed && !landingConfig) {
    for (const t of [2, 4, 7]) {
      _p.copy(fm.pos).addScaledVector(fm.vel, t);
      const g = Math.max(SEA_LEVEL, terrain.heightAt(_p.x, _p.z));
      if (_p.y < g + 15) { pull = true; break; }
    }
  }
  warnings.pullUp = pull;
  warnings.gear = d.gearRetractable && fm.gear < 0.99 && !fm.onGround && fm.altitudeAGL < 120 && fm.verticalSpeed < 0 && fm.airspeed < d.vApproach * 1.5;
}

const ias = (f) => f.airspeed * Math.sqrt(airDensity(f.pos.y) / 1.225);

function hintText() {
  const d = fm.def;
  if (fm.crashed) return '';
  if (ap.engaged) return 'טייס אוטומטי פעיל. כדי לטוס ידנית כבה אותו (P או בטלפון).';
  if (fm.onGround) {
    if (fm.groundSpeed < 1 && pilot.throttle < 0.15) return d.engine === 'none' ? '' : 'הגבר מצערת כדי להתחיל לנסוע (בטלפון: גרור את המצערת למעלה, במקלדת: R)';
    if (ias(fm) > d.vRotate * 0.92 && pilot.throttle > 0.5) return 'משוך עכשיו! הטה את החלק העליון של הטלפון לכיוונך';
    if (ias(fm) > 2 && pilot.throttle > 0.5) return `האץ עד ${Math.round(d.vRotate * KT)} קשר ואז משוך`;
  }
  if (weapons.armed && !fm.onGround && weapons.kills === 0 && flightTime < 90 && fm.altitudeAGL > 100) return 'מטרות כתומות מסומנות במפה. תותח: Z או "תותח" בטלפון. טיל: Shift או "טיל", כשהמטרה במסגרת אדומה';
  if (d.engine === 'none' && flightTime < 25) return 'מתחת לעננים יש זרם עולה. הקף אותו בסיבובים כדי לטפס (הנקודות הלבנות במפה).';
  if (!fm.onGround && flightTime < 40 && fm.altitudeAGL > 30 && fm.altitudeAGL < 150 && d.gearRetractable && fm.gearDown && fm.verticalSpeed > 2) return 'המראה מוצלחת! אסוף גלגלים (G) ודשים (B)';
  return '';
}

// ---------- cameras ----------
const camSmooth = new THREE.Quaternion();
let flybyPos = null;
let flightTime = 0;
const _e = new THREE.Euler(0, 0, 0, 'YXZ'), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3();
const _look = new THREE.Quaternion(), _lookEuler = new THREE.Euler(0, 0, 0, 'YXZ');

function updateCamera(dt) {
  const mode = CAMERAS[camIndex].id;
  const def = fm.def;
  if (!look.dragging) { look.yaw *= Math.exp(-dt * 1.5); look.pitch *= Math.exp(-dt * 1.5); }
  _lookEuler.set(look.pitch, look.yaw, 0, 'YXZ');
  _look.setFromEuler(_lookEuler);

  const sh = shakeOffset(dt);
  camera.near = mode === 'cockpit' ? 0.05 : 0.3;
  if (mode === 'cockpit') {
    const [x, y, z] = def.camera.cockpit;
    camera.position.set(x + sh.x, y + sh.y, z).applyQuaternion(fm.quat).add(fm.pos);
    _q.setFromEuler(_e.set(-0.06, 0, 0, 'YXZ'));
    camera.quaternion.copy(fm.quat).multiply(_look).multiply(_q);
    camera.fov = 70;
  } else if (mode === 'chase') {
    camSmooth.slerp(fm.quat, 1 - Math.exp(-dt * 4));
    _e.setFromQuaternion(camSmooth, 'YXZ');
    // follow heading and pitch, but only part of the bank so the horizon stays readable
    _q.setFromEuler(_e.set(_e.x * 0.8, _e.y, _e.z * 0.35, 'YXZ')).multiply(_look);
    _v.set(0, def.camera.height, def.camera.chase).applyQuaternion(_q).add(fm.pos);
    const ground = Math.max(SEA_LEVEL, terrain.heightAt(_v.x, _v.z)) + 1.2;
    if (_v.y < ground) _v.y = ground;
    camera.position.copy(_v);
    _v2.set(0, def.camera.height * 0.35, -def.camera.chase * 0.4).applyQuaternion(_q).add(fm.pos);
    camera.up.set(0, 1, 0).applyQuaternion(_q);
    camera.lookAt(_v2);
    camera.rotateX(sh.y * 0.8); camera.rotateY(sh.x * 0.8);
    camera.fov = 62;
  } else {
    const dist = flybyPos ? flybyPos.distanceTo(fm.pos) : Infinity;
    if (!flybyPos || dist > Math.max(500, def.wingSpan * 25)) {
      const ahead = fm.vel.lengthSq() > 4 ? _v.copy(fm.vel).normalize() : _v.set(0, 0, -1).applyQuaternion(fm.quat);
      const side = _v2.set(-ahead.z, 0, ahead.x).normalize();
      const lead = clamp(fm.vel.length() * 5, def.wingSpan * 4, 450);
      flybyPos = fm.pos.clone().addScaledVector(ahead, lead).addScaledVector(side, def.wingSpan * 2.5 + 15);
      flybyPos.y += 4 + def.wingSpan * 0.3;
      const ground = Math.max(SEA_LEVEL, terrain.heightAt(flybyPos.x, flybyPos.z)) + 2;
      if (flybyPos.y < ground) flybyPos.y = ground;
    }
    camera.position.copy(flybyPos);
    camera.up.set(0, 1, 0);
    camera.lookAt(fm.pos);
    const d2 = camera.position.distanceTo(fm.pos);
    camera.fov = clamp((2 * Math.atan((def.wingSpan * 1.6) / Math.max(1, d2)) * 180) / Math.PI, 8, 60);
  }
  camera.updateProjectionMatrix();
}

// Camera shake: runway bumps, rougher on grass, turbulence, stall buffet, the thump of a
// touchdown, and the head sagging a little under G.
const shake = { t: 0, impulse: 0, g: 0, v: new THREE.Vector3() };
function shakeOffset(dt) {
  shake.t += dt;
  let amp = 0;
  if (!fm.crashed) {
    if (fm.onGround) amp += Math.min(1, fm.groundSpeed / 35) * (fm.onRunway ? 0.005 : 0.022);
    else amp += weather.turbulence * 0.0035;
    if (!fm.onGround && fm.alpha > fm.stallAngle - 0.05) amp += 0.01 * Math.min(1, fm.airspeed / 20);
  }
  shake.impulse *= Math.exp(-dt * 7);
  amp += shake.impulse;
  const t = shake.t;
  shake.g += ((fm.onGround || fm.crashed ? 0 : clamp(fm.gLoad - 1, -2, 7)) - shake.g) * Math.min(1, dt * 3);
  return shake.v.set(
    amp * (Math.sin(t * 37.1) * 0.6 + Math.sin(t * 23.3 + 1) * 0.4),
    amp * (Math.sin(t * 41.7 + 2) * 0.6 + Math.sin(t * 29.9) * 0.4) - shake.g * 0.01,
    0,
  );
}

// ---------- tire smoke, dust, trails ----------
const _w = new THREE.Vector3();
function wheelPoints() {
  const gears = model.parts.gears.map((g) => g.group.position).filter((p) => Math.abs(p.x) > 0.1);
  const pts = gears.length ? gears : model.parts.gears.map((g) => g.group.position);
  return pts.map((p) => new THREE.Vector3(p.x, -fm.def.gearHeight + 0.2, p.z).applyQuaternion(fm.quat).add(fm.pos));
}
function touchdown(sink) {
  shake.impulse = Math.min(0.06, 0.008 + sink * 0.012);
  if (fm.groundSpeed < 15) return;
  sound.screech(Math.min(1, 0.3 + sink * 0.3));
  const drift = fm.vel.clone().multiplyScalar(0.25);
  for (const p of wheelPoints()) {
    for (let i = 0; i < 4; i++) {
      weapons.fx.add(p, { color: 0xd8d8d8, opacity: 0.55, size: 0.6 + fm.def.gearHeight * 0.25, grow: 5, life: 1.8 + Math.random(), vel: drift.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2, 1 + Math.random(), (Math.random() - 0.5) * 2)) });
    }
  }
}
let dustTimer = 0;
function groundEffects(dt) {
  dustTimer -= dt;
  if (!fm.onGround || fm.crashed || fm.onRunway || fm.groundSpeed < 6 || dustTimer > 0) return;
  dustTimer = 0.07;
  for (const p of wheelPoints()) weapons.fx.add(p, { color: 0x9c8a6a, opacity: 0.45, size: 0.8, grow: 4, life: 1.6, vel: new THREE.Vector3(0, 1.2, 0) });
}
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
function updateTrails(dt) {
  const tips = model.parts.lights.filter((l) => l.kind === 'strobe').map((l) => l.sprite.position);
  const vaporOn = fm.crashed ? 0 : smoothstep(3.2, 6, fm.gLoad) * smoothstep(60, 120, fm.airspeed);
  vapor.forEach((t, i) => {
    if (tips[i]) t.push(_w.copy(tips[i]).applyQuaternion(fm.quat).add(fm.pos), vaporOn, dt);
    t.update(camera);
  });
  const ex = model.parts.exhausts;
  const conOn = fm.crashed || fm.def.engine !== 'jet' ? 0 : smoothstep(6500, 8000, fm.pos.y) * (0.5 + 0.5 * fm.spoolPos);
  contrails.forEach((t, i) => {
    if (ex[i]) t.push(_w.set(...ex[i]).applyQuaternion(fm.quat).add(fm.pos), conOn, dt);
    t.update(camera);
  });
}

// Lower the resolution on computers that cannot keep up.
function adaptQuality(rawDt) {
  quality.frames++; quality.time += rawDt;
  if (quality.time < 3) return;
  const fps = quality.frames / quality.time;
  quality.frames = 0; quality.time = 0;
  if (elapsed > 8 && fps < 38 && quality.ratio > 0.75) {
    quality.ratio = Math.max(0.75, quality.ratio - 0.25);
    renderer.setPixelRatio(quality.ratio);
  }
}

// ---------- explosion ----------
const explosion = (() => {
  const group = new THREE.Group();
  scene.add(group);
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const parts = [];
  let smokeTimer = 0, origin = null, life = 0;
  return {
    clear() { for (const p of parts) { group.remove(p.mesh); p.mesh.material.dispose(); } parts.length = 0; origin = null; },
    trigger(pos, size) {
      this.clear();
      origin = pos.clone(); life = 0;
      for (let i = 0; i < 40; i++) {
        const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xffaa33, transparent: true, opacity: 1, depthWrite: false }));
        mesh.position.copy(pos);
        const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9, Math.random() - 0.5).normalize().multiplyScalar(size * (1 + Math.random() * 2));
        parts.push({ mesh, v, age: 0, max: 1.2 + Math.random() * 1.6, size: size * (0.3 + Math.random() * 0.5), fire: true });
        group.add(mesh);
      }
    },
    update(dt) {
      if (!origin) return;
      life += dt;
      smokeTimer -= dt;
      if (smokeTimer < 0 && life < 40) {
        smokeTimer = 0.15;
        const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0x2a2a2a, transparent: true, opacity: 0.7, depthWrite: false }));
        mesh.position.copy(origin).add(new THREE.Vector3((Math.random() - 0.5) * 4, 1, (Math.random() - 0.5) * 4));
        parts.push({ mesh, v: new THREE.Vector3((Math.random() - 0.5) * 2, 6 + Math.random() * 4, (Math.random() - 0.5) * 2), age: 0, max: 7, size: 3 + Math.random() * 3, fire: false });
        group.add(mesh);
      }
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        p.age += dt;
        const k = p.age / p.max;
        if (k >= 1) { group.remove(p.mesh); p.mesh.material.dispose(); parts.splice(i, 1); continue; }
        p.mesh.position.addScaledVector(p.v, dt);
        if (p.fire) { p.v.multiplyScalar(Math.exp(-dt * 2)); p.mesh.material.color.setHSL(0.08 - k * 0.08, 1, 0.55 - k * 0.4); }
        p.mesh.scale.setScalar(p.size * (1 + k * (p.fire ? 2 : 4)));
        p.mesh.material.opacity = (1 - k) * (p.fire ? 1 : 0.6);
      }
    },
  };
})();

// ---------- main loop ----------
const clock = new THREE.Clock();
let elapsed = 0;
function frame() {
  requestAnimationFrame(frame);
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);
  elapsed += dt;
  adaptQuality(rawDt);
  setPhoneStatus();

  peers.update(dt);
  const firing = state === 'flying' && (keys.has('KeyZ') || (phone.input && performance.now() - phone.lastInput < 1000 && !!phone.input.gun));
  weapons.update(dt, state === 'menu' ? null : fm, peers, firing);
  if (state === 'menu' || !fm) {
    updatePreview(elapsed);
    weather.update(dt, null);
    world.update(camera, previewFm.pos, dt, weather.mean);
    sendState();
    renderer.render(scene, camera);
    return;
  }

  gatherInput(dt);
  const c = fm.ctrl;
  c.throttle = pilot.throttle;
  c.brakes = pilot.brakes;
  c.afterburner = pilot.afterburner;
  c.pitch = pilot.pitch; c.roll = pilot.roll; c.yaw = pilot.yaw;
  if (ap.engaged) {
    apOut.throttle = c.throttle;
    ap.update(fm, dt, apOut);
    if (ap.engaged) {
      c.pitch = apOut.pitch; c.roll = apOut.roll; c.yaw = apOut.yaw + pilot.yaw * 0.5;
      if (ap.autoThrottle) { c.throttle = apOut.throttle; pilot.throttle = apOut.throttle; }
    }
  }
  const wasCrashed = fm.crashed, wasOnGround = fm.onGround, sinkBefore = -fm.vel.y;
  if (pendingKill) { fm.crash(pendingKill); pendingKill = null; }
  weather.update(dt, fm);
  fm.wind.copy(weather.wind);
  fm.update(dt);
  if (!wasOnGround && fm.onGround && !fm.crashed) touchdown(sinkBefore);
  groundEffects(dt);
  flightTime += dt;
  if (fm.crashed && !wasCrashed) {
    explosion.trigger(fm.pos, Math.max(4, fm.def.wingSpan * 0.4));
    sound.boom();
    model.root.visible = false;
    ap.disengage();
    state = 'crashed';
    $('crash-reason').textContent = fm.crashReason;
    showScreen();
    sendState(true);
  }
  updateWarnings(dt);
  explosion.update(dt);
  broadcastPosition();

  model.root.position.copy(fm.pos);
  model.root.quaternion.copy(fm.quat);
  const cockpitView = CAMERAS[camIndex].id === 'cockpit';
  animateModel(model, fm, dt, cockpitView);

  updateCamera(dt);
  world.update(camera, fm.pos, dt, weather.mean);
  updateTrails(dt);
  if (cockpit) {
    const contacts = [...weapons.droneList().map((d) => ({ x: d.x, z: d.z, kind: 'drone' })), ...peers.list().map((o) => ({ x: o.x, z: o.z, kind: 'peer' }))];
    cockpit.update({
      fm, ap, ias: ias(fm), wind: weather.mean, warn: warnings.pullUp || fm.stall, caution: warnings.gear || ias(fm) > fm.def.vne,
      weapons: weapons.armed ? weapons : null, contacts,
    }, dt, cockpitView);
  }
  $('hud').classList.toggle('cockpit', cockpitView);
  hud.update(fm, ap, {
    ias: ias(fm), cameraLabel: CAMERAS[camIndex].label, pullUp: warnings.pullUp, gearWarning: warnings.gear,
    hint: hintText(), showThermals: fm.def.engine === 'none', thermals: terrain.thermals,
    peers: peers.list(), players: peers.count + 1, drones: weapons.droneList(), wind: weather.mean,
  });
  updateWeaponHud();
  sound.update(fm, warnings.pullUp || warnings.gear);
  sendState();
  renderer.render(scene, camera);
}

// handle for automated tests and debugging in the browser console
window.__sim = { get fm() { return fm; }, weapons, peers, weather, renderer, camera, quality, command, scene };

buildMenu();
loadPhoneInfo();
showScreen();
frame();
