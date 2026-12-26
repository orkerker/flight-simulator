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
// The airports of the world currently built. The array is shared by every module and refilled
// in place whenever a Terrain is built (the island's two fields, or the real ones of a region).
export const AIRPORTS = [];
const ISLAND_AIRPORTS = [
  { id: 'main', name: 'שדה ראשי', x: 0, z: 0, heading: 0, length: 1600, width: 45 },
  { id: 'north', name: 'שדה צפוני', x: 6500, z: -9500, heading: 90, length: 1300, width: 40 },
];

/** 3D gradient noise (Perlin), about -1..1. Used on Earth-centered coordinates. */
export function makeNoise3(seed) {
  const rnd = mulberry32(seed);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const G = [[1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0], [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1], [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1]];
  const gx = new Float32Array(256), gy = new Float32Array(256), gz = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const g = G[i % 12]; gx[i] = g[0]; gy[i] = g[1]; gz[i] = g[2]; }
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  return function noise(x, y, z) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = x - xi, yf = y - yi, zf = z - zi;
    const X = xi & 255, Y = yi & 255, Z = zi & 255;
    const u = fade(xf), v = fade(yf), w = fade(zf);
    const A = perm[X] + Y, AA = perm[A] + Z, AB = perm[A + 1] + Z;
    const B = perm[X + 1] + Y, BA = perm[B] + Z, BB = perm[B + 1] + Z;
    const g = (h, dx, dy, dz) => gx[h] * dx + gy[h] * dy + gz[h] * dz;
    const l = (a, b, t) => a + (b - a) * t;
    return l(
      l(l(g(perm[AA], xf, yf, zf), g(perm[BA], xf - 1, yf, zf), u), l(g(perm[AB], xf, yf - 1, zf), g(perm[BB], xf - 1, yf - 1, zf), u), v),
      l(l(g(perm[AA + 1], xf, yf, zf - 1), g(perm[BA + 1], xf - 1, yf, zf - 1), u), l(g(perm[AB + 1], xf, yf - 1, zf - 1), g(perm[BB + 1], xf - 1, yf - 1, zf - 1), u), v),
      w,
    );
  };
}

/** Separable box blur of an N x N grid. */
function boxBlur(src, N, r) {
  const tmp = new Float32Array(N * N), out = new Float32Array(N * N);
  const c = (i) => Math.max(0, Math.min(N - 1, i));
  for (let y = 0; y < N; y++) {
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[y * N + c(x)];
    for (let x = 0; x < N; x++) { tmp[y * N + x] = sum / (2 * r + 1); sum += src[y * N + c(x + r + 1)] - src[y * N + c(x - r)]; }
  }
  for (let x = 0; x < N; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp[c(y) * N + x];
    for (let y = 0; y < N; y++) { out[y * N + x] = sum / (2 * r + 1); sum += tmp[c(y + r + 1) * N + x] - tmp[c(y - r) * N + x]; }
  }
  return out;
}

function prepareAirport(a) {
  const rad = (a.heading * Math.PI) / 180;
  a.dir = { x: Math.sin(rad), z: -Math.cos(rad) };       // along the runway
  a.side = { x: Math.cos(rad), z: Math.sin(rad) };       // across the runway
}

export class Terrain {
  /**
   * seed: the island's noise seed. region (from geo.js regionAt): build the area around a real
   * place instead, with its coastline, airports, elevation and climate.
   */
  constructor(seed = 1234, region = null) {
    this.seed = seed;
    this.region = region;
    this.climate = region ? region.climate : 'm';
    const N = SEGMENTS + 1;
    this.N = N;
    this.heights = new Float32Array(N * N);
    if (region) this.buildRegion(region);
    else this.buildIsland(seed);
  }

  /** The original procedural island with two airfields. */
  buildIsland(seed) {
    AIRPORTS.splice(0, AIRPORTS.length, ...ISLAND_AIRPORTS.map((a) => ({ ...a })));
    const n1 = makeNoise(seed), n2 = makeNoise(seed + 1), n3 = makeNoise(seed + 2);
    const N = this.N;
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
      prepareAirport(a);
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

    this.makeThermals(seed);
    // One reliable thermal close to the main airport so gliding is easy to try.
    this.thermals.push({ x: 1600, z: -2600, radius: 320, strength: 4.0, top: 1900 });
  }

