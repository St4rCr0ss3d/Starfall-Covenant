// ---------------------------------------------------------------------------
// Boss roster. Each entry owns its own movement and attack script; the game
// loop just calls step(). Attack primitives live at the top so the Emperor can
// replay every earlier boss's kit.
//
//   sector  5 / 10 — THE WARDEN   (10: shields itself behind a minion ring)
//   sector 15 / 20 — THE PRAETOR  (invulnerable until its Praetorians fall)
//   sector 25      — THE VIZIER   (decoys, cloaking, sabotage)
//   sector 26      — THE EMPEROR  (every kit above, in escalating phases)
// ---------------------------------------------------------------------------
import { WORLD_W, WORLD_H, ENEMY_KIND, BULLET_KIND, STATUS, BOSS } from './constants.js';

const TAU = Math.PI * 2;

// How long the throne holds still before Starfall lands, and how often it can
// be called. The tell has to be long enough to read across a crowded screen.
export const STARFALL_TELL = 1.25;
export const STARFALL_EVERY = 14;
const STARFALL_GAP = 0.5;   // between the walls of one decree
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const pick = (g, arr) => arr[(g.rng() * arr.length) | 0];
const aimAt = (b, p) => Math.atan2(p.y - b.y, p.x - b.x);

// ---------------------------------------------------------------------------
// Attack primitives — shared by every boss
// ---------------------------------------------------------------------------
const ATK = {
  /** Ring of bullets in every direction. */
  radial(g, b, { n = 16, spd = 240, kind = BULLET_KIND.NORMAL } = {}) {
    const off = g.rng() * TAU;
    for (let i = 0; i < n; i++) g.spawnEnemyBullet(b.x, b.y, off + (i * TAU) / n, spd, kind);
    g.emit('bossatk', { x: b.x, y: b.y });
  },

  /** Tight aimed cone at one pilot. */
  shotgun(g, b, alive, { n = 5, spread = 0.13, spd = 320 } = {}) {
    if (!alive.length) return;
    const ang = aimAt(b, pick(g, alive));
    for (let i = 0; i < n; i++) g.spawnEnemyBullet(b.x, b.y, ang + (i - (n - 1) / 2) * spread, spd);
    g.emit('bossatk', { x: b.x, y: b.y });
  },

  /** Rotating arms that sweep the field. */
  spiral(g, b, { arms = 4, len = 5, spd = 260 } = {}) {
    for (let a = 0; a < arms; a++) {
      for (let i = 0; i < len; i++) {
        g.spawnEnemyBullet(b.x, b.y, b.spin + (a * TAU) / arms + i * 0.12, spd * (0.6 + i * 0.09));
      }
    }
    g.emit('bossatk', { x: b.x, y: b.y });
  },

  /**
   * A wall of bullets with one gap to fly through. `ranks` stacks several
   * walls with the gap in a different place each time, so it reads as a maze
   * to thread rather than a single line to sidestep.
   */
  phalanx(g, b, { spd = 210, cols = 19, ranks = 1, gapWidth = 2 } = {}) {
    for (let rk = 0; rk < ranks; rk++) {
      const gap = 1 + ((g.rng() * (cols - gapWidth - 2)) | 0);
      for (let i = 0; i < cols; i++) {
        if (i >= gap && i < gap + gapWidth) continue;
        const x = 40 + (i * (WORLD_W - 80)) / (cols - 1);
        g.spawnEnemyBullet(x, b.y + 40 - rk * 150, Math.PI / 2, spd, BULLET_KIND.NORMAL);
      }
    }
    g.emit('bossatk', { x: b.x, y: b.y });
  },

  /** Converging fire from both flanks — nowhere on the horizontal is safe. */
  pincer(g, b, { spd = 240, rows = 5 } = {}) {
    for (let i = 0; i < rows; i++) {
      const y = WORLD_H * 0.32 + (i * WORLD_H * 0.44) / Math.max(1, rows - 1);
      g.spawnEnemyBullet(-30, y, 0, spd, BULLET_KIND.NORMAL);
      g.spawnEnemyBullet(WORLD_W + 30, y, Math.PI, spd, BULLET_KIND.NORMAL);
    }
    g.emit('pincer', { x: b.x, y: b.y });
  },

  /**
   * Shells lobbed at where the crew is standing right now. Each one marks the
   * ground and detonates there — standing still is what gets you hit.
   */
  artillery(g, b, alive, { n = 3, spd = 210, blast = 88, frag = 0 } = {}) {
    if (!alive.length) return;
    for (let i = 0; i < n; i++) {
      const t = pick(g, alive);
      const spread = 34;
      g.spawnShell(
        b.x + (i - (n - 1) / 2) * 40, b.y,
        clamp(t.x + (g.rng() - 0.5) * spread, 40, WORLD_W - 40),
        clamp(t.y + (g.rng() - 0.5) * spread, WORLD_H * 0.55, WORLD_H - 30),
        spd, blast, frag,
      );
    }
    g.emit('bossatk', { x: b.x, y: b.y });
  },

  /** Free-floating mines that detonate into a burst. */
  mines(g, b, { n = 3 } = {}) {
    const alive = g.alivePlayers();
    for (let i = 0; i < n; i++) {
      const target = alive.length ? alive[(g.rng() * alive.length) | 0] : null;
      const ang = target
        ? Math.atan2(target.y - b.y, target.x - b.x) + (g.rng() - 0.5) * 0.35
        : Math.PI / 2 + (g.rng() - 0.5) * 1.2;
      g.spawnEnemyBullet(b.x, b.y, ang, 100 + g.rng() * 50, BULLET_KIND.MINE, {
        fuse: 6 + g.rng() * 2,
        target: target?.id,
        source: b.id,
      });
    }
    g.emit('mine', { x: b.x, y: b.y });
  },

  /**
   * Sabotage — no damage, but it knocks a system offline.
   *
   * Thrown straight at a pilot these were the easiest thing in the fight to
   * sidestep, which made a Vizier that rolled them three times in a row a free
   * ten seconds. Now they arrive as a ring pinned around where the target was
   * standing, sweep round it for a beat, and then loose inward at wherever that
   * pilot has got to. You cannot dodge by standing still, you cannot dodge by
   * running in a straight line, and the ring itself is a hazard to anybody else
   * who happens to be near — the saw has to be left through, not waited out.
   */
  sabotage(g, b, alive, { n = 2, spd = 300, r = 122, hold = 1.7 } = {}) {
    if (!alive.length) return;
    const t = pick(g, alive);
    const ring = Math.max(4, n * 2);
    const off = g.rng() * TAU;
    const spin = (g.rng() < 0.5 ? -1 : 1) * (1.9 + g.rng() * 0.7);
    for (let i = 0; i < ring; i++) {
      const a = off + (i * TAU) / ring;
      g.spawnEnemyBullet(t.x + Math.cos(a) * r, t.y + Math.sin(a) * r, 0, 0, BULLET_KIND.HEX, {
        status: pick(g, [STATUS.JAM, STATUS.SCRAMBLE, STATUS.DRAG]),
        life: hold + 4,
        orb: { cx: t.x, cy: t.y, r, a, spin, t: hold, spd, tid: t.id },
      });
    }
    g.emit('sabotage', { x: t.x, y: t.y });
  },

  /** Ordinary minion wave — each one gets its own formation slot. */
  summon(g, b, { n = 4 } = {}) {
    for (let i = 0; i < n; i++) g.spawnMinion(b, { dive: true, index: i, count: n });
    g.emit('summon', { x: b.x, y: b.y });
  },

  /**
   * The Warden's ring of bodyguards — they physically block incoming fire.
   * Raising the ring arms the full cooldown itself, so no caller can forget to
   * and leave the guard able to snap straight back up.
   */
  aegis(g, b, { n = 6 } = {}) {
    if (g.guardsOf(b).length) return false;
    for (let i = 0; i < n; i++) g.spawnMinion(b, { orbit: true, index: i, count: n });
    b.aegisT = AEGIS_DOWN;
    g.emit('aegis', { x: b.x, y: b.y });
    return true;
  },

  /**
   * STARFALL — the Emperor's signature, and the only attack in the game that
   * ignores whose turn it is.
   *
   * The throne rotates through three inherited kits, which means it could
   * legitimately roll three sabotage volleys in a row and spend ten seconds
   * doing nothing that could kill you. A final boss should never be able to
   * have a quiet minute by accident, so this runs on its own clock alongside
   * the rotation: a long telegraph, then walls of fire from the throne with a
   * single rotating gap you have to find and keep finding.
   */
  starfall(g, b, { waves = 3, spd = 300, gap = 0.62 } = {}) {
    b.decree = { left: waves, t: STARFALL_TELL, spd, gap, a: g.rng() * TAU, turn: (g.rng() < 0.5 ? -1 : 1) * 0.9 };
    g.emit('starfall', { x: b.x, y: b.y, tell: STARFALL_TELL });
  },

  /** One ring of the decree: a full circle of fire, minus the way out. */
  starfallWave(g, b, d) {
    const n = 30;
    for (let i = 0; i < n; i++) {
      const a = d.a + (i * TAU) / n;
      // the gap travels between waves, so the safe lane is never twice the same
      let off = ((a - d.a + Math.PI * 3) % TAU) - Math.PI;
      if (Math.abs(off) < d.gap / 2) continue;
      g.spawnEnemyBullet(b.x, b.y, a, d.spd, BULLET_KIND.NORMAL);
    }
    g.emit('bossatk', { x: b.x, y: b.y });
  },

  /** Mirror images of the boss. Shooting one wastes your damage. */
  decoys(g, b, { n = 2 } = {}) {
    if (g.decoysOf(b).length) return false;
    for (let i = 0; i < n; i++) {
      const side = i === 0 ? -1 : 1;
      g.addEnemy({
        id: g.id(), kind: ENEMY_KIND.BOSS, bt: b.bt, decoy: true, guardOf: b.id,
        r: b.r, hp: 1, maxHp: b.maxHp, speed: b.speed,
        x: clamp(b.x + side * 260, 120, WORLD_W - 120), y: b.y,
        vx: 0, vy: 0, state: 'fight', t: g.rng() * 6,
        sx: b.sx, sy: b.sy, tier: b.tier, phase: b.phase,
        atkT: 99, spin: 0, score: 0, cores: 0, isBoss: true, flash: 0,
        fireRate: 0, diveW: 0, driftPhase: g.rng() * TAU,
      });
    }
    g.emit('decoy', { x: b.x, y: b.y });
    return true;
  },

  /** Vanish, reappear somewhere else. */
  blink(g, b, { cloak = 0.8 } = {}) {
    b.cloak = cloak;
    b.blinkTo = { x: 180 + g.rng() * (WORLD_W - 360), y: 130 + g.rng() * 120 };
    g.emit('blink', { x: b.x, y: b.y });
  },
};

