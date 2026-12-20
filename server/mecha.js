import { getUpgrade } from './upgrades.js';
import { WORLD_W, WORLD_H } from './constants.js';
import { squadRadius } from './ships.js';

// Only the occupied suit lends its kit to the pilot. The seven coefficients
// include the kit's own costs and bonuses, before any separately bought refits.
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
  ['Mk-7', ['dashdist', 'dashcd'],       1,   .8,  .8,  .7,  .8,    1,    1],
];
const FIELDS = ['speed', 'damage', 'fireRate', 'bulletSize', 'bulletSpeed', 'dashCd', 'dashDist'];

export function hiredCount(p) {
  return p.mecha ? p.wing.filter(w => !w.suit).length : p.wing.length;
}

export function hullCount(p) {
  return p.mecha ? p.mecha.suits.filter(s => s.state !== 'lost').length : p.hp;
}

function applyModel(p) {
  const { base, pilot } = p.mecha;
  const [, kit, ...scale] = MODELS.find(([name]) => name === pilot.model);
  p.mecha.kit = kit;
  p.mecha.kitName = kit[0] === kit[1] ? '2× ' + getUpgrade(kit[0]).name
    : kit.map(id => getUpgrade(id).name).join(' + ');
  const stats = { ...base };
  // A scratch target keeps the built-in Locksight from scrapping the hangar.
  for (const id of kit) getUpgrade(id).apply({ stats });
  stats.maxHp = base.maxHp;
  FIELDS.forEach((field, i) => { stats[field] = base[field] * scale[i]; });
  stats.frenzy = Math.min(0.3, stats.frenzy);
  stats.warheads = Math.min(3, stats.warheads);
  p.stats = stats;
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
  m.armor = m.pilot.model === 'Mk-44' ? 1 : 0;
  m.hold = null;
  if (full) repairSuits(p, 0, true);
  applyModel(p);
  p.shield = p.stats.shieldMax;
  p.shieldT = p.rampT = p.dashing = p.fireT = 0;
}

// Leave room around the patrol center for the widest and tallest paths.
const PATROL_X = 112, PATROL_Y = 74;
const TRANSIT_SPEED = 840;

export function deploy(game, p) {
  const suit = p.mecha.suits.find(s => s.state === 'reserve');
  if (!suit) return;
  suit.state = 'wing';
  const r = squadRadius(1);
  const padX = PATROL_X + r, padY = PATROL_Y + r;
  const w = {
    id: game.id(), suit, x: p.x, y: p.y, r, invuln: 0.5,
    patrolX: padX + game.rng() * (WORLD_W - 2 * padX),
    patrolY: WORLD_H / 2 + padY + game.rng() * (WORLD_H / 2 - 2 * padY),
    phase: p.mecha.suits.indexOf(suit) * 2.4, fireT: 0, laser: 0,
  };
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

export function flySuit(w, dt) {
  w.phase += dt * 2.2;
  const a = w.phase;
  let dx, dy;
  switch (w.suit.path) {
    case 0: dx = 96 * Math.sin(a); dy = 44 * Math.sin(2 * a); break;
    case 1: dx = PATROL_Y * Math.cos(a); dy = PATROL_Y * Math.sin(a); break;
    case 2: dx = PATROL_X * Math.sin(a); dy = 0; break;
    case 3: dx = 84 * Math.cos(a); dy = dx * 0.72; break;
  }
  // Fly out from the launch point, then follow the path at its own speed.
  const vx = w.patrolX + dx - w.x, vy = w.patrolY + dy - w.y;
  const k = Math.min(1, TRANSIT_SPEED * dt / (Math.hypot(vx, vy) || 1));
  w.x += vx * k;
  w.y += vy * k;
}

export function suitSnapshot(p) {
  const { pilot, suits, armor } = p.mecha;
  return {
    model: pilot.model, kit: p.mecha.kitName, armor, total: hullCount(p), cap: suits.length,
    next: suits.find(s => s.state === 'reserve')?.model,
    reserve: suits.filter(s => s.state === 'reserve').length,
    flying: suits.filter(s => s.state === 'wing').length,
  };
}
