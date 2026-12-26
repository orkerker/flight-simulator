// Phone controller: reads the motion sensors, turns tilt into stick input,
// and sends it (with throttle, rudder, brakes and button commands) to the simulator.
import { Connection } from '/js/net.js';

const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const DEG = Math.PI / 180;

// ---------- settings (kept on the phone) ----------
const settings = Object.assign({ sens: 1, invertPitch: false, invertRoll: false, vibrate: true }, JSON.parse(localStorage.getItem('flightSettings') || '{}'));
const saveSettings = () => localStorage.setItem('flightSettings', JSON.stringify(settings));

// ---------- state ----------
let sim = { screen: 'menu' };     // last state received from the simulator
let simConnected = false;
const input = { pitch: 0, roll: 0, yaw: 0, brakes: false, gun: false };
let rudL = false, rudR = false;
let throttle = 0, throttleTouched = false, throttleDirty = false;
let sensorsOn = false, lastSensor = 0;
let calib = null;                 // { pitch, roll } neutral angles in radians
let rawAngles = null;             // latest { pitch, roll } from the sensors
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// ---------- connection ----------
// Pairing code: comes in the QR link (?room=1234); otherwise the user types the code shown on the computer.
let room = (new URLSearchParams(location.search).get('room') || sessionStorage.getItem('room') || '').replace(/\D/g, '');
let conn = { open: false, send() {} };
function connect() {
  sessionStorage.setItem('room', room);
  $('room-entry').classList.add('hidden');
  $('room-show').textContent = `קוד חיבור: ${room}`;
  conn = new Connection('phone', room, onMessage, (open) => {
    $('conn-start').textContent = open ? 'מחובר ✓' : 'מתחבר…';
    renderConn();
  });
}
if (room) connect(); else $('room-entry').classList.remove('hidden');

function onMessage(msg) {
  if (msg.type === 'status') { simConnected = msg.sims > 0; renderConn(); return; }
  if (msg.type === 'state') { sim = msg; simConnected = true; render(); }
}

function send(name, extra = {}) { conn.send({ type: 'cmd', name, ...extra }); vibrate(12); }

function renderConn() {
  const t = !conn.open ? 'אין חיבור לשרת…' : simConnected ? `מחובר לסימולטור ✓ (קוד ${room})` : `מחובר לשרת, אבל אין מחשב עם הקוד ${room}. בדוק את הקוד שמופיע במסך המחשב.`;
  $('conn-menu').textContent = t + (sensorsOn ? (lastSensor ? ' · חיישנים ✓' : ' · ממתין לחיישנים…') : '');
  if (conn.open && !simConnected) $('conn-start').textContent = `מחובר לשרת. ממתין למחשב עם הקוד ${room}`;
}
setInterval(renderConn, 1000);

// ---------- start: permissions, fullscreen, wake lock ----------
$('btn-go').addEventListener('click', async () => {
  $('start-msg').textContent = '';
  if (!room) {
    room = $('room-input').value.replace(/\D/g, '');
    if (room.length < 4) { $('start-msg').textContent = 'הקלד את קוד החיבור שמופיע במסך המחשב (4 ספרות).'; room = ''; return; }
    connect();
  }
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const res = await DeviceOrientationEvent.requestPermission();
      if (res !== 'granted') throw new Error('denied');
    }
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      await DeviceMotionEvent.requestPermission().catch(() => {});
    }
  } catch {
    $('start-msg').textContent = 'לא התקבלה הרשאה לחיישני התנועה. אשר את הגישה ונסה שוב.';
    return;
  }
  if (!window.isSecureContext) {
    $('start-msg').textContent = 'החיישנים זמינים רק בכתובת https. פתח את הכתובת שמופיעה במחשב (https://…:3443/phone/).';
    return;
  }
  window.addEventListener('deviceorientation', onOrientation);
  window.addEventListener('devicemotion', onMotion);
  sensorsOn = true;
  render();
  // Full screen, landscape lock and keeping the screen awake are nice to have; on some phones
  // these promises never settle, so they must never hold up the controller.
  try {
    const fs = document.documentElement.requestFullscreen?.({ navigationUI: 'hide' });
    fs?.then(() => screen.orientation?.lock?.('landscape')).catch(() => {});
  } catch { /* not supported (iPhone) */ }
  requestWakeLock();
  setTimeout(() => {
    if (!lastSensor) showProblem('לא מתקבלים נתונים מחיישני התנועה. נסה לפתוח את הכתובת ב-Chrome (אנדרואיד) או ב-Safari (אייפון).');
  }, 2500);
});

