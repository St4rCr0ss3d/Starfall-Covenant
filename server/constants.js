// Shared wire values live in a browser-loadable module.
export { WORLD_W, WORLD_H, PLAYER_BAND_TOP } from '../public/protocol.js';
import { MAX_PLAYERS } from '../public/protocol.js';
export { MAX_PLAYERS, RACE_TEAM_SIZE, roomCapacity, PLAYER_COLORS } from '../public/protocol.js';

// Players are confined to the lower band of the field (Galaga-style).
// Pilots have the whole arena. This used to pen them into the bottom 42% of
// it, the way the arcade cabinets did, but the ships have grown mechanics that
// want the room: a Lancer wants the far end of the field, a Scout jumps most
// of a screen, and a Bulwark holding a lane for the crew wants to choose which
// lane. It is the same 34px margin the bottom edge has, so the field is
// symmetric rather than one-sided.
export const TICK_HZ = 60;
export const TICK_MS = 1000 / TICK_HZ;
// Broadcast at 20Hz. Everything positional on the client is interpolated on a
// 100ms buffer and bullets are dead-reckoned from their velocity, so 50ms
// between snapshots is still comfortably inside the window — and it is a third
// less traffic than 30Hz, which is what a wifi link actually chokes on.
export const SNAPSHOT_EVERY = 3;

export const PLAYER_NAMES_FALLBACK = ['Cyan', 'Magenta', 'Lime', 'Amber', 'Violet', 'Coral'];

export const FINAL_SECTOR = 26;

// HP growth is additive per sector, starting from base HP in sector one.
export const DIFFICULTY = {
  easy: {
    id: 'easy', name: 'EASY',
    desc: 'No HP growth per sector. Up to 4 rows.',
    hpPerSector: 0, maxRows: 4,
    promoteFrom: 11, promoteBoost: 0, eliteGuard: false,
  },
  normal: {
    id: 'normal', name: 'NORMAL',
    desc: '+10% HP per sector. Up to 5 rows.',
    hpPerSector: 0.10, maxRows: 5,
    promoteFrom: 11, promoteBoost: 0, eliteGuard: false,
  },
  hard: {
    id: 'hard', name: 'HARD',
    desc: '+18% HP per sector. Up to 5 rows. Heavier enemies from sector 4.',
    hpPerSector: 0.18, maxRows: 5,
    promoteFrom: 4, promoteBoost: 0.3, eliteGuard: true,
  },
};
export const DIFFICULTIES = Object.values(DIFFICULTY);
export function difficultyOf(id) { return DIFFICULTIES.find(d => d.id === id) || DIFFICULTY.normal; }

export const PHASE = {
  LOBBY: 'lobby',
  LEVEL_INTRO: 'intro',
  COMBAT: 'combat',
  LEVEL_CLEAR: 'clear',
  DRAFT: 'draft',
  SABOTAGE: 'sabotage',
  STARBASE: 'starbase',
  GAME_OVER: 'gameover',
  VICTORY: 'victory',
};

export const ENEMY_KIND = {
  GRUNT: 0,
  WEAVER: 1,
  TANK: 2,
  SHOOTER: 3,
  ELITE: 4,
  BOSS: 5,
  MINION: 6,
  WARDER: 7,      // support — projects a damage-soaking field over nearby allies
  CANTOR: 8,      // support — buffs the fire rate and aggression of nearby allies
  BASTION: 9,     // heavy long-range artillery, late sectors only
  PRAETORIAN: 10, // the Praetor's elite guard
  SPLITTER: 11,   // early rank-and-file hull that breaks into two weak minions
  MINE_LAYER: 12, // late back-row ranged hull that seeds drifting mines
  MAULER: 13,    // armored melee diver
  REPEATER: 14,
  SORCERER: 15,
};

