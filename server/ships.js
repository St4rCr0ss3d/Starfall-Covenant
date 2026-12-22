import { WORLD_W, WORLD_H } from './constants.js';
import { HUD_MECHANICS, LAST_LIGHT_CORE_R, LAST_LIGHT_PARTS } from '../public/protocol.js';

// Ship classes and the medal economy.
// Medals are earned one per boss felled and spent between runs; cores are
// run-scoped scrap, spent at the Starbase.
// Every hull carries one active ability. It runs on charges bought at the
// Starbase, so it's a resource to spend rather than a cooldown to sit on.
export const ABILITIES = {
  salvo: {
    id: 'salvo', name: 'Solar Salvo',
    desc: 'Each deployed suit beams forward for 3s, dealing 250% of its own damage every 0.25s.',
  },
  freeze: {
    id: 'freeze', name: 'Stasis Wash',
    desc: 'Freezes enemies for 6 seconds and bosses for 3 seconds',
  },
  aegis: {
    id: 'aegis', name: 'Arc Barrier',
    desc: 'Hold to raise a three-panel shield. Costs no charges — it has its own hull, ' +
      'it does not flinch, and it only mends while it is stowed',
    hold: true,          // sustained, not a charge you spend
  },
  lance: {
    id: 'lance', name: 'Marked for Death',
    desc: 'For 10s, hits mark enemies for +50% damage taken and −40% fire rate. Marked kills release 3 homing fragments that spread the mark at 300% damage each.',
  },
  weave: {
    id: 'weave', name: 'Snare Field',
    desc: 'For 10s, slow enemy fire and shrink it to nothing after 2s inside the field',
  },
  ranks: {
    id: 'ranks', name: 'Pull the Boys!',
    desc: 'The whole crew is restored to full health and untouchable for 1.5 seconds',
  },
  requiem: {
    id: 'requiem', name: 'Requiem',
    desc: 'Plant a shrine that gathers cores, launches an amalgam every 6s and can revive one wreck. ' +
      'Tap again to place a healing totem for 20% Choir. Hold with full Choir to make a charge.',
  },
  sortie: {
    id: 'sortie', name: 'Full Sortie',
    desc: 'Scrambles the whole bay at once, and puts a fresh escort on every crewmate\'s wing',
  },
  sunrise: {
    id: 'sunrise', name: 'Second Sunrise',
    desc: 'For 7 seconds every lost subsystem returns as a functional echo. Echoes add no hull, ' +
      'Paradox cannot rise, and the flagship falls back to its surviving frame when dawn ends',
  },
};

// --- rounds have a range now ------------------------------------------------
// A shot holds its size for a while, then thins out and finally winks out. The
// distance it gets is proportional to how big it started, which turns bullet
// size from pure upside into a real choice: a fat slug carries, a needle does
// not. It also settles what each hull is *for* without another stat line —
// a Lancer's rounds reach the back rank, a Vanguard's fighters have to close.
//
// Nothing about the damage changes on the way. Shrinking costs you the hitbox
// and eventually the round; it does not quietly tax the hit itself, which would
// fight the Lancer's whole range-damage curve.
export const SHOT = {
  base: 5,            // pixels of radius per point of `bulletSize`
  hold: 560,          // px at full size, per point of size
  fade: 330,          // px of thinning after that, again per point of size
  floor: 0.35,        // the fraction it thins to before it is gone
};

// Base round sizes before upgrades and suit modifiers.
const SHOT_BIG = 1.5;     // Lancer, Bulwark — reaches the far end of the field
const SHOT_MED = 1.0;     // Scout, Weaver — most of it
const SHOT_MECHA = 0.95;
const SHOT_SMALL = 0.72;  // The Lads, Vanguard — hulls that have to be close

/** How far a round of this size travels before it stops existing. */
export function shotRange(size) {
  return (SHOT.hold + SHOT.fade) * Math.max(0.01, size);
}

/** What a round of this size is worth, in radius, after flying `flown` px. */
export function shotRadius(size, flown) {
  const r0 = SHOT.base * size;
  const hold = SHOT.hold * size;
  if (flown <= hold) return r0;
  const k = Math.min(1, (flown - hold) / (SHOT.fade * size));
  return r0 * (1 - k * (1 - SHOT.floor));
}

