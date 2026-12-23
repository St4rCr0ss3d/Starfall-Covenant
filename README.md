# ★ STARFALL COVENANT

An online multiplayer, level-based **roguelite co-op arcade shooter** in the spirit of Galaga.
Fly 26 sectors, draft upgrades between waves and share a pool of lives with your crew.
Standard and Coopetition support up to four pilots. Throne Race supports up to six
across two crews. The game runs with Node and a browser.

---

## Run it

Double-click **`START-GAME.bat`** (Windows) or run **`./start-game.sh`** (Linux / macOS —
`chmod +x start-game.sh` the first time). Either way it checks for Node, opens a browser and
starts the server. From a terminal, the long way round:

```
node server/index.js
```

Set `PORT` to move it: `PORT=8080 ./start-game.sh`.

On **Zorin / Ubuntu**, the Node in apt is often older than 18 — the launcher will tell you and
print the NodeSource one-liner. If you have ufw enabled, `sudo ufw allow 3000/tcp` before anyone
else on the wifi can reach you.

Then open **http://localhost:3000**.

The console prints a `http://192.168.x.x:3000` address — anyone on the same wifi can use that.
To play with people elsewhere, run `npx localtunnel --port 3000` and share the URL it prints.

On **Render**, use `node server/index.js` as the start command. Permanent medals, awards and
hangar unlocks are mirrored into a two-year cookie in each pilot's browser, so they survive a
free instance sleeping or being rebuilt even though Render's local filesystem does not. The
same browser can change callsigns without changing profiles; clearing its cookies starts fresh.

Requires Node 18+. There are no dependencies to install: the WebSocket layer is vendored
in `server/ws.js`.

---

## How to play

| Key | Action |
| --- | --- |
| `WASD` / arrows | fly |
| `Space` (hold) | fire |
| `Shift` | dash / blink / Tactical Jump / carrier field — a weapon if you draft Ram Prow |
| `Q` | your ship's ability (spends a charge) |
| `E` | Mecha-Man deploys one suit on tap and recalls one every 0.4 seconds on hold |
| `1` – `4` | pick an upgrade during a draft |
| `Esc` | menu: volume, settings, crew code, leave the run. Pauses the game when you fly alone |
| `M` | show / hide the audio bar |
| `F` | show / hide the performance readout |

**Mouse.** Turn on *Mouse steering* in Settings or the `Esc` menu. The ship flies toward the
cursor, left button fires, right dashes, middle uses your ability. A movement key takes over
until the mouse next moves.

**Gamepad.** The stick flies, `A` or the right trigger fires, `B` or the left bumper dashes, `X`
or the right bumper uses your ability, `Y` works the suits and `Start` opens the menu. The same
stick and `A` work the menus, drafts and shop.

**Touch.** Put a thumb anywhere on the field and a joystick appears under it. A short push is
full speed, and the ship fires for as long as you hold it; rest in the middle to fire while
standing still. Dash and Ability sit at the bottom right. Mecha-Man’s Suit button sits
above Dash. Tap it to deploy or hold it to recall suits.

No way of flying is faster than another: the server turns them all into the same heading and
moves the ship at its own speed.

**Reduce shaking and flashing** in Settings turns off screen shake and full-screen flashes. It
starts on if your system asks for reduced motion.

If your link drops, or you refresh the page, the game rejoins your crew by itself. Your seat is
held for three minutes.

One player clicks **CREATE CREW** and shares the 4-letter code. Everyone else types it into
**JOIN**. The host launches.

### The run loop

1. **Clear a sector.** Enemies swoop in on arcs, lock into a swaying formation, then peel off
   to dive at whoever is closest — unless the sector turns out to be an **ambush**, see below.
2. **Draft.** Under Standard crew rules, every pilot independently picks 1 of 3 upgrades.
   Green-bordered cards are *crew* upgrades — they benefit everybody.
3. **Fight a boss** every fifth sector, then **dock at a Starbase** to spend your scrap.
4. **Repeat**, harder, until the Emperor falls on sector 26.

### The bosses

| Sector | Boss | What makes it different |
| --- | --- | --- |
| 5, 10 | **The Warden** | Three phases of radial bursts, aimed shotguns, spiral sweeps and minion summons. At sector 10 it also **raises a ring of bodyguards** around itself — they physically block your fire and blunt what gets through. Breaking the ring buys the crew a long open window (about 20 seconds, shortening as it takes damage) before it can raise another. |
| 15, 20 | **The Praetor** | Arrives flanked by **Praetorians** — heavy elite guards. The Praetor itself is *completely immune* until every guard is dead. A proper bullet-hell fight: multi-rank walls that stack a maze of gaps, **pincer** fire converging from both flanks, and **fragmenting shells** that throw a ring of bullets across the arena on impact. Once the guard falls it enrages, speeds up, and starts ramming. Sector 20 brings four guards instead of two. |
| 25 | **The Viziers** | **Two of them, at once.** Neither fights straight: they split into **decoys** identical to the real thing, **cloak** and reappear elsewhere, seed **proximity mines**, and cast **sabotage rings** — a circle of bolts pinned around a pilot that sweeps like a saw for a beat and then looses inward at wherever that pilot has got to. They deal no damage but knock a system offline: jammed weapons, scrambled steering or fouled engines. Thrown straight they were the easiest thing in the fight to sidestep, and a Vizier that rolled them three times running was giving you ten seconds off. Now you cannot dodge by standing still, you cannot dodge by running straight, and anyone else caught inside the ring has to leave *through* it. They pool one health bar, and the encounter still pays a single medal. |
| 26 | **The Emperor** | Starts with the Warden's kit and gains another boss's arsenal at every phase break. Empty its health bar and it does not die — it **ascends**, refilling into a second, harder stage that runs every kit at once, hits roughly twice as hard, and folds **raider ambush packs** into the throne room while you fight. Throughout, it fires **Starfall** on a clock of its own: a long, unmistakable tell, then three or more walls of fire from the throne, each a full ring with a single gap that moves between waves. It runs *beside* the kit rotation rather than inside it — the throne inherits three arsenals, so it can honestly roll three harmless sabotage volleys in a row, and a final boss should never get a quiet minute by accident. |

### Anomaly sectors

Starting in sector 3, roughly **one eligible sector in eight** is replaced by one of five seeded
anomalies. They never replace bosses or combine with an ambush. A pinned alert remains on screen
for the entire sector. Both Throne Race crews share that roll. Contracts and sabotage
can add hazards to otherwise quiet sectors for just one crew.

- **Blackout** restricts the view to a visibility bubble around your own ship.
- **Ace Squadron** replaces the normal formation with a smaller flight made entirely of Elites.
- **Captured Convoy** opens on an armed escort before a coordinated ambush wave of captive-bearing
  Tanks sweeps in from the edge. Destroying a carrier before it escapes frees its wingman through
  the normal rescue system.
- **Bounty Sector** reinforces and marks one target. Destroy it to bank the displayed core bounty
  directly for the crew.
- **Supernova** begins at 110 seconds, then loses 20 seconds for every pilot in the crew: 90
  seconds solo, 70 with two pilots, 50 with three, and 30 in a full lobby. When it reaches zero
  the star destroys every enemy
  without salvage and kills every active pilot, ignoring shields, phasing and damage immunity.
  Those deaths still consume shared crew lives normally.

### Ambushes

Roughly **one sector in eight** turns out to be an ambush instead of a formation fight — it's
rolled, not scheduled, so you never know until the banner reads **AMBUSH INCOMING!** over a red
alarm klaxon and a flashing screen border.

Raiders pour in from the four corners in packs of four to seven, strafe across the field firing,
pick a pilot and make a **ramming pass**, then break for the nearest edge and are gone. Every
wave is a **single hull type** flying a shared waypoint, so it arrives as a recognisable
formation rather than a mixed rabble. A fresh wave comes in every two seconds or so, meaning
three or four packs are usually on screen at once — expect around twenty raiders in the air at
the peak, and a sector that's over in half a minute.

Anything that gets away is *gone* — no score, no salvage — so the whole sector is a race to put
them down before they clear the frame. Each arrival is telegraphed by a chevron flashing on the
edge they're coming through, and the HUD shows how many are still inbound so you know how much
longer you have to hold. The sector only ends when the last wave has come *and* gone.

They're the same enemies you know, so everything still works on them: they can be frozen,
burned, stunned, blocked by an Arc Barrier or marked by a Lancer mid-flight.

### The enemies

The first few sectors are deliberately plain — grunts and weavers only. Tanks arrive around
sector 5, support ships from 6, artillery and elites from 10–11, so the wave composition tells
you roughly how deep you are.

Formations top out at **four rows of ten on Easy** and **five rows of ten on Normal and Hard**.
Reinforcements and summons share that limit. On Easy and Normal, eligible grunts,
weavers and splitters have a 28% chance of
promotion from sector 11, 50% from sector 16 and 72% from sector 21.

Beyond the grunts, weavers, shooters, tanks and elites:

- **Warders** sit at the back and project a field over everything nearby — enemies inside it
  take less than half damage. Kill the Warder first; it's the reason the wave won't die.
- **Cantors** buff their neighbours instead, making them fire dramatically faster and dive more
  often. A Cantor turns a lazy formation into a meat grinder.
- **Tanks** occasionally fly with a **captured escort** in tow, tethered alongside and labelled.
  Kill the Tank and the prisoner joins your wing for free — or a crewmate's, if your own wing is
  already full. About one Tank in eleven is carrying one, so it's worth checking before you
  pick a target.
- **Splitters** arrive in sectors 3–4: light formation hulls that break into up to two weak Minions
  when destroyed, space permitting. The children count as kills but carry no additional salvage.
- **Repeaters** start replacing Shooters in sector 12. They have 5 base HP and fire twice
  along the same heading, 0.18 seconds apart. Moving out of the first shot's path helps
  you dodge the second. As the run progresses, more Shooter slots go to Repeaters,
  Tanks, Cantors, Bastions and back-row Mine Layers.
- **Bastions** appear from sector 11 and lob **artillery shells** at the ground you are standing
  on *right now*. The shell paints a marked circle where it will land, tightens the reticle as
  it falls, and then detonates in a blast radius for two hull — catching wingmen and anyone
  else standing in it. It never tracks you, so the counter is simply to walk out of the circle.
  The Praetor and the Emperor use the same shells.
- **Maulers** appear from sector 16. These armored divers have 18 base HP.
  They carry no guns and attack by ramming. Sidestep their dives to keep firing at the back row.
