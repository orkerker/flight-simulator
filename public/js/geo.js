// The real world: coastlines (Natural Earth land polygons from world-atlas), airports,
// great-circle navigation, and the description of the local area the simulator builds
// around a point on the globe.
//
// The simulator flies in a flat local frame centered on a "region" point:
// +X = east, -Z = north, meters. Regions are rebuilt as the aircraft travels.

import { AIRPORT_LIST } from './airports.js';
import { WORLD_SIZE } from './terrain.js';

export const EARTH_R = 6371000;
const DEG = Math.PI / 180;
export const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export { AIRPORT_LIST };
export const AIRPORT_BY_CODE = new Map(AIRPORT_LIST.map((a) => [a.code, a]));

// ---------- great circles ----------
export function distance(a, b) {
  const p1 = a.lat * DEG, p2 = b.lat * DEG, dp = p2 - p1, dl = (b.lon - a.lon) * DEG;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** Initial course from a to b, degrees true. */
export function bearing(a, b) {
  const p1 = a.lat * DEG, p2 = b.lat * DEG, dl = (b.lon - a.lon) * DEG;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / DEG + 360) % 360;
}
/** Point a fraction t of the way along the great circle from a to b. */
export function interpolate(a, b, t) {
  const d = distance(a, b) / EARTH_R;
  if (d < 1e-9) return { lat: a.lat, lon: a.lon };
  const A = Math.sin((1 - t) * d) / Math.sin(d), B = Math.sin(t * d) / Math.sin(d);
  const p1 = a.lat * DEG, l1 = a.lon * DEG, p2 = b.lat * DEG, l2 = b.lon * DEG;
  const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
  const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
  const z = A * Math.sin(p1) + B * Math.sin(p2);
  return { lat: Math.atan2(z, Math.hypot(x, y)) / DEG, lon: Math.atan2(y, x) / DEG };
}

export function formatLatLon({ lat, lon }) {
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
}

// ---------- local frame ----------
export class LocalFrame {
  constructor(lat, lon) {
    this.lat = lat; this.lon = lon;
    this.kx = 111320 * Math.max(0.05, Math.cos(lat * DEG));
    this.kz = 110574;
  }
  toLocal(lat, lon) { return { x: wrap180(lon - this.lon) * this.kx, z: -(lat - this.lat) * this.kz }; }
  toGeo(x, z) { return { lat: clamp(this.lat - z / this.kz, -89.9, 89.9), lon: wrap180(this.lon + x / this.kx) }; }
  /** Earth-centered position (meters) of a local point, on the tangent plane: drives the terrain noise. */
  noiseFrame() {
    const p = this.lat * DEG, l = this.lon * DEG;
    return {
      P0: [EARTH_R * Math.cos(p) * Math.cos(l), EARTH_R * Math.cos(p) * Math.sin(l), EARTH_R * Math.sin(p)],
      E: [-Math.sin(l), Math.cos(l), 0],
      N: [-Math.sin(p) * Math.cos(l), -Math.sin(p) * Math.sin(l), Math.cos(p)],
    };
  }
}

// ---------- coastlines ----------
let LAND = null; // [{ rings: [[[lon, lat], ...], ...], box: [minLon, minLat, maxLon, maxLat] }]

export async function loadLand(url = '/lib/world-atlas/land-50m.json') {
  if (LAND) return LAND;
  const topo = await (await fetch(url)).json();
  LAND = decodeTopo(topo);
  return LAND;
}
export const landLoaded = () => !!LAND;
export const landPolygons = () => LAND || [];

function decodeTopo(topo) {
  const [sx, sy] = topo.transform.scale, [tx, ty] = topo.transform.translate;
  const arcs = topo.arcs.map((arc) => {
    let x = 0, y = 0;
    return arc.map(([dx, dy]) => [(x += dx) * sx + tx, (y += dy) * sy + ty]);
  });
  const ring = (ids) => {
    const out = [];
    for (const i of ids) {
      const a = i >= 0 ? arcs[i] : arcs[~i].slice().reverse();
      for (let k = out.length ? 1 : 0; k < a.length; k++) out.push(a[k]);
    }
    return out;
  };
  const polys = [];
  const add = (rings) => {
    const rs = rings.map(ring);
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const [x, y] of rs[0]) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
    polys.push({ rings: rs, box: [a, b, c, d] });
  };
  for (const g of topo.objects.land.geometries) {
    if (g.type === 'Polygon') add(g.arcs);
    else if (g.type === 'MultiPolygon') for (const p of g.arcs) add(p);
  }
  return polys;
}

