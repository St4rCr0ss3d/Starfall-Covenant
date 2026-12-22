// ---------------------------------------------------------------------------
// Starbase contracts. The crew accepts one job at a time; everybody's actions
// count toward it. Free to take — the cost is that you only get one.
//
// Each contract declares:
//   scope    'sector'  judged when the next sector is cleared
//            'toBoss'  runs until the next boss sector is cleared
//   fail(g)  checked every tick — a blown contract dies immediately
//   done(g)  checked when a sector is cleared
//   modifier  chapter-wide encounter rule, lasting through the next boss
//   reward   { kind: 'rare' }  the next draft / shelf stocks rares only
//            { kind: 'cores', v(g) } a straight scrap payout
// ---------------------------------------------------------------------------

import { FINAL_SECTOR } from './constants.js';
import { CURSES, canCurse } from './curses.js';

const cores = v => ({ kind: 'cores', v });
const RARE = { kind: 'rare' };
// The gentler jobs pay an uncommon requisition instead — guaranteed uncommon
// or better, but not the rare-and-up shelf the hard ones earn.
const UNCOMMON = { kind: 'uncommon' };

export const CONTRACTS = [
  {
    id: 'flawless', name: 'Flawless Sortie', scope: 'sector', reward: UNCOMMON,
    modifier: 'captives', modifierText: 'More Tanks; more captured wingmen',
    desc: 'Clear the next sector without the crew losing a single life',
    fail: g => g.ctr.lives > 0,
    done: () => true,
    progress: g => (g.ctr.lives ? 'FAILED' : 'no lives lost'),
  },
  {
    id: 'untouched', name: 'Untouchable', scope: 'sector', reward: RARE,
    modifier: 'supernovas', modifierText: 'Supernovas are more likely',
    desc: 'Clear the next sector without any pilot taking hull damage',
    fail: g => g.ctr.hull > 0,
    done: () => true,
    progress: g => (g.ctr.hull ? 'FAILED' : 'no hull lost'),
  },
  {
    id: 'escort', name: 'Escort Duty', scope: 'sector', reward: UNCOMMON,
    modifier: 'elite_screen', modifierText: 'Fewer hostiles, more Elites',
    desc: 'Clear the next sector with every hired wingman still flying',
    requires: g => [...g.players.values()].some(p => p.wing.length > 0),
    fail: g => g.ctr.wing > 0,
    done: () => true,
    progress: g => (g.ctr.wing ? 'FAILED' : 'all wingmen flying'),
  },
  {
    id: 'blitz', name: 'Blitz Clause', scope: 'sector', reward: cores(g => 420 + g.level * 30),
    modifier: 'ambushes', modifierText: 'Ambushes are more likely',
    desc: 'Clear the next sector inside 75 seconds',
    limit: 75,
    fail: g => g.sectorT > 75 && g.enemies.length > 0,
    done: g => g.sectorT <= 75,
    progress: g => `${g.sectorT.toFixed(0)}s / 75s`,
  },
  {
    id: 'bounty', name: 'Bounty Run', scope: 'toBoss', reward: cores(g => 600 + g.level * 40),
    modifier: 'praetorian', modifierText: 'A Praetorian patrols every non-ambush sector',
    desc: 'Destroy 140 hostiles before the next boss falls',
    target: 140,
    fail: () => false,
    done: g => g.ctr.kills >= 140,
    progress: g => `${g.ctr.kills} / 140 destroyed`,
  },
  {
    id: 'salvage', name: 'Salvage Quota', scope: 'toBoss', reward: UNCOMMON,
    modifier: 'lean', modifierText: 'Enemies have less hull; half as many core drops',
    desc: 'Bank 900 cores before the next boss falls',
    target: 900,
    fail: () => false,
    done: g => g.ctr.cores >= 900,
    progress: g => `${g.ctr.cores} / 900 salvaged`,
  },
  {
    id: 'ironside', name: 'Ironside Clause', scope: 'toBoss', reward: RARE,
    modifier: 'rich', modifierText: 'Enemies have more hull; double core drops',
    desc: 'Reach the next boss having lost no more than one crew life',
    fail: g => g.ctr.lives > 1,
    done: g => g.ctr.lives <= 1,
    progress: g => `${g.ctr.lives} / 1 lives lost`,
  },
  {
    id: 'headhunter', name: 'Headhunter', scope: 'toBoss', reward: cores(g => 500 + g.level * 35),
    modifier: 'blackouts', modifierText: 'Blackouts are more likely',
    desc: 'Destroy 12 support and artillery hostiles before the next boss',
    target: 12,
    fail: () => false,
    done: g => g.ctr.priority >= 12,
    progress: g => `${g.ctr.priority} / 12 priority kills`,
  },
  {
    id: 'fracture', name: 'Fracture Line', scope: 'toBoss', reward: RARE,
    modifier: 'splitters', modifierText: 'Grunts become Splitters; no artillery',
    desc: 'Destroy 35 Splitters before the next boss falls',
    target: 35,
    fail: () => false,
    done: g => g.ctr.splitters >= 35,
    progress: g => `${g.ctr.splitters} / 35 Splitters destroyed`,
  },
  ...[
    ['Open Channel', 'megaphone', 850],
    ['Cut Corners', 'fuel', 700],
    ['Ceasefire', 'empathy', 900],
    ['Downsizing', 'smallarms', 900],
  ].map(([name, curse, value]) => {
    const effect = CURSES.find(c => c.id === curse);
    return {
      id: 'deal_' + curse, name, curse, scope: 'sector', reward: cores(value),
      modifier: curse, modifierText: effect.name + ' · ' + effect.desc,
      desc: 'The crew gets cores immediately. The signing pilot takes this curse for the run.',
      requires: g => [...g.players.values()].some(p => canCurse(p, curse)),
      fail: () => false, done: () => true, progress: () => effect.name,
    };
  }),
  {
    // The one job on the board at the last Starbase. There is no sector after
    // this, so a cores payout would be worthless — a medal is the only reward
    // that outlives the run.
    id: 'regicide', name: 'Regicide', scope: 'toBoss', reward: { kind: 'medal', v: 1 },
    modifier: 'imperial_hull', modifierText: 'The Emperor has 10% more hull',
    desc: 'Put the Emperor down. Paid in a medal you keep.',
    only: g => g.level + 1 >= FINAL_SECTOR,
    fail: () => false,
    done: g => g.level >= FINAL_SECTOR,
    progress: g => (g.level >= FINAL_SECTOR ? 'the throne is empty' : 'the Emperor still sits'),
  },
];