- **Mine Layers** join the back row from sector 18. They can maintain at most two mines at once.
  A mine guides toward a pilot, loses acceleration as it closes, and brakes harder with age
  until it locks in place nearby. Touching a mine detonates it for 2 damage. If its fuse
  expires first, it fires ten rounds in a circle. Vizier mines have a shorter fuse.
- **Sorcerers** have 12 base HP. In sectors 21–24 a 28% roll adds one, with a one-in-four
  chance of a second. Their paired violet orbs travel 23% faster than standard enemy
  rounds and jam weapons for 1.5 seconds on contact.
  A second hit refreshes the jam. Neither the orbs nor the Sorcerers deal collision damage.
  Only Throne Race sabotage brings them to boss fights. It adds an ambush every
  sector, including bosses. Each ambush sends one Sorcerer in sectors 1–5, two in
  6–10, three in 11–15, four in 16–20 and five in 21–26.

### The cockpit

While you're flying, the letterboxed space either side of the play field becomes your cockpit.
Nothing is drawn over the action any more.

**Left — where you are and what you can do.** A vertical **sector chart** runs from START at the
bottom to THRONE at the top, with every boss marked by name and your current position ringed;
the track behind you lights up as you go. Captions that would collide get pushed apart and tied
back to their marker with a leader line, so the Vizier and the Emperor stay legible even though
they sit one sector apart. Below it sits your ship's ability and its remaining
**charges** as filled diamonds, then a **crew board** ranking every pilot by kills — your own
row highlighted, downed crewmates struck through.

Under those, a **proximity scope** sweeps 360° around your ship. Contacts light as the sweep
crosses them and fade behind it, so the picture reads like a real radar rather than a static
dot map: bosses are large magenta rings, support ships cyan, anything currently diving at the
crew amber, everything else red. Threats beyond scope range tick the rim so you know they are
out there, and the corner reads the live contact count — or **SCOPE CLEAR** when the sector is
empty.

At the bottom, a **flight stick** mirrors your own hands: it tilts as you steer, the trigger
lamp lights when you fire, and the **boost gauge** beside it fills as your dash recharges,
counting down the remaining seconds and then pulsing green the moment it is ready. Both read
your keys and your ship state directly rather than the network, so they move the instant you
do.

**Right — your ship and your run.** A large **hull portrait** of the ship you're actually flying.
It takes visible battle damage as you lose hull — fixed blotches scorch amber and then flicker
red, clipped to the hull outline so the scarring never spills off the ship — and the whole hull
changes colour with your condition: your own livery when healthy, **amber and DAMAGED** when
you're low, **red and CRITICAL** on your last hull point, and a dead, static-broken
**SIGNAL LOST** when you go down. Under it, hull pips and shield rings, then crew lives (drawn
as little ships — every five collapsing into a golden winged marker), cores, medals, kills and
score, the **contract slot**, and every **refit**
you've drafted this run — stacked with counts and coloured by rarity.

The panels are sized to swallow exactly the letterboxing the play field would otherwise leave,
so the action sits flush against both HUDs. They only appear when the window is wide enough to
spare the room; on narrower screens the old on-canvas readout comes back automatically. They also **stand down at the Starbase and in
the menus**, so the moment you're out of the cockpit the art behind is unobstructed.

### Dying

Deaths spend from a **shared crew life pool**. Run out and further deaths leave you *grounded*
for the rest of the sector — you rejoin at 1 hull when the crew clears it. If the entire crew
is grounded at the same moment, the run ends.

### The Starbase

After every boss the crew docks. Each pilot gets their **own randomly stocked shelf** of
upgrades and their **own core wallet**. In Standard, any core collected is copied to every
pilot's wallet; spending remains personal, so four pilots can shop at once without racing over
one balance. You can also repair hull, buy the crew an extra life
(the price climbs each time), hire a **wingman**, buy an **ability charge**, or pay to restock
your shelf. Undock when everyone's ready.

Repairs, wingmen and ability charges are **flat-priced** — stocking up never makes the next one
worse. Only crew lives and rerolls escalate, since those are the two a crew would otherwise buy
without limit. At the first Starbase (sector 5), a wingman costs **86 cores** and the first
paid reroll costs **81 cores**. On the House marks up to three random upgrades **FREE** on
your opening shelf. Claim them before rerolling, even if the reroll itself is free.

**Starcoin** is the bar's other vice. Each pilot may hold one personal position. It costs whatever a contraband upgrade costs at
that depth — a real decision against the shelf — and settles the instant the crew docks at the
*next* Starbase, paying **that** Starbase's price multiplied by a roll between **×0.5 and ×2.0**.
**To The Moon!** raises that ceiling to **×6.0** for everyone, including open positions.
Because the price climbs with depth, simply surviving to the next shore leave is worth something
before the dice are thrown; the roll can still halve you. One position at a time, and the button
is closed off at the final Starbase, since there is nowhere left to cash out. A banner announces
the result on arrival — green if it paid, red if it did not — and nothing at all if the crew
never invested.

Tucked at the bottom of the bar is **Tip the Server** — 35 cores for **+2% luck** for the rest of
the run, which nudges every future draft and shelf toward the rarer end. It is the only luck you
can simply buy. Each round costs **75% more than the last**, but the tab is settled between
visits: every Starbase opens at the base price again. So a couple of rounds a night is cheap and
drinking the bar dry is not. The luck is personal — it buys odds for the pilot who paid, not the
whole crew.

There is **no clock until somebody undocks**. Shore leave lasts as long as the crew wants it to,
so you can compare shelves and argue about the wallet without being shoved into the next sector.
The moment one pilot hits UNDOCK a 45-second countdown starts for everyone; if they change their
mind and stand down, the clock goes away again.

Drop an image into **`misc media/`** with `Starbase` in its filename and it becomes the bar's
backdrop, dimmed and scanlined behind the shop.

Shelf prices scale only gently with depth — a common runs about 120 cores at sector 1 and 350 by
sector 20 — because reaching a Starbase is supposed to feel like a reward.

**Wingmen** are the Galaga trick: an escort ship that flies off your wingtip, mirrors your
movement, and fires whenever you fire (at 60% of your damage). It also has exactly one job
beyond that — it **soaks a single hit** meant for you, bullet or body, and is gone. Two per
pilot, they carry across sectors, and they go down with you if you die. Escorts are their own
entity type rather than a player special case, which is the groundwork the Vanguard carrier's
fighters will build on.

Crucially, **they dodge with you**. A dash snaps the formation rigid so escorts cross the field
alongside your ship instead of drifting through the shot you just avoided, and it phases them
for 0.55s — more than twice your own dash window, and long enough to cover the coast out of it.
They also arrive phased when hired and get a grace window at the start of every sector, so a
wingman bought at the Starbase isn't shot off your wing in the opening seconds of the next one.

**Contracts** give the crew one choice from the board per visit. Regular jobs track
everyone's actions. Each regular card also previews an
encounter modifier for the **next five sectors**, including the next boss. The modifier lasts
for the whole chapter even if the job succeeds or fails early. Routes can bring more captive
Tanks, Supernovas, Blackouts or ambushes; trade a smaller formation for more Elites; add a
Praetorian patrol to non-ambush sectors; alter enemy hull and core drops; or replace Grunts
with Splitters while removing artillery. Some objectives are judged on the next sector,
others run until the next boss. A successful job still pays its requisition, cores or medal;
the HUD keeps the **FULFILLED** or **FAILED** card and the active modifier visible until the
next Starbase, where both reset for a fresh choice. The final Regicide card covers only the
Emperor sector and adds 10% Emperor hull.

**Curse contracts** pay every pilot immediately. Only the pilot who signs takes the
permanent red curse. Signing uses the crew's contract for that visit. These deals
can appear in any game mode before the final Starbase.

| Deal | Cores per pilot | Curse for the signer |
| --- | ---: | --- |
| Open Channel | 850 | Taunting Megaphone |
| Cut Corners | 700 | Cheap Fuel |
| Ceasefire | 900 | Empathy |
| Downsizing | 900 | Small Arms |

### Two currencies

- **Cores** are scrap. You pull them out of wrecks, you spend them at the Starbase, and they
  are **gone when the run ends**.
- **Medals** are what you keep — exactly **one per boss felled**, saved to your browser profile.
  Spend them in the **Hangar** on permanent unlocks and on the extra ships.

### The ships

Every hull has its own silhouette, its own feel, and **one signature ability**. You launch with
one charge loaded and buy more at the Starbase, up to three plus any extra slots from
**Specialized Capacitor**. Hired wingmen fly a
distinct escort hull of their own.

| Ship | Character | Ability |
| --- | --- | --- |
| **Scout** | A needle. One of the fastest and frailest, and it phases out for **1.75 seconds** whenever it is clipped — Ghost Protocol as standard, which is what makes three hull points survivable. Pays for it with a little raw damage. Does not dash — it **rift jumps**, and every jump leaves a door the whole crew can follow it through. | **Stasis Wash** — freezes every hostile on screen for 6 seconds (bosses stall for 3) |
| **Bulwark** | The crew's wall. A slab with heavy shoulders and heavy slugs, and a barrier it holds up for as long as the panels last. | **Arc Barrier** — *held*, not spent. Three panels with their own hull, covering anyone behind them |
| **Lancer** | Rail shots gain damage with distance and consecutive hits. Firing slows the ship to 60% speed. | **Marked for Death** — for 10 seconds, mark targets for the crew and spread the mark with homing fragments. |
| **Weaver** | One seeking round, a paper hull, and a thread between everything it touches. Its own gun is among the weakest in the fleet; the **web** is what makes it worth flying. | **Snare Field** — Slows enemy fire for 10 seconds. Rounds shrink and disappear after 2 seconds inside the field. |
| **The Lads** | Five lads fly in a V, one per hull point. They have the fastest hull in the fleet, the shortest dodge cooldown and the lowest damage per shot on the open roster. | **Pull the Boys!** — the whole crew snaps back to full strength, untouchable for 1.5s |
| **Vanguard** | A carrier — the largest ordinary hull in the fleet, and the slowest. Never fires a shot itself. | **Full Sortie** — scrambles the whole bay at once, and puts a fresh escort on every crewmate's wing |

Marked for Death, Pull the Boys! and Full Sortie benefit the whole crew.

#### Mecha-Man — *secret*

Use a callsign containing both **iron** and **man** in either order. Capitalization
doesn't matter. Double-click **The Lads** in the hangar or lobby to reveal the
blood-orange card. You can leave The Lads locked and keep the unlock after renaming.