export const SHIPS = [
  {
    id: 'scout', name: 'SCOUT', unlockCost: 0, ability: 'freeze',
    blurb: 'Fast and fragile, phases out for 1.75 seconds whenever it is clipped, and does not ' +
      'dodge so much as leave. Every jump tears a rift the whole crew can follow it through.',
    // trades a little raw damage for Ghost Protocol as standard, which is what
    // makes three hull points survivable
    base: {
      maxHp: 3, speed: 340, fireRate: 6.5, damage: 1.36, bulletSpeed: 900, shots: 1,
      // a jump is a better dodge than a dash, so it waits longer for it
      dashCd: 3.6, invulnAfterHit: 105, rift: true, bulletSize: SHOT_MED,
    },
  },
  {
    id: 'bulwark', name: 'BULWARK', unlockCost: 0, ability: 'aegis',
    blurb: 'The crew\'s wall. Heavy slugs, and a three-panel barrier it holds up for as long ' +
      'as the panels last. Anything the shield eats, nobody behind it has to.',
    base: {
      maxHp: 6, speed: 235, fireRate: 3.05, damage: 2.2, bulletSpeed: 700, shots: 1,
      dashCd: 3.2, bulletSize: SHOT_BIG, barrier: true,
    },
  },
  {
    id: 'lancer', name: 'LANCER', unlockCost: 4, ability: 'lance',
    blurb: 'A rail gun that wants range and punishes waste. Shots hit harder the further they fly, ' +
      'and every round that lands makes the next one worse for whoever it finds.',
    // A marksman's hull. Base damage is deliberately below where a 3-shot rifle
    // would sit, because almost none of the Lancer's damage is in this number —
    // it is in the two multipliers, and both have to be earned.
    base: {
      maxHp: 4, speed: 290, fireRate: 3.0, damage: 1.55, bulletSpeed: 1250, shots: 1,
      dashCd: 2.6, pierce: 2, marksman: true, bulletSize: SHOT_BIG,
    },
  },
  {
    id: 'weaver', name: 'WEAVER', unlockCost: 4, ability: 'weave',
    blurb: 'One seeking round, a paper hull, and a thread between everything it touches. ' +
      'Hurt anything in the web and the whole web feels it.',
    // One barrel, not two. The second was paying for a hull that now has the
    // Loom and the Snare to pay with instead — and per-shot damage is up so it
    // can still hold a lone target while the web does the crowd work.
    base: {
      maxHp: 3, speed: 305, fireRate: 4.2, damage: 1.6, bulletSpeed: 820, shots: 1,
      dashCd: 2.0, homing: 0.02, loom: true, bulletSize: SHOT_MED,
    },
  },
  {
    id: 'gaggle', name: 'THE LADS', unlockCost: 2, ability: 'ranks',
    blurb: 'A bunch of lads who insist this counts, and somehow the paperwork went through. Nobody expects you to pick this.',
    // Every "hull point" is a live fighter, so hits pick them off one at a
    // time and the wing thins out as the sector goes on. `fireRate` is per
    // lad and multiplied by the headcount, so it reads low here on purpose —
    // `fireRate x maxHp` is the wing at full strength, and a bigger V shoots
    // faster as well as lasting longer. What the wing has *lost* still counts
    // for something, but only while the pilot keeps his Moxie up.
    base: {
      maxHp: 5, speed: 355, fireRate: 1.43, damage: 1.15, bulletSpeed: 880, shots: 1,
      dashCd: 1.5, squad: true, regroup: 3,
      // a wide formation cannot slip through a gap the way a single hull can,
      // so it dodges further and stays phased a quarter-second longer
      dashDist: 1.35, dashIframes: 29, bulletSize: SHOT_SMALL,
    },
  },
  {
    id: 'vanguard', name: 'VANGUARD', unlockCost: 6, ability: 'sortie',
    blurb: 'A carrier. Never fires itself — it launches fighters that carry your refits up the screen.',
    base: {
      maxHp: 5, speed: 205, fireRate: 2.2, damage: 1.9, bulletSpeed: 780, shots: 1,
      // the forcefield is on a long leash — at the old dash cooldown it could
      // simply be held up almost permanently
      dashCd: 6.8, carrier: true, bay: 10, bulletSize: SHOT_SMALL,
      // the largest silhouette in the fleet, and now it is hit like one
      hitR: 19,
    },
  },
  {
    id: 'reliquary', name: 'RELIQUARY', unlockCost: 0, ability: 'requiem',
    secret: true, secretCover: 'bulwark', secretColor: 'purple',
    blurb: 'Two hull, a poor gun, and no interest in either. She is paid in scrap and she ' +
      'spends it on the dead: walls of reanimated wreckage, and crewmates hauled back out ' +
      'of their own.',
    base: {
      maxHp: 2, speed: 312, fireRate: 3.2, damage: 1.3, bulletSpeed: 800, shots: 1,
      dashCd: 2.4, bulletSize: SHOT_MED, reliquary: true,
    },
  },
  {
    id: 'mecha', name: 'MECHA-MAN', unlockCost: 0, ability: 'salvo',
    secret: true, secretCover: 'gaggle', secretColor: 'blood-orange',
    blurb: 'Four suits share your upgrades. Each keeps its own kit and fires at 41% of its own rate when deployed. Suits can recover your wreck.',
    base: {
      maxHp: 4, speed: 340, fireRate: 5, damage: 1.1, bulletSpeed: 900, shots: 1,
      dashCd: 2.5, bulletSize: SHOT_MECHA, hitR: 9,
    },
  },
  {
    id: 'lastlight', name: 'THE LAST LIGHT', unlockCost: 0, ability: 'sunrise',
    secret: true, secretCover: 'scout', secretColor: 'yellow',
    blurb: 'The skeleton of a flagship, wearing tomorrow one subsystem at a time. Magnificent at ' +
      'full noon; a slow, fragile and embarrassingly ordinary gun when the light goes out.',
    base: {
      // Nine one-hull subsystems surround a one-hull core. The simulation
      // removes those nine points with the pieces that supplied them.
      maxHp: 10, speed: 190, fireRate: 1.5, damage: 1.65, bulletSpeed: 720, shots: 1,
      dashCd: 2.0, bulletSize: SHOT_MED, hitR: 10, lastLight: true,
    },
  },
];

