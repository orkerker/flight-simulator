// Procedural low-poly aircraft models with animated control surfaces.
// Model axes match the physics: forward = -Z, up = +Y, right = +X; origin = center of gravity.
// In the helpers below, "f" means distance forward of the origin (so z = -f).

import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { AIRCRAFT } from './aircraft.js';

// Painted metal: fairly glossy, so the sky reflects along the fuselage.
const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.38, metalness: 0.25, ...extra });
const GLASS = () => new THREE.MeshStandardMaterial({ color: 0x0e1822, roughness: 0.03, metalness: 0.95, transparent: true, opacity: 0.78 });

/** Smooth normals across shared corners (rounded edges catch the light). */
function smooth(geo) {
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  const g = mergeVertices(geo, 1e-3);
  g.computeVertexNormals();
  return g;
}

/** Extruded slab with rounded edges, `thickness` thick in total, centered on the extrusion axis. */
function roundedExtrude(shape, thickness) {
  const bevel = thickness * 0.42;
  const depth = Math.max(0.002, thickness - 2 * bevel);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: Math.min(bevel, 0.09), bevelSegments: 3, curveSegments: 6,
  });
  geo.translate(0, 0, -depth / 2);
  return smooth(geo);
}

function mesh(geo, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}
const box = (w, h, d, material, x, y, z) => mesh(new THREE.BoxGeometry(w, h, d), material, x, y, z);

/** Body of revolution. profile: [[f, radius], ...] from nose to tail. */
function fuselage(profile, material, y = 0, segments = 36) {
  const pts = profile.map(([f, r]) => new THREE.Vector2(Math.max(r, 0.001), f)).reverse(); // increasing f
  const geo = new THREE.LatheGeometry(pts, segments);
  geo.rotateX(-Math.PI / 2); // lathe axis (y) -> forward (-z)
  const m = mesh(geo, material, 0, y, 0);
  m.material.side = THREE.DoubleSide;
  return m;
}

/** Flat planform lying in the horizontal plane. points: [[x, f], ...]. */
function planform(points, thickness, material, y = 0) {
  const shape = new THREE.Shape(points.map(([x, f]) => new THREE.Vector2(x, f)));
  const geo = roundedExtrude(shape, thickness);
  geo.rotateX(-Math.PI / 2);         // shape y (forward) -> -z, extrusion -> +y
  return mesh(geo, material, 0, y, 0);
}

/** Vertical fin. points: [[f, up], ...]. */
function fin(points, thickness, material, x = 0) {
  const shape = new THREE.Shape(points.map(([f, u]) => new THREE.Vector2(f, u)));
  const geo = roundedExtrude(shape, thickness);
  geo.rotateY(Math.PI / 2);          // shape x (forward) -> -z, extrusion -> +x
  return mesh(geo, material, x, 0, 0);
}

/** A cylinder between two points. */
function rod(a, b, r, material) {
  const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
  const len = va.distanceTo(vb);
  const m = mesh(new THREE.CylinderGeometry(r, r, len, 6), material);
  m.position.copy(va).add(vb).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize());
  return m;
}

/**
 * Horizontal control surface hinged along the line (x1,f1)-(x2,f2), x1 < x2, extending `chord` behind it.
 * Returns the pivot: set pivot.rotation.x to deflect (+ = trailing edge down).
 */
function hSurface(parent, x1, f1, x2, f2, chord, thick, material, y) {
  const dx = x2 - x1, dz = -(f2 - f1);
  const len = Math.hypot(dx, dz);
  const hinge = new THREE.Group();
  hinge.position.set((x1 + x2) / 2, y, -(f1 + f2) / 2);
  hinge.rotation.y = Math.atan2(-dz, dx);
  const pivot = new THREE.Group();
  pivot.add(box(len, thick, chord, material, 0, 0, chord / 2));
  hinge.add(pivot);
  parent.add(hinge);
  return pivot;
}

/** Rudder hinged from (f1,u1) at the bottom to (f2,u2) at the top. pivot.rotation.y: + = trailing edge right. */
function vSurface(parent, f1, u1, f2, u2, chord, thick, material) {
  const dy = u2 - u1, dz = -(f2 - f1);
  const len = Math.hypot(dy, dz);
  const hinge = new THREE.Group();
  hinge.position.set(0, u1, -f1);
  hinge.rotation.x = Math.atan2(dz, dy);
  const pivot = new THREE.Group();
  pivot.add(box(thick, len, chord, material, 0, len / 2, chord / 2));
  hinge.add(pivot);
  parent.add(hinge);
  return pivot;
}

/** Landing gear leg from (x, topY, f) down to the ground at -gearHeight. */
function gearLeg(parent, { x, f, topY, gearHeight, wheelR, wheelW = 0.2, twin = false, retract = null }, materials) {
  const group = new THREE.Group();
  group.position.set(x, topY, -f);
  const wheelY = -gearHeight + wheelR - topY;
  group.add(rod([0, 0, 0], [0, wheelY, 0], Math.max(0.05, wheelR * 0.18), materials.strut));
  const wheelGeo = new THREE.CylinderGeometry(wheelR, wheelR, wheelW, 24);
  wheelGeo.rotateZ(Math.PI / 2);
  const offsets = twin ? [-wheelW * 0.75, wheelW * 0.75] : [0];
  for (const o of offsets) group.add(mesh(wheelGeo, materials.tire, o, wheelY, 0));
  parent.add(group);
  return { group, retract };
}

function propeller(parent, f, y, radius, blades, materials) {
  const hub = new THREE.Group();
  hub.position.set(0, y, -f);
  const spinner = mesh(new THREE.ConeGeometry(radius * 0.13, radius * 0.35, 12), materials.spinner);
  spinner.rotation.x = -Math.PI / 2;
  spinner.position.z = -radius * 0.12;
  hub.add(spinner);
  const spin = new THREE.Group();
  for (let i = 0; i < blades; i++) {
    const blade = box(radius * 0.11, radius, 0.04, materials.blade, 0, radius / 2, 0);
    const holder = new THREE.Group();
    holder.rotation.z = (i / blades) * Math.PI * 2;
    blade.rotation.y = 0.35;
    holder.add(blade);
    spin.add(holder);
  }
  hub.add(spin);
  const disc = new THREE.Mesh(
    new THREE.CircleGeometry(radius, 32),
    new THREE.MeshBasicMaterial({ color: 0x222222, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide }),
  );
  disc.visible = false;
  hub.add(disc);
  parent.add(hub);
  return { spin, disc };
}

