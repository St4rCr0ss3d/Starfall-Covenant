import { getUpgrade } from './upgrades.js';
import { WORLD_W, WORLD_H } from './constants.js';
import { squadRadius, shipById } from './ships.js';

// Every model starts from the same earned build. The seven coefficients
// already include the kit's own costs and bonuses.
const MODELS = [
  //                  speed, damage, rate, size, velocity, cooldown, distance
  ['Mk-38',   ['missilepods', 'pierce'],                  1,    1,   1,   1,   1,   1,    1],
  ['Mk-14',  ['phantom'],                1.2,  .75, .75,  .6,   1,  .8,  1.2],
  ['Mk-1',    ['warhead', 'fragmentation'], .75, 1.2, .75,   1, .75, 1.2,    1],
  ['Mk-44',   ['shield'],               .7,    1,  .8, 1.3,  .6,  1.2,  .75],
  ['Mk-42',   ['locksight'],            .8,  .72, .72,  .6, .75,    1,    1],
  ['Mk-3',    ['frenzy'],                1,   .9, .95, 1.1,  .9,   .9,   .9],
  ['Mk-50', ['magnet', 'dashdmg'],      .9,   .9,  .7,  .8,  .9,  1.1,   .8],
  ['Mk-2', ['wingdmg', 'aura'],         .9,   .8,  .8,  .7,  .8,  1.1,   .8],
  ['Mk-7', ['dashdist', 'dashcd'],       1,   .8,  .8,  .7,  .8,   .8,  1.3],
];
const FIELDS = ['speed', 'damage', 'fireRate', 'bulletSize', 'bulletSpeed', 'dashCd', 'dashDist'];

export function hiredCount(p) {
  return p.mecha ? p.wing.filter(w => !w.suit).length : p.wing.length;
}

export function hullCount(p) {
  return p.mecha ? p.mecha.suits.filter(s => s.state !== 'lost').length : p.hp;
}

function modelStats(base, suit) {
  const [, kit, ...scale] = MODELS.find(([name]) => name === suit.model);
  const stats = { ...base };
  // A scratch target keeps the built-in Locksight from scrapping the hangar.
  for (const id of kit) {
    if (id === 'wingdmg' && suit.state === 'wing') continue;
    getUpgrade(id).apply({ stats });
  }
  stats.maxHp = base.maxHp;
  FIELDS.forEach((field, i) => { stats[field] = base[field] * scale[i]; });
  stats.frenzy = Math.min(0.3, stats.frenzy);
  stats.warheads = Math.min(3, stats.warheads);
  return stats;
}

function fitWing(p, w) {
  const stats = modelStats(p.mecha.base, w.suit);
  // Recalling, redeploying or buying an unrelated upgrade cannot refill a barrier.
  const suit = w.suit;
  suit.armor ??= Number(suit.model === 'Mk-44');
  suit.shield = Math.min(stats.shieldMax, (suit.shield ?? 0) +
    Math.max(0, stats.shieldMax - (suit.shieldMax ?? 0)));
  suit.shieldMax = stats.shieldMax;
  w.stats = stats;
}

function applyModel(p) {
  const { base, pilot } = p.mecha;
  const [, kit] = MODELS.find(([name]) => name === pilot.model);
  p.mecha.kit = kit;
  p.mecha.kitName = kit[0] === kit[1] ? '2× ' + getUpgrade(kit[0]).name
    : kit.map(id => getUpgrade(id).name).join(' + ');
  p.stats = modelStats(base, pilot);
  for (const w of p.wing) if (w.suit) fitWing(p, w);
  p.hp = p.alive ? 1 : 0;
}

