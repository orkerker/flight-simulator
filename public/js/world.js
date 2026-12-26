// Scenery: atmosphere (sky, haze, sun), terrain, sea, runways and airport lights,
// trees, towns and clouds.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { WORLD_SIZE, SEGMENTS, CELL, HALF, AIRPORTS, makeRandom, makeNoise } from './terrain.js';

const DEG = Math.PI / 180;
export const SUN_DIR = new THREE.Vector3(-0.5, 0.62, 0.45).normalize();
const EXPOSURE = 0.55;

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const glsl = (v) => `vec3(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;

// Small GLSL helpers shared by the terrain, water and buildings.
const NOISE_GLSL = /* glsl */`
  float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    i = mod(i, 4096.0);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(mod(i + vec2(1.0, 0.0), 4096.0)), u.x),
               mix(hash12(mod(i + vec2(0.0, 1.0), 4096.0)), hash12(mod(i + vec2(1.0, 1.0), 4096.0)), u.x), u.y);
  }`;

// ---------- atmosphere ----------
// Haze that is thick in the valleys and thin at altitude, tinted toward the sun.
// three.js applies fog after tone mapping, so the colors here are final screen colors.
function installHaze(fogSun) {
  THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\n  varying vec3 vFogPos;\n#endif';
  THREE.ShaderChunk.fog_vertex = '#ifdef USE_FOG\n  vFogPos = mvPosition.xyz;\n#endif';
  THREE.ShaderChunk.fog_pars_fragment = '#ifdef USE_FOG\n  uniform vec3 fogColor;\n  uniform float fogDensity;\n  varying vec3 vFogPos;\n#endif';
  THREE.ShaderChunk.fog_fragment = /* glsl */`
#ifdef USE_FOG
  {
    vec3 fogRay = (vec4(vFogPos, 0.0) * viewMatrix).xyz;   // camera -> fragment, world axes
    float fogDist = length(fogRay);
    vec3 fogDir = fogRay / max(fogDist, 0.001);
    const float falloff = 1.0 / 1100.0;                   // haze halves every ~760 m of height
    float fogDy = fogRay.y * falloff;
    float fogInteg = abs(fogDy) > 0.0005 ? (1.0 - exp(-fogDy)) / fogDy : 1.0;
    float fogAmt = fogDensity * fogDist * max(exp(-max(cameraPosition.y, 0.0) * falloff) * fogInteg, 0.16);
    fogAmt = 1.0 - exp(-fogAmt);
    float sunward = pow(max(dot(fogDir, ${glsl(SUN_DIR)}), 0.0), 6.0);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(fogColor, ${glsl(fogSun)}, sunward * 0.7), fogAmt);
  }
#endif`;
}

function skyUniforms(u, clouds) {
  u.turbidity.value = 2.4;
  u.rayleigh.value = 1.3;
  u.mieCoefficient.value = 0.004;
  u.mieDirectionalG.value = 0.86;
  u.sunPosition.value.copy(SUN_DIR);
  u.cloudCoverage.value = clouds ? 0.28 : 0;
  u.cloudDensity.value = 0.32;
  u.cloudElevation.value = 0.7;
  u.cloudScale.value = 0.00022;
}

/**
 * Sky dome, image-based lighting from the sky (reflections and ambient light) and
 * the haze color, read back from the rendered sky so the far terrain melts into it.
 */
function buildAtmosphere(scene, renderer) {
  const sky = new Sky();
  sky.scale.setScalar(200000);
  skyUniforms(sky.material.uniforms, true);
  sky.material.depthWrite = false;
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  scene.add(sky);

  // horizon colors as they end up on screen
  const probe = new THREE.Scene();
  const probeSky = new Sky();
  probeSky.scale.setScalar(1000);
  skyUniforms(probeSky.material.uniforms, false);
  probe.add(probeSky);
  const cam = new THREE.PerspectiveCamera(10, 1, 1, 5000);
  const gl = renderer.getContext();
  const px = new Uint8Array(4);
  const sunAz = Math.atan2(SUN_DIR.x, -SUN_DIR.z);
  const sample = (az) => {
    cam.position.set(0, 0, 0);
    cam.up.set(0, 1, 0);
    cam.lookAt(Math.sin(az), Math.tan(5 * DEG), -Math.cos(az));
    renderer.setRenderTarget(null);
    renderer.render(probe, cam);
    const b = renderer.getDrawingBufferSize(new THREE.Vector2());
    gl.readPixels(b.x >> 1, b.y >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return new THREE.Vector3(px[0], px[1], px[2]).divideScalar(255);
  };
  const avg = new THREE.Vector3();
  for (const k of [0.5, 1, 1.5]) avg.add(sample(sunAz + Math.PI * k));
  avg.divideScalar(3);
  const sunSide = sample(sunAz);
  if (avg.lengthSq() < 0.01) avg.set(0.72, 0.8, 0.88); // read-back unavailable: sensible default
  if (sunSide.lengthSq() < 0.01) sunSide.set(0.95, 0.92, 0.86);
  installHaze(sunSide);
  scene.fog = new THREE.FogExp2(0xffffff, 0.000026);
  scene.fog.color.setRGB(avg.x, avg.y, avg.z, THREE.LinearSRGBColorSpace);
  scene.background = scene.fog.color.clone();

  // environment map: the sky above, dim land below
  const ground = new THREE.Mesh(
    new THREE.SphereGeometry(900, 32, 12, 0, Math.PI * 2, Math.PI / 2 + 0.03, Math.PI / 2 - 0.03),
    new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.07, 0.085, 0.055, THREE.LinearSRGBColorSpace), side: THREE.BackSide }),
  );
  probe.add(ground);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(probe, 0.02, 1, 5000).texture;
  scene.environmentIntensity = 0.65;
  pmrem.dispose();
  return sky;
}

