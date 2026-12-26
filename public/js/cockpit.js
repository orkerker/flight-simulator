// 3D cockpit for the cockpit camera: an instrument panel with live gauges, glare shield,
// window frames, and a stick or yoke and throttle that move with the controls.
// Everything is placed relative to the pilot's eye (aircraft.camera.cockpit).
import * as THREE from 'three';
import { AIRPORTS } from './terrain.js';

const KT = 1.94384, FT = 3.28084, FPM = 196.85, DEG = Math.PI / 180;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const W = 1024;

const LAYOUT = {
  // aspect = face height / width, chosen so the whole face shows above the bottom of the screen
  trainer: { style: 'classic', w: 1.05, aspect: 0.34, dist: 0.7, top: 0.15, tilt: 0.22, frame: 'cabin', control: 'yokes', yokeX: [-0.3, 0.3], throttle: [[-0.03, -0.5, -0.42]] },
  fighter: { style: 'fighter', w: 0.8, aspect: 0.35, dist: 0.6, top: 0.17, tilt: 0.3, frame: 'bubble', control: 'stick', throttle: [[-0.36, -0.36, -0.15]], hud: true },
  airliner: { style: 'airliner', w: 1.7, aspect: 0.3, dist: 0.95, top: 0.2, tilt: 0.18, frame: 'airliner', control: 'yokes', yokeX: [-0.62, 0.62], yokeDrop: 0.42, throttle: [[-0.05, -0.5, -0.45], [0.05, -0.5, -0.45]] },
  glider: { style: 'glider', w: 0.56, aspect: 0.42, dist: 0.58, top: 0.18, tilt: 0.3, frame: 'bubble', control: 'stick', throttle: [] },
};

const interior = (color = 0x2a2d32, rough = 0.85) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0.1 });

function rod(a, b, r, material) {
  const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, va.distanceTo(vb), 10), material);
  m.position.copy(va).add(vb).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize());
  return m;
}
function box(w, h, d, material, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  return m;
}

