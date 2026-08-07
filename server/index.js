// ---------------------------------------------------------------------------
// STARFALL COVENANT — server. Static file host + WebSocket game rooms.
// Run with:  npm install && npm start
// ---------------------------------------------------------------------------
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from './ws.js';

import { Game } from './game.js';
import {
  PHASE, TICK_MS, SNAPSHOT_EVERY, MAX_PLAYERS, PLAYER_COLORS,
  FINAL_SECTOR, bossForSector, DIFFICULTIES, difficultyOf,
} from './constants.js';
import {
  SHIPS, META_UPGRADES, ABILITIES, shipById, metaById,
  sanitiseLoadout, loadoutFlags, LOADOUT_SLOTS,
} from './ships.js';
import { ACHIEVEMENTS, sanitiseAchievements } from './achievements.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const META_FILE = path.join(DATA, 'profiles.json');
// Unlocks every hull and hands out medals to spend, for testing. Never on by
// default, and never persisted — see getProfile().
const SANDBOX = process.env.SC_SANDBOX === '1';

const PORT = process.env.PORT || 3000;
const TEST_HOOKS = process.env.SC_TEST_HOOKS === '1';

// --- profile persistence ---------------------------------------------------
// v2 moved the meta currency from cores to medals; older files are discarded.
const PROFILE_VERSION = 4;   // v4 adds the achievement shelf
let profiles = {};
try {
  fs.mkdirSync(DATA, { recursive: true });
  const raw = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
  if (raw?.v === PROFILE_VERSION && raw.players) profiles = raw.players;
  else console.log('  · profiles from an older build discarded (economy reworked)');
} catch { profiles = {}; }

let saveTimer = null;
function saveProfiles() {
  // A sandbox session writes nothing. The unlock below is applied to the live
  // profile object, and this is where that would otherwise reach the disk —
  // one probe run was enough to gift a callsign every hull permanently. The
  // cost is that medals genuinely earned while testing are not kept either,
  // which is the right trade for a workbench switch.
  if (SANDBOX) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try { await fsp.writeFile(META_FILE, JSON.stringify({ v: PROFILE_VERSION, players: profiles }, null, 2)); }
    catch (e) { console.error('profile save failed:', e.message); }
  }, 500);
}

function getProfile(name) {
  const key = (name || 'pilot').trim().toLowerCase().slice(0, 24) || 'pilot';
  if (!profiles[key]) {
    profiles[key] = {
      name: String(name).slice(0, 16), medals: 0,
      unlocked: [], equipped: [], ships: ['scout', 'bulwark'], best: 0, runs: 0,
      achievements: [],
    };
  }
  const p = profiles[key];
  p.unlocked ||= []; p.ships ||= ['scout', 'bulwark']; p.medals ||= 0;
  p.achievements = sanitiseAchievements(p.achievements);
  p.equipped = sanitiseLoadout(p.equipped, p.unlocked);

  // A workbench switch, off unless the environment asks for it. This mutates
  // the live profile — `saveProfiles()` refuses to write anything at all while
  // the switch is on, which is what keeps it off the disk. Stop setting the
  // variable and the hangar goes back to whatever was actually earned.
  if (SANDBOX) {
    const owned = new Set(p.ships);
    for (const sh of SHIPS) owned.add(sh.id);
    p.ships = [...owned];
    p.medals = Math.max(p.medals, 40);
  }
  return p;
}

// --- static file server ----------------------------------------------------
const MUSIC = path.join(ROOT, 'music');
const MEDIA = path.join(ROOT, 'misc media');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
  '.m4a': 'audio/mp4', '.webm': 'audio/webm', '.flac': 'audio/flac',
};
const AUDIO_EXT = new Set(['.mp3', '.ogg', '.wav', '.m4a', '.webm', '.flac']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);

/**
 * Artwork dropped into "misc media". Anything whose name mentions a scene is
 * bound to it, so a file called "Starbase ….png" becomes the bar backdrop.
 */