// --- The Last Light -------------------------------------------------------
// Positions are authoritative collision sockets as well as the renderer's
// composite layout. A complete Last Light spans 120px, making it comfortably
// the fleet's largest player silhouette; losing a component removes its circle
// from collision along with the capability it carried.
export const LAST_LIGHT = {
  color: '#efff32', coreR: LAST_LIGHT_CORE_R,
  parts: LAST_LIGHT_PARTS,
  lensDamage: 1.5, lensSize: 1.5, lensSpeed: 1.35, lensRange: 1.35,
  turretRange: 500, turretSpread: 0.12, turretRate: 6.0, turretDamage: 0.16, turretSize: 0.80,
  engineSpeed: 0.125, engineDash: 0.20, engineDashDist: 0.15,
  jumpMin: 120, jumpMax: 560, jumpCharge: 2, jumpCooldown: 2, jumpIframes: 30,
  beaconRadius: HUD_MECHANICS.lastLightBeaconRadius, beaconRate: 0.20, beaconGrace: 2,
  mantleShield: 1,
  paradoxMax: 100, paradoxCool: 13, paradoxReset: 50, desyncTime: 4,
  paradoxGun: 2.6, paradoxLensGun: 8, paradoxTurret: 0.55, paradoxWing: 6, paradoxDash: 7,
  paradoxMantle: 8, paradoxBeacon: 4,
  sunriseTime: 7, sunriseEnd: 60,
  seraphBay: 2, seraphRebuild: 8, seraphRange: 460,
  seraphSpeed: 390, seraphTurnY: 105, seraphRate: 2.55, seraphDamage: 0.336, seraphSize: 0.90,
};

// The Lads fly a V of individual craft. These describe that formation, and the
// client mirrors them in render.js — a test keeps the two in step, because the
// hitbox and the muzzle positions have to agree with what is drawn.
export const SQUAD = {
  stepX: HUD_MECHANICS.squadStepX, // how far out each rank sits
  stepY: HUD_MECHANICS.squadStepY, // and how far back
  shipW: HUD_MECHANICS.squadShipW, // one lad, wingtip to wingtip
  buffer: 3,        // the air they leave between them
  // Every lad in the air is worth one full share of fire — and every lad the
  // wing has *lost* is worth whatever the pilot's **Moxie** is currently worth.
  //
  // Moxie is earned, not given. It climbs on kills and on landed hits and
  // bleeds away the moment you stop pressing, so a battered wing hits hard
  // exactly as long as its pilot keeps the fight going. A full wing has lost
  // nobody, so Moxie multiplies zero — full strength is always the headcount,
  // and the meter only ever speaks for the dead.
  //
  // The floor is a true zero: an empty meter is worth nothing at all, and the
  // dead lads count for nothing with it. A lone survivor who has stopped
  // fighting is a fifth of a wing and no more. That is the punishment the meter
  // exists to hand out, and softening it would just be a smaller flat bonus.
  moxieMin: HUD_MECHANICS.moxieMin,
  moxieMax: HUD_MECHANICS.moxieMax,
  moxieKill: 0.32,      // one kill fills the meter to roughly 40%
  moxieHit: 0.03,
  moxieBossHit: 0.06,
  moxieDecay: 0.12,     // per second, back toward the floor
  moxieHurt: 0.5,       // what a lad costs you: half the meter, instantly
  // what the balance model assumes a pilot sustains — mid-fight, not peak
  moxieTypical: 0.35,
};

