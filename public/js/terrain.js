// Procedural island terrain shared by the renderer and the physics.
// No rendering dependencies, so it also runs headless in the tests.
//
// World axes: +X = east, -Z = north, +Y = up. Units: meters.

export const WORLD_SIZE = 40000;      // meters, square
export const SEGMENTS = 800;          // grid cells per side (50 m cells)
export const CELL = WORLD_SIZE / SEGMENTS;
export const HALF = WORLD_SIZE / 2;
export const SEA_LEVEL = 0;

// ---------- seeded gradient noise ----------
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeRandom(seed) { return mulberry32(seed); }

export function makeNoise(seed) {
  const rnd = mulberry32(seed);
  const perm = new Uint8Array(512);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const gx = new Float32Array(256), gy = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const a = rnd() * Math.PI * 2; gx[i] = Math.cos(a); gy[i] = Math.sin(a); }
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  return function noise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const X = xi & 255, Y = yi & 255;
    const g = (ix, iy, dx, dy) => { const h = perm[ix + perm[iy]]; return gx[h] * dx + gy[h] * dy; };
    const n00 = g(X, Y, xf, yf), n10 = g(X + 1, Y, xf - 1, yf);
    const n01 = g(X, Y + 1, xf, yf - 1), n11 = g(X + 1, Y + 1, xf - 1, yf - 1);
    const u = fade(xf), v = fade(yf);
    return (n00 + u * (n10 - n00)) + v * ((n01 + u * (n11 - n01)) - (n00 + u * (n10 - n00)));
  };
}

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

// ---------- airports ----------
// heading: runway direction in degrees (0 = north). elevation is set when the terrain is built.
export const AIRPORTS = [
  { id: 'main', name: 'שדה ראשי', x: 0, z: 0, heading: 0, length: 1600, width: 45 },
  { id: 'north', name: 'שדה צפוני', x: 6500, z: -9500, heading: 90, length: 1300, width: 40 },
];

export class Terrain {
  constructor(seed = 1234) {
    this.seed = seed;
    const n1 = makeNoise(seed), n2 = makeNoise(seed + 1), n3 = makeNoise(seed + 2);
    const N = SEGMENTS + 1;
    this.N = N;
    this.heights = new Float32Array(N * N);

    const natural = (x, z) => {
      // rolling hills
      let h = 0, amp = 1, freq = 1 / 5000, norm = 0;
      for (let o = 0; o < 6; o++) { h += amp * n1(x * freq, z * freq); norm += amp; amp *= 0.5; freq *= 2; }
      h = (h / norm) * 260 + 110;
      // mountain ranges (ridged noise), kept away from the airports
      const ridge = 1 - Math.abs(n2(x / 6500, z / 6500));
      const mask = smoothstep(-0.15, 0.45, n3(x / 11000 + 3.7, z / 11000 - 1.3));
      let awayFromAirports = 1;
      for (const a of AIRPORTS) {
        const d = Math.hypot(x - a.x, z - a.z);
        awayFromAirports = Math.min(awayFromAirports, smoothstep(1800, 6000, d));
      }
      h += Math.pow(ridge, 3) * 1700 * mask * awayFromAirports;
      // finer ridges and gullies on the mountain flanks
      const ridge2 = 1 - Math.abs(n2(x / 1300 + 7.1, z / 1300 - 2.9));
      h += (Math.pow(ridge2, 2) - 0.45) * 160 * mask * awayFromAirports * smoothstep(0.15, 0.6, ridge);
      // small hills and dips everywhere else
      h += n1(x / 700 + 11.3, z / 700 - 5.1) * 14 + n3(x / 260 - 3.3, z / 260 + 8.8) * 4;
      // island: sink everything toward the edges into the sea
      const r = Math.hypot(x, z) / (HALF * 0.8);
      h -= smoothstep(0.72, 1.0, r) * 700;
      return h;
    };

    // Airport elevations: natural ground at the center, kept above the sea.
    for (const a of AIRPORTS) {
      a.elevation = Math.max(25, Math.round(natural(a.x, a.z)));
      const rad = (a.heading * Math.PI) / 180;
      a.dir = { x: Math.sin(rad), z: -Math.cos(rad) };       // along the runway
      a.side = { x: Math.cos(rad), z: Math.sin(rad) };       // across the runway
    }

    for (let row = 0; row < N; row++) {
      for (let col = 0; col < N; col++) {
        const x = -HALF + col * CELL, z = -HALF + row * CELL;
        let h = natural(x, z);
        for (const a of AIRPORTS) {
          const { along, across } = this.runwayLocal(a, x, z);
          // keep a long flat, open area past both runway ends, even for short runways
          const dx = Math.max(0, Math.abs(along) - Math.max(a.length / 2 + 250, 1550));
          const dz = Math.max(0, Math.abs(across) - 220);
          const dist = Math.hypot(dx, dz);
          h = lerp(a.elevation, h, smoothstep(0, 900, dist));
        }
        this.heights[row * N + col] = h;
      }
    }

    // Thermals (rising air) for the glider, over sunny land.
    const rnd = mulberry32(seed + 99);
    this.thermals = [];
    let tries = 0;
    while (this.thermals.length < 45 && tries++ < 2000) {
      const x = (rnd() - 0.5) * WORLD_SIZE * 0.75, z = (rnd() - 0.5) * WORLD_SIZE * 0.75;
      const g = this.heightAt(x, z);
      if (g < 20 || g > 900) continue;
      if (AIRPORTS.some((a) => Math.hypot(x - a.x, z - a.z) < 1200)) continue;
      this.thermals.push({
        x, z,
        radius: 180 + rnd() * 220,
        strength: 2.0 + rnd() * 3.0,        // m/s at the core
        top: Math.max(g + 900, 1300 + rnd() * 900),
      });
    }
    // One reliable thermal close to the main airport so gliding is easy to try.
    this.thermals.push({ x: 1600, z: -2600, radius: 320, strength: 4.0, top: 1900 });
  }