// ---------------------------------------------------------------------------
// Shared movement
// ---------------------------------------------------------------------------
function sway(g, b, dt, { rate = 1, amp = 0.31, bob = 34 } = {}) {
  b.x = WORLD_W / 2 + Math.sin(b.t * 0.55 * rate) * (WORLD_W * amp);
  b.y = b.sy + Math.sin(b.t * 0.9 * rate) * bob;
}

function enter(b, dt) {
  b.y += (b.sy - b.y) * Math.min(1, dt * 1.6);
  if (Math.abs(b.y - b.sy) < 4) { b.state = 'fight'; b.y = b.sy; }
}

// ---------------------------------------------------------------------------
// THE WARDEN — the original three-phase brawler. Tier 2 hides behind a ring
// of minions that must be cleared before it takes full damage again.
// ---------------------------------------------------------------------------
// Breaking the Warden's ring has to *buy* something, so the guard stays down
// for a guaranteed twenty seconds afterwards.
//
// The clock used to start when the ring went up and tick while it was still
// standing, which meant any fight that took longer than the cooldown — most of
// them, since the ring eats your fire and the boss takes a quarter damage
// behind it — had already burned the whole timer by the time the last minion
// died. The shield came back the same tick you broke it. It only counts down
// when the ring is actually down.
export const AEGIS_DOWN = 20;

