// ---------------------------------------------------------------------------
// Achievements. Purely cosmetic — they unlock nothing and cost nothing, they
// are just a record of what a callsign has done.
//
// Most of them are **crew-wide**: the Covenant shares lives and scrap, so it
// shares credit too. Awards tied to one pilot's permanent profile (their
// collection and secret hull unlocks) are explicitly marked personal.
// ---------------------------------------------------------------------------

export const ACHIEVEMENTS = [
  { id: 'warden', name: 'Jailbreak', desc: 'Fell the Warden' },
  { id: 'preator', name: 'Past the Guard', desc: 'Fell the Praetor' },
  { id: 'vizier', name: 'No More Mirrors', desc: 'Fell the Viziers' },
  { id: 'emperor', name: 'Regicide', desc: 'Fell the Emperor' },
  {
    id: 'hardwon', name: 'The Long Way Round',
    desc: 'Finish the run on Hard',
  },
  {
    id: 'together', name: 'Covenant Kept',
    desc: 'Finish the run with at least one crewmate flying beside you',
  },
  {
    id: 'speculator', name: 'Diversified',
    desc: 'Open three Starcoin positions in a single run',
  },
  {
    id: 'generous', name: 'Round for the House',
    desc: 'Tip the server twelve times in a single run',
  },
  {
    id: 'collector', name: 'Nothing Left to Buy',
    desc: 'Own every permanent unlock in the hangar',
    personal: true,
  },
  {
    id: 'throne_race', name: 'First to the Throne',
    desc: 'Win a Throne Race',
  },
  {
    id: 'reliquary_unlocked', name: 'Memento Mori',
    desc: 'Unlock the Reliquary',
    personal: true,
  },
  {
    id: 'lastlight_unlocked', name: 'Piercing Oblivion',
    desc: 'Unlock The Last Light',
    personal: true,
  },
  {
    id: 'mecha_unlocked', name: '2999',
    desc: 'Unlock Mecha-Man',
    personal: true,
  },
  {
    id: 'smuggler', name: 'Smuggler',
    desc: 'Have one pilot equip three Contraband upgrades in a single run',
  },
  {
    id: 'rude', name: 'Rude',
    desc: 'Win a run without anyone on the crew tipping the bartender',
  },
];

export const ACHIEVEMENT_IDS = ACHIEVEMENTS.map(a => a.id);

export function achievementById(id) {
  return ACHIEVEMENTS.find(a => a.id === id) || null;
}

/** Trim a stored list down to ids that still exist, with no duplicates. */
export function sanitiseAchievements(list) {
  const known = new Set(ACHIEVEMENT_IDS);
  return [...new Set((Array.isArray(list) ? list : []).filter(id => known.has(id)))];
}
