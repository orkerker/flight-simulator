// Scenery: terrain mesh, sea, sky, runways, airports, trees, town and clouds.
import * as THREE from 'three';
import { WORLD_SIZE, SEGMENTS, CELL, HALF, AIRPORTS, makeRandom, makeNoise } from './terrain.js';

const DEG = Math.PI / 180;
export const SKY = { top: new THREE.Color(0x2f6fc4), horizon: new THREE.Color(0xb9d3ea), bottom: new THREE.Color(0x8aa6bf) };
export const SUN_DIR = new THREE.Vector3(-0.45, 0.75, 0.35).normalize();

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ---------- colors ----------
const C = {
  deep: new THREE.Color(0x5b6a5a), sand: new THREE.Color(0xd8c992), grassLow: new THREE.Color(0x6b9a44),
  grassDark: new THREE.Color(0x4a7a33), dry: new THREE.Color(0x9b9a5e), rock: new THREE.Color(0x7c7466),
  rockDark: new THREE.Color(0x5e584f), snow: new THREE.Color(0xf4f6f8), field: new THREE.Color(0xa7a35a),
};

function groundColor(out, h, slope, n, n2) {
  if (h < 1.5) return out.copy(C.sand).lerp(C.deep, smoothstep(0, -40, h));
  out.copy(C.grassLow).lerp(C.grassDark, 0.5 + 0.5 * n);
  if (n2 > 0.35 && h < 300 && slope < 0.08) out.lerp(C.field, 0.7);           // farmland patches
  out.lerp(C.sand, smoothstep(6, 1.5, h));                                       // beaches
  out.lerp(C.dry, smoothstep(350, 700, h));
  out.lerp(n > 0 ? C.rock : C.rockDark, Math.max(smoothstep(0.45, 0.75, slope), smoothstep(800, 1100, h)));
  out.lerp(C.snow, smoothstep(1250, 1400, h + n * 80) * (1 - smoothstep(0.7, 1.0, slope)));
  return out;
}

function detailTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(256, 256);
  const rnd = makeRandom(5);
  for (let i = 0; i < 256 * 256; i++) {
    const v = 215 + rnd() * 40;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(SEGMENTS * 1.5, SEGMENTS * 1.5);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function buildTerrainMesh(terrain) {
  const geo = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, SEGMENTS, SEGMENTS);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const col = new THREE.Color();
  const n1 = makeNoise(77), n2 = makeNoise(78);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const c = Math.round((x + HALF) / CELL), r = Math.round((z + HALF) / CELL);
    const h = terrain.gridHeight(c, r);
    pos.setY(i, h);
    const sx = terrain.gridHeight(c + 1, r) - terrain.gridHeight(c - 1, r);
    const sz = terrain.gridHeight(c, r + 1) - terrain.gridHeight(c, r - 1);
    const slope = Math.atan(Math.hypot(sx, sz) / (2 * CELL));
    groundColor(col, h, slope, n1(x / 700, z / 700), n2(x / 1500, z / 1500));
    colors.set([col.r, col.g, col.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, map: detailTexture() }));
  m.receiveShadow = true;
  return m;
}

// ---------- runways ----------
// The runway surface is a short texture repeated along its length (edge lines + centerline);
// thresholds, numbers and aiming points are separate high-resolution decals.
function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;
  return tex;
}

function runwayBaseTexture(a) {
  const tex = canvasTexture(256, 256, (g, W, H) => {
    g.fillStyle = '#3c3e42'; g.fillRect(0, 0, W, H);
    const rnd = makeRandom(a.length);
    for (let i = 0; i < 6000; i++) { g.fillStyle = `rgba(${rnd() < 0.5 ? '0,0,0' : '255,255,255'},0.07)`; g.fillRect(rnd() * W, rnd() * H, 2, 2); }
    for (let i = 0; i < 6; i++) { g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(W * (0.38 + rnd() * 0.24), 0, 3 + rnd() * 5, H); } // tire marks
    const mx = W / a.width, my = H / 50;
    g.fillStyle = '#e8e8e8';
    g.fillRect(1 * mx, 0, 0.9 * mx, H); g.fillRect(W - 1.9 * mx, 0, 0.9 * mx, H);
    g.fillRect(W / 2 - 0.45 * mx, 10 * my, 0.9 * mx, 30 * my);
  });
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, a.length / 50);
  return tex;
}