function aegisTick(g, b, dt, n, filter = null) {
  const guards = g.guardsOf(b);
  const up = (filter ? guards.filter(filter) : guards).length > 0;
  if (up) { b.aegisT = AEGIS_DOWN; return; }   // armed, but not running
  b.aegisT = (b.aegisT ?? 0) - dt;
  if (b.aegisT <= 0) ATK.aegis(g, b, { n });
}

const warden = {
  id: BOSS.WARDEN,
  baseHp: 150, radius: 66, hpPerTier: 0.5,

  step(g, b, dt, alive, fireDt = dt) {
    b.t += dt;
    if (b.state === 'entering') return enter(b, dt);

    const frac = b.hp / b.maxHp;
    const want = frac > 0.66 ? 0 : frac > 0.33 ? 1 : 2;
    if (want !== b.phase) { b.phase = want; b.atkT = 1.4; g.emit('bossphase', { x: b.x, y: b.y }); }

    const rate = 1 + b.phase * 0.35;
    sway(g, b, dt, { rate });
    b.spin += dt * (1.2 + b.phase * 0.7);

    // Tier 2 re-raises its guard whenever the ring is cleared — but only after
    // a long cooldown, so breaking the shield buys a real window to hurt it.
    if (b.tier >= 2) aegisTick(g, b, dt, 5 + b.phase);

    b.atkT -= fireDt;
    if (b.atkT > 0 || !alive.length) return;
    const spd = 280 + g.level * 5;

    switch (pick(g, [0, 1, 2, 3])) {
      case 0:
        ATK.radial(g, b, { n: 14 + b.phase * 6 + b.tier * 2, spd: spd * 0.8 });
        b.atkT = 2.2 - b.phase * 0.35;
        break;
      case 1:
        ATK.shotgun(g, b, alive, { n: 5 + b.phase * 2, spd: spd * 1.15 });
        b.atkT = 1.5 - b.phase * 0.25;
        break;
      case 2:
        ATK.spiral(g, b, { arms: 3 + b.tier, spd });
        b.atkT = 2.6 - b.phase * 0.4;
        break;
      default:
        ATK.summon(g, b, { n: 3 + b.phase + b.tier });
        b.atkT = 3.4 - b.phase * 0.4;
    }
  },

  // bullets already collide with the ring; this makes hiding actually matter
  damageScale(g, b) { return g.guardsOf(b).length ? 0.25 : 1; },
};