// ---------- ground colors ----------
// One palette per climate (see airports.js): m mediterranean, t temperate, d desert, r tropical, a arctic.
const COLOR_KEYS = ['deep', 'sand', 'grassLow', 'grassDark', 'dry', 'rock', 'rockDark', 'snow', 'field'];
const pal = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, COLOR_KEYS.includes(k) ? new THREE.Color(v) : v]));
const BASE_PAL = {
  deep: 0x5b6a5a, sand: 0xcdbd8a, grassLow: 0x4f7f30, grassDark: 0x2f5a22, dry: 0x857f4a, rock: 0x78705f,
  rockDark: 0x58524a, snow: 0xf4f6f8, field: 0x9c9a55,
  fields: 1, trees: 1, conifer: 0.35, treeHue: 0, rockLine: 800, dryLine: 350, clouds: 1,
};
const PALETTES = {
  m: pal(BASE_PAL),
  t: pal({ ...BASE_PAL, grassLow: 0x4a8a2e, grassDark: 0x2b6024, dry: 0x6f7a3a, field: 0x8fa04f, trees: 1.25, conifer: 0.5, dryLine: 700, rockLine: 1300, treeHue: 0.02 }),
  d: pal({ ...BASE_PAL, sand: 0xdcc493, grassLow: 0xc9a46a, grassDark: 0xb3875a, dry: 0xa8784a, rock: 0x93694a, rockDark: 0x6e4f3a, field: 0x7f8f3a, fields: 0.15, trees: 0.05, conifer: 0, treeHue: 0.04, dryLine: 100, rockLine: 600, clouds: 0.25 }),
  r: pal({ ...BASE_PAL, sand: 0xe9dcae, grassLow: 0x3d8f2b, grassDark: 0x1c5419, dry: 0x5f7f2a, field: 0x7aa03a, trees: 1.6, conifer: 0.05, treeHue: 0.03, dryLine: 900, rockLine: 1500 }),
  a: pal({ ...BASE_PAL, sand: 0xc9cdd0, grassLow: 0xe9eef2, grassDark: 0xcdd6dd, dry: 0xb7c0c6, field: 0xdfe5ea, rock: 0x6d6f72, rockDark: 0x4a4d52, fields: 0, trees: 0.3, conifer: 1, dryLine: 200, rockLine: 900, clouds: 1.2 }),
};
let C = PALETTES.m;
let SNOW_LINE = 1250;

function groundColor(out, h, slope, n, n2) {
  if (h < 1.5) return out.copy(C.sand).lerp(C.deep, smoothstep(0, -40, h));
  out.copy(C.grassLow).lerp(C.grassDark, 0.5 + 0.5 * n);
  if (C.fields > 0 && n2 > 0.35 && h < 300 + C.dryLine && slope < 0.08) out.lerp(C.field, 0.7 * Math.min(1, C.fields * 2));  // farmland patches
  out.lerp(C.sand, smoothstep(6, 1.5, h));                                       // beaches
  out.lerp(C.dry, smoothstep(C.dryLine, C.dryLine * 2, h));
  out.lerp(n > 0 ? C.rock : C.rockDark, Math.max(smoothstep(0.45, 0.75, slope), smoothstep(C.rockLine, C.rockLine + 300, h)));
  out.lerp(C.snow, smoothstep(SNOW_LINE, SNOW_LINE + 150, h + n * 80) * (1 - smoothstep(0.7, 1.0, slope)));
  return out;
}

