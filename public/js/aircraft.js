// Aircraft definitions. Units: SI (kg, m, m^2, N, radians, m/s).
//
// Moment model (see physics.js): each axis gets an angular acceleration of
//   authority * input * qf  -  damping * rate * sqrt(qf)  -  stability * (angle error) * qf
// where qf = dynamic pressure / dynamic pressure at vRef. Ratios matter most:
//   pitch: full elevator holds alpha = alphaTrim + pitchAuth / pitchStab
//   roll:  steady roll rate at vRef = rollAuth / rollDamp

import { CATALOG_ROWS, CATEGORIES, MAKERS_HE } from './catalog-data.js';
export { CATEGORIES, MAKERS_HE };

export const AIRCRAFT = {
  trainer: {
    id: 'trainer',
    name: 'מטוס אימון',
    tagline: 'מדחף יחיד, כנף עליונה',
    description: 'איטי, יציב וסלחן. הכי מתאים להתחלה.',
    stats: { speed: 2, agility: 3, ease: 5 },
    mass: 1000, wingArea: 16, wingSpan: 11,
    engine: 'prop', thrust: 3300, propVmax: 88, spool: 2.5, cruiseThrottle: 0.5,
    cl0: 0.3, clAlpha: 5.0, stallAlpha: 0.27, cd0: 0.032, k: 0.05,
    flapSteps: [0, 1 / 3, 2 / 3, 1], flapLabels: ['0°', '10°', '20°', '30°'],
    flapCL: 0.55, flapCD: 0.045, flapStall: -0.03,
    gearRetractable: false, gearCD: 0, speedBrakeCD: 0,
    cyBeta: 0.9,
    vRef: 50,
    pitchAuth: 3.6, pitchStab: 12, pitchDamp: 4.5, alphaTrim: 0.02,
    rollAuth: 4.8, rollDamp: 4, dihedral: 1.5,
    yawAuth: 1.0, yawStab: 6, yawDamp: 3,
    gearHeight: 1.45, bellyHeight: 0.7, groundPitch: 0.0, maxRotate: 0.22,
    maxSink: 4.0, steer: 0.6, rollingFriction: 0.025,
    vRotate: 28, vApproach: 33, vne: 82,
    apVS: 4, apMaxBank: 25,
    camera: { chase: 13, height: 3.5, cockpit: [0, 0.55, -0.9] },
  },

  fighter: {
    id: 'fighter',
    name: 'מטוס קרב',
    tagline: 'סילון עם מבער אחורי',
    description: 'מהיר וזריז מאוד. גלגול חד ומבער אחורי לתאוצה.',
    stats: { speed: 5, agility: 5, ease: 2 },
    mass: 12000, wingArea: 28, wingSpan: 10,
    engine: 'jet', thrust: 76000, thrustAB: 125000, spool: 0.7, cruiseThrottle: 0.22,
    cl0: 0.05, clAlpha: 3.6, stallAlpha: 0.38, cd0: 0.021, k: 0.13,
    flapSteps: [0, 0.5, 1], flapLabels: ['UP', 'HALF', 'FULL'],
    flapCL: 0.3, flapCD: 0.03, flapStall: 0,
    gearRetractable: true, gearCD: 0.025, speedBrakeCD: 0.06,
    cyBeta: 0.8,
    vRef: 150,
    pitchAuth: 2.4, pitchStab: 6, pitchDamp: 3.6, alphaTrim: 0.06,
    rollAuth: 12, rollDamp: 3, dihedral: 0.5,
    yawAuth: 1.2, yawStab: 5, yawDamp: 3,
    gearHeight: 2.0, bellyHeight: 1.0, groundPitch: 0.0, maxRotate: 0.24,
    maxSink: 5.0, steer: 0.4, rollingFriction: 0.02,
    vRotate: 75, vApproach: 80, vne: 410,
    apVS: 25, apMaxBank: 35,
    // cannon in the right wing root; missiles under the wings, fired outer pair first
    weapons: {
      gun: 500, missiles: 4, gunOffset: [0.9, 0.2, -5.5],
      rails: [[-4.1, -0.55, 2.2], [4.1, -0.55, 2.2], [-2.7, -0.55, 1.6], [2.7, -0.55, 1.6]],
    },
    camera: { chase: 18, height: 4.5, cockpit: [0, 0.95, -3.7] },
  },

  airliner: {
    id: 'airliner',
    name: 'מטוס נוסעים',
    tagline: 'שני מנועי סילון, 150 מושבים',
    description: 'כבד ואיטי בתגובה. דורש תכנון גישה, דשים וגלגלים בזמן.',
    stats: { speed: 4, agility: 1, ease: 3 },
    mass: 62000, wingArea: 122, wingSpan: 34,
    engine: 'jet', thrust: 230000, spool: 0.35, cruiseThrottle: 0.22,
    cl0: 0.25, clAlpha: 5.5, stallAlpha: 0.26, cd0: 0.022, k: 0.045,
    flapSteps: [0, 0.25, 0.5, 0.75, 1], flapLabels: ['UP', '1', '2', '3', 'FULL'], takeoffFlaps: 1,
    flapCL: 1.1, flapCD: 0.065, flapStall: -0.02,
    gearRetractable: true, gearCD: 0.02, speedBrakeCD: 0.04,
    cyBeta: 0.8,
    vRef: 120,
    pitchAuth: 0.75, pitchStab: 3, pitchDamp: 2.6, alphaTrim: 0.05,
    rollAuth: 1.0, rollDamp: 2, dihedral: 1.5,
    yawAuth: 0.6, yawStab: 3, yawDamp: 2,
    gearHeight: 3.4, bellyHeight: 1.6, groundPitch: 0.0, maxRotate: 0.19,
    maxSink: 3.5, steer: 0.25, rollingFriction: 0.02,
    vRotate: 72, vApproach: 70, vne: 175,
    apVS: 10, apMaxBank: 25,
    camera: { chase: 48, height: 11, cockpit: [0, 1.0, -17.0] },
  },

  glider: {
    id: 'glider',
    name: 'דאון',
    tagline: 'בלי מנוע, כנפיים ארוכות',
    description: 'מתחיל באוויר. חפש זרמים עולים (מתחת לעננים) כדי לטפס.',
    stats: { speed: 1, agility: 2, ease: 4 },
    mass: 420, wingArea: 12, wingSpan: 18,
    engine: 'none', thrust: 0, spool: 1, cruiseThrottle: 0,
    cl0: 0.35, clAlpha: 5.8, stallAlpha: 0.22, cd0: 0.010, k: 0.02,
    flapSteps: [0, 0.5, 1], flapLabels: ['0', '1', '2'],
    flapCL: 0.35, flapCD: 0.012, flapStall: 0,
    gearRetractable: false, gearCD: 0, speedBrakeCD: 0.07,
    cyBeta: 0.8,
    vRef: 28,
    pitchAuth: 1.7, pitchStab: 10, pitchDamp: 4.5, alphaTrim: 0.08,
    rollAuth: 2.4, rollDamp: 3, dihedral: 1.5,
    yawAuth: 1.0, yawStab: 4, yawDamp: 2.5,
    gearHeight: 0.8, bellyHeight: 0.4, groundPitch: 0.0, maxRotate: 0.2,
    maxSink: 3.0, steer: 0.3, rollingFriction: 0.05,
    vRotate: 20, vApproach: 25, vne: 70,
    apVS: 1.5, apMaxBank: 30,
    startInAir: true,
    camera: { chase: 15, height: 3.5, cockpit: [0, 0.45, -1.6] },
  },
};

