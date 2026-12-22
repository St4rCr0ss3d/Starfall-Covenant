// ---------------------------------------------------------------------------
// Upgrade pool. Everything here can turn up in a sector-clear draft or on a
// Starbase shelf.
//
//   apply(p, g)  mutates the player's stat block (and occasionally the run)
//   team         affects the whole crew, not just the drafter
//   risk         real upside, real downside — drives the RISK badge
//   ship         only that hull is ever offered it
//   requires     { upgradeId: count } — hidden until the pilot has that many.
//                Used to put the run-defining pieces at the end of a build
//                path rather than behind a lucky first-sector roll.
// ---------------------------------------------------------------------------

export const RARITIES = ['common', 'uncommon', 'rare', 'contraband'];

export const UPGRADES = [
  // --- offense ---------------------------------------------------------
  { id: 'dmg1', name: 'Overcharged Coils', rarity: 'common', desc: '+20% bullet damage, -5% fire rate',
    apply: p => { p.stats.damage *= 1.20; p.stats.fireRate *= .95;} },
  { id: 'rate1', name: 'Twin Feed', rarity: 'common', desc: '+25% fire rate, but 12% smaller rounds',
    apply: p => { p.stats.fireRate *= 1.25; p.stats.bulletSize *= 0.88; } },
  { id: 'bspeed', name: 'Rail Accelerator', rarity: 'common', desc: '+30% bullet speed',
    apply: p => { p.stats.bulletSpeed *= 1.3; } },
  { id: 'crit2', name: 'Twinned Charge', rarity: 'common', desc: '+25% chance to deal double damage',
    apply: p => { p.stats.crit2 += 0.25; }, max: 4 },
  { id: 'burn', name: 'Incendiary Tips', rarity: 'common',
    desc: 'Hits set enemies alight for a few seconds — but -10% fire rate',
    apply: p => { p.stats.burn += 0.35; p.stats.fireRate *= 0.90; }, max: 4 },
  { id: 'fragmentation', name: 'Fragmentation Rounds', rarity: 'common',
    desc: 'On hit, fire one fragment for 15% of base bullet damage. Each extra copy adds two fragments. Fragments carry no other effects',
    apply: p => { p.stats.fragments += p.stats.fragments ? 2 : 1; } },
  { id: 'spread', name: 'Split Barrel', rarity: 'uncommon',
    desc: '+1 projectile — but every shot deals 35% less and is 30% smaller',
    apply: p => {
      p.stats.shots += 1; p.stats.splitStacks += 1;
      p.stats.bulletSize *= 0.70;      // thinner rounds, and shorter-ranged with it
    }, max: 4 },
  { id: 'pierce', name: 'Lance Rounds', rarity: 'uncommon', desc: 'Bullets pierce 1 extra enemy',
    apply: p => { p.stats.pierce += 1; }, max: 3 },
  { id: 'homing', name: 'Seeker Chips', rarity: 'uncommon', desc: 'Bullets drift slightly toward enemies',
    apply: p => { p.stats.homing += 0.012; }, max: 4 },
  { id: 'crit', name: 'Fracture Optics', rarity: 'uncommon', desc: '+25% chance to deal triple damage',
    apply: p => { p.stats.crit += 0.25; }, max: 4 },
  { id: 'rear', name: 'Tail Gun', rarity: 'uncommon', desc: 'Fire a weaker shot backwards too',
    apply: p => { p.stats.rearGun = true; }, max: 1 },
  { id: 'bigshot', name: 'Heavy Slugs', rarity: 'uncommon',
    desc: '+50% bullet size and +10% damage — but 15% slower rounds',
    apply: p => {
      p.stats.bulletSize *= 1.5; p.stats.damage *= 1.1; p.stats.bulletSpeed *= 0.85;
    }, max: 2 },
  { id: 'missilepods', name: 'Missile Pods', rarity: 'uncommon', requires: { crit2: 1 },
    desc: 'Each hit has a 10% chance per stack to launch a homing missile. Deals 200% of current damage on impact and 50% to nearby enemies. Max 40% chance',
    apply: p => { p.stats.missilePods = Math.min(4, p.stats.missilePods + 1); }, max: 4 },
  { id: 'warhead', name: 'Explosive Warhead', rarity: 'uncommon', requires: { bigshot: 1 }, risk: true,
    desc: 'Hits deal 10% of bullet damage to nearby enemies. Extra copies raise this to 20% and 30%. Bullet speed drops 20% on the first copy',
    apply: p => {
      if (!p.stats.warheads) p.stats.bulletSpeed *= 0.8;
      p.stats.warheads++;
    }, max: 3 },
  { id: 'stun', name: 'Concussion Rounds', rarity: 'uncommon',
    desc: '15% chance to stun on hit. Concussed enemies take 20% more damage. +10% bullet size',
    apply: p => { p.stats.stun += 0.15; p.stats.bulletSize *= 1.1; }, max: 3 },
  { id: 'frenzy', name: 'Frenzy Module', rarity: 'rare',
    desc: 'Each kill grants +15% fire rate for 3s, up to 3 stacks. A second module doubles the bonus to +30% per stack',
    apply: p => { p.stats.frenzy += 0.15; }, max: 2 },
  { id: 'heavyvolley', name: 'Siege Volley', rarity: 'rare',
    desc: '+1 shot and +25% bullet size — but -50% bullet speed and -35% fire rate',
    apply: p => {
      p.stats.shots += 1; p.stats.bulletSize *= 1.25;
      p.stats.bulletSpeed *= 0.5; p.stats.fireRate *= 0.65;
    }, max: 2 },
  { id: 'nova', name: 'Death Blossom', rarity: 'rare', requires: { bigshot: 1 }, risk: true,
    desc: 'Killed enemies emit shrapnel — but -25% fire rate',
    apply: p => { p.stats.nova += 1; p.stats.fireRate *= 0.75; }, max: 3 },
  { id: 'pyre', name: 'Pyre Doctrine', rarity: 'rare', requires: { burn: 1 },
    desc: 'Your hits deal double damage to enemies that are already burning',
    apply: p => { p.stats.burnAmp *= 2; }, max: 1 },

  // --- defense ---------------------------------------------------------
  { id: 'hp1', name: 'Plated Hull', rarity: 'common', desc: '+1 max hull — but 10% slower',
    apply: p => { p.stats.maxHp += 1; p.stats.speed *= 0.9; } },
  { id: 'mend', name: 'Field Repairs', rarity: 'common', desc: 'Heal 2 hull and +5% move speed',
    apply: p => { p.hp = Math.min(p.stats.maxHp, p.hp + 2); p.stats.speed *= 1.05; } },
  { id: 'iframe', name: 'Ghost Protocol', rarity: 'uncommon', desc: '+1s invulnerability after a hit',
    apply: p => { p.stats.invulnAfterHit += 60; }, max: 3 },
  { id: 'shield', name: 'Phase Barrier', rarity: 'rare',
    desc: 'A shield layer that absorbs a hit — hold still 4s (or dock) to rebuild it',
    apply: p => { p.stats.shieldMax += 1; }, max: 3 },
  { id: 'triage', name: 'Triage Protocol', rarity: 'rare', risk: true,
    desc: 'Mends 1 hull every time a sector is cleared',
    apply: p => { p.stats.sectorHeal += 1; }, max: 3 },
  { id: 'life', name: 'Spare Core', rarity: 'rare', desc: 'Crew gains +1 shared life', team: true,
    apply: (p, g) => { g.lives += 1; } },

  // --- mobility --------------------------------------------------------
  { id: 'hymn', name: 'Battle Hymn', rarity: 'uncommon',
    desc: 'Each hit you land grants +3% move speed for 1s. Unlimited stacks',
    apply: p => { p.stats.hymn = true; }, max: 1 },
  { id: 'speed1', name: 'Vector Thrusters', rarity: 'common', desc: '+18% move speed',
    apply: p => { p.stats.speed *= 1.18; } },
  { id: 'dashdist', name: 'Burn Tanks', rarity: 'common', desc: '+30% dash distance',
    apply: p => { p.stats.dashDist *= 1.3; }, max: 3 },
  { id: 'dashcd', name: 'Kinetic Capacitor', rarity: 'uncommon', desc: '-20% dash cooldown',
    apply: p => { p.stats.dashCd *= 0.8; }, max: 3 },
  { id: 'dashdmg', name: 'Ram Prow', rarity: 'rare',
    desc: 'Dashes, blinks and Tactical Jumps damage enemies in their path; carrier fields shock impacts',
    apply: p => { p.stats.dashDamage += 6; }, max: 3 },

  // --- co-op / utility -------------------------------------------------
  { id: 'magnet', name: 'Salvage Magnet', rarity: 'common', desc: 'Larger pickup radius',
    apply: p => { p.stats.magnet *= 1.7; } },
  { id: 'luck', name: 'Loaded Dice', rarity: 'common',
    desc: '+15% luck — better odds of rarer upgrades, and more salvage off kills',
    apply: p => { p.stats.luck += 0.15; }, max: 5 },
  { id: 'wingdmg', name: 'Escort Doctrine', rarity: 'common', desc: 'Your wingmen deal +30% damage',
    apply: p => { p.stats.wingDmg *= 1.3; }, max: 3 },
  { id: 'buzzsaw', name: 'Buzzsaw Drone', rarity: 'uncommon',
    desc: 'A fast melee drone orbits just beyond your Escort Drones, cutting enemies on contact',
    apply: p => { p.stats.buzzsaws++; } },
  { id: 'moon', name: 'To The Moon!', rarity: 'uncommon', team: true, crewUnique: true,
    desc: 'Raise the crew’s maximum Starcoin payout by 200% (2× to 6×). Once per crew',
    apply: (p, g) => { g.starcoinMax *= 3; }, max: 1 },
  { id: 'aura', name: 'Bond Field', rarity: 'uncommon', desc: '+12% damage while near an ally', team: true,
    apply: p => { p.stats.bond += 0.12; }, max: 4 },
  { id: 'giftplate', name: 'Requisition Slip', rarity: 'uncommon',
    desc: 'Signs a random crewmate\'s ship over for a refit — +1 max hull and +10% speed for them', team: true,
    apply: (p, g) => { g?.giftRefit ? g.giftRefit(p) : (p.stats.maxHp += 1, p.hp += 1, p.stats.speed *= 1.1); },
    max: 4 },
  { id: 'greed', name: 'Scrap Protocols', rarity: 'uncommon', requires: { magnet: 1 },
    desc: '+35% cores earned', team: true,
    apply: (p, g) => { g.coreMult += 0.35; } },
  { id: 'rally', name: 'Rally Signal', rarity: 'uncommon',
    desc: 'Allies deal +20% damage — you deal 10% less', team: true,
    apply: p => { p.stats.allyBuff += 0.2; p.stats.allyPenalty += 0.1; }, max: 3 },
  { id: 'freeroll', name: 'Standing Order', rarity: 'uncommon', desc: 'Your first Starbase reroll each visit is free',
    apply: p => { p.stats.freeReroll = true; }, max: 1 },
  { id: 'arc', name: 'Arc Conduit', rarity: 'uncommon', risk: true,
    desc: '25% of hits arc to a second enemy — but -10% damage',
    apply: p => { p.stats.chain += 0.25; p.stats.damage *= 0.9; }, max: 4 },
  { id: 'drone', name: 'Escort Drone', rarity: 'rare', desc: 'An orbiting drone fires with you',
    apply: p => { p.stats.drones += 1; }, max: 3 },
  { id: 'revive', name: 'Tether Beacon', rarity: 'rare', team: true,
    desc: 'Every pilot gains 3 extra seconds of damage immunity after revival',
    apply: (p, g) => { g.reviveGrace += 3 * 60; } },
  { id: 'evasive', name: 'Evasive Maneuvers', rarity: 'rare',
    desc: 'Your wingmen have a 50% chance to avoid damage on hit. Reliquary golems have a 30% chance',
    apply: p => { p.stats.evasive = true; }, max: 1 },
  { id: 'capacitor', name: 'Specialized Capacitor', rarity: 'rare',
    desc: '+1 maximum ability charge. Bulwark gains +1 health per Arc Barrier panel (+3 total)',
    apply: p => {
      if (p.stats.barrier) {
        p.stats.arcBonus++;
        for (const panel of p.arc || []) panel.hp++;
      } else p.stats.maxCharges++;
    } },
  { id: 'house', name: 'On the House', rarity: 'rare',
    desc: 'One random upgrade is free on each Starbase’s initial shelf per copy, up to three',
    apply: p => { p.stats.freeStock++; }, max: 3 },
  { id: 'freerepair', name: 'Dock Rights', rarity: 'rare', desc: 'Hull repairs at the Starbase cost nothing',
    apply: p => { p.stats.freeRepair = true; }, max: 1 },
  { id: 'idlewing', name: 'Muster Beacon', rarity: 'rare', requires: { greed: 1 },
    desc: 'Hold still for 5s to call in a wingman',
    apply: p => { p.stats.idleWing = true; }, max: 1 },
  { id: 'arcchain', name: 'Cascade Coils', rarity: 'rare', requires: { arc: 1 },
    desc: 'Arcs jump to one more enemy',
    apply: p => { p.stats.chainJumps += 1; }, max: 3 },

  // --- the trade-off tier: real upside, real cost -----------------------
  { id: 'glass', name: 'Glass Cannon', rarity: 'rare', risk: true,
    desc: '+50% damage — but -1 max hull',
    apply: p => { p.stats.damage *= 1.5; p.stats.maxHp = Math.max(1, p.stats.maxHp - 1); }, max: 3 },
  { id: 'ablative', name: 'Ablative Mass', rarity: 'rare', risk: true,
    desc: '+2 max hull — but +60% dodge cooldown',
    apply: p => { p.stats.maxHp += 2; p.hp += 2; p.stats.dashCd *= 1.6; }, max: 3 },

  // --- contraband: run-defining, and earned rather than rolled ----------
  { id: 'projector', name: 'Shared Fate', rarity: 'contraband',
    requires: { wingdmg: 1 }, strictRequires: true,
    desc: 'A random wingman takes each hull hit for you, granting 0.75s of immunity. Evasive Maneuvers can save them.',
    apply: p => { p.stats.sharedFate = true; }, max: 1 },
  { id: 'snap', name: 'The Snap', rarity: 'contraband', ship: 'mecha', risk: true,
    desc: 'Hold Q for 1.5s with 3 charges. Half the enemies turn to dust, bosses lose 15% of their health and ' +
      'the rest freeze in shock. It burns out the suit you are wearing.',
    apply: p => { p.stats.snap = true; }, max: 1 },
  { id: 'locksight', name: 'Locksight Array', rarity: 'contraband', risk: true,
    requires: { homing: 2 },
    desc: 'Bullets hunt relentlessly — but your hull is fixed at 1. The Last Light instead loses all core plating and permanently disables one subsystem',
    apply: p => { p.stats.homing = Math.max(p.stats.homing, 0.75); p.stats.maxHp = 1; p.hp = 1; }, max: 1 },
  { id: 'phantom', name: 'Phantom Protocol', rarity: 'contraband',
    requires: { iframe: 2 },
    desc: '20% chance on kill to phase out — untouchable for 1.6s',
    apply: p => { p.stats.phantom += 0.2; }, max: 3 },
  { id: 'slowrounds', name: 'Grav-Anchor Warheads', rarity: 'contraband', risk: true,
    requires: { stun: 1 },
    desc: 'Hits leave enemies crawling — but -30% bullet size',
    apply: p => { p.stats.slow += 1; p.stats.bulletSize *= 0.7; }, max: 1 },
  { id: 'megaphone', name: 'Taunting Megaphone', rarity: 'contraband', risk: true,
    desc: 'All enemy bullets in front of your ship curve toward you',
    apply: p => { p.stats.megaphone = true; }, max: 1 },
  { id: 'overdrive', name: 'Redline Injectors', rarity: 'contraband', risk: true,
    desc: 'Double speed and -20% dodge cooldown — but you deal 20% less damage',
    apply: p => {
      p.stats.speed *= 2; p.stats.dashCd *= 0.8; p.stats.damage *= 0.8;
    }, max: 1 },
  { id: 'tithe', name: 'Blood Tithe', rarity: 'contraband', risk: true,
    desc: '+3 max hull for you — every crewmate loses 1 of theirs',
    apply: (p, g) => {
      p.stats.maxHp += 3; p.hp += 3;
      if (g?.titheHull) g.titheHull(p);
    }, max: 1 },
  { id: 'reaper', name: "Reaper's Due", rarity: 'contraband',
    desc: '5% chance to mend 1 hull on a kill',
    apply: p => { p.stats.lifesteal += 0.05; }, max: 3 },
  { id: 'redshift', name: 'Redshift Coils', rarity: 'contraband', risk: true,
    requires: { speed1: 1 },
    desc: 'Fly untouched and you wind up to +75% speed and -50% dodge cooldown over 20s — one hit and it all goes',
    apply: p => { p.stats.ramp = 1; }, max: 1 },
  { id: 'gutted', name: 'Gutted Reactor', rarity: 'contraband', risk: true,
    desc: 'Triple fire rate — but the ability core is ripped out and never fires again',
    apply: p => { p.stats.fireRate *= 3; p.stats.noAbility = true; }, max: 1 },
];