/** Threshold stripes and runway number, 70 m long, threshold at the bottom of the image. */
function runwayEndTexture(a, label) {
  return canvasTexture(256, 512, (g, W, H) => {
    const mx = W / a.width, my = H / 70;
    const y = (m) => H - m * my; // meters from the threshold -> canvas y
    g.fillStyle = '#ececec';
    const keys = 8, keyW = 1.8, gap = (a.width - 6 - keys * keyW) / (keys - 1 + 1.5);
    for (let k = 0; k < keys; k++) {
      const x = (3 + k * (keyW + gap) + (k >= keys / 2 ? 1.5 * gap : 0)) * mx;
      g.fillRect(x, y(36), keyW * mx, 30 * my);
    }
    g.save();
    g.translate(W / 2, y(42));
    g.scale(1, (20 * my) / (W * 0.42));
    g.font = `bold ${Math.round(W * 0.42)}px Arial`;
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.fillText(label, 0, 0);
    g.restore();
  });
}

function buildAirport(a, group) {
  const rot = -a.heading * DEG;
  const rwy = new THREE.Mesh(
    new THREE.PlaneGeometry(a.width, a.length).rotateX(-Math.PI / 2),
    new THREE.MeshLambertMaterial({ map: runwayBaseTexture(a), polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
  );
  rwy.position.set(a.x, a.elevation + 0.06, a.z);
  rwy.rotation.y = rot;
  rwy.receiveShadow = true;
  group.add(rwy);

  const local = new THREE.Group();
  local.position.set(a.x, a.elevation, a.z);
  local.rotation.y = rot;
  group.add(local);

  // markings at both ends (local -z is the runway direction, so the start threshold is at +z)
  const num = (hdg) => String(Math.round((((hdg % 360) + 360) % 360) / 10) || 36).padStart(2, '0');
  const paint = new THREE.MeshLambertMaterial({ color: 0xececec, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  for (const [end, label] of [[1, num(a.heading)], [-1, num(a.heading + 180)]]) {
    const decal = new THREE.Mesh(
      new THREE.PlaneGeometry(a.width, 70).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ map: runwayEndTexture(a, label), transparent: true, alphaTest: 0.3, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
    );
    decal.position.set(0, 0.07, end * (a.length / 2 - 35));
    decal.rotation.y = end > 0 ? 0 : Math.PI;
    decal.receiveShadow = true;
    local.add(decal);
    for (const side of [-1, 1]) {
      const aim = new THREE.Mesh(new THREE.PlaneGeometry(a.width * 0.16, 45).rotateX(-Math.PI / 2), paint);
      aim.position.set(side * a.width * 0.22, 0.07, end * (a.length / 2 - 320));
      aim.receiveShadow = true;
      local.add(aim);
      for (const dz of [150, 450, 600]) {
        const tdz = new THREE.Mesh(new THREE.PlaneGeometry(a.width * 0.06, 22).rotateX(-Math.PI / 2), paint);
        tdz.position.set(side * a.width * 0.25, 0.07, end * (a.length / 2 - dz));
        local.add(tdz);
      }
    }
  }

  // apron, taxiway and buildings on the right side of the runway
  const concrete = new THREE.MeshLambertMaterial({ color: 0x8d8f91, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  const apron = new THREE.Mesh(new THREE.PlaneGeometry(130, 420).rotateX(-Math.PI / 2), concrete);
  apron.position.set(a.width / 2 + 120, 0.04, 0); apron.receiveShadow = true; local.add(apron);
  for (const zz of [-a.length / 2 + 60, 0, a.length / 2 - 60]) {
    const twy = new THREE.Mesh(new THREE.PlaneGeometry(60, 20).rotateX(-Math.PI / 2), concrete);
    twy.position.set(a.width / 2 + 30, 0.04, zz); local.add(twy);
  }
  const par = new THREE.Mesh(new THREE.PlaneGeometry(20, a.length - 100).rotateX(-Math.PI / 2), concrete);
  par.position.set(a.width / 2 + 55, 0.04, 0); local.add(par);

  const wall = new THREE.MeshLambertMaterial({ color: 0xd9d4c7 }), roof = new THREE.MeshLambertMaterial({ color: 0x8a3b2e });
  for (let i = 0; i < 3; i++) {
    const hangar = new THREE.Mesh(new THREE.BoxGeometry(45, 16, 40), wall);
    hangar.position.set(a.width / 2 + 230, 8, -120 + i * 70);
    hangar.castShadow = hangar.receiveShadow = true;
    local.add(hangar);
    const r = new THREE.Mesh(new THREE.CylinderGeometry(22.5, 22.5, 40, 12, 1, false, 0, Math.PI), roof);
    r.rotation.x = Math.PI / 2; r.rotation.z = Math.PI / 2;
    r.position.set(a.width / 2 + 230, 16, -120 + i * 70); r.scale.set(1, 1, 0.3);
    local.add(r);
  }
  const tower = new THREE.Mesh(new THREE.CylinderGeometry(3, 4, 30, 10), wall);
  tower.position.set(a.width / 2 + 200, 15, 160); tower.castShadow = true; local.add(tower);
  const cab = new THREE.Mesh(new THREE.CylinderGeometry(6, 5, 5, 10), new THREE.MeshStandardMaterial({ color: 0x2c4f66, metalness: 0.7, roughness: 0.2 }));
  cab.position.set(a.width / 2 + 200, 32.5, 160); local.add(cab);
  // windsock pole + sock
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 8, 6), new THREE.MeshLambertMaterial({ color: 0xdddddd }));
  pole.position.set(-a.width / 2 - 40, 4, -a.length / 2 + 350); local.add(pole);
  const sock = new THREE.Mesh(new THREE.ConeGeometry(0.8, 4, 8, 1, true), new THREE.MeshLambertMaterial({ color: 0xff6a00, side: THREE.DoubleSide }));
  sock.rotation.z = Math.PI / 2; sock.position.set(-a.width / 2 - 38, 7.6, -a.length / 2 + 350); local.add(sock);

  // runway edge lights
  const pts = [], cols = [];
  for (let m = -a.length / 2; m <= a.length / 2; m += 60) {
    for (const s of [-1, 1]) { pts.push(s * (a.width / 2 + 1.5), 0.6, m); cols.push(1, 1, 0.85); }
  }
  for (let x = -a.width / 2; x <= a.width / 2; x += 4) {
    pts.push(x, 0.6, a.length / 2 + 2); cols.push(0.2, 1, 0.3);
    pts.push(x, 0.6, -a.length / 2 - 2); cols.push(1, 0.2, 0.2);
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  lg.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  local.add(new THREE.Points(lg, new THREE.PointsMaterial({ size: 0.9, vertexColors: true, sizeAttenuation: true })));
}

function nearAirport(terrain, x, z, margin) {
  for (const a of AIRPORTS) {
    const { along, across } = terrain.runwayLocal(a, x, z);
    if (Math.abs(along) < a.length / 2 + margin && Math.abs(across) < 350 + margin) return true;
  }
  return false;
}

// ---------- vegetation, town ----------
function buildTrees(terrain) {
  const rnd = makeRandom(31), forest = makeNoise(32);
  const max = 12000;
  const pine = new THREE.ConeGeometry(1, 1, 6); pine.translate(0, 0.5, 0);
  const leafy = new THREE.IcosahedronGeometry(0.6, 0); leafy.translate(0, 0.75, 0);
  const meshes = [
    new THREE.InstancedMesh(pine, new THREE.MeshLambertMaterial({ color: 0xffffff }), max),
    new THREE.InstancedMesh(leafy, new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), max),
  ];
  const counts = [0, 0];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
  for (let tries = 0; tries < 160000 && counts[0] + counts[1] < max * 2 - 2; tries++) {
    const x = (rnd() - 0.5) * WORLD_SIZE * 0.85, z = (rnd() - 0.5) * WORLD_SIZE * 0.85;
    const f = forest(x / 2500, z / 2500) + 0.25 * forest(x / 600, z / 600);
    if (f < 0.12 && rnd() > 0.04) continue;
    const h = terrain.heightAt(x, z);
    if (h < 6 || h > 1050) continue;
    if (terrain.slopeAt(x, z) > 0.55) continue;
    if (nearAirport(terrain, x, z, 250)) continue;
    const kind = h > 450 || rnd() < 0.35 ? 0 : 1;
    if (counts[kind] >= max) continue;
    const height = kind === 0 ? 9 + rnd() * 10 : 7 + rnd() * 7;
    const radius = kind === 0 ? height * 0.28 : height * 0.55;
    p.set(x, h - 0.5, z);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI * 2);
    s.set(radius, height, radius);
    m4.compose(p, q, s);
    meshes[kind].setMatrixAt(counts[kind], m4);
    col.setHSL(kind === 0 ? 0.33 + rnd() * 0.04 : 0.24 + rnd() * 0.08, 0.45 + rnd() * 0.2, 0.17 + rnd() * 0.1);
    meshes[kind].setColorAt(counts[kind], col);
    counts[kind]++;
  }
  meshes.forEach((m, i) => { m.count = counts[i]; m.castShadow = true; m.receiveShadow = true; m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; });
  return meshes;
}

function buildTown(terrain, cx, cz, radius, count, seed) {
  const rnd = makeRandom(seed);
  const geo = new THREE.BoxGeometry(1, 1, 1); geo.translate(0, 0.5, 0);
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff }), count);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
  let n = 0;
  const street = 28;
  for (let tries = 0; tries < count * 6 && n < count; tries++) {
    const gx = Math.round(((rnd() - 0.5) * 2 * radius) / street) * street;
    const gz = Math.round(((rnd() - 0.5) * 2 * radius) / street) * street;
    const d = Math.hypot(gx, gz) / radius;
    if (d > 1 || rnd() < d * 0.6) continue;
    const x = cx + gx, z = cz + gz;
    const h = terrain.heightAt(x, z);
    if (h < 4 || terrain.slopeAt(x, z) > 0.18 || nearAirport(terrain, x, z, 150)) continue;
    const tall = (1 - d) * (1 - d);
    const bh = 6 + rnd() * 10 + tall * rnd() * 70;
    p.set(x, h - 2, z);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0);
    s.set(12 + rnd() * 10, bh + 2, 12 + rnd() * 10);
    m4.compose(p, q, s);
    mesh.setMatrixAt(n, m4);
    const roofs = [0xc7b8a3, 0xe3dccf, 0xb9a68e, 0xd8c3a5, 0xa9b4bf, 0xe8e2d6];
    col.setHex(roofs[Math.floor(rnd() * roofs.length)]).offsetHSL(0, 0, (rnd() - 0.5) * 0.08);
    mesh.setColorAt(n, col);
    n++;
  }
  mesh.count = n;
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