You start in **Mk-38** with two other suits in reserve and one stack of **Missile Pods**
that stays with you across suit changes. Mk-38 has a second stack built in, so you have
two while you wear it. The pilot has **1 HP**. The base gun deals **1.1 damage** per shot
at **5 shots per second** for **5.5 DPS** before missiles and suit bonuses.
Max hull sets the size of the suit roster. Each point of repair brings one
destroyed suit back to reserve. New suits draw from the unused models first.

Tap **E** to deploy the next suit. Hold **E** to recall the most recently deployed
suit every 0.4 seconds. In the top-right HUD, white marks your current suit,
blue marks reserves, yellow marks deployed suits and red marks destroyed
suits. The first blue suit launches next.

Each deployment sends a suit to a random patrol point in
the bottom half of the arena. It flies a figure eight, circle, horizontal line
or diagonal line around that fixed point. Each suit fires at **41% of its own
upgraded fire rate**. All suits share the upgrades you earn during the run.
Each keeps its own model stats, built-in weapons and temporary effects.
For example, Mk-1 splits its shots into fragments while Mk-42 fires homing
rounds. Both credit their kills to you.

Suits read incoming fire 0.20 seconds ahead. During patrol, they dodge at
160 pixels per second times their dash distance multiplier for 0.18 seconds,
then sidestep at 105 pixels per second until the dash recharges.
Rescue flights keep their 160-pixel-per-second sidestep.
Mk-50 can ram enemies and collect pickups for you. Suits leave both hired
escort slots free. Mk-2's built-in Escort Doctrine boosts your wingmen only
while you pilot Mk-2. Earned Escort Doctrine always applies.

When your suit breaks, the closest deployed suit flies to your wreck. If it
reaches you, you take control of that model without spending a crew life. It weaves
around fire on the way, for up to a second and a half in all, then commits. If it
gets shot down, the next closest suit tries. With no deployed suits left, normal
crew-life and Reliquary rescue rules apply.

**Solar Salvo** spends one **Q** charge. Each suit already deployed fires forward
for three seconds. Its beam hits every enemy in the column for 250% of that
suit's damage every quarter second. You keep the charge if no suits are out.

**The Snap** is a contraband refit only Mecha-Man is ever offered. With three charges
loaded, hold **Q** for 1.5 seconds. You slow to 40% while the gauntlet fills, the whole
crew sees a warning, and letting go early costs nothing. A tap is still Solar Salvo.

- Half the regular enemies on the field, picked at random and rounded up, turn to dust.
  They count as kills but drop nothing and set off no on-kill effects.
- Bosses lose 15% of the health they have left, and it never kills one. A guarded Praetor
  loses nothing, but his guards can be dusted.
- Everything still flying freezes for 1.5 seconds, or half a second for a boss. Shots
  already in the air keep coming.
- Crewmates lose their controls for half a second and cannot be hurt while they do.
- It burns out the suit you are wearing, through any barrier, armor or Shared Fate. A
  deployed suit can fly in as usual. With none out it costs a crew life.

Tanks carrying a captive and bounty targets are never dusted.

The percentages below include each kit's effects and multiply your permanent
build. Mk-44 has one extra point of armor under its Phase Barrier, even when
deployed. A blue ring shows a barrier and an orange ring shows exposed armor.
Recalling a suit or taking control of it preserves its remaining protection.
Mk-44 appears 40% larger in combat and keeps the standard suit hitbox.

| Model | Color | Built-in upgrades | Speed | Damage | Fire rate | Bullet size | Velocity | Dash cooldown | Dash distance |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Mk-38 | Blood orange | Missile Pods + Lance Rounds | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| Mk-14 | Violet | Phantom Protocol | 120% | 75% | 75% | 60% | 100% | 80% | 120% |
| Mk-1 | Silver | Explosive Warhead + Fragmentation Rounds | 75% | 120% | 75% | 100% | 75% | 120% | 100% |
| Mk-44 | Red | Phase Barrier | 70% | 100% | 80% | 130% | 60% | 120% | 75% |
| Mk-42 | Red | Locksight Array | 80% | 72% | 72% | 60% | 75% | 100% | 100% |
| Mk-3 | Orange | Frenzy Module | 100% | 90% | 95% | 110% | 90% | 90% | 90% |
| Mk-50 | Teal | Salvage Magnet + Ram Prow | 90% | 90% | 70% | 80% | 90% | 110% | 80% |
| Mk-2 | Silver | Escort Doctrine + Bond Field | 90% | 80% | 80% | 70% | 80% | 110% | 80% |
| Mk-7 | Electric blue | Burn Tanks + Kinetic Capacitor | 100% | 80% | 80% | 70% | 80% | 80% | 130% |

#### The Reliquary — *secret*

Lose your crew while **the Praetor is still alive in sector 15 or 20** to unlock the
Reliquary. A Throne Race wipe counts before the checkpoint retry. A rival victory
alone does not count. Double-click the Bulwark card to reveal the purple hull.

**Two hull.** Thinner than anything on the open roster, with a worse gun too — 4.2 dps, below
every open-roster hull. Every point of her value is in things a damage model cannot express.

**The Choir.** Cores she picks up are banked for the crew exactly as normal *and* fill a meter only
she has. The meter's capacity climbs with the sector while her costs are expressed as *fractions*
of it, so a full Choir always buys the same three golems — what changes is how long filling it
takes. Core income per kill is flat while everything else in the game gets dearer, and a fixed
capacity would have sat permanently full by sector fifteen.

**Golems.** Hold still for a second and a half and she raises a three-hull mass of reanimated wreckage that
stands in a wall ahead of her. The orbiting salvage sigil and 66% speed reduction make the channel
visible and vulnerable; moving still cancels it, which is the whole tension: the price of a wall
is the one thing a two-hull ship cannot spare. Unlike an escort a golem soaks a burst rather than a
single round, and she can hold three. They phase when she dashes or jumps, exactly as an escort
does, and they fire slowly — 0.55 rounds a second at three-quarters of her damage. They take
**Escort Doctrine**, because a golem is an escort by any reasonable reading of the word.

**The dead.** With a Reliquary in the crew, downed pilots leave wrecks and their respawn
clock runs two seconds longer. Wrecks drift toward a nearby Reliquary like core pickups.
Once a wreck reaches her and she has **48% Choir**, she automatically spends it to revive
the pilot with one hull and refund any crew life spent.

It does not matter whether she is alive when it happens: gating the wreck on her being up meant the
one moment a rescue matters most, with her respawning too, was the one moment there was nothing to
rescue. It does not matter whether a life was left to spend either — a pilot **grounded** for want
of one still leaves a wreck, and hauling them back off the bench is the single best thing she does.
The wreck remembers whether a life was actually spent on it, so nobody is refunded one they were
never charged.

The hull panel shows what the meter can pay for right now — **TOTEM**, **RAISE**, **RESCUE**,
cheapest first, so the row reads as a ladder and you can see how far up it you are.

**Requiem.** Tap Q to spend one charge and plant a shrine for 60 seconds. It gathers
cores within 300 pixels for the crew and launches one amalgam every six seconds, even
when no salvage drops.

With a shrine standing, **tap Q to plant a healing totem** at your hull. Each totem costs
20% Choir and no extra charge. It restores one hull to every living pilot within 105 pixels
every four seconds. The violet totem has two hull points and expires after 45 seconds.

With a full Choir and an empty charge slot, **hold Q for 2.5 seconds** to turn the entire meter
into one Requiem charge. The same salvage sigil surrounds the hull and her speed is reduced by 66%
for the duration. A short press still performs the normal Requiem action.

The shrine is a salvage rig, so **Salvage Magnet widens it** exactly as it widens the pilot's own
pickup radius. It would be strange for the machine she built to ignore her own kit.

It also pulls friendly wrecks inside that radius. The first wreck to reach the shrine is revived
at **one hull** through the normal Reliquary rescue rules, after which the shrine collapses. This
costs no Choir—the Requiem charge and the one-use shrine are the price—so it remains useful in boss
arenas without rank-and-file cores. A life is refunded only when that wreck actually spent one.
If the crew-life pool is empty and the last pilot falls, the run remains alive while a shrine and
their wreck are both still present, giving the final pull time to complete. If either expires first,
the wipe resolves normally.

#### The Last Light — *secret*

Complete the **boss archive** in a single run by defeating the Warden, the Praetor,
both Viziers and the Emperor. Each boss type counts once. Every pilot present earns
the Last Light regardless of remaining crew lives. Double-click the Scout card to
reveal the neon yellow hull.

The bare ship is a pathetic **one-hull core**: 190 speed, a tactical jump, and a ponderous
2.48-dps gun. Nine phased subsystems make the complete flagship a ten-hull composite and the
largest player ship in the game. Its complete form is one contiguous flagship—Crown deck, keel,
citadel, wing roots, and engines all meet—rather than a cloud of satellites. Each component is a
real collision socket; when it is destroyed, that attached section of silhouette and hitbox
disappears along with its hull point and capability.

- **Crown Battery:** independent port and starboard auto-turrets. Each mount tracks contacts out
  to 500px and fires six light rounds per second, independent of the main cannon. Shots disperse
  by up to 0.12 radians (about 7°), making the extended reach less precise.
- **Noon Lens:** gives the core gun piercing, 50% damage and size, and greater velocity and reach.
- **Seraph Array:** two berths per wing, for four fighters total. Each sortie crosses the field in a
  pincer and fires repeatedly at 2.55 rounds per second. A fighter destroyed in flight takes eight
  seconds to fabricate; returning craft immediately reoccupy their berth.
- **Solar Mantle:** one regenerating layer that catches a hit before the structure does, visible as
  a close luminous shell around the composite hull.
- **Halo Drive:** two engines, each worth +12.5% speed, 20% faster Tactical Jump range expansion,
  and +15% maximum jump distance.
- **Dawn Beacon:** nearby crewmates inside its visible 260px command perimeter gain 20% fire rate
  and two extra seconds of post-hit immunity.

The right-side hull feed becomes a dedicated damage-control board while flying the Last Light. The
live model remains intact as a diagram: online systems glow yellow, while destroyed systems remain
as dashed red ghosts in their actual location. The readout below tracks Paradox and the four Seraph
berths—yellow aboard, amber on sortie, and pulsing red while rebuilding.

The Last Light does not dash. Hold **Shift** to plot a **Tactical Jump** along the current movement
direction; a small X marks the destination, which expands from one complete ship length to its full
range over two seconds. Releasing Shift instantly translates the ship, grants a brief damage-
immunity window, and begins a fixed two-second recovery before another jump can be plotted. Dash-cooldown refits—and each surviving Halo
engine—make the plotted range expand faster, while dash-distance refits extend its maximum reach.