// ---------------------------------------------------------------------------
// THE PRAETOR — arrives flanked by Praetorians and cannot be scratched until
// every one of them is destroyed. Enrages once its guard is gone.
// ---------------------------------------------------------------------------
const preator = {
  id: BOSS.PREATOR,
  baseHp: 460, radius: 74, hpPerTier: 0.5,

  spawn(g, b) {
    b.guardCount = b.tier >= 2 ? 4 : 2;
    for (let i = 0; i < b.guardCount; i++) g.spawnPraetorian(b, i, b.guardCount);
    b.enraged = false;
    b.chargeT = 0;
  },

  step(g, b, dt, alive, fireDt = dt) {
    b.t += dt;
    if (b.state === 'entering') return enter(b, dt);

    const guards = g.guardsOf(b);
    if (!guards.length && !b.enraged) {
      b.enraged = true; b.atkT = 0.8;
      g.emit('bossphase', { x: b.x, y: b.y });
    }
    const frac = b.hp / b.maxHp;
    b.phase = !b.enraged ? 0 : frac > 0.5 ? 1 : 2;

    // charge attack: drops into the field and rams downward, then climbs back
    if (b.chargeT > 0) {
      b.chargeT -= dt;
      b.y += 620 * dt;
      b.x += (b.chargeX - b.x) * Math.min(1, dt * 2.2);
      if (b.y > WORLD_H * 0.72 || b.chargeT <= 0) { b.chargeT = 0; b.returning = 1; }
      return;
    }
    if (b.returning) {
      b.y += (b.sy - b.y) * Math.min(1, dt * 2.4);
      if (Math.abs(b.y - b.sy) < 6) { b.returning = 0; b.y = b.sy; }
      return;
    }

    sway(g, b, dt, { rate: b.enraged ? 1.5 : 0.8, amp: 0.26, bob: 22 });
    b.spin += dt * 0.9;

    b.atkT -= fireDt;
    if (b.atkT > 0 || !alive.length) return;
    const spd = 250 + g.level * 5;

    if (!b.enraged) {
      // shielded phase — slower, more telegraphed pressure
      switch (pick(g, [0, 1, 2, 3])) {
        case 0:
          ATK.phalanx(g, b, { spd: spd * 0.85, cols: 17, ranks: 2 });
          b.atkT = 1.7; break;
        case 1:
          ATK.artillery(g, b, alive, { n: 3, spd: spd * 0.7, frag: 10 });
          b.atkT = 1.5; break;
        case 2:
          ATK.pincer(g, b, { spd: spd * 0.9, rows: 4 });
          b.atkT = 1.6; break;
        default:
          ATK.shotgun(g, b, alive, { n: 5, spd, spread: 0.15 });
          b.atkT = 1.2;
      }
      return;
    }

    switch (pick(g, [0, 1, 2, 3, 4])) {
      case 0:
        ATK.phalanx(g, b, { spd, cols: 21, ranks: 2 + (b.phase > 1 ? 1 : 0), gapWidth: 2 });
        b.atkT = 1.4 - b.phase * 0.2; break;
      case 1:
        ATK.artillery(g, b, alive, { n: 4 + b.tier, spd: spd * 0.8, frag: 12 + b.tier * 4 });
        b.atkT = 1.3; break;
      case 2:
        ATK.radial(g, b, { n: 22 + b.tier * 6, spd: spd * 0.85 });
        b.atkT = 1.2; break;
      case 3:
        ATK.pincer(g, b, { spd, rows: 5 + b.phase });
        b.atkT = 1.3; break;
      default:
        b.chargeT = 0.9;
        b.chargeX = pick(g, alive).x;
        g.emit('charge', { x: b.x, y: b.y });
        b.atkT = 1.9;
    }
  },

  damageScale(g, b) { return g.guardsOf(b).length ? 0 : 1; },
};

