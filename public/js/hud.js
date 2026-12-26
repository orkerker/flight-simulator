// On-screen instruments: attitude indicator, speed/altitude/heading readouts,
// configuration (throttle, flaps, gear), autopilot targets, warnings and the minimap.
import { HALF, WORLD_SIZE, AIRPORTS } from './terrain.js';

const $ = (id) => document.getElementById(id);
const KT = 1.94384, FT = 3.28084, FPM = 196.85;

export class Hud {
  constructor(minimapImage) {
    this.att = $('attitude').getContext('2d');
    this.map = $('minimap').getContext('2d');
    this.mapImage = minimapImage;
    this.el = {};
    for (const id of ['g-ias', 'g-alt', 'g-agl', 'g-vs', 'g-hdg', 'g-g', 'thr-fill', 'thr-val', 'thr-ab', 'flaps-val', 'gear-val', 'brk-val',
      'ap-state', 'ap-hdg', 'ap-alt', 'ap-spd', 'ap-at', 'w-stall', 'w-pull', 'w-gear', 'w-speed', 'w-brake', 'hud-name', 'hud-cam', 'phone-badge', 'ias-bar', 'hud-hint']) {
      this.el[id] = $(id);
    }
  }

  set(id, text) { const e = this.el[id]; if (e && e.textContent !== text) e.textContent = text; }
  flag(id, on) { const e = this.el[id]; if (e) e.classList.toggle('on', !!on); }

  setPhone(connected, active) {
    const b = this.el['phone-badge'];
    b.textContent = connected ? (active ? '📱 טלפון מחובר' : '📱 טלפון מחובר (ממתין לחיישנים)') : '⌨ מקלדת (טלפון לא מחובר)';
    b.classList.toggle('ok', connected && active);
  }

  update(fm, ap, info) {
    const d = fm.def;
    const ias = info.ias;
    this.set('hud-name', d.name);
    this.set('hud-cam', info.cameraLabel);
    if (info.wind) {
      const wt = `🌬 רוח ${String(Math.round(info.wind.dirFrom) % 360).padStart(3, '0')}° · ${Math.round(info.wind.speed * KT)} קשר`;
      const we = document.getElementById('hud-wind');
      if (we.textContent !== wt) we.textContent = wt;
    }
    const hp = document.getElementById('hud-players');
    const pt = info.players > 1 ? `👥 ${info.players} שחקנים בעולם` : '👤 לבד בעולם';
    if (hp.textContent !== pt) hp.textContent = pt;
    this.set('g-ias', String(Math.round(ias * KT)));
    this.set('g-alt', String(Math.round((fm.pos.y * FT) / 10) * 10));
    this.set('g-agl', `${Math.max(0, Math.round(fm.altitudeAGL * FT))} AGL`);
    const vs = Math.round((fm.verticalSpeed * FPM) / 10) * 10;
    this.set('g-vs', `${vs > 0 ? '+' : ''}${vs}`);
    this.set('g-hdg', String(Math.round(fm.heading) % 360).padStart(3, '0') + '°');
    this.set('g-g', `${(fm.onGround ? 1 : fm.gLoad).toFixed(1)}G`);
    this.el['ias-bar'].style.width = `${Math.min(100, (ias / d.vne) * 100)}%`;

    // engine
    const thr = fm.ctrl.throttle;
    this.el['thr-fill'].style.height = `${thr * 100}%`;
    this.set('thr-val', d.engine === 'none' ? 'אין מנוע' : `${Math.round(thr * 100)}%`);
    this.el['thr-ab'].style.display = d.thrustAB ? '' : 'none';
    this.flag('thr-ab', fm.abPos > 0.5);

    this.set('flaps-val', d.flapLabels[fm.flapIndex] + (Math.abs(fm.flap - d.flapSteps[fm.flapIndex]) > 0.01 ? ' ↕' : ''));
    const gearText = !d.gearRetractable ? 'קבועים' : fm.gear > 0.99 ? 'למטה ▼' : fm.gear < 0.01 ? 'למעלה ▲' : 'בתנועה…';
    this.set('gear-val', gearText);
    this.el['gear-val'].className = !d.gearRetractable || fm.gear > 0.99 ? 'green' : fm.gear < 0.01 ? '' : 'amber';
    this.set('brk-val', fm.ctrl.brakes ? (fm.onGround ? 'בלמים' : d.speedBrakeCD ? 'בלמי אוויר' : '—') : '—');

    // autopilot
    this.set('ap-state', ap.engaged ? 'פעיל' : 'כבוי');
    this.el['ap-state'].className = ap.engaged ? 'green' : '';
    const on = ap.engaged;
    this.set('ap-hdg', on ? String(Math.round(ap.targetHeading) % 360).padStart(3, '0') + '°' : '—');
    this.set('ap-alt', on && d.engine !== 'none' ? `${Math.round(ap.targetAlt * FT)}` : '—');
    this.set('ap-spd', on ? `${Math.round(ap.targetSpeed * KT)}` : '—');
    this.set('ap-at', !on ? '' : ap.autoThrottle ? 'מצערת אוטומטית פעילה' : d.engine === 'none' ? 'שומר על מהירות' : 'מצערת ידנית');

    // warnings
    this.flag('w-stall', fm.stall);
    this.flag('w-pull', info.pullUp);
    this.flag('w-gear', info.gearWarning);
    this.flag('w-speed', ias > d.vne);
    this.flag('w-brake', fm.onGround && fm.ctrl.brakes);
    this.set('hud-hint', info.hint || '');

    this.drawAttitude(fm);
    this.drawMap(fm, info.showThermals ? info.thermals : null, info.peers, info.drones, info.nav);
  }