Using an online system creates **Paradox**. The Noon Lens is especially unstable: every main-cannon
shot made through it adds 8 Paradox instead of the bare core gun's 2.6. At maximum, a random physical component desynchronizes
for four seconds: it stops contributing hull, collision, and capability, then returns intact.
Paradox cools while the flagship eases off. **Second Sunrise** spends a charge to make every lost
component functional as a translucent echo for seven seconds and suspend Paradox gain. Echoes add
no structural hull; when dawn ends, the ship falls back to what genuinely survived.

Combat heals and Starbase repairs rebuild the most recently destroyed component. **Locksight
Array** is a special structural refit: it reduces the flagship core to one max hull and permanently
disables one random subsystem instead of collapsing the entire composite to one HP. That system
survives ordinary deaths and cannot be repaired at the Starbase; the next max-hull increase restores
it before adding any core plating.

The flagship spends **two shared crew lives** when destroyed. With two or more available it returns
with every non-disabled subsystem restored. If exactly one life remains, it spends that last life and
regenerates as a random half-built hull. A Reliquary rescue still returns only the core.

#### The Scout

The Scout does not dodge, it **leaves**. Its dodge is a **rift jump**: an instant 368px hop along
whatever heading it was already flying, skipping the space between rather than crossing it fast.
Standing still jumps up the screen, so a jump is never wasted, and both ends are clamped inside
the arena. It arrives with a brief 46-frame cover — enough that landing on top of a round is not
fatal, far short of the 105 a hit gives it — because a teleport is already a better dodge than a
dash and should not also be a longer one.

The interesting half is what it leaves behind. **The mouth it jumped from stays open for five
seconds**, and anyone who flies into it comes out where the Scout did. One way, entry to exit;
standing on the far end does nothing. That turns the fleet's most selfish hull into the one that
opens a lane for everybody else — a Scout can cut a door through a wall of fire and let the
Bulwark walk it.

Three details make it behave: the mouth **arms** for a third of a second first, or the Scout
would be standing on its own entrance as it opened; each pilot has a **1.1s cooldown** on taking
one, or anybody parked in the mouth would be shuttled back and forth every tick; and a Scout
holds **one at a time**, so every jump is a decision about where the crew's lane should be rather
than a network to weave. Escorts come through on their pilot's wing, keeping station. Nothing
stays open across a dock.

It waits **3.6 seconds** between jumps, up from 2.2, which is what all of that is bought with.

#### The Bulwark

The Bulwark used to be six hull points and a stat line, and its ability was the least-bought
thing at the Starbase: eight seconds of blanket cover, off a charge, competing for cores against
abilities that could revive the crew or clear a screen. You either had a charge or you had
nothing, and there was always something better to spend on.

The Arc Barrier is now **held, not spent**. It costs no charges at all — hold **Q** and it comes
up, release and it stows. What limits it is its own condition.

**Three panels, side by side**, covering about 155° across the front, each with its own hull equal
to the Bulwark's **current** max — so Reinforced Frames thickens the shield as well as the ship.
Each **Specialized Capacitor** adds another point to each panel, for three extra points in all.
Respawns and Starbases fully restore all three panels, including broken ones. You undock at the new
maximum even if you bought more hull or a capacitor during the visit.
A round goes into whichever panel faces it, which makes the question *which way am I pointing*
rather than *is it up*. Heavy fire from one flank chews through that side while the others stay
fresh.

**It stops bodies too.** A hull thrown at a raised panel costs it a point and leaves whatever threw
it **stunned in front of the shield**. The Bulwark cannot kill a rammer, but it can stop one dead
and let the crew do the rest — which is the clearest statement of what the hull is for. Checked
before bodies reach pilots, so the wall is a wall. It pays for this with rate of fire: 3.05/s,
down from 3.4.

**It does not flinch.** There is no invulnerability window anywhere in it: six rounds arriving
together take six off the panel they land on. A tank that flinches is not a tank.

**A panel's reach follows its condition** — 116px fresh, down to 54px on its last legs, and its
colour ramps from cold blue to red as it goes. This is not decoration: the picture *is* the
hitbox, so a panel you can see pulling in and reddening is a panel that is covering less of you.
At zero it **breaks**, stops holding entirely, and the gap is real — rounds come straight through
where it used to be.

**Holding it costs, even in silence.** The barrier drains **8% of each panel's maximum per second**
while raised, and takes another **5% of whatever is left** every time it comes down. Without those
it was a hard counter to entire boss patterns — you parked behind it and waited the attack out,
because nothing but incoming fire could spend it. Twelve and a half seconds of unbroken holding
empties the whole shield on its own, and one second up costs four seconds of mending.

The two costs do different jobs, which is why they are tuned so far apart. The **drain** is the
real limiter: it makes the barrier a thing you spend rather than a thing you park behind. The
**stow cost** only exists to stop you strobing it a frame at a time to dodge individual rounds,
and it is proportional rather than flat, so it converges on nothing without ever quite finishing a
panel by itself — fourteen taps to halve one. Reading it up-front costs almost nothing; abusing it
costs plenty.

**Mending is slow and only happens stowed**: 10% of maximum every 5 seconds, and nothing at all
while the shield is up. A broken panel stays down until it has mended back to **60%**, which from
zero is half a minute of standing in the open. The rhythm of the hull is raise it, take the
volley, drop it and expose yourself to get it back.

Because it costs nothing to hold, the **Ability Charge** at the Starbase is greyed out for a
Bulwark — there is nothing to load — and likewise for anyone carrying a **Gutted Reactor**, which
also means a gutted Bulwark cannot raise its barrier at all. The card and the till both call the
same function, so the greyed-out reason and the refused purchase can never disagree.

And it covers **whoever is standing behind it**, not just its pilot. Anything the barrier eats is
something nobody in the crew has to. A tank that only saves itself is not a tank.

#### The Weaver

The Weaver is the only hull that raises **everyone else's** output rather than its own. Its gun
is deliberately poor — one barrel at 6.7 dps with nothing to work with, near the bottom of the
roster — and it makes that back entirely through what it does to the field.

**The Loom.** Every hit threads its target to the last thing the Weaver hit. Damage dealt to
anything in a web bleeds **35% to each other strand** — and it does not matter who dealt it. The
Weaver ties the field together and the Bulwark's slugs run down the threads. Webs hold four, last
six seconds without being renewed, and snap if the ends drift more than 420px apart or either end
dies.

This makes it the only ship in the game that punishes focusing. Every other hull teaches you to
pick a target and finish it; this one is paid to spread its fire around and then let the crew pull
the whole web apart at once. Against a lone boss it has nothing to tie to and is among the weakest
guns in the fleet — which is exactly the shape its blurb always claimed and never actually had.

**Snare Field** lasts ten seconds. Hostile rounds slow to **28% speed** on entry and
shrink until they disappear after two seconds of exposure. Rounds that leave stay slow
and keep their reduced size. Reentry resumes the countdown. Overlapping fields count
once and friendly fire passes through.

The old ability shielded and revived the crew, which was strong but was the third hull in a row
whose answer to danger was more hit points. Losing the second barrel paid for both of these.

#### The Lancer

**Marked for Death.** Press Q to start a 10-second countdown. Your hits put a gold
reticle on enemies, including bosses. Marked targets fire 40% less often and take
50% more damage from all sources starting with the next hit. Multiple Lancers
can mark the same target. The longest remaining timer wins and the effects apply once.

When a marked enemy dies, even to the first hit or a teammate's shot, three homing
rail fragments seek nearby enemies. Each deals 300% of the marking Lancer's current
damage and spreads the mark. All marks from that activation expire together.
Fragments still in flight deal damage after expiry but cannot continue the chain.

Almost none of the Lancer's damage is in its damage stat. Point blank, on a cold streak, it is
**the weakest gun on the open roster** — 4.7 dps, below even the Lads. Flown properly it is 12.8. Both
of those are the same ship; the difference is entirely earned, and it is earned two ways at once.

    damage  =  base  x  ( 1  +  range bonus  +  streak bonus )

**Range.** A round gains value the further it flies, from **1.0x at the muzzle to 1.75x** across
a full field crossing. Every other hull in the game teaches you to drift up the screen and close
the distance. The Lancer wants the opposite: sit at the very bottom and reach. With `pierce 2` as
standard, a shot fired from the back of your own half crosses the whole arena and hits the rear
rank hardest — the exact enemies everyone else finds it hardest to reach. It is the only hull in
the roster that plays at a different **range** than the others, which is a kind of difference
that stats alone cannot buy.

**The streak.** Every round that lands is worth **+20%**, up to **+100%** at five. It resets to
nothing on a round that leaves the field without touching anything, and on any hit that reaches
your hull. A shield spares it, exactly as a shield spares Redshift and Moxie. A piercing round
counts **once** however many enemies it goes through — pierce is a range perk, not a streak
engine.

**The sight.** A dashed line runs from the muzzle to the top of the arena, on your own ship only —
six of them on screen at once would be a cage rather than an aid. It **fades along its length**
rather than being uniformly faint: bright where you are, still visible where you are shooting.
A crossbar marks where a round reaches its **full range bonus**, so everything above it is a shot
at maximum value. Drawn flat with no glow, because a blurred line the height of the play field is
close to the most expensive thing a canvas can be asked for.

**The tax.** Holding the trigger drops the Lancer to **60% speed**, and gives it straight back the
instant you release. There is no lingering sluggishness to fight: you plant, you fire, you move.
A dash is unaffected, because a dash is a decision rather than a shot.

The two bonuses **add** rather than compound, which is deliberate. Multiplied, a perfect shot
would be worth 3.5x and everything short of perfect would feel like failure. Summed, it caps at
**2.75x** and a long shot and a hot streak are each worth having on their own — having both is a
good day, not the only way to play.

The balance model counts a *real* pilot rather than a perfect one: 55% of a field crossing at a
streak of 2.5, which is x1.91 and puts the Lancer at **8.9 dps**, mid-pack. The ceiling is there
for people who earn it.

#### The Lads

Deliberately the hardest hull to fly, and not meant to be the best. **Every hull point is a
live lad**, drawn as his own little fighter, so the V visibly thins as the sector goes on —
one hit, one lad gone. Five of them at full strength.