function flame(parent, f, y, radius, length) {
  const g = new THREE.Group();
  g.position.set(0, y, -f);
  const outer = new THREE.Mesh(
    new THREE.ConeGeometry(radius, length, 16, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  outer.rotation.x = Math.PI / 2; // cone tip toward +z (backward)
  outer.position.z = length / 2;
  const inner = new THREE.Mesh(
    new THREE.ConeGeometry(radius * 0.6, length * 0.6, 16, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x9fc8ff, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  inner.rotation.x = Math.PI / 2;
  inner.position.z = length * 0.3;
  g.add(outer, inner);
  g.visible = false;
  parent.add(g);
  return g;
}

function emptyParts() {
  return { props: [], flapsL: [], flapsR: [], ailL: [], ailR: [], elevators: [], rudders: [], gears: [], flames: [], speedBrakes: [], stabilator: null, hideInCockpit: [], missiles: [], lights: [], exhausts: [] };
}

// ---------- lights ----------
let glowTex = null;
function glow() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.2, 'rgba(255,255,255,0.8)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.15)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

/**
 * Navigation lights (steady red left, green right, white tail), white wingtip strobes
 * and a red flashing beacon. kind: 'nav' | 'strobe' | 'beacon'.
 */
function light(p, [x, y, z], color, kind, size = 1) {
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glow(), color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false,
  }));
  sprite.position.set(x, y, z);
  sprite.scale.setScalar(size);
  sprite.renderOrder = 6;
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.06 * size, 8, 6), new THREE.MeshBasicMaterial({ color, toneMapped: false }));
  bulb.position.set(x, y, z);
  p.lights.push({ sprite, bulb, kind, size, phase: Math.random() });
  return [sprite, bulb];
}

function addLights(root, p, { left, right, tail, beacons = [] }) {
  root.add(...light(p, left, 0xff2a1a, 'nav'), ...light(p, right, 0x2aff5a, 'nav'), ...light(p, tail, 0xffffff, 'nav', 0.8));
  root.add(...light(p, left, 0xffffff, 'strobe', 2.6), ...light(p, right, 0xffffff, 'strobe', 2.6));
  for (const b of beacons) root.add(...light(p, b, 0xff2010, 'beacon', 1.6));
}

/** Helmeted pilot, seen from outside only. */
function pilotHead(root, p, x, y, z, color = 0xe8e8e8) {
  const head = mesh(new THREE.SphereGeometry(0.13, 16, 12), mat(color, { roughness: 0.3 }), x, y, z);
  const visor = mesh(new THREE.SphereGeometry(0.135, 16, 8, -0.9, 1.8, 1.1, 0.7), mat(0x1a1a1a, { roughness: 0.05, metalness: 0.9 }), x, y, z);
  visor.rotation.y = Math.PI;
  const body = mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.4, 12), mat(0x4a5a3a, { roughness: 0.8 }), x, y - 0.3, z + 0.05);
  root.add(head, visor, body);
  p.hideInCockpit.push(head, visor, body);
}

// ---------------------------------------------------------------------------

function buildTrainer(spec = {}) {
  const root = new THREE.Group(), p = emptyParts();
  const white = mat(spec.color && spec.color !== 0xf4f5f7 ? spec.color : 0xf2f2ee), red = mat(spec.accent ?? 0xc8312b), dark = mat(0x333333);
  const m = { strut: mat(0x999999), tire: mat(0x1a1a1a), spinner: red, blade: dark };

  const body = fuselage([[4.0, 0], [3.95, 0.34], [3.6, 0.55], [2.6, 0.63], [1.4, 0.66], [0, 0.6], [-1.5, 0.42], [-3, 0.25], [-4.2, 0.12], [-4.3, 0]], white, 0.05);
  root.add(body); p.hideInCockpit.push(body);
  const glass = box(1.0, 0.42, 1.4, GLASS(), 0, 0.52, -1.1); root.add(glass); p.hideInCockpit.push(glass);
  for (const s of [-1, 1]) { const stripe = box(0.05, 0.12, 6.0, red, 0.62 * s, 0.05, 0.2); root.add(stripe); p.hideInCockpit.push(stripe); }

  // high wing: fixed part + flaps + ailerons along a straight trailing edge
  const wy = 0.95;
  root.add(box(11, 0.16, 1.15, white, 0, wy, -0.025));
  root.add(box(1.3, 0.14, 0.35, white, 0, wy, 0.725));
  root.add(box(0.2, 0.14, 0.35, red, 5.4, wy, 0.725), box(0.2, 0.14, 0.35, red, -5.4, wy, 0.725));
  root.add(box(0.6, 0.17, 1.15, red, 5.2, wy, -0.025), box(0.6, 0.17, 1.15, red, -5.2, wy, -0.025));
  p.flapsL.push(hSurface(root, -2.8, -0.55, -0.65, -0.55, 0.35, 0.12, white, wy));
  p.flapsR.push(hSurface(root, 0.65, -0.55, 2.8, -0.55, 0.35, 0.12, white, wy));
  p.ailL.push(hSurface(root, -5.3, -0.55, -2.8, -0.55, 0.35, 0.12, white, wy));
  p.ailR.push(hSurface(root, 2.8, -0.55, 5.3, -0.55, 0.35, 0.12, white, wy));
  root.add(rod([0.55, -0.35, 0.2], [2.6, wy - 0.08, 0.2], 0.04, m.strut), rod([-0.55, -0.35, 0.2], [-2.6, wy - 0.08, 0.2], 0.04, m.strut));

  // tail
  root.add(box(3.4, 0.08, 0.55, white, 0, 0.15, 3.675));
  p.elevators.push(hSurface(root, -1.7, -3.95, 1.7, -3.95, 0.45, 0.06, red, 0.15));
  root.add(fin([[-3.0, 0.3], [-3.75, 1.55], [-4.0, 1.55], [-4.0, 0.15]], 0.08, white));
  p.rudders.push(vSurface(root, -4.0, 0.15, -4.0, 1.55, 0.4, 0.07, red));

  p.props.push(propeller(root, 4.05, 0.05, 0.95, 2, m));
  addLights(root, p, { left: [-5.52, 0.95, -0.05], right: [5.52, 0.95, -0.05], tail: [0, 1.5, 4.05], beacons: [[0, 1.6, 3.85]] });
  pilotHead(root, p, -0.25, 0.42, -0.85);

  // fixed tricycle gear
  p.gears.push(gearLeg(root, { x: 1.15, f: -0.4, topY: -0.45, gearHeight: 1.45, wheelR: 0.3 }, m));
  p.gears.push(gearLeg(root, { x: -1.15, f: -0.4, topY: -0.45, gearHeight: 1.45, wheelR: 0.3 }, m));
  p.gears.push(gearLeg(root, { x: 0, f: 3.0, topY: -0.45, gearHeight: 1.45, wheelR: 0.24 }, m));
  return { root, parts: p };
}

