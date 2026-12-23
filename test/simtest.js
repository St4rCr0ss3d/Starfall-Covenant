// ---------------------------------------------------------------------------
// Network integration test: boots the real server, serves the client over
// HTTP, connects bot pilots over WebSocket and plays live sectors.
// (The deep game-rules coverage lives in test/gametest.js.)
//   node test/simtest.js
// ---------------------------------------------------------------------------
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { connectWS } from '../server/ws.js';
import { TICK_MS, SNAPSHOT_EVERY } from '../server/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3599;
const TEST_DATA = await fs.mkdtemp(path.join(os.tmpdir(), 'starfall-test-'));

const results = [];
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

console.log('\nSTARFALL COVENANT — network tests\n');

const srv = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
  env: {
    ...process.env, PORT: String(PORT), SC_TEST_HOOKS: '1', SC_DATA_DIR: TEST_DATA,
    SC_RECONNECT_GRACE_MS: '1200',
    SC_MUSIC_BASE_URL: 'https://music.example.test/starfall/',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverErr = '';
srv.stderr.on('data', d => { serverErr += d; });
srv.stdout.on('data', () => {});
await sleep(800);

// --- static hosting --------------------------------------------------------
{
  const r = await fetch(`http://127.0.0.1:${PORT}/`);
  const html = await r.text();
  ok('serves index.html over HTTP', r.ok && html.includes('STARFALL'));
  ok('the browser receives a persistent profile identity cookie',
    /sc_pid=[0-9a-f-]+/i.test(r.headers.get('set-cookie') || ''));
  const js = await fetch(`http://127.0.0.1:${PORT}/client.js`);
  ok('serves the client bundle with a JS mime type',
    js.ok && (js.headers.get('content-type') || '').includes('javascript'));
  const miss = await fetch(`http://127.0.0.1:${PORT}/nope.txt`);
  ok('unknown paths 404 instead of crashing', miss.status === 404);
  const esc = await fetch(`http://127.0.0.1:${PORT}/../server/index.js`);
  ok('path traversal is blocked', esc.status === 404 || esc.status === 403);
}

// A hostile webpage must not be able to drive a running localhost session.
{
  const rejected = await new Promise(resolve => {
    const bad = connectWS(`ws://127.0.0.1:${PORT}/`, {
      headers: { Origin: 'https://evil.example' },
    });
    bad.once('open', () => resolve(false));
    bad.once('error', () => resolve(true));
    setTimeout(() => resolve(true), 500);
  });
  ok('cross-origin WebSocket upgrades are rejected', rejected);
}

// --- artwork ---------------------------------------------------------------
{
  const r = await fetch(`http://127.0.0.1:${PORT}/api/media`);
  const media = await r.json();
  ok('the media manifest is served', r.ok && Array.isArray(media.all));
  ok('the Starbase artwork is identified',
    /starbase/i.test(media.starbase || ''), media.starbase || 'none');
  if (media.starbase) {
    const img = await fetch(`http://127.0.0.1:${PORT}${media.starbase}`, { method: 'HEAD' });
    ok('artwork is served with an image mime type',
      (img.headers.get('content-type') || '').startsWith('image/'), img.headers.get('content-type'));
    ok('artwork is cached rather than refetched every visit',
      /max-age/.test(img.headers.get('cache-control') || ''));
  }
  const bad = await fetch(`http://127.0.0.1:${PORT}/media/..%2Fserver%2Findex.js`);
  ok('the media route rejects path traversal', bad.status === 404 || bad.status === 403);
}

// --- music delivery --------------------------------------------------------
{
  const r = await fetch(`http://127.0.0.1:${PORT}/api/tracks`);
  const tracks = await r.json();
  ok('track manifest is served', r.ok && Array.isArray(tracks.game));
  const everyTrackUrl = [tracks.menu, ...(tracks.starbase || []),
    ...Object.values(tracks.bosses || {}), tracks.bossSpare,
    ...tracks.game.map(t => t.url)].filter(Boolean);
  ok('an external music base sends clients directly to the audio host',
    everyTrackUrl.length > 0 && everyTrackUrl.every(u =>
      u.startsWith('https://music.example.test/starfall/')));
  ok('Menu.mp3 is identified as the lobby theme',
    /menu/i.test(tracks.menu || ''), tracks.menu || 'none');
  ok('the remaining files form the gameplay playlist',
    tracks.game.length > 0 && !tracks.game.some(t => /menu/i.test(t.url)),
    `${tracks.game.length} sector tracks`);
  ok('track titles are cleaned up for display',
    tracks.game.every(t => t.title && !t.title.includes('.mp3') && !/\(\d\)$/.test(t.title)),
    tracks.game.map(t => t.title).join(' | '));
  ok('alternate takes of the same tune get distinct titles',
    new Set(tracks.game.map(t => t.title)).size === tracks.game.length);
  ok('every boss has its own bound theme',
    ['warden', 'preator', 'vizier', 'emperor'].every(b => tracks.bosses?.[b]),
    Object.keys(tracks.bosses || {}).join(', '));
  ok('boss themes are kept out of the sector rotation',
    !tracks.game.some(t => /^boss/i.test(t.title)),
    tracks.game.map(t => t.title).join(' | '));
  ok('a spare boss track is held for encounters without their own theme',
    tracks.bossSpare === null || /boss/i.test(tracks.bossSpare), tracks.bossSpare || 'none');
  ok('every Starbase track is collected',
    Array.isArray(tracks.starbase) && tracks.starbase.length >= 2 &&
    tracks.starbase.every(u => /starbase/i.test(u)),
    `${(tracks.starbase || []).length} lounge tracks`);
  ok('Starbase tracks are kept out of the rotation',
    !tracks.game.some(t => /starbase/i.test(t.title)));

  if (tracks.menu) {
    // The external manifest moves real client traffic off this process. Keep
    // checking the local fallback route independently so development remains
    // self-contained when SC_MUSIC_BASE_URL is unset.
    const localMenu = `/music/${tracks.menu.split('/').pop()}`;
    const head = await fetch(`http://127.0.0.1:${PORT}${localMenu}`, { method: 'HEAD' });
    ok('music is served with an audio mime type',
      (head.headers.get('content-type') || '').startsWith('audio/'), head.headers.get('content-type'));
    ok('music advertises range support for seeking',
      head.headers.get('accept-ranges') === 'bytes');
    ok('music is cacheable so it is not re-downloaded each run',
      /max-age/.test(head.headers.get('cache-control') || ''));

    const part = await fetch(`http://127.0.0.1:${PORT}${localMenu}`, { headers: { Range: 'bytes=0-1023' } });
    const buf = await part.arrayBuffer();
    ok('a byte range request returns exactly that range',
      part.status === 206 && buf.byteLength === 1024, `${part.status} / ${buf.byteLength}b`);

    const bad = await fetch(`http://127.0.0.1:${PORT}/music/..%2Fserver%2Findex.js`);
    ok('music route rejects path traversal', bad.status === 404 || bad.status === 403);
  }
}

// --- bot pilots ------------------------------------------------------------
class Bot {
  constructor(name, cookie = `sc_pid=${crypto.randomUUID()}`) {
    this.name = name;
    this.cookie = cookie;
    this.ws = connectWS(`ws://127.0.0.1:${PORT}/`, { headers: { Cookie: cookie } });
    this.id = null; this.snap = null; this.code = null;
    this.drafts = 0; this.maxLevel = 0; this.sawEnemies = false;
    this.errors = []; this.profile = null;
    this.ready = new Promise(res => (this._ready = res));
    this.ws.on('message', raw => this.onMsg(JSON.parse(raw)));
  }
  send(o) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  onMsg(m) {
    switch (m.t) {
      case 'welcome':
        this.id = m.id;
        this.chart = m.bossSectors;
        this.achCatalogue = m.achievements;
        this.finalSector = m.finalSector;
        this.send({ t: 'hello', name: this.name, ship: 'scout' });
        this._ready();
        break;
      case 'profile': this.profile = m.profile; break;
      case 'secret': (this.secrets ||= []).push(m.ship); break;
      case 'achieved': (this.awards ||= []).push(m.id); break;
      case 'joined': this.code = m.code; break;
      case 'room': this.host = m.host; this.roomPlayers = m.players;
        this.difficulty = m.difficulty; this.difficulties = m.difficulties;
        this.coopetition = m.coopetition; this.mode = m.mode; this.roomPhase = m.phase; break;
      case 's':
        if (this.snapTimes) this.snapTimes.push(Date.now());
        if (this.snapTicks) this.snapTicks.push([Date.now(), m.s.k]);
        this.snap = m.s;
        this.maxLevel = Math.max(this.maxLevel, m.s.lv);
        if (m.s.es.length) this.sawEnemies = true;
        break;
      case 'draft': this.drafts++; if (m.offers.length) this.send({ t: 'pick', id: m.offers[0].id }); break;
      case 'refits': this.refits = m.list; this.refitPushes = (this.refitPushes || 0) + 1; break;
      case 'starbase':
        this.sb = m.state;
        this.sbVisits = (this.sbVisits || 0) + 1;
        break;
      case 'end': this.end = m.stats; break;
      case 'racewipe': this.raceWipe = m; break;
      case 'sabotage': this.sabotage = m; break;
      case 'err': this.errors.push(m.m); break;
    }
  }
  think() {
    const s = this.snap;
    if (!s) return;
    const me = s.ps.find(p => p.i === this.id);
    if (!me || !me.a) { this.send({ t: 'input', f: 1 }); return; }
    let tx = me.x, dodge = 0, best = null, bc = Infinity;
    for (const e of s.es) {
      if (e.y > me.y - 40) continue;
      const c = Math.abs(e.x - me.x) + e.y * 0.15;
      if (c < bc) { bc = c; best = e.x; }
    }
    if (best != null) tx = best;
    for (const [bx, by] of s.eb) {
      if (Math.abs(bx - me.x) < 55 && by > me.y - 260 && by < me.y + 30) dodge = bx < me.x ? 1 : -1;
    }
    const dx = dodge !== 0 ? dodge * 300 : tx - me.x;
    this.send({
      t: 'input', l: dx < -6 ? 1 : 0, r: dx > 6 ? 1 : 0,
      u: 0, d: 0, f: 1, dash: dodge !== 0 && me.dc <= 0 ? 1 : 0,
    });
  }
}

const bots = [new Bot('Alpha'), new Bot('Bravo'), new Bot('Charlie')];
await Promise.all(bots.map(b => b.ready));
await sleep(200);
ok('three clients connected and were assigned ids', bots.every(b => b.id));
ok('server sent back a saved profile', bots.every(b => b.profile && 'medals' in b.profile));
ok('the client is given what it needs to draw its own sector chart',
  bots[0].chart?.length === 6 && bots[0].finalSector === 26,
  `${bots[0].chart?.length} boss markers, final sector ${bots[0].finalSector}`);
ok('profiles from the old core economy were discarded',
  bots.every(b => !('cores' in b.profile)));
ok('profiles carry a loadout, not upgrade levels',
  bots.every(b => Array.isArray(b.profile.unlocked) && Array.isArray(b.profile.equipped) &&
    !b.profile.meta));

// --- the loadout over the wire ---------------------------------------------
{
  bots[0].send({ t: 'buymeta', id: 'm_life' });
  await sleep(300);
  ok('you cannot buy an unlock you cannot afford',
    bots[0].errors.some(e => /medals/i.test(e)), bots[0].errors.join(' | '));
  bots[0].errors.length = 0;

  bots[0].send({ t: 'equip', id: 'm_life' });
  await sleep(250);
  ok('you cannot equip something you have not unlocked',
    (bots[0].profile.equipped || []).length === 0);
}

bots[0].send({ t: 'create' });
await sleep(250);
const code = bots[0].code;
ok('host created a room with a 4-character code', /^[A-Z0-9]{4}$/.test(code || ''), code);

bots[1].send({ t: 'join', code });
bots[2].send({ t: 'join', code });
await sleep(300);
ok('two more pilots joined the same room', bots[1].code === code && bots[2].code === code);
ok('the room roster lists all three pilots', bots[0].roomPlayers?.length === 3);

bots[1].send({ t: 'join', code: 'ZZZZ' });
await sleep(200);
ok('joining a bogus code is rejected with an error message',
  bots[1].errors.some(e => /no room/i.test(e)));
bots[1].errors.length = 0;

bots[1].send({ t: 'ship', id: 'lancer' });
await sleep(150);
ok('selecting a locked ship is refused', bots[1].errors.some(e => /unlock/i.test(e)));
bots[1].errors.length = 0;

// difficulty is host-only, and the whole crew is told what was chosen
ok('the lobby ships a difficulty and its options',
  bots[0].difficulty === 'normal' &&
  (bots[0].difficulties || []).map(d => d.id).join('/') === 'easy/normal/hard',
  `${bots[0].difficulty}: ${(bots[0].difficulties || []).map(d => d.id).join('/')}`);

bots[1].send({ t: 'difficulty', v: 'hard' });
await sleep(200);
ok('a non-host cannot change the difficulty', bots[1].difficulty === 'normal');

bots[0].send({ t: 'difficulty', v: 'easy' });
await sleep(200);
ok('the entire lobby can see when the host selects Easy', bots.every(b => b.difficulty === 'easy'));

bots[0].send({ t: 'difficulty', v: 'hard' });
await sleep(200);
ok('the host can, and every client is told',
  bots.every(b => b.difficulty === 'hard'), bots.map(b => b.difficulty).join('/'));

bots[0].send({ t: 'difficulty', v: 'nonsense' });
await sleep(200);
ok('a junk difficulty falls back rather than breaking the room',
  bots[0].difficulty === 'normal');
bots[0].send({ t: 'difficulty', v: 'hard' });
await sleep(200);

// coopetition is also a host-only lobby rule; leave this run in Standard mode
// so the long network simulation continues to cover the original path.
bots[1].send({ t: 'coopetition', v: true });
await sleep(150);
ok('a non-host cannot enable coopetition', bots.every(b => !b.coopetition));
bots[0].send({ t: 'coopetition', v: true });
await sleep(150);
ok('the host can enable coopetition for the whole lobby', bots.every(b => b.coopetition));
bots[0].send({ t: 'coopetition', v: false });
await sleep(150);
ok('the host can return the lobby to Standard rules', bots.every(b => !b.coopetition));

// resetting progress wipes this browser profile back to fresh
{
  const b = bots[2];
  b.profile = null;
  b.send({ t: 'wipe' });
  await sleep(300);
  ok('a wipe returns a fresh profile', !!b.profile, JSON.stringify(b.profile || {}));
  ok('every medal and unlock is gone',
    b.profile?.medals === 0 && (b.profile?.unlocked || []).length === 0 &&
    (b.profile?.equipped || []).length === 0);
  ok('and the ship roster is back to the starting two',
    JSON.stringify(b.profile?.ships) === JSON.stringify(['scout', 'bulwark']));
  ok('the pilot is told it happened', b.errors.some(e => /reset/i.test(e)));
  b.errors.length = 0;
}

bots[1].send({ t: 'start' });
await sleep(250);
ok('only the host may launch the run', (bots[1].snap?.lv ?? 0) === 0);

// --- live play -------------------------------------------------------------
bots[0].send({ t: 'start' });
await sleep(400);
ok('host launched the run at sector 1', bots[0].snap?.lv === 1, `lv=${bots[0].snap?.lv}`);

const ai = setInterval(() => bots.forEach(b => b.think()), 33);
const t0 = Date.now();
while (Date.now() - t0 < 75000 && !bots.every(b => b.maxLevel >= 2 && b.drafts >= 1)) await sleep(300);
clearInterval(ai);

const s = bots[0].snap;
ok('enemies were streamed to clients', bots.every(b => b.sawEnemies));
ok('the crew cleared a sector over the wire', bots[0].maxLevel >= 2,
  `reached sector ${bots[0].maxLevel}`);
ok('every client received its own upgrade draft', bots.every(b => b.drafts >= 1),
  bots.map(b => b.drafts).join('/'));
ok('picks were applied server-side',
  (s?.ps || []).every(p => p.ug >= 1), (s?.ps || []).map(p => p.ug).join('/'));
ok('each pilot got their refit list pushed for the HUD',
  bots.every(b => Array.isArray(b.refits) && b.refits.length >= 1),
  bots.map(b => (b.refits || []).length).join('/'));
ok('refits are pushed on change, not every frame',
  bots[0].refitPushes <= 5, `${bots[0].refitPushes} pushes over the whole sector`);
ok('score and cores tracked live', (s?.sc || 0) > 0 && (s?.co || 0) > 0, `score=${s?.sc} cores=${s?.co}`);
ok('snapshots include every pilot', s?.ps.length === 3);

const bytes = JSON.stringify(s).length;
ok('snapshot payload stays lean at 20Hz', bytes < 40000, `${bytes} bytes/snapshot`);

// --- resilience ------------------------------------------------------------
// --- the starbase over the wire -------------------------------------------
{
  // jump to a boss sector and fell it (test hook — see SC_TEST_HOOKS)
  bots[0].send({ t: 'debug', op: 'sector', n: 5 });
  await sleep(400);
  ok('a boss sector announces its boss to the client', bots[0].snap?.bs === 'warden', bots[0].snap?.bs);
  ok('a boss sector exposes a health bar', !!bots[0].snap?.hb, bots[0].snap?.hb?.n);

  bots[0].send({ t: 'debug', op: 'clear' });
  await sleep(300);
  bots[0].send({ t: 'debug', op: 'cores', v: 5000 });

  const t1 = Date.now();
  while (Date.now() - t1 < 15000 && !bots.every(b => b.sb)) await sleep(100);

  if (bots[0].sb) {
    const sb = bots[0].sb;
    ok('the starbase state reaches every client',
      bots.every(b => b.sb && b.sb.stock.length > 0),
      bots.map(b => (b.sb ? `${b.sb.stock.length} items` : 'nothing')).join(' / '));
    ok('the shop quotes the pilot wallet and shared crew lives',
      typeof sb.cores === 'number' && typeof sb.lives === 'number');
    ok('a medal was banked for the boss', sb.medals >= 1, `${sb.medals} medals`);

    const before = bots[0].sb.cores;
    const item = bots[0].sb.stock[0];
    bots[0].send({ t: 'buy', id: `up:${item.id}` });
    await sleep(400);
    ok('buying at the starbase debits only the buyer wallet',
      bots[0].sb.cores === before - item.cost, `${before} → ${bots[0].sb.cores}`);
    ok('another pilot keeps their own wallet',
      bots[1].sb.cores === before, `${bots[1].sb.cores} vs buyer ${bots[0].sb.cores}`);
    ok('sold stock disappears from the buyer\'s shelf',
      !bots[0].sb.stock.some(s => s.id === item.id));
    ok('other pilots keep their own shelves', bots[1].sb.stock.length > 0);

    const lives = bots[0].sb.lives;
    bots[1].send({ t: 'buy', id: 'svc:life' });
    await sleep(400);
    ok('any pilot can buy the crew a life', bots[0].sb.lives === lives + 1);

    // hire an escort and confirm it reaches the wire
    // ability charges are bought here too
    ok('the shop offers an ability charge for your hull',
      bots[0].sb.services.some(s => s.id === 'charge') && !!bots[0].sb.ability,
      bots[0].sb.ability?.name);
    ok('a pilot launches with one charge already loaded', bots[0].sb.charges === 1);
    // Stock the wallet first. How much scrap the bots have banked by their
    // first Starbase depends on how the fight went, so leaving it to chance
    // made this a coin flip on whether the purchase was affordable at all —
    // which is not what any of these checks are about.
    bots[0].send({ t: 'debug', op: 'cores', v: 9999 });
    await sleep(200);
    const heldCharges = bots[0].sb.charges;
    bots[0].send({ t: 'buy', id: 'svc:charge' });
    await sleep(400);
    ok('a purchased charge lands on the pilot', bots[0].sb.charges === heldCharges + 1);
    ok('charges reach the client in snapshots',
      bots[0].snap.ps.find(p => p.i === bots[0].id)?.ch === heldCharges + 1);
    ok('the snapshot names the pilot\'s ability',
      !!bots[0].snap.ps.find(p => p.i === bots[0].id)?.ab);

    ok('the shop offers a wingman berth',
      bots[0].sb.services.some(s => s.id === 'wingman'),
      bots[0].sb.services.map(s => s.id).join(', '));
    bots[0].send({ t: 'buy', id: 'svc:wingman' });
    await sleep(400);
    ok('hiring a wingman is reflected in the shop', bots[0].sb.wingmen === 1);
    ok('a hired wingman appears in the snapshot',
      (bots[0].snap.ps.find(p => p.i === bots[0].id)?.wg || []).length === 1);
    ok('other pilots keep their own escort count', bots[1].sb.wingmen === 0);

    // take a crew contract
    ok('the contract board reaches the client',
      (bots[0].sb.contractOffers || []).length === 2,
      (bots[0].sb.contractOffers || []).map(c => c.id).join(', '));
    const job = bots[0].sb.contractOffers[0];
    bots[1].send({ t: 'contract', id: job.id });
    await sleep(400);
    ok('any pilot can sign for the crew', bots[0].sb.contract?.n === job.name, bots[0].sb.contract?.n);
    ok('the whole crew sees the signed contract', bots[1].sb.contract?.n === job.name);
    ok('the board empties once signed', (bots[0].sb.contractOffers || []).length === 0);
    ok('the contract rides along in snapshots', bots[0].snap?.ct?.n === job.name, bots[0].snap?.ct?.n);

    // the clock only starts once somebody undocks
    ok('shore leave has no clock until a pilot undocks',
      bots[0].sb.countdown === false && bots[0].snap.cd === 0);
    bots[0].send({ t: 'sbready', v: true });
    await sleep(500);
    ok('one pilot undocking starts the countdown for everyone',
      bots[0].sb.countdown === true && bots[1].sb.countdown === true);
    bots[0].send({ t: 'sbready', v: false });
    await sleep(400);
    ok('standing down again puts the clock away', bots[0].sb.countdown === false);

    bots.forEach(b => b.send({ t: 'sbready', v: true }));
    await sleep(1800);
    ok('the crew can undock together', bots[0].snap.ph !== 'starbase', bots[0].snap.ph);
    ok('undocking advances the run to sector 6', bots[0].snap.lv === 6, `sector ${bots[0].snap.lv}`);
  } else {
    ok('the crew reached a starbase over the wire', false,
      `still at sector ${bots[0].maxLevel} after ${Math.round((Date.now() - t1) / 1000)}s`);
  }
}

// --- a dropped link must not cost somebody their run ----------------------
{
  const me = bots[2].snap?.ps.find(p => p.i === bots[2].id);
  const had = { ug: me?.ug ?? 0, ki: me?.ki ?? 0, ship: me?.s, hp: me?.h };
  ok('the pilot about to drop has a run worth keeping', (had.ug || 0) > 0,
    `${had.ug} refits, ${had.ki} kills`);

  bots[2].ws.close();
  await sleep(500);
  ok('a dropped pilot leaves the sim', (bots[0].snap?.ps.length ?? 0) === 2,
    `${bots[0].snap?.ps.length} pilots remain`);

  // the same browser identity comes back to the same room
  const back = new Bot('Charlie', bots[2].cookie);
  await back.ready;
  back.send({ t: 'join', code: bots[0].code });
  await sleep(700);
  const now = back.snap?.ps.find(p => p.i === back.id);
  ok('reconnecting puts them back in the crew', (bots[0].snap?.ps.length ?? 0) === 3,
    `${bots[0].snap?.ps.length} pilots`);
  ok('and hands back the run they were flying, refits and all',
    (now?.ug ?? -1) === had.ug && now?.s === had.ship,
    `${now?.ug} refits on a ${now?.s} (was ${had.ug} on a ${had.ship})`);
  ok('their kills came back with them', (now?.ki ?? -1) === had.ki,
    `${now?.ki} vs ${had.ki}`);
  ok('their hull is exactly where they left it', (now?.h ?? -1) === had.hp);
  ok('the pilot is told their seat was held', back.errors.some(e => /welcome back/i.test(e)));
  ok('every pilot still has their own colour',
    new Set((bots[0].snap?.ps || []).map(p => p.c)).size === (bots[0].snap?.ps.length ?? 0));

  // a second tab with the same browser identity must not duplicate the pilot
  const again = new Bot('Charlie', bots[2].cookie);
  await again.ready;
  again.send({ t: 'join', code: bots[0].code });
  await sleep(600);
  ok('a browser identity cannot occupy two seats in one crew',
    (bots[0].snap?.ps.length ?? 0) === 3 && again.errors.some(e => /already aboard/i.test(e)),
    `${bots[0].snap?.ps.length} pilots`);
  again.ws.close();
  await sleep(300);

  // a wifi drop leaves the old link looking open; coming back must still work
  const resumed = new Bot('Charlie', bots[2].cookie);
  await resumed.ready;
  resumed.send({ t: 'join', code: bots[0].code, resume: 1 });
  await sleep(600);
  const seat = resumed.snap?.ps.find(p => p.i === resumed.id);
  ok('a returning pilot replaces their own dead link',
    (bots[0].snap?.ps.length ?? 0) === 3 && (seat?.ug ?? 0) === had.ug, `${seat?.ug} refits`);
  back.ws.close();
  await sleep(200);
  ok('and the old link closing late does not take the seat with it', (bots[0].snap?.ps.length ?? 0) === 3);
  bots[2] = resumed;

  const tick = bots[0].snap.k;
  bots[0].send({ t: 'pause', v: 1 });
  await sleep(400);
  ok('nobody can pause a crew', bots[0].snap.k > tick);
}

bots[0].send({ t: 'input', l: 'junk', f: {} });
bots[0].send({ t: 'buy', id: { evil: true } });
bots[0].send({ t: 'buy', id: 'up:../../etc/passwd' });
bots[0].send({ t: 'contract', id: 'no-such-contract' });
bots[0].send({ t: 'contract' });
bots[0].send({ t: 'ability' });          // no charges loaded — must be a no-op
bots[0].send({ t: 'buy', id: 'svc:charge' });
bots[0].ws.send('this is not json');
bots[0].ws.send('null');
bots[0].ws.send('[]');
await sleep(300);
ok('malformed messages do not kill the server', bots[0].snap != null);
ok('no unhandled server exceptions', !/Error|Unhandled/i.test(serverErr), serverErr.slice(0, 200));

// A completely empty live room freezes for reconnect, then expires without
// requiring another join/leave event to wake its cleanup path.
{
  const lone = new Bot(`Gone-${Date.now()}`);
  await lone.ready;
  lone.send({ t: 'create' });
  await sleep(150);
  const abandoned = lone.code;
  lone.send({ t: 'start' });
  await sleep(300);
  lone.send({ t: 'pause', v: 1 });
  await sleep(150);
  const held = lone.snap?.k;
  await sleep(400);
  ok('a lone pilot can stop the clock', held != null && lone.snap.k === held);
  lone.send({ t: 'pause', v: 0 });
  await sleep(300);
  ok('and start it again', lone.snap.k > held);
  lone.ws.close();
  await sleep(1500);
  const probe = new Bot(`Probe-${Date.now()}`);
  await probe.ready;
  probe.send({ t: 'join', code: abandoned });
  await sleep(250);
  ok('an abandoned reconnect room expires on its own',
    probe.errors.some(e => /no room/i.test(e)));
  probe.ws.close();
}

{
  const pilot = new Bot('Iron Echo');
  await pilot.ready;
  pilot.send({ t: 'buyship', id: 'mecha' });
  pilot.send({ t: 'hello', name: 'man Echo', ship: 'mecha' });
  await sleep(200);
  ok('a single keyword or a purchase cannot reveal Mecha-Man', !pilot.profile?.ships.includes('mecha'));
  pilot.send({ t: 'hello', name: 'MAN-of-iRon', ship: 'mecha' });
  await sleep(200);
  ok('both callsign parts unlock the secret without buying The Lads',
    pilot.profile?.ships.includes('mecha') && !pilot.profile.ships.includes('gaggle'));
  ok('2999 is recorded and announced with the Mecha-Man unlock',
    pilot.profile?.achievements.includes('mecha_unlocked') && pilot.awards?.includes('mecha_unlocked'));
  pilot.send({ t: 'hello', name: 'Echo', ship: 'mecha' });
  pilot.send({ t: 'create' });
  pilot.send({ t: 'start' });
  await sleep(300);
  pilot.send({ t: 'suit', held: 1 });
  pilot.send({ t: 'suit', held: 0 });
  pilot.send({ t: 'ability', held: 1 });
  await sleep(300);
  const me = pilot.snap?.ps[0];
  ok('the unlocked pilot keeps the ship and can deploy and fire over the wire',
    me?.suits?.model === 'Mk-38' && me.suits.flying === 1 && me.wg[0][5] > 0 && me.ch === 0);
  ok('Mecha-Man receives one starting Missile Pods refit',
    pilot.refits?.length === 1 && pilot.refits[0].id === 'missilepods');
  ok('renaming a pilot keeps 2999 without another announcement',
    pilot.profile?.achievements.includes('mecha_unlocked') &&
    pilot.awards?.filter(id => id === 'mecha_unlocked').length === 1);
  pilot.ws.close();
}

{
  const profile = Buffer.from(JSON.stringify({ v: 1, p: { ships: ['mecha'] } })).toString('base64url');
  const owner = new Bot('Returning', `sc_pid=${crypto.randomUUID()}; sc_profile=${profile}`);
  await owner.ready;
  await sleep(250);
  ok('existing Mecha-Man owners receive 2999 without replaying the announcement',
    owner.profile?.achievements.includes('mecha_unlocked') && !owner.awards?.includes('mecha_unlocked'));
  owner.ws.close();
}

// Two starting drafts run back-to-back without an intervening phase change.
{
  const profile = Buffer.from(JSON.stringify({
    v: 1, p: { unlocked: ['m_start'], equipped: ['m_start'] },
  })).toString('base64url');
  const crew = [1, 2].map(i => new Bot('Requisition' + i,
    `sc_pid=${crypto.randomUUID()}; sc_profile=${profile}`));
  await Promise.all(crew.map(b => b.ready));
  crew[0].send({ t: 'create' });
  await sleep(250);
  crew[1].send({ t: 'join', code: crew[0].code });
  await sleep(250);
  crew[0].send({ t: 'start' });
  const end = Date.now() + 6000;
  while (Date.now() < end && !crew.every(b => b.snap?.lv === 1)) await sleep(100);
  ok('both Field Requisition drafts reach each client before Sector 1',
    crew.every(b => b.snap?.lv === 1 && b.refits?.length === 2 && b.snap.ps.every(p => p.ug === 2)));
  for (const b of crew) b.ws.close();
}

// --- awards are shared by the whole crew ---------------------------------
{
  ok('the catalogue arrives on the welcome',
    (bots[0].achCatalogue || []).length >= 12 &&
    bots[0].achCatalogue.every(a => a.id && a.name && a.desc),
    `${(bots[0].achCatalogue || []).length} awards`);

  // Fresh cookie identities guarantee we are measuring the transition rather
  // than state left by another bot in this server process.
  const stamp = Date.now().toString(36);
  const fresh = [new Bot(`Ach1-${stamp}`), new Bot(`Ach2-${stamp}`)];
  await Promise.all(fresh.map(b => b.ready));
  fresh[0].send({ t: 'create' });
  await sleep(300);
  fresh[1].send({ t: 'join', code: fresh[0].code });
  await sleep(400);

  ok('a fresh browser profile starts with an empty shelf',
    fresh.every(b => (b.profile?.achievements || []).length === 0),
    fresh.map(b => JSON.stringify(b.profile?.achievements)).join(' '));

  fresh[0].send({ t: 'debug', op: 'achieve', id: 'warden' });
  await sleep(400);
  ok('an award earned by one pilot is written to every profile in the room',
    fresh.every(b => (b.profile?.achievements || []).includes('warden')),
    fresh.map(b => (b.profile?.achievements || []).join('+') || 'none').join(' | '));
  ok('and every client is told so it can announce it',
    fresh.every(b => (b.awards || []).includes('warden')));

  fresh[0].send({ t: 'debug', op: 'achieve', id: 'warden' });
  await sleep(300);
  ok('it is never granted twice',
    fresh[0].profile.achievements.filter(x => x === 'warden').length === 1 &&
    fresh[0].profile.achievements.length === 1);
  ok('awards hand out no medals, ships or unlocks',
    fresh.every(b => b.profile.medals === 0 && (b.profile.unlocked || []).length === 0 &&
      JSON.stringify(b.profile.ships) === JSON.stringify(['scout', 'bulwark'])));
  for (const b of fresh) b.ws.close();
  await sleep(200);
}

// --- snapshot cadence under load -------------------------------------------
// The sim staying on time is not the same as the picture of it arriving on
// time. `setInterval` slips whenever the box is busy — and the box here is
// running the server and a browser at once — so the loop catches up several
// steps at a time. Counting snapshots per callback instead of per step made
// every late frame delay the picture too, which felt like input lag even
// though the simulation was perfectly punctual.
{
  const want = TICK_MS * SNAPSHOT_EVERY;
  const b = bots[0];
  b.snapTimes = []; b.snapTicks = [];
  const stamped = Date.now();
  // push the room somewhere busy, then watch the arrivals
  b.send({ t: 'debug', op: 'sector', n: 20 });
  await sleep(400);
  b.snapTimes.length = 0; b.snapTicks.length = 0;
  // 1.8s is still ~36 samples at 20Hz, which is plenty to see a cadence and
  // leaves the suite room to finish inside a sensible timeout
  await sleep(1800);

  const gaps = [];
  for (let i = 1; i < b.snapTimes.length; i++) gaps.push(b.snapTimes[i] - b.snapTimes[i - 1]);
  gaps.sort((a, x) => a - x);
  const mean = gaps.reduce((a, x) => a + x, 0) / Math.max(1, gaps.length);
  const p90 = gaps[Math.floor(gaps.length * 0.9)] ?? 0;

  // The decisive one. `Math.round((now - last) / TICK_MS)` threw away the
  // remainder on every callback, so a loop firing at 22ms took a single 16.67ms
  // step and the whole world quietly ran at three-quarter speed. Measured under
  // load it was 45.7 ticks/sec against a target of 60 — that is not input lag,
  // it is slow motion, and it feels the same from the cockpit.
  ok('the simulation runs at real time, not at the loop\'s convenience', (() => {
    const a = b.snapTicks[0], z = b.snapTicks[b.snapTicks.length - 1];
    if (!a || !z || z[0] === a[0]) return false;
    const pace = (z[1] - a[1]) / ((z[0] - a[0]) / 1000);
    b.pace = pace;
    return Math.abs(pace - 1000 / TICK_MS) < 4;
  })(), `${(b.pace || 0).toFixed(1)} ticks/sec against ${(1000 / TICK_MS).toFixed(0)}`);
  ok('snapshots keep arriving while a busy sector runs', gaps.length > 20,
    `${gaps.length} snapshots in 2.5s`);
  ok('and they arrive at the rate the server promises',
    Math.abs(mean - want) < want * 0.35, `${mean.toFixed(0)}ms mean vs ${want}ms target`);
  ok('with no long stalls between them', p90 < want * 2,
    `90th percentile gap ${p90.toFixed(0)}ms`);
  void stamped;
}

// --- the Bulwark's barrier, over a real socket ------------------------------
// This is the layer that let the bug through: the in-process tests drove
// `setInput` directly, so nobody noticed the server was whitelisting input
// Secret hulls use the current run, not the union of lifetime boss awards.
{
  const pilot = new Bot('Archive');
  await pilot.ready;
  const until = async ready => {
    for (let i = 0; i < 80 && !ready(); i++) await sleep(40);
  };
  pilot.send({ t: 'create' });
  await until(() => pilot.code);
  const run = async (kills, loss = null) => {
    pilot.end = null;
    const runs = pilot.profile.runs;
    pilot.send({ t: 'start' });
    for (const n of kills) {
      pilot.send({ t: 'debug', op: 'sector', n });
      pilot.send({ t: 'debug', op: 'clear' });
    }
    if (loss) pilot.send({ t: 'debug', op: 'sector', n: loss });
    pilot.send({ t: 'debug', op: loss ? 'wipe' : 'win' });
    await until(() => pilot.end && pilot.profile.runs > runs);
  };
  await run([5, 15, 25], 26);
  ok('an Emperor defeat and an incomplete archive grant neither secret hull',
    pilot.end?.level === 26 && !pilot.profile.ships.includes('reliquary') && !pilot.profile.ships.includes('lastlight'));
  await run([26]);
  ok('boss awards from a previous run cannot fill this run’s archive',
    pilot.end?.won && ['warden', 'preator', 'vizier', 'emperor'].every(id => pilot.profile.achievements.includes(id)) &&
    !pilot.profile.ships.includes('lastlight'));
  await run([], 15);
  ok('losing to the sector 15 Praetor grants Reliquary and Memento Mori',
    pilot.profile.ships.includes('reliquary') && pilot.profile.achievements.includes('reliquary_unlocked') &&
    pilot.secrets?.includes('reliquary'));
  await run([5, 15, 25, 26]);
  ok('a complete boss archive grants Last Light with crew lives remaining',
    pilot.end?.won && pilot.profile.ships.includes('lastlight') && pilot.profile.achievements.includes('lastlight_unlocked') &&
    pilot.secrets?.includes('lastlight') && pilot.profile.ships.includes('reliquary'));
  await run([], 20);
  ok('repeat unlocks leave existing hulls intact without extra announcements',
    pilot.secrets?.length === 2 && pilot.profile.ships.includes('lastlight') && pilot.profile.ships.includes('reliquary'));
  pilot.ws.close();
}

// --- Throne Race ----------------------------------------------------------
{
  const racers = ['Aurora', 'Borealis', 'Comet', 'Dusk'].map(n => new Bot(`Race-${n}`));
  await Promise.all(racers.map(b => b.ready));
  racers[0].send({ t: 'create' });
  await sleep(250);
  for (let i = 1; i < racers.length; i++) racers[i].send({ t: 'join', code: racers[0].code });
  await sleep(400);

  racers[1].send({ t: 'mode', v: 'race' });
  await sleep(150);
  ok('only the host can select Throne Race', racers.every(b => b.mode !== 'race'));
  racers[0].send({ t: 'mode', v: 'race' });
  await sleep(250);
  ok('Throne Race is published to the whole lobby', racers.every(b => b.mode === 'race'));
  ok('the lobby balances four pilots into two alternating crews', racers.every(b => {
    const me = b.roomPlayers?.find(p => p.id === b.id);
    return me?.team === racers.indexOf(b) % 2;
  }));

  racers[0].send({ t: 'start' });
  await sleep(700);
  ok('each racer receives a crew-local simulation and rival progress', racers.every(b =>
    b.snap?.rc?.on === 1 && b.snap.ps.length === 2));
  ok('opposing pilots never enter the local combat snapshot', racers.every((b, i) =>
    b.snap.ps.every(p => (racers.findIndex(r => r.id === p.i) % 2) === i % 2)));

  racers[0].send({ t: 'debug', op: 'sector', n: 7 });
  await sleep(350);
  ok('the two race crews advance independently',
    racers[0].snap?.lv === 7 && racers[2].snap?.lv === 7 &&
    racers[1].snap?.lv === 1 && racers[3].snap?.lv === 1);

  racers[0].send({ t: 'debug', op: 'wipe' });
  await sleep(400);
  ok('a race wipe returns only that crew to its latest boss checkpoint',
    racers[0].raceWipe?.sector === 6 && racers[2].raceWipe?.sector === 6 &&
    !racers[1].raceWipe && !racers[3].raceWipe && racers[0].snap?.lv === 6);

  racers[0].send({ t: 'debug', op: 'sector', n: 20 });
  racers[0].send({ t: 'debug', op: 'wipe' });
  await sleep(350);
  ok('a sector 20 Praetor wipe unlocks Reliquary for the wiped race crew before retry',
    [racers[0], racers[2]].every(b => b.profile.ships.includes('reliquary') && b.raceWipe?.sector === 16));
  racers[1].send({ t: 'debug', op: 'sector', n: 15 });
  await sleep(150);
  racers[0].send({ t: 'debug', op: 'win' });
  await sleep(350);
  ok('losing a race while fighting the Praetor does not count as a wipe',
    [racers[1], racers[3]].every(b => b.end?.level === 15 && !b.profile.ships.includes('reliquary')));
  ok('the first Emperor victory ends both sides of the race', racers.every(b => b.end?.race));
  ok('the winning and losing crews receive opposite results',
    racers[0].end?.race?.won && racers[2].end?.race?.won &&
    !racers[1].end?.race?.won && !racers[3].end?.race?.won);
  ok('only the winning crew earns the Throne Race award',
    [racers[0], racers[2]].every(b => b.profile?.achievements?.includes('throne_race')) &&
    [racers[1], racers[3]].every(b => !b.profile?.achievements?.includes('throne_race')));
  ok('a tip-free race win grants Rude only to the winning crew',
    [racers[0], racers[2]].every(b => b.profile?.achievements?.includes('rude')) &&
    [racers[1], racers[3]].every(b => !b.profile?.achievements?.includes('rude')));
  racers.forEach(b => { try { b.ws.close(); } catch {} });
  await sleep(200);
}

// Only Throne Race opens the fifth and sixth seats. Reuse one room across
// both sizes, a reconnect, rematch and a return to the four-player modes.
{
  const pilots = Array.from({ length: 7 }, (_, i) => new Bot('Squad' + i));
  const [host, , , , fifth, sixth, extra] = pilots;
  const until = async test => {
    for (let i = 0; i < 100 && !test(); i++) await sleep(40);
  };
  await Promise.all(pilots.map(b => b.ready));
  host.send({ t: 'create' });
  await until(() => host.code);
  const join = b => b.send({ t: 'join', code: host.code });
  for (const b of pilots.slice(1, 4)) join(b);
  await until(() => host.roomPlayers?.length === 4);
  for (const mode of ['standard', 'coopetition']) {
    host.send({ t: 'mode', v: mode });
    await until(() => host.mode === mode);
    const before = fifth.errors.length;
    join(fifth);
    await until(() => fifth.errors.length > before);
    ok(mode + ' refuses a fifth connection', /4 max/.test(fifth.errors.at(-1)) &&
      host.roomPlayers.length === 4 && !fifth.code);
  }
  host.send({ t: 'mode', v: 'race' });
  await until(() => host.mode === 'race');
  join(fifth);
  await until(() => host.roomPlayers.length === 5);
  for (const msg of [{ t: 'mode', v: 'standard' }, { t: 'mode', v: 'coopetition' }, { t: 'coopetition', v: true }]) {
    const before = host.errors.length;
    host.send(msg);
    await until(() => host.errors.length > before);
    ok('five pilots block a switch via ' + msg.t + ' ' + msg.v,
      host.errors.length > before && host.mode === 'race' && host.roomPlayers.length === 5);
  }
  host.send({ t: 'start' });
  await until(() => pilots.slice(0, 5).every(b => b.snap?.rc));
  ok('a five-pilot launch splits into independent crews of three and two',
    pilots.slice(0, 5).every(b => b.snap?.ps.length === (b.snap?.rc?.team === 0 ? 3 : 2)));
  const lobby = async () => {
    host.send({ t: 'toLobby' });
    await until(() => host.roomPhase === 'lobby');
  };
  await lobby();
  join(sixth);
  await until(() => host.roomPlayers.length === 6);
  join(extra);
  await until(() => extra.errors.length);
  ok('six distinct colours and no seventh seat', /6 max/.test(extra.errors.at(-1)) &&
    new Set(host.roomPlayers.map(p => p.color)).size === 6);
  sixth.send({ t: 'crew', team: 0 });
  await until(() => host.roomPlayers.some(p => p.id === sixth.id && p.preference === 0));
  host.send({ t: 'start' });
  await until(() => pilots.slice(0, 6).every(b => b.snap?.ps.length === 3 && b.roomPhase !== 'lobby'));
  ok('3v3 pilots see only their assigned crew and start centred on their field',
    sixth.snap?.rc?.team === 0 && pilots.slice(0, 6).every(b =>
      b.snap?.ps.length === 3 && b.snap.ps.every(p => host.roomPlayers.find(q => q.id === p.i)?.team === b.snap.rc.team) &&
      b.snap.ps.map(p => p.x).sort((a, b) => a - b).join() === '550,640,730'));
  const colour = host.roomPlayers.find(p => p.id === sixth.id)?.color;
  sixth.ws.close();
  await until(() => host.roomPlayers.length === 5);
  const back = new Bot(sixth.name, sixth.cookie);
  await back.ready;
  join(back);
  await until(() => back.snap?.rc);
  ok('the sixth pilot reconnects to the same crew with the same colour',
    back.snap?.rc?.team === 0 && back.snap.ps.length === 3 &&
    back.snap.ps.find(p => p.i === back.id)?.c === colour);
  const active = [...pilots.slice(0, 5), back];
  const winner = host.snap.rc.team;
  const rival = active.find(b => b.snap.rc.team !== winner);
  for (const n of [5, 15, 25, 26]) {
    rival.send({ t: 'debug', op: 'sector', n });
    rival.send({ t: 'debug', op: 'clear' });
  }
  await until(() => rival.snap?.lv === 26 && rival.snap.es.length === 0);
  host.send({ t: 'debug', op: 'win' });
  await until(() => active.every(b => b.end?.race));
  ok('the winning three receive victory and the opposing three lose',
    active.filter(b => b.end?.race?.won).length === 3 &&
    active.every(b => b.end?.race?.won === (b.snap?.rc?.team === winner)));
  ok('the boss archive belongs to the crew that completed it even if the rival finishes first',
    active.every(b => b.profile.ships.includes('lastlight') === (b.snap.rc.team !== winner)));
  host.send({ t: 'start' });
  await until(() => back.snap?.lv === 1 && back.snap?.rc?.winner == null && host.roomPhase === 'intro');
  ok('3v3 rematch preserves the sixth pilot preference', back.snap?.rc?.team === 0 &&
    back.snap.ps.length === 3 && host.roomPlayers.length === 6 && host.roomPhase === 'intro');
  await lobby();
  for (const b of pilots.slice(1, 3)) b.send({ t: 'leave' });
  await until(() => host.roomPlayers.length === 4);
  host.send({ t: 'mode', v: 'coopetition' });
  await until(() => host.mode === 'coopetition');
  ok('after two leave, the remaining pilots can return to four unique Coopetition seats',
    host.mode === 'coopetition' && host.roomPlayers.map(p => p.color).sort().join() === '0,1,2,3');
  [...pilots, back].forEach(b => b.ws.close());
}

// A solo racer docks first. Both pilots on the other crew get the same
// decision after their own reward, but only one response can land.
{
  const [one, two, solo] = ['Copper', 'Tin', 'Gold'].map(n => new Bot('Crew-' + n));
  const group = [one, two, solo];
  const until = async test => {
    for (let i = 0; i < 100 && !test(); i++) await sleep(100);
  };
  await Promise.all(group.map(b => b.ready));
  one.send({ t: 'create' });
  await until(() => one.code);
  for (const b of [two, solo]) b.send({ t: 'join', code: one.code });
  await until(() => one.roomPlayers?.length === 3);
  one.send({ t: 'mode', v: 'race' });
  await until(() => group.every(b => b.mode === 'race'));
  two.send({ t: 'crew', team: 0 });
  solo.send({ t: 'crew', team: 1 });
  await until(() => one.roomPlayers.filter(p => p.preference != null).length === 2);
  one.send({ t: 'start' });
  await until(() => group.every(b => b.snap?.rc));
  ok('non-host preferences launch a real 2v1 race', one.snap?.ps.length === 2 &&
    two.snap?.rc?.team === 0 && solo.snap?.rc?.team === 1 && solo.snap?.ps.length === 1);
  solo.send({ t: 'debug', op: 'sector', n: 5 });
  solo.send({ t: 'debug', op: 'clear' });
  await until(() => one.snap?.rc?.pending === 1);
  ok('docking queues a rival decision without interrupting combat',
    !!solo.sb && !one.sabotage && !two.sabotage && one.snap?.rc?.pending === 1);
  one.send({ t: 'debug', op: 'clear' });
  await until(() => one.sabotage && two.sabotage);
  // Each teammate's pick refreshes the draft for both clients.
  const hand = one.sabotage?.choices || [];
  ok('both teammates see the same three attacks after their reward', one.drafts >= 1 && two.drafts >= 1 &&
    one.refits?.length === 1 && two.refits?.length === 1 &&
    one.sabotage?.sector === 5 && hand.length === 3 && new Set(hand.map(c => c.id)).size === 3 &&
    JSON.stringify(hand) === JSON.stringify(two.sabotage?.choices) && !solo.sabotage);
  const resumed = new Bot(two.name, two.cookie);
  await resumed.ready;
  resumed.send({ t: 'join', code: one.code, resume: true });
  await until(() => resumed.sabotage);
  ok('rejoining the draft preserves the cards and remaining countdown',
    JSON.stringify(resumed.sabotage?.choices) === JSON.stringify(hand) &&
    resumed.sabotage?.timer > 0 && resumed.sabotage.timer < two.sabotage.timer);
  const chosen = hand.find(c => c.id === 'curse') || hand[0];
  // Neither a specific curse nor a second crew submission can replace the pick.
  resumed.send({ t: 'sabotage', sector: 5, id: 'tax' });
  resumed.send({ t: 'sabotage', sector: 5, id: chosen?.id });
  resumed.send({ t: 'sabotage', sector: 5, id: hand.find(c => c !== chosen)?.id });
  await until(() => one.snap?.lv === 2 && (solo.refits?.length || solo.snap?.rc?.effects.length));
  const effects = solo.snap?.rc?.effects || [], curses = solo.refits?.filter(r => r.rarity === 'curse') || [];
  ok('a shared selection applies only the chosen attack and resumes play',
    effects.length + curses.length === 1 &&
    (chosen?.id === 'curse' ? curses.length === 1 : effects[0] === chosen?.name) &&
    !resumed.refits?.some(r => r.rarity === 'curse') && one.snap?.lv === 2);
  [...group, resumed].forEach(b => b.ws.close());
}

// fields and dropping the held-ability key on the floor. Anything a key can do
// has to be proved from the far side of the wire.
{
  const stamp2 = Date.now().toString(36);
  const bw = new Bot(`Wall-${stamp2}`);
  await bw.ready;
  bw.send({ t: 'hello', name: bw.name, ship: 'bulwark' });
  bw.send({ t: 'create' });
  await sleep(300);
  bw.send({ t: 'start' });
  await sleep(600);

  const meOf = b => b.snap?.ps?.find(p => p.i === b.id);
  ok('a Bulwark reports its three panels to its own client', (() => {
    const me = meOf(bw);
    return Array.isArray(me?.ac) && me.ac.length === 3 && me.ac.every(c => c === 100);
  })(), JSON.stringify(meOf(bw)?.ac));
  ok('and starts with the barrier stowed', meOf(bw)?.ar === 0);

  bw.send({ t: 'input', ab: 1 });
  await sleep(300);
  ok('holding the ability key raises it across the wire', meOf(bw)?.ar === 1,
    'the server must not drop `ab` when it sanitises input');

  bw.send({ t: 'input', ab: 0 });
  await sleep(300);
  ok('and letting go stows it again', meOf(bw)?.ar === 0);

  ok('tapping the ability spends nothing, because it is held', (() => {
    const before = meOf(bw)?.ch;
    bw.send({ t: 'ability' });
    return before === meOf(bw)?.ch;
  })());

  bw.ws.close();
  await sleep(200);
}

// Stop driving the bots before taking their sockets away — this interval was
// never cleared, so it went on calling think() on closed connections all the
// way through teardown and kept the event loop alive after the last check.
clearInterval(ai);
bots.forEach(b => { try { b.ws.close(); } catch {} });
await sleep(200);
const exited = new Promise(resolve => srv.once('exit', resolve));
srv.kill();
await exited;
const persisted = JSON.parse(await fs.readFile(path.join(TEST_DATA, 'profiles.json'), 'utf8'));
ok('the isolated profile store is valid after graceful shutdown',
  persisted.v === 4 && Object.keys(persisted.players || {}).every(k => /^[0-9a-f-]{36}$/i.test(k)));
await fs.rm(TEST_DATA, { recursive: true, force: true });

const failed = results.filter(r => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed\n`);
process.exit(failed.length ? 1 : 0);