  /**
   * A real place. Heights are a fixed function of the position on the planet (3D noise on
   * Earth-centered coordinates), shaped by the coastline, the elevation of nearby airports and
   * how mountainous their surroundings are; so neighbouring regions join up.
   */
  buildRegion(R) {
    AIRPORTS.splice(0, AIRPORTS.length, ...R.airports.map((a) => ({ ...a })));
    const N = this.N;
    const n1 = makeNoise3(R.seed), n2 = makeNoise3(R.seed + 1), n3 = makeNoise3(R.seed + 2);
    const [P0x, P0y, P0z] = R.noise.P0, [Ex, Ey, Ez] = R.noise.E, [Nx, Ny, Nz] = R.noise.N;
    const snowy = R.climate === 'a';
    const land = (x, z, px, py, pz) => {
      if (!R.landAt) return 1;
      let l = R.landAt(x, z) + n1(px / 1700 + 5.1, py / 1700, pz / 1700) * 0.14 + n2(px / 520, py / 520 + 3.3, pz / 520) * 0.05;
      for (const a of AIRPORTS) {
        const d = Math.hypot(x - a.x, z - a.z);
        l = Math.max(l, 1.1 - smoothstep(a.length / 2 + 1200, a.length / 2 + 3500, d)); // airports stand on land
      }
      return l;
    };
    const natural = (x, z, withAirports = true) => {
      const px = P0x + Ex * x - Nx * z, py = P0y + Ey * x - Ny * z, pz = P0z + Ez * x - Nz * z;
      const relief = R.relief(x, z);
      const hillAmp = lerp(50, 300, smoothstep(0, 2, relief));
      const mtnAmp = relief < 1 ? 0 : lerp(0, 2400, smoothstep(1, 3, relief));
      let h = 0, amp = 1, f = 1 / 5000, norm = 0;
      for (let o = 0; o < 6; o++) { h += amp * n1(px * f, py * f, pz * f); norm += amp; amp *= 0.5; f *= 2; }
      h = (h / norm) * hillAmp;
      const ridge = 1 - Math.abs(n2(px / 6500, py / 6500, pz / 6500));
      const mask = smoothstep(relief > 2.4 ? -0.6 : -0.15, 0.45, n3(px / 11000 + 3.7, py / 11000, pz / 11000 - 1.3));
      let away = 1;
      if (withAirports) for (const a of AIRPORTS) away = Math.min(away, smoothstep(1800, 6000, Math.hypot(x - a.x, z - a.z)));
      h += Math.pow(ridge, 3) * mtnAmp * mask * away;
      const ridge2 = 1 - Math.abs(n2(px / 1300 + 7.1, py / 1300, pz / 1300 - 2.9));
      h += (Math.pow(ridge2, 2) - 0.45) * 160 * mask * away * smoothstep(0.15, 0.6, ridge) * smoothstep(1, 2, relief);
      h += n1(px / 700 + 11.3, py / 700, pz / 700 - 5.1) * 14 + n3(px / 260 - 3.3, py / 260, pz / 260 + 8.8) * 4;
      const inland = Math.max(3, R.baseElev(x, z) + h);
      const l = land(x, z, px, py, pz);
      // coast: sea floor -> beach -> rising land a couple of kilometers inland
      const coast = smoothstep(0.44, 0.56, l);
      const ramp = smoothstep(0.5, 1.0, l);
      const hLand = 2.5 + (inland - 2.5) * ramp;
      const hSea = -4 - 70 * smoothstep(0.44, 0.05, l);
      return lerp(hSea, hLand, coast);
    };

    for (const a of AIRPORTS) {
      if (a.elevation === undefined || a.elevation === null) a.elevation = Math.max(25, Math.round(natural(a.x, a.z, false)));
      a.elevation = Math.max(3, a.elevation);
      prepareAirport(a);
    }
    for (let row = 0; row < N; row++) {
      for (let col = 0; col < N; col++) {
        const x = -HALF + col * CELL, z = -HALF + row * CELL;
        let h = natural(x, z);
        for (const a of AIRPORTS) {
          const { along, across } = this.runwayLocal(a, x, z);
          const dx = Math.max(0, Math.abs(along) - Math.max(a.length / 2 + 250, 1550));
          const dz = Math.max(0, Math.abs(across) - 220);
          h = lerp(a.elevation, h, smoothstep(0, 900, Math.hypot(dx, dz)));
        }
        this.heights[row * N + col] = h;
      }
    }
    // The last 1.6 km ease into a smooth (2 km blurred) version of the land, and past the edge
    // that smooth border just continues (heightAt clamps to it; world.js draws it outward).
    const blurred = boxBlur(this.heights, N, 40);
    for (let row = 0; row < N; row++) {
      for (let col = 0; col < N; col++) {
        const e = Math.min(row, col, N - 1 - row, N - 1 - col) / (N - 1);
        if (e < 0.04) { const k = row * N + col; this.heights[k] = lerp(blurred[k], this.heights[k], smoothstep(0, 0.04, e)); }
      }
    }
    this.clampEdges = true;
    this.snowLine = snowy ? -100 : 2600 + R.baseElev(0, 0) * 0.5;
    this.makeThermals(R.seed + Math.round(R.lat * 100) + Math.round(R.lon * 100));
  }

  makeThermals(seed) {
    // Thermals (rising air) for gliders, over sunny land.
    const rnd = mulberry32(seed + 99);
    this.thermals = [];
    let tries = 0;
    while (this.thermals.length < 45 && tries++ < 2000) {
      const x = (rnd() - 0.5) * WORLD_SIZE * 0.75, z = (rnd() - 0.5) * WORLD_SIZE * 0.75;
      const g = this.heightAt(x, z);
      if (g < 20 || g > 900 + (this.region ? this.region.baseElev(x, z) : 0)) continue;
      if (AIRPORTS.some((a) => Math.hypot(x - a.x, z - a.z) < 1200)) continue;
      this.thermals.push({
        x, z,
        radius: 180 + rnd() * 220,
        strength: 2.0 + rnd() * 3.0,        // m/s at the core
        top: Math.max(g + 900, 1300 + rnd() * 900),
      });
    }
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
    if (col < 0 || row < 0 || col >= this.N || row >= this.N) {
      if (!this.clampEdges) return -300;
      col = Math.max(0, Math.min(this.N - 1, col)); row = Math.max(0, Math.min(this.N - 1, row));
    }
    return this.heights[row * this.N + col];
  }

  /** Ground height, interpolated exactly like the rendered triangles (three.js PlaneGeometry). */
  heightAt(x, z) {
    const gx = (x + HALF) / CELL, gz = (z + HALF) / CELL;
    const col = Math.floor(gx), row = Math.floor(gz);
    if (col < 0 || row < 0 || col >= SEGMENTS || row >= SEGMENTS) {
      if (!this.clampEdges) return -300;
      return this.gridHeight(Math.max(0, Math.min(SEGMENTS, col)), Math.max(0, Math.min(SEGMENTS, row)));
    }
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