async function listMedia() {
  let files = [];
  try { files = await fsp.readdir(MEDIA); } catch { return { starbase: null, all: [] }; }
  const images = files.filter(f => IMAGE_EXT.has(path.extname(f).toLowerCase())).sort();
  const url = f => `/media/${encodeURIComponent(f)}`;
  const starbase = images.find(f => /starbase/i.test(f)) || null;
  return { starbase: starbase ? url(starbase) : null, all: images.map(url) };
}

/**
 * Scan the music/ folder. Anything called "menu" is the lobby theme; every
 * other track joins the gameplay playlist. Filenames are never hardcoded, so
 * dropping new files into music/ just works.
 */
async function listTracks() {
  let files = [];
  try { files = await fsp.readdir(MUSIC); } catch { return { menu: null, game: [] }; }
  const audio = files
    .filter(f => AUDIO_EXT.has(path.extname(f).toLowerCase()))
    .sort((a, b) => a.localeCompare(b));
  const url = f => `/music/${encodeURIComponent(f)}`;
  const nameOf = f => path.parse(f).name;

  const menu = audio.find(f => /^menu\b/i.test(nameOf(f))) || null;
  // any number of "Starbase - …" tracks; one is picked per visit
  const starbaseFiles = audio.filter(f => /^starbase\b/i.test(nameOf(f)));

  // "Boss - Warden.mp3" binds a track to that encounter. Praetor/Preator both
  // match, so the spelling in the filename doesn't have to be exact.
  const BOSS_KEYS = {
    // "Preator" and "Praetor" both land on the same boss
    warden: /warden/i, preator: /pr[ae]{1,2}tor/i, vizier: /vizier/i, emperor: /emperor/i,
  };
  const bosses = {};
  const bossFiles = new Set();
  const spares = [];
  for (const f of audio) {
    const n = nameOf(f);
    if (!/^boss\b/i.test(n)) continue;
    // anything named "Boss …" is boss music, full stop — it never joins the
    // sector rotation. Ones that don't name a known boss become spares, used
    // for any encounter that hasn't got a track of its own.
    bossFiles.add(f);
    const key = Object.keys(BOSS_KEYS).find(k => !bosses[k] && BOSS_KEYS[k].test(n));
    if (key) bosses[key] = url(f);
    else spares.push(url(f));
  }

  // Everything left over is the sector rotation. "Track (1).mp3" and
  // "Track.mp3" are different takes; disambiguate any colliding titles.
  const seen = new Map();
  const game = audio
    .filter(f => f !== menu && !starbaseFiles.includes(f) && !bossFiles.has(f))
    .map(f => {
      const title = nameOf(f).replace(/\s*\(\d+\)\s*$/, '').trim();
      const n = (seen.get(title) || 0) + 1;
      seen.set(title, n);
      return { url: url(f), title, take: n };
    });
  for (const t of game) if (seen.get(t.title) > 1) t.title = `${t.title} ${'I'.repeat(t.take)}`;

  return {
    menu: menu ? url(menu) : null,
    starbase: starbaseFiles.map(url),
    bosses,
    bossSpare: spares[0] || null,
    game,
  };
}

/** Streams a file, awarding HTTP Range so browsers can seek in long tracks. */
async function sendFile(req, res, file) {
  const stat = await fsp.stat(file);
  if (!stat.isFile()) throw new Error('not a file');
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;
  const head = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': AUDIO_EXT.has(path.extname(file).toLowerCase()) ||
      IMAGE_EXT.has(path.extname(file).toLowerCase()) ? 'public, max-age=86400' : 'no-cache',
  };

  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      let start = m[1] ? parseInt(m[1], 10) : 0;
      let end = m[2] ? parseInt(m[2], 10) : stat.size - 1;
      if (Number.isNaN(start) || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end();
        return;
      }
      end = Math.min(end, stat.size - 1);
      res.writeHead(206, {
        ...head,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Content-Length': end - start + 1,
      });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
  }

  res.writeHead(200, { ...head, 'Content-Length': stat.size });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    let p = decodeURIComponent(url.pathname);

    if (p === '/api/tracks') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify(await listTracks()));
      return;
    }

    if (p === '/api/media') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify(await listMedia()));
      return;
    }

    // music and artwork live outside public/ so files can just be dropped in
    for (const [prefix, dir] of [['/music/', MUSIC], ['/media/', MEDIA]]) {
      if (!p.startsWith(prefix)) continue;
      const rel = path.normalize(p.slice(prefix.length)).replace(/^(\.\.[/\\])+/, '');
      const file = path.join(dir, rel);
      if (!file.startsWith(dir)) { res.writeHead(403).end('forbidden'); return; }
      await sendFile(req, res, file);
      return;
    }

    if (p === '/') p = '/index.html';
    const file = path.join(PUBLIC, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403).end('forbidden'); return; }
    await sendFile(req, res, file);
  } catch {
    if (!res.headersSent) res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('404');
  }
});

