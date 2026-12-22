// ---------------------------------------------------------------------------
// Neon-vector renderer. Everything is drawn in code — no image assets.
// ---------------------------------------------------------------------------
import { WORLD_W, WORLD_H, HUD_MECHANICS, LAST_LIGHT_PARTS, PLAYER_COLORS } from './protocol.js';
export { WORLD_W, WORLD_H } from './protocol.js';
const TAU = Math.PI * 2;

export const COLORS = PLAYER_COLORS;

// The hangar shows the starting armor. In flight, the model travels with
// each suit, including when a wingman takes over for a downed pilot.
const SUIT_STYLES = {
  'Mk-38': { color: '#ff481f', highlight: '#ff975f', shade: '#b42a1b', scale: 1 },
  'Mk-42': { color: '#ff2038', highlight: '#ff8892', shade: '#aa0a28', scale: 1 },
  'Mk-3':  { color: '#ff9600', highlight: '#ffd36a', shade: '#c65400', scale: 1 },
  'Mk-1':  { color: '#bfc1c5', highlight: '#fffaf1', shade: '#676972', scale: 1 },
  'Mk-2':  { color: '#d2deec', highlight: '#f5ffff', shade: '#677e99', scale: 1 },
  'Mk-44': { color: '#ed1223', highlight: '#ff7864', shade: '#870e21', scale: 1.4 },
  'Mk-14': { color: '#b76aff', highlight: '#e9baff', shade: '#6532ad', scale: 1 },
  'Mk-50': { color: '#17e1b1', highlight: '#a2ffe4', shade: '#087966', scale: 1 },
  'Mk-7':  { color: '#368aff', highlight: '#9adfff', shade: '#194cac', scale: 1 },
};

export function suitStyle(model) {
  return SUIT_STYLES[model] || SUIT_STYLES['Mk-38'];
}

export const SUIT_STATUS = {
  pilot: { color: '#ffffff', label: 'Piloted' },
  reserve: { color: '#3d9dff', label: 'In reserve' },
  wing: { color: '#ffe23d', label: 'Deployed' },
  lost: { color: '#ff3b2f', label: 'Destroyed' },
};

//                     grunt      weaver     tank       shooter    elite      boss       minion
const ENEMY_COLOR = ['#ff5a5a', '#ff9f43', '#c86bff', '#ffe14d', '#ff2fa0', '#ff3860', '#ff8b5a',
  //                 warder     cantor     bastion    praetorian splitter mine layer mauler
  '#4dffd0', '#b4ff4d', '#ff7043', '#ffd166', '#7d8cff', '#ffb347', '#ff6041',
  '#ffaf32', '#d077ff'];  // Repeater, Sorcerer

const BOSS_COLOR = {
  warden: '#ff2fa0', preator: '#ff8a3d', vizier: '#a86bff', emperor: '#ffd23d',
};

const STATUS_LABEL = { jam: 'WEAPONS JAMMED', scr: 'GYROS SCRAMBLED', drag: 'ENGINES FOULED' };

// one backdrop per chapter — the sky changes every time a boss falls
export const SCENES = ['planet', 'star', 'comets', 'galaxy', 'nebula', 'blackhole'];
export const SCENE_NAMES = {
  planet: 'THE RINGED WORLD', star: 'RED GIANT', comets: 'THE ICE DRIFT',
  galaxy: 'SPIRAL ARM', nebula: 'THE VEIL', blackhole: 'THE THRONE',
};

const ABILITY_LABEL = {
  freeze: 'STASIS WASH', aegis: 'ARC BARRIER',
  lance: 'MARKED FOR DEATH', weave: 'WEAVE OF LIFE',
  sunrise: 'SECOND SUNRISE', salvo: 'SOLAR SALVO',
};

// --- ship silhouettes ------------------------------------------------------
// Each hull is a closed outline plus optional detail strokes, so every ship
// reads differently at a glance even at this size.
// Exported so a test can prove every one of them actually draws — a hull with
// a missing optional field used to take the whole render loop down with it.
export const HULLS = {
  scout: {                                  // a needle with swept tail fins
    body: [[0, -22], [5, -6], [7, 10], [17, 17], [4, 14], [0, 18], [-4, 14], [-17, 17], [-7, 10], [-5, -6]],
    detail: [[[0, -14], [0, 4]]],
    flame: [-5, 14, 5],
  },
  bulwark: {                                // a slab with heavy shoulders
    body: [[0, -17], [10, -11], [12, 1], [21, 5], [21, 13], [8, 13], [6, 18], [-6, 18], [-8, 13],
      [-21, 13], [-21, 5], [-12, 1], [-10, -11]],
    detail: [[[-12, 1], [12, 1]], [[-8, -6], [8, -6]]],
    flame: [-7, 15, 7],
  },
  lancer: {                                 // one long spear down the centreline
    body: [[0, -27], [3, -11], [15, 6], [6, 6], [5, 14], [0, 17], [-5, 14], [-6, 6], [-15, 6], [-3, -11]],
    detail: [[[0, -22], [0, 8]], [[-9, 2], [9, 2]]],
    flame: [-4, 14, 4],
  },
  weaver: {                                 // twin outriggers around a slim core
    body: [[0, -20], [4, -4], [3, 14], [0, 17], [-3, 14], [-4, -4]],
    pods: [[[10, -15], [19, -3], [16, 13], [8, 9]]],
    detail: [[[4, -8], [11, -12]], [[-4, -8], [-11, -12]]],
    flame: [-3, 14, 3],
  },
  vanguard: {                               // a carrier: a long symmetrical
    body: [                                 // flight deck, blunt bow, round-
      [0, -36], [8, -31], [11, -18],        // down stern, launch bays either
      [16, -12], [16, 18], [11, 26],        // side (pods mirror themselves)
      [5, 33], [-5, 33],
      [-11, 26], [-16, 18], [-16, -12],
      [-11, -18], [-8, -31],
    ],
    pods: [[[16, -6], [23, -1], [23, 12], [16, 16]]],   // the launch bays
    detail: [
      [[-12, -22], [12, -22]],              // four arrestor wires across
      [[-15, -10], [15, -10]],
      [[-16, 2], [16, 2]],
      [[-15, 14], [15, 14]],
      [[0, -32], [0, 31]],                  // the deck centreline
      [[-13, 22], [13, 22]],                // the round-down
    ],
    flame: [-9, 31, 9],
    scale: 1.18,                            // the largest silhouette in the fleet
  },
  mecha: {
    // Flight armor silhouette, shared by the portrait mask and the sprite.
    body: [[-4,-21],[4,-21],[6,-18],[6,-13],[11,-14],[14,-9],[13,-5],
      [17,1],[17,7],[12,8],[9,1],[9,-4],[6,2],[9,11],[8,19],[2,19],
      [0,7],[-2,19],[-8,19],[-9,11],[-6,2],[-9,-4],[-9,1],[-12,8],
      [-17,7],[-17,1],[-13,-5],[-14,-9],[-11,-14],[-6,-13],[-6,-18]],
    flame: [-5,19,5],
  },
  escort: {                                 // the hired wingman — a stubby delta
    body: [[0, -13], [9, 6], [4, 8], [0, 12], [-4, 8], [-9, 6]],
    detail: [[[0, -8], [0, 4]]],
    flame: [-3, 9, 3],
  },
  gaggle: {                                 // one Lad — an inverted T, with
    body: [                                 // four S-foils off a long spine
      [0, -15], [3, -9], [3, 3],
      [16, 7], [16, 10], [4, 10],
      [3, 14], [-3, 14],
      [-4, 10], [-16, 10], [-16, 7], [-3, 3],
      [-3, -9],
    ],
    detail: [
      [[0, -12], [0, 12]],                  // the spine
      [[-16, 8], [16, 8]],                  // the wing line
      [[-13, 7], [-13, 10]],                // cannon stubs at each tip
      [[13, 7], [13, 10]],
    ],
    flame: [-4, 12, 4],
    scale: 1.2,
  },
  reliquary: {                              // a hearse: a reliquary casket slung under a thin frame
    body: [[0, -20], [5, -12], [7, -2], [14, 4], [11, 10], [4, 8], [0, 14], [-4, 8],
      [-11, 10], [-14, 4], [-7, -2], [-5, -12]],
    detail: [
      [[0, -14], [0, 8]],                   // the spine
      [[-7, -2], [7, -2]],                  // the casket lid
      [[-5, 3], [5, 3]],
      [[-9, 6], [-14, 4]], [[9, 6], [14, 4]],
    ],
    flame: [-4, 12, 4],
  },
  lastlight: {                              // only the miserable surviving core
    body: [[0, -13], [7, -5], [6, 9], [0, 14], [-6, 9], [-7, -5]],
    detail: [[[0, -10], [0, 10]], [[-5, 2], [5, 2]]],
    flame: [-3, 11, 3],
  },
  golem: {                                  // a broad wreck-guardian with a coffin chest
    body: [[-4, -16], [4, -16], [7, -11], [15, -9], [18, -3], [14, 2], [13, 11],
      [7, 15], [3, 8], [-3, 8], [-7, 15], [-13, 11], [-14, 2], [-18, -3], [-15, -9], [-7, -11]],
    detail: [
      [[-5, -10], [5, -10], [7, 3], [0, 8], [-7, 3], [-5, -10]],
      [[-15, -7], [-8, -2]], [[15, -7], [8, -2]],
      [[-12, 5], [-7, 12]], [[12, 5], [7, 12]],
      [[0, -8], [0, 5]],
    ],
    scale: 0.9,
  },
  fighter: {                                // a Vanguard interceptor — a dart
    body: [[0, -11], [6, 2], [10, 7], [3, 6], [0, 10], [-3, 6], [-10, 7], [-6, 2]],
    detail: [[[0, -7], [0, 3]]],
    flame: [-3, 7, 3],
  },
};

/**
 * How far a hull reaches from its own origin, in hull units. Used to fit the
 * HUD portrait — the carrier is far bigger than a Scout and would otherwise
 * be drawn straight off the edge of the panel.
 */
const REACH = {};
export function hullReach(shipId) {
  if (shipId === 'lastlight') return 68;
  if (REACH[shipId] !== undefined) return REACH[shipId];
  const h = HULLS[shipId] || HULLS.scout;
  let m = 0;
  for (const [x, y] of h.body) m = Math.max(m, Math.abs(x), Math.abs(y));
  for (const pod of h.pods || []) for (const [x, y] of pod) m = Math.max(m, Math.abs(x), Math.abs(y));
  if (h.flame) m = Math.max(m, Math.abs(h.flame[1]) + 12);
  REACH[shipId] = m * (h.scale || 1);
  return REACH[shipId];
}

// mirrors SNARE.r in server/ships.js (a test asserts they match)
const SNARE_R = HUD_MECHANICS.snareRadius;
const LAST_LIGHT_BEACON_R = HUD_MECHANICS.lastLightBeaconRadius;

// mirrors RAIL.rangeSpan in server/ships.js (a test asserts they match)
const RAIL_SPAN = HUD_MECHANICS.railSpan;

/** `#rrggbb` plus an alpha, for the one place that needs a gradient of a hull colour. */
function hexA(hex, a) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// mirrors SHRINE.r in server/ships.js (a test asserts they match)
const SHRINE_R = HUD_MECHANICS.shrineRadius;

// mirrors ARC in server/ships.js (a test asserts they match)
const ARC_SPREAD = HUD_MECHANICS.arcSpread;
const ARC_FACING = HUD_MECHANICS.arcFacing;
const ARC_RMIN = HUD_MECHANICS.arcRMin;
const ARC_RMAX = HUD_MECHANICS.arcRMax;

// mirrors SQUAD in server/ships.js (a test asserts they match)
const SQUAD_STEP_X = HUD_MECHANICS.squadStepX;
const SQUAD_STEP_Y = HUD_MECHANICS.squadStepY;
const SQUAD_SHIP_W = HUD_MECHANICS.squadShipW;

/** Half the width of a hull, in hull units — used to size the V correctly. */
export function hullHalfWidth(shipId) {
  const h = HULLS[shipId] || HULLS.scout;
  let m = 0;
  for (const [x] of h.body) m = Math.max(m, Math.abs(x));
  for (const pod of h.pods || []) for (const [x] of pod) m = Math.max(m, Math.abs(x));
  return m * (h.scale || 1);
}

/**
 * Draw each lad at exactly the width the server's hitbox assumes he is. Derived
 * rather than typed in, so redrawing the Lad hull cannot silently desync the
 * picture from the collision box.
 */
export function ladScale() {
  return SQUAD_SHIP_W / (2 * hullHalfWidth('gaggle'));
}

/**
 * How much room a V of `n` lads needs. Used to zoom the HUD portrait out far
 * enough for the whole formation — always by *max* headcount, so the picture
 * holds still as lads are shot off it rather than swelling with each loss.
 */
export function squadReach(n) {
  const rank = Math.ceil((Math.max(1, n) - 1) / 2);
  const lad = hullReach('gaggle') * ladScale();
  return Math.max(rank * SQUAD_STEP_X, rank * SQUAD_STEP_Y) + lad;
}

/** How far the tail of a V of `n` sits below its leader. */
export function squadDrop(n) {
  return Math.ceil((Math.max(1, n) - 1) / 2) * SQUAD_STEP_Y;
}

function tracePoly(ctx, pts) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

/**
 * Quality tiers, cheapest first. The client walks down these on its own when
 * frames start costing too much, so a slow machine degrades instead of
 * stuttering — and walks back up if it turns out it can afford it.
 *
 * `glow` is the expensive one by a distance: canvas shadowBlur is a full
 * gaussian pass per draw call, and on integrated graphics it can cost more
 * than everything else on the frame put together.
 */
/**
 * `glowBudget` is how many blurred draws the field may spend before the rest of
 * the frame goes flat; `playerGlow` is what gets handed back before the pilots
 * are drawn, so your own ship is the last thing to lose its light.
 *
 * The two middle tiers are the interesting ones. Switching the glow off wholesale
 * would save the most, but this is a neon game — a flat one is a different game.
 * BALANCED instead spends its entire allowance on the crew: your ship, your
 * wingmen and your fighters still burn, and the rank and file behind them go
 * matte. That reads as an art direction rather than a downgrade.
 */
export const QUALITY = [
  { id: 0, name: 'POTATO',   dpr: 0.75, glow: false, stars: 70,  parts: 70,  bgCache: true,  hudHz: 20, glowBudget: 0,        playerGlow: 0,        sensors: false },
  { id: 1, name: 'BALANCED', dpr: 1,    glow: true,  stars: 130, parts: 150, bgCache: true,  hudHz: 30, glowBudget: 0,        playerGlow: 40,       sensors: true },
  { id: 2, name: 'HIGH',     dpr: 1.5,  glow: true,  stars: 180, parts: 220, bgCache: true,  hudHz: 60, glowBudget: 60,       playerGlow: 120,      sensors: true },
  { id: 3, name: 'FULL',     dpr: 2,    glow: true,  stars: 220, parts: 260, bgCache: false, hudHz: 60, glowBudget: Infinity, playerGlow: Infinity, sensors: true },
];
export const DEFAULT_QUALITY = 2;