The formation is not cosmetic. **It is the hitbox**, computed as
`(ship width + buffer) × headcount`, so a full wing is by far the widest target in the game and
a battered one is a genuinely smaller thing to hit. It is also **the gun**: rate of fire follows
the headcount — but it does not collapse with it. A straight multiple meant the last lad
standing fired at a fifth of full strength, which made **deliberately dying the correct play**,
since respawning handed you two more. The survivors fly angry instead:

    rate  =  lads flying  +  Moxie x lads lost

Every lad in the air is worth a full share, and every lad the wing has *lost* is worth whatever
your **Moxie** is currently worth. At full strength the second term is zero, so a whole wing is
always worth exactly its headcount, extra max hull buys its full value in fire, and the meter
only ever speaks for the dead.

##### Moxie

Moxie is **earned, not given**, and it sits in its own meter on the hull panel:

| | |
|---|---|
| Kill something | **+0.32** — one kill from cold fills the bar to 40% |
| Land a hit | **+0.03** (**+0.06** on a boss) |
| **Lose a lad** | **halved, instantly** |
| Doing nothing | **−0.12 / second**, constantly |
| Band | floor **0**, ceiling **0.80** |

One kill buys under three seconds of aggression, a full meter takes under seven seconds to bleed
out, and it takes a **run of three kills** to reach the ceiling — so the Lads are never *given* a
floor, they hold one for exactly as long as they keep the fight going. A shield eats a hit without
touching the meter, exactly as it spares Redshift, but a hit that reaches the wing **halves** it —
at the ceiling that costs 0.40, which is more than a kill pays back. Chip damage matters more than
it looks: 27 hits will cap the meter on their own, and only 14 on a boss, where kills are scarce
and the fight is long.

The floor is a true zero, and that is the point. An empty meter is worth nothing at all: the lads
you have lost stop counting, and a lone survivor of five is **20% of a wing** and no more —
exactly the straight headcount that made deliberately dying the right play in the first place.
Fill it and the same lad is at **84%**. The meter is not a consolation prize for being nearly
dead; it is the difference between a pilot who is still fighting and one who is hiding. Back off
and you are a smear on the radar; keep pressing and a single surviving lad is most of a squadron —
until something clips you, and you start again. And because the bonus counts the
fallen, a **big V that has been shot to pieces is angrier than a small one**: the last survivor of
eight fires harder than the last survivor of five. Half a wing shoots noticeably less often — and
raising max hull with Reinforced Frames makes the V both tougher *and* faster-firing.

**Lads lost stay lost.** There is no free straggler at the end of a sector: a wing that got shot to
pieces stays that way until something puts the lads back deliberately — Pull the Boys!, a repair at
the dock, or a pickup. Attrition across a whole run is the shape of the hull, and handing one back
every sector quietly undid it. It also cost the ability its weight: if the wing refilled on its own
anyway, spending a charge to regroup was only ever buying time.

Because a wide formation cannot thread a gap the way a single hull can, the Lads **dodge 35%
further and stay phased a quarter-second longer** than anyone else — enough to actually clear a
wall of fire rather than dragging a wingtip through it. And note what the balance model assumes:
a squadron is counted at the wing it *typically* flies, not a full one, because going down
regroups it at three and every hit costs a lad. Shots leave from whichever lad happens to fire,
scattered across the V rather than from a single muzzle. Losing lads costs you damage and buys
you evasion at the same time — which is the entire ship in one trade.

The catch is the respawn. Every other hull comes back whole; the Lads **only ever regroup
three**, however big the formation used to be, so going down costs you two of a standard five until you
can repair it back. Healing flies a replacement in rather than patching plating, and **Pull the Boys!**
puts the entire V back in the air at once — and every crewmate back to full hull with it, plus
1.5 seconds where nobody can be touched, so the reset can't simply be undone as it lands. It
restores; it does not resurrect, so a downed pilot still has to wait out their respawn.

#### The Vanguard

The carrier plays by different rules, and both of its controls do something else entirely.

**Fire launches a fighter.** The Vanguard carries **ten**, and the trigger scrambles one at a
time. A fighter climbs the screen firing all the way, turns at the top, and flies home to land —
a round trip of about four seconds, and the catapults run fast enough that the whole wing is
usually airborne at once. They carry **your refits with them**: damage, split barrels, seekers,
crits, burn, chain, even a Tail Gun. Whatever you draft, they fly with.

With a full deck that makes the Vanguard the **hardest-hitting hull in the fleet** — around 14
sustained damage a second against the Weaver's 9.5. That is deliberate, and it is the only
reason the rest of the design works: it is the sole ship whose damage can be **shot out from
under it**.

They can also be shot down. A fighter takes two hits, trails smoke after the first, and anything
that dies is **gone from the bay until the deck rebuilds it**, seven seconds per replacement —
which cannot keep pace with a sector that is actually shooting back. Losing one fighter every
four seconds costs about a third of your damage; every second and a half and the Vanguard drops
below a **Bulwark**. With an empty bay it cannot attack at all until something lands.
**Respawning or visiting a Starbase restores the full fighter bay** with every fighter ready
to launch. Ordinary sector breaks recall surviving fighters while losses keep rebuilding.
The flight deck readout on the HUD shows the whole picture: **blue** for aboard, pulsing **yellow** for out attacking, and an empty **black** berth for one that was shot down — with a
thin progress bar underneath tracking how far the deck has got toward its next replacement.

**Dash raises a forcefield.** The Vanguard is far too heavy to slip a shot, so instead it plants
itself and throws up a sphere for a second and a half — on a **6.8 second cooldown**, nearly twice
any other hull's, because at dash speed it could simply be held up permanently. It covers the carrier, its hired escorts
*and* its fighters, and unlike the Bulwark's forward arc it burns incoming fire from **every**
angle — including from below.

The trade is real: five hull and a bubble, against the slowest ship on the open roster, no way to
aim, and damage that lives in ten fragile things you do not directly control.

### Summons pay nothing

The Warden, the Vizier and the Emperor can all summon escorts, and all three can
keep doing it for as long as the fight lasts. While those kills dropped loot,
each of them doubled as a scrap-and-repair dispenser you could farm instead of
fight — at high luck a hundred summons produced fifty-five free repairs.

Summoned escorts now carry no cores and are flagged `barren` at the spawn, so
`dropLoot` refuses them outright. They still count for the kill tally and for
contracts: they are a threat to clear, not a resource. The flag is set where the
enemy is created rather than tested by kind at the drop, so the reason travels
with the thing it applies to. Bosses themselves still pay their crew life and
their repair, and the ordinary rank and file are untouched.

### Difficulty

The host chooses the difficulty in the lobby. Normal is the default.

| Difficulty | HP added per sector | Max rows | Max enemies | Promotions begin |
| --- | ---: | ---: | ---: | ---: |
| Easy | 0% | 4 | 40 | Sector 11 |
| Normal | 10% | 5 | 50 | Sector 11 |
| Hard | 18% | 5 | 50 | Sector 4 |

Starting in sector 2, each sector adds the listed percentage of base HP. Elites start
at 18 HP, Tanks at 11, Bastions at 9 and Mine Layers at 8. In sector 11, a solo pilot
faces a standard Tank with 11 HP on Easy, 22 on Normal or 31 on Hard.

Bosses and summons use the same sector growth rate. Each additional pilot adds 25%
of solo enemy HP, reaching 175% with four pilots. Boss tiers and contract modifiers
still apply. Summoned Minions ignore crew size, and ordinary Splitter offspring have 1 HP.
Hard also adds 30 percentage points to promotion chances, capped at 90%, and
replaces the standard boss escort screen with Elites.

### Coopetition

The host can switch **Crew Rules** from Standard to **Coopetition** in the lobby. Upgrade
drafts run in descending kill order (join order breaks an exact tie):

- The whole crew sees one shared draft of **3 upgrades**, or **4 in a full four-pilot lobby**.
  The kill leader chooses first, their card disappears, and the next pilot chooses from what
  remains. A 30-second timeout safely takes the first remaining card for the active pilot.
- Starbase shopping is simultaneous. Every pilot spends their own wallet, and the first pilot
  to sign from the contract board claims the crew's one contract.

In combat, a core is worth **player count × its normal value** but belongs only to the pilot
who collects it. Shrine salvage belongs to its Reliquary and bounty salvage to the killer.
Crew-wide sector and contract payouts still pay every wallet. Shared lives, difficulty and
permanent progress work normally, and the host can return the next run to Standard rules.

Under the **BRIEFING** tab is a **RESET PROGRESS** button — it wipes this browser's medals,
unlocks and ships back to a fresh account. It takes two clicks and only works from the title
screen, so nobody can reset out from under a live crew. Handy for starting over alongside
somebody new.

### Throne Race

Throne Race supports **1v1, 2v1, 2v2, 3v2 and 3v3**. The host selects **Throne Race**
in the lobby before the fifth or sixth pilot joins. Standard and Coopetition become
available again when four or fewer pilots remain.

Each pilot can pick **Crew A**, **Crew B** or **Auto**. Auto fills the smaller crew
first. Each side needs one to three pilots, and crew sizes can differ by at most one.
Enemy HP scales with the pilots on your own crew. In 3v2 the three-pilot crew faces
150% of solo enemy HP and the pair faces 125%.
Both crews launch on the same campaign seed, but each receives its own authoritative battle,
enemy field, lives, scrap, drafts, contracts and Starbase. The opposing pilots never enter your
combat snapshot; a dedicated flight panel reports their sector, lives, boss health and whether
they are fighting, drafting or docked.

The first crew to destroy the Emperor wins the match for its side and ends both runs. A wipe is
instead a race penalty: that crew loses its unspent scrap and active contract, then relaunches at
the first sector after its latest cleared boss checkpoint with three lives and its fitted upgrades
intact. The rival simulation never pauses. Awards remain shared inside each race crew rather than
crossing to the opponents, while medals earned before the finish are banked normally for both
sides.

Use **RUN IT BACK** to keep the lineup or **BACK TO CREW** to change crew preferences.

#### Sabotage

The first time a crew docks at each Starbase, the other crew earns one sabotage pick.
That crew finishes its next sector and takes its reward first. If that sector ends at a
Starbase, the choice comes after undocking and any Salvage Rights grants. All crewmates
see the same three red attack cards. Click, tap or press **1–3** to pick. The first
valid selection wins. After 25 seconds the game picks one of the three cards at
random. Multiple pending choices appear in order. Retries preserve sabotage and
never grant extra choices for a repeat visit.

These attacks add enemies or mines every sector, including boss fights.