export class Cockpit {
  constructor(def, model) {
    this.def = def;
    this.L = LAYOUT[def.layout || def.id] || LAYOUT.trainer;
    const L = this.L;
    const [ex, ey, ez] = def.camera.cockpit;
    this.group = new THREE.Group();
    this.group.position.set(ex, ey, ez);
    this.group.visible = false;
    model.root.add(this.group);

    const dark = interior(), darker = interior(0x1c1e22, 0.95), frameMat = interior(0x3a3e44, 0.6);
    // ---- panel with a live instrument face ----
    const h = L.w * L.aspect;
    this.H = Math.round(W * L.aspect);
    const panel = new THREE.Group();
    panel.position.set(0, -L.top, -L.dist);
    panel.rotation.x = -L.tilt;
    this.group.add(panel);
    panel.add(box(L.w + 0.1, h + 0.08, 0.06, dark, 0, -h / 2, -0.04));
    this.canvas = document.createElement('canvas');
    this.canvas.width = W; this.canvas.height = this.H;
    this.g = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 8;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(L.w, h), new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false, fog: false }));
    face.position.y = -h / 2;
    panel.add(face);
    // glare shield over the panel, with a master warning light
    this.group.add(box(L.w + 0.14, 0.035, 0.34, darker, 0, -L.top + 0.025, -L.dist - 0.13));
    this.warnLight = box(0.05, 0.02, 0.025, new THREE.MeshBasicMaterial({ color: 0xff2a1a, toneMapped: false }), -L.w * 0.3, -L.top + 0.05, -L.dist + 0.025);
    this.cautionLight = box(0.05, 0.02, 0.025, new THREE.MeshBasicMaterial({ color: 0xffb020, toneMapped: false }), -L.w * 0.3 + 0.07, -L.top + 0.05, -L.dist + 0.025);
    this.group.add(this.warnLight, this.cautionLight);

    this.buildFrame(L, frameMat, dark);
    this.buildControls(L, dark);
    if (L.hud) this.buildHud();
    this.group.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = true; } });

    this.redraw = 0;
    this.turnRate = 0;
    this.prevHeading = null;
    this.slip = 0;
  }

  buildFrame(L, frameMat, dark) {
    const g = this.group, w2 = L.w / 2;
    if (L.frame === 'cabin') {
      for (const s of [-1, 1]) {
        g.add(rod([s * (w2 + 0.02), -L.top + 0.03, -L.dist - 0.28], [s * (w2 - 0.02), 0.34, -0.42], 0.022, frameMat)); // windshield post
        g.add(rod([s * (w2 + 0.06), -0.4, -0.08], [s * (w2 + 0.06), 0.36, -0.08], 0.025, frameMat));                   // door post
        g.add(box(0.08, 0.05, 1.3, dark, s * (w2 + 0.06), -0.3, -0.25));                                                // sill
      }
      g.add(box(L.w + 0.25, 0.04, 1.0, dark, 0, 0.37, 0.05)); // cabin roof under the wing
      g.add(rod([-w2, 0.35, -0.42], [w2, 0.35, -0.42], 0.025, frameMat));
    } else if (L.frame === 'bubble') {
      const R = w2 + 0.08;
      const arch = new THREE.Mesh(new THREE.TorusGeometry(R, 0.017, 8, 40, Math.PI), frameMat);
      arch.position.set(0, -L.top - 0.02, -L.dist + 0.12);
      arch.rotation.x = -0.35;
      g.add(arch);
      for (const s of [-1, 1]) g.add(box(0.07, 0.05, 1.4, dark, s * R, -L.top - 0.04, -0.15));
    } else if (L.frame === 'airliner') {
      const zf = -L.dist - 0.2, zb = -L.dist + 0.32;
      g.add(rod([0, -L.top + 0.03, zf], [0, 0.4, zb], 0.035, frameMat));
      for (const s of [-1, 1]) {
        g.add(rod([s * (w2 + 0.05), -L.top + 0.03, zf + 0.05], [s * (w2 - 0.05), 0.4, zb], 0.045, frameMat));
        g.add(rod([s * (w2 + 0.1), -0.02, -0.25], [s * (w2 + 0.02), 0.4, -0.35], 0.05, frameMat));
        g.add(box(0.06, 0.6, 1.6, dark, s * (w2 + 0.12), -0.33, -0.2));
      }
      g.add(rod([-w2 - 0.05, 0.42, zb], [w2 + 0.05, 0.42, zb], 0.05, frameMat));
      g.add(box(L.w * 0.75, 0.06, 1.1, dark, 0, 0.5, zb + 0.6)); // overhead panel
      g.add(box(0.4, 0.3, 0.9, dark, 0, -0.8, -0.3));             // pedestal
    }
  }

  buildControls(L, dark) {
    const g = this.group, black = interior(0x111111, 0.6), grey = interior(0x55595f, 0.5);
    this.yokes = []; this.stick = null; this.levers = [];
    if (L.control === 'stick') {
      const pivot = new THREE.Group();
      pivot.position.set(0, -0.68, -0.3);
      pivot.add(rod([0, 0, 0], [0, 0.34, 0], 0.014, grey));
      const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 0.11, 12), black);
      grip.position.y = 0.39; grip.rotation.x = 0.25;
      pivot.add(grip);
      g.add(pivot);
      this.stick = pivot;
    } else {
      for (const x of L.yokeX) {
        const yoke = new THREE.Group();
        const baseZ = -L.dist + 0.3;
        yoke.position.set(x, -L.top - (L.yokeDrop || 0.2), baseZ);
        yoke.userData.baseZ = baseZ;
        yoke.add(rod([0, 0, 0], [0, 0, -0.35], 0.016, grey));
        const wheel = new THREE.Group();
        wheel.add(box(0.07, 0.05, 0.05, black, 0, 0, 0));
        wheel.add(box(0.3, 0.03, 0.03, black, 0, -0.01, 0));
        for (const s of [-1, 1]) {
          const hornGrip = box(0.03, 0.12, 0.035, black, s * 0.15, 0.04, 0);
          hornGrip.rotation.z = s * -0.15;
          wheel.add(hornGrip);
        }
        yoke.add(wheel);
        g.add(yoke);
        this.yokes.push({ yoke, wheel });
      }
    }
    for (const [x, y, z] of L.throttle) {
      const pivot = new THREE.Group();
      pivot.position.set(x, y, z);
      pivot.add(rod([0, 0, 0], [0, 0.15, 0], 0.008, grey));
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.022, 12, 8), black);
      knob.position.y = 0.16;
      pivot.add(knob);
      g.add(pivot);
      this.levers.push(pivot);
    }
  }

  buildHud() {
    this.hudCanvas = document.createElement('canvas');
    this.hudCanvas.width = this.hudCanvas.height = 512;
    this.hg = this.hudCanvas.getContext('2d');
    this.hudTex = new THREE.CanvasTexture(this.hudCanvas);
    this.hudSize = 0.24; this.hudDist = 0.55;
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(this.hudSize, this.hudSize), new THREE.MeshBasicMaterial({
      map: this.hudTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false,
    }));
    glass.position.set(0, 0, -this.hudDist);
    glass.renderOrder = 20;
    this.group.add(glass);
    const tint = new THREE.Mesh(new THREE.PlaneGeometry(this.hudSize * 1.05, this.hudSize * 0.9), new THREE.MeshStandardMaterial({
      color: 0x99c4b0, transparent: true, opacity: 0.08, roughness: 0.05, metalness: 0.4, depthWrite: false,
    }));
    tint.position.set(0, -0.01, -this.hudDist - 0.002);
    this.group.add(tint);
  }

  /** s: { fm, ap, ias, wind, warn, caution, weapons, contacts:[{x,z,kind}] } */
  update(s, dt, visible) {
    this.group.visible = visible;
    const fm = s.fm;
    // turn rate (deg/s) and slip for the turn coordinator, smoothed
    const hdg = fm.heading;
    if (this.prevHeading !== null && dt > 0) {
      const d = ((hdg - this.prevHeading + 540) % 360) - 180;
      this.turnRate += (d / dt - this.turnRate) * Math.min(1, dt * 4);
    }
    this.prevHeading = hdg;
    this.slip += (clamp(fm.beta * 6, -1, 1) - this.slip) * Math.min(1, dt * 5);
    if (!visible) return;

    // controls follow the pilot's inputs
    if (this.stick) { this.stick.rotation.x = fm.elev * 0.28; this.stick.rotation.z = -fm.ail * 0.3; }
    for (const { yoke, wheel } of this.yokes) { yoke.position.z = yoke.userData.baseZ + fm.elev * 0.07; wheel.rotation.z = -fm.ail * 0.75; }
    for (const l of this.levers) l.rotation.x = -(fm.ctrl.throttle - 0.4) * 1.1;
    const blink = Math.floor(performance.now() / 300) % 2 === 0;
    this.warnLight.material.color.setHex(s.warn && blink ? 0xff2a1a : 0x3a0d08);
    this.cautionLight.material.color.setHex(s.caution ? 0xffb020 : 0x3a2a08);

    this.redraw -= dt;
    if (this.redraw > 0) return;
    this.redraw = 1 / 15;
    const g = this.g;
    g.fillStyle = '#16181c';
    g.fillRect(0, 0, W, this.H);
    if (this.L.style === 'classic' || this.L.style === 'glider') this.drawClassic(g, s);
    else this.drawGlass(g, s);
    this.tex.needsUpdate = true;
    if (this.hg) { this.drawHud(this.hg, s); this.hudTex.needsUpdate = true; }
  }

  // ------------------------------------------------------------------ classic gauges
  drawClassic(g, s) {
    const fm = s.fm, d = this.def, glider = this.L.style === 'glider', H = this.H;
    const R = Math.min(H * 0.235, 102), gap = R * 2.32;
    const cols = [R + 16, R + 16 + gap, R + 16 + gap * 2, R + 16 + gap * 3], rows = [H * 0.255, H * 0.745];
    const maxKt = Math.ceil((d.vne * KT * 1.15) / 20) * 20;
    asi(g, cols[0], rows[0], R, s.ias * KT, maxKt, d);
    adi(g, cols[1], rows[0], R, fm.pitchAngle, fm.bank);
    altimeter(g, cols[2], rows[0], R, fm.pos.y * FT);
    turnCoordinator(g, cols[0], rows[1], R, this.turnRate, this.slip);
    headingIndicator(g, cols[1], rows[1], R, fm.heading, s.ap.engaged ? s.ap.targetHeading : null);
    vsi(g, cols[2], rows[1], R, fm.verticalSpeed * FPM, glider ? 1000 : 2000, glider ? 'VARIO' : 'VERT SPEED');
    // fourth column: engine (or G meter) and a clock, then the configuration lights
    const cx3 = cols[3], r3 = R * 0.92;
    if (!glider) {
      dial(g, cx3, rows[0], r3, 'RPM ×100');
      const rpm = fm.crashed ? 0 : 6 + fm.spoolPos * 21;
      ticks(g, cx3, rows[0], r3, 0, 30, 5, 1, -225, 45, (v) => String(v));
      arc(g, cx3, rows[0], r3 - 8, -225 + (21 / 30) * 270, -225 + (27 / 30) * 270, '#2fbf4a');
      needle(g, cx3, rows[0], r3 * 0.8, -225 + (rpm / 30) * 270);
    } else {
      dial(g, cx3, rows[0], r3, 'G');
      ticks(g, cx3, rows[0], r3, -2, 6, 1, 1, -225, 45, (v) => String(v));
      needle(g, cx3, rows[0], r3 * 0.8, -225 + ((clamp(fm.gLoad, -2, 6) + 2) / 8) * 270);
    }
    if (cx3 + r3 + 20 + r3 * 2 < W) clock(g, cx3 + gap, rows[0], r3);
    const x0 = cx3 - R, y0 = rows[1] - R, bw = W - 8 - x0, bh = R * 2;
    g.fillStyle = '#0b0c0e'; roundRect(g, x0, y0, bw, bh, 12); g.fill();
    const fs = Math.round(Math.min(26, bh / 6.2));
    g.font = `bold ${fs}px Consolas, monospace`; g.textAlign = 'left'; g.textBaseline = 'middle';
    const lines = [];
    if (!glider) lines.push(['THR', `${Math.round(fm.ctrl.throttle * 100)}%`]);
    lines.push(['FLAPS', d.flapLabels[fm.flapIndex]]);
    if (glider) lines.push(['BRAKES', fm.speedBrake > 0.05 ? 'OPEN' : 'IN', fm.speedBrake > 0.05 ? '#ffb020' : '#e8e8e8']);
    lines.push(['AP', s.ap.engaged ? `HDG ${String(Math.round(s.ap.targetHeading) % 360).padStart(3, '0')}` : 'OFF', s.ap.engaged ? '#3fe06a' : '#e8e8e8']);
    if (s.ap.engaged && !glider) lines.push(['ALT', String(Math.round(s.ap.targetAlt * FT / 10) * 10), '#3fe06a']);
    if (fm.stall) lines.push(['STALL', '!!', '#ff3b30']);
    lines.forEach(([label, value, color = '#e8e8e8'], i) => {
      const y = y0 + fs * 1.1 + i * fs * 1.35;
      g.fillStyle = '#8a95a3'; g.fillText(label, x0 + 14, y);
      g.fillStyle = color; g.fillText(value, x0 + 14 + fs * 4.3, y);
    });
  }

  // ------------------------------------------------------------------ glass displays
  drawGlass(g, s) {
    const fm = s.fm, d = this.def, fighter = this.L.style === 'fighter';
    const SH = this.H - 66;
    const screens = [[8, 8], [348, 8], [688, 8]];
    for (const [x, y] of screens) { g.fillStyle = '#000'; roundRect(g, x, y, 328, SH, 10); g.fill(); g.strokeStyle = '#2b2f36'; g.lineWidth = 6; g.stroke(); }
    if (fighter) {
      this.storesPage(g, 8, 8, 328, SH, s);
      pfd(g, 348, 8, 328, SH, s, d);
      this.radarPage(g, 688, 8, 328, SH, s);
    } else {
      pfd(g, 8, 8, 328, SH, s, d);
      nd(g, 348, 8, 328, SH, s, 20000);
      this.eicas(g, 688, 8, 328, SH, s);
    }
    // annunciator strip
    const lamps = [];
    if (d.gearRetractable) lamps.push(fm.gear > 0.99 ? ['GEAR DN', '#3fe06a'] : fm.gear < 0.01 ? ['GEAR UP', '#8a95a3'] : ['GEAR', '#ff3b30']);
    lamps.push([`FLAP ${d.flapLabels[fm.flapIndex]}`, '#e8e8e8']);
    lamps.push([s.ap.engaged ? 'AP ON' : 'AP OFF', s.ap.engaged ? '#3fe06a' : '#8a95a3']);
    if (s.ap.autoThrottle) lamps.push(['A/THR', '#3fe06a']);
    if (fm.speedBrake > 0.05) lamps.push(['SPD BRK', '#ffb020']);
    if (fm.ctrl.brakes && fm.onGround) lamps.push(['BRAKES', '#ffb020']);
    if (fm.abPos > 0.3) lamps.push(['A/B', '#ff9a2a']);
    if (fm.stall) lamps.push(['STALL', '#ff3b30']);
    g.font = 'bold 22px Consolas, monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
    lamps.forEach(([t, c], i) => {
      const x = 12 + i * 126;
      const ly = this.H - 52;
      g.fillStyle = '#0b0c0e'; roundRect(g, x, ly, 118, 44, 8); g.fill();
      g.strokeStyle = c; g.lineWidth = 2; g.stroke();
      g.fillStyle = c; g.fillText(t, x + 59, ly + 22);
    });
  }

  eicas(g, x, y, w, h, s) {
    const fm = s.fm;
    const n1 = fm.crashed ? 0 : 20 + fm.spoolPos * 80;
    for (const [i, cx] of [[0, x + 85], [1, x + 245]]) {
      const r = Math.min(62, h * 0.21), cy = y + r + 34;
      g.strokeStyle = '#e8e8e8'; g.lineWidth = 3;
      g.beginPath(); g.arc(cx, cy, r, Math.PI, Math.PI * 2.1); g.stroke();
      const a = Math.PI + (n1 / 110) * Math.PI * 1.1;
      g.fillStyle = 'rgba(255,255,255,0.18)';
      g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, r, Math.PI, a); g.closePath(); g.fill();
      g.strokeStyle = '#3fe06a'; g.lineWidth = 4;
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); g.stroke();
      g.fillStyle = '#3fe06a'; g.font = 'bold 26px Consolas, monospace'; g.textAlign = 'center';
      g.fillText(n1.toFixed(1), cx, cy + r * 0.5);
      g.fillStyle = '#8a95a3'; g.font = '18px Consolas, monospace'; g.fillText(`N1 ${i + 1}`, cx, cy - r - 14);
    }
    g.textAlign = 'left'; g.font = 'bold 22px Consolas, monospace';
    const r0 = y + 2 * Math.min(62, h * 0.21) + 62, dy = (h - (r0 - y) - 10) / 4;
    const row = (k, label, value, c = '#e8e8e8') => { g.fillStyle = '#8a95a3'; g.fillText(label, x + 20, r0 + k * dy); g.fillStyle = c; g.fillText(value, x + 150, r0 + k * dy); };
    row(0, 'THR', `${Math.round(fm.ctrl.throttle * 100)}%`);
    row(1, 'FLAPS', this.def.flapLabels[fm.flapIndex]);
    row(2, 'SPOILER', fm.speedBrake > 0.05 ? 'EXT' : 'RET', fm.speedBrake > 0.05 ? '#ffb020' : '#e8e8e8');
    // gear: three green boxes
    g.fillStyle = '#8a95a3'; g.fillText('GEAR', x + 20, r0 + 3 * dy);
    for (const [gx, gy] of [[250, -0.35], [215, 0.35], [285, 0.35]].map(([a, b]) => [a, r0 + 3 * dy + b * dy - y])) {
      const c = fm.gear > 0.99 ? '#3fe06a' : fm.gear < 0.01 ? '#333' : '#ff3b30';
      g.fillStyle = c; g.fillRect(x + gx - 22, y + gy - 13, 44, 26);
      g.fillStyle = '#000'; g.font = 'bold 16px Consolas'; g.textAlign = 'center';
      g.fillText(fm.gear > 0.99 ? 'DN' : fm.gear < 0.01 ? 'UP' : '', x + gx, y + gy + 1);
      g.textAlign = 'left'; g.font = 'bold 24px Consolas, monospace';
    }
    if (s.warn) { g.fillStyle = '#ff3b30'; g.fillText(fm.stall ? 'STALL' : 'TERRAIN', x + 150, r0 + 4 * dy - 8); }
  }

  storesPage(g, x, y, w, h, s) {
    const fm = s.fm, wpn = s.weapons;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#3fe06a'; g.font = 'bold 22px Consolas, monospace';
    g.fillText('SMS', x + w / 2, y + 26);
    // aircraft outline seen from above with the four missiles
    const k = h / 420;
    const cx = x + w / 2, cy = y + 120 * k;
    g.save(); g.translate(cx, cy); g.scale(k, k); g.translate(-cx, -cy);
    g.strokeStyle = '#3fe06a'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(cx, cy - 70); g.lineTo(cx + 10, cy - 20); g.lineTo(cx + 95, cy + 25); g.lineTo(cx + 95, cy + 38); g.lineTo(cx + 12, cy + 30);
    g.lineTo(cx + 35, cy + 70); g.lineTo(cx - 35, cy + 70); g.lineTo(cx - 12, cy + 30); g.lineTo(cx - 95, cy + 38); g.lineTo(cx - 95, cy + 25); g.lineTo(cx - 10, cy - 20); g.closePath(); g.stroke();
    const left = wpn ? wpn.missileCount : 0;
    const slots = [[-78, 20], [78, 20], [-50, 14], [50, 14]]; // fired outer pair first
    slots.forEach(([dx, dy], i) => {
      const present = i >= 4 - left;
      g.fillStyle = present ? '#3fe06a' : '#123d1f';
      g.fillRect(cx + dx - 4, cy + dy - 22, 8, 44);
    });
    g.restore();
    g.font = 'bold 22px Consolas, monospace'; g.textAlign = 'left';
    const top = y + 215 * k, dy = (y + h - 18 - top) / 4;
    const row = (i, label, value, c = '#3fe06a') => { g.fillStyle = '#8a95a3'; g.fillText(label, x + 22, top + i * dy); g.fillStyle = c; g.fillText(value, x + 150, top + i * dy); };
    row(0, 'GUN', String(wpn ? wpn.gunAmmo : 0));
    row(1, 'MSL', `${left}`);
    row(2, 'LOCK', wpn && wpn.lock ? wpn.lock.name.slice(0, 8) : '---', wpn && wpn.lock ? '#ff3b30' : '#3fe06a');
    row(3, 'KILLS', String(wpn ? wpn.kills : 0));
    row(4, 'ENG', `${Math.round(fm.spoolPos * 100)}%${fm.abPos > 0.3 ? ' A/B' : ''}`, fm.abPos > 0.3 ? '#ff9a2a' : '#3fe06a');
  }

  radarPage(g, x, y, w, h, s) {
    const fm = s.fm, range = 10000;
    const cx = x + w / 2, cy = y + h - 24, R = h - 60;
    g.save();
    g.beginPath(); g.rect(x, y, w, h); g.clip();
    g.strokeStyle = '#1f6b37'; g.lineWidth = 1.5;
    for (const f of [0.25, 0.5, 0.75, 1]) { g.beginPath(); g.arc(cx, cy, R * f, Math.PI * 1.17, Math.PI * 1.83); g.stroke(); }
    for (const a of [-60, -30, 0, 30, 60]) { const t = (a - 90) * DEG; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(t) * R, cy + Math.sin(t) * R); g.stroke(); }
    const hr = fm.heading * DEG;
    for (const c of s.contacts || []) {
      const dx = c.x - fm.pos.x, dz = c.z - fm.pos.z;
      // rotate into heading-up: forward = -z rotated by heading
      const fwd = dx * Math.sin(hr) - dz * Math.cos(hr), right = dx * Math.cos(hr) + dz * Math.sin(hr);
      if (fwd < 0 || Math.hypot(fwd, right) > range) continue;
      const px = cx + (right / range) * R, py = cy - (fwd / range) * R;
      g.fillStyle = c.kind === 'drone' ? '#ffb020' : '#5dd6ff';
      g.fillRect(px - 6, py - 6, 12, 12);
      if (c.locked) { g.strokeStyle = '#ff3b30'; g.lineWidth = 3; g.strokeRect(px - 12, py - 12, 24, 24); }
    }
    g.restore();
    g.fillStyle = '#3fe06a'; g.font = 'bold 20px Consolas, monospace'; g.textAlign = 'left';
    g.fillText('RDR 10 KM', x + 14, y + 26);
    g.textAlign = 'right'; g.fillText(`${String(Math.round(fm.heading) % 360).padStart(3, '0')}°`, x + w - 14, y + 26);
  }

  // ------------------------------------------------------------------ fighter HUD
  drawHud(g, s) {
    const fm = s.fm, S = 512, c = S / 2;
    const pxPerRad = (this.hudDist / this.hudSize) * S; // tan(angle) * dist / size -> pixels
    g.clearRect(0, 0, S, S);
    g.strokeStyle = g.fillStyle = '#5dff8a';
    g.lineWidth = 3;
    g.font = 'bold 28px Consolas, monospace';
    g.textBaseline = 'middle';
    // pitch ladder and horizon, true to scale, so they lie over the real horizon
    g.save();
    g.beginPath(); g.rect(60, 40, S - 120, S - 110); g.clip();
    g.translate(c, c);
    g.rotate(-fm.bank);
    const pitch = fm.pitchAngle;
    for (let deg = -30; deg <= 30; deg += 5) {
      const yy = Math.tan(pitch - deg * DEG) * pxPerRad;
      if (Math.abs(yy) > S) continue;
      if (deg === 0) { g.beginPath(); g.moveTo(-220, yy); g.lineTo(-40, yy); g.moveTo(40, yy); g.lineTo(220, yy); g.stroke(); continue; }
      g.setLineDash(deg < 0 ? [12, 10] : []);
      g.beginPath(); g.moveTo(-110, yy); g.lineTo(-40, yy); g.lineTo(-40, yy + (deg > 0 ? 12 : -12));
      g.moveTo(110, yy); g.lineTo(40, yy); g.lineTo(40, yy + (deg > 0 ? 12 : -12)); g.stroke();
      g.setLineDash([]);
      g.font = 'bold 20px Consolas, monospace'; g.textAlign = 'left';
      g.fillText(String(Math.abs(deg)), 118, yy);
    }
    g.restore();
    // boresight cross
    g.beginPath(); g.moveTo(c - 18, c); g.lineTo(c - 6, c); g.moveTo(c + 6, c); g.lineTo(c + 18, c); g.moveTo(c, c - 18); g.lineTo(c, c - 6); g.stroke();
    // speed and altitude boxes, heading, G
    g.font = 'bold 30px Consolas, monospace';
    g.textAlign = 'center';
    g.strokeRect(10, c - 22, 92, 44); g.fillText(String(Math.round(s.ias * KT)), 56, c);
    g.strokeRect(S - 112, c - 22, 102, 44); g.fillText(String(Math.round(fm.pos.y * FT / 10) * 10), S - 61, c);
    g.font = 'bold 24px Consolas, monospace';
    g.fillText(String(Math.round(fm.heading) % 360).padStart(3, '0'), c, 22);
    g.textAlign = 'left';
    g.fillText(`G ${(fm.onGround ? 1 : fm.gLoad).toFixed(1)}`, 14, S - 70);
    g.fillText(`M ${(fm.airspeed / 340).toFixed(2)}`, 14, S - 40);
    if (s.weapons) { g.textAlign = 'right'; g.fillText(`GUN ${s.weapons.gunAmmo}`, S - 14, S - 70); g.fillText(`MSL ${s.weapons.missileCount}`, S - 14, S - 40); }
  }
}

