// Curses appear in the refit list, but never in upgrade rolls or the shop.
export const CURSES = [
  ['megaphone', 'Taunting Megaphone', 'Enemy bullets ahead of you drift toward your ship.'],
  ['sabotaged', 'Sabotaged Hull', 'Lose 1 maximum hull, down to 1.'],
  ['embargo', 'Embargo', '50% chance of one fewer choice on each sector reward.'],
  ['empathy', 'Empathy', 'Fire 20% slower.'],
  ['smallarms', 'Small Arms', 'Deal 15% less damage and fire 15% smaller bullets.'],
  ['bravado', 'Bravado', 'Lose 1 second of respawn immunity.'],
  ['turkey', 'Turkey Shoot', 'Lose 0.6 seconds of immunity after a hit.'],
  ['tax', 'Sales Tax', 'Pay 10% more for all Starbase purchases.'],
  ['fuel', 'Cheap Fuel', 'Move 20% slower.'],
  ['fright', 'Stage Fright', 'Take 1 damage on entering each boss sector.'],
].map(([id, name, desc]) => ({ id, name, desc, rarity: 'curse' }));

export function canCurse(p, id) {
  return !p.upgradeCounts[id] && (id !== 'sabotaged' || p.stats.maxHp > 1);
}

export function reviveFrames(p, frames) {
  return Math.max(0, frames - (p.upgradeCounts.bravado ? 60 : 0));
}

export function hitFrames(p, frames) {
  return Math.max(0, frames - (p.upgradeCounts.turkey ? 36 : 0));
}

export function priceFor(p, cost) {
  return p.upgradeCounts.tax ? Math.round(cost * 1.1) : cost;
}

export function attractRound(b, pilots, dt) {
  let lure, nearest = Infinity;
  for (const p of pilots) {
    if (b.y >= p.y) continue;
    const d = Math.hypot(b.x - p.x, b.y - p.y);
    if (d < nearest) { lure = p; nearest = d; }
  }
  if (!lure) return;
  const pull = Math.min(1, 115 * dt / nearest);
  const dx = (lure.x - b.x) * pull, dy = (lure.y - b.y) * pull;
  b.x += dx; b.y += dy;
  if (b.tx !== undefined) { b.tx += dx; b.ty += dy; }
  if (b.orb) { b.orb.cx += dx; b.orb.cy += dy; }
}