const wss = new WebSocketServer({ server });

// --- rooms -----------------------------------------------------------------
const rooms = new Map(); // code -> room
const CODE_CHARS = 'ACDEFGHJKLMNPQRTUVWXY3479';

function makeCode() {
  let c;
  do { c = Array.from({ length: 4 }, () => CODE_CHARS[(Math.random() * CODE_CHARS.length) | 0]).join(''); }
  while (rooms.has(c));
  return c;
}

function createRoom() {
  const room = {
    code: makeCode(),
    game: new Game(),
    dropped: new Map(),   // callsign -> a seat held open for a reconnect
    clients: new Set(),
    hostId: null,
    lastPhase: PHASE.LOBBY,
    frame: 0,
    idle: 0,
  };
  rooms.set(room.code, room);
  return room;
}

let nextClientId = 1;

/**
 * Write an achievement to a profile and tell that client. Cosmetic, so it never
 * touches medals or unlocks — it just records that the thing happened.
 */
function grant(client, id) {
  const prof = getProfile(client.name);
  if (prof.achievements.includes(id)) return false;
  prof.achievements.push(id);
  saveProfiles();
  send(client.ws, { t: 'profile', profile: prof });
  send(client.ws, { t: 'achieved', id });
  return true;
}

/** Owning every permanent unlock is about your own shelf, so it is personal. */
function checkCollector(client) {
  const prof = getProfile(client.name);
  if (META_UPGRADES.every(m => prof.unlocked.includes(m.id))) grant(client, 'collector');
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function broadcast(room, obj) {
  const s = JSON.stringify(obj);
  for (const c of room.clients) if (c.ws.readyState === 1) c.ws.send(s);
}

function lobbyState(room) {
  return {
    t: 'room',
    code: room.code,
    host: room.hostId,
    phase: room.game.phase,
    level: room.game.level,
    difficulty: room.game.diff.id,
    difficulties: DIFFICULTIES.map(d => ({ id: d.id, name: d.name, desc: d.desc })),
    players: [...room.game.players.values()].map(p => ({
      id: p.id, name: p.name, ship: p.shipId, color: p.colorIdx,
      ready: p.ready, medals: getProfile(p.name).medals,
      owned: getProfile(p.name).ships, equipped: getProfile(p.name).equipped,
    })),
  };
}

/** Cores are shared, so every buy re-pushes the shop to the whole crew. */
function pushStarbase(room) {
  if (!room || room.game.phase !== PHASE.STARBASE) return;
  for (const c of room.clients) {
    const p = room.game.players.get(c.id);
    if (p) send(c.ws, { t: 'starbase', state: room.game.starbaseState(p) });
  }
}

function freeColor(room) {
  const used = new Set([...room.game.players.values()].map(p => p.colorIdx));
  for (let i = 0; i < PLAYER_COLORS.length; i++) if (!used.has(i)) return i;
  return 0;
}

// A dropped pilot keeps their run for a few minutes. Losing a 40-minute build
// to one flaky moment on the wifi is the worst thing that can happen in a
// co-op session, and it costs almost nothing to hold the seat open.
const RECONNECT_GRACE_MS = 3 * 60 * 1000;
const pilotKey = name => String(name || 'pilot').trim().toLowerCase().slice(0, 24) || 'pilot';

/** Is this room in the middle of a run, as opposed to sitting in the lobby? */
function runLive(room) {
  const ph = room.game.phase;
  return ph !== PHASE.LOBBY && ph !== PHASE.GAME_OVER && ph !== PHASE.VICTORY;
}

/** Forget seats nobody came back to. */
function sweepDropped(room) {
  const now = Date.now();
  for (const [k, d] of room.dropped) {
    if (now - d.at > RECONNECT_GRACE_MS) room.dropped.delete(k);
  }
}

function joinRoom(client, room) {
  if (room.game.players.size >= MAX_PLAYERS) { send(client.ws, { t: 'err', m: 'Room is full (4 max).' }); return; }
  if (room.game.phase !== PHASE.LOBBY && room.game.phase !== PHASE.GAME_OVER && room.game.phase !== PHASE.VICTORY) {
    // late join: drop straight in as a live pilot
  }
  client.room = room;
  room.clients.add(client);
  const prof = getProfile(client.name);

  // Same callsign, same run, still inside the grace window? Put them back in
  // the seat they left — hull, refits, charges, escorts, score and all.
  sweepDropped(room);
  const seat = room.dropped.get(pilotKey(client.name));
  let p;
  if (seat && runLive(room)) {
    room.dropped.delete(pilotKey(client.name));
    p = seat.p;
    p.id = client.id;
    p.input = { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 };
    // their old colour may have been handed out while they were away
    if ([...room.game.players.values()].some(q => q.colorIdx === p.colorIdx)) {
      p.colorIdx = freeColor(room);
    }
    room.game.players.set(client.id, p);
    client.ship = p.shipId;
    send(client.ws, { t: 'err', m: `Welcome back — your run was held for you.` });
  } else {
    p = room.game.addPlayer(client.id, client.name, client.ship,
      loadoutFlags(prof.equipped), freeColor(room));
  }
  p.ready = false;
  if (room.hostId == null) room.hostId = client.id;
  send(client.ws, { t: 'joined', code: room.code, id: client.id });
  broadcast(room, lobbyState(room));
}

function leaveRoom(client, { keepSeat = false } = {}) {
  const room = client.room;
  if (!room) return;
  room.clients.delete(client);
  // a dropped link holds the seat; deliberately leaving gives it up
  const p = room.game.players.get(client.id);
  if (keepSeat && p && runLive(room)) {
    room.dropped.set(pilotKey(client.name), { at: Date.now(), p });
  }
  room.game.removePlayer(client.id);
  client.room = null;
  if (room.hostId === client.id) {
    const first = [...room.clients][0];
    room.hostId = first ? first.id : null;
  }
  sweepDropped(room);
  // keep an empty room alive only while somebody still has a seat waiting
  if (room.clients.size === 0 && room.dropped.size === 0) rooms.delete(room.code);
  else if (room.clients.size > 0) broadcast(room, lobbyState(room));
}

wss.on('connection', ws => {
  const client = { id: nextClientId++, ws, name: 'Pilot', ship: 'scout', room: null };
  send(ws, {
    t: 'welcome', id: client.id,
    achievements: ACHIEVEMENTS,
    ships: SHIPS.map(s => ({
      id: s.id, name: s.name, blurb: s.blurb, cost: s.unlockCost, base: s.base,
      ability: ABILITIES[s.ability] || null,
      secret: !!s.secret,
    })),
    metaUpgrades: META_UPGRADES,
    loadoutSlots: LOADOUT_SLOTS,
    // enough for the client to draw its own sector chart
    finalSector: FINAL_SECTOR,
    bossSectors: Array.from({ length: FINAL_SECTOR }, (_, i) => i + 1)
      .filter(n => bossForSector(n))
      .map(n => ({ n, boss: bossForSector(n) })),
  });

  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    const room = client.room;
    const g = room?.game;

    switch (m.t) {
      case 'hello': {
        client.name = String(m.name || 'Pilot').slice(0, 16).replace(/[^\w \-.]/g, '') || 'Pilot';
        const prof = getProfile(client.name);
        prof.name = client.name;
        client.ship = prof.ships.includes(m.ship) ? m.ship : 'scout';
        send(ws, { t: 'profile', profile: prof });
        saveProfiles();
        break;
      }
      case 'create': {
        if (room) leaveRoom(client);
        joinRoom(client, createRoom());
        break;
      }
      case 'join': {
        const target = rooms.get(String(m.code || '').toUpperCase().trim());
        if (!target) { send(ws, { t: 'err', m: 'No room with that code.' }); break; }
        if (room) leaveRoom(client);
        joinRoom(client, target);
        break;
      }
      case 'leave': leaveRoom(client); break;
      case 'ship': {
        const prof = getProfile(client.name);
        if (!prof.ships.includes(m.id)) { send(ws, { t: 'err', m: 'Ship not unlocked.' }); break; }
        client.ship = m.id;
        if (g && g.phase === PHASE.LOBBY) {
          const p = g.players.get(client.id);
          if (p) p.shipId = m.id;
          broadcast(room, lobbyState(room));
        }
        break;
      }
      case 'buyship': {
        const prof = getProfile(client.name);
        const s = shipById(m.id);
        if (!s || prof.ships.includes(s.id)) break;
        if (prof.medals < s.unlockCost) { send(ws, { t: 'err', m: `Need ${s.unlockCost} medals.` }); break; }
        prof.medals -= s.unlockCost; prof.ships.push(s.id);
        saveProfiles();
        send(ws, { t: 'profile', profile: prof });
        checkCollector(client);            // that may have been the last one
        if (room) broadcast(room, lobbyState(room));
        break;
      }
      case 'buymeta': {
        const prof = getProfile(client.name);
        const u = metaById(m.id);
        if (!u) break;
        if (prof.unlocked.includes(u.id)) { send(ws, { t: 'err', m: 'Already unlocked.' }); break; }
        if (prof.medals < u.cost) { send(ws, { t: 'err', m: `Need ${u.cost} medals.` }); break; }
        prof.medals -= u.cost;
        prof.unlocked.push(u.id);
        // slot it in automatically if there's room
        if (prof.equipped.length < LOADOUT_SLOTS) prof.equipped.push(u.id);
        saveProfiles();
        send(ws, { t: 'profile', profile: prof });
        checkCollector(client);            // that may have been the last one
        if (room) broadcast(room, lobbyState(room));
        break;
      }
      case 'equip': {
        const prof = getProfile(client.name);
        const id = m.id;
        if (!metaById(id) || !prof.unlocked.includes(id)) break;
        const i = prof.equipped.indexOf(id);
        if (i >= 0) prof.equipped.splice(i, 1);
        else if (prof.equipped.length >= LOADOUT_SLOTS) {
          send(ws, { t: 'err', m: `Only ${LOADOUT_SLOTS} may be equipped — unequip one first.` });
          break;
        } else prof.equipped.push(id);
        prof.equipped = sanitiseLoadout(prof.equipped, prof.unlocked);
        saveProfiles();
        send(ws, { t: 'profile', profile: prof });
        checkCollector(client);            // that may have been the last one
        if (room) broadcast(room, lobbyState(room));
        break;
      }
      // --- starbase ---------------------------------------------------
      case 'buy': {
        if (!g) break;
        g.buy(client.id, m.id);
        pushStarbase(room);
        break;
      }
      case 'sbready': {
        if (!g) break;
        g.setStarbaseReady(client.id, m.v);
        pushStarbase(room);
        break;
      }
      case 'contract': {
        if (!g) break;
        g.acceptContract(client.id, m.id);
        pushStarbase(room);
        break;
      }
      case 'ready': {
        if (!g) break;
        const p = g.players.get(client.id);
        if (p) p.ready = !!m.v;
        broadcast(room, lobbyState(room));
        break;
      }
      // only the host sets the difficulty, and only before a run is underway
      case 'difficulty': {
        if (!g || client.id !== room.hostId) break;
        if (g.phase !== PHASE.LOBBY && g.phase !== PHASE.GAME_OVER && g.phase !== PHASE.VICTORY) break;
        g.diff = difficultyOf(m.v);
        broadcast(room, lobbyState(room));
        break;
      }
      // Wipe this callsign's meta progress. Deliberately only reachable from
      // the title screen, so nobody can reset out from under a live crew.
      case 'wipe': {
        if (g && g.phase !== PHASE.LOBBY && g.phase !== PHASE.GAME_OVER && g.phase !== PHASE.VICTORY) break;
        const prof = getProfile(client.name);
        prof.medals = 0;
        prof.unlocked = [];
        prof.equipped = [];
        prof.ships = ['scout', 'bulwark'];
        prof.best = 0;
        prof.runs = 0;
        prof.achievements = [];
        saveProfiles();
        if (g) {
          const p = g.players.get(client.id);
          if (p) { p.shipId = 'scout'; p.meta = {}; }
          broadcast(room, lobbyState(room));
        }
        send(client.ws, { t: 'profile', profile: prof });
        send(client.ws, { t: 'err', m: 'Progress reset — every medal and unlock is gone.' });
        break;
      }
      case 'start': {
        if (!g || client.id !== room.hostId) break;
        if (g.phase !== PHASE.LOBBY && g.phase !== PHASE.GAME_OVER && g.phase !== PHASE.VICTORY) break;
        for (const p of g.players.values()) {
          const prof = getProfile(p.name);
          p.meta = loadoutFlags(prof.equipped);
          p.shipId = prof.ships.includes(p.shipId) ? p.shipId : 'scout';
        }
        room.dropped.clear();
        g.startRun();
        room.lastPhase = null;
        broadcast(room, { t: 'runstart', level: g.level });
        break;
      }
      case 'input': {
        if (!g) break;
        g.setInput(client.id, {
          l: m.l ? 1 : 0, r: m.r ? 1 : 0, u: m.u ? 1 : 0, d: m.d ? 1 : 0,
          f: m.f ? 1 : 0, dash: m.dash ? 1 : 0,
          // held abilities live here too — the Bulwark's barrier is raised for
          // as long as this is set, not fired once like the charge abilities
          ab: m.ab ? 1 : 0,
        });
        break;
      }
      case 'ability': {
        if (!g) break;
        g.useAbility(client.id);
        break;
      }
      case 'pick': {
        if (!g) break;
        g.choose(client.id, m.id);
        broadcast(room, { t: 'draftsync', picked: Object.fromEntries([...g.players.values()].map(p => [p.id, p.picked])) });
        break;
      }
      case 'toLobby': {
        if (!g || client.id !== room.hostId) break;
        g.phase = PHASE.LOBBY;
        g.enemies.length = 0; g.pbullets.length = 0; g.ebullets.length = 0; g.pickups.length = 0;
        for (const p of g.players.values()) p.ready = false;
        room.lastPhase = PHASE.LOBBY;
        broadcast(room, lobbyState(room));
        break;
      }
      // Test-only hooks. Disabled unless SC_TEST_HOOKS=1 is set in the
      // environment, so a normal (or tunnelled) server exposes nothing.
      case 'debug': {
        if (!TEST_HOOKS || !g) break;
        if (m.op === 'achieve' && room) { for (const c of room.clients) grant(c, String(m.id)); }
        else if (m.op === 'sector') { g.level = Math.max(0, (m.n | 0) - 1); g.beginLevel(); }
        else if (m.op === 'clear') {
          for (let i = g.enemies.length - 1; i >= 0; i--) {
            const e = g.enemies[i];
            g.killEnemy(e, g.players.get(client.id));
            g.enemies.splice(i, 1);
          }
        } else if (m.op === 'cores') g.cores = Math.max(0, m.v | 0);
        break;
      }
      case 'ping': send(ws, { t: 'pong', ts: m.ts }); break;
    }
  });

  ws.on('close', () => leaveRoom(client, { keepSeat: true }));
  ws.on('error', () => {});
});