// ====================================================================== drawing helpers
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }

function dial(g, cx, cy, r, label) {
  g.fillStyle = '#2a2c30'; g.beginPath(); g.arc(cx, cy, r + 8, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#0c0d0f'; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
  if (label) { g.fillStyle = '#9aa3ad'; g.font = 'bold 15px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(label, cx, cy + r * 0.42); }
}

/** Tick marks from v0 to v1 every `step`, labels every `labelEvery` ticks, on an arc a0..a1 (degrees, canvas). */
function ticks(g, cx, cy, r, v0, v1, step, labelEvery, a0, a1, fmt) {
  g.strokeStyle = '#f0f0f0'; g.fillStyle = '#f0f0f0';
  g.font = 'bold 20px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
  let k = 0;
  for (let v = v0; v <= v1 + 1e-6; v += step, k++) {
    const a = (a0 + ((v - v0) / (v1 - v0)) * (a1 - a0)) * DEG;
    const major = k % labelEvery === 0;
    g.lineWidth = major ? 3 : 1.5;
    const r1 = r - (major ? 16 : 9);
    g.beginPath(); g.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); g.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.stroke();
    if (major && fmt) g.fillText(fmt(v), cx + Math.cos(a) * (r - 32), cy + Math.sin(a) * (r - 32));
  }
}

function arc(g, cx, cy, r, a0, a1, color, width = 8) {
  g.strokeStyle = color; g.lineWidth = width;
  g.beginPath(); g.arc(cx, cy, r, a0 * DEG, a1 * DEG); g.stroke();
}

function needle(g, cx, cy, len, angleDeg, color = '#f4f4f4', width = 5) {
  const a = angleDeg * DEG;
  g.strokeStyle = color; g.lineWidth = width; g.lineCap = 'round';
  g.beginPath(); g.moveTo(cx - Math.cos(a) * len * 0.18, cy - Math.sin(a) * len * 0.18); g.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len); g.stroke();
  g.fillStyle = '#333'; g.beginPath(); g.arc(cx, cy, 7, 0, Math.PI * 2); g.fill();
  g.lineCap = 'butt';
}