| Sectors | Grunts | Sorcerers | Mines | Praetorians (Royal Guard) |
| --- | ---: | ---: | ---: | ---: |
| 1–5 | 2 | 1 | 3 | 1 |
| 6–10 | 4 | 2 | 6 | 1 |
| 11–15 | 6 | 3 | 8 | 2 |
| 16–20 | 8 | 4 | 10 | 2 |
| 21–26 | 10 | 5 | 12 | 3 |

**Royal Guard** patrols are separate from the Praetor’s own guards. **Harder Enemies**
increases promotions and ordinary hull by 15%. Other picks add 10% boss hull, give
quiet eligible sectors a 15% Supernova or Blackout chance, replace Splitter offspring
with Grunts, or reduce retry lives from three to two. The retry penalty and Splitter
change apply once per crew.

**Curse the Crew** has a 60% chance to appear in each eligible draft, the highest of
any card. It gives every rival pilot one random curse immediately. Each pilot rolls
independently from the curses they can receive. Curses appear in red in the pilot's
refits, last for the run and cannot repeat on the same pilot.

| Curse | Effect |
| --- | --- |
| Taunting Megaphone | Enemy rounds ahead drift toward the pilot. |
| Sabotaged Hull | Lose one maximum hull, down to one. |
| Embargo | Each sector reward has a 50% chance to offer one fewer choice. |
| Empathy | Fire 20% slower. |
| Small Arms | Deal 15% less damage and fire 15% smaller bullets. |
| Bravado | Lose one second of respawn immunity, down to zero. |
| Turkey Shoot | Lose 0.6 seconds of immunity after damage, down to zero. |
| Sales Tax | Pay 10% more for Starbase stock and services. |
| Cheap Fuel | Move 20% slower. |
| Stage Fright | Take one damage upon entering a boss sector. |

### Awards

A fourth tab on the title screen. Purely cosmetic — they unlock nothing, cost nothing and
change no odds — and they are kept with your browser profile. Locked ones show their
requirement but hide their name.

Most awards go to the **whole crew**. If your crewmate lands the killing blow on the Emperor,
you both get credit. Other crew milestones include finishing on Hard, winning with a crewmate,
opening three Starcoin positions, tipping twelve times in a run and winning a Throne Race.

- **Smuggler** goes to the crew when one pilot equips three Contraband upgrades in one run.
  Multiple copies count. Upgrades on different pilots do not add together.
- **Rude** goes to the crew for winning a run without anyone tipping the bartender.

*Nothing Left to Buy* and all three secret ship awards are personal. Unlocking Mecha-Man
earns **2999**. Existing owners receive it when they sign in. **RESET PROGRESS** clears
awards along with everything else.

### The loadout

Permanent unlocks are **single, one-off purchases** — there are no levels, so nothing stacks
into three spare lives. More importantly, you may only **equip two of them** for any given run.
Owning everything is the long game; choosing which two to fly with is the decision you make
before each launch.

| Unlock | Effect |
| --- | --- |
| Signing Bonus | Costs 1 medal. Each pilot who equips it adds 500 starting cores to every pilot’s wallet. |
| Reserve Bay | +1 starting crew life |
| Munitions Contract | +25% damage and +15% bullet size |
| Reinforced Frames | +2 starting hull |
| Tuned Reactors | +15% move speed, −25% dash cooldown |
| Field Requisition | Each pilot who equips it adds one free upgrade draft for everyone before Sector 1 |
| Salvage Rights | Every 100 personal kills grants each pilot a free random Common upgrade |
| Invictus Matrix | Multiplayer only. If the crew has no lives left, return at 1 hull after 10 seconds. Each completed return adds 4 seconds to your next wait. |
| Trade Licence | +2 items on your Starbase shelf |
| Veteran's Escort | A free wingman joins you before every boss |
| Munitions Locker | +1 starting ability charge and 50% off your own Starbase ability charges |
| The Black Ledger | Sector-clear drafts offer **4** upgrades instead of 3, and +20% cores |

Field Requisition stacks across the crew. If two pilots equip it, everyone picks twice
from two fresh drafts. Reserve Bay and the Black Ledger's core bonus apply once per crew.

Salvage Rights tracks each equipped pilot separately. If two pilots both reach 100 kills,
everyone receives two upgrades. The second row of the draft shows what you received
automatically. On Starbase visits, the crew receives the upgrades after undocking.

Invictus Matrix requires a surviving crewmate. If the last pilot dies during the countdown,
the run ends. A wreck rescue cancels the countdown without increasing your next wait.

### Rarity and build paths

Four tiers, drawn at fixed odds:

| Tier | Chance |
| --- | --- |
| Common | 70% |
| Uncommon | 21.5% |
| Rare | 7% |
| Contraband | 1.5% |

The tier is rolled *first* and an upgrade drawn uniformly from it, so those odds hold no matter
how many upgrades happen to sit in each tier — adding ten new commons doesn't quietly drown out
the rares.

**Luck** bends them, and it does so *proportionally*: every tier above common is scaled by
exactly its own share, so **+10% luck is +10% relative**. A 21.5% uncommon becomes 23.65%, rare
7% becomes 7.7%, contraband 1.5% becomes 1.65%. Common absorbs the whole difference, which keeps
the four odds summing to one — there is no normalisation step afterwards that could quietly
distort the ratios. *Loaded Dice* is worth +15% luck each, tips at the bar +2%, and the whole
stat is capped, and at the cap 70/21/7/2 becomes 40/42/14/4. Luck also makes salvage worth more
and repair drops more frequent.

| Upgrade | Rarity | Effect |
| --- | --- | --- |
| Twin Feed | Common | +25% fire rate and 12% smaller rounds. |
| Incendiary Tips | Common | Hits ignite enemies. Fire rate falls 10%. |
| Fragmentation Rounds | Common | A hit sends one fragment onward. Extra copies add two each (1, 3, 5, …). Each deals 15% of the original round’s base damage, with no crits, range bonuses or on-hit effects. |
| Explosive Warhead | Uncommon | Hits deal 10%, 20% or 30% of bullet damage to other enemies within 100 pixels. The first copy reduces bullet speed by 20%. |
| Missile Pods | Uncommon | Each hit has a 10% chance per stack (up to 40%) to launch a homing missile. It deals 200% of current damage to the target and 50% to other enemies within 40 pixels of impact. Missiles and fragments cannot launch more missiles. |
| Arc Conduit | Uncommon | 25% chance to chain a hit to another enemy. Bullet damage falls 10%. |
| Concussion Rounds | Uncommon | +10% bullet size and a 15% chance to stun. Concussed enemies take 20% more damage from all sources for 0.7 seconds. |
| Battle Hymn | Uncommon | Each hit you land adds 3% move speed for one second. Unlimited stacks, one copy. |
| Buzzsaw Drone | Uncommon | Each copy adds a blade orbiting 68 pixels from your ship. Contact deals twice your bullet damage, up to once per blade per target every 0.25 seconds. |
| To The Moon! | Uncommon, crew | Raises the Starcoin maximum by 200%, from 2× to 6×. One copy per crew. |
| Tether Beacon | Rare, crew | Each copy adds three seconds of immunity after a revive, including wreck rescues. Respawn time stays the same. |
| Evasive Maneuvers | Rare | Wingmen have a 50% chance to take no damage on hit. Reliquary golems get 30%. One copy. |
| Specialized Capacitor | Rare | Adds one empty ability slot. Bulwark gets three extra barrier health points instead. |
| On the House | Rare | Each copy makes one random upgrade free on the initial shelf at every Starbase. Up to three copies. |
| Shared Fate | Contraband | After shields, a random wingman takes the entire hit and you gain 0.75 seconds of immunity. Evasive Maneuvers gives them a 50% chance to survive. Deployed Mecha-Man suits count. Golems and drones do not. |
| The Snap | Contraband, Mecha-Man only | Hold Q for 1.5 seconds with three charges to dust half the enemies on the field. It destroys the suit you are wearing. One copy. |
| Frenzy Module | Rare | A kill grants 15% fire rate for three seconds, up to three stacks. A second copy raises the bonus to 30% per stack. |

The strongest upgrades sit at the end of a **build path** rather than behind a lucky roll.
They simply do not appear in your draft or on your shelf until you've earned the way in:

| Upgrade | Needs first |
| --- | --- |
| Locksight Array *(contraband)* | 3 × Seeker Chips |
| Shared Fate *(contraband)* | 1 × Escort Doctrine, even for a smuggled offer |
| Phantom Protocol *(contraband)* | 2 × Ghost Protocol |
| Tar Rounds *(contraband)* | 2 × Concussion Rounds |
| Scrap Protocols | 1 × Salvage Magnet |
| Death Blossom | 1 × Heavy Slugs |
| Explosive Warhead | 1 × Heavy Slugs |
| Missile Pods | 1 × Twinned Charge for drafted or purchased copies. Mecha-Man starts with one of the four stacks for free. |
| Pyre Doctrine | 1 × Incendiary Tips |
| Muster Beacon | 1 × Scrap Protocols |
| Cascade Coils | 1 × Arc Conduit |

That's the difference between drawing a winning run and building one — you can still get there,
but you have to commit picks to the path.

There is one exception to all of it. The Starbase after the **Viziers** — the last shore leave
before the throne room — clears its board and offers a single job: **Regicide**, kill the
Emperor. It cannot be failed, and it pays **one medal**, the only contract reward that outlives
the run. A cores payout would be worthless with no sector left to spend it in, so finishing the
game quietly pays you for finishing the game.

Contracts that award a **requisition** use two tiers. The gentler jobs — Flawless Sortie, Escort
Duty, Salvage Quota — now pay an **uncommon requisition**, which guarantees uncommon or better.
The demanding ones still pay a **rare requisition**: rare or better, and the only place gated
contraband can be smuggled in.

**Except on the black market.** Two contraband pieces need no build path at all and can turn up
in any draft:

- **Redline Injectors** — double speed and a fifth off your dodge cooldown, for 40% of your damage.
- **Blood Tithe** — +3 max hull for you, and every crewmate loses one of theirs. Nobody is
  tithed below a single point, and flying alone it simply costs nothing.
- **Reaper's Due** — a one-in-twenty chance that a kill mends a hull point.
- **Redshift Coils** *(needs Vector Thrusters)* — fly untouched and you wind up over twenty
  seconds to +75% speed and −50% dodge cooldown. One hit and the whole thing is gone.
- **Gutted Reactor** — double fire rate, and your ship's ability core is ripped out for good. The
  HUD strikes the ability panel through and marks the charges dead, because they will never fire
  again.