  runwayLocal(a, x, z) {
    const dx = x - a.x, dz = z - a.z;
    return { along: dx * a.dir.x + dz * a.dir.z, across: dx * a.side.x + dz * a.side.z };
  }

  /** Runway under (x, z), or null. */
  runwayAt(x, z) {
    for (const a of AIRPORTS) {
      const { along, across } = this.runwayLocal(a, x, z);
      if (Math.abs(along) <= a.length / 2 + 30 && Math.abs(across) <= a.width / 2 + 5) return a;
    }
    return null;
  }

  gridHeight(col, row) {
    if (col < 0 || row < 0 || col >= this.N || row >= this.N) return -300;
    return this.heights[row * this.N + col];
  }

  /** Ground height, interpolated exactly like the rendered triangles (three.js PlaneGeometry). */
  heightAt(x, z) {
    const gx = (x + HALF) / CELL, gz = (z + HALF) / CELL;
    const col = Math.floor(gx), row = Math.floor(gz);
    if (col < 0 || row < 0 || col >= SEGMENTS || row >= SEGMENTS) return -300;
    const fx = gx - col, fz = gz - row;
    const a = this.gridHeight(col, row);         // (0,0)
    const b = this.gridHeight(col, row + 1);     // (0,1)
    const c = this.gridHeight(col + 1, row + 1); // (1,1)
    const d = this.gridHeight(col + 1, row);     // (1,0)
    if (fx + fz <= 1) return a + (d - a) * fx + (b - a) * fz;
    return c + (b - c) * (1 - fx) + (d - c) * (1 - fz);
  }

  /** Steepness of the ground in radians. */
  slopeAt(x, z) {
    const e = 15;
    const hx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const hz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    return Math.atan(Math.hypot(hx, hz) / (2 * e));
  }

  /** Vertical air movement (m/s) from thermals at a point. */
  liftAt(x, y, z) {
    let w = 0;
    for (const t of this.thermals) {
      const dx = x - t.x, dz = z - t.z;
      const r2 = (dx * dx + dz * dz) / (t.radius * t.radius);
      if (r2 > 9) continue;
      const ground = this.heightAt(t.x, t.z);
      const agl = y - ground;
      const vertical = smoothstep(20, 200, agl) * (1 - smoothstep(t.top - 250, t.top, y));
      // strong core with a ring of gentle sink around it
      w += t.strength * vertical * (Math.exp(-r2) - 0.25 * Math.exp(-r2 / 4) * (r2 > 1 ? 1 : 0));
    }
    return w;
  }
}