export function getContract(id) {
  return CONTRACTS.find(c => c.id === id);
}

export function rewardText(c, g) {
  if (c.reward.kind === 'rare') return 'RARE REQUISITION';
  if (c.reward.kind === 'uncommon') return 'UNCOMMON REQUISITION';
  if (c.reward.kind === 'medal') return `${c.reward.v} MEDAL`;
  const v = typeof c.reward.v === 'function' ? c.reward.v(g) : c.reward.v;
  return `◆ ${v}`;
}

/** Two offers the crew can pick between, filtered by what makes sense right now. */
export function rollContracts(g, n = 2) {
  // a contract marked `only` takes the whole board when its moment comes
  const exclusive = CONTRACTS.filter(c => c.only && c.only(g));
  if (exclusive.length) return exclusive.map(c => publicView(c, g));

  const pool = CONTRACTS.filter(c => !c.only && (!c.requires || c.requires(g)));
  const out = [];
  const used = new Set();
  let guard = 0;
  while (out.length < Math.min(n, pool.length) && guard++ < 200) {
    const c = pool[(g.rng() * pool.length) | 0];
    if (used.has(c.id)) continue;
    used.add(c.id);
    out.push(publicView(c, g));
  }
  return out;
}

export function publicView(c, g) {
  return {
    id: c.id, name: c.name, desc: c.desc,
    ...(c.curse ? { curse: c.curse } : {}),
    scope: c.scope, reward: rewardText(c, g), modifier: c.modifierText,
  };
}
