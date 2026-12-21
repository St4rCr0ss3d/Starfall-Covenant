// Run with node test/suitbench.js when tuning DODGE in server/mecha.js.
// Each pattern faces the same four patrol paths, 24 starting phases and three
// shot speeds. The pilot stays away from the test lane, with no upgrades.
import { Game } from '../server/game.js';
import { BULLET_KIND, PHASE } from '../server/constants.js';

const DT = 1 / 60;

function survived(pattern, path, phase, speed) {
  const g = new Game({ seed: 17 });
  const p = g.addPlayer(1, 'Pilot', 'mecha', {}, 0);
  g.startRun();
  g.phase = PHASE.COMBAT;
  g.enemies.length = 0;
  p.invuln = 0;
  g.setSuitHeld(1, true);
  g.setSuitHeld(1, false);
  const w = p.wing[0];
  w.suit.path = path;
  w.patrolX = 640; w.patrolY = 600; w.phase = phase * Math.PI / 12;
  p.x = 45; p.y = 750;
  for (let tick = 0; tick < 90; tick++) g.stepWingmen(p, DT, false);

  const single = pattern === 'Single' || pattern === 'Heavy';
  if (single) g.spawnEnemyBullet(w.x, w.y - 175, Math.PI / 2, speed,
    pattern === 'Heavy' ? BULLET_KIND.HEAVY : BULLET_KIND.NORMAL);

  for (let tick = 0; tick < (single ? 100 : 480) && p.wing.length; tick++) {
    if (!single && tick % 45 === 0) {
      const volley = tick / 45, side = volley % 2 ? 1 : -1;
      for (let j = -2; j <= 2; j++) {
        g.spawnEnemyBullet(640 + j * 60 + Math.sin(volley * 2) * 24, 285, Math.PI / 2 + side * 0.06, speed);
      }
      if (pattern === 'Crossfire') {
        for (let j = -1; j <= 1; j++) {
          g.spawnEnemyBullet(640 - side * 270, 600 + j * 64, side === 1 ? 0 : Math.PI, speed);
        }
      }
    }
    g.stepWingmen(p, DT, false);
    g.stepBullets(DT);
    g.collide();
  }
  return p.wing.includes(w);
}

for (const pattern of ['Single', 'Heavy', 'Volleys', 'Crossfire']) {
  let losses = 0, trials = 0;
  for (let path = 0; path < 4; path++) {
    for (let phase = 0; phase < 24; phase++) {
      for (const speed of [320, 380, 440]) {
        if (!survived(pattern, path, phase, speed)) losses++;
        trials++;
      }
    }
  }
  console.log(`${pattern.padEnd(10)} ${losses}/${trials} lost (${(100 * losses / trials).toFixed(1)}%)`);
}