The other three sit behind build paths, which meant a **rare requisition** — the payout for a
completed contract — could never show you one: a pilot who hadn't already built toward Locksight
simply never saw it. Requisitions now **waive those gates**, smuggling a build-path piece into
roughly a quarter of payouts. It is the one place in the run where you can be handed something
you never worked toward, which is rather the point of contraband.

---

## Audio

Drop audio files into **`music/`** — nothing is hardcoded, the server scans the folder at
request time and the client asks for the list.

To keep audio bandwidth off the game server, set **`SC_MUSIC_BASE_URL`** to the public URL of a
bucket or CDN directory containing copies of those same files. For example, setting
`SC_MUSIC_BASE_URL=https://cdn.example.com/starfall/music` makes the client request
`https://cdn.example.com/starfall/music/Menu.mp3` instead of `/music/Menu.mp3`. Keep the local
files in `music/` because their names are still used to build the playlist; the server will no
longer deliver them during normal play. Leave the variable unset for local hosting. Use HTTPS in
production, and configure the audio host for public browser access, byte-range requests, and a
long cache lifetime.

- A file named **`Menu.*`** is the lobby theme. It plays on the title screen, in the crew
  lobby, and again after a run ends.
- Files named **`Starbase - ….*`** are the lounge tracks; one is picked at random each visit,
  avoiding an immediate repeat. Add as many as you like.
- A file named **`Boss - <name>.*`** is bound to that encounter — `Warden`, `Praetor`
  (or `Preator`), `Vizier` and `Emperor` are all recognised, so each boss gets its own theme.
  Any **other** `Boss - …` file is kept as a spare and used for encounters that have no theme
  of their own; it never turns up as ordinary sector music.
- **Every other file** joins the sector rotation. A fresh track crossfades in on every sector
  change, shuffled so you don't hear the same one twice in a row.
- If no `Boss - …` files exist at all, the last rotation track alphabetically is held back and
  used for every boss instead.
- Alternate takes (`Track.mp3` and `Track II.mp3`, or `Track (1).mp3`) are treated as separate
  tracks and get distinct display names.
- `.mp3`, `.ogg`, `.wav`, `.m4a`, `.webm` and `.flac` are all served, with HTTP range support
  so browsers can stream and seek rather than download whole files up front.

**Sound effects are synthesized in the browser** with the Web Audio API — oscillators and
filtered noise, no sample files to download. Shots, impacts, explosions (three sizes, the
biggest reserved for Wardens), hull damage, shield pings, dashes, respawns, each pickup type,
sector-clear fanfares, boss arrivals and phase changes, draft confirmations, UI clicks and
run-end stings. Your own ship is louder than your crewmates', repeated sounds are rate limited,
and a hard voice cap plus a compressor keep a screen full of explosions from turning to mush.

Volume sliders live in the bottom-right corner (they fade out until you reach for them) and
persist between sessions. Browsers block audio until you interact with the page, so the first
click is what starts the music.

---

## Architecture

The server is **authoritative**: it owns all game state, simulates at a fixed 60 Hz and
broadcasts JSON snapshots at 20 Hz (~2 KB each). Clients send only inputs.

```
server/
  index.js      HTTP static host, music streaming, WebSocket rooms, profile persistence
  game.js       the simulation — formations, dives, supports, collisions, snapshots
  bosses.js     the boss roster and the shared attack primitives they draw from
  starbase.js   shop stock generation, service pricing, what a docked pilot sees
  contracts.js  the contract board — conditions, scopes and payouts
  curses.js     pilot curses, immunity penalties, prices and bullet attraction
  race.js       crew selection, Starbase triggers and sabotage choices
  ws.js         vendored RFC-6455 WebSocket server + client (zero dependencies)
  upgrades.js   the draft pool, including the Black Ledger risk tier
  ships.js      ship classes and the medal economy
  constants.js  world size, tick rates, enemy/bullet kinds, boss-to-sector mapping
public/
  index.html    lobby, hangar, draft, starbase and run-end UI
  client.js     netcode, input, snapshot interpolation, local prediction
  render.js     neon-vector canvas renderer — every sprite drawn in code
  audio.js      music crossfading and the synthesized sfx bank
  protocol.js   wire flags, world geometry and HUD values shared with the server
music/          your tracks; Menu.*, Starbase - *, Boss - <name>.*, and the rotation
misc media/     artwork; anything named Starbase* backs the bar
data/
  profiles.json atomic local backup; the browser cookie is durable on ephemeral hosts
```

**Adding a boss** means adding one object to `server/bosses.js` with a `step()` and optionally
a `damageScale()`, then pointing a sector at it in `bossForSector()`. The attack primitives at
the top of that file (`radial`, `shotgun`, `spiral`, `phalanx`, `artillery`, `mines`,
`sabotage`, `summon`, `aegis`, `decoys`, `blink`) are shared, which is how the Emperor replays
every earlier boss's kit without duplicating a line of it.

**Hidden information stays hidden.** The Vizier's decoys are sent to clients with the real
boss's health values and no distinguishing flag, so there is nothing in the network traffic to
tell them apart. The single boss health bar is driven by a separate top-level snapshot field
rather than by any one entity.

**The sky changes.** Each five-sector chapter has its own celestial backdrop drawn behind the
field — a ringed world, a red giant, a comet drift, a spiral galaxy, a nebula, and finally the
Emperor's black hole. It starts small and faint at the top of a chapter and **swells and
brightens with every sector you clear**, reaching full size on the boss, then the next one
begins small again. The horizon is a progress bar. It's derived from the sector number alone,
so it needs nothing on the wire, and the title screen drifts slowly through all six as its own
background art.

**Netcode.** Clients buffer snapshots and render 100 ms in the past, interpolating entities by
id, so other ships and enemies move smoothly between 30 Hz updates. Bullets carry their
velocity and are rewound to render-time instead of interpolated. Your own ship is
**predicted locally** from your inputs and gently reconciled toward the server position, so
steering feels instant even on a laggy link.

**Rooms.** Each 4-letter code is an isolated `Game` instance. Players can join or drop mid-run
without disturbing the simulation; the host role transfers automatically if the host leaves.

---

## Tests

```
npm test
```

Five suites run without a browser.

- **`test/gametest.js`** — drives the `Game` class at thousands of ticks per second: content
  sanity, formations and dives, support auras, artillery, every boss's signature mechanic
  (the Warden's ring, the Praetor's invulnerable guard, the Vizier's decoys and sabotage, the
  Emperor's kit accumulation), the Starbase economy, wingmen (formation, escort fire,
  interception, the cap, persistence), every contract's pass *and* fail path, the medal
  economy, the two-slot loadout and what each unlock is worth, every reworked and trade-off
  upgrade, drafting, shared lives and grounding, game over, a full 26-sector victory,
  snapshot shape, mid-run joins and leaves.
- **`test/clienttest.js`** — static analysis of the browser client: every element it wires up
  exists in the markup, its imports resolve, its world constants match the server, every enemy
  kind and boss has a distinct silhouette, and every event the server can emit has a sound.
- **`test/clientboot.js`** — boots the real client inside a stubbed DOM and drives it with
  synthetic server messages: handshake, lobby, a live sector containing every enemy kind and
  bullet flavour, every sound effect, per-boss music swaps, the draft, the Starbase (including
  buying), run end, input streaming and disconnect recovery.
- **`test/wstest.js`** — checks the vendored WebSocket layer, including that a slow peer is
  disconnected before its queue can grow without bound.
- **`test/simtest.js`** — boots the real server and plays live sectors over real WebSockets with
  three bot pilots: static file serving, the music manifest, byte-range requests,
  path-traversal rejection, host-only permissions, a full Starbase visit with shared-wallet
  purchases, hiring an escort, signing a crew contract, disconnects and malformed input.

The network suite jumps sectors using a debug message that is **only** enabled when
`SC_TEST_HOOKS=1` is set in the environment. A normal server — including one you've tunnelled
to the internet — ignores it entirely.

---

### Rounds have a range

A shot holds its size for a while, then thins out, and finally winks out. How far it gets is
proportional to how big it started — which turns bullet size from pure upside into a real choice.

| Calibre | Hulls | Full size to | Gone at |
|---|---|---|---|
| **Big** (1.5) | Lancer, Bulwark | 840px | 1335px |
| **Medium** (1.0) | Scout, Weaver, Reliquary, Last Light | 560px | 890px |
| **Mecha-Man** (0.9) | Mecha-Man | 504px | 801px |
| **Small** (0.72) | The Lads, Vanguard | 403px | 641px |

The pilot band is 732px tall, so a big round crosses the whole arena and a small one does not.
**Heavy Slugs** now buys reach as well as bulk; **Twin Feed** costs it. Damage is untouched all the
way down — thinning costs you the hitbox and eventually the round, but never the hit itself, which
would fight the Lancer's range-damage curve head-on.

The Last Light's Crown turrets fire at 0.8 of its medium calibre and Seraph fighters at 0.9, so
all three gun families remain visibly substantial even though the side batteries are range-gated.

Two things fall out of the implementation. The radius is already `b.r`, which the client reads off
the wire and the collision pass uses directly, so a thinning round narrows its own hitbox and
draws itself correctly with **no client changes at all**. And travel is *accumulated* rather than
measured from the muzzle: the Weaver's rounds home, and a curving shot must never be able to
un-shrink by turning back.

It also settles what each hull is *for* without another stat line. A Lancer's rounds hold full
size for 840px against a 656px range bonus, so the marksman is never punished for doing the one
thing it is paid for.

**A fighter's gun is its own.** The Vanguard is listed at the small calibre, but its rounds are not
fired by the carrier — they are fired by craft out over the field, at whatever is in front of them,
including divers and ambushes coming *down* the arena. So fighter rounds carry a 1.2x multiplier
on the hull's calibre, stretching their reach from 641px to 769px while still scaling with refits.

The first attempt gated fighters on altitude instead — hold fire until you have climbed — which
looked elegant and was wrong: everything that approaches from below the line became unhittable.
Anything that answers "the round does not reach" with "then only shoot from up close" has to be
checked against the enemies that do not politely wait up there.

### Escorts and fighters have identities

Wingmen and fighters go over the wire as positional arrays, and the client used to interpolate
them slot by slot with a bail-out when the count changed. That bail-out only caught a craft
arriving or leaving *alone*: one fighter dying while another launched kept the length identical
while shifting every craft behind it a place, so each was eased toward a stranger's position — and
inherited its heading flag, which flipped the sprite end-for-end for a frame.

Each craft now leads with its id and the client pairs on that, placing anything with no history
rather than easing it from nowhere. A structural test pins both halves, because the two only work
together.

### The field