  drawAttitude(fm) {
    const g = this.att, W = g.canvas.width, H = g.canvas.height, cx = W / 2, cy = H / 2;
    const pitch = fm.pitchAngle, bank = fm.bank;
    const pxPerRad = H / 0.9; // ~ +-26 degrees visible
    g.save();
    g.clearRect(0, 0, W, H);
    g.beginPath(); g.arc(cx, cy, W / 2 - 2, 0, Math.PI * 2); g.clip();
    g.translate(cx, cy);
    g.rotate(-bank);
    g.translate(0, pitch * pxPerRad);
    g.fillStyle = '#3f86d6'; g.fillRect(-W * 2, -H * 4, W * 4, H * 4);
    g.fillStyle = '#8a5a2b'; g.fillRect(-W * 2, 0, W * 4, H * 4);
    g.strokeStyle = '#fff'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(-W, 0); g.lineTo(W, 0); g.stroke();
    g.font = '10px sans-serif'; g.fillStyle = '#fff'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.lineWidth = 1.5;
    for (let deg = -60; deg <= 60; deg += 5) {
      if (!deg) continue;
      const y = (-deg * Math.PI / 180) * pxPerRad;
      const w = deg % 10 === 0 ? 26 : 12;
      g.beginPath(); g.moveTo(-w, y); g.lineTo(w, y); g.stroke();
      if (deg % 10 === 0) g.fillText(String(Math.abs(deg)), w + 4, y);
    }
    g.restore();
    // bank scale and fixed aircraft symbol
    g.save();
    g.translate(cx, cy);
    g.strokeStyle = '#fff'; g.lineWidth = 2;
    for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
      const r = W / 2 - 4, rr = a % 30 === 0 ? r - 12 : r - 7;
      const t = (a - 90) * Math.PI / 180;
      g.beginPath(); g.moveTo(Math.cos(t) * r, Math.sin(t) * r); g.lineTo(Math.cos(t) * rr, Math.sin(t) * rr); g.stroke();
    }
    g.rotate(-bank);
    g.fillStyle = '#ffd24a';
    g.beginPath(); g.moveTo(0, -W / 2 + 18); g.lineTo(-6, -W / 2 + 28); g.lineTo(6, -W / 2 + 28); g.closePath(); g.fill();
    g.restore();
    g.save();
    g.translate(cx, cy);
    g.strokeStyle = '#ffd24a'; g.lineWidth = 4; g.lineCap = 'round';
    g.beginPath(); g.moveTo(-44, 0); g.lineTo(-16, 0); g.lineTo(-8, 8); g.moveTo(44, 0); g.lineTo(16, 0); g.lineTo(8, 8); g.stroke();
    g.fillStyle = '#ffd24a'; g.beginPath(); g.arc(0, 0, 3, 0, Math.PI * 2); g.fill();
    g.restore();
    g.strokeStyle = 'rgba(255,255,255,0.5)'; g.lineWidth = 2;
    g.beginPath(); g.arc(cx, cy, W / 2 - 2, 0, Math.PI * 2); g.stroke();
  }

  drawMap(fm, thermals, peers = [], drones = [], nav = null) {
    const g = this.map, S = g.canvas.width;
    const toMap = (x, z) => [((x + HALF) / WORLD_SIZE) * S, ((z + HALF) / WORLD_SIZE) * S];
    g.drawImage(this.mapImage, 0, 0, S, S);
    if (thermals) {
      g.fillStyle = 'rgba(255,255,255,0.75)';
      for (const t of thermals) { const [x, y] = toMap(t.x, t.z); g.beginPath(); g.arc(x, y, 2.5, 0, Math.PI * 2); g.fill(); }
    }
    g.strokeStyle = '#fff'; g.lineWidth = 3; g.lineCap = 'butt';
    g.font = 'bold 10px sans-serif'; g.fillStyle = '#fff'; g.textAlign = 'center';
    for (const a of AIRPORTS) {
      const [x1, y1] = toMap(a.x - a.dir.x * a.length / 2, a.z - a.dir.z * a.length / 2);
      const [x2, y2] = toMap(a.x + a.dir.x * a.length / 2, a.z + a.dir.z * a.length / 2);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
      const [lx, ly] = toMap(a.x, a.z);
      g.fillText(a.name, lx, ly - 8);
    }
    g.fillStyle = '#ff5a1f';
    for (const d of drones) { const [dx, dy] = toMap(d.x, d.z); g.fillRect(dx - 2.5, dy - 2.5, 5, 5); }
    for (const o of peers) {
      const [ox, oy] = toMap(o.x, o.z);
      g.save();
      g.translate(ox, oy); g.rotate(o.heading * Math.PI / 180);
      g.fillStyle = o.color; g.strokeStyle = '#000'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, -6); g.lineTo(4, 5); g.lineTo(-4, 5); g.closePath(); g.fill(); g.stroke();
      g.restore();
    }
    const [px, py] = toMap(fm.pos.x, fm.pos.z);
    const h = fm.heading * Math.PI / 180;
    g.save();
    g.translate(px, py); g.rotate(h);
    g.fillStyle = '#ffd24a'; g.strokeStyle = '#000'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, -8); g.lineTo(5, 6); g.lineTo(0, 3); g.lineTo(-5, 6); g.closePath(); g.fill(); g.stroke();
    g.restore();
    g.fillStyle = '#fff'; g.font = 'bold 11px sans-serif'; g.fillText('N', S / 2, 12);
    if (nav) {
      // the destination lies this way: an arrow on the edge of the map
      const b = nav.bearing * Math.PI / 180, R = S / 2 - 14;
      g.save();
      g.translate(S / 2 + Math.sin(b) * R, S / 2 - Math.cos(b) * R); g.rotate(b);
      g.fillStyle = '#ffd27a'; g.strokeStyle = '#000'; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(0, -9); g.lineTo(7, 6); g.lineTo(0, 2); g.lineTo(-7, 6); g.closePath(); g.fill(); g.stroke();
      g.restore();
    }
  }
}