function resize(p, rng) {
  const { suits, base, pilot } = p.mecha;
  while (suits.length < base.maxHp) {
    // Deal different models before repeating one, even with Reinforced Frames.
    const pool = MODELS.filter(([name]) => !suits.some(s => s.model === name));
    const choices = pool.length ? pool : MODELS;
    const model = choices[Math.min(choices.length - 1, Math.floor(rng() * choices.length))][0];
    suits.push({ model, state: 'reserve', path: (pilot.path + suits.length) % 4 });
  }
  while (suits.length > base.maxHp) {
    const victim = suits.find(s => s !== pilot && s.state === 'lost') ||
      suits.find(s => s.state === 'reserve') || suits.find(s => s !== pilot);
    suits.splice(suits.indexOf(victim), 1);
    p.wing = p.wing.filter(w => w.suit !== victim);
  }
}

export function resetSuits(p, rng) {
  if (p.shipId !== 'mecha') { p.mecha = null; return; }
  const pilot = { model: 'Mk-38', state: 'pilot', path: Math.floor(rng() * 4) % 4 };
  p.mecha = { base: p.stats, pilot, suits: [pilot], armor: 0, hold: null };
  resize(p, rng);
  applyModel(p);
}

// Apply persistent upgrades to the unmodified build. Re-equipping a suit
// must neither stack its intrinsic kit nor erase purchased upgrades.
export function refit(p, rng, change) {
  if (!p.mecha || p.stats === p.mecha.base) return change();
  const before = hullCount(p);
  const cap = p.stats.maxHp;
  p.stats = p.mecha.base;
  p.hp = before;
  change();
  resize(p, rng);
  repairSuits(p, Math.max(0, p.hp - before - Math.max(0, p.stats.maxHp - cap)));
  applyModel(p);
}

export function repairSuits(p, amount, full = false) {
  for (const s of p.mecha.suits) {
    if (s.state !== 'lost' || s === p.mecha.pilot) continue;
    if (!full && amount-- <= 0) return;
    s.state = 'reserve';
    s.armor = Number(s.model === 'Mk-44');
    s.shield = s.shieldMax;
  }
  if ((full || amount > 0) && p.mecha.pilot.model === 'Mk-44') p.mecha.armor = 1;
}

export function occupy(p, wing = null, full = false) {
  const m = p.mecha;
  if (wing) {
    p.wing.splice(p.wing.indexOf(wing), 1);
    m.pilot = wing.suit;
  }
  m.pilot.state = 'pilot';
  m.armor = wing ? wing.suit.armor : Number(m.pilot.model === 'Mk-44');
  m.hold = null;
  if (full) repairSuits(p, 0, true);
  applyModel(p);
  p.shield = wing ? wing.suit.shield : p.stats.shieldMax;
  p.shieldT = p.rampT = p.dashing = p.fireT = 0;
}

// Leave room around the patrol center for the widest and tallest paths.
const PATROL_X = 112, PATROL_Y = 74;
const TRANSIT_SPEED = 840;
const BASE_SPEED = shipById('mecha').base.speed;

export function deploy(game, p) {
  const suit = p.mecha.suits.find(s => s.state === 'reserve');
  if (!suit) return;
  suit.state = 'wing';
  const r = squadRadius(1);
  const padX = PATROL_X + r, padY = PATROL_Y + r;
  const w = {
    id: game.id(), suit, x: p.x, y: p.y, r, invuln: 0.5,
    frenzyStacks: [], hymnStacks: [], ghost: 0, dashT: 0, dashing: 0, ramHits: new Set(),
    patrolX: padX + game.rng() * (WORLD_W - 2 * padX),
    patrolY: WORLD_H / 2 + padY + game.rng() * (WORLD_H / 2 - 2 * padY),
    phase: p.mecha.suits.indexOf(suit) * 2.4, fireT: 0, laser: 0,
  };
  fitWing(p, w);
  p.wing.push(w);
  game.emit('wingup', { x: w.x, y: w.y, c: p.colorIdx });
}

export function stepRecall(game, p, dt) {
  const m = p.mecha;
  if (!m.hold) return;
  m.hold.delay -= dt;
  if (m.hold.delay > 1e-9) return;
  m.hold.recalling = true;
  m.hold.delay += 0.4;
  const w = p.wing.findLast(x => x.suit);
  if (!w) return;
  w.suit.state = 'reserve';
  p.wing.splice(p.wing.indexOf(w), 1);
  game.emit('blink', { x: w.x, y: w.y, c: p.colorIdx });
}

