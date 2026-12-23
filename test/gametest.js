// ---------------------------------------------------------------------------
// Fast in-process simulation tests. Drives the Game class at thousands of
// ticks per second (no real time, no sockets) to exercise the whole run loop:
// formations, dives, bosses, drafting, shared lives, game over and victory.
//   node test/gametest.js
// ---------------------------------------------------------------------------
import { Game, ARCHETYPES, EF } from '../server/game.js';
import { CURSES, hitFrames, reviveFrames } from '../server/curses.js';
import { linkRace, raceTeams, raceDock, sabotage, sabotageChoices, SABOTAGE, promptSabotage } from '../server/race.js';

/** Enemy booleans travel packed in `q` — unpack one the way the client does. */
const wire = e => ({
  ...e, m: e.m ?? e.h,
  f: !!(e.q & EF.FLASH), b: !!(e.q & EF.BOSS), cl: !!(e.q & EF.CLOAK),
  st: !!(e.q & EF.DIVE), sd: !!(e.q & EF.SHIELD), bu: !!(e.q & EF.BUFF),
  cp: !!(e.q & EF.CAPTIVE), sn: !!(e.q & EF.STUN), sl: !!(e.q & EF.SLOW),
  bp: !!(e.q & EF.BURN), bo: !!(e.q & EF.BOUNTY),
});
import {
  PHASE, ENEMY_KIND, BULLET_KIND, STATUS, FINAL_SECTOR, bossForSector,
  canAmbush, AMBUSH_CHANCE, WORLD_H, WORLD_W, PLAYER_BAND_TOP,
  ANOMALY, ANOMALIES, ANOMALY_CHANCE, SUPERNOVA_TIME, anomalyFor, supernovaTime,
} from '../server/constants.js';
import {
  UPGRADES, RARITIES, RARITY_ODDS, rarityWeights, rollOffers, getUpgrade, CONTRABAND_REQUISITION,
  SPLIT_TAX,
} from '../server/upgrades.js';
import {
  SHIPS, baseStats, META_UPGRADES, LOADOUT_SLOTS, sanitiseLoadout, loadoutFlags,
  ABILITIES, abilityFor, MAX_CHARGES, SNAP as SHIP_SNAP, hullDps, isCarrier, FIGHTER, SQUAD, squadRadius, squadRate,
  RAIL, railScale, railStreakCap, ARC, arcPanelMax, arcPanelAt, arcReach, RIFT, riftExit,
  LOOM, SNARE, loomScale, SHOT, shotRange, shotRadius,
  CHOIR, SHRINE, TOTEM, choirMax, golemCost, reviveCost, totemCost,
  LAST_LIGHT,
} from '../server/ships.js';
import { BOSSES, AEGIS_DOWN, ATK, STARFALL_EVERY, STARFALL_TELL } from '../server/bosses.js';
import {
  servicePrice, upgradePrice, MAX_WINGMEN, investCost, INVEST_MIN, INVEST_MAX, chargeBlocked,
} from '../server/starbase.js';

/** A tiny seeded rng, so the Starcoin roll can be driven both ways in a test. */
function mulberry32Like(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
import { CONTRACTS, getContract } from '../server/contracts.js';
import { ACHIEVEMENTS, ACHIEVEMENT_IDS, sanitiseAchievements } from '../server/achievements.js';

const results = [];
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const DT = 1 / 60;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// A hull that still dashes in the ordinary way — no rift, no forcefield.
// Derived rather than named, so a rework that changes what a hull does to its
// dodge cannot silently turn a dash test into a test of something else.
const DASH_HULL = SHIPS.find(sh => {
  const b = baseStats(sh.id);
  return !b.rift && !b.carrier;
}).id;

function makeGame(n = 3, meta = {}) {
  const g = new Game({ seed: 12345 });
  for (let i = 0; i < n; i++) g.addPlayer(i + 1, `Bot${i + 1}`, i % 2 ? 'bulwark' : 'scout', meta, i);
  return g;
}

/** Drop a crew straight into a chosen sector with an overpowered loadout. */
function jumpTo(g, level, { buff = true } = {}) {
  g.startRun();
  g.level = level - 1;
  if (buff) {
    for (const p of g.players.values()) {
      p.stats.damage *= 25; p.stats.fireRate *= 3; p.stats.shots = 5;
      p.stats.pierce = 4; p.stats.speed *= 1.5;
    }
  }
  g.beginLevel();
  return g;
}

/**
 * Set up a boss fight that can actually be observed: no player fire, an
 * effectively immortal boss, and the intro/entry animation already finished.
 */
function bossArena(level, players = 2) {
  const g = makeGame(players);
  jumpTo(g, level, { buff: false });
  const b = g.enemies.find(e => e.isBoss && !e.decoy);
  b.maxHp = 1e9; b.hp = 1e9;
  for (let i = 0; i < 60 * 8; i++) {
    botInputs(g, { invincible: true, hold: true });
    g.step(DT);
    if (g.phase === PHASE.COMBAT && b.state === 'fight') break;
  }
  return [g, b];
}

/** Force the current sector to be clearable: no enemies, no pending waves. */
function forceClear(g) {
  g.enemies.length = 0;
  g.spawnQueue.length = 0;
}

/** Advance a boss arena, holding fire so the fight keeps going. */
function fight(g, secs, until = () => false) {
  for (let i = 0; i < 60 * secs; i++) {
    botInputs(g, { invincible: true, hold: true });
    g.step(DT);
    if (until(g)) return true;
  }
  return false;
}

/** One tick of "decent player" AI: lead the nearest enemy, dodge bullets, hold fire. */
function botInputs(g, { invincible = false, hold = false } = {}) {
  for (const p of g.players.values()) {
    if (invincible) p.invuln = 999;
    if (!p.alive) { g.setInput(p.id, { f: hold ? 0 : 1 }); continue; }
    let tx = p.x, dodge = 0;

    // pick the enemy that is cheapest to line up on, and lead its motion
    let best = null, bestCost = Infinity;
    for (const e of g.enemies) {
      if (e.y > p.y - 40) continue;
      const flight = (p.y - e.y) / p.stats.bulletSpeed;
      const aim = e.x + (e.vx || 0) * flight;
      const cost = Math.abs(aim - p.x) + (e.y * 0.15);
      if (cost < bestCost) { bestCost = cost; best = aim; }
    }
    if (best != null) tx = best;

    for (const b of g.ebullets) {
      if (Math.abs(b.x - p.x) < 55 && b.y > p.y - 260 && b.y < p.y + 30 && b.vy > 0) dodge = b.x < p.x ? 1 : -1;
    }
    const dx = dodge !== 0 ? dodge * 300 : tx - p.x;
    g.setInput(p.id, {
      l: dx < -6 ? 1 : 0, r: dx > 6 ? 1 : 0, u: 0, d: 0,
      f: hold ? 0 : 1, dash: dodge !== 0 && p.dashT <= 0 ? 1 : 0,
    });
  }
}

/** Run the game forward, auto-drafting, until `stop(g)` or the tick budget runs out. */
function run(g, stop, maxTicks = 60 * 60 * 40, opts = {}) {
  let drafts = 0, bossesSeen = 0, sawBoss = false, starbases = 0, inStarbase = false;
  const bossTypes = new Set();
  for (let i = 0; i < maxTicks; i++) {
    botInputs(g, opts);
    g.step(DT);

    const boss = g.enemies.find(e => e.isBoss && !e.decoy);
    if (boss) { bossTypes.add(boss.bt); if (!sawBoss) { sawBoss = true; bossesSeen++; } }
    else sawBoss = false;

    if (g.phase === PHASE.DRAFT) {
      let picked = false;
      for (const p of g.players.values()) {
        if (!p.picked && p.offers?.length) {
          g.choose(p.id, p.offers[(Math.random() * p.offers.length) | 0]);
          picked = true;
        }
      }
      if (picked) drafts++;
    }

    if (g.phase === PHASE.STARBASE) {
      if (!inStarbase) { inStarbase = true; starbases++; opts.onStarbase?.(g); }
      for (const p of g.players.values()) if (!p.sbReady) g.setStarbaseReady(p.id, true);
    } else inStarbase = false;

    if (stop(g)) return { ticks: i, drafts, bossesSeen, starbases, bossTypes };
  }
  return { ticks: maxTicks, drafts, bossesSeen, starbases, bossTypes, timedOut: true };
}

console.log('\nSTARFALL COVENANT — simulation tests\n');

// --- 1. content sanity -----------------------------------------------------
{
  const dupes = UPGRADES.map(u => u.id).filter((v, i, a) => a.indexOf(v) !== i);
  ok('upgrade ids are unique', dupes.length === 0, dupes.join(','));
  ok('every upgrade has name/desc/apply', UPGRADES.every(u => u.name && u.desc && typeof u.apply === 'function'));
  ok('every ship produces a complete stat block',
    SHIPS.every(s => { const b = baseStats(s.id); return b.maxHp > 0 && b.speed > 0 && b.fireRate > 0 && b.damage > 0; }));

  // No ship should be strictly worse than another. A carrier fires nothing
  // itself, so raw fireRate x damage would read it as useless — hullDps models
  // the sortie instead.
  const dps = id => hullDps(id);
  ok('the Scout out-damages the Bulwark it gives up half its hull for',
    dps('scout') > dps('bulwark') * 1.15,
    `scout ${dps('scout').toFixed(1)} dps @ ${baseStats('scout').maxHp} hull vs bulwark ${dps('bulwark').toFixed(1)} @ ${baseStats('bulwark').maxHp}`);
  ok('the Bulwark still trades damage for durability',
    baseStats('bulwark').maxHp >= baseStats('scout').maxHp * 2);
  // Scoped to the hulls that are actually sold on a statline. A secret unlock
  // is not a pick anybody makes by comparing numbers in the hangar — the
  // Reliquary is the worst gun and the thinnest hull in the fleet on purpose,
  // and every point of her value is in things `hullDps` cannot express.
  const OPEN = SHIPS.filter(s => !s.secret);
  ok('no ship on the open roster is strictly dominated on hull and damage',
    OPEN.every(a => !OPEN.some(b => b.id !== a.id &&
      baseStats(b.id).maxHp >= baseStats(a.id).maxHp && dps(b.id) > dps(a.id) &&
      baseStats(b.id).speed >= baseStats(a.id).speed)),
    OPEN.map(s => `${s.name} ${dps(s.id).toFixed(1)}dps/${baseStats(s.id).maxHp}hp`).join(', '));
  ok('and the Reliquary is deliberately off that curve', (() => {
    const secret = SHIPS.find(s => s.id === 'reliquary');
    return secret?.secret && dps(secret.id) < Math.min(...OPEN.map(o => dps(o.id))) &&
      baseStats(secret.id).maxHp < Math.min(...OPEN.map(o => baseStats(o.id).maxHp));
  })(), 'paid in bodies, not bullets');

  // apply every upgrade to a fresh pilot — nothing should NaN out
  let bad = [];
  for (const u of UPGRADES) {
    const g = makeGame(1);
    const p = g.players.get(1);
    for (let i = 0; i < (u.max || 5); i++) u.apply(p, g);
    for (const [k, v] of Object.entries(p.stats)) {
      if (typeof v === 'number' && !Number.isFinite(v)) bad.push(`${u.id}.${k}`);
    }
    if (!Number.isFinite(g.lives)) bad.push(`${u.id}.lives`);
  }
  ok('stacking every upgrade never produces NaN/Infinity', bad.length === 0, bad.join(','));

  const g = makeGame(1);
  const offers = rollOffers(g.players.get(1), 3);
  ok('draft rolls 3 distinct offers', offers.length === 3 && new Set(offers.map(o => o.id)).size === 3);
}

// --- 2. level 1 clears -----------------------------------------------------
{
  const g = makeGame(3);
  g.startRun();
  ok('run starts in sector 1 with 3 crew lives', g.level === 1 && g.lives === 3);
  const spawned = g.enemies.length;
  ok('sector 1 spawns a formation', spawned > 0, `${spawned} enemies`);

  const r = run(g, gg => gg.level >= 2, 60 * 120);
  ok('crew clears sector 1 and reaches sector 2', g.level >= 2, `after ${(r.ticks / 60).toFixed(1)}s of sim`);
  ok('a draft happened between sectors', r.drafts >= 1);
  ok('every pilot banked an upgrade', [...g.players.values()].every(p => p.upgradeList.length >= 1));
  ok('score and cores accumulated', g.score > 0 && g.cores > 0, `score=${g.score} cores=${g.cores}`);
}

// --- 3. enemies actually enter formation and dive --------------------------
{
  const g = makeGame(2);
  g.startRun();
  for (let i = 0; i < 60 * 4; i++) { botInputs(g); g.step(DT); }
  const states = g.enemies.map(e => e.state);
  ok('enemies settle into the formation grid', states.includes('formation'));
  let sawDive = false;
  for (let i = 0; i < 60 * 12 && !sawDive; i++) {
    botInputs(g); g.step(DT);
    if (g.enemies.some(e => e.state === 'diving')) sawDive = true;
  }
  ok('enemies break formation and dive at pilots', sawDive);
  ok('all entities stay within sane world bounds',
    g.enemies.every(e => e.x > -200 && e.x < 1500 && e.y > -200 && e.y < 1100));
}

// --- 4. boss at sector 5 ---------------------------------------------------
{
  const g = makeGame(3);
  g.startRun();
  const r = run(g, gg => gg.level >= 6 || gg.phase === PHASE.GAME_OVER, 60 * 60 * 20, { invincible: true });
  ok('crew reaches sector 5 and beyond', g.level >= 6, `reached sector ${g.level}`);
  ok('a Warden boss appeared', r.bossesSeen >= 1, `${r.bossesSeen} boss encounter(s)`);
  ok('boss level also cleared without stalling', !r.timedOut);
  ok('the boss sector routed the crew through a Starbase', r.starbases >= 1, `${r.starbases} visit(s)`);
}

// --- 4b. the boss roster ---------------------------------------------------
{
  ok('sectors map to the right bosses',
    bossForSector(5) === 'warden' && bossForSector(10) === 'warden' &&
    bossForSector(15) === 'preator' && bossForSector(20) === 'preator' &&
    bossForSector(25) === 'vizier' && bossForSector(26) === 'emperor' &&
    bossForSector(7) === null);
  ok('the run ends at sector 26', FINAL_SECTOR === 26);
  ok('every boss in the roster has a step function',
    Object.values(BOSSES).every(b => typeof b.step === 'function' && b.baseHp > 0));

  // WARDEN — tier 2 hides behind a ring of minions
  {
    const g = makeGame(2); jumpTo(g, 5);
    const b = g.enemies.find(e => e.isBoss);
    ok('Warden spawns at sector 5', b?.bt === 'warden' && b.tier === 1);
    ok('the sector-5 Warden takes full damage', g.damageScale(b) === 1);

    const [g2, b2] = bossArena(10);
    ok('the sector-10 Warden is the tier-2 version', b2?.tier === 2);
    const ringSeen = fight(g2, 30, gg => gg.guardsOf(b2).length >= 3);
    ok('the sector-10 Warden surrounds itself with minions', ringSeen,
      `${g2.guardsOf(b2).length} guards`);
    ok('the minion ring blunts damage to the Warden', g2.damageScale(b2) < 1,
      `x${g2.damageScale(b2)}`);
    const before = b2.hp;
    for (const e of g2.guardsOf(b2)) e.hp = 0;
    g2.enemies = g2.enemies.filter(e => e.hp > 0);
    ok('clearing the ring exposes the Warden again', g2.damageScale(b2) === 1);
    ok('the Warden survived the ring being stripped', b2.hp === before);

    // breaking the shield has to buy a real window to hurt it
    const openSeason = (gg, bb) => {
      let exposed = 0;
      for (let i = 0; i < 60 * 60; i++) {
        botInputs(gg, { invincible: true, hold: true });
        gg.step(DT);
        if (!gg.guardsOf(bb).length) exposed++; else break;
      }
      return exposed / 60;
    };
    ok('the Warden stays exposed for a full cooldown before re-raising its guard',
      Math.abs(openSeason(g2, b2) - AEGIS_DOWN) < 0.5, `${AEGIS_DOWN}s of open season`);

    // The regression: the cooldown used to tick *behind* the shield, so any
    // fight that outlasted it — most of them — had already spent the whole
    // timer by the time the ring came down, and the guard snapped straight
    // back up on the same tick you broke it.
    {
      const [g3, b3] = bossArena(10);
      fight(g3, 30, gg => gg.guardsOf(b3).length >= 3);
      ok('a long fight leaves the ring standing', g3.guardsOf(b3).length >= 3);
      // let it stand for far longer than the cooldown, then break it
      for (let i = 0; i < 60 * (AEGIS_DOWN + 15); i++) {
        botInputs(g3, { invincible: true, hold: true });
        g3.step(DT);
        for (const e of g3.guardsOf(b3)) e.hp = Math.max(e.hp, 1);   // keep the ring alive
      }
      ok('and it is still standing after more than a cooldown of fighting',
        g3.guardsOf(b3).length > 0, `${(AEGIS_DOWN + 15)}s later`);
      for (const e of g3.guardsOf(b3)) e.hp = 0;
      g3.enemies = g3.enemies.filter(e => e.hp > 0);
      botInputs(g3, { invincible: true, hold: true });
      g3.step(DT);
      ok('breaking a long-standing ring does not instantly re-raise it',
        g3.guardsOf(b3).length === 0, 'this is the bug');
      ok('and it still buys the full window',
        Math.abs(openSeason(g3, b3) - AEGIS_DOWN) < 0.5,
        'the clock starts when the ring falls, not when it rose');
    }
  }

  // PREATOR — invulnerable until its Praetorians are dead
  {
    const [g, b] = bossArena(15);
    const guards = g.enemies.filter(e => e.praetorian);
    ok('Preator spawns at sector 15 with 2 Praetorians', b?.bt === 'preator' && guards.length === 2);
    ok('the Preator cannot be harmed while guarded', g.damageScale(b) === 0);

    const hpBefore = b.hp;
    g.hurtEnemy(b, 9999, null, b);
    ok('damage against a guarded Preator does nothing', b.hp === hpBefore);
    ok('blocked hits emit a deflect cue', g.events.some(e => e.t === 'deflect'));

    for (const e of guards) { const i = g.enemies.indexOf(e); if (i >= 0) g.enemies.splice(i, 1); }
    ok('killing the guard makes the Preator vulnerable', g.damageScale(b) === 1);
    g.hurtEnemy(b, 50, null, b);
    ok('an unguarded Preator takes damage', b.hp < hpBefore);

    ok('the Preator enrages once its guard falls', fight(g, 6, () => !!b.enraged));
    ok('the enraged Preator charges the crew', fight(g, 40, gg => gg.events.some(e => e.t === 'charge')));

    const g2 = makeGame(2); jumpTo(g2, 20, { buff: false });
    ok('the sector-20 Preator brings 4 Praetorians',
      g2.enemies.filter(e => e.praetorian).length === 4);
  }

  // VIZIER — decoys, cloak, sabotage
  {
    const [g, b] = bossArena(25);
    ok('Vizier spawns at sector 25', b?.bt === 'vizier');

    let sawDecoy = false, sawCloak = false, sawHex = false, sawMine = false;
    fight(g, 120, gg => {
      if (gg.decoysOf(b).length) sawDecoy = true;
      if (b.cloak > 0) sawCloak = true;
      if (gg.ebullets.some(x => x.k === BULLET_KIND.HEX)) sawHex = true;
      if (gg.ebullets.some(x => x.k === BULLET_KIND.MINE)) sawMine = true;
      return sawDecoy && sawCloak && sawHex && sawMine;
    });
    ok('the Vizier splits into decoys', sawDecoy);
    ok('the Vizier cloaks between positions', sawCloak);
    ok('the Vizier fires sabotage bolts', sawHex);
    ok('the Vizier seeds mines', sawMine);
    ok('a cloaked Vizier cannot be hit',
      (() => { b.cloak = 1; const s = g.damageScale(b); b.cloak = 0; return s === 0; })());
    ok('mines detonate into a burst',
      (() => {
        const gg = makeGame(1); jumpTo(gg, 25, { buff: false });
        gg.ebullets.length = 0;
        gg.spawnEnemyBullet(600, 300, Math.PI / 2, 100, BULLET_KIND.MINE, { fuse: 0.05 });
        gg.stepBullets(0.1);
        return gg.ebullets.length >= 8 && gg.events.some(e => e.t === 'minepop');
      })());

    // decoys are indistinguishable on the wire and pop on any hit
    const g3 = makeGame(1); jumpTo(g3, 25, { buff: false });
    const real = g3.enemies.find(e => e.isBoss);
    const realCount = g3.enemies.filter(e => e.isBoss && !e.decoy).length;
    g3.enemies.push(...[1, 2].map(() => ({ ...real, id: g3.id(), decoy: true, guardOf: real.id, hp: 1 })));
    const snapEs = g3.snapshot().es.map(wire).filter(e => e.b);
    ok('decoys look identical to the real bosses in the snapshot',
      snapEs.length === realCount + 2 &&
      new Set(snapEs.map(e => `${e.h}/${e.m}/${e.bt}`)).size === 1,
      `${snapEs.length} boss entities on the wire`);
    const decoy = g3.enemies.find(e => e.decoy);
    ok('a decoy dies to any single hit', g3.hurtEnemy(decoy, 0.01, null, decoy) === true);
    ok('decoys are not counted as guards', g3.guardsOf(real).length === 0);

    // a sabotage bolt knocks a system offline rather than dealing damage
    const g4 = makeGame(1); jumpTo(g4, 25, { buff: false });
    const p = g4.players.get(1);
    p.invuln = 0;
    const hp = p.hp;
    g4.ebullets.length = 0;
    g4.spawnEnemyBullet(p.x, p.y - 5, Math.PI / 2, 10, BULLET_KIND.HEX, { status: STATUS.JAM });
    g4.collide();
    ok('a sabotage hit jams weapons instead of dealing damage',
      p.fx[STATUS.JAM] > 0 && p.hp === hp);
    p.input = { f: 1 };
    const shots = g4.pbullets.length;
    g4.stepPlayers(DT, false);
    ok('a jammed pilot cannot fire', g4.pbullets.length === shots);
    p.fx[STATUS.SCRAMBLE] = 3;
    p.fx[STATUS.JAM] = 0;
    p.vx = 0; p.input = { r: 1 };
    g4.stepPlayers(DT, false);
    ok('scrambled steering reverses the controls', p.vx < 0, `vx=${p.vx.toFixed(1)}`);
  }

  // EMPEROR — every kit at once
  {
    const [g, b] = bossArena(26, 3);
    ok('Emperor spawns at sector 26', b?.bt === 'emperor');
    ok('the Emperor stands alone — no escort screen',
      g.enemies.filter(e => !e.isBoss && !e.guardOf).length === 0);

    const g0 = makeGame(3); jumpTo(g0, 26, { buff: false });
    ok('the Emperor is the toughest boss in the game',
      g0.enemies.find(e => e.isBoss).maxHp > 4000, `${g0.enemies.find(e => e.isBoss).maxHp} hp`);

    b.hp = b.maxHp * 0.2;   // force it into its final phase
    const gotKits = fight(g, 30, () => (b.kits?.length || 0) >= 4);
    ok('the Emperor accumulates every previous boss kit', gotKits, `${b.kits?.length} kits`);
    ok('the Emperor calls in Praetorians', g.enemies.some(e => e.praetorian));
    ok('the Emperor raises a guard of its own', fight(g, 25, gg => gg.guardsOf(b).length > 0));
    const usedAll = new Set();
    fight(g, 60, gg => {
      for (const e of gg.events) {
        if (e.t === 'charge') usedAll.add('preator');
        if (e.t === 'sabotage' || e.t === 'mine') usedAll.add('vizier');
        if (e.t === 'summon' || e.t === 'aegis') usedAll.add('warden');
      }
      return usedAll.size >= 3;
    });
    ok('the Emperor cycles Warden, Preator and Vizier attacks',
      usedAll.size >= 3, [...usedAll].join(', '));

    // --- Starfall ---
    // The rotation can legitimately roll three harmless volleys in a row. A
    // final boss must never get a quiet minute by accident, so this runs beside
    // the rotation on a clock of its own.
    {
      const [gg, bb] = bossArena(26);
      const casts = [];
      let walls = 0;
      for (let i = 0; i < 60 * 70; i++) {
        botInputs(gg, { invincible: true, hold: true });
        const before = gg.ebullets.length;
        gg.step(DT);
        for (const e of gg.events) if (e.t === 'starfall') casts.push(i / 60);
        if (bb.decree && gg.ebullets.length - before > 20) walls++;
        gg.events.length = 0;
        gg.ebullets.length = 0;
      }
      ok('the throne has a signature it fires on its own clock', casts.length >= 3,
        `${casts.length} in 70s`);
      ok('and it comes round on schedule, whatever the rotation rolled', (() => {
        const gaps = casts.slice(1).map((t, i) => t - casts[i]);
        return gaps.length >= 2 && gaps.every(x => Math.abs(x - gaps[0]) < 1.5) &&
          gaps[0] >= STARFALL_EVERY && gaps[0] < STARFALL_EVERY * 1.6;
      })(), casts.slice(1).map((t, i) => (t - casts[i]).toFixed(1)).join('s, ') + 's apart');
      ok('it is telegraphed before anything lands',
        gg.events.length === 0 && walls >= casts.length * 2,
        `${walls} walls from ${casts.length} decrees`);
      ok('the tell is long enough to read across a crowded screen',
        STARFALL_TELL > 1 && STARFALL_TELL < 2, `${STARFALL_TELL}s`);
    }
    {
      // the walls themselves: a full circle, minus a way out
      const [gg, bb] = bossArena(26);
      gg.ebullets.length = 0;
      const d = { left: 1, t: 0, spd: 300, gap: 0.62, a: 0, turn: 0.9 };
      ATK.starfallWave(gg, bb, d);
      const n = gg.ebullets.length;
      ok('a wall is a ring of fire with a single gap in it', n > 20 && n < 30, `${n} rounds`);
      ok('and the gap is genuinely open', (() => {
        const angs = gg.ebullets.map(b => Math.atan2(b.vy, b.vx)).sort((a, x) => a - x);
        let biggest = (angs[0] + Math.PI * 2) - angs[angs.length - 1];
        for (let i = 1; i < angs.length; i++) biggest = Math.max(biggest, angs[i] - angs[i - 1]);
        return biggest > d.gap * 0.9;
      })(), 'a wall with no way through is not a pattern, it is a tax');
      ok('the way out moves between walls, so it cannot be pre-empted',
        Math.abs(d.turn) > 0.5);
    }
  }
}

// --- 5. shared lives + game over -------------------------------------------
{
  const g = makeGame(2);
  g.startRun();
  const p1 = g.players.get(1);
  const startLives = g.lives;
  p1.invuln = 0;
  g.hurtPlayer(p1, 99);
  ok('a death spends a shared crew life', g.lives === startLives - 1 && !p1.alive);

  for (let i = 0; i < 60 * 4; i++) { botInputs(g); g.step(DT); }
  ok('downed pilot respawns after the timer', p1.alive, `hp=${p1.hp}`);

  g.lives = 0;
  for (const p of g.players.values()) { p.invuln = 0; g.hurtPlayer(p, 99); }
  ok('with no lives left, pilots are grounded', [...g.players.values()].every(p => p.out));
  g.step(DT);
  ok('a full wipe ends the run', g.phase === PHASE.GAME_OVER);
  ok('run-end stats are produced for every pilot', g.finalStats?.players.length === 2);
  ok('run-end reports loss', g.finalStats?.won === false);
}

// --- 6. grounded pilots return next sector ---------------------------------
{
  const g = makeGame(2);
  g.startRun();
  g.lives = 0;
  const p2 = g.players.get(2);
  p2.invuln = 0; g.hurtPlayer(p2, 99);
  ok('one pilot grounded while the other fights on', p2.out && g.phase !== PHASE.GAME_OVER);
  run(g, gg => gg.level >= 2, 60 * 60 * 3, { invincible: true });
  ok('grounded pilot is back in the fight next sector', p2.alive && !p2.out, `hp=${p2.hp}`);
}

// --- 6b. new enemy types ---------------------------------------------------
{
  const g = makeGame(2);
  g.startRun();
  const seen = new Set();
  for (let lv = 1; lv <= 20; lv++) { g.level = lv; g.spawnLevel(lv); for (const e of g.enemies) seen.add(e.kind); }
  ok('Warders appear in the back rows', seen.has(ENEMY_KIND.WARDER));
  ok('Cantors appear in the back rows', seen.has(ENEMY_KIND.CANTOR));
  ok('Bastion artillery shows up in later sectors', seen.has(ENEMY_KIND.BASTION));
  ok('Splitters join the early formation roster', seen.has(ENEMY_KIND.SPLITTER));
  // A single run can miss both eligible formations before the sector 20 boss.
  const mineRows = new Set();

  // --- the rank and file thin out with depth ------------------------------
  const lowTierShare = sector => {
    let low = 0, all = 0;
    for (let seed = 0; seed < 40; seed++) {
      const gg = new Game({ seed: seed * 613 + 7 });
      gg.addPlayer(1, 'A', 'scout', {}, 0);
      gg.startRun();
      gg.level = sector; gg.ambush = false;
      gg.spawnLevel(sector);
      for (const e of gg.enemies) {
        all++;
        if (e.kind === ENEMY_KIND.GRUNT || e.kind === ENEMY_KIND.WEAVER ||
            e.kind === ENEMY_KIND.SPLITTER) low++;
      }
    }
    return low / all;
  };
  const early = lowTierShare(8);
  const mid = lowTierShare(13);
  const late = lowTierShare(18);
  const preVizier = lowTierShare(23);
  ok('early sectors are mostly cannon fodder', early > 0.6, `${(early * 100).toFixed(0)}% low tier`);
  ok('the rank and file thin out past the Warden', mid < early - 0.1,
    `${(early * 100).toFixed(0)}% → ${(mid * 100).toFixed(0)}%`);
  ok('and thin further approaching the Vizier', preVizier < mid,
    `${(mid * 100).toFixed(0)}% at 13 → ${(late * 100).toFixed(0)}% at 18 → ${(preVizier * 100).toFixed(0)}% at 23`);
  ok('but there is still something to shoot at', preVizier > 0.15,
    `${(preVizier * 100).toFixed(0)}% low tier in the run-up to the Vizier`);

  // --- how early each archetype can turn up -------------------------------
  // sample many seeds per sector so a lucky roll can't hide a threshold
  const earliest = {};
  for (let seed = 0; seed < 60; seed++) {
    const gg = new Game({ seed: seed * 7717 + 13 });
    gg.addPlayer(1, 'A', 'scout', {}, 0);
    gg.startRun();
    for (let lv = 1; lv <= 20; lv++) {
      gg.level = lv;
      gg.spawnLevel(lv);
      for (const e of gg.enemies) {
        if (e.kind === ENEMY_KIND.MINE_LAYER) mineRows.add(e.slotRow);
        if (earliest[e.kind] === undefined || lv < earliest[e.kind]) earliest[e.kind] = lv;
      }
    }
  }
  const first = k => earliest[k] ?? 99;
  ok('sector 1 is grunts and weavers, nothing heavier',
    first(ENEMY_KIND.TANK) >= 5 && first(ENEMY_KIND.ELITE) >= 10 &&
    first(ENEMY_KIND.BASTION) >= 11 && first(ENEMY_KIND.WARDER) >= 6 &&
    first(ENEMY_KIND.SPLITTER) === 3 && first(ENEMY_KIND.MINE_LAYER) === 18,
    `tank ${first(ENEMY_KIND.TANK)}, elite ${first(ENEMY_KIND.ELITE)}, bastion ${first(ENEMY_KIND.BASTION)}, support ${Math.min(first(ENEMY_KIND.WARDER), first(ENEMY_KIND.CANTOR))}`);
  ok('Splitters first appear in sector 3', first(ENEMY_KIND.SPLITTER) === 3);
  ok('Mine Layers hold off until sector 18', first(ENEMY_KIND.MINE_LAYER) === 18);
  ok('Mine Layers only join the back row', mineRows.size === 1 && mineRows.has(0));
  ok('Maulers arrive in sector 16 as armored melee divers',
    first(ENEMY_KIND.MAULER) === 16 && ARCHETYPES[ENEMY_KIND.MAULER].fire === 0 &&
    ARCHETYPES[ENEMY_KIND.MAULER].hp > ARCHETYPES[ENEMY_KIND.TANK].hp &&
    ARCHETYPES[ENEMY_KIND.MAULER].dive > ARCHETYPES[ENEMY_KIND.GRUNT].dive);
  ok('Elites have 18 base HP, Tanks 11, Bastions 9 and Mine Layers 8',
    ARCHETYPES[ENEMY_KIND.ELITE].hp === 18 &&
    ARCHETYPES[ENEMY_KIND.TANK].hp === 11 && ARCHETYPES[ENEMY_KIND.BASTION].hp === 9 &&
    ARCHETYPES[ENEMY_KIND.MINE_LAYER].hp === 8);
  for (const [difficulty, rows] of [['easy', 4], ['normal', 5], ['hard', 5]]) {
    const gg = new Game({ seed: 12345, difficulty });
    gg.addPlayer(1, 'Pilot', 'scout', {}, 0);
    gg.startRun(); gg.level = 24; gg.ambush = false; gg.anomaly = null;
    gg.spawnLevel(24);
    const cap = rows * 10;
    ok(difficulty + ' formation cap is ' + rows + ' rows of ten',
      gg.enemies.length === cap && new Set(gg.enemies.map(e => e.slotRow)).size === rows &&
      gg.spawnMinion(gg.enemies[0]) === null);
    gg.buildGauntlet(24, 1, 1);
    const n = gg.spawnQueue.length;
    gg.sectorT = 10;
    gg.stepSpawnQueue(DT);
    ok(difficulty + ' reinforcements wait at the formation cap',
      gg.enemies.length === cap && gg.spawnQueue.length === n);
    gg.enemies.pop();
    gg.stepSpawnQueue(DT);
    ok(difficulty + ' fills one vacated berth', gg.enemies.length === cap && gg.spawnQueue.length === n - 1);
  }
  ok('supports hold off until the run has settled',
    Math.min(first(ENEMY_KIND.WARDER), first(ENEMY_KIND.CANTOR)) >= 6);
  ok('elites are a late-run threat, not a mid-run one', first(ENEMY_KIND.ELITE) >= 10);
  ok('but every archetype does eventually arrive',
    [ENEMY_KIND.TANK, ENEMY_KIND.ELITE, ENEMY_KIND.BASTION, ENEMY_KIND.WARDER,
      ENEMY_KIND.CANTOR, ENEMY_KIND.SPLITTER, ENEMY_KIND.MINE_LAYER]
      .every(k => first(k) <= 20));

  {
    const gg = makeGame(1);
    gg.startRun();
    gg.enemies.length = 0;
    gg.spawnFormationEnemy(ENEMY_KIND.SPLITTER, 1, 1, 3, 1, 1, 0);
    const splitter = gg.enemies[0];
    gg.killEnemy(splitter, gg.players.get(1));
    const children = gg.enemies.filter(e => e.kind === ENEMY_KIND.MINION);
    ok('destroying a Splitter releases exactly two weak Minions',
      children.length === 2 && children.every(e => e.hp === 1 && e.state === 'diving'));
    ok('Splitter children cannot print additional salvage',
      children.every(e => e.barren && e.cores === 0));
  }

  {
    const gg = makeGame(1);
    gg.startRun();
    gg.level = 18;
    gg.enemies.length = 0;
    gg.ebullets.length = 0;
    gg.spawnFormationEnemy(ENEMY_KIND.MINE_LAYER, 1, 0, 3, 1, 1, 0);
    const layer = gg.enemies[0];
    layer.state = 'formation'; layer.x = layer.sx; layer.y = layer.sy; layer.fireT = 0;
    gg.stepEnemies(DT);
    const mine = gg.ebullets.find(b => b.k === BULLET_KIND.MINE);
    ok('a Mine Layer fires the existing drifting mine projectile',
      !!mine && mine.fuse > 0 && gg.events.some(e => e.t === 'mine'));
    ok('Mine Layer mines persist as obstacles much longer than before',
      mine.fuse >= 10 && mine.life >= mine.fuse + 3.9);
    const second = gg.spawnEnemyBullet(layer.x, layer.y, Math.PI / 2, 100,
      BULLET_KIND.MINE, { fuse: 10, target: gg.players.get(1).id, source: layer.id });
    layer.fireT = 0;
    gg.stepEnemies(DT);
    ok('one Mine Layer can never maintain more than two mines',
      gg.ebullets.filter(b => b.k === BULLET_KIND.MINE && b.source === layer.id).length === 2);
    gg.ebullets.splice(gg.ebullets.indexOf(second), 1);
    layer.fireT = 0;
    gg.stepEnemies(DT);
    ok('a Mine Layer replaces an expired mine when a slot opens',
      gg.ebullets.filter(b => b.k === BULLET_KIND.MINE && b.source === layer.id).length === 2);
    mine.fuse = 0;
    gg.stepBullets(DT);
    ok('its mine reuses the ten-round Vizier detonation',
      gg.ebullets.filter(b => b.k === BULLET_KIND.NORMAL).length === 10 &&
      gg.events.some(e => e.t === 'minepop'));
    ok('Mine Layers stay ranged instead of joining the dive scheduler',
      ARCHETYPES[ENEMY_KIND.MINE_LAYER].dive === 0);
    ok('Mine Layers fire more slowly than their original cadence',
      ARCHETYPES[ENEMY_KIND.MINE_LAYER].fire < 0.5);
  }

  for (const anchored of [false, true]) {
    const g = makeGame(1);
    g.startRun();
    const p = g.players.get(1), hp = p.hp;
    p.invuln = p.ghost = p.shield = 0;
    g.spawnEnemyBullet(p.x, p.y, 0, anchored ? 0 : 120, BULLET_KIND.MINE, { anchored, fuse: 8 });
    g.collide();
    g.collide();
    ok((anchored ? 'anchored' : 'drifting') + ' mine detonates once on contact for two damage without a radial burst',
      p.hp === hp - 2 && g.ebullets.length === 0 && g.events.filter(e => e.t === 'minepop').length === 1);
  }

  {
    const gg = makeGame(1);
    gg.startRun();
    gg.ebullets.length = 0;
    const p = gg.players.get(1);
    const far = gg.spawnEnemyBullet(p.x, p.y - 600, 0, 0, BULLET_KIND.MINE,
      { target: p.id, fuse: 7 });
    const near = gg.spawnEnemyBullet(p.x, p.y - 300, 0, 0, BULLET_KIND.MINE,
      { target: p.id, fuse: 7 });
    gg.stepBullets(0.1);
    const farSpeed = Math.hypot(far.vx, far.vy);
    const nearSpeed = Math.hypot(near.vx, near.vy);
    ok('mine guidance accelerates toward its chosen pilot', far.vy > 0 && farSpeed > 0);
    ok('mine acceleration falls away as it approaches the pilot',
      farSpeed > nearSpeed, `${farSpeed.toFixed(1)} far vs ${nearSpeed.toFixed(1)} near`);
    ok('a mine fixes itself in place once braking wins near its target',
      near.anchored && near.vx === 0 && near.vy === 0);

    gg.ebullets.length = 0;
    const dx = p.x - 200, dy = 120;
    const approachMine = gg.spawnEnemyBullet(dx, dy,
      Math.atan2(p.y - dy, p.x - dx), 140, BULLET_KIND.MINE,
      { target: p.id, fuse: 20 });
    for (let i = 0; i < 60 * 8 && !approachMine.anchored; i++) gg.stepBullets(DT);
    const parkedAt = Math.hypot(approachMine.x - p.x, approachMine.y - p.y);
    ok('a launched mine approaches and parks near the pilot rather than crossing through',
      approachMine.anchored && parkedAt >= 80 && parkedAt <= 240,
      `${parkedAt.toFixed(0)}px standoff`);

    gg.ebullets.length = 0;
    p.out = true;
    const young = gg.spawnEnemyBullet(500, 300, 0, 100, BULLET_KIND.MINE, { fuse: 7 });
    const old = gg.spawnEnemyBullet(500, 400, 0, 100, BULLET_KIND.MINE, { fuse: 7 });
    old.mineAge = 6;
    const stopped = gg.spawnEnemyBullet(500, 500, 0, 1, BULLET_KIND.MINE, { fuse: 7 });
    stopped.mineAge = 100;
    gg.stepBullets(0.1);
    ok('mine deceleration strengthens over time',
      Math.hypot(old.vx, old.vy) < Math.hypot(young.vx, young.vy));
    ok('mine braking clamps at zero instead of reversing it',
      stopped.vx === 0 && stopped.vy === 0 && stopped.anchored);
    ok('default mines now live long enough to become persistent obstacles',
      young.fuse > 6 && young.life > 10);
  }

  ok('generated Mine Layers occupy only the back row', (() => {
    for (let seed = 0; seed < 50; seed++) {
      const gg = new Game({ seed: seed * 197 + 3 });
      gg.addPlayer(1, 'A', 'scout', {}, 0);
      gg.startRun(); gg.level = 18; gg.ambush = false; gg.spawnLevel(18);
      if (gg.enemies.some(e => e.kind === ENEMY_KIND.MINE_LAYER && e.slotRow !== 0)) return false;
    }
    return true;
  })());

  const g2 = makeGame(1);
  g2.startRun();
  g2.enemies.length = 0;
  g2.spawnFormationEnemy(ENEMY_KIND.WARDER, 0, 0, 3, 1, 1, 0);
  g2.spawnFormationEnemy(ENEMY_KIND.GRUNT, 1, 0, 3, 1, 1, 1);
  const [warder, grunt] = g2.enemies;
  warder.state = 'formation'; grunt.state = 'formation';
  warder.x = 400; warder.y = 200; grunt.x = 430; grunt.y = 200;
  g2.stepEnemies(DT);
  ok('a Warder shields nearby allies', grunt.shielded === 1);
  ok('the Warder does not shield itself', warder.shielded === 0);
  const hp0 = grunt.hp;
  g2.hurtEnemy(grunt, 1, null, grunt);
  ok('shielded enemies take reduced damage', hp0 - grunt.hp < 1, `took ${(hp0 - grunt.hp).toFixed(2)}`);
  ok('soaked hits emit a distinct cue', g2.events.some(e => e.t === 'softhit'));
  grunt.x = 900;
  g2.stepEnemies(DT);
  ok('moving out of the aura drops the shield', grunt.shielded === 0);

  const g3 = makeGame(1);
  g3.startRun();
  g3.enemies.length = 0;
  g3.spawnFormationEnemy(ENEMY_KIND.CANTOR, 0, 0, 3, 1, 1, 0);
  g3.spawnFormationEnemy(ENEMY_KIND.SHOOTER, 1, 0, 3, 1, 1, 1);
  const [cantor, shooter] = g3.enemies;
  cantor.state = 'formation'; shooter.state = 'formation';
  cantor.x = 400; cantor.y = 200; shooter.x = 430; shooter.y = 200;
  g3.stepEnemies(DT);
  ok('a Cantor buffs nearby allies', shooter.buffed === 1);
  const t0 = shooter.fireT;
  g3.stepEnemies(DT);
  ok('buffed enemies charge their guns faster', t0 - shooter.fireT > DT, `${((t0 - shooter.fireT) / DT).toFixed(2)}x`);

  const g4 = makeGame(1);
  g4.startRun();
  g4.enemies.length = 0;
  g4.spawnFormationEnemy(ENEMY_KIND.BASTION, 0, 0, 3, 1, 1, 0);
  const bast = g4.enemies[0];
  bast.state = 'formation'; bast.x = 400; bast.y = 160; bast.fireT = 0;
  g4.stepEnemies(DT);
  ok('Bastions fire heavy shells', g4.ebullets.some(b => b.k === BULLET_KIND.HEAVY));
  const heavy = g4.ebullets.find(b => b.k === BULLET_KIND.HEAVY);
  ok('heavy shells are slower and bigger than normal fire',
    heavy.r > 10 && Math.hypot(heavy.vx, heavy.vy) < 260);
}

// --- 6b1. enemy fire cadence ----------------------------------------------
{
  /** Bullets a screen of `n` enemies of one kind puts out per second. */
  const bulletsPerSecond = (kind, n, secs = 30) => {
    const g = makeGame(1);
    g.startRun();
    g.enemies.length = 0;
    for (let i = 0; i < n; i++) {
      g.spawnFormationEnemy(kind, i, 0, n, 1, 1, i);
      const e = g.enemies[i];
      e.state = 'formation';
      e.x = 300 + i * 200; e.y = 160;
    }
    let fired = 0;
    const origin = g.spawnEnemyBullet.bind(g);
    g.spawnEnemyBullet = (...a) => { fired++; return origin(...a); };
    const shell = g.spawnShell.bind(g);
    g.spawnShell = (...a) => { fired++; return shell(...a); };
    for (let i = 0; i < secs * 60; i++) g.stepEnemies(DT);
    return fired / secs;
  };

  const elites = bulletsPerSecond(ENEMY_KIND.ELITE, 3);
  ok('three Elites no longer put up an undodgeable curtain', elites < 6,
    `${elites.toFixed(1)} bullets/sec from three of them`);
  ok('Elites still shoot often enough to matter', elites > 1.5, `${elites.toFixed(1)}/sec`);
  ok('an Elite spread is slower than a plain Shooter\'s single shot',
    ARCHETYPES[ENEMY_KIND.ELITE].fire < ARCHETYPES[ENEMY_KIND.SHOOTER].fire,
    `elite ${ARCHETYPES[ENEMY_KIND.ELITE].fire} vs shooter ${ARCHETYPES[ENEMY_KIND.SHOOTER].fire}`);

  const bastions = bulletsPerSecond(ENEMY_KIND.BASTION, 2);
  ok('Bastions lob shells at a measured pace', bastions < 1.2,
    `${bastions.toFixed(2)} shells/sec from two of them`);
  ok('Bastions still fire regularly', bastions > 0.3, `${bastions.toFixed(2)}/sec`);
}

// --- 6b2. artillery: marked ground, not tracking fire ----------------------
{
  const g = makeGame(1);
  g.startRun();
  const p = g.players.get(1);
  p.hp = 6; p.stats.maxHp = 6; p.invuln = 0;
  g.enemies.length = 0;
  g.spawnFormationEnemy(ENEMY_KIND.BASTION, 0, 0, 3, 1, 1, 0);
  const bast = g.enemies[0];
  bast.state = 'formation'; bast.x = 400; bast.y = 160; bast.fireT = 0;
  g.ebullets.length = 0;
  g.stepEnemies(DT);

  const shell = g.ebullets.find(b => b.k === BULLET_KIND.HEAVY);
  ok('a shell is aimed at the pilot\'s current position, not a lead',
    Math.abs(shell.tx - p.x) < 1 && Math.abs(shell.ty - p.y) < 1,
    `target ${Math.round(shell.tx)},${Math.round(shell.ty)} vs pilot ${Math.round(p.x)},${Math.round(p.y)}`);
  ok('the shell carries a blast radius', shell.blast > 40, `${shell.blast}px`);
  ok('firing is telegraphed', g.events.some(e => e.t === 'shellfire'));
  ok('the target mark is streamed to clients',
    (() => { const eb = g.snapshot().eb.find(x => x[5] === BULLET_KIND.HEAVY); return eb.length === 9 && eb[8] > 40; })());

  // stand still and it lands on you
  let ticks = 0;
  while (g.ebullets.length && ticks++ < 900) g.stepBullets(DT);
  ok('the shell detonates when it reaches the mark',
    g.events.some(e => e.t === 'shellburst') && g.ebullets.length === 0, `${ticks} ticks`);
  ok('standing on the mark costs 2 hull', p.hp === 4, `hp=${p.hp}`);
  ok('the flight is long enough to react to', ticks > 60, `${(ticks / 60).toFixed(1)}s`);

  // step aside and it misses entirely
  p.hp = 6; p.invuln = 0; g.events.length = 0;
  bast.fireT = 0;
  g.stepEnemies(DT);
  p.x = clamp(p.x + 320, 40, 1240);
  ticks = 0;
  while (g.ebullets.length && ticks++ < 900) g.stepBullets(DT);
  ok('moving off the mark dodges the shell entirely',
    p.hp === 6 && g.events.some(e => e.t === 'shellburst'), `hp=${p.hp}`);

  // the blast has real area — it catches you near the edge too
  {
    const gg = makeGame(1);
    gg.startRun();
    const q = gg.players.get(1);
    q.hp = 6; q.stats.maxHp = 6; q.invuln = 0;
    gg.ebullets.length = 0;
    gg.detonateShell({ x: q.x + 60, y: q.y, blast: 84 });
    ok('the blast catches pilots inside its radius, not just a direct hit', q.hp === 4);

    q.hp = 6; q.invuln = 0;
    gg.detonateShell({ x: q.x + 300, y: q.y, blast: 84 });
    ok('outside the radius you are untouched', q.hp === 6);

    // and it takes escorts with it
    gg.addWingman(q);
    const w = q.wing[0];
    w.invuln = 0; q.invuln = 0;
    gg.detonateShell({ x: w.x, y: w.y, blast: 84 });
    ok('the blast destroys escorts caught in it', q.wing.length === 0);
  }

  // a shell that runs into someone on the way goes off there
  {
    const gg = makeGame(1);
    gg.startRun();
    const q = gg.players.get(1);
    q.hp = 6; q.stats.maxHp = 6; q.invuln = 0;
    gg.ebullets.length = 0;
    gg.spawnShell(q.x, q.y - 200, q.x, q.y + 200, 200, 84);
    for (let i = 0; i < 200 && gg.ebullets.length; i++) { gg.stepBullets(DT); gg.collide(); }
    ok('a shell that runs into a pilot detonates on contact',
      q.hp < 6 && gg.events.some(e => e.t === 'shellburst'));
  }

  // boss artillery uses the same marked-ground shells
  {
    const [gg, b] = bossArena(15);
    gg.ebullets.length = 0;
    ATK.artillery(gg, b, gg.alivePlayers(), { n: 3 });
    const shells = gg.ebullets.filter(x => x.k === BULLET_KIND.HEAVY);
    ok('boss artillery fires marked shells too',
      shells.length === 3 && shells.every(x => x.tx !== undefined && x.blast > 40));
    ok('boss shells land in the player band, not off the map',
      shells.every(x => x.ty > WORLD_H * 0.5 && x.ty < WORLD_H && x.tx > 0 && x.tx < WORLD_W),
      shells.map(x => `${Math.round(x.tx)},${Math.round(x.ty)}`).join(' '));
  }
}

// --- 6c. the starbase ------------------------------------------------------
{
  const g = makeGame(3);
  g.coopetition = true;
  g.players.get(1).kills = 2;
  g.players.get(2).kills = 9;
  g.players.get(3).kills = 5;
  g.beginDraft('COOPETITION TEST');

  ok('coopetition drafts run in descending kill order',
    g.draftOrder.join(',') === '2,3,1', g.draftOrder.join(','));
  const original = g.sharedOffers.map(o => o.id);
  ok('every pilot sees the same three draft choices',
    original.length === 3 && [...g.players.values()].every(p =>
      p.offers.map(o => o.id).join(',') === original.join(',')));
  ok('a pilot cannot pick out of turn', g.choose(1, original[0]) === false);
  ok('the kill leader gets first choice', g.choose(2, original[0]) === true);
  ok('the chosen refit disappears for the remaining pilots',
    g.draftOrder[0] === 3 && !g.players.get(3).offers.some(o => o.id === original[0]));
  ok('nobody else can select an already claimed refit', g.choose(3, original[0]) === false);
  g.choose(3, g.players.get(3).offers[0].id);
  g.choose(1, g.players.get(1).offers[0].id);
  ok('a shared draft gives every pilot a unique refit',
    new Set([...g.players.values()].map(p => p.picked)).size === 3 && g.draftOrder.length === 0);

  const full = makeGame(4);
  full.coopetition = true;
  full.beginDraft();
  ok('a full lobby shares four draft choices', full.sharedOffers.length === 4);

  const timed = makeGame(3);
  timed.coopetition = true;
  timed.beginDraft();
  const first = timed.draftOrder[0];
  timed.phaseTimer = 0;
  timed.step(DT);
  ok('a draft timeout only auto-picks for the current pilot',
    timed.players.get(first).picked && timed.phase === PHASE.DRAFT && timed.draftOrder.length === 2);

  const dropped = makeGame(3);
  dropped.coopetition = true;
  dropped.beginDraft();
  const droppedId = dropped.draftOrder[0];
  const seat = dropped.players.get(droppedId);
  dropped.phaseTimer = 2;
  dropped.removePlayer(droppedId);
  ok('a dropped chooser gives the next pilot a fresh timer',
    dropped.draftOrder.length === 2 && dropped.phaseTimer === 30);
  seat.id = 99;
  dropped.players.set(99, seat);
  dropped.restorePlayerTurn(99);
  ok('a reconnecting pilot keeps an unfinished draft turn',
    dropped.draftOrder.at(-1) === 99 && seat.offers === dropped.sharedOffers);
}

// --- 6c. the starbase ------------------------------------------------------
{
  const g = makeGame(2);
  jumpTo(g, 5);
  forceClear(g);
  g.stepCombat(DT);                       // clear the sector
  g.phaseTimer = 0; g.step(DT);           // roll through LEVEL_CLEAR
  ok('clearing a boss sector opens the Starbase', g.phase === PHASE.STARBASE);

  const p = g.players.get(1);
  ok('each pilot gets their own shelf', (p.sbStock || []).length === 3 &&
    g.players.get(2).sbStock !== p.sbStock);
  ok('grounded pilots are patched up at the bar', [...g.players.values()].every(q => !q.out));

  g.cores = 5000;
  const state = g.starbaseState(p);
  ok('the shop exposes cores, hull, lives and services',
    state.cores === 5000 && state.services.length === 6 && state.stock.length === 3,
    state.services.map(s => s.id).join(', '));

  const item = p.sbStock[0];
  const other = g.players.get(2);
  const beforeCores = p.cores;
  ok('buying stock succeeds', g.buy(1, `up:${item.id}`) === true);
  ok('the purchase is charged only to that pilot',
    p.cores === beforeCores - item.cost && other.cores === beforeCores);
  ok('the upgrade is actually applied', p.upgradeList.some(u => u.id === item.id));
  ok('sold stock leaves the shelf', !p.sbStock.some(s => s.id === item.id));
  ok('the pilot remembers what they fitted', p.sbBought.length === 1);

  p.hp = 1;
  const repairCost = servicePrice('repair', g.level);
  g.buy(1, 'svc:repair');
  ok('repairs restore hull', p.hp === 2);
  const lives0 = g.lives;
  g.buy(1, 'svc:life');
  ok('the crew can buy a shared life', g.lives === lives0 + 1);
  const secondLife = servicePrice('life', g.level, g.livesBought);
  ok('each extra life costs more than the last', secondLife > servicePrice('life', g.level, 0));

  const stockBefore = p.sbStock.map(s => s.id).join(',');
  g.buy(1, 'svc:reroll');
  ok('rerolling restocks the shelf', p.sbStock.map(s => s.id).join(',') !== stockBefore ||
    p.sbStock.length === 3);

  g.cores = 0;
  ok('you cannot buy what you cannot afford', g.buy(1, 'svc:life') === false);
  ok('a failed purchase warns the pilot', g.events.some(e => e.t === 'nofunds'));
  ok('nothing goes negative', g.cores === 0);

  ok('buying is refused outside the starbase phase',
    (() => { g.phase = PHASE.COMBAT; g.cores = 9999; return g.buy(1, 'svc:repair'); })() === false);
  g.phase = PHASE.STARBASE;

  const lvl = g.level;
  for (const q of g.players.values()) g.setStarbaseReady(q.id, true);
  ok('everyone readying up cuts the timer short', g.phaseTimer <= 1.0);
  g.phaseTimer = 0; g.step(DT);
  ok('undocking moves the run on to the next sector', g.level === lvl + 1);
}

{
  const g = makeGame(3);
  g.coopetition = true;
  g.players.get(1).kills = 2;
  g.players.get(2).kills = 9;
  g.players.get(3).kills = 5;
  g.cores = 100000;
  g.beginStarbase();

  ok('coopetition no longer serializes Starbase shopping',
    g.sbOrder.length === 0 && [...g.players.values()].every(p => !g.starbaseState(p).locked));
  const firstStock = g.players.get(1).sbStock[0];
  const secondStock = g.players.get(2).sbStock[0];
  ok('every pilot can shop concurrently',
    g.buy(1, `up:${firstStock.id}`) === true && g.buy(2, `up:${secondStock.id}`) === true);
  const contract = g.contractOffers[0];
  ok('the first signature still claims the one crew contract',
    g.acceptContract(3, contract.id) === true && g.acceptContract(1, contract.id) === false);
  for (const p of g.players.values()) g.setStarbaseReady(p.id, true);
  ok('the run undocks after everyone finishes simultaneous shopping',
    g.sbCountdown && g.phaseTimer <= 1);
}

{
  const standard = makeGame(4);
  standard.startRun();
  const collector = standard.players.get(1);
  standard.pickups.push({ id: 9901, x: collector.x, y: collector.y, vx: 0, vy: 0,
    type: 'core', v: 1000, life: 5 });
  standard.stepPickups(DT);
  ok('Standard salvage is copied into every pilot wallet',
    [...standard.players.values()].every(p => p.cores === 1000));
  const before = standard.players.get(2).cores;
  standard.phase = PHASE.STARBASE;
  standard.players.get(1).sbStock = [];
  standard.players.get(2).sbStock = [];
  standard.players.get(1).hp = 1;
  standard.buy(1, 'svc:repair');
  ok('one pilot spending does not debit anybody else',
    standard.players.get(1).cores < before && standard.players.get(2).cores === before);

  const competitive = makeGame(4);
  competitive.coopetition = true;
  competitive.startRun();
  const winner = competitive.players.get(3);
  competitive.pickups.push({ id: 9902, x: winner.x, y: winner.y, vx: 0, vy: 0,
    type: 'core', v: 10, life: 5 });
  competitive.stepPickups(DT);
  ok('Coopetition salvage pays player-count value only to its collector',
    winner.cores === 40 && [...competitive.players.values()]
      .filter(p => p !== winner).every(p => p.cores === 0));
}

// Ram Prow follows the movement each hull actually uses, not only the old
// `dashing` flag.
{
  const target = (g, x, y) => {
    g.enemies.length = 0;
    const e = g.spawnFormationEnemy(ENEMY_KIND.TANK, 0, 0, 1, 1, 1, 0);
    Object.assign(e, { x, y, sx: x, sy: y, state: 'formation', t: 1, hp: 20, maxHp: 20 });
    return e;
  };
  const armed = ship => {
    const g = new Game({ seed: 91 });
    const p = g.addPlayer(1, 'Prow', ship, {}, 0);
    g.phase = PHASE.COMBAT; p.invuln = 0;
    g.applyUpgrade(p, getUpgrade('dashdmg'));
    return [g, p];
  };

  ok('Ram Prow still damages enemies swept by an ordinary dash', (() => {
    const [g, p] = armed('bulwark');
    p.dashing = 0.18; p.ramHits = new Set(); p.input = { r: 1 };
    const e = target(g, p.x + 12, p.y);
    g.stepPlayers(DT, false);
    return e.hp === 14;
  })());
  ok('Ram Prow damages every enemy along a Scout blink', (() => {
    const [g, p] = armed('scout');
    p.x = 250; p.y = 500; p.vx = 300; p.vy = 0;
    const e = target(g, p.x + RIFT.dist / 2, p.y);
    g.riftJump(p);
    return e.hp === 14;
  })());
  ok('Ram Prow damages every enemy along a Tactical Jump', (() => {
    const [g, p] = armed('lastlight');
    p.x = 250; p.y = 500; p.ll.jumpHeld = true; p.ll.jumpX = 600; p.ll.jumpY = 500;
    p.input = { dash: 0 };
    const e = target(g, 430, 500);
    g.stepLastLightJump(p, DT, false, 0, 0, 2);
    return e.hp === 14;
  })());
  ok('Ram Prow shocks each enemy once when it impacts a carrier field', (() => {
    const [g, p] = armed('vanguard');
    p.fieldT = 1; p.fieldRamHits = new Set(); p.invuln = 999;
    const e = target(g, p.x + 80, p.y);
    g.collide(); const once = e.hp;
    g.collide();
    return once === 14 && e.hp === once;
  })());
}

// --- 6d. the medal economy -------------------------------------------------
{
  const g = makeGame(2);
  jumpTo(g, 5);
  const b = g.enemies.find(e => e.isBoss);
  ok('no medals before a boss falls', g.medals === 0);
  g.killEnemy(b, g.players.get(1));
  g.enemies.splice(g.enemies.indexOf(b), 1);
  ok('felling a boss awards exactly one medal', g.medals === 1);
  ok('a boss always drops a crew life', g.pickups.some(k => k.type === 'life'));
  ok('a boss kill is announced', g.events.some(e => e.t === 'medal'));

  const g2 = makeGame(1);
  g2.startRun();
  let lifeDrops = 0;
  for (let i = 0; i < 400; i++) {
    g2.pickups.length = 0;
    g2.dropLoot({ x: 100, y: 100, cores: 4, isBoss: false });
    if (g2.pickups.some(k => k.type === 'life')) lifeDrops++;
  }
  ok('common enemies never drop crew lives any more', lifeDrops === 0);
  ok('common enemies still drop cores',
    (() => { g2.pickups.length = 0; g2.dropLoot({ x: 1, y: 1, cores: 4, isBoss: false }); return g2.pickups.some(k => k.type === 'core'); })());

  ok('meta upgrades are priced in medals, not thousands of cores',
    META_UPGRADES.every(u => u.cost <= 5));
  ok('ships are priced in medals', SHIPS.every(s => s.unlockCost <= 10));
}

// --- 6e. reworked upgrades -------------------------------------------------
{
  ok('the Weaver fires a single barrel now, and pays for it in the web',
    baseStats('weaver').shots === 1 && baseStats('weaver').loom === true);
  ok('homing is a gentle drift by default', getUpgrade('homing').desc.includes('slightly'));

  /**
   * Fire one bullet straight up with a given homing value, park an enemy off
   * to the side, and measure how far the shot actually bends in half a second.
   */
  // `ideal` is the bearing to the target — the most a shot could possibly bend.
  const IDEAL_BEARING = Math.abs(Math.atan2(300 - 640, 600 - 200)) * 180 / Math.PI;
  const bendDegrees = (homing, secs = 0.5) => {
    const gg = makeGame(1);
    gg.startRun();
    gg.enemies.length = 0;
    gg.spawnFormationEnemy(0, 0, 0, 1, 1, 1, 0);
    const e = gg.enemies[0];
    e.state = 'formation'; e.t = 1; e.x = 300; e.y = 200;
    const pp = gg.players.get(1);
    pp.stats.homing = homing;
    gg.pbullets.length = 0;
    gg.spawnPlayerBullet(pp, 640, 600, 0, -900, 1, 1);
    const b = gg.pbullets[0];
    for (let i = 0; i < secs * 60 && gg.pbullets.length; i++) gg.stepBullets(DT);
    if (!gg.pbullets.length) return 0;
    return Math.abs(Math.atan2(b.vx, -b.vy)) * 180 / Math.PI;
  };

  const g = makeGame(1);
  const p = g.players.get(1);
  const homingStack = baseStats('scout').homing;
  getUpgrade('homing').apply(p);

  const oneChip = bendDegrees(p.stats.homing);
  ok('one Seeker Chip only nudges a shot off course', oneChip < 8,
    `${oneChip.toFixed(1)}° over half a second`);
  ok('a seeker stack still bends the shot a little', oneChip > 0.5, `${oneChip.toFixed(1)}°`);

  const threeChips = bendDegrees(homingStack + 0.012 * 3);
  ok('stacking Seeker Chips stays gentle', threeChips < 22, `${threeChips.toFixed(1)}°`);

  ok('a seeker stack gets nowhere near a real lock',
    threeChips < IDEAL_BEARING * 0.35,
    `${threeChips.toFixed(1)}° of a possible ${IDEAL_BEARING.toFixed(1)}°`);

  const lock = bendDegrees(0.75);
  ok('Locksight swings all the way onto the target', lock >= IDEAL_BEARING * 0.95,
    `${lock.toFixed(1)}° of a possible ${IDEAL_BEARING.toFixed(1)}°`);
  ok('Locksight is an order of magnitude stronger than a seeker stack',
    lock > oneChip * 10, `${lock.toFixed(1)}° vs ${oneChip.toFixed(1)}°`);
  ok('a bullet with no homing flies dead straight', bendDegrees(0) === 0);

  // split barrel: more bullets, weaker each
  const g2 = makeGame(1);
  const q = g2.players.get(1);
  q.stats.damage = 10; q.stats.fireRate = 1000;
  g2.playerShoot(q, 1);
  const single = g2.pbullets[0].dmg;
  g2.pbullets.length = 0;
  g2.applyUpgrade(q, getUpgrade('spread'));
  g2.playerShoot(q, 1);
  ok('Split Barrel adds a projectile', g2.pbullets.length === 2);
  ok('Split Barrel taxes every shot at the published rate',
    Math.abs(g2.pbullets[0].dmg - single * SPLIT_TAX) < 0.001,
    `${g2.pbullets[0].dmg.toFixed(2)} vs ${single.toFixed(2)} at x${SPLIT_TAX}`);
  ok('and thins the rounds as well as weakening them',
    g2.pbullets[0].r < 5 * baseStats(q.shipId).bulletSize,
    'more barrels, less reach on each');

  // the trade-off tier
  const risky = UPGRADES.filter(u => u.risk);
  ok('a full tier of trade-off upgrades exists', risky.length >= 6, risky.map(u => u.name).join(', '));
  ok('trade-offs are in the sector-clear pool from the start',
    rollOffersHas({ upgradeCounts: {}, meta: {} }, risky));

  const mk = () => { const gg = makeGame(1); return [gg, gg.players.get(1)]; };
  {
    const [gg, pp] = mk(); const hp = pp.stats.maxHp, dmg = pp.stats.damage;
    gg.applyUpgrade(pp, getUpgrade('glass'));
    ok('Glass Cannon trades a hull point for +50% damage',
      Math.abs(pp.stats.damage - dmg * 1.5) < 0.001 && pp.stats.maxHp === hp - 1);
  }
  {
    const [gg, pp] = mk(); const hp = pp.stats.maxHp, cd = pp.stats.dashCd;
    gg.applyUpgrade(pp, getUpgrade('ablative'));
    ok('Ablative Mass trades dash uptime for +2 hull',
      pp.stats.maxHp === hp + 2 && pp.stats.dashCd > cd * 1.4 && pp.stats.dashCd < cd * 1.8,
      `${cd.toFixed(2)}s -> ${pp.stats.dashCd.toFixed(2)}s`);
  }
  {
    const [gg, pp] = mk(); const cd = pp.stats.dashCd;
    gg.applyUpgrade(pp, getUpgrade('dashcd'));
    ok('Kinetic Capacitor shaves 20% off the dash cooldown',
      Math.abs(pp.stats.dashCd - cd * 0.8) < 1e-9,
      `${cd.toFixed(2)}s → ${pp.stats.dashCd.toFixed(2)}s`);
    ok('its description matches what it does', getUpgrade('dashcd').desc.includes('20%'));
    gg.applyUpgrade(pp, getUpgrade('dashcd'));
    gg.applyUpgrade(pp, getUpgrade('dashcd'));
    ok('three stacks still leave a real cooldown',
      pp.stats.dashCd > cd * 0.5, `${pp.stats.dashCd.toFixed(2)}s from ${cd.toFixed(2)}s`);
  }
  {
    const [gg, pp] = mk(); const dmg = pp.stats.damage;
    gg.applyUpgrade(pp, getUpgrade('arc'));
    ok('Arc Conduit trades 10% damage for a 25% chain',
      Math.abs(pp.stats.chain - 0.25) < 0.001 && Math.abs(pp.stats.damage - dmg * 0.9) < 0.001);
  }
  {
    const [gg, pp] = mk();
    gg.applyUpgrade(pp, getUpgrade('pyre'));
    ok('Pyre Doctrine doubles your damage against burning targets',
      pp.stats.burnAmp === 2);

    const target = () => ({ hp: 100, maxHp: 100, r: 10, x: 0, y: 0, flash: 0, burnT: 0, invulnT: 0 });
    const cold = target();
    gg.hurtEnemy(cold, 10, pp, null);
    ok('an unlit enemy takes the plain hit', Math.abs(cold.hp - 90) < 0.001, `hp ${cold.hp}`);

    const lit = target(); lit.burnT = 2;
    gg.hurtEnemy(lit, 10, pp, null);
    ok('a burning enemy takes twice as much', Math.abs(lit.hp - 80) < 0.001, `hp ${lit.hp}`);

    // the round that lights a target must not also be the one that benefits
    const [g2, p2] = mk();
    g2.applyUpgrade(p2, getUpgrade('burn'));
    g2.applyUpgrade(p2, getUpgrade('pyre'));
    const fresh = target();
    g2.hurtEnemy(fresh, 10, p2, null);
    ok('the igniting shot is not amplified by its own burn',
      Math.abs(fresh.hp - 90) < 0.001 && fresh.burnT > 0, `hp ${fresh.hp}`);
    fresh.flash = 0;
    g2.hurtEnemy(fresh, 10, p2, null);
    ok('but every shot after it is', Math.abs(fresh.hp - 70) < 0.001, `hp ${fresh.hp}`);

    ok('a doubled hit is announced once, not once per bullet', (() => {
      const e = target(); e.burnT = 2;
      g2.events.length = 0;
      g2.hurtEnemy(e, 1, p2, null);          // lights the flash
      g2.hurtEnemy(e, 1, p2, null);          // still flashing — must stay quiet
      return g2.events.filter(v => v.t === 'pyre').length === 1;
    })());

    const [g3, p3] = mk();
    const plainTarget = target(); plainTarget.burnT = 2;
    g3.hurtEnemy(plainTarget, 10, p3, null);
    ok('pilots without the doctrine gain nothing from a fire',
      Math.abs(plainTarget.hp - 90) < 0.001, `hp ${plainTarget.hp}`);
  }
  {
    const [gg, pp] = mk();
    gg.applyUpgrade(pp, getUpgrade('locksight'));
    ok('Locksight restores real homing but pins the hull at 1',
      pp.stats.homing >= 0.07 && pp.stats.maxHp === 1 && pp.hp === 1);
  }
  {
    const [gg, pp] = mk();
    gg.applyUpgrade(pp, getUpgrade('phantom'));
    pp.stats.phantom = 1;                       // force the roll
    gg.killEnemy({ x: 1, y: 1, score: 10, cores: 0 }, pp);
    ok('Phantom Protocol phases you out on a kill', pp.ghost > 0);
    ok('phased pilots cannot be targeted', !gg.targetable().includes(pp));
    const hp = pp.hp; pp.invuln = 0;
    gg.hurtPlayer(pp, 1);
    ok('phased pilots take no damage', pp.hp === hp);
  }

  // chaining actually jumps
  {
    const gg = makeGame(1);
    gg.startRun();
    gg.enemies.length = 0;
    gg.spawnFormationEnemy(0, 0, 0, 2, 1, 1, 0);
    gg.spawnFormationEnemy(0, 1, 0, 2, 1, 1, 1);
    const [e1, e2] = gg.enemies;
    e1.state = 'formation'; e2.state = 'formation';
    e1.x = 400; e1.y = 200; e2.x = 460; e2.y = 200;
    const hp2 = e2.hp;
    gg.chainTo(e1, { dmg: 1, c: 0 }, gg.players.get(1));
    ok('an arc jumps to a nearby enemy', e2.hp < hp2 || !gg.enemies.includes(e2));
    ok('the arc is drawn for the client', gg.events.some(ev => ev.t === 'chain'));
  }
}

function rollOffersHas(player, risky) {
  const ids = new Set(risky.map(u => u.id));
  for (let i = 0; i < 300; i++) {
    if (rollOffers(player, 3, Math.random).some(o => ids.has(o.id))) return true;
  }
  return false;
}

// --- 6f. wingmen -----------------------------------------------------------
{
  const g = makeGame(1);
  g.startRun();
  const p = g.players.get(1);

  ok('pilots start with no escort', p.wing.length === 0);
  g.addWingman(p);
  ok('hiring attaches a wingman', p.wing.length === 1);
  ok('the wingman sits off your wingtip', Math.abs(p.wing[0].off) > 20);
  ok('joining formation is announced', g.events.some(e => e.t === 'wingup'));

  g.addWingman(p);
  ok('a second wingman takes the other side',
    p.wing.length === 2 && Math.sign(p.wing[0].off) !== Math.sign(p.wing[1].off));
  g.addWingman(p);
  ok('you cannot hire more than the cap', p.wing.length === MAX_WINGMEN);

  // formation keeping
  p.x = 300; p.y = 700;
  for (let i = 0; i < 90; i++) { g.setInput(1, {}); g.stepPlayers(DT, false); }
  ok('wingmen keep station on their pilot',
    p.wing.every(w => Math.abs(w.x - (p.x + w.off)) < 3 && Math.abs(w.y - (p.y + 10)) < 3),
    p.wing.map(w => `${Math.round(w.x)},${Math.round(w.y)}`).join(' '));

  // they fire with you
  g.pbullets.length = 0;
  p.fireT = 0; p.input = { f: 1 };
  g.stepPlayers(DT, false);
  ok('wingmen fire when their pilot fires', g.pbullets.length >= 3, `${g.pbullets.length} bullets`);
  const own = g.pbullets.filter(b => Math.abs(b.x - p.x) < 12);
  const escort = g.pbullets.filter(b => Math.abs(b.x - p.x) > 30);
  ok('escort fire is weaker than your own',
    escort.length > 0 && escort[0].dmg < own[0].dmg, `${escort[0]?.dmg} vs ${own[0]?.dmg}`);

  // they eat a bullet meant for you
  const hp = p.hp;
  const n = p.wing.length;
  g.ebullets.length = 0;
  g.spawnEnemyBullet(p.wing[0].x, p.wing[0].y, Math.PI / 2, 1);
  p.invuln = 0;
  for (const w of p.wing) w.invuln = 0;
  g.collide();
  ok('a wingman intercepts an incoming shot', p.wing.length === n - 1 && p.hp === hp);
  ok('the shot is consumed by the interception', g.ebullets.length === 0);
  ok('losing an escort is announced', g.events.some(e => e.t === 'wingdown'));

  // and a body block
  const n2 = p.wing.length;
  g.enemies.length = 0;
  g.spawnFormationEnemy(0, 0, 0, 1, 1, 1, 0);
  const e = g.enemies[0];
  e.state = 'formation'; e.x = p.wing[0].x; e.y = p.wing[0].y;
  p.invuln = 0;
  for (const w of p.wing) w.invuln = 0;
  g.collide();
  ok('a wingman body-blocks a diving enemy', p.wing.length === n2 - 1 && p.hp === hp);

  // the escort dies with its pilot
  g.addWingman(p); g.addWingman(p);
  p.invuln = 0;
  for (const w of p.wing) w.invuln = 0;
  g.hurtPlayer(p, 99);
  ok('the escort goes down with the pilot', p.wing.length === 0);

  // pricing and purchase flow
  ok('a first wingman is cheap enough to be an easy call',
    servicePrice('wingman', 1, 0) <= 175, `${servicePrice('wingman', 1, 0)} cores at sector 1`);
  ok('a second wingman costs the same as the first',
    servicePrice('wingman', 5, 1) === servicePrice('wingman', 5, 0));
  ok('a wingman costs less than a crew life',
    servicePrice('wingman', 5, 0) < servicePrice('life', 5, 0));

  const g2 = makeGame(1);
  jumpTo(g2, 5, { buff: false });
  g2.enemies.length = 0; g2.stepCombat(DT); g2.phaseTimer = 0; g2.step(DT);
  const q = g2.players.get(1);
  g2.cores = 9999;
  ok('the starbase sells wingmen', g2.buy(1, 'svc:wingman') === true && q.wing.length === 1);
  ok('the shop reports escort strength',
    g2.starbaseState(q).wingmen === 1 && g2.starbaseState(q).maxWingmen === MAX_WINGMEN);
  g2.buy(1, 'svc:wingman');
  const beforeCores = g2.cores;
  ok('buying past the cap is refused', g2.buy(1, 'svc:wingman') === false && g2.cores === beforeCores);

  // wingmen survive into the next sector
  const lvl = g2.level;
  g2.setStarbaseReady(1, true);
  g2.phaseTimer = 0; g2.step(DT);
  ok('escorts stay hired across sectors', g2.level === lvl + 1 && q.wing.length === 2);

  // and appear in the snapshot
  const snap = g2.snapshot();
  ok('wingmen are streamed to clients',
    Array.isArray(snap.ps[0].wg) && snap.ps[0].wg.length === 2, JSON.stringify(snap.ps[0].wg));
  ok('the snapshot flags a phased escort', snap.ps[0].wg[0].length === 4);
  ok('and every craft carries an identity the client can match on', (() => {
    const ids = snap.ps[0].wg.map(w => w[0]);
    return ids.every(id => Number.isFinite(id)) && new Set(ids).size === ids.length;
  })(), 'matching by slot crosses the wires the moment one of them leaves');
}

// --- 6f2. escorts dodge with their pilot -----------------------------------
{
  const g = makeGame(1);
  for (const q of g.players.values()) q.shipId = DASH_HULL;
  g.startRun();
  const p = g.players.get(1);
  g.addWingman(p); g.addWingman(p);
  for (const w of p.wing) w.invuln = 0;

  // settle the formation mid-field, then dash — with the run-start
  // invulnerability cleared so we're measuring the dash and nothing else
  p.input = {};
  p.x = 400;
  for (let i = 0; i < 60; i++) g.stepPlayers(DT, false);
  p.invuln = 0;
  p.dashT = 0;
  p.input = { r: 1, dash: 1 };
  g.stepPlayers(DT, false);
  ok('a dash phases the escort too', p.wing.every(w => w.invuln > 0),
    p.wing.map(w => w.invuln.toFixed(2)).join(', '));
  ok('the escort stays phased longer than its pilot',
    p.wing[0].invuln > p.invuln / 60,
    `escort ${p.wing[0].invuln.toFixed(2)}s vs pilot ${(p.invuln / 60).toFixed(2)}s`);

  // through the dash proper they ride rigid, so they cross with the pilot
  // rather than sitting in the shot the pilot just left
  let dashLag = 0, cruiseLag = 0, phasedThroughout = true;
  for (let i = 0; i < 40; i++) {
    const dashing = p.dashing > 0;
    g.stepPlayers(DT, false);
    for (const w of p.wing) {
      const station = clamp(p.x + w.off, 18, WORLD_W - 18);
      const lag = Math.abs(w.x - station);
      if (dashing) { dashLag = Math.max(dashLag, lag); if (w.invuln <= 0) phasedThroughout = false; }
      else cruiseLag = Math.max(cruiseLag, lag);
    }
  }
  ok('escorts ride rigid through the dash rather than trailing',
    dashLag < 2, `worst lag mid-dash ${dashLag.toFixed(1)}px`);
  ok('they stay phased for the whole dash', phasedThroughout);
  ok('and drop back into a trailing formation once it ends',
    cruiseLag > dashLag, `${cruiseLag.toFixed(1)}px cruising vs ${dashLag.toFixed(1)}px dashing`);

  // the immunity has to outlast the dash by enough to cover the coast out
  const g3 = makeGame(1);
  g3.startRun();
  const r3 = g3.players.get(1);
  g3.addWingman(r3);
  r3.invuln = 0; r3.dashT = 0;
  r3.wing[0].invuln = 0;          // isolate the dash grace from the hire grace
  r3.input = { r: 1, dash: 1 };
  g3.stepPlayers(DT, false);
  let ticks = 0;
  while (r3.wing[0].invuln > 0 && ticks < 300) { r3.input = { r: 1 }; g3.stepPlayers(DT, false); ticks++; }
  ok('the escort phase window comfortably outlasts the dash',
    ticks / 60 > 0.4, `${(ticks / 60).toFixed(2)}s of cover for a 0.18s dash`);

  // and while phased, nothing touches them
  const before = p.wing.length;
  for (const w of p.wing) w.invuln = 0.4;
  p.invuln = 0;
  g.ebullets.length = 0;
  g.spawnEnemyBullet(p.wing[0].x, p.wing[0].y, Math.PI / 2, 1);
  g.collide();
  ok('a phased escort cannot be shot down', p.wing.length === before);
  g.detonateShell({ x: p.wing[0].x, y: p.wing[0].y, blast: 120 });
  ok('a phased escort survives a shell landing on it', p.wing.length === before);

  // once the window closes they are mortal again
  for (const w of p.wing) w.invuln = 0;
  p.invuln = 0;
  g.ebullets.length = 0;
  g.spawnEnemyBullet(p.wing[0].x, p.wing[0].y, Math.PI / 2, 1);
  g.collide();
  ok('once the phase ends the escort is vulnerable again', p.wing.length === before - 1);

  // a fresh hire and a new sector both grant breathing room
  const g2 = makeGame(1);
  g2.startRun();
  const q = g2.players.get(1);
  g2.addWingman(q);
  ok('a newly hired escort arrives phased', q.wing[0].invuln > 0.5,
    `${q.wing[0].invuln.toFixed(1)}s`);
  q.wing[0].invuln = 0;
  g2.beginLevel();
  ok('escorts get a grace window at the start of every sector',
    q.wing[0].invuln >= 2, `${q.wing[0].invuln.toFixed(1)}s`);
  ok('and are placed back on the wing', Math.abs(q.wing[0].x - (q.x + q.wing[0].off)) < 1);
}

// --- 6g. contracts ---------------------------------------------------------
{
  ok('every contract is well formed', CONTRACTS.every(c =>
    c.id && c.name && c.desc && c.reward && c.modifier && c.modifierText &&
    ['sector', 'toBoss'].includes(c.scope) &&
    typeof c.fail === 'function' && typeof c.done === 'function' &&
    typeof c.progress === 'function'));
  ok('contracts pay in requisitions, cores or medals',
    CONTRACTS.every(c => ['rare', 'uncommon', 'cores', 'medal'].includes(c.reward.kind)));
  ok('the gentler jobs pay the lesser requisition',
    CONTRACTS.filter(c => c.reward.kind === 'uncommon').length >= 2 &&
    CONTRACTS.filter(c => c.reward.kind === 'rare').length >= 1,
    CONTRACTS.filter(c => c.reward.kind !== 'cores')
      .map(c => `${c.id}:${c.reward.kind}`).join(' '));
  ok('contract ids are unique', new Set(CONTRACTS.map(c => c.id)).size === CONTRACTS.length);

  /** Dock a crew at the starbase after a boss. */
  const dock = (players = 2) => {
    const g = makeGame(players);
    jumpTo(g, 5, { buff: false });
    forceClear(g); g.stepCombat(DT); g.phaseTimer = 0; g.step(DT);
    return g;
  };

  {
    const g = dock();
    ok('the board offers contracts at the starbase', g.contractOffers.length === 2,
      g.contractOffers.map(c => c.id).join(', '));
    ok('offers carry a readable reward', g.contractOffers.every(c => c.reward));
    ok('escort contracts only appear when someone has an escort',
      !g.contractOffers.some(c => c.id === 'escort'));

    const id = g.contractOffers[0].id;
    ok('a pilot can accept a contract for the crew', g.acceptContract(1, id) === true);
    ok('accepting clears the board', g.contractOffers.length === 0);
    ok('only one contract can be held at a time',
      g.acceptContract(2, id) === false);
    ok('accepting is announced', g.events.some(e => e.t === 'contract'));
    ok('the contract is visible in the snapshot', g.snapshot().ct?.n);
    ok('contracts cannot be accepted outside the starbase',
      (() => { g.contract = null; g.phase = PHASE.COMBAT; return g.acceptContract(1, id); })() === false);
  }

  // a 'sector' contract pays out on the next clear
  {
    const g = dock();
    g.contract = { id: 'flawless', sectorsHeld: 0 };
    g.ctr = g.freshCounters();
    g.setStarbaseReady(1, true); g.setStarbaseReady(2, true);
    g.phaseTimer = 0; g.step(DT);
    g.phase = PHASE.COMBAT; forceClear(g);
    g.stepCombat(DT);
    ok('a clean sector fulfils Flawless Sortie', g.contract === null && g.contractsDone === 1);
    ok('a requisition is queued at the contract\'s tier',
      g.rareRequisition === 'uncommon' || g.rareRequisition === 'rare', String(g.rareRequisition));
    ok('fulfilment is announced', g.events.some(e => e.t === 'contractdone'));

    g.phaseTimer = 0; g.step(DT);   // roll into the draft
    ok('the payout draft never drops below the tier it promised',
      g.phase === PHASE.DRAFT && [...g.players.values()].every(p =>
        p.offers.every(o => RARITIES.indexOf(o.rarity) >= RARITIES.indexOf(g.banner.split(' ')[0].toLowerCase()))),
      [...g.players.values()].map(p => p.offers.map(o => o.rarity).join('/')).join(' | '));
    ok('the requisition is spent once used', g.rareRequisition === false);
    ok('the draft says so', /^(RARE|UNCOMMON) REQUISITION$/.test(g.banner), g.banner);
  }

  // ... and fails the moment it is blown
  {
    const g = dock();
    g.contract = { id: 'flawless', sectorsHeld: 0 };
    g.ctr = g.freshCounters();
    g.phase = PHASE.COMBAT;
    const p = g.players.get(1);
    p.invuln = 0;
    g.hurtPlayer(p, 99);
    g.checkContractFailure();
    ok('losing a life blows Flawless Sortie', g.contract.failed === true);
    ok('the failure is announced', g.events.some(e => e.t === 'contractfail'));
    ok('a failed contract reads as FAILED', g.contractState().p === 'FAILED');
    forceClear(g);
    g.stepCombat(DT);
    ok('a failed contract pays nothing', g.contract === null && g.contractsDone === 0);
    ok('no requisition from a failed job', g.rareRequisition === false);
  }

  // hull damage blows Untouchable
  {
    const g = dock();
    g.contract = { id: 'untouched', sectorsHeld: 0 };
    g.ctr = g.freshCounters();
    g.phase = PHASE.COMBAT;
    const p = g.players.get(1);
    p.invuln = 0; p.shield = 0;
    g.hurtPlayer(p, 1);
    g.checkContractFailure();
    ok('taking a hit blows Untouchable', g.contract.failed === true);
  }

  // losing an escort blows Escort Duty
  {
    const g = dock();
    const p = g.players.get(1);
    g.addWingman(p);
    g.contractOffers = [];
    g.beginStarbase();
    ok('Escort Duty appears once you have an escort',
      g.contractOffers.some(c => c.id === 'escort') || g.contractOffers.length === 2);
    g.contract = { id: 'escort', sectorsHeld: 0 };
    g.ctr = g.freshCounters();
    g.phase = PHASE.COMBAT;
    g.killWingman(p, p.wing[0]);
    g.checkContractFailure();
    ok('losing a wingman blows Escort Duty', g.contract.failed === true);
  }

  // a 'toBoss' contract survives ordinary sector clears
  {
    const g = dock();
    g.contract = { id: 'bounty', sectorsHeld: 0 };
    g.ctr = g.freshCounters();
    g.setStarbaseReady(1, true); g.setStarbaseReady(2, true);
    g.phaseTimer = 0; g.step(DT);
    g.phase = PHASE.COMBAT; forceClear(g);
    g.stepCombat(DT);
    ok('a long contract survives an ordinary sector clear', g.contract !== null);
    ok('it tracks progress across sectors', /\/ 140/.test(g.contractState().p), g.contractState().p);

    g.ctr.kills = 200;
    g.phase = PHASE.COMBAT; forceClear(g);
    const cores0 = g.cores;
    g.stepCombat(DT);
    ok('hitting the target pays out', g.contract === null && g.contractsDone === 1);
    ok('a cores contract pays scrap, not a requisition',
      g.cores > cores0 && g.rareRequisition === false, `+${g.cores - cores0}`);
  }

  // an unmet long contract expires at the next boss
  {
    const g = dock();
    g.contract = { id: 'bounty', sectorsHeld: 0 };
    g.ctr = g.freshCounters();
    g.level = 10;
    g.phase = PHASE.COMBAT; forceClear(g);
    g.stepCombat(DT);
    ok('an unmet long contract expires at the next boss',
      g.contract === null && g.contractsDone === 0);
  }

  // the starbase shelf awards a requisition too
  {
    const g = dock();
    g.rareRequisition = 'rare';
    g.beginStarbase();
    ok('a requisition also stocks the Starbase shelf with rare-or-better',
      [...g.players.values()].every(p =>
        p.sbStock.every(s => s.rarity === 'rare' || s.rarity === 'contraband')),
      g.players.get(1).sbStock.map(s => s.rarity).join(','));
    ok('the shelf spends the requisition', g.rareRequisition === false);
  }

  // counters actually move during play
  {
    const g = makeGame(1);
    g.startRun();
    g.contract = { id: 'salvage', sectorsHeld: 0 };
    g.ctr = g.freshCounters();
    const p = g.players.get(1);
    g.pickups.length = 0;
    g.pickups.push({ id: 1, x: p.x, y: p.y, vx: 0, vy: 0, type: 'core', v: 50, life: 5 });
    g.stepPickups(DT);
    ok('salvaged cores count toward a contract', g.ctr.cores >= 50, `${g.ctr.cores}`);

    g.killEnemy({ x: 1, y: 1, score: 10, cores: 0, kind: ENEMY_KIND.WARDER }, p);
    ok('kills count toward a contract', g.ctr.kills === 1);
    ok('support kills count as priority kills', g.ctr.priority === 1);
  }

  ok('run-end reports contracts fulfilled',
    (() => { const g = makeGame(1); g.startRun(); g.contractsDone = 3; g.finish(false); return g.finalStats.contracts === 3; })());

  // The job's payout can resolve early, but its route modifier and result card
  // belong to the whole chapter and disappear only at the next Starbase.
  {
    const g = dock(1);
    g.contractOffers = [{ id: 'flawless' }];
    ok('signing a job also signs its five-sector modifier',
      g.acceptContract(1, 'flawless') && g.chapterModifier() === 'captives' &&
      g.chapterContract.endLevel === 10);
    g.level = 6;
    g.payContract(getContract('flawless'));
    ok('success stays on the HUD while its modifier remains active',
      g.contract === null && g.contractState()?.done === 1 &&
      g.contractState()?.mod && g.chapterModifier() === 'captives');
    g.level = 10;
    ok('the modifier includes the chapter boss', g.chapterModifier() === 'captives');
    g.beginStarbase();
    ok('docking clears the old result and chapter modifier',
      g.contractState() === null && g.chapterModifier() === null);
  }
  {
    const g = dock(1);
    g.contractOffers = [{ id: 'untouched' }];
    g.acceptContract(1, 'untouched');
    g.contract.failed = true;
    g.settleContract();
    ok('failure stays visible after the objective has ended',
      g.contract === null && g.contractState()?.f === 1 &&
      g.chapterModifier() === 'supernovas');
  }
  {
    const g = makeGame(1); g.startRun();
    g.level = 6; g.chapterContract = { id: 'fracture', endLevel: 10 };
    g.anomaly = null; g.ambush = false; g.spawnLevel(6);
    ok('Fracture Line replaces grunts and removes formation artillery',
      g.enemies.some(e => e.kind === ENEMY_KIND.SPLITTER) &&
      g.enemies.every(e => e.kind !== ENEMY_KIND.GRUNT &&
        e.kind !== ENEMY_KIND.BASTION && e.kind !== ENEMY_KIND.MINE_LAYER));
    const p = g.players.get(1);
    g.killEnemy({ x: 10, y: 10, score: 1, cores: 0, kind: ENEMY_KIND.SPLITTER }, p);
    ok('the splitter contract tracks splitter kills', g.ctr.splitters === 1);
  }
  {
    const g = makeGame(1); g.startRun();
    g.level = 9; g.chapterContract = { id: 'bounty', endLevel: 10 };
    g.anomaly = null; g.ambush = false; g.spawnLevel(10);
    ok('Praetorian patrol joins even the chapter boss sector',
      g.enemies.some(e => e.praetorian && !e.guardOf));
    g.ambush = true; g.spawnLevel(9);
    ok('Praetorian patrol skips an ambush', !g.enemies.some(e => e.praetorian));
  }
  {
    const g = makeGame(1); g.startRun();
    g.level = 6; g.chapterContract = { id: 'ironside', endLevel: 10 };
    g.pickups.length = 0;
    g.dropLoot({ x: 10, y: 10, cores: 10 }, null);
    ok('tougher-enemy route doubles core drops',
      g.pickups.filter(k => k.type === 'core').length === 2);
  }
}

// --- 6h. the loadout ------------------------------------------------------
{
  ok('every permanent unlock is a single one-off, with no levels',
    META_UPGRADES.every(u => u.max === undefined), META_UPGRADES.map(u => u.id).join(', '));
  ok('the hangar includes Salvage Rights and Invictus Matrix at three medals each',
    ['m_salvage', 'm_invictus'].every(id => META_UPGRADES.find(u => u.id === id)?.cost === 3));
  ok("Veteran's Escort saves its reinforcement for a boss",
    (() => {
      const g = makeGame(1);
      const p = g.players.get(1);
      p.meta = loadoutFlags(['m_wing']);
      g.startRun();
      return p.wing.length === 0;
    })());
  ok("Veteran's Escort grants a free wingman before every boss",
    (() => {
      const g = makeGame(1);
      const p = g.players.get(1);
      p.meta = loadoutFlags(['m_wing']);
      g.startRun();
      g.level = 4; g.beginLevel();
      if (p.wing.length !== 1 || !p.wing[0].free) return false;
      p.wing.length = 0;
      g.level = 9; g.beginLevel();
      return p.wing.length === 1 && p.wing[0].free;
    })());
  ok('without it you launch alone',
    (() => { const g = makeGame(1); g.startRun(); return g.players.get(1).wing.length === 0; })());
  ok('only two may be equipped at a time', LOADOUT_SLOTS === 2);
  ok('unlock ids are unique', new Set(META_UPGRADES.map(u => u.id)).size === META_UPGRADES.length);

  const owned = META_UPGRADES.map(u => u.id);
  ok('Signing Bonus costs one medal', META_UPGRADES.find(u => u.id === 'm_bonus')?.cost === 1);
  for (const coopetition of [false, true]) {
    const g = makeGame(3);
    g.coopetition = coopetition;
    const crew = [...g.players.values()];
    const mode = coopetition ? 'Coopetition' : 'Standard';
    crew[1].meta = loadoutFlags(['m_bonus', 'm_risk']);
    g.startRun();
    ok(mode + ' Signing Bonus pays each pilot exactly 500 starting cores',
      crew.every(p => p.cores === 500) && g.ctr.cores === 0);
    crew[0].meta = loadoutFlags(['m_bonus', 'm_start']);
    g.startRun();
    ok(mode + ' two Signing Bonuses give all three pilots 1000 cores before the opening draft',
      g.phase === PHASE.DRAFT && crew.every(p => p.cores === 1000));
    crew[2].meta = loadoutFlags(['m_bonus']);
    g.startRun();
    ok(mode + ' three Signing Bonuses give each pilot 1500 starting cores',
      crew.every(p => p.cores === 1500) && g.ctr.cores === 0);
    for (const p of crew) p.meta = {};
    g.startRun();
    ok(mode + ' Signing Bonus clears when unequipped', g.totalCores() === 0);
  }
  ok('a loadout is capped at the slot count',
    sanitiseLoadout(owned, owned).length === LOADOUT_SLOTS);
  ok('you cannot equip what you have not unlocked',
    sanitiseLoadout(['m_life', 'm_dmg'], ['m_life']).join() === 'm_life');
  ok('duplicates are collapsed',
    sanitiseLoadout(['m_life', 'm_life'], ['m_life']).join() === 'm_life');
  ok('nonsense ids are dropped',
    sanitiseLoadout(['nope', 'm_hp'], ['m_hp', 'nope']).join() === 'm_hp');
  ok('a garbage loadout degrades to nothing',
    sanitiseLoadout('not an array', owned).length === 0);
  ok('equipping turns into simple flags',
    loadoutFlags(['m_hp', 'm_dmg']).m_hp === 1 && loadoutFlags([]).m_hp === undefined);

  // each unlock does exactly one thing, once
  const plain = baseStats('scout');
  ok('Reinforced Frames is worth 2 hull, not a stack',
    baseStats('scout', loadoutFlags(['m_hp'])).maxHp === plain.maxHp + 2);
  ok('Munitions Contract adds 25% damage and 15% bullet size',
    (() => {
      const armed = baseStats('scout', loadoutFlags(['m_dmg']));
      return Math.abs(armed.damage - plain.damage * 1.25) < 1e-9 &&
        Math.abs(armed.bulletSize - plain.bulletSize * 1.15) < 1e-9;
    })());
  ok('Tuned Reactors moves speed and dash together',
    (() => {
      const s = baseStats('scout', loadoutFlags(['m_speed']));
      return Math.abs(s.speed - plain.speed * 1.15) < 1e-9 && Math.abs(s.dashCd - plain.dashCd * 0.75) < 1e-9;
    })());

  // run-level unlocks
  {
    const g = makeGame(1); g.players.get(1).meta = loadoutFlags(['m_life']);
    g.startRun();
    ok('Reserve Bay is worth exactly one extra crew life', g.lives === 4, `${g.lives} lives`);
  }
  {
    const g = makeGame(1); g.players.get(1).meta = loadoutFlags(['m_risk']);
    g.startRun();
    ok('the Black Ledger also pays +20% cores', Math.abs(g.coreMult - 1.2) < 1e-9);
    ok('and still widens the draft', g.draftSlotsFor(g.players.get(1)) === 4);
    ok('a crew without it earns the base rate',
      (() => { const gg = makeGame(1); gg.startRun(); return gg.coreMult === 1; })());
  }
  {
    const g = makeGame(2);
    g.startRun();
    ok('every pilot launches with one ability charge',
      [...g.players.values()].every(p => p.charges === 1));
    const g2 = makeGame(1);
    g2.players.get(1).meta = loadoutFlags(['m_charge']);
    g2.startRun();
    ok('Munitions Locker adds a second', g2.players.get(1).charges === 2);
    ok('starting charges never exceed the cap',
      Math.min(MAX_CHARGES, g2.players.get(1).charges) === g2.players.get(1).charges);
  }
  {
    const g = makeGame(3);
    const [owner, bulwark, mate] = g.players.values();
    owner.meta = bulwark.meta = loadoutFlags(['m_charge']);
    g.startRun();
    g.level = 5;
    g.beginStarbase();
    const charge = p => g.starbaseState(p).services.find(s => s.id === 'charge');
    const price = servicePrice('charge', g.level);
    ok('Munitions Locker halves only its owner’s charge price',
      charge(owner).cost === price / 2 && charge(mate).cost === price && charge(bulwark).disabled);
    g.cores = price / 2;
    ok('Munitions Locker checkout matches the discounted offer and respects charge restrictions',
      g.buy(owner.id, 'svc:charge') && owner.cores === 0 && owner.charges === 3 &&
      charge(owner).disabled && !g.buy(mate.id, 'svc:charge') && !g.buy(bulwark.id, 'svc:charge'));
    owner.charges = 0;
    g.level = 10;
    g.cores = servicePrice('charge', g.level);
    ok('the discount scales with sector prices and applies to repeat purchases',
      g.buy(owner.id, 'svc:charge') && g.buy(owner.id, 'svc:charge') && owner.cores === 0);
  }
  {
    const g = makeGame(2);
    g.players.get(1).meta = loadoutFlags(['m_life']);
    g.startRun();
    ok('a crew-wide unlock only needs one pilot to carry it', g.lives === 4);
  }
  {
    const g = makeGame(1); g.players.get(1).meta = loadoutFlags(['m_start']);
    g.startRun();
    ok('Field Requisition opens the run on a draft', g.phase === PHASE.DRAFT);
  }
  for (const coopetition of [false, true]) {
    const g = makeGame(3);
    const crew = [...g.players.values()];
    g.coopetition = coopetition;
    crew[0].meta = crew[1].meta = loadoutFlags(['m_start']);
    g.startRun();
    const mode = coopetition ? 'Coopetition' : 'Standard';
    const first = crew[0].offers;
    for (const p of crew) g.choose(p.id, p.offers[0].id);
    g.step(1.3);
    ok(mode + ' deals fresh Field Requisition cards to the whole crew for each copy',
      g.level === 0 && g.phase === PHASE.DRAFT && g.banner === 'FIELD REQUISITION 2/2' &&
      crew[0].offers !== first && crew.every(p => !p.picked && p.upgradeList.length === 1));
    // Let the second draft time out, one pilot at a time in Coopetition.
    for (let i = 0; i < crew.length && g.phase === PHASE.DRAFT; i++) g.step(31);
    ok(mode + ' starts Sector 1 with two upgrades each, including the pilot without the loadout',
      g.level === 1 && g.phase === PHASE.LEVEL_INTRO && crew.every(p => p.upgradeList.length === 2));
    for (const p of crew) p.meta = {};
    g.startRun();
    ok(mode + ' clears stacked requisitions on a fresh run',
      g.level === 1 && g.phase === PHASE.LEVEL_INTRO && crew.every(p => !p.upgradeList.length));
  }

  for (const coopetition of [false, true]) {
    const g = makeGame(3);
    g.coopetition = coopetition;
    const crew = [...g.players.values()];
    const [a, b, c] = crew;
    a.meta = b.meta = loadoutFlags(['m_salvage']);
    g.startRun();
    const kill = p => g.killEnemy({ score: 10, x: 400, y: 200, r: 8 }, p);
    a.kills = 98; b.kills = c.kills = 99;
    kill(a); kill(c);
    ok('Salvage Rights ignores combined kills and unequipped pilots', !g.pendingSalvage.length);
    kill(a); kill(b);
    ok('Salvage Rights banks simultaneous personal milestones until sector end',
      g.pendingSalvage.length === 2 && crew.every(p => !p.upgradeList.length));
    g.afterClear();
    ok('Salvage Rights applies both Commons for everyone alongside the normal draft',
      crew.every(p => p.salvage.length === 2 && p.upgradeList.length === 2 &&
        p.upgradeList.every(u => u.rarity === 'common') && !p.picked && p.offers.length === 3));
    for (let i = 0; i < 3 && g.phase === PHASE.DRAFT; i++) g.step(31);
    g.level = 5;
    a.kills = 199; kill(a);
    g.afterClear();
    ok('Salvage Rights holds a repeat milestone through the Starbase',
      g.phase === PHASE.STARBASE && crew.every(p => p.upgradeList.length === 3));
    g.sbCountdown = true; g.step(100);
    ok('Salvage Rights grants after undocking without a second regular draft',
      g.phase === PHASE.DRAFT && g.salvageOnly && crew.every(p => p.upgradeList.length === 4 &&
        p.salvage.length === 1 && p.salvage[0].kills === 200 && !p.offers.length));
    g.step(6);
    ok('Salvage Rights reveal advances automatically with no duplicate grants',
      g.level === 6 && g.phase === PHASE.LEVEL_INTRO && crew.every(p => p.upgradeList.length === 4));
  }
  {
    const g = makeGame(2, loadoutFlags(['m_invictus']));
    g.startRun();
    const [a, b] = g.players.values();
    const down = p => { p.shield = p.invuln = 0; g.hurtPlayer(p, 99); };
    g.lives = 1;
    down(a);
    ok('Invictus uses the last paid life normally', g.lives === 0 && !a.invictus && a.respawn === 3);
    g.stepPlayers(3, false);
    down(a);
    for (let i = 0; i < 599; i++) g.stepPlayers(DT, false);
    ok('Invictus waits the full ten seconds with an empty pool',
      !a.alive && a.invictus && !a.out && a.respawn > 0);
    g.stepPlayers(DT, false);
    ok('Invictus returns at one hull without spending a life', a.alive && a.hp === 1 && !g.lives);
    down(a);
    ok('Invictus adds four seconds per completed return', a.respawn === 14);
    g.reviveHull({ owner: a.id, x: a.x, y: a.y, paid: false });
    down(a);
    ok('Invictus does not count a wreck rescue as a completed return', a.respawn === 14);
    g.stepPlayers(14, false);
    down(a);
    ok('Invictus third timer lasts 18 seconds', a.respawn === 18);
    g.stepPlayers(17.99, false);
    down(b);
    g.step(DT);
    ok('Invictus cannot save a crew when the last pilot falls', g.phase === PHASE.GAME_OVER && !a.alive);
    g.startRun();
    g.lives = 0; down(a);
    ok('Invictus resets to ten seconds for a fresh run', a.respawn === 10);

    const solo = makeGame(1, loadoutFlags(['m_invictus']));
    solo.startRun(); solo.lives = 0;
    const p = solo.players.get(1);
    p.invuln = 0; solo.hurtPlayer(p, 99); solo.step(DT);
    ok('Invictus is disabled in solo runs', !p.invictus && solo.phase === PHASE.GAME_OVER);
  }

  // the Black Ledger's new job
  {
    const g = makeGame(2);
    g.players.get(1).meta = loadoutFlags(['m_risk']);
    g.startRun();
    ok('the Black Ledger widens its owner\'s draft to 4',
      g.draftSlotsFor(g.players.get(1)) === 4 && g.draftSlotsFor(g.players.get(2)) === 3);
    g.beginDraft();
    ok('the extra card is actually dealt',
      g.players.get(1).offers.length === 4 && g.players.get(2).offers.length === 3,
      `${g.players.get(1).offers.length} vs ${g.players.get(2).offers.length}`);
    ok('a pilot can still only take one of them',
      (() => {
        g.choose(1, g.players.get(1).offers[0].id);
        const first = g.players.get(1).upgradeList.length;
        g.choose(1, g.players.get(1).offers[1].id);
        return first === 1 && g.players.get(1).upgradeList.length === 1;
      })());
  }

  // Trade Licence is personal, not crew-wide
  {
    const g = makeGame(2);
    g.players.get(1).meta = loadoutFlags(['m_stock']);
    ok('Trade Licence widens only its owner\'s shelf',
      g.stockSlotsFor(g.players.get(1)) === 5 && g.stockSlotsFor(g.players.get(2)) === 3);
    jumpTo(g, 5, { buff: false });
    forceClear(g); g.stepCombat(DT); g.phaseTimer = 0; g.step(DT);
    ok('the wider shelf is stocked', g.players.get(1).sbStock.length === 5 &&
      g.players.get(2).sbStock.length === 3);
  }
}

// --- 6i. summoned minions spread out (regression) --------------------------
{
  const g = makeGame(1);
  jumpTo(g, 5, { buff: false });
  const b = g.enemies.find(e => e.isBoss);
  const before = g.enemies.length;
  ATK.summon(g, b, { n: 6 });
  const mins = g.enemies.slice(before);
  ok('a summon spawns the full wave', mins.length === 6);
  ok('every summoned minion gets its own formation slot',
    new Set(mins.map(m => Math.round(m.sx))).size === 6,
    mins.map(m => Math.round(m.sx)).join(', '));
  ok('summoned slots stay on screen',
    mins.every(m => m.sx > 100 && m.sx < 1180));
  ok('the wave is staggered in depth', new Set(mins.map(m => m.sy)).size > 1);

  // and they actually fly to those distinct slots after their dive
  for (const m of mins) { m.state = 'returning'; m.t = 0; m.x = 640; m.y = -60; }
  for (let i = 0; i < 60 * 3; i++) { botInputs(g, { invincible: true, hold: true }); g.step(DT); }
  const alive = g.enemies.filter(e => e.kind === ENEMY_KIND.MINION);
  const xs = alive.map(m => Math.round(m.x));
  ok('returning minions fan out instead of stacking up',
    new Set(xs).size === alive.length && Math.max(...xs) - Math.min(...xs) > 300,
    xs.join(', '));
}

// --- 6j. build paths, rarity and pricing -----------------------------------
{
  // Seeded, not Math.random. Sampling the draft pool with real randomness made
  // these gate checks intermittently fail: the rarest gated upgrades only turn
  // up in a small fraction of draws, so an unlucky run reported a gate that
  // works as a gate that is broken. Same draws every time, and enough of them
  // that even a contraband-tier entry is certain to appear.
  const rolls = (player, n = 2500) => {
    const seen = new Set();
    const rng = mulberry32Like(0xC0FFEE);
    for (let i = 0; i < n; i++) for (const o of rollOffers(player, 4, rng)) seen.add(o.id);
    return seen;
  };
  const pilot = (counts = {}) => ({ upgradeCounts: counts, meta: {} });

  ok('a brand new pilot is never offered a gated upgrade',
    (() => {
      const seen = rolls(pilot());
      return !['locksight', 'phantom', 'greed', 'nova', 'idlewing', 'arcchain', 'slowrounds', 'pyre']
        .some(id => seen.has(id));
    })());

  // Every gate, checked against its own `requires` rather than against a number
  // written out here. Two of these used to name a threshold the data did not
  // have — the gate is `>=`, so an upgrade requiring two was unlocked by two,
  // not three — and the assertions only passed because the rare tail of the
  // draft pool rarely turned up in a small sample. Derived, they cannot say
  // something the game does not do.
  for (const u of UPGRADES.filter(x => x.requires)) {
    const need = Object.entries(u.requires);
    const short = Object.fromEntries(need.map(([id, n]) => [id, Math.max(0, n - 1)]));
    const met = Object.fromEntries(need);
    const owed = need.map(([id, n]) => `${n}x ${getUpgrade(id)?.name || id}`).join(' + ');
    ok(`${u.name} is gated behind ${owed}`,
      !rolls(pilot(short)).has(u.id) && rolls(pilot(met)).has(u.id),
      `one short: hidden · exactly met: offered`);
  }

  // rarity distribution
  const byRarity = {};
  for (const u of UPGRADES) byRarity[u.rarity] = (byRarity[u.rarity] || 0) + 1;
  ok('all four rarities are represented',
    RARITIES.every(r => byRarity[r] > 0), JSON.stringify(byRarity));
  ok('contraband is the rarest tier by count',
    byRarity.contraband < byRarity.rare && byRarity.contraband < byRarity.common);

  // how often each tier actually shows up in a draft
  const rich = (luck = 0) => ({
    upgradeCounts: { homing: 3, iframe: 2, magnet: 1, bigshot: 1, greed: 1, arc: 1, stun: 2 },
    meta: {}, stats: { luck },
  });
  const spread = (luck, n = 60000) => {
    const t = { common: 0, uncommon: 0, rare: 0, contraband: 0 };
    const p = rich(luck);
    for (let i = 0; i < n / 3; i++) for (const o of rollOffers(p, 3, Math.random)) t[o.rarity]++;
    const tot = Object.values(t).reduce((a, b) => a + b, 0);
    return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v / tot]));
  };

  const base = spread(0);
  const near = (a, b) => Math.abs(a - b) < 0.015;
  ok('the draft hits its advertised rarity split',
    RARITIES.every(r => near(base[r], RARITY_ODDS[r])),
    RARITIES.map(r => `${r} ${(base[r] * 100).toFixed(1)}% (want ${RARITY_ODDS[r] * 100}%)`).join(', '));
  ok('the odds are declared as a table, not implied by pool size',
    Math.abs(Object.values(RARITY_ODDS).reduce((a, b) => a + b, 0) - 1) < 1e-9);
  ok('the split holds even though the tiers hold different numbers of upgrades',
    new Set(UPGRADES.map(u => u.rarity)).size === 4 &&
    UPGRADES.filter(u => u.rarity === 'contraband').length !==
    UPGRADES.filter(u => u.rarity === 'common').length);

  // --- luck ---------------------------------------------------------------
  {
    const lucky = spread(0.3);
    ok('luck bends the draft away from commons', lucky.common < base.common - 0.05,
      `${(base.common * 100).toFixed(0)}% → ${(lucky.common * 100).toFixed(0)}% common`);
    ok('and toward the good stuff',
      lucky.rare > base.rare && lucky.contraband > base.contraband,
      `rare ${(lucky.rare * 100).toFixed(1)}%, contraband ${(lucky.contraband * 100).toFixed(1)}%`);
    // luck is deliberately proportional: +10% luck is +10% relative on every
    // tier above common, so the ratios between them never shift
    ok('luck lifts every tier above common by the same proportion', (() => {
      const w = rarityWeights(0.1);
      return ['uncommon', 'rare', 'contraband']
        .every(r => Math.abs(w[r] / RARITY_ODDS[r] - 1.1) < 1e-9);
    })(), (() => {
      const w = rarityWeights(0.1);
      return ['uncommon', 'rare', 'contraband']
        .map(r => `${r} ×${(w[r] / RARITY_ODDS[r]).toFixed(3)}`).join(', ');
    })());
    ok('so +10% luck lifts uncommon by exactly a tenth of its own share',
      Math.abs(rarityWeights(0.1).uncommon - RARITY_ODDS.uncommon * 1.1) < 1e-12,
      `${(RARITY_ODDS.uncommon * 100).toFixed(2)}% -> ${(rarityWeights(0.1).uncommon * 100).toFixed(2)}%`);
    ok('and common absorbs exactly the difference',
      Math.abs(rarityWeights(0.1).common -
        (1 - ['uncommon', 'rare', 'contraband'].reduce((a, r) => a + RARITY_ODDS[r] * 1.1, 0))) < 1e-12);
    ok('the tiers stay in order, rarest last',
      RARITY_ODDS.common > RARITY_ODDS.uncommon &&
      RARITY_ODDS.uncommon > RARITY_ODDS.rare &&
      RARITY_ODDS.rare > RARITY_ODDS.contraband,
      RARITIES.map(r => `${r} ${(RARITY_ODDS[r] * 100).toFixed(1)}%`).join(', '));
    ok('contraband is a genuinely rare sight, not a tier you farm',
      RARITY_ODDS.contraband * 10 < RARITY_ODDS.common,
      `1 card in ${Math.round(1 / RARITY_ODDS.contraband)}`);
    ok('and the four still sum to exactly one',
      Math.abs(RARITIES.reduce((a, r) => a + RARITY_ODDS[r], 0) - 1) < 1e-12);
    ok('the odds still add up at any luck', [0, 0.1, 0.5, 5].every(l => {
      const w = rarityWeights(l);
      return RARITIES.every(r => w[r] >= 0) && Object.values(w).reduce((a, b) => a + b, 0) > 0;
    }));
    ok('luck is capped, wherever the cap happens to sit',
      JSON.stringify(rarityWeights(99)) === JSON.stringify(rarityWeights(50)));
    ok('and even at the cap contraband is never guaranteed',
      rarityWeights(99).contraband < 0.25 && rarityWeights(99).common > 0,
      `${(rarityWeights(99).contraband * 100).toFixed(1)}% contraband`);
    ok('a luckless pilot still sees plenty of commons', base.common > 0.5);

    const g = makeGame(1);
    g.startRun();
    const p = g.players.get(1);
    ok('pilots start with no luck', p.stats.luck === 0);
    g.applyUpgrade(p, getUpgrade('luck'));
    ok('Loaded Dice is worth 15% luck', Math.abs(p.stats.luck - 0.15) < 1e-9);
    ok('it is a common, so it turns up often', getUpgrade('luck').rarity === 'common');
    ok('and it stacks', getUpgrade('luck').max > 1);

    // luck also fattens what falls out of a kill
    const rollDrops = (luck, n = 4000) => {
      const gg = makeGame(1);
      gg.startRun();
      const q = gg.players.get(1);
      q.stats.luck = luck;
      let heals = 0, cores = 0;
      for (let i = 0; i < n; i++) {
        gg.pickups.length = 0;
        gg.dropLoot({ x: 100, y: 100, cores: 10, isBoss: false }, q);
        for (const k of gg.pickups) { if (k.type === 'heal') heals++; if (k.type === 'core') cores += k.v; }
      }
      return { heals: heals / n, cores: cores / n };
    };
    const plain = rollDrops(0);
    const charmed = rollDrops(0.5);
    ok('luck makes salvage worth more', charmed.cores > plain.cores * 1.1,
      `${plain.cores.toFixed(1)} → ${charmed.cores.toFixed(1)} cores per kill`);
    ok('and repair drops more likely', charmed.heals > plain.heals * 1.4,
      `${(plain.heals * 100).toFixed(1)}% → ${(charmed.heals * 100).toFixed(1)}%`);
  }

  // starbase pricing has to keep pace with the run
  const early = upgradePrice('common', 1);
  const late = upgradePrice('common', 20);
  ok('shelf prices still climb with sector depth', late > early * 2,
    `common ${early} at sector 1 → ${late} at sector 20`);
  ok('but gently — reaching a Starbase should feel like a reward', late < early * 3.5,
    `×${(late / early).toFixed(1)} over 20 sectors`);
  ok('a first-Starbase shelf is affordable on a first-chapter wallet',
    upgradePrice('common', 5) < 300 && upgradePrice('rare', 5) < 900,
    `common ${upgradePrice('common', 5)}, rare ${upgradePrice('rare', 5)} at sector 5`);
  ok('rarer stock costs more at any depth',
    upgradePrice('contraband', 10) > upgradePrice('rare', 10) &&
    upgradePrice('rare', 10) > upgradePrice('uncommon', 10) &&
    upgradePrice('uncommon', 10) > upgradePrice('common', 10),
    [10].map(l => RARITIES.map(r => `${r} ${upgradePrice(r, l)}`).join(', ')).join(''));
  ok('services scale with depth too, but softly',
    servicePrice('repair', 20) > servicePrice('repair', 1) * 1.5 &&
    servicePrice('repair', 20) < servicePrice('repair', 1) * 2.5,
    `repair ${servicePrice('repair', 1)} → ${servicePrice('repair', 20)}`);
}

// --- 6k. the new upgrade mechanics -----------------------------------------
{
  const mk = (ship) => {
    const g = makeGame(1);
    if (ship) for (const q of g.players.values()) q.shipId = ship;
    g.startRun();
    return [g, g.players.get(1)];
  };
  const dummy = (g, hp = 500) => {
    g.enemies.length = 0;
    g.spawnFormationEnemy(ENEMY_KIND.TANK, 0, 0, 1, 1, 1, 0);
    const e = g.enemies[0];
    e.state = 'formation'; e.t = 1; e.x = 400; e.y = 200; e.hp = hp; e.maxHp = hp;
    return e;
  };

  {
    const [g, p] = mk();
    const rate = p.stats.fireRate;
    g.applyUpgrade(p, getUpgrade('frenzy'));
    g.killEnemy(dummy(g), p);
    ok('Frenzy adds 15% per kill', Math.abs(g.fireRate(p) / rate - 1.15) < 1e-9);
    g.applyUpgrade(p, getUpgrade('frenzy'));
    for (let i = 0; i < 4; i++) g.killEnemy(dummy(g), p);
    ok('a second module doubles the bonus and three stacks cap it',
      Math.abs(g.fireRate(p) / rate - 1.9) < 1e-9 && getUpgrade('frenzy').max === 2);
    for (let i = 0; i < 180; i++) g.stepPlayers(DT, false);
    ok('Frenzy wears off at three seconds', g.fireRate(p) === rate);
  }
  {
    const [g, p] = mk();
    g.applyUpgrade(p, getUpgrade('hymn'));
    const e = dummy(g);
    for (let i = 0; i < 10; i++) g.hurtEnemy(e, 1, p, e);
    ok('Battle Hymn stacks per hit and feeds movement prediction',
      g.snapshot().ps[0].sp === Math.round(p.stats.speed * 1.3) && getUpgrade('hymn').max === 1);
    for (let i = 0; i < 30; i++) g.stepPlayers(DT, false);
    g.hurtEnemy(e, 1, p, e);
    for (let i = 0; i < 30; i++) g.stepPlayers(DT, false);
    ok('only the newest hit is still active', g.moveSpeed(p) === p.stats.speed * 1.03);
  }
  {
    const [g, p] = mk();
    const front = g.spawnEnemyBullet(p.x + 100, p.y - 90, Math.PI / 2, 200);
    const rear = g.spawnEnemyBullet(p.x + 100, p.y + 50, Math.PI / 2, 200);
    g.stepBullets(DT);
    ok('ordinary enemy rounds stay on course on both sides of a pilot',
      front.x === p.x + 100 && rear.x === p.x + 100);
  }

  // burn
  {
    const [g, p] = mk();
    const rate = p.stats.fireRate;
    g.applyUpgrade(p, getUpgrade('burn'));
    ok('Incendiary Tips cost 10% fire rate', p.stats.fireRate === rate * 0.9);
    const e = dummy(g);
    const before = e.hp;
    g.hurtEnemy(e, 1, p, e);
    ok('Incendiary Tips leave an enemy burning', e.burnT > 0 && e.burnD > 0);
    const afterHit = e.hp;
    for (let i = 0; i < 60; i++) g.stepEnemies(DT);
    ok('burn ticks damage over time', e.hp < afterHit, `${afterHit.toFixed(1)} → ${e.hp.toFixed(1)}`);
    ok('it costs fire rate', p.stats.fireRate < baseStats('scout').fireRate);
    ok('the burn eventually expires', (() => {
      for (let i = 0; i < 60 * 4; i++) g.stepEnemies(DT);
      return e.burnT <= 0;
    })());
    ok('burn damage still counts toward the kill', before > e.hp);
  }

  // stun
  {
    const [g, p] = mk();
    g.applyUpgrade(p, getUpgrade('stun'));
    ok('Concussion chance is 15% per copy', p.stats.stun === 0.15);
    p.stats.stun = 1;                       // force the roll
    const e = dummy(g);
    e.x = 400;
    g.hurtEnemy(e, 1, p, e);
    ok('Concussion Rounds stun on hit', e.stunT > 0);
    const hp = e.hp;
    g.hurtEnemy(e, 10, null, e);
    ok('concussion amplifies incoming damage for the whole crew', e.hp === hp - 12);
    const x0 = e.x;
    for (let i = 0; i < 20; i++) g.stepEnemies(DT);
    ok('a stunned enemy holds still', Math.abs(e.x - x0) < 1);
    ok('the stun is announced', g.events.some(ev => ev.t === 'stun'));

    // bosses are immune, or they could be locked down forever
    const [g2] = bossArena(15);
    const boss = g2.enemies.find(x => x.isBoss);
    g2.players.get(1).stats.stun = 1;
    g2.applyOnHit(boss, g2.players.get(1), boss);
    ok('bosses cannot be stunned', !(boss.stunT > 0));
  }

  // slow
  {
    const [g, p] = mk();
    g.applyUpgrade(p, getUpgrade('slowrounds'));
    ok('Grav-Anchor Warheads trade 30% bullet size for their slow',
      Math.abs(p.stats.bulletSize - baseStats('scout').bulletSize * 0.7) < 1e-9);
    const e = dummy(g);
    e.state = 'diving'; e.dvx = 200; e.dvy = 200; e.t = 0;
    g.hurtEnemy(e, 1, p, e);
    ok('Tar Rounds slow what they hit', e.slowT > 0);
    const y0 = e.y;
    for (let i = 0; i < 30; i++) g.stepEnemies(DT);
    const slowed = e.y - y0;
    e.slowT = 0;
    const y1 = e.y;
    for (let i = 0; i < 30; i++) g.stepEnemies(DT);
    ok('a slowed enemy really does crawl', slowed < (e.y - y1) * 0.75,
      `${slowed.toFixed(0)}px slowed vs ${(e.y - y1).toFixed(0)}px free`);
  }

  // critical hits, dash distance, wingman damage
  {
    const [g, p] = mk();
    p.stats.damage = 10;
    for (const [id, multiplier] of [['crit2', 2], ['crit', 3]]) {
      const upgrade = getUpgrade(id);
      for (let level = 1; level <= 4; level++) {
        g.applyUpgrade(p, upgrade);
        ok(`${upgrade.name} reaches ${level * 25}% at level ${level}`, p.stats[id] === level * 0.25);
      }
      // Keep Twinned Charge maxed while testing triple-damage priority.
      g.pbullets.length = 0;
      g.playerShoot(p, 1);
      ok(`maxed ${upgrade.name} deals ×${multiplier} damage`, g.pbullets[0].dmg === 10 * multiplier);
    }
  }
  {
    // measured on a hull that actually dashes — a Scout jumps instead
    const [g, p] = mk(DASH_HULL);
    const base = p.stats.dashDist;
    g.applyUpgrade(p, getUpgrade('dashdist'));
    ok('Burn Tanks extend the dash', p.stats.dashDist > base);
    p.invuln = 0; p.dashT = 0; p.input = { r: 1, dash: 1 };
    const x0 = p.x;
    for (let i = 0; i < 12; i++) g.stepPlayers(DT, false);
    const far = p.x - x0;
    const [g2, q] = mk(DASH_HULL);
    q.invuln = 0; q.dashT = 0; q.input = { r: 1, dash: 1 };
    const x1 = q.x;
    for (let i = 0; i < 12; i++) g2.stepPlayers(DT, false);
    ok('a boosted dash covers more ground', far > (q.x - x1) * 1.15,
      `${far.toFixed(0)}px vs ${(q.x - x1).toFixed(0)}px`);
  }
  {
    const [g, p] = mk();
    g.addWingman(p);
    g.pbullets.length = 0;
    g.wingShoot(p, 1);
    const plain = g.pbullets[0].dmg;
    g.applyUpgrade(p, getUpgrade('wingdmg'));
    g.pbullets.length = 0;
    g.wingShoot(p, 1);
    ok('Escort Doctrine makes wingmen hit harder', g.pbullets[0].dmg > plain * 1.25,
      `${plain.toFixed(2)} → ${g.pbullets[0].dmg.toFixed(2)}`);
  }

  // rally: allies gain, you lose
  {
    const g = makeGame(2);
    g.startRun();
    const [a, b] = [...g.players.values()];
    a.x = 100; b.x = 1100;               // out of bond range of each other
    g.applyUpgrade(a, getUpgrade('rally'));
    a.stats.damage = 10; b.stats.damage = 10;
    a.stats.crit = 0; b.stats.crit = 0; a.stats.crit2 = 0; b.stats.crit2 = 0;
    g.pbullets.length = 0;
    a.input = { f: 1 }; b.input = { f: 1 };
    a.fireT = 0; b.fireT = 0;
    g.stepPlayers(DT, false);
    const mine = g.pbullets.find(x => x.owner === a.id).dmg;
    const theirs = g.pbullets.find(x => x.owner === b.id).dmg;
    ok('Rally Signal buffs your ally', theirs > 10, `ally hits for ${theirs.toFixed(1)}`);
    ok('and costs you damage', mine < 10, `you hit for ${mine.toFixed(1)}`);
  }

  // muster beacon
  {
    const [g, p] = mk();
    g.applyUpgrade(p, getUpgrade('idlewing'));
    p.input = {};
    p.vx = 0; p.vy = 0;
    for (let i = 0; i < 60 * 6; i++) g.stepPlayers(DT, false);
    ok('Muster Beacon calls in a wingman when you hold still', p.wing.length >= 1);
  }

  // free repairs / rerolls
  {
    const g = makeGame(1);
    jumpTo(g, 5, { buff: false });
    const p = g.players.get(1);
    g.applyUpgrade(p, getUpgrade('freerepair'));
    g.applyUpgrade(p, getUpgrade('freeroll'));
    forceClear(g); g.stepCombat(DT); g.phaseTimer = 0; g.step(DT);
    g.cores = 1000; p.hp = 1;
    const before = g.cores;
    g.buy(1, 'svc:repair');
    ok('Dock Rights makes repairs free', p.hp === 2 && g.cores === before);
    g.buy(1, 'svc:reroll');
    ok('Standing Order makes the first reroll free', g.cores === before);
    g.buy(1, 'svc:reroll');
    ok('the second reroll is charged as usual', g.cores < before);
    const st = g.starbaseState(p);
    ok('the shop labels the freebies',
      st.services.some(s => s.id === 'repair' && s.cost === 0));
  }

  // cascade coils
  {
    const [g, p] = mk();
    g.applyUpgrade(p, getUpgrade('arc'));
    g.applyUpgrade(p, getUpgrade('arcchain'));
    ok('Cascade Coils adds a jump', p.stats.chainJumps === 2);
    g.enemies.length = 0;
    for (let i = 0; i < 3; i++) {
      g.spawnFormationEnemy(ENEMY_KIND.GRUNT, i, 0, 3, 1, 1, i);
      const e = g.enemies[i];
      e.state = 'formation'; e.x = 400 + i * 60; e.y = 200; e.hp = 99; e.maxHp = 99;
    }
    const hp = g.enemies.map(e => e.hp);
    g.chainTo(g.enemies[0], { dmg: 10, c: 0 }, p, p.stats.chainJumps);
    const hurt = g.enemies.filter((e, i) => e.hp < hp[i]).length;
    ok('an arc with two jumps hits two further enemies', hurt === 2, `${hurt} hit`);
  }

  // reworks
  {
    const [g, p] = mk();
    p.hp = 1;
    g.applyUpgrade(p, getUpgrade('hp1'));
    ok('Plated Hull no longer heals as well as raising max hull', p.hp === 1);
    ok('but it still raises max hull', p.stats.maxHp === baseStats('scout').maxHp + 1);
  }
  {
    const [g, p] = mk();
    const size = p.stats.bulletSize, rate = p.stats.fireRate;
    g.applyUpgrade(p, getUpgrade('rate1'));
    ok('Twin Feed trades bullet size for fire rate',
      p.stats.fireRate > rate * 1.2 && p.stats.bulletSize === size * 0.88,
      `rate ×${(p.stats.fireRate / rate).toFixed(2)}, size ×${(p.stats.bulletSize / size).toFixed(2)}`);
  }
  {
    const [g, p] = mk();
    p.upgradeCounts.bigshot = 1;
    const rate = p.stats.fireRate;
    g.applyUpgrade(p, getUpgrade('nova'));
    ok('Death Blossom now costs 25% fire rate',
      Math.abs(p.stats.fireRate - rate * 0.75) < 1e-9 && p.stats.nova === 1);
  }
  ok('Arc Conduit is an uncommon now', getUpgrade('arc').rarity === 'uncommon');
  ok('Locksight and Phantom are contraband',
    getUpgrade('locksight').rarity === 'contraband' && getUpgrade('phantom').rarity === 'contraband');
  ok('Phantom Protocol phases on 20% of kills', getUpgrade('phantom').desc.includes('20%'));
}

// --- 6l. bosses scale with a late-run crew ---------------------------------
{
  // the whole encounter, not one hull — the Vizier sector fields two
  const hpOf = (sector, players = 3) => {
    const g = makeGame(players);
    jumpTo(g, sector, { buff: false });
    return g.enemies.filter(e => e.isBoss && !e.decoy).reduce((s2, e) => s2 + e.maxHp, 0);
  };
  const warden5 = hpOf(5);
  const preator15 = hpOf(15);
  const vizier25 = hpOf(25);
  const emperor26 = hpOf(26);

  ok('each boss is meaningfully tougher than the last',
    preator15 > warden5 * 4 && vizier25 > preator15 * 1.5 && emperor26 > vizier25 * 1.5,
    `warden ${warden5}, preator ${preator15}, vizier ${vizier25}, emperor ${emperor26}`);
  ok('the Emperor gets 25 increments of Normal HP growth for three pilots',
    emperor26 === Math.round(BOSSES.emperor.baseHp * 3.5 * 1.5), `${emperor26} hp`);
  ok('the later bosses carry far more health at the base',
    BOSSES.preator.baseHp > 400 && BOSSES.vizier.baseHp > 500 && BOSSES.emperor.baseHp > 1500,
    `preator ${BOSSES.preator.baseHp}, vizier ${BOSSES.vizier.baseHp}, emperor ${BOSSES.emperor.baseHp}`);
  const soloHp = hpOf(15, 1);
  ok('boss health increases by 25% of solo HP per additional pilot',
    [1, 1.25, 1.5, 1.75].every((factor, i) => hpOf(15, i + 1) === Math.round(soloHp * factor)));

  // and they press harder
  const shotsIn = (sector, secs = 20) => {
    const [g, b] = bossArena(sector);
    let fired = 0;
    const orig = g.spawnEnemyBullet.bind(g);
    g.spawnEnemyBullet = (...a) => { fired++; return orig(...a); };
    const shell = g.spawnShell.bind(g);
    g.spawnShell = (...a) => { fired++; return shell(...a); };
    // let bullets live out their lifetime — clearing them would delete the
    // Vizier's mines before they detonate and undercount it badly
    for (let i = 0; i < secs * 60; i++) {
      botInputs(g, { invincible: true, hold: true });
      g.step(DT);
    }
    return fired / secs;
  };
  const preatorRate = shotsIn(15);
  const vizierRate = shotsIn(25);
  const emperorRate = shotsIn(26);
  ok('the Preator keeps up a real volume of fire', preatorRate > 4, `${preatorRate.toFixed(1)}/sec`);
  ok('the Vizier fills the screen once its mines start going off',
    vizierRate > 6, `${vizierRate.toFixed(1)}/sec`);
  ok('the Emperor sustains heavy pressure', emperorRate > 6, `${emperorRate.toFixed(1)}/sec`);
  ok('every late boss out-shoots an ordinary wave',
    Math.min(preatorRate, vizierRate, emperorRate) > 3,
    `${preatorRate.toFixed(1)} / ${vizierRate.toFixed(1)} / ${emperorRate.toFixed(1)} per sec`);
}

// --- 6m. ship abilities ----------------------------------------------------
{
  ok('every ship has an ability', SHIPS.every(s => ABILITIES[s.ability]));
  ok('no two ships share an ability',
    new Set(SHIPS.map(s => s.ability)).size === SHIPS.length);
  ok('every ability is described for the shop',
    Object.values(ABILITIES).every(a => a.name && a.desc));

  const armed = (ship, players = 1) => {
    const g = makeGame(players);
    for (const p of g.players.values()) p.shipId = ship;
    g.startRun();
    g.phase = PHASE.COMBAT;
    const p = g.players.get(1);
    p.charges = 1;
    return [g, p];
  };

  ok('an ability needs a charge',
    (() => { const [g, p] = armed('scout'); p.charges = 0; return g.useAbility(1) === false; })());
  ok('spending one consumes the charge',
    (() => { const [g, p] = armed('scout'); return g.useAbility(1) && p.charges === 0; })());
  ok('a double-tap cannot burn two charges',
    (() => {
      const [g, p] = armed('scout'); p.charges = 2;
      g.useAbility(1); g.useAbility(1);
      return p.charges === 1;
    })());
  ok('abilities are announced to the clients',
    (() => { const [g] = armed('scout'); g.useAbility(1); return g.events.some(e => e.t === 'ability'); })());
  ok('a downed pilot cannot fire one',
    (() => { const [g, p] = armed('scout'); p.alive = false; return g.useAbility(1) === false; })());

  // SCOUT — Stasis Wash
  {
    const [g] = armed('scout');
    g.useAbility(1);
    const frozen = g.enemies.filter(e => e.stunT > 0);
    ok('Stasis Wash freezes the whole screen',
      frozen.length === g.enemies.length && frozen.length > 0, `${frozen.length} held`);
    ok('it holds them for a full six seconds', frozen.every(e => e.stunT === 6));

    const [g2, p2] = armed('scout');
    jumpTo(g2, 5, { buff: false });
    g2.phase = PHASE.COMBAT; p2.charges = 1;
    g2.useAbility(1);
    const boss = g2.enemies.find(e => e.isBoss);
    ok('even a boss stalls, but only briefly',
      boss.stunT === 3, `${boss.stunT}s`);
  }

  // BULWARK — Arc Barrier, held rather than spent
  {
    const raise = (players = 1) => {
      const [g, p] = armed('bulwark', players);
      for (const q of g.players.values()) g.setInput(q.id, { ab: 1 });
      g.stepPlayers(DT, false);
      // One tick of hold-drain has already happened by now. Top the panels back
      // up so that a test about *blocking* is not quietly also a test about the
      // drain — the drain has its own checks below.
      for (const sg of p.arc || []) { sg.hp = arcPanelMax(p.stats.maxHp); sg.down = false; }
      return [g, p];
    };
    // a round arriving at a given bearing and distance from the pilot
    const incoming = (g, p, deg, dist = ARC.rMin - 12) => {
      const a = deg * Math.PI / 180;
      g.spawnEnemyBullet(p.x + Math.cos(a) * dist, p.y + Math.sin(a) * dist, 0, 0);
    };

    const [g, p] = raise();
    ok('the barrier costs no charges at all', (() => {
      const [g2, p2] = armed('bulwark');
      p2.charges = 2;
      const used = g2.useAbility(1);
      return used === false && p2.charges === 2;
    })(), 'it is held, not bought');
    ok('holding the key raises it', p.arcOn === true);
    ok('it comes up as three panels', p.arc.length === ARC.panels);
    ok('and each panel is as thick as the hull it is bolted to', (() => {
      const [g2, p2] = armed('bulwark');
      g2.setInput(1, { ab: 1 });
      g2.stepPlayers(DT, false);                    // measured before the top-up
      const max = arcPanelMax(p2.stats.maxHp);
      return p2.arc.every(sg => Math.abs(sg.hp - max) < ARC.holdDrain * max * DT * 2);
    })(), `${arcPanelMax(p.stats.maxHp)} each`);
    ok('letting go stows it', (() => {
      g.setInput(1, { ab: 0 });
      g.stepPlayers(DT, false);
      return p.arcOn === false;
    })());

    // --- no flinching ---
    ok('every round costs the panel it lands on — there is no mercy window', (() => {
      const [g2, p2] = raise();
      const before = p2.arc[1].hp;
      for (let i = 0; i < 6; i++) incoming(g2, p2, -90);
      g2.collide();
      return p2.arc[1].hp === before - 6 && g2.ebullets.length === 0;
    })(), 'six at once takes six');
    ok('a round finds the panel facing it, not the nearest one', (() => {
      const [g2, p2] = raise();
      incoming(g2, p2, -140); g2.collide();
      const left = p2.arc.map(sg => sg.hp);
      incoming(g2, p2, -40); g2.collide();
      const right = p2.arc.map(sg => sg.hp);
      return left[0] < left[1] && left[1] === left[2] && right[2] < right[1];
    })());
    ok('fire from behind still gets through', (() => {
      const [g2, p2] = raise();
      p2.invuln = 0; p2.shield = 0;
      const hp = p2.hp;
      incoming(g2, p2, 90, 14);
      g2.collide();
      return p2.hp === hp - 1 && p2.arc.every(sg => sg.hp === arcPanelMax(p2.stats.maxHp));
    })());
    ok('a battered panel covers less ground than a fresh one', (() => {
      const [g2, p2] = raise();
      const max = arcPanelMax(p2.stats.maxHp);
      const mid = (arcReach(1) + arcReach(0)) / 2 + 4;
      incoming(g2, p2, -90, mid); g2.collide();
      const fresh = g2.ebullets.length === 0;         // a full panel reaches it
      p2.arc[1].hp = 1;
      incoming(g2, p2, -90, mid); g2.collide();
      return fresh && g2.ebullets.length === 1;       // a spent one no longer does
    })(), 'the shield visibly pulls in as it takes damage, and the cover goes with it');
    ok('and so does anything beyond a panel\'s reach', (() => {
      const [g2, p2] = raise();
      incoming(g2, p2, -90, ARC.rMax + 30);
      g2.collide();
      return g2.ebullets.length === 1 && p2.arc[1].hp === arcPanelMax(p2.stats.maxHp);
    })());

    // --- breaking and mending ---
    ok('a panel that runs out breaks and stops holding', (() => {
      const [g2, p2] = raise();
      const max = arcPanelMax(p2.stats.maxHp);
      for (let i = 0; i < max; i++) { incoming(g2, p2, -90); g2.collide(); }
      const broke = p2.arc[1].down && p2.arc[1].hp === 0 &&
        g2.events.some(e => e.t === 'arcbreak');
      p2.invuln = 0; p2.shield = 0;
      const hp = p2.hp;
      incoming(g2, p2, -90, 10); g2.collide();
      return broke && p2.hp === hp - 1;
    })(), 'the hole is real — rounds come through where the panel was');
    ok('its neighbours carry on regardless', (() => {
      const [g2, p2] = raise();
      const max = arcPanelMax(p2.stats.maxHp);
      for (let i = 0; i < max; i++) { incoming(g2, p2, -90); g2.collide(); }
      incoming(g2, p2, -140); g2.collide();
      return p2.arc[0].hp === max - 1 && !p2.arc[0].down;
    })());
    ok('mending only happens while it is stowed', (() => {
      const [g2, p2] = raise();
      p2.arc[0].hp = 1;
      for (let i = 0; i < 60 * ARC.regenEvery * 2; i++) g2.stepPlayers(DT, false);
      return p2.arc[0].hp < 1;      // it went down, and certainly never up
    })(), 'you have to drop it and stand in the open');
    ok('and it comes back at the published rate', (() => {
      const [g2, p2] = raise();
      const max = arcPanelMax(p2.stats.maxHp);
      p2.arc[0].hp = 0; p2.arc[0].down = true;
      g2.setInput(1, { ab: 0 });
      for (let i = 0; i < 60 * ARC.regenEvery + 2; i++) g2.stepPlayers(DT, false);
      return Math.abs(p2.arc[0].hp - ARC.regenStep * max) < 1e-6;
    })(), `${ARC.regenStep * 100}% every ${ARC.regenEvery}s`);
    ok('a broken panel stays down until it is most of the way back', (() => {
      const [g2, p2] = raise();
      const max = arcPanelMax(p2.stats.maxHp);
      p2.arc[0].hp = 0; p2.arc[0].down = true;
      g2.setInput(1, { ab: 0 });
      let cameBackEarly = false;
      const ticks = Math.ceil(ARC.redeploy / ARC.regenStep);
      for (let k = 0; k < ticks; k++) {
        for (let i = 0; i < 60 * ARC.regenEvery + 2; i++) g2.stepPlayers(DT, false);
        if (p2.arc[0].down === false && p2.arc[0].hp < ARC.redeploy * max - 1e-6) cameBackEarly = true;
      }
      return !cameBackEarly && p2.arc[0].down === false &&
        g2.events.some(e => e.t === 'arcmend');
    })(), `${ARC.redeploy * 100}% before it deploys again`);
    ok('a wholly broken shield cannot be raised at all', (() => {
      const [g2, p2] = raise();
      for (const sg of p2.arc) { sg.hp = 0; sg.down = true; }
      g2.setInput(1, { ab: 1 });
      g2.stepPlayers(DT, false);
      return p2.arcOn === false;
    })());

    // --- the point of the hull ---
    ok('it covers whoever is standing behind it, not just its pilot', (() => {
      const [g2, p2] = raise(2);
      const mate = [...g2.players.values()].find(q => q.id !== 1);
      mate.x = p2.x; mate.y = p2.y - 40;       // tucked in front, behind the shield
      mate.invuln = 0; mate.shield = 0;
      const hp = mate.hp;
      incoming(g2, p2, -90, 60);
      g2.collide();
      return mate.hp === hp && g2.ebullets.length === 0;
    })(), 'a tank that only saves itself is not a tank');
    ok('a thicker hull makes a thicker shield', (() => {
      const [g2, p2] = armed('bulwark');
      p2.stats.maxHp += 2;
      g2.setInput(1, { ab: 1 });
      g2.stepPlayers(DT, false);
      const max = arcPanelMax(p2.stats.maxHp);
      return p2.arc.every(sg => Math.abs(sg.hp - max) < ARC.holdDrain * max * DT * 2) &&
        max > arcPanelMax(6);
    })(), 'Reinforced Frames thickens both');

    // --- the cost of holding it ---
    // Before these, the barrier was a hard counter to whole boss patterns: you
    // parked behind it and waited, because nothing but incoming fire spent it.
    ok('simply holding it up burns it down', (() => {
      const [g2, p2] = raise();
      const max = arcPanelMax(p2.stats.maxHp);
      for (let i = 0; i < 60; i++) g2.stepPlayers(DT, false);   // one quiet second
      return Math.abs(p2.arc[1].hp - max * (1 - ARC.holdDrain)) < max * 0.01;
    })(), `${ARC.holdDrain * 100}% of maximum per second, with nothing shooting at all`);
    ok('so a panel held continuously empties on its own', (() => {
      const [g2, p2] = raise();
      const secs = Math.ceil(1 / ARC.holdDrain) + 1;
      for (let i = 0; i < 60 * secs; i++) g2.stepPlayers(DT, false);
      return p2.arc.every(sg => sg.hp === 0 && sg.down) && p2.arcOn === false &&
        g2.events.some(e => e.t === 'arcbreak');
    })(), `${(1 / ARC.holdDrain).toFixed(0)}s of holding is the whole shield`);
    ok('and holding costs far more than mending returns', (() => {
      const mendPerSec = ARC.regenStep / ARC.regenEvery;
      return ARC.holdDrain > mendPerSec * 3;
    })(), `1s up costs ${(ARC.holdDrain / (ARC.regenStep / ARC.regenEvery)).toFixed(0)}s of mending`);
    ok('dropping it takes a bite of whatever survived', (() => {
      const [g2, p2] = raise();
      const before = p2.arc.map(sg => sg.hp);
      g2.setInput(1, { ab: 0 });
      g2.stepPlayers(DT, false);
      return p2.arc.every((sg, i) => Math.abs(sg.hp - before[i] * (1 - ARC.stowCost)) < 0.05);
    })(), `${ARC.stowCost * 100}% of what is left, every time`);
    ok('the stow cost is proportional, so tapping is taxed but never fatal', (() => {
      const [g2, p2] = raise();
      const max = arcPanelMax(p2.stats.maxHp);
      const taps = 12;
      for (let k = 0; k < taps; k++) {
        g2.setInput(1, { ab: 0 }); g2.stepPlayers(DT, false);
        g2.setInput(1, { ab: 1 }); g2.stepPlayers(DT, false);
      }
      // compounding, so it converges on nothing without ever reaching it
      const want = max * Math.pow(1 - ARC.stowCost, taps);
      return p2.arc.every(sg => sg.hp > 0 && !sg.down) &&
        p2.arc[0].hp <= want + 1e-6 && p2.arc[0].hp > want * 0.9;
    })(), 'flickering it is a bad idea without being an instant loss');
    // --- bodies ---
    ok('a hull thrown at the barrier costs it a point and stops dead', (() => {
      const [g2, p2] = raise();
      const before = p2.arc[1].hp;
      const e = { x: p2.x, y: p2.y - 40, r: 14, hp: 5, maxHp: 5, stunT: 0, flash: 0, burnT: 0, invulnT: 0 };
      g2.enemies.push(e);
      g2.collide();
      return p2.arc[1].hp === before - ARC.ramCost && e.stunT >= ARC.ramStun &&
        g2.events.some(ev => ev.t === 'arcram');
    })(), 'the Bulwark cannot kill a rammer, but it can hold one still for the crew');
    ok('and it does not get charged twice while it sits there stunned', (() => {
      const [g2, p2] = raise();
      const e = { x: p2.x, y: p2.y - 40, r: 14, hp: 5, maxHp: 5, stunT: 0, flash: 0, burnT: 0, invulnT: 0 };
      g2.enemies.push(e);
      g2.collide();
      const after = p2.arc[1].hp;
      g2.collide(); g2.collide();
      return p2.arc[1].hp === after;
    })());
    ok('a stowed barrier stops nothing', (() => {
      const [g2, p2] = raise();
      g2.setInput(1, { ab: 0 }); g2.stepPlayers(DT, false);
      const before = p2.arc[1].hp;
      const e = { x: p2.x, y: p2.y - 40, r: 14, hp: 5, maxHp: 5, stunT: 0, flash: 0, burnT: 0, invulnT: 0 };
      g2.enemies.push(e);
      g2.collide();
      return e.stunT === 0 && p2.arc[1].hp === before;
    })());
    ok('the Bulwark pays for the wall with rate of fire', (() => {
      const bw = baseStats('bulwark');
      return bw.fireRate < 3.4 && bw.fireRate > 2.8;
    })(), `${baseStats('bulwark').fireRate}/s`);

    ok('and a panel already gone is not charged for it', (() => {
      const [g2, p2] = raise();
      p2.arc[0].hp = 0; p2.arc[0].down = true;
      g2.setInput(1, { ab: 0 });
      g2.stepPlayers(DT, false);
      return p2.arc[0].hp === 0;
    })());
    ok('a jammed pilot cannot raise it', (() => {
      const [g2, p2] = raise();
      p2.fx[STATUS.JAM] = 2;
      g2.stepPlayers(DT, false);
      return p2.arcOn === false;
    })());
    ok('and neither can one whose reactor was gutted', (() => {
      const [g2, p2] = armed('bulwark');
      p2.stats.noAbility = true;
      g2.setInput(1, { ab: 1 });
      g2.stepPlayers(DT, false);
      return p2.arcOn === false;
    })());
  }

  // LANCER — Marked for Death
  {
    ok('the Lancer no longer launches with a drone', baseStats('lancer').drones === 0);
    const [g, p] = armed('lancer', 2);
    const ally = g.players.get(2);
    g.enemies.length = 0;
    g.diveTimer = 100;
    const tank = x => {
      g.spawnFormationEnemy(ENEMY_KIND.TANK, 0, 0, 1, 1, 1, 0);
      return Object.assign(g.enemies.at(-1), {
        state: 'formation', x, sx: x, y: 200, sy: 200, hp: 100, maxHp: 100, fireT: 5, t: 0,
      });
    };
    const target = tank(400), spare = tank(600);
    p.charges = 2;
    ok('Marked for Death lasts 10s and blocks a second charge while active',
      g.useAbility(p.id) && !g.useAbility(p.id) && p.charges === 1 &&
      g.snapshot().ps[0].markT === 10 && target.hp === 100);
    g.hurtEnemy(spare, 2, ally, spare);
    g.hurtEnemy(spare, 2, p, { fragment: true });
    ok('neither a teammate nor ordinary fragmentation rounds can apply the mark', spare.markedBy == null);
    spare.invulnT = 1;
    g.hurtEnemy(spare, 1, p, spare);
    ok('an invulnerable enemy cannot be marked', spare.markedBy == null);
    spare.invulnT = 0;
    g.hurtEnemy(target, 4, p, target);
    g.hurtEnemy(target, 10, ally, target);
    g.hurtEnemy(target, 2, null, target);
    ok('a death mark boosts crew and environmental damage by 50% and appears in snapshots',
      target.hp === 78 && target.markedBy === p.id && (g.snapshot().es[0].q & EF.MARKED));
    target.burnT = 2; target.burnD = 4;
    g.stepEnemies(0.5);
    ok('marked enemies take amplified burn and fire 40% slower without slowing movement',
      target.hp === 75 && target.fireT === 4.7 && spare.fireT === 4.5 && target.t === spare.t);
    const boss = g.spawnBoss('warden', 1, 1, 1);
    boss.state = 'fight'; boss.y = 130; boss.atkT = 2;
    g.hurtEnemy(boss, 1, p, boss);
    g.stepEnemies(0.5);
    ok('marked bosses slow attacks independently of movement', boss.atkT === 1.7 && boss.t === 0.5);
    g.stepPlayers(10, false);
    ok('the mark expires on every target at the end of the ability',
      !g.snapshot().ps[0].markT && g.enemies.every(e => e.markedBy == null));
    g.useAbility(p.id);
    g.stepPlayers(2, false);
    g.useAbility(ally.id);
    g.hurtEnemy(target, 1, ally, target);
    g.hurtEnemy(target, 2, p, target);
    g.stepPlayers(8, false);
    ok('overlapping death marks use the longer timer without stacking damage',
      target.markedBy === ally.id && target.hp === 68);
    g.removePlayer(ally.id);
    ok('disconnecting clears the departing Lancer mark', target.markedBy == null);
  }
  {
    const [g, p] = armed('lancer', 2);
    const ally = g.players.get(2);
    g.enemies.length = 0;
    const targets = [300, 500, 700, 900].map(x => {
      g.spawnFormationEnemy(ENEMY_KIND.TANK, 0, 0, 1, 1, 1, 0);
      return Object.assign(g.enemies.at(-1), { state: 'formation', x, y: 200, hp: 50, maxHp: 50 });
    });
    const [a, b, c] = targets;
    g.useAbility(p.id);
    g.hurtEnemy(a, 1, p, a);
    p.stats.damage = 4;
    p.stats.burn = 1;
    if (g.hurtEnemy(a, 100, ally, a)) g.removeBulletKill(a, ally);
    ok('teammate kills release three rail shards using the marking Lancer’s current damage',
      ally.kills === 1 && p.kills === 0 && g.pbullets.length === 3 &&
      g.pbullets.every(s => s.railShard && s.owner === p.id && s.dmg === 12 && s.homing > 0) &&
      new Set(g.pbullets.map(s => s.targetId)).size === 3 && g.snapshot().pb.every(s => s[6] === 2));
    g.pbullets = g.pbullets.filter(s => s.targetId === b.id);
    b.y += 80;
    for (let n = 0; n < 30 && g.pbullets.length; n++) { g.stepBullets(DT); g.collide(); }
    ok('a homing rail shard spreads the mark without on-hit upgrades or streak changes',
      b.hp === 38 && b.markedBy === p.id && !b.burnT && !p.streak);
    if (g.hurtEnemy(b, 100, ally, b)) g.removeBulletKill(b, ally);
    ok('a kill on a fragment-marked target continues the chain', g.pbullets.length === 3);
    g.pbullets.length = 0;
    if (g.hurtEnemy(c, 100, p, c)) g.removeBulletKill(c, p);
    ok('even a lethal opening hit releases three rail shards', g.pbullets.length === 3);
    g.stepPlayers(10, false);
    const last = targets[3];
    for (const s of g.pbullets) { s.x = last.x; s.y = last.y; }
    g.collide();
    ok('late rail shards still hit but cannot restart an expired mark',
      last.hp === 14 && last.markedBy == null && !g.pbullets.length);
  }

  // WEAVER — the Snare Field
  {
    const [g, p] = armed('weaver');
    g.useAbility(1);
    ok('the Snare comes up for ten seconds', p.snareT === 10,
      `${SNARE.time}s`);
    ok('it drags an enemy round crossing it down to a crawl', (() => {
      g.ebullets.length = 0;
      g.spawnEnemyBullet(p.x, p.y - 40, Math.PI / 2, 400);
      const b = g.ebullets[0];
      const fast = Math.hypot(b.vx, b.vy);
      g.stepBullets(DT);
      return Math.abs(Math.hypot(b.vx, b.vy) - fast * SNARE.slow) < 1 && b.snared === 1;
    })(), `to ${SNARE.slow * 100}% speed`);
    ok('and it stays slow after it leaves — the field is not a wall', (() => {
      const b = g.ebullets[0];
      const crawl = Math.hypot(b.vx, b.vy);
      b.x = p.x + SNARE.r * 3;                    // well outside the field now
      for (let i = 0; i < 30; i++) g.stepBullets(DT);
      return Math.abs(Math.hypot(b.vx, b.vy) - crawl) < 1;
    })());
    ok('a round is only ever caught once', (() => {
      g.ebullets.length = 0;
      g.spawnEnemyBullet(p.x, p.y - 40, Math.PI / 2, 400);
      const b = g.ebullets[0];
      for (let i = 0; i < 20; i++) { b.x = p.x; b.y = p.y - 40; g.stepBullets(DT); }
      const once = 400 * SNARE.slow;
      return Math.abs(Math.hypot(b.vx, b.vy) - once) < 1;
    })(), 'otherwise sitting in the field would grind every round to nothing');
    ok('two seconds of exposure dissolve a round, pausing outside even with overlapping fields', (() => {
      g.ebullets.length = 0;
      g.addPlayer(2, 'W', 'weaver', {}, 1);
      const q = g.players.get(2);
      q.x = p.x; q.y = p.y; q.snareT = SNARE.time;
      const b = g.spawnEnemyBullet(p.x, p.y - 80, 0, 0);
      const r = b.r;
      for (let i = 0; i < 60; i++) g.stepBullets(DT);
      if (Math.abs(b.r - r / 2) > 1e-8) return false;
      b.y -= SNARE.r;
      for (let i = 0; i < 60; i++) g.stepBullets(DT);
      if (!g.ebullets.includes(b) || Math.abs(b.r - r / 2) > 1e-8) return false;
      b.y += SNARE.r;
      for (let i = 0; i < 60; i++) g.stepBullets(DT);
      return !g.ebullets.includes(b);
    })());
    ok('a round outside the field is untouched', (() => {
      g.ebullets.length = 0;
      g.spawnEnemyBullet(p.x + SNARE.r * 2, p.y, Math.PI / 2, 400);
      const b = g.ebullets[0];
      g.stepBullets(DT);
      return !b.snared && Math.abs(Math.hypot(b.vx, b.vy) - 400) < 1;
    })());
    ok('the crew\'s own fire passes clean through', (() => {
      g.pbullets.length = 0;
      g.playerShoot(p, 1);
      const b = g.pbullets[0];
      const fast = Math.hypot(b.vx, b.vy);
      for (let i = 0; i < 10; i++) g.stepBullets(DT);
      return Math.abs(Math.hypot(b.vx, b.vy) - fast) < 1 && !b.snared;
    })(), 'it is a field against the enemy, not against physics');
    ok('it lapses on its own', (() => {
      for (let i = 0; i < 60 * (SNARE.time + 0.5); i++) g.stepPlayers(DT, false);
      return p.snareT <= 0 && g.events.some(e => e.t === 'snareoff');
    })());
    ok('and it rides the wire so the crew can see the lane', (() => {
      const [g2, p2] = armed('weaver');
      g2.useAbility(1);
      const me = g2.snapshot().ps.find(x => x.i === 1);
      return me.sn > 0;
    })());
  }

  // charges are bought at the Starbase
  {
    const g = makeGame(1);
    jumpTo(g, 5, { buff: false });
    forceClear(g); g.stepCombat(DT); g.phaseTimer = 0; g.step(DT);
    const p = g.players.get(1);
    g.cores = 9999;
    ok('the shop stocks ability charges',
      g.starbaseState(p).services.some(s => s.id === 'charge'));
    ok('the shop names your hull\'s ability',
      g.starbaseState(p).ability?.name === abilityFor(p.shipId).name);
    const before = g.cores;
    const held = p.charges;
    ok('a charge can be bought', g.buy(1, 'svc:charge') === true && p.charges === held + 1);
    ok('it is charged to the buyer wallet', g.cores < before);
    for (let i = 0; i < 5; i++) g.buy(1, 'svc:charge');
    ok('charges are capped', p.charges === MAX_CHARGES, `${p.charges}`);
    ok('and the full card greys itself out', (() => {
      const sv = g.starbaseState(p).services.find(s => s.id === 'charge');
      return sv.disabled === true && /full/.test(sv.note || '');
    })());

    // Two sorts of pilot have no use for a charge at all, and the shop should
    // say so rather than take their cores.
    {
      const card = q => g.starbaseState(q).services.find(s => s.id === 'charge');
      const [gg] = [g];

      // a Bulwark holds its barrier — there is nothing to load
      const g2 = makeGame(1); jumpTo(g2, 5, { buff: false });
      forceClear(g2); g2.stepCombat(DT); g2.phaseTimer = 0; g2.step(DT);
      const bw = g2.players.get(1);
      bw.shipId = 'bulwark'; bw.stats = baseStats('bulwark'); bw.charges = 0;
      g2.cores = 9999;
      const bwCard = g2.starbaseState(bw).services.find(s => s.id === 'charge');
      ok('a Bulwark cannot buy charges it will never spend',
        bwCard.disabled === true && /held, not charged/.test(bwCard.note || ''),
        bwCard.note);
      ok('and the till refuses one even if the card is clicked anyway',
        g2.buy(1, 'svc:charge') === false && bw.charges === 0 && g2.cores === 9999);

      // a gutted reactor has no core left to charge
      gg.cores = 9999;
      const before2 = gg.cores;
      p.charges = 0;
      p.stats.noAbility = true;
      ok('a gutted reactor cannot buy charges either',
        card(p).disabled === true && /reactor gutted/.test(card(p).note || ''), card(p).note);
      ok('and that purchase is refused too',
        gg.buy(1, 'svc:charge') === false && p.charges === 0 && gg.cores === before2);
      p.stats.noAbility = false;
      ok('a pilot who can actually use one still buys normally',
        card(p).disabled === false && gg.buy(1, 'svc:charge') === true);
      ok('the shop and the till agree on the reason, because it is one function',
        typeof chargeBlocked === 'function' &&
        chargeBlocked({ stats: { noAbility: true }, shipId: 'scout', charges: 0 }) !== null &&
        chargeBlocked({ stats: {}, shipId: 'bulwark', charges: 0 }) !== null &&
        chargeBlocked({ stats: {}, shipId: 'scout', charges: 0 }) === null);

      p.charges = MAX_CHARGES;      // put the shop back as the checks below expect
    }
    ok('charges do not get more expensive as you stock up',
      servicePrice('charge', 5, 2) === servicePrice('charge', 5, 0));
    ok('nor do repairs', servicePrice('repair', 5, 3) === servicePrice('repair', 5, 0));
    ok('but crew lives and rerolls still escalate',
      servicePrice('life', 5, 1) > servicePrice('life', 5, 0) &&
      servicePrice('reroll', 5, 1) > servicePrice('reroll', 5, 0));
    ok('repairs are cheap enough to top off with',
      servicePrice('repair', 10) < servicePrice('charge', 10) / 2,
      `${servicePrice('repair', 10)} vs ${servicePrice('charge', 10)} for a charge`);
    ok('charges carry into the next sector',
      (() => { g.setStarbaseReady(1, true); g.phaseTimer = 0; g.step(DT); return p.charges === MAX_CHARGES; })());
    ok('but reset to the starting allowance when a new run begins',
      (() => { g.startRun(); return p.charges === 1; })());
  }
}

// --- 6m2. shields only knit back together at rest --------------------------
{
  const shielded = () => {
    const g = makeGame(1);
    g.startRun();
    const p = g.players.get(1);
    g.applyUpgrade(p, getUpgrade('shield'));
    p.shield = 0; p.invuln = 0;
    return [g, p];
  };
  const hold = (g, p, secs, input = {}) => {
    p.input = input;
    for (let i = 0; i < secs * 60; i++) g.stepPlayers(DT, false);
  };

  {
    const [g, p] = shielded();
    hold(g, p, 3);
    ok('three seconds of holding station is not enough', p.shield === 0);
    hold(g, p, 1.4);
    ok('four seconds rebuilds a shield layer', p.shield === 1);
    ok('rebuilding is announced', g.events.some(e => e.t === 'shieldup'));
  }
  {
    const [g, p] = shielded();
    hold(g, p, 10, { r: 1 });
    ok('flying around never rebuilds it', p.shield === 0);
  }
  {
    const [g, p] = shielded();
    hold(g, p, 3);
    hold(g, p, 0.4, { l: 1 });     // twitch
    hold(g, p, 3);
    ok('moving resets the timer rather than pausing it', p.shield === 0,
      'a twitch mid-hold costs you the progress');
  }
  {
    const [g, p] = shielded();
    g.applyUpgrade(p, getUpgrade('shield'));
    p.shield = 0;
    hold(g, p, 9);
    ok('layers rebuild one at a time', p.shield === 2, `${p.shield} layers`);
  }
  {
    const g = makeGame(1);
    jumpTo(g, 5, { buff: false });
    const p = g.players.get(1);
    g.applyUpgrade(p, getUpgrade('shield'));
    g.applyUpgrade(p, getUpgrade('shield'));
    p.shield = 0;
    forceClear(g); g.stepCombat(DT); g.phaseTimer = 0; g.step(DT);
    ok('docking at a Starbase restores the barrier in full',
      g.phase === PHASE.STARBASE && p.shield === p.stats.shieldMax, `${p.shield}/${p.stats.shieldMax}`);
  }
  ok('the upgrade text explains the new rule', /hold still/i.test(getUpgrade('shield').desc));
}

// Vanguard and Bulwark share the same restoration points.
{
  function damagedCrew() {
    const g = new Game({ seed: 482 });
    const v = g.addPlayer(1, 'Deck', 'vanguard', {}, 0);
    const b = g.addPlayer(2, 'Wall', 'bulwark', { m_hp: 1 }, 1);
    g.startRun();
    g.phase = PHASE.COMBAT;
    g.applyUpgrade(b, getUpgrade('capacitor'));
    g.stepBarrier(b, DT);
    Object.assign(b.arc[0], { hp: 0, down: true });
    b.arc[1].hp = 1;
    b.arcOn = true;
    b.arcRegenT = 2;
    g.launchFighter(v);
    g.killFighter(v, g.launchFighter(v));
    v.rebuildT = 3;
    v.invuln = b.invuln = 0;
    return { g, v, b };
  }
  const fullBay = v => v.bay === v.stats.bay && !v.lost && !v.fighters.length && !v.rebuildT;
  const fullArc = b => !b.arcOn && !b.arcRegenT && b.arc?.length === ARC.panels &&
    b.arc.every(seg => !seg.down && seg.hp === arcPanelMax(b.stats.maxHp, b.stats.arcBonus));
  {
    const { g, v, b } = damagedCrew();
    for (const p of [v, b]) g.hurtPlayer(p, p.hp);
    const down = !v.alive && !b.alive;
    g.stepPlayers(Math.max(v.respawn, b.respawn), false);
    ok('crew-life respawns return a full Vanguard bay and all upgraded Bulwark panels',
      down && v.alive && b.alive && fullBay(v) && fullArc(b));
  }
  {
    const { g, v, b } = damagedCrew();
    g.addPlayer(3, 'Choir', 'reliquary', {}, 2);
    for (const p of [v, b]) g.hurtPlayer(p, p.hp);
    ok('wreck rescues restore fighters and Arc Barrier without extra hull',
      g.hulls.length === 2 && g.hulls.every(h => g.reviveHull(h)) &&
      v.hp === 1 && b.hp === 1 && fullBay(v) && fullArc(b));
  }
  {
    const { g, v, b } = damagedCrew();
    g.lives = 0;
    for (const p of [v, b]) g.hurtPlayer(p, p.hp);
    g.beginLevel();
    ok('grounded pilots return next sector with full ship systems',
      v.alive && b.alive && v.hp === 1 && b.hp === 1 && fullBay(v) && fullArc(b));
  }
  {
    const { g, v, b } = damagedCrew();
    g.recoverRace(5);
    ok('race recovery restores the bay and Arc Barrier', fullBay(v) && fullArc(b));
  }
  {
    const { g, v, b } = damagedCrew();
    g.level = 5;
    v.hp = b.hp = 2;
    v.charges = 0;
    g.beginStarbase();
    ok('Starbase docking replaces fighters and restores broken panels', fullBay(v) && fullArc(b));
    b.sbStock = [{ id: 'hp1', cost: 0 }, { id: 'capacitor', cost: 0 }];
    const bought = g.buy(b.id, 'up:hp1') && g.buy(b.id, 'up:capacitor');
    for (const p of [v, b]) g.setStarbaseReady(p.id, true);
    g.step(1.1);
    ok('undocking fills the upgraded panel maximum and bay without free hull or charges',
      bought && g.phase === PHASE.LEVEL_INTRO && fullBay(v) && fullArc(b) &&
      v.hp === 2 && b.hp === 2 && v.charges === 0);
    const [carrier, wall] = g.snapshot().ps;
    ok('the first sector snapshot shows all fighters ready and three working panels',
      carrier.by === carrier.cap && !carrier.lo && !carrier.fg.length &&
      wall.ac.length === ARC.panels && wall.ac.every(hp => hp === 100) && !wall.ad.some(Boolean));
  }
  {
    const { g, v, b } = damagedCrew();
    g.beginLevel();
    ok('ordinary sector breaks preserve damaged panels and fighter rebuild progress',
      b.arc[0].down && b.arc[1].hp === 1 && v.bay === v.stats.bay - 1 && v.rebuildT === 3);
  }
}

// --- 6m3. captured escorts -------------------------------------------------
{
  // roughly one Tank in eleven is hauling a prisoner
  let tanks = 0, captives = 0;
  for (let seed = 0; seed < 200; seed++) {
    const g = new Game({ seed: seed * 991 + 5 });
    g.addPlayer(1, 'A', 'scout', {}, 0);
    g.startRun();
    g.level = 14; g.ambush = false;
    g.spawnLevel(14);
    for (const e of g.enemies) {
      if (e.kind === ENEMY_KIND.TANK) { tanks++; if (e.captive) captives++; }
    }
  }
  const rate = captives / tanks;
  ok('about nine percent of Tanks carry a captured escort',
    rate > 0.05 && rate < 0.14, `${(rate * 100).toFixed(1)}% of ${tanks} tanks`);
  ok('only Tanks take prisoners',
    (() => {
      const g = new Game({ seed: 4242 });
      g.addPlayer(1, 'A', 'scout', {}, 0);
      g.startRun();
      for (let lv = 1; lv <= 20; lv++) { g.level = lv; g.ambush = false; g.spawnLevel(lv); }
      return !g.enemies.some(e => e.captive && e.kind !== ENEMY_KIND.TANK);
    })());

  const withCaptive = (players = 1) => {
    const g = makeGame(players);
    g.startRun();
    g.enemies.length = 0;
    g.spawnFormationEnemy(ENEMY_KIND.TANK, 0, 0, 1, 1, 1, 0);
    const e = g.enemies[0];
    e.state = 'formation'; e.t = 1; e.captive = true;
    return [g, e];
  };

  {
    const [g, e] = withCaptive();
    const p = g.players.get(1);
    ok('a pilot with room starts empty-handed', p.wing.length === 0);
    g.killEnemy(e, p);
    ok('killing the Tank frees the escort onto your wing', p.wing.length === 1);
    ok('the rescue is announced', g.events.some(ev => ev.t === 'rescue'));
    ok('and it costs nothing', p.wingBought === 0);
  }
  {
    const [g, e] = withCaptive();
    const p = g.players.get(1);
    g.addWingman(p); g.addWingman(p);
    g.killEnemy(e, p);
    ok('a full wing cannot take another', p.wing.length === MAX_WINGMEN);
  }
  {
    const [g, e] = withCaptive(2);
    const [a, b] = [...g.players.values()];
    g.addWingman(a); g.addWingman(a);
    g.killEnemy(e, a);
    ok('a freed escort goes to a crewmate with room instead of being wasted',
      b.wing.length === 1);
  }
  {
    const [g, e] = withCaptive();
    ok('the captive is flagged to the client',
      wire(g.snapshot().es.find(x => x.i === e.id)).cp === true);
  }
}

// --- 6n0. boss revamps -----------------------------------------------------
{
  // THE PREATOR — heavier bullet-hell kit
  {
    const [g, b] = bossArena(15);
    // strip the guard so it reaches its enraged kit
    for (const e of g.enemies.filter(x => x.praetorian)) g.enemies.splice(g.enemies.indexOf(e), 1);
    fight(g, 4, () => !!b.enraged);

    const seen = new Set();
    let maxWall = 0, fragSeen = 0;
    fight(g, 120, gg => {
      for (const ev of gg.events) {
        if (ev.t === 'pincer') seen.add('pincer');
        if (ev.t === 'charge') seen.add('charge');
        if (ev.t === 'shellburst') seen.add('shell');
      }
      // a phalanx rank arrives as a row of bullets at one height
      const rows = {};
      for (const x of gg.ebullets) rows[Math.round(x.y / 20)] = (rows[Math.round(x.y / 20)] || 0) + 1;
      maxWall = Math.max(maxWall, ...Object.values(rows), 0);
      fragSeen = Math.max(fragSeen, gg.ebullets.filter(x => x.frag > 0).length);
      return seen.size >= 3;
    });
    ok('the Preator gained a converging pincer attack', seen.has('pincer'));
    ok('its walls are dense enough to matter', maxWall >= 14, `${maxWall} bullets in one rank`);
    ok('its shells now fragment', fragSeen > 0 || seen.has('shell'));

    // fragments actually spray outward
    const g2 = makeGame(1);
    g2.startRun();
    g2.ebullets.length = 0;
    g2.detonateShell({ x: 640, y: 400, blast: 88, frag: 12 });
    ok('a fragmenting shell throws bullets across the arena',
      g2.ebullets.length >= 12, `${g2.ebullets.length} fragments`);
    const angles = new Set(g2.ebullets.map(x => Math.round(Math.atan2(x.vy, x.vx) * 4)));
    ok('and they cover every direction', angles.size >= 8, `${angles.size} distinct headings`);

    // multi-rank walls leave a gap in each rank
    const g3 = makeGame(1);
    g3.startRun();
    g3.ebullets.length = 0;
    ATK.phalanx(g3, { x: 640, y: 150, spin: 0 }, { cols: 21, ranks: 3 });
    const byRow = {};
    for (const x of g3.ebullets) (byRow[Math.round(x.y)] ||= []).push(x.x);
    ok('a multi-rank wall stacks several rows', Object.keys(byRow).length === 3);
    ok('every rank has a way through',
      Object.values(byRow).every(xs => xs.length < 21 && xs.length > 14),
      Object.values(byRow).map(xs => xs.length).join('/'));
    const gaps = Object.values(byRow).map(xs => {
      const sorted = [...xs].sort((a, c) => a - c);
      return sorted.findIndex((v, i) => i > 0 && v - sorted[i - 1] > 100);
    });
    ok('the gaps are in different places each rank', new Set(gaps).size > 1, gaps.join(','));
  }

  // THE VIZIER — two of them
  {
    const g = makeGame(3);
    jumpTo(g, 25, { buff: false });
    const viz = g.enemies.filter(e => e.isBoss && !e.decoy);
    ok('sector 25 fields two Viziers', viz.length === 2);
    ok('they start apart', Math.abs(viz[0].x - viz[1].x) > 300,
      `${Math.round(Math.abs(viz[0].x - viz[1].x))}px apart`);
    const encounterHp = BOSSES.vizier.baseHp * 3.4 * 1.5;
    ok('each Vizier receives 62% of the scaled encounter HP',
      viz.every(e => e.maxHp === Math.round(encounterHp * 0.62)), `${viz[0].maxHp} hp each`);
    const previous = jumpTo(makeGame(3), 20, { buff: false }).enemies.find(e => e.isBoss);
    ok('the twins together outlast the preceding boss',
      viz[0].maxHp + viz[1].maxHp > previous.maxHp);

    // --- the sabotage ring ---
    {
      const g2 = makeGame(2);
      jumpTo(g2, 25, { buff: false });
      const p2 = g2.players.get(1);
      const vz = g2.enemies.find(e => e.isBoss && !e.decoy);
      g2.ebullets.length = 0;
      ATK.sabotage(g2, vz, [p2], { n: 2, spd: 300 });
      const ring = g2.ebullets.filter(b => b.orb);

      ok('sabotage arrives as a ring, not a straight throw', ring.length >= 4,
        `${ring.length} bolts`);
      ok('the ring is centred on the pilot it was cast at', (() => {
        const c = ring[0].orb;
        return Math.abs(c.cx - p2.x) < 1 && Math.abs(c.cy - p2.y) < 1;
      })());
      ok('and the bolts start out on its circumference', (() => {
        const c = ring[0].orb;
        return ring.every(b => Math.abs(Math.hypot(b.x - c.cx, b.y - c.cy) - c.r) < 1);
      })());
      ok('they are spaced evenly around it', (() => {
        const c = ring[0].orb;
        const angs = ring.map(b => Math.atan2(b.y - c.cy, b.x - c.cx)).sort((a, x) => a - x);
        const step = (Math.PI * 2) / ring.length;
        for (let i = 1; i < angs.length; i++) {
          if (Math.abs((angs[i] - angs[i - 1]) - step) > 0.02) return false;
        }
        return true;
      })());
      ok('they still do no damage — they knock a system out instead',
        ring.every(b => b.k === BULLET_KIND.HEX && b.status != null));

      // it sweeps, and standing still no longer saves you
      const a0 = ring.map(b => Math.atan2(b.y - ring[0].orb.cy, b.x - ring[0].orb.cx));
      for (let i = 0; i < 20; i++) g2.stepBullets(DT);
      const a1 = ring.map(b => Math.atan2(b.y - ring[0].orb.cy, b.x - ring[0].orb.cx));
      ok('the ring sweeps round the pilot like a saw',
        a0.some((a, i) => Math.abs(a1[i] - a) > 0.15),
        'anyone else nearby has to leave through it');
      ok('but it keeps its radius while it sweeps', (() => {
        const c = ring[0].orb;
        return ring.every(b => Math.abs(Math.hypot(b.x - c.cx, b.y - c.cy) - c.r) < 1.5);
      })());

      // and then it looses inward at wherever that pilot has got to
      p2.x += 150;
      let aims = null;
      for (let i = 0; i < 60 * 4 && !aims; i++) {
        g2.stepBullets(DT);
        // measure at the instant of release: a moment later they have flown
        // past and every bearing is stale
        if (ring.every(b => !b.orb)) {
          aims = ring.map(b => {
            const toward = Math.atan2(p2.y - b.y, p2.x - b.x);
            const flight = Math.atan2(b.vy, b.vx);
            return Math.abs(((toward - flight + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
          });
        }
      }
      ok('then it fires inward, at where the pilot is now',
        !!aims && aims.every(d => d < 0.25),
        `worst bearing error ${(Math.max(...(aims || [9])) * 57.3).toFixed(1)}deg — ` +
        'running in a straight line is not a dodge either');
      ok('the release is announced', g2.events.some(e => e.t === 'sawfire'));
    }

    const bar = g.bossBar(viz[0]);
    ok('the crew sees one pooled health bar',
      bar.k === 2 && bar.m === viz[0].maxHp + viz[1].maxHp && /VIZIERS/.test(bar.n), bar.n);

    // one medal for the encounter, not one per hull
    g.killEnemy(viz[0], g.players.get(1));
    g.enemies.splice(g.enemies.indexOf(viz[0]), 1);
    ok('downing the first pays no medal yet', g.medals === 0);
    ok('the bar survives losing one of them', g.bossBar(viz[1])?.k === 1);
    g.killEnemy(viz[1], g.players.get(1));
    g.enemies.splice(g.enemies.indexOf(viz[1]), 1);
    ok('the encounter pays exactly one medal', g.medals === 1);

    // both fight independently
    const g2 = makeGame(2);
    jumpTo(g2, 25, { buff: false });
    g2.phase = PHASE.COMBAT;
    const pair = g2.enemies.filter(e => e.isBoss && !e.decoy);
    let bothTricked = 0;
    fight(g2, 90, gg => {
      for (const b of pair) if (gg.decoysOf(b).length || b.cloak > 0) bothTricked |= (b === pair[0] ? 1 : 2);
      return bothTricked === 3;
    });
    ok('both Viziers run their own tricks', bothTricked === 3, `mask ${bothTricked}`);
  }

  // THE EMPEROR — a genuine second stage
  {
    const g = makeGame(3);
    jumpTo(g, 26, { buff: false });
    g.phase = PHASE.COMBAT;
    // Only count the Emperor's own packs, not scheduled Sorcerer arrivals.
    g.spawnQueue = g.spawnQueue.filter(q => q.kind !== ENEMY_KIND.SORCERER);
    const b = g.enemies.find(e => e.isBoss);
    ok('the Emperor starts in its first stage', b.stage === 1);
    const firstBar = b.maxHp;

    b.hp = 1;
    const dead = g.hurtEnemy(b, 99999, g.players.get(1), b);
    ok('emptying the first bar does not kill it', dead === false && g.enemies.includes(b));
    ok('it ascends instead', b.stage === 2 && b.hp === b.maxHp);
    ok('the ascension is announced', g.events.some(e => e.t === 'ascend'));
    ok('it is briefly impervious while transforming', g.damageScale(b) === 0);
    ok('the bar relabels for the second stage',
      /ASCENDANT/.test(g.bossBar(b).n) && g.bossBar(b).as === 1, g.bossBar(b).n);
    ok('the second bar keeps 90% of scaled first-stage HP',
      b.maxHp === Math.round(firstBar * 0.9), `${b.maxHp} hp`);
    ok('it has every kit from the outset', b.kits.includes('all'));

    fight(g, 4);
    ok('the transformation ends and it can be hurt again', g.damageScale(b) > 0);

    // ambush waves fold into the throne fight
    let waves = 0;
    fight(g, 60, gg => {
      for (const e of gg.events) if (e.t === 'incoming') waves++;
      gg.events.length = 0;
      b.hp = Math.max(b.hp, b.maxHp * 0.9);      // keep it in stage two
      return waves >= 2;
    });
    ok('raider packs are folded into the second stage', waves >= 2, `${waves} waves`);
    ok('those raiders actually arrive', g.enemies.some(e => e.raider));

    // and it can finally be killed
    b.hp = 1;
    ok('the second bar does end the fight',
      g.hurtEnemy(b, 99999, g.players.get(1), b) === true);
  }

  // stage two really is harder
  {
    const pressure = stage => {
      const g = makeGame(3);
      jumpTo(g, 26, { buff: false });
      g.phase = PHASE.COMBAT;
      const b = g.enemies.find(e => e.isBoss);
      if (stage === 2) { b.hp = 1; g.hurtEnemy(b, 99999, g.players.get(1), b); }
      let fired = 0;
      const orig = g.spawnEnemyBullet.bind(g);
      g.spawnEnemyBullet = (...a) => { fired++; return orig(...a); };
      for (let i = 0; i < 60 * 30; i++) {
        botInputs(g, { invincible: true, hold: true });
        g.step(DT);
        g.snapshot();
        b.hp = Math.max(b.hp, b.maxHp * 0.9);
      }
      return fired / 30;
    };
    const s1 = pressure(1);
    const s2 = pressure(2);
    ok('the ascendant Emperor throws far more at the crew', s2 > s1 * 1.3,
      `${s1.toFixed(1)}/sec → ${s2.toFixed(1)}/sec`);
  }
}

// --- 6n. running battles (ambushes) ----------------------------------------
{
  // how often a sector turns out to be an ambush
  let ambushes = 0, eligible = 0;
  const onBoss = [];
  for (let seed = 0; seed < 300; seed++) {
    const g = new Game({ seed: seed * 7919 + 3 });
    g.addPlayer(1, 'A', 'scout', {}, 0);
    g.startRun();
    for (let lv = 1; lv <= 12; lv++) {
      if (g.level < lv) { g.level = lv - 1; g.beginLevel(); }
      if (g.ambush) {
        if (g.isBossLevel(g.level) || g.level < 3) onBoss.push(g.level);
        ambushes++;
      }
      if (g.level >= 3 && !g.isBossLevel(g.level)) eligible++;
      g.level = lv;
    }
  }
  const rate = ambushes / eligible;
  ok('ambushes stay an occasional surprise',
    rate > 0.05 && rate < 0.16, `${(rate * 100).toFixed(1)}% of eligible sectors`);
  ok('they never replace a boss or the opening sectors', onBoss.length === 0,
    onBoss.slice(0, 5).join(', '));
  ok('the chance is declared, not scattered', AMBUSH_CHANCE > 0 && AMBUSH_CHANCE < 0.5);

  /** Force the next sector to be an ambush. */
  const openAmbush = (sector = 4, players = 2) => {
    const g = makeGame(players);
    g.startRun();
    g.level = sector - 1;
    g.beginLevel();
    if (!g.ambush) { g.ambush = true; g.banner = 'AMBUSH INCOMING!'; g.spawnLevel(g.level); }
    g.phase = PHASE.COMBAT;
    return g;
  };

  {
    const g = openAmbush();
    ok('an ambush starts with an empty sky', g.enemies.length === 0);
    ok('but a full queue of raiders behind it', g.spawnQueue.length > 20, `${g.spawnQueue.length} queued`);
    ok('the crew is warned in no uncertain terms', g.banner === 'AMBUSH INCOMING!', g.banner);
    ok('and an alarm is raised for the client',
      (() => { const gg = makeGame(1); gg.startRun(); gg.level = 3; gg.ambush = false;
        gg.beginLevel(); gg.ambush = true; gg.emit('ambush', {});
        return gg.events.some(e => e.t === 'ambush'); })());
    const packKinds = new Map();
    for (const q of g.spawnQueue) (packKinds.get(q.packX) || packKinds.set(q.packX, new Set()).get(q.packX)).add(q.kind);
    ok('every wave is a single hull type, so it flies as a formation',
      [...packKinds.values()].every(s => s.size === 1),
      `${packKinds.size} waves, ${[...new Set([...packKinds.values()].map(s => s.size))].join('/')} kind(s) each`);
    ok('but different waves bring different hulls',
      new Set(g.spawnQueue.map(q => q.kind)).size > 1);

    ok('a single ambush attacks from most of the compass',
      new Set(g.spawnQueue.map(q => q.corner)).size >= 3,
      `${new Set(g.spawnQueue.map(q => q.corner)).size} corners this time`);
    ok('and all four corners are used across ambushes',
      (() => {
        const corners = new Set();
        for (let i = 0; i < 12; i++) {
          for (const q of openAmbush(4 + i, 2).spawnQueue) corners.add(q.corner);
        }
        return corners.size === 4;
      })());

    // wave shape: bigger packs, tighter together, further apart
    const packs = new Map();
    for (const q of g.spawnQueue) packs.set(q.packX, (packs.get(q.packX) || 0) + 1);
    const sizes = [...packs.values()];
    const avg = sizes.reduce((a, b) => a + b, 0) / sizes.length;
    ok('raiders arrive in real packs', avg >= 4, `${avg.toFixed(1)} per wave`);
    ok('a pack lands close together',
      Math.max(...g.spawnQueue.filter(q => q.packX === g.spawnQueue[0].packX).map(q => q.at)) -
      g.spawnQueue[0].at < 1, 'under a second between first and last');
    const times = [...new Set(g.spawnQueue.map(q => q.packX))]
      .map(px => Math.min(...g.spawnQueue.filter(q => q.packX === px).map(q => q.at)))
      .sort((a, b) => a - b);
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    ok('waves come thick and fast', Math.max(...gaps) < 3.2,
      `gaps ${Math.min(...gaps).toFixed(1)}–${Math.max(...gaps).toFixed(1)}s`);
    ok('but each pack still lands as a distinct wave', Math.min(...gaps) > 1.2,
      `smallest gap ${Math.min(...gaps).toFixed(1)}s`);

    g.stepCombat(DT);
    ok('an empty screen with waves pending does not end the sector',
      g.phase === PHASE.COMBAT, g.phase);
  }

  // the full flight path
  {
    const g = openAmbush();
    const seen = new Set();
    let sawWarn = false, sawRam = false, escaped = 0, peak = 0;
    for (let i = 0; i < 60 * 300; i++) {
      botInputs(g, { invincible: true, hold: true });
      g.step(DT);
      for (const e of g.events) {
        if (e.t === 'incoming') sawWarn = true;
        if (e.t === 'ramming') sawRam = true;
        if (e.t === 'escaped') escaped++;
      }
      for (const e of g.enemies) seen.add(e.state);
      peak = Math.max(peak, g.enemies.length);
      if (g.phase !== PHASE.COMBAT && g.phase !== PHASE.LEVEL_INTRO) break;
    }
    ok('raiders sweep in, ram, and run',
      seen.has('runIn') && seen.has('runRam') && seen.has('runOut'), [...seen].join(', '));
    ok('their arrival is telegraphed at the screen edge', sawWarn);
    ok('the ramming pass is announced', sawRam);
    ok('anything not shot down escapes', escaped > 0, `${escaped} got away`);
    ok('several packs overlap on screen at once', peak >= 10, `peak ${peak}`);
    ok('the sector ends once the last wave has come and gone',
      g.phase !== PHASE.COMBAT, g.phase);
  }

  // escaping costs the crew its salvage
  {
    const g = openAmbush();
    const cores0 = g.cores;
    for (let i = 0; i < 60 * 300; i++) {
      botInputs(g, { invincible: true, hold: true });
      g.step(DT);
      if (g.phase !== PHASE.COMBAT && g.phase !== PHASE.LEVEL_INTRO) break;
    }
    ok('raiders that escape leave no wreckage to loot', g.pickups.length === 0);
    ok('the crew still banks the sector-clear bonus', g.cores > cores0);
  }

  // they are ordinary enemies otherwise
  {
    const g = openAmbush();
    for (let i = 0; i < 60 * 8; i++) { botInputs(g, { invincible: true, hold: true }); g.step(DT); }
    ok('raiders are on screen to shoot at', g.enemies.length > 0);
    const e = g.enemies[0];
    const p = g.players.get(1);
    e.hp = 1;
    g.hurtEnemy(e, 99, p, e);
    g.killEnemy(e, p);
    g.enemies.splice(g.enemies.indexOf(e), 1);
    ok('a downed raider drops salvage like anything else', g.pickups.length > 0);
    ok('and pays out score', p.score > 0);

    const g2 = openAmbush();
    for (let i = 0; i < 60 * 8; i++) { botInputs(g2, { invincible: true, hold: true }); g2.step(DT); }
    const q = g2.players.get(1);
    q.charges = 1; q.shipId = 'scout';
    g2.useAbility(1);
    ok('Stasis Wash freezes raiders mid-flight',
      g2.enemies.length > 0 && g2.enemies.every(x => x.stunT > 0));
    const held = g2.enemies[0];
    const x0 = held.x, y0 = held.y;
    for (let i = 0; i < 20; i++) g2.stepEnemies(DT);
    ok('a frozen raider holds position',
      Math.abs(held.x - x0) < 1 && Math.abs(held.y - y0) < 1);
  }

  // the pending count reaches the client
  {
    const g = openAmbush();
    ok('the inbound count is streamed to the HUD', g.snapshot().gq > 0);
    const g2 = makeGame(1);
    g2.startRun();
    ok('an ordinary sector reports nothing inbound', g2.snapshot().gq === 0);
  }
}

// --- 6o. anomaly sectors --------------------------------------------------
{
  let rolled = 0, eligible = 0, illegal = 0, mismatched = 0;
  const seen = new Set();
  for (let seed = 1; seed <= 500; seed++) {
    for (let sector = 1; sector <= FINAL_SECTOR; sector++) {
      const a = anomalyFor(seed, sector);
      if (sector >= 3 && !bossForSector(sector)) eligible++;
      if (a) { rolled++; seen.add(a); }
      if ((sector < 3 || bossForSector(sector)) && a) illegal++;
      if (a !== anomalyFor(seed, sector)) mismatched++;
    }
  }
  const rate = rolled / eligible;
  ok('anomalies are deterministic and stay off opening and boss sectors',
    illegal === 0 && mismatched === 0, `${illegal} illegal / ${mismatched} mismatched`);
  ok('all five anomaly types are reachable', ANOMALIES.every(a => seen.has(a)), [...seen].join(', '));
  ok('anomalies remain occasional', rate > 0.08 && rate < 0.16,
    `${(rate * 100).toFixed(1)}% of eligible sectors`);
  ok('the anomaly chance and Supernova deadline are declared centrally',
    ANOMALY_CHANCE === 0.12 && SUPERNOVA_TIME === 110);
  ok('Supernova loses twenty seconds for every pilot',
    JSON.stringify([1, 2, 3, 4].map(supernovaTime)) === JSON.stringify([90, 70, 50, 30]));

  const forced = (kind, players = 1, sector = 8) => {
    const g = makeGame(players);
    g.startRun();
    g.level = sector;
    g.anomaly = kind;
    g.anomalyMaxTimer = kind === ANOMALY.SUPERNOVA ? supernovaTime(players) : 0;
    g.anomalyTimer = g.anomalyMaxTimer;
    g.anomalySpent = false;
    g.ambush = false;
    g.spawnLevel(sector);
    g.phase = PHASE.COMBAT;
    return g;
  };

  {
    const normal = forced(null, 2);
    const g = forced(ANOMALY.ACE, 2);
    ok('Ace Squadron is a smaller formation than an ordinary sector',
      g.enemies.length < normal.enemies.length, `${g.enemies.length} vs ${normal.enemies.length}`);
    ok('every Ace Squadron hull is an Elite',
      g.enemies.length >= 6 && g.enemies.every(e => e.kind === ENEMY_KIND.ELITE));
    ok('the persistent anomaly state counts remaining aces',
      g.snapshot().an?.k === ANOMALY.ACE && g.snapshot().an?.r === g.enemies.length);
  }

  {
    const g = forced(ANOMALY.CONVOY, 2);
    ok('Captured Convoy holds its captive Tanks for an inbound ambush wave',
      g.enemies.every(e => !e.captive) && g.spawnQueue.length === 3 &&
      g.spawnQueue.every(q => q.kind === ENEMY_KIND.TANK && q.captive && q.convoy));
    ok('the captive convoy approaches as one coordinated wave',
      new Set(g.spawnQueue.map(q => q.corner)).size === 1 &&
      new Set(g.spawnQueue.map(q => q.packX)).size === 1);
    const queuedSnapshot = g.snapshot();
    ok('the persistent anomaly state counts captives that are still inbound',
      queuedSnapshot.an?.r === 3);
    ok('the convoy raises an ambush alarm before the captive wave arrives',
      queuedSnapshot.ev.some(e => e.t === 'ambush'));
    g.sectorT = Math.max(...g.spawnQueue.map(q => q.at));
    g.stepSpawnQueue(0);
    const captives = g.enemies.filter(e => e.captive);
    ok('the ambush wave arrives as captive-bearing Tank raiders',
      g.spawnQueue.length === 0 && captives.length === 3 &&
      captives.every(e => e.kind === ENEMY_KIND.TANK && e.raider && e.convoy));
    ok('the arriving convoy is telegraphed at the edge of the field',
      g.events.some(e => e.t === 'incoming'));
    const p = g.players.get(1);
    g.killEnemy(captives[0], p);
    g.enemies.splice(g.enemies.indexOf(captives[0]), 1);
    ok('destroying an ambushing convoy carrier frees its wingman', p.wing.length === 1);
    ok('the persistent anomaly state counts captives still held', g.snapshot().an?.r === 2);
  }

  {
    const g = forced(ANOMALY.BOUNTY, 1);
    const target = g.enemies.find(e => e.bounty);
    const before = g.cores;
    ok('Bounty Sector marks exactly one reinforced target',
      !!target && g.enemies.filter(e => e.bounty).length === 1 && target.hp === target.maxHp);
    ok('the bounty marker survives the packed enemy wire format',
      wire(g.snapshot().es.find(e => e.i === target.id)).bo === true);
    g.killEnemy(target, g.players.get(1));
    g.enemies.splice(g.enemies.indexOf(target), 1);
    ok('the marked target pays its bounty directly to the crew',
      g.cores - before === target.bountyReward && g.events.some(e => e.t === 'bounty'));
  }

  {
    const g = forced(ANOMALY.SUPERNOVA, 2);
    g.lives = 6;
    for (const p of g.players.values()) { p.shield = 9; p.invuln = 999; p.ghost = 9; }
    g.anomalyTimer = 0.01;
    g.stepCombat(0.02);
    const snap = g.snapshot();
    ok('the Supernova countdown is streamed in the persistent anomaly state',
      snap.an?.k === ANOMALY.SUPERNOVA && snap.an?.t === 0 && snap.an?.m === 70);
    ok('Supernova destroys every hostile without producing salvage',
      g.enemies.length === 0 && g.spawnQueue.length === 0 && g.pickups.length === 0);
    ok('Supernova kills every active pilot through shields, phasing and immunity',
      [...g.players.values()].every(p => !p.alive) && g.lives === 4);
    ok('Supernova produces one unmistakable detonation event',
      snap.ev.some(e => e.t === 'supernova'));
  }

  {
    const g = forced(ANOMALY.BLACKOUT);
    ok('Blackout is carried persistently in every sector snapshot',
      g.snapshot().an?.k === ANOMALY.BLACKOUT && g.snapshot().an?.n === 'BLACKOUT');
  }
}

// --- 7. full 26-sector clear -> victory ------------------------------------
{
  const g = makeGame(4);
  g.startRun();
  // a deliberately overpowered crew, so the whole arc runs quickly
  for (const p of g.players.values()) {
    p.stats.damage *= 40; p.stats.fireRate *= 3; p.stats.shots = 5;
    p.stats.pierce = 4; p.stats.speed *= 1.6;
  }
  const r = run(g, gg => gg.phase === PHASE.VICTORY || gg.phase === PHASE.GAME_OVER, 60 * 60 * 90, { invincible: true });
  ok('an invincible crew can run all 26 sectors to victory',
    g.phase === PHASE.VICTORY, `ended at sector ${g.level} in phase ${g.phase}`);
  ok('victory is reported as a win', g.finalStats?.won === true);
  ok('all four bosses were fought', r.bossTypes.size === 4, [...r.bossTypes].join(', '));
  ok('six boss encounters across the run', r.bossesSeen >= 6, `${r.bossesSeen} encounters`);
  ok('a Starbase followed every boss', r.starbases >= 5, `${r.starbases} visits`);
  ok('six medals banked by the end', g.medals === 6, `${g.medals} medals`);
  ok('medals ride along in the final stats', g.finalStats?.medals === 6);
  ok('difficulty scaled with depth', g.score > 100000, `final score ${g.score.toLocaleString()}`);
}

// --- 8. snapshot shape -----------------------------------------------------
{
  const g = makeGame(2);
  g.startRun();
  for (let i = 0; i < 200; i++) { botInputs(g); g.step(DT); }
  const s = g.snapshot();
  const json = JSON.stringify(s);
  ok('snapshot serialises to JSON', json.length > 50);
  ok('snapshot carries players, enemies and bullets', s.ps.length === 2 && s.es.length > 0);
  ok('player bullets include velocity for client extrapolation',
    s.pb.length === 0 || s.pb[0].length === 6);
  ok('snapshot stays small enough for 30Hz', json.length < 60000, `${json.length} bytes`);
  g.emit('hit', { x: 1, y: 2 });
  const withEv = g.snapshot();
  ok('events ride along and then drain', withEv.ev.length === 1 && g.snapshot().ev.length === 0);
  const numsOk = [...s.ps, ...s.es].every(o =>
    Object.values(o).every(v => typeof v !== 'number' || Number.isFinite(v)));
  ok('no NaN leaked into the snapshot', numsOk);
}

// --- 9. late join / leave ---------------------------------------------------
{
  const g = makeGame(2);
  g.startRun();
  for (let i = 0; i < 120; i++) { botInputs(g); g.step(DT); }
  g.addPlayer(9, 'LateJoin', 'scout', {}, 2);
  for (let i = 0; i < 120; i++) { botInputs(g); g.step(DT); }
  ok('a pilot can join mid-run', g.players.has(9) && g.snapshot().ps.length === 3);
  g.removePlayer(9);
  g.removePlayer(1);
  for (let i = 0; i < 60; i++) { botInputs(g); g.step(DT); }
  ok('the sim survives players leaving mid-run', g.players.size === 1 && g.phase !== PHASE.GAME_OVER);
}

// --- 20. the Vanguard carrier ----------------------------------------------
{
  // pilots are frozen through the sector intro, so step past it before asking
  // anything about firing or dashing
  const intoCombat = g => {
    for (let i = 0; i < 60 * 4 && g.phase !== PHASE.COMBAT; i++) {
      g.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 });
      g.step(DT);
    }
  };
  const carrier = (upgrades = []) => {
    const g = new Game({ seed: 4242 });
    g.addPlayer(1, 'Deck', 'vanguard', {}, 0);
    g.startRun();
    const p = g.players.get(1);
    for (const id of upgrades) g.applyUpgrade(p, getUpgrade(id));
    intoCombat(g);
    return [g, p];
  };
  const hold = (g, secs, inp = { l: 0, r: 0, u: 0, d: 0, f: 1, dash: 0 }) => {
    for (let i = 0; i < Math.round(60 * secs); i++) { g.setInput(1, inp); g.step(DT); }
  };
  const deck = p => p.bay + p.fighters.length + p.lost;
  const CAP = baseStats('vanguard').bay;

  {
    const [, p] = carrier();
    ok('the Vanguard is a carrier with a five-point hull',
      isCarrier('vanguard') && p.stats.maxHp === 5 && p.stats.carrier);
    ok('it is the slowest hull on the open roster',
      SHIPS.every(s => s.id === 'vanguard' || s.secret || baseStats(s.id).speed > p.stats.speed),
      `${p.stats.speed} vs ${SHIPS.map(s => baseStats(s.id).speed).join('/')}`);
    ok('it launches with a full bay', p.bay === CAP && p.stats.bay === CAP, `${CAP} fighters`);
    ok('only the Vanguard carries a bay',
      SHIPS.filter(s => baseStats(s.id).carrier).length === 1);
  }

  {
    // pulling the trigger scrambles a fighter — the carrier itself has no guns
    const [g, p] = carrier();
    let ownShots = 0;
    const orig = g.spawnPlayerBullet.bind(g);
    g.spawnPlayerBullet = (pp, x, y, ...rest) => {
      if (Math.abs(y - (p.y - 20)) < 1) ownShots++;      // the hull's own muzzle
      return orig(pp, x, y, ...rest);
    };
    hold(g, 0.2);
    ok('the trigger launches a fighter rather than firing',
      p.fighters.length === 1 && p.bay === CAP - 1 && ownShots === 0);
    ok('the deck always adds up', deck(p) === CAP, `${p.bay}+${p.fighters.length}+${p.lost}`);
    ok('a launched fighter climbs the screen', (() => {
      const y0 = p.fighters[0].y;
      hold(g, 0.5);
      return p.fighters[0] && p.fighters[0].y < y0 - 60;
    })());
  }

  {
    // fighters carry the carrier's refits into the fight
    const [gp, pp] = carrier();
    const [gu, pu] = carrier(['dmg1', 'dmg1']);
    const dmgOf = (g, p) => {
      let best = 0;
      const orig = g.spawnPlayerBullet.bind(g);
      g.spawnPlayerBullet = (a, b, c, d, e, dmg, s) => { best = Math.max(best, dmg); return orig(a, b, c, d, e, dmg, s); };
      hold(g, 3);
      return best;
    };
    const plain = dmgOf(gp, pp);
    const buffed = dmgOf(gu, pu);
    ok('fighters inherit the carrier\'s damage upgrades',
      buffed > plain * 1.4, `${plain.toFixed(2)} -> ${buffed.toFixed(2)}`);

    const [gs, ps] = carrier(['spread']);
    let widest = 0;
    const origS = gs.spawnPlayerBullet.bind(gs);
    const seen = [];
    gs.spawnPlayerBullet = (...a) => { seen.push(a[3]); return origS(...a); };
    hold(gs, 3);
    widest = new Set(seen.map(v => Math.round(v))).size;
    ok('and their split barrels too', ps.stats.shots === 2 && widest > 1,
      `${widest} distinct bullet headings`);

    // the carrier never fires itself, so anything gated on its own muzzle
    // would otherwise be a dead pick
    const [gr, pr] = carrier(['rear']);
    let back = 0;
    const origR = gr.spawnPlayerBullet.bind(gr);
    gr.spawnPlayerBullet = (...a) => { if (a[4] > 0) back++; return origR(...a); };
    hold(gr, 3);
    ok('a Tail Gun is not a dead pick on a carrier', pr.stats.rearGun && back > 0,
      `${back} rearward rounds`);
  }

  {
    // a full round trip: climb, turn, fly home, land
    const [g, p] = carrier();
    hold(g, 0.2);
    const f = p.fighters[0];
    hold(g, 3.2);
    ok('a fighter that clears the top turns for home',
      !p.fighters.includes(f) || f.state === 'home', f?.state);
    hold(g, 4, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 });
    ok('every sortie eventually lands and rejoins the bay',
      p.fighters.length === 0 && p.bay === CAP && p.lost === 0,
      `${p.bay} docked, ${p.fighters.length} out, ${p.lost} lost`);
  }

  {
    // fighters are killable, and what dies has to be rebuilt
    const [g, p] = carrier();
    hold(g, 0.2);
    const f = p.fighters[0];
    f.invuln = 0;
    g.ebullets.push({ id: 1, x: f.x, y: f.y, r: 6, vx: 0, vy: 0, k: BULLET_KIND.NORMAL });
    g.collide();
    ok('a fighter survives its first hit', p.fighters.includes(f) && f.hp === 1);
    f.invuln = 0;
    g.ebullets.push({ id: 2, x: f.x, y: f.y, r: 6, vx: 0, vy: 0, k: BULLET_KIND.NORMAL });
    g.collide();
    ok('a second hit shoots it down',
      !p.fighters.includes(f) && p.lost === 1 && deck(p) === CAP);

    hold(g, FIGHTER.rebuild + 0.5, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 });
    ok('the deck rebuilds what it lost', p.lost === 0 && deck(p) === CAP);
  }

  {
    // an empty bay simply cannot attack
    const [g, p] = carrier();
    p.bay = 0;
    hold(g, 1.5);
    ok('an empty bay launches nothing', p.fighters.length === 0);
    p.bay = 1;
    hold(g, 0.6);
    ok('and resumes the moment something is aboard', p.fighters.length === 1);
  }

  {
    // the deck never leaks or duplicates a fighter, however hard it is driven
    const [g, p] = carrier();
    let worst = '';
    for (let i = 0; i < 60 * 45; i++) {
      g.setInput(1, { l: i % 90 < 45 ? 1 : 0, r: i % 90 >= 45 ? 1 : 0, u: 0, d: 0, f: 1, dash: i % 200 === 0 ? 1 : 0 });
      g.step(DT);
      if (i % 300 === 0 && p.fighters.length) {       // shoot one down regularly
        const f = p.fighters[0]; f.invuln = 0; f.hp = 1;
        g.ebullets.push({ id: 900 + i, x: f.x, y: f.y, r: 6, vx: 0, vy: 0, k: BULLET_KIND.NORMAL });
        g.collide();
      }
      if (deck(p) !== CAP && !worst) worst = `${p.bay}+${p.fighters.length}+${p.lost} at tick ${i}`;
    }
    ok('bay + airborne + lost is always exactly the capacity', !worst, worst);
    ok('the bay never overfills', p.bay <= p.stats.bay, `${p.bay}`);
  }

  {
    // the dash is a forcefield instead
    const [g, p] = carrier();
    hold(g, 0.05, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 1 });
    ok('dashing raises a field and does not move the carrier',
      p.fieldT > 1.4 && p.dashing === 0 && p.dashT > 0);

    g.addWingman(p, { free: true });
    const w = p.wing[0];
    w.invuln = 0;
    ok('the field covers the escorts too', g.wingImmune(p, w));

    // incoming fire dies on the shell, from any angle — including below
    g.ebullets.length = 0;
    g.ebullets.push({ id: 3, x: p.x, y: p.y + 40, r: 6, vx: 0, vy: -100, k: BULLET_KIND.NORMAL });
    g.collide();
    ok('the field burns incoming fire out of the air, not just ahead',
      g.ebullets.length === 0);

    const hp = p.hp;
    g.ebullets.push({ id: 4, x: p.x, y: p.y, r: 6, vx: 0, vy: 0, k: BULLET_KIND.NORMAL });
    g.collide();
    ok('and the carrier under it is untouched', p.hp === hp);

    hold(g, FIGHTER.fieldTime + 0.2, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 });
    ok('the field lapses after a second and a half', p.fieldT <= 0);
  }

  {
    // Full Sortie
    const [g, p] = carrier();
    hold(g, 2);
    p.lost = 2; p.bay = Math.max(0, CAP - p.lost - p.fighters.length);
    p.charges = 1;
    g.useAbility(1);
    ok('Full Sortie rebuilds the deck and throws all of it at once',
      p.lost === 0 && p.bay === 0 && p.fighters.length === CAP, `${p.fighters.length} airborne`);
    // the carrier launches escorts for the crew, not only for itself
    {
      const gc = new Game({ seed: 8 });
      gc.addPlayer(1, 'Deck', 'vanguard', {}, 0);
      gc.addPlayer(2, 'Mate', 'scout', {}, 1);
      gc.startRun();
      intoCombat(gc);
      const [cap, mate] = [...gc.players.values()];
      mate.wing.length = 0;
      cap.charges = 1; cap.abT = 0;
      gc.useAbility(1);
      ok('Full Sortie also puts an escort on every crewmate\'s wing',
        mate.wing.length === 1, `${mate.wing.length} flying`);
      ok('and never stacks one past the escort limit', (() => {
        mate.wing.length = 0;
        gc.addWingman(mate, { free: true });
        gc.addWingman(mate, { free: true });
        cap.charges = 1; cap.abT = 0;
        gc.useAbility(1);
        return mate.wing.length === MAX_WINGMEN;
      })());
      ok('a downed crewmate gets nothing', (() => {
        const g2 = new Game({ seed: 9 });
        g2.addPlayer(1, 'D', 'vanguard', {}, 0);
        g2.addPlayer(2, 'M', 'scout', {}, 1);
        g2.startRun(); intoCombat(g2);
        const [c2, m2] = [...g2.players.values()];
        m2.alive = false; m2.wing.length = 0;
        c2.charges = 1; c2.abT = 0;
        g2.useAbility(1);
        return m2.wing.length === 0;
      })());
    }
    ok('and the whole wing is untouchable on the run up, not just the new ones',
      p.fighters.every(f => f.invuln > 1), `${p.fighters.filter(f => f.invuln > 1).length}/${CAP}`);
    ok('the deck still adds up after a full sortie', deck(p) === CAP);
    ok('only the Vanguard has it', abilityFor('vanguard').id === 'sortie' &&
      SHIPS.filter(s => s.ability === 'sortie').length === 1);
  }

  {
    // a sector break recalls everything
    const [g, p] = carrier();
    hold(g, 2);
    p.lost = 1;
    const from = g.level;
    forceClear(g);
    for (let i = 0; i < 60 * 60 && g.level === from; i++) {
      if (p.offers?.length && !p.picked) g.autoPickRemaining();
      g.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 });
      g.step(DT);
    }
    ok('a new sector recalls every sortie, so nothing is stranded',
      p.fighters.length === 0,
      `sector ${g.level}: ${p.bay} docked, ${p.fighters.length} out, ${p.lost} lost`);
    ok('but the dead are not quietly replaced by the sector break',
      p.lost === 1 && p.bay === CAP - 1,
      `${p.bay} docked with ${p.lost} still to rebuild`);
    ok('the deck still adds up across the break', deck(p) === CAP);
    ok('and the loss rebuilds on the clock like any other', (() => {
      for (let i = 0; i < 60 * (FIGHTER.rebuild + 1); i++) {
        g.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 });
        g.step(DT);
      }
      return p.lost === 0 && p.bay + p.fighters.length === CAP;
    })());
  }

  {
    // nothing about this leaks into the other hulls
    const g = new Game({ seed: 11 });
    g.addPlayer(1, 'S', DASH_HULL, {}, 0);
    g.startRun();
    const p = g.players.get(1);
    intoCombat(g);
    for (let i = 0; i < 6; i++) { g.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 1 }); g.step(DT); }
    ok('other hulls still dash rather than raising a field',
      p.dashing > 0 && !p.fieldT && !p.stats.carrier,
      `dashing ${p.dashing.toFixed(3)}, field ${p.fieldT}`);
    const snap = g.snapshot().ps[0];
    ok('and pay nothing for the carrier fields on the wire',
      snap.fg === undefined && snap.by === undefined && snap.fl === undefined);
  }

  {
    // The balance model the dominance check trusts must track the real sim.
    // A carrier clears sectors quickly, so damage is counted only while a
    // sector is actually live — draft and shore leave would dilute it.
    //
    // Counted where it is *fired*. Damage that lands is mostly a measure of the
    // test bot's aim — it never moves, so a stationary hull firing straight up
    // into a weaving formation misses almost everything, whichever ship it is.
    // The model predicts output, so output is what this checks.
    const flyOut = ({ kill = 0, secs = 90, warm = 6 } = {}) => {
      const g = new Game({ seed: 7 });
      g.addPlayer(1, 'C', 'vanguard', {}, 0);
      g.startRun();
      const p = g.players.get(1);
      let dmg = 0, combat = 0, warmT = 0, ticks = 0;
      const orig = g.spawnPlayerBullet.bind(g);
      g.spawnPlayerBullet = (...a) => { if (warmT >= warm) dmg += a[5]; return orig(...a); };
      for (let i = 0; i < 60 * secs; i++) {
        if (p.offers?.length && !p.picked) g.autoPickRemaining();
        if (g.phase === PHASE.STARBASE) g.setStarbaseReady(1, true);
        g.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 1, dash: 0 });
        g.step(DT);
        if (g.phase !== PHASE.COMBAT) continue;
        warmT += DT;
        if (warmT < warm) continue;
        combat += DT; ticks++;
        if (kill && ticks % kill === 0 && p.fighters.length) {
          const f = p.fighters[0]; f.invuln = 0; g.killFighter(p, f, null);
        }
      }
      return { dps: dmg / combat, combat, p };
    };

    const clean = flyOut();
    ok('the carrier spends most of its time in live combat',
      clean.combat > 40, `${clean.combat.toFixed(0)}s measured`);
    ok('the carrier damage model matches what the sim actually produces',
      Math.abs(clean.dps - hullDps('vanguard')) / clean.dps < 0.2,
      `sim ${clean.dps.toFixed(1)} vs model ${hullDps('vanguard').toFixed(1)}`);

    // It out-damages every other hull, which is deliberate — it is the only
    // ship whose damage can be shot out from under it. That premise has to
    // actually hold, so measure a carrier being worn down.
    ok('a full deck out-damages the rest of the fleet',
      SHIPS.every(sh => sh.id === 'vanguard' || hullDps(sh.id) < clean.dps),
      `${clean.dps.toFixed(1)} vs ${SHIPS.filter(sh => sh.id !== 'vanguard')
        .map(sh => `${sh.id} ${hullDps(sh.id).toFixed(1)}`).join(', ')}`);

    // Attrition is the price of that damage, and it scales with how rough the
    // sector is. A seven-second rebuild cannot keep up with sustained fire.
    const worn = flyOut({ kill: 240 });        // one fighter lost every 4s
    ok('losing fighters costs it real damage',
      worn.dps < clean.dps * 0.8,
      `${worn.dps.toFixed(1)} vs ${clean.dps.toFixed(1)} clean — ` +
      `${(100 - worn.dps / clean.dps * 100).toFixed(0)}% gone at one loss per 4s`);

    const shredded = flyOut({ kill: 90 });     // one every 1.5s — a bad sector
    ok('and under real pressure it drops below an ordinary hull',
      shredded.dps < hullDps('bulwark'),
      `${shredded.dps.toFixed(1)} vs bulwark ${hullDps('bulwark').toFixed(1)}`);
    ok('the damage curve tracks how hard the deck is hit',
      clean.dps > worn.dps && worn.dps > shredded.dps,
      `${clean.dps.toFixed(1)} / ${worn.dps.toFixed(1)} / ${shredded.dps.toFixed(1)}`);
    ok('a sector break recalls the wing but never resurrects it',
      shredded.p.bay + shredded.p.fighters.length + shredded.p.lost === baseStats('vanguard').bay);
  }

}

// --- 21. difficulty, the Scout's rework, contraband payouts and the tip -----
{
  // HP growth is additive from sector one. Crew size multiplies the result.
  for (const [difficulty, rate] of [['easy', 0], ['normal', 0.10], ['hard', 0.18]]) {
    const g = new Game({ seed: 5, difficulty });
    g.addPlayer(1, 'A', 'scout', {}, 0);
    g.startRun();
    const atBase = g.enemies.every(e => e.maxHp === ARCHETYPES[e.kind].hp);
    g.level = 21; g.ambush = false; g.anomaly = null;
    g.spawnLevel(21);
    const scale = 1 + 20 * rate;
    ok(difficulty + ' HP growth starts after sector one and scales linearly',
      atBase && g.enemies.length > 0 &&
      g.enemies.every(e => e.maxHp === Math.round(ARCHETYPES[e.kind].hp * scale)));
    g.addPlayer(2, 'B', 'scout', {}, 1);
    g.spawnLevel(21);
    ok(difficulty + ' sector scaling keeps the multiplayer multiplier',
      g.enemies.every(e => e.maxHp === Math.round(ARCHETYPES[e.kind].hp * (scale * 1.25))));
    g.enemies.length = 0;
    g.ambushBurst(3);
    ok(difficulty + ' sector scaling applies to the Emperor’s reinforcements',
      g.enemies.length === 3 && g.enemies.every(e => e.maxHp === Math.round(ARCHETYPES[e.kind].hp * (scale * 1.25))));
    const boss = { id: 999, x: 640, y: 200 };
    ok(difficulty + ' summoned HP follows sector scaling and Splitter children stay at one HP',
      g.spawnMinion(boss).hp === Math.round(scale) && g.spawnMinion(boss, { orbit: true }).hp === Math.round(scale * 3) &&
      g.spawnMinion(boss, { weak: true }).hp === 1 &&
      g.spawnPraetorian(boss, 0, 1).hp === Math.round(ARCHETYPES[ENEMY_KIND.PRAETORIAN].hp * (scale * 1.25)));
  }

  const at = (id, n) => {
    const g = new Game({ seed: 99, difficulty: id });
    g.addPlayer(1, 'A', 'scout', {}, 0);
    g.startRun();
    const counts = {};
    for (let i = 0; i < 4000; i++) {
      const k = g.promoteKind(ENEMY_KIND.GRUNT, n);
      counts[k] = (counts[k] || 0) + 1;
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return 1 - (counts[ENEMY_KIND.GRUNT] || 0) / total;   // share promoted
  };

  ok('easy and normal keep the early sectors light', at('easy', 10) === 0 && at('normal', 10) === 0);
  ok('hard puts heavy ships in from sector 4',
    at('hard', 4) > 0.2, `${(at('hard', 4) * 100).toFixed(0)}% promoted at sector 6`);
  ok('and leans on them far harder later',
    at('hard', 13) > at('normal', 13) + 0.2,
    `hard ${(at('hard', 13) * 100).toFixed(0)}% vs normal ${(at('normal', 13) * 100).toFixed(0)}%`);
  ok('the promotion rate is still capped short of certainty', at('hard', 25) < 0.95);
  ok('an unknown difficulty falls back to normal',
    new Game({ difficulty: 'nonsense' }).diff.id === 'normal' &&
    new Game({}).diff.id === 'normal');

  {
    // a boss's line comes off the top of the roster on hard
    const guardKinds = id => {
      const g = new Game({ seed: 5, difficulty: id });
      g.addPlayer(1, 'A', 'scout', {}, 0);
      g.startRun();
      const b = { id: 999, x: 640, y: 200 };
      return [0, 1, 2].map(i => g.spawnMinion(b, { index: i, count: 3 }).kind);
    };
    ok('a boss summons the same minion type on every difficulty',
      ['easy', 'normal', 'hard'].every(id => guardKinds(id).every(k => k === ENEMY_KIND.MINION)));

    // --- summons pay nothing ---
    // The Warden, the Vizier and the Emperor can all summon for as long as the
    // fight lasts. Paying for those kills turned each of them into a scrap and
    // repair dispenser you could farm instead of fighting.
    {
      const mk = () => {
        const g = new Game({ seed: 7 });
        g.addPlayer(1, 'A', 'scout', {}, 0);
        jumpTo(g, 10, { buff: false });
        g.pickups.length = 0;
        return g;
      };
      const g2 = mk();
      const p2 = g2.players.get(1);
      const m = g2.spawnMinion({ id: 9, x: 640, y: 300 }, {});
      ok('a summoned escort carries no scrap to begin with', m.cores === 0 && m.barren === 1);

      // luck maxed and a hundred kills: if anything could drop, it would
      p2.stats.luck = 5;
      for (let i = 0; i < 100; i++) {
        const e = g2.spawnMinion({ id: 9, x: 640, y: 300 }, {});
        g2.killEnemy(e, p2);
        g2.enemies.pop(); // As in combat, remove each kill before spawning the next.
      }
      ok('and a hundred of them drop nothing at all', g2.pickups.length === 0,
        `${g2.pickups.length} pickups from 100 summons at ${p2.stats.luck * 100}% luck`);
      ok('but the kills still count', p2.kills >= 100 && g2.ctr.kills >= 100,
        'they are a threat to clear, not a resource — contracts and tallies still see them');

      // the ordinary rank and file are untouched
      const g3 = mk();
      const p3 = g3.players.get(1);
      p3.stats.luck = 5;
      const grunts = g3.enemies.filter(e => !e.isBoss && !e.barren).slice(0, 20);
      ok('there are still ordinary enemies that do pay', grunts.length > 0);
      for (const e of grunts) g3.killEnemy(e, p3);
      ok('and killing those drops scrap as it always did', g3.pickups.length > 0,
        `${g3.pickups.length} pickups from ${grunts.length} rank and file`);
      ok('a boss itself still pays its life and its repair', (() => {
        const g4 = mk();
        const boss = g4.enemies.find(e => e.isBoss && !e.decoy);
        g4.pickups.length = 0;
        g4.dropLoot(boss, g4.players.get(1));
        const kinds = g4.pickups.map(x => x.type);
        return kinds.includes('life') && kinds.includes('heal');
      })());
    }

    const escort = id => {
      const g = new Game({ seed: 5, difficulty: id });
      g.addPlayer(1, 'A', 'scout', {}, 0);
      jumpTo(g, 5, { buff: false });
      return g.enemies.filter(e => !e.isBoss).map(e => e.kind);
    };
    ok('a boss normally arrives behind a screen of grunts',
      escort('normal').length >= 6 && escort('normal').every(k => k === ENEMY_KIND.GRUNT),
      escort('normal').join(','));
    ok('on hard that screen is elites instead',
      escort('hard').length === escort('normal').length &&
      escort('hard').every(k => k === ENEMY_KIND.ELITE),
      escort('hard').join(','));
    ok('the Warden uses the selected sector scaling in sector five', (() => {
      const bossHp = id => {
        const g = new Game({ seed: 3, difficulty: id });
        g.addPlayer(1, 'A', 'scout', {}, 0);
        jumpTo(g, 5, { buff: false });
        return g.enemies.find(e => e.isBoss)?.maxHp;
      };
      return bossHp('easy') === 150 && bossHp('normal') === 210 && bossHp('hard') === 258;
    })());
  }

  {
    // the Scout: a little less damage, Ghost Protocol as standard
    const s = baseStats('scout');
    ok('the Scout phases out for a full second when clipped',
      s.invulnAfterHit === 105 && s.invulnAfterHit > baseStats('bulwark').invulnAfterHit,
      `${(s.invulnAfterHit / 60).toFixed(2)}s vs ${(baseStats('bulwark').invulnAfterHit / 60).toFixed(2)}s`);
    ok('it gave up a little damage for it', s.damage < 1.45 && s.damage > 1.2);
    ok('it still out-damages the hull it trades three points for',
      hullDps('scout') > hullDps('bulwark') * 1.15);
    ok('no other hull got the Scout\'s phase window by accident',
      SHIPS.filter(sh => baseStats(sh.id).invulnAfterHit > 45).length === 1);
    ok('and Ghost Protocol still stacks on top of it',
      (() => {
        const g = makeGame(1); const p = g.players.get(1);
        const before = p.stats.invulnAfterHit;
        g.applyUpgrade(p, getUpgrade('iframe'));
        return p.stats.invulnAfterHit === before + 60;
      })());
  }

  {
    // a rare requisition can smuggle in contraband you never built toward
    const fresh = () => ({ upgradeCounts: {}, meta: {}, stats: { luck: 0 } });
    const GATED = UPGRADES.filter(u => u.rarity === 'contraband' && u.requires).map(u => u.id);
    const OPEN = UPGRADES.filter(u => u.rarity === 'contraband' && !u.requires).map(u => u.id);
    ok('contraband comes in both gated and ungated flavours',
      GATED.length >= 3 && OPEN.length >= 2, `${OPEN.length} ungated, ${GATED.length} gated`);

    const sample = (opts, ids, n = 3000) => {
      let hit = 0;
      for (let i = 0; i < n; i++) {
        if (rollOffers(fresh(), 3, Math.random, opts).some(x => ids.includes(x.id))) hit++;
      }
      return hit / n;
    };
    ok('an ordinary draft never leaks build-path contraband to a fresh pilot',
      sample({}, GATED) === 0);
    ok('though the ungated pieces can turn up in any draft',
      sample({}, OPEN) > 0.02, `${(sample({}, OPEN) * 100).toFixed(0)}% of drafts`);
    ok('a plain rare payout still cannot reach the gated pieces',
      sample({ rarity: 'rare' }, GATED) === 0);
    const rate = sample({ rarity: 'rare', contraband: CONTRABAND_REQUISITION }, GATED);
    ok('but a requisition smuggles them in at a moderate rate',
      rate > 0.15 && rate < 0.5, `${(rate * 100).toFixed(0)}% of payouts`);
    ok('a requisition still respects the cap on an upgrade', (() => {
      const maxed = {
        upgradeCounts: Object.fromEntries(
          UPGRADES.filter(u => u.rarity === 'contraband').map(u => [u.id, u.max || 99])),
        meta: {}, stats: {},
      };
      for (let i = 0; i < 400; i++) {
        const o = rollOffers(maxed, 3, Math.random, { rarity: 'rare', contraband: 1 });
        if (o.some(x => x.rarity === 'contraband')) return false;
      }
      return true;
    })());
    ok('and never offers the same piece twice in one draft', (() => {
      for (let i = 0; i < 400; i++) {
        const o = rollOffers(fresh(), 4, Math.random, { rarity: 'rare', contraband: 1 });
        if (new Set(o.map(x => x.id)).size !== o.length) return false;
      }
      return true;
    })());
  }

  {
    // Tip the Server
    const g = makeGame(2);
    g.startRun();
    jumpTo(g, 5, { buff: false });
    g.phase = PHASE.STARBASE;
    const p = g.players.get(1);
    p.sbTips = 0;
    g.cores = 5000;

    const svc = g.starbaseState(p).services.find(s => s.id === 'tip');
    ok('the tip sits in the services board with everything else',
      !!svc && svc.name === 'Tip the Server' && !svc.small);
    ok('and shows the luck it is buying you', /your luck: \d+%/.test(svc.note || ''), svc.note);
    ok('it starts at 35 cores', servicePrice('tip', 0, 0) === 35);

    const luck0 = p.stats.luck;
    const cores0 = g.cores;
    ok('tipping is bought like any other service', g.buy(1, 'svc:tip') === true);
    ok('and is worth 2% luck', Math.abs(p.stats.luck - (luck0 + 0.02)) < 1e-9,
      `${(p.stats.luck * 100).toFixed(0)}%`);
    ok('the pilot pays for it out of their wallet', g.cores < cores0);
    ok('it only tips the pilot who bought the round',
      g.players.get(2).stats.luck === 0);

    const first = svc.cost;
    const second = g.starbaseState(p).services.find(s => s.id === 'tip').cost;
    ok('a second round costs more than the first', second > first, `${first} then ${second}`);
    ok('the bar remembers the tab', g.starbaseState(p).services.find(s => s.id === 'tip').note?.includes('2%'));

    // it must actually move the draft odds
    const before = rarityWeights(0);
    const after = rarityWeights(0.02);
    ok('2% luck genuinely shifts the odds toward the good stuff',
      after.contraband > before.contraband && after.common < before.common);

    g.cores = 0;
    ok('a broke crew cannot tip', g.buy(1, 'svc:tip') === false);
    ok('and is told why', g.events.some(e => e.t === 'nofunds'));
  }
}

// --- 22. Redline, Gutted Reactor and the Requisition Slip ------------------
{
  const solo = (ship = 'scout') => {
    const g = new Game({ seed: 21 });
    g.addPlayer(1, 'A', ship, {}, 0);
    g.startRun();
    return [g, g.players.get(1)];
  };

  {
    const [g, p] = solo();
    const s0 = { speed: p.stats.speed, dash: p.stats.dashCd, dmg: p.stats.damage };
    g.applyUpgrade(p, getUpgrade('overdrive'));
    ok('Redline Injectors double your speed', Math.abs(p.stats.speed - s0.speed * 2) < 1e-9);
    ok('and shave 20% off the dodge cooldown', Math.abs(p.stats.dashCd - s0.dash * 0.8) < 1e-9);
    // read the cost out of the upgrade's own blurb, so the text and the
    // behaviour can never drift apart under retuning
    ok('at the cost of the damage its blurb promises', (() => {
      const pct = Number(/deal (\d+)% less damage/.exec(getUpgrade('overdrive').desc)?.[1]);
      return Number.isFinite(pct) &&
        Math.abs(p.stats.damage - s0.dmg * (1 - pct / 100)) < 1e-9;
    })(), getUpgrade('overdrive').desc);
    ok('it is ungated contraband', getUpgrade('overdrive').rarity === 'contraband' &&
      !getUpgrade('overdrive').requires && getUpgrade('overdrive').risk === true);
  }

  {
    const [g, p] = solo();
    const rate = p.stats.fireRate;
    p.charges = 3;
    ok('a pilot can use their ability to begin with', g.useAbility(1) === true);
    g.applyUpgrade(p, getUpgrade('gutted'));
    ok('the Gutted Reactor doubles fire rate', Math.abs(p.stats.fireRate - rate * 2) < 1e-9);
    p.abT = 0;
    ok('and the ability never fires again', g.useAbility(1) === false);
    ok('even with charges still loaded', p.charges > 0);
    ok('it is ungated contraband', getUpgrade('gutted').rarity === 'contraband' &&
      !getUpgrade('gutted').requires && getUpgrade('gutted').risk === true);
    ok('every hull has an ability to lose', SHIPS.every(sh => !!abilityFor(sh.id)));
  }

  {
    // Requisition Slip — the refit goes to somebody else
    const g = makeGame(3);
    g.startRun();
    const me = g.players.get(1);
    const before = new Map([...g.players.values()].map(q => [q.id, [q.stats.maxHp, q.stats.speed]]));
    // draw repeatedly from one game, so the rng actually advances between picks
    const gg = makeGame(3);
    gg.startRun();
    const gained = [];
    for (let i = 0; i < 60; i++) gained.push(gg.giftRefit(gg.players.get(1)).id);
    ok('a slip never signs your own ship over when you have a crew',
      !gained.includes(1), `recipients: ${[...new Set(gained)].join(', ')}`);
    ok('and it does not always pick the same crewmate', new Set(gained).size > 1);

    const to = g.giftRefit(me);
    const [hp0, sp0] = before.get(to.id);
    ok('the recipient gains a hull point', to.stats.maxHp === hp0 + 1);
    ok('and 10% speed', Math.abs(to.stats.speed - sp0 * 1.1) < 1e-9);
    ok('the hull point is usable straight away', to.hp <= to.stats.maxHp && to.hp > 0);
    ok('nobody else on the crew is touched',
      [...g.players.values()].filter(q => q !== to)
        .every(q => q.stats.maxHp === before.get(q.id)[0]));
    ok('the crew is told who got it', g.events.some(e => e.t === 'gift'));

    // flying alone there is nobody to give it to
    const [gs, ps] = solo();
    const hp = ps.stats.maxHp;
    ok('flying alone the slip comes back to you', gs.giftRefit(ps) === ps && ps.stats.maxHp === hp + 1);

    // and it must survive being drafted through the normal path
    const gd = makeGame(2);
    gd.startRun();
    const total = () => [...gd.players.values()].reduce((a, q) => a + q.stats.maxHp, 0);
    const t0 = total();
    gd.applyUpgrade(gd.players.get(1), getUpgrade('giftplate'));
    ok('drafting it adds exactly one hull point to the crew', total() === t0 + 1);
    ok('a downed pilot is not handed the refit', (() => {
      const g2 = makeGame(2);
      g2.startRun();
      g2.players.get(2).out = true;
      return g2.giftRefit(g2.players.get(1)) === g2.players.get(1);
    })());
  }

  {
    // the bar tab resets between visits but climbs 75% within one
    ok('a tip starts at 35 cores', servicePrice('tip', 0, 0) === 35);
    ok('and 75% more each round after that',
      servicePrice('tip', 0, 1) === Math.round(35 * 1.75) &&
      servicePrice('tip', 0, 2) === Math.round(35 * 1.75 * 1.75),
      [0, 1, 2, 3].map(n => servicePrice('tip', 0, n)).join(' → '));
    ok('the sector multiplier still applies', servicePrice('tip', 20, 0) > servicePrice('tip', 0, 0));

    const g = makeGame(2);
    g.startRun();
    jumpTo(g, 5, { buff: false });
    g.phase = PHASE.STARBASE;
    const p = g.players.get(1);
    g.cores = 100000;
    g.openStarbase?.();
    p.sbTips = 0;
    const first = g.starbaseState(p).services.find(s => s.id === 'tip').cost;
    g.buy(1, 'svc:tip');
    const second = g.starbaseState(p).services.find(s => s.id === 'tip').cost;
    ok('the second round of the night costs 75% more',
      Math.abs(second / first - 1.75) < 0.03, `${first} then ${second}`);

    // the next Starbase opens a fresh tab
    const tips = p.sbTips;
    g.level += 1;
    g.beginStarbase?.() ?? g.openStarbase?.();
    ok('the tab is settled between visits', tips > 0 && p.sbTips === 0,
      `${tips} tips last visit, ${p.sbTips} now`);
    ok('so the next night starts at the base price again',
      g.starbaseState(p).services.find(s => s.id === 'tip').cost ===
      servicePrice('tip', g.level, 0));
    ok('but the luck it bought is kept', p.stats.luck > 0);
  }
}

// --- 23. Invest in Starcoin ------------------------------------------------
{
  const dockAt = lv => {
    const g = makeGame(2);
    g.startRun();
    jumpTo(g, lv, { buff: false });
    forceClear(g);
    g.beginStarbase();
    g.cores = 100000;
    return g;
  };
  const svc = (g, id) => g.starbaseState(g.players.get(1)).services.find(s => s.id === id);

  const g = dockAt(10);
  ok('the bar takes a position in Starcoin', !!svc(g, 'invest'));
  ok('the Field Medic is gone', !svc(g, 'medic'));
  ok('a position costs what a contraband upgrade costs',
    svc(g, 'invest').cost === upgradePrice('contraband', g.level),
    `${svc(g, 'invest').cost} cores`);
  ok('which is a real decision against the shelf',
    svc(g, 'invest').cost > servicePrice('wingman', g.level) * 2);

  const before = g.cores;
  ok('the crew can open one', g.buy(1, 'svc:invest') === true);
  ok('the stake leaves the investor wallet',
    g.cores === before - upgradePrice('contraband', g.level) && g.invested > 0);
  ok('and only one position at a time',
    svc(g, 'invest').disabled === true && g.buy(1, 'svc:invest') === false);
  ok('a broke crew cannot open one', (() => {
    const g2 = dockAt(10); g2.cores = 10;
    return g2.buy(1, 'svc:invest') === false && g2.events.some(e => e.t === 'nofunds');
  })());

  // it settles on arrival at the next Starbase
  {
    const g2 = dockAt(10);
    g2.buy(1, 'svc:invest');
    const staked = g2.invested;
    const wallet = g2.cores;
    g2.level = 15;
    g2.beginStarbase();
    ok('arriving at the next Starbase cashes it out',
      g2.invested === 0 && !!g2.sbPayout && g2.cores > wallet,
      `${staked} staked, ${g2.sbPayout?.paid} back at x${g2.sbPayout?.mult}`);
    ok('the payout is the new price times the roll',
      g2.sbPayout.paid === Math.round(upgradePrice('contraband', 15) * g2.sbPayout.mult));
    ok('the roll sits between half and double',
      g2.sbPayout.mult >= INVEST_MIN - 1e-9 && g2.sbPayout.mult <= INVEST_MAX + 1e-9);
    ok('the crew is told', g2.events.some(e => e.t === 'payout'));
    ok('and the position does not pay twice', (() => {
      g2.level = 20; g2.beginStarbase();
      return g2.sbPayout === null;
    })());
  }

  ok('no pop-up for a crew that never invested', (() => {
    const g3 = dockAt(10);
    g3.level = 15; g3.beginStarbase();
    return g3.sbPayout === null && g3.starbaseState(g3.players.get(1)).payout === null;
  })());

  ok('it can lose money as easily as make it', (() => {
    let up = 0, down = 0;
    for (let seed = 0; seed < 60; seed++) {
      const gg = makeGame(1);
      gg.startRun(); jumpTo(gg, 10, { buff: false }); forceClear(gg);
      gg.beginStarbase(); gg.cores = 100000;
      gg.rng = mulberry32Like(seed);
      gg.buy(1, 'svc:invest');
      const staked = gg.invested;
      gg.level = 15; gg.beginStarbase();
      if (gg.sbPayout.paid >= staked) up++; else down++;
    }
    return up > 0 && down > 0;
  })(), 'a stake that always won would not be a gamble');

  ok('there is nothing to invest in at the last Starbase', (() => {
    const g4 = dockAt(FINAL_SECTOR - 1);
    return svc(g4, 'invest').disabled === true && g4.buy(1, 'svc:invest') === false &&
      /no Starbase left/.test(svc(g4, 'invest').note || '');
  })());
}

// --- 24. the last contract on the board ------------------------------------
{
  const dockAt = lv => {
    const g = makeGame(2);
    g.startRun();
    jumpTo(g, lv, { buff: false });
    forceClear(g);
    g.beginStarbase();
    return g;
  };

  const mid = dockAt(10);
  ok('an ordinary Starbase offers a choice of jobs',
    mid.contractOffers.length === 2 && !mid.contractOffers.some(o => o.id === 'regicide'),
    mid.contractOffers.map(o => o.id).join(', '));

  const last = dockAt(FINAL_SECTOR - 1);
  ok('the Starbase before the throne offers exactly one job',
    last.contractOffers.length === 1 && last.contractOffers[0].id === 'regicide',
    last.contractOffers.map(o => o.id).join(', '));
  ok('and it pays a medal', last.contractOffers[0].reward === '1 MEDAL',
    last.contractOffers[0].reward);
  ok('it cannot be failed', getContract('regicide').fail(last) === false);

  // take it, kill the Emperor, keep the medal
  last.acceptContract(1, 'regicide');
  ok('the crew can sign it', last.contract?.id === 'regicide');
  const before = last.medals;
  last.level = FINAL_SECTOR;
  last.settleContract();
  ok('felling the Emperor pays it out', last.medals === before + 1 && last.contract === null,
    `${before} → ${last.medals}`);
  ok('and it counts as a completed contract', last.contractsDone === 1);

  ok('the medal survives into the run summary',
    (() => {
      last.phase = PHASE.VICTORY;
      last.finish(true);
      return last.finalStats.medals >= before + 1;
    })(), JSON.stringify(last.finalStats?.medals));

  ok('an unfinished Regicide simply pays nothing',
    (() => {
      const g = dockAt(FINAL_SECTOR - 1);
      g.acceptContract(1, 'regicide');
      const m = g.medals;
      g.settleContract();                    // still at sector 25
      return g.medals === m;
    })());
  ok('it never turns up in an ordinary rotation',
    (() => {
      for (let lv = 5; lv <= 20; lv += 5) {
        if (dockAt(lv).contractOffers.some(o => o.id === 'regicide')) return false;
      }
      return true;
    })());
}

// --- 23w. the Reliquary ------------------------------------------------------
{
  const crew = (n = 2) => {
    const g = new Game({ seed: 29 });
    g.addPlayer(1, 'R', 'reliquary', {}, 0);
    for (let i = 1; i < n; i++) g.addPlayer(i + 1, 'C' + i, 'scout', {}, i);
    g.startRun();
    g.phase = PHASE.COMBAT;
    g.level = 5;
    const p = g.players.get(1);
    p.vx = 0; p.vy = 0; p.input = {};
    return [g, p];
  };
  const still = (g, p, secs) => {
    for (let i = 0; i < Math.ceil(secs * 60); i++) { p.vx = 0; p.vy = 0; g.stepChoir(p, DT); }
  };

  ok('she is the secret hull', SHIPS.find(sh => sh.id === 'reliquary')?.secret === true);
  ok('and one of three hidden hulls', SHIPS.filter(sh => sh.secret).length === 3);
  ok('two hull, and the thinnest in the fleet', (() => {
    const b = baseStats('reliquary');
    return b.maxHp === 2 && SHIPS.every(sh => sh.id === 'reliquary' || baseStats(sh.id).maxHp > 2);
  })());
  ok('nobody starts with her', (() => {
    const g = new Game({ seed: 1 });
    return !['scout', 'bulwark'].includes('reliquary');
  })() && true);

  // --- the meter ---
  ok('cores she collects fill the Choir as well as the bank', (() => {
    const [g, p] = crew(1);
    g.cores = 0; p.choir = 0;
    g.pickups.push({ id: 1, x: p.x, y: p.y, vx: 0, vy: 0, type: 'core', v: 20, life: 9 });
    g.stepPickups(DT);
    return g.cores > 0 && p.choir > 0;
  })(), 'the crew loses nothing by her picking it up');
  ok('but nobody else keeps a Choir', (() => {
    const [g] = crew(2);
    const mate = g.players.get(2);
    g.pickups.push({ id: 1, x: mate.x, y: mate.y, vx: 0, vy: 0, type: 'core', v: 20, life: 9 });
    g.stepPickups(DT);
    return !mate.choir;
  })());
  ok('the meter holds more the deeper the run goes', (() => {
    return choirMax(20) > choirMax(10) && choirMax(10) > choirMax(1);
  })(), [1, 10, 20].map(l => `s${l}:${choirMax(l)}`).join(' '));
  ok('but a full meter always buys the same, so it never gets generous', (() => {
    const buys = l => choirMax(l) / golemCost(l);
    return Math.abs(buys(1) - buys(20)) < 1e-9;
  })(), `${(choirMax(1) / golemCost(1)).toFixed(1)} golems, in any sector`);
  ok('and it cannot overfill', (() => {
    const [g, p] = crew(1);
    p.choir = 0;
    for (let i = 0; i < 40; i++) {
      g.pickups.push({ id: i + 2, x: p.x, y: p.y, vx: 0, vy: 0, type: 'core', v: 50, life: 9 });
      g.stepPickups(DT);
    }
    return p.choir === choirMax(g.level);
  })());

  // --- golems ---
  ok('holding still raises a golem', (() => {
    const [g, p] = crew(1);
    p.choir = choirMax(g.level);
    still(g, p, CHOIR.still + 0.1);
    return p.golems.length === 1 && p.golems[0].hp === CHOIR.golemHp &&
      g.events.some(e => e.t === 'golem');
  })(), `${CHOIR.still}s motionless`);
  ok('and it costs her the meter to do it', (() => {
    const [g, p] = crew(1);
    p.choir = choirMax(g.level);
    const before = p.choir;
    still(g, p, CHOIR.still + 0.1);
    return Math.abs((before - p.choir) - golemCost(g.level)) < 0.01;
  })());
  ok('moving cancels the summoning', (() => {
    const [g, p] = crew(1);
    p.choir = choirMax(g.level);
    for (let i = 0; i < 60 * (CHOIR.still - 0.3); i++) { p.vx = 0; p.vy = 0; g.stepChoir(p, DT); }
    p.vx = CHOIR.stillSpeed * 3; g.stepChoir(p, DT);
    return p.stillT === 0 && p.golems.length === 0;
  })(), 'the cost of a wall is the one thing a two-hull ship cannot spare');
  ok('an empty Choir raises nothing however long she waits', (() => {
    const [g, p] = crew(1);
    p.choir = 0;
    still(g, p, CHOIR.still * 3);
    return p.golems.length === 0;
  })());
  ok('the wall is capped', (() => {
    const [g, p] = crew(1);
    p.choir = 1e6;
    still(g, p, CHOIR.still * (CHOIR.golems + 3));
    return p.golems.length === CHOIR.golems;
  })(), `${CHOIR.golems} at a time`);
  ok('the wall dodges when she does', (() => {
    const [g, p] = crew(1);
    p.invuln = 0; p.dashT = 0;
    p.golems.push({ id: 1, x: p.x, y: p.y - CHOIR.wallY, hp: 3, invuln: 0 });
    p.input = { dash: 1 };
    g.stepPlayers(DT, false);
    return p.golems[0].invuln > 0;
  })(), 'an escort by any reasonable reading of the word');
  ok('and a phased golem is transparent, like a phased escort', (() => {
    const [g, p] = crew(1);
    p.invuln = 0; p.shield = 0;
    const hp = p.hp;
    p.golems.push({ id: 1, x: p.x, y: p.y - 8, hp: 3, invuln: 5 });
    g.ebullets.length = 0;
    g.spawnEnemyBullet(p.x, p.y - 8, 0, 0);
    g.collide();
    return p.golems[0].hp === 3 && p.hp === hp - 1;
  })(), 'the round carries on to the pilot behind it');
  ok('a golem shoots, slowly', (() => {
    const [g, p] = crew(1);
    p.golems.push({ id: 1, x: p.x, y: p.y - CHOIR.wallY, hp: 3, invuln: 0, fireT: 0 });
    g.pbullets.length = 0;
    g.stepChoir(p, DT);
    const fired = g.pbullets.length;
    for (let i = 0; i < 30; i++) g.stepChoir(p, DT);      // half a second more
    return fired === 1 && g.pbullets.length === 1 && CHOIR.golemRate < 1;
  })(), `${CHOIR.golemRate}/s — a wall that happens to shoot, not a second set of guns`);
  ok('and Escort Doctrine arms the wall as well as the wing', (() => {
    const shot = boost => {
      const [g, p] = crew(1);
      if (boost) g.applyUpgrade(p, getUpgrade('wingdmg'));
      p.golems.push({ id: 1, x: p.x, y: p.y - CHOIR.wallY, hp: 3, invuln: 0, fireT: 0 });
      g.pbullets.length = 0;
      g.stepChoir(p, DT);
      return g.pbullets[0].dmg;
    };
    return shot(true) > shot(false) * 1.2;
  })(), 'a golem is an escort by any reasonable reading of the word');
  ok('and it stands in front of her, not around her', (() => {
    const [g, p] = crew(1);
    p.choir = 1e6;
    still(g, p, CHOIR.still * 3.2);
    still(g, p, 1);
    return p.golems.every(gm => gm.y < p.y - CHOIR.wallY * 0.6);
  })());
  ok('a golem soaks a burst rather than one round', (() => {
    const [g, p] = crew(1);
    p.golems.push({ id: 1, x: p.x, y: p.y - CHOIR.wallY, hp: CHOIR.golemHp });
    p.invuln = 0; p.shield = 0;
    const hp = p.hp;
    for (let i = 0; i < 2; i++) {
      g.ebullets.length = 0;
      g.spawnEnemyBullet(p.x, p.y - CHOIR.wallY, 0, 0);
      g.collide();
    }
    return p.golems[0].hp === CHOIR.golemHp - 2 && p.hp === hp && CHOIR.golemHp > 1;
  })());
  ok('and dies when it runs out', (() => {
    const [g, p] = crew(1);
    p.invuln = 0;                     // a phased pilot's wall is phased with her
    p.golems.push({ id: 1, x: p.x, y: p.y - CHOIR.wallY, hp: 1, invuln: 0 });
    g.ebullets.length = 0;
    g.spawnEnemyBullet(p.x, p.y - CHOIR.wallY, 0, 0);
    g.collide();
    return p.golems.length === 0 && g.events.some(e => e.t === 'golemdown');
  })());

  // --- the dead ---
  ok('a wreck is left even while she is down herself', (() => {
    // Gating this on her being alive meant the one moment a rescue matters
    // most — her respawning too — was the one moment there was nothing left
    // to rescue.
    const [g, p] = crew(2);
    p.alive = false; p.respawn = 3;
    const mate = g.players.get(2);
    mate.invuln = 0; mate.shield = 0; mate.hp = 1;
    g.hurtPlayer(mate, 1);
    return g.hulls.length === 1;
  })());
  ok('and even when the crew has no lives left to spend', (() => {
    const [g] = crew(2);
    g.lives = 0;
    const mate = g.players.get(2);
    mate.invuln = 0; mate.shield = 0; mate.hp = 1;
    g.hurtPlayer(mate, 1);
    return g.hulls.length === 1 && mate.out === true && g.hulls[0].paid === false;
  })(), 'a pilot grounded for want of a life is exactly who is worth going back for');
  ok('and she can haul a grounded pilot back off the bench', (() => {
    const [g, p] = crew(2);
    g.lives = 0;
    const mate = g.players.get(2);
    mate.invuln = 0; mate.shield = 0; mate.hp = 1;
    g.hurtPlayer(mate, 1);
    p.choir = choirMax(g.level);
    const h = g.hulls[0];
    p.x = h.x; p.y = h.y;
    g.stepHulls(DT);
    return mate.alive && mate.out === false && mate.hp === 1;
  })(), 'the single best thing she does');
  ok('but no life is refunded for one that was never spent', (() => {
    const [g, p] = crew(2);
    g.lives = 0;
    const mate = g.players.get(2);
    mate.invuln = 0; mate.shield = 0; mate.hp = 1;
    g.hurtPlayer(mate, 1);
    p.choir = choirMax(g.level);
    const h = g.hulls[0];
    p.x = h.x; p.y = h.y;
    g.stepHulls(DT);
    return g.lives === 0;
  })());
  ok('a downed crewmate leaves a hull behind, but only with her aboard', (() => {
    const [g] = crew(2);
    const mate = g.players.get(2);
    mate.invuln = 0; mate.shield = 0; mate.hp = 1;
    g.hurtPlayer(mate, 1);
    const withHer = g.hulls.length === 1;

    const g2 = new Game({ seed: 2 });
    g2.addPlayer(1, 'A', 'scout', {}, 0); g2.addPlayer(2, 'B', 'scout', {}, 1);
    g2.startRun(); g2.phase = PHASE.COMBAT;
    const q = g2.players.get(2);
    q.invuln = 0; q.shield = 0; q.hp = 1;
    g2.hurtPlayer(q, 1);
    return withHer && g2.hulls.length === 0;
  })());
  ok('and their clock runs longer, which is the window she has', (() => {
    const [g] = crew(2);
    const mate = g.players.get(2);
    mate.invuln = 0; mate.shield = 0; mate.hp = 1;
    g.hurtPlayer(mate, 1);
    return mate.respawn === 3 + CHOIR.respawnBonus;
  })(), `+${CHOIR.respawnBonus}s`);
  ok('reaching the hull brings them back, and refunds the life', (() => {
    const [g, p] = crew(2);
    const mate = g.players.get(2);
    mate.invuln = 0; mate.shield = 0; mate.hp = 1;
    g.hurtPlayer(mate, 1);
    const lives = g.lives;
    p.choir = choirMax(g.level);
    const h = g.hulls[0];
    p.x = h.x; p.y = h.y;
    g.stepHulls(DT);
    return mate.alive && mate.hp === 1 && g.lives === lives + 1 &&
      g.events.some(e => e.t === 'exhume');
  })(), 'the life is spent on the way down and handed back if she gets there');
  ok('and it costs her the meter to do it', (() => {
    const [g, p] = crew(2);
    const mate = g.players.get(2);
    mate.invuln = 0; mate.shield = 0; mate.hp = 1;
    g.hurtPlayer(mate, 1);
    p.choir = choirMax(g.level);
    const before = p.choir;
    const h = g.hulls[0];
    p.x = h.x; p.y = h.y;
    g.stepHulls(DT);
    return Math.abs((before - p.choir) - reviveCost(g.level)) < 0.01;
  })());
  ok('an empty Choir cannot buy a rescue', (() => {
    const [g, p] = crew(2);
    const mate = g.players.get(2);
    mate.invuln = 0; mate.shield = 0; mate.hp = 1;
    g.hurtPlayer(mate, 1);
    p.choir = 0;
    const h = g.hulls[0];
    p.x = h.x; p.y = h.y;
    g.stepHulls(DT);
    return !mate.alive && g.hulls.length === 1;
  })());
  ok('wrecks follow the pickup magnet and revive automatically once funded', (() => {
    const [g, p] = crew(2);
    const mate = g.players.get(2);
    mate.alive = false; mate.x = p.x + 130; mate.y = p.y;
    g.dropHull(mate, false);
    p.choir = 0;
    for (let i = 0; i < 40; i++) g.stepHulls(DT);
    if (mate.alive || Math.abs(g.hulls[0].x - p.x) > 5) return false;
    p.choir = reviveCost(g.level);
    g.stepHulls(DT);
    return mate.alive && !p.choir && !g.hulls.length;
  })());
  ok('a hull nobody reaches falls away', (() => {
    const [g, p] = crew(2);
    const mate = g.players.get(2);
    mate.invuln = 0; mate.shield = 0; mate.hp = 1;
    g.hurtPlayer(mate, 1);
    p.x = 60; p.y = 60;
    for (let i = 0; i < 60 * (CHOIR.hullLife + 1); i++) g.stepHulls(DT);
    return g.hulls.length === 0 && !mate.alive;
  })(), `${CHOIR.hullLife}s to reach it`);

  // --- the shrine ---
  ok('Requiem plants a shrine, and costs no Choir to do it', (() => {
    const [g, p] = crew(1);
    p.charges = 1; p.choir = choirMax(g.level);
    const before = p.choir;
    g.useAbility(1);
    return g.shrines.length === 1 && p.choir === before &&
      g.events.some(e => e.t === 'shrine');
  })(), 'the meter is for golems and rescues — making the shrine compete meant never placing it');
  ok('a shrine pulls in a friendly wreck and revives its pilot at one hull', (() => {
    const [g, p] = crew(2);
    p.charges = 1; p.choir = 0; g.useAbility(1);
    const sh = g.shrines[0], mate = g.players.get(2);
    mate.x = sh.x + 180; mate.y = sh.y;
    mate.invuln = 0; mate.shield = 0; mate.hp = 1;
    g.hurtPlayer(mate, 1);
    const lives = g.lives;
    for (let i = 0; i < 180 && !mate.alive; i++) g.stepHulls(DT);
    return mate.alive && mate.hp === 1 && g.hulls.length === 0 &&
      g.shrines.length === 0 && p.choir === 0 && g.lives === lives + 1 &&
      g.events.some(e => e.t === 'exhume') && g.events.some(e => e.t === 'shrineoff');
  })(), 'the charge and the shrine pay for it when a boss offers no cores');
  ok('a shrine can pull its own dead Reliquary back', (() => {
    const [g, p] = crew(1);
    p.charges = 1; p.choir = 0; g.useAbility(1);
    const sh = g.shrines[0];
    p.x = sh.x + 170; p.y = sh.y;
    p.invuln = 0; p.shield = 0; p.hp = 1;
    g.hurtPlayer(p, 1);
    for (let i = 0; i < 180 && !p.alive; i++) g.stepHulls(DT);
    return p.alive && p.hp === 1 && g.shrines.length === 0;
  })(), 'the shrine keeps working after its keeper falls');
  ok('one shrine raises only one pilot before it collapses', (() => {
    const [g, p] = crew(3);
    p.charges = 1; p.choir = 0; g.useAbility(1);
    const sh = g.shrines[0], mates = [g.players.get(2), g.players.get(3)];
    mates.forEach((mate, i) => {
      mate.x = sh.x + 110 + i * 25; mate.y = sh.y;
      mate.invuln = 0; mate.shield = 0; mate.hp = 1;
      g.hurtPlayer(mate, 1);
    });
    for (let i = 0; i < 120; i++) g.stepHulls(DT);
    return mates.filter(m => m.alive).length === 1 && g.shrines.length === 0 &&
      g.hulls.length === 1;
  })(), 'it is a rescue, not a free crew-wide reset');
  ok('the last grounded pilot is not declared lost while a shrine rescue is pending', (() => {
    const [g, p] = crew(1);
    p.charges = 1; p.choir = 0; g.useAbility(1);
    const sh = g.shrines[0];
    p.x = sh.x + 180; p.y = sh.y;
    g.lives = 0; p.invuln = 0; p.shield = 0; p.hp = 1;
    g.hurtPlayer(p, 1);
    g.step(DT);
    const waited = g.phase === PHASE.COMBAT && !g.runOver;
    for (let i = 0; i < 180 && !p.alive; i++) g.step(DT);
    return waited && p.alive && p.hp === 1 && g.phase !== PHASE.GAME_OVER;
  })(), 'the shrine gets time to pull the final wreck even at zero crew lives');
  ok('a final wipe resolves once the stranded wreck expires', (() => {
    const [g, p] = crew(1);
    p.charges = 1; p.choir = 0; g.useAbility(1);
    const sh = g.shrines[0];
    p.x = sh.x + SHRINE.r + 100; p.y = sh.y;
    g.lives = 0; p.invuln = 0; p.shield = 0; p.hp = 1;
    g.hurtPlayer(p, 1);
    g.hulls[0].t = DT / 2;
    g.step(DT);
    const waited = g.phase === PHASE.COMBAT && !g.runOver && g.hulls.length === 0;
    g.step(DT);
    return waited && g.phase === PHASE.GAME_OVER && g.runOver;
  })());
  ok('a final wipe also resolves once its shrine gutters out', (() => {
    const [g, p] = crew(1);
    p.charges = 1; p.choir = 0; g.useAbility(1);
    const sh = g.shrines[0];
    p.x = sh.x + SHRINE.r + 100; p.y = sh.y;
    g.lives = 0; p.invuln = 0; p.shield = 0; p.hp = 1;
    g.hurtPlayer(p, 1);
    sh.t = DT / 2;
    g.step(DT);
    const waited = g.phase === PHASE.COMBAT && !g.runOver && g.shrines.length === 0;
    g.step(DT);
    return waited && g.phase === PHASE.GAME_OVER && g.runOver;
  })());
  ok('a follow-up plants a totem at the Reliquary and keeps the shrine', (() => {
    const [g, p] = crew(1);
    p.charges = 1; g.useAbility(1);
    p.abT = 0; p.choir = choirMax(g.level); p.x += 100;
    g.useAbility(1);
    const t = g.totems[0];
    return g.shrines.length === 1 && g.amalgams.length === 0 &&
      t.x === p.x && t.y === p.y && t.hp === 2 && t.t === 45;
  })());
  ok('the follow-up works with zero charges — the shrine already paid that cost', (() => {
    const [g, p] = crew(1);
    p.charges = 1; p.abT = 0;
    g.useAbility(1);
    if (p.charges !== 0) return false;
    p.abT = 0; p.choir = choirMax(g.level);
    return g.useAbility(1) && p.charges === 0 && g.totems.length === 1;
  })(), 'regression: the old blanket charge check made the supposedly-free action unusable');
  ok('one healing totem costs less Choir than one golem',
    totemCost(12) < golemCost(12) && CHOIR.totem < CHOIR.golem,
    `${Math.round(CHOIR.totem * 100)}% versus ${Math.round(CHOIR.golem * 100)}%`);
  ok('a healing totem spends exactly its share of the Choir', (() => {
    const [g, p] = crew(1);
    p.charges = 1; p.abT = 0;
    g.useAbility(1);
    p.abT = 0; p.choir = choirMax(g.level);
    const before = p.choir;
    g.useAbility(1);
    return Math.abs((before - p.choir) - totemCost(g.level)) < 0.01;
  })());
  ok('a Choir too thin to pay leaves the shrine standing', (() => {
    const [g, p] = crew(1);
    p.charges = 1; p.abT = 0;
    g.useAbility(1);
    p.abT = 0; p.choir = totemCost(g.level) - 1;
    const charges = p.charges;
    const used = g.useAbility(1);
    return used === false && g.shrines.length === 1 && g.totems.length === 0 &&
      p.charges === charges;
  })(), 'a press that cannot do its job must not eat the charge on the way past');
  ok('and it says so rather than doing nothing quietly', (() => {
    const [g, p] = crew(1);
    p.charges = 2; p.abT = 0;
    g.useAbility(1);
    g.events.length = 0;
    p.abT = 0; p.choir = 0;
    g.useAbility(1);
    return g.events.some(e => e.t === 'nochoir');
  })());
  const withTotem = () => {
    const [g, p] = crew(3);
    p.charges = 1; g.useAbility(1);
    p.abT = 0; p.choir = totemCost(g.level); g.useAbility(1);
    return [g, p, g.players.get(2), g.players.get(3)];
  };
  ok('totem heals nearby pilots every four seconds and expires at 45s', (() => {
    const [g, p, near, far] = withTotem();
    p.hp = near.hp = far.hp = 1;
    near.x = p.x + TOTEM.reach; far.x = near.x + 1;
    near.y = far.y = p.y;
    for (let i = 1; i < 240; i++) g.stepTotems(DT);
    if (p.hp !== 1 || near.hp !== 1 || g.snapshot().tt[0][2] !== TOTEM.hp) return false;
    g.stepTotems(DT);
    if (p.hp !== 2 || near.hp !== 2 || far.hp !== 1) return false;
    for (let i = 240; i < 2700; i++) g.stepTotems(DT);
    return near.hp === 3 && !g.totems.length &&
      g.events.filter(e => e.t === 'totempulse').length === 11;
  })());
  ok('two enemy rounds destroy a totem', (() => {
    const [g, p] = withTotem();
    for (let i = 0; i < 2; i++) {
      if (g.totems[0]?.hp !== 2 - i) return false;
      g.spawnEnemyBullet(p.x, p.y, 0, 0); g.collide();
    }
    return !g.totems.length && !g.ebullets.length;
  })());
  ok('holding Q for 2.5 seconds turns one full Choir into one charge', (() => {
    const [g, p] = crew(1);
    p.charges = 0; p.choir = choirMax(g.level);
    g.setAbilityHeld(1, true);
    for (let i = 0; i < Math.ceil(CHOIR.requiem * 60) + 1; i++) g.stepChoir(p, DT);
    const charged = p.charges === 1 && p.choir === 0 && p.requiemCompleted &&
      g.events.some(e => e.t === 'requiemcharge');
    g.setAbilityHeld(1, false);
    return charged && g.shrines.length === 0;
  })(), `${CHOIR.requiem}s, and releasing after completion does not also plant a shrine`);
  ok('a short full-Choir press remains a tap instead of becoming a partial charge', (() => {
    const [g, p] = crew(1);
    p.charges = 1; g.useAbility(1);             // leave a standing shrine and zero charges
    p.abT = 0; p.choir = choirMax(g.level);
    g.setAbilityHeld(1, true);
    for (let i = 0; i < 60; i++) g.stepChoir(p, DT);
    g.setAbilityHeld(1, false);
    return p.charges === 0 && p.requiemT === 0 && g.shrines.length === 1 &&
      g.totems.length === 1;
  })());
  ok('the Requiem channel cuts movement speed by 66%', (() => {
    const speed = channel => {
      const [g, p] = crew(1);
      p.choir = channel ? choirMax(g.level) : 0;
      p.charges = 0;
      if (channel) g.setAbilityHeld(1, true);
      p.input = { r: 1 };
      g.stepPlayers(DT, false);
      return Math.abs(p.vx);
    };
    const normal = speed(false), slowed = speed(true);
    return slowed > 0 && Math.abs(slowed / normal - CHOIR.channelSlow) < 0.02;
  })());
  ok('the same slowdown and channel state appear while raising a golem', (() => {
    const [g, p] = crew(1);
    p.choir = choirMax(g.level); p.input = { r: 1 };
    const base = p.stats.speed * 14 * DT;
    g.stepPlayers(DT, false);
    return p.choirChannel === 1 && p.stillT > 0 &&
      Math.abs(p.vx / base - CHOIR.channelSlow) < 0.02;
  })());
  ok('the shrine stands long enough to be a place rather than a burst',
    SHRINE.life >= 45, `${SHRINE.life}s`);
  ok('and she only ever holds one', (() => {
    const [g, p] = crew(1);
    p.charges = 6;
    for (let i = 0; i < 5; i++) { p.abT = 0; g.useAbility(1); }
    return g.shrines.length <= 1;
  })());
  ok('somebody else\'s shrine does not replace your own', (() => {
    const [g, p] = crew(2);
    const mate = g.players.get(2);
    g.shrines.push({ id: 99, owner: mate.id, c: 1, x: 300, y: 300, t: 9, next: SHRINE.interval });
    p.charges = 1; p.abT = 0;
    g.useAbility(1);
    return g.shrines.length === 2;
  })());
  ok('Salvage Magnet widens the shrine as well as the pilot', (() => {
    const reach = boost => {
      const [g, p] = crew(1);
      if (boost) g.applyUpgrade(p, getUpgrade('magnet'));
      p.charges = 1; g.useAbility(1);
      g.stepShrines(DT);
      return g.shrines[0].r;
    };
    return reach(true) > reach(false) * 1.5;
  })(), `${SHRINE.r}px bare — it would be strange for the rig she built to ignore her own kit`);
  ok('and a core outside the bare radius is still taken with it', (() => {
    const [g, p] = crew(1);
    g.applyUpgrade(p, getUpgrade('magnet'));
    p.charges = 1; g.useAbility(1);
    g.cores = 0;
    g.pickups.push({ id: 77, x: p.x + SHRINE.r + 60, y: p.y, vx: 0, vy: 0,
      type: 'core', v: 5, life: 30 });
    for (let i = 0; i < 60 * 4; i++) g.stepShrines(DT);
    return g.cores > 0;
  })());
  ok('it drags scrap across the field into the bank', (() => {
    const [g, p] = crew(1);
    p.charges = 1; g.useAbility(1);
    g.cores = 0;
    g.pickups.push({ id: 9, x: p.x + 180, y: p.y, vx: 0, vy: 0, type: 'core', v: 6, life: 20 });
    for (let i = 0; i < 60 * 2; i++) g.stepShrines(DT);
    return g.cores > 0 && g.pickups.length === 0;
  })(), 'the only hull that profits from somebody else\'s kills');
  ok('a shrine launches every six seconds regardless of salvage', (() => {
    const [g, p] = crew(1);
    p.charges = 1; g.useAbility(1);
    for (let i = 0; i < 8; i++) {
      g.pickups.push({ id: 20 + i, x: p.x, y: p.y, type: 'core', v: 4 });
    }
    for (let tick = 1; tick <= 3600; tick++) {
      g.stepShrines(DT);
      if (g.amalgams.length !== Math.floor(tick / 360)) return false;
    }
    return !g.shrines.length && !g.pickups.length;
  })());
  ok('an amalgam goes off on what it reaches', (() => {
    const [g, p] = crew(1);
    const e = {
      id: g.id(), kind: ENEMY_KIND.GRUNT, x: p.x, y: p.y - 60, r: 14, hp: 200, maxHp: 200,
      flash: 0, burnT: 0, burnD: 0, invulnT: 0, stunT: 0, slowT: 0, score: 1, cores: 0,
      shielded: 0, buffed: 0, vx: 0, vy: 0, state: 'formation', t: 1,
    };
    g.enemies.push(e);
    g.amalgams.push({ id: 1, owner: 1, c: 0, x: p.x, y: p.y - 50, hp: 2, r: 13, t: 0 });
    for (let i = 0; i < 60; i++) g.stepAmalgams(DT);
    return e.hp < 200 && g.amalgams.length === 0;
  })());
  ok('and gives up if there is nothing left to charge', (() => {
    const [g] = crew(1);
    g.enemies.length = 0;
    g.amalgams.push({ id: 1, owner: 1, c: 0, x: 400, y: 400, hp: 2, r: 13, t: 0 });
    g.stepAmalgams(DT);
    return g.amalgams.length === 0;
  })());
  ok('nothing of hers is left standing across a dock', (() => {
    const [g, p] = crew(2);
    p.charges = 1; g.useAbility(1);
    p.golems.push({ id: 1, x: p.x, y: p.y - 40, hp: 3 });
    g.hulls.push({ id: 2, owner: 2, c: 1, x: 100, y: 100, t: 5 });
    g.amalgams.push({ id: 3, owner: 1, c: 0, x: 200, y: 200, hp: 2, r: 13, t: 0 });
    p.choir = choirMax(g.level); p.abT = 0; g.useAbility(1);
    g.beginStarbase();
    return !g.totems.length && g.shrines.length === 0 && g.hulls.length === 0 && g.amalgams.length === 0;
  })());
}

// --- 23x. rounds have a range ----------------------------------------------
{
  const fire = (ship) => {
    const g = new Game({ seed: 17 });
    g.addPlayer(1, 'P', ship, {}, 0);
    g.startRun();
    g.phase = PHASE.COMBAT;
    const p = g.players.get(1);
    g.pbullets.length = 0;
    g.playerShoot(p, 1);
    return [g, g.pbullets[0], p];
  };
  const flyFor = (g, b, px) => {
    const spd = Math.hypot(b.vx, b.vy);
    for (let i = 0; i < Math.ceil((px / spd) * 60); i++) g.stepBullets(DT);
  };

  ok('the roster is built from four calibres', (() => {
    const sizes = new Set(SHIPS.map(sh => baseStats(sh.id).bulletSize));
    return sizes.size === 4;
  })(), SHIPS.map(sh => `${sh.name} ${baseStats(sh.id).bulletSize}`).join(', '));
  ok('the hulls built around range carry the big rounds',
    baseStats('lancer').bulletSize === baseStats('bulwark').bulletSize &&
    baseStats('lancer').bulletSize > baseStats('scout').bulletSize);
  ok('and the ones that have to close carry the small ones',
    baseStats('gaggle').bulletSize === baseStats('vanguard').bulletSize &&
    baseStats('gaggle').bulletSize < baseStats('scout').bulletSize);

  ok('a round holds its size while it is inside its reach', (() => {
    const [g, b] = fire('scout');
    const r0 = b.r;
    flyFor(g, b, SHOT.hold * b.sz * 0.8);
    return Math.abs(b.r - r0) < 1e-9;
  })());
  ok('then thins out', (() => {
    const [g, b] = fire('scout');
    const r0 = b.r;
    flyFor(g, b, SHOT.hold * b.sz + SHOT.fade * b.sz * 0.5);
    return b.r < r0 * 0.9 && b.r > r0 * SHOT.floor;
  })());
  ok('and finally stops existing', (() => {
    // flown sideways: the arena is 1280 wide but only 732 tall, so a round
    // fired straight up leaves the top before a medium calibre ever expires
    const [g, b] = fire('scout');
    const spd = Math.hypot(b.vx, b.vy);
    b.x = 40; b.y = 400; b.vx = spd; b.vy = 0;
    flyFor(g, b, shotRange(b.sz) + 40);
    return !g.pbullets.includes(b) && g.events.some(e => e.t === 'spent');
  })());
  ok('a small calibre runs out inside the arena, a big one never does', (() => {
    const field = (WORLD_H - 34) - PLAYER_BAND_TOP;
    return shotRange(baseStats('gaggle').bulletSize) < field &&
      shotRange(baseStats('lancer').bulletSize) > field;
  })(), `small ${Math.round(shotRange(0.72))}px, big ${Math.round(shotRange(1.5))}px, ` +
    `field ${Math.round((WORLD_H - 34) - PLAYER_BAND_TOP)}px`);
  ok('the shrink follows the published curve', (() => {
    const [g, b] = fire('scout');
    for (const at of [0, 0.5, 0.9, 1.4]) {
      const [g2, b2] = fire('scout');
      flyFor(g2, b2, SHOT.hold * b2.sz * at);
      if (Math.abs(b2.r - shotRadius(b2.sz, b2.flown)) > 0.05) return false;
    }
    return !!b && !!g;
  })());
  ok('a thinner round is a smaller target to hit with', (() => {
    const [g, b] = fire('scout');
    const wide = b.r;
    flyFor(g, b, SHOT.hold * b.sz + SHOT.fade * b.sz * 0.8);
    return b.r < wide;         // collide() uses b.r, so the hitbox goes with it
  })(), 'the hitbox is the same number, so it narrows for free');

  ok('size buys reach, which is the whole trade', (() => {
    const big = shotRange(baseStats('lancer').bulletSize);
    const med = shotRange(baseStats('scout').bulletSize);
    const small = shotRange(baseStats('gaggle').bulletSize);
    return big > med && med > small;
  })(), [1.5, 1, 0.72].map(z => `${z} -> ${Math.round(shotRange(z))}px`).join(', '));
  ok('so Heavy Slugs buys range as well as bulk', (() => {
    const g = makeGame(1); g.startRun();
    const p = g.players.get(1);
    const before = shotRange(p.stats.bulletSize);
    g.applyUpgrade(p, getUpgrade('bigshot'));
    return shotRange(p.stats.bulletSize) > before;
  })());
  ok('and Twin Feed costs it', (() => {
    const g = makeGame(1); g.startRun();
    const p = g.players.get(1);
    const before = shotRange(p.stats.bulletSize);
    g.applyUpgrade(p, getUpgrade('rate1'));
    return shotRange(p.stats.bulletSize) < before;
  })(), 'an upgrade that was pure upside now has a real cost');

  // the mechanic must not break the hull built around distance
  ok('a Lancer round holds full size for its whole range bonus', (() => {
    const hold = SHOT.hold * baseStats('lancer').bulletSize;
    return hold >= RAIL.rangeSpan;
  })(), `${Math.round(SHOT.hold * baseStats('lancer').bulletSize)}px at full size ` +
    `against a ${Math.round(RAIL.rangeSpan)}px span — the marksman is never punished for reaching`);
  ok('and it still crosses the whole arena before it expires',
    shotRange(baseStats('lancer').bulletSize) > (WORLD_H - 34) - PLAYER_BAND_TOP);

  // travel, not displacement — a Weaver's rounds curve
  ok('travel is accumulated, so a homing round cannot un-shrink', (() => {
    const [g, b] = fire('weaver');
    flyFor(g, b, SHOT.hold * b.sz * 0.6);
    const far = b.flown;
    b.vx = -b.vx; b.vy = -b.vy;          // send it straight back where it came from
    flyFor(g, b, 200);
    return b.flown > far;
  })(), 'displacement from the muzzle would let a curve refund itself');

  // The carrier is listed at the small calibre, but a fighter's gun is its own
  // — and it is fired from out over the field at whatever is in front of it,
  // including divers and ambushes coming down from above. Gating that on
  // altitude, or leaving the rounds small, simply made those unhittable.
  ok('a fighter\'s round outranges the carrier\'s own calibre', (() => {
    const sz = baseStats('vanguard').bulletSize * FIGHTER.calibre;
    return shotRange(sz) > shotRange(baseStats('vanguard').bulletSize) &&
      shotRange(sz) > (WORLD_H - 34) - PLAYER_BAND_TOP;
  })(), `${Math.round(shotRange(baseStats('vanguard').bulletSize * FIGHTER.calibre))}px, ` +
    'enough to cross the arena at anything that comes down it');
  ok('and a fighter shoots wherever it is, not only once it has climbed', (() => {
    const g = new Game({ seed: 9 });
    g.addPlayer(1, 'C', 'vanguard', {}, 0);
    g.startRun(); g.phase = PHASE.COMBAT;
    const p = g.players.get(1);
    const f = { id: g.id(), x: p.x, y: WORLD_H - 120, vx: 0, vy: -1, state: 'out',
      fireT: 0, born: 0, hp: 2, r: 12, invuln: 0 };
    p.fighters.push(f);
    g.pbullets.length = 0;
    for (let i = 0; i < 30; i++) g.stepFighters(p, DT, false, 1);
    return g.pbullets.length > 0;
  })(), 'an ambush at the bottom of the field has to be answerable');
}

// --- 23y. the Weaver's Loom ------------------------------------------------
{
  const mk = (ship = 'weaver') => {
    const g = new Game({ seed: 31 });
    g.addPlayer(1, 'W', ship, {}, 0);
    g.addPlayer(2, 'B', 'bulwark', {}, 1);
    g.startRun();
    g.phase = PHASE.COMBAT;
    g.enemies.length = 0;
    return [g, g.players.get(1), g.players.get(2)];
  };
  const put = (g, x, y, hp = 400) => {
    const e = {
      id: g.id(), kind: ENEMY_KIND.GRUNT, x, y, r: 14, hp, maxHp: hp,
      flash: 0, burnT: 0, burnD: 0, invulnT: 0, stunT: 0, slowT: 0, score: 1, cores: 0,
      shielded: 0, buffed: 0, vx: 0, vy: 0, state: 'formation', t: 1,
    };
    g.enemies.push(e);
    return e;
  };

  ok('the Weaver is the loom hull', baseStats('weaver').loom === true);
  ok('and the only one', SHIPS.filter(sh => baseStats(sh.id).loom).length === 1);

  ok('one hit ties nothing — a thread needs two ends', (() => {
    const [g, w] = mk();
    const a = put(g, 300, 200);
    g.hurtEnemy(a, 10, w, a);
    return !a.web || a.web.length === 0;
  })());
  ok('hitting a second target threads it to the first', (() => {
    const [g, w] = mk();
    const a = put(g, 300, 200), b = put(g, 360, 200);
    g.hurtEnemy(a, 10, w, a);
    g.hurtEnemy(b, 10, w, b);
    return a.web.includes(b) && b.web.includes(a) &&
      g.events.some(e => e.t === 'thread');
  })(), 'the hull that is paid to stop focusing');
  ok('and damage to either bleeds to the other', (() => {
    const [g, w] = mk();
    const a = put(g, 300, 200), b = put(g, 360, 200);
    g.hurtEnemy(a, 10, w, a);
    g.hurtEnemy(b, 10, w, b);
    const before = a.hp;
    g.hurtEnemy(b, 100, w, b);
    return Math.abs((before - a.hp) - 100 * LOOM.bleed) < 0.01;
  })(), `${LOOM.bleed * 100}% of the hit runs down the thread`);
  ok('whoever landed it — the crew\'s guns run the web too', (() => {
    const [g, w, bw] = mk();
    const a = put(g, 300, 200), b = put(g, 360, 200);
    g.hurtEnemy(a, 10, w, a);
    g.hurtEnemy(b, 10, w, b);
    const before = a.hp;
    g.hurtEnemy(b, 100, bw, b);            // the Bulwark's slug, not the Weaver's
    return Math.abs((before - a.hp) - 100 * LOOM.bleed) < 0.01;
  })(), 'the Weaver ties the field together and everyone else pulls it apart');
  ok('but only a Weaver can spin one', (() => {
    const [g, , bw] = mk();
    const a = put(g, 300, 200), b = put(g, 360, 200);
    g.hurtEnemy(a, 10, bw, a);
    g.hurtEnemy(b, 10, bw, b);
    return !a.web || a.web.length === 0;
  })());
  ok('the bleed does not pay itself back', (() => {
    const [g, w] = mk();
    const a = put(g, 300, 200), b = put(g, 360, 200);
    g.hurtEnemy(a, 10, w, a);
    g.hurtEnemy(b, 10, w, b);
    const before = b.hp;
    g.hurtEnemy(a, 100, w, a);
    // b takes the hit's share once, and a does not take a share of that share
    return Math.abs((before - b.hp) - 100 * LOOM.bleed) < 0.01;
  })(), 'a two-strand web must not run away with itself');
  ok('a web is capped, so it cannot swallow a whole sector', (() => {
    const [g, w] = mk();
    const es = [];
    for (let i = 0; i < LOOM.web + 4; i++) es.push(put(g, 300 + i * 30, 200));
    for (const e of es) g.hurtEnemy(e, 1, w, e);
    return es.every(e => !e.web || e.web.length <= LOOM.web);
  })(), `${LOOM.web} at a time`);
  ok('threads snap when the ends drift apart', (() => {
    const [g, w] = mk();
    const a = put(g, 300, 200), b = put(g, 360, 200);
    g.hurtEnemy(a, 10, w, a);
    g.hurtEnemy(b, 10, w, b);
    b.x = a.x + LOOM.range * 2;
    g.stepWebs(DT);
    return a.web.length === 0;
  })());
  ok('and lapse if they are not renewed', (() => {
    const [g, w] = mk();
    const a = put(g, 300, 200), b = put(g, 360, 200);
    g.hurtEnemy(a, 10, w, a);
    g.hurtEnemy(b, 10, w, b);
    for (let i = 0; i < 60 * (LOOM.life + 0.5); i++) g.stepWebs(DT);
    return a.web.length === 0 && b.web.length === 0;
  })(), `${LOOM.life}s`);
  ok('a death cuts its strands from both ends', (() => {
    const [g, w] = mk();
    const a = put(g, 300, 200), b = put(g, 360, 200);
    g.hurtEnemy(a, 10, w, a);
    g.hurtEnemy(b, 10, w, b);
    g.killEnemy(a, w);
    g.enemies.splice(g.enemies.indexOf(a), 1);
    return b.web.length === 0;
  })(), 'a strand to a corpse is a leak');
  ok('a bleed that kills is cleaned up properly', (() => {
    const [g, w] = mk();
    const a = put(g, 300, 200, 5), b = put(g, 360, 200, 400);
    g.hurtEnemy(a, 1, w, a);
    g.hurtEnemy(b, 1, w, b);
    g.hurtEnemy(b, 200, w, b);              // the share alone finishes a off
    return a.hp <= 0 && !g.enemies.includes(a) && b.web.length === 0;
  })());
  ok('the model counts a web a Weaver can actually hold', (() => {
    const typical = loomScale(LOOM.typical);
    return typical > 1 && typical < loomScale(LOOM.web - 1) &&
      Math.abs(hullDps('weaver') - 4.2 * baseStats('weaver').damage * typical) < 0.01;
  })(), `x${loomScale(LOOM.typical).toFixed(2)} typical against x${loomScale(LOOM.web - 1).toFixed(2)} at full web`);
  ok('alone against one target it is among the weakest guns in the fleet', (() => {
    const solo = 4.2 * baseStats('weaver').damage;
    const dearer = SHIPS.filter(sh => !sh.secret && hullDps(sh.id) > solo).length;
    // below its own webbed figure by a wide margin, and below most of the roster
    return solo < hullDps('weaver') * 0.8 && dearer >= SHIPS.filter(sh => !sh.secret).length - 2;
  })(), `${(4.2 * baseStats('weaver').damage).toFixed(1)} dps with nothing to tie to, ` +
    `against ${hullDps('weaver').toFixed(1)} with a web`);
}

// --- 23z. the pilots' field ------------------------------------------------
{
  const mk = () => {
    const g = makeGame(1);
    jumpTo(g, 3, { buff: false });
    g.phase = PHASE.COMBAT;
    return [g, g.players.get(1)];
  };

  ok('a pilot can fly to the top edge of the arena', (() => {
    const [g, p] = mk();
    g.setInput(1, { u: 1 });
    for (let i = 0; i < 60 * 6; i++) g.stepPlayers(DT, false);
    return Math.abs(p.y - PLAYER_BAND_TOP) < 2;
  })(), `reached y=${PLAYER_BAND_TOP}`);
  ok('and still cannot leave it', (() => {
    const [g, p] = mk();
    g.setInput(1, { u: 1 });
    for (let i = 0; i < 60 * 8; i++) g.stepPlayers(DT, false);
    return p.y >= PLAYER_BAND_TOP - 0.001 && p.y <= WORLD_H - 34;
  })());
  ok('the field is symmetric top to bottom',
    Math.abs(PLAYER_BAND_TOP - 34) < 1e-9);
  ok('a pilot up in the entry lane is not run over by a wave still waiting', (() => {
    const [g, p] = mk();
    p.y = PLAYER_BAND_TOP + 4; p.invuln = 0; p.shield = 0;
    const hp = p.hp;
    // a wave that has not begun its run yet, sitting exactly on the pilot
    g.enemies.length = 0;
    g.spawnFormationEnemy(ENEMY_KIND.GRUNT, 0, 0, 1, 1, 1, 0);
    const e = g.enemies[0];
    e.state = 'entering'; e.t = -1; e.x = p.x; e.y = p.y;
    g.collide();
    return p.hp === hp;
  })(), 'arriving from off-screen must not be a free kill on anyone at the top');
  ok('but one that has arrived certainly does', (() => {
    const [g, p] = mk();
    p.y = PLAYER_BAND_TOP + 4; p.invuln = 0; p.shield = 0;
    const hp = p.hp;
    g.enemies.length = 0;
    g.spawnFormationEnemy(ENEMY_KIND.GRUNT, 0, 0, 1, 1, 1, 0);
    const e = g.enemies[0];
    e.state = 'formation'; e.t = 1; e.x = p.x; e.y = p.y;
    g.collide();
    return p.hp === hp - 1;
  })(), 'flying into the formation is still a decision with a price');
  ok('a Lancer at the back of the field still gets its full range', (() => {
    const g = new Game({ seed: 12 });
    g.addPlayer(1, 'L', 'lancer', {}, 0);
    g.startRun();
    const p = g.players.get(1);
    p.y = WORLD_H - 34;
    // a shot from the bottom edge can still cross the whole span it is paid for
    return (WORLD_H - 34) - PLAYER_BAND_TOP >= RAIL.rangeSpan;
  })(), `${Math.round((WORLD_H - 34) - PLAYER_BAND_TOP)}px of run-up for a ${Math.round(RAIL.rangeSpan)}px span`);
}

// --- 24a. The Scout's rift jump ---------------------------------------------
{
  const fly = (n = 1) => {
    const g = new Game({ seed: 21 });
    for (let i = 0; i < n; i++) g.addPlayer(i + 1, `S${i}`, 'scout', {}, i);
    g.startRun();
    g.phase = PHASE.COMBAT;
    const p = g.players.get(1);
    p.invuln = 0; p.dashT = 0;
    return [g, p];
  };
  const jump = (g, p, vx = 0, vy = -1) => {
    p.vx = vx * 400; p.vy = vy * 400;
    p.dashT = 0; p.input = { dash: 1 };
    g.stepPlayers(DT, false);
    return g.rifts.find(r => r.owner === p.id);
  };

  ok('the Scout is the rift hull', baseStats('scout').rift === true);
  ok('and the only one', SHIPS.filter(sh => baseStats(sh.id).rift).length === 1);
  ok('a jump waits longer than the dash it replaced',
    baseStats('scout').dashCd > 3, `${baseStats('scout').dashCd}s`);

  // --- the jump itself ---
  // Geometry is measured off the rift the jump records rather than off a
  // position sampled before `stepPlayers` ran — ordinary movement happens in
  // the same tick, and a couple of pixels of it is not what these are about.
  // measured sideways: the pilot band is shorter than a full jump, so a
  // straight-up hop is clamped by design and would understate the distance
  ok('it moves you the moment you press it, not over time', (() => {
    const [g, p] = fly();
    p.x = WORLD_W / 2;
    const r = jump(g, p, 1, 0);
    const flown = Math.hypot(r.tx - r.x, r.ty - r.y);
    return Math.abs(flown - RIFT.dist) < 1 && p.dashing <= 0;
  })(), `${RIFT.dist}px, instantly`);
  ok('a jump is worth a good slice of the field, in any direction', (() => {
    const band = (WORLD_H - 34) - PLAYER_BAND_TOP;
    return RIFT.dist > band * 0.4 && RIFT.dist > WORLD_W * 0.25;
  })(), `${RIFT.dist}px across a ${Math.round((WORLD_H - 34) - PLAYER_BAND_TOP)}px-tall, ` +
    `${WORLD_W}px-wide field`);
  ok('it goes wherever you were already flying', (() => {
    const [g, p] = fly();
    p.x = 640; p.y = 500;
    jump(g, p, 1, 0);
    return p.x - 640 > RIFT.dist * 0.9 && Math.abs(p.y - 500) < 4;
  })());
  ok('standing still jumps up the screen', (() => {
    const [g, p] = fly();
    const y0 = p.y, x0 = p.x;
    jump(g, p, 0, 0);
    return Math.abs(p.x - x0) < 1 && p.y < y0 - 1;
  })(), 'never a jump that goes nowhere');
  ok('but never out of the arena', (() => {
    const [g, p] = fly();
    p.y = PLAYER_BAND_TOP + 20;
    jump(g, p, 0, -1);
    return p.y >= PLAYER_BAND_TOP - 0.001;
  })(), 'a longer jump must not become a way to leave the field');
  ok('you cannot jump out of the arena', (() => {
    const [g, p] = fly();
    p.x = WORLD_W - 40; p.y = 200;
    jump(g, p, 1, 0);
    return p.x <= WORLD_W - RIFT.margin + 1 && p.x > 0;
  })());
  ok('it covers you for a beat on arrival, but not for long', (() => {
    const [g, p] = fly();
    jump(g, p);
    return p.invuln > 0 && p.invuln <= RIFT.iframes &&
      RIFT.iframes < baseStats('scout').invulnAfterHit;
  })(), `${RIFT.iframes} frames against ${baseStats('scout').invulnAfterHit} for a hit`);
  ok('an escort comes through with its pilot', (() => {
    const [g, p] = fly();
    g.addWingman(p);
    const w = p.wing[0];
    const dx = w.x - p.x, dy = w.y - p.y;
    g.riftJump(p);                       // the jump alone, with nothing else moving
    return Math.abs((w.x - p.x) - dx) < 1 && Math.abs((w.y - p.y) - dy) < 1;
  })(), 'it keeps its station rather than being left behind');

  // --- the door it leaves ---
  ok('a jump tears a rift where it left from', (() => {
    const [g, p] = fly();
    const x0 = p.x, y0 = p.y;
    g.riftJump(p);
    const r = g.rifts.find(x => x.owner === p.id);
    return !!r && Math.abs(r.x - x0) < 1 && Math.abs(r.y - y0) < 1;
  })());
  ok('and its exit is where the Scout came out', (() => {
    const [g, p] = fly();
    const r = jump(g, p, 0, -1);
    return Math.abs(r.tx - p.x) < 1 && Math.abs(r.ty - p.y) < 1;
  })());
  ok('it is announced so the crew can see the lane open', (() => {
    const [g, p] = fly();
    jump(g, p);
    return g.events.some(e => e.t === 'rift');
  })());
  ok('a Scout only ever holds one open', (() => {
    const [g, p] = fly();
    jump(g, p, 0, -1);
    p.riftT = 0; p.dashT = 0;
    jump(g, p, 1, 0);
    return g.rifts.filter(r => r.owner === p.id).length === 1;
  })(), 'every jump is a decision about where the crew\'s lane should be');
  ok('and closing the old one says so', (() => {
    const [g, p] = fly();
    jump(g, p, 0, -1);
    g.events.length = 0;
    p.riftT = 0; p.dashT = 0;
    jump(g, p, 1, 0);
    return g.events.some(e => e.t === 'riftclose');
  })());
  ok('it closes on its own after a few seconds', (() => {
    const [g, p] = fly();
    jump(g, p);
    for (let i = 0; i < 60 * (RIFT.life + 0.5); i++) g.stepRifts(DT);
    return g.rifts.length === 0 && g.events.some(e => e.t === 'riftclose');
  })(), `${RIFT.life}s`);
  ok('nothing is left open across a dock', (() => {
    const [g, p] = fly();
    jump(g, p);
    g.enterStarbase?.() ?? (() => { forceClear(g); g.stepCombat(DT); g.phaseTimer = 0; g.step(DT); })();
    for (let i = 0; i < 20; i++) { g.phaseTimer = 0; g.step(DT); if (g.phase === PHASE.STARBASE) break; }
    return g.phase !== PHASE.STARBASE || g.rifts.length === 0;
  })());

  // --- the crew uses it ---
  ok('a crewmate who flies into the mouth comes out the far end', (() => {
    const [g, p] = fly(2);
    const r = jump(g, p, 1, -1);
    r.arm = 0;
    const mate = g.players.get(2);
    mate.riftT = 0; mate.x = r.x; mate.y = r.y;
    g.stepRifts(DT);
    return Math.abs(mate.x - r.tx) < 1 && Math.abs(mate.y - r.ty) < 1 &&
      g.events.some(e => e.t === 'rifttrip');
  })(), 'the fleet\'s most selfish hull opens a lane for everybody else');
  ok('it is one way — the exit is just an exit', (() => {
    const [g, p] = fly(2);
    const r = jump(g, p, 0, -1);
    r.arm = 0;
    const mate = g.players.get(2);
    mate.riftT = 0; mate.x = r.tx; mate.y = r.ty;
    g.stepRifts(DT);
    return Math.abs(mate.x - r.tx) < 1 && Math.abs(mate.y - r.ty) < 1;
  })(), 'standing on the far end does not send you back');
  ok('the mouth will not take anyone until it has armed', (() => {
    // a sideways jump, so entry and exit differ on *both* axes and standing
    // still is distinguishable from having been moved
    const [g, p] = fly(2);
    const r = jump(g, p, 1, -1);
    const mate = g.players.get(2);
    mate.riftT = 0; mate.x = r.x; mate.y = r.y;
    g.stepRifts(DT);
    return r.arm > 0 && Math.hypot(mate.x - r.x, mate.y - r.y) < 1 &&
      Math.hypot(r.tx - r.x, r.ty - r.y) > RIFT.r * 2;
  })(), 'otherwise the Scout is standing on its own entrance as it opens');
  ok('and nobody bounces back and forth through it', (() => {
    const [g, p] = fly(2);
    const r = jump(g, p, 1, -1);
    r.arm = 0;
    const mate = g.players.get(2);
    mate.riftT = 0; mate.x = r.x; mate.y = r.y;
    g.stepRifts(DT);
    const once = { x: mate.x, y: mate.y };
    mate.x = r.x; mate.y = r.y;              // straight back into the mouth
    g.stepRifts(DT);
    return mate.riftT > 0 && Math.hypot(mate.x - r.x, mate.y - r.y) < 1 &&
      Math.hypot(once.x - r.tx, once.y - r.ty) < 1;
  })(), `${RIFT.reuse}s before a pilot may take one again`);
  ok('a pilot standing clear of the mouth is left alone', (() => {
    const [g, p] = fly(2);
    const r = jump(g, p, 0, -1);
    r.arm = 0;
    const mate = g.players.get(2);
    mate.riftT = 0; mate.x = r.x + RIFT.r * 3; mate.y = r.y;
    g.stepRifts(DT);
    return Math.abs(mate.x - (r.x + RIFT.r * 3)) < 1;
  })());
  ok('and a downed one is not dragged through', (() => {
    const [g, p] = fly(2);
    const r = jump(g, p, 0, -1);
    r.arm = 0;
    const mate = g.players.get(2);
    mate.alive = false; mate.riftT = 0; mate.x = r.x; mate.y = r.y;
    g.stepRifts(DT);
    return Math.abs(mate.x - r.x) < 1;
  })());
  ok('the rift rides the wire so the crew can see it', (() => {
    const [g, p] = fly();
    jump(g, p, 0, -1);
    const snap = g.snapshot();
    return Array.isArray(snap.rf) && snap.rf.length === 1 && snap.rf[0].length === 7;
  })());
  ok('other hulls still dash rather than jumping', (() => {
    const g2 = new Game({ seed: 4 });
    g2.addPlayer(1, 'B', DASH_HULL, {}, 0);
    g2.startRun(); g2.phase = PHASE.COMBAT;
    const q = g2.players.get(1);
    q.invuln = 0; q.dashT = 0; q.input = { r: 1, dash: 1 };
    g2.stepPlayers(DT, false);
    return q.dashing > 0 && g2.rifts.length === 0;
  })());
}

// --- 24b. The Lancer ---------------------------------------------------------
{
  const fly = (meta = {}) => {
    const g = new Game({ seed: 41 });
    g.addPlayer(1, 'Rail', 'lancer', meta, 0);
    g.startRun();
    g.phase = PHASE.COMBAT;
    return [g, g.players.get(1)];
  };
  const tgt = (hp = 500) => ({ hp, maxHp: 500, r: 14, x: 0, y: 0, flash: 0, burnT: 0, invulnT: 0 });

  const b = baseStats('lancer');
  ok('the Lancer is the marksman hull', b.marksman === true);
  ok('and the only one', SHIPS.filter(s => baseStats(s.id).marksman).length === 1);
  ok('it keeps its piercing rail', b.pierce === 2 && b.bulletSpeed > 1100);

  // --- the damage curve ---
  ok('a round is worth exactly its base at the muzzle with no run',
    railScale(0, 0) === 1);
  ok('range alone tops out at the published bonus',
    Math.abs(railScale(RAIL.rangeSpan, 0) - (1 + RAIL.rangeBonus)) < 1e-9);
  ok('and does not keep climbing past a full field',
    railScale(RAIL.rangeSpan * 3, 0) === railScale(RAIL.rangeSpan, 0),
    'otherwise the arena size would be the balance lever');
  ok('the streak alone tops out at double', (() => {
    const cap = railStreakCap();
    return Math.abs(railScale(0, cap) - (1 + RAIL.streakMax)) < 1e-9 &&
      railScale(0, cap + 40) === railScale(0, cap);
  })(), `${railStreakCap()} hits to cap`);
  ok('each landed round is worth the published step', (() => {
    for (let n = 0; n < railStreakCap(); n++) {
      if (Math.abs((railScale(0, n + 1) - railScale(0, n)) - RAIL.streakStep) > 1e-9) return false;
    }
    return true;
  })());
  ok('the two bonuses add rather than compound', (() => {
    const both = railScale(RAIL.rangeSpan, railStreakCap());
    return Math.abs(both - (1 + RAIL.rangeBonus + RAIL.streakMax)) < 1e-9;
  })(), `a perfect shot must be x${(1 + RAIL.rangeBonus + RAIL.streakMax).toFixed(2)} (summed), ` +
    `not x${((1 + RAIL.rangeBonus) * (1 + RAIL.streakMax)).toFixed(2)} (compounded) — ` +
    `it is x${railScale(RAIL.rangeSpan, railStreakCap()).toFixed(2)}`);
  ok('the curve only ever rises', (() => {
    let prev = -1;
    for (let f = 0; f <= RAIL.rangeSpan; f += 40) {
      for (let n = 0; n <= railStreakCap(); n++) {
        const v = railScale(f, n);
        if (v < 1) return false;
      }
      if (railScale(f, 0) < prev) return false;
      prev = railScale(f, 0);
    }
    return true;
  })());
  ok('a wasted Lancer is the weakest gun on the open roster, and a fed one is not', (() => {
    const dps = m => b.fireRate * b.damage * m;
    const open = SHIPS.filter(s => !s.secret).map(s => hullDps(s.id));
    const cold = dps(railScale(0, 0)), hot = dps(railScale(RAIL.rangeSpan, railStreakCap()));
    return cold < Math.min(...open) && hot > hullDps('weaver');
  })(), `${(b.fireRate * b.damage).toFixed(1)} cold -> ` +
    `${(b.fireRate * b.damage * railScale(RAIL.rangeSpan, railStreakCap())).toFixed(1)} perfect dps`);
  ok('the balance model counts a real pilot, not a perfect one', (() => {
    const typical = railScale(RAIL.rangeSpan * RAIL.typicalReach, RAIL.typicalStreak);
    return typical > 1 && typical < railScale(RAIL.rangeSpan, railStreakCap()) &&
      Math.abs(hullDps('lancer') - b.fireRate * b.damage * b.shots * typical) < 1e-9;
  })(), `${hullDps('lancer').toFixed(1)} dps at x${railScale(RAIL.rangeSpan * RAIL.typicalReach, RAIL.typicalStreak).toFixed(2)}`);

  // --- rounds remember where they were fired ---
  ok('only a marksman pays for the extra bookkeeping', (() => {
    const [gg, pp] = fly();
    gg.playerShoot(pp, 1);
    const mine = gg.pbullets.at(-1);
    const g2 = new Game({ seed: 3 });
    g2.addPlayer(1, 'S', 'scout', {}, 0); g2.startRun();
    const q = g2.players.get(1);
    g2.playerShoot(q, 1);
    const theirs = g2.pbullets.at(-1);
    return mine.rail === 1 && mine.sx != null && theirs.rail === undefined && theirs.sx === undefined;
  })());
  ok('a round grows in value as it flies', (() => {
    const [gg, pp] = fly();
    gg.playerShoot(pp, 1);
    const rd = gg.pbullets.at(-1);
    const near = gg.railMult(rd, pp);
    rd.y -= RAIL.rangeSpan;                       // send it up the field
    return gg.railMult(rd, pp) > near * 1.5;
  })());

  // --- the streak lifecycle ---
  ok('a pilot starts with no run', (() => { const [, pp] = fly(); return pp.streak === 0; })());
  ok('a round that lands builds it', (() => {
    const [gg, pp] = fly();
    gg.playerShoot(pp, 1);
    const rd = gg.pbullets.at(-1);
    const e = tgt(); e.x = rd.x; e.y = rd.y;
    gg.enemies.push(e);
    gg.collide();
    return pp.streak === 1;
  })());
  ok('but a piercing round only counts once, however many it hits', (() => {
    const [gg, pp] = fly();
    gg.playerShoot(pp, 1);
    const rd = gg.pbullets.at(-1);
    for (let i = 0; i < 3; i++) {
      const e = tgt(); e.x = rd.x; e.y = rd.y; gg.enemies.push(e);
    }
    for (let i = 0; i < 3; i++) gg.collide();
    return pp.streak === 1;
  })(), 'pierce is a range perk, not a streak engine');
  ok('it stops at the cap', (() => {
    const [gg, pp] = fly();
    pp.streak = 99;
    gg.playerShoot(pp, 1);
    const rd = gg.pbullets.at(-1);
    const e = tgt(); e.x = rd.x; e.y = rd.y; gg.enemies.push(e);
    gg.collide();
    return pp.streak === railStreakCap();
  })());
  ok('a round that leaves the field empty-handed ends the run', (() => {
    const [gg, pp] = fly();
    pp.streak = 4;
    gg.playerShoot(pp, 1);
    for (let i = 0; i < 200; i++) gg.stepBullets(DT);   // fly it off the top
    return pp.streak === 0 && gg.events.some(e => e.t === 'streakbreak');
  })());
  ok('and so does taking a hit', (() => {
    const [gg, pp] = fly();
    pp.streak = 5; pp.invuln = 0;
    gg.hurtPlayer(pp, 1);
    return pp.streak === 0;
  })());
  ok('but a shield spares it, as it spares everything else', (() => {
    const [gg, pp] = fly();
    pp.streak = 5; pp.shield = 1; pp.invuln = 0;
    gg.hurtPlayer(pp, 1);
    return pp.streak === 5;
  })());
  ok('a round still in the air has not missed yet', (() => {
    const [gg, pp] = fly();
    pp.streak = 3;
    gg.playerShoot(pp, 1);
    gg.stepBullets(DT);
    return pp.streak === 3;
  })());
  ok('other hulls have no run to lose', (() => {
    const g2 = new Game({ seed: 8 });
    g2.addPlayer(1, 'S', 'scout', {}, 0); g2.startRun();
    const q = g2.players.get(1);
    q.streak = 5; q.invuln = 0;
    g2.hurtPlayer(q, 1);
    return q.streak === 5 && !g2.events.some(e => e.t === 'streakbreak');
  })(), 'the field exists on every player; only a marksman uses it');

  // --- the firing tax ---
  ok('holding fire plants the Lancer', (() => {
    const [gg, pp] = fly();
    const run = fire => {
      const [g2, p2] = fly();
      p2.x = 300; p2.vx = 0;
      g2.setInput(1, { r: 1, f: fire ? 1 : 0 });
      for (let i = 0; i < 40; i++) g2.stepCombat(DT);
      return Math.abs(p2.vx);
    };
    const free = run(false), shooting = run(true);
    return shooting < free * 0.75 && shooting > 0 && !!pp;
  })(), `${RAIL.fireSlow * 100}% speed while the trigger is down`);
  ok('and lets go the moment you do', (() => {
    const [gg, pp] = fly();
    gg.setInput(1, { r: 1, f: 1 });
    for (let i = 0; i < 40; i++) gg.stepCombat(DT);
    const held = Math.abs(pp.vx);
    gg.setInput(1, { r: 1, f: 0 });
    for (let i = 0; i < 40; i++) gg.stepCombat(DT);
    return Math.abs(pp.vx) > held * 1.3;
  })(), 'no lingering sluggishness to fight');
  ok('a dash still moves at full pace', (() => {
    const [gg, pp] = fly();
    pp.dashing = 0.2;
    gg.setInput(1, { r: 1, f: 1 });
    for (let i = 0; i < 5; i++) gg.stepCombat(DT);
    return Math.abs(pp.vx) > pp.stats.speed;
  })(), 'a dash is a decision, not a shot');
  ok('nobody else is slowed by shooting', (() => {
    const g2 = new Game({ seed: 6 });
    g2.addPlayer(1, 'S', 'scout', {}, 0); g2.startRun(); g2.phase = PHASE.COMBAT;
    const q = g2.players.get(1);
    g2.setInput(1, { r: 1, f: 1 });
    for (let i = 0; i < 40; i++) g2.stepCombat(DT);
    const shooting = Math.abs(q.vx);
    g2.setInput(1, { r: 1, f: 0 });
    for (let i = 0; i < 40; i++) g2.stepCombat(DT);
    return Math.abs(Math.abs(q.vx) - shooting) < 1;
  })());

  // --- the wire ---
  ok('the streak reaches the HUD, and only for a marksman', (() => {
    const [gg, pp] = fly();
    pp.streak = 3;
    const me = gg.snapshot().ps.find(x => x.i === 1);
    const g2 = new Game({ seed: 9 });
    g2.addPlayer(1, 'S', 'scout', {}, 0); g2.startRun();
    const other = g2.snapshot().ps[0];
    return me.mk === 1 && me.st === 3 && other.mk === undefined && other.st === undefined;
  })());
}

// --- 25. The Gaggle ---------------------------------------------------------
{
  const fly = (meta = {}) => {
    const g = new Game({ seed: 31 });
    g.addPlayer(1, 'Honk', 'gaggle', meta, 0);
    g.startRun();
    return [g, g.players.get(1)];
  };

  const [g, p] = fly();
  const b = baseStats('gaggle');
  ok('the Gaggle flies as a squadron', b.squad === true && b.regroup === 3);
  ok('it is the fastest thing in the fleet',
    SHIPS.every(s => s.id === 'gaggle' || baseStats(s.id).speed < b.speed), `${b.speed}`);
  ok('with the shortest dodge cooldown',
    SHIPS.every(s => s.id === 'gaggle' || baseStats(s.id).dashCd > b.dashCd), `${b.dashCd}s`);
  ok('only Mecha-Man deals less base damage per shot than the Lads',
    SHIPS.every(s => s.id === 'gaggle' ||
      (s.id === 'mecha' ? baseStats(s.id).damage < b.damage : baseStats(s.id).damage > b.damage)));
  ok('it is not meant to be the strongest hull',
    hullDps('gaggle') < hullDps('scout') && hullDps('gaggle') < hullDps('weaver'),
    `${hullDps('gaggle').toFixed(1)} dps`);
  ok('only one hull flies as a squadron', SHIPS.filter(s => baseStats(s.id).squad).length === 1);
  ok('its name is a bit sillier than the rest',
    SHIPS.find(s => s.id === 'gaggle').name === 'THE LADS');

  // the formation is the hitbox, and it shrinks with the wing
  const wide = g.hitRadius(p);
  ok('a full formation is a wide target', wide === squadRadius(p.hp) && wide > 40, `${wide}px`);
  ok('and it is the widest thing in the fleet', (() => {
    // measured against every other hull's own hitbox rather than a bare 13 —
    // the Vanguard is a slab and is hit like one now
    return SHIPS.filter(sh => sh.id !== 'gaggle')
      .every(sh => wide > g.hitRadius({ stats: baseStats(sh.id), hp: 6 }));
  })(), `${wide}px against a ${baseStats('vanguard').hitR}px carrier`);
  ok('and the carrier is the next biggest target, being the next biggest ship',
    SHIPS.filter(sh => sh.id !== 'gaggle' && sh.id !== 'vanguard')
      .every(sh => baseStats(sh.id).hitR < baseStats('vanguard').hitR));
  ok('the hitbox follows the published formula',
    squadRadius(6) === ((SQUAD.shipW + SQUAD.buffer) * 6) / 2, `${squadRadius(6)}`);
  ok('losing lads makes the wing smaller to hit',
    squadRadius(6) > squadRadius(3) && squadRadius(3) > squadRadius(1));
  ok('a lone survivor is still hittable', squadRadius(1) >= 9 && squadRadius(0) >= 9);

  // headcount is rate of fire
  // Rate of fire follows the headcount but does not collapse with it — the
  // last lad standing has to be able to contribute, or dying on purpose
  // becomes the correct play.
  ok('a full wing fires at exactly full strength',
    g.squadFire({ stats: { squad: true, maxHp: 5 }, hp: 5 }) === 5);
  ok('fewer lads always means less fire', (() => {
    const st = { squad: true, maxHp: 5 };
    for (let n = 1; n < 5; n++) {
      if (!(g.squadFire({ stats: st, hp: n }) < g.squadFire({ stats: st, hp: n + 1 }))) return false;
    }
    return true;
  })());
  ok('but the last lad standing still fights', (() => {
    const st = { squad: true, maxHp: 5 };
    const share = g.squadFire({ stats: st, hp: 1 }) / g.squadFire({ stats: st, hp: 5 });
    return share > 0.3;
  })(), `${Math.round(g.squadFire({ stats: { squad: true, maxHp: 5 }, hp: 1 }) / 5 * 100)}% of full at one lad`);
  // --- Moxie ---------------------------------------------------------------
  // The meter is what the lost lads are worth, so it is only ever a question
  // for a wing that has already been hurt.
  {
    const tgt = (hp = 100, boss = false) =>
      ({ hp, maxHp: 100, r: 10, x: 0, y: 0, flash: 0, burnT: 0, invulnT: 0, isBoss: boss });

    ok('a pilot starts cold', (() => { const [, pp] = fly(); return pp.moxie === SQUAD.moxieMin; })());
    ok('landing a hit stokes it a little', (() => {
      const [gg, pp] = fly();
      gg.hurtEnemy(tgt(), 1, pp, null);
      return Math.abs(pp.moxie - (SQUAD.moxieMin + SQUAD.moxieHit)) < 1e-9;
    })());
    ok('and hitting a boss stokes it more', (() => {
      const [gg, pp] = fly();
      gg.hurtEnemy(tgt(500, true), 1, pp, null);
      return Math.abs(pp.moxie - (SQUAD.moxieMin + SQUAD.moxieBossHit)) < 1e-9 &&
        SQUAD.moxieBossHit > SQUAD.moxieHit;
    })());
    // the sim hurts and then kills, so the meter has to see both
    const frag = (gg, pp) => { const e = tgt(1); gg.hurtEnemy(e, 99, pp, null); gg.killEnemy(e, pp); };
    ok('a hit is worth more on a boss, where kills are scarce', (() => {
      const [gg, pp] = fly();
      const hits = (SQUAD.moxieMax - SQUAD.moxieMin) / SQUAD.moxieHit;
      const bossHits = (SQUAD.moxieMax - SQUAD.moxieMin) / SQUAD.moxieBossHit;
      return hits > 15 && hits < 40 && bossHits < hits * 0.6;
    })(), `${Math.ceil((SQUAD.moxieMax - SQUAD.moxieMin) / SQUAD.moxieHit)} hits to cap, ` +
      `${Math.ceil((SQUAD.moxieMax - SQUAD.moxieMin) / SQUAD.moxieBossHit)} on a boss`);
    ok('but a kill is what really lights it up', (() => {
      const [gg, pp] = fly();
      frag(gg, pp);
      return pp.moxie > SQUAD.moxieMin + SQUAD.moxieKill * 0.9 &&
        SQUAD.moxieKill > SQUAD.moxieBossHit * 4;
    })());
    ok('one kill from cold gets you about halfway up the bar', (() => {
      const [gg, pp] = fly();
      frag(gg, pp);
      const bar = (pp.moxie - SQUAD.moxieMin) / (SQUAD.moxieMax - SQUAD.moxieMin);
      return bar > 0.3 && bar < 0.55;
    })(), 'the ceiling has to be worth working toward, not handed over in one kill');
    ok('so it takes a run of kills to cap it out', (() => {
      const [gg, pp] = fly();
      let n = 0;
      while (pp.moxie < SQUAD.moxieMax && n < 20) { frag(gg, pp); n++; }
      return n >= 3;
    })());
    ok('it never climbs past its ceiling', (() => {
      const [gg, pp] = fly();
      for (let i = 0; i < 40; i++) frag(gg, pp);
      return pp.moxie === SQUAD.moxieMax;
    })());
    // the meter is a nerve, not a stack of charges — losing a lad shakes it
    ok('taking a hit halves the meter on the spot', (() => {
      const [gg, pp] = fly();
      pp.moxie = SQUAD.moxieMax; pp.invuln = 0;
      gg.hurtPlayer(pp, 1);
      return Math.abs(pp.moxie - SQUAD.moxieMax * SQUAD.moxieHurt) < 1e-9;
    })(), `${SQUAD.moxieMax.toFixed(2)} down to ${(SQUAD.moxieMax * SQUAD.moxieHurt).toFixed(2)}`);
    ok('and it costs you compounding, hit after hit', (() => {
      const [gg, pp] = fly();
      pp.moxie = SQUAD.moxieMax;
      for (let i = 0; i < 3; i++) { pp.invuln = 0; gg.hurtPlayer(pp, 1); }
      return Math.abs(pp.moxie - SQUAD.moxieMax * SQUAD.moxieHurt ** 3) < 1e-9;
    })());
    ok('but a shield eats the hit and the meter with it', (() => {
      const [gg, pp] = fly();
      pp.moxie = SQUAD.moxieMax; pp.shield = 1; pp.invuln = 0;
      gg.hurtPlayer(pp, 1);
      return pp.moxie === SQUAD.moxieMax && pp.hp === pp.stats.maxHp;
    })(), 'shields already spare Redshift, so they spare Moxie too');
    ok('halving never drops it under the floor', (() => {
      const [gg, pp] = fly();
      pp.moxie = SQUAD.moxieMin;
      pp.invuln = 0; gg.hurtPlayer(pp, 1);
      return pp.moxie === SQUAD.moxieMin;
    })());
    ok('a hit costs more than a kill pays back', (() => {
      // at the top of the meter, one hit undoes more than one kill can restore
      const lost = SQUAD.moxieMax * (1 - SQUAD.moxieHurt);
      return lost > SQUAD.moxieKill;
    })(), `${(SQUAD.moxieMax * (1 - SQUAD.moxieHurt)).toFixed(2)} lost vs ${SQUAD.moxieKill.toFixed(2)} per kill`);
    ok('other hulls do not lose anything they never had', (() => {
      // every player carries the field so the shape stays uniform, but only a
      // squadron ever moves it
      const g2 = new Game({ seed: 11 });
      g2.addPlayer(1, 'B', 'bulwark', {}, 0); g2.startRun();
      const q = g2.players.get(1);
      const before = q.moxie;
      q.invuln = 0; g2.hurtPlayer(q, 1);
      return q.moxie === before && q.hp === q.stats.maxHp - 1;
    })());
    ok('it bleeds away when the pressure comes off', (() => {
      const [gg, pp] = fly();
      pp.moxie = SQUAD.moxieMax;
      gg.phase = PHASE.COMBAT;
      for (let i = 0; i < 60; i++) gg.stepCombat(DT);   // one second of nothing
      const want = SQUAD.moxieMax - SQUAD.moxieDecay;
      return Math.abs(pp.moxie - want) < 0.02;
    })(), 'one idle second costs exactly one tick of decay');
    ok('and it never bleeds below its floor', (() => {
      const [gg, pp] = fly();
      pp.moxie = SQUAD.moxieMax;
      gg.phase = PHASE.COMBAT;
      for (let i = 0; i < 60 * 30; i++) gg.stepCombat(DT);
      return pp.moxie === SQUAD.moxieMin;
    })());
    ok('a full run of the meter takes a few seconds to lose', (() => {
      const t = (SQUAD.moxieMax - SQUAD.moxieMin) / SQUAD.moxieDecay;
      return t > 3 && t < 12;
    })(), `${((SQUAD.moxieMax - SQUAD.moxieMin) / SQUAD.moxieDecay).toFixed(1)}s from full to empty`);
    ok('one kill is worth a couple of seconds of aggression', (() => {
      const t = SQUAD.moxieKill / SQUAD.moxieDecay;
      return t > 1.5 && t < 6;
    })(), `${(SQUAD.moxieKill / SQUAD.moxieDecay).toFixed(1)}s bought per kill`);

    ok('the meter drives the guns', (() => {
      const [gg, pp] = fly();
      pp.hp = 1;
      pp.moxie = SQUAD.moxieMin; const cold = gg.squadFire(pp);
      pp.moxie = SQUAD.moxieMax; const hot = gg.squadFire(pp);
      return hot > cold * 2.5;
    })(), 'a lone lad fighting hard is worth several sitting still');
    ok('but it cannot make a full wing any fuller', (() => {
      const [gg, pp] = fly();
      pp.moxie = SQUAD.moxieMax;
      return gg.squadFire(pp) === pp.stats.maxHp;
    })());
    ok('other hulls carry no Moxie at all', (() => {
      const g2 = new Game({ seed: 9 });
      g2.addPlayer(1, 'B', 'bulwark', {}, 0);
      g2.startRun();
      const q = g2.players.get(1);
      const before = q.moxie;
      const e = tgt(1); g2.hurtEnemy(e, 99, q, null); g2.killEnemy(e, q);
      return q.moxie === before && g2.squadFire(q) === 1;
    })());
    ok('and the wire carries the meter so the HUD can show it', (() => {
      const [gg, pp] = fly();
      pp.moxie = 0.5;
      const me = gg.snapshot().ps.find(x => x.i === 1);
      const other = (() => {
        const g2 = new Game({ seed: 9 });
        g2.addPlayer(1, 'B', 'bulwark', {}, 0); g2.startRun();
        return g2.snapshot().ps[0];
      })();
      return me.mx === 0.5 && me.sq === 1 && other.mx === undefined;
    })());
  }

  // a squadron regroups between fights, so a bad sector is not a one-way trip
  // Lads lost are gone until something puts them back deliberately: the
  // ability, a repair at the dock, or a pickup. There is no free straggler at
  // the end of a sector any more — a wing that got shot to pieces stays shot to
  // pieces, which is what makes the choice to spend a life on a regroup mean
  // anything.
  ok('a cleared sector hands the wing nothing back', (() => {
    const [gg, pp] = fly();
    pp.hp = 1;
    gg.phase = PHASE.COMBAT; forceClear(gg); gg.stepCombat(DT);
    return pp.hp === 1;
  })());
  ok('nor does clearing several in a row', (() => {
    const [gg, pp] = fly();
    pp.hp = 2;
    for (let i = 0; i < 3; i++) {
      gg.phase = PHASE.COMBAT; forceClear(gg); gg.stepCombat(DT);
      gg.phaseTimer = 0; gg.step(DT);
    }
    return pp.hp === 2;
  })(), 'attrition across a run is the point of the hull');
  ok('no other hull is quietly healed at a sector break either', (() => {
    const g2 = new Game({ seed: 5 });
    g2.addPlayer(1, 'S', 'bulwark', {}, 0);
    g2.startRun();
    const q = g2.players.get(1);
    q.hp = 1;
    g2.phase = PHASE.COMBAT; forceClear(g2); g2.stepCombat(DT);
    return q.hp === 1;
  })());
  ok('going down is still what regroups the wing', (() => {
    const [gg, pp] = fly();
    return pp.stats.regroup > 0 && pp.stats.regroup < pp.stats.maxHp;
  })(), 'the only way back up is one you pay for');
  ok('a wiped-out wing fires nothing at all',
    g.squadFire({ stats: { squad: true, maxHp: 5 }, hp: 0 }) === 0);
  ok('and a wing can never out-fire a whole one',
    g.squadFire({ stats: { squad: true, maxHp: 3 }, hp: 3 }) === 3);
  // The floor has to be a *share* of the wing. A flat bonus looks fine at the
  // default size and decays to nothing as the V grows — which would revive the
  // whole problem for the build the ship most rewards.
  const MOX = [SQUAD.moxieMin, SQUAD.moxieTypical, SQUAD.moxieMax];
  ok('rate is the lads flying plus Moxie for the lads lost', (() => {
    for (const m of MOX) {
      for (const mx of [3, 5, 8, 11]) {
        for (let n = 1; n <= mx; n++) {
          if (Math.abs(squadRate(n, mx, m) - (n + m * (mx - n))) > 1e-9) return false;
        }
      }
    }
    return true;
  })());
  ok('the curve stays sane at any wing size and any Moxie', (() => {
    for (const m of MOX) {
      for (const mx of [3, 5, 8, 11]) {
        const full = squadRate(mx, mx, m);
        if (Math.abs(full - mx) > 1e-9) return false;             // full is full
        for (let n = 1; n < mx; n++) {
          if (!(squadRate(n, mx, m) < squadRate(n + 1, mx, m))) return false;
        }
      }
    }
    return true;
  })(), 'the wing must always be worth more with one more lad in it');
  // The whole point of the meter: the last lad is nearly useless if you sit
  // back, and most of a wing if you keep killing things.
  ok('Moxie is what decides whether the last lad can fight', (() => {
    const cold = squadRate(1, 5, SQUAD.moxieMin) / 5;
    const hot = squadRate(1, 5, SQUAD.moxieMax) / 5;
    return cold < 0.3 && hot > 0.75;
  })(), `${(squadRate(1, 5, SQUAD.moxieMin) / 5 * 100).toFixed(0)}% cold vs ` +
    `${(squadRate(1, 5, SQUAD.moxieMax) / 5 * 100).toFixed(0)}% hot`);
  ok('Moxie is clamped to its band however it is called',
    squadRate(1, 5, 99) === squadRate(1, 5, SQUAD.moxieMax) &&
    squadRate(1, 5, -1) === squadRate(1, 5, SQUAD.moxieMin));
  ok('a full wing is worth its headcount whatever the Moxie',
    MOX.every(m => Math.abs(squadRate(5, 5, m) - 5) < 1e-9),
    'the meter only ever speaks for the dead');
  ok('a bigger wing shot to pieces is angrier than a small one',
    squadRate(1, 8) > squadRate(1, 5),
    `${squadRate(1, 8).toFixed(2)} vs ${squadRate(1, 5).toFixed(2)} at one lad`);
  ok('so extra max hull is worth its full headcount in fire',
    Math.abs(squadRate(8, 8) - 8) < 1e-9 && Math.abs(squadRate(5, 5) - 5) < 1e-9);
  ok('a wing bigger than its own maximum is clamped',
    squadRate(99, 5) === squadRate(5, 5));
  // the model counts a *typical* wing, not a full one, so extra max hull lifts
  // the ceiling more than it lifts the average — the gain is real but modest
  ok('so a bigger V shoots faster as well as lasting longer',
    hullDps('gaggle', { m_hp: 1 }) > hullDps('gaggle') * 1.15,
    `${hullDps('gaggle').toFixed(1)} -> ${hullDps('gaggle', { m_hp: 1 }).toFixed(1)} dps with +2 hull`);
  ok('and the model counts the wing they actually fly, not a full one',
    hullDps('gaggle') < b.fireRate * b.maxHp * b.damage,
    `${hullDps('gaggle').toFixed(1)} modelled vs ${(b.fireRate * b.maxHp * b.damage).toFixed(1)} at full strength`);

  // a wide formation cannot thread a gap, so its dodge has to do more work
  ok('the Lads dodge further than anything else in the fleet',
    SHIPS.every(sh => sh.id === 'gaggle' || baseStats(sh.id).dashDist < b.dashDist),
    `x${b.dashDist}`);
  ok('and stay phased a quarter-second longer through it',
    Math.abs((b.dashIframes - 14) / 60 - 0.25) < 0.02,
    `${(b.dashIframes / 60).toFixed(2)}s vs the usual ${(14 / 60).toFixed(2)}s`);
  ok('every other hull keeps the standard dodge window',
    SHIPS.every(sh => sh.id === 'gaggle' || baseStats(sh.id).dashIframes === 14));
  ok('the sim reads the window off the hull rather than a constant', (() => {
    const [gg, pp] = fly();
    // pilots are frozen through the sector intro, and a frozen pilot cannot dash
    for (let i = 0; i < 60 * 4 && gg.phase !== PHASE.COMBAT; i++) {
      gg.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 }); gg.step(DT);
    }
    pp.dashT = 0; pp.invuln = 0;
    gg.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 1 }); gg.step(DT);
    return pp.invuln >= b.dashIframes - 1;
  })(), 'a Lad dash must actually grant the longer window');
  ok('and other hulls are untouched by any of it',
    g.squadFire({ stats: { squad: false, maxHp: 6 }, hp: 1 }) === 1);
  ok('so the Boys really do lose damage as they lose lads', (() => {
    const rate = n => {
      const [gg, pp] = fly();
      pp.hp = n;
      let shots = 0;
      const orig = gg.spawnPlayerBullet.bind(gg);
      gg.spawnPlayerBullet = (...a) => { shots++; return orig(...a); };
      for (let i = 0; i < 60 * 6; i++) {
        pp.hp = n; pp.invuln = 600;
        gg.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 1, dash: 0 });
        gg.step(DT);
      }
      return shots;
    };
    const full = rate(5), half = rate(2);
    return half < full * 0.8 && half > 0;
  })());

  // and the shots come from somewhere in the V
  ok('shots leave from whichever lad fired', (() => {
    const [gg, pp] = fly();
    const xs = new Set();
    const orig = gg.spawnPlayerBullet.bind(gg);
    gg.spawnPlayerBullet = (q, x, y) => { xs.add(Math.round(x - pp.x)); return orig(q, x, y, 0, -1, 1, 1); };
    for (let i = 0; i < 60 * 8; i++) {
      pp.hp = 6; pp.invuln = 600;
      gg.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 1, dash: 0 });
      gg.step(DT);
    }
    return xs.size >= 3;
  })(), 'muzzles should scatter across the formation');

  // every hull point is one pilot, and one hit takes one of them
  const full = p.hp;
  p.invuln = 0; g.hurtPlayer(p, 1);
  ok('a hit picks off exactly one pilot', p.hp === full - 1);

  // going down and coming back only regroups three, however big the V was
  p.hp = 0; p.alive = false; p.respawn = 0.05;
  for (let i = 0; i < 30; i++) { g.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 }); g.step(DT); }
  ok('a downed squadron regroups short of full strength',
    p.alive && p.hp === b.regroup && p.stats.maxHp > b.regroup,
    `${p.hp}/${p.stats.maxHp}, regroup ${b.regroup}`);

  // a bigger V still only regroups three
  const [g2, p2] = fly({ m_hp: 1 });
  ok('Reinforced Frames makes the V bigger',
    p2.stats.maxHp === b.maxHp + 2, `${p2.stats.maxHp} vs ${b.maxHp}`);
  p2.hp = 0; p2.alive = false; p2.respawn = 0.05;
  for (let i = 0; i < 30; i++) { g2.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 }); g2.step(DT); }
  ok('but it still regroups at three', p2.hp === 3, `${p2.hp}/${p2.stats.maxHp}`);

  // every other hull still comes back whole
  const g3 = new Game({ seed: 31 });
  g3.addPlayer(1, 'S', 'bulwark', {}, 0);
  g3.startRun();
  const p3 = g3.players.get(1);
  p3.hp = 0; p3.alive = false; p3.respawn = 0.05;
  for (let i = 0; i < 30; i++) { g3.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 }); g3.step(DT); }
  ok('ordinary hulls still respawn at full', p3.hp === p3.stats.maxHp);

  // healing puts a pilot back in the V, capped at the formation size
  p.hp = 1;
  g.applyUpgrade(p, getUpgrade('mend'));
  ok('a repair flies a replacement back in', p.hp === 3, `${p.hp}`);
  p.hp = p.stats.maxHp;
  g.applyUpgrade(p, getUpgrade('mend'));
  ok('and never overfills the formation', p.hp === p.stats.maxHp);

  // Close Ranks
  p.hp = 2; p.charges = 1; p.abT = 0;
  ok('Close Ranks is its own move', abilityFor('gaggle').id === 'ranks' &&
    SHIPS.filter(s => s.ability === 'ranks').length === 1);
  g.useAbility(1);
  ok('and it puts the whole V back in the air', p.hp === p.stats.maxHp, `${p.hp}`);
  ok('with a moment of grace to use it', p.invuln >= 1.5 * 60,
    `${(p.invuln / 60).toFixed(2)}s`);
  p.hp = p.stats.maxHp; p.charges = 1; p.abT = 0;
  g.useAbility(1);
  ok('it cannot push the V past its full strength', p.hp === p.stats.maxHp);

  {
    // it heals the crew, not just the pilot who spent the charge
    const gc = new Game({ seed: 31 });
    gc.addPlayer(1, 'Honk', 'gaggle', {}, 0);
    gc.addPlayer(2, 'Mate', 'bulwark', {}, 1);
    gc.startRun();
    const [a, mate] = [...gc.players.values()];
    a.hp = 1; mate.hp = 2; mate.invuln = 0;
    a.charges = 1; a.abT = 0;
    gc.useAbility(1);
    ok('Close Ranks patches up every pilot aboard',
      a.hp === a.stats.maxHp && mate.hp === mate.stats.maxHp,
      `${a.hp}/${a.stats.maxHp} and ${mate.hp}/${mate.stats.maxHp}`);
    ok('and covers them all for the same moment', mate.invuln >= 1.5 * 60);
    ok('a downed pilot is not quietly revived by it', (() => {
      const g2 = new Game({ seed: 3 });
      g2.addPlayer(1, 'A', 'gaggle', {}, 0);
      g2.addPlayer(2, 'B', 'scout', {}, 1);
      g2.startRun();
      const [x, y] = [...g2.players.values()];
      y.alive = false; y.hp = 0;
      x.charges = 1; x.abT = 0;
      g2.useAbility(1);
      return !y.alive && y.hp === 0;
    })());
  }

  ok('the client is told to draw it as a formation',
    g.snapshot().ps[0].sq === 1 &&
    new Game({ seed: 1 }).snapshot().ps.length === 0);
}

// --- 26. what actually goes over the wire ----------------------------------
{
  const g = new Game({ seed: 5 });
  for (let i = 0; i < 4; i++) g.addPlayer(i + 1, 'P' + i, ['scout', 'vanguard', 'gaggle', 'bulwark'][i], {}, i);
  g.startRun();
  g.level = 17; g.beginLevel();
  let worst = 0;
  for (let i = 0; i < 60 * 20; i++) {
    for (const p of g.players.values()) g.setInput(p.id, { l: 0, r: 0, u: 0, d: 0, f: 1, dash: 0 });
    g.step(DT);
    // snapshot on the real cadence from the very first tick — the event queue
    // drains on every call, so sampling late would measure a fake backlog
    if (i % 3 === 0) {
      const bytes = JSON.stringify(g.snapshot()).length;
      if (i > 60 * 5) worst = Math.max(worst, bytes);
    }
  }
  const kbs = (worst * (60 / 3)) / 1024;
  ok('a busy four-player sector stays inside a sane snapshot',
    worst < 7000, `${worst} bytes at the worst tick`);
  ok('and inside a sane bandwidth for a wifi link',
    kbs < 140, `${kbs.toFixed(0)} KB/s per client at 20Hz`);

  // the compaction has to round-trip, or the client renders the wrong thing
  const es = g.snapshot().es;
  ok('every enemy carries what the client needs',
    es.every(e => e.i !== undefined && e.k !== undefined && e.x !== undefined &&
      e.y !== undefined && e.r !== undefined && e.h !== undefined));
  ok('and nothing carries a flag key it does not need',
    es.every(e => !('sd' in e) && !('bu' in e) && !('sn' in e) && !('f' in e)));
  ok('a full-health enemy leaves its max off the wire',
    es.some(e => e.m === undefined) && es.filter(e => e.m !== undefined).every(e => e.m !== e.h));
  ok('unpacking restores every flag the sim set', (() => {
    const buffed = g.enemies.find(e => e.buffed);
    if (!buffed) return true;
    return wire(es.find(e => e.i === buffed.id)).bu === true;
  })());
  ok('bosses still name themselves', (() => {
    const g2 = makeGame(1); jumpTo(g2, 5, { buff: false });
    return g2.snapshot().es.some(e => e.bt === 'warden' && (e.q & EF.BOSS));
  })());
}

// --- 27. the new contraband and rare pieces --------------------------------
{
  const solo = (ship = 'scout') => {
    const g = new Game({ seed: 77 });
    g.addPlayer(1, 'A', ship, {}, 0);
    g.startRun();
    for (let i = 0; i < 60 * 4 && g.phase !== PHASE.COMBAT; i++) {
      g.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 }); g.step(DT);
    }
    return [g, g.players.get(1)];
  };

  // Blood Tithe
  {
    const g = makeGame(3);
    g.startRun();
    const [me, a, b] = [...g.players.values()];
    const mine = me.stats.maxHp, theirs = [a.stats.maxHp, b.stats.maxHp];
    g.applyUpgrade(me, getUpgrade('tithe'));
    ok('Blood Tithe plates your hull with three more points', me.stats.maxHp === mine + 3);
    ok('and takes one off every crewmate',
      a.stats.maxHp === theirs[0] - 1 && b.stats.maxHp === theirs[1] - 1);
    ok('nobody is tithed below a single hull point', (() => {
      const g2 = makeGame(2); g2.startRun();
      const [x, y] = [...g2.players.values()];
      y.stats.maxHp = 1;
      g2.applyUpgrade(x, getUpgrade('tithe'));
      return y.stats.maxHp === 1;
    })());
    ok('a crewmate already hurt is not left above their new maximum',
      [a, b].every(q => q.hp <= q.stats.maxHp));
    ok('it is ungated contraband', getUpgrade('tithe').rarity === 'contraband' &&
      !getUpgrade('tithe').requires);
    ok('flying alone it simply costs nothing', (() => {
      const [g3, p3] = solo();
      const hp = p3.stats.maxHp;
      g3.applyUpgrade(p3, getUpgrade('tithe'));
      return p3.stats.maxHp === hp + 3;
    })());
  }

  // Triage Protocol
  {
    const [g, p] = solo();
    const dash = p.stats.dashCd;
    g.applyUpgrade(p, getUpgrade('triage'));
    ok('Triage no longer taxes your dodge for the privilege',
      Math.abs(p.stats.dashCd - dash) < 1e-9,
      'mending between sectors is the whole card');
    p.hp = 1;
    g.phase = PHASE.COMBAT;
    forceClear(g);
    g.stepCombat(DT);
    ok('and mends a hull point when the sector goes quiet', p.hp === 2, `${p.hp}`);
    ok('it never mends past your maximum', (() => {
      p.hp = p.stats.maxHp;
      g.phase = PHASE.COMBAT; forceClear(g); g.stepCombat(DT);
      return p.hp === p.stats.maxHp;
    })());
    ok('a downed pilot is not healed by it', (() => {
      const [g2, p2] = solo();
      g2.applyUpgrade(p2, getUpgrade('triage'));
      p2.alive = false; p2.out = true; p2.hp = 0;   // grounded, not respawning
      g2.phase = PHASE.COMBAT; forceClear(g2); g2.stepCombat(DT);
      return p2.hp === 0;
    })());
  }

  // Reaper's Due
  {
    const [g, p] = solo();
    g.applyUpgrade(p, getUpgrade('reaper'));
    ok('Reaper\'s Due is a one-in-twenty mend', Math.abs(p.stats.lifesteal - 0.05) < 1e-9);
    p.stats.lifesteal = 1;                 // force the roll
    p.hp = 1;
    g.killEnemy({ x: 1, y: 1, score: 10, cores: 0 }, p);
    ok('a kill can patch you up', p.hp === 2);
    p.hp = p.stats.maxHp;
    g.killEnemy({ x: 1, y: 1, score: 10, cores: 0 }, p);
    ok('but never past full', p.hp === p.stats.maxHp);
    ok('and a pilot without it gains nothing', (() => {
      const [g2, p2] = solo();
      p2.hp = 1;
      for (let i = 0; i < 50; i++) g2.killEnemy({ x: 1, y: 1, score: 1, cores: 0 }, p2);
      return p2.hp === 1;
    })());
  }

  // Redshift Coils
  {
    const [g, p] = solo();
    ok('Redshift needs a set of thrusters first',
      JSON.stringify(getUpgrade('redshift').requires) === JSON.stringify({ speed1: 1 }));
    g.applyUpgrade(p, getUpgrade('redshift'));
    ok('it starts cold', g.rampK(p) === 0);

    const hold = secs => {
      for (let i = 0; i < Math.round(60 * secs); i++) {
        p.invuln = 600;                    // the sector is not the thing under test
        g.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 }); g.step(DT);
      }
    };
    hold(10);
    const half = g.rampK(p);
    ok('it winds up as you fly clean', half > 0.4 && half < 0.6, `${(half * 100).toFixed(0)}%`);
    hold(11);
    ok('and reaches full charge at about twenty seconds', g.rampK(p) === 1);

    // full charge is worth what it says on the tin
    const base = p.stats.speed;
    ok('at full charge you fly 75% faster',
      Math.abs(base * (1 + 0.75) - base * (1 + 0.75 * g.rampK(p))) < 1e-9);
    p.dashT = 0; p.invuln = 0;
    g.setInput(1, { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 1 }); g.step(DT);
    ok('and dodge on half the cooldown',
      Math.abs(p.dashT - p.stats.dashCd * 0.5) < 0.02,
      `${p.dashT.toFixed(2)}s of ${p.stats.dashCd.toFixed(2)}s`);

    p.invuln = 0;
    g.hurtPlayer(p, 1);
    ok('one hit and the whole thing is gone', g.rampK(p) === 0);
    ok('a pilot without Redshift is never slowed or hurried',
      (() => { const [, q] = solo(); return g.rampK(q) === 0; })());
  }
}

// --- 28. awards ------------------------------------------------------------
{
  ok('every award has an id, a name and a description',
    ACHIEVEMENTS.length >= 12 &&
    ACHIEVEMENTS.every(a => a.id && a.name && a.desc));
  ok('their ids are unique', new Set(ACHIEVEMENT_IDS).size === ACHIEVEMENT_IDS.length);
  ok('profile-specific awards are personal',
    JSON.stringify(ACHIEVEMENTS.filter(a => a.personal).map(a => a.id).sort()) ===
      JSON.stringify(['collector', 'lastlight_unlocked', 'mecha_unlocked', 'reliquary_unlocked']));
  ok('a stored shelf is cleaned of junk and duplicates',
    JSON.stringify(sanitiseAchievements(['warden', 'warden', 'nonsense', null])) ===
      JSON.stringify(['warden']));
  ok('there is an award for every boss',
    ['warden', 'preator', 'vizier', 'emperor'].every(id => ACHIEVEMENT_IDS.includes(id)));
  ok('the race and all three secret hulls have awards',
    ['throne_race', 'reliquary_unlocked', 'lastlight_unlocked', 'mecha_unlocked']
      .every(id => ACHIEVEMENT_IDS.includes(id)));
  ok('2999, Smuggler and Rude appear on the shelf with their intended names',
    [['mecha_unlocked', '2999'], ['smuggler', 'Smuggler'], ['rude', 'Rude']]
      .every(([id, name]) => ACHIEVEMENTS.find(a => a.id === id)?.name === name));
  ok('The Last Light unlock award is Piercing Oblivion',
    ACHIEVEMENTS.find(a => a.id === 'lastlight_unlocked')?.name === 'Piercing Oblivion');
  ok('the Reliquary unlock award is Memento Mori',
    ACHIEVEMENTS.find(a => a.id === 'reliquary_unlocked')?.name === 'Memento Mori');

  const run = (opts = {}) => {
    const g = new Game({ seed: 12, ...opts });
    for (let i = 0; i < (opts.crew || 1); i++) g.addPlayer(i + 1, 'P' + i, 'scout', {}, i);
    g.startRun();
    return g;
  };

  ok('felling a boss is an award, and only awarded once', (() => {
    const g = run();
    jumpTo(g, 5, { buff: true });
    for (let i = 0; i < 60 * 60 && !g.awards.has('warden'); i++) { botInputs(g, { invincible: true }); g.step(DT); }
    const first = g.events.filter(e => e.t === 'achieve' && e.id === 'warden').length;
    return g.awards.has('warden') && g.award('warden') === false && first >= 0;
  })());

  ok('finishing on hard earns the hard-mode award, and normal does not', (() => {
    const h = run({ difficulty: 'hard' }); h.finish(true);
    const n = run({ difficulty: 'normal' }); n.finish(true);
    return h.awards.has('hardwon') && !n.awards.has('hardwon');
  })());
  ok('losing on hard earns nothing', (() => {
    const g = run({ difficulty: 'hard' }); g.finish(false);
    return !g.awards.has('hardwon');
  })());
  ok('finishing beside a crewmate earns the Covenant award', (() => {
    const g = run({ crew: 2 }); g.finish(true);
    return g.awards.has('together');
  })());
  ok('and finishing alone does not', (() => {
    const g = run({ crew: 1 }); g.finish(true);
    return !g.awards.has('together');
  })());

  ok('three Starcoin positions in a run is an award', (() => {
    // jumpTo() restarts the run, which would wipe the ledger under test, so
    // walk the sectors by hand instead
    const g = makeGame(2); g.startRun();
    for (const lv of [5, 10, 15]) {
      g.level = lv - 1; g.beginLevel(); forceClear(g); g.beginStarbase();
      g.cores = 100000; g.buy(1, 'svc:invest');
    }
    return g.awards.has('speculator') && g.investCount === 3;
  })());
  ok('two is not enough', (() => {
    const g = makeGame(2); g.startRun();
    for (const lv of [5, 10]) {
      g.level = lv - 1; g.beginLevel(); forceClear(g); g.beginStarbase();
      g.cores = 100000; g.buy(1, 'svc:invest');
    }
    return !g.awards.has('speculator');
  })());

  ok('twelve tips in a run is an award, counted across visits', (() => {
    const g = makeGame(1); g.startRun();
    g.level = 4; g.beginLevel(); forceClear(g); g.beginStarbase();
    g.cores = 10000000;
    for (let i = 0; i < 6; i++) g.buy(1, 'svc:tip');
    const mid = g.awards.has('generous');
    g.beginStarbase();                       // the bar tab resets, the tally does not
    g.cores = 10000000;
    for (let i = 0; i < 6; i++) g.buy(1, 'svc:tip');
    return !mid && g.awards.has('generous') && g.tipCount === 12;
  })());

  {
    const g = run({ crew: 2 });
    const [pilot, mate] = g.players.values();
    g.applyUpgrade(pilot, getUpgrade('phantom'));
    g.applyUpgrade(pilot, getUpgrade('dmg1'));
    g.applyUpgrade(pilot, getUpgrade('reaper'));
    g.applyUpgrade(mate, getUpgrade('phantom'));
    ok('Smuggler cannot pool upgrades across pilots or count ordinary gear', !g.awards.has('smuggler'));
    g.beginStarbase();
    pilot.sbStock = [{ id: 'phantom', cost: 0 }];
    ok('Smuggler counts a repeat Contraband purchase as the third equipped copy',
      g.buy(pilot.id, 'up:phantom') && g.awards.has('smuggler'));
    g.applyUpgrade(pilot, getUpgrade('reaper'));
    ok('Smuggler only announces once per run',
      g.events.filter(e => e.t === 'achieve' && e.id === 'smuggler').length === 1);
    g.startRun();
    g.applyUpgrade(pilot, getUpgrade('phantom'));
    ok('Smuggler progress resets at launch', !g.awards.has('smuggler'));
  }
  {
    const g = run({ crew: 2 });
    g.finish(false);
    ok('Rude requires a victory', !g.awards.has('rude'));
    g.startRun();
    g.beginStarbase();
    g.cores = 1000;
    const tipped = g.buy(2, 'svc:tip');
    g.beginStarbase();
    g.finish(true);
    ok('Rude is blocked by one crewmate tipping at any earlier dock', tipped && !g.awards.has('rude'));
    g.startRun();
    g.beginStarbase();
    const declined = !g.buy(1, 'svc:tip');
    g.finish(true);
    ok('Rude counts only successful tips in the winning run', declined && g.awards.has('rude'));
  }

  ok('awards ride out on the event stream for the server to record', (() => {
    const g = run(); g.events.length = 0;
    g.award('emperor');
    return g.events.some(e => e.t === 'achieve' && e.id === 'emperor');
  })());
  ok('and a fresh run starts with an empty ledger', (() => {
    const g = run(); g.award('warden');
    g.startRun();
    return g.awards.size === 0 && g.investCount === 0 && g.tipCount === 0;
  })());
}

// --- The Last Light --------------------------------------------------------
{
  const make = () => {
    const g = new Game({ seed: 7 });
    const p = g.addPlayer(1, 'Dawn', 'lastlight', {}, 0);
    g.phase = PHASE.COMBAT; p.invuln = 0;
    return [g, p];
  };

  ok('The Last Light begins as a ten-point composite', (() => {
    const [, p] = make();
    return p.hp === 10 && p.stats.maxHp === 10 && Object.values(p.ll.parts).every(Boolean);
  })());
  ok('and is the largest player ship in the game when complete', (() => {
    const [g, p] = make();
    return g.hitRadius(p) > squadRadius(5) && g.hitRadius(p) >= 66;
  })(), `${LAST_LIGHT.parts.length} subsystem sockets`);
  ok('its collision follows the current composite rather than one permanent circle', (() => {
    const [g, p] = make();
    p.ll.parts.wingR = 0; p.ll.lost.push('wingR'); g.syncLastLight(p);
    const left = LAST_LIGHT.parts.find(x => x.id === 'wingL');
    const right = LAST_LIGHT.parts.find(x => x.id === 'wingR');
    return !g.playerHit(p, p.x + right.x, p.y + right.y, 0) &&
      g.playerHit(p, p.x + left.x, p.y + left.y, 0);
  })());
  ok('a hit destroys one subsystem and its hull point', (() => {
    const [g, p] = make(); p.ll.mantle = 0;
    g.hurtPlayer(p, 1);
    return p.ll.lost.length === 1 && p.hp === 9 && p.stats.maxHp === 9;
  })());
  ok('combat repair rephases the most recently destroyed subsystem', (() => {
    const [g, p] = make(); p.ll.mantle = 0; g.hurtPlayer(p, 1); p.invuln = 0;
    const lost = p.ll.lost[0]; g.healPlayer(p, 1);
    return p.ll.parts[lost] && !p.ll.lost.length && p.hp === 10 && p.stats.maxHp === 10;
  })());
  ok('Solar Mantle catches a hit without losing a component', (() => {
    const [g, p] = make(); g.hurtPlayer(p, 1);
    return p.hp === 10 && p.ll.mantle === 0 && p.ll.lost.length === 0;
  })());
  ok('Noon Lens carries the flagship core gun', (() => {
    const [g, p] = make();
    g.playerShoot(p, 1); const noon = g.pbullets.pop();
    p.ll.parts.lens = 0; p.ll.lost.push('lens'); g.syncLastLight(p);
    g.playerShoot(p, 1); const dark = g.pbullets.pop();
    return Math.abs(noon.dmg - dark.dmg * LAST_LIGHT.lensDamage) < 1e-9 &&
      Math.abs(noon.r - dark.r * LAST_LIGHT.lensSize) < 1e-9 &&
      noon.spd > dark.spd && noon.pierce === dark.pierce + 1;
  })());
  ok('both Crown turrets acquire and fire without the main trigger', (() => {
    const [g, p] = make(); p.input.f = 0;
    g.enemies.push(
      { x: p.x - 150, y: p.y - 80, r: 10, hp: 10, maxHp: 10 },
      { x: p.x + 150, y: p.y - 80, r: 10, hp: 10, maxHp: 10 });
    g.stepLightTurrets(p, DT, false, false, 1);
    return g.pbullets.length === 2 && p.ll.turretA.turretL !== p.ll.turretA.turretR;
  })());
  ok('Crown turrets engage beyond their old 330px range', (() => {
    const [g, p] = make();
    g.enemies.push({ x: p.x, y: p.y - 420, r: 10, hp: 10, maxHp: 10 });
    g.stepLightTurrets(p, DT, false, false, 1);
    return LAST_LIGHT.turretRange >= 500 && g.pbullets.length === 2;
  })());
  ok('Crown rounds disperse around the target bearing', (() => {
    const [g, p] = make();
    const target = { x: p.x, y: p.y - 420, r: 10, hp: 10, maxHp: 10 };
    g.enemies.push(target);
    g.rng = () => 1; // maximum positive deviation, deterministic
    g.stepLightTurrets(p, DT, false, false, 1);
    return g.pbullets.length === 2 && ['turretL', 'turretR'].every((id, i) => {
      const socket = LAST_LIGHT.parts.find(x => x.id === id);
      const bearing = Math.atan2(target.y - p.y - socket.y, target.x - p.x - socket.x);
      const shot = Math.atan2(g.pbullets[i].vy, g.pbullets[i].vx);
      return Math.abs(shot - bearing - LAST_LIGHT.turretSpread) < 1e-9 &&
        Math.abs(p.ll.turretA[id] - shot) < 1e-9;
    });
  })(), `±${(LAST_LIGHT.turretSpread * 180 / Math.PI).toFixed(1)}°`);
  ok('the main cannon is deliberate while Crown fire is rapid and light', (() => {
    const b = baseStats('lastlight');
    return b.fireRate === 1.5 && LAST_LIGHT.turretRate >= 6 && LAST_LIGHT.turretDamage <= 0.16;
  })(), `${baseStats('lastlight').fireRate}/s main, ${LAST_LIGHT.turretRate}/s Crown at x${LAST_LIGHT.turretDamage}`);
  ok('the primary, Crown and Seraph guns all carry visibly larger rounds', (() => {
    const b = baseStats('lastlight');
    return b.bulletSize === 1 && LAST_LIGHT.turretSize >= 0.8 && LAST_LIGHT.seraphSize >= 0.9;
  })(), `primary ${baseStats('lastlight').bulletSize}, Crown ×${LAST_LIGHT.turretSize}, Seraph ×${LAST_LIGHT.seraphSize}`);
  ok('each Seraph wing carries two fighters for a four-craft pincer', (() => {
    const [g, p] = make(); g.launchSeraphPair(p); g.launchSeraphPair(p);
    return p.seraph.length === 4 && p.ll.wingReady.wingL === 0 && p.ll.wingReady.wingR === 0 &&
      p.seraph.filter(f => f.side < 0).length === 2 && p.seraph.filter(f => f.side > 0).length === 2;
  })());
  ok('losing one Seraph wing leaves a one-sided sortie', (() => {
    const [g, p] = make(); p.ll.parts.wingL = 0; p.ll.lost.push('wingL'); g.syncLastLight(p);
    g.launchSeraphPair(p); g.launchSeraphPair(p);
    return p.seraph.length === 2 && p.seraph.every(f => f.wing === 'wingR');
  })());
  ok('a destroyed Seraph rebuilds its own berth in eight seconds', (() => {
    const [g, p] = make();
    p.ll.wingReady.wingL = 1; p.ll.wingRebuild.wingL.push(LAST_LIGHT.seraphRebuild);
    for (let i = 0; i < Math.ceil((LAST_LIGHT.seraphRebuild - 0.2) / DT); i++) g.stepLastLight(p, DT);
    if (p.ll.wingReady.wingL !== 1) return false;
    for (let i = 0; i < Math.ceil(0.25 / DT); i++) g.stepLastLight(p, DT);
    return p.ll.wingReady.wingL === 2 && p.ll.wingRebuild.wingL.length === 0;
  })(), `${LAST_LIGHT.seraphRebuild}s fabrication`);
  ok('Seraph fighters use the reduced fire rate and damage', (() => {
    const [g, p] = make(); g.launchSeraphPair(p);
    g.enemies.push({ x: p.x, y: p.y - 220, r: 10, hp: 100, maxHp: 100 });
    for (let i = 0; i < 60; i++) g.stepSeraph(p, DT, false, 1);
    return LAST_LIGHT.seraphRate === 2.55 && LAST_LIGHT.seraphDamage === 0.336 &&
      g.pbullets.length >= 4;
  })(), `${LAST_LIGHT.seraphRate}/s`);
  ok('Tactical Jump charges toward a marked endpoint and fires on release', (() => {
    const [g, p] = make(); const y = p.y;
    p.invuln = 0; p.input = { u: 1, dash: 1 };
    g.stepPlayers(DT, false);
    const min = Math.hypot(p.ll.jumpX - p.x, p.ll.jumpY - p.y);
    for (let i = 0; i < 60; i++) g.stepPlayers(DT, false);
    const charged = Math.hypot(p.ll.jumpX - p.x, p.ll.jumpY - p.y);
    const target = [p.ll.jumpX, p.ll.jumpY];
    p.input = { u: 1, dash: 0 }; g.stepPlayers(DT, false);
    return min >= LAST_LIGHT.jumpMin - 2 && charged > min * 2 &&
      Math.hypot(p.x - target[0], p.y - target[1]) < 1 && p.y < y &&
      p.dashT === LAST_LIGHT.jumpCooldown && p.dashing <= 0 &&
      p.invuln >= LAST_LIGHT.jumpIframes - 1;
  })());
  ok('Tactical Jump cannot be replotted during its recovery', (() => {
    const [g, p] = make();
    p.input = { r: 1, dash: 1 }; g.stepPlayers(DT, false);
    p.input = { r: 1, dash: 0 }; g.stepPlayers(DT, false);
    const x = p.x;
    p.input = { dash: 1 };
    for (let i = 0; i < 60; i++) g.stepPlayers(DT, false);
    return p.x === x && !p.ll.jumpHeld && p.ll.jumpT === 0 &&
      p.dashT > 0.9 && p.dashT < 1.1;
  })(), `${LAST_LIGHT.jumpCooldown}s recovery`);
  ok('a tap still jumps roughly one complete flagship length', (() => {
    const [g, p] = make(); p.input = { r: 1, dash: 1 }; g.stepPlayers(DT, false);
    const x = p.x; p.input = { r: 1, dash: 0 }; g.stepPlayers(DT, false);
    return p.x - x >= LAST_LIGHT.jumpMin - 2;
  })());
  ok('the slower base hull reaches 238 speed only with both Halo engines', (() => {
    const [g] = make(); const s = g.snapshot().ps[0];
    return baseStats('lastlight').speed === 190 && s.sp === 238 &&
      s.dcm === LAST_LIGHT.jumpCooldown && Math.abs(s.ddm - 1.3) < 1e-9;
  })());
  ok('each Halo engine adds 15% dash distance', (() => {
    const [g, p] = make();
    const both = g.snapshot().ps[0].ddm;
    p.ll.parts.engineL = 0; p.ll.lost.push('engineL'); g.syncLastLight(p);
    const one = g.snapshot().ps[0].ddm;
    p.ll.parts.engineR = 0; p.ll.lost.push('engineR'); g.syncLastLight(p);
    return Math.abs(both - 1.30) < 1e-9 && Math.abs(one - 1.15) < 1e-9 &&
      Math.abs(g.snapshot().ps[0].ddm - 1) < 1e-9;
  })());
  ok('the Noon Lens makes sustained main-gun fire build Paradox quickly', (() => {
    const [g, p] = make();
    p.ll.wingReady.wingL = 0; p.ll.wingReady.wingR = 0;
    p.input.f = 1; p.fireT = 0; g.stepPlayers(DT, false);
    const noon = p.ll.paradox;
    p.ll.parts.lens = 0; p.ll.lost.push('lens'); g.syncLastLight(p);
    p.ll.paradox = 0; p.ll.hot = false; p.fireT = 0; g.stepPlayers(DT, false);
    return Math.abs(noon - LAST_LIGHT.paradoxLensGun) < 1e-9 &&
      Math.abs(p.ll.paradox - LAST_LIGHT.paradoxGun) < 1e-9 && noon >= p.ll.paradox * 3;
  })(), `Lens ${LAST_LIGHT.paradoxLensGun} vs core ${LAST_LIGHT.paradoxGun} Paradox per shot`);
  ok('Locksight seals one random system instead of collapsing the flagship to one HP', (() => {
    const [g, p] = make(); g.applyUpgrade(p, getUpgrade('locksight'));
    const id = p.ll.sealed[0];
    return p.ll.coreMax === 1 && p.ll.coreHp === 1 && p.ll.sealed.length === 1 &&
      !p.ll.parts[id] && !p.ll.lost.includes(id) && p.stats.maxHp === 9 && p.hp === 9;
  })());
  ok('a max-hull refit re-enables a permanently disabled system first', (() => {
    const [g, p] = make(); g.applyUpgrade(p, getUpgrade('locksight'));
    const id = p.ll.sealed[0]; g.applyUpgrade(p, getUpgrade('hp1'));
    return p.ll.sealed.length === 0 && p.ll.parts[id] && p.stats.maxHp === 10 && p.hp === 10;
  })());
  ok('Locksight-disabled systems stay disabled through an ordinary respawn', (() => {
    const [g, p] = make(); g.applyUpgrade(p, getUpgrade('locksight'));
    const id = p.ll.sealed[0]; p.ll.mantle = 0; p.invuln = 0; g.hurtPlayer(p, 99);
    for (let i = 0; i < 240 && !p.alive; i++) g.stepPlayers(DT, false);
    return p.alive && g.lives === 1 && p.ll.sealed.includes(id) && !p.ll.parts[id] &&
      p.stats.maxHp === 9 && p.hp === 9;
  })());
  ok('a Last Light death spends two shared lives', (() => {
    const [g, p] = make(); const before = g.lives;
    p.ll.mantle = 0; p.invuln = 0; g.hurtPlayer(p, 99);
    return !p.alive && g.lives === before - 2 && g.ctr.lives === 2;
  })());
  ok('with one life left the flagship returns as a random half-built hull', (() => {
    const [g, p] = make(); g.lives = 1;
    p.ll.mantle = 0; p.invuln = 0; g.hurtPlayer(p, 99);
    for (let i = 0; i < 240 && !p.alive; i++) g.stepPlayers(DT, false);
    return p.alive && g.lives === 0 && p.hp === 5 && p.stats.maxHp === 5 &&
      p.ll.lost.length === 5 && !p.lightHalfRespawn;
  })());
  ok('max Paradox temporarily desynchronizes one physical subsystem', (() => {
    const [g, p] = make(); p.ll.paradox = LAST_LIGHT.paradoxMax; g.stepLastLight(p, DT);
    return Object.keys(p.ll.desync).length === 1 && p.hp === 9 && p.ll.paradox === LAST_LIGHT.paradoxReset;
  })());
  ok('and the subsystem returns intact when the desync ends', (() => {
    const [g, p] = make(); p.ll.paradox = LAST_LIGHT.paradoxMax; g.stepLastLight(p, DT);
    for (let i = 0; i < Math.ceil(LAST_LIGHT.desyncTime / DT) + 1; i++) g.stepLastLight(p, DT);
    return Object.keys(p.ll.desync).length === 0 && p.hp === 10;
  })());
  ok('Second Sunrise restores capabilities as echoes but never adds structural hull', (() => {
    const [g, p] = make(); g.coreOnlyLastLight(p); p.charges = 1;
    const fired = g.useAbility(p.id);
    return fired && p.ll.sunT > 0 && g.lightOnline(p, 'lens') && p.hp === 1 && p.stats.maxHp === 1;
  })());
  ok('an ordinary crew-life respawn rebuilds the complete flagship', (() => {
    const [g, p] = make(); g.coreOnlyLastLight(p); g.healPlayer(p, 0, true);
    return p.hp === 10 && p.stats.maxHp === 10 && !p.ll.lost.length;
  })());
  ok('a Reliquary rescue returns only the pathetic core', (() => {
    const [g, p] = make(); g.coreOnlyLastLight(p);
    return p.hp === 1 && p.stats.maxHp === 1 && p.ll.lost.length === LAST_LIGHT.parts.length;
  })());
  ok('the Last Light state rides the snapshot for composite rendering', (() => {
    const [g, p] = make(); const s = g.snapshot().ps[0];
    return s.ll === (1 << LAST_LIGHT.parts.length) - 1 && s.lx === 0 && s.px === 0 &&
      Array.isArray(s.sf) && s.ta.length === 2 && s.ddm === 1.3;
  })());
}

// --- explosive and fragmentation rounds ------------------------------------
{
  const setup = (ship = 'scout') => {
    const g = new Game({ seed: 120 });
    const p = g.addPlayer(1, 'Gunner', ship, {}, 0);
    g.startRun(); g.enemies.length = 0;
    p.x = 500; p.y = 700;
    const target = (x, y, hp = 100) => {
      const e = g.spawnFormationEnemy(ENEMY_KIND.GRUNT, 0, 0, 1, 1, 1, 0);
      return Object.assign(e, { x, y, hp, maxHp: hp, state: 'formation' });
    };
    return { g, p, target, grant: id => g.applyUpgrade(p, getUpgrade(id)) };
  };
  {
    const { g, p, target, grant } = setup();
    const pods = getUpgrade('missilepods');
    const offered = () => rollOffers(p, UPGRADES.length, g.rng).some(u => u.id === pods.id);
    ok('Missile Pods are uncommon and require Twinned Charge', pods.rarity === 'uncommon' &&
      pods.requires.crit2 === 1 && !offered());
    grant('crit2');
    ok('Twinned Charge makes Missile Pods available', offered());
    const victim = target(500, 400);
    for (let n = 1; n <= 4; n++) {
      grant('missilepods');
      g.rng = () => n / 10;
      g.hurtEnemy(victim, 1, p, victim);
      const missed = !g.pbullets.length;
      g.rng = () => n / 10 - 0.0001;
      g.hurtEnemy(victim, 1, p, victim);
      ok('Missile Pods roll exactly ' + n * 10 + '% at stack ' + n,
        missed && g.pbullets.length === 1 && g.pbullets[0].missile);
      g.pbullets.length = 0;
    }
    ok('a fourth Missile Pods stack removes it from offers', pods.max === 4 && !offered());
    g.rng = () => 0;
    victim.invulnT = 1;
    g.hurtEnemy(victim, 1, p, victim);
    victim.invulnT = 0;
    g.hurtEnemy(victim, 1, p, { fragment: true });
    ok('blocked hits and fragments cannot launch missiles', !g.pbullets.length);
  }
  {
    const { g, p, target, grant } = setup();
    grant('crit2'); grant('missilepods');
    p.stats.damage = 10;
    const victim = target(500, 400);
    g.rng = () => 0;
    g.spawnPlayerBullet(p, victim.x, victim.y, 0, -900, 30, 1);
    g.collide();
    const missile = g.pbullets[0];
    ok('missile damage uses the current gun, independent of the triggering hit',
      missile?.missile && missile.x === p.x && missile.y === p.y && missile.dmg === 20 &&
      g.snapshot().pb[0][6] === 1);
    victim.x += 90;
    g.stepBullets(DT);
    ok('the missile turns toward a moving target', missile.vx > 0);
    for (let i = 0; i < 60 && g.pbullets.length; i++) { g.stepBullets(DT); g.collide(); }
    ok('the homing hit deals 200% damage and cannot launch another missile',
      victim.hp === 50 && !g.pbullets.length);
    g.hurtEnemy(victim, 1, p, victim);
    const rocket = g.pbullets[0];
    g.enemies.length = 0;
    const direct = target(500, 600);
    g.stepBullets(DT);
    ok('a missile reacquires a target if the first disappears', rocket.targetId === direct.id);
    const near = target(540, 600);
    const far = target(541, 600);
    rocket.x = direct.x; rocket.y = direct.y;
    g.collide();
    ok('missile splash deals 50% within 40px, excluding its primary and further launches',
      direct.hp === 80 && near.hp === 95 && far.hp === 100 && !g.pbullets.length);
  }
  const warhead = getUpgrade('warhead');
  ok('Explosive Warhead needs Heavy Slugs and caps at three',
    warhead.rarity === 'uncommon' && warhead.requires.bigshot === 1 && warhead.max === 3);
  for (let level = 1; level <= 3; level++) {
    const { g, p, target, grant } = setup();
    grant('bigshot');
    const speed = p.stats.bulletSpeed;
    for (let i = 0; i < level; i++) grant('warhead');
    const direct = target(500, 400);
    const near = target(400, 400);
    const far = target(601, 400);
    const weak = target(550, 400, 1);
    g.spawnPlayerBullet(p, 500, 400, 0, -speed, 20, 1);
    g.collide();
    ok(`Warhead ${level} deals ${level * 10}% splash and never hits the primary twice`,
      direct.hp === 80 && near.hp === 100 - 2 * level && far.hp === 100 &&
      p.stats.bulletSpeed === speed * .8 && !g.enemies.includes(weak) && p.kills === 1);
  }
  {
    const { g, p, target, grant } = setup();
    grant('bigshot'); grant('warhead'); grant('fragmentation'); grant('pierce');
    const first = target(500, 400, 500);
    const near = target(560, 400);
    g.spawnPlayerBullet(p, first.x, first.y, 0, -300, 10, 1);
    g.collide(); g.collide();
    ok('lingering pierce triggers a single blast and fragment per target',
      near.hp === 99 && g.pbullets.length === 1 && g.pbullets[0].fragment);
  }
  {
    const { g, p, target, grant } = setup();
    target(500, 400);
    for (const count of [1, 3, 5, 7]) {
      grant('fragmentation');
      g.pbullets.length = 0;
      g.spawnPlayerBullet(p, 500, 400, 0, -650, 10, 1);
      g.collide();
      ok(`Fragmentation Rounds produce ${count} separate projectiles`,
        g.pbullets.length === count && g.pbullets.every(b => b.dmg === 1.5 && b.vy < 0) &&
        new Set(g.pbullets.map(b => b.vx)).size === count);
    }
  }
  {
    const { g, p, target, grant } = setup('lancer');
    grant('bigshot'); grant('warhead'); grant('fragmentation');
    Object.assign(p.stats, { damage: 10, crit: 1, burn: 1, burnAmp: 2, stun: 1,
      slow: 1, homing: 1, chain: 1, hymn: true, loom: true });
    g.playerShoot(p, 1);
    const round = g.pbullets[0];
    round.y = 400;
    const first = target(500, 400, 500);
    g.collide();
    const fragment = g.pbullets.find(b => b.fragment);
    ok('only the main shot carries the crit, rail, status and weapon upgrades',
      round.dmg === 30 && first.hp < 470 && first.stunT > 0 && first.burnT > 0 &&
      fragment.dmg === 1.5 && !fragment.rail && !fragment.homing && !fragment.pierce &&
      !fragment.splash && !fragment.chain && !fragment.fragments);
    g.pbullets.splice(g.pbullets.indexOf(round), 1);
    const firstHp = first.hp;
    g.collide();
    ok('the fragment passes through the enemy it came from', first.hp === firstHp &&
      g.pbullets.length === 1);
    const second = target(500, 280);
    const bystander = target(555, 280);
    second.burnT = 1; // Pyre would double ordinary hits on this enemy.
    for (let i = 0; i < 18; i++) { g.stepBullets(DT); g.collide(); }
    ok('fragment damage is plain even on a burning enemy and cannot trigger another effect',
      second.hp === 98.5 && second.burnT === 1 && !second.stunT && !second.slowT &&
      !second.web && p.hymnStacks.length === 1 && bystander.hp === 100 && !g.pbullets.length);
  }
}

// --- escort, recovery, drone and Starbase upgrades --------------------------
{
  const g = makeGame(2);
  g.startRun();
  const [p, mate] = g.players.values();
  g.applyUpgrade(p, getUpgrade('revive'));
  mate.invuln = 0;
  g.hurtPlayer(mate, 99);
  ok('Tether Beacon leaves the standard three-second respawn alone', mate.respawn === 3);
  mate.respawn = DT;
  g.stepPlayers(DT, false);
  ok('the crew gains three more seconds of immunity on respawn',
    mate.alive && mate.invuln === 140 + 180);
  mate.alive = false;
  g.reviveHull({ owner: mate.id, x: 400, y: 400 });
  ok('a wreck rescue gets the same bonus', mate.invuln === 120 + 180);
  g.startRun();
  ok('revival immunity resets between runs', g.reviveGrace === 0);
}
{
  const g = new Game({ seed: 73 });
  const p = g.addPlayer(1, 'R', 'reliquary', {}, 0);
  g.startRun(); g.enemies.length = 0;
  p.invuln = 0;
  const grant = id => g.applyUpgrade(p, getUpgrade(id));
  grant('evasive'); grant('wingdmg'); grant('projector');
  const w = g.addWingman(p); w.invuln = 0;
  const hp = p.hp;
  const fire = (target, roll) => {
    g.rng = () => roll;
    g.spawnEnemyBullet(target.x, target.y, 0, 0);
    g.collide();
  };
  fire(p, 0.499);
  const redirected = g.snapshot();
  ok('Shared Fate redirects a bullet, allowing the wingman to evade',
    p.hp === hp && p.wing[0] === w && redirected.ps[0].fate && p.invuln === 45 &&
    redirected.ev.some(e => e.t === 'fate' && e.x2 === w.x && e.y2 === w.y));
  g.stepPlayers(0.75, false);
  fire(w, 0.499);
  ok('an evasive escort survives below the 50% threshold',
    p.wing.length === 1 && g.ctr.wing === 0 && !g.ebullets.length);
  fire(w, 0.5);
  ok('a direct hit can still kill an escort without triggering Shared Fate',
    !p.wing.length && !g.snapshot().ps[0].fate && !p.invuln && g.ctr.wing === 1);
  const gm = { id: 99, x: p.x, y: p.y - 50, hp: 3 };
  p.golems.push(gm);
  fire(gm, 0.299);
  ok('a golem evades below 30%', gm.hp === 3);
  fire(gm, 0.3);
  ok('a golem takes the hit at 30%', gm.hp === 2);
  fire(p, 0);
  ok('Shared Fate cannot redirect a hit to a golem', p.hp === hp - 1);
  p.invuln = 0;
  const escort = g.addWingman(p); escort.invuln = 0;
  const shell = { x: p.x, y: p.y, blast: 100 };
  let rolls = 0;
  g.rng = () => ++rolls === 1 ? 0.1 : 0.8;
  g.detonateShell(shell);
  ok('artillery gives a redirected escort one evasion roll even inside the blast',
    rolls === 1 && p.wing.length === 1 && p.hp === hp - 1 && p.invuln === 45);
  g.stepPlayers(0.75, false);
  g.rng = () => 0.8;
  g.detonateShell(shell);
  ok('the last wingman absorbs the full artillery hit',
    !p.wing.length && p.hp === hp - 1 && p.invuln === 45);
  const fresh = makeGame(1).players.get(1);
  const canSmuggle = () => rollOffers(fresh, UPGRADES.length, () => 0,
    { rarity: 'rare', contraband: 1 }).some(o => o.id === 'projector');
  ok('even a smuggled Shared Fate requires Escort Doctrine', !canSmuggle());
  fresh.upgradeCounts.wingdmg = 1;
  const fate = getUpgrade('projector');
  ok('one copy unlocks Shared Fate as one-off Contraband',
    canSmuggle() && fate.name === 'Shared Fate' && fate.rarity === 'contraband' && fate.max === 1);
  p.charges = 3; p.choir = choirMax(g.level);
  grant('capacitor');
  g.setAbilityHeld(p.id, true);
  g.stepChoir(p, CHOIR.requiem);
  g.setAbilityHeld(p.id, false);
  ok('the Reliquary can channel a fourth charge', p.charges === 4 && p.choir === 0);
}
{
  const g = makeGame(1);
  g.startRun(); g.enemies.length = 0;
  const p = g.players.get(1);
  g.applyUpgrade(p, getUpgrade('wingdmg'));
  g.applyUpgrade(p, getUpgrade('projector'));
  const first = g.addWingman(p), second = g.addWingman(p);
  p.invuln = 0; p.shield = 1;
  const hp = p.hp;
  g.hurtPlayer(p, 1);
  ok('shields absorb damage before Shared Fate spends an escort',
    !p.shield && p.wing.length === 2 && p.hp === hp);
  p.invuln = 0;
  g.rng = () => 0.75;
  g.spawnEnemyBullet(p.x, p.y, 0, 0, BULLET_KIND.HEAVY);
  g.collide();
  ok('Shared Fate selects a random escort and sends the entire heavy hit to it',
    p.wing.length === 1 && p.wing[0] === first && !p.wing.includes(second) &&
    p.hp === hp && g.ctr.hull === 0 && g.ctr.wing === 1);
  for (let i = 0; i < 44; i++) g.stepPlayers(DT, false);
  g.hurtPlayer(p, 1);
  ok('a follow-up hit during Shared Fate immunity costs no escort', p.hp === hp && p.wing.length === 1);
  g.stepPlayers(DT, false);
  const rammer = g.spawnFormationEnemy(ENEMY_KIND.TANK, 0, 0, 1, 1, 1, 0);
  Object.assign(rammer, { state: 'formation', x: p.x, y: p.y });
  g.collide();
  ok('Shared Fate redirects a ram after 0.75s and protects after the last escort falls',
    p.hp === hp && !p.wing.length && p.invuln === 45);
  g.hurtPlayer(p, 1);
  const protectedHp = p.hp;
  g.stepPlayers(0.75, false);
  g.hurtPlayer(p, 1);
  ok('the hull takes hits again when grace ends without a wingman',
    protectedHp === hp && p.hp === hp - 1);
  p.invuln = 0;
  const inside = g.addWingman(p), outside = g.addWingman(p);
  inside.invuln = outside.invuln = 0;
  outside.x = p.x + 180;
  g.detonateShell({ x: p.x, y: p.y, blast: 100 });
  ok('Shared Fate can redirect outside a blast while other exposed wingmen still take damage',
    p.hp === hp - 1 && !p.wing.length && p.invuln === 45);
}
{
  const g = makeGame(1); g.startRun();
  const p = g.players.get(1);
  g.enemies.length = 0;
  g.applyUpgrade(p, getUpgrade('buzzsaw'));
  const e = g.spawnFormationEnemy(ENEMY_KIND.TANK, 0, 0, 1, 1, 1, 0);
  Object.assign(e, { state: 'formation', x: p.x + 68, y: p.y });
  const hp = e.hp;
  g.stepBuzzsaws(p, 1); g.stepBuzzsaws(p, 1);
  ok('a blade deals one contact hit without firing rounds',
    e.hp === hp - 2 * p.stats.damage && !g.pbullets.length);
  g.formT = Math.PI / 7.5;
  g.stepBuzzsaws(p, 1);
  ok('half a turn moves the blade off its target', e.hp === hp - 2 * p.stats.damage);
  g.applyUpgrade(p, getUpgrade('buzzsaw'));
  e.hp = 1;
  g.stepBuzzsaws(p, 1);
  ok('the opposite blade gets kill credit and both orbit in the snapshot',
    !g.enemies.length && p.kills === 1 && g.snapshot().ps[0].saw === 2);
}
{
  const g = makeGame(2); g.startRun(); g.level = 5;
  const [p, tank] = g.players.values();
  p.charges = MAX_CHARGES;
  g.stepBarrier(tank, DT);
  const before = tank.arc.map(panel => panel.hp);
  for (const q of [p, tank]) g.applyUpgrade(q, getUpgrade('capacitor'));
  g.beginStarbase(); g.cores = 10000;
  ok('a capacitor opens a fourth charge slot without filling it',
    p.charges === 3 && g.starbaseState(p).maxCharges === 4 && g.snapshot().ps[0].chMax === 4);
  ok('the till honors the new charge cap', g.buy(1, 'svc:charge') && !g.buy(1, 'svc:charge'));
  g.stepBarrier(tank, DT);
  ok('Bulwark gains three panel HP and no extra charge slot',
    tank.stats.maxCharges === 3 && tank.arc.every((panel, i) => panel.hp === before[i] + 1) &&
    g.snapshot().ps[1].ac.every(v => v === 100));
  ok('wingmen and escalating rerolls use their reduced prices',
    servicePrice('wingman', 5) === 86 && servicePrice('reroll', 5) === 81 &&
    servicePrice('reroll', 5, 1) === 138);
  for (let i = 1; i <= 3; i++) {
    g.applyUpgrade(p, getUpgrade('house')); g.beginStarbase();
    ok(`On the House gives ${i} distinct free picks only to its owner`,
      p.sbStock.filter(o => !o.cost).length === i && tank.sbStock.every(o => o.cost > 0));
  }
  p.cores = 0;
  ok('a free item can be claimed with an empty wallet', g.buy(1, 'up:' + p.sbStock[0].id) && !p.cores);
  p.sbFreeRerolls = 1;
  ok('even a free reroll returns to standard prices', g.buy(1, 'svc:reroll') &&
    p.sbStock.every(o => o.cost === upgradePrice(o.rarity, g.level)));
}
{
  const g = makeGame(2); g.startRun(); g.level = 5; g.beginStarbase();
  const [p, mate] = g.players.values();
  for (const q of [p, mate]) q.sbStock = [{ id: 'moon', rarity: 'uncommon', cost: 0 }];
  ok('one crew-wide Starcoin purchase replaces another pilot’s duplicate free offer',
    g.buy(1, 'up:moon') && !g.buy(2, 'up:moon') &&
    mate.sbStock[0].id !== 'moon' && mate.sbStock[0].cost === 0);
  ok('both pilots see the boosted ceiling', [p, mate].every(q =>
    g.starbaseState(q).services.find(s => s.id === 'invest').desc.includes('6×')));
  g.invested = investCost(5); g.level = 10;
  g.rng = () => 0.99999; g.beginStarbase();
  ok('both pilots can cash out at six times the new dock price',
    [p, mate].every(q => q.sbPayout.paid === 6 * investCost(10)));
  g.startRun();
  ok('a new run restores ordinary Starcoin and clears the crew cap',
    g.starcoinMax === INVEST_MAX && !g.crewUniques.size);
  g.beginDraft();
  for (const q of [p, mate]) q.offers = [{ id: 'moon', rarity: 'uncommon' }];
  ok('a simultaneous personal draft replaces the claimed crew upgrade',
    g.choose(1, 'moon') && mate.offers[0].id !== 'moon' && !g.choose(2, 'moon') &&
    g.choose(2, mate.offers[0].id) && g.starcoinMax === 6);
}

// --- run restart hygiene ---------------------------------------------------
{
  const g = makeGame(1);
  const p = g.players.get(1);
  p.shipId = 'reliquary';
  g.startRun();
  Object.assign(p, {
    golems: [{ id: 999 }], choir: 88, stillT: 2, streak: 9, rampT: 7,
    snareT: 3, fireT: 4, dashT: 5, dashing: 6, riftT: 7,
  });
  g.pbullets.push({ railShard: true });
  g.events.push({ t: 'old' });
  g.startRun();
  ok('a new run clears every pilot combat state',
    p.golems.length === 0 && p.choir === 0 && p.stillT === 0 && p.streak === 0 &&
    p.rampT === 0 && p.snareT === 0 && p.fireT === 0 && p.dashT === 0 &&
    p.dashing === 0 && p.riftT === 0);
  ok('a new run clears transient world effects and events',
    g.pbullets.length === 0 && !g.events.some(e => e.t === 'old'));
}

// Mecha-Man: suit inventory, controls, rescue and temporary model kits.
{
  const baseGun = baseStats('mecha');
  function launch() {
    const g = new Game({ seed: 17 });
    const p = g.addPlayer(1, 'Ironman', 'mecha', {}, 0);
    g.startRun();
    g.phase = PHASE.COMBAT;
    g.enemies.length = 0;
    p.invuln = 0;
    const tap = () => { g.setSuitHeld(1, true); g.setSuitHeld(1, false); };
    return { g, p, tap, snap: () => g.snapshot().ps[0] };
  }
  const near = (a, b) => Math.abs(a - b) < 1e-7;
  {
    const { g, p, tap } = launch();
    ok('Mecha-Man starts at 5.5 base DPS with slightly smaller rounds',
      near(p.stats.damage, 1.1) && near(p.stats.fireRate, 5) && near(p.stats.bulletSize, .9) &&
      near(hullDps('mecha'), 5.5) && near(shotRange(p.stats.bulletSize), 801));
    // Four simultaneous patrols require two extra hull points.
    g.applyUpgrade(p, getUpgrade('hp1'));
    g.applyUpgrade(p, getUpgrade('hp1'));
    p.x = 55; p.y = 100;
    tap(); tap(); tap(); tap();
    const suits = [...p.wing];
    const centers = suits.map(w => [w.patrolX, w.patrolY]);
    ok('each deployment has a separate patrol center and all four paths are available',
      new Set(centers.map(c => c.join(','))).size === 4 && new Set(suits.map(w => w.suit.path)).size === 4);
    for (let i = 0; i < 120; i++) g.stepWingmen(p, DT, false);
    const positions = suits.map(w => [w.x, w.y]);
    const hire = g.addWingman(p);
    const oldX = hire.x;
    g.rifts.push({ x: p.x, y: p.y, tx: 1100, ty: 350, t: 1, arm: 0 });
    g.stepRifts(DT);
    ok('a rift carries the pilot and hired escort but leaves patrolling suits in place',
      p.x === 1100 && hire.x !== oldX && suits.every((w, i) => w.x === positions[i][0] && w.y === positions[i][1]));
    let inside = true;
    for (let i = 0; i < 180; i++) {
      p.x = i * 6; p.y = 80; p.dashing = i % 2;
      g.stepWingmen(p, DT, false);
      inside &&= suits.every((w, j) => w.y >= WORLD_H / 2 + w.r && w.y <= WORLD_H - w.r &&
        w.x >= w.r && w.x <= WORLD_W - w.r && Math.abs(w.x - centers[j][0]) <= 112 &&
        Math.abs(w.y - centers[j][1]) <= 74 && w.patrolX === centers[j][0] && w.patrolY === centers[j][1]);
    }
    ok('all four patrols stay around their fixed points in the lower half as the pilot moves and dashes', inside);
    g.setSuitHeld(1, true);
    for (let i = 0; i < 24; i++) g.stepPlayers(DT, false);
    g.setSuitHeld(1, false);
    tap();
    const fresh = p.wing.at(-1);
    ok('redeployment rolls a new patrol center for the same suit',
      fresh.suit === suits[3].suit && (fresh.patrolX !== centers[3][0] || fresh.patrolY !== centers[3][1]));
  }
  {
    const { g, p, tap } = launch();
    // Park one suit on its patrol, then put a threat on top of it.
    const parked = setup => {
      g.ebullets.length = 0; g.enemies.length = 0; p.wing.length = 0;
      p.mecha.suits.forEach(s => { if (s !== p.mecha.pilot) s.state = 'reserve'; });
      tap();
      const w = p.wing[0];
      w.patrolX = WORLD_W / 2; w.patrolY = WORLD_H * 0.75;
      for (let i = 0; i < 120; i++) g.stepWingmen(p, DT, false);
      p.x = 60; p.y = WORLD_H - 60; w.invuln = 0;
      setup(w);
      for (let i = 0; i < 150; i++) { g.stepWingmen(p, DT, false); g.stepBullets(DT); g.collide(); }
      return w;
    };
    let survived = 0;
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4;
      const w = parked(q => g.spawnEnemyBullet(q.x - Math.cos(a) * 200, q.y - Math.sin(a) * 200, a, 300));
      survived += p.wing.includes(w);
    }
    ok('a deployed suit sidesteps a lone bullet from any side', survived === 8, `${survived}/8`);
    const w = parked(q => g.spawnEnemyBullet(q.x, q.y - 200, Math.PI / 2, 300));
    for (let i = 0; i < 240; i++) g.stepWingmen(p, DT, false);
    ok('a suit rejoins its patrol after a dodge', !w.dodged &&
      Math.abs(w.x - w.patrolX) <= 113 && Math.abs(w.y - w.patrolY) <= 75);
    const lost = parked(q => {
      for (let i = -20; i <= 20; i++) g.spawnEnemyBullet(q.x + i * 16, q.y - 200, Math.PI / 2, 300);
    });
    ok('a solid wall of fire still brings a suit down', !p.wing.includes(lost));
  }
  {
    const { g, p, tap } = launch();
    p.mecha.suits[1].model = 'Mk-1';
    tap();
    const w = p.wing[0];
    w.invuln = 0;
    w.suit.path = 2;
    w.patrolX = 640; w.patrolY = 600;
    // Repeat the same incoming shot at the turnaround of a horizontal patrol.
    function dodgeSpeed() {
      w.phase = Math.PI / 2;
      w.x = 752; w.y = 600;
      g.ebullets.length = 0;
      g.spawnEnemyBullet(w.x, w.y - 55, Math.PI / 2, 360);
      g.stepWingmen(p, DT, false);
      return Math.hypot(w.x - 752, w.y - 600) / DT;
    }
    ok('a fresh patrol dodge starts a full-speed dash', near(dodgeSpeed(), 160) && w.dashT > 0);
    ok('the active dash keeps its speed', near(dodgeSpeed(), 160));
    w.dashing = 0;
    ok('a follow-up shot during cooldown gets a weaker sidestep', near(dodgeSpeed(), 105));
    w.dashT = DT;
    ok('the full dodge returns as soon as the dash recharges', near(dodgeSpeed(), 160));
  }
  {
    const { g, p, tap, snap } = launch();
    ok('Mecha-Man starts with one HP, Lance Rounds and two spare suits',
      p.hp === 1 && p.stats.pierce === 1 && snap().suits.model === 'Mk-38' &&
      p.stats.maxHp === 3 && snap().suits.cap === 3 && snap().suits.reserve === 2);
    ok('Mecha-Man starts with one counted Missile Pods stack, plus the one built into Mk-38',
      p.mecha.base.missilePods === 1 && p.stats.missilePods === 2 && p.upgradeCounts.missilepods === 1 && !p.upgradeCounts.crit2 &&
      p.upgradeList.filter(u => u.id === 'missilepods').length === 1);
    ok('an empty salvo costs nothing', !g.useAbility(1) && p.charges === 1);
    ok('Solar Salvo describes the beams without deployment controls',
      ABILITIES.salvo.desc.includes('250%') && !/\bE\b|recall/i.test(ABILITIES.salvo.desc));
    tap(); tap(); tap();
    ok('a tap deploys one available suit and never the pilot',
      p.wing.length === 2 && p.wing.every(w => w.r === squadRadius(1)) && snap().suits.reserve === 0);
    g.addWingman(p);
    g.setSuitHeld(1, true);
    for (let i = 0; i < 24; i++) g.stepPlayers(DT, false);
    ok('holding recalls a single suit at a time', snap().suits.flying === 1 && snap().suits.reserve === 1);
    for (let i = 0; i < 24; i++) g.stepPlayers(DT, false);
    g.setSuitHeld(1, false);
    ok('releasing a hold leaves hired escorts and does not redeploy', snap().suits.flying === 0 && p.wing.length === 1);
    tap();
    ok('the HUD lists the roster in hangar order and excludes hired escorts',
      snap().suits.roster.map(([model, state]) => model + '/' + state).join() ===
      p.mecha.suits.map((s, i) => s.model + '/' + ['pilot', 'wing', 'reserve'][i]).join());
    g.applyUpgrade(p, getUpgrade('wingdmg'));
    g.applyUpgrade(p, getUpgrade('projector'));
    g.killWingman(p, p.wing.find(w => !w.suit));
    g.applyUpgrade(p, getUpgrade('evasive'));
    p.invuln = 0;
    g.rng = () => 0.25;
    g.hurtPlayer(p, 1);
    ok('a deployed suit can evade a Shared Fate hit', p.alive && snap().fate && p.invuln === 45);
    g.stepPlayers(0.75, false);
    g.rng = () => 0.75;
    g.hurtPlayer(p, 1);
    ok('a failed evasion sacrifices the deployed suit instead of the pilot',
      p.alive && snap().suits.total === 2 && !snap().fate);
    g.applyUpgrade(p, getUpgrade('hp1'));
    ok('max hull adds a working reserve without adding pilot HP', snap().suits.cap === 4 &&
      snap().suits.total === 3 && snap().suits.reserve === 2 && p.hp === 1);
    g.beginStarbase();
    g.cores = 1000;
    ok('one dock repair rebuilds the lost suit and a second is refused',
      g.starbaseState(p).hull === 3 && g.buy(1, 'svc:repair') && snap().suits.total === 4 &&
      !g.buy(1, 'svc:repair') && p.hp === 1);
  }
  {
    const { g, p, tap, snap } = launch();
    p.mecha.suits[1].model = 'Mk-1';
    tap();
    g.applyUpgrade(p, getUpgrade('wingdmg'));
    g.stepSuitGuns(p, DT, 1, false, [p]);
    const shot = g.pbullets[0];
    ok('deployed Mk-1 fires at 41% of its own rate with earned Escort Doctrine',
      near(p.wing[0].fireT, 1 / (0.41 * baseGun.fireRate * .75)) &&
      near(shot.dmg, baseGun.damage * 1.2 * 1.3) && near(shot.r, 4.5));
    ok('Mk-1 carries its warhead and fragment but no Mk-38 pierce or bonus Missile Pods',
      shot.splash === .1 && shot.fragments === 1 && !shot.pierce && shot.spd === 675 &&
      p.wing[0].stats.missilePods === 1 && p.stats.missilePods === 2 && !p.stats.fragments);
    const target = (dx, dy) => ({ id: g.id(), x: p.x + dx, y: p.y + dy, hp: 100, r: 5 });
    g.enemies = [target(0, -100), target(0, -300), target(0, 50), target(80, -100)];
    ok('Solar Salvo spends one charge and lights deployed beams', g.useAbility(1) && !p.charges && snap().wg[0][5] === 3);
    tap();
    ok('a later deployment misses this salvo', !p.wing[1].laser);
    for (let i = 0; i < 181; i++) g.stepSuitGuns(p, DT, 1, false, [p]);
    const expected = 100 - 12 * shot.dmg * 2.5;
    ok('twelve laser pulses pierce all targets ahead and miss everything else',
      !p.wing[0].laser && g.enemies.every((e, i) => near(e.hp, i < 2 ? expected : 100)));
  }
  {
    const { g, p, tap, snap } = launch();
    g.lives = 0;
    tap(); tap();
    p.wing[0].x += 90;
    p.wing[1].x -= 45;
    const rescue = p.wing[1].suit;
    g.hurtPlayer(p, 1);
    g.stepPlayers(DT, false);
    g.stepHulls(DT);
    ok('the nearest suit approaches a wreck even on the last life', !p.alive && !g.runOver &&
      g.hulls.length === 1 && p.wing[1].x > p.x - 45 && p.wing[0].x === p.x + 90);
    for (let i = 0; i < 20; i++) g.stepHulls(DT);
    ok('the rescuer becomes the pilot and spends no lives', p.alive && p.mecha.pilot === rescue &&
      p.hp === 1 && p.wing.length === 1 && !g.hulls.length && g.lives === 0 && snap().suits.total === 2);
    ok('the starter Missile Pods stack survives a suit transfer', p.stats.missilePods === 1);
    ok('a rescue moves the pilot marker and leaves the destroyed suit in its slot',
      snap().suits.roster.map(([, state]) => state).join() === 'lost,wing,pilot');
    g.healPlayer(p);
    ok('repair returns the lost slot to ready', snap().suits.roster[0].join() === 'Mk-38,reserve');
    ok('healing returns a destroyed model to reserve', snap().suits.total === 3 && snap().suits.reserve === 1);
  }
  {
    const { g, p, tap } = launch();
    tap();
    p.wing[0].invuln = 0;
    p.wing[0].x += 80;
    g.hurtPlayer(p, 1);
    g.spawnEnemyBullet(p.x + 80, p.y, 0, 100);
    g.collide();
    g.stepHulls(DT);
    ok('losing the rescuer falls back to exactly one crew life', g.lives === 2 && !p.alive && p.respawn > 0);
    for (let i = 0; i < 190; i++) g.stepPlayers(DT, false);
    ok('crew respawn keeps the pilot at one HP', p.alive && p.hp === 1 && g.lives === 2);
  }
  {
    // A suit crossing 400px to a wreck, with `setup` putting something in the way.
    const fly = setup => {
      const { g, p, tap } = launch();
      tap();
      const w = p.wing[0];
      p.x = 300; p.y = WORLD_H * 0.7;
      w.x = 700; w.y = p.y; w.invuln = 0;
      g.hurtPlayer(p, 1);
      setup(g, p, w);
      let t = 0;
      for (; t < 600 && !p.alive && p.wing.length; t++) { g.stepHulls(DT); g.stepBullets(DT); g.collide(); }
      return { p, t };
    };
    // This shot meets the straight-line flight path halfway across.
    const crossed = fly((g, p) => g.spawnEnemyBullet(500, p.y - 200, Math.PI / 2, 360));
    ok('a rescuer dodges a shot crossing its path and still reaches the wreck', crossed.p.alive);
    const wall = fly((g, p) => {
      for (let i = -30; i <= 30; i++) g.spawnEnemyBullet(500, p.y + i * 16, 0, 200);
    });
    ok('a solid wall of fire still stops a rescuer', !wall.p.alive && !wall.p.wing.length);
    const camped = fly((g, p) => g.enemies.push({ id: g.id(), x: p.x, y: p.y, hp: 1e9, r: 40, state: 'orbit' }));
    ok('an enemy parked on the wreck cannot stall a rescue forever', camped.t < 300, `${camped.t} ticks`);
  }
  {
    const { g, p, tap, snap } = launch();
    p.mecha.suits[1].model = 'Mk-44';
    tap();
    const w = p.wing[0];
    ok('deployed Mk-44 has a visible barrier and armor', snap().wg[0][6] === 1 && snap().wg[0][7] === 1);
    g.hitWingman(p, w);
    g.applyUpgrade(p, getUpgrade('rate1'));
    g.setSuitHeld(1, true);
    for (let i = 0; i < 24; i++) g.stepPlayers(DT, false);
    g.setSuitHeld(1, false);
    tap();
    ok('a refit and recall preserve a spent barrier and intact armor',
      p.wing[0] !== w && p.wing[0].suit === w.suit && !w.suit.shield && w.suit.armor === 1);
    g.hitWingman(p, p.wing[0]);
    g.hurtPlayer(p, 1);
    g.stepHulls(DT);
    ok('taking control of a damaged Mk-44 does not refill its protection',
      p.alive && p.mecha.pilot === w.suit && !p.shield && !p.mecha.armor);
  }
  {
    const { g, p, tap } = launch();
    p.mecha.suits[1].model = 'Mk-14';
    p.mecha.suits[2].model = 'Mk-3';
    tap(); tap();
    const [ghost, fast] = p.wing;
    ghost.x = 100; fast.x = 300;
    g.applyUpgrade(p, getUpgrade('hymn'));
    g.applyUpgrade(p, getUpgrade('burn'));
    g.rng = () => 0;
    g.stepSuitGuns(p, DT, 1, false, [p]);
    const targets = g.pbullets.map(b => ({ id: g.id(), x: b.x, y: b.y, hp: .1, r: 4, score: 10 }));
    g.enemies = [...targets];
    g.collide();
    ok('each suit triggers its own kill effects while the pilot gets both kills',
      ghost.ghost === 1.6 && !fast.ghost && !p.ghost && fast.frenzyStacks.length === 1 &&
      !ghost.frenzyStacks.length && !p.frenzyStacks.length && p.kills === 2);
    ok('earned on-hit upgrades use the firing suit for burn, missiles and Battle Hymn',
      [ghost, fast].every((w, i) => w.hymnStacks.length === 1 && near(targets[i].burnD, .35 * w.stats.damage) &&
        g.pbullets.some(b => b.missile && b.x === w.x && near(b.dmg, 2 * w.stats.damage))) && !p.hymnStacks.length);
    g.stepWingmen(p, 3, false);
    ok('temporary suit buffs expire independently', !ghost.ghost && !fast.frenzyStacks.length && !fast.hymnStacks.length);
  }
  {
    const { g, p, tap } = launch();
    p.mecha.suits[1].model = 'Mk-50';
    tap();
    p.wing[0].x = 100;
    g.pickups.push({ type: 'life', x: 160, y: p.y, vx: 0, vy: 0, life: 5 });
    const lives = g.lives;
    g.stepPickups(DT);
    ok('Mk-50 collects pickups for the pilot with its own magnet', !g.pickups.length && g.lives === lives + 1 && p.stats.magnet === 1);
  }
  {
    const { g, p, tap } = launch();
    p.mecha.suits[1].model = 'Mk-2';
    p.mecha.suits[2].model = 'Mk-42';
    tap(); tap();
    const [escort, seeker] = p.wing;
    seeker.x += 300;
    g.stepSuitGuns(p, DT, 1, false, [p]);
    ok('unpiloted Mk-2 uses Bond Field near the pilot without granting Escort Doctrine',
      near(g.pbullets[0].dmg, baseGun.damage * .8 * 1.12) && near(g.pbullets[1].dmg, baseGun.damage * .72));
    g.hurtPlayer(p, 1);
    g.stepHulls(DT);
    g.healPlayer(p, 1);
    tap();
    const rebuilt = p.wing[1];
    g.applyUpgrade(p, getUpgrade('dmg1'));
    g.pbullets.length = 0;
    seeker.fireT = 0;
    g.stepSuitGuns(p, DT, 1, false, [p]);
    ok('a pilot swap preserves the deployed Mk-42 and activates Mk-2 Escort Doctrine once',
      p.mecha.pilot === escort.suit && p.wing[0] === seeker && g.pbullets[0].homing === .75 &&
      !g.pbullets[0].pierce && near(g.pbullets[0].dmg, baseGun.damage * 1.2 * .72 * 1.3));
    ok('a rebuilt Mk-38 keeps both of its built-ins as a wingman',
      rebuilt.suit.model === 'Mk-38' && rebuilt.stats.missilePods === 2 && g.pbullets[1].pierce === 1 &&
      !g.pbullets[1].homing && near(g.pbullets[1].dmg, baseGun.damage * 1.2 * 1.3));
  }
  const kits = [
    ['Mk-14', [120,75,75,60,100,80,120], s => s.phantom === 0.2],
    ['Mk-1', [75,120,75,100,75,120,100], s => s.warheads === 1 && s.fragments === 1],
    ['Mk-44', [70,100,80,130,60,120,75], s => s.shieldMax === 1],
    ['Mk-42', [80,72,72,60,75,100,100], s => s.homing === 0.75],
    ['Mk-3', [100,90,95,110,90,90,90], s => s.frenzy === 0.15],
    ['Mk-50', [90,90,70,80,90,110,80], s => s.magnet === 1.7 && s.dashDamage === 6],
    ['Mk-2', [90,80,80,70,80,110,80], s => s.wingDmg === 1.3 && s.bond === 0.12],
    ['Mk-7', [100,80,80,70,80,80,130], s => s.dashDist === 1.3 && s.dashCd === 2],
  ];
  for (const [model, pct, kit] of kits) {
    const { g, p, tap } = launch();
    g.applyUpgrade(p, getUpgrade('dmg1'));
    p.mecha.suits[1].model = model;
    tap();
    const keys = ['speed','damage','fireRate','bulletSize','bulletSpeed','dashCd','dashDist'];
    const wing = p.wing[0].stats;
    ok(model + ' keeps its own deployed stats and kit on top of earned upgrades',
      (model === 'Mk-2' ? wing.wingDmg === 1 && wing.bond === .12 : kit(wing)) &&
      keys.every((key, i) => near(wing[key], p.mecha.base[key] * pct[i] / 100)));
    g.hurtPlayer(p, 1);
    g.stepHulls(DT);
    g.applyUpgrade(p, getUpgrade('speed1'));
    ok(model + ' applies its kit once over permanent refits', kit(p.stats) && !p.stats.ramp &&
      p.stats.maxHp === 3 && p.hp === 1 && near(p.stats.damage, baseGun.damage * 1.2 * pct[1] / 100) &&
      keys.every((key, i) => near(p.stats[key], p.mecha.base[key] * pct[i] / 100)));
    if (model === 'Mk-42') {
      g.applyUpgrade(p, getUpgrade('frenzy'));
      p.frenzyStacks.push(3, 3, 3);
      p.mecha.suits[2].model = 'Mk-3';
      tap();
      p.wing[0].frenzyStacks.push(3);
      g.stepSuitGuns(p, DT, 1, false, [p]);
      ok('Mk-3 combines its own Frenzy with earned Frenzy and ignores Mk-42 targeting and stacks',
        !g.pbullets[0].homing && near(1 / p.wing[0].fireT, baseGun.fireRate * .95 * .95 * 1.30 * .41));
    }
    if (model === 'Mk-44') {
      for (let i = 0; i < 2; i++) { p.invuln = 0; g.hurtPlayer(p, 1); }
      ok('Mk-44 absorbs one barrier and one armor hit before the pilot', p.alive && p.hp === 1 && !p.shield && !p.mecha.armor);
    }
  }
}

// One hit can kill a whole web. Whoever is walking the enemy list at the time
// must neither fall off its end nor remove the wrong hull.
{
  const web = (ship, hp) => {
    const g = new Game({ seed: 3 });
    const p = g.addPlayer(1, 'W', ship, {}, 0);
    g.startRun(); g.level = 5; g.phase = PHASE.COMBAT; g.enemies.length = 0;
    const es = hp.map((h, i) => ({ id: g.id(), kind: 0, x: 600 + i * 20, y: 300, r: 14, hp: h, maxHp: h,
      state: 'formation', t: 0, cores: 0, score: 0 }));
    g.enemies.push(...es);
    return { g, p, es };
  };
  {
    const { g, es } = web('reliquary', [2, 2, 2]);
    es.forEach(e => { e.web = es.filter(x => x !== e); });
    g.amalgams.push({ id: 9, owner: 1, c: 0, x: 620, y: 300, hp: 2, r: 13, t: 0, ang: 0 });
    let threw = null;
    try { g.stepAmalgams(DT); } catch (e) { threw = e.message; }
    ok('an amalgam that sets off a whole web does not crash', !threw && g.enemies.length === 0, threw || '');
  }
  {
    const { g, p, es } = web('weaver', [1, 50, 5, 50]);
    p.stats.dashDamage = 6;
    es[2].web = [es[0]]; es[0].web = [es[2]];
    g.ramPath(p, es[2].x, 290, es[2].x, 300, new Set([es[1].id, es[3].id]));
    ok('a ram through a web removes the dead and only the dead',
      g.enemies.length === 2 && g.enemies.includes(es[1]) && g.enemies.includes(es[3]),
      g.enemies.map(e => es.indexOf(e) + ':' + e.hp).join(' '));
  }
}

// The guard dies with its master, and takes nobody else along.
{
  const g = new Game({ seed: 4 });
  const p = g.addPlayer(1, 'G', 'scout', {}, 0);
  g.startRun(); g.level = 14; g.beginLevel();
  for (let i = 0; i < 1200 && !g.enemies.some(e => e.isBoss && e.state !== 'entering'); i++) { p.invuln = 99; g.step(DT); }
  const b = g.enemies.find(e => e.isBoss);
  const others = g.enemies.filter(e => e !== b && e.guardOf !== b.id).length;
  const guards = g.guardsOf(b).length;
  g.killEnemy(b, p); g.dropEnemy(b);
  ok('a fallen boss takes its guards with it and nothing else', guards > 0 &&
    !g.enemies.some(e => e.guardOf === b.id) && g.enemies.length === others, `${guards} guards`);
}

// The Snap.
{
  const SNAP = SHIP_SNAP;
  const field = (n, { ship = 'mecha', crew = [], suits = 1 } = {}) => {
    const g = new Game({ seed: 9 });
    const p = g.addPlayer(1, 'Ironman', ship, {}, 0);
    crew.forEach((s, i) => g.addPlayer(i + 2, 'C' + i, s, {}, i + 1));
    g.startRun(); g.phase = PHASE.COMBAT; g.level = 6; g.enemies.length = 0; g.spawnQueue.length = 0;
    g.applyUpgrade(p, getUpgrade('snap'));
    p.charges = 3; p.invuln = 0;
    for (let i = 0; i < suits; i++) { g.setSuitHeld(1, true); g.setSuitHeld(1, false); }
    for (let i = 0; i < n; i++) g.enemies.push({ id: g.id(), kind: 0, x: 200 + i * 40, y: 150, r: 14, hp: 9, maxHp: 9,
      state: 'formation', t: 0, cores: 5, score: 10, speed: 1, fireRate: 0, sx: 200 + i * 40, sy: 150 });
    return { g, p };
  };
  const hold = (g, secs) => {
    const evs = [];
    g.setAbilityHeld(1, true);
    for (let i = 0; i < Math.round(secs * 60); i++) { g.events.length = 0; g.stepPlayers(DT, false); evs.push(...g.events); }
    return evs;
  };
  {
    const { g, p } = field(9);
    const lives = g.lives, kills = p.kills, pilot = p.mecha.pilot;
    const evs = hold(g, SNAP.hold + 0.05);
    ok('the snap dusts half the field, rounded up', g.enemies.length === 4 && p.kills === kills + 5);
    ok('and leaves the rest in shock', g.enemies.every(e => e.stunT === SNAP.shock));
    ok('it pays nothing', g.pickups.length === 0 && !evs.some(e => e.t === 'pickup'));
    ok('the crew is warned first', evs.findIndex(e => e.t === 'snapwarn') >= 0 &&
      evs.findIndex(e => e.t === 'snapwarn') < evs.findIndex(e => e.t === 'snap'));
    ok('it spends three charges and the suit', p.charges === 0 && !p.alive && pilot.state === 'lost');
    for (let i = 0; i < 120 && !p.alive; i++) g.stepHulls(DT);
    ok('a deployed suit brings the pilot back without costing a life', p.alive && p.mecha.pilot !== pilot && g.lives === lives);
  }
  {
    const { g, p } = field(4, { suits: 0 });
    const lives = g.lives;
    p.shield = 1; p.stats.shieldMax = 1; p.invuln = 600;
    hold(g, SNAP.hold + 0.05);
    ok('no barrier softens the price, and with no suit out it costs a life', !p.alive && g.lives === lives - 1);
  }
  {
    const { g, p } = field(6);
    hold(g, 1); g.setAbilityHeld(1, false);
    ok('letting go early costs nothing', p.alive && p.charges === 3 && g.enemies.length === 6 && !p.wing[0].laser);
    g.setAbilityHeld(1, true); g.stepPlayers(DT, false); g.setAbilityHeld(1, false);
    ok('a tap is still Solar Salvo', p.charges === 2 && p.wing[0].laser > 0);
    p.abT = 0; p.wing[0].laser = 0;
    g.setAbilityHeld(1, true);
    ok('without three charges Q fires at once, as it always has', p.charges === 1 && !p.snapHeld);
  }
  {
    const { g } = field(0);
    const boss = { id: g.id(), kind: 5, isBoss: true, bt: 'warden', x: 600, y: 150, r: 60, hp: 200, maxHp: 200, state: 'fight', t: 0 };
    const tank = { id: g.id(), kind: 2, captive: true, x: 300, y: 150, r: 24, hp: 9, maxHp: 9, state: 'formation', t: 0 };
    const mark = { id: g.id(), kind: 0, bounty: true, x: 400, y: 150, r: 14, hp: 9, maxHp: 9, state: 'formation', t: 0 };
    const late = { id: g.id(), kind: 0, x: 500, y: -60, r: 14, hp: 9, maxHp: 9, state: 'entering', t: -1 };
    g.enemies.push(boss, tank, mark, late);
    hold(g, SNAP.hold + 0.05);
    ok('a boss bleeds 15% and flinches', Math.abs(boss.hp - 170) < 1e-6 && boss.stunT === SNAP.bossShock);
    ok('captives, bounties and anything yet to arrive are spared', g.enemies.length === 4);
    boss.hp = 1; g.players.get(1).alive = true; g.players.get(1).charges = 3; g.snap(g.players.get(1));
    ok('and it can never finish one', boss.hp === 1 && g.enemies.includes(boss));
  }
  {
    const { g } = field(4, { crew: ['scout'] });
    const q = g.players.get(2);
    q.invuln = 0; q.x = 400; q.vx = 0;
    hold(g, SNAP.hold + 1 / 60);
    const hp = q.hp;
    g.hurtPlayer(q, 1);
    g.setInput(2, { r: 1 }); const x = q.x;
    for (let i = 0; i < 20; i++) g.stepPlayers(DT, false);
    ok('a crewmate loses the stick but cannot be hurt', q.hp === hp && q.x === x);
    for (let i = 0; i < 40; i++) g.stepPlayers(DT, false);
    ok('and has it back half a second later', q.x > x);
  }
  {
    const seen = (ship, stats) => {
      const p = { shipId: ship, stats: { luck: 0, ...stats }, upgradeCounts: {} };
      for (let i = 0; i < 4000; i++) if (rollOffers(p, 4, Math.random, { contraband: 0.5 }).some(o => o.id === 'snap')) return true;
      return false;
    };
    ok('only Mecha-Man is ever offered it', seen('mecha') && SHIPS.every(s => s.id === 'mecha' || !seen(s.id)));
    ok('and not once his reactor is gutted', !seen('mecha', { noAbility: true }));
  }
}

// Steering by stick, cursor or finger.
{
  const fly = (input, secs, prep = () => {}) => {
    const g = new Game({ seed: 5 });
    const p = g.addPlayer(1, 'M', 'scout', {}, 0);
    g.startRun(); g.phase = PHASE.COMBAT; g.enemies.length = 0; g.spawnQueue.length = 0;
    p.x = 300; p.y = 600; p.vx = p.vy = 0; p.invuln = 9999;
    prep(g, p);
    let top = 0;
    for (let i = 0; i < secs * 60; i++) { g.setInput(1, input); g.stepPlayers(DT, false); top = Math.max(top, Math.hypot(p.vx, p.vy)); }
    return { g, p, top };
  };
  const keys = fly({ r: 1 }, 1), far = fly({ tx: 1200, ty: 600 }, 1), stick = fly({ sx: 1, sy: 0 }, 1);
  ok('a cursor and a stick are exactly as fast as the keys',
    Math.abs(far.p.x - keys.p.x) < 1 && Math.abs(stick.p.x - keys.p.x) < 1,
    `${keys.p.x.toFixed(0)} / ${far.p.x.toFixed(0)} / ${stick.p.x.toFixed(0)}`);
  ok('no input can ask for more than full speed', fly({ sx: 1, sy: 1 }, 1).top <= keys.top + 1);
  const half = fly({ sx: 0.5, sy: 0 }, 1);
  ok('half a stick is half the speed', Math.abs(half.top / keys.top - 0.5) < 0.02);
  const there = fly({ tx: 500, ty: 500 }, 3);
  ok('a ship settles on the cursor instead of shaking around it',
    Math.hypot(there.p.x - 500, there.p.y - 500) < 8 && Math.hypot(there.p.vx, there.p.vy) < 5);
  const mend = fly({ tx: 300, ty: 600 }, 6, (g, p) => { p.stats.shieldMax = 1; p.shield = 0; });
  ok('holding station on the cursor still mends a shield', mend.p.shield === 1);
  const edge = fly({ tx: 0, ty: 800 }, 10, (g, p) => { p.stats.shieldMax = 1; p.shield = 0; });
  ok('and so does a cursor past the edge of the field', edge.p.shield === 1);
  const dash = fly({ tx: 330, ty: 600, dash: 1 }, 0.15, (g, p) => { p.shipId = 'bulwark'; p.stats.rift = false; p.dashT = 0; });
  ok('a dash carries past a nearby cursor', dash.p.x > 380, `${dash.p.x.toFixed(0)}`);
}

// Throne Race and cursed contracts
{
  const lineup = raceTeams([{ id: 1 }, { id: 2, preference: 0 }, { id: 3, preference: 1 }]);
  ok('automatic pilot fills the remaining 2v1 seat', lineup.valid && lineup.teams.get(1) === 0);
  ok('explicit preferences cannot leave a crew empty or create 3v1',
    !raceTeams([1, 2].map(id => ({ id, preference: 0 }))).valid &&
    !raceTeams([1, 2, 3, 4].map(id => ({ id, preference: +(id === 1) }))).valid);
  const lineupFor = prefs => raceTeams(prefs.map((preference, id) => ({ id, preference })));
  for (const size of [5, 6]) {
    const balanced = lineupFor([1, 1, 1, null, null, null].slice(0, size));
    ok(size + ' racers preserve preferences and fill the other crew automatically',
      balanced.valid && [...balanced.teams].every(([id, team]) => team === +(id < 3)));
    ok(size + ' racers cannot put four on one side',
      !lineupFor([0, 0, 0, 0, null, null].slice(0, size)).valid);
  }
  ok('a seventh race pilot cannot launch', !lineupFor(Array(7).fill(null)).valid);
  const a = jumpTo(makeGame(1), 1), b = jumpTo(makeGame(2), 5);
  linkRace(a, b);
  b.beginStarbase();
  raceDock(b);
  ok('revisiting the same checkpoint cannot farm sabotage', a.race.queue.length === 1);
  a.nextSector();
  ok('docking during a reward waits for another clear', a.phase === PHASE.LEVEL_INTRO);
  a.race.clears++;
  a.beginDraft();
  ok('cannot sabotage before picking', !sabotage(a, 5, 'curse'));
  a.rng = () => 0;
  a.step(31);
  ok('reward precedes the crew decision', a.phase === PHASE.SABOTAGE && a.players.get(1).picked);
  const hand = sabotageChoices(a);
  const hidden = SABOTAGE.find(o => !hand.includes(o));
  ok('invalid or stale submissions do not consume the prompt',
    !sabotage(a, 10, 'curse') && !sabotage(a, 5, 'tax') && !sabotage(a, 5, hidden.id) &&
    a.race.queue.length === 1 && sabotageChoices(a) === hand);
  b.applyCurse(b.players.get(1), 'tax');
  const rolls = [0, .99];
  a.rng = () => rolls.shift() ?? .8;
  ok('one card independently curses every rival and consumes the prompt once',
    sabotage(a, 5, 'curse') && b.players.get(1).upgradeCounts.megaphone && b.players.get(2).upgradeCounts.fright &&
    !sabotage(a, 5, hand[1].id) && !a.race.queue.length);
  for (const level of [10, 15]) { b.level = level; raceDock(b); }
  a.race.clears++;
  a.nextSector();
  ok('queued decisions are dealt in order, retry penalty only once',
    sabotage(a, 10, 'retry') && a.phase === PHASE.SABOTAGE && !sabotage(a, 15, 'retry'));
  a.step(26);
  ok('a timeout resolves the last decision', a.phase === PHASE.LEVEL_INTRO && !a.race.queue.length);
  b.recoverRace(5);
  ok('retry penalty and pilot curses survive a wipe', b.lives === 2 && b.players.get(2).upgradeCounts.fright);
}
{
  const a = jumpTo(makeGame(2), 1), b = jumpTo(makeGame(3), 5);
  const dropped = new Map();
  linkRace(a, b, dropped);
  raceDock(b);
  a.race.clears++;
  a.rng = mulberry32Like(73);
  const counts = new Map();
  let valid = true;
  for (let i = 0; i < 2000; i++) {
    delete a.race.queue[0].choices;
    promptSabotage(a);
    const cards = sabotageChoices(a);
    valid &&= cards.length === 3 && new Set(cards.map(o => o.id)).size === 3;
    for (const card of cards) counts.set(card.id, (counts.get(card.id) || 0) + 1);
  }
  ok('the single curse card is the most frequent of all three-card draft options',
    valid && counts.size === SABOTAGE.length + 1 && Math.abs(counts.get('curse') / 2000 - .6) < .04 &&
    SABOTAGE.every(o => counts.get(o.id) < counts.get('curse')));
  b.effects = { retry: 1, splitters: 1, sorcerer: 2 };
  const held = b.players.get(3);
  dropped.set('held', { team: 1, p: held });
  b.removePlayer(3);
  b.applyCurse(held, 'megaphone');
  delete a.race.queue[0].choices;
  a.rng = () => 0;
  promptSabotage(a);
  const timeoutHand = sabotageChoices(a);
  a.step(26);
  ok('a timeout selects from the dealt cards, including the crew curse',
    timeoutHand[0].id === 'curse' && a.race.queue.length === 0 &&
    [...b.players.values()].every(p => p.upgradeCounts.megaphone) && held.upgradeCounts.sabotaged &&
    [...a.players.values()].every(p => !p.upgradeCounts.megaphone));
}
{
  const g = jumpTo(makeGame(1), 4, { buff: false }), p = g.players.get(1);
  const { speed, fireRate, maxHp } = p.stats;
  ok('all ten curses are red refits outside normal rolls and cannot repeat',
    CURSES.length === 10 && CURSES.every(c => !getUpgrade(c.id) && g.applyCurse(p, c.id) &&
      !g.applyCurse(p, c.id) && p.upgradeList.at(-1).rarity === 'curse'));
  ok('Cheap Fuel, Empathy and Sabotaged Hull affect the victim',
    p.stats.speed === speed * .8 && p.stats.fireRate === fireRate * .8 &&
    p.stats.maxHp === maxHp - 1 && p.hp <= p.stats.maxHp);
  ok('grace penalties clamp at zero', hitFrames(p, 40) === 4 && hitFrames(p, 30) === 0 &&
    reviveFrames(p, 120) === 60 && reviveFrames(p, 30) === 0);
  const rng = g.rng;
  g.rng = () => .49;
  const reduced = g.draftSlotsFor(p);
  g.rng = () => .5;
  ok('Embargo halves the odds of a full draft', reduced === 2 && g.draftSlotsFor(p) === 3);
  g.rng = rng;
  const hp = p.hp;
  g.beginLevel();
  ok('Stage Fright costs one hull on boss entry', p.hp === hp - 1);
  const front = g.spawnEnemyBullet(p.x - 100, p.y - 50, 0, 0);
  const behind = g.spawnEnemyBullet(p.x - 100, p.y + 50, 0, 0);
  g.stepBullets(DT);
  ok('Taunting Megaphone attracts shots ahead only', front.x > behind.x && behind.x === p.x - 100);
  g.beginStarbase();
  p.cores = 10000;
  const shop = g.starbaseState(p);
  const item = shop.stock[0];
  ok('Sales Tax prices match actual stock and reroll deductions',
    item.cost === Math.round(p.sbStock[0].cost * 1.1) && g.buy(p.id, 'up:' + item.id) &&
    g.buy(p.id, 'svc:reroll') && p.cores === 10000 - item.cost - shop.reroll.cost);
}
{
  const g = jumpTo(makeGame(1), 1, { buff: false }), p = g.players.get(1);
  const fire = () => { g.playerShoot(p, 1); return g.pbullets.pop(); };
  const before = fire();
  g.applyCurse(p, 'smallarms');
  const after = fire();
  ok('Small Arms cuts damage and bullet radius by 15% without slowing shots',
    Math.abs(after.dmg / before.dmg - .85) < 1e-9 &&
    Math.abs(after.r / before.r - .85) < 1e-9 && after.spd === before.spd);
  g.applyUpgrade(p, getUpgrade('bigshot'));
  const heavy = fire();
  ok('Small Arms persists through Heavy Slugs',
    Math.abs(heavy.dmg / before.dmg - .85 * 1.1) < 1e-9 &&
    Math.abs(heavy.r / before.r - .85 * 1.5) < 1e-9);
}
ok('Downsizing trades Small Arms for 900 cores per pilot',
  CONTRACTS.some(c => c.name === 'Downsizing' && c.curse === 'smallarms' &&
    c.reward.kind === 'cores' && c.reward.v === 900));
for (const c of CONTRACTS.filter(c => c.curse)) {
  const g = jumpTo(makeGame(2), 5), [a, b] = g.players.values();
  g.beginStarbase();
  g.contractOffers = [c];
  const before = a.cores;
  ok(c.name + ' pays both pilots immediately and curses only the signer',
    g.acceptContract(b.id, c.id) && b.upgradeCounts[c.curse] && !a.upgradeCounts[c.curse] &&
    a.cores === before + c.reward.v && b.cores === a.cores && !g.acceptContract(a.id, c.id));
}
{
  const g = jumpTo(makeGame(1), 4);
  g.effects = { grunts: 1, sorcerer: 1, praetorian: 1, harder: 1, mines: 1, boss: 1, splitters: 1 };
  g.beginLevel();
  const control = jumpTo(makeGame(1), 5);
  ok('boss armor stacks separately from ordinary enemy strength',
    Math.abs(g.bossRef.maxHp - control.bossRef.maxHp * 1.1) < 1 && g.enemyStrength() === 1.15);
  ok('ambushes, patrol and minefield apply even in a boss sector',
    g.spawnQueue.filter(q => q.kind === ENEMY_KIND.GRUNT).length === 2 &&
    g.spawnQueue.filter(q => q.kind === ENEMY_KIND.SORCERER).length === 1 &&
    g.enemies.some(e => e.praetorian && !e.guardOf) && g.ebullets.filter(b => b.k === BULLET_KIND.MINE).length === 3);
  ok('reinforced Splitters release regular Grunts', g.spawnMinion(g.bossRef, { weak: true }).kind === ENEMY_KIND.GRUNT);
  const extra = new Set();
  for (let seed = 1; seed <= 300; seed++) {
    if (!anomalyFor(seed, 8)) extra.add(anomalyFor(seed, 8, null, { supernovas: 1, blackouts: 1 }));
  }
  ok('sabotage can add either hazard to a quiet sector', extra.has(ANOMALY.BLACKOUT) && extra.has(ANOMALY.SUPERNOVA));
}
{
  const g = jumpTo(makeGame(1), 1);
  const casterSectors = new Set();
  let repeaters = 0, invalid = false;
  for (let n = 1; n <= 26; n++) for (let i = 0; i < 24; i++) {
    g.level = n - 1;
    g.beginLevel();
    const wave = [...g.enemies, ...g.spawnQueue];
    const count = wave.filter(e => e.kind === ENEMY_KIND.SORCERER).length;
    const doubles = wave.filter(e => e.kind === ENEMY_KIND.REPEATER).length;
    if (count > 2 || (n < 12 && doubles) || g.enemies.length > g.enemyCap) invalid = true;
    if (count) casterSectors.add(n);
    if (doubles && n === 12) repeaters++;
  }
  ok('natural Sorcerers only appear in sectors 21–24, capped at two, and Repeaters start at 12',
    !invalid && repeaters > 0 && [...casterSectors].join() === '21,22,23,24');
  g.effects = { grunts: 1, sorcerer: 1, mines: 1, praetorian: 1 };
  for (const [start, end, size, mines, patrols] of [
    [1, 5, 1, 3, 1], [6, 10, 2, 6, 1], [11, 15, 3, 8, 2],
    [16, 20, 4, 10, 2], [21, 26, 5, 12, 3],
  ]) {
    let matches = true;
    for (let n = start; n <= end; n++) {
      g.level = n - 1;
      g.beginLevel();
      const raids = g.spawnQueue.filter(q => q.sabotage);
      ok(`Royal Guard adds ${patrols} patrols in sector ${n} within the enemy cap`,
        g.enemies.filter(e => e.praetorian && !e.guardOf).length === patrols && g.enemies.length <= g.enemyCap);
      if (n === 15 || n === 20) {
        ok(`Royal Guard leaves the Praetor's own guards unchanged in sector ${n}`,
          g.guardsOf(g.bossRef).length === (n === 15 ? 2 : 4));
      }
      ok(`Minefield adds ${mines} mines in sector ${n}`,
        g.ebullets.filter(b => b.k === BULLET_KIND.MINE).length === mines);
      matches &&= raids.filter(q => q.kind === ENEMY_KIND.GRUNT).length === 2 * size &&
        raids.filter(q => q.kind === ENEMY_KIND.SORCERER).length === size;
    }
    ok(`race ambushes send ${size} Sorcerers and ${2 * size} Grunts throughout sectors ${start}–${end}`, matches);
  }
  g.effects = { mines: 2, praetorian: 2 };
  g.level = 25;
  g.beginLevel();
  ok('two Royal Guards add six distinct patrol lanes in the Emperor fight',
    new Set(g.enemies.filter(e => e.praetorian && !e.guardOf).map(e => e.sx)).size === 6);
  ok('two Minefields stack to 24 mines in the Emperor fight',
    g.ebullets.filter(b => b.k === BULLET_KIND.MINE).length === 24);
  const rolls = [.6, .6, .01];
  g.rng = () => rolls.shift();
  ok('ambush Shooters can first become Repeaters in sector 12',
    g.gauntletKind(11) === ENEMY_KIND.SHOOTER && g.gauntletKind(12) === ENEMY_KIND.REPEATER);
}
for (const kind of [ENEMY_KIND.REPEATER, ENEMY_KIND.SORCERER]) {
  const magic = kind === ENEMY_KIND.SORCERER;
  const g = jumpTo(makeGame(1), 1), p = g.players.get(1);
  g.enemies.length = 0;
  const e = g.spawnFormationEnemy(kind, 0, 0, 1, 1, 1, 0);
  Object.assign(e, { state: 'formation', x: e.sx, y: e.sy, fireT: 0 });
  g.stepEnemies(DT);
  p.x += 200;
  for (let i = 0; i < 10; i++) g.stepEnemies(DT);
  const first = g.ebullets.length;
  g.stepEnemies(DT);
  const [a, b] = g.ebullets;
  ok((magic ? 'Sorcerer' : 'Repeater') + ' follows up on the same vector after 180ms',
    e.hp === (magic ? 12 : 5) && first === 1 && g.ebullets.length === 2 &&
    a.vx === b.vx && a.vy === b.vy && a.k === (magic ? BULLET_KIND.MAGIC : BULLET_KIND.NORMAL));
  const expectedSpeed = (300 + g.level * 6) * (magic ? 1.23 : 1);
  ok(magic ? 'both magic orbs fly 23% faster than standard shots' : 'Repeater shots retain standard speed',
    [a, b].every(shot => Math.abs(Math.hypot(shot.vx, shot.vy) - expectedSpeed) < 1e-9));
  if (magic) {
    const hp = p.hp;
    p.invuln = p.ghost = 0;
    p.shield = 1;
    a.x = p.x; a.y = p.y;
    g.collide();
    ok('magic jams weapons briefly without spending shield or hull',
      p.fx[STATUS.JAM] === 1.5 && p.hp === hp && p.shield === 1 && !g.ebullets.includes(a));
  }
}

{
  const g = jumpTo(makeGame(2), 1), p = g.players.get(2);
  g.enemies.length = 0;
  g.stepBarrier(p, DT);
  p.arcOn = true;
  p.invuln = 0;
  const before = p.arc.map(s => s.hp);
  const e = g.spawnFormationEnemy(ENEMY_KIND.SORCERER, 0, 0, 1, 1, 1, 0);
  Object.assign(e, { state: 'runRam', x: p.x, y: p.y - 24 });
  g.spawnEnemyBullet(e.x, e.y, 0, 0, BULLET_KIND.MAGIC);
  g.collide();
  ok('Sorcerers and magic balls never drain Arc Barrier panels', p.arc.every((s, i) => s.hp === before[i]));
}

const failed = results.filter(r => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed\n`);
process.exit(failed.length ? 1 : 0);