// ---------- clouds ----------
function buildClouds(terrain) {
  const rnd = makeRandom(55);
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const max = 1600;
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x9aa4b0, flatShading: true }), max);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  let n = 0;
  const cloud = (cx, cy, cz, size) => {
    const puffs = 7 + Math.floor(rnd() * 8);
    for (let i = 0; i < puffs && n < max; i++) {
      const r = size * (0.45 + rnd() * 0.55);
      p.set(cx + (rnd() - 0.5) * size * 2.4, cy + rnd() * size * 0.5, cz + (rnd() - 0.5) * size * 2.4);
      s.set(r, r * 0.7, r);
      m4.compose(p, q, s);
      mesh.setMatrixAt(n++, m4);
    }
  };
  for (const t of terrain.thermals) cloud(t.x, t.top - 40, t.z, t.radius * 0.55 + 60);
  for (let i = 0; i < 70; i++) cloud((rnd() - 0.5) * WORLD_SIZE * 1.3, 1500 + rnd() * 1300, (rnd() - 0.5) * WORLD_SIZE * 1.3, 90 + rnd() * 160);
  mesh.count = n;
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

function buildSky() {
  const geo = new THREE.SphereGeometry(1, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    uniforms: { top: { value: SKY.top }, horizon: { value: SKY.horizon }, bottom: { value: SKY.bottom }, sunDir: { value: SUN_DIR } },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; uniform vec3 sunDir; varying vec3 vDir;
      void main(){
        float h = vDir.y;
        vec3 c = h > 0.0 ? mix(horizon, top, pow(min(h * 1.6, 1.0), 0.6)) : mix(horizon, bottom, pow(min(-h * 3.0, 1.0), 0.5));
        float s = max(dot(normalize(vDir), sunDir), 0.0);
        c += vec3(1.0, 0.95, 0.8) * (pow(s, 600.0) * 2.0 + pow(s, 12.0) * 0.18);
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(geo, mat);
  sky.scale.setScalar(1000);
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  return sky;
}

/** Small top-down image of the island for the minimap. */
function buildMinimap(terrain) {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  const col = new THREE.Color();
  const water = new THREE.Color(0x2b6c97);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = -HALF + ((i + 0.5) / size) * WORLD_SIZE, z = -HALF + ((j + 0.5) / size) * WORLD_SIZE;
      const h = terrain.heightAt(x, z);
      if (h < 0.5) col.copy(water); else groundColor(col, h, terrain.slopeAt(x, z), 0, 0);
      const k = (j * size + i) * 4;
      img.data[k] = col.r * 255; img.data[k + 1] = col.g * 255; img.data[k + 2] = col.b * 255; img.data[k + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

export function buildWorld(scene, terrain) {
  scene.background = SKY.horizon.clone();
  scene.fog = new THREE.FogExp2(SKY.horizon.getHex(), 0.000045);

  const sky = buildSky();
  scene.add(sky);

  const hemi = new THREE.HemisphereLight(0xcfe4ff, 0x5a6b3a, 1.1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff3dd, 2.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -90; sc.right = 90; sc.top = 90; sc.bottom = -90; sc.near = 1; sc.far = 3000;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.05;
  scene.add(sun, sun.target);

  scene.add(buildTerrainMesh(terrain));
  const sea = new THREE.Mesh(
    new THREE.PlaneGeometry(400000, 400000).rotateX(-Math.PI / 2),
    new THREE.MeshPhongMaterial({ color: 0x2b6c97, specular: 0x88aacc, shininess: 80 }),
  );
  sea.position.y = 0;
  scene.add(sea);

  const airports = new THREE.Group();
  for (const a of AIRPORTS) buildAirport(a, airports);
  scene.add(airports);
  for (const t of buildTrees(terrain)) scene.add(t);
  // towns next to each airport, placed where the ground is flat enough
  scene.add(buildTown(terrain, -2600, 1800, 1300, 600, 7));
  scene.add(buildTown(terrain, 9000, -8200, 900, 350, 8));
  scene.add(buildClouds(terrain));

  const minimap = buildMinimap(terrain);

  return {
    sun, sky, minimap,
    /** Keep the sky around the camera and the shadow frustum around the aircraft. */
    update(camera, focus) {
      sky.position.copy(camera.position);
      sun.target.position.copy(focus);
      sun.position.copy(focus).addScaledVector(SUN_DIR, 1500);
    },
  };
}