function buildFighter(spec = {}) {
  const root = new THREE.Group(), p = emptyParts();
  const base = spec.color ?? 0x8c96a0;
  const grey = mat(base), darkGrey = mat(new THREE.Color(base).multiplyScalar(0.68)), metal = mat(0x3b3b3b, { metalness: 0.8, roughness: 0.4 });
  const m = { strut: mat(0xbbbbbb), tire: mat(0x1a1a1a) };

  const body = fuselage([[8, 0], [7.2, 0.25], [6, 0.5], [4.5, 0.75], [3, 0.9], [0, 1.0], [-3, 0.95], [-5.5, 0.75], [-6.8, 0.6], [-7, 0.55]], grey);
  root.add(body); p.hideInCockpit.push(body);
  const canopy = mesh(new THREE.SphereGeometry(1, 16, 10), GLASS(), 0, 0.72, -3.6);
  canopy.scale.set(0.55, 0.5, 1.8); root.add(canopy); p.hideInCockpit.push(canopy);
  root.add(box(0.7, 1.0, 3.2, darkGrey, 1.15, -0.25, -0.6), box(0.7, 1.0, 3.2, darkGrey, -1.15, -0.25, -0.6));

  const wy = -0.15;
  root.add(planform([[-5, -2.2], [0, 1.5], [5, -2.2], [5, -3.6], [0, -4.0], [-5, -3.6]], 0.18, grey, wy));
  const te = (x) => -4.0 + 0.4 * (Math.abs(x) / 5);
  const c = 0.7;
  p.flapsL.push(hSurface(root, -2.8, te(2.8) + c, -1.2, te(1.2) + c, c, 0.2, darkGrey, wy));
  p.flapsR.push(hSurface(root, 1.2, te(1.2) + c, 2.8, te(2.8) + c, c, 0.2, darkGrey, wy));
  p.ailL.push(hSurface(root, -4.7, te(4.7) + c, -2.8, te(2.8) + c, c, 0.2, darkGrey, wy));
  p.ailR.push(hSurface(root, 2.8, te(2.8) + c, 4.7, te(4.7) + c, c, 0.2, darkGrey, wy));

  // all-moving tailplane (stabilator)
  const stab = new THREE.Group();
  stab.position.set(0, 0, 6.3);
  const tail = planform([[-3.2, -6.8], [0, -4.9], [3.2, -6.8], [3.2, -7.5], [0, -7.3], [-3.2, -7.5]], 0.12, grey, 0);
  tail.geometry.translate(0, 0, -6.3);
  stab.add(tail);
  root.add(stab);
  p.stabilator = stab;

  root.add(fin([[-3.8, 0.8], [-6.3, 4.0], [-7.0, 4.0], [-7.2, 0.6]], 0.14, grey));
  p.rudders.push(vSurface(root, -6.75, 1.0, -6.95, 3.9, 0.5, 0.12, darkGrey));

  const nozzle = mesh(new THREE.CylinderGeometry(0.5, 0.58, 0.9, 16, 1, true), metal, 0, 0, 7.3);
  nozzle.rotation.x = Math.PI / 2; nozzle.material.side = THREE.DoubleSide;
  root.add(nozzle);
  p.flames.push(flame(root, -7.75, 0, 0.45, 3.2));
  p.exhausts.push([0, 0, 7.9]);

  // speed brake on the spine
  const sbHinge = new THREE.Group(); sbHinge.position.set(0, 0.95, 1.5);
  const sbPivot = new THREE.Group(); sbPivot.add(box(0.9, 0.05, 1.4, darkGrey, 0, 0, -0.7));
  sbHinge.add(sbPivot); root.add(sbHinge);
  p.speedBrakes.push({ pivot: sbPivot, angle: -0.9 });

  // air-to-air missiles on pylons under the wings (same spots as the weapons' launch rails)
  const mWhite = mat(0xe8e8e8), mDark = mat(0x3a3a3a);
  for (const [x, y, z] of [[-4.1, -0.55, 2.2], [4.1, -0.55, 2.2], [-2.7, -0.55, 1.6], [2.7, -0.55, 1.6]]) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    const body = mesh(new THREE.CylinderGeometry(0.1, 0.1, 2.8, 8), mWhite); body.rotation.x = Math.PI / 2;
    const nose = mesh(new THREE.ConeGeometry(0.1, 0.35, 8), mDark); nose.rotation.x = -Math.PI / 2; nose.position.z = -1.55;
    const fins = box(0.5, 0.03, 0.3, mDark, 0, 0, 1.2), fins2 = box(0.03, 0.5, 0.3, mDark, 0, 0, 1.2);
    const pylon = box(0.06, 0.3, 1.2, mat(0x8c96a0), 0, 0.22, 0);
    g.add(body, nose, fins, fins2, pylon);
    root.add(g);
    p.missiles.push(g);
  }

  addLights(root, p, { left: [-5.05, -0.15, 2.9], right: [5.05, -0.15, 2.9], tail: [0, 3.9, 7.05], beacons: [[0, -1.0, 0.5]] });
  pilotHead(root, p, 0, 0.85, -3.55, 0x6b7280);

  p.gears.push(gearLeg(root, { x: 0, f: 4.5, topY: -0.6, gearHeight: 2.0, wheelR: 0.28, retract: { axis: 'x', sign: 1 } }, m));
  p.gears.push(gearLeg(root, { x: 1.4, f: -0.8, topY: -0.55, gearHeight: 2.0, wheelR: 0.38, wheelW: 0.25, retract: { axis: 'z', sign: -1 } }, m));
  p.gears.push(gearLeg(root, { x: -1.4, f: -0.8, topY: -0.55, gearHeight: 2.0, wheelR: 0.38, wheelW: 0.25, retract: { axis: 'z', sign: 1 } }, m));
  return { root, parts: p };
}