// Not offered in the menu: the physics base for big propeller aircraft (ATR, C-130, DC-3...).
// An airliner whose propeller thrust fades as speed rises.
const TURBOPROP = {
  ...AIRCRAFT.airliner,
  id: 'turboprop', engine: 'prop', thrust: 300000, propVmax: 190, spool: 0.6, cruiseThrottle: 0.3,
};

export const AIRCRAFT_ORDER = ['trainer', 'fighter', 'airliner', 'glider'];
for (const id of AIRCRAFT_ORDER) {
  const d = AIRCRAFT[id];
  Object.assign(d, { maker: '', category: 'classic', layout: id, model: { kind: id, scale: [1, 1, 1] } });
}

// ---------------------------------------------------------------------------
// Real aircraft (catalog-data.js), each made flyable from one of the tuned aircraft above.
//
// The physics only cares about ratios, so a template can be "stretched" without changing how
// it flies: scaling mass, wing area and thrust together changes nothing, and dividing the wing
// area by s^2 while multiplying every speed by s gives the same forces at s times the speed.
// That lets each real aircraft keep the template's tested handling while taking off, cruising
// and stalling at speeds that follow its real weight, wing and top speed.


const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// per template: the real-world top speed (kt) and length (m) of the aircraft it was tuned as
const TEMPLATES = {
  trainer: { def: AIRCRAFT.trainer, maxKt: 125, length: 8.3, massFrac: 0.9 },
  fighter: { def: AIRCRAFT.fighter, maxKt: 1150, length: 15, massFrac: 0.75 },
  airliner: { def: AIRCRAFT.airliner, maxKt: 470, length: 38, massFrac: 0.8 },
  turboprop: { def: TURBOPROP, maxKt: 320, length: 38, massFrac: 0.85 },
  glider: { def: AIRCRAFT.glider, maxKt: 136, length: 9.8, massFrac: 0.85 },
};