/**
 * Effective rate multiplier for a wing of `n` out of `maxHp`:
 *
 *     lads flying  +  Moxie x lads lost
 *
 * At full strength the second term is zero, so a whole wing is always worth
 * exactly its headcount and extra max hull buys its full value in fire.
 */
export function squadRate(n, maxHp, moxie = SQUAD.moxieTypical) {
  if (n <= 0 || maxHp <= 0) return 0;
  const flying = Math.min(n, maxHp);
  const m = Math.max(SQUAD.moxieMin, Math.min(SQUAD.moxieMax, moxie));
  return flying + m * (maxHp - flying);
}

/**
 * How wide the formation actually is. Hits are checked against this, so a wing
 * that has lost half its lads is genuinely half the target it was.
 */
export function squadRadius(n) {
  return Math.max(9, ((SQUAD.shipW + SQUAD.buffer) * Math.max(0, n)) / 2);
}

/** Where the i-th lad sits, relative to the flight leader. */
export function squadSlot(i) {
  const rank = Math.ceil(i / 2);
  const side = i === 0 ? 0 : (i % 2 === 0 ? 1 : -1);
  return { dx: side * rank * SQUAD.stepX, dy: rank * SQUAD.stepY };
}

// --- the Lancer's marksmanship ---------------------------------------------
// Everyone else drifts up the field to close the distance. The Lancer is paid
// to do the opposite, and taxed twice for the privilege: it cannot manoeuvre
// while it shoots, and a wasted round costs it everything it had built up.
//
// The two bonuses **add** rather than compound. Multiplying them would make a
// perfect shot worth 3.5x and everything short of perfect feel like failure;
// summed, a long shot and a hot streak are each worth having on their own, and
// having both is a good day rather than the only way to play.
export const RAIL = {
  // range: 1.0 at the muzzle, climbing to 1 + rangeBonus a full field away
  rangeBonus: 0.75,
  rangeSpan: HUD_MECHANICS.railSpan,
  // streak: every round that lands is worth this much more, up to streakMax
  streakStep: HUD_MECHANICS.railStep,
  streakMax: HUD_MECHANICS.railMax,
  // the cost of shooting: you plant to fire, and you cannot do both
  fireSlow: 0.60,
  // dashing is a decision, not a shot — it stays at full speed

  // What the balance model assumes a competent pilot actually sustains. Not
  // the ceiling: the streak breaks on any wasted round *and* on any hull hit,
  // so sitting at the cap through a real sector is not the normal case.
  typicalReach: 0.55,
  typicalStreak: 2.5,
};

/** What a Lancer round is worth, given how far it flew and the pilot's streak. */
export function railScale(flown, streak) {
  const reach = Math.min(1, Math.max(0, flown) / RAIL.rangeSpan);
  const range = RAIL.rangeBonus * reach;
  const run = Math.min(RAIL.streakMax, Math.max(0, streak) * RAIL.streakStep);
  return 1 + range + run;
}

/** How many rounds it takes to top the streak out. */
export function railStreakCap() {
  return Math.ceil(RAIL.streakMax / RAIL.streakStep);
}

// --- the Bulwark's Arc Barrier ----------------------------------------------
// Three panels side by side across the Bulwark's front, each with its own hull.
// The old barrier was eight seconds of blanket invulnerability off a charge,
// which made it strictly worse than an ability you could aim — you either had a
// charge or you had nothing, and the Starbase always had something better to
// sell. This one is free to hold and limited by its own condition instead, so
// the question stops being "can I afford it" and becomes "which way am I
// facing, and how much is left on that side".
//
// Deliberately no invulnerability window: six rounds arriving together take six
// off the panel they land on. A tank that flinches is not a tank.
export const ARC = {
  panels: HUD_MECHANICS.arcPanels,
  spread: HUD_MECHANICS.arcSpread,
  facing: HUD_MECHANICS.arcFacing,
  rMin: HUD_MECHANICS.arcRMin,
  rMax: HUD_MECHANICS.arcRMax,
  regenStep: 0.10,             // of a panel's maximum...
  regenEvery: 5,               // ...every this many seconds, and only while stowed
  redeploy: 0.60,              // a broken panel stays down until it reaches this

  // Holding the barrier up is not free. Without these it was a hard counter to
  // whole boss attacks — you simply parked behind it and waited the pattern
  // out — because nothing but incoming fire could spend it.
  holdDrain: 0.08,             // of a panel's maximum, per second, while raised
  stowCost: 0.05,              // of what is left, each time it comes down
  ramCost: 1,                  // what a body thrown at the shield takes off it
  ramStun: 1.6,                // and how long that body sits there regretting it
};