/** Show a problem on whichever screen is visible. */
function showProblem(text) {
  $('start-msg').textContent = text;
  $('menu-msg').textContent = text;
  $('banner').textContent = text;
  $('banner').className = 'banner amber';
}
window.__showProblem = showProblem;

let wakeLock = null;
async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && sensorsOn) requestWakeLock(); });

// ---------- sensors ----------
// The "up" direction in the phone's own axes (x: right edge, y: top edge, z: out of the screen),
// rotated to match how the screen is currently turned.
function screenAngle() {
  const a = screen.orientation?.angle ?? window.orientation ?? 0;
  return ((a % 360) + 360) % 360;
}
function toScreen(x, y, z) {
  const t = screenAngle() * DEG;
  return { x: x * Math.cos(t) - y * Math.sin(t), y: x * Math.sin(t) + y * Math.cos(t), z };
}
function anglesFromUp(u) {
  // roll: tilt like a steering wheel. pitch: top edge toward / away from you.
  const n = Math.hypot(u.x, u.y, u.z) || 1;
  return { roll: Math.asin(clamp(-u.x / n, -1, 1)), pitch: Math.atan2(u.z, u.y) };
}

let usingOrientation = false;
function onOrientation(e) {
  if (e.beta == null || e.gamma == null) return;
  usingOrientation = true;
  const b = e.beta * DEG, g = e.gamma * DEG;
  const up = toScreen(-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g));
  handleAngles(anglesFromUp(up));
}
function onMotion(e) {
  if (usingOrientation) return; // fallback only when there is no orientation sensor
  const a = e.accelerationIncludingGravity;
  if (!a || a.x == null) return;
  const s = isIOS ? -1 : 1; // iOS reports the opposite sign
  handleAngles(anglesFromUp(toScreen(a.x * s, a.y * s, a.z * s)));
}

function handleAngles(ang) {
  lastSensor = performance.now();
  // smooth out sensor jitter a little
  if (rawAngles) {
    let dp = ang.pitch - rawAngles.pitch;
    if (dp > Math.PI) dp -= 2 * Math.PI; else if (dp < -Math.PI) dp += 2 * Math.PI;
    rawAngles.pitch += dp * 0.5;
    rawAngles.roll += (ang.roll - rawAngles.roll) * 0.5;
  } else rawAngles = { ...ang };
  if (!calib) calibrate();
  const curve = (v) => Math.sign(v) * (0.35 * Math.abs(v) + 0.65 * v * v); // finer control near center
  const dead = (v, d) => (Math.abs(v) < d ? 0 : (v - Math.sign(v) * d) / (1 - d));
  let dpitch = rawAngles.pitch - calib.pitch;
  if (dpitch > Math.PI) dpitch -= 2 * Math.PI; else if (dpitch < -Math.PI) dpitch += 2 * Math.PI;
  const rollRange = 38 * DEG / settings.sens, pitchRange = 28 * DEG / settings.sens;
  // A phone held tilted back reports a smaller sideways tilt for the same wheel turn; compensate.
  const tiltComp = Math.max(0.5, Math.cos(calib.pitch));
  let roll = clamp((rawAngles.roll - calib.roll) / tiltComp / rollRange, -1, 1);
  let pitch = clamp(-dpitch / pitchRange, -1, 1); // top edge toward you = pull = nose up
  roll = curve(dead(roll, 0.04));
  pitch = curve(dead(pitch, 0.05));
  if (settings.invertPitch) pitch = -pitch;
  if (settings.invertRoll) roll = -roll;
  input.roll = roll;
  input.pitch = pitch;
}

function calibrate() {
  if (!rawAngles) return;
  calib = { pitch: rawAngles.pitch, roll: rawAngles.roll };
  vibrate(30);
}
$('b-cal').addEventListener('click', calibrate);
window.addEventListener('orientationchange', () => { calib = null; rawAngles = null; });
screen.orientation?.addEventListener?.('change', () => { calib = null; rawAngles = null; });

// ---------- sending input ----------
setInterval(() => {
  if (!sensorsOn) return;
  input.yaw = (rudR ? 1 : 0) - (rudL ? 1 : 0);
  const msg = { type: 'input', pitch: +input.pitch.toFixed(3), roll: +input.roll.toFixed(3), yaw: input.yaw, brakes: input.brakes, gun: input.gun };
  if (throttleDirty) { msg.throttle = +throttle.toFixed(3); throttleDirty = false; }
  conn.send(msg);
  drawStick();
}, 33);

