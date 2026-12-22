// ---------------------------------------------------------------------------
// The Starbase: a between-boss interlude where the crew spends the cores they
// pulled out of the last five sectors. Stock is random and limited, so no two
// visits offer the same thing.
// ---------------------------------------------------------------------------
import { rollOffers, getUpgrade } from './upgrades.js';
import { publicView, getContract } from './contracts.js';
import { abilityFor, MAX_CHARGES } from './ships.js';
import { FINAL_SECTOR } from './constants.js';
import { hiredCount, hullCount } from './mecha.js';
import { priceFor, canCurse } from './curses.js';

// Shelf prices climb hard with depth. Cores earned per sector grow the same
// way, so a late-run shelf should cost a late-run wallet — early sectors used
// to leave the crew able to buy out the whole shop after the first boss.
// Reaching a Starbase is meant to feel like a reward, so prices climb gently
// with depth rather than keeping pace with the whole curve.
const RARITY_PRICE = { common: 110, uncommon: 200, rare: 340, contraband: 560 };
const PRICE_PER_SECTOR = 0.14;

export const MAX_WINGMEN = 2;

export const SERVICES = {
  repair: { id: 'repair', name: 'Repair Services', desc: 'Restore 1 of your own hull points', base: 35 },
  invest: {
    id: 'invest', name: 'Invest in Starcoin', base: 0,
    desc: 'Cashes out at the next Starbase for anywhere from half to double',
  },
  life: { id: 'life', name: 'Cloned Pilot', desc: '+1 crew life (shared)', base: 260 },
  wingman: {
    id: 'wingman', name: 'Hire Wingman', base: 75,
    desc: 'An escort flies your wing and fires with you — until it takes a hit',
  },
  charge: {
    // was 210, which lost every time against an upgrade or a wingman
    id: 'charge', name: 'Ability Charge', base: 80,
    desc: 'One more use of your hull\'s signature move',
  },
  reroll: { id: 'reroll', name: 'Requisition Reroll', desc: 'Restock the shelves', base: 67.5 },
  tip: {
    id: 'tip', name: 'Tip the Server', base: 35,
    desc: 'Buy the crew a round — +2% luck for the rest of the run',
  },
};

/** What one tip is worth. Luck itself is capped, so this cannot run away. */
export const TIP_LUCK = 0.02;

/**
 * A position costs whatever a contraband upgrade costs at this depth — a real
 * decision against the shelf. It is priced off the same curve on the way out,
 * so a later cash-out is worth more before the multiplier is even rolled.
 */
export function investCost(level) {
  return upgradePrice('contraband', level);
}

/** Half your money back, or double it. */
export const INVEST_MIN = 0.5;
export const INVEST_MAX = 2.0;

export function upgradePrice(rarity, level) {
  return Math.round((RARITY_PRICE[rarity] || 150) * (1 + level * PRICE_PER_SECTOR));
}

/**
 * Repairs, wingmen and ability charges are flat — buying one shouldn't make
 * the next one worse. Only crew lives and rerolls escalate, since those are
 * the two a crew would otherwise buy indefinitely.
 */
export function servicePrice(id, level, timesBought = 0) {
  const s = SERVICES[id];
  if (!s) return Infinity;
  if (id === 'life') return Math.round(s.base * Math.pow(1.45, timesBought) * (1 + level * 0.06));
  if (id === 'reroll') return Math.round(s.base * Math.pow(1.7, timesBought) * (1 + level * 0.04));
  if (id === 'wingman') return Math.round(s.base * (1 + level * 0.03));
  if (id === 'charge') return Math.round(s.base * (1 + level * 0.07));
  // the tab resets every visit, but within one shore leave each round costs
  // 75% more than the last, so a rich crew can't drink to the luck ceiling
  if (id === 'tip') return Math.round(s.base * Math.pow(1.75, timesBought) * (1 + level * 0.04));
  return Math.round(s.base * (1 + level * 0.05));
}

/** Roll one pilot's personal shelf. `slots` grows with the Trade Licence unlock. */
export function rollStock(player, level, rng, slots = 3, rarity, { initial = false, exclude } = {}) {
  const stock = rollOffers(player, slots, rng, { rarity, exclude }).map(o => ({
    ...o,
    kind: 'upgrade',
    cost: upgradePrice(o.rarity, level),
  }));
  if (initial && player.stats.freeStock) {
    const pool = stock.slice();
    for (let i = 0; i < player.stats.freeStock && pool.length; i++) {
      const index = Math.min(pool.length - 1, Math.floor(rng() * pool.length));
      pool.splice(index, 1)[0].cost = 0;
    }
  }
  return stock;
}