function asi(g, cx, cy, r, kt, maxKt, d) {
  dial(g, cx, cy, r, 'KNOTS');
  const ang = (v) => -90 + (clamp(v, 0, maxKt) / maxKt) * 320;
  const vs0 = (d.vApproach / 1.3) * KT, vfe = d.vApproach * 1.6 * KT, vs1 = (d.vApproach / 1.15) * KT, vno = d.vne * 0.8 * KT, vne = d.vne * KT;
  arc(g, cx, cy, r - 5, ang(vs0), ang(vfe), '#f0f0f0', 6);
  arc(g, cx, cy, r - 12, ang(vs1), ang(vno), '#2fbf4a', 8);
  arc(g, cx, cy, r - 12, ang(vno), ang(vne), '#f5c518', 8);
  arc(g, cx, cy, r - 12, ang(vne), ang(vne) + 2, '#ff3b30', 8);
  const step = maxKt > 400 ? 100 : maxKt > 140 ? 20 : 10;
  ticks(g, cx, cy, r, 0, maxKt, step / 2, 2, -90, 230, (v) => (v ? String(v) : ''));
  needle(g, cx, cy, r * 0.85, ang(kt));
}

function clock(g, cx, cy, r) {
  dial(g, cx, cy, r, '');
  ticks(g, cx, cy, r, 0, 60, 5, 3, -90, 270 - 30, (v) => String(v / 5 || 12));
  const d = new Date(), m = d.getMinutes() + d.getSeconds() / 60, hr = (d.getHours() % 12) + m / 60;
  needle(g, cx, cy, r * 0.5, -90 + hr * 30, '#f0f0f0', 6);
  needle(g, cx, cy, r * 0.8, -90 + m * 6, '#f0f0f0', 4);
  needle(g, cx, cy, r * 0.85, -90 + d.getSeconds() * 6, '#ff5a3a', 2);
}