function drawStick() {
  const dot = $('stick-dot');
  dot.style.left = `${50 + input.roll * 44}%`;
  dot.style.top = `${50 - input.pitch * 44}%`;
  $('stick').classList.toggle('ap', !!sim.ap?.on);
  $('stick-label').textContent = sim.ap?.on ? 'טייס אוטומטי שולט' : 'הגה';
}

// ---------- throttle slider ----------
const thrEl = $('throttle');
function setThrottleFromY(clientY) {
  const r = thrEl.getBoundingClientRect();
  throttle = clamp(1 - (clientY - r.top) / r.height, 0, 1);
  if (throttle < 0.03) throttle = 0;
  if (throttle > 0.97) throttle = 1;
  throttleDirty = true;
  drawThrottle();
}
function drawThrottle() {
  $('thr-fill').style.height = `${throttle * 100}%`;
  $('thr-knob').style.bottom = `${throttle * 100}%`;
  $('thr-label').textContent = sim.engine === 'none' ? '—' : `${Math.round(throttle * 100)}%`;
}
thrEl.addEventListener('pointerdown', (e) => { throttleTouched = true; thrEl.setPointerCapture(e.pointerId); setThrottleFromY(e.clientY); });
thrEl.addEventListener('pointermove', (e) => { if (throttleTouched) setThrottleFromY(e.clientY); });
const endThrottle = () => { throttleTouched = false; };
thrEl.addEventListener('pointerup', endThrottle);
thrEl.addEventListener('pointercancel', endThrottle);

// ---------- buttons ----------
function hold(id, on, off) {
  const el = $(id);
  const down = (e) => { e.preventDefault(); el.setPointerCapture?.(e.pointerId); el.classList.add('pressed'); on(); vibrate(8); };
  const up = () => { el.classList.remove('pressed'); off(); };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
}
hold('b-rud-l', () => { rudL = true; }, () => { rudL = false; });
hold('b-rud-r', () => { rudR = true; }, () => { rudR = false; });
hold('b-brakes', () => { input.brakes = true; }, () => { input.brakes = false; });
hold('b-gun', () => { input.gun = true; }, () => { input.gun = false; });

const tap = (id, fn) => $(id).addEventListener('click', fn);
tap('b-gear', () => send('gear'));
tap('b-cam', () => send('camera'));
tap('b-flaps-up', () => send('flapsUp'));
tap('b-flaps-dn', () => send('flapsDown'));
tap('b-ab', () => send('ab'));
tap('b-msl', () => send('missile'));
tap('b-ap', () => send('ap'));
tap('b-at', () => send('at'));
tap('b-menu', () => send('menu'));
tap('b-reset', () => send('reset'));
tap('c-retry', () => send('reset'));
tap('c-menu', () => send('menu'));
tap('m-go', () => send('start'));
tap('m-resume', () => send('resume'));
for (const b of document.querySelectorAll('[data-adj]')) b.addEventListener('click', () => send(b.dataset.adj, { delta: Number(b.dataset.d) }));
for (const b of document.querySelectorAll('[data-ac]')) b.addEventListener('click', () => send('select', { aircraft: b.dataset.ac }));
for (const b of document.querySelectorAll('[data-start]')) b.addEventListener('click', () => send('select', { start: b.dataset.start }));

// settings
tap('b-settings', () => { $('settings').classList.remove('hidden'); });
tap('set-close', () => { $('settings').classList.add('hidden'); });
$('set-sens').value = settings.sens;
$('set-sens-v').textContent = Number(settings.sens).toFixed(1);
$('set-inv').checked = settings.invertPitch;
$('set-invr').checked = settings.invertRoll;
$('set-vib').checked = settings.vibrate;
$('set-sens').addEventListener('input', (e) => { settings.sens = Number(e.target.value); $('set-sens-v').textContent = settings.sens.toFixed(1); saveSettings(); });
$('set-inv').addEventListener('change', (e) => { settings.invertPitch = e.target.checked; saveSettings(); });
$('set-invr').addEventListener('change', (e) => { settings.invertRoll = e.target.checked; saveSettings(); });
$('set-vib').addEventListener('change', (e) => { settings.vibrate = e.target.checked; saveSettings(); });

function vibrate(ms) { if (settings.vibrate && navigator.vibrate) navigator.vibrate(ms); }

