/**
 * Performance bench. Not a pass/fail suite — it measures where the frame goes
 * so optimisation work has a number to argue with.
 *
 *   node test/bench.js            # the whole picture
 *   node test/bench.js 25         # one sector, in detail
 *
 * The budget is a 60Hz tick: 16.67ms for the server *and* the client together,
 * on a machine much slower than this one. Anything over ~2ms of server time is
 * eating the client's budget on a single-box local game.
 */
import { Game } from '../server/game.js';
import { PHASE } from '../server/constants.js';

const DT = 1 / 60;
const TARGET = 1000 / 60;

function makeGame(n, level) {
  const g = new Game({ seed: 4242 });
  for (let i = 0; i < n; i++) {
    g.addPlayer(i + 1, `Bot${i + 1}`, ['scout', 'bulwark', 'weaver', 'vanguard'][i % 4], {}, i);
  }
  g.startRun();
  g.level = level - 1;
  for (const p of g.players.values()) {
    p.stats.damage *= 3; p.stats.fireRate *= 2; p.stats.shots = 3;
  }
  g.beginLevel();
  return g;
}

function drive(g) {
  for (const p of g.players.values()) {
    p.invuln = 999;
    g.setInput(p.id, { f: 1, mx: Math.sin(g.tick * 0.03) * 0.9, my: 0 });
  }
}

/** Run a sector and report tick cost plus what was on the field. */
function measure(level, players = 4, secs = 20) {
  const g = makeGame(players, level);
  const ticks = 60 * secs;
  const times = new Float64Array(ticks);
  let peakE = 0, peakB = 0, peakEB = 0, sumE = 0, sumB = 0;

  for (let i = 0; i < ticks; i++) {
    drive(g);
    const t0 = performance.now();
    g.step(DT);
    times[i] = performance.now() - t0;
    if (g.phase !== PHASE.COMBAT) { g.phase = PHASE.COMBAT; }
    const eb = g.ebullets.length, b = g.pbullets.length, e = g.enemies.length;
    peakE = Math.max(peakE, e); peakB = Math.max(peakB, b); peakEB = Math.max(peakEB, eb);
    sumE += e; sumB += b + eb;
    g.events.length = 0;                        // nobody is draining them here
  }

  const sorted = Float64Array.from(times).sort();
  const at = q => sorted[Math.min(ticks - 1, Math.floor(ticks * q))];
  let total = 0; for (const t of times) total += t;
  return {
    level,
    mean: total / ticks, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted[ticks - 1],
    enemies: sumE / ticks, bullets: sumB / ticks, peakE, peakB, peakEB,
    game: g,
  };
}

/** How big a snapshot is, and how long it takes to build and serialise. */
function snapCost(g, reps = 400) {
  let bytes = 0;
  const t0 = performance.now();
  for (let i = 0; i < reps; i++) bytes = JSON.stringify(g.snapshot()).length;
  const ms = (performance.now() - t0) / reps;
  return { ms, bytes };
}

const only = process.argv[2] ? Number(process.argv[2]) : null;
const levels = only ? [only] : [1, 5, 12, 18, 20, 24, 25, 26];

console.log(`\n  budget ${TARGET.toFixed(2)}ms/tick for server + client combined\n`);
console.log('  sector  mean    p95     p99     max     enemies  bullets  peak(e/b/eb)');
console.log('  ' + '-'.repeat(74));

const rows = [];
for (const lv of levels) {
  const r = measure(lv);
  rows.push(r);
  const flag = r.p99 > 2 ? '  <-- hot' : '';
  console.log(
    `  ${String(lv).padStart(4)}   ` +
    `${r.mean.toFixed(3).padStart(6)}  ${r.p95.toFixed(3).padStart(6)}  ` +
    `${r.p99.toFixed(3).padStart(6)}  ${r.max.toFixed(3).padStart(6)}  ` +
    `${r.enemies.toFixed(1).padStart(7)}  ${r.bullets.toFixed(1).padStart(7)}  ` +
    `${r.peakE}/${r.peakB}/${r.peakEB}${flag}`);
}

const worst = rows.reduce((a, b) => (b.p99 > a.p99 ? b : a));
const s = snapCost(worst.game);
console.log(`\n  snapshot (sector ${worst.level}): ${s.ms.toFixed(3)}ms to build+stringify, ` +
  `${(s.bytes / 1024).toFixed(1)}KB  ->  ${(s.bytes * 20 / 1024).toFixed(0)}KB/s per client at 20Hz`);

const budget = worst.p99 / TARGET;
console.log(`\n  worst case is sector ${worst.level}: ${worst.p99.toFixed(2)}ms ` +
  `= ${(budget * 100).toFixed(0)}% of a whole frame, server-side alone.\n`);