// Deployed suits fly themselves out of trouble. The sidestep is deliberately
// slower than most fire: a stray shot misses, a closing wall still connects.
const DODGE = {
  look: 0.20,         // seconds of incoming fire a suit reads ahead
  speed: 160,         // base dash speed, also used on rescue flights
  cooldownSpeed: 105, // patrol sidesteps between dashes
  back: 240,          // speed of the flight back to the patrol afterwards
  margin: 7,          // clearance it wants beyond a graze
  rescue: 1.5,        // seconds of weaving a rescuer gets before it just commits
};
const RESCUE_SPEED = 360;
const HEADINGS = [[0, 0], ...Array.from({ length: 8 }, (_, i) =>
  [Math.cos(i * Math.PI / 4), Math.sin(i * Math.PI / 4)])];

/** Everything that can break a suit, as moving circles live from `from` to `to`. */
export function suitThreats(game, p, dt) {
  const threats = [];
  for (const b of game.ebullets) {
    if (b.blast) {
      // the danger of a shell is the marked ground, at the moment it lands
      const eta = Math.hypot(b.tx - b.x, b.ty - b.y) / (Math.hypot(b.vx, b.vy) || 1);
      if (eta <= DODGE.look) threats.push({ x: b.tx, y: b.ty, vx: 0, vy: 0, r: b.blast, from: eta, to: eta });
    }
    threats.push({ x: b.x, y: b.y, vx: b.vx, vy: b.vy, r: b.r, from: 0, to: DODGE.look });
  }
  // Enemies fly curves rather than headings, so read their speed off the last tick.
  const seen = p.mecha.seen ||= new WeakMap();
  for (const e of game.enemies) {
    const was = seen.get(e);
    let vx = was ? (e.x - was.x) / dt : 0, vy = was ? (e.y - was.y) / dt : 0;
    if (Math.hypot(vx, vy) > 1500) vx = vy = 0;          // it blinked, it did not fly
    seen.set(e, { x: e.x, y: e.y });
    threats.push({ x: e.x, y: e.y, vx, vy, r: e.r, from: 0, to: DODGE.look });
  }
  return threats;
}

/** How badly this velocity ends: 0 is clear, and a sooner or deeper hit is worse. */
function danger(w, vx, vy, threats) {
  let total = 0;
  for (const q of threats) {
    const rx = q.x - w.x, ry = q.y - w.y, ux = q.vx - vx, uy = q.vy - vy;
    const t = Math.max(q.from, Math.min(q.to, -(rx * ux + ry * uy) / (ux * ux + uy * uy || 1)));
    const reach = q.r + w.r + DODGE.margin;
    const gap = Math.hypot(rx + ux * t, ry + uy * t);
    if (gap < reach) total += (1 + (reach - gap) / reach) / (0.08 + t);
  }
  return total;
}

function patrolPoint(w, a) {
  let dx, dy;
  switch (w.suit.path) {
    case 0: dx = 96 * Math.sin(a); dy = 44 * Math.sin(2 * a); break;
    case 1: dx = PATROL_Y * Math.cos(a); dy = PATROL_Y * Math.sin(a); break;
    case 2: dx = PATROL_X * Math.sin(a); dy = 0; break;
    case 3: dx = 84 * Math.cos(a); dy = dx * 0.72; break;
  }
  return [w.patrolX + dx, w.patrolY + dy];
}

/**
 * The sidestep to make instead of moving by (mx, my), or null if that is clear.
 * `top` is how high it may climb, and (gx, gy) what it would rather stay near.
 */
