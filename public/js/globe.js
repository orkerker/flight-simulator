// Interactive globe for choosing where to take off and land: drag to turn, wheel to zoom,
// click an airport (yellow dot) or anywhere on the planet.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { landPolygons, interpolate, distance, AIRPORT_LIST, EARTH_R } from './geo.js';

const DEG = Math.PI / 180;

/** Unit vector for a latitude / longitude (matches three.js SphereGeometry's texture mapping). */
export function toVec(lat, lon, r = 1, out = new THREE.Vector3()) {
  const phi = (lon + 180) * DEG, c = Math.cos(lat * DEG);
  return out.set(-Math.cos(phi) * c * r, Math.sin(lat * DEG) * r, Math.sin(phi) * c * r);
}
export function toLatLon(v) {
  const n = v.clone().normalize();
  const lat = Math.asin(Math.max(-1, Math.min(1, n.y))) / DEG;
  let lon = Math.atan2(n.z, -n.x) / DEG - 180;
  if (lon < -180) lon += 360;
  return { lat, lon };
}

// ---------- planet texture ----------
function earthTexture() {
  const W = 4096, H = 2048;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const px = (lon, lat) => [((lon + 180) / 360) * W, ((90 - lat) / 180) * H];
  // ocean: deep blue, a little lighter toward the poles
  const sea = g.createLinearGradient(0, 0, 0, H);
  sea.addColorStop(0, '#2a4f6e'); sea.addColorStop(0.2, '#123a5e'); sea.addColorStop(0.5, '#0d3358'); sea.addColorStop(0.8, '#123a5e'); sea.addColorStop(1, '#3a5f7a');
  g.fillStyle = sea; g.fillRect(0, 0, W, H);
  const land = new Path2D();
  for (const p of landPolygons()) {
    for (const r of p.rings) {
      r.forEach(([lon, lat], i) => { const [x, y] = px(lon, lat); if (i) land.lineTo(x, y); else land.moveTo(x, y); });
      land.closePath();
    }
  }
  // shallow water glow along the coasts
  g.save();
  g.shadowColor = 'rgba(70, 160, 200, 0.55)'; g.shadowBlur = 18;
  g.fillStyle = '#3d7a3a'; g.fill(land, 'evenodd');
  g.restore();
  // land colors by latitude, then deserts, rainforests and ice painted inside the coastline
  g.save();
  g.clip(land, 'evenodd');
  const band = g.createLinearGradient(0, 0, 0, H);
  const stops = [[90, '#f2f5f7'], [72, '#e4eaee'], [64, '#9aa58a'], [55, '#5f7d45'], [42, '#5d8040'], [33, '#8d8a55'], [22, '#9a8a5c'], [10, '#3f7a34'], [0, '#2f6b2c'], [-10, '#3f7a34'], [-22, '#8f8457'], [-35, '#6f8a4a'], [-50, '#6a7f55'], [-60, '#d7dee3'], [-90, '#f2f5f7']];
  for (const [lat, col] of stops) band.addColorStop((90 - lat) / 180, col);
  g.fillStyle = band; g.fillRect(0, 0, W, H);
  const blob = (lat, lon, rx, ry, col, a = 0.85) => {
    const [x, y] = px(lon, lat);
    const sx = (rx / 360) * W, sy = (ry / 180) * H;
    g.save(); g.translate(x, y); g.scale(1, sy / sx);
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, sx);
    gr.addColorStop(0, col.replace('A', a)); gr.addColorStop(0.6, col.replace('A', a * 0.7)); gr.addColorStop(1, col.replace('A', 0));
    g.fillStyle = gr; g.beginPath(); g.arc(0, 0, sx, 0, Math.PI * 2); g.fill(); g.restore();
  };
  const sand = 'rgba(214,183,122,A)', red = 'rgba(196,132,82,A)', jungle = 'rgba(28,84,32,A)', ice = 'rgba(244,247,250,A)', steppe = 'rgba(160,150,100,A)';
  blob(23, 12, 26, 10, sand, 0.95); blob(25, 30, 10, 8, sand); blob(22, 46, 14, 9, sand, 0.9); blob(30, 38, 8, 5, sand, 0.7);
  blob(42, 98, 18, 7, steppe, 0.8); blob(32, 64, 9, 5, sand, 0.7); blob(-24, 128, 18, 9, red, 0.95); blob(-23, 20, 7, 6, sand, 0.6);
  blob(36, -112, 9, 7, red, 0.6); blob(-24, -69, 3, 9, sand, 0.6); blob(27, 72, 5, 4, sand, 0.6); blob(40, 60, 9, 5, steppe, 0.6);
  blob(-5, -62, 20, 11, jungle, 0.9); blob(0, 22, 12, 8, jungle, 0.85); blob(0, 112, 16, 8, jungle, 0.75); blob(-3, 140, 7, 5, jungle, 0.7);
  blob(73, -41, 14, 10, ice, 1); blob(-82, 0, 360, 14, ice, 1); blob(78, 100, 40, 6, ice, 0.4);
  g.restore();
  // coastlines and a faint grid
  g.strokeStyle = 'rgba(235, 245, 220, 0.35)'; g.lineWidth = 1.2; g.stroke(land);
  g.strokeStyle = 'rgba(255, 255, 255, 0.07)'; g.lineWidth = 1;
  for (let lon = -180; lon <= 180; lon += 30) { const [x] = px(lon, 0); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
  for (let lat = -60; lat <= 60; lat += 30) { const [, y] = px(0, lat); g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function glowSprite(color) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, color); gr.addColorStop(0.35, color); gr.addColorStop(0.5, 'rgba(255,255,255,0.9)'); gr.addColorStop(0.62, 'rgba(0,0,0,0.6)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, sizeAttenuation: false }));
}

export class Globe {
  /**
   * canvas: where to draw. tip: an element for hover labels.
   * onPick(place): an airport from AIRPORT_LIST, or { lat, lon } for any other point.
   */
  constructor(canvas, tip, onPick) {
    this.canvas = canvas; this.tip = tip; this.onPick = onPick;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
    this.camera.position.copy(toVec(32, 35, 3.2));
    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, { enablePan: false, enableDamping: true, dampingFactor: 0.08, minDistance: 1.18, maxDistance: 5, zoomSpeed: 0.8 });

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    this.sunLight = new THREE.DirectionalLight(0xffffff, 1.6);
    this.scene.add(this.sunLight);

    this.earth = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 64), new THREE.MeshPhongMaterial({ color: 0xffffff, specular: 0x1a2a3a, shininess: 18 }));
    this.scene.add(this.earth);
    // atmosphere: a soft blue rim
    const atmo = new THREE.Mesh(new THREE.SphereGeometry(1.035, 64, 32), new THREE.ShaderMaterial({
      side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position,1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'varying vec3 vN; varying vec3 vV; void main(){ float k = pow(max(0.0, 0.62 - dot(vN, vV)), 2.5); gl_FragColor = vec4(0.35, 0.62, 1.0, 1.0) * k * 1.6; }',
    }));
    this.scene.add(atmo);

    // airports
    const pos = new Float32Array(AIRPORT_LIST.length * 3);
    AIRPORT_LIST.forEach((a, i) => toVec(a.lat, a.lon, 1.002).toArray(pos, i * 3));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.dots = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffd24a, size: 5, sizeAttenuation: false }));
    this.scene.add(this.dots);
    this.fromMark = glowSprite('#3dff8a'); this.toMark = glowSprite('#ff5a4a');
    for (const m of [this.fromMark, this.toMark]) { m.scale.setScalar(0.045); m.visible = false; m.renderOrder = 5; this.scene.add(m); }
    this.arc = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 }));
    this.scene.add(this.arc);
    this.labels = [];

    this.textureReady = false;
    this.anim = null;
    this.down = null;
    canvas.addEventListener('pointerdown', (e) => { this.down = { x: e.clientX, y: e.clientY }; this.stopAnim(); });
    canvas.addEventListener('pointerup', (e) => {
      if (this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) < 6) this.pick(e);
      this.down = null;
    });
    canvas.addEventListener('pointermove', (e) => this.hover(e));
    canvas.addEventListener('pointerleave', () => { this.tip.style.display = 'none'; });
    canvas.addEventListener('wheel', () => this.stopAnim(), { passive: true });
  }

  /** Paint the planet (once the coastlines have loaded). */
  buildTexture() {
    if (this.textureReady) return;
    this.textureReady = true;
    this.earth.material.map = earthTexture();
    this.earth.material.needsUpdate = true;
  }

  stopAnim() { this.anim = null; }

  /** Turn the globe to face a place. */
  focus(lat, lon, dist = null) {
    const from = this.camera.position.clone();
    const r = dist ?? Math.min(from.length(), 2.6);
    this.anim = { t: 0, from, to: toVec(lat, lon, r) };
  }

  setRoute(from, to) {
    this.route = { from, to };
    this.fromMark.visible = !!from; this.toMark.visible = !!to;
    if (from) toVec(from.lat, from.lon, 1.004, this.fromMark.position);
    if (to) toVec(to.lat, to.lon, 1.004, this.toMark.position);
    if (from && to) {
      const d = distance(from, to) / EARTH_R;
      const pts = [];
      for (let i = 0; i <= 128; i++) {
        const t = i / 128, p = interpolate(from, to, t);
        pts.push(toVec(p.lat, p.lon, 1.004 + Math.sin(Math.PI * t) * Math.min(0.22, d * 0.18)));
      }
      this.arc.geometry.dispose();
      this.arc.geometry = new THREE.BufferGeometry().setFromPoints(pts);
      this.arc.visible = true;
    } else this.arc.visible = false;
  }

  screenOf(v) {
    const p = v.clone().project(this.camera);
    const r = this.canvas.getBoundingClientRect();
    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
  }
  facing(v) { return v.clone().normalize().dot(this.camera.position.clone().normalize()) > 0.12; }

  nearestDot(e, px = 11) {
    let best = null, bd = px;
    const v = new THREE.Vector3();
    for (const a of AIRPORT_LIST) {
      toVec(a.lat, a.lon, 1, v);
      if (!this.facing(v)) continue;
      const s = this.screenOf(v);
      const d = Math.hypot(s.x - e.clientX, s.y - e.clientY);
      if (d < bd) { bd = d; best = a; }
    }
    return best;
  }

  pointOn(e) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = ray.intersectObject(this.earth)[0];
    return hit ? toLatLon(hit.point) : null;
  }

  pick(e) {
    const a = this.nearestDot(e);
    if (a) { this.onPick(a); return; }
    const p = this.pointOn(e);
    if (!p) return;
    // a click close to an airport means that airport
    let best = null, bd = 25000;
    for (const ap of AIRPORT_LIST) { const d = distance(p, ap); if (d < bd) { bd = d; best = ap; } }
    this.onPick(best || p);
  }

  hover(e) {
    if (this.down) { this.tip.style.display = 'none'; return; }
    const a = this.nearestDot(e);
    this.canvas.style.cursor = a ? 'pointer' : 'grab';
    if (!a) { this.tip.style.display = 'none'; return; }
    const r = this.canvas.getBoundingClientRect();
    this.tip.textContent = `${a.he} · ${a.code}`;
    this.tip.style.display = 'block';
    this.tip.style.left = `${e.clientX - r.left}px`;
    this.tip.style.top = `${e.clientY - r.top - 30}px`;
  }

  render(dt) {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    const size = this.renderer.getSize(new THREE.Vector2());
    if (size.x !== w || size.y !== h) {
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    if (this.anim) {
      this.anim.t = Math.min(1, this.anim.t + dt / 0.9);
      const k = this.anim.t * this.anim.t * (3 - 2 * this.anim.t);
      const len = this.anim.from.length() + (this.anim.to.length() - this.anim.from.length()) * k;
      this.camera.position.copy(this.anim.from).normalize().lerp(this.anim.to.clone().normalize(), k).normalize().multiplyScalar(len);
      if (this.anim.t >= 1) this.anim = null;
    }
    const dist = this.camera.position.length();
    this.controls.rotateSpeed = Math.max(0.08, (dist - 1) * 0.35);
    this.controls.update();
    // light from over the viewer's shoulder
    this.sunLight.position.copy(this.camera.position).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.5).add(new THREE.Vector3(0, 1.5, 0));
    const pulse = 0.045 + Math.sin(performance.now() / 260) * 0.006;
    this.fromMark.scale.setScalar(pulse); this.toMark.scale.setScalar(pulse);
    this.dots.material.size = dist < 1.8 ? 7 : 5;
    this.renderer.render(this.scene, this.camera);
  }
}