/**
 * How often each tier should turn up. The tier is rolled *first* and an
 * upgrade is then drawn uniformly from it, so these odds hold no matter how
 * many upgrades of each rarity happen to exist.
 */
// Contraband is another quarter rarer again — that 0.5% goes to uncommon, so
// the four still sum to exactly 1 and common is untouched.
// What each extra Split Barrel barrel costs every shot.
export const SPLIT_TAX = 0.65;

export const RARITY_ODDS = { common: 0.70, uncommon: 0.215, rare: 0.07, contraband: 0.015 };

// Per-card odds that a rare requisition smuggles in contraband instead. Across
// a three-card payout that works out at roughly two in five.
export const CONTRABAND_REQUISITION = 0.15;

/**
 * Luck scales every tier above common by exactly its own share: +10% luck is
 * +10% relative, so a 21% uncommon becomes 23.1%, not "a bit more". Common
 * absorbs the whole difference, which keeps the four odds summing to 1 and
 * means no normalisation step can quietly distort the ratios afterwards.
 */
const MAX_LUCK = 1.0;

export function rarityWeights(luck = 0) {
  const l = Math.max(0, Math.min(MAX_LUCK, luck));
  const w = {};
  let upper = 0;
  for (const r of RARITIES) {
    if (r === 'common') continue;
    w[r] = RARITY_ODDS[r] * (1 + l);
    upper += w[r];
  }
  w.common = Math.max(0, 1 - upper);
  return w;
}

