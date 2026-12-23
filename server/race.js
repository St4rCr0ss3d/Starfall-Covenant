import { FINAL_SECTOR, PHASE, RACE_TEAM_SIZE } from './constants.js';
import { CURSES, canCurse } from './curses.js';

// Assign automatic seats last so a preference can swap two pilots even in a full room.
export function raceTeams(roster) {
  const teams = new Map(), counts = [0, 0];
  for (const p of roster) {
    if (p.preference !== 0 && p.preference !== 1) continue;
    teams.set(p.id, p.preference);
    counts[p.preference]++;
  }
  for (const p of roster) {
    if (teams.has(p.id)) continue;
    const team = counts[0] <= counts[1] ? 0 : 1;
    teams.set(p.id, team);
    counts[team]++;
  }
  const valid = counts.every(n => n >= 1 && n <= RACE_TEAM_SIZE) &&
    Math.abs(counts[0] - counts[1]) <= 1;
  return { teams, valid };
}

export const SABOTAGE = [
  ['grunts', 'Grunt ambush', 'Two Grunts flank the crew every sector, including bosses. Add two every five sectors, up to ten per ambush.'],
  ['praetorian', 'Royal Guard', 'Add 1 Praetorian per sector, 2 from sector 11 and 3 from sector 21. Includes bosses.'],
  ['harder', 'Harder enemies', 'Increase enemy promotions and give ordinary enemies 15% more hull.'],
  ['supernovas', 'Increased supernovas', 'Add a 15% Supernova chance in eligible quiet sectors.'],
  ['blackouts', 'Increased blackouts', 'Add a 15% Blackout chance in eligible quiet sectors.'],
  ['splitters', 'Reinforced Splitters', 'Splitters release two Grunts instead of weak Minions.'],
  ['sorcerer', 'Sorcerer ambush', 'Every sector, including bosses. One Sorcerer per five sectors, up to five per ambush.'],
  ['mines', 'Minefield', 'Mines drift in every sector, including bosses. Start with 3 and increase to 6, 8, 10 and 12 every five sectors.'],
  ['retry', 'Short reserves', 'The rival crew gets one fewer life on retries. Once per race.'],
  ['boss', 'Imperial armor', 'Bosses gain 10% more hull.'],
].map(([id, name, desc]) => ({ id, name, desc }));

const CURSE_CARD = {
  id: 'curse', name: 'Curse the Crew',
  desc: 'Give each rival pilot a random permanent curse. Each pilot rolls separately.',
};
const CURSE_CHANCE = .6;

export function linkRace(a, b, dropped = new Map()) {
  for (const [team, g] of [a, b].entries()) {
    g.race = { rival: g === a ? b : a, docks: new Set(), clears: 0, queue: [], notices: [], team, dropped };
  }
}

export function raceDock(g) {
  if (!g.race || g.race.docks.has(g.level)) return;
  g.race.docks.add(g.level);
  const other = g.race.rival.race;
  other.queue.push({ sector: g.level, due: other.clears + 1 });
  other.notices.push('Rival crew docked. Choose sabotage after your next sector reward.');
}

// Include held reconnect seats so a momentary disconnect cannot dodge a curse.
function curseTargets(rival) {
  const pilots = [...rival.players.values()];
  for (const seat of rival.race.dropped.values()) {
    if (seat.team === rival.race.team) pilots.push(seat.p);
  }
  return pilots.map(p => ({ pilot: p, eligible: CURSES.filter(c => canCurse(p, c.id)) }));
}

function dealSabotage(g) {
  const rival = g.race.rival;
  const pool = SABOTAGE.filter(o => !(rival.effects[o.id] && ['retry', 'splitters'].includes(o.id)) &&
    !(o.id === 'sorcerer' && rival.effects.sorcerer >= 2));
  const targets = curseTargets(rival);
  const curseSlot = targets.length && targets.every(t => t.eligible.length) && g.rng() < CURSE_CHANCE
    ? Math.floor(g.rng() * 3) : -1;
  return Array.from({ length: 3 }, (_, i) => i === curseSlot
    ? CURSE_CARD : pool.splice(Math.floor(g.rng() * pool.length), 1)[0]);
}

export function sabotageChoices(g) {
  return g.race?.queue[0]?.choices || [];
}

export function promptSabotage(g) {
  const race = g.race;
  if (!race?.queue.length || race.queue[0].due > race.clears || g.level >= FINAL_SECTOR) return false;
  // One shared hand for the whole crew, including reconnects and timeout picks.
  race.queue[0].choices ??= dealSabotage(g);
  race.undocking = race.undocking || g.phase === PHASE.STARBASE || g.salvageOnly;
  g.phase = PHASE.SABOTAGE;
  g.phaseTimer = 25;
  g.banner = 'SABOTAGE THE RIVAL CREW';
  return true;
}

export function sabotage(g, sector, id) {
  if (!g.race || g.phase !== PHASE.SABOTAGE || g.race.queue[0]?.sector !== sector) return false;
  const choice = sabotageChoices(g).find(c => c.id === id);
  if (!choice) return false;
  const rival = g.race.rival;
  let message = choice.name;
  if (id === CURSE_CARD.id) {
    const results = [];
    for (const { pilot, eligible } of curseTargets(rival)) {
      if (!eligible.length) continue;
      const curse = eligible[Math.floor(g.rng() * eligible.length)];
      if (rival.applyCurse(pilot, curse.id)) results.push(pilot.name + ' · ' + curse.name);
    }
    if (results.length) message = results.join(' / ');
  } else {
    rival.effects[id] = (rival.effects[id] || 0) + 1;
  }
  rival.race.notices.push('Rival sabotage · ' + message);
  g.race.notices.push('Sabotage sent · ' + message);
  g.race.queue.shift();
  g.nextSector();
  return true;
}