// --- global tick -----------------------------------------------------------
const dt = TICK_MS / 1000;
const MAX_CATCHUP = 5;             // steps per callback; past this we have lost time
let last = Date.now();
let acc = 0;                       // real milliseconds owed to the simulation

setInterval(() => {
  const now = Date.now();

  // An accumulator, because `Math.round((now - last) / TICK_MS)` threw away the
  // remainder every callback. On a busy box the interval fires at, say, 22ms:
  // that rounds to a single 16.67ms step, so the simulation quietly ran at 76%
  // speed for as long as the load lasted. Everything felt heavy and late — not
  // because input was delayed, but because the whole world was in slow motion.
  // Carrying the fraction keeps the sim on real time no matter how the loop
  // slips.
  acc += now - last;
  last = now;
  let steps = 0;
  while (acc >= TICK_MS && steps < MAX_CATCHUP) { acc -= TICK_MS; steps++; }
  // a long stall (a laptop lid, a GC pause) is time we cannot honestly replay
  if (acc > TICK_MS * MAX_CATCHUP) acc = 0;
  if (steps === 0) return;

  for (const room of rooms.values()) {
    const g = room.game;
    for (let i = 0; i < steps; i++) g.step(dt);

    // phase transition notifications
    if (g.phase !== room.lastPhase) {
      if (g.phase === PHASE.DRAFT) {
        for (const c of room.clients) {
          const p = g.players.get(c.id);
          send(c.ws, { t: 'draft', offers: p?.offers || [], timer: g.phaseTimer });
        }
      }
      if (g.phase === PHASE.STARBASE) pushStarbase(room);
      if (g.phase === PHASE.GAME_OVER || g.phase === PHASE.VICTORY) {
        // medals are the take-home currency — one per boss felled
        // Something follows you back. Reaching the Throne and losing there is
        // the only way the Reliquary is ever handed out — a defeat that pays,
        // and one nobody can stumble into early.
        const atTheThrone = g.phase === PHASE.GAME_OVER && g.level >= FINAL_SECTOR;
        for (const p of g.players.values()) {
          const prof = getProfile(p.name);
          prof.medals += g.medals;
          prof.runs = (prof.runs || 0) + 1;
          prof.best = Math.max(prof.best || 0, g.level);
          if (atTheThrone && !prof.ships.includes('reliquary')) {
            prof.ships.push('reliquary');
            const c = room.clients.find(x => x.id === p.id);
            if (c) send(c.ws, { t: 'secret', ship: 'reliquary' });
          }
        }
        saveProfiles();
        broadcast(room, { t: 'end', stats: g.finalStats, host: room.hostId });
        for (const c of room.clients) send(c.ws, { t: 'profile', profile: getProfile(c.name) });
      }
      room.lastPhase = g.phase;
    }

    // the crew shares lives and scrap, so it shares credit — an achievement
    // earned by anyone is written to every profile in the room
    for (const ev of g.events) {
      if (ev.t !== 'achieve') continue;
      for (const c of room.clients) grant(c, ev.id);
    }

    // a pilot's refit list only changes on a draft or a purchase, so push it
    // when it does rather than paying for it in every snapshot
    for (const c of room.clients) {
      const p = g.players.get(c.id);
      if (!p) continue;
      if (c.refits !== p.upgradeList.length) {
        c.refits = p.upgradeList.length;
        send(c.ws, { t: 'refits', list: p.upgradeList });
      }
    }

    // Counted in simulation steps, not in callbacks. `setInterval` slips under
    // load — and it slips worst on a machine that is running the server and a
    // browser at once, which is the common case here — so the loop catches up
    // with several steps at a time. Ticking this once per callback meant every
    // late frame also delayed the snapshot: the sim stayed on time while the
    // picture of it arrived at 14Hz instead of 20, which reads as input lag.
    room.frame += steps;
    if (room.frame - (room.snapAt || 0) >= SNAPSHOT_EVERY && g.phase !== PHASE.LOBBY) {
      room.snapAt = room.frame;
      broadcast(room, { t: 's', s: g.snapshot() });
    }
  }
}, TICK_MS);

server.listen(PORT, () => {
  const nets = os.networkInterfaces();
  const lan = Object.values(nets).flat()
    .filter(n => n && n.family === 'IPv4' && !n.internal)
    .map(n => n.address);
  console.log('\n  ★ STARFALL COVENANT');
  console.log(`  ├ you        http://localhost:${PORT}`);
  for (const ip of lan) console.log(`  ├ same wifi  http://${ip}:${PORT}`);
  console.log(`  └ over the internet:  npx localtunnel --port ${PORT}`);
  console.log('\n  Create a crew, share the 4-letter code, launch.\n');
});