// ---------------------------------------------------------------------------
// THE VIZIER — never fights you straight. Splits into decoys, cloaks between
// positions, seeds mines and knocks your systems offline.
// ---------------------------------------------------------------------------
const vizier = {
  id: BOSS.VIZIER,
  baseHp: 625, radius: 60, hpPerTier: 0.4,

  spawn(g, b) { b.cloak = 0; b.trickT = 4; },

  step(g, b, dt, alive, fireDt = dt) {
    b.t += dt;
    if (b.state === 'entering') return enter(b, dt);

    const frac = b.hp / b.maxHp;
    const want = frac > 0.66 ? 0 : frac > 0.33 ? 1 : 2;
    if (want !== b.phase) { b.phase = want; b.atkT = 1.0; g.emit('bossphase', { x: b.x, y: b.y }); }

    // cloak / reappear
    if (b.cloak > 0) {
      b.cloak -= dt;
      if (b.cloak <= 0 && b.blinkTo) {
        b.x = b.blinkTo.x; b.y = b.blinkTo.y; b.blinkTo = null;
        g.emit('blink', { x: b.x, y: b.y });
      }
      b.spin += dt * 4;
      return;
    }

    // drifts rather than sways — harder to lead
    b.driftPhase = (b.driftPhase || 0) + dt * (0.7 + b.phase * 0.25);
    b.x = WORLD_W / 2 + Math.sin(b.driftPhase) * 380 + Math.sin(b.driftPhase * 2.3) * 90;
    b.y = b.sy + Math.cos(b.driftPhase * 1.7) * 46;
    b.spin += dt * 1.6;

    // periodic trickery on its own clock, independent of the attack cycle
    b.trickT -= dt;
    if (b.trickT <= 0) {
      b.trickT = 7.5 - b.phase * 1.6;
      if (g.rng() < 0.55) ATK.decoys(g, b, { n: b.phase >= 1 ? 3 : 2 });
      else ATK.blink(g, b, { cloak: 0.6 });
    }

    b.atkT -= fireDt;
    if (b.atkT > 0 || !alive.length) return;
    const spd = 270 + g.level * 4;

    switch (pick(g, [0, 1, 2, 3, 4])) {
      case 0: ATK.sabotage(g, b, alive, { n: 2 + b.phase, spd }); b.atkT = 2.0 - b.phase * 0.3; break;
      case 1: ATK.mines(g, b, { n: 4 + b.phase }); b.atkT = 1.8; break;
      case 2: ATK.radial(g, b, { n: 20 + b.phase * 6, spd: spd * 0.75, kind: BULLET_KIND.NORMAL }); b.atkT = 1.5; break;
      case 3: ATK.shotgun(g, b, alive, { n: 6 + b.phase, spd: spd * 1.1, spread: 0.16 }); b.atkT = 1.2; break;
      default: ATK.summon(g, b, { n: 4 + b.phase }); b.atkT = 2.2;
    }
  },

  damageScale(g, b) { return b.cloak > 0 ? 0 : 1; },
};