function adi(g, cx, cy, r, pitch, bank) {
  g.fillStyle = '#2a2c30'; g.beginPath(); g.arc(cx, cy, r + 8, 0, Math.PI * 2); g.fill();
  g.save();
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.clip();
  g.translate(cx, cy);
  g.rotate(-bank);
  const px = r / (25 * DEG);
  g.translate(0, pitch * px);
  g.fillStyle = '#3d8ad8'; g.fillRect(-r * 3, -r * 6, r * 6, r * 6);
  g.fillStyle = '#7a4f28'; g.fillRect(-r * 3, 0, r * 6, r * 6);
  g.strokeStyle = '#fff'; g.lineWidth = 3;
  g.beginPath(); g.moveTo(-r * 2, 0); g.lineTo(r * 2, 0); g.stroke();
  g.lineWidth = 2; g.fillStyle = '#fff'; g.font = 'bold 14px Arial'; g.textAlign = 'left'; g.textBaseline = 'middle';
  for (let deg = -30; deg <= 30; deg += 5) {
    if (!deg) continue;
    const y = -deg * DEG * px, w = deg % 10 === 0 ? 30 : 14;
    g.beginPath(); g.moveTo(-w, y); g.lineTo(w, y); g.stroke();
    if (deg % 10 === 0) g.fillText(String(Math.abs(deg)), w + 4, y);
  }
  g.restore();
  // bank scale
  g.save(); g.translate(cx, cy);
  g.strokeStyle = '#fff'; g.lineWidth = 3;
  for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    const t = (a - 90) * DEG, r1 = a % 30 === 0 ? r - 18 : r - 10;
    g.beginPath(); g.moveTo(Math.cos(t) * r, Math.sin(t) * r); g.lineTo(Math.cos(t) * r1, Math.sin(t) * r1); g.stroke();
  }
  g.rotate(-bank);
  g.fillStyle = '#ffb020';
  g.beginPath(); g.moveTo(0, -r + 20); g.lineTo(-9, -r + 34); g.lineTo(9, -r + 34); g.closePath(); g.fill();
  g.restore();
  // fixed aircraft symbol
  g.strokeStyle = '#ffb020'; g.lineWidth = 6; g.lineCap = 'round';
  g.beginPath(); g.moveTo(cx - 60, cy); g.lineTo(cx - 22, cy); g.lineTo(cx - 12, cy + 12); g.moveTo(cx + 60, cy); g.lineTo(cx + 22, cy); g.lineTo(cx + 12, cy + 12); g.stroke();
  g.fillStyle = '#ffb020'; g.beginPath(); g.arc(cx, cy, 5, 0, Math.PI * 2); g.fill();
  g.lineCap = 'butt';
}