/** Is a point on land? (exact, ray casting; for picking and climate) */
export function isLand(lat, lon) {
  if (!LAND) return true;
  for (const p of LAND) {
    const [a, b, c, d] = p.box;
    if (lon < a || lon > c || lat < b || lat > d) continue;
    let inside = false;
    for (const r of p.rings) {
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, yi] = r[i], [xj, yj] = r[j];
        if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    if (inside) return true;
  }
  return false;
}

/**
 * Land share (0 sea .. 1 land) on an N x N grid covering the local world square,
 * softened so coasts become beaches and the land rises gradually inland.
 */
function landGrid(frame, N = 400, margin = 1.25) {
  const size = WORLD_SIZE * margin;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, N, N);
  const corner1 = frame.toGeo(-size / 2, size / 2), corner2 = frame.toGeo(size / 2, -size / 2);
  const box = [Math.min(corner1.lon, corner2.lon) - 0.5, corner1.lat - 0.5, Math.max(corner1.lon, corner2.lon) + 0.5, corner2.lat + 0.5];
  const crossesDateline = Math.abs(corner2.lon - corner1.lon) > 180;
  const toPx = (lon, lat) => {
    const { x, z } = frame.toLocal(lat, lon);
    return [((x + size / 2) / size) * N, ((z + size / 2) / size) * N];
  };
  g.fillStyle = '#fff';
  g.beginPath();
  for (const p of LAND || []) {
    const [a, b, cc, d] = p.box;
    if (d < box[1] || b > box[3]) continue;
    if (!crossesDateline && (cc < box[0] || a > box[2])) continue;
    for (const r of p.rings) {
      r.forEach(([lon, lat], i) => { const [px, py] = toPx(lon, lat); if (i) g.lineTo(px, py); else g.moveTo(px, py); });
      g.closePath();
    }
  }
  g.fill('evenodd');
  const raw = g.getImageData(0, 0, N, N).data;
  let data = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) data[i] = raw[i * 4] / 255;
  // two box blurs ~ a soft 1.2 km coast
  const blur = (src, r) => {
    const tmp = new Float32Array(N * N), out = new Float32Array(N * N);
    for (let y = 0; y < N; y++) {
      let s = 0;
      for (let x = -r; x <= r; x++) s += src[y * N + clamp(x, 0, N - 1)];
      for (let x = 0; x < N; x++) {
        tmp[y * N + x] = s / (2 * r + 1);
        s += src[y * N + clamp(x + r + 1, 0, N - 1)] - src[y * N + clamp(x - r, 0, N - 1)];
      }
    }
    for (let x = 0; x < N; x++) {
      let s = 0;
      for (let y = -r; y <= r; y++) s += tmp[clamp(y, 0, N - 1) * N + x];
      for (let y = 0; y < N; y++) {
        out[y * N + x] = s / (2 * r + 1);
        s += tmp[clamp(y + r + 1, 0, N - 1) * N + x] - tmp[clamp(y - r, 0, N - 1) * N + x];
      }
    }
    return out;
  };
  data = blur(blur(data, 4), 4);
  return { N, size, data };
}

// ---------- climate ----------
const DESERTS = [ // rough boxes: [minLat, maxLat, minLon, maxLon]
  [15, 32, -17, 33], [13, 32, 34, 60], [25, 40, 55, 72], [36, 47, 75, 112], [-32, -19, 114, 142],
  [28, 42, -120, -103], [-28, -16, -72, -68], [-28, -18, 15, 22], [22, 30, 68, 74],
];
const nearestAirport = (lat, lon, within = Infinity) => {
  let best = null, bd = within;
  for (const a of AIRPORT_LIST) {
    const d = distance({ lat, lon }, a);
    if (d < bd) { bd = d; best = a; }
  }
  return best;
};
export function climateAt(lat, lon) {
  const a = nearestAirport(lat, lon, 350000);
  if (a) return a.climate;
  const al = Math.abs(lat);
  if (al > 62) return 'a';
  if (DESERTS.some(([a1, a2, b1, b2]) => lat >= a1 && lat <= a2 && lon >= b1 && lon <= b2)) return 'd';
  if (al < 18) return 'r';
  if (al < 40) return 'm';
  return 't';
}

export function airportName(a) { return a.custom ? a.he : `${a.he} (${a.code})`; }

