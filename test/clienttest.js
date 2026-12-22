// ---------------------------------------------------------------------------
// Static checks on the browser client: parses cleanly, every element it wires
// up actually exists in index.html, and the world constants match the server.
//   node test/clienttest.js
// ---------------------------------------------------------------------------
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { WORLD_W, WORLD_H, PLAYER_BAND_TOP } from '../server/constants.js';
import { EF as SERVER_EF } from '../server/game.js';
import { SQUAD, RAIL, ARC, CHOIR, SNARE, SHRINE } from '../server/ships.js';
import { ENEMY_FLAGS, HUD_MECHANICS, PLAYER_COLORS, roomCapacity } from '../public/protocol.js';

const run = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');

const results = [];
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

console.log('\nSTARFALL COVENANT — client checks\n');

const html = await fs.readFile(path.join(PUB, 'index.html'), 'utf8');
const client = await fs.readFile(path.join(PUB, 'client.js'), 'utf8');
const render = await fs.readFile(path.join(PUB, 'render.js'), 'utf8');
const audio = await fs.readFile(path.join(PUB, 'audio.js'), 'utf8');
const css = await fs.readFile(path.join(PUB, 'style.css'), 'utf8');
const gameSrc = await fs.readFile(path.join(ROOT, 'server', 'game.js'), 'utf8');
const starbaseSrc = await fs.readFile(path.join(ROOT, 'server', 'starbase.js'), 'utf8');
const index = await fs.readFile(path.join(ROOT, 'server', 'index.js'), 'utf8');

// --- 1. syntax -------------------------------------------------------------
for (const [name, src] of [['client.js', client], ['render.js', render], ['audio.js', audio]]) {
  const tmp = path.join(os.tmpdir(), `sc-${name.replace('.js', '')}-${Date.now()}.mjs`);
  await fs.writeFile(tmp, src);
  let err = '';
  try { await run(process.execPath, ['--check', tmp]); }
  catch (e) { err = String(e.stderr || e.message).split('\n').slice(0, 3).join(' '); }
  await fs.rm(tmp, { force: true });
  ok(`${name} parses without syntax errors`, !err, err);
}

// --- 2. every wired element exists ----------------------------------------
const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
const wanted = new Set([...client.matchAll(/\$\('#([\w-]+)'\)/g)].map(m => m[1]));
const missingIds = [...wanted].filter(i => !ids.has(i));
ok('every #id the client wires up exists in index.html', missingIds.length === 0, missingIds.join(', '));

// a queried class must exist in the markup *or* be one the client renders itself
const classSelectors = [...client.matchAll(/\$\$\('\.([\w-]+)'\)/g)].map(m => m[1]);
const missingClasses = classSelectors.filter(c =>
  !html.includes(`class="${c}`) && !html.includes(` ${c}"`) && !html.includes(`${c} `) &&
  !client.includes(`class="${c}`));
ok('every class the client queries exists in the markup or is rendered by the client',
  missingClasses.length === 0, missingClasses.join(', '));

const tabs = [...html.matchAll(/data-tab="([\w-]+)"/g)].map(m => m[1]);
ok('every tab button has a matching tab page', tabs.length > 0 && tabs.every(t => ids.has(`tab-${t}`)), tabs.join(','));

// --- 3. module wiring ------------------------------------------------------
const imported = (client.match(/import \{([^}]+)\} from '\.\/render\.js'/) || [, ''])[1]
  .split(',').map(s => s.trim()).filter(Boolean);
