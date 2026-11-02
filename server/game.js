// ---------------------------------------------------------------------------
// STARFALL COVENANT — authoritative game simulation.
// Runs entirely on the server at 60Hz. Clients send inputs, receive snapshots.
// ---------------------------------------------------------------------------
import {
  WORLD_W, WORLD_H, PLAYER_BAND_TOP, PHASE, ENEMY_KIND, BULLET_KIND, STATUS,
  MAX_PLAYERS, FINAL_SECTOR, bossForSector, canAmbush, AMBUSH_CHANCE, BOSS_NAMES, difficultyOf,
  ANOMALY, anomalyFor, supernovaTime,
} from './constants.js';
import {
  baseStats, shipById, abilityFor, MAX_CHARGES, FIGHTER,
  squadRadius, squadSlot, squadRate, SQUAD, RAIL, railScale,
  ARC, arcPanelMax, arcPanelAt, arcReach, RIFT, riftExit, LOOM, SNARE, SHOT, shotRadius,
  CHOIR, SHRINE, choirMax, golemCost, reviveCost, amalgamCost, LAST_LIGHT,
} from './ships.js';
import { rollOffers, getUpgrade, CONTRABAND_REQUISITION, SPLIT_TAX } from './upgrades.js';
import { BOSSES } from './bosses.js';
import {
  rollStock, stockFor, servicePrice, SERVICES, MAX_WINGMEN, TIP_LUCK,
  investCost, INVEST_MIN, INVEST_MAX, chargeBlocked,
} from './starbase.js';
import { getContract, rollContracts, publicView } from './contracts.js';
import { ENEMY_FLAGS as EF } from '../public/protocol.js';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const dist2 = (ax, ay, bx, by) => { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; };
const segmentDist2 = (ax, ay, bx, by, px, py) => {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  return dist2(ax + dx * t, ay + dy * t, px, py);
};

// Small deterministic RNG so level layouts can be replayed from a seed.
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- enemy archetypes ------------------------------------------------------
const ARCHETYPES = {
  [ENEMY_KIND.GRUNT]:      { hp: 2,  r: 16, score: 60,  speed: 1.0,  fire: 0,   dive: 1.0, cores: 4 },
  [ENEMY_KIND.WEAVER]:     { hp: 3,  r: 15, score: 90,  speed: 1.35, fire: 0,   dive: 1.6, cores: 6 },
  [ENEMY_KIND.SHOOTER]:    { hp: 3,  r: 17, score: 120, speed: 0.95, fire: 2.6, dive: 0.8, cores: 8 },
  [ENEMY_KIND.TANK]:       { hp: 9,  r: 24, score: 200, speed: 0.7,  fire: 1.6, dive: 0.5, cores: 14 },
  // fires a three-round spread, so its cadence has to stay low — a screen with
  // several of these at the old rate produced an undodgeable curtain
  [ENEMY_KIND.ELITE]:      { hp: 16, r: 27, score: 420, speed: 1.1,  fire: 1.5, dive: 1.2, cores: 30 },
  [ENEMY_KIND.MINION]:     { hp: 1,  r: 12, score: 25,  speed: 1.5,  fire: 0,   dive: 2.0, cores: 2 },
  // supports — they never dive far, they sit behind the wave and prop it up
  [ENEMY_KIND.WARDER]:     { hp: 7,  r: 21, score: 240, speed: 0.8,  fire: 0,   dive: 0.15, cores: 16, aura: 165 },
  [ENEMY_KIND.CANTOR]:     { hp: 6,  r: 19, score: 230, speed: 0.9,  fire: 0.7, dive: 0.2,  cores: 16, aura: 200 },
  // late-sector artillery: slow, tough, lobs heavy shells
  [ENEMY_KIND.BASTION]:    { hp: 15, r: 26, score: 340, speed: 0.5,  fire: 0.85, dive: 0.1, cores: 24 },
  [ENEMY_KIND.PRAETORIAN]: { hp: 42, r: 30, score: 800, speed: 1.0,  fire: 2.4, dive: 0,    cores: 60 },
  [ENEMY_KIND.SPLITTER]:   { hp: 4,  r: 18, score: 110, speed: 1.1,  fire: 0,    dive: 1.2, cores: 7 },
  [ENEMY_KIND.MINE_LAYER]: { hp: 8,  r: 21, score: 270, speed: 0.7,  fire: 0.34, dive: 0,   cores: 18 },
};

// Radians per second a bullet may turn, per point of `homing`. Deliberately
// low: a seeker stack should nudge a shot, not fly it for you.
const HOMING_TURN = 10.8;

// Escorts get a longer phase window than their pilot, so a dash that saves you
// reliably saves them too rather than leaving them in the shot you just left.
// Enemy state flags, packed into one number on the wire. Mirrored in the
// client's interpolation step — a test keeps the two in step.
export { ENEMY_FLAGS as EF } from '../public/protocol.js';

// Redshift Coils: how long a clean run takes to wind all the way up, and what
// it is worth at full charge.
const RAMP_FULL = 20;      // seconds untouched to reach maximum
const RAMP_SPEED = 0.75;   // +75% move speed
const RAMP_DASH = 0.5;     // -50% dodge cooldown

// The Lads' Moxie meter: earned by pressing the attack, bled off by hesitating.
const SQUAD_MOXIE_MIN = SQUAD.moxieMin;

/**
 * The Bulwark's panels, created on demand and kept in step with its hull.
 * A panel's maximum follows `maxHp`, so buying Reinforced Frames mid-run
 * thickens the shield as well as the ship.
 */
function arcPanels(p) {
  if (!p.stats.barrier) return null;
  const max = arcPanelMax(p.stats.maxHp);
  if (!p.arc || p.arc.length !== ARC.panels) {
    p.arc = Array.from({ length: ARC.panels }, () => ({ hp: max, down: false }));
  }
  for (const seg of p.arc) if (seg.hp > max) seg.hp = max;
  return p.arc;
}

/** A panel only holds if it has something left and is not sitting out a break. */
function arcUp(p, seg) {
  return !!p.arcOn && !seg.down && seg.hp > 0;
}

/** Nudge a squadron pilot's Moxie, clamped to its band. */
function bumpMoxie(p, amount) {
  if (!p?.stats?.squad) return;
  p.moxie = Math.max(SQUAD.moxieMin, Math.min(SQUAD.moxieMax, (p.moxie ?? SQUAD.moxieMin) + amount));
}

// how many landed rounds top the Lancer's streak out
const RAIL_CAP = Math.ceil(RAIL.streakMax / RAIL.streakStep);

const RANKS_INVULN = 1.5;       // seconds of grace on Close Ranks
const WING_DASH_GRACE = 0.55;   // seconds; the pilot's own dash window is ~0.23

// --- the Vanguard's fighters ------------------------------------------------
// Tuning lives in ships.js beside the hull, so the balance model the tests
// check and the simulation that runs cannot drift apart.
const FIGHTER_SPEED = FIGHTER.speed;
const FIGHTER_HP = FIGHTER.hp;
const FIGHTER_DMG = FIGHTER.dmg;
const FIGHTER_RATE = FIGHTER.rate;
const FIGHTER_REBUILD = FIGHTER.rebuild;
const FIGHTER_TURN_Y = FIGHTER.turnY;
const FIGHTER_MAX_SORTIE = FIGHTER.maxSortie;
const FIGHTER_SORTIE_GRACE = FIGHTER.grace;
const CARRIER_LAUNCH_RATE = FIGHTER.launchRate;
const CARRIER_FIELD = FIGHTER.fieldTime;
const CARRIER_FIELD_R = FIGHTER.fieldR;
const WING_SPAWN_GRACE = 1.5;
const WING_SECTOR_GRACE = 2.5;

// Once one pilot undocks, this is how long the rest get to wrap up.
const STARBASE_COUNTDOWN = 45;

// Seconds of holding station needed to knit one shield layer back together.
const SHIELD_REGEN_HOLD = 4;

// A Tank now and then flies with a captured escort you can free by killing it.
const CAPTIVE_CHANCE = 0.09;

const ANOMALY_NAMES = Object.freeze({
  [ANOMALY.BLACKOUT]: 'BLACKOUT',
  [ANOMALY.ACE]: 'ACE SQUADRON',
  [ANOMALY.CONVOY]: 'CAPTURED CONVOY',
  [ANOMALY.BOUNTY]: 'BOUNTY SECTOR',
  [ANOMALY.SUPERNOVA]: 'SUPERNOVA',
});

// Mines steer hardest while far away, then their guidance fades inside the
// approach. Linear braking grows with age until they settle and lock in place.
const MINE_MOTION = {
  homeRange: 700,
  stopRadius: 180,
  accel: 180,
  baseDecel: 55,
  decelGrowth: 45,
  maxSpeed: 250,
  defaultFuse: 7,
};

// Entry points for running battles: the four corners, each with a control
// point pulling the flight path across the middle of the field.
const CORNERS = [
  { x: -90, y: -90, cx: WORLD_W * 0.75, cy: 60 },
  { x: WORLD_W + 90, y: -90, cx: WORLD_W * 0.25, cy: 60 },
  { x: -90, y: WORLD_H * 0.52, cx: WORLD_W * 0.8, cy: WORLD_H * 0.42 },
  { x: WORLD_W + 90, y: WORLD_H * 0.52, cx: WORLD_W * 0.2, cy: WORLD_H * 0.42 },
];

const SUPPORT_KINDS = new Set([ENEMY_KIND.WARDER, ENEMY_KIND.CANTOR]);
const WARDER_REDUCTION = 0.45;   // shielded enemies take 45% of incoming damage
const CANTOR_RATE = 1.7;         // buffed enemies fire this much faster

export class Game {
  constructor(opts = {}) {
    this.seed = opts.seed ?? (Math.random() * 1e9) | 0;
    this.rng = mulberry32(this.seed);
    this.diff = difficultyOf(opts.difficulty);
    this.nextId = 1;
    this.tick = 0;

    this.players = new Map();
    this.enemies = [];
    this.pbullets = [];
    this.rifts = [];
    this.hulls = [];
    this.shrines = [];
    this.amalgams = [];
    this.ebullets = [];
    this.pickups = [];
    this.beams = [];
    this.spawnQueue = [];
    this.events = [];

    this.phase = PHASE.LOBBY;
    this.phaseTimer = 0;
    this.level = 0;
    this.lives = 3;
    this.score = 0;
    this._coresSeed = 0;
    this.medals = 0;
    this.livesBought = 0;
    this.coreMult = 1;
    this.respawnScale = 1;
    this.draftSlots = 3;
    this.formT = 0;
    this.diveTimer = 2;
    this.banner = '';
    this.anomaly = null;
    this.anomalyTimer = 0;
    this.anomalyMaxTimer = 0;
    this.anomalySpent = false;
    this.runOver = false;
    this.finalStats = null;
    this.bossRef = null;
    this.coopetition = false;
    this.draftOrder = [];
    this.sharedOffers = [];
    this.sbOrder = [];

    // contracts
    this.contract = null;
    this.contractOffers = [];
    this.chapterContract = null;
    this.contractResult = null;
    this.rareRequisition = false;
    this.awards = new Set(); this.investCount = 0; this.tipCount = 0;
    this.contractsDone = 0;
    this.sectorT = 0;
    this.ctr = this.freshCounters();
  }

  freshCounters() {
    return { lives: 0, hull: 0, kills: 0, cores: 0, wing: 0, priority: 0, splitters: 0 };
  }

  id() { return this.nextId++; }
  emit(type, data) { this.events.push({ t: type, ...data }); }
  addEnemy(e) { this.enemies.push(e); return e; }

  // Compatibility for the debug console and older tests. Runtime economy
  // code uses the per-pilot helpers below; assigning here funds every wallet.
  get cores() { return this.players.values().next().value?.cores ?? this._coresSeed; }
  set cores(v) {
    const n = Math.max(0, Number(v) || 0);
    this._coresSeed = n;
    for (const p of this.players.values()) p.cores = n;
  }

  totalCores() { return [...this.players.values()].reduce((sum, p) => sum + (p.cores || 0), 0); }
  get invested() { return this.players.values().next().value?.invested ?? 0; }
  set invested(v) { for (const p of this.players.values()) p.invested = Math.max(0, Number(v) || 0); }
  get sbPayout() { return this.players.values().next().value?.sbPayout ?? null; }
  set sbPayout(v) { for (const p of this.players.values()) p.sbPayout = v; }

  /**
   * Combat salvage is copied to every Standard wallet. In Coopetition the
   * collector alone receives player-count times its value, preserving the
   * same total purchasing power while making pickup ownership matter.
   * Crew awards have no collector and pay every wallet in either mode.
   */
  awardCores(value, collector = null, { crew = false } = {}) {
    const base = Math.max(0, Math.round(Number(value) || 0));
    if (!base) return 0;
    if (this.coopetition && collector && !crew) {
      const paid = base * Math.max(1, this.players.size);
      collector.cores += paid;
      return paid;
    }
    this._coresSeed += base;
    for (const p of this.players.values()) p.cores += base;
    return base;
  }

  spendCores(p, cost) {
    if (!p || p.cores < cost) { if (p) this.emit('nofunds', { p: p.id }); return false; }
    p.cores -= cost;
    return true;
  }

  // -- players ------------------------------------------------------------
  addPlayer(id, name, shipId, meta, colorIdx) {
    const stats = baseStats(shipId, meta);
    const p = {
      id, name, shipId, colorIdx,
      x: WORLD_W / 2 + (colorIdx - 1.5) * 90,
      y: WORLD_H - 110,
      vx: 0, vy: 0,
      hp: stats.maxHp, stats,
      alive: true, out: false,
      respawn: 0, invuln: 90,
      shield: 0, shieldT: 0,
      fireT: 0, droneT: 0, dashT: 0, dashing: 0, riftT: 0,
      ghost: 0,
      charges: 0, abT: 0, arcOn: false, arc: null, arcRegenT: 0,
      wing: [], wingBought: 0,
      // carrier: `bay` are docked and ready, `fighters` are flying a sortie,
      // and anything shot down sits in `lost` until the deck rebuilds it
      fighters: [], bay: stats.bay, lost: 0, rebuildT: 0, fieldT: 0,
      rampT: 0, moxie: SQUAD_MOXIE_MIN, streak: 0, loomLast: null, snareT: 0,
      choir: 0, stillT: 0, golems: [], requiemT: 0, requiemHeld: false,
      requiemUsed: false, requiemCompleted: false, choirChannel: 0,
      ll: null, seraph: [],
      fx: { [STATUS.JAM]: 0, [STATUS.SCRAMBLE]: 0, [STATUS.DRAG]: 0 },
      score: 0, kills: 0, cores: this.coopetition ? 0 : this._coresSeed,
      invested: 0, sbPayout: null, ramHits: new Set(), fieldRamHits: new Set(),
      upgradeCounts: {},
      upgradeList: [],
      offers: null, picked: null,
      sbStock: null, sbBought: [], sbReady: false, sbRerolls: 0, sbTips: 0,
      ready: false,
      input: { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 },
      meta: meta || {},
    };
    if (p.stats.shieldMax > 0) p.shield = p.stats.shieldMax;
    if (p.stats.lastLight) this.resetLastLight(p);
    this.players.set(id, p);
    return p;
  }

  removePlayer(id) {
    const wasDraftTurn = this.draftOrder[0] === id;
    this.players.delete(id);
    this.draftOrder = this.draftOrder.filter(x => x !== id);
    if (this.coopetition && this.phase === PHASE.DRAFT && wasDraftTurn && this.draftOrder.length) {
      this.phaseTimer = 30;
    }
    if (this.coopetition && this.phase === PHASE.DRAFT && this.draftOrder.length === 0) {
      this.phaseTimer = Math.min(this.phaseTimer, 1.2);
    }
  }

  /** Put a reconnecting pilot at the end of any choice queue they had not finished. */
  restorePlayerTurn(id) {
    const p = this.players.get(id);
    if (!p || !this.coopetition) return;
    if (this.phase === PHASE.DRAFT && !p.picked && !this.draftOrder.includes(id)) {
      const queueWasEmpty = this.draftOrder.length === 0;
      p.offers = this.sharedOffers;
      this.draftOrder.push(id);
      if (queueWasEmpty) this.phaseTimer = 30;
    }
  }

  /** Kill order for competitive choices; join order breaks an exact tie. */
  choiceOrder() {
    return [...this.players.values()]
      .sort((a, b) => b.kills - a.kills || a.id - b.id)
      .map(p => p.id);
  }

  /** Return every piece of per-run state to launch condition. */
  resetPlayerForRun(p) {
    const stats = baseStats(p.shipId, p.meta);
    p.stats = stats;
    p.x = WORLD_W / 2 + (p.colorIdx - 1.5) * 90;
    p.y = WORLD_H - 110;
    p.vx = 0; p.vy = 0;
    p.hp = stats.maxHp; p.alive = true; p.out = false;
    p.respawn = 0; p.invuln = 120; p.ghost = 0;
    p.shield = stats.shieldMax; p.shieldT = 0;
    p.fireT = 0; p.droneT = 0; p.dashT = 0; p.dashing = 0; p.riftT = 0;
    p.charges = Math.min(MAX_CHARGES, 1 + (p.meta?.m_charge ? 1 : 0));
    p.abT = 0; p.arcOn = false; p.arc = null; p.arcRegenT = 0;
    p.wing = []; p.wingBought = 0;
    p.fighters = []; p.bay = stats.bay; p.lost = 0; p.rebuildT = 0; p.fieldT = 0;
    p.launchSide = -1;
    p.rampT = 0; p.moxie = SQUAD_MOXIE_MIN; p.streak = 0; p.loomLast = null; p.snareT = 0;
    p.choir = 0; p.stillT = 0; p.golems = []; p.idleT = 0;
    p.requiemT = 0; p.requiemHeld = false; p.requiemUsed = false;
    p.requiemCompleted = false; p.choirChannel = 0;
    p.ll = null; p.seraph = []; p.lightHalfRespawn = false;
    p.fx = { [STATUS.JAM]: 0, [STATUS.SCRAMBLE]: 0, [STATUS.DRAG]: 0 };
    p.score = 0; p.kills = 0;
    p.cores = 0; p.invested = 0; p.sbPayout = null;
    p.ramHits = new Set(); p.fieldRamHits = new Set();
    p.upgradeCounts = {}; p.upgradeList = [];
    p.offers = null; p.picked = null;
    p.sbStock = null; p.sbBought = []; p.sbReady = false;
    p.sbRerolls = 0; p.sbTips = 0; p.sbFreeRerolls = 0;
    p.ready = false;
    p.input = { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0, ab: 0 };
    if (p.stats.lastLight) this.resetLastLight(p);
  }

  /** Restore the flagship as a complete ten-point composite. */
  resetLastLight(p, coreMax = null) {
    const n = LAST_LIGHT.parts.length;
    const cm = coreMax ?? Math.max(1, p.stats.maxHp - n);
    p.ll = {
      parts: Object.fromEntries(LAST_LIGHT.parts.map(x => [x.id, 1])),
      desync: {}, lost: [], sealed: [], coreMax: cm, coreHp: cm,
      paradox: 0, hot: false, sunT: 0, mantle: LAST_LIGHT.mantleShield,
      mantleT: 0, turretT: { turretL: 0, turretR: 0 },
      wingReady: { wingL: LAST_LIGHT.seraphBay, wingR: LAST_LIGHT.seraphBay },
      turretA: { turretL: -Math.PI / 2, turretR: -Math.PI / 2 },
      wingRebuild: { wingL: [], wingR: [] },
      jumpHeld: false, jumpT: 0, jumpX: p.x, jumpY: p.y, jumpDX: 0, jumpDY: -1, jumpSeq: 0,
    };
    p.seraph = [];
    p.ll.wingReady.wingL = LAST_LIGHT.seraphBay;
    p.ll.wingReady.wingR = LAST_LIGHT.seraphBay;
    this.syncLastLight(p);
  }

  /** A real, currently collidable component (Sunrise echoes never count). */
  lightPhysical(p, id) {
    return !!(p.ll?.parts[id] && !(p.ll.desync[id] > 0));
  }

  /** A component whose ability is available, including a Second Sunrise echo. */
  lightOnline(p, id) {
    return !!(p.ll && (this.lightPhysical(p, id) || p.ll.sunT > 0));
  }

  syncLastLight(p) {
    if (!p.ll) return;
    const physical = LAST_LIGHT.parts.reduce((n, x) => n + (this.lightPhysical(p, x.id) ? 1 : 0), 0);
    p.stats.maxHp = p.ll.coreMax + physical;
    p.hp = Math.max(0, p.ll.coreHp) + physical;
  }

  /** Remove one structural subsystem until a future max-hull gain replaces it. */
  disableLastLightPart(p, permanent = true) {
    const choices = LAST_LIGHT.parts.filter(x => this.lightPhysical(p, x.id));
    if (!choices.length) return null;
    const part = choices[Math.min(choices.length - 1, (this.rng() * choices.length) | 0)];
    p.ll.parts[part.id] = 0;
    delete p.ll.desync[part.id];
    p.ll.wingReady[part.id] = 0;
    p.seraph = p.seraph.filter(f => f.wing !== part.id);
    if (part.id === 'mantle') p.ll.mantle = 0;
    if (permanent) {
      if (!p.ll.sealed.includes(part.id)) p.ll.sealed.push(part.id);
      p.ll.lost = p.ll.lost.filter(id => id !== part.id);
    } else if (!p.ll.lost.includes(part.id)) p.ll.lost.push(part.id);
    this.emit('partdown', { x: p.x + part.x, y: p.y + part.y, c: p.colorIdx });
    this.syncLastLight(p);
    return part.id;
  }

  /**
   * Translate an ordinary max-hull mutation into real flagship structure.
   * New hull restores sealed systems first; penalties strip core plating first,
   * then permanently disable a component when the core is already one point.
   */
  reconcileLastLightMax(p, desiredMax, desiredHp = p.hp) {
    desiredMax = Math.max(1, Math.round(desiredMax));
    let physical = LAST_LIGHT.parts.reduce((n, x) => n + (this.lightPhysical(p, x.id) ? 1 : 0), 0);
    let delta = desiredMax - (p.ll.coreMax + physical);
    while (delta > 0 && p.ll.sealed.length) {
      const id = p.ll.sealed.pop();
      p.ll.parts[id] = 1;
      if (id === 'wingL' || id === 'wingR') p.ll.wingReady[id] = LAST_LIGHT.seraphBay;
      physical++; delta--;
    }
    if (delta > 0) p.ll.coreMax += delta;
    if (delta < 0) {
      const coreLoss = Math.min(-delta, Math.max(0, p.ll.coreMax - 1));
      p.ll.coreMax -= coreLoss; delta += coreLoss;
      while (delta < 0 && this.disableLastLightPart(p, true)) delta++;
      physical = LAST_LIGHT.parts.reduce((n, x) => n + (this.lightPhysical(p, x.id) ? 1 : 0), 0);
    }
    p.ll.coreHp = clamp(desiredHp - physical, 1, p.ll.coreMax);
    this.syncLastLight(p);
  }

  /** Combat repairs rebuild the last subsystem lost before reinforcing the core. */
  healPlayer(p, amount = 1, full = false) {
    if (!p.stats.lastLight || !p.ll) {
      p.hp = full ? p.stats.maxHp : Math.min(p.stats.maxHp, p.hp + amount);
      return;
    }
    if (full) {
      const sealed = new Set(p.ll.sealed || []);
      for (const x of LAST_LIGHT.parts) p.ll.parts[x.id] = sealed.has(x.id) ? 0 : 1;
      p.ll.desync = {}; p.ll.lost.length = 0; p.ll.coreHp = p.ll.coreMax;
      for (const id of ['wingL', 'wingR']) {
        p.ll.wingReady[id] = sealed.has(id) ? 0 : LAST_LIGHT.seraphBay;
        p.ll.wingRebuild[id] = [];
      }
      p.seraph.length = 0;
      this.syncLastLight(p);
      return;
    }
    for (let i = 0; i < amount; i++) {
      const id = p.ll.lost.pop();
      if (id) {
        p.ll.parts[id] = 1;
        if (id === 'wingL' || id === 'wingR') p.ll.wingReady[id] = LAST_LIGHT.seraphBay;
      }
      else if (p.ll.coreHp < p.ll.coreMax) p.ll.coreHp++;
    }
    this.syncLastLight(p);
  }