function altimeter(g, cx, cy, r, ft) {
  dial(g, cx, cy, r, 'ALT');
  ticks(g, cx, cy, r, 0, 1000, 20, 5, -90, 270 - 7.2, (v) => String(v / 100));
  g.fillStyle = '#0c0d0f'; g.fillRect(cx - 40, cy + 14, 80, 30);
  g.fillStyle = '#f0f0f0'; g.font = 'bold 22px Consolas, monospace'; g.textAlign = 'center';
  g.fillText(String(Math.max(0, Math.round(ft / 10) * 10)), cx, cy + 30);
  const f = Math.max(0, ft);
  needle(g, cx, cy, r * 0.55, -90 + ((f % 10000) / 10000) * 360, '#f0f0f0', 8);
  needle(g, cx, cy, r * 0.86, -90 + ((f % 1000) / 1000) * 360, '#f0f0f0', 4);
}

function turnCoordinator(g, cx, cy, r, rate, slip) {
  dial(g, cx, cy, r, '');
  g.fillStyle = '#f0f0f0'; g.font = 'bold 16px Arial'; g.textAlign = 'center';
  g.fillText('TURN COORDINATOR', cx, cy - r * 0.55);
  g.fillText('L', cx - r * 0.72, cy + r * 0.32); g.fillText('R', cx + r * 0.72, cy + r * 0.32);
  g.strokeStyle = '#f0f0f0'; g.lineWidth = 4;
  // marks for wings level and for a standard-rate turn (20° down), on both sides
  for (const a of [0, 20]) {
    const c = Math.cos(a * DEG), sn = Math.sin(a * DEG);
    for (const side of [-1, 1]) { g.beginPath(); g.moveTo(cx + side * c * r * 0.82, cy + sn * r * 0.82); g.lineTo(cx + side * c * r * 0.95, cy + sn * r * 0.95); g.stroke(); }
  }
  // little aircraft banked by turn rate: standard rate (3°/s) lines up with the marks
  g.save(); g.translate(cx, cy); g.rotate(clamp(rate / 3, -2, 2) * 20 * DEG);
  g.strokeStyle = '#f0f0f0'; g.lineWidth = 6; g.lineCap = 'round';
  g.beginPath(); g.moveTo(-r * 0.75, 0); g.lineTo(r * 0.75, 0); g.moveTo(0, -14); g.lineTo(0, 0); g.moveTo(-18, -12); g.lineTo(18, -12); g.stroke();
  g.fillStyle = '#f0f0f0'; g.beginPath(); g.arc(0, 0, 10, 0, Math.PI * 2); g.fill();
  g.restore(); g.lineCap = 'butt';
  // inclinometer ball
  const by = cy + r * 0.5;
  g.fillStyle = '#2a2c30'; roundRect(g, cx - 55, by - 13, 110, 26, 13); g.fill();
  g.strokeStyle = '#888'; g.lineWidth = 2; g.beginPath(); g.moveTo(cx - 14, by - 13); g.lineTo(cx - 14, by + 13); g.moveTo(cx + 14, by - 13); g.lineTo(cx + 14, by + 13); g.stroke();
  g.fillStyle = '#111'; g.strokeStyle = '#ddd'; g.beginPath(); g.arc(cx - slip * 40, by, 11, 0, Math.PI * 2); g.fill(); g.stroke();
}

function headingIndicator(g, cx, cy, r, hdg, bug) {
  dial(g, cx, cy, r, '');
  g.save(); g.translate(cx, cy); g.rotate(-hdg * DEG);
  g.strokeStyle = '#f0f0f0'; g.fillStyle = '#f0f0f0'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let a = 0; a < 360; a += 5) {
    const major = a % 10 === 0;
    g.lineWidth = major ? 3 : 1.5;
    const t = (a - 90) * DEG;
    g.beginPath(); g.moveTo(Math.cos(t) * r, Math.sin(t) * r); g.lineTo(Math.cos(t) * (r - (major ? 14 : 8)), Math.sin(t) * (r - (major ? 14 : 8))); g.stroke();
    if (a % 30 === 0) {
      g.save(); g.rotate(a * DEG); g.translate(0, -r + 32);
      g.font = a % 90 === 0 ? 'bold 24px Arial' : 'bold 18px Arial';
      g.fillText(a % 90 === 0 ? 'NESW'[a / 90] : String(a / 10), 0, 0);
      g.restore();
    }
  }
  if (bug !== null) { g.save(); g.rotate(bug * DEG); g.fillStyle = '#ff6ad5'; g.fillRect(-9, -r, 18, 10); g.restore(); }
  g.restore();
  g.fillStyle = '#ffb020';
  g.beginPath(); g.moveTo(cx, cy - r + 2); g.lineTo(cx - 8, cy - r - 10); g.lineTo(cx + 8, cy - r - 10); g.closePath(); g.fill();
  g.strokeStyle = '#ffb020'; g.lineWidth = 4;
  g.beginPath(); g.moveTo(cx, cy - 30); g.lineTo(cx, cy + 30); g.moveTo(cx - 25, cy - 5); g.lineTo(cx + 25, cy - 5); g.moveTo(cx - 10, cy + 25); g.lineTo(cx + 10, cy + 25); g.stroke();
}