/** Munitions Locker discounts only the charge bought by its owner. */
export function chargePrice(player, level) {
  const price = servicePrice('charge', level);
  return player.meta?.m_charge ? Math.round(price / 2) : price;
}

/**
 * Why this pilot cannot buy a charge, or null if they can.
 *
 * The shop and the till both call this, so the greyed-out card and the refused
 * purchase can never disagree about the reason — and both can say what it is.
 * Two sorts of pilot have no use for charges at all: a Bulwark holds its
 * barrier rather than spending it, and a gutted reactor has nothing left to
 * spend one on.
 */
export function chargeBlocked(player) {
  if (player.stats?.noAbility) return 'reactor gutted — no core to charge';
  if (abilityFor(player.shipId)?.hold) return 'held, not charged — nothing to load';
  const cap = player.stats?.maxCharges ?? MAX_CHARGES;
  if (player.charges >= cap) return `${player.charges}/${cap} loaded — full`;
  return null;
}

export function stockFor(game, player) {
  const wings = hiredCount(player);
  const state = {
    cores: player.cores,
    level: game.level,
    medals: game.medals,
    hull: hullCount(player),
    // A destroyed Last Light subsystem removes its point from the live maximum,
    // but the dock still shows (and can repair toward) the complete flagship.
    maxHull: player.stats.maxHp + (player.ll?.lost.length || 0),
    lives: game.lives,
    wingmen: wings,
    maxWingmen: MAX_WINGMEN,
    charges: player.charges,
    maxCharges: player.stats.maxCharges,
    ability: abilityFor(player.shipId) || null,
    coopetition: !!game.coopetition,
    turn: null,
    order: [],
    locked: false,
    ready: !!player.sbReady,
    countdown: !!game.sbCountdown,
    bought: player.sbBought || [],
    stock: player.sbStock || [],
    services: [
      {
        ...SERVICES.repair,
        cost: player.stats.freeRepair ? 0 : servicePrice('repair', game.level),
        note: player.stats.freeRepair ? 'dock rights — free' : undefined,
        disabled: hullCount(player) >= player.stats.maxHp && !(player.ll?.lost.length),
        ...(player.mecha ? { desc: 'Rebuild one destroyed suit' } : {}),
      },
      {
        ...SERVICES.invest,
        desc: `Cashes out at the next Starbase for ${INVEST_MIN}× to ${game.starcoinMax}× its price there`,
        cost: investCost(game.level),
        // nothing to cash out into after the last shore leave, and the crew
        // each pilot holds one position at a time
        disabled: player.invested > 0 || game.level + 1 >= FINAL_SECTOR,
        note: player.invested > 0 ? 'position already open'
          : game.level + 1 >= FINAL_SECTOR ? 'no Starbase left to cash out at'
            : undefined,
      },
      { ...SERVICES.life, cost: servicePrice('life', game.level, game.livesBought), disabled: false },
      (() => {
        const why = chargeBlocked(player);
        return {
          ...SERVICES.charge,
          name: `${abilityFor(player.shipId)?.name || 'Ability'} Charge`,
          desc: abilityFor(player.shipId)?.desc || SERVICES.charge.desc,
          cost: chargePrice(player, game.level),
          note: why || `${player.charges}/${player.stats.maxCharges} loaded` +
            (player.meta?.m_charge ? ' · 50% off' : ''),
          disabled: !!why,
        };
      })(),
      {
        ...SERVICES.wingman,
        cost: servicePrice('wingman', game.level, player.wingBought || 0),
        disabled: wings >= MAX_WINGMEN,
        note: `${wings}/${MAX_WINGMEN} flying`,
      },
      {
        ...SERVICES.tip,
        cost: servicePrice('tip', game.level, player.sbTips || 0),
        note: `your luck: ${Math.round((player.stats.luck || 0) * 100)}%`,
        disabled: false,
      },
    ],
    // the reroll acts on the shelf above it, not on your ship, so it lives up
    // there beside the shelves rather than in the services board
    reroll: {
      ...SERVICES.reroll,
      cost: player.sbFreeRerolls > 0 ? 0 : servicePrice('reroll', game.level, player.sbRerolls || 0),
      free: player.sbFreeRerolls > 0,
    },
    payout: player.sbPayout || null,
    contract: game.contractState(),
    contractOffers: (game.contractOffers || []).map(c => c.curse
      ? { ...c, disabled: !canCurse(player, c.curse) } : c),
  };
  if (player.upgradeCounts.tax) {
    state.stock = state.stock.map(item => ({ ...item, cost: priceFor(player, item.cost) }));
    for (const item of [...state.services, state.reroll]) item.cost = priceFor(player, item.cost);
  }
  return state;
}

export { getUpgrade };