function buildAirliner(spec = {}) {
  const root = new THREE.Group(), p = emptyParts();
  const white = mat(0xf4f5f7), blue = mat(0x1f4e9c), grey = mat(0xb9bec6), dark = mat(0x22252a);
  const m = { strut: mat(0xaaaaaa), tire: mat(0x1a1a1a) };

  const body = fuselage([[19, 0], [18.6, 0.8], [17.8, 1.45], [16.5, 1.85], [15, 2.0], [-9, 2.0], [-13, 1.7], [-16, 1.1], [-18.5, 0.45], [-19, 0.1]], white, 0, 24);
  root.add(body); p.hideInCockpit.push(body);
  const windows = [box(0.05, 0.32, 24, dark, 1.93, 0.55, -2), box(0.05, 0.32, 24, dark, -1.93, 0.55, -2), box(2.0, 0.45, 0.9, GLASS(), 0, 0.95, -17.3)];
  const cheat = [box(0.05, 0.18, 26, blue, 1.97, -0.05, -2), box(0.05, 0.18, 26, blue, -1.97, -0.05, -2)];
  for (const w of [...windows, ...cheat]) { root.add(w); p.hideInCockpit.push(w); }

  const wy = -1.25;
  root.add(planform([[-17, -3.5], [0, 3.5], [17, -3.5], [17, -5.3], [0, -3.5], [-17, -5.3]], 0.5, grey, wy));
  const te = (x) => -3.5 - 1.8 * (Math.abs(x) / 17);
  p.flapsL.push(hSurface(root, -9.5, te(9.5) + 1.3, -2.2, te(2.2) + 1.3, 1.3, 0.3, grey, wy));
  p.flapsR.push(hSurface(root, 2.2, te(2.2) + 1.3, 9.5, te(9.5) + 1.3, 1.3, 0.3, grey, wy));
  p.ailL.push(hSurface(root, -15, te(15) + 0.9, -9.5, te(9.5) + 0.9, 0.9, 0.3, grey, wy));
  p.ailR.push(hSurface(root, 9.5, te(9.5) + 0.9, 15, te(15) + 0.9, 0.9, 0.3, grey, wy));
  // spoilers (speed brakes) on top of the wing
  for (const s of [-1, 1]) {
    const x1 = s > 0 ? 3.5 : -8.5, x2 = s > 0 ? 8.5 : -3.5;
    const pivot = hSurface(root, x1, te(x1) + 2.8, x2, te(x2) + 2.8, 1.3, 0.08, grey, wy + 0.29);
    p.speedBrakes.push({ pivot, angle: -0.8 });
  }

  // engines
  for (const s of [-1, 1]) {
    const nac = mesh(new THREE.CylinderGeometry(0.85, 1.0, 4.4, 18), white, 6 * s, -2.4, -3.0);
    nac.rotation.x = Math.PI / 2; root.add(nac);
    const inlet = mesh(new THREE.CircleGeometry(0.9, 18), dark, 6 * s, -2.4, -5.21);
    inlet.rotation.y = Math.PI; root.add(inlet);
    root.add(box(0.35, 0.9, 3.0, grey, 6 * s, -1.6, -2.4));
    p.exhausts.push([6 * s, -2.4, -0.6]);
  }

  // tail
  root.add(planform([[-6.5, -17.6], [0, -14.2], [6.5, -17.6], [6.5, -18.9], [0, -18.0], [-6.5, -18.9]], 0.25, grey, 0.6));
  const tte = (x) => -18.0 - 0.9 * (Math.abs(x) / 6.5);
  p.elevators.push(hSurface(root, -6.0, tte(6) + 0.8, -0.8, tte(0.8) + 0.8, 0.8, 0.2, grey, 0.6));
  p.elevators.push(hSurface(root, 0.8, tte(0.8) + 0.8, 6.0, tte(6) + 0.8, 0.8, 0.2, grey, 0.6));
  root.add(fin([[-12.5, 1.5], [-17.3, 8.5], [-19.0, 8.5], [-19.2, 1.0]], 0.35, blue));
  p.rudders.push(vSurface(root, -18.3, 1.6, -18.55, 8.3, 0.9, 0.3, blue));

  addLights(root, p, { left: [-17.05, -1.25, 4.4], right: [17.05, -1.25, 4.4], tail: [0, 0.4, 19.15], beacons: [[0, 2.05, -2], [0, -2.05, -2]] });

  p.gears.push(gearLeg(root, { x: 0, f: 15, topY: -1.6, gearHeight: 3.4, wheelR: 0.45, wheelW: 0.3, twin: true, retract: { axis: 'x', sign: 1 } }, m));
  p.gears.push(gearLeg(root, { x: 3.2, f: -1.0, topY: -1.3, gearHeight: 3.4, wheelR: 0.62, wheelW: 0.4, twin: true, retract: { axis: 'z', sign: -1 } }, m));
  p.gears.push(gearLeg(root, { x: -3.2, f: -1.0, topY: -1.3, gearHeight: 3.4, wheelR: 0.62, wheelW: 0.4, twin: true, retract: { axis: 'z', sign: 1 } }, m));
  return { root, parts: p };
}