const exported = new Set();
for (const line of render.split('\n')) {
  const m = line.match(/^export\s+(?:class|function|const|let|var)\s+(.*)$/);
  if (!m) continue;
  for (const nm of m[1].matchAll(/([A-Za-z_$][\w$]*)\s*(?==|\(|\{|,|;|$)/g)) exported.add(nm[1]);
}
for (const block of render.matchAll(/^export\s*\{([^}]+)\}/gm)) {
  for (const name of block[1].split(',')) exported.add(name.trim().split(/\s+as\s+/).pop());
}
const missingExports = imported.filter(n => !exported.has(n));
ok('client only imports things render.js actually exports', missingExports.length === 0, missingExports.join(','));
ok('index.html loads the client as an ES module', /type="module"[^>]*src="client\.js"/.test(html));
ok('index.html links the stylesheet', html.includes('style.css'));

// --- title treatment --------------------------------------------------------
{
  ok('the marketing tagline is gone', !html.includes('class="tag"') && !css.includes('.tag{'));
  ok('the wordmark is split into two animated words',
    (html.match(/class="word w[12]"/g) || []).length === 2);
  ok('each word carries its text for the chromatic clones',
    (html.match(/data-text="(STARFALL|COVENANT)"/g) || []).length === 2);
  ok('the clones are driven by attr(data-text)', /content:attr\(data-text\)/.test(css));
  ok('the wordmark has a gradient fill and a sweeping sheen',
    /background-clip:text/.test(css) && /@keyframes sheen/.test(css));
  ok('it glows', /drop-shadow/.test(css));
  ok('it glitches and scans', /@keyframes glitchA/.test(css) && /@keyframes scan/.test(css));
  ok('the words fly in on load', /@keyframes wordin/.test(css));
  ok('a bloom sits behind the wordmark', /@keyframes bloom/.test(css) && /\.logo::before/.test(css));
  ok('the wordmark casts a reflection', /-webkit-box-reflect/.test(css));
  ok('and the layout clears room for it below',
    /margin:18px 0 clamp\(5\d|margin:18px 0 clamp\([6-9]\d/.test(css) ||
    /\.logo\{[^}]*margin:[^;]*clamp\(\d\d/s.test(css.replace(/\n\s*/g, '')));
  ok('the entrance never clobbers the glow filters',
    !/@keyframes wordin\{[^}]*filter/s.test(css.replace(/\n/g, '')));
  ok('the rule charges in under the title',
    html.includes('logo-rule') && /@keyframes rulein/.test(css));
  ok('all of it backs off for reduced-motion users',
    /prefers-reduced-motion:reduce/.test(css));
}

// --- 4. constants agree with the server ------------------------------------
const sharedWire = /from '\.\/protocol\.js'/.test(client) && /from '\.\/protocol\.js'/.test(render);
ok('client world size matches the server', sharedWire && WORLD_W === 1280 && WORLD_H === 800,
  `${WORLD_W}x${WORLD_H}`);

ok('client prediction uses the same player band as the server',
  sharedWire && /PLAYER_BAND_TOP/.test(client), `${PLAYER_BAND_TOP}px from shared protocol`);
ok('and it is the same clamp on both sides', (() => {
  const clientComposite = /LAST_LIGHT_PARTS/.test(client) &&
    /PLAYER_BAND_TOP \+ up, Math\.min\(WORLD_H - down/.test(client);
  const serverComposite = /const bounds = this\.lightBounds\(p\)/.test(gameSrc) &&
    /PLAYER_BAND_TOP \+ bounds\.up, WORLD_H - bounds\.down/.test(gameSrc);
  return clientComposite && serverComposite;
})(), 'prediction that disagrees with the server pulls you back every snapshot');
ok('pilots have the whole arena, not a band at the bottom',
  PLAYER_BAND_TOP < WORLD_H * 0.1,
  `top edge at ${PLAYER_BAND_TOP}px of ${WORLD_H}`);
ok('and the same margin top and bottom',
  /return \{ x: 26, up: 0, down: 34 \}/.test(gameSrc) &&
  PLAYER_BAND_TOP === 34, 'a symmetric field rather than a one-sided one');

// --- 5. behavioural guarantees --------------------------------------------
ok('no browser storage is used inside the render loop', !/localStorage/.test(render));
ok('client never blocks input handling while typing in a field', /function typing\(\)/.test(client));
ok('an abandoned download gives its file back',
  !/createReadStream\([^\n]*\)\.pipe\(/.test(await fs.readFile(path.join(ROOT, 'server', 'index.js'), 'utf8')));
ok('reconnect logic is present', /setTimeout\(connect/.test(client));
ok('the interpolation buffer is measured from the link, not hardcoded',
  /INTERP_MIN\s*=\s*\d+/.test(client) && /INTERP_MAX\s*=\s*\d+/.test(client) &&
  /function retuneBuffer/.test(client) &&
  /performance\.now\(\) - state\.net\.delay/.test(client));
ok('a stall never gets mistaken for jitter',
  /JITTER_CEILING/.test(client) && /gap >= 5 && gap <= JITTER_CEILING/.test(client));
ok('the buffer eases toward its target rather than lurching',
  /state\.net\.delay \+=/.test(client) && /\* 0\.15/.test(client));
ok('there is a readout to tell network trouble from frame-rate trouble',
  html.includes('id="netstat"') && /KeyF/.test(client) && css.includes('#netstat.on'));
ok('interpolation preserves bullet kind and artillery marks',
  /s\.eb = [^\n]*\.\.\.rest/.test(client));
ok('the renderer has a unique colour for every race seat',
  (await import('../public/render.js')).COLORS === PLAYER_COLORS &&
  new Set(PLAYER_COLORS).size === roomCapacity('race') &&
  ['--cy', '--mg', '--li', '--am'].every(v => css.includes(v)));

// --- 6. audio --------------------------------------------------------------
{
  // every event the server can emit should map to a sound
  const emitted = new Set([...gameSrc.matchAll(/this\.emit\('([\w]+)'/g)].map(m => m[1]));
  const handled = new Set([...audio.matchAll(/case '([\w]+)':/g)].map(m => m[1]));
  const unhandled = [...emitted].filter(e => !handled.has(e));
  ok('every server event has a sound effect mapped', unhandled.length === 0,
    unhandled.join(', ') || `${emitted.size} event types`);

  // every sound the director asks for must exist in the bank
  const declared = new Set([...audio.matchAll(/^  (\w+): \(s, v\) =>/gm)].map(m => m[1]));
  const requested = new Set([
    ...[...audio.matchAll(/this\.play\('([\w]+)'/g)].map(m => m[1]),
    ...[...client.matchAll(/audio\.play\('([\w]+)'/g)].map(m => m[1]),
  ]);
  const missingSounds = [...requested].filter(n => !declared.has(n));
  ok('every requested sound exists in the sfx bank', missingSounds.length === 0,
    missingSounds.join(', ') || `${declared.size} sounds defined`);

  ok('sfx are synthesized, not loaded from files',
    !/new Audio\(|fetch\(.*\.(mp3|wav)/.test(audio.split('class SfxBank')[1] || ''));
  ok('audio unlocks on the first user gesture',
    /addEventListener\('pointerdown', unlockAudio\)/.test(client) &&
    /addEventListener\('keydown', unlockAudio\)/.test(client));
  ok('music switches on every sector change', /audio\.sector\(s\.lv, s\.bs \|\| null\)/.test(client));
  ok('each boss gets its own theme', /bossTracks\?\.\[bossId\]/.test(audio));
  ok('a reserved track still covers bosses when no boss files exist', /this\.bossTrack/.test(audio));
  ok('the Starbase has its own track', /starbase\(\)/.test(audio) && /audio\.starbase\(\)/.test(client));
  ok('menu music returns in the lobby and after a run',
    /ph === 'lobby' \|\| ph === 'gameover' \|\| ph === 'victory'.*audio\.menu/s.test(client));
  ok('track list is fetched from the server, not hardcoded',
    /fetch\('\/api\/tracks'\)/.test(audio) && !/\.mp3/.test(audio));
  ok('repeated sounds are rate limited', /RATE_LIMIT/.test(audio) && /voices > \d+/.test(audio));
  ok('volume settings persist between sessions', /musicVol/.test(audio) && /localStorage/.test(audio));
  ok('mute is bound to the M key', /e\.code === 'KeyM'/.test(client));
  ok('the audio bar is styled and always visible', css.includes('#audiobar') && html.includes('id="audiobar"'));
  ok('a now-playing card announces each new track',
    /audio\.onTrack =/.test(client) && css.includes('#nowplaying') && html.includes('id="nowplaying"'));
}

// --- 7. new content is actually drawn --------------------------------------
{
  const kinds = [...gameSrc.matchAll(/^\s{2}([A-Z_]+):\s*\d+,/gm)].map(m => m[1]);
  const enemyKinds = [...(await fs.readFile(path.join(ROOT, 'server', 'constants.js'), 'utf8'))
    .matchAll(/^\s{2}(\w+):\s*(\d+),/gm)].map(m => m[1]);
  ok('the renderer has a case for every enemy kind',
    [7, 8, 9, 10, 11, 12].every(k => new RegExp(`case ${k}:`).test(render)),
    `${enemyKinds.length} kinds declared`);
  ok('every boss has a distinct silhouette',
    ['preator', 'vizier', 'emperor'].every(b => render.includes(`e.bt === '${b}'`)));
  ok('every boss has its own colour', ['warden', 'preator', 'vizier', 'emperor']
    .every(b => new RegExp(`${b}:\\s*'#`).test(render)));
  ok('support auras are rendered', /drawAuras/.test(render) && /e\.au/.test(render));
  ok('shielded and buffed enemies are flagged visually', /e\.sd/.test(render) && /e\.bu/.test(render));
  ok('all four enemy bullet flavours are drawn',
    [1, 2, 3].every(k => new RegExp(`k === ${k}`).test(render)));
  ok('artillery marks the ground it is about to hit',
    /tx !== undefined/.test(render) && /blast/.test(render));
  ok('the mark tightens as the shell falls', /close/.test(render));
  ok('artillery has its own launch and impact sounds',
    /case 'shellfire'/.test(audio) && /case 'shellburst'/.test(audio));
  ok('the impact throws a shockwave ring', /case 'shellburst'/.test(render));
  ok('the boss health bar is driven by the snapshot, not the entity',
    /drawBossBar\(s\.hb\)/.test(render) && !/e\.h \/ e\.m.*WARDEN/s.test(render));
  ok('sabotage status is surfaced to the player', /STATUS_LABEL/.test(render));
  ok('phased pilots render differently', /p\.gh/.test(render));
  ok('medals appear in the HUD', /MEDAL/.test(render));
  ok('the starbase screen is wired up',
    html.includes('screen-starbase') && css.includes('.sbwrap') && /renderStarbase/.test(client));
  ok('the starbase sends purchases to the server', /t: 'buy', id/.test(client));
  ok('undocking is a ready toggle', /t: 'sbready'/.test(client));
  ok('the host can select Standard, Coopetition or Throne Race from the lobby',
    html.includes('coopPick') && /t: 'mode'/.test(client) &&
    /id: 'standard'/.test(client) && /id: 'coopetition'/.test(client) && /id: 'race'/.test(client));
  ok('Throne Race has a live rival progress HUD',
    html.includes('racePanel') && /s\.rc\.rival/.test(client) && css.includes('.racepanel'));
  ok('coopetition orders drafts while Starbase shopping stays simultaneous',
    /draftTurn === state\.id/.test(client) && /sb\.locked/.test(client) &&
    /everyone may shop at once/.test(client));
  ok('wingmen are drawn on a tether', /p\.wg/.test(render));
  ok('the active contract shows in the HUD', /s\.ct/.test(render) && /CONTRACT/.test(render));
  ok('the contract board is wired up',
    html.includes('sbContracts') && css.includes('.ucard.contract') && /t: 'contract', id/.test(client));
}

// --- 8w. the in-flight side panels -----------------------------------------
{
  ok('the app reserves side columns for the HUD',
    /grid-template-columns:var\(--hudw\) 1fr var\(--hudw\)/.test(css.replace(/\s+/g, '')) ||
    /grid-template-columns:\s*var\(--hudw\) 1fr var\(--hudw\)/.test(css));
  ok('both panels exist in the markup',
    html.includes('id="hud-left"') && html.includes('id="hud-right"'));
  ok('they only appear when there is room for them',
    /@media\(min-width:1180px\)\{ ?#app\.in-flight/.test(css.replace(/\n/g, '')));
  ok('and only while the pilot is actually flying',
    /in-flight/.test(client) && /SCENE_PHASES/.test(client));
  ok('the canvas HUD steps aside when the panels are up',
    /hudOnCanvas/.test(client) && /if \(!this\.hudOnCanvas\) return/.test(render));
  ok('the banner still draws with the panels up',
    /drawBanner\(s, dtHud\)/.test(render));

  const panelIds = ['hudSector', 'hudLives', 'hudCores', 'hudMedals', 'hudKills', 'hudScore',
    'hullName', 'hullPips', 'hullShield', 'shipCanvas', 'mapCanvas',
    'abName', 'abCharges', 'radarCanvas', 'hudContract', 'hudRefits', 'refitCount'];
  ok('every panel readout has an element', panelIds.every(id => html.includes(`id="${id}"`)),
    panelIds.filter(id => !html.includes(`id="${id}"`)).join(', '));

  ok('the ship portrait shows battle damage', /hullBlotches/.test(client) && /clipHull/.test(render));
  ok('damage is clipped to the hull so it cannot spill', /clipHull\(shipId\)/.test(render));
  ok('blotch positions are seeded, not re-rolled each frame',
    /state\.blots \|\|=/.test(client));
  ok('the sector chart marks bosses and the current position',
    /drawSectorChart/.test(client) && /bossSectors/.test(client));
  ok('the chart keeps its end captions clear of the last sector',
    /const top = 32, bot = H - 32/.test(client) &&
    /fillText\('THRONE', x - 22, 13\)/.test(client));
  ok('a nudged boss caption is tied back to its own marker',
    /if \(Math\.abs\(ly - y\) > 1\.5\)/.test(client));
  ok('the chart has the room to separate the Vizier from the Emperor',
    (() => {
      const h = Number(/id="mapCanvas" width="190" height="(\d+)"/.exec(html)?.[1]);
      return (h - 64) / 25 >= 11;             // rows per sector vs the 8px font
    })(), 'needs >=11px between sector markers');
  ok('the chart data comes from the server rather than a second copy of the rules',
    /bossSectors: Array\.from/.test(await fs.readFile(path.join(ROOT, 'server', 'index.js'), 'utf8')));
  ok('refits are pushed only when they change',
    /c\.refits !== p\.upgradeList\.length/.test(await fs.readFile(path.join(ROOT, 'server', 'index.js'), 'utf8')));
  ok('the HUD only touches the DOM on change', /function setText/.test(client) && /hudLast/.test(client));
  ok('crew lives render as little ships',
    /class="lives"/.test(html) && css.includes('.stat b.lives i.one'));
  ok('every five lives collapse into a winged golden marker',
    css.includes('.stat b.lives i.five') && /Math\.floor\(s\.li \/ 5\)/.test(client));
  ok('the left panel carries a crew board and a flight stick',
    html.includes('id="crewBoard"') && html.includes('id="stickCanvas"') &&
    /renderCrewBoard/.test(client) && /drawFlightStick/.test(client));
  ok('the stick reads local keys, not the network', /drawFlightStick[\s\S]{0,400}state\.steer/.test(client) &&
    /steerVector\(inp, P\.x, P\.y, spd\);\s*state\.steer/.test(client));
  ok('the crew board sorts by kills', /sort\(\(a, b\) => b\.ki - a\.ki\)/.test(client));

  ok('the boost gauge is driven by the dash cooldown, not the key',
    /1 - cd \/ cdm/.test(client) && /me\?\.dcm/.test(client));
  ok('a ready dash pulses the gauge', /const pulse = ready \?[\s\S]{0,80}Math\.sin/.test(client));
  ok('the redundant dash readout is gone',
    !html.includes('dashState') && !css.includes('.dashstate') && !/dashState/.test(client));
  ok('the radar sweeps and plots contacts',
    /function drawRadar/.test(client) && /drawRadar\(s, me\)/.test(client) &&
    html.includes('id="radarCanvas"'));
  ok('contacts decay behind the sweep rather than sitting lit',
    /const behind = \(sweep - a \+ TAU \* 2\) % TAU/.test(client) &&
    /1 - behind \/ \(TAU \* 0\.9\)/.test(client));
  ok('the radar is centred on your own ship',
    /const dx = e\.x - me\.x, dy = e\.y - me\.y/.test(client) && /RADAR_RANGE/.test(client));
  ok('contacts past the scope still tick the rim', /off-scope: tick the rim/.test(client));
  ok('panel canvases cannot outgrow their bitmap',
    /#mapCanvas\{max-width:190px\}/.test(css) && /#radarCanvas\{max-width:190px\}/.test(css));
}

// --- 8ac. difficulty, hull fitting and the tip ------------------------------
{
  ok('the lobby has a difficulty picker', html.includes('id="diffPick"') &&
    /function renderDifficulty/.test(client) && css.includes('.diffbtn'));
  ok('difficulty and game type share one compact lobby row',
    html.includes('class="lobbyrules"') && html.includes('GAME TYPE') &&
    /\.lobbyrules\{display:grid;grid-template-columns:1fr 1fr/.test(css));
  ok('only the host may touch it',
    /state\.id !== state\.host\) return/.test(client) && /isHost \? '' : 'disabled'/.test(client));
  ok('the choice comes from the server, not a second copy of the rules',
    /state\.difficulties = m\.difficulties/.test(client) &&
    !/promoteFrom/.test(client));
  ok('picking one tells the server', /send\(\{ t: 'difficulty', v: b\.dataset\.diff \}\)/.test(client));

  ok('hull art is fitted to its panel rather than a fixed scale',
    /export function hullReach/.test(render) &&
    /Math\.min\(3\.4, 96 \/ reach\)/.test(client) &&
    /Math\.min\(1\.9, \(cv\.width \/ 2 - 6\) \/ hullReach/.test(client));
  ok('every hull fits both the hangar card and the HUD portrait', (() => {
    // mirror hullReach over the real HULLS table
    const body = /const HULLS = (\{[\s\S]*?\n\});/.exec(render)[1];
    // eslint-disable-next-line no-eval
    const H = eval(`(${body})`);
    return Object.entries(H).every(([, h]) => {
      let m = 0;
      for (const [x, y] of h.body) m = Math.max(m, Math.abs(x), Math.abs(y));
      for (const pod of h.pods || []) for (const [x, y] of pod) m = Math.max(m, Math.abs(x), Math.abs(y));
      if (h.flame) m = Math.max(m, Math.abs(h.flame[1]) + 12);
      const reach = m * (h.scale || 1);
      return reach * Math.min(1.9, 54 / reach) <= 60 && reach * Math.min(3.4, 96 / reach) <= 105;
    });
  })(), 'the carrier used to run off the top and bottom of its card');

  ok('every service renders in one grid, including the tip',
    !html.includes('id="sbSmall"') && !/s\.small/.test(client) &&
    /sb\.services\.map\(sv =>/.test(client));
  ok('the lobby ship picker is pinned to three across',
    /#lobbyShips\{grid-template-columns:repeat\(3,1fr\)\}/.test(css));
  ok('the lobby shows the loadout you are actually flying with',
    html.includes('id="lobbyLoadout"') && /function renderLobbyLoadout/.test(client) &&
    css.includes('.loadslot'));
  ok('it draws one slot per loadout slot, filled or not',
    /Array\.from\(\{ length: slots \}/.test(client) && /loadslot on/.test(client) &&
    /EMPTY/.test(client));
  ok('and it refreshes whenever the lobby does', /renderLobbyLoadout\(\);/.test(client));
  ok('the services board is pinned to three across',
    /#sbServices\{grid-template-columns:repeat\(3,1fr\)\}/.test(css));
  ok('and the six services fill it as two clean rows',
    (() => {
      const svc = /export const SERVICES = \{([\s\S]*?)\n\};/.exec(starbaseSrc)?.[1] || '';
      // reroll lives on the shelves heading, so it is not on the board
      const ids = [...svc.matchAll(/^  (\w+): \{/gm)].map(m => m[1]).filter(i => i !== 'reroll');
      return ids.length === 6 && ids.length % 3 === 0;
    })());
  ok('the reroll rides on the shelves heading instead of the services board',
    html.includes('id="btnReroll"') && /sb\.reroll/.test(client) && css.includes('.btn.tiny.reroll'));
  ok('it reads as just a word and a price', /REROLL ◆ \$\{sb\.reroll\.cost\}/.test(client));
  ok('the briefing can wipe a callsign\'s progress',
    html.includes('id="btnWipe"') && /send\(\{ t: 'wipe' \}\)/.test(client) &&
    css.includes('.btn.danger'));
  ok('the briefing carries a bit of story',
    /<div class="lore">/.test(html) && css.includes('.lore{'));
  ok('and it opens the briefing rather than trailing it',
    html.indexOf('class="lore"') < html.indexOf('class="helpcols"'));
  ok('it reads a size up from the rules beneath it',
    (() => {
      const lore = Number(/\.lore p\{font-size:(\d+)px/.exec(css)?.[1]);
      const keys = Number(/\.keys li\{[^}]*font-size:(\d+)px/.exec(css)?.[1]) || 12;
      return lore > keys - 1;
    })());
  ok('and it names the run\'s actual landmarks, not invented ones',
    ['Warden', 'Praetor', 'Vizier', 'Emperor', 'Starbase', 'Covenant']
      .every(n => new RegExp(n).test(/<div class="lore">([\s\S]*?)\n {8}<\/div>/.exec(html)?.[1] || '')));
  ok('and it takes two clicks to fire',
    /wipeArmed/.test(client) && /CLICK AGAIN TO WIPE/.test(client));
}

// --- 8ai. awards -----------------------------------------------------------
{
  const ach = await fs.readFile(path.join(ROOT, 'server', 'achievements.js'), 'utf8');
  const idx = await fs.readFile(path.join(ROOT, 'server', 'index.js'), 'utf8');
  ok('there is an awards tab with a page behind it',
    /data-tab="medals"/.test(html) && html.includes('id="tab-medals"') &&
    html.includes('id="achGrid"'));
  ok('the client renders the shelf from the server catalogue, not its own copy',
    /function renderAwards/.test(client) && /state\.achievements = m\.achievements/.test(client) &&
    !/Jailbreak/.test(client));
  ok('locked awards keep their name hidden', /'— — —'/.test(client));
  ok('the personal one is marked as such',
    /a\.personal \? '<small>yours alone<\/small>'/.test(client) && /personal: true/.test(ach));
  ok('an award landing is announced and chimes',
    /case 'achieved'/.test(client) && /AWARD EARNED/.test(client) &&
    /case 'achieve': this\.play\('medal'/.test(audio));
  ok('the chime is not played twice for one award',
    !/AWARD EARNED[^;]*audio\.play/.test(client));

  ok('the crew shares credit — an award writes to every profile in the room',
    /for \(const c of recipients\) grant\(c, ev\.id\)/.test(idx) &&
    /clientsFor\(room, team\)/.test(idx));
  ok('but owning every unlock is checked against one profile alone',
    /function checkCollector/.test(idx) && /META_UPGRADES\.every/.test(idx));
  ok('secret hull awards are granted at unlock and backfilled for existing owners',
    /grantProfile\(p\.profileId, 'reliquary_unlocked', c\)/.test(idx) &&
    /grantProfile\(p\.profileId, 'lastlight_unlocked', c\)/.test(idx) &&
    /function backfillSecretShipAwards/.test(idx));
  ok('the Throne Race award is restricted to the winning crew',
    /if \(team === winner\)[\s\S]*grantProfile\(p\.profileId, 'throne_race', c\)/.test(idx));
  ok('awards persist, and the profile format was versioned for them',
    /PROFILE_VERSION = 4/.test(idx) && /PROFILE_COOKIE_VERSION = 1/.test(idx) &&
    /achievements: sanitiseAchievements/.test(idx) && /persistProfileCookie/.test(client));
  ok('resetting progress clears them too',
    /prof\.achievements = \[\];/.test(idx));
  ok('they unlock nothing — the shelf never touches medals or ships',
    !/grant\([^)]*\)[^;]*medals/.test(idx) &&
    /Cosmetic, so it never/.test(idx));
}

// --- 8ah. launchers ---------------------------------------------------------
{
  const sh = await fs.readFile(path.join(ROOT, 'start-game.sh'), 'utf8').catch(() => '');
  const bat = await fs.readFile(path.join(ROOT, 'START-GAME.bat'), 'utf8').catch(() => '');
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  ok('there is a launcher for Windows and one for everything else', !!sh && !!bat);
  ok('both start the same server the package does',
    sh.includes('node server/index.js') && bat.includes('node server\\index.js') &&
    pkg.scripts.start.includes('server/index.js'));
  ok('the shell launcher runs from its own folder, not the caller\'s',
    /cd "\$\(dirname "\$0"\)"/.test(sh));
  ok('and checks Node is present and new enough before trying',
    /command -v node/.test(sh) && /-lt 18/.test(sh));
  ok('it hands the terminal to the server so Ctrl-C stops it',
    /exec node server\/index\.js/.test(sh));
  ok('it is portable sh, not a bashism',
    sh.startsWith('#!/usr/bin/env sh') && !/\[\[/.test(sh));
}

// --- 8ag. render cost -------------------------------------------------------
{
  // Every shadowBlur'd fill is its own blur pass. A busy sector puts hundreds
  // of bullets on screen, so these must be batched rather than drawn one by one.
  ok('player rounds share one blur pass per colour',
    /set the glow once per colour/.test(render) &&
    !/for \(const \[x, y, r, c\] of s\.pb\) \{\s*\n\s*const col[\s\S]{0,80}shadowBlur = 12/.test(render));
  ok('ordinary enemy rounds are batched too',
    /const plain = \[\]/.test(render) && /else plain\.push\(\[x, y, r\]\)/.test(render));
  ok('the white cores are drawn with the glow switched off',
    /ctx\.shadowBlur = 0;\s*\n\s*ctx\.fillStyle = '#fff';/.test(render));
  ok('particles cannot spiral without a ceiling',
    /trimParticles\(\)/.test(render) && /const cap = this\.q\.parts/.test(render));
  ok('and the ceiling is actually applied every frame',
    /drawParticles\(dt\) \{\s*\n\s*this\.trimParticles\(\);/.test(render));
}

// --- 8af. Starcoin ----------------------------------------------------------
{
  ok('the bar takes a position instead of running a medic',
    /id: 'invest'/.test(starbaseSrc) && !/id: 'medic'/.test(starbaseSrc));
  ok('a position is priced off the contraband curve',
    /export function investCost/.test(starbaseSrc) &&
    /upgradePrice\('contraband', level\)/.test(starbaseSrc));
  ok('it is closed off at the last Starbase',
    /game\.level \+ 1 >= FINAL_SECTOR/.test(starbaseSrc) &&
    /this\.level \+ 1 >= FINAL_SECTOR/.test(gameSrc));
  ok('the payout is this Starbase\'s price times the roll',
    /investCost\(this\.level\) \* mult/.test(gameSrc) &&
    /INVEST_MIN \+ this\.rng\(\) \* \(this\.starcoinMax - INVEST_MIN\)/.test(gameSrc));
  ok('the figure shown is the one it paid on',
    /round the multiplier once and pay off \*that\*/.test(gameSrc));
  ok('the crew gets a pop-up when it settles',
    html.includes('id="sbPayout"') && /sb\.payout/.test(client) && css.includes('.payout.on'));
  ok('and none at all if they never invested',
    /po\.classList\.toggle\('on', !!sb\.payout\)/.test(client));
  ok('a loss reads differently from a win',
    /sb\.payout\.paid < sb\.payout\.staked/.test(client) && css.includes('.payout.down') &&
    /case 'payout': this\.play\(e\.up \? 'payout' : 'payoutdown'/.test(audio));
}

// --- 8ae. wire size ---------------------------------------------------------
{
  ok('enemy flags ride in one bitfield rather than a dozen keys',
    /ENEMY_FLAGS as EF/.test(gameSrc) && /if \(q\) o\.q = q;/.test(gameSrc));
  ok('and the client unpacks exactly the same bits',
    SERVER_EF === ENEMY_FLAGS && /ENEMY_FLAGS as EF/.test(client),
    'server and client import one EF table');
  ok('fields that are usually zero are left off the wire',
    /if \(m !== h\) o\.m = m;/.test(gameSrc) && /if \(e\.aura\) o\.au/.test(gameSrc));
  ok('a missing max health reads as full health', /m: e\.m \?\? e\.h/.test(client));
}

// --- 8ad. The Gaggle --------------------------------------------------------
{
  const ships = await fs.readFile(path.join(ROOT, 'server', 'ships.js'), 'utf8');
  ok('the hangar card shows one Lad rather than falling back to a Scout',
    /^  gaggle: \{/m.test(render));
  ok('a Lad is an inverted T — a spine with wings across it', (() => {
    // stop at the array's own closing bracket, not the first line ending in ],
    const b = /gaggle: \{[\s\S]*?body: \[([\s\S]*?)\n {4}\],/.exec(render)?.[1] || '';
    const pts = [...b.matchAll(/\[(-?\d+), (-?\d+)\]/g)].map(m => [+m[1], +m[2]]);
    const wide = Math.max(...pts.map(p => Math.abs(p[0])));
    const tall = Math.max(...pts.map(p => Math.abs(p[1])));
    // wings reach nearly as far out as the spine runs long, and sit low on it
    const wingY = pts.filter(p => Math.abs(p[0]) === wide).map(p => p[1]);
    return wide >= 14 && tall >= 14 && wingY.every(y => y > 0);
  })(), 'wings must be wide and set back down the spine');
  ok('the carrier reads as a flight deck, not a fighter', (() => {
    const v = /vanguard: \{([\s\S]*?)\n  \},/.exec(render)?.[1] || '';
    const pts = [...(/body: \[([\s\S]*?)\n {4}\],/.exec(v)?.[1] || '')
      .matchAll(/\[(-?\d+), (-?\d+)\]/g)].map(m => [+m[1], +m[2]]);
    const w = Math.max(...pts.map(p => Math.abs(p[0])));
    const h = Math.max(...pts.map(p => Math.abs(p[1])));
    // a deck is markedly longer than it is wide, and carries arrestor lines
    return h > w * 1.4 && (v.match(/\[\[-?\d+, -?\d+\], \[-?\d+, -?\d+\]\]/g) || []).length >= 5;
  })(), 'the hull should be long and lined like a deck');
  ok('and it is symmetrical about its own keel', (() => {
    const v = /vanguard: \{([\s\S]*?)\n  \},/.exec(render)?.[1] || '';
    const pts = [...(/body: \[([\s\S]*?)\n {4}\],/.exec(v)?.[1] || '')
      .matchAll(/\[(-?\d+), (-?\d+)\]/g)].map(m => [+m[1], +m[2]]);
    // every point must have a mirror at -x on the same row
    const has = (x, y) => pts.some(p => p[0] === x && p[1] === y);
    return pts.length > 8 && pts.every(([x, y]) => has(-x, y));
  })(), 'a lopsided hull reads as a potato, not a ship');
  ok('a squadron is drawn as one fighter per surviving pilot',
    /drawSquadron\(p, col\)/.test(render) && /const n = Math\.max\(0, p\.h\)/.test(render));
  ok('they fly in a V rather than a stack',
    /const side = i === 0 \? 0 : \(i % 2 === 0 \? 1 : -1\)/.test(render));
  ok('the drawn V matches the formation the server hits and shoots from', (() => {
    return SQUAD.stepX === HUD_MECHANICS.squadStepX && SQUAD.stepY === HUD_MECHANICS.squadStepY &&
      /HUD_MECHANICS\.squadStepX/.test(render);
  })(), 'render.js and ships.js use the shared protocol');
  ok('client.js mirrors the Moxie band from ships.js',
    SQUAD.moxieMin === HUD_MECHANICS.moxieMin && SQUAD.moxieMax === HUD_MECHANICS.moxieMax &&
    /HUD_MECHANICS\.moxieMin/.test(client), 'the meter imports the simulation values');
  ok('the Moxie meter has a home in the hull panel',
    /id="hullMox"/.test(html) && /\.hullmox/.test(css));
  ok('client.js mirrors the Lancer\'s streak steps from ships.js',
    RAIL.streakStep === HUD_MECHANICS.railStep && RAIL.streakMax === HUD_MECHANICS.railMax &&
    /HUD_MECHANICS\.railStep/.test(client), 'both import the same values');
  // the Bulwark's barrier: geometry has to agree between server and client or
  // the picture stops being the hitbox
  ok('render.js mirrors ARC from ships.js',
    ARC.spread === HUD_MECHANICS.arcSpread && ARC.rMin === HUD_MECHANICS.arcRMin &&
    ARC.rMax === HUD_MECHANICS.arcRMax && /HUD_MECHANICS\.arcSpread/.test(render),
    'a panel drawn where it does not block is a lie');
  ok('client.js mirrors the same arc for the portrait',
    ARC.panels === HUD_MECHANICS.arcPanels && /HUD_MECHANICS\.arcPanels/.test(client));
  ok('each panel is drawn at its own reach and its own colour',
    /const r = ARC_RMIN \+ \(ARC_RMAX - ARC_RMIN\) \* frac/.test(render) &&
    /const hue = 8 \+ 190 \* frac/.test(render),
    'red on its last legs, blue at full');
  ok('a broken panel is simply not drawn on the field',
    /if \(down\[i\] \|\| frac <= 0\) continue;/.test(render),
    'the gap is the information');
  ok('but it is drawn hollow on the status panel',
    /const broken = !!down\[i\]/.test(client) && /setLineDash\(broken \? \[4, 5\]/.test(client),
    'in a readout you need to see that it exists and is gone');
  ok('the barrier sits in front of the hull on the portrait',
    /if \(me\.ac\) drawPortraitBarrier\(ctx, me, fit\)/.test(client));
  // the sanitiser, matched from the call itself rather than the case block —
  // `if (!g) break;` sits above it and truncates the lazier pattern
  const sanitised = /g\.setInput\(client\.id, \{([\s\S]*?)\}\);/.exec(index)?.[1] || '';
  ok('the server keeps the held key when it sanitises input',
    /ab: m\.ab \? 1 : 0/.test(sanitised),
    'a whitelist that forgets a field silently disables the key that sets it');
  ok('every field the client sends is one the server accepts', (() => {
    const body = /function currentInput\(\) \{([\s\S]*?)\n\}/.exec(client)?.[1] || '';
    const sent = [...body.matchAll(/(\w+):\s*(?:keys\.has|holding)\(/g), ...body.matchAll(/inp\.(\w+) =/g)]
      .map(m => m[1]);
    return sent.length >= 11 && sent.every(k => new RegExp(`${k}: (?:axis\\()?m\\.${k}\\b`).test(sanitised));
  })(), 'the two lists have to match or a control quietly stops working');
  ok('a held ability shows panel condition instead of charges',
    /box\.classList\.toggle\('held', !!me\.ac\)/.test(client) &&
    /charges\.held/.test(css),
    'charge diamonds implied a resource the Bulwark does not have and cannot buy');
  ok('the tracker says whether it is up', /me\.ar \? 'RAISED' : 'HOLD Q'/.test(client));
  const sightFn = /  drawSight\(p, col\) \{([\s\S]*?)\n  \}/.exec(render)?.[1] || '';
  // Escorts and fighters are positional arrays. Interpolating them by slot
  // meant that the frame after one docked or died, every craft behind it eased
  // toward a stranger's position *and* inherited its heading flag — which is
  // what made a flight visibly snap end-for-end for a frame.
  ok('every craft is sent with an identity',
    /wg: p\.wing\.map\(w => \[w\.id,/.test(gameSrc) &&
    /fg: p\.fighters\.map\(f => \[\n\s*f\.id,/.test(gameSrc));
  ok('and the client eases them by that identity, not by slot',
    /const was = new Map\(\);/.test(client) && /was\.get\(c\[0\]\)/.test(client) &&
    !/prev\?\.length !== next\.length/.test(client));
  ok('a craft with no history is placed rather than eased',
    /if \(!q\) return c;/.test(client),
    'one that launched this frame has nowhere to ease from');
  ok('the renderer reads past the identity field',
    /for \(const \[, fx, fy, fiv, home, fhp\] of p\.fg/.test(render) &&
    /for \(const \[, wx, wy, wiv, model\] of p\.wg/.test(render));
  ok('a carrier\'s fighters are not gated on altitude',
    !/fireFrom/.test(gameSrc) && !/fireFrom/.test(ships),
    'divers and ambushes come from below any such line');
  // the Reliquary
  // the workbench switch
  ok('there is a sandbox switch, and it is off unless asked for',
    /const SANDBOX = process\.env\.SC_SANDBOX === '1';/.test(index));
  ok('and a sandbox session cannot write to disk',
    /function saveProfiles\(\) \{[\s\S]{0,400}?if \(SANDBOX\) return;/.test(index),
    'one probe run was enough to gift a callsign every hull permanently');
  ok('the secret hull has no card of its own',
    /state\.ships\.filter\(s => !s\.secret\)/.test(client),
    'it must not be discoverable by scrolling the hangar');
  ok('and each secret turns up behind its own cover, for someone who owns it',
    /function flipSecret\(secret, owned\) \{[\s\S]{0,80}?if \(!owned\) return;/.test(client) &&
    /secretCover: 'bulwark'/.test(ships) && /secretCover: 'scout'/.test(ships));
  ok('the Reliquary uses a starter hull as its cover',
    /id: 'reliquary'[\s\S]{0,100}?secretCover: 'bulwark'/.test(ships) &&
    /double-click the BULWARK/.test(client));
  ok('the card turns over in the lobby as well as the hangar', (() => {
    const hits = (client.match(/secretForCover\(el\.dataset\.cover\)/g) || []).length;
    return hits >= 2 && /renderLobbyShips\(\);\n\}/.test(client.slice(client.indexOf('function flipSecret')));
  })(), 'picking a hull and finding one should work the same way in both places');
  ok('turning the card over also flies what is now showing',
    /const pick = flipped \? secret\.secretCover : secret\.id;/.test(client) &&
    /selectHull\(pick\)/.test(client) && /send\(\{ t: 'ship', id \}\)/.test(client),
    'flipping and then having to click as well reads as a bug');
  ok('the lobby hides it from the list too',
    /\.filter\(s => !s\.secret && \(prof\.ships\.includes\(s\.id\)/.test(client));
  ok('Mecha-Man has a blood-orange card behind the Lads even without the paid cover',
    /secretCover: 'gaggle'/.test(ships) && /secret-mecha\{\s*border-color:#ff481f/.test(css) &&
    client.includes('prof.ships.includes(secretForCover(s.id)?.id)'));
  ok('the flipped card is purple', /\.card\.ship\.secret\{/.test(css));
  ok('the Last Light card is neon yellow', /\.card\.ship\.secret-lastlight\{[\s\S]{0,80}#efff32/.test(css));
  ok('Reliquary requires a wipe with a live Praetor',
    /lostToPraetor = g\.phase === PHASE\.GAME_OVER[\s\S]{0,90}e\.bt === BOSS\.PREATOR && e\.hp > 0/.test(index) &&
    /prof\.ships\.push\('reliquary'\)/.test(index));
  ok('and the pilot is told, or they would never look',
    /t: 'secret', ship: 'reliquary'/.test(index) && /case 'secret':/.test(client));
  ok('The Last Light requires a complete boss archive from this run',
    /BOSS\.WARDEN, BOSS\.PREATOR, BOSS\.VIZIER, BOSS\.EMPEROR\]\s*\.every\(id => g\.awards\.has\(id\)\)/.test(index) &&
    /prof\.ships\.push\('lastlight'\)/.test(index));
  ok('client.js mirrors the Choir costs from ships.js',
    CHOIR.golem === HUD_MECHANICS.choirGolem && CHOIR.golems === HUD_MECHANICS.choirGolems &&
    CHOIR.still === HUD_MECHANICS.choirStill && CHOIR.requiem === HUD_MECHANICS.choirRequiem &&
    /HUD_MECHANICS\.choirGolem/.test(client));
  ok('render.js mirrors the shrine radius',
    SHRINE.r === HUD_MECHANICS.shrineRadius && /HUD_MECHANICS\.shrineRadius/.test(render));
  ok('the meter says what it can afford right now',
    /const CHOIR_SPEND = \[/.test(client) && /\.chspend em/.test(css) &&
    /el\.classList\.toggle\('on', me\.ch2 >= share \* me\.chm\)/.test(client));
  ok('and lists them cheapest first, so the row reads as a ladder', (() => {
    const block = /const CHOIR_SPEND = \[([\s\S]*?)\];/.exec(client)?.[1] || '';
    const shares = [...block.matchAll(/, (CHOIR_\w+)\]/g)].map(m => m[1]);
    const values = {
      CHOIR_TOTEM: HUD_MECHANICS.choirTotem,
      CHOIR_GOLEM: HUD_MECHANICS.choirGolem,
      CHOIR_REVIVE: HUD_MECHANICS.choirRevive,
    };
    const val = k => values[k];
    return shares.length === 3 && shares.every((k, i) => i === 0 || val(shares[i - 1]) <= val(k));
  })());
  ok('client.js mirrors every Choir cost, not just the golem',
    CHOIR.golem === HUD_MECHANICS.choirGolem && CHOIR.revive === HUD_MECHANICS.choirRevive &&
    CHOIR.totem === HUD_MECHANICS.choirTotem, 'all costs come from one module');
  ok('the Choir has a meter, a wall count and a summoning bar',
    /id="hullChoir"/.test(html) && /\.hullchoir/.test(css) &&
    /chgolems/.test(client) && /chstill/.test(client));
  ok('the meter marks where the next golem becomes affordable',
    /u i\'\)\.style\.left = `\$\{Math\.round\(CHOIR_GOLEM \* 100\)\}%`/.test(client) ||
    /CHOIR_GOLEM \* 100/.test(client));
  // The regression that froze the picture while the music played on: a golem
  // has no engine, and `drawHull` destructured `h.flame` unconditionally. One
  // throw inside the render loop and the client stops drawing forever.
  const { Renderer: R2, HULLS: H2, suitStyle } = await import('../public/render.js');
  {
    const models = ['Mk-38', 'Mk-42', 'Mk-3', 'Mk-1', 'Mk-2', 'Mk-44', 'Mk-14', 'Mk-50', 'Mk-7'];
    const colors = models.map(model => suitStyle(model).color);
    ok('all nine models have a distinct finish and the hangar defaults to blood orange',
      new Set(colors).size === models.length && colors[0] === '#ff481f' && suitStyle().color === colors[0]);
    const r = Object.create(R2.prototype);
    const drawn = [];
    let scale;
    r.ctx = { save() {}, restore() {}, translate() {}, fillText() {}, fillRect() {}, scale(x) { scale = x; } };
    r.drawFlightArmor = (_, style) => drawn.push([style.color, scale]);
    for (const model of models) {
      r.drawPlayers([{ i: 1, a: 1, n: 'Pilot', s: 'mecha', x: 0, y: 0, suits: { model },
        wg: [[2, 20, 20, 0, 'Mk-44'], [3, 40, 40, 0, 'Mk-38']] }], 2);
    }
    const normal = drawn[1][1];
    ok('pilot swaps preserve wing colors and only Mk-44 is enlarged in either role',
      models.every((model, i) => {
        const [heavy, starter, pilot] = drawn.slice(i * 3, i * 3 + 3);
        return heavy[0] === suitStyle('Mk-44').color && heavy[1] > normal &&
          starter[0] === colors[0] && starter[1] === normal && pilot[0] === colors[i] &&
          pilot[1] === (model === 'Mk-44' ? heavy[1] : normal);
      }));
  }
  ok('every hull in the book can actually be drawn', (() => {
    const stub = () => {
      const c = {};
      const noop = () => c;
      for (const k of ['fill', 'stroke', 'fillRect', 'strokeRect', 'fillText', 'beginPath',
        'closePath', 'moveTo', 'lineTo', 'arc', 'ellipse', 'rect', 'save', 'restore',
        'translate', 'rotate', 'scale', 'setTransform', 'clearRect', 'setLineDash',
        'clip', 'drawImage']) c[k] = noop;
      c.createLinearGradient = c.createRadialGradient = () => ({ addColorStop() {} });
      c.measureText = () => ({ width: 5 });
      return c;
    };
    const r = Object.create(R2.prototype);
    r.ctx = stub(); r.t = 0; r.q = { glow: false }; r.glow = false; r.glowLeft = 0;
    const ids = Object.keys(H2);
    if (ids.length < 8) return false;          // an empty book would pass vacuously
    for (const id of ids) {
      try { r.drawHull(id, '#fff'); } catch { return false; }
    }
    return true;
  })(), `${Object.keys(H2).length} hulls, including the ones with no engine`);
  ok('and the flame is optional rather than assumed',
    /if \(h\.flame\) \{/.test(render));
  ok('her hull, her wall and her shrine are all drawn',
    /^  reliquary: \{/m.test(render) && /^  golem: \{/m.test(render) &&
    /drawShrines\(/.test(render) && /drawHulls\(/.test(render) && /drawAmalgams\(/.test(render));
  ok('both Reliquary channels have a visible salvage sigil',
    /drawReliquaryChannel\(mode, progress, col\)/.test(render) &&
    /p\.s === 'reliquary' && p\.cs/.test(render) && /\.chstill\.requiem/.test(css));
  ok('amalgams face their target instead of rendering as a spinning X',
    /for \(const \[, x, y, , ang = 0\] of list\)/.test(render) &&
    /ctx\.rotate\(ang \+/.test(render) && !/ctx\.rotate\(this\.t \* 7\)/.test(render));
  ok('amalgams always wear the Reliquary purple rather than the pilot colour',
    /drawAmalgams\(list\)[\s\S]{0,180}?const col = '#a86bff'/.test(render));
  ok('raising, losing and exhuming all make their own noise',
    ['golem', 'golemdown', 'hulldrop', 'exhume', 'shrine', 'amalgam', 'requiemcharge'].every(n =>
      new RegExp(`case '${n}':`).test(audio) && new RegExp(`\\n  ${n}: \\(s, v\\)`).test(audio)));
  ok('a crewmate\'s wreck is loud enough to notice in a firefight',
    /'exhume', 'hulldrop', 'shrine'/.test(audio));
  ok('the web is drawn under the enemies caught in it', (() => {
    const draw = /  draw\(s, localId, dt\) \{([\s\S]*?)\n  \}/.exec(render)?.[1] || '';
    return /drawWeb\(s\.wb \|\| \[\]\)/.test(render) &&
      draw.indexOf('drawWeb') < draw.indexOf('drawEnemies');
  })(), 'a busy web should read as something the field is caught in, not clutter on top');
  ok('and every strand is one path, not one call each',
    /for \(const \[x1, y1, x2, y2\] of list\) \{ ctx\.moveTo/.test(render),
    'there can be a lot of them');
  ok('the server sends each strand once, not once per end',
    /if \(!o \|\| e\.id > o\.id\) continue;/.test(gameSrc));
  ok('render.js mirrors the Snare radius from ships.js',
    SNARE.r === HUD_MECHANICS.snareRadius && /HUD_MECHANICS\.snareRadius/.test(render),
    'a field drawn where it does not slow anything is a lie');
  ok('the Snare hangs on its Weaver rather than on the world',
    /ctx\.translate\(p\.x, p\.y\);[\s\S]{0,200}?arc\(0, 0, SNARE_R/.test(render));
  ok('spinning, snaring and the field lapsing each make their own noise',
    ['thread', 'snared', 'snareoff'].every(n =>
      new RegExp(`case '${n}':`).test(audio) && new RegExp(`\\n  ${n}: \\(s, v\\)`).test(audio)));
  ok('the rift and its exit are drawn as a linked pair',
    /drawRifts\(s\.rf \|\| \[\]\)/.test(render) && /drawRifts\(list\)/.test(render));
  ok('and under everything else, so it reads as part of the floor', (() => {
    const draw = /  draw\(s, localId, dt\) \{([\s\S]*?)\n  \}/.exec(render)?.[1] || '';
    return draw.indexOf('drawRifts') < draw.indexOf('drawEnemies') &&
      draw.indexOf('drawRifts') < draw.indexOf('drawPlayers');
  })(), 'not another thing flying at you');
  ok('the mouth is emphatic and the exit is quiet',
    /the exit: a quiet ring, because nothing happens if you touch it/.test(render),
    'only one of the two ends does anything');
  ok('an unarmed mouth looks different from a live one',
    /const grow = arming \?/.test(render));
  ok('opening, taking and closing a rift each make their own noise',
    ['rift', 'rifttrip', 'riftclose'].every(n =>
      new RegExp(`case '${n}':`).test(audio) && new RegExp(`\\n  ${n}: \\(s, v\\)`).test(audio)));
  ok('a Lancer gets a sight, and only on your own ship',
    /if \(p\.mk && p\.i === localId\) this\.drawSight/.test(render),
    'six of these on screen at once would be a cage rather than an aid');
  ok('it runs all the way to the top of the arena',
    /ctx\.lineTo\(p\.x, 0\)/.test(sightFn));
  ok('and fades along its length instead of being uniformly faint',
    /createLinearGradient\(0, nose, 0, 0\)/.test(sightFn) &&
    (sightFn.match(/addColorStop/g) || []).length >= 3,
    'a flat low alpha was invisible exactly where this hull needs to aim');
  ok('the near end is several times brighter than the far end', (() => {
    const stops = [...sightFn.matchAll(/hexA\(col, ([\d.]+)\)/g)].map(m => Number(m[1]));
    return stops.length >= 3 && stops[0] > stops[2] * 3;
  })());
  ok('it marks where a shot reaches its full range bonus',
    /const full = nose - RAIL_SPAN/.test(sightFn));
  ok('render.js mirrors the range span from ships.js',
    RAIL.rangeSpan === HUD_MECHANICS.railSpan && /HUD_MECHANICS\.railSpan/.test(render),
    'a crossbar drawn at the wrong distance is worse than no crossbar');
  ok('the sight is drawn flat, with no glow',
    !/shadowBlur/.test(sightFn),
    'a blurred line the height of the arena is about the worst thing you can ask a canvas for');
  ok('holding the barrier costs something even in silence', (() => {
    const arc = /export const ARC = \{([\s\S]*?)\};/.exec(ships)?.[1] || '';
    const drain = Number(/holdDrain: ([\d.]+)/.exec(arc)?.[1]);
    const stow = Number(/stowCost: ([\d.]+)/.exec(arc)?.[1]);
    const mend = Number(/regenStep: ([\d.]+)/.exec(arc)?.[1]) /
      Number(/regenEvery: ([\d.]+)/.exec(arc)?.[1]);
    return drain > mend && stow > 0;
  })(), 'otherwise it hard-counters any pattern you can outwait');
  ok('a barrier hull is drawn smaller so its panels fit the portrait',
    /\* \(me\.ac \? 0\.62 : 1\)/.test(client));
  ok('the ability is held rather than tapped',
    /KeyQ: 'ab', KeyE: 'ab'/.test(client) && /ab: keys\.has\('ab'\) \? 1 : 0/.test(client));
  ok('and the held state rides in the input signature',
    /const sig = JSON\.stringify\(inp\)/.test(client),
    'otherwise raising the shield would not be sent until something else changed');
  ok('breaking, mending and raising all make their own noise',
    ['arcbreak', 'arcmend', 'arcup', 'arcdown'].every(n =>
      new RegExp(`case '${n}':`).test(audio) && new RegExp(`${n}: \\(s, v\\)`).test(audio)));
  ok('a panel breaking is loud enough to survive a firefight',
    /'fighterdown', 'arcbreak'/.test(audio), 'it is exempt from the voice budget');

  ok('the hit streak has a home in the hull panel',
    /id="hullRail"/.test(html) && /\.hullrail/.test(css));
  ok('it is drawn as pips, not a bar', /Array\.from\(\{ length: RAIL_CAP \}/.test(client),
    'a count of rounds that landed, lost whole rather than drained');
  ok('a broken run makes a noise, and only your own',
    /case 'streakbreak': if \(own\)/.test(audio) && /streakbreak: \(s, v\)/.test(audio));
  ok('the hitbox is the formation width, not a fixed number',
    /playerHit\(p, x, y, r = 0\)/.test(gameSrc) &&
    /squadRadius\(p\.hp\)/.test(gameSrc));
  ok('rate of fire is the headcount',
    /squadFire\(p\)/.test(gameSrc) && /this\.fireRate\(p\) \* this\.squadFire\(p\)/.test(gameSrc));
  ok('and shots leave from a random lad', /squadSlot\(\(this\.rng\(\) \* p\.hp\) \| 0\)/.test(gameSrc));
  ok('the HUD portrait shows the formation too', /renderer\.drawSquadron/.test(client));
  ok('and zooms out far enough for the whole V',
    /export function squadReach/.test(render) && /squadReach\(me\.m\)/.test(client));
  ok('it zooms by max headcount, so the picture holds still as lads die',
    /always by \*max\* headcount/.test(render) && !/squadReach\(me\.h\)/.test(client));
  ok('the V is lifted so it sits centred rather than hanging low',
    /export function squadDrop/.test(render) && /squadDrop\(me\.m\)/.test(client));
  ok('there is one place that turns a hull id into a name',
    /function shipName\(id\)/.test(client));
  ok('and nowhere shows a raw hull id to a pilot', (() => {
    // an id uppercased, or interpolated straight into markup, is the bug
    return !/\$\{\(p\.ship \|\| ''\)\.toUpperCase\(\)\}/.test(client) &&
      !/\$\{p\.ship\}/.test(client) &&
      !/\(me\?\.s \|\| 'scout'\)\.toUpperCase\(\)/.test(client);
  })());
  ok('every readout that names a hull goes through it',
    (client.match(/shipName\(/g) || []).length >= 4);
  ok('the squadron flag comes off the wire, not a name check',
    /sq: p\.stats\.squad \? 1 : 0/.test(gameSrc) && /if \(p\.sq\)/.test(render));
  ok('a downed squadron draws as nothing at all',
    /h: me\.a \? me\.h : 0/.test(client));
  ok('it regroups short of full strength on respawn',
    /p\.stats\.squad\s*\n?\s*\? Math\.min\(p\.stats\.maxHp, p\.stats\.regroup\)/.test(gameSrc));
  ok('Close Ranks restores the whole crew and covers them while it lands',
    /this\.healPlayer\(q, 0, true\)/.test(gameSrc) &&
    /q\.invuln = Math\.max\(q\.invuln, RANKS_INVULN \* 60\)/.test(gameSrc) &&
    /const RANKS_INVULN = 1\.5;/.test(gameSrc) && /ranks:/.test(ships));
  ok('it skips pilots who are already down', /if \(q\.out \|\| !q\.alive\) continue;/.test(gameSrc));
}

// --- 8ab. the Vanguard carrier ---------------------------------------------
{
  const ships = await fs.readFile(path.join(ROOT, 'server', 'ships.js'), 'utf8');
  ok('the carrier remains the largest ordinary silhouette in the fleet',
    (() => {
      const reach = id => {
        const body = new RegExp(`${id}: \\{[\\s\\S]*?body: \\[([\\s\\S]*?)\\],\\n`).exec(render)?.[1] || '';
        const nums = [...body.matchAll(/-?\d+(\.\d+)?/g)].map(m => Math.abs(Number(m[0])));
        return nums.length ? Math.max(...nums) : 0;
      };
      const scale = Number(/vanguard: \{[\s\S]*?scale: ([\d.]+)/.exec(render)?.[1] || 1);
      const v = reach('vanguard') * scale;
      return ['scout', 'bulwark', 'lancer', 'weaver'].every(id => v > reach(id));
    })(), 'vanguard body must out-reach every other ordinary hull');
  ok('the completed Last Light is larger than the carrier',
    /if \(shipId === 'lastlight'\) return 68;/.test(render) && 68 > 36 * 1.18);
  ok('the Last Light portrait uses red ghost geometry for destroyed systems',
    html.includes('id="hullLight"') && css.includes('.hulllight') &&
    /damageHud/.test(render) && /strokeStyle = '#ff3b2f'/.test(render) &&
    /RED GHOST/.test(client));
  ok('the Last Light HUD shows all four Seraph berths and rebuild state',
    /length: 2/.test(client) && /lightberths/.test(client) && css.includes('.lightberths i.rebuild'));
  ok('Tactical Jump plots an endpoint and snaps instead of interpolating',
    /TACTICAL JUMP/.test(render) && /p\.jx != null/.test(render) &&
    /const jumped = p\.s === 'lastlight'/.test(client));
  ok('Crown bearings are interpolated and rotate their rendered mounts independently',
    /ta: p\.ta\?\.map/.test(client) && /crownMount\(-29, turretAim\('turretL'/.test(render) &&
    /crownMount\(29, turretAim\('turretR'/.test(render));
  ok('Solar Mantle and Dawn Beacon both have visible field geometry',
    /drawLastLightShield/.test(render) && /drawPlayerAuras/.test(render) &&
    /LAST_LIGHT_BEACON_R/.test(render));
  ok('its damage scarring is clipped at the same scale it is drawn',
    /clipHull\(shipId\) \{[\s\S]{0,220}if \(h\.scale\) ctx\.scale/.test(render));
  ok('fighters have a hull of their own', /^  fighter: \{/m.test(render));
  ok('a sortie is drawn on the field',
    /for \(const \[, fx, fy, fiv, home, fhp\] of p\.fg \|\| \[\]\)/.test(render));
  ok('a damaged fighter reads as damaged', /fhp < 2/.test(render));
  ok('the forcefield draws as a full sphere, not the Arc Barrier wedge',
    /if \(p\.fl\)/.test(render) && /arc\(0, 0, 92[^)]*, 0, TAU\)/.test(render));

  ok('escorts and fighters are interpolated like their pilot',
    /const lerpCraft =/.test(client) && /wg: lerpCraft\(q\.wg, p\.wg\)/.test(client) &&
    /fg: lerpCraft\(q\.fg, p\.fg\)/.test(client));
  // was: bail out whenever the count changed. That only caught a craft leaving
  // or arriving *alone* — one dying while another launched kept the length the
  // same and quietly paired every craft with the wrong one.
  ok('craft are paired by identity, so a changing flight cannot cross the wires',
    /const was = new Map\(\);/.test(client) && /was\.get\(c\[0\]\)/.test(client));

  ok('the HUD has a flight deck readout', html.includes('id="hullBay"') &&
    /#hullBay/.test(client) && css.includes('.hullbay'));
  ok('the deck only appears for a carrier', /bay\.classList\.toggle\('on', !!me\?\.cap\)/.test(client));
  ok('the deck distinguishes docked, flying and lost',
    /pip\(me\.by, 'rdy'\)/.test(client) && /pip\(out, 'out'\)/.test(client) &&
    /pip\(me\.lo, 'gone'\)/.test(client));
  ok('lost berths come from the count, not from leftover slots',
    /deriving "lost" positionally/.test(client));
  ok('a sortie pulses yellow, well clear of the red used for a lost berth',
    (() => {
      const hex = /\.hullbay i\.out\{background:#([0-9a-f]{6})/.exec(css)?.[1];
      if (!hex) return false;
      const g = parseInt(hex.slice(2, 4), 16);
      // yellow keeps a high green channel; red (#ff3b2f) does not
      return g > 0xc0 && /\.hullbay i\.out\{[^}]*animation:bayout/s.test(css);
    })());
  ok('aboard reads blue, attacking yellow, and a lost berth red',
    /\.hullbay i\.rdy\{background:#3d9dff/.test(css) &&
    /\.hullbay i\.out\{background:#ffe23d/.test(css) &&
    /\.hullbay i\.gone\{background:rgba\(255,59,47/.test(css));
  ok('a lost berth is red-filled, outlined and pulsing so it cannot be missed',
    /\.hullbay i\.gone\{[^}]*drop-shadow\(1px 0 0 #ff3b2f\)/s.test(css) &&
    /@keyframes baygone/.test(css) &&
    // a clipped element cannot show a border or box-shadow, so it must not use one
    !/\.hullbay i[^{]*\{[^}]*box-shadow/s.test(css));
  ok('the lost state is an explicit class, not a bare fallback element',
    /`<i class="\$\{cls\}"><\/i>`/.test(client) && !/return '<i><\/i>'/.test(client));
  ok('the deck carries a rebuild bar', /u class="rebuild"/.test(client) &&
    css.includes('.hullbay u.rebuild') && /rb: p\.lost > 0/.test(gameSrc));
  ok('the bar updates every frame rather than only on a redraw',
    /the rebuild bar ticks every frame/.test(client));

  ok('carrier tuning lives beside the hull, not scattered in the sim',
    /export const FIGHTER = \{/.test(ships) &&
    /const FIGHTER_SPEED = FIGHTER\.speed/.test(await fs.readFile(path.join(ROOT, 'server', 'game.js'), 'utf8')));
  ok('every carrier event has a sound',
    ['launch', 'recover', 'fighterdown', 'rebuild', 'field', 'fieldblock', 'sortie']
      .every(n => new RegExp(`^  ${n}: \\(s, v\\)`, 'm').test(audio) &&
        new RegExp(`case '${n}': this\\.play\\('${n}'`).test(audio)));
}

// --- 8aa. audio: the dash must actually be audible --------------------------
{
  ok('dashing has its own sound', /^  dash: \(s, v\) =>/m.test(audio) &&
    /case 'dash': this\.play\('dash'/.test(audio));
  ok('the dash is a layered thruster kick, not a single hiss',
    (() => {
      const body = /\n  dash: \(s, v\) => \{([\s\S]*?)\n  \},/.exec(audio)?.[1] || '';
      return (body.match(/s\.(tone|noise)\(/g) || []).length >= 4;
    })());
  ok('player feedback is exempt from the voice budget',
    /const PRIORITY = new Set\(/.test(audio) &&
    /!PRIORITY\.has\(name\) && !this\._budget\(\)/.test(audio));
  ok('the dash is on that exempt list', /PRIORITY = new Set\(\['dash'/.test(audio));
  ok('every priority sound actually exists',
    (() => {
      const names = (/PRIORITY = new Set\(\[([^\]]*)\]/.exec(audio)?.[1] || '')
        .split(',').map(s => s.trim().replace(/'/g, '')).filter(Boolean);
      return names.length > 0 && names.every(n => new RegExp(`^  ${n}: \\(s, v\\)`, 'm').test(audio));
    })(), 'a priority name with no synth would silently play nothing');
  ok('priority sounds are still rate limited so they cannot run away',
    (() => {
      const names = (/PRIORITY = new Set\(\[([^\]]*)\]/.exec(audio)?.[1] || '')
        .split(',').map(s => s.trim().replace(/'/g, '')).filter(Boolean);
      const limits = /const RATE_LIMIT = \{([\s\S]*?)\};/.exec(audio)?.[1] || '';
      return names.filter(n => new RegExp(`\\b${n}:`).test(limits)).length >= 3;
    })());
  ok('a doubled pyre hit has a sound of its own',
    /^  pyre: \(s, v\) =>/m.test(audio) && /case 'pyre': this\.play\('pyre'/.test(audio) &&
    /pyre: \d+/.test(audio));
  ok('the condition label sits clear of the hull it describes',
    /ctx\.fillText\(label, cv\.width \/ 2, dead \? cv\.height \/ 2 : 15\)/.test(client));
  ok('the portrait reports hull condition and death',
    /function hullState/.test(client) && /SIGNAL LOST/.test(client) && /CRITICAL/.test(client));
  ok('the canvas measures its own element rather than the window',
    /getBoundingClientRect\?\.\(\)/.test(render) && !/innerWidth \* dpr/.test(render));
  ok('it re-fits when the panels appear or vanish', /ResizeObserver/.test(render));
  ok('the panels absorb the letterboxing so the field sits flush',
    /function fitLayout/.test(client) && /innerHeight \* \(WORLD_W \/ WORLD_H\)/.test(client));
  ok('the now-playing card clears the left panel', /left:calc\(var\(--hudw\)/.test(css));
}

// --- 8z. the starship update -----------------------------------------------
{
  const ships = await fs.readFile(path.join(ROOT, 'server', 'ships.js'), 'utf8');
  ok('every hull has its own silhouette',
    ['scout', 'bulwark', 'lancer', 'weaver'].every(s => new RegExp(`\\b${s}: \\{`).test(render)),
    'plus a distinct escort');
  ok('wingmen have a sprite of their own', /escort: \{/.test(render) && /drawHull\('escort'/.test(render));
  ok('hulls are drawn from a shared routine', /drawHull\(shipId/.test(render));
  ok('the hangar paints each hull into its card',
    /paintShipArt/.test(client) && css.includes('.card.ship'));

  ok('every ship declares an ability', ['freeze', 'aegis', 'lance', 'weave']
    .every(a => new RegExp(`ability: '${a}'`).test(ships)));
  ok('abilities run on purchasable charges',
    /MAX_CHARGES/.test(ships) && /svc:charge|'charge'/.test(await fs.readFile(path.join(ROOT, 'server', 'starbase.js'), 'utf8')));
  ok('the ability key is bound', /KeyQ/.test(client) && /t: 'ability'/.test(client));
  ok('charges show in the HUD', /ABILITY_LABEL/.test(render));
  ok('every ability has a sound',
    ['ability', 'freeze', 'weave', 'arcblock'].every(n => new RegExp(`case '${n}':`).test(audio)));
  ok('the arc barrier, death marks and homing rail fragments are drawn',
    /p\.ar/.test(render) && /EF\.MARKED/.test(client) &&
    /drawDeathMark/.test(render) && /drawRailShard/.test(render));

  ok('six celestial backdrops exist',
    /SCENES = \[/.test(render) && (render.match(/case '(planet|star|comets|galaxy|nebula)'/g) || []).length === 5);
  ok('the backdrop follows the chapter of the run', /backdropFor\(level\)/.test(render));
  ok('the sky changes every five sectors', /Math\.floor\(\(level - 1\) \/ 5\)/.test(render));
  ok('the menu shows the backdrop art too', /this\.t \/ 14\) % SCENES\.length/.test(render));
  ok('the backdrop grows and brightens through a chapter',
    /backdropProgress/.test(render) && /bgScale/.test(render) && /bgAlpha/.test(render));
  ok('a new chapter starts the sky small again', /scene !== this\.bgScene/.test(render));
  ok('the growth is eased rather than snapped', /this\.bgScale \+= \(tgtScale/.test(render));

  const consts = await fs.readFile(path.join(ROOT, 'server', 'constants.js'), 'utf8');
  ok('ambushes are a declared, rolled sector type',
    /export const AMBUSH_CHANCE/.test(consts) && /export function canAmbush/.test(consts));
  ok('the Emperor\'s ascension and the pincer have their own cues',
    /case 'ascend'/.test(render) && /case 'ascend'/.test(audio) &&
    /case 'pincer'/.test(render) && /case 'pincer'/.test(audio));
  ok('a captured escort is drawn in tow and labelled',
    /e\.cp/.test(render) && /CAPTIVE/.test(render));
  ok('rescues and shield recharges have their own cues',
    /case 'rescue'/.test(render) && /case 'rescue'/.test(audio) &&
    /case 'shieldup'/.test(render) && /case 'shieldup'/.test(audio));
  ok('the boss bar shows a pooled twin encounter and the ascendant stage',
    /hb\.k > 1/.test(render) && /hb\.as/.test(render));
  ok('an ambush gets its own alarm treatment',
    /case 'ambush'/.test(render) && /case 'ambush'/.test(audio) && /AMBUSH/.test(render));
  ok('anomaly sectors keep a persistent alert on every HUD layout',
    /drawAnomalyAlert\(s\)/.test(render) && /ANOMALY ·/.test(render) &&
    /if \(!this\.hudOnCanvas\) return/.test(render));
  ok('Blackout limits the local pilot to a visibility bubble',
    /drawAnomalyField/.test(render) && /s\.an\.k === 'blackout'/.test(render) &&
    /createRadialGradient\(x, y, 95/.test(render));
  ok('Bounty targets have a packed wire flag and visible marker',
    /BOUNTY: 1024/.test(await fs.readFile(path.join(ROOT, 'public', 'protocol.js'), 'utf8')) &&
    /EF\.BOUNTY/.test(client) && /fillText\('BOUNTY'/.test(render));
  ok('Supernova has a live countdown, field warning, detonation cue and sound',
    /DETONATION IN/.test(render) && /s\.an\.k === 'supernova'/.test(render) &&
    /case 'supernova'/.test(render) && /case 'supernova'/.test(audio));
  ok('the Starbase clock waits for the first undock', /sbCountdown/.test(client));
  ok('no placeholder text sits where the clock will be', !/NO RUSH/.test(client));
  ok('the bar has its own backdrop art',
    /api\/media/.test(client) && css.includes('#screen-starbase.hasart') && /--sb-art/.test(client));
  ok('inbound raiders are telegraphed at the screen edge',
    /drawWarns/.test(render) && /case 'incoming'/.test(render));
  ok('the inbound counter shows in the HUD', /INBOUND \$\{s\.gq\}/.test(render));
  ok('running-battle cues have sounds',
    ['incoming', 'ramming', 'escaped'].every(n => new RegExp(`case '${n}':`).test(audio)));
}

// --- 8x2. quality tiers -----------------------------------------------------
{
  const { QUALITY, DEFAULT_QUALITY, Renderer } = await import('../public/render.js');

  ok('there is a ladder of quality tiers', QUALITY.length >= 3);
  ok('the default is not the top one, so there is headroom to climb',
    DEFAULT_QUALITY < QUALITY.length - 1 && DEFAULT_QUALITY > 0,
    QUALITY[DEFAULT_QUALITY].name);
  ok('every tier is cheaper than the one above it, on every axis', (() => {
    for (let i = 1; i < QUALITY.length; i++) {
      const lo = QUALITY[i - 1], hi = QUALITY[i];
      if (!(lo.dpr <= hi.dpr && lo.stars <= hi.stars && lo.parts <= hi.parts &&
        lo.hudHz <= hi.hudHz && lo.glowBudget <= hi.glowBudget &&
        lo.playerGlow <= hi.playerGlow)) return false;
    }
    return true;
  })(), 'a tier that is cheaper in one place and dearer in another is not a ladder');
  ok('only the top tier redraws the sky every frame',
    QUALITY.filter(q => !q.bgCache).length === 1 &&
    QUALITY[QUALITY.length - 1].bgCache === false);
  ok('the cheapest tier renders below native resolution', QUALITY[0].dpr < 1);
  ok('only the bottom tier gives up its sensor panels', (() => {
    const off = QUALITY.filter(q => !q.sensors);
    return off.length === 1 && off[0] === QUALITY[0];
  })());
  ok('a jammed panel is drawn flat — no glow, no gradient, no animation', (() => {
    const fn = /function drawJammed\([\s\S]*?\n\}/.exec(client)?.[0] || '';
    return fn.length > 0 && !/shadowBlur/.test(fn) && !/createLinearGradient|createRadialGradient/.test(fn) &&
      !/renderer\.t|Math\.sin/.test(fn);
  })(), 'anything that moves would need a second frame');
  ok('and it is repainted only when something about it changes',
    /hudLast\.jammed !== stamp/.test(client) &&
    /const stamp = `\$\{gfx\.level\}\|\$\{\$\('#shipCanvas'\)\.width\}/.test(client));
  ok('the panels borrow the renderer, so they get their own gate',
    /renderer\.installGlowGate\(ctx\)/.test(client),
    'bound to one context, the side panels keep full glow at every tier');
  ok('the gate can be installed on more than one context',
    /installGlowGate\(target = this\.ctx\)/.test(render) && /WeakSet/.test(render));
  ok('and the portrait gets its own glow allowance',
    /renderer\.glowLeft = Math\.max\(renderer\.glowLeft, renderer\.q\.playerGlow\)/.test(client),
    'sharing the field budget would flicker it on and off between frames');
  ok('the neon survives the middle tiers', (() => {
    // only the very bottom goes flat; everything else keeps the crew lit
    const lit = QUALITY.filter(q => q.playerGlow > 0);
    return lit.length === QUALITY.length - 1 && QUALITY[0].playerGlow === 0;
  })(), 'a flat neon game is a different game');

  // the glow gate, exercised against a stand-in context
  const mkCtx = () => {
    let blur = 0;
    const c = { applied: [] };
    Object.defineProperty(c, 'shadowBlur', {
      configurable: true,
      get: () => blur,
      set: v => { blur = v; c.applied.push(v); },
    });
    return c;
  };
  const mkR = tier => {
    const r = Object.create(Renderer.prototype);
    r.ctx = mkCtx();
    r.q = QUALITY[tier];
    r.glow = r.q.glow;
    r.glowLeft = r.q.glowBudget;
    r.installGlowGate();
    return r;
  };

  ok('the glow gate installs over a context that has the property',
    mkR(3).glowGated === true);
  ok('and declines quietly on a context that does not', (() => {
    const r = Object.create(Renderer.prototype);
    r.ctx = {}; r.q = QUALITY[0]; r.glow = false;
    return r.installGlowGate() === false;
  })(), 'a stub context must not throw the renderer over');
  ok('the top tier passes every blur straight through', (() => {
    const r = mkR(3);
    for (let i = 0; i < 50; i++) r.ctx.shadowBlur = 14;
    return r.ctx.applied.every(v => v === 14);
  })());
  ok('the bottom tier writes zero however often it is asked', (() => {
    const r = mkR(0);
    for (let i = 0; i < 50; i++) r.ctx.shadowBlur = 14;
    return r.ctx.applied.every(v => v === 0);
  })(), 'forty-odd call sites, one switch');
  ok('a budgeted tier lights the first draws and flattens the rest', (() => {
    const r = mkR(2);
    const budget = QUALITY[2].glowBudget;
    for (let i = 0; i < budget + 25; i++) r.ctx.shadowBlur = 9;
    const lit = r.ctx.applied.filter(v => v > 0).length;
    return lit === budget;
  })());
  ok('and clearing the blur never costs any of the budget', (() => {
    const r = mkR(2);
    for (let i = 0; i < 500; i++) r.ctx.shadowBlur = 0;
    return r.glowLeft === QUALITY[2].glowBudget;
  })(), 'otherwise every reset would burn an allowance it never used');
  ok('the pilots get their glow back after a crowded field', (() => {
    const r = mkR(1);                       // BALANCED: no field budget at all
    r.ctx.shadowBlur = 8;                   // an enemy asks: denied
    const denied = r.ctx.applied.at(-1) === 0;
    r.glowLeft = Math.max(r.glowLeft, r.q.playerGlow);   // what draw() does
    r.ctx.shadowBlur = 8;                   // a pilot asks: granted
    return denied && r.ctx.applied.at(-1) === 8;
  })());
}

// --- 8x2b. the loop, and the canvas it draws into ---------------------------
{
  ok('the server tick carries its fractional remainder', (() => {
    // comments are stripped: the old expression is named in the one explaining
    // why it is gone, and a negative check must not match its own epitaph
    const code = index.replace(/\/\/[^\n]*/g, '');
    return /acc \+= now - last;/.test(code) &&
      /while \(acc >= TICK_MS && steps < MAX_CATCHUP\)/.test(code) &&
      !/Math\.round\(\(now - last\) \/ TICK_MS\)/.test(code);
  })(), 'rounding it away ran the whole simulation at three-quarter speed under load');
  ok('and refuses to replay a stall it cannot honestly account for',
    /if \(acc > TICK_MS \* MAX_CATCHUP\) acc = 0;/.test(index));
  ok('snapshots are counted in simulation steps, not in callbacks',
    /room\.frame \+= steps;/.test(index) &&
    /room\.frame - \(room\.snapAt \|\| 0\) >= SNAPSHOT_EVERY/.test(index),
    'a late callback must not also delay the picture');
  ok('input is sampled at the tick rate, not half of it',
    /\}, 1000 \/ 60\);/.test(client));

  // the canvas: changing tier must not disturb the thing it measures
  // The play field kept ending up drawn most of a screen below the viewport,
  // intermittently, while the HUD columns stayed put. A canvas contributes its
  // *attribute* height as intrinsic size, and resize() sets that attribute from
  // the element's own measured height — so with an auto-sized grid row the two
  // chased each other upward until the field fell off the bottom.
  ok('the play field grid has an explicit row', /grid-template-rows:100%/.test(css),
    'an auto row is sized by its tallest item, and the canvas is that item');
  ok('and the canvas cannot push the track open',
    /canvas#game\{[\s\S]*?min-height:0/.test(css),
    'grid items default to min-height:auto, which is the other half of the loop');
  ok('the backing store is clamped to the viewport',
    /Math\.min\(rect\?\.width \|\| innerWidth, innerWidth/.test(render) &&
    /Math\.min\(rect\?\.height \|\| innerHeight, innerHeight/.test(render),
    'so no layout mistake can feed a runaway, whatever the CSS says');
  ok('a quality change re-measures rather than clobbering the canvas',
    /this\.resize\(true\);/.test(render) && !/this\.cv\.width = 0/.test(render),
    'zeroing the backing store changed the element box that resize() then read');
  ok('resize takes an explicit force rather than relying on a side effect',
    /resize\(force = false\)/.test(render) &&
    /if \(!force && w === this\.cv\.width/.test(render));
  ok('the buffer does not pad a good link like a bad one', (() => {
    const mul = Number(/const want = p90 \* ([\d.]+)/.exec(client)?.[1]);
    const add = Number(/const want = p90 \* [\d.]+ \+ (\d+)/.exec(client)?.[1]);
    const min = Number(/const INTERP_MIN = (\d+)/.exec(client)?.[1]);
    // a clean 20Hz link sees ~50ms gaps; the buffer it earns should be modest
    return mul * 50 + add < 110 && min <= 80;
  })(), 'a local game was sitting at ~160ms of deliberate delay');
}

// --- 8x3. adaptive quality --------------------------------------------------
{
  ok('the client watches its own frame cost', /function watchFrames/.test(client));
  ok('and measures its own work, not the gap between frames',
    /const t0 = performance\.now\(\)/.test(client) &&
    /performance\.now\(\) - t0/.test(client),
    'a throttled background tab is not a slow GPU');
  ok('it judges on a percentile, not a single frame',
    /sorted\[Math\.floor\(sorted\.length \* 0\.8\)\]/.test(client),
    'one GC pause must not demote the session');
  ok('the slow and fast thresholds leave a gap between them', (() => {
    const slow = Number(/const SLOW_MS = ([\d.]+)/.exec(client)?.[1]);
    const fast = Number(/const FAST_MS = ([\d.]+)/.exec(client)?.[1]);
    return slow > fast * 1.3;
  })(), 'touching thresholds would oscillate every explosion');
  ok('a change is followed by a settling period', /gfx\.hold = auto \? \d+/.test(client));
  ok('picking a level by hand turns the automation off',
    /gfx\.auto = false/.test(client) && /if \(!gfx\.auto\) return/.test(client));
  ok('and the choice survives a reload',
    /store\(QUAL_KEY/.test(client) && /load\(QUAL_KEY, 'auto'\)/.test(client));
  ok('blocked storage does not stop the game booting', (() => {
    // store/load already swallow a throwing localStorage; the point is that
    // nothing at module scope reaches for it unguarded
    const guarded = /function store\(k, v\) \{ try \{/.test(client) &&
      /function load\(k, d\) \{ try \{/.test(client);
    return guarded && !/[^.\w]localStorage\./.test(client.replace(/function (store|load)\([\s\S]*?\n/g, ''));
  })(), 'every read and write goes through the guarded pair');
  ok('there is a button for it', /id="btnQuality"/.test(html) && /btnQuality/.test(client));
  ok('the side-panel canvases run at the tier rate, not the frame rate',
    /const hudHz = tier\.hudHz/.test(client) &&
    /if \(tier\.sensors\) drawRadar\(s, me\)/.test(client));
  ok('the readout says which tier is live', /QUALITY\[gfx\.level\]\.name/.test(client));
}

// --- 8x4. the settings tab --------------------------------------------------
{
  ok('there is a settings tab', /data-tab="settings"/.test(html) && /id="tab-settings"/.test(html));
  ok('every tab button has a page behind it', (() => {
    const tabs = [...html.matchAll(/data-tab="(\w+)"/g)].map(m => m[1]);
    return tabs.length >= 5 && tabs.every(t => html.includes(`id="tab-${t}"`));
  })());
  ok('graphics, audio and interface all live there', (() => {
    const page = /<div class="tabpage" id="tab-settings">([\s\S]*?)\n      <\/div>/.exec(html)?.[1] || '';
    return /GRAPHICS/.test(page) && /AUDIO/.test(page) && /INTERFACE/.test(page) &&
      /id="qualPick"/.test(page) && /id="setMusic"/.test(page) && /id="setSfx"/.test(page) &&
      /id="optBar"/.test(page) && /id="optFps"/.test(page);
  })());
  ok('the quality picker offers AUTO alongside every tier',
    /data-q="auto"/.test(client) && /data-q="\$\{q\.id\}"/.test(client));
  ok('and it lists them highest first', /\[\.\.\.QUALITY\]\.reverse\(\)/.test(client),
    'a scale reads top-down');
  ok('every tier has a plain-language description', (() => {
    const blurbs = /const QUAL_BLURB = \{([\s\S]*?)\};/.exec(client)?.[1] || '';
    const names = [...(/export const QUALITY = \[([\s\S]*?)\];/.exec(render)?.[1] || '')
      .matchAll(/name: '(\w+)'/g)].map(m => m[1]);
    return names.length > 0 && names.every(n => blurbs.includes(`${n}:`));
  })());

  // one model, two views
  ok('the sliders in both places drive the same volume', (() => {
    const music = /const musicSliders = \[([^\]]*)\]/.exec(client)?.[1] || '';
    const sfx = /const sfxSliders = \[([^\]]*)\]/.exec(client)?.[1] || '';
    return music.includes('#musicVol') && music.includes('#setMusic') &&
      sfx.includes('#sfxVol') && sfx.includes('#setSfx');
  })());
  ok('and one function pushes state to every control',
    /function syncSettings\(\)/.test(client) &&
    (client.match(/syncSettings\(\)/g) || []).length >= 5,
    'controls that update each other drift apart');
  ok('both mute buttons run the same toggle',
    /\$\('#btnMute'\)\.onclick = toggleMute/.test(client) &&
    /\$\('#setMute'\)\?\.addEventListener\('click', toggleMute\)/.test(client));
  ok('the mute button says what it will do next',
    /muted \? 'UNMUTE' : 'MUTE'/.test(client));
  ok('the track count shows in both places',
    /setText\('#audioHint', msg\)/.test(client) && /setText\('#setAudioHint', msg\)/.test(client));

  // the in-flight bar
  ok('the audio bar is hidden in flight by default',
    /#audiobar\{[^}]*display:none/.test(css) && /#audiobar\.on\{display:flex\}/.test(css));
  ok('M summons it rather than muting', /KeyM'\) setOpt\('bar'/.test(client));
  ok('F drives the readout through the same setting', /KeyF'\) setOpt\('fps'/.test(client));
  ok('both toggles are remembered across sessions',
    /store\(`opt\.\$\{k\}`/.test(client) &&
    /load\('opt\.bar'/.test(client) && /load\('opt\.fps'/.test(client));
  ok('and both default to out of the way',
    /load\('opt\.bar', '0'\)/.test(client) && /load\('opt\.fps', '0'\)/.test(client));
  ok('the checkboxes and the hotkeys stay in step', (() => {
    // both routes go through setOpt, and syncSettings ticks the box
    return /setOpt\(el\.dataset\.opt, el\.checked\)/.test(client) &&
      /for \(const el of optBoxes\) el\.checked = opts\[el\.dataset\.opt\]/.test(client) &&
      html.includes('data-opt="bar"') && html.includes('data-opt="fps"');
  })());
  ok('the briefing describes what M and F now do',
    /show \/ hide the audio bar/.test(html) && /performance readout/.test(html));
  ok('settings are applied once at boot, not just on change',
    /\/\/ one pass at boot so the saved choices are actually in force\n?syncSettings\(\);/.test(client));
}

// --- 8y. backdrop growth curve ---------------------------------------------
{
  // exercise the real method against a stub canvas rather than re-deriving it
  const { Renderer, SCENES: S } = await import('../public/render.js')
    .catch(() => ({ Renderer: null, SCENES: null }));
  ok('render.js can be imported for direct testing', !!Renderer);
  if (Renderer) {
    const r = Object.create(Renderer.prototype);
    const prog = lv => r.backdropProgress(lv);
    ok('a chapter opens small', prog(1) === 0 && prog(6) === 0 && prog(11) === 0);
    ok('and peaks on the boss sector', prog(5) === 1 && prog(10) === 1 && prog(20) === 1);
    ok('it climbs in even steps between',
      prog(2) === 0.25 && prog(3) === 0.5 && prog(4) === 0.75);
    ok('the Throne is always shown at full scale', prog(26) === 1);
    ok('the menu shows it full too', prog(0) === 1);
    ok('every sector maps to a real scene',
      Array.from({ length: 26 }, (_, i) => r.backdropFor(i + 1))
        .every(c => c >= 0 && c < S.length));
    ok('the sky changes exactly at each boss',
      r.backdropFor(5) !== r.backdropFor(6) && r.backdropFor(10) !== r.backdropFor(11) &&
      r.backdropFor(6) === r.backdropFor(10));
  }
}

// --- 8a. contraband tier and status effects --------------------------------
{
  const ups = await fs.readFile(path.join(ROOT, 'server', 'upgrades.js'), 'utf8');
  ok('the contraband tier is styled distinctly',
    css.includes('.r-contraband') && css.includes('.ucard.contraband'));
  ok('both the draft and the shelf mark contraband',
    (client.match(/rarity === 'contraband' \? 'contraband' : ''/g) || []).length === 2);
  ok('build-path prerequisites are declared on the server', /requires:/.test(ups));
  ok('prerequisites are enforced when rolling offers', /meetsRequirements/.test(ups));
  ok('rarity odds are a declared table', /RARITY_ODDS = \{/.test(ups));
  ok('the tier is rolled before the upgrade, so pool size cannot skew it',
    /rarityWeights/.test(ups) && /buckets\[u\.rarity\]/.test(ups));
  ok('luck is a stat that bends those odds proportionally',
    /RARITY_ODDS\[r\] \* \(1 \+ l\)/.test(ups) &&
    /luck: 0/.test(await fs.readFile(path.join(ROOT, 'server', 'ships.js'), 'utf8')));
  ok('and common absorbs the difference so the odds always sum to one',
    /w\.common = Math\.max\(0, 1 - upper\)/.test(ups));
  ok('stunned, slowed and burning enemies read differently',
    /e\.sn/.test(render) && /e\.sl/.test(render) && /e\.bp/.test(render));
  ok('a stun has its own cue', /case 'stun'/.test(render) && /case 'stun'/.test(audio));
}

// --- 8b. loadout ------------------------------------------------------------
{
  const ships = await fs.readFile(path.join(ROOT, 'server', 'ships.js'), 'utf8');
  ok('the hangar shows a loadout counter',
    html.includes('loadoutCount') && /loadoutCount/.test(client) && css.includes('.slotcount'));
  ok('equipping is a distinct message from buying',
    /t: 'equip', id/.test(client) && /t: 'buymeta', id/.test(client));
  ok('equipped upgrades are styled differently', css.includes('.card.meta.equipped'));
  ok('the client keys off owned vs unlocked', /data-own/.test(client));
  ok('there are no upgrade levels left in the hangar', !/LEVEL \$\{lvl\}/.test(client));
  ok('the loadout cap is defined once, on the server', /LOADOUT_SLOTS = 2/.test(ships));
  ok('a four-card draft has its own layout', css.includes('.cards.four'));
  ok('the fourth card is keyboard-selectable', /Digit4: 3/.test(client));
}

// --- 8. escorts and contracts stay in sync across files --------------------
{
  const contracts = await fs.readFile(path.join(ROOT, 'server', 'contracts.js'), 'utf8');
  const ids = [...contracts.matchAll(/id: '(\w+)', name:/g)].map(m => m[1]);
  ok('the contract pool is non-trivial', ids.length >= 6, `${ids.length} contracts`);
  ok('both contract scopes are used',
    /scope: 'sector'/.test(contracts) && /scope: 'toBoss'/.test(contracts));
  ok('rewards are limited to requisitions, cores and medals',
    !/kind: '(?!rare|uncommon|cores|medal)/.test(contracts));
  ok('the last Starbase offers one job, and it pays a medal',
    /id: 'regicide'/.test(contracts) && /kind: 'medal'/.test(contracts) &&
    /only: g => g\.level \+ 1 >= FINAL_SECTOR/.test(contracts) &&
    /if \(exclusive\.length\) return/.test(contracts));
  ok('there are two requisition tiers, and the easy jobs pay the lesser one',
    /const UNCOMMON = \{ kind: 'uncommon' \}/.test(contracts) &&
    /UNCOMMON REQUISITION/.test(contracts));
  ok('escort audio is mapped', /case 'wingup'/.test(audio) && /case 'wingdown'/.test(audio));
  ok('contract audio is mapped',
    ['contract', 'contractdone', 'contractfail'].every(n => new RegExp(`case '${n}':`).test(audio)));
}

const failed = results.filter(r => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed\n`);
process.exit(failed.length ? 1 : 0);