// per category: aspect ratio (span^2 / wing area), roll agility, default wing and engines, sweep
const CAT = {
  light: { ar: 7.5, agility: 1, wing: 'L', eng: 'P', gear: 'F' },
  aerobatic: { ar: 5.5, agility: 2.2, wing: 'L', eng: 'P', gear: 'F' },
  milprop: { ar: 6, agility: 1.4, wing: 'L', eng: 'P', gear: 'G', military: true },
  twin: { ar: 8, agility: 0.9, wing: 'L', eng: 'P', gear: 'G' },
  turboprop: { ar: 11, agility: 0.9, wing: 'H', eng: 'P', gear: 'G' },
  bizjet: { ar: 8, agility: 1.5, wing: 'L', eng: 'J', gear: 'G', sweep: 25 },
  regional: { ar: 9, agility: 1.15, wing: 'L', eng: 'J', gear: 'G', sweep: 25 },
  narrowbody: { ar: 9.5, agility: 1, wing: 'L', eng: 'J', gear: 'G', sweep: 25 },
  widebody: { ar: 9, agility: 1, wing: 'L', eng: 'J', gear: 'G', sweep: 31 },
  jumbo: { ar: 8, agility: 1, wing: 'L', eng: 'J', gear: 'G', sweep: 36 },
  supersonic: { ar: 1.8, agility: 0.45, wing: 'L', eng: 'J', gear: 'G', sweep: 58 },
  transport: { ar: 8, agility: 1, wing: 'H', eng: 'J', gear: 'G', sweep: 25, military: true },
  bomber: { ar: 8.5, agility: 0.9, wing: 'H', eng: 'J', gear: 'G', sweep: 35, military: true },
  fighter: { ar: 3, agility: 1, wing: 'L', eng: 'J', gear: 'G', military: true },
  jettrainer: { ar: 5, agility: 1, wing: 'L', eng: 'J', gear: 'G', military: true },
  glider: { ar: 20, agility: 1, wing: 'L', eng: '', gear: 'F' },
  special: { ar: 9, agility: 1, wing: 'L', eng: 'J', gear: 'G', sweep: 20 },
};

// fuselage radius as a share of the length
const BODY = {
  light: 0.065, aerobatic: 0.07, milprop: 0.06, twin: 0.07, turboprop: 0.05, bizjet: 0.046, regional: 0.05,
  narrowbody: 0.053, widebody: 0.045, jumbo: 0.047, supersonic: 0.024, transport: 0.068, bomber: 0.04, special: 0.05,
};

const LIVERY = [0x1f4e9c, 0xc8312b, 0x0f7c7c, 0x14284b, 0xe0701c, 0x2a7a3a, 0x5b2a86, 0x0a6fb4, 0xb8862b, 0x8a1d3c];
function hash(s) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }

function deriveAircraft([id, name, maker, category, year, span, length, mtow, engines, maxKt, flags = '', nick = '']) {
  const cat = CAT[category];
  const paint = flags.match(/#([0-9a-f]{6})/i);
  const letters = flags.replace(/#[0-9a-f]{6}/i, '');
  const has = (c) => letters.includes(c);
  const engine = engines === 0 ? 'none' : has('P') ? 'prop' : has('J') ? 'jet' : cat.eng === 'P' ? 'prop' : 'jet';
  const fighterLike = category === 'fighter' || category === 'jettrainer' || category === 'supersonic' || has('f');
  const tKey = engine === 'none' ? 'glider'
    : fighterLike ? 'fighter'
    : engine === 'prop' ? (mtow > 6000 ? 'turboprop' : 'trainer')
    : 'airliner';
  const T = TEMPLATES[tKey], base = T.def;

  // weight and wing
  const mass = mtow * T.massFrac;
  const wingArea = (span * span) / (has('X') ? 1.8 : has('N') ? 5.5 : cat.ar);
  const baseWL = base.mass / base.wingArea;
  const svS = clamp(Math.sqrt(mass / wingArea / baseWL), 0.35, 1.6);   // low-speed (stall) scale
  const svM = clamp(maxKt / T.maxKt, 0.2, 2.2);                        // top-speed scale
  const tf = clamp((svM / svS) ** 2, 0.5, 2.2);                         // extra thrust for a faster top speed
  const k = mass / base.mass;

  const d = JSON.parse(JSON.stringify(base));
  Object.assign(d, {
    id, name, maker, category, year, nick, real: { span, length, mtow, engines, maxKt },
    tagline: '', description: '',
    mass, wingSpan: span,
    wingArea: (base.wingArea * k) / (svS * svS),
    thrust: base.thrust * k * tf,
    engine,
    vRef: base.vRef * svS, vRotate: base.vRotate * svS, vApproach: base.vApproach * svS,
    vne: Math.max(base.vne * svS * 1.05, (maxKt / 1.94384) * 1.08),
    apVS: base.apVS * clamp(Math.sqrt(svS * svM), 0.5, 1.6),
    cruiseThrottle: clamp(base.cruiseThrottle / tf, 0.12, 0.85),
  });
  // never much more thrust for its weight than the template has
  const twMax = (base.thrust / base.mass) * 1.6;
  if (d.thrust / mass > twMax) {
    d.cruiseThrottle = clamp(d.cruiseThrottle * (d.thrust / mass) / twMax, 0.12, 0.85);
    d.thrust = twMax * mass;
  }
  if (base.thrustAB) {
    const ab = has('A') || (category === 'fighter' && !has('n'));
    if (ab) d.thrustAB = base.thrustAB * k * tf; else delete d.thrustAB;
  }
  if (engine === 'prop') d.propVmax = (base.propVmax || 190) * Math.max(svM, svS * 1.1);
  if (engine === 'none') { d.thrust = 0; d.startInAir = true; }
  const gearFixed = has('F') || (!has('G') && cat.gear === 'F');
  d.gearRetractable = !gearFixed;
  d.gearCD = gearFixed ? 0 : (base.gearCD || 0.02);
  // big aircraft roll and yaw slower, aerobatic ones faster
  const sizeFactor = clamp((base.wingSpan / span) ** 0.35, 0.55, 1.6);
  d.rollAuth = base.rollAuth * sizeFactor * cat.agility;
  d.yawAuth = base.yawAuth * clamp(sizeFactor, 0.7, 1.3);
  if (category === 'aerobatic') d.dihedral = base.dihedral * 0.5;
  // a faster approach means a faster descent on the same glide path: the gear takes it
  d.maxSink = base.maxSink * clamp(svS, 1, 1.5) * (has('X') ? 1.25 : 1); // deltas land nose-high and firm
  // the fighter template's flaps and stall suit fast jets; keep them, but old jets need no afterburner hint
  d.stats = {
    speed: clamp(Math.round(Math.log2(maxKt / 60)), 1, 5),
    agility: clamp(Math.round(d.rollAuth / d.rollDamp / 1.0), 1, 5),
    ease: clamp(Math.round(5 - svS * 1.6 - (fighterLike ? 1 : 0) - (span > 50 ? 1 : 0)), 1, 5),
  };
  if (fighterLike && category !== 'supersonic') {
    if (category === 'fighter' || category === 'jettrainer') {
      d.weapons = JSON.parse(JSON.stringify(base.weapons));
      if (category === 'jettrainer') d.weapons.missiles = 2;
    }
  } else delete d.weapons;

  // ---- model ----
  const militaryPaint = cat.military || has('#');
  const color = paint ? parseInt(paint[1], 16) : category === 'fighter' || category === 'jettrainer' ? 0x8c96a0 : 0xf4f5f7;
  const accent = militaryPaint ? (paint ? parseInt(paint[1], 16) : 0x6b7177) : LIVERY[hash(maker + id) % LIVERY.length];
  let kind = 'generic';
  if (engine === 'none') kind = 'glider';
  else if (fighterLike && category !== 'supersonic') kind = 'fighter';
  else if (category === 'light' && engines === 1 && (has('H') || (!has('L') && cat.wing === 'H')) && engine === 'prop') kind = 'trainer';

  if (kind !== 'generic') {
    const tpl = kind === 'glider' ? AIRCRAFT.glider : kind === 'fighter' ? AIRCRAFT.fighter : AIRCRAFT.trainer;
    const sx = span / tpl.wingSpan, sz = length / ({ glider: 9.8, fighter: 15, trainer: 8.3 }[kind]);
    const sy = Math.sqrt(sx * sz);
    d.model = { kind, scale: [sx, sy, sz], color, accent };
    d.gearHeight = tpl.gearHeight * sy;
    d.bellyHeight = tpl.bellyHeight * sy;
    const [ex, ey, ez] = tpl.camera.cockpit;
    d.camera = { chase: tpl.camera.chase * Math.max(sx, sz), height: tpl.camera.height * sy, cockpit: [ex * sx, ey * sy, ez * sz] };
    if (d.weapons) {
      d.weapons.gunOffset = d.weapons.gunOffset.map((v, i) => v * [sx, sy, sz][i]);
      d.weapons.rails = d.weapons.rails.map((r) => r.map((v, i) => v * [sx, sy, sz][i]));
      d.weapons.rails = d.weapons.rails.slice(0, d.weapons.missiles);
    }
    d.layout = kind;
  } else {
    const R = Math.max(0.45, length * (BODY[category] || 0.05)) * (has('Y') ? 1.12 : 1);
    const highWing = has('H') || (!has('L') && cat.wing === 'H');
    const mount = engine === 'prop' ? (engines === 1 ? 'nose' : engines === 3 ? 'tri' : 'wing')
      : has('D') ? 'dc10' : has('O') ? 'over' : has('R') || engines === 1 ? 'rear' : 'wing';
    const propR = engine !== 'prop' ? 0
      : engines === 1 ? clamp(span * (category === 'milprop' ? 0.15 : 0.09), 0.8, 2.1)
      : clamp(span * (engines >= 4 ? 0.05 : 0.062), 0.9, 2.8);
    const propSize = Math.min(propR, 0.26 * mtow ** 0.25); // small engines turn small propellers
    const wingY = has('N') ? 0 : highWing ? R * 0.82 : -R * 0.62;
    // the lowest point of a wing-mounted propeller or engine must clear the ground
    const nacR = engine === 'jet' ? clamp(0.005 * Math.sqrt(mtow / Math.max(1, engines)), 0.35, 2.0) : 0;
    let low = R;
    if (mount === 'nose') low = Math.max(low, propSize + 0.05);
    if (mount === 'wing' && engine === 'prop') low = Math.max(low, -wingY + propSize + 0.1);
    if (mount === 'wing' && engine === 'jet') low = Math.max(low, -wingY + nacR * 2.2);
    const clearance = highWing ? Math.max(0.4, length * 0.022) : Math.max(0.6, length * 0.033);
    d.gearHeight = Math.max(R + clearance, low + 0.35);
    d.bellyHeight = R * 0.95;
    const sweep = has('X') ? 58 : has('N') ? 33 : engine === 'prop' ? (category === 'bomber' && has('L') && has('P') && maxKt > 400 ? 35 : 3) : cat.sweep ?? 25;
    d.model = {
      kind, length, span, R, highWing, sweep, engines, engine, mount, propR: propSize, nacR,
      blades: engine !== 'prop' ? 0 : mtow < 1500 || year < 1930 ? 2 : (category === 'turboprop' && year > 1985) || (year > 1995 && mtow > 20000) ? 6 : mtow > 4000 ? 4 : 3,
      winglets: engine === 'jet' && year >= 1988 && ['narrowbody', 'widebody', 'jumbo', 'bizjet', 'transport'].includes(category) && !has('Y') && !['b777-200', 'b777-300er', 'b787-8', 'b787-9', 'b787-10', 'a350-900', 'a350-1000', 'b777-9'].includes(id),
      tTail: has('T'), delta: has('X'), noTail: has('N'), hump: has('U'), doubleDeck: has('Y'),
      gearFixed, color, accent, military: militaryPaint, windows: !militaryPaint && !['light', 'aerobatic'].includes(category),
      ar: has('X') ? 1.8 : has('N') ? 5.5 : cat.ar,
    };
    const eyeF = length / 2 - Math.max(engine === 'prop' && engines === 1 ? length * 0.3 : 0.9, R * 1.25);
    const big = Math.max(length, span);
    d.camera = { chase: big * 1.15 + 6, height: big * 0.24 + 1.5, cockpit: [highWing || R > 1.2 ? -Math.min(0.55, R * 0.3) : 0, R * 0.42, -eyeF] };
    d.layout = ['light', 'aerobatic', 'milprop', 'twin'].includes(category) || (engine === 'prop' && mtow < 6000) ? 'trainer' : 'airliner';
  }
  // ground handling: big aircraft steer gently
  d.steer = clamp(base.steer * (base.wingSpan / span) ** 0.3, 0.15, 0.8);
  return d;
}

export const CATALOG_ORDER = [];
for (const row of CATALOG_ROWS) {
  const d = deriveAircraft(row);
  AIRCRAFT[d.id] = d;
  CATALOG_ORDER.push(d.id);
}

/** Everything that can be flown: the four classic aircraft, then the real ones. */
export const ALL_AIRCRAFT = [...AIRCRAFT_ORDER, ...CATALOG_ORDER];