function buildGlider(spec = {}) {
  const root = new THREE.Group(), p = emptyParts();
  const white = mat(0xffffff), red = mat(0xd23a2a);
  const m = { strut: mat(0x999999), tire: mat(0x1a1a1a) };

  const body = fuselage([[3.3, 0], [3.1, 0.3], [2.4, 0.45], [1.2, 0.47], [0, 0.4], [-1.5, 0.22], [-3.5, 0.12], [-4.8, 0.1], [-5, 0]], white);
  root.add(body); p.hideInCockpit.push(body);
  const canopy = mesh(new THREE.SphereGeometry(1, 16, 10), GLASS(), 0, 0.32, -1.7);
  canopy.scale.set(0.42, 0.36, 1.25); root.add(canopy); p.hideInCockpit.push(canopy);

  const wy = 0.3;
  root.add(planform([[-9, 0.4], [0, 0.7], [9, 0.4], [9, -0.05], [0, -0.3], [-9, -0.05]], 0.12, white, wy));
  root.add(box(0.3, 0.13, 0.45, red, 8.85, wy, -0.18), box(0.3, 0.13, 0.45, red, -8.85, wy, -0.18));
  const te = (x) => -0.3 + 0.25 * (Math.abs(x) / 9);
  const c = 0.25;
  p.flapsL.push(hSurface(root, -4.5, te(4.5) + c, -0.5, te(0.5) + c, c, 0.1, white, wy));
  p.flapsR.push(hSurface(root, 0.5, te(0.5) + c, 4.5, te(4.5) + c, c, 0.1, white, wy));
  p.ailL.push(hSurface(root, -8.3, te(8.3) + c, -4.5, te(4.5) + c, c, 0.1, white, wy));
  p.ailR.push(hSurface(root, 4.5, te(4.5) + c, 8.3, te(8.3) + c, c, 0.1, white, wy));
  // airbrakes: plates that rise from the wing
  for (const s of [-1, 1]) {
    const plate = box(1.3, 0.35, 0.04, mat(0xdddddd), 2.6 * s, wy, 0.0);
    plate.visible = false; root.add(plate);
    p.speedBrakes.push({ plate, baseY: wy + 0.06 });
  }

  root.add(fin([[-3.6, 0.1], [-4.55, 1.5], [-4.95, 1.5], [-4.95, -0.05]], 0.07, white));
  p.rudders.push(vSurface(root, -4.95, 0.0, -4.95, 1.45, 0.3, 0.06, red));
  root.add(box(2.8, 0.06, 0.4, white, 0, 1.53, 4.75));
  p.elevators.push(hSurface(root, -1.4, -4.95, 1.4, -4.95, 0.25, 0.05, red, 1.53));

  pilotHead(root, p, 0, 0.3, -1.55, 0xf2f2f2);
  p.gears.push(gearLeg(root, { x: 0, f: -0.2, topY: -0.38, gearHeight: 0.8, wheelR: 0.19, wheelW: 0.12 }, m));
  root.add(box(0.1, 0.1, 0.9, mat(0x444444), 0, -0.47, -2.2)); // nose skid
  return { root, parts: p };
}

// ---------------------------------------------------------------------------
// Any real aircraft, built to its real size from a few numbers (see aircraft.js):
// fuselage length and radius, span, wing position and sweep, tail layout, engines.

function darker(hex, k) { const c = new THREE.Color(hex); c.multiplyScalar(k); return c; }