Pilots have the **whole arena**, with the same 34px margin at the top as at the bottom. They used
to be penned into the bottom 42% of it, the way the cabinets did it, but the hulls have since
grown mechanics that want the room: a Lancer is paid to hold the far end, a Scout jumps most of a
screen, and a Bulwark holding a lane for its crew should get to choose which lane.

Sharing the air with the entry lane has one consequence worth naming. A wave that has not begun
its run is off-screen and cannot run anyone over — the same rule the bullet pass already used —
so parking at the top edge is a risk you can see coming rather than a free kill from nowhere. A
formation that has *arrived* will still happily fly through you.

## Performance

The game adapts to the machine it is on. There is nothing to configure, but the
**Settings** tab on the title screen will pin a level if you would rather choose.

| Tier | Resolution | Glow | Stars / particles | Side panels |
|---|---|---|---|---|
| **FULL** | native, up to 2x | everything | 220 / 260 | 60Hz |
| **HIGH** | 1.5x | 60 blurred draws per frame, pilots exempt | 180 / 220 | 60Hz |
| **BALANCED** | 1x | crew only — the field goes matte | 130 / 150 | 30Hz |
| **POTATO** | 0.75x | none | 70 / 70 | jammed |

**It moves on its own.** The client times its own work each frame — not the gap
between frames, which would mistake a backgrounded tab for a slow GPU — and
steps down a tier when the 80th percentile of the last 90 frames goes over 21ms,
back up when it drops under 12.5ms. The gap between those two numbers is
deliberate, and every change is followed by a settling period, so a big
explosion cannot start it oscillating. Picking a level by hand stops the
automation and is remembered.

### Settings

Everything adjustable lives in one tab on the title screen: the quality picker,
the music and SFX sliders, and two interface toggles. The audio bar in flight is
the same controls in a smaller box — both are views of one model, kept in step
by a single `syncSettings()` pass rather than by each control updating its
opposite number, which is how those pairs drift apart.

In flight the bar and the performance readout are both hidden. **M** summons the
bar, **F** the readout, and either can be pinned on permanently from Settings —
the hotkeys and the checkboxes drive the same two flags, so they can never
disagree.

Three things carry the savings:

**Glow is metered, not switched off.** Canvas `shadowBlur` is a full gaussian
pass per draw call and it dominates everything else on integrated graphics — a
busy sector-24 frame asks for 255 of them. Rather than thread a quality check
through forty-odd call sites, the renderer installs an accessor over
`shadowBlur` on its own context, so one flag governs the lot. Each tier gets a
budget of blurred draws per frame; when it runs out the rest of the field draws
flat. The budget is topped back up before the pilots are drawn, so a crowded
screen never costs you the ability to find your own ship. BALANCED spends its
whole allowance on the crew: your ship, your wingmen and your fighters still
burn while the rank and file go matte, which reads as art direction rather than
a downgrade.

**The sky is drawn once.** The backdrops are gradients and dozens of wide
ellipse strokes, re-rasterised sixty times a second for a picture that barely
moves. Below FULL each scene is painted once into an offscreen canvas and
blitted after that. The swelling and brightening that track your progress
through a chapter are applied at blit time, so the part that carries meaning
survives; the internal drift is what is lost.

**The starfield batches.** Two paths, one per colour, with depth quantised into
four alpha bands — the per-star `fillStyle` and `globalAlpha` writes cost more
than the pixels did.

**And on POTATO the sensors go out.** The ship portrait is the whole hull
re-rendered with its glow every frame, and the radar is a sweeping gradient over
a full redraw; between them the two side panels were costing **~450 canvas
operations a frame**, which is about what the entire play field costs. On the
bottom tier they stop being live feeds: each is painted once as a dead screen —
`HULL FEED · sensors offline`, `SCAN JAMMED · low-power mode` — and never
touched again, measured at zero ops per frame thereafter. The flight stick stays
live, because that one is your own hand on the controls rather than a sensor,
and it is cheap. Jamming beats blanking: a scrap-built ship on the Rim losing
its sensors reads as the setting rather than as a missing feature.

The panels borrow the renderer to draw hulls onto their own canvases, so the
glow gate is installable on any context rather than bound to the play field's —
without that they kept full glow at every tier, which is exactly the bug the
tier system was meant to prevent.

Measured with the two benches, on a real sector-24 frame (49 enemies, 152
rounds):

```
npm run bench          # both
npm run bench:sim      # server tick cost by sector
npm run bench:render   # draw calls and blurred passes by tier
node test/suitbench.js # deployed suit losses against repeatable attack patterns
```

`bench:render` counts the work handed to the canvas rather than timing pixels,
since there is no browser in the test environment. FULL asks for 255 blurred
passes a frame; BALANCED asks for 86 and POTATO for none, which with the
resolution drop is roughly two orders of magnitude less pixels-times-operations.

The server was never the problem, and the sim bench says so: 0.5ms mean and
3.3ms worst-case per tick in the heaviest sector, against a 16.67ms frame. On a
local game the client had been spending the rest.

### The loop

The tick cost being small does not mean the loop keeps time, and for a while it
did not. Two faults, both of which read from the cockpit as input lag:

**The sim ran in slow motion under load.** The catch-up was
`Math.round((now - last) / TICK_MS)`, which throws away the remainder on every
callback. A loop firing at 22ms — which is what happens when one laptop is
running the server *and* a browser — rounds to a single 16.67ms step, so the
world advanced at three-quarter speed for as long as the load lasted. Measured
under a synthetic stall it was **45.7 ticks/sec against a target of 60**. Your
ship was not responding late; everything including your ship was moving slowly.
It now carries the fraction in an accumulator, which measures **60.2** under the
same stall, and refuses to replay a gap longer than five steps because a laptop
lid is not time anyone can honestly simulate.

**Snapshots were counted per callback, not per step.** So a late frame delayed
the picture as well, dropping delivery from 20Hz to about 14Hz. Counting in
simulation steps holds it at 50ms.

Alongside those, the jitter buffer was padding a good link like a bad one —
`p90 * 1.6 + 40` sat a *local* game at ~160ms of deliberate delay. It is now
`p90 * 1.35 + 22` with a 70ms floor, which is ~90ms on a clean link, and input
is sampled at 60Hz rather than 30. A simtest asserts the tick rate and the
snapshot cadence directly, because "the tick is cheap" and "the loop keeps time"
are different claims and only one of them was being tested.

## Tuning

Most of the feel lives in a few places:

- `server/game.js` → `ARCHETYPES` (enemy hp/speed/fire rate/aura radius), `WARDER_REDUCTION`
  and `CANTOR_RATE` (how much the supports matter), `spawnLevel` (wave composition and the
  difficulty curve) and the dive scheduler in `stepEnemies`.
- `server/bosses.js` → per-boss `baseHp`, `hpPerTier`, attack selection and cooldowns.
- `server/starbase.js` → `RARITY_PRICE`, `MAX_WINGMEN` and the service pricing curves.
- `server/contracts.js` → the board. A contract is an object with `fail(g)` (checked every
  tick), `done(g)` (checked on a sector clear), a scope and a reward; the counters it reads
  live on `game.ctr`.
- `server/upgrades.js` → the draft pool; add an entry with an `apply(player, game)` and it
  appears in rotation immediately. `risk: true` only drives the RISK badge in the UI.
- `server/game.js` → `HOMING_TURN` is the radians-per-second a bullet may turn per point of
  `homing`, and so controls every seeking effect in the game at once. A Seeker Chip stack is
  worth about 4° of bend over half a second; Locksight Array is worth a full lock.
- `server/ships.js` → ship classes, the permanent unlocks and `LOADOUT_SLOTS`.
- `public/audio.js` → the `SOUNDS` table. Each entry is a couple of `tone()` / `noise()` calls;
  tweak frequencies and durations there, or add a new name and reference it from `handleEvents`.

- `server/ships.js` → the `FIGHTER` block holds every carrier tuning number in one place —
  fighter speed, hit points, their share of the carrier's damage and fire rate, rebuild time and
  forcefield duration. `game.js` reads them from there rather than keeping its own copies, and
  `hullDps()` models the sortie from the same numbers so the balance tests cannot drift away
  from what the simulation actually does. A test measures 30 seconds of real carrier fire and
  fails if the model and the sim disagree by more than 20%.

### On the wire

Snapshots are the thing that makes or breaks a wifi game, so they are measured rather than
guessed at. A busy four-player sector deep in the run used to cost **279 KB/s per client**;
it now costs about **105 KB/s**, and a standing test fails if a snapshot ever grows past
7 KB or the link past 140 KB/s.

Two changes got it there:

- **Enemies were 74% of the payload**, at ~140 bytes each — mostly JSON keys for a dozen
  booleans that are almost always zero. Every enemy flag now rides in a single `q` bitfield,
  and any field sitting at its default is simply left off; a full-health enemy doesn't even
  send its maximum. That is ~55 bytes each. The client expands `q` back into named flags as
  it interpolates, so nothing downstream had to change, and a test compares the two flag
  tables and fails if they ever drift apart.
- **The interpolation buffer is measured, not guessed.** The client renders slightly behind live
  so it always has two snapshots to interpolate between. That delay only has to cover *jitter* —
  the wobble in when snapshots arrive — so it is derived from the 90th-percentile gap on the
  actual link, easing between 100ms on a LAN and up to 420ms across a continent. A stall is
  explicitly not jitter: gaps over 200ms are ignored, so one freeze cannot leave the buffer
  permanently inflated. Press **F** in flight for a frame-rate and link readout.
- **Broadcast dropped from 30Hz to 20Hz.** Everything positional is already interpolated on a
  100ms buffer and bullets are dead-reckoned from their velocity, so 50ms between snapshots
  still sits well inside the window — it just costs a third less.

A note for anyone measuring this themselves: `snapshot()` drains the event queue, so a harness
that steps the sim for a while and *then* takes one snapshot will read a huge fake backlog of
events. Both measurement traps cost me a wrong answer before the real one.

### If the link drops

A dropped pilot **keeps their seat for three minutes**. Reconnect from the same browser and you
are put back exactly where you were — hull, refits, charges, escorts, kills, score, the lot —
rather than rejoining as a fresh pilot with nothing. Losing a forty-minute build to one flaky
moment on the wifi is the worst thing that can happen in a co-op session, and holding the seat
costs nothing. Pressing **LEAVE** deliberately gives the seat up; only a dropped link holds it.
An empty room freezes while a seat is held and deletes itself when the three-minute window ends.

### Still on the list

Nothing currently known to be outstanding.