// ---------------------------------------------------------------------------
// THE EMPEROR — sector 26. Cycles the full arsenal, gaining a previous boss's
// kit at every phase break until it is using all of them at once.
// ---------------------------------------------------------------------------
const emperor = {
  id: BOSS.EMPEROR,
  baseHp: 1700, radius: 86, hpPerTier: 0,

  spawn(g, b) {
    b.kits = ['warden'];
    b.guardsCalled = false;
    b.trickT = 9;
    b.aegisT = 12;
    b.cloak = 0;
    b.stage = 1;
    b.raidT = 0;
    b.decree = null;
    b.decreeT = STARFALL_EVERY * 0.5;   // the first one lands mid-way into phase 1
  },

  step(g, b, dt, alive, fireDt = dt) {
    b.t += dt;
    if (b.state === 'entering') return enter(b, dt);

    // Stage two: the throne stops pretending. Every kit at once, faster, and
    // raider packs folded in on top of the fight.
    const ascended = b.stage === 2;

    // Starfall runs on its own clock, beside the kit rotation rather than
    // inside it — so a run of harmless sabotage volleys can never add up to a
    // safe stretch of fight.
    if (b.decree) {
      const d = b.decree;
      d.t -= fireDt;
      if (d.t <= 0) {
        ATK.starfallWave(g, b, d);
        d.a += d.turn;
        d.left -= 1;
        d.t = STARFALL_GAP;
        if (d.left <= 0) b.decree = null;
      }
    } else {
      b.decreeT = (b.decreeT ?? STARFALL_EVERY * 0.5) - fireDt;
      if (b.decreeT <= 0 && b.state !== 'entering') {
        b.decreeT = STARFALL_EVERY - b.phase * 1.5;
        ATK.starfall(g, b, { waves: 3 + b.phase + (ascended ? 1 : 0), spd: 280 + g.level * 3 });
      }
    }

    if (ascended) {
      b.raidT -= dt;
      if (b.raidT <= 0) {
        b.raidT = 13 - b.phase * 2;
        g.ambushBurst(4 + b.phase, g.level);
      }
    }

    const frac = b.hp / b.maxHp;
    const want = frac > 0.75 ? 0 : frac > 0.5 ? 1 : frac > 0.25 ? 2 : 3;
    if (want !== b.phase) {
      b.phase = want;
      b.atkT = 1.2;
      // derived rather than appended, so a burst of damage that skips a
      // phase break still hands over every kit it should have
      b.kits = ['warden'];
      if (want >= 1) b.kits.push('preator');
      if (want >= 2) b.kits.push('vizier');
      if (want >= 3) b.kits.push('all');
      g.emit('bossphase', { x: b.x, y: b.y });
      // each break re-raises the guard
      ATK.aegis(g, b, { n: 4 + want });
    }

    if (b.cloak > 0) {
      b.cloak -= dt;
      if (b.cloak <= 0 && b.blinkTo) { b.x = b.blinkTo.x; b.y = b.blinkTo.y; b.blinkTo = null; }
      b.spin += dt * 4;
      return;
    }

    if (b.chargeT > 0) {
      b.chargeT -= dt;
      b.y += 640 * dt;
      b.x += (b.chargeX - b.x) * Math.min(1, dt * 2.2);
      if (b.y > WORLD_H * 0.7 || b.chargeT <= 0) { b.chargeT = 0; b.returning = 1; }
      return;
    }
    if (b.returning) {
      b.y += (b.sy - b.y) * Math.min(1, dt * 2.2);
      if (Math.abs(b.y - b.sy) < 6) { b.returning = 0; b.y = b.sy; }
      return;
    }

    sway(g, b, dt, { rate: 1 + b.phase * 0.3, amp: 0.28, bob: 30 });
    b.spin += dt * (1.4 + b.phase * 0.5);

    // praetorian escort once the second kit is online
    if (b.phase >= 1 && !b.guardsCalled) {
      b.guardsCalled = true;
      for (let i = 0; i < 2; i++) g.spawnPraetorian(b, i, 2, { escort: true });
    }

    // trickery once the third kit is online
    if (b.phase >= 2) {
      b.trickT -= dt;
      if (b.trickT <= 0) {
        b.trickT = 8 - b.phase;
        if (g.rng() < 0.5) ATK.decoys(g, b, { n: 2 }); else ATK.blink(g, b, { cloak: 0.9 });
      }
    }

    aegisTick(g, b, dt, 4 + b.phase, e => !e.praetorian);

    b.atkT -= fireDt;
    if (b.atkT > 0 || !alive.length) return;
    const spd = 300 + g.level * 4;
    const kit = b.kits.includes('all') ? pick(g, ['warden', 'preator', 'vizier']) : b.kits[b.kits.length - 1];
    const hurry = (1 - b.phase * 0.12) * (ascended ? 0.52 : 0.72);
    const heavy = ascended ? 1 : 0;

    if (kit === 'warden') {
      switch (pick(g, [0, 1, 2, 3])) {
        case 0: ATK.radial(g, b, { n: 22 + b.phase * 6 + heavy * 10, spd: spd * 0.8 }); b.atkT = 2.0 * hurry; break;
        case 1: ATK.shotgun(g, b, alive, { n: 7 + b.phase + heavy * 3, spd: spd * 1.1 }); b.atkT = 1.4 * hurry; break;
        case 2: ATK.spiral(g, b, { arms: 5 + heavy * 2, len: 6, spd }); b.atkT = 2.4 * hurry; break;
        default: ATK.summon(g, b, { n: 4 + b.phase + heavy * 2 }); b.atkT = 3.0 * hurry;
      }
    } else if (kit === 'preator') {
      switch (pick(g, [0, 1, 2, 3])) {
        case 0:
          ATK.phalanx(g, b, { spd, cols: 21, ranks: 2 + heavy });
          b.atkT = 2.3 * hurry; break;
        case 1:
          ATK.artillery(g, b, alive, { n: 5, spd: spd * 0.75, frag: 12 + heavy * 8 });
          b.atkT = 2.1 * hurry; break;
        case 2:
          ATK.pincer(g, b, { spd, rows: 5 + heavy * 2 });
          b.atkT = 2.0 * hurry; break;
        default:
          b.chargeT = 0.85; b.chargeX = pick(g, alive).x;
          g.emit('charge', { x: b.x, y: b.y });
          b.atkT = 3.0 * hurry;
      }
    } else {
      switch (pick(g, [0, 1, 2])) {
        case 0: ATK.sabotage(g, b, alive, { n: 2 + b.phase + heavy, spd }); b.atkT = 3.0 * hurry; break;
        case 1: ATK.mines(g, b, { n: 4 + heavy * 3 }); b.atkT = 2.8 * hurry; break;
        default: ATK.radial(g, b, { n: 16 + heavy * 8, spd: spd * 0.7, kind: BULLET_KIND.HEX }); b.atkT = 3.2 * hurry;
      }
    }
  },

  damageScale(g, b) {
    if (b.cloak > 0) return 0;
    return g.guardsOf(b).length ? 0.3 : 1;
  },

  ascended: b => b.stage === 2,
};

export const BOSSES = { warden, preator, vizier, emperor };
export { ATK };