export class Renderer {
  constructor(canvas) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.particles = [];
    this.stars = [];
    this.shake = 0;
    this.calm = false;      // no shaking, no full-screen flashes
    this.t = 0;
    this.flash = 0;
    this.q = QUALITY[DEFAULT_QUALITY];
    this.glow = this.q.glow;
    this.glowLeft = this.q.glowBudget;
    this.installGlowGate();
    this.seedStars(this.q.stars);
    this.resize();
    addEventListener('resize', () => this.resize());
    // the canvas also changes size when the side panels come and go, which
    // fires no window resize at all
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => this.resize()).observe(this.cv);
    }
  }

  /**
   * Intercept `shadowBlur` on this one context so the whole renderer can drop
   * its glow with a single flag.
   *
   * The alternative is threading a quality check through all forty-odd places
   * that set a blur, which is forty-odd places to forget one. An own property
   * shadows the prototype accessor, so every existing `ctx.shadowBlur = n`
   * keeps working and quietly writes 0 when the glow is off.
   */
  installGlowGate(target = this.ctx) {
    // The HUD panels borrow the renderer to draw hulls onto their own canvases,
    // so the gate has to be installable on any context — bound to one, the side
    // panels would quietly keep their full glow at every tier.
    if (!target) return false;
    const seen = (this._gated ||= new WeakSet());
    if (seen.has(target)) return true;

    // browsers put it on CanvasRenderingContext2D.prototype, but walk the whole
    // chain so the gate is testable against a stand-in context too
    let desc = null;
    for (let o = target; o && !desc; o = Object.getPrototypeOf(o)) {
      desc = Object.getOwnPropertyDescriptor(o, 'shadowBlur');
    }
    if (!desc?.set || !desc?.get) return false;      // a stub context: nothing to gate
    const set = desc.set.bind(target), get = desc.get.bind(target);
    seen.add(target);
    Object.defineProperty(target, 'shadowBlur', {
      configurable: true,
      get: () => get(),
      // Clearing the blur is free and must never cost budget; lighting one up
      // spends from the frame's allowance, and once that is gone the rest of
      // the field draws flat. A crowded sector loses the glow on its ninetieth
      // identical grunt, which nobody can see, rather than dropping frames.
      set: v => {
        if (!this.glow || !(v > 0)) return set(0);
        if (this.glowLeft <= 0) return set(0);
        this.glowLeft--;
        set(v);
      },
    });
    if (target === this.ctx) this.glowGated = true;
    return true;
  }

  seedStars(n) {
    const stars = this.stars;
    while (stars.length > n) stars.pop();
    while (stars.length < n) {
      stars.push({
        x: Math.random() * WORLD_W, y: Math.random() * WORLD_H,
        z: Math.random() * 0.85 + 0.15, s: Math.random() * 1.6 + 0.4,
      });
    }
  }

  /** Move to a quality tier. Safe to call every frame; only acts on a change. */
  setQuality(i) {
    const q = QUALITY[Math.max(0, Math.min(QUALITY.length - 1, i | 0))];
    if (q === this.q) return this.q;
    this.q = q;
    this.glow = q.glow;
    this.glowLeft = q.glowBudget;
    if (!q.glow) this.ctx.shadowBlur = 0;
    this.seedStars(q.stars);
    this.bgCache = null;                 // the cache is sized off the tier
    this.resize(true);                   // the tier changes dpr, so re-measure
    return q;
  }

  /**
   * Size the backing store from the canvas element's own box, not the window.
   * The side panels make the canvas narrower than the viewport, and measuring
   * the window instead squashes a viewport-wide bitmap into a narrower element.
   */
  resize(force = false) {
    const dpr = Math.min(this.q.dpr, devicePixelRatio || 1);
    const rect = this.cv.getBoundingClientRect?.() || null;
    // Clamped to the viewport. The element cannot usefully be bigger than the
    // window, and refusing to believe that it is means no layout mistake can
    // ever feed a runaway backing store — belt and braces beside the CSS fix,
    // because this one is intermittent and miserable to reproduce.
    const cssW = Math.min(rect?.width || innerWidth, innerWidth || Infinity);
    const cssH = Math.min(rect?.height || innerHeight, innerHeight || Infinity);
    const w = Math.max(1, Math.floor(cssW * dpr));
    const h = Math.max(1, Math.floor(cssH * dpr));
    if (!force && w === this.cv.width && h === this.cv.height) return;

    this.cv.width = w;
    this.cv.height = h;
    this.dpr = dpr;
    const sx = w / WORLD_W, sy = h / WORLD_H;
    this.scale = Math.min(sx, sy);
    this.ox = (w - WORLD_W * this.scale) / 2;
    this.oy = (h - WORLD_H * this.scale) / 2;
  }

  // ---- particles --------------------------------------------------------
  burst(x, y, color, n, spd = 200, life = 0.6, size = 3) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, s = spd * (0.3 + Math.random());
      this.particles.push({
        x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        life, max: life, c: color, r: size * (0.5 + Math.random()),
      });
    }
  }

  /** A hull coming apart: its colour first, then ash, all of it on the wind. */
  dust(x, y, r, color) {
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * TAU, d = Math.sqrt(Math.random()) * r;
      const life = 0.7 + Math.random() * 1.1;
      this.particles.push({
        x: x + Math.cos(a) * d, y: y + Math.sin(a) * d,
        vx: 40 + Math.random() * 90, vy: -20 - Math.random() * 60,
        life, max: life, c: i % 3 ? '#a08f7c' : color, r: 1.2 + Math.random() * 2.2,
      });
    }
  }

  handleEvents(evs) {
    for (const e of evs) {
      const c = COLORS[e.c] || '#ff9f43';
      switch (e.t) {
        case 'hit':
          this.burst(e.x, e.y, c, 4, 150, 0.25, 2);
          if (e.blast) this.ring(e.x, e.y, '#ffb454', e.blast, 0.18);
          break;
        case 'boom':
          this.burst(e.x, e.y, e.big ? c : '#ff9f43', e.big ? 46 : 16, e.big ? 340 : 220, e.big ? 1.1 : 0.55, e.big ? 4 : 3);
          this.burst(e.x, e.y, '#ffffff', 8, 260, 0.3, 2);
          this.shake = Math.max(this.shake, e.big === 2 ? 26 : e.big ? 14 : 5);
          break;
        case 'shieldhit': this.burst(e.x, e.y, '#9fe8ff', 18, 200, 0.5, 2.5); break;
        case 'hurt': this.burst(e.x, e.y, '#ff3860', 20, 240, 0.55, 3); this.shake = Math.max(this.shake, 10); break;
        case 'dash': this.burst(e.x, e.y, c, 12, 180, 0.35, 2); break;
        case 'spawn': this.burst(e.x, e.y, c, 28, 260, 0.7, 3); break;
        case 'pickup': this.burst(e.x, e.y, e.k === 'heal' ? '#8cff4d' : e.k === 'life' ? '#ff4dd8' : '#ffb020', 10, 140, 0.4, 2); break;
        case 'bossphase': this.flash = 0.5; this.shake = 22; break;
        case 'boss': this.flash = 0.35; this.shake = 16; break;
        case 'clear': this.flash = 0.2; break;
        case 'runend': this.flash = 0.6; this.shake = 30; break;
        case 'deflect': this.burst(e.x, e.y, '#9fb4c8', 6, 120, 0.3, 2); break;
        case 'softhit': this.burst(e.x, e.y, '#4dffd0', 4, 110, 0.25, 2); break;
        case 'aegis': this.ring(e.x, e.y, '#ff2fa0', 130, 0.6); this.shake = 10; break;
        case 'decoy': this.ring(e.x, e.y, '#a86bff', 160, 0.7); break;
        case 'decoypop': this.burst(e.x, e.y, '#a86bff', 26, 260, 0.6, 3); break;
        case 'blink': this.ring(e.x, e.y, '#a86bff', 90, 0.45); this.burst(e.x, e.y, '#a86bff', 18, 220, 0.5, 2.5); break;
        case 'charge': this.shake = 14; this.burst(e.x, e.y, '#ff8a3d', 20, 200, 0.5, 3); break;
        case 'minepop': this.burst(e.x, e.y, '#ff9f43', 20, 260, 0.5, 3); this.shake = 8; break;
        case 'hex': this.burst(e.x, e.y, '#a86bff', 22, 200, 0.7, 3); this.shake = 8; break;
        case 'phase': this.ring(e.x, e.y, c, 70, 0.5); this.burst(e.x, e.y, '#ffffff', 14, 200, 0.5, 2); break;
        case 'chain': this.arc(e.x, e.y, e.x2, e.y2, c); break;
        case 'fate':
          this.arc(e.x, e.y, e.x2, e.y2, '#6effdc');
          this.ring(e.x2, e.y2, '#6effdc', 32, 0.35);
          break;
        case 'stun': this.ring(e.x, e.y, '#ffe14d', 34, 0.3); break;
        case 'ability': this.ring(e.x, e.y, '#ffd23d', 160, 0.6); this.flash = 0.25; break;
        case 'freeze':
          this.flash = 0.4;
          this.ring(WORLD_W / 2, WORLD_H / 2, '#9fe8ff', 900, 0.8);
          break;
        case 'weave': this.ring(e.x, e.y, c, 90, 0.55); break;
        case 'arcblock': this.burst(e.x, e.y, '#9fe8ff', 5, 130, 0.28, 2); break;
        case 'golem': this.ring(e.x, e.y, '#a86bff', 60, 0.4); this.burst(e.x, e.y, '#a86bff', 14, 150, 0.5, 2); break;
        case 'golemdown': this.burst(e.x, e.y, '#ff7a4d', 12, 200, 0.45, 2); break;
        case 'hulldrop': this.ring(e.x, e.y, COLORS[e.c] || '#3df5ff', 44, 0.5); break;
        case 'exhume':
          this.ring(e.x, e.y, '#d9b3ff', 130, 0.6);
          this.burst(e.x, e.y, '#d9b3ff', 26, 240, 0.8, 3);
          break;
        case 'shrine': this.ring(e.x, e.y, '#a86bff', SHRINE_R, 0.7); this.shake = Math.max(this.shake, 8); break;
        case 'shrineoff': this.ring(e.x, e.y, '#a86bff', 60, 0.4); break;
        case 'totempulse': this.ring(e.x, e.y, '#a86bff', HUD_MECHANICS.totemRadius, 0.5); break;
        case 'totemdown': this.burst(e.x, e.y, '#a86bff', 12, 150, 0.4, 2); break;
        case 'nochoir': this.burst(e.x, e.y, '#7a6bff', 4, 60, 0.25, 1.4); break;
        case 'requiemcharge':
          this.ring(e.x, e.y, '#f15cff', 96, 0.65);
          this.burst(e.x, e.y, '#d9b3ff', 18, 190, 0.7, 2.2);
          this.shake = Math.max(this.shake, 7);
          break;
        case 'amalgam': this.burst(e.x, e.y, '#a86bff', 8, 130, 0.35, 2); break;
        case 'spent': this.burst(e.x, e.y, COLORS[e.c] || '#3df5ff', 2, 40, 0.22, 1.1); break;
        case 'thread': this.arc(e.x, e.y, e.x2, e.y2, '#c77bff'); break;
        case 'snared': this.burst(e.x, e.y, '#c77bff', 3, 60, 0.3, 1.4); break;
        case 'snareoff': this.ring(e.x, e.y, '#c77bff', SNARE_R, 0.5); break;
        case 'rift':
          this.ring(e.x, e.y, COLORS[e.c] || '#c77bff', 90, 0.4);
          this.ring(e.tx, e.ty, COLORS[e.c] || '#c77bff', 70, 0.35);
          this.burst(e.tx, e.ty, COLORS[e.c] || '#c77bff', 16, 190, 0.5, 2);
          break;
        case 'rifttrip':
          this.ring(e.x, e.y, COLORS[e.c] || '#c77bff', 62, 0.3);
          this.burst(e.x, e.y, COLORS[e.c] || '#c77bff', 12, 170, 0.4, 2);
          break;
        case 'riftclose': this.ring(e.x, e.y, '#7a6bff', 34, 0.28); break;
        case 'starfall':
          // the throne winding up: a ring that closes on it, and the deck shakes
          this.ring(e.x, e.y, '#ffd23d', 520, e.tell || 1.2);
          this.ring(e.x, e.y, '#ff5a3d', 300, (e.tell || 1.2) * 0.8);
          this.shake = Math.max(this.shake, 14);
          this.burst(e.x, e.y, '#ffd23d', 26, 200, 0.9, 3);
          break;
        case 'arcram': this.burst(e.x, e.y, '#9fe8ff', 9, 190, 0.35, 2); break;
        case 'sawfire': this.ring(e.x, e.y, '#c77bff', 26, 0.3); break;
        case 'arcbreak': this.burst(e.x, e.y, '#ff5a3d', 22, 260, 0.55, 3); this.ring(e.x, e.y, '#ff5a3d', 130, 0.42); break;
        case 'arcmend': this.ring(e.x, e.y, '#6fe8ff', 95, 0.38); break;
        case 'medal': this.burst(e.x, e.y, '#ffd23d', 40, 300, 1.2, 3.5); this.flash = 0.3; break;
        case 'starbase': this.flash = 0.25; break;
        case 'ambush': this.flash = 0.6; this.shake = 20; this.alarm = 3.2; break;
        case 'bounty':
          this.ring(e.x, e.y, '#ffd23d', 180, 0.8);
          this.burst(e.x, e.y, '#ffd23d', 32, 280, 0.9, 3);
          break;
        case 'snapwarn': this.ring(e.x, e.y, '#ffd23d', 120, 0.5); break;
        case 'snap':
          this.flash = 2.2; this.shake = 26; this.shockT = 1.5;
          this.ring(e.x, e.y, '#fff4b0', 900, 0.9);
          for (const [x, y, r, k] of e.d || []) this.dust(x, y, r, ENEMY_COLOR[k] || '#ff5a5a');
          break;
        case 'supernova':
          this.flash = 2.5; this.shake = 55; this.alarm = 5;
          this.ring(e.x, e.y, '#fff4b0', 760, 1.4);
          this.burst(e.x, e.y, '#ff9f43', 90, 650, 1.6, 6);
          break;
        case 'ascend':
          this.flash = 0.9; this.shake = 34; this.alarm = 4;
          this.ring(e.x, e.y, '#ffd23d', 520, 1.1);
          this.ring(e.x, e.y, '#ff2fa0', 340, 0.9);
          this.burst(e.x, e.y, '#ffd23d', 60, 420, 1.4, 4);
          break;
        case 'pincer': this.shake = Math.max(this.shake, 8); break;
        case 'rescue':
          this.ring(e.x, e.y, c, 120, 0.7);
          this.burst(e.x, e.y, c, 24, 220, 0.8, 3);
          break;
        case 'shieldup': this.ring(e.x, e.y, '#9fe8ff', 46, 0.4); break;
        case 'incoming': this.warn(e.x, e.y); break;
        case 'ramming': this.burst(e.x, e.y, '#ff9f43', 8, 160, 0.35, 2.5); break;
        case 'escaped': this.burst(e.x, e.y, '#4d6480', 6, 90, 0.4, 2); break;
        case 'shellburst':
          this.ring(e.x, e.y, '#ff9f43', e.r * 1.15, 0.45);
          this.burst(e.x, e.y, '#ff7043', 30, e.r * 4, 0.7, 4);
          this.burst(e.x, e.y, '#ffd9c2', 12, e.r * 2.6, 0.4, 2.5);
          this.shake = Math.max(this.shake, 16);
          break;
      }
    }
  }

  /** Expanding shockwave ring. */
  ring(x, y, color, r, life) {
    (this.rings ||= []).push({ x, y, c: color, r0: 8, r1: r, t: 0, max: life });
  }

  /**
   * The Bulwark's three panels. Each is drawn where it actually covers, at the
   * reach its condition earns it and in the colour that condition maps to, so
   * the picture and the hitbox are the same thing: a panel you can see pulling
   * in and reddening is one you can see failing, and a gap in the arc is a gap
   * a round will come through.
   */
  drawBarrier(cond, down) {
    const ctx = this.ctx;
    const half = ARC_SPREAD / 2;
    const step = ARC_SPREAD / cond.length;
    const breathe = Math.sin(this.t * 6) * 2;
    ctx.save();
    for (let i = 0; i < cond.length; i++) {
      const frac = Math.max(0, Math.min(1, (cond[i] || 0) / 100));
      if (down[i] || frac <= 0) continue;             // a broken panel is simply not there
      const r = ARC_RMIN + (ARC_RMAX - ARC_RMIN) * frac + breathe;
      // red on its last legs through to a cold blue at full strength
      const hue = 8 + 190 * frac;
      const a0 = ARC_FACING - half + i * step;
      const stroke = `hsl(${hue} 100% ${58 + 12 * frac}%)`;
      ctx.strokeStyle = stroke;
      ctx.shadowColor = stroke;
      // a hair of padding between panels so the three read as three
      for (let k = 0; k < 2; k++) {
        ctx.shadowBlur = k ? 0 : 18;
        ctx.globalAlpha = k ? 0.22 + 0.3 * frac : 0.30 + 0.45 * frac;
        ctx.lineWidth = k ? 8 : 3.5;
        ctx.beginPath();
        ctx.arc(0, 0, r, a0 + 0.045, a0 + step - 0.045);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /**
   * The Lancer's sight: a line from the muzzle to the top of the arena.
   *
   * It fades along its length rather than being uniformly faint. A flat 9%
   * alpha was invisible past the first hundred pixels, which made the one hull
   * that has to aim at the *far* end of the field unable to see where it was
   * pointing. Bright where you are, present all the way up.
   *
   * The crossbar marks where a round reaches its full range bonus. Everything
   * above it is a shot at maximum value, which for this hull is the whole point.
   */
  drawSight(p, col) {
    const ctx = this.ctx;
    ctx.save();
    const nose = p.y - 24;

    const g = ctx.createLinearGradient(0, nose, 0, 0);
    g.addColorStop(0, hexA(col, 0.55));
    g.addColorStop(0.35, hexA(col, 0.26));
    g.addColorStop(1, hexA(col, 0.13));
    ctx.strokeStyle = g;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([10, 9]);
    ctx.lineDashOffset = -this.t * 30;
    ctx.beginPath();
    ctx.moveTo(p.x, nose);
    ctx.lineTo(p.x, 0);
    ctx.stroke();
    ctx.setLineDash([]);

    // the point past which every shot is worth its full range bonus
    const full = nose - RAIL_SPAN;
    if (full > 6) {
      ctx.strokeStyle = hexA(col, 0.34);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(p.x - 7, full); ctx.lineTo(p.x + 7, full);
      ctx.stroke();
    }

    // and a tick where it leaves the field, so the line has an end you can read
    ctx.strokeStyle = hexA(col, 0.5);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(p.x - 5, 3); ctx.lineTo(p.x + 5, 3);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * A rift: the mouth the Scout left, the exit it came out of, and the thread
   * between them. Drawn under everything else so it reads as a feature of the
   * floor rather than another thing flying at you — and drawn with the entry
   * emphatic and the exit quiet, because only one of the two does anything.
   */
  drawRifts(list) {
    const ctx = this.ctx;
    for (const r of list) {
      const [x, y, tx, ty, ci, life, arming] = r;
      const col = COLORS[ci] || '#3df5ff';
      const fade = Math.min(1, life / 1.2);            // the last beat dims out
      ctx.save();

      // the thread, so it is obvious which exit belongs to which mouth
      ctx.strokeStyle = col;
      ctx.globalAlpha = 0.10 * fade;
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 10]);
      ctx.lineDashOffset = -this.t * 40;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tx, ty); ctx.stroke();
      ctx.setLineDash([]);

      // the exit: a quiet ring, because nothing happens if you touch it
      ctx.globalAlpha = 0.22 * fade;
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(tx, ty, 15, 0, TAU); ctx.stroke();

      // the mouth: the thing you can actually fall into
      const spin = this.t * 2.4;
      const grow = arming ? 0.55 + 0.45 * Math.sin(this.t * 20) : 1;
      ctx.globalAlpha = (arming ? 0.35 : 0.75) * fade;
      ctx.lineWidth = 2.4;
      ctx.shadowBlur = 16; ctx.shadowColor = col;
      for (let k = 0; k < 3; k++) {
        const rr = (10 + k * 6) * grow;
        ctx.beginPath();
        ctx.arc(x, y, rr, spin + k * 1.9, spin + k * 1.9 + 4.1);
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 0.16 * fade;
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(x, y, 22 * grow, 0, TAU); ctx.fill();
      ctx.restore();
    }
  }

  /**
   * The Loom's threads. Drawn under the enemies rather than over them, so a
   * busy web reads as something the field is caught in rather than another
   * layer of clutter on top of it.
   */
  drawWeb(list) {
    if (!list.length) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = '#c77bff';
    ctx.lineWidth = 1.4;
    ctx.globalAlpha = 0.34 + 0.10 * Math.sin(this.t * 4);
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of list) { ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); }
    ctx.stroke();
    // a second, brighter pass only at the very top tier — the threads are thin
    // and there can be a lot of them
    if (this.glowLeft > 30) {
      ctx.shadowBlur = 10; ctx.shadowColor = '#c77bff';
      ctx.globalAlpha = 0.20;
      ctx.stroke();
    }
    ctx.restore();
  }

  /** The Snare: a slack, drifting bubble that hangs on its Weaver. */
  drawSnares(ps) {
    const ctx = this.ctx;
    for (const p of ps || []) {
      if (!p.sn || !p.a) continue;
      const fade = Math.min(1, p.sn / 1.5);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.globalAlpha = 0.10 * fade;
      ctx.fillStyle = '#c77bff';
      ctx.beginPath(); ctx.arc(0, 0, SNARE_R, 0, TAU); ctx.fill();
      ctx.globalAlpha = 0.30 * fade;
      ctx.strokeStyle = '#c77bff';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(0, 0, SNARE_R, 0, TAU); ctx.stroke();
      // slack strands across it, turning slowly
      ctx.globalAlpha = 0.16 * fade;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = this.t * 0.35 + (i * Math.PI) / 6;
        ctx.moveTo(Math.cos(a) * SNARE_R, Math.sin(a) * SNARE_R);
        ctx.lineTo(-Math.cos(a) * SNARE_R, -Math.sin(a) * SNARE_R);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  /** A downed pilot's wreck, falling away with the crew life still inside it. */
  drawHulls(list) {
    const ctx = this.ctx;
    for (const [x, y, ci, t] of list) {
      const col = COLORS[ci] || '#3df5ff';
      const fade = Math.min(1, t / 2);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(this.t * 0.6);
      ctx.globalAlpha = (0.35 + 0.3 * Math.sin(this.t * 5)) * fade;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * TAU;
        ctx.moveTo(Math.cos(a) * 5, Math.sin(a) * 5);
        ctx.lineTo(Math.cos(a) * 13, Math.sin(a) * 13);
      }
      ctx.stroke();
      ctx.globalAlpha = 0.9 * fade;
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(0, 0, 3.5, 0, TAU); ctx.fill();
      ctx.restore();
    }
  }

  /** A salvage sigil shared by both of the Reliquary's vulnerable channels. */
  drawReliquaryChannel(mode, progress, col) {
    if (!mode) return;
    const ctx = this.ctx;
    const hot = mode === 2;
    const ink = hot ? '#f15cff' : '#a86bff';
    const k = Math.max(0, Math.min(1, progress || 0));
    const spin = this.t * (hot ? 1.8 : 1.1);
    ctx.save();
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    ctx.shadowBlur = 10; ctx.shadowColor = ink;
    ctx.globalAlpha = 0.3 + k * 0.5;
    ctx.lineWidth = 1.5;
    for (let ring = 0; ring < 2; ring++) {
      const r = 25 + ring * 9 - k * 3;
      for (let i = 0; i < 4; i++) {
        const a = spin * (ring ? -1 : 1) + i * TAU / 4;
        ctx.beginPath(); ctx.arc(0, 0, r, a, a + 0.62); ctx.stroke();
      }
    }
    for (let i = 0; i < 4; i++) {
      const a = -spin + i * TAU / 4;
      const r = 33 - 10 * k;
      const x = Math.cos(a) * r, y = Math.sin(a) * r;
      ctx.save(); ctx.translate(x, y); ctx.rotate(a + Math.PI / 4);
      ctx.globalAlpha = 0.45 + k * 0.45;
      ctx.fillRect(-2.5, -2.5, 5, 5);
      ctx.restore();
    }
    ctx.globalAlpha = 0.18 + k * 0.22;
    ctx.strokeStyle = col;
    ctx.beginPath(); ctx.arc(0, 0, 18 + Math.sin(this.t * 8) * 2, 0, TAU); ctx.stroke();
    ctx.restore();
  }

  /** The shrine: a slow, heavy thing that drags scrap out of the air. */
  drawShrines(list) {
    const ctx = this.ctx;
    for (const [x, y, ci, t, r] of list) {
      const rr = r || SHRINE_R;
      const col = COLORS[ci] || '#a86bff';
      const fade = Math.min(1, t / 2);
      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = 0.07 * fade;
      ctx.fillStyle = '#a86bff';
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fill();
      ctx.globalAlpha = 0.22 * fade;
      ctx.strokeStyle = '#a86bff';
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.stroke();
      // three rings falling inward, so the pull reads without a particle each
      for (let i = 0; i < 3; i++) {
        const k = ((this.t * 0.45 + i / 3) % 1);
        ctx.globalAlpha = 0.30 * (1 - k) * fade;
        ctx.beginPath(); ctx.arc(0, 0, 20 + k * (rr - 20), 0, TAU); ctx.stroke();
      }
      ctx.globalAlpha = 0.9 * fade;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(0, -18); ctx.lineTo(9, 0); ctx.lineTo(0, 18); ctx.lineTo(-9, 0);
      ctx.closePath(); ctx.stroke();
      ctx.restore();
    }
  }

  drawTotems(list) {
    const ctx = this.ctx;
    for (const [x, y, hp, life, pulse] of list) {
      const reach = HUD_MECHANICS.totemRadius;
      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = Math.min(1, life / 2);
      ctx.fillStyle = 'rgba(168,107,255,.06)';
      ctx.strokeStyle = 'rgba(168,107,255,.45)';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(0, 0, reach, 0, TAU); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#1e103a';
      ctx.strokeStyle = '#a86bff';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(0, 0, 14, 0, TAU); ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 19, -TAU / 4, TAU * (.75 - pulse / HUD_MECHANICS.totemPulse));
      ctx.stroke();
      ctx.fillStyle = '#e4cfff';
      ctx.fillRect(-8, -2, 16, 4); ctx.fillRect(-2, -8, 4, 16);
      for (let i = 0; i < HUD_MECHANICS.totemHp; i++) {
        ctx.fillStyle = i < hp ? '#a86bff' : '#48365c';
        ctx.fillRect(1 - HUD_MECHANICS.totemHp * 4 + i * 8, 23, 6, 3);
      }
      ctx.restore();
    }
  }

  /** Amalgams home in on the nearest enemy. */
  drawAmalgams(list) {
    const ctx = this.ctx;
    for (const [, x, y, , ang = 0] of list) {
      const col = '#a86bff';
      ctx.save();
      ctx.translate(x, y);
      // Face the thing it is charging. A small uneven wobble keeps the fused
      // wreckage alive without returning to the old spinning-X silhouette.
      ctx.rotate(ang + Math.sin(this.t * 11 + x * 0.03) * 0.07);
      ctx.strokeStyle = col;
      ctx.fillStyle = 'rgba(12,5,24,.92)';
      ctx.shadowBlur = 11; ctx.shadowColor = col;
      ctx.lineWidth = 1.8;
      // A crooked nose and three visibly different pieces of dead hull.
      tracePoly(ctx, [[0, -16], [6, -6], [5, 7], [0, 11], [-7, 6], [-5, -7]]);
      ctx.fill(); ctx.stroke();
      tracePoly(ctx, [[-5, -5], [-13, -1], [-10, 7], [-3, 5]]);
      ctx.fill(); ctx.stroke();
      tracePoly(ctx, [[5, -2], [13, 3], [9, 10], [3, 6]]);
      ctx.fill(); ctx.stroke();
      // Loose cables stream from the rear instead of arms rotating in place.
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.moveTo(-4, 7); ctx.lineTo(-7 + Math.sin(this.t * 14) * 2, 17);
      ctx.moveTo(3, 8); ctx.lineTo(7 + Math.cos(this.t * 13) * 2, 19);
      ctx.stroke();
      ctx.globalAlpha = 0.95;
      ctx.fillStyle = '#f0d8ff';
      ctx.beginPath(); ctx.arc(0, -2, 3.2, 0, TAU); ctx.fill();
      ctx.restore();
    }
  }

  /** Short-lived lightning arc between two points. */
  arc(x1, y1, x2, y2, color) {
    (this.arcs ||= []).push({ x1, y1, x2, y2, c: color, t: 0, max: 0.22 });
  }

  /** A chevron on the edge of the field: something is about to come in here. */
  warn(x, y) {
    (this.warns ||= []).push({ x, y, t: 0, max: 0.85 });
  }

  drawWarns(dt) {
    const ctx = this.ctx;
    const list = this.warns || [];
    const M = 26;
    for (let i = list.length - 1; i >= 0; i--) {
      const w = list[i];
      w.t += dt;
      const k = w.t / w.max;
      if (k >= 1) { list.splice(i, 1); continue; }
      const x = Math.max(M, Math.min(WORLD_W - M, w.x));
      const y = Math.max(M, Math.min(WORLD_H - M, w.y));
      const ang = Math.atan2(WORLD_H * 0.45 - y, WORLD_W / 2 - x);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang);
      ctx.globalAlpha = (1 - k) * (0.5 + 0.5 * Math.abs(Math.sin(w.t * 14)));
      ctx.fillStyle = '#ff9f43';
      ctx.shadowBlur = 16; ctx.shadowColor = '#ff9f43';
      ctx.beginPath();
      ctx.moveTo(16, 0); ctx.lineTo(-8, -12); ctx.lineTo(-2, 0); ctx.lineTo(-8, 12);
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
  }

  // ---- main draw --------------------------------------------------------
  draw(s, localId, dt) {
    const ctx = this.ctx;
    this.t += dt;
    this.shake *= 0.88;
    this.flash *= 0.9;
    if (this.shockT > 0) this.shockT -= dt;

    this.glowLeft = this.q.glowBudget;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#04060f';
    ctx.fillRect(0, 0, this.cv.width, this.cv.height);

    const sh = this.calm ? 0 : this.shake;
    ctx.setTransform(this.scale, 0, 0, this.scale,
      this.ox + (Math.random() - 0.5) * sh, this.oy + (Math.random() - 0.5) * sh);

    // play-field vignette + frame
    const g = ctx.createLinearGradient(0, 0, 0, WORLD_H);
    g.addColorStop(0, 'rgba(20,8,45,.55)');
    g.addColorStop(1, 'rgba(2,6,16,.2)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);

    // menu drifts slowly through the whole set; a run shows its chapter's sky,
    // swelling a little with every sector the crew clears
    const scene = s ? this.backdropFor(s.lv) : Math.floor(this.t / 14) % SCENES.length;
    this.drawBackdrop(scene, dt, this.backdropProgress(s ? s.lv : 0));
    this.drawStars(dt);

    if (!s) { this.drawParticles(dt); this.frame(ctx); return; }

    this.drawShrines(s.sr || []);
    this.drawTotems(s.tt || []);
    this.drawHulls(s.hl || []);
    this.drawRifts(s.rf || []);
    this.drawWeb(s.wb || []);
    this.drawSnares(s.ps);
    this.drawPickups(s.pk);
    this.drawAuras(s.es);
    this.drawPlayerAuras(s.ps);
    this.drawBullets(s);
    this.drawEnemies(s.es);
    for (const e of s.es) if (e.marked) this.drawDeathMark(e);
    // the enemy ranks may have spent the frame's allowance; top it back up so
    // a crowded screen never costs you the ability to find your own ship
    this.glowLeft = Math.max(this.glowLeft, this.q.playerGlow);
    this.drawPlayers(s.ps, localId);
    this.drawAmalgams(s.am || []);
    this.drawParticles(dt);
    this.drawRings(dt);
    this.drawArcs(dt);
    this.drawWarns(dt);
    this.drawAnomalyField(s, localId);
    this.drawSnapWarning(s);
    this.frame(ctx);
    this.drawHUD(s, localId, dt);

    if (this.flash > 0.01 && !this.calm) {
      ctx.fillStyle = `rgba(255,255,255,${this.flash * 0.35})`;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }
  }

  frame(ctx) {
    ctx.strokeStyle = 'rgba(61,245,255,.16)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, WORLD_W - 2, WORLD_H - 2);
  }

  /** The whole crew sees it coming, and who is doing it. */
  drawSnapWarning(s) {
    const p = s.ps.find(q => q.a && q.snp > 0.17);
    if (!p) return;
    const ctx = this.ctx, k = p.snp;
    ctx.save();
    ctx.strokeStyle = '#ffd23d'; ctx.lineWidth = 4;
    ctx.shadowColor = '#ffd23d'; ctx.shadowBlur = 12;
    ctx.beginPath(); ctx.arc(p.x, p.y, 34, -Math.PI / 2, -Math.PI / 2 + TAU * k); ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 1.5; ctx.globalAlpha = 0.5;
    ctx.beginPath(); ctx.arc(p.x, p.y, 34 + (1 - k) * 90, 0, TAU); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.textAlign = 'center';
    ctx.font = '800 20px Orbitron, sans-serif';
    ctx.fillStyle = '#ffd23d';
    ctx.fillText('MECHA-MAN IS ABOUT TO SNAP', WORLD_W / 2, WORLD_H * 0.56);
    ctx.restore();
  }

  /** World-space anomaly treatment, deliberately painted beneath the HUD. */
  drawAnomalyField(s, localId) {
    if (!s.an) return;
    const ctx = this.ctx;
    if (s.an.k === 'blackout') {
      const me = s.ps.find(p => p.i === localId);
      const x = me?.x ?? WORLD_W / 2, y = me?.y ?? WORLD_H * 0.72;
      const g = ctx.createRadialGradient(x, y, 95, x, y, 480);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.28, 'rgba(0,0,0,.08)');
      g.addColorStop(0.62, 'rgba(0,0,0,.72)');
      g.addColorStop(1, 'rgba(0,0,0,.94)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    } else if (s.an.k === 'supernova') {
      const urgency = 1 - Math.max(0, Math.min(1, (s.an.t || 0) / (s.an.m || 110)));
      const pulse = (0.025 + urgency * 0.13) * (0.65 + 0.35 * Math.sin(this.t * (4 + urgency * 10)));
      const g = ctx.createRadialGradient(WORLD_W / 2, WORLD_H * 0.2, 0,
        WORLD_W / 2, WORLD_H * 0.2, WORLD_W * 0.75);
      g.addColorStop(0, `rgba(255,245,180,${pulse * 1.5})`);
      g.addColorStop(0.4, `rgba(255,110,35,${pulse})`);
      g.addColorStop(1, 'rgba(255,40,10,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }
  }

  // -------------------------------------------------------------------------
  // Celestial backdrops. One per chapter of the run — the sky changes every
  // time a boss falls, so the horizon marks your progress.
  // -------------------------------------------------------------------------
  backdropFor(level) {
    if (!level) return 0;
    return Math.min(SCENES.length - 1, Math.floor((level - 1) / 5));
  }

  /**
   * How far into its chapter this sector is, 0..1. The backdrop grows and
   * brightens with every sector cleared, then a new one starts small again
   * once the boss falls — so the sky itself tracks your progress.
   */
  backdropProgress(level) {
    if (!level) return 1;                                  // menu: full size
    if (this.backdropFor(level) === SCENES.length - 1) return 1;   // the Throne
    return Math.min(4, (level - 1) % 5) / 4;
  }

  /**
   * The sky is expensive: gradients, and dozens of wide ellipse strokes, all
   * re-rasterised from scratch sixty times a second for a picture that barely
   * changes. Everywhere below FULL it gets drawn once into an offscreen canvas
   * and blitted after that.
   *
   * Blitting keeps the parts that carry meaning — the sky swells and brightens
   * with every sector cleared, and that is applied at blit time. What is lost
   * is the internal drift and pulse, which is a fair trade for a background.
   */
  bgCanvas() {
    if (this.bgCache) return this.bgCache;
    try {
      const w = Math.max(1, Math.round(WORLD_W * 0.5));
      const h = Math.max(1, Math.round(WORLD_H * 0.5));
      const cv = typeof OffscreenCanvas === 'function'
        ? new OffscreenCanvas(w, h)
        : document.createElement('canvas');
      cv.width = w; cv.height = h;
      const c = cv.getContext('2d');
      if (!c || typeof c.setTransform !== 'function') return null;
      this.bgCache = { cv, ctx: c, w, h, scene: -1 };
      return this.bgCache;
    } catch { return null; }               // no DOM, or no 2d: draw it live
  }

  drawBackdrop(scene, dt, progress = 1) {
    this.bgT = (this.bgT || 0) + dt;

    if (this.q.bgCache) {
      const cache = this.bgCanvas();
      if (cache) {
        if (cache.scene !== scene) {
          cache.scene = scene;
          cache.ctx.setTransform(1, 0, 0, 1, 0, 0);
          cache.ctx.clearRect(0, 0, cache.w, cache.h);
          cache.ctx.save();
          cache.ctx.scale(cache.w / WORLD_W, cache.h / WORLD_H);
          this.paintBackdrop(cache.ctx, scene, this.bgT, 0);
          cache.ctx.restore();
        }
        return this.blitBackdrop(cache, dt, progress);
      }
    }
    this.liveBackdrop(scene, dt, progress);
  }

  /** Ease the swell/brightness toward the sector's target, and report both. */
  bgEase(scene, dt, progress) {
    const tgtScale = 0.42 + 0.58 * progress;
    const tgtAlpha = 0.3 + 0.7 * progress;
    if (scene !== this.bgScene) {           // a new chapter starts over, small
      this.bgScene = scene;
      this.bgScale = 0.42;
      this.bgAlpha = 0.3;
    }
    const k = Math.min(1, dt * 1.6);
    this.bgScale += (tgtScale - (this.bgScale ?? tgtScale)) * k;
    this.bgAlpha += (tgtAlpha - (this.bgAlpha ?? tgtAlpha)) * k;
    return [this.bgScale, this.bgAlpha];
  }

  blitBackdrop(cache, dt, progress) {
    const ctx = this.ctx;
    const [sc, alpha] = this.bgEase(cache.scene, dt, progress);
    // a slow breath, so a cached sky is not a completely dead one
    const breathe = 1 + Math.sin(this.bgT * 0.35) * 0.012;
    ctx.save();
    ctx.globalAlpha = alpha;
    const fx = WORLD_W / 2, fy = WORLD_H * 0.30;
    ctx.translate(fx, fy);
    ctx.scale(sc * breathe, sc * breathe);
    ctx.translate(-fx, -fy);
    ctx.drawImage(cache.cv, 0, 0, WORLD_W, WORLD_H);
    ctx.restore();
  }

  liveBackdrop(scene, dt, progress) {
    const ctx = this.ctx;
    const [sc, alpha] = this.bgEase(scene, dt, progress);
    ctx.save();
    const fx = WORLD_W / 2, fy = WORLD_H * 0.30;
    ctx.globalAlpha = alpha;
    ctx.translate(fx, fy);
    ctx.scale(sc, sc);
    ctx.translate(-fx, -fy);
    this.paintBackdrop(ctx, scene, this.bgT, dt);
    ctx.restore();
  }

  /** The art itself, on whichever context it is going to. */
  paintBackdrop(ctx, scene, t, dt) {

    switch (SCENES[scene]) {
      case 'planet': {                       // a ringed world low on the horizon
        const cx = WORLD_W * 0.74, cy = WORLD_H * 0.30, r = 150;
        const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
        g.addColorStop(0, 'rgba(90,140,255,.30)');
        g.addColorStop(0.55, 'rgba(40,70,160,.22)');
        g.addColorStop(1, 'rgba(8,14,40,.05)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.fill();
        ctx.strokeStyle = 'rgba(150,190,255,.20)'; ctx.lineWidth = 2;
        for (let i = 0; i < 4; i++) {
          ctx.beginPath();
          ctx.ellipse(cx, cy, r * (0.95 - i * 0.13), r * (0.20 - i * 0.03), 0, 0, TAU);
          ctx.stroke();
        }
        ctx.save();
        ctx.translate(cx, cy); ctx.rotate(-0.42);
        ctx.strokeStyle = 'rgba(190,215,255,.26)';
        for (let i = 0; i < 3; i++) {
          ctx.lineWidth = 3 + i;
          ctx.beginPath(); ctx.ellipse(0, 0, r * (1.5 + i * 0.14), r * (0.30 + i * 0.03), 0, 0, TAU);
          ctx.stroke();
        }
        ctx.restore();
        break;
      }
      case 'star': {                         // a swollen red giant
        const cx = WORLD_W * 0.22, cy = WORLD_H * 0.26;
        const pulse = 1 + Math.sin(t * 0.6) * 0.03;
        const r = 170 * pulse;
        const g = ctx.createRadialGradient(cx, cy, r * 0.2, cx, cy, r);
        g.addColorStop(0, 'rgba(255,170,80,.34)');
        g.addColorStop(0.5, 'rgba(220,80,40,.20)');
        g.addColorStop(1, 'rgba(60,10,10,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.fill();
        ctx.strokeStyle = 'rgba(255,190,120,.18)';
        ctx.lineWidth = 2;
        for (let i = 0; i < 14; i++) {
          const a = (i / 14) * TAU + t * 0.05;
          const len = r * (0.9 + Math.sin(t * 1.3 + i) * 0.12);
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * r * 0.72, cy + Math.sin(a) * r * 0.72);
          ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len);
          ctx.stroke();
        }
        break;
      }
      case 'comets': {                       // a field of long-tailed ice
        if (!this.comets) {
          this.comets = Array.from({ length: 7 }, () => ({
            x: Math.random() * WORLD_W, y: Math.random() * WORLD_H * 0.7,
            v: 40 + Math.random() * 70, s: 1 + Math.random() * 2.2,
          }));
        }
        for (const c of this.comets) {
          c.x -= c.v * dt; c.y += c.v * 0.22 * dt;
          if (c.x < -260) { c.x = WORLD_W + 160; c.y = Math.random() * WORLD_H * 0.7; }
          const g = ctx.createLinearGradient(c.x, c.y, c.x + 210 * c.s * 0.5, c.y - 46 * c.s * 0.5);
          g.addColorStop(0, 'rgba(180,235,255,.34)');
          g.addColorStop(1, 'rgba(120,200,255,0)');
          ctx.strokeStyle = g;
          ctx.lineWidth = 2.4 * c.s;
          ctx.beginPath();
          ctx.moveTo(c.x, c.y);
          ctx.lineTo(c.x + 210 * c.s * 0.5, c.y - 46 * c.s * 0.5);
          ctx.stroke();
          ctx.fillStyle = 'rgba(220,245,255,.45)';
          ctx.beginPath(); ctx.arc(c.x, c.y, 2.4 * c.s, 0, TAU); ctx.fill();
        }
        break;
      }
      case 'galaxy': {                       // a slow spiral, seen face-on
        const cx = WORLD_W * 0.5, cy = WORLD_H * 0.34;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(t * 0.02);
        ctx.scale(1, 0.44);
        const core = ctx.createRadialGradient(0, 0, 0, 0, 0, 90);
        core.addColorStop(0, 'rgba(255,240,210,.30)');
        core.addColorStop(1, 'rgba(255,200,140,0)');
        ctx.fillStyle = core;
        ctx.beginPath(); ctx.arc(0, 0, 90, 0, TAU); ctx.fill();
        for (let arm = 0; arm < 2; arm++) {
          ctx.strokeStyle = arm ? 'rgba(150,190,255,.17)' : 'rgba(200,160,255,.17)';
          ctx.lineWidth = 22;
          ctx.beginPath();
          for (let i = 0; i <= 70; i++) {
            const k = i / 70;
            const a = arm * Math.PI + k * 4.4;
            const rr = 40 + k * 330;
            const px = Math.cos(a) * rr, py = Math.sin(a) * rr;
            i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
          }
          ctx.stroke();
        }
        ctx.restore();
        break;
      }
      case 'nebula': {                       // drifting gas, lit from within
        const blobs = [
          [WORLD_W * 0.30, WORLD_H * 0.28, 250, 'rgba(255,80,190,.16)'],
          [WORLD_W * 0.62, WORLD_H * 0.20, 300, 'rgba(80,140,255,.15)'],
          [WORLD_W * 0.48, WORLD_H * 0.42, 220, 'rgba(140,80,255,.13)'],
        ];
        blobs.forEach(([bx, by, br, col], i) => {
          const dx = Math.sin(t * 0.09 + i) * 26;
          const dy = Math.cos(t * 0.07 + i) * 16;
          const g = ctx.createRadialGradient(bx + dx, by + dy, 0, bx + dx, by + dy, br);
          g.addColorStop(0, col);
          g.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(bx + dx, by + dy, br, 0, TAU); ctx.fill();
        });
        break;
      }
      default: {                             // the throne: an accreting black hole
        const cx = WORLD_W * 0.5, cy = WORLD_H * 0.30;
        ctx.save();
        ctx.translate(cx, cy);
        const halo = ctx.createRadialGradient(0, 0, 60, 0, 0, 260);
        halo.addColorStop(0, 'rgba(255,140,60,.24)');
        halo.addColorStop(0.45, 'rgba(180,60,200,.14)');
        halo.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = halo;
        ctx.beginPath(); ctx.arc(0, 0, 260, 0, TAU); ctx.fill();

        ctx.rotate(t * 0.12);
        ctx.scale(1, 0.30);
        for (let i = 0; i < 5; i++) {
          ctx.strokeStyle = `rgba(255,${150 - i * 18},${70 + i * 22},${0.30 - i * 0.045})`;
          ctx.lineWidth = 8 - i;
          ctx.beginPath(); ctx.arc(0, 0, 105 + i * 26, 0, TAU); ctx.stroke();
        }
        ctx.restore();

        ctx.fillStyle = '#02030a';
        ctx.beginPath(); ctx.arc(cx, cy, 74, 0, TAU); ctx.fill();
        ctx.strokeStyle = 'rgba(255,190,120,.5)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(cx, cy, 74, 0, TAU); ctx.stroke();
        break;
      }
    }
  }

  /**
   * Two passes, one per colour, with depth quantised into a handful of alpha
   * bands. Per-star `globalAlpha` and `fillStyle` writes meant two state
   * changes for every star on the field — the state changes cost more than the
   * pixels do.
   */
  drawStars(dt) {
    const ctx = this.ctx;
    const near = this.starNear || (this.starNear = []);
    const far = this.starFar || (this.starFar = []);
    near.length = 0; far.length = 0;

    for (const st of this.stars) {
      st.y += (14 + st.z * 90) * dt;
      if (st.y > WORLD_H) { st.y = -4; st.x = Math.random() * WORLD_W; }
      (st.z > 0.75 ? near : far).push(st);
    }

    for (const [list, colour] of [[far, '#6f86a8'], [near, '#bfe9ff']]) {
      if (!list.length) continue;
      ctx.fillStyle = colour;
      // four alpha bands rather than one per star, so the whole depth range
      // still reads without a state change per pixel
      for (let band = 0; band < 4; band++) {
        let opened = false;
        for (const st of list) {
          if (Math.min(3, (st.z * 4) | 0) !== band) continue;
          if (!opened) { ctx.globalAlpha = 0.25 + band * 0.22; opened = true; ctx.beginPath(); }
          ctx.rect(st.x, st.y, st.s, st.s * (1 + st.z * 2));
        }
        if (opened) ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Hard ceiling on particles — a screen full of booms must not spiral. */
  trimParticles() {
    const cap = this.q.parts;
    if (this.particles.length > cap) this.particles.splice(0, this.particles.length - cap);
  }

  drawParticles(dt) {
    this.trimParticles();
    const ctx = this.ctx;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.vx *= 0.94; p.vy *= 0.94;
      p.life -= dt;
      if (p.life <= 0) { this.particles.splice(i, 1); continue; }
      const a = p.life / p.max;
      ctx.globalAlpha = a;
      ctx.fillStyle = p.c;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * a + 0.4, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  drawRings(dt) {
    const ctx = this.ctx;
    const list = this.rings || [];
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i];
      r.t += dt;
      const k = r.t / r.max;
      if (k >= 1) { list.splice(i, 1); continue; }
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = r.c;
      ctx.lineWidth = 3 * (1 - k) + 0.5;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r0 + (r.r1 - r.r0) * k, 0, TAU);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  drawArcs(dt) {
    const ctx = this.ctx;
    const list = this.arcs || [];
    for (let i = list.length - 1; i >= 0; i--) {
      const a = list[i];
      a.t += dt;
      const k = a.t / a.max;
      if (k >= 1) { list.splice(i, 1); continue; }
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = a.c;
      ctx.lineWidth = 2.4;
      ctx.shadowBlur = 12; ctx.shadowColor = a.c;
      ctx.beginPath();
      ctx.moveTo(a.x1, a.y1);
      const steps = 4;
      for (let j = 1; j < steps; j++) {
        const t = j / steps;
        ctx.lineTo(a.x1 + (a.x2 - a.x1) * t + (Math.random() - 0.5) * 26,
          a.y1 + (a.y2 - a.y1) * t + (Math.random() - 0.5) * 26);
      }
      ctx.lineTo(a.x2, a.y2);
      ctx.stroke();
      ctx.shadowBlur = 0;
    }
    ctx.globalAlpha = 1;
  }

  /** Support auras, drawn under everything so they read as ground effects. */
  drawAuras(list) {
    const ctx = this.ctx;
    for (const e of list) {
      if (!e.au) continue;
      const col = ENEMY_COLOR[e.k] || '#4dffd0';
      const pulse = 0.9 + Math.sin(this.t * 2.4 + e.i) * 0.06;
      ctx.globalAlpha = 0.1;
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(e.x, e.y, e.au * pulse, 0, TAU); ctx.fill();
      ctx.globalAlpha = 0.35;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([9, 11]);
      ctx.lineDashOffset = -this.t * (e.k === 7 ? 22 : -22);
      ctx.beginPath(); ctx.arc(e.x, e.y, e.au * pulse, 0, TAU); ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
  }

  /** The Dawn Beacon's command radius, visible to every pilot it can support. */
  drawPlayerAuras(list) {
    const ctx = this.ctx;
    const beaconBit = LAST_LIGHT_PARTS.findIndex(x => x.id === 'beacon');
    for (const p of list) {
      if (!p.a || p.s !== 'lastlight' ||
          (!((p.ll || 0) & (1 << beaconBit)) && !(p.su > 0))) continue;
      const pulse = 1 + Math.sin(this.t * 2.1 + p.i) * 0.018;
      const r = LAST_LIGHT_BEACON_R * pulse;
      ctx.save();
      ctx.fillStyle = 'rgba(239,255,50,.035)';
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fill();
      ctx.strokeStyle = 'rgba(239,255,50,.42)'; ctx.lineWidth = 1.5;
      ctx.setLineDash([15, 11]); ctx.lineDashOffset = -this.t * 18;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.stroke();
      ctx.setLineDash([3, 15]); ctx.lineDashOffset = this.t * 11;
      ctx.globalAlpha = 0.45;
      ctx.beginPath(); ctx.arc(p.x, p.y, r - 9, 0, TAU); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 0.7;
      for (let i = 0; i < 8; i++) {
        const a = i * TAU / 8;
        ctx.beginPath();
        ctx.moveTo(p.x + Math.cos(a) * (r - 16), p.y + Math.sin(a) * (r - 16));
        ctx.lineTo(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r);
        ctx.stroke();
      }
      ctx.font = '600 9px Orbitron, sans-serif'; ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(239,255,50,.62)';
      ctx.fillText('DAWN BEACON', p.x, p.y - r + 14);
      ctx.restore();
    }
  }

  drawDeathMark(e) {
    const ctx = this.ctx;
    const r = e.r + (e.b ? 13 : 5) + 1.5 * Math.sin(this.t * 6);
    ctx.save();
    ctx.translate(e.x, e.y);
    ctx.shadowBlur = 0;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      ctx.rotate(Math.PI / 2);
      ctx.moveTo(r - 4, 0); ctx.lineTo(r + 5, 0);
      ctx.moveTo(r * Math.cos(0.36), -r * Math.sin(0.36));
      ctx.arc(0, 0, r, -0.36, 0.36);
    }
    ctx.lineWidth = 4; ctx.strokeStyle = '#361b10'; ctx.stroke();
    ctx.lineWidth = 2; ctx.strokeStyle = '#ffdb63'; ctx.stroke();
    ctx.restore();
  }

  drawRailShard([x, y, , , vx, vy]) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(vy, vx));
    ctx.fillStyle = '#ffcf45';
    tracePoly(ctx, [[-24, 0], [-3, -4], [8, 0], [-3, 4]]);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillRect(-10, -1, 15, 2);
    ctx.restore();
  }

  drawPickups(list) {
    const ctx = this.ctx;
    for (const [x, y, k] of list) {
      const col = k === 0 ? '#ffb020' : k === 1 ? '#8cff4d' : '#ff4dd8';
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(this.t * 2.5);
      ctx.shadowBlur = 16; ctx.shadowColor = col;
      ctx.strokeStyle = col; ctx.lineWidth = 2;
      ctx.beginPath();
      if (k === 1) { ctx.moveTo(-7, 0); ctx.lineTo(7, 0); ctx.moveTo(0, -7); ctx.lineTo(0, 7); }
      else { ctx.moveTo(0, -8); ctx.lineTo(7, 0); ctx.lineTo(0, 8); ctx.lineTo(-7, 0); ctx.closePath(); }
      ctx.stroke();
      ctx.restore();
    }
    ctx.shadowBlur = 0;
  }

  drawMissile([x, y, , c, vx, vy]) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(vy, vx));
    ctx.fillStyle = '#ffb454';
    tracePoly(ctx, [[-5, -2], [-19 - 3 * Math.sin(this.t * 44), 0], [-5, 2]]);
    ctx.fill();
    ctx.fillStyle = COLORS[c] || '#3df5ff';
    tracePoly(ctx, [[-8, -6], [2, -3], [9, 0], [2, 3], [-8, 6], [-5, 0]]);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillRect(-5, -1.5, 10, 3);
    ctx.restore();
  }

  drawBullets(s) {
    const ctx = this.ctx;
    // Every shadowBlur'd fill is its own blur pass, and a busy sector has
    // hundreds of bullets — so set the glow once per colour and lay all of
    // that colour's rounds down in a single path, then draw the white cores
    // with the shadow off entirely. Visually identical, a fraction of the work.
    if (s.pb.length) {
      const byCol = new Map();
      for (const b of s.pb) {
        if (b[6] === 2) { this.drawRailShard(b); continue; }
        if (b[6] === 1) { this.drawMissile(b); continue; }
        const c = b[3] | 0;
        (byCol.get(c) || byCol.set(c, []).get(c)).push(b);
      }
      for (const [c, list] of byCol) {
        const col = COLORS[c] || '#3df5ff';
        ctx.shadowBlur = 12; ctx.shadowColor = col;
        ctx.fillStyle = col;
        ctx.beginPath();
        for (const [x, y, r] of list) {
          ctx.moveTo(x + r * 0.62, y);
          ctx.ellipse(x, y, r * 0.62, r * 1.7, 0, 0, TAU);
        }
        ctx.fill();
      }
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      for (const [x, y, r, , , , kind] of s.pb) {
        if (kind) continue;
        ctx.moveTo(x + r * 0.26, y);
        ctx.ellipse(x, y, r * 0.26, r * 0.9, 0, 0, TAU);
      }
      ctx.fill();
    }
    const plain = [];
    for (const [x, y, r, , , k, tx, ty, blast] of s.eb) {
      if (k === 1) {            // artillery shell
        // the marked ground is the real threat — draw it first, and hard
        if (tx !== undefined) {
          const dist = Math.hypot(tx - x, ty - y);
          const close = 1 - Math.min(1, dist / 420);
          const pulse = 0.5 + 0.5 * Math.sin(this.t * (7 + close * 14));
          ctx.save();
          ctx.globalAlpha = 0.16 + close * 0.24;
          ctx.fillStyle = '#ff7043';
          ctx.beginPath(); ctx.arc(tx, ty, blast, 0, TAU); ctx.fill();
          ctx.globalAlpha = 0.45 + close * 0.45;
          ctx.strokeStyle = '#ff9f43';
          ctx.lineWidth = 2 + close * 2;
          ctx.setLineDash([10, 8]);
          ctx.lineDashOffset = -this.t * 40;
          ctx.beginPath(); ctx.arc(tx, ty, blast, 0, TAU); ctx.stroke();
          ctx.setLineDash([]);
          // inner ring closes in as the shell falls
          ctx.globalAlpha = 0.5 + close * 0.5;
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(tx, ty, blast * (1 - close) * pulse + 6, 0, TAU); ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(tx - 12, ty); ctx.lineTo(tx + 12, ty);
          ctx.moveTo(tx, ty - 12); ctx.lineTo(tx, ty + 12);
          ctx.stroke();
          ctx.restore();
        }
        ctx.shadowBlur = 18; ctx.shadowColor = '#ff7043';
        ctx.strokeStyle = '#ff7043'; ctx.lineWidth = 3;
        ctx.fillStyle = 'rgba(60,12,0,.8)';
        ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#ffd9c2';
        ctx.beginPath(); ctx.arc(x, y, r * 0.34, 0, TAU); ctx.fill();
      } else if (k === 2) {     // mine
        const pulse = 0.75 + Math.sin(this.t * 12) * 0.25;
        ctx.shadowBlur = 16; ctx.shadowColor = '#ff9f43';
        ctx.strokeStyle = '#ff9f43'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke();
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * TAU + this.t;
          ctx.beginPath();
          ctx.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
          ctx.lineTo(x + Math.cos(a) * (r + 6), y + Math.sin(a) * (r + 6));
          ctx.stroke();
        }
        ctx.fillStyle = `rgba(255,80,40,${pulse})`;
        ctx.beginPath(); ctx.arc(x, y, r * 0.42, 0, TAU); ctx.fill();
      } else if (k === 4) {     // Sorcerer orb
        ctx.shadowBlur = 10; ctx.shadowColor = '#c15aff';
        ctx.strokeStyle = '#e3a2ff'; ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke();
        ctx.fillStyle = '#fff1ff';
        ctx.beginPath(); ctx.arc(x, y, r * (.4 + .09 * Math.sin(this.t * 12)), 0, TAU); ctx.fill();
      } else if (k === 3) {     // sabotage bolt
        ctx.shadowBlur = 16; ctx.shadowColor = '#a86bff';
        ctx.strokeStyle = '#a86bff'; ctx.lineWidth = 2.4;
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * TAU + this.t * 3;
          const px = x + Math.cos(a) * r, py = y + Math.sin(a) * r;
          i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
        }
        ctx.closePath(); ctx.stroke();
      } else plain.push([x, y, r]);      // batched below — see drawBullets
    }

    // the ordinary rounds are the bulk of what is on screen, so they get one
    // blur pass between the lot of them rather than one each
    if (plain.length) {
      ctx.shadowBlur = 14; ctx.shadowColor = '#ff3860';
      ctx.fillStyle = '#ff3860';
      ctx.beginPath();
      for (const [x, y, r] of plain) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); }
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ffd0d8';
      ctx.beginPath();
      for (const [x, y, r] of plain) { ctx.moveTo(x + r * 0.42, y); ctx.arc(x, y, r * 0.42, 0, TAU); }
      ctx.fill();
    }
    ctx.shadowBlur = 0;
  }

  drawEnemies(list) {
    const ctx = this.ctx;
    for (const e of list) {
      if (e.b) { this.drawBoss(e); continue; }
      const col = e.f ? '#ffffff' : ENEMY_COLOR[e.k] || '#ff5a5a';
      const shiver = e.sn && this.shockT > 0 && !this.calm ? Math.sin(this.t * 70 + e.i) * 1.8 : 0;
      ctx.save();
      ctx.translate(e.x + shiver, e.y);
      ctx.rotate(e.st && e.k !== 13 ? Math.PI : 0);
      ctx.shadowBlur = 14; ctx.shadowColor = col;
      ctx.strokeStyle = col; ctx.lineWidth = 2.4;
      ctx.fillStyle = 'rgba(0,0,0,.55)';
      const r = e.r;
      ctx.beginPath();
      switch (e.k) {
        case 0: // grunt — diamond with side fins
          ctx.moveTo(0, -r); ctx.lineTo(r * .8, 0); ctx.lineTo(0, r); ctx.lineTo(-r * .8, 0); ctx.closePath();
          break;
        case 1: // weaver — swept wings
          ctx.moveTo(0, -r * .5); ctx.lineTo(r, -r); ctx.lineTo(r * .5, r * .4);
          ctx.lineTo(0, r); ctx.lineTo(-r * .5, r * .4); ctx.lineTo(-r, -r); ctx.closePath();
          break;
        case 2: // tank — octagon
          for (let i = 0; i < 8; i++) {
            const a = (i / 8) * TAU + Math.PI / 8;
            const px = Math.cos(a) * r, py = Math.sin(a) * r;
            i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
          }
          ctx.closePath();
          break;
        case 3: // shooter — hex with barrel
          for (let i = 0; i < 6; i++) {
            const a = (i / 6) * TAU;
            const px = Math.cos(a) * r, py = Math.sin(a) * r * .9;
            i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
          }
          ctx.closePath();
          break;
        case 4: { // elite — star
          for (let i = 0; i < 10; i++) {
            const a = (i / 10) * TAU - Math.PI / 2;
            const rr = i % 2 ? r * .5 : r;
            const px = Math.cos(a) * rr, py = Math.sin(a) * rr;
            i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
          }
          ctx.closePath();
          break;
        }
        case 7: // warder — a shell around a core, wings folded forward
          ctx.moveTo(0, -r);
          ctx.quadraticCurveTo(r * 1.05, -r * .4, r * .6, r * .75);
          ctx.lineTo(-r * .6, r * .75);
          ctx.quadraticCurveTo(-r * 1.05, -r * .4, 0, -r);
          ctx.closePath();
          break;
        case 8: // cantor — tuning-fork antennae
          ctx.moveTo(0, -r * .2); ctx.lineTo(r * .75, -r);
          ctx.lineTo(r * .5, r * .8); ctx.lineTo(0, r * .35);
          ctx.lineTo(-r * .5, r * .8); ctx.lineTo(-r * .75, -r);
          ctx.closePath();
          break;
        case 9: // bastion — a squat gun platform
          ctx.rect(-r, -r * .55, r * 2, r * 1.1);
          ctx.moveTo(-r * .3, r * .55); ctx.lineTo(-r * .3, r * 1.05);
          ctx.lineTo(r * .3, r * 1.05); ctx.lineTo(r * .3, r * .55);
          break;
        case 10: // praetorian — a bladed shield
          ctx.moveTo(0, -r);
          ctx.lineTo(r * .8, -r * .35); ctx.lineTo(r * .55, r * .6);
          ctx.lineTo(0, r); ctx.lineTo(-r * .55, r * .6);
          ctx.lineTo(-r * .8, -r * .35);
          ctx.closePath();
          break;
        case 11: // splitter — two hull halves under tension
          ctx.moveTo(-r * .12, -r); ctx.lineTo(-r, -r * .25);
          ctx.lineTo(-r * .7, r * .75); ctx.lineTo(-r * .15, r * .3); ctx.closePath();
          ctx.moveTo(r * .12, -r); ctx.lineTo(r, -r * .25);
          ctx.lineTo(r * .7, r * .75); ctx.lineTo(r * .15, r * .3); ctx.closePath();
          break;
        case 12: // mine layer — broad rack with a central launch bay
          ctx.moveTo(0, -r * .7); ctx.lineTo(r, -r * .2);
          ctx.lineTo(r * .75, r * .65); ctx.lineTo(0, r);
          ctx.lineTo(-r * .75, r * .65); ctx.lineTo(-r, -r * .2); ctx.closePath();
          break;
        case 13: // Mauler — armored shoulders and two forward tusks
          ctx.moveTo(0, -r * .8);
          for (const side of [1, -1]) {
            ctx.lineTo(side * r * .72, -r * .68);
            ctx.lineTo(side * r, r * .12);
            ctx.lineTo(side * r * .56, r);
            ctx.lineTo(side * r * .42, r * .4);
            ctx.lineTo(0, r * .62);
            ctx.closePath();
            ctx.moveTo(0, -r * .8);
          }
          break;
        case 14: // Repeater — paired barrels and swept fins
          ctx.moveTo(0, -r);
          for (const side of [1, -1]) {
            ctx.lineTo(side * r, r * .42); ctx.lineTo(side * r * .5, r * .3);
            ctx.lineTo(side * r * .45, r); ctx.lineTo(side * r * .14, r);
            ctx.lineTo(0, r * .16); ctx.closePath(); ctx.moveTo(0, -r);
          }
          break;
        case 15: // Sorcerer — hollow crescent around a casting orb
          ctx.arc(0, 0, r, -.15 * Math.PI, 1.15 * Math.PI);
          ctx.arc(0, -r * .45, r * .62, Math.PI, 0, true); ctx.closePath();
          ctx.moveTo(r * .28, -r * .44); ctx.arc(0, -r * .44, r * .28, 0, TAU);
          break;
        default: // minion
          ctx.moveTo(0, r); ctx.lineTo(r * .8, -r * .7); ctx.lineTo(-r * .8, -r * .7); ctx.closePath();
      }
      ctx.fill(); ctx.stroke();

      // praetorians get a second inner outline so they read as elite
      if (e.k === 10) {
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(0, -r * .55); ctx.lineTo(r * .42, -r * .18);
        ctx.lineTo(0, r * .5); ctx.lineTo(-r * .42, -r * .18);
        ctx.closePath(); ctx.stroke();
      }
      if (e.k === 12) {
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(0, r * .18, r * .38, 0, TAU); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-r * .68, 0); ctx.lineTo(r * .68, 0); ctx.stroke();
      }

      if (e.k === 13) {
        ctx.beginPath();
        for (const side of [-1, 1]) {
          ctx.moveTo(side * r * .34, -r * .57);
          ctx.lineTo(side * r * .58, -r * .13);
          ctx.lineTo(side * r * .49, r * .18);
        }
        ctx.stroke();
      }
      // core eye
      ctx.shadowBlur = 8;
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(0, e.k === 4 ? 0 : r * .05, Math.max(2, r * .18), 0, TAU); ctx.fill();
      ctx.restore();

      // a captured escort in tow — worth prioritising
      if (e.cp) {
        const a = this.t * 1.6;
        const cx = e.x + Math.cos(a) * (r + 22);
        const cy = e.y + Math.sin(a) * (r + 22) * 0.6;
        ctx.strokeStyle = `rgba(61,245,255,${0.35 + 0.25 * Math.sin(this.t * 5)})`;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(e.x, e.y); ctx.lineTo(cx, cy); ctx.stroke();
        ctx.setLineDash([]);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(0.6, 0.6);
        ctx.globalAlpha = 0.85;
        this.drawHull('escort', '#3df5ff');
        ctx.restore();
        ctx.shadowBlur = 0;
        ctx.globalAlpha = 1;
        ctx.font = '600 9px Orbitron, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(61,245,255,.8)';
        ctx.fillText('CAPTIVE', e.x, e.y - r - 16);
      }

      if (e.bo) {
        const pulse = 0.65 + 0.35 * Math.sin(this.t * 7);
        ctx.save();
        ctx.translate(e.x, e.y);
        ctx.rotate(this.t * 0.45);
        ctx.strokeStyle = `rgba(255,210,61,${pulse})`;
        ctx.lineWidth = 2;
        ctx.shadowBlur = 16; ctx.shadowColor = '#ffd23d';
        ctx.setLineDash([8, 5]);
        ctx.strokeRect(-r - 11, -r - 11, (r + 11) * 2, (r + 11) * 2);
        ctx.setLineDash([]);
        ctx.restore();
        ctx.font = '600 9px Orbitron, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#ffd23d';
        ctx.fillText('BOUNTY', e.x, e.y - r - 20);
      }

      // status riders
      if (e.bp) {   // burning
        for (let i = 0; i < 2; i++) {
          const a = this.t * 6 + i * 3 + e.i;
          this.particles.push({
            x: e.x + Math.cos(a) * r * 0.6, y: e.y + Math.sin(a) * r * 0.6,
            vx: (Math.random() - 0.5) * 20, vy: -40 - Math.random() * 30,
            life: 0.3, max: 0.3, c: '#ff9f43', r: 2,
          });
        }
      }
      if (e.sn) {   // stunned — a ring of orbiting sparks
        ctx.strokeStyle = '#ffe14d'; ctx.lineWidth = 2;
        for (let i = 0; i < 3; i++) {
          const a = this.t * 7 + (i * TAU) / 3;
          ctx.beginPath();
          ctx.arc(e.x + Math.cos(a) * (r + 10), e.y + Math.sin(a) * (r + 10) * 0.5, 2.5, 0, TAU);
          ctx.stroke();
        }
      }
      if (e.sl) {   // slowed — dragging a tar trail
        ctx.strokeStyle = 'rgba(140,90,200,.7)'; ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(e.x, e.y, r + 4, this.t % TAU, (this.t % TAU) + 2.2);
        ctx.stroke();
      }

      // being propped up by a support enemy
      if (e.sd) {
        ctx.strokeStyle = `rgba(77,255,208,${0.4 + 0.2 * Math.sin(this.t * 5 + e.i)})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(e.x, e.y, r + 6, 0, TAU); ctx.stroke();
      }
      if (e.bu) {
        ctx.strokeStyle = `rgba(180,255,77,${0.35 + 0.2 * Math.sin(this.t * 7 + e.i)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let i = 0; i < 3; i++) {
          const a = this.t * 3 + (i * TAU) / 3;
          ctx.moveTo(e.x + Math.cos(a) * (r + 9), e.y + Math.sin(a) * (r + 9));
          ctx.lineTo(e.x + Math.cos(a) * (r + 15), e.y + Math.sin(a) * (r + 15));
        }
        ctx.stroke();
      }

      // hp bar for chunky enemies
      if (e.m > 4 && e.h < e.m) {
        ctx.fillStyle = 'rgba(0,0,0,.6)';
        ctx.fillRect(e.x - r, e.y - r - 9, r * 2, 4);
        ctx.fillStyle = col;
        ctx.fillRect(e.x - r, e.y - r - 9, r * 2 * (e.h / e.m), 4);
      }
    }
    ctx.shadowBlur = 0;
  }

  drawBoss(e) {
    const ctx = this.ctx;
    const base = BOSS_COLOR[e.bt] || '#ff2fa0';
    const col = e.f ? '#ffffff' : base;
    ctx.save();
    ctx.translate(e.x, e.y);
    if (e.cl) ctx.globalAlpha = 0.22;          // cloaked
    ctx.shadowBlur = 26; ctx.shadowColor = col;

    // rotating outer ring
    ctx.save();
    ctx.rotate(e.sp);
    ctx.strokeStyle = col; ctx.globalAlpha *= 0.55; ctx.lineWidth = 3;
    const segs = e.bt === 'emperor' ? 8 : 6;
    for (let i = 0; i < segs; i++) {
      ctx.beginPath();
      ctx.arc(0, 0, e.r * 1.35, (i / segs) * TAU, (i / segs) * TAU + 0.55);
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = col; ctx.lineWidth = 3.5;
    ctx.fillStyle = 'rgba(14,4,20,.78)';
    ctx.beginPath();

    if (e.bt === 'preator') {
      // a broad armoured wedge — reads as a battering ram
      ctx.moveTo(0, e.r);
      ctx.lineTo(e.r * 0.95, e.r * 0.1);
      ctx.lineTo(e.r * 0.62, -e.r * 0.78);
      ctx.lineTo(-e.r * 0.62, -e.r * 0.78);
      ctx.lineTo(-e.r * 0.95, e.r * 0.1);
      ctx.closePath();
    } else if (e.bt === 'vizier') {
      // an eight-pointed sigil, always turning
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TAU + e.sp * 0.4;
        const rr = e.r * (i % 2 ? 0.52 : 1);
        const px = Math.cos(a) * rr, py = Math.sin(a) * rr;
        i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      }
      ctx.closePath();
    } else if (e.bt === 'emperor') {
      // a crown
      const pts = 5;
      ctx.moveTo(-e.r, e.r * 0.55);
      for (let i = 0; i <= pts; i++) {
        const x = -e.r + (i * 2 * e.r) / pts;
        ctx.lineTo(x - e.r / pts / 2, -e.r * (i % 2 ? 0.35 : 1));
        ctx.lineTo(x, e.r * 0.1);
      }
      ctx.lineTo(e.r, e.r * 0.55);
      ctx.closePath();
    } else {
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * TAU - Math.PI / 2;
        const rr = e.r * (i % 2 ? 0.72 : 1);
        const px = Math.cos(a) * rr, py = Math.sin(a) * rr;
        i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      }
      ctx.closePath();
    }
    ctx.fill(); ctx.stroke();

    // pulsing core
    const pulse = 0.7 + Math.sin(this.t * 6) * 0.25;
    ctx.fillStyle = '#ffe9f7';
    ctx.beginPath(); ctx.arc(0, 0, e.r * 0.3 * pulse, 0, TAU); ctx.fill();
    ctx.restore();
    ctx.shadowBlur = 0;
  }

  /** One health bar for the encounter, fed from the snapshot, not the entity. */
  drawBossBar(hb) {
    const ctx = this.ctx;
    const w = WORLD_W - 260;
    const col = hb.iv === 1 ? '#7d90a8' : hb.iv === 2 ? '#ffb020'
      : hb.as ? '#ffd23d' : '#ff2fa0';
    ctx.fillStyle = 'rgba(0,0,0,.65)';
    ctx.fillRect(130, 26, w, 14);
    ctx.fillStyle = col;
    ctx.shadowBlur = 14; ctx.shadowColor = col;
    ctx.fillRect(130, 26, w * Math.max(0, Math.min(1, hb.h / hb.m)), 14);
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255,47,160,.6)'; ctx.lineWidth = 1;
    ctx.strokeRect(130, 26, w, 14);
    ctx.font = '600 12px Orbitron, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = hb.as ? '#ffe9a8' : '#ffd0f0';
    ctx.fillText(hb.n, WORLD_W / 2, 22);
    // twin encounters get a divider so the pooled bar reads as two hulls
    if (hb.k > 1) {
      ctx.strokeStyle = 'rgba(2,4,10,.8)'; ctx.lineWidth = 2;
      for (let i = 1; i < hb.k; i++) {
        const x = 130 + (w * i) / hb.k;
        ctx.beginPath(); ctx.moveTo(x, 26); ctx.lineTo(x, 40); ctx.stroke();
      }
    }
    if (hb.iv) {
      ctx.font = '600 10px Orbitron, sans-serif';
      ctx.fillStyle = col;
      ctx.fillText(hb.iv === 1 ? 'IMPERVIOUS — BREAK THE GUARD' : 'SHIELDED', WORLD_W / 2, 54);
    }
  }

  /** Clip subsequent drawing to a hull outline — used for damage mottling. */
  clipHull(shipId) {
    const h = HULLS[shipId] || HULLS.scout;
    const ctx = this.ctx;
    if (h.scale) ctx.scale(h.scale, h.scale);   // match drawHull, or the
    ctx.beginPath();                            // scarring lands off the hull
    h.body.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    if (h.pods) {
      for (const pod of h.pods) {
        for (const s of [1, -1]) {
          pod.forEach(([x, y], i) => (i ? ctx.lineTo(x * s, y) : ctx.moveTo(x * s, y)));
          ctx.closePath();
        }
      }
    }
    ctx.clip();
  }

  drawFlightArmor(dashBoost, style = suitStyle('Mk-38')) {
    const ctx = this.ctx;
    const plate = (color, points) => {
      ctx.fillStyle = color;
      tracePoly(ctx, points);
      ctx.fill();
    };
    const { color, highlight, shade } = style;
    const dark = '#170f22';
    const jet = 8 + 2 * Math.sin(this.t * 36) + dashBoost;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.shadowColor = color;
    ctx.shadowBlur = 9;
    plate(dark, HULLS.mecha.body);
    ctx.stroke();
    ctx.shadowBlur = 0;
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.scale(side, 1);
      // Boot jets and smaller steering jets on the gauntlets.
      plate(color, [[2,18],[8,18],[5,19 + jet]]);
      plate('#fff4cb', [[3,18],[7,18],[5,19 + jet * .65]]);
      plate('#69f6ff', [[12,7],[16,7],[15,8 + jet * .5]]);
      // Shoulder cap, gauntlet, thigh and split greave.
      plate(color, [[6,-12],[11,-14],[14,-9],[12,-6],[8,-7]]);
      plate(highlight, [[6,-12],[11,-14],[13,-10],[10,-11]]);
      plate(color, [[10,-2],[14,-4],[17,1],[16,6],[12,6],[10,2]]);
      plate(highlight, [[11,-2],[14,-3],[16,0],[12,1]]);
      plate(shade, [[1,4],[6,3],[8,9],[3,10]]);
      plate(color, [[3,11],[8,10],[8,17],[3,17]]);
      plate(highlight, [[3,11],[8,10],[7,13],[4,13]]);
      ctx.restore();
    }
    // Plated breastplate with a bright chevron, beneath a wraparound visor.
    plate(shade, [[-6,-2],[6,-2],[5,4],[0,6],[-5,4]]);
    plate(color, [[-9,-9],[0,-7],[9,-9],[7,-3],[0,2],[-7,-3]]);
    plate('#fff2cf', [[-7,-7],[0,-4],[7,-7],[5,-4],[0,-1],[-5,-4]]);
    plate(color, [[-6,-17],[-4,-21],[4,-21],[6,-17],[5,-12],[0,-9],[-5,-12]]);
    plate(highlight, [[-5,-18],[-3,-21],[4,-21],[1,-19]]);
    plate(dark, [[-6,-17],[6,-17],[5,-13],[0,-11],[-5,-13]]);
    plate('#85fcff', [[-5,-16],[5,-16],[4,-14],[0,-13],[-4,-14]]);
    ctx.restore();
  }

  /** Draw one hull at the current transform origin. */
  drawHull(shipId, col, dashBoost = 0) {
    const ctx = this.ctx;
    if (shipId === 'reliquary') col = '#a86bff';
    if (shipId === 'mecha') { this.drawFlightArmor(dashBoost); return; }
    if (shipId === 'lastlight') { this.drawLastLight(null, '#efff32', dashBoost); return; }
    const h = HULLS[shipId] || HULLS.scout;
    if (h.scale) { ctx.save(); ctx.scale(h.scale, h.scale); }

    // Engine flame — but not everything in here has an engine. A golem is a
    // lump of reanimated wreckage that walks, and destructuring a flame it does
    // not have threw on the first frame one existed: the render loop died while
    // the sim carried on, so the picture froze with the music still playing.
    if (h.flame) {
      const [fx0, fy, fx1] = h.flame;
      const fl = 12 + Math.sin(this.t * 30) * 5 + dashBoost;
      ctx.shadowBlur = 18; ctx.shadowColor = col;
      ctx.strokeStyle = col; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(fx0, fy); ctx.lineTo(0, fy + fl); ctx.lineTo(fx1, fy);
      ctx.stroke();
    }

    ctx.strokeStyle = col;
    ctx.shadowColor = col;
    ctx.lineWidth = 2.6;
    ctx.fillStyle = 'rgba(4,10,22,.88)';

    // outrigger pods, mirrored
    if (h.pods) {
      for (const pod of h.pods) {
        for (const s of [1, -1]) {
          tracePoly(ctx, pod.map(([x, y]) => [x * s, y]));
          ctx.fill(); ctx.stroke();
        }
      }
    }

    tracePoly(ctx, h.body);
    ctx.fill(); ctx.stroke();

    ctx.lineWidth = 1.4;
    ctx.globalAlpha *= 0.75;
    for (const seg of h.detail || []) {
      ctx.beginPath();
      seg.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    }
    ctx.globalAlpha /= 0.75;

    ctx.fillStyle = col;
    ctx.beginPath(); ctx.arc(0, -4, 3.2, 0, TAU); ctx.fill();
    if (h.scale) ctx.restore();
  }

  /** The Last Light is assembled from the same nine sockets used by collision. */
  drawLastLight(p, col = '#efff32', dashBoost = 0) {
    const ctx = this.ctx;
    const mask = p ? (p.ll ?? 0) : (1 << LAST_LIGHT_PARTS.length) - 1;
    const desync = p?.ld ?? 0;
    const sunrise = (p?.su ?? 0) > 0;
    const damageHud = !!p?.lh;
    const present = i => !!(mask & (1 << i));
    const visible = i => present(i) || sunrise || !!(desync & (1 << i)) || damageHud;
    const partIndex = id => LAST_LIGHT_PARTS.findIndex(x => x.id === id);

    // Draw one attached plate in its current state. Destroyed pieces disappear;
    // Paradox and Sunrise pieces retain the same joins but become dashed light.
    const module = (id, draw) => {
      const i = partIndex(id);
      if (i < 0 || !visible(i)) return;
      ctx.save();
      const phased = !present(i);
      const destroyed = damageHud && phased && !sunrise && !(desync & (1 << i));
      if (destroyed) {
        ctx.strokeStyle = '#ff3b2f'; ctx.shadowColor = '#ff3b2f';
        ctx.fillStyle = 'rgba(255,59,47,.055)';
      }
      ctx.globalAlpha *= destroyed ? 0.72 : phased
        ? (sunrise ? 0.34 : 0.16 + 0.12 * Math.abs(Math.sin(this.t * 15 + i))) : 1;
      if (phased) ctx.setLineDash([3, 3]);
      draw(i);
      ctx.restore();
    };

    ctx.save();
    ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = 13;
    ctx.fillStyle = 'rgba(5,8,14,.9)'; ctx.lineWidth = 2.25;

    // Broad Crown deck. Each half belongs to its turret and meets the permanent
    // keel at the centre, so the complete bow reads as one piece of armour.
    const turretAim = (id, fallback) => {
      const i = id === 'turretL' ? 0 : 1;
      return Number.isFinite(p?.ta?.[i]) ? p.ta[i] : fallback;
    };
    const crownMount = (x, aim) => {
      ctx.beginPath(); ctx.arc(x, -32, 8, 0, TAU); ctx.fill(); ctx.stroke();
      ctx.save(); ctx.translate(x, -32); ctx.rotate(aim + Math.PI / 2);
      ctx.fillStyle = 'rgba(239,255,50,.14)';
      tracePoly(ctx, [[-4, 1], [-3, -14], [0, -18], [3, -14], [4, 1]]);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(0, -15, 1.6, 0, TAU); ctx.fill();
      ctx.restore(); ctx.fillStyle = 'rgba(5,8,14,.9)';
    };
    module('turretL', () => {
      tracePoly(ctx, [[-2, -43], [-29, -43], [-45, -38], [-50, -31], [-50, -23], [-2, -23]]);
      ctx.fill(); ctx.stroke();
      crownMount(-29, turretAim('turretL', -Math.PI / 2));
    });
    module('turretR', () => {
      tracePoly(ctx, [[2, -43], [29, -43], [45, -38], [50, -31], [50, -23], [2, -23]]);
      ctx.fill(); ctx.stroke();
      crownMount(29, turretAim('turretR', -Math.PI / 2));
    });

    // Seraph flight wings overlap the citadel at their roots and kick outward
    // into the tall angular plates from the sketch.
    module('wingL', () => {
      tracePoly(ctx, [[-15, 2], [-29, 17], [-42, 7], [-55, 18], [-55, 52], [-47, 47], [-18, 25]]);
      ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-29, 17); ctx.lineTo(-47, 39); ctx.moveTo(-42, 7); ctx.lineTo(-42, 35); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-37, 16); ctx.lineTo(-45, 23); ctx.lineTo(-36, 24); ctx.closePath(); ctx.stroke();
    });
    module('wingR', () => {
      tracePoly(ctx, [[15, 2], [29, 17], [42, 7], [55, 18], [55, 52], [47, 47], [18, 25]]);
      ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(29, 17); ctx.lineTo(47, 39); ctx.moveTo(42, 7); ctx.lineTo(42, 35); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(37, 16); ctx.lineTo(45, 23); ctx.lineTo(36, 24); ctx.closePath(); ctx.stroke();
    });

    // The auxiliary engines grow directly from the aft edge of the citadel.
    for (const [id, side] of [['engineL', -1], ['engineR', 1]]) module(id, i => {
      const x = side * 12;
      tracePoly(ctx, [[x - 7, 24], [x + 7, 24], [x + 8, 34], [x, 49], [x - 8, 34]]);
      ctx.fill(); ctx.stroke();
      const flame = 8 + Math.sin(this.t * 28 + i) * 3 + dashBoost * 0.45;
      ctx.beginPath(); ctx.moveTo(x - 4, 39); ctx.lineTo(x, 49 + flame); ctx.lineTo(x + 4, 39); ctx.stroke();
    });

    // One-hull core: a small central citadel and a permanent keel are all that
    // remain when the phased majesty has been stripped away.
    tracePoly(ctx, [[-4, -28], [4, -28], [4, -7], [18, -2], [18, 25], [10, 30],
      [-10, 30], [-18, 25], [-18, -2], [-4, -7]]);
    ctx.fill(); ctx.lineWidth = 2.6; ctx.stroke();
    ctx.lineWidth = 1.25; ctx.globalAlpha *= 0.62;
    ctx.beginPath(); ctx.moveTo(-13, 23); ctx.lineTo(13, 23); ctx.moveTo(-4, -7); ctx.lineTo(4, -7); ctx.stroke();
    ctx.globalAlpha /= 0.62;

    // Noon Lens is sunk into the keel instead of floating above it.
    module('lens', () => {
      tracePoly(ctx, [[0, -38], [6, -29], [4, -20], [0, -16], [-4, -20], [-6, -29]]);
      ctx.fill(); ctx.lineWidth = 2.2; ctx.stroke();
      ctx.fillStyle = col; ctx.beginPath(); ctx.ellipse(0, -28, 2.5, 6, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = 'rgba(5,8,14,.9)';
    });

    // Dawn Beacon is the broad bridge window in the heart of the ship.
    module('beacon', () => {
      ctx.beginPath(); ctx.ellipse(0, 9, 12, 8, 0, 0, TAU); ctx.fill(); ctx.lineWidth = 2.2; ctx.stroke();
      ctx.globalAlpha *= 0.55;
      ctx.beginPath(); ctx.ellipse(0, 9, 7, 4, 0, 0, TAU); ctx.stroke();
      ctx.globalAlpha /= 0.55;
    });

    // Solar Mantle is plating, not another satellite: it traces and binds the
    // citadel's shoulders and wing roots.
    module('mantle', () => {
      ctx.lineWidth = 1.7; ctx.globalAlpha *= 0.72;
      ctx.beginPath(); ctx.moveTo(-18, -1); ctx.lineTo(-25, 6); ctx.lineTo(-31, 15);
      ctx.moveTo(18, -1); ctx.lineTo(25, 6); ctx.lineTo(31, 15); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 8, 23, Math.PI * 1.08, Math.PI * 1.92); ctx.stroke();
      ctx.globalAlpha /= 0.72;
    });

    // The core still has one miserable main exhaust even without Halo Drive.
    ctx.lineWidth = 1.7;
    ctx.beginPath(); ctx.moveTo(-4, 29); ctx.lineTo(0, 39 + Math.sin(this.t * 26) * 2 + dashBoost * 0.25);
    ctx.lineTo(4, 29); ctx.stroke();
    ctx.fillStyle = col; ctx.beginPath(); ctx.arc(0, -3, 2.7, 0, TAU); ctx.fill();

    if (sunrise) {
      ctx.globalAlpha = 0.2 + 0.08 * Math.sin(this.t * 11);
      ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(0, 3, 68, 0, TAU); ctx.stroke();
    }
    ctx.restore();
  }

  /** Solar Mantle shell. It is larger than the flagship, so a Scout-sized ring disappears inside it. */
  drawLastLightShield(p) {
    if (!(p?.lm > 0)) return;
    const ctx = this.ctx;
    const pulse = 0.5 + 0.5 * Math.sin(this.t * 4.5);
    ctx.save();
    ctx.fillStyle = `rgba(255,249,145,${0.045 + pulse * 0.025})`;
    ctx.strokeStyle = `rgba(255,252,174,${0.48 + pulse * 0.22})`;
    ctx.shadowColor = '#efff32'; ctx.shadowBlur = 14; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(0, 2, 66, 67, 0, 0, TAU); ctx.fill(); ctx.stroke();
    ctx.globalAlpha = 0.34; ctx.lineWidth = 1;
    for (let i = 0; i < 6; i++) {
      const a = this.t * 0.18 + i * TAU / 6;
      ctx.beginPath(); ctx.ellipse(0, 2, 66, 67, 0, a, a + 0.42); ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * The Gaggle: every remaining hull point is a live pilot, drawn as its own
   * little fighter in a V. Losing hull visibly thins the formation, which is
   * the whole read on how the ship is doing.
   */
  drawSquadron(p, col) {
    const ctx = this.ctx;
    const n = Math.max(0, p.h);
    // lead bird first, then alternating wings stepping back and out
    for (let i = 0; i < n; i++) {
      const rank = Math.ceil(i / 2);
      const side = i === 0 ? 0 : (i % 2 === 0 ? 1 : -1);
      const bob = Math.sin(this.t * 6 + i * 0.9) * 1.6;
      ctx.save();
      // SQUAD_STEP mirrors server/ships.js — the hitbox and the muzzles are
      // computed from the same numbers, so these must not drift
      ctx.translate(side * rank * SQUAD_STEP_X, rank * SQUAD_STEP_Y + bob);
      const k = ladScale();
      ctx.scale(k, k);
      if (i === 0) { ctx.shadowBlur = 12; ctx.shadowColor = col; }
      this.drawHull('gaggle', col, p.d ? 14 : 0);
      ctx.restore();
    }
    ctx.shadowBlur = 0;
  }

  drawSuit(style, dashBoost = 0) {
    const scale = style.scale * SQUAD_SHIP_W / (2 * hullHalfWidth('mecha'));
    this.ctx.save();
    this.ctx.scale(scale, scale);
    this.drawFlightArmor(dashBoost, style);
    this.ctx.restore();
  }

  drawSuitWing(p, local) {
    const ctx = this.ctx;
    for (const [, x, y, phased, model, laser, shield, armor] of p.wg || []) {
      if (!model) continue;
      const style = suitStyle(model);
      const radius = 12 * style.scale;
      ctx.save();
      ctx.translate(x, y);
      if (laser) {
        const pulse = 0.5 + 0.5 * Math.cos(laser * 8 * Math.PI);
        ctx.fillStyle = 'rgba(255,65,14,.26)';
        ctx.fillRect(-9, -y, 18, y);
        ctx.fillStyle = '#ff561e';
        ctx.fillRect(-4 - pulse, -y, 8 + 2 * pulse, y);
        ctx.fillStyle = '#fff4c8';
        ctx.fillRect(-1.5, -y, 3, y);
      }
      if (shield || armor) {
        ctx.strokeStyle = shield ? '#6eeaff' : '#ffb767';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (local) {
        ctx.font = 'bold 9px monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = p.fate ? '#6effdc' : style.highlight;
        ctx.fillText(model, 0, radius + 8);
      }
      if (phased) ctx.globalAlpha = 0.58;
      this.drawSuit(style);
      ctx.restore();
    }
  }

  drawPlayers(list, localId) {
    const ctx = this.ctx;
    for (const p of list) {
      if (p.suits) this.drawSuitWing(p, p.i === localId);
      if (!p.a) {
        if (!p.o) {
          ctx.font = '600 13px Orbitron, sans-serif';
          ctx.fillStyle = COLORS[p.c]; ctx.textAlign = 'center'; ctx.globalAlpha = 0.8;
          ctx.fillText(`${p.n} · ${p.matrix ? 'INVICTUS ' : ''}${p.rs.toFixed(1)}s`, p.x, p.y);
          ctx.globalAlpha = 1;
        }
        continue;
      }
      const suit = p.suits && suitStyle(p.suits.model);
      const col = p.s === 'reliquary' ? '#a86bff'
        : suit ? suit.color
        : p.s === 'lastlight' ? '#efff32' : (COLORS[p.c] || '#3df5ff');
      const blink = p.iv && Math.floor(this.t * (this.calm ? 3 : 22)) % 2 === 0;

      // A marksman's sight, on your own ship only — six of these on screen at
      // once would be a cage rather than an aid. Drawn before the transform so
      // it runs up the world rather than out of the hull, and drawn flat: a
      // blurred line the height of the arena is close to the most expensive
      // thing a canvas can be asked for.
      if (p.mk && p.i === localId) this.drawSight(p, col);

      // Tactical Jump is a plotted translation, not a burst of speed. Only
      // the pilot sees the firing solution they are currently holding.
      if (p.s === 'lastlight' && p.i === localId && p.jx != null && p.jy != null) {
        ctx.save();
        ctx.strokeStyle = 'rgba(239,255,50,.48)'; ctx.lineWidth = 1.2;
        ctx.setLineDash([5, 8]);
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.jx, p.jy); ctx.stroke();
        ctx.setLineDash([]); ctx.translate(p.jx, p.jy);
        const pulse = 0.7 + 0.3 * Math.sin(this.t * 9);
        ctx.globalAlpha = pulse; ctx.shadowColor = '#efff32'; ctx.shadowBlur = 10;
        ctx.lineWidth = 2; ctx.beginPath();
        ctx.moveTo(-6, -6); ctx.lineTo(6, 6); ctx.moveTo(6, -6); ctx.lineTo(-6, 6); ctx.stroke();
        ctx.globalAlpha = 0.35; ctx.beginPath(); ctx.arc(0, 0, 11 + (p.jc || 0) * 5, 0, TAU); ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.globalAlpha = p.gh ? 0.3 : blink ? 0.35 : 1;

      if (p.s === 'reliquary' && p.cs) this.drawReliquaryChannel(p.cs, p.cp, col);

      // phased out — a shimmering echo trails the hull
      if (p.gh) {
        ctx.strokeStyle = '#ffffff';
        ctx.globalAlpha = 0.18 + 0.12 * Math.sin(this.t * 14);
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(0, 0, 26 + Math.sin(this.t * 9) * 4, 0, TAU); ctx.stroke();
        ctx.globalAlpha = 0.3;
      }

      if (p.sq) this.drawSquadron(p, col);
      else if (suit) this.drawSuit(suit, p.d ? 22 : 0);
      else if (p.s === 'lastlight') {
        this.drawLastLightShield(p);
        this.drawLastLight(p, col, p.d ? 22 : 0);
      }
      else this.drawHull(p.s || 'scout', col, p.d ? 22 : 0);

      // the wall of raised wreckage, standing between her and the field
      for (const [, gx, gy, ghp, giv] of p.gl || []) {
        ctx.save();
        ctx.translate(gx - p.x, gy - p.y);
        // phased with its pilot, and it should look it
        const blink = giv && Math.floor(this.t * (this.calm ? 3 : 22)) % 2 === 0;
        ctx.globalAlpha = blink ? 0.25 : 0.55 + 0.15 * ghp;
        this.drawHull('golem', ghp > 1 ? '#a86bff' : '#ff7a4d');
        ctx.restore();
      }

      // Arc Barrier — three panels, each drawn at its own condition
      if (p.ar && p.ac) this.drawBarrier(p.ac, p.ad || []);

      // the carrier's forcefield — a full sphere, not a forward arc
      if (p.fl) {
        const pulse = 0.55 + 0.45 * Math.sin(this.t * 12);
        ctx.save();
        ctx.strokeStyle = '#8ef7ff';
        ctx.shadowBlur = 24; ctx.shadowColor = '#8ef7ff';
        ctx.globalAlpha = 0.30 + 0.20 * pulse;
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(0, 0, 92 + pulse * 5, 0, TAU); ctx.stroke();
        ctx.globalAlpha = 0.14;
        ctx.fillStyle = '#8ef7ff';
        ctx.beginPath(); ctx.arc(0, 0, 92 + pulse * 5, 0, TAU); ctx.fill();
        // hex facets, so it reads as a shell rather than a bubble
        ctx.globalAlpha = 0.22 + 0.14 * pulse;
        ctx.lineWidth = 1;
        for (let i = 0; i < 6; i++) {
          const a = this.t * 0.9 + (i * TAU) / 6;
          ctx.beginPath();
          ctx.arc(0, 0, 92 + pulse * 5, a, a + 0.34);
          ctx.stroke();
        }
        ctx.restore();
      }

      // drones
      for (let i = 0; i < (p.dr || 0); i++) {
        const a = this.t * 1.8 + (i * TAU) / p.dr;
        const dx = Math.cos(a) * 52, dy = Math.sin(a) * 52;
        ctx.strokeStyle = col; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(dx, dy, 6, 0, TAU); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(dx, dy - 9); ctx.lineTo(dx, dy - 4); ctx.stroke();
      }

      // Server phase keeps the cutting edge aligned with contact damage.
      for (let i = 0; i < (p.saw || 0); i++) {
        const a = p.sa + i * TAU / p.saw;
        const radius = HUD_MECHANICS.sawRadius;
        ctx.save();
        ctx.rotate(a);
        ctx.strokeStyle = col; ctx.lineWidth = 2;
        ctx.globalAlpha *= 0.45;
        ctx.beginPath(); ctx.arc(0, 0, HUD_MECHANICS.sawOrbit, -0.55, 0); ctx.stroke();
        ctx.globalAlpha /= 0.45;
        ctx.translate(HUD_MECHANICS.sawOrbit, 0);
        ctx.rotate(this.t * 13);
        ctx.fillStyle = '#152335'; ctx.strokeStyle = '#ffe6a1'; ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let j = 0; j < 9; j++) {
          const tooth = j * TAU / 9;
          ctx.lineTo(Math.cos(tooth) * radius, Math.sin(tooth) * radius);
          ctx.lineTo(Math.cos(tooth + .12) * radius * .65, Math.sin(tooth + .12) * radius * .65);
        }
        ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.fillStyle = col;
        ctx.beginPath(); ctx.arc(0, 0, 3, 0, TAU); ctx.fill();
        ctx.restore();
      }
      // shield ring
      if (p.sh > 0) {
        ctx.strokeStyle = `rgba(159,232,255,${0.35 + 0.25 * Math.sin(this.t * 4)})`;
        ctx.lineWidth = 2;
        const shieldR = p.s === 'lastlight' ? 72 : 28;
        for (let i = 0; i < p.sh; i++) {
          ctx.beginPath(); ctx.arc(0, 0, shieldR + i * 5, 0, TAU); ctx.stroke();
        }
      }
      ctx.restore();
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;

      // hired escorts, drawn as smaller siblings on a tether
      for (const [, wx, wy, wiv, model] of p.wg || []) {
        if (model) continue;
        ctx.save();
        ctx.translate(wx, wy);
        // phased escorts flicker like the pilot does
        ctx.globalAlpha = wiv && Math.floor(this.t * (this.calm ? 3 : 22)) % 2 === 0 ? 0.3 : 0.9;
        ctx.strokeStyle = p.fate ? '#6effdc' : col; ctx.lineWidth = p.fate ? 2 : 1;
        ctx.setLineDash([3, 4]);
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(p.x - wx, p.y - wy); ctx.stroke();
        ctx.setLineDash([]);
        this.drawHull('escort', col);
        ctx.restore();
        ctx.shadowBlur = 0;
        ctx.globalAlpha = 1;
      }

      // fighters on a sortie — smaller, faster darts with no tether, since
      // they are off the leash entirely until they come home
      for (const [, fx, fy, fiv, home, fhp] of p.fg || []) {
        ctx.save();
        ctx.translate(fx, fy);
        if (home) ctx.rotate(Math.PI);          // nose points back at the deck
        ctx.globalAlpha = fiv && Math.floor(this.t * (this.calm ? 3 : 22)) % 2 === 0 ? 0.35 : 1;
        // a fighter that has already taken a hit trails smoke
        if (fhp < 2) {
          ctx.strokeStyle = '#ff8a4d';
          ctx.globalAlpha *= 0.6;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(0, 8);
          ctx.lineTo(Math.sin(this.t * 18) * 4, 18);
          ctx.stroke();
          ctx.globalAlpha /= 0.6;
        }
        this.drawHull('fighter', col);
        ctx.restore();
        ctx.shadowBlur = 0;
        ctx.globalAlpha = 1;
      }

      // Seraph craft share the flagship's neon yellow and cross inward on the
      // outbound leg before turning back toward their individual wings.
      for (const [, fx, fy, home, side] of p.sf || []) {
        ctx.save(); ctx.translate(fx, fy);
        if (home) ctx.rotate(Math.PI); else ctx.rotate(side * 0.22);
        ctx.scale(0.78, 0.78); this.drawHull('fighter', '#efff32'); ctx.restore();
      }

      // nameplate + hull pips
      ctx.font = '600 11px Orbitron, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = p.i === localId ? '#ffffff' : 'rgba(223,243,255,.75)';
      const labelY = p.s === 'lastlight' ? 76 : 40;
      ctx.fillText(p.n.toUpperCase(), p.x, p.y + labelY);
      const pipW = 7, gap = 3, total = p.m * pipW + (p.m - 1) * gap;
      for (let i = 0; i < p.m; i++) {
        ctx.fillStyle = i < p.h ? col : 'rgba(255,255,255,.16)';
        ctx.fillRect(p.x - total / 2 + i * (pipW + gap), p.y + labelY + 6, pipW, 3.5);
      }
      if (p.s === 'lastlight') {
        ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fillRect(p.x - 45, p.y + 61, 90, 3);
        ctx.fillStyle = p.px >= 85 ? '#ff7a4d' : '#efff32';
        ctx.fillRect(p.x - 45, p.y + 61, 90 * Math.min(1, (p.px || 0) / 100), 3);
      }
      if (p.i === localId) {
        if (p.fr || p.hy) {
          const buffs = [];
          if (p.fr) buffs.push(`FRENZY ×${p.fr}`);
          if (p.hy) buffs.push(`HYMN ×${p.hy}`);
          ctx.fillStyle = '#ffdc83';
          ctx.font = '600 10px Orbitron, sans-serif';
          ctx.fillText(buffs.join('  ·  '), p.x, p.y + labelY + 23);
        }
        ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1;
        const markY = p.s === 'lastlight' ? p.y - 52 : p.y - 30;
        ctx.beginPath(); ctx.moveTo(p.x - 3, markY); ctx.lineTo(p.x, markY + 4); ctx.lineTo(p.x + 3, markY); ctx.stroke();
      }

      // sabotage warning above the affected pilot
      if (p.fx) {
        ctx.font = '600 10px Orbitron, sans-serif';
        ctx.fillStyle = `rgba(168,107,255,${0.6 + 0.4 * Math.sin(this.t * 10)})`;
        ctx.fillText(STATUS_LABEL[p.fx] || '', p.x, p.y - 36);
      }
    }
  }

  drawHUD(s, localId, dtHud = 1 / 60) {
    const ctx = this.ctx;
    this.alarm = this.alarm || 0;
    if (s.hb) this.drawBossBar(s.hb);
    this.drawBanner(s, dtHud);
    this.drawAnomalyAlert(s);

    // the side panels carry the stats when they're on screen
    if (!this.hudOnCanvas) return;

    // Compact race rail for screens too narrow to show the side-panel version.
    if (s.rc?.on) {
      const x = WORLD_W / 2 - 155, y = s.hb ? 76 : 18, w = 310;
      const pct = v => Math.max(0, Math.min(1,
        (Math.max(1, v.lv) - 1) / 26));
      ctx.fillStyle = 'rgba(3,7,16,.78)'; ctx.fillRect(x - 8, y - 8, w + 16, 42);
      ctx.font = '600 9px Orbitron, sans-serif'; ctx.textAlign = 'left';
      ctx.fillStyle = '#3df5ff'; ctx.fillText(`YOU · S${s.rc.own.lv}`, x, y);
      ctx.textAlign = 'right'; ctx.fillStyle = '#ff4dd8';
      ctx.fillText(`RIVAL · S${s.rc.rival.lv}`, x + w, y);
      ctx.fillStyle = 'rgba(125,144,168,.18)'; ctx.fillRect(x, y + 8, w, 6);
      ctx.fillStyle = '#3df5ff'; ctx.fillRect(x, y + 8, w * pct(s.rc.own), 3);
      ctx.fillStyle = '#ff4dd8'; ctx.fillRect(x, y + 11, w * pct(s.rc.rival), 3);
      ctx.textAlign = 'center'; ctx.fillStyle = '#ffb020';
      ctx.font = '600 8px Orbitron, sans-serif';
      const detail = s.rc.rival.boss
        ? `${s.rc.rival.boss.n} ${Math.ceil(s.rc.rival.boss.p * 100)}%`
        : `${Math.max(0, s.rc.own.li)} LIVES · ${Math.max(0, s.rc.rival.li)} RIVAL`;
      ctx.fillText(detail, WORLD_W / 2, y + 27);
    }

    ctx.textAlign = 'left';
    ctx.font = '600 15px Orbitron, sans-serif';
    ctx.fillStyle = '#3df5ff'; ctx.shadowBlur = 10; ctx.shadowColor = '#3df5ff';
    ctx.fillText(`SECTOR ${s.lv}`, 20, 32);
    ctx.shadowBlur = 0;
    ctx.font = '400 13px Chakra Petch, sans-serif';
    ctx.fillStyle = '#7d90a8';
    ctx.fillText(`SCORE ${s.sc.toLocaleString()}`, 20, 52);

    // running battle: how much is still coming
    if (s.gq > 0) {
      ctx.font = '600 11px Orbitron, sans-serif';
      ctx.fillStyle = '#ff9f43';
      ctx.fillText(`INBOUND ${s.gq}`, 20, 70);
    }

    // active crew contract, tucked under the inbound counter if there is one
    if (s.ct) {
      const top = s.gq > 0 ? 92 : 74;
      const bad = s.ct.f;
      ctx.font = '600 10px Orbitron, sans-serif';
      ctx.fillStyle = bad ? '#ff5a7a' : s.ct.done ? '#8cff4d' : '#ffd23d';
      ctx.fillText(`CONTRACT · ${s.ct.n.toUpperCase()}`, 20, top);
      ctx.font = '400 12px Chakra Petch, sans-serif';
      ctx.fillStyle = bad ? 'rgba(255,90,122,.8)' : '#7d90a8';
      ctx.fillText(s.ct.p, 20, top + 16);
      if (s.ct.mod) {
        ctx.font = '400 10px Chakra Petch, sans-serif';
        ctx.fillStyle = '#ffd23d';
        ctx.fillText(s.ct.mod, 20, top + 32);
      }
    }

    // shared lives
    ctx.textAlign = 'right';
    ctx.font = '600 13px Orbitron, sans-serif';
    ctx.fillStyle = '#7d90a8';
    ctx.fillText('CREW LIVES', WORLD_W - 20, 26);
    for (let i = 0; i < Math.min(12, s.li); i++) {
      ctx.fillStyle = '#8cff4d'; ctx.shadowBlur = 8; ctx.shadowColor = '#8cff4d';
      const x = WORLD_W - 26 - i * 15;
      ctx.beginPath(); ctx.moveTo(x, 36); ctx.lineTo(x + 5, 46); ctx.lineTo(x - 5, 46); ctx.closePath(); ctx.fill();
    }
    ctx.shadowBlur = 0;
    if (s.li > 12) { ctx.fillStyle = '#8cff4d'; ctx.fillText(`+${s.li - 12}`, WORLD_W - 26 - 12 * 15, 46); }
    ctx.fillStyle = '#ffb020';
    ctx.font = '600 12px Orbitron, sans-serif';
    ctx.fillText(`◆ ${s.co}`, WORLD_W - 20, 66);
    if (s.md > 0) {
      ctx.fillStyle = '#ffd23d';
      ctx.fillText(`★ ${s.md} MEDAL${s.md === 1 ? '' : 'S'}`, WORLD_W - 20, 84);
    }

    // local dash cooldown + ability charges
    const me = s.ps.find(p => p.i === localId);
    if (me) {
      const tactical = me.s === 'lastlight';
      const ready = me.dc <= 0;
      ctx.textAlign = 'left';
      ctx.fillStyle = ready ? '#8cff4d' : '#44586e';
      ctx.font = '600 11px Orbitron, sans-serif';
      ctx.fillText(tactical
        ? (!ready ? `TACTICAL JUMP ${me.dc.toFixed(1)}s` : me.jc > 0
          ? `TACTICAL JUMP ${Math.round(me.jc * 100)}% · RELEASE SHIFT`
          : 'TACTICAL JUMP · HOLD SHIFT')
        : ready ? 'DASH READY [SHIFT]' : `DASH ${me.dc.toFixed(1)}s`, 20, WORLD_H - 18);

      if (me.ab) {
        if (me.suits) {
          let x = 20;
          for (const [model, state] of me.suits.roster || []) {
            const status = SUIT_STATUS[state];
            if (!status) continue;
            ctx.fillStyle = status.color;
            ctx.fillRect(x, WORLD_H - 81, 7, 7);
            ctx.fillStyle = '#dfeff9';
            ctx.fillText(model, x + 11, WORLD_H - 74);
            x += 68;
          }
        }
        const has = me.ch > 0 && (!me.suits || me.suits.flying > 0);
        ctx.fillStyle = has || me.markT ? '#ffd23d' : '#44586e';
        const status = me.markT ? `${me.markT.toFixed(1)}s` : me.snr ? '[Q] · HOLD TO SNAP' : '[Q]';
        ctx.fillText(`${ABILITY_LABEL[me.ab] || 'ABILITY'} ${status}`, 20, WORLD_H - 38);
        for (let i = 0; i < (me.chMax ?? 3); i++) {
          const cx = 24 + i * 16, cy = WORLD_H - 54;
          ctx.beginPath();
          ctx.moveTo(cx, cy - 6); ctx.lineTo(cx + 5, cy); ctx.lineTo(cx, cy + 6); ctx.lineTo(cx - 5, cy);
          ctx.closePath();
          if (i < me.ch) {
            ctx.fillStyle = '#ffd23d';
            ctx.shadowBlur = 10; ctx.shadowColor = '#ffd23d';
            ctx.fill();
            ctx.shadowBlur = 0;
          } else {
            ctx.strokeStyle = 'rgba(255,210,61,.3)'; ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
      }
    }

  }

  /** A pinned warning: unlike the sector banner, it never fades while active. */
  drawAnomalyAlert(s) {
    const a = s.an;
    if (!a) return;
    const ctx = this.ctx;
    const details = {
      blackout: 'LOCAL VISIBILITY ONLY',
      ace: `${a.r || 0} ACES REMAIN`,
      convoy: `${a.r || 0} CAPTIVES REMAIN`,
      bounty: a.r > 0 ? `TARGET ACTIVE · ${a.r} CORE BOUNTY` : 'BOUNTY CLAIMED',
      supernova: `DETONATION IN ${Math.max(0, a.t || 0).toFixed(1)}s`,
    };
    const danger = a.k === 'supernova';
    const y = s.hb ? 86 : s.rc?.on ? 64 : 18;
    const w = 390, h = 38, x = WORLD_W / 2 - w / 2;
    const pulse = danger ? 0.72 + 0.28 * Math.sin(this.t * 10) : 1;
    ctx.save();
    ctx.globalAlpha = pulse;
    ctx.fillStyle = danger ? 'rgba(55,8,4,.88)' : 'rgba(5,10,22,.88)';
    ctx.strokeStyle = danger ? '#ff5a3c' : '#ffd23d';
    ctx.lineWidth = 1.5;
    ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h);
    ctx.textAlign = 'center';
    ctx.font = '800 11px Orbitron, sans-serif';
    ctx.fillStyle = danger ? '#ff9b63' : '#ffd23d';
    ctx.fillText(`ANOMALY · ${a.n}`, WORLD_W / 2, y + 14);
    ctx.font = '600 9px Orbitron, sans-serif';
    ctx.fillStyle = danger ? '#fff0d0' : '#9fb0c6';
    ctx.fillText(details[a.k] || '', WORLD_W / 2, y + 29);
    ctx.restore();
  }

  /** Sector banner and the ambush alarm wash. */
  drawBanner(s, dtHud = 1 / 60) {
    const ctx = this.ctx;
    this.alarm = this.alarm || 0;
    if (s.bn) {
      const alarming = /AMBUSH/.test(s.bn);
      ctx.textAlign = 'center';
      ctx.font = alarming ? '800 50px Orbitron, sans-serif' : '800 42px Orbitron, sans-serif';
      const a = 0.65 + 0.35 * Math.sin(this.t * (alarming ? 11 : 4));
      const col = alarming ? '255,90,60' : '223,243,255';
      ctx.shadowBlur = alarming ? 34 : 26;
      ctx.shadowColor = alarming ? '#ff5a3c' : '#3df5ff';
      ctx.fillStyle = `rgba(${col},${a})`;
      ctx.fillText(s.bn, WORLD_W / 2, WORLD_H / 2 - 40);
      ctx.shadowBlur = 0;
    }

    // red wash around the edges while an ambush alarm is live
    if (this.alarm > 0) {
      this.alarm -= dtHud;
      const pulse = this.calm ? 0.2 : 0.18 + 0.16 * Math.abs(Math.sin(this.t * 9));
      const g = ctx.createLinearGradient(0, 0, 0, WORLD_H);
      g.addColorStop(0, `rgba(255,60,40,${pulse})`);
      g.addColorStop(0.35, 'rgba(255,60,40,0)');
      g.addColorStop(0.65, 'rgba(255,60,40,0)');
      g.addColorStop(1, `rgba(255,60,40,${pulse})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }
  }
}