/** A panel's maximum is the hull it is bolted to, so Reinforced Frames helps. */
export function arcPanelMax(maxHp, bonus = 0) {
  return Math.max(1, maxHp) + bonus;
}

/** Which panel covers this bearing, or -1 if the shot is coming from behind. */
export function arcPanelAt(angle) {
  const half = ARC.spread / 2;
  let d = ((angle - ARC.facing + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  if (d < -half || d > half) return -1;
  const i = Math.floor(((d + half) / ARC.spread) * ARC.panels);
  return Math.min(ARC.panels - 1, Math.max(0, i));
}

/** How far a panel reaches, given how much of it is left. */
export function arcReach(frac) {
  return ARC.rMin + (ARC.rMax - ARC.rMin) * Math.min(1, Math.max(0, frac));
}

// --- the Scout's rift jump --------------------------------------------------
// The Scout does not dodge, it leaves: an instant hop along whatever heading it
// was already flying, skipping the space between rather than crossing it fast.
//
// The interesting half is what it leaves behind. The mouth it jumped from stays
// open for a few seconds and anyone who flies into it comes out where the Scout
// did — one way, entry to exit. That turns the fleet's most selfish hull into
// the one that opens a lane for everybody else, and it is the reason the jump
// waits noticeably longer between uses than the dash it replaced.
export const RIFT = {
  dist: 368,          // how far a jump carries
  iframes: 46,        // brief: arriving on top of a bullet should not be fatal
  life: 5.0,          // seconds the mouth stays open
  r: 26,              // how close you have to be to fall into it
  arm: 0.35,          // before it will take anyone — the Scout is standing on it
  reuse: 1.1,         // per pilot, so nobody bounces back and forth
  margin: 30,         // keep both ends this far inside the arena
};

/** Where a jump from `x,y` along `dx,dy` comes out, clamped to the arena. */
export function riftExit(x, y, dx, dy, bandTop) {
  const len = Math.hypot(dx, dy);
  // standing still jumps the way every shot goes: up the screen
  const ux = len > 0.01 ? dx / len : 0;
  const uy = len > 0.01 ? dy / len : -1;
  const m = RIFT.margin;
  return {
    x: Math.max(m, Math.min(WORLD_W - m, x + ux * RIFT.dist)),
    y: Math.max(bandTop, Math.min(WORLD_H - 34, y + uy * RIFT.dist)),
  };
}

// --- the Weaver's Loom ------------------------------------------------------
// Every hit the Weaver lands threads that target to the last one it hit, and
// damage dealt to anything in a web bleeds to the rest of it — *whoever* dealt
// it. That makes the Weaver the only hull that raises the whole crew's output
// rather than its own: it ties the field together and everyone else's guns do
// the rest.
//
// It is also the only hull that wants you to stop focusing. Every other ship in
// the game teaches you to pick a target and finish it; this one is paid to
// spread its fire around and then let the Bulwark's slugs run down the threads.
export const LOOM = {
  bleed: 0.35,        // share of a hit that reaches each of the other strands
  web: 4,             // how many enemies one web can hold
  life: 6,            // seconds a thread survives without being renewed
  range: 420,         // threads snap if the two ends drift further than this
  // What the balance model assumes a Weaver actually sustains. Not a full web:
  // strands lapse, targets die, and a lone boss offers nothing to tie to.
  typical: 1.2,
};

/** What the Loom is worth with `n` other strands hanging off the target. */
export function loomScale(n) {
  return 1 + LOOM.bleed * Math.max(0, Math.min(LOOM.web - 1, n));
}

// --- the Weaver's Snare -----------------------------------------------------
// The only answer in the game to a *pattern* rather than to an individual
// round. A Bulwark stops shots at a wall; this makes a whole screen readable.
export const SNARE = {
  time: 10,           // seconds the field lasts
  r: HUD_MECHANICS.snareRadius,
  slow: 0.28,         // what an enemy round's speed is dragged down to
  dissolve: 2,
};

// --- the Reliquary ----------------------------------------------------------
// The only hull in the fleet that cares about money. Cores she collects are
// banked for the crew as normal *and* fill a Choir meter, which is the only
// thing she spends: on walls of reanimated wreckage, and on hauling crewmates
// out of their own.
//
// The meter's capacity climbs with the sector, deliberately. Core income per
// kill is flat while everything else in the game gets dearer, so a fixed
// capacity would sit permanently full by sector fifteen and stop being a
// resource at all. It tracks the Starbase's own inflation instead.
export const CHOIR = {
  base: 46,           // cores to fill it in sector one
  perSector: 0.14,    // and how much dearer that gets each sector
  // Costs are fractions of the meter, not amounts of scrap. Absolute prices
  // against a growing capacity meant a full Choir bought three golems in sector
  // one and twelve by sector twenty — the meter would have got *more* generous
  // exactly where it was supposed to bite. As a share, purchasing power holds
  // steady and all that changes is how long filling it takes.
  golem: HUD_MECHANICS.choirGolem,
  revive: HUD_MECHANICS.choirRevive,
  totem: HUD_MECHANICS.choirTotem,
  still: HUD_MECHANICS.choirStill,
  requiem: HUD_MECHANICS.choirRequiem,
  channelSlow: HUD_MECHANICS.choirChannelSlow,
  stillSpeed: 30,     // and what counts as motionless, in px/s
  golems: HUD_MECHANICS.choirGolems,
  golemHp: 3,
  golemRate: 0.55,    // shots a second — they are slow, heavy things
  golemDmg: 0.75,     // and they hit for this share of her own gun
  wallY: 46,          // how far ahead of her they stand
  wallX: 42,          // and how far apart
  hullDrift: 70,      // px/s a dead pilot's hull falls at
  hullLife: 9,        // and how long anyone has to reach it
  respawnBonus: 2,    // seconds added to a downed pilot's clock, to make that real
};

/** What the Choir holds in this sector. */
export function choirMax(level) {
  return Math.round(CHOIR.base * (1 + Math.max(0, level - 1) * CHOIR.perSector));
}

/** What a golem costs right now, in cores. */
export function golemCost(level) { return choirMax(level) * CHOIR.golem; }

/** And what a rescue costs. */
export function reviveCost(level) { return choirMax(level) * CHOIR.revive; }

export function totemCost(level) { return choirMax(level) * CHOIR.totem; }

export const TOTEM = {
  r: 14, reach: HUD_MECHANICS.totemRadius, pulse: HUD_MECHANICS.totemPulse,
  hp: HUD_MECHANICS.totemHp, life: 45,
};

// Shrines gather cores, send out timed amalgams and burn out on a rescue.
export const SHRINE = {
  r: HUD_MECHANICS.shrineRadius,
  pull: 420,          // and how fast it drags it in
  life: 60,
  interval: 6,
  amalgamHp: 2,
  amalgamSpeed: 300,
  amalgamBlast: 96,
  amalgamDmg: 26,
};

/** The Vanguard is the only hull that fights through fighters. */
export function isCarrier(shipId) {
  return !!shipById(shipId).base.carrier;
}

// --- fighter tuning ---------------------------------------------------------
// A sortie is a round trip, so a carrier's damage is a function of how many
// fighters it can keep in the air — not of its own fire rate. Kept here beside
// the hull it belongs to so the balance model and the simulation cannot drift.
export const FIGHTER = {
  speed: 300,
  hp: 2,
  dmg: 0.64,          // share of the carrier's damage carried into each round
  rate: 1.28,         // share of the carrier's fire rate, once in the air
  rebuild: 7,         // seconds to replace one that was shot down
  turnY: 90,          // climbs to here, then comes home
  maxSortie: 9,       // seconds before it turns back regardless
  grace: 1.6,         // Full Sortie's untouchable run up
  launchRate: 1.24,   // launches per point of the carrier's fire rate
  returnBoost: 1.15,  // flies home a little faster than it went out
  // A fighter's gun is its own, not the carrier's. The hull is listed at the
  // small calibre because that is what it *is* — but its rounds are fired by
  // craft out over the field at whatever is in front of them, including divers
  // and ambushes coming down from above, so they need the reach of an ordinary
  // round. Multiplied rather than fixed, so refits still apply to them.
  calibre: 1.2,
  fieldTime: 1.5,     // forcefield seconds, in place of a dash
  fieldR: 96,
  // The closed form below assumes a permanently saturated deck. A real run
  // never quite is: every sector begins with the whole wing docked and takes a
  // few seconds to get it all airborne, and a launch only happens on a fire
  // tick. This is measured against the running simulation over live combat
  // time, and the standing test in gametest.js fails if the two drift apart.
  efficiency: 0.76,
};

/**
 * Sustained damage a hull actually puts out. For a carrier that means modelling
 * the sortie: launch rate, how long a fighter spends climbing and shooting, and
 * the round trip that caps how many can be airborne at once.
 */
export function hullDps(shipId, meta = {}) {
  const b = baseStats(shipId, meta);
  // A squadron's rate of fire is its headcount — but it almost never flies at
  // full strength, since going down regroups it at `regroup` and every hit
  // costs a lad. Modelling it at max would badly overstate what it actually
  // puts out, so this is the midpoint between the two.
  if (b.squad) {
    const typical = (b.regroup + b.maxHp) / 2;
    return b.fireRate * squadRate(typical, b.maxHp) * b.damage * b.shots;
  }
  // The Lancer keeps almost none of its damage in its damage stat: range and
  // the hit streak are most of it, and both are earned. Modelling it on the
  // base number alone reads as the worst hull in the game, which it is not.
  if (b.marksman) {
    const typical = railScale(RAIL.rangeSpan * RAIL.typicalReach, RAIL.typicalStreak);
    return b.fireRate * b.damage * b.shots * typical;
  }
  // A Weaver's damage is not in its gun either — the web carries it, and the
  // web only exists when there is a crowd to tie together.
  if (b.loom) return b.fireRate * b.damage * b.shots * loomScale(LOOM.typical);
  if (!b.carrier) return b.fireRate * b.damage * b.shots;
  const climb = (WORLD_H - 110 - FIGHTER.turnY) / FIGHTER.speed;
  const cycle = climb + (WORLD_H - 110 - FIGHTER.turnY) / (FIGHTER.speed * FIGHTER.returnBoost);
  const launches = Math.min(b.fireRate * FIGHTER.launchRate, b.bay / cycle);
  const shotsPerSortie = climb * b.fireRate * FIGHTER.rate;
  return launches * shotsPerSortie * b.damage * b.shots * FIGHTER.dmg * FIGHTER.efficiency;
}

// --- The Snap ---------------------------------------------------------------
// Mecha-Man's alone. It clears half a screen, so it costs everything he holds:
// a full rack of charges and the suit he is standing in. Nothing it dusts pays
// out, and it never finishes a boss.
export const SNAP = {
  hold: HUD_MECHANICS.snapHold,
  tap: 0.25,          // let go sooner than this and Q is still Solar Salvo
  charges: HUD_MECHANICS.snapCharges,
  slow: HUD_MECHANICS.snapSlow,
  share: 0.5,
  bossCut: 0.15,      // of what a boss has left
  shock: 1.5,         // long enough for a deployed suit to reach the wreck
  bossShock: 0.5,
  crewShock: 0.5,     // crewmates lose the stick, and cannot be hurt meanwhile
};

export const MAX_CHARGES = 3;

export function abilityFor(shipId) {
  return ABILITIES[shipById(shipId).ability];
}

// Permanent unlocks bought with medals. Each is a single, one-off unlock —
// there are no levels — and a pilot may only equip LOADOUT_SLOTS of them for
// any given run, so the choice is which two, not how many.
export const LOADOUT_SLOTS = 2;

export const META_UPGRADES = [
  { id: 'm_bonus', name: 'Signing Bonus', desc: 'Each pilot who equips this gives everyone +300 starting cores.', cost: 1 },
  { id: 'm_life', name: 'Reserve Bay', desc: '+1 starting crew life', cost: 2 },
  { id: 'm_dmg', name: 'Munitions Contract', desc: '+25% damage and +15% bullet size for the whole run', cost: 3 },
  { id: 'm_hp', name: 'Reinforced Frames', desc: '+2 starting hull', cost: 3 },
  { id: 'm_speed', name: 'Tuned Reactors', desc: '+15% move speed and −25% dash cooldown', cost: 2 },
  { id: 'm_start', name: 'Field Requisition', desc: 'Each pilot who equips this adds one free starting upgrade draft for the whole crew', cost: 3 },
  { id: 'm_salvage', name: 'Salvage Rights', desc: 'Every 100 kills you score grants each pilot a free random Common upgrade at sector end or after undocking', cost: 3 },
  { id: 'm_invictus', name: 'Invictus Matrix', desc: 'Multiplayer only. With no lives left, return at 1 hull after 10s if a crewmate survives. Each return adds 4s.', cost: 3 },
  { id: 'm_stock', name: 'Trade Licence', desc: '+2 items on every Starbase shelf', cost: 3 },
  { id: 'm_wing', name: "Veteran's Escort", desc: 'A free wingman joins you before every boss', cost: 3 },
  { id: 'm_charge', name: 'Munitions Locker', desc: '+1 starting ability charge and 50% off your ability charges at the Starbase', cost: 2 },
  { id: 'm_risk', name: 'The Black Ledger', desc: 'Sector-clear drafts offer 4 upgrades, and +20% cores earned', cost: 4 },
];

export function metaById(id) {
  return META_UPGRADES.find(m => m.id === id);
}

/** Trim a requested loadout down to what the pilot actually owns and may use. */
export function sanitiseLoadout(equipped, owned) {
  const ownedSet = new Set(owned || []);
  const seen = new Set();
  return (Array.isArray(equipped) ? equipped : [])
    .filter(id => metaById(id) && ownedSet.has(id) && !seen.has(id) && seen.add(id) !== undefined)
    .slice(0, LOADOUT_SLOTS);
}

/** Turn an equipped list into the flag object the simulation reads. */
export function loadoutFlags(equipped = []) {
  const meta = {};
  for (const id of equipped) meta[id] = 1;
  return meta;
}

export function shipById(id) {
  return SHIPS.find(s => s.id === id) || SHIPS[0];
}

export function baseStats(shipId, meta = {}) {
  const s = shipById(shipId);
  const b = s.base;
  const on = k => (meta[k] ? 1 : 0);
  return {
    maxHp: (b.maxHp ?? 3) + on('m_hp') * 2,
    speed: (b.speed ?? 300) * (1 + 0.15 * on('m_speed')),
    fireRate: b.fireRate ?? 5,
    damage: (b.damage ?? 1) * (1 + 0.25 * on('m_dmg')),
    bulletSpeed: b.bulletSpeed ?? 900,
    bulletSize: (b.bulletSize ?? 1) * (1 + 0.15 * on('m_dmg')),
    shots: b.shots ?? 1,
    splitStacks: 0,
    warheads: 0,
    missilePods: 0,
    fragments: 0,
    pierce: b.pierce ?? 0,
    homing: b.homing ?? 0,
    chain: 0,
    frenzy: 0,
    hymn: false,
    megaphone: false,
    chainJumps: 1,
    phantom: 0,
    crit: 0,
    crit2: 0,
    burn: 0,
    burnAmp: 1,
    stun: 0,
    slow: 0,
    rearGun: false,
    shieldMax: 0,
    shieldRegen: 0,
    invulnAfterHit: b.invulnAfterHit ?? 45,
    dashCd: (b.dashCd ?? 2.5) * (1 - 0.25 * on('m_speed')),
    dashDist: b.dashDist ?? 1,
    dashIframes: b.dashIframes ?? 14,
    dashDamage: 0,
    magnet: 1,
    luck: 0,
    drones: b.drones ?? 0,
    buzzsaws: 0,
    evasive: false,
    sharedFate: false,
    snap: false,
    maxCharges: MAX_CHARGES,
    arcBonus: 0,
    freeStock: 0,
    wingDmg: 1,
    bond: 0,
    allyBuff: 0,
    allyPenalty: 0,
    nova: 0,
    idleWing: false,
    freeRepair: false,
    freeReroll: false,
    noAbility: false,
    lifesteal: 0,
    sectorHeal: 0,
    ramp: 0,
    // a squadron flies as its own hull points — see `regroup`
    squad: !!b.squad,
    regroup: b.regroup ?? 0,
    // a marksman hull: range and streak carry its damage — see RAIL
    marksman: !!b.marksman,
    // a barrier hull: holds three panels of its own — see ARC
    barrier: !!b.barrier,
    // a rift hull: jumps rather than dashes, and leaves a door — see RIFT
    rift: !!b.rift,
    // a loom hull: its hits thread targets together — see LOOM
    loom: !!b.loom,
    // how big a target the pilot is; a squadron computes its own from the wing
    hitR: b.hitR ?? 13,
    // a reliquary hull: paid in scrap, spends it on the dead — see CHOIR
    reliquary: !!b.reliquary,
    // a composite flagship whose physical sockets are also its hull points
    lastLight: !!b.lastLight,
    // carrier
    carrier: !!b.carrier,
    bay: b.bay ?? 0,
    fighterDmg: 1,
  };
}