  /** Reliquary rescues and no-life sector recoveries return only the bare core. */
  coreOnlyLastLight(p) {
    if (!p.stats.lastLight || !p.ll) return;
    for (const x of LAST_LIGHT.parts) p.ll.parts[x.id] = 0;
    const sealed = new Set(p.ll.sealed || []);
    p.ll.desync = {}; p.ll.lost = LAST_LIGHT.parts.filter(x => !sealed.has(x.id)).map(x => x.id);
    p.ll.coreHp = Math.min(1, p.ll.coreMax); p.ll.sunT = 0;
    p.seraph.length = 0;
    this.syncLastLight(p);
  }

  /** A one-life emergency return rebuilds only half of the surviving design. */
  halfRespawnLastLight(p) {
    this.healPlayer(p, 0, true);
    const target = Math.max(1, Math.ceil(p.stats.maxHp / 2));
    while (p.hp > target && this.disableLastLightPart(p, false)) { /* strip random systems */ }
    const physical = LAST_LIGHT.parts.reduce((n, x) => n + (this.lightPhysical(p, x.id) ? 1 : 0), 0);
    if (p.hp > target) p.ll.coreHp = clamp(target - physical, 1, p.ll.coreMax);
    this.syncLastLight(p);
  }

  setInput(id, input) {
    const p = this.players.get(id);
    if (p) p.input = input;
  }

  /**
   * Q is a tap and a hold for the Reliquary. A full Choir defers the tap long
   * enough to distinguish a 2.5-second charge channel; every other hull still
   * fires immediately on key-down, and a Reliquary that cannot channel does too.
   */
  setAbilityHeld(id, held) {
    const p = this.players.get(id);
    if (!p) return false;
    const ab = abilityFor(p.shipId);
    if (!ab || ab.id !== 'requiem') return held ? this.useAbility(id) : false;

    if (held) {
      if (p.requiemHeld) return false;
      p.requiemHeld = true;
      p.requiemT = 0;
      p.requiemUsed = false;
      p.requiemCompleted = false;
      const canChannel = p.alive && p.choir >= choirMax(this.level) && p.charges < MAX_CHARGES;
      if (!canChannel) p.requiemUsed = this.useAbility(id);
      return p.requiemUsed;
    }

    if (!p.requiemHeld) return false;
    const tap = !p.requiemUsed && !p.requiemCompleted;
    p.requiemHeld = false;
    p.requiemT = 0;
    p.choirChannel = 0;
    if (tap) p.requiemUsed = this.useAbility(id);
    return p.requiemUsed || p.requiemCompleted;
  }

  alivePlayers() { return [...this.players.values()].filter(p => p.alive && !p.out); }
  /** Alive *and* visible — phased pilots can't be aimed at. */
  targetable() { return this.alivePlayers().filter(p => p.ghost <= 0); }

  // -- run lifecycle -------------------------------------------------------
  startRun() {
    // crew-wide unlocks apply if any pilot has them equipped
    const anyHas = k => [...this.players.values()].some(p => p.meta?.[k]);
    this.lives = 3 + (anyHas('m_life') ? 1 : 0);
    // the Black Ledger pays as well as it deals
    this.coreMult = 1 + (anyHas('m_risk') ? 0.2 : 0);
    this.respawnScale = 1;
    this.level = 0;
    this.score = 0;
    this.cores = 0;
    this.medals = 0;
    this.livesBought = 0;
    this.runOver = false;
    this.finalStats = null;
    this.bossRef = null;
    this.ambush = false;
    this.anomaly = null;
    this.anomalyTimer = 0;
    this.anomalyMaxTimer = 0;
    this.anomalySpent = false;
    this.formT = 0;
    this.diveTimer = 2;
    this.banner = '';
    this.sbCountdown = false;
    this.draftOrder = [];
    this.sharedOffers = [];
    this.sbOrder = [];
    this.contract = null;
    this.contractOffers = [];
    this.chapterContract = null;
    this.contractResult = null;
    this.rareRequisition = false;
    this.awards = new Set(); this.investCount = 0; this.tipCount = 0;
    this.contractsDone = 0;
    this.sectorT = 0;
    this.ctr = this.freshCounters();
    this.enemies.length = 0; this.pbullets.length = 0; this.rifts.length = 0;
    this.hulls.length = 0; this.shrines.length = 0; this.amalgams.length = 0;
    this.ebullets.length = 0; this.pickups.length = 0; this.beams.length = 0;
    this.spawnQueue.length = 0; this.events.length = 0;

    for (const p of this.players.values()) {
      this.resetPlayerForRun(p);
    }

    if (anyHas('m_start')) this.beginDraft('FIELD REQUISITION');
    else this.beginLevel();
  }

  /**
   * Race mode treats a wipe as a time penalty instead of ending a long match.
   * Return to the first sector after the latest cleared boss, keeping the
   * crew's fitted build and score but losing banked scrap and the live job.
   */
  recoverRace(checkpoint) {
    this.runOver = false;
    this.finalStats = null;
    this.lives = 3;
    this.cores = 0;
    this.level = Math.max(0, checkpoint | 0);
    this.contract = null;
    this.contractOffers = [];
    this.chapterContract = null;
    this.contractResult = null;
    this.rareRequisition = false;
    this.sbCountdown = false;
    this.draftOrder = [];
    this.sharedOffers = [];
    this.sbOrder = [];
    this.enemies.length = 0; this.pbullets.length = 0; this.rifts.length = 0;
    this.hulls.length = 0; this.shrines.length = 0; this.amalgams.length = 0;
    this.ebullets.length = 0; this.pickups.length = 0; this.beams.length = 0;
    this.spawnQueue.length = 0; this.events.length = 0;
    for (const p of this.players.values()) {
      p.x = WORLD_W / 2 + (p.colorIdx - 1.5) * 90;
      p.y = WORLD_H - 110; p.vx = 0; p.vy = 0;
      p.alive = true; p.out = false; p.respawn = 0; p.invuln = 180; p.ghost = 0;
      p.hp = p.stats.maxHp; p.shield = p.stats.shieldMax; p.shieldT = 0;
      p.cores = 0; p.invested = 0; p.sbPayout = null;
      p.ramHits = new Set(); p.fieldRamHits = new Set();
      p.fireT = 0; p.droneT = 0; p.dashT = 0; p.dashing = 0; p.riftT = 0;
      p.abT = 0; p.arcOn = false; p.arc = null; p.arcRegenT = 0;
      p.fighters = []; p.bay = Math.max(0, p.stats.bay - p.lost); p.fieldT = 0;
      p.golems = []; p.seraph = []; p.stillT = 0; p.choirChannel = 0;
      p.requiemT = 0; p.requiemHeld = false;
      p.fx = { [STATUS.JAM]: 0, [STATUS.SCRAMBLE]: 0, [STATUS.DRAG]: 0 };
      p.input = { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0, ab: 0 };
      if (p.ll) this.healPlayer(p, 0, true);
      for (const w of p.wing) {
        w.hp = 1; w.invuln = WING_SECTOR_GRACE;
        w.x = p.x + w.off; w.y = p.y + 10;
      }
    }
    this.beginLevel();
  }

  beginLevel() {
    this.level += 1;
    this.phase = PHASE.LEVEL_INTRO;
    this.phaseTimer = 2.0;
    this.sectorT = 0;
    const boss = bossForSector(this.level);
    const modifier = this.chapterModifier();
    this.anomaly = anomalyFor(this.seed, this.level,
      modifier === 'supernovas' ? ANOMALY.SUPERNOVA
        : modifier === 'blackouts' ? ANOMALY.BLACKOUT : null);
    this.anomalyMaxTimer = this.anomaly === ANOMALY.SUPERNOVA
      ? supernovaTime(this.players.size) : 0;
    this.anomalyTimer = this.anomalyMaxTimer;
    this.anomalySpent = false;
    // An anomaly owns the sector; it never stacks with a running battle.
    this.ambush = !boss && !this.anomaly && canAmbush(this.level) &&
      this.rng() < (modifier === 'ambushes' ? 0.35 : AMBUSH_CHANCE);
    this.banner = boss ? `SECTOR ${this.level} — ${BOSS_NAMES[boss]}`
      : this.ambush ? 'AMBUSH INCOMING!'
        : this.anomaly ? `SECTOR ${this.level} — ${ANOMALY_NAMES[this.anomaly]}`
          : `SECTOR ${this.level}`;
    if (this.ambush) this.emit('ambush', {});
    this.ebullets.length = 0;
    for (const p of this.players.values()) {
      if (p.out) {
        p.out = false; p.alive = true; p.hp = 1; p.invuln = 150;
        p.lightHalfRespawn = false;
        this.coreOnlyLastLight(p);
      }
      p.picked = null; p.offers = null;
      p.sbStock = null; p.sbBought = []; p.sbReady = false;
      p.fx = { [STATUS.JAM]: 0, [STATUS.SCRAMBLE]: 0, [STATUS.DRAG]: 0 };
      // an escort bought at the Starbase shouldn't be shot off your wing in
      // the opening seconds of the very next sector
      for (const w of p.wing) {
        w.invuln = Math.max(w.invuln, WING_SECTOR_GRACE);
        w.x = p.x + w.off; w.y = p.y + 10;
      }
      // A sector break recalls every sortie — nothing is left stranded in open
      // space — but it does *not* replace the dead. A wing shot to pieces in
      // the last thirty seconds starts the next sector short, and has to
      // rebuild on the clock like any other loss.
      if (p.stats.carrier) {
        p.fighters.length = 0;
        p.bay = Math.max(0, p.stats.bay - p.lost);
        p.fieldT = 0;
      }
    }
    // Veteran's Escort is a recurring reinforcement, not a one-off launch
    // perk. If the wing is already full the free pilot simply stands down.
    if (boss) {
      for (const p of this.players.values()) {
        if (p.meta?.m_wing) this.addWingman(p, { free: true });
      }
    }
    this.spawnLevel(this.level);
  }

  isBossLevel(n) { return bossForSector(n) !== null; }