/** Has this pilot met an upgrade's build-path prerequisites? */
export function meetsRequirements(u, player) {
  if (!u.requires) return true;
  const taken = player.upgradeCounts || {};
  return Object.entries(u.requires).every(([id, n]) =>
    (taken[id] || 0) + (player.mecha?.kit.filter(k => k === id).length || 0) >= n);
}

/**
 * Draw `n` distinct upgrade offers for a player, respecting caps and
 * prerequisites. Pass `{ rarity: 'rare' }` to stock a contract payout.
 */
export function rollOffers(player, n = 3, rng = Math.random,
  { rarity, commonOnly = false, contraband = 0, players = [player], exclude } = {}) {
  // A hull's own refits, and never one whose ability has been ripped out.
  const fits = (u, p) => !u.ship || (p.shipId === u.ship && !p.stats?.noAbility);
  const capOk = (u, p) => !exclude?.has(u.id) && fits(u, p) &&
    (!u.max || ((p.upgradeCounts || {})[u.id] || 0) < u.max);
  const available = UPGRADES.filter(u =>
    (!commonOnly || u.rarity === 'common') &&
    players.every(p => capOk(u, p) && meetsRequirements(u, p)));

  // A requisition stocks its tier or better — unless there isn't enough of it.
  // `true` is accepted as a legacy spelling of 'rare': an unrecognised value
  // would otherwise fall through and quietly stock commons on a payout shelf.
  const tier = rarity === true ? 'rare' : rarity;
  let pool = available;
  if (tier) {
    const floor = RARITIES.indexOf(tier);
    if (floor < 1) throw new Error(`rollOffers: unknown rarity floor "${tier}"`);
    const top = available.filter(u => RARITIES.indexOf(u.rarity) >= floor);
    if (top.length >= n) pool = top;
  }

  // Smuggled contraband can skip ordinary build paths. Shared Fate
  // always requires Escort Doctrine, including on a shared requisition.
  const blackMarket = !commonOnly && contraband > 0
    ? UPGRADES.filter(u => u.rarity === 'contraband' &&
      players.every(p => capOk(u, p) && (!u.strictRequires || meetsRequirements(u, p))))
    : [];

  const weights = rarityWeights(player.stats?.luck || 0);
  const used = new Set();
  const offers = [];

  for (let slot = 0; slot < n; slot++) {
    if (blackMarket.length && rng() < contraband) {
      const open = blackMarket.filter(u => !used.has(u.id));
      if (open.length) {
        const u = open[Math.min(open.length - 1, (rng() * open.length) | 0)];
        used.add(u.id);
        offers.push(u);
        continue;
      }
    }
    const buckets = {};
    for (const u of pool) {
      if (used.has(u.id)) continue;
      (buckets[u.rarity] ||= []).push(u);
    }
    const tiers = RARITIES.filter(r => buckets[r]?.length);
    if (!tiers.length) break;

    const total = tiers.reduce((s, t) => s + weights[t], 0);
    let r = rng() * total;
    let tier = tiers[tiers.length - 1];
    for (const t of tiers) { r -= weights[t]; if (r <= 0) { tier = t; break; } }

    const bucket = buckets[tier];
    const u = bucket[Math.min(bucket.length - 1, (rng() * bucket.length) | 0)];
    used.add(u.id);
    offers.push(u);
  }

  return offers.map(u => ({
    id: u.id, name: u.name, desc: u.desc, rarity: u.rarity,
    team: !!u.team, risk: !!u.risk,
  }));
}

export function getUpgrade(id) {
  return UPGRADES.find(u => u.id === id);
}