function sidestep(w, mx, my, dt, threats, top, gx, gy, speed = DODGE.speed) {
  if (w.invuln > DODGE.look) return null;
  // Only what could reach this suit inside the look-ahead is worth weighing.
  const near = threats.filter(q => {
    const reach = q.r + w.r + DODGE.margin + (Math.hypot(q.vx, q.vy) + RESCUE_SPEED) * DODGE.look;
    return Math.abs(q.x - w.x) < reach && Math.abs(q.y - w.y) < reach;
  });
  if (!near.length || danger(w, mx / dt, my / dt, near) === 0) return null;
  let best = Infinity, move = null;
  for (const [hx, hy] of HEADINGS) {
    // Judge the move it can really make: the edge of its airspace stops it.
    const nx = Math.max(w.r, Math.min(WORLD_W - w.r, w.x + hx * speed * dt)) - w.x;
    const ny = Math.max(top + w.r, Math.min(WORLD_H - w.r, w.y + hy * speed * dt)) - w.y;
    // Between equally safe moves, prefer the one that stays near the goal.
    const cost = danger(w, nx / dt, ny / dt, near) +
      Math.hypot(w.x + nx * 20 - gx, w.y + ny * 20 - gy) * 1e-4;
    if (cost < best) { best = cost; move = [nx, ny]; }
  }
  return move;
}

/** Fly a rescuer one tick toward a wreck. True once it has arrived. */
export function flyRescue(w, h, dt, threats) {
  const dx = h.x - w.x, dy = h.y - w.y, dist = Math.hypot(dx, dy);
  const step = RESCUE_SPEED * dt * w.stats.speed / BASE_SPEED;
  if (dist <= step + w.r) return true;
  let mx = dx * step / dist, my = dy * step / dist;
  // Something parked on the wreck must not hold the rescue off forever.
  if ((h.weave || 0) < DODGE.rescue) {
    const move = sidestep(w, mx, my, dt, threats, 0, h.x, h.y);
    if (move) { [mx, my] = move; h.weave = (h.weave || 0) + dt; }
  }
  w.x += mx;
  w.y += my;
  return false;
}

export function flySuit(w, dt, threats = [], speed = w.stats.speed) {
  // Fly out from the launch point, then follow the path at its own speed.
  const pace = speed / BASE_SPEED;
  const phase = w.phase + dt * 2.2 * pace;
  const [tx, ty] = patrolPoint(w, phase);
  let mx = tx - w.x, my = ty - w.y;
  const dist = Math.hypot(mx, my);
  const step = (w.dodged ? DODGE.back : TRANSIT_SPEED) * dt * pace;
  const k = Math.min(1, step / (dist || 1));
  mx *= k; my *= k;

  // A ready dash modifies the next evasive move. Ordinary sidesteps still
  // work during cooldown, and neither grants additional invulnerability.
  w.dashT = Math.max(0, w.dashT - dt);
  w.dashing = Math.max(0, w.dashing - dt);
  const dodge = !w.dashT || w.dashing ? DODGE.speed * w.stats.dashDist : DODGE.cooldownSpeed;
  const move = sidestep(w, mx, my, dt, threats, WORLD_H / 2, w.patrolX, w.patrolY, dodge);
  if (move) {
    [mx, my] = move;
    if (!w.dashT && (mx || my)) {
      w.dashing = 0.18;
      w.dashT = w.stats.dashCd;
      w.ramHits.clear();
    }
    // The patrol waits where it was, so the suit rejoins it instead of chasing it.
    w.dodged = true;
  } else {
    w.phase = phase;
    if (k === 1) w.dodged = false;
  }
  w.x += mx;
  w.y += my;
}

export function suitSnapshot(p) {
  const { pilot, suits, armor } = p.mecha;
  return {
    model: pilot.model, kit: p.mecha.kitName, armor, total: hullCount(p), cap: suits.length,
    roster: suits.map(s => [s.model, s.state]),
    next: suits.find(s => s.state === 'reserve')?.model,
    reserve: suits.filter(s => s.state === 'reserve').length,
    flying: suits.filter(s => s.state === 'wing').length,
  };
}