function vsi(g, cx, cy, r, fpm, max, label) {
  dial(g, cx, cy, r, '');
  g.fillStyle = '#9aa3ad'; g.font = 'bold 15px Arial'; g.textAlign = 'center'; g.fillText(label, cx + 10, cy - 30);
  const ang = (v) => 180 + (clamp(v, -max, max) / max) * 170;
  g.strokeStyle = '#f0f0f0'; g.fillStyle = '#f0f0f0';
  for (let v = -max; v <= max; v += max / 8) {
    const a = ang(v) * DEG, major = Math.abs(v) % (max / 4) < 1;
    g.lineWidth = major ? 3 : 1.5;
    g.beginPath(); g.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); g.lineTo(cx + Math.cos(a) * (r - (major ? 15 : 8)), cy + Math.sin(a) * (r - (major ? 15 : 8))); g.stroke();
    if (major) { g.font = 'bold 18px Arial'; g.fillText(String(Math.abs(v / 100)), cx + Math.cos(a) * (r - 32), cy + Math.sin(a) * (r - 32)); }
  }
  needle(g, cx, cy, r * 0.85, ang(fpm));
}

// ---------------------------------------------------------------- glass helpers
function pfd(g, x, y, w, h, s, d) {
  const fm = s.fm;
  const ax = x + 62, ay = y + 38, aw = w - 132, ah = h - 38 - 50;
  const cx = ax + aw / 2, cy = ay + ah / 2;
  const px = Math.max(ah, 200) / (40 * DEG);
  g.save();
  g.beginPath(); g.rect(ax, ay, aw, ah); g.clip();
  g.translate(cx, cy); g.rotate(-fm.bank); g.translate(0, fm.pitchAngle * px);
  g.fillStyle = '#2f7fd6'; g.fillRect(-w * 2, -h * 4, w * 4, h * 4);
  g.fillStyle = '#7a4f28'; g.fillRect(-w * 2, 0, w * 4, h * 4);
  g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.moveTo(-w, 0); g.lineTo(w, 0); g.stroke();
  g.fillStyle = '#fff'; g.font = 'bold 13px Arial'; g.textAlign = 'left'; g.textBaseline = 'middle';
  for (let deg = -40; deg <= 40; deg += 5) {
    if (!deg) continue;
    const yy = -deg * DEG * px, ww = deg % 10 === 0 ? 34 : 16;
    g.beginPath(); g.moveTo(-ww, yy); g.lineTo(ww, yy); g.stroke();
    if (deg % 10 === 0) g.fillText(String(Math.abs(deg)), ww + 4, yy);
  }
  g.restore();
  g.strokeStyle = '#ffd24a'; g.lineWidth = 5;
  g.beginPath(); g.moveTo(cx - 60, cy); g.lineTo(cx - 20, cy); g.lineTo(cx - 20, cy + 10); g.moveTo(cx + 60, cy); g.lineTo(cx + 20, cy); g.lineTo(cx + 20, cy + 10); g.stroke();
  g.fillStyle = '#ffd24a'; g.fillRect(cx - 4, cy - 4, 8, 8);
  // speed tape
  const kt = s.ias * KT;
  tape(g, x + 6, ay, 52, ah, kt, 10, 4, (v) => (v >= 0 ? String(v) : ''), 'left');
  if (s.ap.engaged) { g.fillStyle = '#ff6ad5'; const by = ay + ah / 2 - (s.ap.targetSpeed * KT - kt) * 4; if (by > ay && by < ay + ah) g.fillRect(x + 50, by - 4, 10, 8); }
  // altitude tape
  const ft = fm.pos.y * FT;
  tape(g, x + w - 64, ay, 58, ah, ft, 100, 0.4, (v) => String(v), 'right');
  if (s.ap.engaged && d.engine !== 'none') { g.fillStyle = '#ff6ad5'; const by = ay + ah / 2 - (s.ap.targetAlt * FT - ft) * 0.4; if (by > ay && by < ay + ah) g.fillRect(x + w - 70, by - 4, 10, 8); }
  // heading strip
  const hy = ay + ah + 8;
  g.save(); g.beginPath(); g.rect(ax, hy, aw, 36); g.clip();
  g.fillStyle = '#1a1d22'; g.fillRect(ax, hy, aw, 36);
  g.strokeStyle = g.fillStyle = '#f0f0f0'; g.font = 'bold 15px Arial'; g.textAlign = 'center';
  for (let a = Math.floor(fm.heading / 5) * 5 - 40; a <= fm.heading + 40; a += 5) {
    const xx = cx + (a - fm.heading) * 4;
    g.lineWidth = 2; g.beginPath(); g.moveTo(xx, hy); g.lineTo(xx, hy + (a % 10 === 0 ? 14 : 8)); g.stroke();
    if (a % 10 === 0) g.fillText(String(((a % 360) + 360) % 360 / 10 | 0).padStart(2, '0'), xx, hy + 25);
  }
  g.restore();
  g.fillStyle = '#ffd24a'; g.beginPath(); g.moveTo(cx, hy + 2); g.lineTo(cx - 7, hy - 8); g.lineTo(cx + 7, hy - 8); g.closePath(); g.fill();
  // mode annunciations and vertical speed
  g.font = 'bold 17px Consolas, monospace'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = s.ap.engaged ? '#3fe06a' : '#8a95a3';
  g.fillText(s.ap.engaged ? `${s.ap.autoThrottle ? 'SPEED' : 'MAN THR'} | HDG ${String(Math.round(s.ap.targetHeading) % 360).padStart(3, '0')} | ALT` : 'AP OFF', x + w / 2, y + 20);
  g.fillStyle = '#f0f0f0'; g.font = 'bold 15px Consolas'; g.textAlign = 'right';
  const vs = Math.round(fm.verticalSpeed * FPM / 50) * 50;
  g.fillText(`VS ${vs > 0 ? '+' : ''}${vs}`, ax + aw - 4, ay + ah - 12);
  g.textAlign = 'left'; g.fillText(`GS ${Math.round(fm.groundSpeed * KT)}`, ax + 4, ay + ah - 12);
}