/** A place picked anywhere on the globe becomes an airstrip there. */
export function customPlace(lat, lon) {
  const land = isLand(lat, lon);
  return {
    code: 'GEO', he: land ? `נקודה ${formatLatLon({ lat, lon })}` : `אי מלאכותי ${formatLatLon({ lat, lon })}`,
    en: formatLatLon({ lat, lon }), lat, lon, elev: land ? null : 6, heading: 0, length: 2800,
    climate: climateAt(lat, lon), relief: null, custom: true, land,
  };
}

// ---------- region: the local area to build ----------
/**
 * Everything terrain.js needs to build the world around (lat, lon).
 * extra: places to include even if not in the airport list (a picked custom point).
 */
export function regionAt(lat, lon, extra = []) {
  const frame = new LocalFrame(lat, lon);
  const half = WORLD_SIZE / 2;
  const all = [...AIRPORT_LIST, ...extra.filter((e) => e.custom)];
  const local = [], near = [];
  for (const a of all) {
    const d = distance({ lat, lon }, a);
    if (d > 700000) continue;
    const p = frame.toLocal(a.lat, a.lon);
    const elev = a.elev ?? null;
    if (elev !== null) near.push({ x: p.x, z: p.z, elev, relief: a.relief ?? 1 });
    if (Math.abs(p.x) < half - 3000 && Math.abs(p.z) < half - 3000) local.push({ a, x: p.x, z: p.z });
  }
  // keep runways apart: when two fields overlap, keep the first (bigger airports come first in the list)
  const airports = [];
  for (const { a, x, z } of local) {
    if (airports.some((b) => Math.hypot(b.x - x, b.z - z) < 4500)) continue;
    airports.push({
      id: a.code, code: a.code, name: a.he, en: a.en, x, z, heading: a.heading,
      length: clamp(a.length, 500, 4400), width: a.length >= 3000 ? 60 : a.length >= 1800 ? 45 : 30,
      elevation: a.elev ?? undefined, geo: { lat: a.lat, lon: a.lon }, custom: !!a.custom, src: a,
    });
  }
  // Ground elevation and roughness between airports: inverse-distance blend of nearby fields,
  // with a background of low hills far from any of them.
  const bgElev = 180, bgRelief = 1;
  const idw = (x, z) => {
    let sw = 1 / (400000 ** 3), se = bgElev * sw, sr = bgRelief * sw;
    for (const n of near) {
      const d2 = (x - n.x) ** 2 + (z - n.z) ** 2 + 2500 ** 2;
      const w = 1 / (d2 * Math.sqrt(d2));
      sw += w; se += n.elev * w; sr += n.relief * w;
    }
    return [se / sw, sr / sw];
  };
  // coarse grid, interpolated (the blend is smooth)
  const G = 33, step = WORLD_SIZE / (G - 1);
  const ge = new Float32Array(G * G), gr = new Float32Array(G * G);
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
    const [e, r] = idw(-half + i * step, -half + j * step);
    ge[j * G + i] = e; gr[j * G + i] = r;
  }
  const sample = (arr, x, z) => {
    const gx = clamp((x + half) / step, 0, G - 1.001), gz = clamp((z + half) / step, 0, G - 1.001);
    const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j;
    const a = arr[j * G + i], b = arr[j * G + i + 1], c = arr[(j + 1) * G + i], d = arr[(j + 1) * G + i + 1];
    return (a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz;
  };
  const grid = LAND ? landGrid(frame) : null;
  const landAt = grid ? (x, z) => {
    const N = grid.N;
    const gx = clamp(((x + grid.size / 2) / grid.size) * N - 0.5, 0, N - 1.001), gz = clamp(((z + grid.size / 2) / grid.size) * N - 0.5, 0, N - 1.001);
    const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j;
    const d = grid.data;
    const a = d[j * N + i], b = d[j * N + i + 1], c = d[(j + 1) * N + i], e = d[(j + 1) * N + i + 1];
    return (a + (b - a) * fx) * (1 - fz) + (c + (e - c) * fx) * fz;
  } : null;
  const climate = climateAt(lat, lon);
  return {
    lat, lon, frame, airports, climate,
    baseElev: (x, z) => sample(ge, x, z),
    relief: (x, z) => sample(gr, x, z),
    landAt,
    seed: 4242, // one seed for the whole planet: neighbouring regions join up
    noise: frame.noiseFrame(),
  };
}