  spawnLevel(n) {
    const pc = Math.max(1, this.players.size);
    const modifier = this.chapterModifier();
    const hpMult = (1 + (n - 1) * 0.19) * (0.7 + 0.3 * pc) *
      (modifier === 'lean' ? 0.75 : modifier === 'rich' ? 1.35 : 1);
    const spMult = 1 + (n - 1) * 0.03;
    this.enemies.length = 0;
    this.spawnQueue = [];
    this.bossRef = null;

    const bossId = bossForSector(n);
    if (bossId) {
      const tier = n >= 25 ? 1 : (n % 10 === 0 ? 2 : 1);
      if (bossId === 'vizier') {
        // the Vizier never fights alone — two of them, and no telling which
        // one is the original
        const a = this.spawnBoss(bossId, tier, hpMult * 0.62, spMult);
        const b = this.spawnBoss(bossId, tier, hpMult * 0.62, spMult);
        a.sx = WORLD_W * 0.32; b.sx = WORLD_W * 0.68;
        a.x = a.sx; b.x = b.sx;
        a.driftPhase = 0; b.driftPhase = Math.PI;
        a.trickT = 3; b.trickT = 6;
        this.bossRef = a;
        if (modifier === 'praetorian') this.spawnPatrolPraetorian(hpMult, spMult);
        return;
      }
      this.spawnBoss(bossId, tier, hpMult * (modifier === 'imperial_hull' ? 1.10 : 1), spMult);
      // A light escort screen, except for the Emperor which stands alone.
      // This row is the *only* thing hard mode changes about a boss fight —
      // the boss itself, and everything it summons, is untouched.
      if (bossId !== 'emperor') {
        const cols = 6;
        const kind = this.diff.eliteGuard ? ENEMY_KIND.ELITE : ENEMY_KIND.GRUNT;
        for (let c = 0; c < cols; c++) {
          this.spawnFormationEnemy(kind, c + 2, 0, cols + 4, hpMult, spMult, c);
        }
      }
      if (modifier === 'praetorian') this.spawnPatrolPraetorian(hpMult, spMult);
      return;
    }

    if (this.ambush) { this.buildGauntlet(n, hpMult, spMult); return; }
    if (this.anomaly === ANOMALY.ACE) {
      this.spawnAceSquadron(n, hpMult, spMult);
      if (modifier === 'praetorian') this.spawnPatrolPraetorian(hpMult, spMult);
      return;
    }
    if (this.anomaly === ANOMALY.CONVOY) {
      this.spawnCapturedConvoy(n, hpMult, spMult);
      if (modifier === 'praetorian') this.spawnPatrolPraetorian(hpMult, spMult);
      return;
    }

    const cols = Math.min(10, 6 + Math.floor(n / 3));
    const rows = Math.min(5, 2 + Math.floor((n + 1) / 3));
    let order = 0;
    let supports = 0;
    // The nastier archetypes are introduced slowly — early sectors should be
    // grunts and weavers, not a support-backed artillery line.
    const supportCap = n < 6 ? 0 : n < 11 ? 1 : n < 16 ? 2 : 3;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (modifier === 'elite_screen' && (r + c) % 3 === 0) continue;
        let kind = ENEMY_KIND.GRUNT;
        const roll = this.rng();

        if (r === 0) {
          // the back row is where support and artillery hide
          if (supports < supportCap && roll < 0.24) {
            kind = this.rng() < 0.5 ? ENEMY_KIND.WARDER : ENEMY_KIND.CANTOR;
            supports++;
          } else if (n >= 18 && roll > 0.72 && roll < 0.84) {
            kind = ENEMY_KIND.MINE_LAYER;
          } else if (n >= 11 && roll > 0.86) kind = ENEMY_KIND.BASTION;
          else kind = roll < 0.35 + n * 0.015 ? ENEMY_KIND.SHOOTER : ENEMY_KIND.WEAVER;
        } else if (r === 1) {
          kind = roll < 0.3 ? ENEMY_KIND.WEAVER : ENEMY_KIND.GRUNT;
          if (n >= 15 && roll > 0.92) kind = ENEMY_KIND.BASTION;
        } else {
          kind = roll < 0.12 + n * 0.01 ? ENEMY_KIND.WEAVER : ENEMY_KIND.GRUNT;
        }

        // Splitters arrive before the heavy roster: common enough to teach
        // their death burst in sectors 3–4, then thinned by normal promotions.
        if (r > 0 && n >= 3 && roll > 0.82 && roll < 0.94) kind = ENEMY_KIND.SPLITTER;

        if (n >= 5 && roll > 0.94 && !SUPPORT_KINDS.has(kind)) kind = ENEMY_KIND.TANK;
        if (n >= 10 && roll > 0.98 && !SUPPORT_KINDS.has(kind)) kind = ENEMY_KIND.ELITE;
        if (modifier === 'splitters' && kind === ENEMY_KIND.GRUNT)
          kind = ENEMY_KIND.SPLITTER;
        // The whole point of this route is a reliable Splitter line, even
        // late in the run when normal promotions thin rank-and-file hulls.
        if (!(modifier === 'splitters' && kind === ENEMY_KIND.SPLITTER))
          kind = this.promoteKind(kind, n);
        if (modifier === 'captives' && !SUPPORT_KINDS.has(kind) && roll > 0.67 && roll < 0.82)
          kind = ENEMY_KIND.TANK;
        if (modifier === 'elite_screen' && !SUPPORT_KINDS.has(kind) && roll > 0.68)
          kind = ENEMY_KIND.ELITE;
        if (modifier === 'splitters') {
          if (kind === ENEMY_KIND.GRUNT) kind = ENEMY_KIND.SPLITTER;
          if (kind === ENEMY_KIND.BASTION || kind === ENEMY_KIND.MINE_LAYER)
            kind = ENEMY_KIND.SHOOTER;
        }
        this.spawnFormationEnemy(kind, c, r, cols, hpMult, spMult, order++);
      }
    }
    if (this.anomaly === ANOMALY.BOUNTY) this.markBounty();
    if (modifier === 'praetorian') this.spawnPatrolPraetorian(hpMult, spMult);
  }

  spawnPatrolPraetorian(hpMult, spMult) {
    const e = this.spawnFormationEnemy(ENEMY_KIND.PRAETORIAN, 0, 0, 1,
      hpMult, spMult, this.enemies.length);
    e.state = 'guard';
    e.praetorian = true;
    e.x = e.sx;
    e.y = -60;
    e.sy = 155;
  }

  /** A small, dense screen made entirely from the established Elite hull. */
  spawnAceSquadron(n, hpMult, spMult) {
    const count = Math.min(8, 4 + this.players.size + Math.floor(n / 10));
    const cols = Math.min(4, count);
    for (let i = 0; i < count; i++) {
      this.spawnFormationEnemy(ENEMY_KIND.ELITE, i % cols, Math.floor(i / cols), cols,
        hpMult * 0.9, spMult * 1.08, i);
    }
  }

  /** An escort screen followed by one ambushing wave of captive-bearing Tanks. */
  spawnCapturedConvoy(n, hpMult, spMult) {
    const carriers = Math.min(4, Math.max(2, this.players.size + 1));
    const escorts = carriers + 2;
    const corner = (this.rng() * 4) | 0;
    const packX = WORLD_W * (0.34 + this.rng() * 0.32);
    const packY = 125 + this.rng() * 90;

    for (let i = 0; i < escorts; i++) {
      this.spawnFormationEnemy(n >= 9 ? ENEMY_KIND.SHOOTER : ENEMY_KIND.WEAVER,
        i, 0, escorts, hpMult * 0.82, spMult, i);
    }

    // Keep the prisoners off-screen until the escort has had time to settle.
    // One corner, hull type and waypoint make this read as a deliberate convoy
    // ambush rather than a few unrelated Tanks joining the formation.
    for (let i = 0; i < carriers; i++) {
      this.spawnQueue.push({
        at: 2.4 + i * 0.14,
        corner, kind: ENEMY_KIND.TANK,
        packX, packY, slot: i, burst: carriers,
        hpMult: hpMult * 0.88, spMult,
        captive: true, convoy: true,
        warned: false,
      });
    }
    this.emit('ambush', {});
  }

  /** Reinforce one ordinary target and attach a guaranteed crew payout. */
  markBounty() {
    const pool = this.enemies.filter(e => !e.isBoss && !SUPPORT_KINDS.has(e.kind));
    if (!pool.length) return;
    const e = pool[(this.rng() * pool.length) | 0];
    e.bounty = true;
    e.bountyReward = Math.round((90 + this.level * 12) * this.coreMult);
    e.maxHp = Math.max(e.maxHp + 1, Math.round(e.maxHp * 1.8));
    e.hp = e.maxHp;
    e.r += 5;
    e.score += 180 * this.level;
  }

  anomalyState() {
    if (!this.anomaly) return null;
    const out = { k: this.anomaly, n: ANOMALY_NAMES[this.anomaly] };
    if (this.anomaly === ANOMALY.SUPERNOVA) {
      out.t = +Math.max(0, this.anomalyTimer).toFixed(1);
      out.m = this.anomalyMaxTimer;
    } else if (this.anomaly === ANOMALY.CONVOY) {
      out.r = this.enemies.filter(e => e.captive).length
        + this.spawnQueue.filter(q => q.captive).length;
    } else if (this.anomaly === ANOMALY.ACE) {
      out.r = this.enemies.filter(e => e.kind === ENEMY_KIND.ELITE).length;
    } else if (this.anomaly === ANOMALY.BOUNTY) {
      const target = this.enemies.find(e => e.bounty);
      out.r = target ? target.bountyReward : 0;
    }
    return out;
  }

  /**
   * The deadline is absolute: phasing, shields and post-hit immunity cannot
   * shelter a hull from a star. Death still flows through hurtPlayer so shared
   * lives, Last Light's two-life cost, wrecks and respawns remain honest.
   */
  detonateSupernova() {
    if (this.anomalySpent) return;
    this.anomalySpent = true;
    this.anomalyTimer = 0;
    this.emit('supernova', { x: WORLD_W / 2, y: WORLD_H * 0.35 });
    this.enemies.length = 0;
    this.spawnQueue.length = 0;
    this.pbullets.length = 0;
    this.ebullets.length = 0;
    this.pickups.length = 0;
    for (const p of this.players.values()) {
      if (!p.alive || p.out) continue;
      p.invuln = 0;
      p.ghost = 0;
      p.shield = 0;
      if (p.ll) p.ll.mantle = 0;
      this.hurtPlayer(p, Math.max(p.stats.maxHp, LAST_LIGHT.parts.length + 1) + 10);
    }
  }

  // -- running battles -----------------------------------------------------
  /**
   * A gauntlet sector. Nothing holds formation: raiders pour in from the four
   * corners in timed waves, strafe across the field, make a ramming pass and
   * then run for the edge. Anything that escapes is gone — and takes its
   * salvage with it — so the pressure is to kill them before they leave.
   */
  buildGauntlet(n, hpMult, spMult) {
    const pc = Math.max(1, this.players.size);
    const total = Math.round((22 + n * 2.1) * (0.65 + 0.35 * pc));
    let at = 1.6;
    let corner = (this.rng() * 4) | 0;

    while (this.spawnQueue.length < total) {
      // bigger packs, arriving tightly together, with a longer breather between
      const burst = 4 + ((this.rng() * 4) | 0);
      corner = (corner + 1 + ((this.rng() * 3) | 0)) % 4;
      // one shared waypoint and one shared hull per pack, so a wave flies in
      // as a recognisable formation rather than a mixed rabble
      const packX = WORLD_W * (0.22 + this.rng() * 0.56);
      const packY = 110 + this.rng() * 170;
      const kind = this.gauntletKind(n);
      for (let i = 0; i < burst && this.spawnQueue.length < total; i++) {
        this.spawnQueue.push({
          at: at + i * 0.11,
          corner, kind,
          packX, packY, slot: i, burst,
          hpMult, spMult,
          warned: false,
        });
      }
      at += 1.9 + this.rng() * 1.0 - Math.min(0.6, n * 0.02);
    }
  }

  gauntletKind(n) {
    const r = this.rng();
    if (n >= 12 && r > 0.94) return ENEMY_KIND.ELITE;
    if (n >= 8 && r > 0.88) return ENEMY_KIND.BASTION;
    if (n >= 5 && r > 0.80) return ENEMY_KIND.TANK;
    if (n >= 6 && r > 0.74) return this.rng() < 0.5 ? ENEMY_KIND.WARDER : ENEMY_KIND.CANTOR;
    if (r > 0.55) return ENEMY_KIND.SHOOTER;
    if (r > 0.28) return ENEMY_KIND.WEAVER;
    return ENEMY_KIND.GRUNT;
  }

  /**
   * Throw an immediate pack of raiders in from one corner. Used by the
   * ascendant Emperor to fold ambushes into the throne fight.
   */
  ambushBurst(n = 5, level = this.level) {
    const pc = Math.max(1, this.players.size);
    const hpMult = (1 + (level - 1) * 0.19) * (0.7 + 0.3 * pc);
    const corner = (this.rng() * 4) | 0;
    const c = CORNERS[corner];
    const packX = WORLD_W * (0.25 + this.rng() * 0.5);
    const packY = 120 + this.rng() * 150;
    const kind = this.gauntletKind(level);
    this.emit('incoming', { x: c.x, y: c.y });
    for (let i = 0; i < n; i++) {
      this.spawnRaider({
        corner, kind,
        packX, packY, slot: i, burst: n,
        hpMult, spMult: 1 + (level - 1) * 0.03,
      });
    }
  }

  /** Release anything whose time has come, and warn just before it arrives. */
  stepSpawnQueue(dt) {
    for (let i = this.spawnQueue.length - 1; i >= 0; i--) {
      const q = this.spawnQueue[i];
      if (!q.warned && this.sectorT >= q.at - 0.8) {
        q.warned = true;
        const c = CORNERS[q.corner];
        this.emit('incoming', { x: c.x, y: c.y });
      }
      if (this.sectorT >= q.at) {
        this.spawnRaider(q);
        this.spawnQueue.splice(i, 1);
      }
    }
  }

  spawnRaider(q) {
    const modifier = this.chapterModifier();
    const kind = modifier === 'splitters' && q.kind === ENEMY_KIND.GRUNT
      ? ENEMY_KIND.SPLITTER
      : modifier === 'splitters' && (q.kind === ENEMY_KIND.BASTION || q.kind === ENEMY_KIND.MINE_LAYER)
        ? ENEMY_KIND.SHOOTER : q.kind;
    const a = ARCHETYPES[kind];
    const c = CORNERS[q.corner];
    const hp = Math.max(1, Math.round(a.hp * q.hpMult));
    // the pack shares a waypoint, each raider offset a little within it
    const spread = 46;
    const off = (q.slot ?? 0) - ((q.burst ?? 1) - 1) / 2;
    const midX = clamp((q.packX ?? WORLD_W / 2) + off * spread, 120, WORLD_W - 120);
    const midY = clamp((q.packY ?? 160) + Math.abs(off) * 18, 90, WORLD_H * 0.45);
    return this.addEnemy({
      id: this.id(), kind, r: a.r,
      hp, maxHp: hp,
      speed: a.speed * q.spMult * 0.82,        // raiders fly a touch slower now
      x: c.x, y: c.y, vx: 0, vy: 0,
      state: 'runIn',
      p0x: c.x, p0y: c.y,
      p1x: c.cx, p1y: c.cy,
      p2x: midX, p2y: midY,
      rt: 0, rdur: 2.3 + this.rng() * 0.8,
      ramT: 0, outSign: c.x < WORLD_W / 2 ? 1 : -1,
      t: 0, sx: midX, sy: midY, cols: 8,
      fireT: 0.6 + this.rng() * 1.2,
      fireRate: a.fire,
      diveW: 0,
      aura: a.aura || 0,
      score: a.score, cores: a.cores,
      shielded: 0, buffed: 0,
      stunT: 0, slowT: 0, burnT: 0, burnD: 0,
      captive: !!q.captive || (modifier === 'captives' && kind === ENEMY_KIND.TANK &&
        this.rng() < 0.24),
      convoy: !!q.convoy,
      flash: 0, raider: true,
    });
  }

  /**
   * Past the Warden the rank and file thin out: grunts and weavers get
   * promoted into heavier ships, and the closer the crew gets to the Vizier
   * the less cannon fodder there is to hide behind.
   */
  promoteKind(kind, n) {
    if (kind !== ENEMY_KIND.GRUNT && kind !== ENEMY_KIND.WEAVER && kind !== ENEMY_KIND.SPLITTER) return kind;
    // Hard mode opens the promotion ladder far earlier and leans on it much
    // harder — the sector you fight in stays the same, the roster does not.
    const d = this.diff;
    const chance = n < d.promoteFrom ? 0
      : Math.min(0.9, (n < 16 ? 0.25 : n < 21 ? 0.45 : 0.65) + d.promoteBoost);
    if (chance === 0 || this.rng() >= chance) return kind;

    // deeper sectors promote further up the ladder
    const table = n < 16
      ? [[ENEMY_KIND.SHOOTER, 6], [ENEMY_KIND.TANK, 3], [ENEMY_KIND.BASTION, 1]]
      : n < 21
        ? [[ENEMY_KIND.SHOOTER, 4], [ENEMY_KIND.TANK, 4], [ENEMY_KIND.BASTION, 2], [ENEMY_KIND.ELITE, 1]]
        : [[ENEMY_KIND.SHOOTER, 2], [ENEMY_KIND.TANK, 4], [ENEMY_KIND.BASTION, 3], [ENEMY_KIND.ELITE, 3]];
    const total = table.reduce((s, [, w]) => s + w, 0);
    let r = this.rng() * total;
    for (const [k, w] of table) { r -= w; if (r <= 0) return k; }
    return kind;
  }

  slotPos(col, row, cols) {
    const spacing = Math.min(96, (WORLD_W - 240) / Math.max(1, cols - 1 || 1));
    const x = WORLD_W / 2 + (col - (cols - 1) / 2) * spacing;
    const y = 120 + row * 66;
    return { x, y };
  }

  spawnFormationEnemy(kind, col, row, cols, hpMult, spMult, order) {
    if (this.chapterModifier() === 'splitters') {
      if (kind === ENEMY_KIND.GRUNT) kind = ENEMY_KIND.SPLITTER;
      if (kind === ENEMY_KIND.BASTION || kind === ENEMY_KIND.MINE_LAYER)
        kind = ENEMY_KIND.SHOOTER;
    }
    const a = ARCHETYPES[kind];
    const slot = this.slotPos(col, row, cols);
    const fromLeft = order % 2 === 0;
    const hp = Math.max(1, Math.round(a.hp * hpMult));
    return this.addEnemy({
      id: this.id(), kind, r: a.r,
      hp, maxHp: hp,
      speed: a.speed * spMult,
      x: fromLeft ? -60 - (order % 6) * 55 : WORLD_W + 60 + (order % 6) * 55,
      y: 40 + (order % 4) * 30,
      vx: 0, vy: 0,
      state: 'entering',
      t: -order * 0.09,
      slotCol: col, slotRow: row, cols,
      sx: slot.x, sy: slot.y,
      fireT: 1.5 + this.rng() * 3,
      fireRate: a.fire,
      diveW: a.dive,
      aura: a.aura || 0,
      score: a.score, cores: a.cores,
      wobble: this.rng() * TAU,
      shielded: 0, buffed: 0,
      stunT: 0, slowT: 0, burnT: 0, burnD: 0,
      // a rare Tank is hauling a captured escort — free it by killing the Tank
      captive: kind === ENEMY_KIND.TANK && this.rng() <
        (this.chapterModifier() === 'captives' ? 0.24 : CAPTIVE_CHANCE),
      flash: 0,
    });
  }

  // -- bosses --------------------------------------------------------------
  spawnBoss(bossId, tier, hpMult, spMult) {
    const def = BOSSES[bossId];
    const hp = Math.round(def.baseHp * hpMult * (1 + (tier - 1) * def.hpPerTier));
    const b = this.addEnemy({
      id: this.id(), kind: ENEMY_KIND.BOSS, bt: bossId, r: def.radius + (tier - 1) * 4,
      hp, maxHp: hp, speed: 0.5 * spMult,
      x: WORLD_W / 2, y: -140, vx: 0, vy: 0,
      state: 'entering', t: 0,
      sx: WORLD_W / 2, sy: 170,
      tier, phase: 0, atkT: 3, spin: 0,
      cloak: 0, chargeT: 0, returning: 0, driftPhase: this.rng() * TAU,
      score: 3000 * tier, cores: 200 * tier,
      isBoss: true, flash: 0, fireRate: 0, diveW: 0,
      shielded: 0, buffed: 0,
    });
    def.spawn?.(this, b);
    this.bossRef = b;
    this.emit('boss', { bt: bossId, tier });
    return b;
  }

  guardsOf(b) { return this.enemies.filter(e => e.guardOf === b.id && !e.decoy); }
  decoysOf(b) { return this.enemies.filter(e => e.guardOf === b.id && e.decoy); }

  spawnMinion(b, { dive = false, orbit = false, weak = false, index = 0, count = 1 } = {}) {
    // A boss's own summons are part of its kit and never change with
    // difficulty — hard mode only swaps the escort row it arrives with.
    const kind = ENEMY_KIND.MINION;
    const a = ARCHETYPES[kind];
    const hp = weak ? 1 : Math.max(1, Math.round(a.hp * (1 + this.level * 0.12) * (orbit ? 3 : 1)));
    // Summoned escorts each get their own slot in a line across the top, so a
    // wave that survives its dive re-forms spread out instead of stacking up.
    const spacing = Math.min(160, (WORLD_W - 260) / Math.max(1, count));
    const sx = clamp(WORLD_W / 2 + (index - (count - 1) / 2) * spacing, 130, WORLD_W - 130);
    return this.addEnemy({
      id: this.id(), kind, r: a.r + (orbit ? 3 : 0),
      hp, maxHp: hp, speed: a.speed,
      x: b.x, y: b.y, vx: 0, vy: 0,
      state: orbit ? 'orbit' : 'diving',
      guardOf: orbit ? b.id : undefined,
      orbitIndex: index, orbitCount: count, orbitR: 118,
      t: 0, sx, sy: 140 + (index % 2) * 44, cols: 8,
      dvx: (this.rng() - 0.5) * 500, dvy: 300, curve: (this.rng() - 0.5) * 300,
      fireT: 3, fireRate: a.fire, diveW: a.dive,
      // A boss that can summon is a boss that can print scrap and repairs, and
      // the three that do it can do it all fight. Their summons are a threat to
      // be cleared, not a resource — killing them still counts for the tally and
      // for contracts, it just does not pay. Marked at the spawn rather than
      // tested by kind at the drop, so the reason travels with the enemy.
      score: a.score, cores: 0, barren: 1, flash: 0,
      shielded: 0, buffed: 0,
      stunT: 0, slowT: 0, burnT: 0, burnD: 0,
    });
  }

  spawnPraetorian(b, index, count, { escort = false } = {}) {
    const a = ARCHETYPES[ENEMY_KIND.PRAETORIAN];
    const hp = Math.round(a.hp * (1 + this.level * 0.16) * (0.7 + 0.3 * Math.max(1, this.players.size)));
    return this.addEnemy({
      id: this.id(), kind: ENEMY_KIND.PRAETORIAN, r: a.r,
      hp, maxHp: hp, speed: a.speed,
      x: b.x + (index - (count - 1) / 2) * 200, y: b.y + 90,
      vx: 0, vy: 0,
      state: 'guard', guardOf: b.id, praetorian: true, escort,
      orbitIndex: index, orbitCount: count, orbitR: 200,
      t: this.rng() * 4,
      fireT: 1 + this.rng() * 2, fireRate: a.fire, diveW: 0,
      score: a.score, cores: a.cores, flash: 0,
      shielded: 0, buffed: 0,
    });
  }

  // -- draft ---------------------------------------------------------------
  /** How many cards this pilot sees. The Black Ledger is worth one extra. */
  draftSlotsFor(p) { return 3 + (p.meta?.m_risk ? 1 : 0); }

  /** How many items are on this pilot's Starbase shelf. */
  stockSlotsFor(p) { return 3 + (p.meta?.m_stock ? 2 : 0); }

  beginDraft(label) {
    this.phase = PHASE.DRAFT;
    this.phaseTimer = 30;
    const tier = this.rareRequisition;          // false | 'uncommon' | 'rare'
    this.banner = tier ? `${String(tier).toUpperCase()} REQUISITION` : (label || 'CHOOSE AN UPGRADE');
    const pilots = [...this.players.values()];
    if (this.coopetition) {
      this.draftOrder = this.choiceOrder();
      const leader = this.players.get(this.draftOrder[0]) || pilots[0];
      const slots = pilots.length === MAX_PLAYERS ? 4 : 3;
      this.sharedOffers = leader ? rollOffers(leader, slots, this.rng, {
        ...(tier ? { rarity: tier, contraband: tier === 'rare' ? CONTRABAND_REQUISITION : 0 } : {}),
        players: pilots,
      }) : [];
      for (const p of pilots) { p.offers = this.sharedOffers; p.picked = null; }
    } else for (const p of pilots) {
      // the Black Ledger widens its owner's draft, not the whole crew's
      // only the rare tier smuggles contraband; that is what makes it the prize
      p.offers = rollOffers(p, this.draftSlotsFor(p), this.rng,
        tier ? { rarity: tier, contraband: tier === 'rare' ? CONTRABAND_REQUISITION : 0 } : {});
      p.picked = null;
    }
    if (tier) this.rareRequisition = false;
  }

  choose(playerId, upgradeId) {
    const p = this.players.get(playerId);
    if (!p || this.phase !== PHASE.DRAFT || p.picked) return false;
    if (this.coopetition && this.draftOrder[0] !== playerId) return false;
    if (!p.offers?.some(o => o.id === upgradeId)) return false;
    const u = getUpgrade(upgradeId);
    if (!u) return false;
    p.picked = upgradeId;
    this.applyUpgrade(p, u);
    this.emit('pick', { p: playerId });
    if (this.coopetition) {
      this.sharedOffers = this.sharedOffers.filter(o => o.id !== upgradeId);
      this.draftOrder.shift();
      for (const q of this.players.values()) if (!q.picked) q.offers = this.sharedOffers;
      if (this.draftOrder.length) this.phaseTimer = 30;
      else this.phaseTimer = Math.min(this.phaseTimer, 1.2);
    } else if ([...this.players.values()].every(q => q.picked)) {
      this.phaseTimer = Math.min(this.phaseTimer, 1.2);
    }
    return true;
  }

  /**
   * Requisition Slip. Hands the refit to a random *other* pilot — the whole
   * point is that you cannot choose, so it is a gamble on the crew rather than
   * on yourself. Flying alone there is nobody else to sign it over to, so it
   * comes back to you.
   */
  giftRefit(p) {
    const others = [...this.players.values()].filter(q => q !== p && !q.out);
    const to = others.length
      ? others[Math.min(others.length - 1, (this.rng() * others.length) | 0)]
      : p;
    to.stats.maxHp += 1;
    to.hp = Math.min(to.stats.maxHp, to.hp + 1);
    if (to.ll) this.reconcileLastLightMax(to, to.stats.maxHp, to.hp);
    to.stats.speed *= 1.1;
    this.emit('gift', { x: to.x, y: to.y, c: to.colorIdx, from: p.colorIdx, self: to === p ? 1 : 0 });
    return to;
  }

  /** How far Redshift has wound up: 0 when freshly hit, 1 after a clean run. */
  rampK(p) {
    if (!p.stats.ramp) return 0;
    return Math.min(1, (p.rampT || 0) / RAMP_FULL);
  }

  /**
   * Record a crew-wide achievement. Fires once per run and rides out on the
   * event stream, which is what the server watches to write it to profiles.
   */
  award(id) {
    if (this.awards.has(id)) return false;
    this.awards.add(id);
    this.emit('achieve', { id });
    return true;
  }

  /** Blood Tithe — the crew pays for your armour plate. */
  titheHull(p) {
    for (const q of this.players.values()) {
      if (q === p) continue;
      q.stats.maxHp = Math.max(1, q.stats.maxHp - 1);
      q.hp = Math.min(q.hp, q.stats.maxHp);
      if (q.ll) this.reconcileLastLightMax(q, q.stats.maxHp, q.hp);
      this.emit('hurt', { x: q.x, y: q.y, c: q.colorIdx });
    }
  }

  applyUpgrade(p, u) {
    p.upgradeCounts[u.id] = (p.upgradeCounts[u.id] || 0) + 1;
    p.upgradeList.push({ id: u.id, name: u.name, rarity: u.rarity });
    u.apply(p, this);
    p.stats.maxHp = Math.max(1, Math.round(p.stats.maxHp));
    p.hp = clamp(p.hp, 1, p.stats.maxHp);
    if (p.ll) {
      // Locksight cannot turn a composite flagship into a one-pixel hull. It
      // strips every reinforced core point, then seals one real capability.
      if (u.id === 'locksight') {
        p.ll.coreMax = 1; p.ll.coreHp = 1;
        this.disableLastLightPart(p, true);
      } else this.reconcileLastLightMax(p, p.stats.maxHp, p.hp);
    }
    if (p.stats.shieldMax > p.shield) p.shield = p.stats.shieldMax;
  }

  autoPickRemaining() {
    if (this.coopetition) {
      const current = this.players.get(this.draftOrder[0]);
      if (current?.offers?.length) this.choose(current.id, current.offers[0].id);
      return;
    }
    for (const p of this.players.values()) {
      if (!p.picked && p.offers?.length) this.choose(p.id, p.offers[0].id);
    }
  }

  // -- contracts -----------------------------------------------------------
  chapterModifier() {
    if (!this.chapterContract || this.level > this.chapterContract.endLevel) return null;
    return getContract(this.chapterContract.id)?.modifier || null;
  }

  acceptContract(playerId, id) {
    if (this.phase !== PHASE.STARBASE || this.contract) return false;
    if (!this.contractOffers.some(o => o.id === id)) return false;
    const c = getContract(id);
    if (!c) return false;
    this.contract = { id: c.id, sectorsHeld: 0 };
    this.chapterContract = { id: c.id, endLevel: Math.min(FINAL_SECTOR, this.level + 5) };
    this.contractResult = null;
    this.ctr = this.freshCounters();
    this.contractOffers = [];
    this.emit('contract', { p: playerId });
    return true;
  }

  /** Cheap per-tick check so a blown contract fails the moment it's blown. */
  checkContractFailure() {
    if (!this.contract || this.contract.failed) return;
    const c = getContract(this.contract.id);
    if (c?.fail(this)) {
      this.contract.failed = true;
      this.emit('contractfail', {});
    }
  }

  /** Judged when a sector is cleared. */
  settleContract() {
    if (!this.contract) return;
    const c = getContract(this.contract.id);
    if (!c) { this.contract = null; return; }
    this.contract.sectorsHeld++;

    const bossCleared = this.isBossLevel(this.level);
    const finished = c.scope === 'sector' || bossCleared;

    if (!this.contract.failed && c.done(this)) {
      this.payContract(c);
      return;
    }
    if (this.contract.failed || finished) {
      if (!this.contract.failed) this.emit('contractfail', {});
      this.contractResult = { id: c.id, outcome: 'FAILED' };
      this.contract = null;
    }
  }

  payContract(c) {
    this.contractsDone++;
    if (c.reward.kind === 'medal') {
      this.medals += c.reward.v;
    } else if (c.reward.kind === 'rare' || c.reward.kind === 'uncommon') {
      this.rareRequisition = c.reward.kind;
    } else {
      const v = typeof c.reward.v === 'function' ? c.reward.v(this) : c.reward.v;
      this.awardCores(v, null, { crew: true });
    }
    this.contractResult = { id: c.id, outcome: 'FULFILLED' };
    this.contract = null;
    this.emit('contractdone', { k: c.reward.kind });
  }

  contractState() {
    const id = this.contract?.id || this.contractResult?.id;
    if (!id) return null;
    const c = getContract(id);
    if (!c) return null;
    const outcome = this.contractResult?.outcome || (this.contract?.failed ? 'FAILED' : null);
    return {
      n: c.name,
      p: outcome || c.progress(this),
      f: outcome === 'FAILED' ? 1 : 0,
      done: outcome === 'FULFILLED' ? 1 : 0,
      s: c.scope,
      mod: c.modifierText,
      left: this.chapterContract ? Math.max(0, this.chapterContract.endLevel - this.level) : 0,
    };
  }

  // -- starbase ------------------------------------------------------------
  beginStarbase() {
    this.phase = PHASE.STARBASE;
    // The previous chapter's card and encounter rules end only on docking.
    this.chapterContract = null;
    this.contractResult = null;
    // No clock until somebody calls it. Shore leave lasts as long as the crew
    // wants; the countdown only starts when the first pilot undocks.
    this.sbCountdown = false;
    this.phaseTimer = STARBASE_COUNTDOWN;
    this.banner = '';
    this.ebullets.length = 0;
    this.pbullets.length = 0;
    this.rifts.length = 0;          // no doors left open across a dock
    this.hulls.length = 0; this.shrines.length = 0; this.amalgams.length = 0;
    const rarity = this.rareRequisition || undefined;   // 'uncommon' | 'rare'
    for (const p of this.players.values()) {
      // Starcoin positions belong to the pilot who paid for them. Every pilot
      // can therefore hold and settle one without locking the crew out.
      p.sbPayout = null;
      if (p.invested > 0) {
        // round the multiplier once and pay off *that*, so the figure shown
        // to this pilot is exactly the one their personal position paid on.
        const mult = +(INVEST_MIN + this.rng() * (INVEST_MAX - INVEST_MIN)).toFixed(2);
        const paid = Math.round(investCost(this.level) * mult);
        p.cores += paid;
        p.sbPayout = { staked: p.invested, paid, mult };
        p.invested = 0;
        this.emit('payout', { p: p.id, paid, up: paid >= p.sbPayout.staked ? 1 : 0 });
      }
      if (p.out) { p.out = false; p.alive = true; p.hp = 1; }
      p.shield = p.stats.shieldMax;          // the dock tops your barrier up
      p.shieldT = 0;
      p.sbStock = rollStock(p, this.level, this.rng, this.stockSlotsFor(p), rarity);
      p.sbBought = [];
      p.sbReady = false;
      p.sbRerolls = 0;
      p.sbTips = 0;                  // the bar tab is settled between visits
      p.sbFreeRerolls = p.stats.freeReroll ? 1 : 0;
    }
    this.sbOrder = [];
    if (rarity) this.rareRequisition = false;
    this.contractOffers = this.contract ? [] : rollContracts(this, 2);
    this.emit('starbase', { rare: rarity ? 1 : 0 });
  }

  starbaseState(player) { return stockFor(this, player); }

  /** id is either `up:<upgradeId>` or `svc:<serviceId>`. Wallets are personal. */
  buy(playerId, itemId) {
    const p = this.players.get(playerId);
    if (!p || this.phase !== PHASE.STARBASE || typeof itemId !== 'string') return false;

    if (itemId.startsWith('up:')) {
      const upId = itemId.slice(3);
      const idx = (p.sbStock || []).findIndex(s => s.id === upId);
      if (idx < 0) return false;
      const item = p.sbStock[idx];
      const u = getUpgrade(upId);
      if (!u) return false;
      if (!this.spendCores(p, item.cost)) return false;
      p.sbStock.splice(idx, 1);
      p.sbBought.push({ id: u.id, name: u.name });
      this.applyUpgrade(p, u);
      this.emit('buy', { p: playerId, k: 'up' });
      return true;
    }

    if (!itemId.startsWith('svc:')) return false;
    const svc = itemId.slice(4);

    if (svc === 'repair') {
      if (p.hp >= p.stats.maxHp && !(p.ll?.lost.length)) return false;
      const cost = p.stats.freeRepair ? 0 : servicePrice('repair', this.level);
      if (!this.spendCores(p, cost)) return false;
      this.healPlayer(p, 1);
      this.emit('buy', { p: playerId, k: 'repair' });
      return true;
    }

    if (svc === 'life') {
      const cost = servicePrice('life', this.level, this.livesBought);
      if (!this.spendCores(p, cost)) return false;
      this.lives += 1;
      this.livesBought += 1;
      this.emit('buy', { p: playerId, k: 'life' });
      return true;
    }

    if (svc === 'charge') {
      // the same test the shop greys the card out with
      if (chargeBlocked(p)) return false;
      const cost = servicePrice('charge', this.level, p.charges);
      if (!this.spendCores(p, cost)) return false;
      p.charges++;
      this.emit('buy', { p: playerId, k: 'charge' });
      return true;
    }

    if (svc === 'wingman') {
      if (p.wing.length >= MAX_WINGMEN) return false;
      const cost = servicePrice('wingman', this.level, p.wingBought || 0);
      if (!this.spendCores(p, cost)) return false;
      p.wingBought = (p.wingBought || 0) + 1;
      this.addWingman(p);
      this.emit('buy', { p: playerId, k: 'wingman' });
      return true;
    }

    if (svc === 'reroll') {
      const free = p.sbFreeRerolls > 0;
      const cost = free ? 0 : servicePrice('reroll', this.level, p.sbRerolls || 0);
      if (!this.spendCores(p, cost)) return false;
      if (free) p.sbFreeRerolls--;
      else p.sbRerolls = (p.sbRerolls || 0) + 1;
      p.sbStock = rollStock(p, this.level, this.rng, this.stockSlotsFor(p));
      this.emit('buy', { p: playerId, k: 'reroll' });
      return true;
    }

    // Invest in Starcoin — each pilot owns one independent position.
    if (svc === 'invest') {
      if (p.invested > 0 || this.level + 1 >= FINAL_SECTOR) return false;
      const cost = investCost(this.level);
      if (!this.spendCores(p, cost)) return false;
      p.invested = cost;
      this.investCount++;
      if (this.investCount >= 3) this.award('speculator');
      this.emit('buy', { p: playerId, k: 'invest' });
      return true;
    }

    // Tip the Server — cheap, repeatable, and the only luck you can simply buy
    if (svc === 'tip') {
      const cost = servicePrice('tip', this.level, p.sbTips || 0);
      if (!this.spendCores(p, cost)) return false;
      p.sbTips = (p.sbTips || 0) + 1;
      this.tipCount++;                     // the bar tab resets, the run total does not
      if (this.tipCount >= 12) this.award('generous');
      p.stats.luck += TIP_LUCK;
      this.emit('tip', { p: playerId, x: p.x, y: p.y, c: p.colorIdx });
      this.emit('buy', { p: playerId, k: 'tip' });
      return true;
    }
    return false;
  }

  setStarbaseReady(playerId, v) {
    const p = this.players.get(playerId);
    if (!p || this.phase !== PHASE.STARBASE) return;
    p.sbReady = !!v;

    const anyReady = [...this.players.values()].some(q => q.sbReady);
    if (anyReady && !this.sbCountdown) {
      this.sbCountdown = true;
      this.phaseTimer = STARBASE_COUNTDOWN;
      this.emit('undock', {});
    } else if (!anyReady) {
      // everyone stood down again — put the clock away
      this.sbCountdown = false;
      this.phaseTimer = STARBASE_COUNTDOWN;
    }
    if (anyReady && [...this.players.values()].every(q => q.sbReady)) {
      this.phaseTimer = Math.min(this.phaseTimer, 1.0);
    }
  }

  // -- main step -----------------------------------------------------------
  step(dt) {
    this.tick++;
    switch (this.phase) {
      case PHASE.LOBBY: return;
      case PHASE.LEVEL_INTRO:
        this.phaseTimer -= dt;
        this.stepPlayers(dt, true);
        if (this.phaseTimer <= 0) { this.phase = PHASE.COMBAT; this.banner = ''; }
        return;
      case PHASE.COMBAT:
        this.stepCombat(dt);
        return;
      case PHASE.LEVEL_CLEAR:
        this.phaseTimer -= dt;
        this.stepPlayers(dt, false);
        this.stepBullets(dt);
        this.stepPickups(dt);
        if (this.phaseTimer <= 0) this.afterClear();
        return;
      case PHASE.DRAFT:
        this.phaseTimer -= dt;
        if (this.phaseTimer <= 0) {
          this.autoPickRemaining();
          if (!this.coopetition || this.draftOrder.length === 0) this.nextSector();
        }
        return;
      case PHASE.STARBASE:
        if (!this.sbCountdown) return;          // the clock waits for the crew
        this.phaseTimer -= dt;
        if (this.phaseTimer <= 0) this.nextSector();
        return;
      default:
        return;
    }
  }

  afterClear() {
    if (this.level >= FINAL_SECTOR) { this.phase = PHASE.VICTORY; this.finish(true); return; }
    if (this.isBossLevel(this.level)) this.beginStarbase();
    else this.beginDraft('CHOOSE AN UPGRADE');
  }

  nextSector() {
    if (this.level >= FINAL_SECTOR) { this.phase = PHASE.VICTORY; this.finish(true); }
    else this.beginLevel();
  }

  stepCombat(dt) {
    this.formT += dt;
    this.sectorT += dt;
    if (this.anomaly === ANOMALY.SUPERNOVA && !this.anomalySpent) {
      this.anomalyTimer -= dt;
      if (this.anomalyTimer <= 0) this.detonateSupernova();
    }
    for (let i = this.beams.length - 1; i >= 0; i--) {
      this.beams[i].t -= dt;
      if (this.beams[i].t <= 0) this.beams.splice(i, 1);
    }
    this.stepPlayers(dt, false);
    this.stepRifts(dt);
    this.stepHulls(dt);
    this.stepShrines(dt);
    this.stepAmalgams(dt);
    this.stepWebs(dt);
    this.stepEnemies(dt);
    this.stepBullets(dt);
    this.stepSpawnQueue(dt);
    this.stepPickups(dt);
    this.collide();
    this.checkContractFailure();

    // a running battle isn't over until the last wave has come and gone
    if (this.enemies.length === 0 && this.spawnQueue.length === 0) {
      this.phase = PHASE.LEVEL_CLEAR;
      this.phaseTimer = 2.6;
      this.banner = this.level >= FINAL_SECTOR ? 'THE THRONE IS EMPTY' : 'SECTOR CLEAR';
      this.score += 250 * this.level;
      const bonus = Math.round(30 * this.level * this.coreMult);
      this.awardCores(bonus, null, { crew: true });
      this.ctr.cores += bonus;
      // Triage Protocol pays out the moment the sector is quiet
      for (const q of this.players.values()) {
        if (q.out || !q.alive || !q.stats.sectorHeal) continue;
        const before = q.hp;
        this.healPlayer(q, q.stats.sectorHeal);
        if (q.hp > before) this.emit('spawn', { x: q.x, y: q.y, c: q.colorIdx });
      }
      this.emit('clear', {});
      this.settleContract();
    }
  }

  // -- players -------------------------------------------------------------
  /** Damage every enemy intersected by a dash or instantaneous translation. */
  ramPath(p, ax, ay, bx, by, hit = new Set()) {
    if (!(p?.stats?.dashDamage > 0)) return;
    const prow = Math.max(5, this.hitRadius(p) * 0.65);
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (hit.has(e.id) || (e.state === 'entering' && e.t < 0)) continue;
      const reach = prow + e.r;
      if (segmentDist2(ax, ay, bx, by, e.x, e.y) > reach * reach) continue;
      hit.add(e.id);
      if (this.hurtEnemy(e, p.stats.dashDamage, p, p)) {
        this.killEnemy(e, p);
        this.enemies.splice(i, 1);
      }
    }
  }

  stepPlayers(dt, frozen) {
    const alive = this.alivePlayers();
    for (const p of this.players.values()) {
      if (p.invuln > 0) p.invuln -= dt * 60;
      if (p.ghost > 0) p.ghost -= dt;
      if (p.abT > 0) p.abT -= dt;
      if (p.riftT > 0) p.riftT -= dt;
      this.stepChoir(p, dt);
      this.stepLastLight(p, dt);
      if (p.snareT > 0) {
        p.snareT -= dt;
        if (p.snareT <= 0) this.emit('snareoff', { x: p.x, y: p.y, c: p.colorIdx });
      }
      this.stepBarrier(p, dt);
      for (const k of Object.keys(p.fx)) if (p.fx[k] > 0) p.fx[k] = Math.max(0, p.fx[k] - dt);

      if (!p.alive) {
        if (!p.out) {
          p.respawn -= dt;
          if (p.respawn <= 0) {
            p.alive = true;
            // A squadron doesn't come back whole — only as many wings as it
            // can scrape together, however big the formation used to be.
            p.hp = p.stats.squad
              ? Math.min(p.stats.maxHp, p.stats.regroup)
              : p.stats.maxHp;
            if (p.stats.lastLight) {
              if (p.lightHalfRespawn) this.halfRespawnLastLight(p);
              else this.healPlayer(p, 0, true);
              p.lightHalfRespawn = false;
            }
            p.shield = p.stats.shieldMax;
            p.invuln = 140;
            p.x = clamp(p.x, 60, WORLD_W - 60);
            p.y = WORLD_H - 110;
            this.emit('spawn', { x: p.x, y: p.y, c: p.colorIdx });
          }
        }
        continue;
      }

      const inp = p.input;
      const flip = p.fx[STATUS.SCRAMBLE] > 0 ? -1 : 1;
      const ax = ((inp.r ? 1 : 0) - (inp.l ? 1 : 0)) * flip;
      const ay = ((inp.d ? 1 : 0) - (inp.u ? 1 : 0)) * flip;
      const len = Math.hypot(ax, ay) || 1;
      const drag = p.fx[STATUS.DRAG] > 0 ? 0.55 : 1;
      // A marksman plants to shoot. Holding the trigger costs the Lancer its
      // legs, and gives them straight back the moment it lets go — a dash is a
      // decision rather than a shot, so it stays at full speed.
      const braced = (p.stats.marksman && p.input.f && p.dashing <= 0) ? RAIL.fireSlow : 1;
      const choirSlow = p.stats.reliquary && p.choirChannel ? CHOIR.channelSlow : 1;
      const engines = p.stats.lastLight
        ? (this.lightOnline(p, 'engineL') ? 1 : 0) + (this.lightOnline(p, 'engineR') ? 1 : 0) : 0;
      const lightSpeed = 1 + engines * LAST_LIGHT.engineSpeed;
      const lightDashDist = 1 + engines * LAST_LIGHT.engineDashDist;
      const spd = p.stats.speed * lightSpeed * (1 + RAMP_SPEED * this.rampK(p))
        * drag * braced * choirSlow * (p.dashing > 0 ? 3.1 * p.stats.dashDist * lightDashDist : 1);
      const accel = p.dashing > 0 ? 1 : 14 * dt;
      p.vx += ((ax / len) * spd - p.vx) * Math.min(1, accel);
      p.vy += ((ay / len) * spd - p.vy) * Math.min(1, accel);

      if (frozen) { p.vx *= 0.85; p.vy *= 0.85; }
      const wasDashing = p.dashing > 0;
      const oldX = p.x, oldY = p.y;
      const bounds = this.lightBounds(p);
      p.x = clamp(p.x + p.vx * dt, bounds.x, WORLD_W - bounds.x);
      p.y = clamp(p.y + p.vy * dt, PLAYER_BAND_TOP + bounds.up, WORLD_H - bounds.down);
      if (wasDashing) this.ramPath(p, oldX, oldY, p.x, p.y, p.ramHits);

      // Moxie bleeds back toward its floor whenever the pressure comes off
      if (p.stats.squad) {
        p.moxie = Math.max(SQUAD.moxieMin, (p.moxie ?? SQUAD.moxieMin) - SQUAD.moxieDecay * dt);
      }

      // Redshift winds up for as long as nothing lands on you
      if (p.stats.ramp) p.rampT = (p.rampT || 0) + dt;

      p.dashT -= dt;
      if (p.dashing > 0) p.dashing -= dt;
      if (p.fieldT > 0) p.fieldT -= dt;
      if (p.stats.lastLight) {
        this.stepLastLightJump(p, dt, frozen, ax, ay, engines);
      } else if (inp.dash && p.dashT <= 0 && !frozen) {
        const lightDash = Math.max(0.2, 1 - engines * LAST_LIGHT.engineDash);
        p.dashT = p.stats.dashCd * lightDash * (1 - RAMP_DASH * this.rampK(p));
        if (p.stats.carrier) {
          // A carrier is far too heavy to slip a shot. It plants itself and
          // raises a bubble instead, which covers the escorts it is shielding
          // rather than only saving its own hull.
          p.fieldT = CARRIER_FIELD;
          p.fieldRamHits = new Set();
          p.invuln = Math.max(p.invuln, CARRIER_FIELD * 60);
          for (const w of p.wing) w.invuln = Math.max(w.invuln, CARRIER_FIELD);
          for (const f of p.fighters) f.invuln = Math.max(f.invuln, CARRIER_FIELD);
          this.emit('field', { x: p.x, y: p.y, c: p.colorIdx });
        } else if (p.stats.rift) {
          this.riftJump(p);
        } else {
          p.ramHits = new Set();
          p.dashing = 0.18;
          p.invuln = Math.max(p.invuln, p.stats.dashIframes);
          for (const w of p.wing) w.invuln = Math.max(w.invuln, WING_DASH_GRACE);
          for (const gm of p.golems) gm.invuln = Math.max(gm.invuln || 0, WING_DASH_GRACE);
          this.emit('dash', { x: p.x, y: p.y, c: p.colorIdx });
        }
      }

      // damage modifiers: your own bond aura, minus your Rally penalty, plus
      // whatever your crewmates are broadcasting
      let dmgMult = Math.max(0.2, 1 - p.stats.allyPenalty);
      if (p.stats.bond > 0) {
        for (const q of alive) {
          if (q !== p && dist2(p.x, p.y, q.x, q.y) < 220 * 220) { dmgMult += p.stats.bond; break; }
        }
      }
      for (const q of alive) if (q !== p && q.stats.allyBuff > 0) dmgMult += q.stats.allyBuff;

      // Shields only knit back together when you stop flying — hold station
      // for a few seconds, or dock at a Starbase.
      const holding = Math.hypot(p.vx, p.vy) < 26 && !inp.l && !inp.r && !inp.u && !inp.d;
      if (p.stats.shieldMax > 0 && p.shield < p.stats.shieldMax && holding && !frozen) {
        p.shieldT += dt;
        if (p.shieldT >= SHIELD_REGEN_HOLD) {
          p.shieldT = 0;
          p.shield++;
          this.emit('shieldup', { x: p.x, y: p.y, c: p.colorIdx });
        }
      } else if (!holding) p.shieldT = 0;

      // Muster Beacon: hold station and an escort finds you
      if (p.stats.idleWing && p.wing.length < MAX_WINGMEN && !frozen) {
        const still = Math.hypot(p.vx, p.vy) < 24 && !inp.l && !inp.r && !inp.u && !inp.d;
        p.idleT = still ? (p.idleT || 0) + dt : 0;
        if (p.idleT >= 5) { p.idleT = 0; this.addWingman(p, { free: true }); }
      } else p.idleT = 0;

      this.stepWingmen(p, dt, frozen);

      this.stepFighters(p, dt, frozen, dmgMult);
      this.stepSeraph(p, dt, frozen, dmgMult);

      p.fireT -= dt;
      const jammed = p.fx[STATUS.JAM] > 0;
      if (inp.f && p.fireT <= 0 && !frozen && !jammed) {
        const beacon = this.beaconFor(p, alive);
        const beaconRate = beacon ? 1 + LAST_LIGHT.beaconRate : 1;
        if (p.stats.carrier) {
          // a carrier has no guns of its own — the trigger scrambles a fighter,
          // and an empty bay means you hold fire until one lands
          p.fireT = 1 / (p.stats.fireRate * CARRIER_LAUNCH_RATE * beaconRate);
          if (p.bay > 0) this.launchFighter(p);
          else p.fireT = 0.25;               // retry shortly rather than stall
          if (p.wing.length) this.wingShoot(p, dmgMult);
        } else {
          p.fireT = 1 / (p.stats.fireRate * this.squadFire(p) * beaconRate);
          this.playerShoot(p, dmgMult);
          if (p.stats.lastLight) {
            this.addParadox(p, this.lightOnline(p, 'lens')
              ? LAST_LIGHT.paradoxLensGun : LAST_LIGHT.paradoxGun);
            this.launchSeraphPair(p);
          }
          if (p.wing.length) this.wingShoot(p, dmgMult);
        }
        if (beacon) this.addParadox(beacon, LAST_LIGHT.paradoxBeacon);
      }
      if (p.stats.lastLight) this.stepLightTurrets(p, dt, frozen, jammed, dmgMult);
      if (p.stats.drones > 0 && !jammed) {
        p.droneT -= dt;
        if (p.droneT <= 0 && !frozen) {
          p.droneT = 1 / (p.stats.fireRate * 0.55);
          for (let i = 0; i < p.stats.drones; i++) {
            const ang = this.formT * 1.8 + (i * TAU) / p.stats.drones;
            this.spawnPlayerBullet(p, p.x + Math.cos(ang) * 52, p.y + Math.sin(ang) * 52,
              0, -p.stats.bulletSpeed * 0.85, p.stats.damage * 0.5 * dmgMult, 0.8);
          }
        }
      }
    }

    // A planted Requiem shrine gets the chance to finish pulling the last
    // wreck even after the crew-life pool is empty. The run stays alive only
    // while both halves of that possible rescue still exist; once the wreck
    // or the shrine expires there is genuinely nobody left to bring back.
    const shrineRescuePending = this.shrines.length > 0 && this.hulls.some(h => {
      const owner = this.players.get(h.owner);
      return owner && !owner.alive;
    });
    if (!this.runOver && this.players.size > 0 && !shrineRescuePending &&
        [...this.players.values()].every(p => p.out)) {
      this.phase = PHASE.GAME_OVER;
      this.finish(false);
    }
  }

  // -- The Last Light -----------------------------------------------------
  addParadox(p, amount) {
    if (!p?.ll || p.ll.sunT > 0) return;
    p.ll.paradox = Math.min(LAST_LIGHT.paradoxMax, p.ll.paradox + amount);
    p.ll.hot = true;
  }

  stepLastLight(p, dt) {
    if (!p.stats.lastLight || !p.ll) return;
    let changed = false;
    for (const x of LAST_LIGHT.parts) {
      if (!(p.ll.desync[x.id] > 0)) continue;
      p.ll.desync[x.id] -= dt;
      if (p.ll.desync[x.id] <= 0) { delete p.ll.desync[x.id]; changed = true; }
    }
    if (p.ll.sunT > 0) {
      p.ll.sunT -= dt;
      if (p.ll.sunT <= 0) {
        p.ll.sunT = 0; p.ll.paradox = LAST_LIGHT.sunriseEnd;
        if (!this.lightPhysical(p, 'mantle')) p.ll.mantle = 0;
        p.seraph = p.seraph.filter(f => this.lightPhysical(p, f.wing));
        this.emit('sunset', { x: p.x, y: p.y, c: p.colorIdx });
      }
    } else if (!p.ll.hot && p.ll.paradox < LAST_LIGHT.paradoxMax) {
      p.ll.paradox = Math.max(0, p.ll.paradox - LAST_LIGHT.paradoxCool * dt);
    }
    p.ll.hot = false;
    for (const id of ['wingL', 'wingR']) {
      const queue = p.ll.wingRebuild[id];
      for (let i = queue.length - 1; i >= 0; i--) {
        queue[i] -= dt;
        if (queue[i] > 0) continue;
        queue.splice(i, 1);
        if (this.lightOnline(p, id)) {
          p.ll.wingReady[id] = Math.min(LAST_LIGHT.seraphBay, p.ll.wingReady[id] + 1);
        }
      }
    }

    if (p.ll.paradox >= LAST_LIGHT.paradoxMax) {
      const choices = LAST_LIGHT.parts.filter(x => this.lightPhysical(p, x.id));
      if (choices.length) {
        const part = choices[Math.min(choices.length - 1, (this.rng() * choices.length) | 0)];
        p.ll.desync[part.id] = LAST_LIGHT.desyncTime;
        p.ll.paradox = LAST_LIGHT.paradoxReset;
        changed = true;
        this.emit('desync', { x: p.x + part.x, y: p.y + part.y, c: p.colorIdx });
      } else p.ll.paradox = LAST_LIGHT.paradoxReset;
    }
    if (this.lightOnline(p, 'mantle') && p.ll.mantle < LAST_LIGHT.mantleShield) {
      p.ll.mantleT += dt;
      if (p.ll.mantleT >= 12) {
        p.ll.mantle = LAST_LIGHT.mantleShield; p.ll.mantleT = 0;
        this.emit('shieldup', { x: p.x, y: p.y, c: p.colorIdx });
      }
    }
    if (changed) this.syncLastLight(p);
  }

  /** Charge while Shift is held, then translate the flagship on release. */
  stepLastLightJump(p, dt, frozen, ax, ay, engines) {
    const held = !!p.input.dash && !frozen && p.dashT <= 0;
    if (held) {
      if (!p.ll.jumpHeld) { p.ll.jumpHeld = true; p.ll.jumpT = 0; }
      if (ax || ay) {
        const d = Math.hypot(ax, ay) || 1;
        p.ll.jumpDX = ax / d; p.ll.jumpDY = ay / d;
      }
      const engineCharge = Math.max(0.2, 1 - engines * LAST_LIGHT.engineDash);
      const chargeTime = Math.max(0.25, p.stats.dashCd * engineCharge);
      p.ll.jumpT = Math.min(LAST_LIGHT.jumpCharge,
        p.ll.jumpT + dt / chargeTime * LAST_LIGHT.jumpCharge);
      const k = Math.min(1, p.ll.jumpT / LAST_LIGHT.jumpCharge);
      const rangeScale = p.stats.dashDist * (1 + engines * LAST_LIGHT.engineDashDist);
      const dist = LAST_LIGHT.jumpMin + (LAST_LIGHT.jumpMax - LAST_LIGHT.jumpMin) * k * rangeScale;
      const bounds = this.lightBounds(p);
      p.ll.jumpX = clamp(p.x + p.ll.jumpDX * dist, bounds.x, WORLD_W - bounds.x);
      p.ll.jumpY = clamp(p.y + p.ll.jumpDY * dist,
        PLAYER_BAND_TOP + bounds.up, WORLD_H - bounds.down);
      return;
    }
    if (!p.ll.jumpHeld) return;
    p.ll.jumpHeld = false;
    if (frozen) { p.ll.jumpT = 0; return; }
    const ox = p.x, oy = p.y;
    p.x = p.ll.jumpX; p.y = p.ll.jumpY;
    this.ramPath(p, ox, oy, p.x, p.y);
    p.vx = 0; p.vy = 0; p.dashing = 0; p.dashT = LAST_LIGHT.jumpCooldown;
    p.invuln = Math.max(p.invuln, LAST_LIGHT.jumpIframes);
    const dx = p.x - ox, dy = p.y - oy;
    for (const w of p.wing) {
      w.x += dx; w.y += dy; w.invuln = Math.max(w.invuln, WING_DASH_GRACE);
    }
    p.ll.jumpT = 0; p.ll.jumpSeq++;
    this.emit('dash', { x: p.x, y: p.y, c: p.colorIdx });
  }

  /** The closest active command bridge; a pilot never buffs their own gun. */
  beaconFor(p, alive = this.alivePlayers()) {
    return alive.find(q => q !== p && q.stats.lastLight && this.lightOnline(q, 'beacon') &&
      dist2(p.x, p.y, q.x, q.y) <= LAST_LIGHT.beaconRadius * LAST_LIGHT.beaconRadius) || null;
  }

  stepLightTurrets(p, dt, frozen, jammed, dmgMult) {
    for (const id of ['turretL', 'turretR']) {
      p.ll.turretT[id] = Math.max(0, (p.ll.turretT[id] || 0) - dt);
      if (frozen || jammed || !this.lightOnline(p, id)) continue;
      const socket = LAST_LIGHT.parts.find(x => x.id === id);
      const x = p.x + socket.x, y = p.y + socket.y;
      let target = null, best = LAST_LIGHT.turretRange * LAST_LIGHT.turretRange;
      for (const e of this.enemies) {
        if (e.decoy) continue;
        const d = dist2(x, y, e.x, e.y);
        if (d < best) { best = d; target = e; }
      }
      // Each Crown mount belongs to itself: it keeps a separate bearing and
      // engages whenever it has a contact, whether or not the main gun fires.
      if (!target) { p.ll.turretA[id] = -Math.PI / 2; continue; }
      const dx = target.x - x, dy = target.y - y;
      const aim = Math.atan2(dy, dx);
      p.ll.turretA[id] = aim;
      if (p.ll.turretT[id] > 0) continue;
      // Long-range Crown fire is suppressive rather than pinpoint accurate.
      // Each mount visibly follows the bearing of the shot it actually fires.
      const shotAim = aim + (this.rng() * 2 - 1) * LAST_LIGHT.turretSpread;
      p.ll.turretA[id] = shotAim;
      const spd = p.stats.bulletSpeed * 0.9;
      const mx = x + Math.cos(shotAim) * 15, my = y + Math.sin(shotAim) * 15;
      this.spawnPlayerBullet(p, mx, my, Math.cos(shotAim) * spd, Math.sin(shotAim) * spd,
        p.stats.damage * dmgMult * LAST_LIGHT.turretDamage, p.stats.bulletSize * LAST_LIGHT.turretSize);
      p.ll.turretT[id] = 1 / LAST_LIGHT.turretRate;
      this.addParadox(p, LAST_LIGHT.paradoxTurret);
      this.emit('shoot', { x: mx, y: my, c: p.colorIdx });
    }
  }

  launchSeraphPair(p) {
    for (const id of ['wingL', 'wingR']) {
      if (!this.lightOnline(p, id) || p.ll.wingReady[id] <= 0) continue;
      const side = id === 'wingL' ? -1 : 1;
      const socket = LAST_LIGHT.parts.find(x => x.id === id);
      p.ll.wingReady[id]--;
      p.seraph.push({ id: this.id(), wing: id, side, x: p.x + socket.x, y: p.y + socket.y,
        vx: side * 175, vy: -LAST_LIGHT.seraphSpeed, r: 9, fireT: 0.2, born: 0, state: 'out', hp: 1 });
      this.addParadox(p, LAST_LIGHT.paradoxWing);
      this.emit('launch', { x: p.x + socket.x, y: p.y + socket.y, c: p.colorIdx });
    }
  }

  stepSeraph(p, dt, frozen, dmgMult) {
    if (!p.stats.lastLight) return;
    const jammed = p.fx[STATUS.JAM] > 0;
    for (let i = p.seraph.length - 1; i >= 0; i--) {
      const f = p.seraph[i]; f.born += dt;
      if (frozen) continue;
      if (f.state === 'out') {
        // launch wide, then bend inward: the pair crosses the field as a pincer
        f.vx += (-f.side * 120 - f.vx) * Math.min(1, dt * 0.75);
        f.x = clamp(f.x + f.vx * dt, 12, WORLD_W - 12); f.y += f.vy * dt;
        if (f.y <= LAST_LIGHT.seraphTurnY || f.born > 5.2) f.state = 'home';
        f.fireT -= dt;
        if (f.fireT <= 0 && !jammed) {
          f.fireT = 1 / LAST_LIGHT.seraphRate;
          let target = null, best = LAST_LIGHT.seraphRange * LAST_LIGHT.seraphRange;
          for (const e of this.enemies) { const d = dist2(f.x, f.y, e.x, e.y); if (!e.decoy && d < best) { best = d; target = e; } }
          if (target) {
            const dx = target.x - f.x, dy = target.y - f.y, d = Math.hypot(dx, dy) || 1;
            const spd = p.stats.bulletSpeed;
            this.spawnPlayerBullet(p, f.x, f.y, dx / d * spd, dy / d * spd,
              p.stats.damage * dmgMult * LAST_LIGHT.seraphDamage, p.stats.bulletSize * LAST_LIGHT.seraphSize);
          }
        }
      } else {
        const socket = LAST_LIGHT.parts.find(x => x.id === f.wing);
        const tx = p.x + socket.x, ty = p.y + socket.y;
        const dx = tx - f.x, dy = ty - f.y, d = Math.hypot(dx, dy) || 1;
        f.x += dx / d * LAST_LIGHT.seraphSpeed * 1.15 * dt;
        f.y += dy / d * LAST_LIGHT.seraphSpeed * 1.15 * dt;
        if (d < 22) {
          p.seraph.splice(i, 1);
          p.ll.wingReady[f.wing] = Math.min(LAST_LIGHT.seraphBay, p.ll.wingReady[f.wing] + 1);
        }
      }
    }
  }

  // -- ship abilities ------------------------------------------------------
  /** Spend a charge on this hull's signature move. */
  /**
   * Raise or stow the barrier, and mend it. Mending happens only while it is
   * stowed — holding the shield up is a commitment, and getting anything back
   * means dropping it and standing in the open to do so.
   */
  stepBarrier(p, dt) {
    if (!p.stats.barrier) return;
    const segs = arcPanels(p);
    const max = arcPanelMax(p.stats.maxHp);
    const wants = !!(p.input?.ab) && p.alive && !p.stats.noAbility &&
      p.fx[STATUS.JAM] <= 0;
    const anyUp = segs.some(sg => !sg.down && sg.hp > 0);
    const was = p.arcOn;
    p.arcOn = wants && anyUp;
    if (p.arcOn !== was) this.emit(p.arcOn ? 'arcup' : 'arcdown', { x: p.x, y: p.y, c: p.colorIdx });

    // Bringing it down costs a bite of whatever survived. Proportional rather
    // than flat, so tapping it on and off is taxed every time without ever
    // quite finishing a panel off by itself.
    if (was && !p.arcOn) {
      for (const seg of segs) if (seg.hp > 0) seg.hp = Math.max(0, seg.hp * (1 - ARC.stowCost));
    }

    if (p.arcOn) {
      p.arcRegenT = 0;
      // and holding it up burns it down whether anything is shooting or not
      const drain = ARC.holdDrain * max * dt;
      for (const seg of segs) {
        if (seg.down || seg.hp <= 0) continue;
        seg.hp -= drain;
        if (seg.hp <= 0) {
          seg.hp = 0;
          seg.down = true;
          this.emit('arcbreak', { x: p.x, y: p.y, c: p.colorIdx, s: segs.indexOf(seg) });
        }
      }
      return;
    }

    p.arcRegenT += dt;
    if (p.arcRegenT < ARC.regenEvery) return;
    p.arcRegenT -= ARC.regenEvery;
    for (const seg of segs) {
      if (seg.hp >= max) continue;
      seg.hp = Math.min(max, seg.hp + ARC.regenStep * max);
      // a broken panel is locked out until it has mended most of the way back
      if (seg.down && seg.hp >= ARC.redeploy * max) {
        seg.down = false;
        this.emit('arcmend', { x: p.x, y: p.y, c: p.colorIdx });
      }
    }
  }

  /**
   * Put a round into whichever panel covers its bearing. Returns true if the
   * shield ate it. No invulnerability window anywhere in here: every round
   * costs the panel it lands on, however many arrive at once.
   */
  arcBlock(p, b, cost = 1) {
    if (!p.arcOn || !p.arc) return false;
    const dx = b.x - p.x, dy = b.y - p.y;
    const i = arcPanelAt(Math.atan2(dy, dx));
    if (i < 0) return false;
    const seg = p.arc[i];
    if (!arcUp(p, seg)) return false;
    const max = arcPanelMax(p.stats.maxHp);
    const reach = arcReach(seg.hp / max) + (b.r || 0);
    if (dx * dx + dy * dy > reach * reach) return false;

    seg.hp -= cost;
    if (seg.hp <= 0) {
      seg.hp = 0;
      seg.down = true;
      this.emit('arcbreak', { x: p.x, y: p.y, c: p.colorIdx, s: i });
    }
    this.emit('arcblock', { x: b.x, y: b.y, c: p.colorIdx });
    return true;
  }

  /** Whether an ability can do its job before any resource is spent. */
  /** Presses that cost no charge — see `useAbility`. */
  abilityFree(p, ab) {
    return ab.id === 'requiem' && this.shrines.some(sh => sh.owner === p.id);
  }

  abilityReady(p, ab) {
    if (ab.id !== 'requiem') return true;
    const mine = this.shrines.some(sh => sh.owner === p.id);
    if (!mine) return true;                    // placing one costs only the charge
    return p.choir >= amalgamCost(this.level);
  }

  useAbility(playerId) {
    const p = this.players.get(playerId);
    if (!p || !p.alive || p.abT > 0) return false;
    if (p.stats.noAbility) return false;      // Gutted Reactor — no core left
    if (this.phase !== PHASE.COMBAT && this.phase !== PHASE.LEVEL_INTRO) return false;
    const ab = abilityFor(p.shipId);
    if (!ab) return false;
    // a sustained shield is held, not spent — the input packet drives it
    if (ab.hold) return false;
    const free = this.abilityFree(p, ab);
    if (!free && p.charges <= 0) return false;
    // Checked before anything is spent. An ability that cannot fire must not
    // quietly eat the charge on its way to doing nothing.
    if (!this.abilityReady(p, ab)) { this.emit('nochoir', { x: p.x, y: p.y, c: p.colorIdx }); return false; }

    // A standing shrine makes the follow-up free of Requiem charges. It still
    // costs Choir, but this ordering fixes the old blanket zero-charge refusal.
    if (!free) p.charges--;
    p.abT = 0.8;                       // brief lockout so a double-tap can't burn two
    this.emit('ability', { a: ab.id, x: p.x, y: p.y, c: p.colorIdx });

    switch (ab.id) {
      case 'freeze': {
        // bosses shrug most of it off, but even they stall
        for (const e of this.enemies) {
          if (e.decoy) continue;
          e.stunT = Math.max(e.stunT || 0, e.isBoss ? 2.5 : 5);
        }
        this.emit('freeze', { x: p.x, y: p.y });
        break;
      }
      case 'lance': {
        for (const q of this.alivePlayers()) {
          const dmg = (14 + q.stats.damage * 6) * 1.2;
          this.beams.push({ x: q.x, c: q.colorIdx, t: 0.35 });
          for (let i = this.enemies.length - 1; i >= 0; i--) {
            const e = this.enemies[i];
            if (Math.abs(e.x - q.x) > e.r + 34) continue;
            if (this.hurtEnemy(e, dmg, q, { x: e.x, y: e.y })) {
              this.killEnemy(e, q);
              this.enemies.splice(i, 1);
            }
          }
        }
        break;
      }
      case 'weave': {
        p.snareT = SNARE.time;
        this.emit('weave', { x: p.x, y: p.y, c: p.colorIdx });
        break;
      }
      case 'ranks': {
        // Every pilot back to full — for a Gaggle that is the whole V flying
        // again — plus a moment nobody can be touched, so the crew can
        // actually use the reset instead of dying inside it.
        for (const q of this.players.values()) {
          if (q.out || !q.alive) continue;
          const before = q.hp;
          this.healPlayer(q, 0, true);
          q.invuln = Math.max(q.invuln, RANKS_INVULN * 60);
          if (q.hp > before) this.emit('spawn', { x: q.x, y: q.y, c: q.colorIdx });
          this.emit('weave', { x: q.x, y: q.y, c: q.colorIdx });
        }
        break;
      }
      case 'requiem': {
        // A shrine stays valuable for its full life. Follow-up taps buy one
        // kamikaze at the Reliquary rather than destroying that income source.
        const shrine = this.shrines.find(sh => sh.owner === p.id);
        if (shrine) {
          p.choir -= amalgamCost(this.level);
          this.spawnAmalgam({ owner: p.id, c: p.colorIdx, x: p.x, y: p.y, atOwner: true });
          break;
        }
        this.shrines.push({
          id: this.id(), owner: p.id, c: p.colorIdx,
          x: p.x, y: p.y, t: SHRINE.life, took: 0,
        });
        this.emit('shrine', { x: p.x, y: p.y, c: p.colorIdx });
        break;
      }
      case 'sortie': {
        // rebuild the deck and throw everything off it at once
        p.bay += p.lost; p.lost = 0; p.rebuildT = 0;
        p.bay = Math.min(p.stats.bay, p.bay);
        const n = p.bay;
        for (let i = 0; i < n; i++) this.launchFighter(p, { free: true });
        // anything already in the air joins the same untouchable push, rather
        // than the ability quietly protecting only half the wing
        for (const f of p.fighters) f.invuln = Math.max(f.invuln, FIGHTER_SORTIE_GRACE);
        // the carrier is a carrier for the whole crew — everyone who can take
        // an escort gets one off the deck
        for (const q of this.players.values()) {
          if (q === p || q.out || !q.alive) continue;
          if (q.wing.length < MAX_WINGMEN) this.addWingman(q, { free: true });
        }
        this.emit('sortie', { x: p.x, y: p.y, c: p.colorIdx });
        break;
      }
      case 'sunrise': {
        p.ll.sunT = LAST_LIGHT.sunriseTime;
        p.ll.mantle = Math.max(p.ll.mantle, LAST_LIGHT.mantleShield);
        this.emit('sunrise', { x: p.x, y: p.y, c: p.colorIdx });
        break;
      }
      default: break;
    }
    return true;
  }

  // -- wingmen -------------------------------------------------------------
  /**
   * Attach an escort to a pilot. Wingmen hold formation off your wingtip,
   * fire whenever you do, and soak exactly one hit before they're gone —
   * the same expendable-escort entity the Vanguard's fighters will use.
   */
  addWingman(p, { free = false } = {}) {
    if (p.wing.length >= MAX_WINGMEN) return null;
    // alternate sides, then step outward
    const taken = new Set(p.wing.map(w => w.slot));
    let slot = 0;
    for (let i = 0; i < MAX_WINGMEN; i++) if (!taken.has(i)) { slot = i; break; }
    const side = slot % 2 === 0 ? -1 : 1;
    const w = {
      id: this.id(), slot, side,
      off: side * (46 + Math.floor(slot / 2) * 34),
      x: p.x + side * 46, y: p.y + 10,
      r: 13, fireT: 0, born: 0, invuln: WING_SPAWN_GRACE, free,
    };
    p.wing.push(w);
    this.emit('wingup', { x: w.x, y: w.y, c: p.colorIdx });
    return w;
  }

  killWingman(p, w, at) {
    const i = p.wing.indexOf(w);
    if (i < 0) return;
    p.wing.splice(i, 1);
    this.ctr.wing++;
    this.emit('wingdown', { x: at?.x ?? w.x, y: at?.y ?? w.y, c: p.colorIdx });
    this.emit('boom', { x: w.x, y: w.y, c: p.colorIdx, big: 0 });
  }

  /** True while an escort is phased and simply cannot be hit. */
  wingImmune(p, w) { return w.invuln > 0 || p.invuln > 0 || p.ghost > 0 || p.fieldT > 0; }

  stepWingmen(p, dt, frozen) {
    for (const w of p.wing) {
      w.born += dt;
      if (w.invuln > 0) w.invuln -= dt;
      const tx = clamp(p.x + w.off, 18, WORLD_W - 18);
      const ty = p.y + 10;
      // Normally a touch of lag, so they read as following rather than welded
      // on. But any time the pilot is moving faster than their own top speed —
      // the dash and the coast out of it — the formation goes rigid, so the
      // escort dodges *with* you instead of drifting through what you avoided.
      const hot = p.dashing > 0 || Math.hypot(p.vx, p.vy) > p.stats.speed * 1.15;
      const k = hot ? 1 : Math.min(1, dt * 9);
      w.x += (tx - w.x) * k;
      w.y += (ty - w.y) * k;
      if (w.fireT > 0) w.fireT -= dt;
    }
  }

  // -- the Vanguard's fighter bay ------------------------------------------
  /**
   * Put one fighter in the air. It climbs the screen firing the carrier's own
   * loadout, then turns and flies home. The bay is the resource: a carrier
   * with nothing docked simply cannot attack until something comes back.
   */
  launchFighter(p, { free = false } = {}) {
    if (!p.stats.carrier || p.bay <= 0) return null;
    p.bay--;
    // fan the launches out from alternating catapults
    const side = (p.launchSide = -(p.launchSide || -1));
    const f = {
      id: this.id(),
      x: p.x + side * 22, y: p.y - 10,
      vx: side * 40, vy: -FIGHTER_SPEED,
      hp: FIGHTER_HP,
      r: 12,
      fireT: 0.08,
      state: 'out',
      invuln: free ? FIGHTER_SORTIE_GRACE : 0.25,
      born: 0,
    };
    p.fighters.push(f);
    this.emit('launch', { x: f.x, y: f.y, c: p.colorIdx });
    return f;
  }

  /** A fighter shot down. It is gone until the deck rebuilds it. */
  killFighter(p, f, at) {
    const i = p.fighters.indexOf(f);
    if (i < 0) return;
    p.fighters.splice(i, 1);
    p.lost++;
    this.emit('boom', { x: at?.x ?? f.x, y: at?.y ?? f.y, c: p.colorIdx, big: 0 });
    this.emit('fighterdown', { x: f.x, y: f.y, c: p.colorIdx });
  }

  fighterImmune(p, f) { return f.invuln > 0 || p.fieldT > 0 || p.ghost > 0; }

  stepFighters(p, dt, frozen, dmgMult) {
    if (!p.stats.carrier) return;

    // the deck rebuilds anything shot down, slowly
    if (p.lost > 0) {
      p.rebuildT += dt;
      if (p.rebuildT >= FIGHTER_REBUILD) {
        p.rebuildT = 0; p.lost--; p.bay++;
        this.emit('rebuild', { x: p.x, y: p.y, c: p.colorIdx });
      }
    } else p.rebuildT = 0;

    const jammed = p.fx[STATUS.JAM] > 0;
    for (let i = p.fighters.length - 1; i >= 0; i--) {
      const f = p.fighters[i];
      f.born += dt;
      if (f.invuln > 0) f.invuln -= dt;
      if (frozen) continue;

      if (f.state === 'out') {
        f.x = clamp(f.x + f.vx * dt, 16, WORLD_W - 16);
        f.y += f.vy * dt;
        f.vx *= 0.97;
        // cleared the top of the arena, or has simply been out too long
        if (f.y <= FIGHTER_TURN_Y || f.born > FIGHTER_MAX_SORTIE) f.state = 'home';

        f.fireT -= dt;
        if (f.fireT <= 0 && !jammed) {
          f.fireT = 1 / (p.stats.fireRate * FIGHTER_RATE);
          this.fighterShoot(p, f, dmgMult);
        }
      } else {
        // fly home; the carrier is a moving target, so steer at it every frame
        const tx = p.x, ty = p.y - 6;
        const dx = tx - f.x, dy = ty - f.y;
        const d = Math.hypot(dx, dy) || 1;
        const spd = FIGHTER_SPEED * FIGHTER.returnBoost;
        f.x += (dx / d) * spd * dt;
        f.y += (dy / d) * spd * dt;
        if (d < 26) {                       // docked — back on the roster
          p.fighters.splice(i, 1);
          p.bay++;
          this.emit('recover', { x: p.x, y: p.y, c: p.colorIdx });
        }
      }
    }
  }

  /** Fighters carry the carrier's own refits into the fight. */
  fighterShoot(p, f, dmgMult) {
    const s = p.stats;
    const n = s.shots;
    const spread = 0.075;
    const perShot = Math.pow(SPLIT_TAX, s.splitStacks || 0);
    for (let i = 0; i < n; i++) {
      const off = (i - (n - 1) / 2) * spread;
      let dmg = s.damage * dmgMult * perShot * FIGHTER_DMG * s.fighterDmg;
      if (s.crit > 0 && this.rng() < s.crit) dmg *= 3;
      else if (s.crit2 > 0 && this.rng() < s.crit2) dmg *= 2;
      this.spawnPlayerBullet(p, f.x + (i - (n - 1) / 2) * 7, f.y - 14,
        Math.sin(off) * s.bulletSpeed, -Math.cos(off) * s.bulletSpeed, dmg, s.bulletSize * FIGHTER.calibre);
    }
    // the carrier never fires itself, so a Tail Gun would be a dead pick
    // unless the fighters carry it too
    if (s.rearGun) {
      this.spawnPlayerBullet(p, f.x, f.y + 14, 0, s.bulletSpeed * 0.8,
        s.damage * 0.5 * dmgMult * perShot * FIGHTER_DMG, s.bulletSize * 0.8);
    }
    this.emit('shoot', { x: f.x, y: f.y - 12, c: p.colorIdx });
  }

  wingShoot(p, dmgMult) {
    const s = p.stats;
    const perShot = Math.pow(SPLIT_TAX, s.splitStacks || 0);
    for (const w of p.wing) {
      this.spawnPlayerBullet(p, w.x, w.y - 16, 0, -s.bulletSpeed,
        s.damage * dmgMult * perShot * 0.6 * s.wingDmg, s.bulletSize * 0.85);
    }
  }

  /**
   * How big a target a pilot is. The Boys are as wide as the formation they
   * still have, so every lad lost is a genuinely smaller thing to hit.
   */
  hitRadius(p) {
    if (p.stats.lastLight && p.ll) {
      let reach = LAST_LIGHT.coreR;
      for (const x of LAST_LIGHT.parts) if (this.lightPhysical(p, x.id)) {
        reach = Math.max(reach, Math.hypot(x.x, x.y) + x.r);
      }
      return reach;
    }
    return p.stats.squad ? squadRadius(p.hp) : p.stats.hitR;
  }

  lightBounds(p) {
    if (!p.stats.lastLight || !p.ll) return { x: 26, up: 0, down: 34 };
    let x = LAST_LIGHT.coreR, up = LAST_LIGHT.coreR, down = LAST_LIGHT.coreR;
    for (const part of LAST_LIGHT.parts) if (this.lightPhysical(p, part.id)) {
      x = Math.max(x, Math.abs(part.x) + part.r);
      up = Math.max(up, -part.y + part.r);
      down = Math.max(down, part.y + part.r);
    }
    return { x, up, down };
  }

  /** Exact union-of-circles collision for the currently assembled flagship. */
  playerHit(p, x, y, r = 0) {
    if (!p.stats.lastLight || !p.ll) {
      const rr = r + this.hitRadius(p);
      return dist2(x, y, p.x, p.y) < rr * rr;
    }
    let rr = r + LAST_LIGHT.coreR;
    if (dist2(x, y, p.x, p.y) < rr * rr) return true;
    for (const part of LAST_LIGHT.parts) {
      if (!this.lightPhysical(p, part.id)) continue;
      rr = r + part.r;
      if (dist2(x, y, p.x + part.x, p.y + part.y) < rr * rr) return true;
    }
    return false;
  }

  /**
   * Every lad is a gun, so rate of fire is simply the headcount — which means
   * a bigger V shoots faster as well as soaking more, and a battered one
   * genuinely loses damage.
   */
  squadFire(p) {
    if (!p.stats.squad) return 1;
    return squadRate(p.hp, p.stats.maxHp, p.moxie);
  }

  playerShoot(p, dmgMult) {
    const s = p.stats;
    const lens = s.lastLight && this.lightOnline(p, 'lens');
    const n = s.shots;
    const spread = 0.075;
    const perShot = Math.pow(SPLIT_TAX, s.splitStacks || 0);   // Split Barrel taxes each barrel
    for (let i = 0; i < n; i++) {
      const off = (i - (n - 1) / 2) * spread;
      let dmg = s.damage * dmgMult * perShot * (lens ? LAST_LIGHT.lensDamage : 1);
      if (s.crit > 0 && this.rng() < s.crit) dmg *= 3;
      else if (s.crit2 > 0 && this.rng() < s.crit2) dmg *= 2;
      // The Boys have no single muzzle — pick whichever lad happens to fire
      let mx = p.x + (i - (n - 1) / 2) * 9;
      let my = p.y - 20;
      if (s.squad && p.hp > 0) {
        const slot = squadSlot((this.rng() * p.hp) | 0);
        mx = clamp(p.x + slot.dx + (i - (n - 1) / 2) * 6, 12, WORLD_W - 12);
        my = p.y + slot.dy - 14;
      }
      const speed = s.bulletSpeed * (lens ? LAST_LIGHT.lensSpeed : 1);
      const b = this.spawnPlayerBullet(p, mx, my,
        Math.sin(off) * speed, -Math.cos(off) * speed, dmg,
        s.bulletSize * (lens ? LAST_LIGHT.lensSize : 1));
      if (lens) b.pierce++;
    }
    if (s.rearGun) {
      this.spawnPlayerBullet(p, p.x, p.y + 20, 0, s.bulletSpeed * 0.8,
        s.damage * 0.5 * dmgMult * perShot, s.bulletSize * 0.8);
    }
    this.emit('shoot', { x: p.x, y: p.y - 18, c: p.colorIdx });
  }

  spawnPlayerBullet(p, x, y, vx, vy, dmg, size) {
    const sz = size || 1;
    const b = {
      id: this.id(), x, y, vx, vy, dmg,
      r: SHOT.base * sz, owner: p.id, c: p.colorIdx,
      pierce: p.stats.pierce, homing: p.stats.homing, chain: p.stats.chain, life: 3,
      // a round's reach is proportional to how big it started, so it has to
      // remember its own calibre. Speed is cached rather than measured: homing
      // turns a round without changing how fast it is going.
      sz, spd: Math.hypot(vx, vy), flown: 0,
    };
    // A rail round is worth more the further it has travelled, so it has to
    // remember where it started. Only the Lancer pays for the extra fields.
    if (p.stats.marksman) { b.rail = 1; b.sx = x; b.sy = y; }
    this.pbullets.push(b);
    return b;
  }

  /** What a Lancer round is worth right now — range flown plus the pilot's run. */
  railMult(b, owner) {
    if (!b.rail) return 1;
    const flown = Math.hypot(b.x - b.sx, b.y - b.sy);
    return railScale(flown, owner?.streak || 0);
  }

  /**
   * The Scout leaves rather than dodges: instant, along whatever heading it was
   * already flying, and the mouth it left through stays open behind it.
   */
  riftJump(p) {
    const from = { x: p.x, y: p.y };
    const to = riftExit(p.x, p.y, p.vx, p.vy, PLAYER_BAND_TOP);
    p.x = to.x; p.y = to.y;
    this.ramPath(p, from.x, from.y, to.x, to.y);
    // arriving already moving, rather than dead in the water at the far end
    p.invuln = Math.max(p.invuln, RIFT.iframes);
    p.riftT = RIFT.reuse;                       // do not fall straight back in
    for (const w of p.wing) {
      w.x = to.x + (w.x - from.x); w.y = to.y + (w.y - from.y);
      w.invuln = Math.max(w.invuln, WING_DASH_GRACE);
    }
    for (const gm of p.golems) {
      gm.x = to.x + (gm.x - from.x); gm.y = to.y + (gm.y - from.y);
      gm.invuln = Math.max(gm.invuln || 0, WING_DASH_GRACE);
    }

    // one mouth at a time: a new jump closes whatever was open
    const had = this.rifts.findIndex(r => r.owner === p.id);
    if (had >= 0) {
      this.emit('riftclose', { x: this.rifts[had].x, y: this.rifts[had].y });
      this.rifts.splice(had, 1);
    }
    this.rifts.push({
      id: this.id(), owner: p.id, c: p.colorIdx,
      x: from.x, y: from.y, tx: to.x, ty: to.y,
      t: RIFT.life, arm: RIFT.arm,
    });
    this.emit('rift', { x: from.x, y: from.y, tx: to.x, ty: to.y, c: p.colorIdx });
  }

  /**
   * Age the open mouths, and carry anyone who flies into one.
   *
   * The arming delay matters: without it the Scout is standing on its own
   * entrance the instant it opens, and the per-pilot cooldown stops a crewmate
   * parked in the mouth being shuttled back and forth every tick.
   */
  stepRifts(dt) {
    for (let i = this.rifts.length - 1; i >= 0; i--) {
      const r = this.rifts[i];
      r.t -= dt;
      if (r.arm > 0) r.arm -= dt;
      if (r.t <= 0) {
        this.emit('riftclose', { x: r.x, y: r.y });
        this.rifts.splice(i, 1);
        continue;
      }
      if (r.arm > 0) continue;
      for (const p of this.alivePlayers()) {
        if (p.riftT > 0) continue;
        if (dist2(p.x, p.y, r.x, r.y) > RIFT.r * RIFT.r) continue;
        const dx = r.tx - p.x, dy = r.ty - p.y;
        p.x = r.tx; p.y = r.ty;
        p.riftT = RIFT.reuse;
        for (const w of p.wing) { w.x += dx; w.y += dy; }
        this.emit('rifttrip', { x: r.tx, y: r.ty, c: p.colorIdx });
      }
    }
  }

  /**
   * Thread this target to the last thing its shooter hit. A web is a small
   * mutual set rather than a chain, so any hit anywhere in it reaches all of it.
   */
  spinThread(p, e) {
    const prev = p.loomLast && p.loomLast !== e && this.enemies.includes(p.loomLast)
      ? p.loomLast : null;
    p.loomLast = e;
    if (!prev || prev.hp <= 0 || e.hp <= 0) return;
    if (dist2(prev.x, prev.y, e.x, e.y) > LOOM.range * LOOM.range) return;

    const web = (e.web ||= []);
    const other = (prev.web ||= []);
    if (web.includes(prev)) {                 // already tied: just renew it
      e.webT = prev.webT = LOOM.life;
      return;
    }
    if (web.length >= LOOM.web || other.length >= LOOM.web) return;
    web.push(prev); other.push(e);
    e.webT = prev.webT = LOOM.life;
    this.emit('thread', { x: prev.x, y: prev.y, x2: e.x, y2: e.y, c: p.colorIdx });
  }

  /** Pay a share of a hit out along every strand leaving this target. */
  bleedWeb(e, dealt, owner, at) {
    const web = e.web;
    if (!web || !web.length) return;
    this.bleeding = true;
    const share = dealt * LOOM.bleed;
    for (const o of web) {
      if (!o || o.hp <= 0 || !this.enemies.includes(o)) continue;
      if (this.hurtEnemy(o, share, owner, { x: o.x, y: o.y })) {
        this.killEnemy(o, owner);
        const i = this.enemies.indexOf(o);
        if (i >= 0) this.enemies.splice(i, 1);
      }
    }
    this.bleeding = false;
    void at;
  }

  /** Age the webs, and cut strands that have drifted or gone slack. */
  stepWebs(dt) {
    for (const e of this.enemies) {
      if (!e.web || !e.web.length) continue;
      e.webT = (e.webT ?? LOOM.life) - dt;
      const dead = e.webT <= 0;
      e.web = e.web.filter(o => !dead && o.hp > 0 && this.enemies.includes(o) &&
        dist2(e.x, e.y, o.x, o.y) <= LOOM.range * LOOM.range);
    }
  }

  // --- the Reliquary ------------------------------------------------------

  /** A downed pilot's wreck, drifting down the field for someone to reach. */
  dropHull(p, paid = true) {
    this.hulls.push({
      id: this.id(), owner: p.id, c: p.colorIdx,
      x: p.x, y: p.y, t: CHOIR.hullLife, paid,
    });
    this.emit('hulldrop', { x: p.x, y: p.y, c: p.colorIdx });
  }

  /** Restore the pilot recorded by a wreck, using the shared Reliquary rules. */
  reviveHull(h) {
    const owner = this.players.get(h.owner);
    if (!owner || owner.alive) return false;
    owner.alive = true; owner.out = false;
    owner.hp = 1; owner.respawn = 0; owner.invuln = 120;
    owner.lightHalfRespawn = false;
    this.coreOnlyLastLight(owner);
    owner.x = h.x; owner.y = h.y;
    // Only refund a life that was actually spent. A pilot grounded with an
    // empty pool can still be raised, but cannot manufacture a life from it.
    if (h.paid) this.lives += (h.paid === true ? 1 : h.paid);
    this.emit('exhume', { x: h.x, y: h.y, c: owner.colorIdx });
    this.emit('spawn', { x: h.x, y: h.y, c: owner.colorIdx });
    return true;
  }

  /**
   * Her whole kit, on one clock: raise a wall while standing still, walk the
   * golems she already has, and pull crewmates out of their wrecks.
   */
  stepChoir(p, dt) {
    if (!p.stats.reliquary) return;
    const cap = choirMax(this.level);
    if (p.choir > cap) p.choir = cap;
    p.choirChannel = 0;

    // A full Choir can be consumed to rebuild one Requiem charge. This hold
    // owns the channel while it is active, so it cannot also raise a golem.
    const chargingRequiem = p.alive && p.requiemHeld && !p.requiemUsed &&
      !p.requiemCompleted && p.choir >= cap && p.charges < MAX_CHARGES;
    if (chargingRequiem) {
      p.choirChannel = 2;
      p.stillT = 0;
      p.requiemT += dt;
      if (p.requiemT >= CHOIR.requiem) {
        p.requiemT = CHOIR.requiem;
        p.choir = 0;
        p.charges++;
        p.requiemCompleted = true;
        this.emit('requiemcharge', { x: p.x, y: p.y, c: p.colorIdx });
      }
    } else if (!p.requiemCompleted) {
      p.requiemT = 0;
    }

    // Standing still is the summoning. It costs her the one thing a two-hull
    // ship cannot spare — the ability to move — which is the whole tension.
    const moving = Math.hypot(p.vx, p.vy) > CHOIR.stillSpeed;
    const golemReady = p.alive && p.choir >= golemCost(this.level) &&
      p.golems.length < CHOIR.golems;
    if (chargingRequiem || !golemReady || moving) p.stillT = 0;
    else {
      p.choirChannel = 1;
      p.stillT += dt;
      const cost = golemCost(this.level);
      if (p.stillT >= CHOIR.still) {
        p.stillT = 0;
        p.choir -= cost;
        p.golems.push({ id: this.id(), x: p.x, y: p.y - CHOIR.wallY, hp: CHOIR.golemHp });
        this.emit('golem', { x: p.x, y: p.y - CHOIR.wallY, c: p.colorIdx });
      }
    }

    // the wall stands ahead of her, evenly spread, and keeps station
    const n = p.golems.length;
    for (let i = 0; i < n; i++) {
      const gm = p.golems[i];
      const tx = clamp(p.x + (i - (n - 1) / 2) * CHOIR.wallX, 20, WORLD_W - 20);
      const ty = p.y - CHOIR.wallY;
      gm.x += (tx - gm.x) * Math.min(1, dt * 6);
      gm.y += (ty - gm.y) * Math.min(1, dt * 6);
      if (gm.invuln > 0) gm.invuln -= dt;

      // Slow, heavy fire. They are a wall that happens to shoot, not a second
      // set of guns — and they take Escort Doctrine, because a golem is an
      // escort by any reasonable reading of the word.
      gm.fireT = (gm.fireT ?? this.rng() * 1.5) - dt;
      if (gm.fireT <= 0 && p.alive && p.fx[STATUS.JAM] <= 0) {
        gm.fireT = 1 / CHOIR.golemRate;
        this.spawnPlayerBullet(p, gm.x, gm.y - 14, 0, -p.stats.bulletSpeed * 0.8,
          p.stats.damage * CHOIR.golemDmg * p.stats.wingDmg, p.stats.bulletSize);
      }
    }
  }

  /** A golem is phased while its pilot is, exactly as an escort is. */
  golemImmune(p, gm) { return gm.invuln > 0 || p.invuln > 0 || p.ghost > 0 || p.fieldT > 0; }

  /** Age the wrecks on the field, and let a Reliquary haul someone out of one. */
  stepHulls(dt) {
    for (let i = this.hulls.length - 1; i >= 0; i--) {
      const h = this.hulls[i];
      h.y += CHOIR.hullDrift * dt;
      h.t -= dt;
      if (h.t <= 0 || h.y > WORLD_H + 30) {
        this.hulls.splice(i, 1);
        continue;
      }
      const owner = this.players.get(h.owner);
      // A grounded pilot's wreck stays in play. Pulling somebody back from
      // *out* is the single best thing she does, and refusing to try was the
      // wrong call.
      if (!owner || owner.alive) { this.hulls.splice(i, 1); continue; }

      const cost = reviveCost(this.level);
      let raised = false;
      for (const p of this.alivePlayers()) {
        if (!p.stats.reliquary || p.choir < cost) continue;
        if (dist2(p.x, p.y, h.x, h.y) > 30 * 30) continue;
        p.choir -= cost;
        raised = this.reviveHull(h);
        if (raised) this.hulls.splice(i, 1);
        break;
      }
      if (raised) continue;

      // A standing shrine is a second rescue route for boss arenas where
      // there may be no rank-and-file cores to fund a hands-on exhumation.
      // Several shrines can coexist, so one wreck is claimed by the nearest
      // shrine in range rather than being tugged in conflicting directions.
      let shrine = null, shrineD2 = Infinity;
      for (const sh of this.shrines) {
        const keeper = this.players.get(sh.owner);
        const reach = SHRINE.r * (keeper?.stats?.magnet ?? 1);
        sh.r = Math.round(reach);
        const d2 = dist2(h.x, h.y, sh.x, sh.y);
        if (d2 <= reach * reach && d2 < shrineD2) { shrine = sh; shrineD2 = d2; }
      }
      if (!shrine) continue;

      const d = Math.sqrt(shrineD2) || 1;
      const pull = Math.min(d, SHRINE.pull * dt);
      h.x += ((shrine.x - h.x) / d) * pull;
      h.y += ((shrine.y - h.y) / d) * pull;
      if (d - pull > 22 || !this.reviveHull(h)) continue;

      this.hulls.splice(i, 1);
      const si = this.shrines.indexOf(shrine);
      if (si >= 0) {
        this.emit('shrineoff', { x: shrine.x, y: shrine.y, c: shrine.c });
        this.shrines.splice(si, 1);
      }
    }
  }

  /**
   * The shrine. It drags every core on the field into itself, banks them for
   * the crew, and pays the crew back in bodies for every few it swallows. Its
   * wreck rescue is handled by stepHulls so each wreck chooses one nearest
   * shrine instead of being pulled several ways at once.
   */
  stepShrines(dt) {
    for (let i = this.shrines.length - 1; i >= 0; i--) {
      const sh = this.shrines[i];
      sh.t -= dt;
      if (sh.t <= 0) {
        this.emit('shrineoff', { x: sh.x, y: sh.y, c: sh.c });
        this.shrines.splice(i, 1);
        continue;
      }
      // A shrine is a salvage rig, so it reaches as far as its owner's does —
      // Salvage Magnet widens the pilot's own pickup radius and it would be
      // strange for the machine she built to ignore the same kit.
      const owner = this.players.get(sh.owner);
      const reach = SHRINE.r * (owner?.stats?.magnet ?? 1);
      sh.r = Math.round(reach);

      for (let j = this.pickups.length - 1; j >= 0; j--) {
        const k = this.pickups[j];
        if (k.type !== 'core') continue;
        const d2 = dist2(k.x, k.y, sh.x, sh.y);
        if (d2 > reach * reach) continue;
        const d = Math.sqrt(d2) || 1;
        k.x += ((sh.x - k.x) / d) * SHRINE.pull * dt;
        k.y += ((sh.y - k.y) / d) * SHRINE.pull * dt;
        if (d > 22) continue;

        const base = Math.round(k.v * this.coreMult);
        const gained = this.awardCores(base, owner);
        this.ctr.cores += this.coopetition ? gained : base;
        sh.took += 1;                    // one core, whatever it was worth
        this.pickups.splice(j, 1);
        this.emit('pickup', { x: sh.x, y: sh.y, k: 'core' });

        while (sh.took >= SHRINE.perAmalgam) {
          sh.took -= SHRINE.perAmalgam;
          this.spawnAmalgam(sh);
        }
      }
    }
  }

  /** A body the shrine has paid for, thrown at whatever is nearest. */
  spawnAmalgam(sh) {
    const spread = sh.atOwner ? 0 : (this.rng() - 0.5) * 40;
    this.amalgams.push({
      id: this.id(), owner: sh.owner, c: sh.c,
      x: sh.x + spread, y: sh.y - 10,
      hp: SHRINE.amalgamHp, r: 13, t: 0, ang: 0,
    });
    this.emit('amalgam', { x: sh.x + spread, y: sh.y - 10, c: sh.c });
  }

  /** Walk the kamikazes, and let them go off. */
  stepAmalgams(dt) {
    for (let i = this.amalgams.length - 1; i >= 0; i--) {
      const a = this.amalgams[i];
      a.t += dt;
      let best = null, bd = Infinity;
      for (const e of this.enemies) {
        if (e.decoy) continue;
        const d = dist2(a.x, a.y, e.x, e.y);
        if (d < bd) { bd = d; best = e; }
      }
      // nothing left to charge, or it has been out too long
      if (!best || a.t > 12) {
        this.emit('boom', { x: a.x, y: a.y, c: a.c, big: 0 });
        this.amalgams.splice(i, 1);
        continue;
      }
      const d = Math.sqrt(bd) || 1;
      a.ang = Math.atan2(best.y - a.y, best.x - a.x) + Math.PI / 2;
      a.x += ((best.x - a.x) / d) * SHRINE.amalgamSpeed * dt;
      a.y += ((best.y - a.y) / d) * SHRINE.amalgamSpeed * dt;
      if (d > best.r + a.r) continue;

      // it goes off, and takes the neighbourhood with it
      const owner = this.players.get(a.owner);
      for (let j = this.enemies.length - 1; j >= 0; j--) {
        const e = this.enemies[j];
        if (dist2(e.x, e.y, a.x, a.y) > SHRINE.amalgamBlast * SHRINE.amalgamBlast) continue;
        if (this.hurtEnemy(e, SHRINE.amalgamDmg, owner, { x: e.x, y: e.y })) {
          this.killEnemy(e, owner);
          this.enemies.splice(j, 1);
        }
      }
      this.emit('boom', { x: a.x, y: a.y, c: a.c, big: 1, r: SHRINE.amalgamBlast });
      this.amalgams.splice(i, 1);
    }
  }

  /** A round that found nothing, or a hull hit: the run is over. */
  breakStreak(p, why) {
    if (!p?.stats?.marksman || !p.streak) return;
    p.streak = 0;
    this.emit('streakbreak', { x: p.x, y: p.y, c: p.colorIdx, why });
  }

  hurtPlayer(p, amount) {
    if (!p.alive || p.invuln > 0 || p.ghost > 0) return;
    if (p.shield > 0) {
      p.shield--; p.shieldT = 0; p.invuln = 40;
      this.emit('shieldhit', { x: p.x, y: p.y, c: p.colorIdx });
      return;
    }
    // Solar Mantle is its own regenerating layer, not ordinary upgrade shield.
    if (p.stats.lastLight && p.ll && this.lightOnline(p, 'mantle') && p.ll.mantle > 0) {
      p.ll.mantle--; p.ll.mantleT = 0; p.invuln = 40;
      this.addParadox(p, LAST_LIGHT.paradoxMantle);
      this.emit('shieldhit', { x: p.x, y: p.y, c: p.colorIdx });
      return;
    }
    if (p.stats.lastLight && p.ll) {
      for (let hit = 0; hit < amount; hit++) {
        const choices = LAST_LIGHT.parts.filter(x => this.lightPhysical(p, x.id));
        if (choices.length) {
          const part = choices[Math.min(choices.length - 1, (this.rng() * choices.length) | 0)];
          p.ll.parts[part.id] = 0;
          delete p.ll.desync[part.id];
          p.ll.lost.push(part.id);
          p.ll.wingReady[part.id] = 0;
          this.emit('partdown', { x: p.x + part.x, y: p.y + part.y, c: p.colorIdx });
        } else p.ll.coreHp--;
      }
      this.syncLastLight(p);
    } else p.hp -= amount;
    p.rampT = 0;                       // one hit and Redshift is back to zero
    this.breakStreak(p, 'hit');        // and so is a marksman's run
    // Losing a lad takes the wind out of the rest of them. A shield eats the
    // hit above and costs nothing, same as Redshift.
    if (p.stats.squad) {
      p.moxie = Math.max(SQUAD.moxieMin, (p.moxie ?? SQUAD.moxieMin) * SQUAD.moxieHurt);
    }
    const beacon = this.beaconFor(p);
    p.invuln = p.stats.invulnAfterHit + (beacon ? LAST_LIGHT.beaconGrace * 60 : 0);
    if (beacon) this.addParadox(beacon, LAST_LIGHT.paradoxBeacon);
    this.ctr.hull += amount;
    this.emit('hurt', { x: p.x, y: p.y, c: p.colorIdx });
    if (p.hp <= 0) {
      p.alive = false;
      p.hp = 0;
      if (p.ll) { p.ll.jumpHeld = false; p.ll.jumpT = 0; }
      this.emit('boom', { x: p.x, y: p.y, c: p.colorIdx, big: 1 });
      // the escort goes down with its pilot
      while (p.wing.length) this.killWingman(p, p.wing[0]);
      // With a Reliquary in the crew a downed pilot always leaves a hull —
      // whether or not she is alive to reach it right now, and whether or not
      // there was a life left to spend. Gating it on her being up meant the one
      // moment a rescue matters most, with her respawning too, was the one
      // moment there was nothing to rescue.
      //
      // The hull remembers whether a life was actually spent on it, because a
      // pilot grounded for want of one is not owed a refund — but hauling them
      // back out is still on the table, and that is the best thing she does.
      const reaper = [...this.players.values()].some(q => q.stats.reliquary);
      const extra = reaper ? CHOIR.respawnBonus : 0;
      const lifeCost = this.lives > 0
        ? Math.min(this.lives, p.stats.lastLight ? 2 : 1) : 0;
      const paid = lifeCost > 0;
      if (paid) {
        p.lightHalfRespawn = !!(p.stats.lastLight && lifeCost === 1);
        this.lives -= lifeCost; this.ctr.lives += lifeCost;
        p.respawn = 3 * this.respawnScale + extra;
      } else { p.lightHalfRespawn = false; this.ctr.lives++; p.out = true; }
      if (reaper) this.dropHull(p, lifeCost || false);
    }
  }

  applyStatus(p, status) {
    if (!p.alive || p.ghost > 0) return;
    const dur = status === STATUS.JAM ? 2.4 : status === STATUS.SCRAMBLE ? 3.2 : 4.0;
    p.fx[status] = Math.max(p.fx[status] || 0, dur);
    this.emit('hex', { x: p.x, y: p.y, c: p.colorIdx, s: status });
  }

  // -- enemies -------------------------------------------------------------
  stepEnemies(dt) {
    const sway = Math.sin(this.formT * 0.55) * 105;
    const bob = Math.sin(this.formT * 1.1) * 10;
    const alive = this.targetable();
    const anyAlive = this.alivePlayers();

    // support auras — recomputed each tick, counts are tiny
    const warders = this.enemies.filter(e => e.kind === ENEMY_KIND.WARDER && e.state !== 'entering');
    const cantors = this.enemies.filter(e => e.kind === ENEMY_KIND.CANTOR && e.state !== 'entering');
    if (warders.length || cantors.length) {
      for (const e of this.enemies) {
        e.shielded = 0; e.buffed = 0;
        for (const w of warders) {
          if (w !== e && dist2(e.x, e.y, w.x, w.y) < w.aura * w.aura) { e.shielded = 1; break; }
        }
        for (const c of cantors) {
          if (c !== e && dist2(e.x, e.y, c.x, c.y) < c.aura * c.aura) { e.buffed = 1; break; }
        }
      }
    } else {
      for (const e of this.enemies) { e.shielded = 0; e.buffed = 0; }
    }

    // dive scheduler
    this.diveTimer -= dt;
    if (this.diveTimer <= 0 && alive.length) {
      const base = Math.max(0.35, 1.7 - this.level * 0.06);
      this.diveTimer = base * (0.6 + this.rng() * 0.8);
      const cands = this.enemies.filter(e => e.state === 'formation' && !e.isBoss && e.diveW > 0);
      if (cands.length) {
        const w = e => e.diveW * (e.buffed ? 1.5 : 1);
        const totalW = cands.reduce((s, e) => s + w(e), 0);
        let r = this.rng() * totalW;
        let choice = cands[cands.length - 1];
        for (const e of cands) { r -= w(e); if (r <= 0) { choice = e; break; } }
        const tgt = alive[(this.rng() * alive.length) | 0];
        choice.state = 'diving';
        choice.t = 0;
        choice.dvx = (tgt.x - choice.x) * 0.55;
        choice.dvy = 320;
        choice.curve = (this.rng() < 0.5 ? -1 : 1) * (140 + this.rng() * 180);
      }
    }

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.flash > 0) e.flash -= dt;

      // --- status effects on the enemy -----------------------------------
      if (e.burnT > 0) {
        e.burnT -= dt;
        e.hp -= e.burnD * dt;
        if (e.hp <= 0) {
          this.killEnemy(e, this.players.get(e.burnBy));
          this.enemies.splice(i, 1);
          continue;
        }
      }
      if (e.slowT > 0) e.slowT -= dt;
      if (e.stunT > 0) {
        e.stunT -= dt;
        e.t += dt;                   // keep its clock moving so it resumes cleanly
        continue;                    // stunned: no movement, no shooting
      }
      const rate = e.slowT > 0 ? 0.4 : 1;
      const sdt = dt * rate;

      if (e.isBoss) {
        if (e.invulnT > 0) e.invulnT -= sdt;
        if (e.decoy) this.stepDecoy(e, sdt);
        else BOSSES[e.bt].step(this, e, sdt, alive.length ? alive : anyAlive);
        continue;
      }
      if (e.state === 'orbit') { this.stepOrbiter(e, sdt); continue; }
      if (e.state === 'guard') { this.stepPraetorian(e, sdt, alive); continue; }

      e.t += sdt;
      const fx = e.sx + sway;
      const fy = e.sy + bob;

      if (e.state === 'entering') {
        if (e.t < 0) continue;
        const k = clamp(e.t / 1.5, 0, 1);
        const ease = 1 - Math.pow(1 - k, 3);
        const arcX = e.x + (fx - e.x) * ease;
        const arcY = e.y + (fy - e.y) * ease - Math.sin(ease * Math.PI) * 120;
        e.vx = (arcX - e.x) / sdt; e.vy = (arcY - e.y) / sdt;
        e.x = arcX; e.y = arcY;
        if (k >= 1) { e.state = 'formation'; e.vx = 0; e.vy = 0; }
      } else if (e.state === 'formation') {
        e.vx = (fx - e.x) * 6; e.vy = (fy - e.y) * 6;
        e.x += (fx - e.x) * Math.min(1, sdt * 6);
        e.y += (fy - e.y) * Math.min(1, sdt * 6);
      } else if (e.state === 'diving') {
        const curveT = Math.sin(e.t * 2.2) * e.curve;
        e.vx = e.dvx * 0.6 + curveT;
        e.vy = e.dvy * e.speed;
        if (e.t < 1.1 && alive.length) {
          let best = null, bd = Infinity;
          for (const p of alive) { const d = dist2(e.x, e.y, p.x, p.y); if (d < bd) { bd = d; best = p; } }
          if (best) e.vx += (best.x - e.x) * 0.9;
        }
        e.x += e.vx * sdt; e.y += e.vy * sdt;
        if (e.x < -80) e.x = WORLD_W + 80;
        if (e.x > WORLD_W + 80) e.x = -80;
        if (e.y > WORLD_H + 60) { e.state = 'returning'; e.y = -60; e.x = e.sx + sway; e.t = 0; }
      } else if (e.state === 'returning') {
        e.x += (fx - e.x) * Math.min(1, sdt * 4);
        e.y += (fy - e.y) * Math.min(1, sdt * 4);
        if (e.t >= 1) e.state = 'formation';

      // --- running battle: swoop in, make a pass, then run for it ---------
      } else if (e.state === 'runIn') {
        e.rt += sdt / e.rdur;
        const k = clamp(e.rt, 0, 1);
        const mk = 1 - k;
        const nx = mk * mk * e.p0x + 2 * mk * k * e.p1x + k * k * e.p2x;
        const ny = mk * mk * e.p0y + 2 * mk * k * e.p1y + k * k * e.p2y;
        e.vx = (nx - e.x) / Math.max(sdt, 1e-4);
        e.vy = (ny - e.y) / Math.max(sdt, 1e-4);
        e.x = nx; e.y = ny;
        if (k >= 1) {
          e.state = 'runRam';
          e.ramT = 0;
          const tgt = alive.length ? alive[(this.rng() * alive.length) | 0] : null;
          const ang = tgt ? Math.atan2(tgt.y - e.y, tgt.x - e.x) : Math.PI / 2;
          const spd = 265 * e.speed;
          e.vx = Math.cos(ang) * spd; e.vy = Math.sin(ang) * spd;
          this.emit('ramming', { x: e.x, y: e.y });
        }
      } else if (e.state === 'runRam') {
        e.ramT += sdt;
        // steers for the first beat, then commits to the line
        if (e.ramT < 0.55 && alive.length) {
          let best = null, bd = Infinity;
          for (const p of alive) { const d = dist2(e.x, e.y, p.x, p.y); if (d < bd) { bd = d; best = p; } }
          if (best) {
            const spd = Math.hypot(e.vx, e.vy) || 300;
            const ta = Math.atan2(best.y - e.y, best.x - e.x);
            const ca = Math.atan2(e.vy, e.vx);
            const da = ((ta - ca + Math.PI * 3) % TAU) - Math.PI;
            const na = ca + clamp(da, -2.6 * sdt, 2.6 * sdt);
            e.vx = Math.cos(na) * spd; e.vy = Math.sin(na) * spd;
          }
        }
        e.x += e.vx * sdt; e.y += e.vy * sdt;
        if (e.ramT > 1.5 || e.y > WORLD_H - 30) { e.state = 'runOut'; e.rt = 0; }
      } else if (e.state === 'runOut') {
        e.rt += sdt;
        e.vx += e.outSign * 620 * sdt;
        e.vy = e.vy * 0.985 - 90 * sdt;      // pull up and away
        e.x += e.vx * sdt; e.y += e.vy * sdt;
        if (e.x < -140 || e.x > WORLD_W + 140 || e.y < -140 || e.y > WORLD_H + 140) {
          this.emit('escaped', { x: clamp(e.x, 10, WORLD_W - 10), y: clamp(e.y, 10, WORLD_H - 10) });
          this.enemies.splice(i, 1);
          continue;                          // escaped: no score, no salvage
        }
      }

      // shooting
      if (e.fireRate > 0 && alive.length) {
        e.fireT -= sdt * (e.buffed ? CANTOR_RATE : 1);
        if (e.fireT <= 0) {
          e.fireT = (2.6 / e.fireRate) * (0.65 + this.rng() * 0.7);
          const tgt = alive[(this.rng() * alive.length) | 0];
          const spd = 300 + this.level * 6;
          if (e.kind === ENEMY_KIND.BASTION) {
            // marks the ground a pilot is standing on right now and shells it
            this.spawnShell(e.x, e.y, tgt.x, tgt.y, 235, 84);
            if (this.level >= 14 && alive.length > 1) {
              const other = alive[(this.rng() * alive.length) | 0];
              if (other !== tgt) this.spawnShell(e.x, e.y, other.x, other.y, 235, 84);
            }
          } else if (e.kind === ENEMY_KIND.MINE_LAYER) {
            // A hard source cap matters even under a Cantor buff: this hull
            // may maintain two obstacles, never carpet the arena by itself.
            const active = this.ebullets.filter(b =>
              b.k === BULLET_KIND.MINE && b.source === e.id).length;
            if (active < 2) {
              const ang = Math.atan2(tgt.y - e.y, tgt.x - e.x) + (this.rng() - 0.5) * 0.24;
              this.spawnEnemyBullet(e.x, e.y, ang, 120 + this.rng() * 50,
                BULLET_KIND.MINE, {
                  fuse: 10 + this.rng() * 2,
                  target: tgt.id,
                  source: e.id,
                });
              this.emit('mine', { x: e.x, y: e.y });
            }
          } else if (e.kind === ENEMY_KIND.ELITE) {
            const ang = Math.atan2(tgt.y - e.y, tgt.x - e.x);
            for (let k = -1; k <= 1; k++) this.spawnEnemyBullet(e.x, e.y, ang + k * 0.22, spd);
          } else {
            this.spawnEnemyBullet(e.x, e.y, Math.atan2(tgt.y - e.y, tgt.x - e.x), spd);
          }
        }
      }
    }
  }

  /** Warden/Emperor bodyguards: a spinning ring that eats incoming fire. */
  stepOrbiter(e, dt) {
    const b = this.enemies.find(x => x.id === e.guardOf);
    if (!b) { e.state = 'diving'; e.guardOf = undefined; return; }
    e.t += dt;
    const ang = e.t * 1.5 + (e.orbitIndex * TAU) / Math.max(1, e.orbitCount);
    const tx = b.x + Math.cos(ang) * e.orbitR;
    const ty = b.y + Math.sin(ang) * e.orbitR * 0.72;
    e.vx = (tx - e.x) / Math.max(dt, 0.001);
    e.vy = (ty - e.y) / Math.max(dt, 0.001);
    e.x = tx; e.y = ty;
  }

  /** Praetorians flank the Preator and lay down aimed volleys. */
  stepPraetorian(e, dt, alive) {
    const b = this.enemies.find(x => x.id === e.guardOf);
    e.t += dt;
    if (b) {
      const ang = Math.sin(e.t * 0.6 + e.orbitIndex) * 0.9 + (e.orbitIndex - (e.orbitCount - 1) / 2) * 0.6;
      const tx = clamp(b.x + Math.sin(ang) * e.orbitR, 70, WORLD_W - 70);
      const ty = b.y + 110 + Math.cos(e.t * 0.9 + e.orbitIndex) * 40;
      e.x += (tx - e.x) * Math.min(1, dt * 2.4);
      e.y += (ty - e.y) * Math.min(1, dt * 2.4);
    } else {
      // A contract patrol has no boss to orbit; hold a visible firing lane.
      e.x += ((e.sx ?? WORLD_W / 2) + Math.sin(e.t * 0.8) * 115 - e.x) * Math.min(1, dt * 1.8);
      e.y += ((e.sy ?? 155) - e.y) * Math.min(1, dt * 2.4);
    }
    if (!alive.length) return;
    e.fireT -= dt * (e.buffed ? CANTOR_RATE : 1);
    if (e.fireT <= 0) {
      e.fireT = 2.2 + this.rng() * 1.4;
      const tgt = alive[(this.rng() * alive.length) | 0];
      const ang = Math.atan2(tgt.y - e.y, tgt.x - e.x);
      for (let k = -1; k <= 1; k++) this.spawnEnemyBullet(e.x, e.y, ang + k * 0.19, 320 + this.level * 4);
    }
  }

  /** Decoys drift convincingly but do nothing. */
  stepDecoy(e, dt) {
    e.t += dt;
    e.driftPhase += dt * 0.8;
    e.x += Math.sin(e.driftPhase) * 40 * dt;
    e.y = e.sy + Math.cos(e.driftPhase * 1.4) * 30;
    e.spin += dt * 1.6;
  }

  spawnEnemyBullet(x, y, ang, spd, kind = BULLET_KIND.NORMAL, extra = {}) {
    const r = kind === BULLET_KIND.HEAVY ? 14 : kind === BULLET_KIND.MINE ? 11 : kind === BULLET_KIND.HEX ? 9 : 7;
    const mine = kind === BULLET_KIND.MINE;
    const fuse = mine && Number.isFinite(extra.fuse) ? extra.fuse : MINE_MOTION.defaultFuse;
    const bullet = {
      id: this.id(), x, y,
      vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd,
      r, k: kind, life: mine ? fuse + 4 : 6,
      ...(mine ? { fuse, mineAge: 0, anchored: false } : {}),
      ...extra,
    };
    this.ebullets.push(bullet);
    return bullet;
  }

  /**
   * Artillery. A shell is lobbed at where a pilot is *right now* and detonates
   * there in a blast radius — the threat is the marked ground, not the shell,
   * so the counter is to move rather than to weave.
   */
  spawnShell(x, y, tx, ty, spd = 235, blast = 84, frag = 0) {
    const ang = Math.atan2(ty - y, tx - x);
    this.ebullets.push({
      id: this.id(), x, y,
      vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd,
      r: 14, k: BULLET_KIND.HEAVY, life: 7,
      tx, ty, blast, frag,
    });
    this.emit('shellfire', { x, y, tx, ty });
  }

  detonateShell(b) {
    const r2 = b.blast * b.blast;
    this.emit('shellburst', { x: b.x, y: b.y, r: b.blast });

    // fragmenting shells throw a ring of fire well past the blast itself
    if (b.frag > 0) {
      const off = this.rng() * TAU;
      for (let i = 0; i < b.frag; i++) {
        this.spawnEnemyBullet(b.x, b.y, off + (i * TAU) / b.frag, 190 + this.rng() * 90);
      }
    }
    for (const p of this.alivePlayers()) {
      // escorts caught in the blast go up with everything else — unless the
      // pilot dashed the whole formation clear in time
      for (const w of [...p.wing]) {
        if (this.wingImmune(p, w)) continue;
        if (dist2(w.x, w.y, b.x, b.y) < r2) this.killWingman(p, w, b);
      }
      if (p.ghost > 0 || p.invuln > 0) continue;
      if (this.playerHit(p, b.x, b.y, b.blast)) this.hurtPlayer(p, 2);
    }
  }

  // -- bullets & pickups ---------------------------------------------------
  stepBullets(dt) {
    for (let i = this.pbullets.length - 1; i >= 0; i--) {
      const b = this.pbullets[i];
      if (b.homing > 0) {
        let best = null, bd = Infinity;
        for (const e of this.enemies) {
          if (e.y > b.y + 40) continue;
          const d = dist2(b.x, b.y, e.x, e.y);
          if (d < bd) { bd = d; best = e; }
        }
        if (best) {
          const sp = Math.hypot(b.vx, b.vy);
          const ta = Math.atan2(best.y - b.y, best.x - b.x);
          const ca = Math.atan2(b.vy, b.vx);
          const da = ((ta - ca + Math.PI * 3) % TAU) - Math.PI;
          const turn = b.homing * HOMING_TURN * dt;
          const na = ca + clamp(da, -turn, turn);
          b.vx = Math.cos(na) * sp; b.vy = Math.sin(na) * sp;
        }
      }
      b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;

      // A round thins out once it has outrun its calibre, and eventually stops
      // existing. Accumulated travel rather than displacement from the muzzle:
      // a Weaver's rounds home, and a curving one must never un-shrink.
      let spent = false;
      if (b.sz) {
        b.flown += b.spd * dt;
        if (b.flown > SHOT.hold * b.sz) {
          b.r = shotRadius(b.sz, b.flown);
          spent = b.flown >= (SHOT.hold + SHOT.fade) * b.sz;
          if (spent) this.emit('spent', { x: b.x, y: b.y, c: b.c });
        }
      }

      if (spent || b.y < -40 || b.y > WORLD_H + 40 ||
          b.x < -40 || b.x > WORLD_W + 40 || b.life <= 0) {
        // a rail round that never touched anything is a wasted one
        if (b.rail && !b.counted) this.breakStreak(this.players.get(b.owner), 'miss');
        this.pbullets.splice(i, 1);
      }
    }

    for (let i = this.ebullets.length - 1; i >= 0; i--) {
      const b = this.ebullets[i];

      if (b.k === BULLET_KIND.HEAVY && b.tx !== undefined) {
        const dx = b.tx - b.x, dy = b.ty - b.y;
        const step = Math.hypot(b.vx, b.vy) * dt;
        // detonate on arrival — or the moment it would overshoot the mark
        if (dx * dx + dy * dy <= step * step + 4) {
          b.x = b.tx; b.y = b.ty;
          this.detonateShell(b);
          this.ebullets.splice(i, 1);
          continue;
        }
      }

      // A sabotage ring: bolts pinned to a circle around where a pilot was
      // standing, sweeping round it like a saw, then loosing inward at whoever
      // they were cast on. Standing still is no longer a way to dodge them,
      // and anyone else caught inside the ring has to leave through it.
      if (b.orb) {
        b.orb.t -= dt;
        if (b.orb.t > 0) {
          b.orb.a += b.orb.spin * dt;
          b.x = b.orb.cx + Math.cos(b.orb.a) * b.orb.r;
          b.y = b.orb.cy + Math.sin(b.orb.a) * b.orb.r;
          b.vx = 0; b.vy = 0;
        } else {
          // released at the target's *live* position, not where it was cast
          const t = this.players.get(b.orb.tid);
          const live = t && t.alive && !t.out;
          const ang = Math.atan2((live ? t.y : b.orb.cy) - b.y, (live ? t.x : b.orb.cx) - b.x);
          b.vx = Math.cos(ang) * b.orb.spd;
          b.vy = Math.sin(ang) * b.orb.spd;
          this.emit('sawfire', { x: b.x, y: b.y });
          b.orb = null;
        }
      }

      if (b.k === BULLET_KIND.MINE) {
        b.fuse -= dt;
        b.mineAge = (b.mineAge || 0) + dt;

        if (!b.anchored) {
          let target = this.players.get(b.target);
          if (!target || !target.alive || target.out) {
            const pilots = this.alivePlayers();
            target = pilots.length
              ? pilots.reduce((best, p) => dist2(b.x, b.y, p.x, p.y) <
                dist2(b.x, b.y, best.x, best.y) ? p : best, pilots[0])
              : null;
            if (target) b.target = target.id;
          }

          if (target) {
            const dx = target.x - b.x, dy = target.y - b.y;
            const d = Math.hypot(dx, dy) || 1;
            // Guidance falls linearly to zero at the standoff radius. Once the
            // mine gets close, its growing brakes are the only force left.
            const approach = clamp(
              (d - MINE_MOTION.stopRadius) /
              (MINE_MOTION.homeRange - MINE_MOTION.stopRadius), 0, 1);
            const accel = MINE_MOTION.accel * approach;
            b.vx += (dx / d) * accel * dt;
            b.vy += (dy / d) * accel * dt;
          }

          const speed = Math.hypot(b.vx, b.vy);
          if (speed > 0) {
            const decel = MINE_MOTION.baseDecel + b.mineAge * MINE_MOTION.decelGrowth;
            const next = Math.max(0, Math.min(speed, MINE_MOTION.maxSpeed) - decel * dt);
            if (next <= 0) {
              b.vx = 0; b.vy = 0; b.anchored = true;
            } else {
              b.vx = (b.vx / speed) * next;
              b.vy = (b.vy / speed) * next;
            }
          } else if (!target || dist2(b.x, b.y, target.x, target.y) <=
              MINE_MOTION.stopRadius * MINE_MOTION.stopRadius) {
            b.anchored = true;
          }
        } else {
          b.vx = 0; b.vy = 0;
        }

        if (b.fuse <= 0) {
          const n = 10;
          const off = this.rng() * TAU;
          for (let j = 0; j < n; j++) this.spawnEnemyBullet(b.x, b.y, off + (j * TAU) / n, 230);
          this.emit('minepop', { x: b.x, y: b.y });
          this.ebullets.splice(i, 1);
          continue;
        }
      }
      // The Snare. A round that crosses the field is dragged to a crawl and
      // stays that way — the field answers a *pattern*, not a shot, which is
      // the one thing nothing else in the fleet does. Friendly fire is not
      // touched: only this loop runs, and it is the enemy's.
      if (!b.snared) {
        for (const p of this.players.values()) {
          if (p.snareT <= 0 || !p.alive) continue;
          if (dist2(b.x, b.y, p.x, p.y) > SNARE.r * SNARE.r) continue;
          b.vx *= SNARE.slow; b.vy *= SNARE.slow;
          b.snared = 1;
          b.life += 3;              // so a crawling round is not simply deleted
          this.emit('snared', { x: b.x, y: b.y });
          break;
        }
      }

      b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
      if (b.y < -50 || b.y > WORLD_H + 50 || b.x < -50 || b.x > WORLD_W + 50 || b.life <= 0) {
        this.ebullets.splice(i, 1);
      }
    }
  }

  stepPickups(dt) {
    const alive = this.alivePlayers();
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const k = this.pickups[i];
      k.y += k.vy * dt;
      k.x += k.vx * dt;
      k.vy = Math.min(k.vy + 90 * dt, 200);
      k.life -= dt;
      let taken = false;
      for (const p of alive) {
        const rad = 34 * p.stats.magnet;
        const d = dist2(k.x, k.y, p.x, p.y);
        if (d < (rad + 120) * (rad + 120)) {
          const dd = Math.sqrt(d) || 1;
          k.x += ((p.x - k.x) / dd) * 260 * dt * p.stats.magnet;
          k.y += ((p.y - k.y) / dd) * 260 * dt * p.stats.magnet;
        }
        if (d < (rad + 14) * (rad + 14)) {
          if (k.type === 'core') {
            const base = Math.round(k.v * this.coreMult);
            const gained = this.awardCores(base, p);
            this.ctr.cores += this.coopetition ? gained : base;
            // The Reliquary is paid twice for the same scrap: the crew banks it
            // as normal, and she keeps a tally of it as Choir. Nobody else
            // loses anything by her picking it up.
            if (p.stats.reliquary) {
              p.choir = Math.min(choirMax(this.level), p.choir + gained);
            }
          }
          else if (k.type === 'heal') this.healPlayer(p, 1);
          else if (k.type === 'life') this.lives += 1;
          this.emit('pickup', { x: k.x, y: k.y, k: k.type });
          taken = true; break;
        }
      }
      if (taken || k.life <= 0 || k.y > WORLD_H + 30) this.pickups.splice(i, 1);
    }
  }

  dropLoot(e, byPlayer) {
    if (e.barren) return;                  // a summoned escort pays nothing
    const luck = byPlayer?.stats.luck || 0;
    if (e.cores > 0) {
      const modifier = this.chapterModifier();
      const drops = modifier === 'rich' ? 2
        : modifier === 'lean' ? (this.rng() < 0.5 ? 1 : 0) : 1;
      for (let i = 0; i < drops; i++) {
        this.pickups.push({
          id: this.id(), x: e.x + i * 12, y: e.y, vx: (this.rng() - 0.5) * 60, vy: 40,
          type: 'core', v: Math.round(e.cores * (1 + luck * 0.5)), life: 12,
        });
      }
    }
    // crew lives now only ever come from bosses (or the starbase)
    if (e.isBoss && !e.decoy) {
      this.pickups.push({ id: this.id(), x: e.x - 18, y: e.y, vx: -20, vy: 25, type: 'life', v: 1, life: 20 });
      this.pickups.push({ id: this.id(), x: e.x + 18, y: e.y, vx: 20, vy: 25, type: 'heal', v: 1, life: 20 });
    } else if (this.rng() < 0.05 * (1 + luck * 2)) {
      this.pickups.push({ id: this.id(), x: e.x + 12, y: e.y, vx: (this.rng() - 0.5) * 60, vy: 30, type: 'heal', v: 1, life: 12 });
    }
  }

  killEnemy(e, byPlayer) {
    bumpMoxie(byPlayer, SQUAD.moxieKill);

    // Reaper's Due — the occasional kill patches you back up
    if (byPlayer?.stats?.lifesteal > 0 && byPlayer.alive &&
        (byPlayer.hp < byPlayer.stats.maxHp || byPlayer.ll?.lost.length) && this.rng() < byPlayer.stats.lifesteal) {
      this.healPlayer(byPlayer, 1);
      this.emit('spawn', { x: byPlayer.x, y: byPlayer.y, c: byPlayer.colorIdx });
    }
    this.score += e.score;
    if (byPlayer) { byPlayer.score += e.score; byPlayer.kills++; }

    if (e.bounty && e.bountyReward > 0) {
      const gained = this.awardCores(e.bountyReward, byPlayer, { crew: !byPlayer });
      this.ctr.cores += this.coopetition ? gained : e.bountyReward;
      this.emit('bounty', { x: e.x, y: e.y, v: e.bountyReward });
    }

    if (e.decoy) { this.emit('decoypop', { x: e.x, y: e.y, r: e.r }); return; }

    this.ctr.kills++;
    if (e.kind === ENEMY_KIND.SPLITTER) this.ctr.splitters++;
    if (e.kind === ENEMY_KIND.WARDER || e.kind === ENEMY_KIND.CANTOR || e.kind === ENEMY_KIND.BASTION) {
      this.ctr.priority++;
    }

    // the web lets go of anything that dies, from both ends
    if (e.web) {
      for (const o of e.web) if (o?.web) o.web = o.web.filter(x => x !== e);
      e.web.length = 0;
    }
    for (const p of this.players.values()) if (p.loomLast === e) p.loomLast = null;

    this.emit('boom', { x: e.x, y: e.y, c: 9, big: e.isBoss ? 2 : 0, r: e.r });
    this.dropLoot(e, byPlayer);

    // free the prisoner: their killer takes them on, or any crewmate with room
    if (e.captive) {
      const host = [byPlayer, ...this.alivePlayers()]
        .find(p => p && p.alive && !p.out && p.wing.length < MAX_WINGMEN);
      if (host) {
        this.addWingman(host, { free: true });
        this.emit('rescue', { x: e.x, y: e.y, c: host.colorIdx });
      }
    }

    // The shell is the enemy; the two children are deliberately one-hull,
    // barren Minions so a Splitter cannot print extra salvage.
    if (e.kind === ENEMY_KIND.SPLITTER) {
      for (let i = 0; i < 2; i++) {
        this.spawnMinion(e, { dive: true, weak: true, index: i, count: 2 });
      }
      this.emit('summon', { x: e.x, y: e.y });
    }

    if (e.isBoss) {
      // one medal per encounter, however many hulls the encounter had
      const othersLeft = this.enemies.some(x => x.isBoss && !x.decoy && x !== e);
      if (!othersLeft) {
        this.medals += 1;
        if (e.bt) this.award(e.bt);
        this.emit('medal', { x: e.x, y: e.y });
      }
      // the guard dies with its master
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        if (this.enemies[i].guardOf === e.id) {
          this.emit('boom', { x: this.enemies[i].x, y: this.enemies[i].y, c: 9, big: 0 });
          this.enemies.splice(i, 1);
        }
      }
    }

    if (byPlayer && byPlayer.stats.nova > 0) {
      const n = 4 + byPlayer.stats.nova * 2;
      for (let i = 0; i < n; i++) {
        const ang = (i * TAU) / n + this.rng();
        this.pbullets.push({
          id: this.id(), x: e.x, y: e.y,
          vx: Math.cos(ang) * 460, vy: Math.sin(ang) * 460,
          dmg: byPlayer.stats.damage * 0.45, r: 4, owner: byPlayer.id,
          c: byPlayer.colorIdx, pierce: 0, homing: 0, chain: 0, life: 0.7,
        });
      }
    }
    if (byPlayer && byPlayer.stats.phantom > 0 && this.rng() < byPlayer.stats.phantom) {
      byPlayer.ghost = 1.6;
      this.emit('phase', { x: byPlayer.x, y: byPlayer.y, c: byPlayer.colorIdx });
    }
  }

  /** How much of an incoming hit an enemy actually takes. */
  damageScale(e) {
    let s = 1;
    if (e.invulnT > 0) return 0;
    if (e.shielded) s *= WARDER_REDUCTION;
    if (e.isBoss && !e.decoy) {
      const def = BOSSES[e.bt];
      if (def?.damageScale) s *= def.damageScale(this, e);
    }
    return s;
  }

  hurtEnemy(e, raw, owner, at) {
    if (e.decoy) {           // a decoy pops on any hit and gives nothing
      e.hp = 0;
      return true;
    }
    const scale = this.damageScale(e);
    if (scale <= 0) { this.emit('deflect', { x: at?.x ?? e.x, y: at?.y ?? e.y }); return false; }

    // Pyre Doctrine: a target that is already alight takes amplified hits. The
    // burn itself is applied after damage, so the round that lights an enemy
    // is never the one that benefits — you have to keep shooting it.
    const amp = (e.burnT > 0 && owner?.stats?.burnAmp > 1) ? owner.stats.burnAmp : 1;
    // e.flash gates this: a target hit moments ago is still lit, so rapid fire
    // into one enemy reports once rather than flooding the event stream
    if (amp > 1 && !(e.flash > 0)) {
      this.emit('pyre', { x: at?.x ?? e.x, y: at?.y ?? e.y, c: owner.colorIdx });
    }
    const dealt = raw * amp * scale;
    e.hp -= dealt;
    e.flash = 0.12;

    // The Loom. A Weaver's hit threads its target to the last thing it hit;
    // anybody's damage to a threaded target bleeds along the web. `bleeding`
    // guards the recursion — a strand must never pay itself back.
    if (owner?.stats?.loom && !this.bleeding) this.spinThread(owner, e);
    if (!this.bleeding && dealt > 0) this.bleedWeb(e, dealt, owner, at);

    // The Emperor doesn't die the first time. Emptying the bar tips it into
    // its ascendant stage instead — a second, harder fight on the same hull.
    if (e.hp <= 0 && e.bt === 'emperor' && (e.stage || 1) === 1) {
      e.stage = 2;
      e.maxHp = Math.round(e.maxHp * 0.9);
      e.hp = e.maxHp;
      e.phase = 0;
      e.kits = ['warden', 'preator', 'vizier', 'all'];
      e.atkT = 2.2;
      e.raidT = 12;
      e.invulnT = 2.2;                   // a beat to read the transformation
      this.emit('ascend', { x: e.x, y: e.y });
      return false;
    }

    bumpMoxie(owner, e.isBoss ? SQUAD.moxieBossHit : SQUAD.moxieHit);
    if (scale < 1) this.emit('softhit', { x: at?.x ?? e.x, y: at?.y ?? e.y });
    if (owner) this.applyOnHit(e, owner, at);
    return e.hp <= 0;
  }

  /** Burn, stun and slow riders that a pilot's rounds may carry. */
  applyOnHit(e, owner, at) {
    const s = owner.stats;
    if (s.burn > 0) {
      e.burnD = s.burn * s.damage;
      e.burnT = 3;
      e.burnBy = owner.id;
    }
    // bosses shrug off stuns — nothing should be able to lock one down
    if (s.stun > 0 && !e.isBoss && !(e.stunT > 0) && this.rng() < s.stun) {
      e.stunT = 0.7;
      this.emit('stun', { x: at?.x ?? e.x, y: at?.y ?? e.y });
    }
    if (s.slow > 0) e.slowT = 1.6;
  }

  collide() {
    // player bullets -> enemies
    for (let i = this.pbullets.length - 1; i >= 0; i--) {
      const b = this.pbullets[i];
      for (let j = this.enemies.length - 1; j >= 0; j--) {
        const e = this.enemies[j];
        if (e.state === 'entering' && e.t < 0) continue;
        const rr = e.r + b.r;
        if (dist2(b.x, b.y, e.x, e.y) > rr * rr) continue;

        const owner = this.players.get(b.owner);
        const dead = this.hurtEnemy(e, b.dmg * this.railMult(b, owner), owner, b);
        this.emit('hit', { x: b.x, y: b.y, c: b.c });
        // the round landed, so the run grows — a piercing shot only counts once
        if (b.rail && !b.counted && owner) {
          b.counted = 1;
          owner.streak = Math.min(RAIL_CAP, (owner.streak || 0) + 1);
        }
        if (dead) { this.killEnemy(e, owner); this.enemies.splice(j, 1); }

        // Arc Conduit: a fraction of hits jump onward to further targets
        if (b.chain > 0 && this.rng() < b.chain) {
          this.chainTo(e, b, owner, owner?.stats.chainJumps || 1);
        }

        if (b.pierce > 0) b.pierce--;
        else this.pbullets.splice(i, 1);
        break;
      }
    }

    // enemy bullets -> wingmen, then players
    for (let i = this.ebullets.length - 1; i >= 0; i--) {
      const b = this.ebullets[i];
      let consumed = false;

      // The Arc Barrier eats anything that reaches it, whoever it was aimed
      // at — which is the whole point of the hull. A crewmate tucked in behind
      // a Bulwark is genuinely covered.
      let blocked = false;
      for (const p of this.alivePlayers()) {
        if (!p.arcOn) continue;
        if (this.arcBlock(p, b)) { blocked = true; break; }
      }
      // a carrier's forcefield is a full sphere, not a forward arc — anything
      // that enters it dies, from any angle
      if (!blocked) {
        for (const p of this.alivePlayers()) {
          if (p.fieldT <= 0) continue;
          if (dist2(b.x, b.y, p.x, p.y) > CARRIER_FIELD_R * CARRIER_FIELD_R) continue;
          this.emit('fieldblock', { x: b.x, y: b.y, c: p.colorIdx });
          blocked = true;
          break;
        }
      }
      if (blocked) { this.ebullets.splice(i, 1); continue; }

      const shell = b.k === BULLET_KIND.HEAVY && b.tx !== undefined;

      // Seraph craft are the cargo carried by each Last Light wing. Losing one
      // closes that flight deck while a replacement is fabricated.
      for (const p of this.alivePlayers()) {
        const f = p.seraph?.find(x => dist2(b.x, b.y, x.x, x.y) < (b.r + x.r) * (b.r + x.r));
        if (!f) continue;
        if (shell) this.detonateShell(b);
        else {
          p.seraph.splice(p.seraph.indexOf(f), 1);
          p.ll.wingRebuild[f.wing].push(LAST_LIGHT.seraphRebuild);
          this.emit('fighterdown', { x: f.x, y: f.y, c: p.colorIdx });
          this.emit('boom', { x: f.x, y: f.y, c: p.colorIdx, big: 0 });
        }
        consumed = true; break;
      }
      if (consumed) { this.ebullets.splice(i, 1); continue; }

      // fighters are out over the field on their own, ahead of everyone — they
      // eat whatever they fly into before it ever reaches the deck
      for (const p of this.alivePlayers()) {
        if (!p.fighters.length) continue;
        const f = p.fighters.find(x => !this.fighterImmune(p, x) &&
          dist2(b.x, b.y, x.x, x.y) < (b.r + x.r) * (b.r + x.r));
        if (!f) continue;
        if (shell) this.detonateShell(b);
        else {
          f.hp -= b.k === BULLET_KIND.HEAVY ? 2 : 1;
          if (f.hp <= 0) this.killFighter(p, f, b);
          else this.emit('hit', { x: f.x, y: f.y, c: p.colorIdx });
        }
        consumed = true;
        break;
      }
      if (consumed) { this.ebullets.splice(i, 1); continue; }

      // A Reliquary's wall stands ahead of her and eats what it can. Three hull
      // each, so unlike an escort a golem soaks a burst rather than one round.
      for (const p of this.alivePlayers()) {
        if (!p.golems.length) continue;
        const gm = p.golems.find(x => !this.golemImmune(p, x) &&
          dist2(b.x, b.y, x.x, x.y) < (b.r + 15) * (b.r + 15));
        if (!gm) continue;
        if (shell) this.detonateShell(b);
        else {
          gm.hp -= b.k === BULLET_KIND.HEAVY ? 2 : 1;
          if (gm.hp <= 0) {
            p.golems.splice(p.golems.indexOf(gm), 1);
            this.emit('golemdown', { x: gm.x, y: gm.y, c: p.colorIdx });
          } else this.emit('hit', { x: gm.x, y: gm.y, c: p.colorIdx });
        }
        consumed = true;
        break;
      }
      if (consumed) { this.ebullets.splice(i, 1); continue; }

      // escorts are hit first — that's what you paid them for. Phased ones are
      // transparent, so the shot carries on to the pilot behind them.
      for (const p of this.alivePlayers()) {
        const w = p.wing.find(x => !this.wingImmune(p, x) &&
          dist2(b.x, b.y, x.x, x.y) < (b.r + x.r) * (b.r + x.r));
        if (!w) continue;
        if (shell) this.detonateShell(b);          // a shell going off takes the whole area
        else if (b.k === BULLET_KIND.HEX) this.applyStatus(p, b.status || STATUS.JAM);
        else this.killWingman(p, w, b);
        consumed = true;
        break;
      }
      if (consumed) { this.ebullets.splice(i, 1); continue; }

      for (const p of this.alivePlayers()) {
        if (p.ghost > 0) continue;
        if (!this.playerHit(p, b.x, b.y, b.r)) continue;
        if (shell) { this.detonateShell(b); consumed = true; }
        else if (b.k === BULLET_KIND.HEX) {
          if (p.invuln <= 0) { this.applyStatus(p, b.status || STATUS.JAM); consumed = true; }
        } else if (p.invuln <= 0) {
          this.hurtPlayer(p, b.k === BULLET_KIND.HEAVY ? 2 : 1);
          consumed = true;
        }
        break;
      }
      if (consumed) this.ebullets.splice(i, 1);
    }

    // enemy bodies -> wingmen
    for (let j = this.enemies.length - 1; j >= 0; j--) {
      const e = this.enemies[j];
      let done = false;
      for (const p of this.alivePlayers()) {
        const w = p.wing.find(x => !this.wingImmune(p, x) &&
          dist2(e.x, e.y, x.x, x.y) < (e.r + x.r) * (e.r + x.r));
        if (!w) continue;
        this.killWingman(p, w, e);
        if (!e.isBoss && e.state !== 'orbit' && !e.praetorian) {
          if (this.hurtEnemy(e, 2, null, e)) { this.killEnemy(e, null); this.enemies.splice(j, 1); }
        }
        done = true;
        break;
      }
      if (done) continue;
    }

    // enemy bodies -> the barrier. A hull thrown at a raised panel costs it a
    // point and leaves whatever threw it stunned in front of the shield: the
    // Bulwark cannot kill a rammer, but it can stop one dead and let the crew
    // do the rest. Checked before bodies reach pilots, so the wall is a wall.
    for (const p of this.alivePlayers()) {
      if (!p.arcOn) continue;
      for (const e of this.enemies) {
        if (e.decoy || (e.stunT || 0) > 0) continue;
        if (!this.arcBlock(p, { x: e.x, y: e.y, r: e.r }, ARC.ramCost)) continue;
        e.stunT = Math.max(e.stunT || 0, ARC.ramStun);
        this.emit('arcram', { x: e.x, y: e.y, c: p.colorIdx });
      }
    }

    // enemy bodies -> players (and dash ramming)
    // A Vanguard with Ram Prow turns its defensive field into a shock shell.
    // Each enemy is struck once per field activation rather than every tick it
    // remains inside the bubble.
    for (const p of this.alivePlayers()) {
      if (p.fieldT <= 0 || !(p.stats.dashDamage > 0)) continue;
      for (let j = this.enemies.length - 1; j >= 0; j--) {
        const e = this.enemies[j];
        if (p.fieldRamHits.has(e.id) || (e.state === 'entering' && e.t < 0)) continue;
        const reach = CARRIER_FIELD_R + e.r;
        if (dist2(p.x, p.y, e.x, e.y) > reach * reach) continue;
        p.fieldRamHits.add(e.id);
        if (this.hurtEnemy(e, p.stats.dashDamage, p, p)) {
          this.killEnemy(e, p);
          this.enemies.splice(j, 1);
        }
      }
    }

    for (let j = this.enemies.length - 1; j >= 0; j--) {
      const e = this.enemies[j];
      // Now that pilots can fly to the top edge, they share the air with the
      // entry lane. A wave still waiting its turn to fly in is not on the field
      // yet and must not be able to run anyone over from off-screen — the same
      // rule the bullet pass already used.
      if (e.state === 'entering' && e.t < 0) continue;
      for (const p of this.alivePlayers()) {
        if (p.ghost > 0) continue;
        if (!this.playerHit(p, e.x, e.y, e.r + 1)) continue;
        if (p.invuln <= 0) {
          this.hurtPlayer(p, e.isBoss ? 2 : 1);
          if (!e.isBoss && e.state !== 'orbit' && !e.praetorian) {
            if (this.hurtEnemy(e, 2, null, e)) { this.killEnemy(e, null); this.enemies.splice(j, 1); }
          }
          break;
        }
      }
    }
  }

  /** Bounce an arc from `from` through up to `jumps` further enemies. */
  chainTo(from, b, owner, jumps = 1) {
    let src = from;
    const hit = new Set([from]);
    for (let j = 0; j < jumps; j++) {
      let best = null, bd = 260 * 260;
      for (const e of this.enemies) {
        if (hit.has(e) || e.decoy) continue;
        const d = dist2(src.x, src.y, e.x, e.y);
        if (d < bd) { bd = d; best = e; }
      }
      if (!best) return;
      hit.add(best);
      this.emit('chain', { x: src.x, y: src.y, x2: best.x, y2: best.y, c: b.c });
      const dead = this.hurtEnemy(best, b.dmg * 0.6, owner, best);
      src = { x: best.x, y: best.y };
      if (dead) {
        this.killEnemy(best, owner);
        const idx = this.enemies.indexOf(best);
        if (idx >= 0) this.enemies.splice(idx, 1);
      }
    }
  }

  finish(won) {
    if (won) {
      if (this.diff.eliteGuard) this.award('hardwon');
      if (this.players.size >= 2) this.award('together');
    }
    this.runOver = true;
    this.banner = won ? 'THE COVENANT ENDURES' : 'ALL HANDS LOST';
    this.finalStats = {
      won,
      level: this.level,
      score: this.score,
      cores: this.totalCores(),
      medals: this.medals,
      contracts: this.contractsDone,
      players: [...this.players.values()].map(p => ({
        id: p.id, name: p.name, colorIdx: p.colorIdx, ship: shipById(p.shipId).name,
        score: p.score, kills: p.kills, cores: p.cores, upgrades: p.upgradeList,
      })),
    };
    this.emit('runend', { won: won ? 1 : 0 });
  }

  /**
   * One bar for the whole encounter. Twin bosses pool their health so the
   * crew reads it as a single fight, and the Emperor's second stage relabels.
   */
  bossBar(ref) {
    const kin = this.enemies.filter(e => e.isBoss && !e.decoy && e.bt === ref.bt);
    if (!kin.length) return null;
    const hp = kin.reduce((s, e) => s + Math.max(0, e.hp), 0);
    const max = kin.reduce((s, e) => s + e.maxHp, 0);
    const scales = kin.map(e => this.damageScale(e));
    const name = kin.length > 1 ? `${BOSS_NAMES[ref.bt]}S` : BOSS_NAMES[ref.bt];
    const ascended = kin.some(e => e.stage === 2);
    return {
      n: ascended ? `${name} ASCENDANT` : name,
      h: hp, m: max,
      iv: Math.max(...scales) <= 0 ? 1 : Math.min(...scales) < 1 ? 2 : 0,
      as: ascended ? 1 : 0,
      k: kin.length,
    };
  }

  // -- snapshot ------------------------------------------------------------
  snapshot() {
    // fall back to any surviving boss so a twin encounter keeps its bar
    const boss = (this.bossRef && this.enemies.includes(this.bossRef))
      ? this.bossRef
      : this.enemies.find(e => e.isBoss && !e.decoy) || null;
    const s = {
      k: this.tick,
      ph: this.phase,
      pt: +this.phaseTimer.toFixed(2),
      lv: this.level,
      li: this.lives,
      sc: this.score,
      // The server replaces this with the recipient's wallet before sending.
      co: this.cores,
      md: this.medals,
      bn: this.banner,
      bs: boss ? boss.bt : null,
      an: this.anomalyState(),
      gq: this.spawnQueue.length,
      cd: this.sbCountdown ? 1 : 0,
      ct: this.contractState(),
      hb: boss ? this.bossBar(boss) : null,
      ps: [...this.players.values()].map(p => ({
        i: p.id, n: p.name, c: p.colorIdx, s: p.shipId,
        x: Math.round(p.x), y: Math.round(p.y),
        h: p.hp, m: p.stats.maxHp, sh: p.shield, shm: p.stats.shieldMax,
        a: p.alive ? 1 : 0, o: p.out ? 1 : 0,
        iv: p.invuln > 0 ? 1 : 0, d: p.dashing > 0 ? 1 : 0,
        gh: p.ghost > 0 ? 1 : 0,
        fx: p.fx[STATUS.JAM] > 0 ? STATUS.JAM
          : p.fx[STATUS.SCRAMBLE] > 0 ? STATUS.SCRAMBLE
            : p.fx[STATUS.DRAG] > 0 ? STATUS.DRAG : '',
        rs: p.alive ? 0 : +Math.max(0, p.respawn).toFixed(1),
        dc: +Math.max(0, p.dashT).toFixed(2),
        dcm: p.ll ? LAST_LIGHT.jumpCooldown : p.stats.dashCd,
        ddm: p.stats.dashDist * (p.ll ? 1 + LAST_LIGHT.engineDashDist *
          ((this.lightOnline(p, 'engineL') ? 1 : 0) + (this.lightOnline(p, 'engineR') ? 1 : 0)) : 1),
        sco: p.score, ki: p.kills,
        sp: Math.round(p.stats.speed * (p.ll ? 1 + LAST_LIGHT.engineSpeed *
          ((this.lightOnline(p, 'engineL') ? 1 : 0) + (this.lightOnline(p, 'engineR') ? 1 : 0)) : 1)),
        dr: p.stats.drones,
        ch: p.charges,
        ab: abilityFor(p.shipId)?.id || '',
        na: p.stats.noAbility ? 1 : 0,
        sq: p.stats.squad ? 1 : 0,
        ...(p.stats.squad ? { mx: +(p.moxie ?? SQUAD.moxieMin).toFixed(2) } : {}),
        ...(p.stats.marksman ? { mk: 1, st: p.streak || 0 } : {}),
        ar: p.arcOn ? 1 : 0,
        ...(p.snareT > 0 ? { sn: +p.snareT.toFixed(1) } : {}),
        ...(p.stats.reliquary ? {
          ch2: Math.round(p.choir), chm: choirMax(this.level),
          gl: p.golems.map(gm => [gm.id, Math.round(gm.x), Math.round(gm.y), gm.hp,
            this.golemImmune(p, gm) ? 1 : 0]),
          st: +Math.min(CHOIR.still, p.stillT).toFixed(2),
          cs: p.choirChannel,
          cp: +(p.choirChannel === 2
            ? Math.min(1, p.requiemT / CHOIR.requiem)
            : Math.min(1, p.stillT / CHOIR.still)).toFixed(3),
        } : {}),
        ...(p.stats.lastLight ? {
          // Bit order is LAST_LIGHT.parts and mirrored by render.js.
          ll: LAST_LIGHT.parts.reduce((m, x, i) => m | (this.lightPhysical(p, x.id) ? (1 << i) : 0), 0),
          ld: LAST_LIGHT.parts.reduce((m, x, i) => m | (p.ll.desync[x.id] > 0 ? (1 << i) : 0), 0),
          lx: LAST_LIGHT.parts.reduce((m, x, i) => m | (p.ll.sealed.includes(x.id) ? (1 << i) : 0), 0),
          px: Math.round(p.ll.paradox), su: +p.ll.sunT.toFixed(2), lm: p.ll.mantle,
          ta: [p.ll.turretA.turretL, p.ll.turretA.turretR],
          jc: p.ll.jumpHeld ? +(p.ll.jumpT / LAST_LIGHT.jumpCharge).toFixed(3) : 0,
          jx: p.ll.jumpHeld ? Math.round(p.ll.jumpX) : undefined,
          jy: p.ll.jumpHeld ? Math.round(p.ll.jumpY) : undefined,
          ji: p.ll.jumpSeq,
          lr: [p.ll.wingReady.wingL, p.ll.wingReady.wingR],
          lb: [p.ll.wingRebuild.wingL.length, p.ll.wingRebuild.wingR.length],
          sf: p.seraph.map(f => [f.id, Math.round(f.x), Math.round(f.y), f.state === 'home' ? 1 : 0, f.side]),
        } : {}),
        ...(p.stats.barrier ? {
          ac: (p.arc || []).map(sg => Math.round((sg.hp / arcPanelMax(p.stats.maxHp)) * 100)),
          ad: (p.arc || []).map(sg => (sg.down ? 1 : 0)),
        } : {}),
        // The id leads. These are positional arrays, and without something to
        // match on the client pairs slot *i* of the old frame with slot *i* of
        // the new one — so the moment a fighter docks or is shot down, every
        // craft behind it shifts a place and gets interpolated toward a
        // stranger's position for a frame. The `home` flag shifts with it,
        // which is what made them visibly flip end-for-end.
        wg: p.wing.map(w => [w.id, Math.round(w.x), Math.round(w.y), this.wingImmune(p, w) ? 1 : 0]),
        // carriers only — everyone else pays nothing for these on the wire
        ...(p.stats.carrier ? {
          fg: p.fighters.map(f => [
            f.id, Math.round(f.x), Math.round(f.y),
            this.fighterImmune(p, f) ? 1 : 0,
            f.state === 'home' ? 1 : 0,
            f.hp,
          ]),
          by: p.bay, lo: p.lost, cap: p.stats.bay,
          // how far along the deck is toward its next replacement
          rb: p.lost > 0 ? +Math.min(1, p.rebuildT / FIGHTER.rebuild).toFixed(3) : 0,
          fl: p.fieldT > 0 ? +p.fieldT.toFixed(2) : 0,
        } : {}),
        rd: p.sbReady ? 1 : 0,
        pk: p.picked || null,
        ug: p.upgradeList.length,
      })),
      // Enemies dominate the wire, so every field that is usually zero is
      // simply left out and every boolean rides in one bitfield. The client
      // expands `q` back into named flags, so nothing downstream changes.
      // This is the difference between ~140 bytes an enemy and ~55.
      es: this.enemies.map(e => {
        const h = e.decoy && boss ? boss.hp : e.hp;
        const m = e.decoy && boss ? boss.maxHp : e.maxHp;
        const q = (e.flash > 0 ? EF.FLASH : 0)
          | (e.isBoss ? EF.BOSS : 0)
          | (e.isBoss && e.cloak > 0 ? EF.CLOAK : 0)
          | ((e.state === 'diving' || e.state === 'runRam') ? EF.DIVE : 0)
          | (e.shielded ? EF.SHIELD : 0)
          | (e.buffed ? EF.BUFF : 0)
          | (e.captive ? EF.CAPTIVE : 0)
          | (e.stunT > 0 ? EF.STUN : 0)
          | (e.slowT > 0 ? EF.SLOW : 0)
          | (e.burnT > 0 ? EF.BURN : 0)
          | (e.bounty ? EF.BOUNTY : 0);
        const o = { i: e.id, k: e.kind, x: Math.round(e.x), y: Math.round(e.y), r: e.r, h };
        if (m !== h) o.m = m;                 // a full-health enemy implies it
        if (q) o.q = q;
        if (e.aura) o.au = e.aura;
        if (e.isBoss) { o.bt = e.bt; if (e.spin) o.sp = +e.spin.toFixed(2); }
        return o;
      }),
      // one entry per strand, deduped so a mutual pair is not sent twice
      wb: (() => {
        const out = [];
        for (const e of this.enemies) {
          if (!e.web) continue;
          for (const o of e.web) {
            if (!o || e.id > o.id) continue;
            out.push([Math.round(e.x), Math.round(e.y), Math.round(o.x), Math.round(o.y)]);
          }
        }
        return out;
      })(),
      hl: this.hulls.map(h => [Math.round(h.x), Math.round(h.y), h.c, +h.t.toFixed(1)]),
      sr: this.shrines.map(sh => [Math.round(sh.x), Math.round(sh.y), sh.c, +sh.t.toFixed(1), sh.r || SHRINE.r]),
      am: this.amalgams.map(a => [a.id, Math.round(a.x), Math.round(a.y), a.c,
        +a.ang.toFixed(3)]),
      rf: this.rifts.map(r => [Math.round(r.x), Math.round(r.y), Math.round(r.tx), Math.round(r.ty), r.c, +r.t.toFixed(1), r.arm > 0 ? 1 : 0]),
      pb: this.pbullets.map(b => [Math.round(b.x), Math.round(b.y), b.r, b.c, Math.round(b.vx), Math.round(b.vy)]),
      eb: this.ebullets.map(b => (b.tx === undefined
        ? [Math.round(b.x), Math.round(b.y), b.r, Math.round(b.vx), Math.round(b.vy), b.k]
        : [Math.round(b.x), Math.round(b.y), b.r, Math.round(b.vx), Math.round(b.vy), b.k,
          Math.round(b.tx), Math.round(b.ty), b.blast])),
      pk: this.pickups.map(k => [Math.round(k.x), Math.round(k.y), k.type === 'core' ? 0 : k.type === 'heal' ? 1 : 2]),
      bm: this.beams.map(b => [Math.round(b.x), b.c, +b.t.toFixed(2)]),
      ev: this.events,
    };
    this.events = [];
    return s;
  }
}

export { MAX_PLAYERS, ARCHETYPES };