// Enemy projectile flavours (drives size, colour and behaviour on the client).
export const BULLET_KIND = {
  NORMAL: 0,
  HEAVY: 1,   // slow, fat artillery shell
  MINE: 2,    // hangs in space, then detonates into a radial burst
  HEX: 3,     // the Vizier's sabotage bolt — applies a status effect
  MAGIC: 4,   // non-damaging weapon jam
};

// Status effects the Vizier (and the Emperor) inflict on pilots.
export const STATUS = {
  JAM: 'jam',        // weapons offline
  SCRAMBLE: 'scr',   // steering inverted
  DRAG: 'drag',      // engines throttled
};

export const BOSS = {
  WARDEN: 'warden',
  PREATOR: 'preator',
  VIZIER: 'vizier',
  EMPEROR: 'emperor',
};

/**
 * A sector can turn out to be a running battle instead of a formation fight:
 * raiders pour in from the corners, strafe, make a ramming pass and leave.
 * It's rolled per sector rather than scheduled, so an ambush is a surprise.
 */
export const AMBUSH_CHANCE = 0.13;

// Anomalies are seeded from the run and sector rather than the simulation's
// live RNG stream. Two Throne Race crews therefore receive the same anomaly
// even after their combat decisions have consumed different random numbers.
export const ANOMALY = Object.freeze({
  BLACKOUT: 'blackout',
  ACE: 'ace',
  CONVOY: 'convoy',
  BOUNTY: 'bounty',
  SUPERNOVA: 'supernova',
});
export const ANOMALIES = Object.freeze(Object.values(ANOMALY));
export const ANOMALY_CHANCE = 0.12;
export const SUPERNOVA_TIME = 110;
export const SUPERNOVA_PLAYER_PENALTY = 20;

export function supernovaTime(playerCount) {
  const pilots = Math.max(1, Math.min(MAX_PLAYERS, playerCount | 0));
  return Math.max(20, SUPERNOVA_TIME - pilots * SUPERNOVA_PLAYER_PENALTY);
}

function sectorRoll(seed, sector, salt = 0) {
  let x = ((seed | 0) ^ Math.imul(sector | 0, 0x6d2b79f5) ^ salt) >>> 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

export function anomalyFor(seed, sector, boosted = null, effects = {}) {
  if (sector < 3 || bossForSector(sector) !== null) return null;
  if (sectorRoll(seed, sector) < ANOMALY_CHANCE) {
    return ANOMALIES[Math.min(ANOMALIES.length - 1,
      Math.floor(sectorRoll(seed, sector, 0x51f15e5d) * ANOMALIES.length))];
  }
  // A signed contract can add one specific anomaly without perturbing the
  // normal seeded roll (important for fair, replayable Throne Races).
  if (boosted === ANOMALY.SUPERNOVA || boosted === ANOMALY.BLACKOUT) {
    if (sectorRoll(seed, sector, 0x2ac47d31) < 0.10) return boosted;
  }
  const extra = sectorRoll(seed, sector, 0x1a3d94c5);
  const nova = (effects.supernovas || 0) * 0.15;
  if (extra < nova) return ANOMALY.SUPERNOVA;
  if (extra < nova + (effects.blackouts || 0) * 0.15) return ANOMALY.BLACKOUT;
  return null;
}

export function canAmbush(n) {
  return n >= 3 && bossForSector(n) === null;
}

// Which boss owns which sector.
export function bossForSector(n) {
  if (n === 26) return BOSS.EMPEROR;
  if (n === 25) return BOSS.VIZIER;
  if (n === 15 || n === 20) return BOSS.PREATOR;
  if (n % 5 === 0) return BOSS.WARDEN;
  return null;
}

export const BOSS_NAMES = {
  [BOSS.WARDEN]: 'THE WARDEN',
  [BOSS.PREATOR]: 'THE PRAETOR',
  [BOSS.VIZIER]: 'THE VIZIER',
  [BOSS.EMPEROR]: 'THE EMPEROR',
};