// ---------- rendering the simulator state ----------
let lastWarn = '';
let wasLocked = false;
function render() {
  const screenName = !sensorsOn ? 'start' : sim.screen === 'menu' ? 'menu' : 'fly';
  $('s-start').classList.toggle('hidden', screenName !== 'start');
  $('s-menu').classList.toggle('hidden', screenName !== 'menu');
  $('s-fly').classList.toggle('hidden', screenName !== 'fly');
  document.body.classList.toggle('flying', screenName === 'fly');

  if (screenName === 'menu') {
    for (const b of document.querySelectorAll('[data-ac]')) b.classList.toggle('on', b.dataset.ac === sim.selected);
    for (const b of document.querySelectorAll('[data-start]')) {
      b.classList.toggle('on', b.dataset.start === sim.start);
      b.disabled = !!sim.selectedInAir && b.dataset.start !== 'air';
    }
    $('m-sel').textContent = sim.selName ? `מטוס: ${sim.selName} (חיפוש מכל סוגי המטוסים: במחשב)` : '';
    $('m-route').textContent = sim.from ? `מסלול: ${sim.from}${sim.to ? ' ← ' + sim.to : ' (טיסה מקומית)'}` : '';
    $('m-resume').classList.toggle('hidden', !sim.canResume);
    renderConn();
    return;
  }
  if (screenName !== 'fly' || sim.ias === undefined) return;

  $('r-ias').textContent = sim.ias;
  $('r-alt').textContent = Math.round(sim.alt / 10) * 10;
  $('r-hdg').textContent = String(sim.hdg).padStart(3, '0');
  $('r-vs').textContent = (sim.vs > 0 ? '+' : '') + Math.round(sim.vs / 10) * 10;

  // throttle follows the simulator unless the pilot is touching it
  const autoThr = !!sim.ap?.at;
  thrEl.classList.toggle('disabled', sim.engine === 'none');
  if (!throttleTouched && !throttleDirty) { throttle = sim.thr; }
  drawThrottle();
  $('b-ab').classList.toggle('hidden', !sim.hasAB);
  $('b-ab').classList.toggle('on', !!sim.ab);
  $('weapons').classList.toggle('hidden', !sim.armed);
  if (sim.armed) {
    $('v-gun').textContent = sim.gunAmmo;
    $('v-msl').textContent = sim.locked ? `${sim.missiles} · נעול!` : sim.missiles;
    $('b-msl').classList.toggle('locked', !!sim.locked && sim.missiles > 0);
    if (sim.locked && !wasLocked) vibrate(40);
  }
  wasLocked = !!sim.locked;

  const gear = $('b-gear');
  gear.classList.toggle('down', sim.gear === 'down');
  gear.classList.toggle('moving', sim.gear === 'moving');
  $('v-gear').textContent = !sim.gearRetractable ? 'קבועים' : sim.gear === 'down' ? 'למטה' : sim.gear === 'up' ? 'למעלה' : 'בתנועה';
  gear.disabled = !sim.gearRetractable;
  $('v-flaps').textContent = sim.flaps;
  $('v-cam').textContent = (sim.cam || '').replace('מצלמה: ', '');
  $('b-ap').classList.toggle('on', !!sim.ap?.on);
  $('b-at').classList.toggle('on', autoThr);
  $('b-at').disabled = sim.engine === 'none';
  $('v-ap-hdg').textContent = sim.ap?.on ? String(sim.ap.hdg).padStart(3, '0') + '°' : '—';
  $('v-ap-alt').textContent = sim.ap?.on && sim.engine !== 'none' ? sim.ap.alt : '—';
  $('v-ap-spd').textContent = sim.ap?.on ? sim.ap.spd : '—';

  // warnings banner + haptics
  const banner = $('banner');
  let warn = '', cls = '';
  if (sim.stall) { warn = 'הזדקרות! הורד את האף'; cls = 'red'; }
  else if (sim.pullUp) { warn = 'PULL UP – משוך!'; cls = 'red'; }
  else if (sim.gearWarn) { warn = 'גלגלים לא למטה!'; cls = 'amber'; }
  else if (!lastSensor) { warn = 'ממתין לחיישנים…'; cls = 'info'; }
  else if (sim.onGround && sim.ias < 3 && sim.thr < 0.1 && sim.engine !== 'none') { warn = 'גרור את המצערת למעלה כדי לנסוע'; cls = 'info'; }
  banner.textContent = warn;
  banner.className = `banner ${cls}`;
  if (warn && warn !== lastWarn && cls === 'red') vibrate([120, 60, 120]);
  lastWarn = warn;

  const crashed = !!sim.crashed;
  if (crashed && $('crash').classList.contains('hidden')) vibrate([400, 100, 400]);
  $('crash').classList.toggle('hidden', !crashed);
  $('crash-reason').textContent = sim.crashReason || '';
}

render();
renderConn();
window.__phoneReady = true;