function buildGeneric(s, def) {
  const root = new THREE.Group(), p = emptyParts();
  const { length: L, span, R } = s;
  const half = span / 2, nose = L / 2, tail = -L / 2;
  const DEG = Math.PI / 180;
  const body = mat(s.color), accent = mat(s.accent);
  const wingMat = s.military ? mat(darker(s.color, 0.92)) : mat(0xc3c8cf);
  const dark = mat(0x1e2126, { roughness: 0.3 }), metal = mat(0x8a8f96, { metalness: 0.7, roughness: 0.35 });
  const m = { strut: mat(0xb0b0b0), tire: mat(0x1a1a1a), spinner: s.military ? mat(darker(s.color, 0.7)) : accent, blade: mat(0x26282b) };
  const hide = (...o) => { root.add(...o); p.hideInCockpit.push(...o); };
  const noseProp = s.engine === 'prop' && (s.mount === 'nose' || s.mount === 'tri');

  // ---- fuselage ----
  const noseLen = noseProp ? Math.max(R * 1.4, L * 0.1) : s.delta ? L * 0.2 : s.noTail ? L * 0.35 : Math.max(R * 2.2, L * 0.085);
  const tailLen = s.noTail ? L * 0.25 : L * (s.delta ? 0.14 : 0.3);
  const profile = [
    [nose, noseProp ? R * 0.42 : 0], [nose - noseLen * 0.08, R * (noseProp ? 0.6 : 0.36)], [nose - noseLen * 0.3, R * 0.74],
    [nose - noseLen * 0.65, R * 0.94], [nose - noseLen, R], [tail + tailLen, R], [tail + tailLen * 0.55, R * 0.66],
    [tail + tailLen * 0.15, R * 0.28], [tail, R * 0.1],
  ];
  const fus = fuselage(profile, body, 0, 28);
  if (s.doubleDeck) fus.scale.y = 1.2;
  if (s.noTail) fus.scale.y = 0.5;
  hide(fus);
  if (s.hump) {
    const hump = fuselage([[nose - L * 0.05, 0], [nose - L * 0.09, R * 0.5], [nose - L * 0.15, R * 0.72], [nose - L * 0.3, R * 0.7], [nose - L * 0.4, 0.01]], body, R * 0.42, 24);
    hide(hump);
  }
  const cabinLen = L - noseLen - tailLen * 0.7;
  const cabinMid = (nose - noseLen + tail + tailLen * 0.7) / 2;
  if (s.windows) {
    const yTop = s.doubleDeck ? [R * 0.62, R * 0.08] : [R * 0.22];
    for (const side of [-1, 1]) {
      for (const y of yTop) hide(box(0.05, Math.max(0.1, R * 0.14), cabinLen * 0.9, dark, side * R * 0.985 * (s.doubleDeck && y > 0.3 * R ? 0.86 : 1), y, -cabinMid));
      hide(box(0.04, Math.max(0.06, R * 0.07), cabinLen, accent, side * R * 0.995, -R * 0.12, -cabinMid));
    }
  }
  // cockpit glass: a windscreen band on airliners, a bubble canopy on small aircraft
  if (R > 0.9 && !noseProp) {
    const ws = box(R * 1.15, R * 0.3, R * 0.55, GLASS(), 0, R * 0.48, -(nose - noseLen * 0.62));
    ws.rotation.x = -0.35;
    hide(ws);
  } else {
    const canopy = mesh(new THREE.SphereGeometry(1, 16, 10), GLASS(), 0, R * 0.72, -(nose - noseLen - L * 0.1));
    canopy.scale.set(R * 0.75, R * 0.62, Math.max(R * 1.8, L * 0.1));
    hide(canopy);
    if (!s.windows) pilotHead(root, p, 0, R * 0.55, -(nose - noseLen - L * 0.1), s.military ? 0x6b7280 : 0xe8e8e8);
  }

  // ---- wing ----
  const taper = s.delta ? 0.06 : s.noTail ? 0.08 : s.engine === 'prop' ? 0.55 : 0.3;
  const mac = span / s.ar;
  const cr = s.delta ? L * 0.5 : s.noTail ? L * 0.95 : (2 * mac) / (1 + taper);
  const ct = Math.max(0.3, cr * taper);
  const sw = Math.tan(s.sweep * DEG);
  const wingF = s.noTail ? L * 0.48 - cr / 2 : s.delta ? -L * 0.1 : s.mount === 'rear' ? -L * 0.07 : L * 0.04;
  const rootLE = wingF + cr / 2, rootTE = wingF - cr / 2;
  const tipLE = rootLE - half * sw, tipTE = tipLE - ct;
  const wy = s.noTail ? 0 : s.highWing ? R * 0.82 : -R * 0.6;
  const thick = Math.max(0.1, cr * (s.delta ? 0.035 : 0.1));
  root.add(planform([[-half, tipLE], [0, rootLE], [half, tipLE], [half, tipTE], [0, rootTE], [-half, tipTE]], thick, s.noTail ? body : wingMat, wy));
  const le = (x) => rootLE - Math.abs(x) * sw;
  const te = (x) => rootTE + (tipTE - rootTE) * (Math.abs(x) / half);
  const c = Math.max(0.15, Math.min(cr, ct * 2) * 0.24);
  const inner = Math.min(half * 0.5, R * 1.1);
  p.flapsL.push(hSurface(root, -half * 0.58, te(half * 0.58) + c, -inner, te(inner) + c, c, thick * 0.6, wingMat, wy));
  p.flapsR.push(hSurface(root, inner, te(inner) + c, half * 0.58, te(half * 0.58) + c, c, thick * 0.6, wingMat, wy));
  p.ailL.push(hSurface(root, -half * 0.93, te(half * 0.93) + c, -half * 0.62, te(half * 0.62) + c, c, thick * 0.6, wingMat, wy));
  p.ailR.push(hSurface(root, half * 0.62, te(half * 0.62) + c, half * 0.93, te(half * 0.93) + c, c, thick * 0.6, wingMat, wy));
  if (def.speedBrakeCD > 0) {
    for (const sd of [-1, 1]) {
      const x1 = sd > 0 ? inner * 1.4 : -half * 0.5, x2 = sd > 0 ? half * 0.5 : -inner * 1.4;
      const pivot = hSurface(root, x1, te(x1) + c * 2.2, x2, te(x2) + c * 2.2, c, thick * 0.15, wingMat, wy + thick * 0.55);
      p.speedBrakes.push({ pivot, angle: -0.8 });
    }
  }
  if (s.winglets) {
    for (const sd of [-1, 1]) {
      const h = Math.max(0.5, ct * 0.9);
      const wl = fin([[tipLE, 0], [tipLE - h * 0.9, h], [tipLE - h * 0.9 - ct * 0.4, h], [tipTE, 0]], thick * 0.5, accent, sd * half);
      wl.position.y = wy;
      root.add(wl);
    }
  }

  // ---- tail ----
  let finTop = R * 0.5;
  if (!s.noTail) {
    const finH = Math.max(R * (s.tTail ? 2.2 : 2.5), L * 0.12) * (s.engine === 'prop' && L < 12 ? 0.8 : 1);
    const finBase = s.mount === 'dc10' ? R * 0.85 + s.nacR * 1.9 : R * 0.45;
    const finSw = Math.tan((s.engine === 'prop' ? 28 : 38) * DEG);
    const finRoot = L * (s.delta ? 0.22 : 0.17);
    const fLE = tail + finRoot + L * 0.01;
    const topLE = fLE - finH * finSw, topChord = Math.max(finRoot * 0.45, 0.4);
    finTop = finBase + finH;
    root.add(fin([[fLE, finBase], [topLE, finTop], [topLE - topChord, finTop], [tail + L * 0.01, finBase]], Math.max(0.08, finRoot * 0.08), accent));
    if (s.mount === 'dc10') root.add(fin([[tail + L * 0.22, R * 0.5], [tail + L * 0.18, finBase + 0.1], [tail + L * 0.04, finBase + 0.1], [tail + L * 0.02, R * 0.5]], s.nacR * 1.6, body));
    const rudTopF = topLE - topChord + 0.05;
    p.rudders.push(vSurface(root, tail + L * 0.012, finBase + finH * 0.05, rudTopF, finTop - finH * 0.04, Math.max(0.15, finRoot * 0.28), Math.max(0.06, finRoot * 0.06), accent));
    if (!s.delta) {
      const hSpan = span * (s.engine === 'prop' ? 0.36 : 0.34) / 2;
      const hRoot = Math.max(0.5, L * 0.075), hTip = hRoot * 0.45;
      const hSw = Math.tan((s.engine === 'prop' ? 6 : s.sweep + 6) * DEG);
      const hy = s.tTail ? finTop : s.engine === 'prop' ? R * 0.1 : R * 0.3;
      const hLE = s.tTail ? topLE + hRoot * 0.3 : tail + hRoot + L * 0.04;
      const hTipLE = hLE - hSpan * hSw;
      root.add(planform([[-hSpan, hTipLE], [0, hLE], [hSpan, hTipLE], [hSpan, hTipLE - hTip], [0, hLE - hRoot], [-hSpan, hTipLE - hTip]], Math.max(0.06, hRoot * 0.09), wingMat, hy));
      const hte = (x) => (hLE - hRoot) + ((hTipLE - hTip) - (hLE - hRoot)) * (Math.abs(x) / hSpan);
      const ec = hRoot * 0.3;
      p.elevators.push(hSurface(root, -hSpan * 0.95, hte(hSpan * 0.95) + ec, -R * 0.3, hte(R * 0.3) + ec, ec, Math.max(0.05, hRoot * 0.06), wingMat, hy));
      p.elevators.push(hSurface(root, R * 0.3, hte(R * 0.3) + ec, hSpan * 0.95, hte(hSpan * 0.95) + ec, ec, Math.max(0.05, hRoot * 0.06), wingMat, hy));
    }
  }

  // ---- engines ----
  const nacelle = (x, y, f, rn, ln, withExhaust = true) => {
    const n = mesh(new THREE.CylinderGeometry(rn * 0.86, rn, ln, 20), body, x, y, -f);
    n.rotation.x = Math.PI / 2;
    root.add(n);
    const inlet = mesh(new THREE.CircleGeometry(rn * 0.86, 20), dark, x, y, -f - ln / 2 - 0.01);
    inlet.rotation.y = Math.PI;
    root.add(inlet);
    const cone = mesh(new THREE.ConeGeometry(rn * 0.55, ln * 0.25, 14), metal, x, y, -f + ln / 2 + ln * 0.12);
    cone.rotation.x = Math.PI / 2;
    root.add(cone);
    if (withExhaust) p.exhausts.push([x, y, -f + ln / 2 + 0.3]);
  };
  const spread = (n) => ({ 1: [0.34], 2: [0.3, 0.56], 3: [0.22, 0.42, 0.62], 4: [0.2, 0.36, 0.52, 0.68] }[n] || [0.34]);
  if (s.engine === 'jet') {
    const rn = s.nacR, ln = rn * 4.2;
    if (s.mount === 'wing' || s.mount === 'dc10') {
      const perSide = s.mount === 'dc10' ? 1 : Math.max(1, Math.floor(s.engines / 2));
      for (const fr of s.noTail ? [0.1, 0.17].slice(0, perSide) : s.delta ? [0.2, 0.3].slice(0, perSide) : spread(perSide)) {
        for (const sd of [-1, 1]) {
          const x = sd * Math.max(fr * half, R + rn * 1.3);
          if (s.noTail) { nacelle(x, rn * 0.4, wingF + ln * 0.1, rn, ln); continue; }
          if (s.delta) { nacelle(x, wy - rn * 1.05, rootTE + ln * 0.5, rn, ln); continue; }
          const y = wy - rn * 1.3, f = le(x) + ln * 0.18;
          nacelle(x, y, f, rn, ln);
          root.add(box(rn * 0.3, rn * 1.1, ln * 0.7, wingMat, x, wy - rn * 0.6, -(f - ln * 0.15)));
        }
      }
      if (s.mount === 'dc10') nacelle(0, R * 0.85 + rn * 0.95, tail + L * 0.13, rn, ln);
    } else if (s.mount === 'over') {
      for (const sd of [-1, 1]) {
        const x = sd * half * 0.3;
        nacelle(x, wy + thick / 2 + rn * 1.5, te(x) + ln * 0.15, rn, ln);
        root.add(box(rn * 0.25, rn * 1.5, ln * 0.5, wingMat, x, wy + thick / 2 + rn * 0.7, -(te(x) + ln * 0.25)));
      }
    } else {
      // on the rear fuselage
      const f = tail + L * 0.27, side = R * 0.92 + rn * 1.15;
      if (s.engines === 1) nacelle(0, R * 0.92 + rn * 0.9, f, rn, ln);
      else {
        const rows = s.engines >= 4 ? [rn * 1.05, -rn * 1.05] : [R * 0.18];
        for (const sd of [-1, 1]) {
          for (const y of rows) {
            nacelle(sd * side, s.engines >= 4 ? R * 0.2 + y : y, f, rn, ln);
            root.add(box(rn * 1.3, rn * 0.3, ln * 0.45, body, sd * (R * 0.9 + rn * 0.4), s.engines >= 4 ? R * 0.2 + y : y, -f));
          }
        }
        if (s.engines === 3) nacelle(0, R * 0.78 + rn * 0.5, tail + L * 0.13, rn * 0.95, ln, true);
      }
    }
  } else if (s.engine === 'prop') {
    const blades = s.blades || 3;
    if (noseProp) p.props.push(propeller(root, nose + 0.05, 0, s.propR, blades, m));
    const wingProps = s.mount === 'tri' ? 1 : s.mount === 'wing' ? Math.max(1, Math.floor(s.engines / 2)) : 0;
    if (wingProps) {
      const pr = s.mount === 'tri' ? s.propR * 0.8 : s.propR;
      const nr = Math.max(0.25, pr * 0.3);
      const fracs = wingProps === 1 ? [Math.max(0.3, (R + pr * 1.15) / half)] : [Math.max(0.26, (R + pr * 1.15) / half), 0.26 + (2 * pr + 0.4) / half];
      for (const fr of fracs) {
        for (const sd of [-1, 1]) {
          const x = sd * Math.min(fr * half, half * 0.8);
          const y = s.highWing ? wy - nr * 0.7 : wy + nr * 0.25;
          const front = le(x) + pr * 0.35;
          const len = Math.max(cr * 1.1, nr * 5);
          const n = mesh(new THREE.CylinderGeometry(nr * 0.75, nr, len, 16), body, x, y, -(front - len / 2));
          n.rotation.x = Math.PI / 2;
          root.add(n);
          const hub = propeller(root, front + 0.05, y, pr, blades, m);
          hub.spin.parent.position.x = x;
          p.props.push(hub);
          p.exhausts.push([x, y, -(front - len) + 0.2]);
        }
      }
    }
  }

  // ---- landing gear ----
  const gh = def.gearHeight;
  const heavy = (def.real?.mtow || 0) > 20000;
  const wheelR = Math.min(0.75, Math.max(0.17, gh * 0.16));
  const retract = (axis, sign) => (s.gearFixed ? null : { axis, sign });
  const noseF = noseProp ? nose - Math.max(noseLen * 1.2, L * 0.12) : nose - Math.max(noseLen * 0.75, L * 0.1);
  p.gears.push(gearLeg(root, { x: 0, f: noseF, topY: -R * 0.7, gearHeight: gh, wheelR: wheelR * 0.8, wheelW: wheelR * 0.5, twin: heavy, retract: retract('x', 1) }, m));
  const mainF = s.noTail ? wingF - cr * 0.05 : wingF - cr * 0.12;
  const mx = s.highWing || s.noTail ? R * 0.95 : Math.max(R * 0.8, half * 0.14);
  const topY = s.highWing ? -R * 0.6 : wy;
  for (const sd of [-1, 1]) {
    p.gears.push(gearLeg(root, { x: sd * mx, f: mainF, topY, gearHeight: gh, wheelR, wheelW: wheelR * 0.6, twin: heavy, retract: retract('z', -sd) }, m));
    if ((def.real?.mtow || 0) > 300000) {
      p.gears.push(gearLeg(root, { x: sd * R * 0.45, f: mainF - cr * 0.12, topY: -R * 0.7, gearHeight: gh, wheelR, wheelW: wheelR * 0.6, twin: true, retract: retract('z', -sd) }, m));
    }
  }

  // ---- lights ----
  const tipZ = -(tipLE - ct * 0.5);
  addLights(root, p, {
    left: [-half - 0.05, wy, tipZ], right: [half + 0.05, wy, tipZ], tail: [0, R * 0.15, L / 2 + 0.05],
    beacons: [[0, (s.doubleDeck ? R * 1.2 : R) + 0.06, -wingF], [0, -R - 0.06, -wingF]],
  });
  for (const l of p.lights) { l.sprite.scale.multiplyScalar(Math.max(1, Math.min(3, span / 30))); }
  return { root, parts: p };
}