// ---------- terrain ----------
// Per-pixel detail on top of the vertex colors: grass and soil variation at several scales,
// crisp rock on steep faces, and a patchwork of fields with hedges in the farmland.
function terrainMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aField;\nvarying float vField;\nvarying vec3 vWPos;\nvarying vec3 vWNormal;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvField = aField;\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWNormal = normalize(mat3(modelMatrix) * objectNormal);');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vField;\nvarying vec3 vWPos;\nvarying vec3 vWNormal;\n${NOISE_GLSL}`)
      .replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
        {
          vec2 p = vWPos.xz;
          float dist = length(vWPos - cameraPosition);
          float fine = 1.0 - smoothstep(120.0, 700.0, dist);
          float mid = 1.0 - smoothstep(1200.0, 7000.0, dist);
          float n1 = vnoise(p * 0.45), n2 = vnoise(p * 0.07), n3 = vnoise(p * 0.013), n4 = vnoise(p * 0.0024);
          float detail = (n1 - 0.5) * 0.28 * fine + (n2 - 0.5) * 0.34 * mid + (n3 - 0.5) * 0.3 + (n4 - 0.5) * 0.22;
          vec3 c = diffuseColor.rgb;
          // hue drift: yellower and greener patches of grass
          c *= mix(vec3(1.06, 1.0, 0.82), vec3(0.9, 1.04, 0.95), n3);
          c *= 1.0 + detail;
          // farmland: rectangular parcels in a slightly rotated grid, hedges between them
          if (vField > 0.01) {
            vec2 q = mat2(0.955, -0.296, 0.296, 0.955) * p;
            vec2 cellSize = vec2(150.0, 95.0);
            vec2 cell = floor(q / cellSize);
            float r = hash12(cell + 17.0);
            vec3 crop = r < 0.3 ? vec3(0.34, 0.26, 0.08) : r < 0.5 ? vec3(0.13, 0.085, 0.05) : r < 0.8 ? vec3(0.08, 0.19, 0.03) : vec3(0.2, 0.22, 0.07);
            crop *= 0.9 + 0.2 * hash12(cell + 3.0);
            vec2 f = fract(q / cellSize) * cellSize;
            float edge = min(min(f.x, cellSize.x - f.x), min(f.y, cellSize.y - f.y));
            float rows = 0.92 + 0.08 * sin(q.x * 2.1 + r * 6.0) * fine;
            vec3 parcel = mix(vec3(0.025, 0.06, 0.018), crop * rows * (1.0 + (n2 - 0.5) * 0.2), smoothstep(2.0, 4.5, edge));
            c = mix(c, parcel, vField);
          }
          // bare rock on steep ground
          float steep = 1.0 - vWNormal.y + (n2 - 0.5) * 0.08;
          float rockMask = smoothstep(0.2, 0.33, steep) * step(3.0, vWPos.y);
          vec3 rock = vec3(0.16, 0.145, 0.125) * (0.75 + 0.5 * n1 * fine + 0.25 * n2);
          c = mix(c, rock, rockMask);
          diffuseColor.rgb = c;
        }`);
  };
  return m;
}

function buildTerrain(terrain) {
  const group = new THREE.Group();
  const TILES = 8, n = SEGMENTS / TILES;
  const material = terrainMaterial();
  if (terrain.clampEdges) group.add(buildSkirt(terrain, material));
  const col = new THREE.Color();
  const n1 = makeNoise(77), n2 = makeNoise(78);
  const H = (c, r) => terrain.gridHeight(Math.max(0, Math.min(SEGMENTS, c)), Math.max(0, Math.min(SEGMENTS, r)));
  for (let ty = 0; ty < TILES; ty++) {
    for (let tx = 0; tx < TILES; tx++) {
      const count = (n + 1) * (n + 1);
      const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), colors = new Float32Array(count * 3), field = new Float32Array(count);
      let k = 0;
      for (let j = 0; j <= n; j++) {
        for (let i = 0; i <= n; i++, k++) {
          const c = tx * n + i, r = ty * n + j;
          const x = -HALF + c * CELL, z = -HALF + r * CELL;
          const h = terrain.gridHeight(c, r);
          const sx = (H(c + 1, r) - H(c - 1, r)) / (2 * CELL), sz = (H(c, r + 1) - H(c, r - 1)) / (2 * CELL);
          const len = Math.hypot(sx, 1, sz);
          pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
          nor[k * 3] = -sx / len; nor[k * 3 + 1] = 1 / len; nor[k * 3 + 2] = -sz / len;
          const slope = Math.atan(Math.hypot(sx, sz));
          const a = n1(x / 700, z / 700), b = n2(x / 1500, z / 1500);
          groundColor(col, h, slope, a, b);
          colors[k * 3] = col.r; colors[k * 3 + 1] = col.g; colors[k * 3 + 2] = col.b;
          field[k] = Math.min(1, C.fields) * smoothstep(0.3, 0.42, b) * smoothstep(320 + C.dryLine, 260 + C.dryLine, h) * smoothstep(0.1, 0.06, slope) * smoothstep(4, 10, h);
        }
      }
      // same triangle split as Terrain.heightAt(): (a, b, d) and (b, c, d)
      const index = [];
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const a = j * (n + 1) + i, b = a + (n + 1), c = b + 1, d = a + 1;
          index.push(a, b, d, b, c, d);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setIndex(index);
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geo.setAttribute('aField', new THREE.BufferAttribute(field, 1));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, material);
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  }
  return group;
}

/**
 * Beyond the edge of a real region, the border of the land continues outward for 150 km
 * (four trapezoids around the square), so the horizon is land where the region is land.
 */
function buildSkirt(terrain, material) {
  const N = terrain.N, step = 8, n = Math.floor((N - 1) / step) + 1;
  const rings = [0, 1500, 5000, 14000, 40000, 150000];
  const group = new THREE.Group();
  const col = new THREE.Color();
  const sides = [
    (i) => [i * step, 0], (i) => [N - 1, i * step], (i) => [N - 1 - i * step, N - 1], (i) => [0, N - 1 - i * step],
  ];
  for (const side of sides) {
    const pos = [], colors = [], field = [], nor = [];
    for (let r = 0; r < rings.length; r++) {
      for (let i = 0; i < n; i++) {
        const [c, rr] = side(i);
        const x = -HALF + c * CELL, z = -HALF + rr * CELL;
        const h = terrain.gridHeight(c, rr);
        const k = (HALF + rings[r]) / HALF;
        pos.push(x * k, Math.min(h, h - rings[r] * 0.0005), z * k);
        groundColor(col, h, 0, 0, 0);
        colors.push(col.r, col.g, col.b); field.push(0); nor.push(0, 1, 0);
      }
    }
    const index = [];
    for (let r = 0; r < rings.length - 1; r++) {
      for (let i = 0; i < n - 1; i++) {
        const a = r * n + i, b = a + 1, c2 = a + n, d = c2 + 1;
        index.push(a, c2, b, b, c2, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setIndex(index);
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aField', new THREE.Float32BufferAttribute(field, 1));
    geo.computeBoundingSphere();
    const m = new THREE.Mesh(geo, material);
    m.material.side = THREE.DoubleSide;
    m.receiveShadow = true;
    group.add(m);
  }
  return group;
}

// ---------- sea ----------
function depthTexture(terrain) {
  const N = terrain.N;
  const data = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) data[i] = Math.max(0, Math.min(255, (-terrain.heights[i] / 40) * 255));
  const tex = new THREE.DataTexture(data, N, N, THREE.RedFormat, THREE.UnsignedByteType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function buildSea(terrain) {
  const uniforms = { uTime: { value: 0 }, uDepth: { value: depthTexture(terrain) } };
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.06, metalness: 0 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uTime;\nuniform sampler2D uDepth;\nvarying vec3 vWPos;\n${NOISE_GLSL}
        vec2 waveGrad(vec2 p, vec2 dir, float len, float amp, float speed) {
          float k = 6.2831 / len;
          return dir * (amp * k * cos(dot(dir, p) * k + uTime * speed));
        }`)
      .replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
        float wDist = length(vWPos - cameraPosition);
        vec2 duv = (vWPos.xz + ${HALF.toFixed(1)}) / ${WORLD_SIZE.toFixed(1)};
        float inside = step(0.0, duv.x) * step(duv.x, 1.0) * step(0.0, duv.y) * step(duv.y, 1.0);
        float depth = mix(40.0, texture2D(uDepth, duv).r * 40.0, inside);
        vec3 shallow = vec3(0.03, 0.2, 0.19), deep = vec3(0.006, 0.035, 0.06);
        vec3 wc = mix(shallow, deep, smoothstep(0.5, 22.0, depth));
        float surf = vnoise(vWPos.xz * 0.15 + uTime * 0.25) * 0.8 + 0.6 * sin(uTime * 1.4 - depth * 3.0);
        float foam = (1.0 - smoothstep(0.0, 1.4 + 0.6 * surf, depth)) * (1.0 - smoothstep(800.0, 3000.0, wDist));
        diffuseColor.rgb = mix(wc, vec3(0.85), foam * 0.85);`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.05, 0.22, smoothstep(400.0, 9000.0, wDist)) + foam * 0.6;')
      .replace('#include <normal_fragment_maps>', /* glsl */`#include <normal_fragment_maps>
        {
          vec2 p = vWPos.xz;
          float nearW = 1.0 - smoothstep(150.0, 1500.0, wDist);
          float midW = 1.0 - smoothstep(1500.0, 12000.0, wDist);
          vec2 g = waveGrad(p, vec2(0.8, 0.6), 60.0, 0.5, 0.9) * midW
                 + waveGrad(p, vec2(-0.3, 0.95), 23.0, 0.18, 1.6) * midW
                 + waveGrad(p, vec2(0.97, -0.24), 9.0, 0.06, 2.6) * nearW
                 + waveGrad(p, vec2(-0.7, -0.7), 4.3, 0.025, 3.8) * nearW;
          g += (vec2(vnoise(p * 0.35 + uTime * 0.6), vnoise(p * 0.35 - uTime * 0.5 + 9.0)) - 0.5) * 0.12 * nearW;
          normal = normalize(normal + (viewMatrix * vec4(-g.x, 0.0, -g.y, 0.0)).xyz);
        }`);
  };
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(1000000, 1000000).rotateX(-Math.PI / 2), m);
  sea.receiveShadow = true;
  sea.userData.uniforms = uniforms;
  return sea;
}

// ---------- runways ----------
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
  const tex = canvasTexture(256, 512, (g, W, H) => {
    g.fillStyle = '#44464a'; g.fillRect(0, 0, W, H);
    const rnd = makeRandom(a.length);
    for (let i = 0; i < 20000; i++) { g.fillStyle = `rgba(${rnd() < 0.5 ? '0,0,0' : '255,255,255'},${0.025 + rnd() * 0.035})`; g.fillRect(rnd() * W, rnd() * H, 1, 1); }
    for (let i = 0; i < 2; i++) { g.fillStyle = `rgba(30,30,32,${0.08 + rnd() * 0.1})`; g.fillRect(rnd() * W, rnd() * H, 20 + rnd() * 50, 10 + rnd() * 30); } // repair patches
    g.strokeStyle = 'rgba(20,20,20,0.35)'; g.lineWidth = 1;
    for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(0, rnd() * H); g.lineTo(W, rnd() * H); g.stroke(); }    // joints
    for (let i = 0; i < 8; i++) { g.fillStyle = 'rgba(0,0,0,0.07)'; g.fillRect(W * (0.36 + rnd() * 0.28), 0, 3 + rnd() * 6, H); } // tire marks
    const mx = W / a.width, my = H / 100;
    g.fillStyle = '#e8e8e8';
    g.fillRect(1 * mx, 0, 0.9 * mx, H); g.fillRect(W - 1.9 * mx, 0, 0.9 * mx, H);
    g.fillRect(W / 2 - 0.45 * mx, 10 * my, 0.9 * mx, 30 * my);
    g.fillRect(W / 2 - 0.45 * mx, 60 * my, 0.9 * mx, 30 * my);
  });
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, a.length / 100);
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

/** Black rubber left by landing tires in the touchdown zone. */
function rubberTexture(seed) {
  return canvasTexture(128, 512, (g, W, H) => {
    const rnd = makeRandom(seed);
    for (let i = 0; i < 260; i++) {
      const x = W * (0.3 + (rnd() - 0.5) * 0.25 + (rnd() < 0.5 ? -0.08 : 0.38));
      const len = H * (0.05 + rnd() * 0.3), y0 = H * (0.05 + rnd() * 0.6);
      g.strokeStyle = `rgba(10,10,10,${0.04 + rnd() * 0.08})`;
      g.lineWidth = 1 + rnd() * 3;
      g.beginPath(); g.moveTo(x, y0); g.lineTo(x + (rnd() - 0.5) * 6, y0 + len); g.stroke();
    }
  });
}

function glowTexture() {
  return canvasTexture(64, 64, (g, W) => {
    const grad = g.createRadialGradient(W / 2, W / 2, 0, W / 2, W / 2, W / 2);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.18, 'rgba(255,255,255,0.85)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.18)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad; g.fillRect(0, 0, W, W);
  });
}
const GLOW = { tex: null };
export function glowMap() { return GLOW.tex || (GLOW.tex = glowTexture()); }

const std = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, ...extra });

function buildAirport(a, group, lights) {
  const rot = -a.heading * DEG;
  const decal = (f) => ({ polygonOffset: true, polygonOffsetFactor: f, polygonOffsetUnits: f });
  const rwy = new THREE.Mesh(new THREE.PlaneGeometry(a.width, a.length).rotateX(-Math.PI / 2), std(0xffffff, { map: runwayBaseTexture(a), roughness: 0.85, ...decal(-2) }));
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
  const paint = std(0xececec, { roughness: 0.7, ...decal(-4) });
  for (const [end, label] of [[1, num(a.heading)], [-1, num(a.heading + 180)]]) {
    const d = new THREE.Mesh(new THREE.PlaneGeometry(a.width, 70).rotateX(-Math.PI / 2),
      std(0xffffff, { map: runwayEndTexture(a, label), transparent: true, alphaTest: 0.3, roughness: 0.7, ...decal(-4) }));
    d.position.set(0, 0.07, end * (a.length / 2 - 35));
    d.rotation.y = end > 0 ? 0 : Math.PI;
    d.receiveShadow = true;
    local.add(d);
    const rubber = new THREE.Mesh(new THREE.PlaneGeometry(a.width * 0.6, 420).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: rubberTexture(a.length + end), transparent: true, roughness: 0.6, depthWrite: false, ...decal(-3) }));
    rubber.position.set(0, 0.065, end * (a.length / 2 - 330));
    rubber.receiveShadow = true;
    local.add(rubber);
    for (const side of [-1, 1]) {
      const aim = new THREE.Mesh(new THREE.PlaneGeometry(a.width * 0.16, 45).rotateX(-Math.PI / 2), paint);
      aim.position.set(side * a.width * 0.22, 0.07, end * (a.length / 2 - 320));
      aim.receiveShadow = true;
      local.add(aim);
      for (const dz of [150, 450]) {
        const tdz = new THREE.Mesh(new THREE.PlaneGeometry(a.width * 0.06, 22).rotateX(-Math.PI / 2), paint);
        tdz.position.set(side * a.width * 0.25, 0.07, end * (a.length / 2 - dz));
        tdz.receiveShadow = true;
        local.add(tdz);
      }
    }
  }

  // apron, taxiways with yellow center lines, and buildings on the right side of the runway
  const concrete = std(0x9a9b9c, { roughness: 0.95, ...decal(-1) });
  const yellow = std(0xd9b42a, { roughness: 0.7, ...decal(-3) });
  const flat = (w, l, mat, x, z, y = 0.04) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l).rotateX(-Math.PI / 2), mat);
    m.position.set(x, y, z); m.receiveShadow = true; local.add(m); return m;
  };
  flat(130, 420, concrete, a.width / 2 + 120, 0);
  for (const zz of [-a.length / 2 + 60, 0, a.length / 2 - 60]) {
    flat(60, 20, concrete, a.width / 2 + 30, zz);
    flat(60, 0.35, yellow, a.width / 2 + 30, zz, 0.05);
  }
  flat(20, a.length - 100, concrete, a.width / 2 + 55, 0);
  flat(0.35, a.length - 100, yellow, a.width / 2 + 55, 0, 0.05);
  for (let i = 0; i < 4; i++) flat(0.3, 30, yellow, a.width / 2 + 90 + i * 18, -170, 0.05); // parking stands

  const wall = std(0xd9d4c7), roof = std(0x8a8f96, { roughness: 0.5, metalness: 0.5 }), dark = std(0x3a3d42);
  for (let i = 0; i < 3; i++) {
    const hangar = new THREE.Mesh(new THREE.BoxGeometry(45, 14, 40), wall);
    hangar.position.set(a.width / 2 + 230, 7, -120 + i * 70);
    hangar.castShadow = hangar.receiveShadow = true;
    local.add(hangar);
    const door = new THREE.Mesh(new THREE.PlaneGeometry(30, 11), dark);
    door.rotation.y = -Math.PI / 2; door.position.set(a.width / 2 + 207.4, 5.5, -120 + i * 70);
    local.add(door);
    const r = new THREE.Mesh(new THREE.CylinderGeometry(22.5, 22.5, 40, 24, 1, false, 0, Math.PI), roof);
    r.rotation.x = Math.PI / 2; r.rotation.z = Math.PI / 2;
    r.position.set(a.width / 2 + 230, 14, -120 + i * 70); r.scale.set(1, 1, 0.3);
    r.castShadow = r.receiveShadow = true;
    local.add(r);
  }
  const terminal = new THREE.Mesh(new THREE.BoxGeometry(30, 9, 110), wall);
  terminal.position.set(a.width / 2 + 215, 4.5, 90); terminal.castShadow = terminal.receiveShadow = true; local.add(terminal);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(0.3, 4, 104), new THREE.MeshStandardMaterial({ color: 0x24394d, roughness: 0.08, metalness: 0.9 }));
  glass.position.set(a.width / 2 + 199.9, 5, 90); local.add(glass);
  const tower = new THREE.Mesh(new THREE.CylinderGeometry(3, 4, 30, 16), wall);
  tower.position.set(a.width / 2 + 200, 15, 175); tower.castShadow = true; local.add(tower);
  const cab = new THREE.Mesh(new THREE.CylinderGeometry(6, 5, 5, 16), new THREE.MeshStandardMaterial({ color: 0x2c4f66, metalness: 0.9, roughness: 0.08 }));
  cab.position.set(a.width / 2 + 200, 32.5, 175); local.add(cab);
  const cabRoof = new THREE.Mesh(new THREE.CylinderGeometry(6.5, 6.5, 0.8, 16), dark);
  cabRoof.position.set(a.width / 2 + 200, 35.4, 175); local.add(cabRoof);

  // windsock: the pole stays, the sock turns with the wind
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, 8, 8), std(0xdddddd));
  pole.position.set(-a.width / 2 - 40, 4, -a.length / 2 + 350); local.add(pole);
  const sockPivot = new THREE.Group();
  sockPivot.position.set(-a.width / 2 - 40, 7.6, -a.length / 2 + 350);
  const sockMat = std(0xff6a00, { side: THREE.DoubleSide, roughness: 0.8 });
  const sock = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.35, 4, 12, 1, true), sockMat);
  sock.rotation.x = Math.PI / 2; sock.position.z = 2; // points toward +z of the pivot
  const droop = new THREE.Group(); droop.add(sock); sockPivot.add(droop);
  local.add(sockPivot);
  lights.socks.push({ pivot: sockPivot, droop, rot });

  // lights: runway edges, threshold/end bars, approach "rabbit" strobes and the PAPI
  const pts = [], cols = [];
  const add = (x, y, z, c) => { pts.push(x, y, z); cols.push(...c); return pts.length / 3 - 1; };
  for (let m = -a.length / 2; m <= a.length / 2 + 0.1; m += 60) for (const s of [-1, 1]) add(s * (a.width / 2 + 1.5), 0.5, m, [1, 0.95, 0.75]);
  for (let x = -a.width / 2; x <= a.width / 2; x += 4) {
    add(x, 0.5, a.length / 2 + 2, [0.25, 1, 0.35]);
    add(x, 0.5, -a.length / 2 - 2, [1, 0.2, 0.2]);
  }
  const papi = [], rabbit = [];
  for (const end of [1, -1]) {
    // PAPI on the left of each landing direction, 300 m in from the threshold
    const thrZ = end * a.length / 2, inward = -end;
    const side = end > 0 ? -1 : 1; // left side for an aircraft landing toward -end
    const units = [];
    for (let i = 0; i < 4; i++) {
      const x = side * (a.width / 2 + 15 + i * 9);
      const z = thrZ + inward * 300;
      units.push({ idx: add(x, 0.9, z, [1, 1, 1]), threshold: [3.5, 3.17, 2.83, 2.5][i] * DEG, x, z });
    }
    papi.push(units);
    const seq = [];
    for (let i = 1; i <= 10; i++) seq.push(add(0, 1.5 + i * 0.15, thrZ + end * (30 * i), [0, 0, 0]));
    rabbit.push(seq);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  const points = new THREE.Points(geo, new THREE.PointsMaterial({
    size: 9, sizeAttenuation: false, map: glowMap(), vertexColors: true, transparent: true,
    depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  }));
  points.frustumCulled = false;
  local.add(points);
  lights.airports.push({ a, local, geo, papi, rabbit });
}

function updateAirportLights(lights, camera, time) {
  const v = new THREE.Vector3();
  for (const ap of lights.airports) {
    const col = ap.geo.attributes.color;
    v.copy(camera.position);
    ap.local.worldToLocal(v);
    for (const units of ap.papi) {
      for (const u of units) {
        const dist = Math.hypot(v.x - u.x, v.z - u.z);
        const angle = Math.atan2(v.y - 0.9, dist);
        if (angle > u.threshold) col.setXYZ(u.idx, 1, 1, 1); else col.setXYZ(u.idx, 1, 0.1, 0.08);
      }
    }
    // the rabbit: a flash running toward the runway twice a second
    const step = Math.floor(time * 20) % 10;
    for (const seq of ap.rabbit) seq.forEach((idx, i) => { const on = 9 - i === step ? 1.6 : 0; col.setXYZ(idx, on, on, on); });
    col.needsUpdate = true;
  }
}

function nearAirport(terrain, x, z, margin) {
  for (const a of AIRPORTS) {
    const { along, across } = terrain.runwayLocal(a, x, z);
    if (Math.abs(along) < a.length / 2 + margin && Math.abs(across) < 350 + margin) return true;
  }
  return false;
}

// ---------- vegetation ----------
function colored(geo, r, g, b) {
  const g2 = geo.index ? geo.toNonIndexed() : geo;
  const n = g2.attributes.position.count;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { c[i * 3] = r; c[i * 3 + 1] = g; c[i * 3 + 2] = b; }
  g2.setAttribute('color', new THREE.BufferAttribute(c, 3));
  g2.deleteAttribute('uv');
  return g2;
}

/** A lumpy sphere with smooth normals: a tree crown. */
function crown(radius, detail, seed) {
  let g = new THREE.IcosahedronGeometry(radius, detail);
  g.deleteAttribute('uv'); g.deleteAttribute('normal');
  g = mergeVertices(g);
  const p = g.attributes.position, nz = makeNoise(seed), v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const d = v.clone().normalize();
    v.multiplyScalar(1 + 0.22 * nz(d.x * 2.2 + d.y * 1.3, d.z * 2.2 - d.y));
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

function treeGeometries() {
  const trunk = (r, h) => colored(new THREE.CylinderGeometry(r * 0.75, r, h, 6).translate(0, h / 2, 0), 2.2, 1.1, 0.9);
  const cone = (r, h, y) => colored(new THREE.ConeGeometry(r, h, 8).translate(0, y + h / 2, 0), 1, 1, 1);
  const pine = mergeGeometries([trunk(0.07, 0.3), cone(0.5, 0.5, 0.18), cone(0.38, 0.42, 0.42), cone(0.24, 0.34, 0.66)]);
  const c1 = crown(0.42, 1, 5).translate(0, 0.66, 0), c2 = crown(0.28, 0, 6).translate(0.2, 0.84, 0.08);
  const leafy = mergeGeometries([trunk(0.06, 0.5), colored(c1, 1, 1, 1), colored(c2, 1, 1, 1)]);
  return [pine, leafy];
}

function buildTrees(terrain) {
  const rnd = makeRandom(31), forest = makeNoise(32);
  const max = 14000;
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  const meshes = treeGeometries().map((g) => new THREE.InstancedMesh(g, mat, max));
  const counts = [0, 0];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
  const up = new THREE.Vector3(0, 1, 0);
  for (let tries = 0; tries < 200000 && counts[0] + counts[1] < max * 2 - 2; tries++) {
    const x = (rnd() - 0.5) * WORLD_SIZE * 0.85, z = (rnd() - 0.5) * WORLD_SIZE * 0.85;
    const f = forest(x / 2500, z / 2500) + 0.25 * forest(x / 600, z / 600);
    if (f < 0.12 && rnd() > 0.04) continue;
    if (rnd() > C.trees) continue;
    const h = terrain.heightAt(x, z);
    if (h < 6 || h > Math.min(SNOW_LINE - 100, C.rockLine + 300)) continue;
    if (terrain.slopeAt(x, z) > 0.6) continue;
    if (nearAirport(terrain, x, z, 250)) continue;
    const kind = h > 450 + C.dryLine || rnd() < C.conifer ? 0 : 1;
    if (counts[kind] >= max) continue;
    const height = kind === 0 ? 10 + rnd() * 12 : 8 + rnd() * 8;
    const width = kind === 0 ? height * (0.75 + rnd() * 0.3) : height * (0.85 + rnd() * 0.35);
    p.set(x, h - 0.4, z);
    q.setFromAxisAngle(up, rnd() * Math.PI * 2);
    s.set(width, height, width);
    m4.compose(p, q, s);
    meshes[kind].setMatrixAt(counts[kind], m4);
    col.setHSL((kind === 0 ? 0.3 + rnd() * 0.05 : 0.2 + rnd() * 0.09) + C.treeHue, 0.4 + rnd() * 0.2, 0.13 + rnd() * 0.09);
    meshes[kind].setColorAt(counts[kind], col);
    counts[kind]++;
  }
  // no tree shadows: every instance would be drawn again into the shadow map each frame
  meshes.forEach((m, i) => { m.count = counts[i]; m.castShadow = false; m.receiveShadow = true; m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; m.computeBoundingSphere(); });
  return meshes;
}

// ---------- towns ----------
// Office blocks get windows drawn in world space, so every floor is the same height.
function towerMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0.05 });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWN;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;\nvWN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWN;\n${NOISE_GLSL}`)
      .replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
        float isWall = 1.0 - step(0.5, abs(vWN.y));
        float u = abs(vWN.x) > 0.5 ? vWPos.z : vWPos.x;
        vec2 cell = vec2(u / 3.4, vWPos.y / 3.3);
        vec2 f = fract(cell);
        float win = step(0.2, f.x) * step(f.x, 0.8) * step(0.3, f.y) * step(f.y, 0.85) * isWall;
        float lit = hash12(floor(cell) + floor(vWPos.xz / 50.0));
        vec3 glassCol = mix(vec3(0.1, 0.14, 0.19), vec3(0.32, 0.38, 0.44), lit * 0.6);
        diffuseColor.rgb = mix(diffuseColor.rgb, glassCol, win);
        float winMask = win;`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.12, winMask);');
  };
  return m;
}

function houseGeometry() {
  const walls = colored(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), 1, 1, 1);
  const roofGeo = new THREE.CylinderGeometry(0.64, 0.64, 1.08, 3);
  roofGeo.rotateX(-Math.PI / 2);
  roofGeo.scale(1, 0.5 / 0.96, 1);
  roofGeo.translate(0, 1 + 0.32 * 0.5 / 0.96 * 1, 0);
  const roof = colored(roofGeo, 0.78, 0.36, 0.26);
  return mergeGeometries([walls, roof]);
}

function buildTown(terrain, cx, cz, radius, count, seed) {
  const rnd = makeRandom(seed);
  const houses = new THREE.InstancedMesh(houseGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), count);
  const towers = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), towerMaterial(), count);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
  let nh = 0, nt = 0;
  const street = 28;
  const wallsHouse = [0xf0e6d2, 0xe8dcc4, 0xf5f0e6, 0xd9c7a8, 0xece3d6, 0xcfc6b8];
  const wallsTower = [0xc7c2b8, 0xe0ddd6, 0xb9b4aa, 0xa9b4bf, 0xd6d0c4];
  for (let tries = 0; tries < count * 6 && nh + nt < count; tries++) {
    const gx = Math.round(((rnd() - 0.5) * 2 * radius) / street) * street;
    const gz = Math.round(((rnd() - 0.5) * 2 * radius) / street) * street;
    const d = Math.hypot(gx, gz) / radius;
    if (d > 1 || rnd() < d * 0.6) continue;
    const x = cx + gx, z = cz + gz;
    const h = terrain.heightAt(x, z);
    if (h < 4 || terrain.slopeAt(x, z) > 0.18 || nearAirport(terrain, x, z, 150)) continue;
    const tall = (1 - d) * (1 - d);
    const bh = 6 + rnd() * 6 + tall * rnd() * 75;
    if (bh > 18) {
      p.set(x, h - 2, z); q.identity(); s.set(14 + rnd() * 10, bh + 2, 14 + rnd() * 10);
      m4.compose(p, q, s);
      towers.setMatrixAt(nt, m4);
      col.setHex(wallsTower[Math.floor(rnd() * wallsTower.length)]).offsetHSL(0, 0, (rnd() - 0.5) * 0.06);
      towers.setColorAt(nt++, col);
    } else {
      p.set(x, h - 1, z);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() < 0.5 ? 0 : Math.PI / 2);
      s.set(8 + rnd() * 5, 4 + rnd() * 4, 9 + rnd() * 6);
      m4.compose(p, q, s);
      houses.setMatrixAt(nh, m4);
      col.setHex(wallsHouse[Math.floor(rnd() * wallsHouse.length)]);
      houses.setColorAt(nh++, col);
    }
  }
  houses.count = nh; towers.count = nt;
  for (const m of [houses, towers]) { m.castShadow = m.receiveShadow = true; m.computeBoundingSphere(); }
  return [houses, towers];
}

// ---------- clouds ----------
// Cumulus clouds built from soft camera-facing puffs: flat, shaded bases and bright,
// sunlit tops. Puffs are re-sorted far-to-near now and then so they blend correctly,
// and fade out as the camera flies into them.
function puffTexture() {
  const tex = canvasTexture(128, 128, (g, W) => {
    const rnd = makeRandom(9);
    g.clearRect(0, 0, W, W);
    for (let i = 0; i < 18; i++) {
      const r = W * (0.12 + rnd() * 0.16);
      const a = rnd() * Math.PI * 2, dd = rnd() * W * 0.22;
      const x = W / 2 + Math.cos(a) * dd, y = W / 2 + Math.sin(a) * dd * 0.8;
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, 'rgba(255,255,255,0.55)');
      grad.addColorStop(0.6, 'rgba(255,255,255,0.25)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
  });
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

function buildClouds(terrain) {
  const rnd = makeRandom(55);
  const puffs = [];
  const sunFlat = new THREE.Vector2(SUN_DIR.x, SUN_DIR.z).normalize();
  const cloud = (cx, base, cz, size) => {
    const n = 12 + Math.floor(rnd() * 14);
    for (let i = 0; i < n; i++) {
      const ox = (rnd() - 0.5) * size * 2.6, oz = (rnd() - 0.5) * size * 2.0;
      const d = Math.min(1, Math.hypot(ox / 1.3, oz) / size);
      const r = size * (0.4 + rnd() * 0.4) * (1 - d * 0.35);
      const oy = r * 0.45 + rnd() * size * 1.1 * (1 - d * 0.7);
      const height = oy / (size * 1.4);
      const sunSide = (ox * sunFlat.x + oz * sunFlat.y) / (size * 1.3);
      puffs.push({ x: cx + ox, y: base + oy, z: cz + oz, s: r * 2.6, shade: Math.min(1, Math.max(0.15, 0.3 + height * 0.75 + sunSide * 0.2)) });
    }
  };
  for (const t of terrain.thermals) cloud(t.x, t.top - 160, t.z, t.radius * 0.5 + 80);
  for (let i = 0; i < Math.round(80 * C.clouds); i++) cloud((rnd() - 0.5) * WORLD_SIZE * 1.3, 1500 + rnd() * 900, (rnd() - 0.5) * WORLD_SIZE * 1.3, 90 + rnd() * 170);

  if (!puffs.length) puffs.push({ x: 0, y: -5000, z: 0, s: 1, shade: 0 });
  const geo = new THREE.PlaneGeometry(1, 1);
  const shade = new THREE.InstancedBufferAttribute(new Float32Array(puffs.length), 1);
  shade.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aShade', shade);
  const material = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { map: { value: null } }]),
    transparent: true, depthWrite: false, fog: true,
    vertexShader: /* glsl */`
      attribute float aShade;
      varying vec2 vUv; varying float vShade; varying float vFade;
      #include <common>
      #include <fog_pars_vertex>
      #include <logdepthbuf_pars_vertex>
      void main() {
        vec4 center = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float size = length(instanceMatrix[0].xyz);
        vec4 mvPosition = viewMatrix * center;
        mvPosition.xy += position.xy * size;
        gl_Position = projectionMatrix * mvPosition;
        vUv = uv; vShade = aShade;
        float d = length(mvPosition.xyz);
        vFade = smoothstep(size * 0.25, size * 1.1, d);
        #include <logdepthbuf_vertex>
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D map;
      varying vec2 vUv; varying float vShade; varying float vFade;
      #include <common>
      #include <fog_pars_fragment>
      #include <logdepthbuf_pars_fragment>
      void main() {
        #include <logdepthbuf_fragment>
        float a = texture2D(map, vUv).a * vFade;
        if (a < 0.004) discard;
        // lit tops are a little warm, the shaded bases blue-grey
        vec3 c = mix(vec3(0.5, 0.55, 0.64), vec3(2.0, 1.95, 1.85), vShade);
        gl_FragColor = vec4(c, min(1.0, a * 1.35));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  material.uniforms.map.value = puffTexture();
  const mesh = new THREE.InstancedMesh(geo, material, puffs.length);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  const order = puffs.map((_, i) => i);
  const m4 = new THREE.Matrix4();
  let last = -1;
  mesh.userData.sort = (cam, time) => {
    if (time - last < 0.25) return;
    last = time;
    const cx = cam.x, cy = cam.y, cz = cam.z;
    for (const p of puffs) p.d = (p.x - cx) ** 2 + (p.y - cy) ** 2 + (p.z - cz) ** 2;
    order.sort((a, b) => puffs[b].d - puffs[a].d);
    order.forEach((idx, i) => {
      const p = puffs[idx];
      m4.makeScale(p.s, p.s, p.s).setPosition(p.x, p.y, p.z);
      mesh.setMatrixAt(i, m4);
      shade.array[i] = p.shade;
    });
    mesh.instanceMatrix.needsUpdate = true;
    shade.needsUpdate = true;
  };
  return mesh;
}

/** Small top-down image of the island for the minimap. */
function buildMinimap(terrain, c = document.createElement('canvas')) {
  const size = 256;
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

export function buildWorld(scene, terrain, renderer) {
  renderer.toneMappingExposure = EXPOSURE;
  const sky = buildAtmosphere(scene, renderer);

  const hemi = new THREE.HemisphereLight(0xcfe4ff, 0x4a5a32, 0.2);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1dc, 3.1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -90; sc.right = 90; sc.top = 90; sc.bottom = -90; sc.near = 1; sc.far = 3000;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.05;
  sun.shadow.radius = 2;
  scene.add(sun, sun.target);

  const region = new THREE.Group();
  scene.add(region);
  const minimap = document.createElement('canvas');
  let sea = null, clouds = null;
  const lights = { airports: [], socks: [] };

  /** (Re)build everything that depends on the place: ground, sea, airports, trees, towns, clouds. */
  function build(t) {
    region.traverse((o) => {
      o.geometry?.dispose();
      for (const m of [].concat(o.material || [])) {
        for (const v of Object.values(m)) if (v?.isTexture && v !== GLOW.tex) v.dispose();
        m.dispose();
      }
    });
    sea?.userData.uniforms.uDepth.value.dispose();
    region.clear();
    lights.airports.length = 0; lights.socks.length = 0;
    C = PALETTES[t.climate] || PALETTES.m;
    SNOW_LINE = t.snowLine ?? 1250;
    hemi.groundColor.copy(C.grassDark).lerp(new THREE.Color(0x4a5a32), 0.5);

    region.add(buildTerrain(t));
    sea = buildSea(t);
    region.add(sea);
    const airports = new THREE.Group();
    for (const a of AIRPORTS) buildAirport(a, airports, lights);
    region.add(airports);
    for (const tr of buildTrees(t)) region.add(tr);
    if (!t.region) {
      // the island: towns next to each airport, placed where the ground is flat enough
      for (const m of buildTown(t, -2600, 1800, 1300, 650, 7)) region.add(m);
      for (const m of buildTown(t, 9000, -8200, 900, 380, 8)) region.add(m);
    } else {
      // a town beside each real airport, on the flattest dry land a few kilometers away
      AIRPORTS.forEach((a, i) => {
        if (a.custom) return;
        let best = null;
        for (let k = 0; k < 12; k++) {
          const ang = (k / 12) * Math.PI * 2, d = 4200 + (k % 3) * 900;
          const x = a.x + Math.cos(ang) * d, z = a.z + Math.sin(ang) * d;
          if (Math.abs(x) > HALF * 0.85 || Math.abs(z) > HALF * 0.85) continue;
          let score = 0;
          for (let j = 0; j < 9; j++) {
            const px = x + ((j % 3) - 1) * 700, pz = z + (Math.floor(j / 3) - 1) * 700;
            const h = t.heightAt(px, pz);
            score += h > 4 ? 1 - Math.min(1, t.slopeAt(px, pz) * 6) : -1;
          }
          if (!best || score > best.score) best = { x, z, score };
        }
        if (!best || best.score < 3) return;
        const big = a.length >= 3000;
        for (const m of buildTown(t, best.x, best.z, big ? 2000 : 1100, big ? 1400 : 500, 11 + i)) region.add(m);
      });
    }
    clouds = buildClouds(t);
    region.add(clouds);
    buildMinimap(t, minimap);
  }
  build(terrain);
  let time = 0;

  return {
    sun, sky, minimap,
    /** Switch to another place (a new Terrain). */
    setTerrain: build,
    /**
     * Keep the sky around the camera and the shadow frustum around the aircraft,
     * animate the water, airport lights and windsocks.
     * wind: { dirFrom (deg), speed (m/s) }
     */
    update(camera, focus, dt = 0.016, wind = null) {
      time += dt;
      sky.position.copy(camera.position);
      sky.material.uniforms.time.value = time;
      sun.target.position.copy(focus);
      sun.position.copy(focus).addScaledVector(SUN_DIR, 1500);
      sea.userData.uniforms.uTime.value = time;
      clouds.userData.sort(camera.position, time);
      updateAirportLights(lights, camera, time);
      if (wind) {
        for (const s of lights.socks) {
          // the sock points downwind; it hangs limp in calm air
          s.pivot.rotation.y = -(wind.dirFrom + 180) * DEG - s.rot + Math.PI + Math.sin(time * 1.7) * 0.06 * Math.min(1, wind.speed / 4);
          s.droop.rotation.x = (1 - Math.min(1, wind.speed / 8)) * 1.2 + Math.sin(time * 3.1) * 0.03;
        }
      }
    },
  };
}
