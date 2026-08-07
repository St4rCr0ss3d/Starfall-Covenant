// ---------------------------------------------------------------------------
// Achievements. Purely cosmetic — they unlock nothing and cost nothing, they
// are just a record of what a callsign has done.
//
// Almost all of them are **crew-wide**: the Covenant shares lives and scrap, so
// it shares credit too. If anyone lands the killing blow on the Emperor, every
// pilot in the room gets it. The one exception is `collector`, which is about a
// single profile's own shelf and cannot be earned on someone else's back.
// ---------------------------------------------------------------------------

export const ACHIEVEMENTS = [
  { id: 'warden', name: 'Jailbreak', desc: 'Fell the Warden' },
  { id: 'preator', name: 'Past the Guard', desc: 'Fell the Preator' },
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