const BUILDERS = { trainer: buildTrainer, fighter: buildFighter, airliner: buildAirliner, glider: buildGlider };

/**
 * Build an aircraft by id. Classic and derived aircraft built from one of the hand-made models
 * are scaled to size: their parts then live in an inner group, and `model.scale` converts a
 * part's position into the aircraft's frame.
 */
export function buildAircraftModel(id) {
  const def = AIRCRAFT[id];
  const spec = def.model || { kind: id, scale: [1, 1, 1] };
  let model;
  if (spec.kind === 'generic') {
    model = buildGeneric(spec, def);
    model.scale = new THREE.Vector3(1, 1, 1);
  } else {
    model = BUILDERS[spec.kind](spec);
    const [sx, sy, sz] = spec.scale;
    model.scale = new THREE.Vector3(sx, sy, sz);
    if (sx !== 1 || sy !== 1 || sz !== 1) {
      const outer = new THREE.Group();
      model.root.scale.copy(model.scale);
      outer.add(model.root);
      model.root = outer;
    }
  }
  model.root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return model;
}

/** A point on a part (in the model's own units) -> the aircraft's frame. */
export function partPoint(model, v) { return v.multiply(model.scale); }

/** Move control surfaces, gear, propeller and flames to match the flight model. */
export function animateModel(model, fm, dt, cockpit = false) {
  const p = model.parts;
  for (const o of p.hideInCockpit) o.visible = !cockpit;
  for (const s of p.flapsL) s.rotation.x = fm.flap * 0.6;
  for (const s of p.flapsR) s.rotation.x = fm.flap * 0.6;
  for (const s of p.ailL) s.rotation.x = fm.ail * 0.35;
  for (const s of p.ailR) s.rotation.x = -fm.ail * 0.35;
  for (const s of p.elevators) s.rotation.x = -fm.elev * 0.4;
  if (p.stabilator) p.stabilator.rotation.x = -fm.elev * 0.25;
  for (const s of p.rudders) s.rotation.y = fm.rud * 0.4;
  for (const sb of p.speedBrakes) {
    if (sb.pivot) sb.pivot.rotation.x = sb.angle * fm.speedBrake;
    if (sb.plate) {
      sb.plate.visible = fm.speedBrake > 0.02;
      sb.plate.scale.y = Math.max(0.01, fm.speedBrake);
      sb.plate.position.y = sb.baseY + 0.175 * fm.speedBrake;
    }
  }
  for (const pr of p.props) {
    const rpm = fm.crashed ? 0 : 0.15 + fm.spoolPos;
    pr.spin.rotation.z += rpm * 60 * dt;
    pr.disc.visible = rpm > 0.35;
    pr.spin.visible = rpm < 0.9 || Math.random() < 0.4; // flicker at high rpm reads as motion blur
  }
  for (const g of p.gears) {
    if (!g.retract) continue;
    const up = 1 - fm.gear;
    g.group.visible = fm.gear > 0.02;
    if (g.retract.axis === 'x') g.group.rotation.x = g.retract.sign * up * Math.PI / 2;
    else g.group.rotation.z = g.retract.sign * up * Math.PI / 2;
  }
  const t = performance.now() / 1000;
  for (const l of p.lights) {
    let on = 1;
    if (l.kind === 'strobe') { const k = (t + l.phase * 0.1) % 1.3; on = k < 0.05 || (k > 0.16 && k < 0.2) ? 1 : 0; }
    else if (l.kind === 'beacon') on = Math.max(0, Math.sin((t + l.phase) * Math.PI * 2 * 0.9)) ** 6;
    if (fm.crashed) on = 0;
    l.sprite.visible = on > 0.02;
    l.sprite.material.opacity = on;
    if (l.kind !== 'nav') l.bulb.visible = on > 0.3;
  }
  for (const f of p.flames) {
    const power = fm.crashed ? 0 : fm.spoolPos * 0.35 + fm.abPos;
    f.visible = power > 0.25;
    const flicker = 0.9 + Math.random() * 0.2;
    f.scale.set(0.6 + 0.4 * fm.abPos, 0.6 + 0.4 * fm.abPos, Math.max(0.05, power) * flicker);
  }
}