function tape(g, x, y, w, h, value, step, pxPerUnit, fmt, side) {
  g.save();
  g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.fillStyle = '#3a3f47'; g.fillRect(x, y, w, h);
  g.strokeStyle = g.fillStyle = '#f0f0f0'; g.font = 'bold 15px Consolas, monospace'; g.textBaseline = 'middle';
  g.textAlign = side === 'left' ? 'right' : 'left';
  const range = h / 2 / pxPerUnit;
  const start = Math.floor((value - range) / step) * step;
  for (let v = start; v <= value + range; v += step) {
    const yy = y + h / 2 - (v - value) * pxPerUnit;
    g.lineWidth = 2;
    if (side === 'left') { g.beginPath(); g.moveTo(x + w - 10, yy); g.lineTo(x + w, yy); g.stroke(); if (v % (step * 2) === 0) g.fillText(fmt(v), x + w - 12, yy); }
    else { g.beginPath(); g.moveTo(x, yy); g.lineTo(x + 10, yy); g.stroke(); if (v % (step * 2) === 0) g.fillText(fmt(v), x + 12, yy); }
  }
  g.restore();
  // current value box
  g.fillStyle = '#000'; g.strokeStyle = '#f0f0f0'; g.lineWidth = 2;
  g.fillRect(x - 2, y + h / 2 - 16, w + 4, 32); g.strokeRect(x - 2, y + h / 2 - 16, w + 4, 32);
  g.fillStyle = '#3fe06a'; g.font = 'bold 19px Consolas, monospace'; g.textAlign = 'center';
  g.fillText(String(Math.round(value / (step >= 100 ? 10 : 1)) * (step >= 100 ? 10 : 1)), x + w / 2, y + h / 2 + 1);
}

function nd(g, x, y, w, h, s, range) {
  const fm = s.fm;
  const cx = x + w / 2, cy = y + h - 30, R = h - 90;
  const hr = fm.heading * DEG;
  g.save();
  g.beginPath(); g.rect(x, y, w, h); g.clip();
  // compass arc
  g.strokeStyle = g.fillStyle = '#f0f0f0'; g.lineWidth = 2;
  g.beginPath(); g.arc(cx, cy, R, Math.PI * 1.1, Math.PI * 1.9); g.stroke();
  g.font = 'bold 16px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let a = 0; a < 360; a += 10) {
    const rel = (a - fm.heading) * DEG - Math.PI / 2;
    if (Math.cos(rel + Math.PI / 2) < Math.cos(0.42 * Math.PI)) continue;
    g.beginPath(); g.moveTo(cx + Math.cos(rel) * R, cy + Math.sin(rel) * R); g.lineTo(cx + Math.cos(rel) * (R - (a % 30 ? 8 : 15)), cy + Math.sin(rel) * (R - (a % 30 ? 8 : 15))); g.stroke();
    if (a % 30 === 0) g.fillText(String(a / 10), cx + Math.cos(rel) * (R - 30), cy + Math.sin(rel) * (R - 30));
  }
  g.strokeStyle = '#3a3f47'; g.beginPath(); g.arc(cx, cy, R / 2, Math.PI * 1.1, Math.PI * 1.9); g.stroke();
  // airports and runways
  const toPx = (wx, wz) => {
    const dx = wx - fm.pos.x, dz = wz - fm.pos.z;
    const fwd = dx * Math.sin(hr) - dz * Math.cos(hr), right = dx * Math.cos(hr) + dz * Math.sin(hr);
    return [cx + (right / range) * R, cy - (fwd / range) * R];
  };
  for (const a of AIRPORTS) {
    const [x1, y1] = toPx(a.x - a.dir.x * a.length / 2, a.z - a.dir.z * a.length / 2);
    const [x2, y2] = toPx(a.x + a.dir.x * a.length / 2, a.z + a.dir.z * a.length / 2);
    g.strokeStyle = '#5dd6ff'; g.lineWidth = 4; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    const [lx, ly] = toPx(a.x, a.z);
    g.fillStyle = '#5dd6ff'; g.font = '14px Arial'; g.fillText(a.id.toUpperCase(), lx + 30, ly);
  }
  for (const c of s.contacts || []) {
    if (c.kind === 'drone') continue;
    const [px, py] = toPx(c.x, c.z);
    g.fillStyle = '#ffffff'; g.beginPath(); g.moveTo(px, py - 7); g.lineTo(px + 6, py + 5); g.lineTo(px - 6, py + 5); g.closePath(); g.fill();
  }
  // heading bug
  if (s.ap.engaged) {
    const rel = (s.ap.targetHeading - fm.heading) * DEG - Math.PI / 2;
    g.fillStyle = '#ff6ad5'; g.save(); g.translate(cx + Math.cos(rel) * R, cy + Math.sin(rel) * R); g.rotate(rel + Math.PI / 2); g.fillRect(-8, -4, 16, 8); g.restore();
  }
  g.restore();
  // own aircraft
  g.strokeStyle = '#ffd24a'; g.lineWidth = 4;
  g.beginPath(); g.moveTo(cx, cy - 18); g.lineTo(cx, cy + 14); g.moveTo(cx - 16, cy - 4); g.lineTo(cx + 16, cy - 4); g.moveTo(cx - 7, cy + 12); g.lineTo(cx + 7, cy + 12); g.stroke();
  // speeds and wind
  g.fillStyle = '#f0f0f0'; g.font = 'bold 17px Consolas, monospace'; g.textAlign = 'left';
  g.fillText(`GS ${Math.round(fm.groundSpeed * KT)}  TAS ${Math.round(fm.airspeed * KT)}`, x + 10, y + 22);
  if (s.wind) {
    g.fillText(`${String(Math.round(s.wind.dirFrom) % 360).padStart(3, '0')}°/${Math.round(s.wind.speed * KT)}`, x + 10, y + 46);
    const a = (s.wind.dirFrom + 180 - fm.heading) * DEG; // where the air goes, relative to the nose
    const ax = x + 30, ay = y + 78;
    g.save(); g.translate(ax, ay); g.rotate(a);
    g.strokeStyle = '#f0f0f0'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, -16); g.lineTo(0, 16); g.moveTo(-6, 9); g.lineTo(0, 16); g.lineTo(6, 9); g.stroke();
    g.restore();
  }
  g.textAlign = 'right'; g.fillText(`${range / 1000} KM`, x + w - 10, y + 22);
}
