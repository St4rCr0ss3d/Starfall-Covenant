// ---------------------------------------------------------------------------
// STARFALL COVENANT — server. Static file host + WebSocket game rooms.
// Run with:  npm install && npm start
// ---------------------------------------------------------------------------
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from './ws.js';

import { Game } from './game.js';
import { linkRace, raceTeams, sabotage, sabotageChoices, SABOTAGE } from './race.js';
import {
  PHASE, TICK_MS, SNAPSHOT_EVERY, MAX_PLAYERS, PLAYER_COLORS, roomCapacity,
  FINAL_SECTOR, BOSS, bossForSector, DIFFICULTIES, difficultyOf,
} from './constants.js';
import {
  SHIPS, META_UPGRADES, ABILITIES, shipById, metaById,
  sanitiseLoadout, loadoutFlags, LOADOUT_SLOTS,
} from './ships.js';
import { ACHIEVEMENTS, sanitiseAchievements } from './achievements.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.SC_DATA_DIR ? path.resolve(process.env.SC_DATA_DIR) : path.join(ROOT, 'data');
const META_FILE = path.join(DATA, 'profiles.json');
const META_BACKUP = `${META_FILE}.bak`;
// Unlocks every hull and hands out medals to spend, for testing. Never on by
// default, and never persisted — see getProfile().
const SANDBOX = process.env.SC_SANDBOX === '1';

const PORT = process.env.PORT || 3000;
const TEST_HOOKS = process.env.SC_TEST_HOOKS === '1';

// Point this at a public bucket/CDN directory containing the same filenames as
// music/ to keep large audio transfers off the game server. The local folder
// remains the catalogue, so all of the existing filename-based routing still
// works and an unset/invalid value safely falls back to /music/.
function externalMusicBase(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    url.hash = '';
    url.search = '';
    return url.toString().replace(/\/+$/, '');
  } catch { return ''; }
}
const MUSIC_BASE_URL = externalMusicBase(process.env.SC_MUSIC_BASE_URL);
if (process.env.SC_MUSIC_BASE_URL && !MUSIC_BASE_URL) {
  console.warn('  · SC_MUSIC_BASE_URL must be an absolute http(s) URL; serving music locally');
}

// --- profile persistence ---------------------------------------------------
// v2 moved the meta currency from cores to medals; older files are discarded.
const PROFILE_VERSION = 4;   // v4 adds the achievement shelf
const PROFILE_COOKIE_VERSION = 1;
const PROFILE_ID_COOKIE = 'sc_pid';
const PROFILE_DATA_COOKIE = 'sc_profile';
const PROFILE_MAX_AGE = 60 * 60 * 24 * 365 * 2;
let profiles = {};
let primaryHealthy = false;
fs.mkdirSync(DATA, { recursive: true });

function loadProfileFile(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (raw?.v !== PROFILE_VERSION || !raw.players || typeof raw.players !== 'object') {
    throw new Error('unsupported profile format');
  }
  return raw.players;
}

try {
  profiles = loadProfileFile(META_FILE);
  primaryHealthy = true;
} catch (primaryError) {
  try {
    profiles = loadProfileFile(META_BACKUP);
    console.warn(`  · recovered profiles from backup (${primaryError.message})`);
  } catch (backupError) {
    if (fs.existsSync(META_FILE) || fs.existsSync(META_BACKUP)) {
      console.error(`  · profile store unreadable; preserving it and starting empty: ${primaryError.message}`);
    }
    profiles = {};
  }
}

let saveTimer = null;
let saveChain = Promise.resolve();
async function saveProfilesNow() {
  if (SANDBOX) return;
  const body = JSON.stringify({ v: PROFILE_VERSION, players: profiles }, null, 2);
  const temp = `${META_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(temp, body, 'utf8');
  if (primaryHealthy) {
    try { await fsp.copyFile(META_FILE, META_BACKUP); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  await fsp.rename(temp, META_FILE);
  primaryHealthy = true;
}

function saveProfiles() {
  // A sandbox session writes nothing. The unlock below is applied to the live
  // profile object, and this is where that would otherwise reach the disk —
  // one probe run was enough to gift a callsign every hull permanently. The
  // cost is that medals genuinely earned while testing are not kept either,
  // which is the right trade for a workbench switch.
  if (SANDBOX) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveChain = saveChain.then(saveProfilesNow).catch(e => {
      console.error('profile save failed:', e.message);
    });
  }, 500);
}

const pilotKey = name => String(name || 'pilot').trim().toLowerCase().slice(0, 24) || 'pilot';
const cleanName = name => String(name || 'Pilot').slice(0, 16).replace(/[^\w \-.]/g, '') || 'Pilot';
const validIds = (value, catalogue) => {
  const allowed = new Set(catalogue.map(x => x.id));
  return [...new Set(Array.isArray(value) ? value.filter(x => typeof x === 'string' && allowed.has(x)) : [])];
};

function normaliseProfile(value, fallbackName = 'Pilot') {
  const raw = value && typeof value === 'object' ? value : {};
  const unlocked = validIds(raw.unlocked, META_UPGRADES);
  const ships = validIds(raw.ships, SHIPS);
  for (const id of ['scout', 'bulwark']) if (!ships.includes(id)) ships.push(id);
  return {
    name: cleanName(raw.name || fallbackName),
    medals: Math.max(0, Math.min(1e9, Number.isFinite(raw.medals) ? Math.floor(raw.medals) : 0)),
    unlocked,
    equipped: sanitiseLoadout(raw.equipped, unlocked),
    ships,
    best: Math.max(0, Math.min(FINAL_SECTOR, raw.best | 0)),
    runs: Math.max(0, Math.min(1e9, raw.runs | 0)),
    achievements: sanitiseAchievements(raw.achievements),
  };
}

function getProfile(owner) {
  const key = typeof owner === 'string' ? owner : owner.profileId;
  const name = typeof owner === 'string' ? 'Pilot' : owner.name;
  if (!profiles[key]) {
    profiles[key] = normaliseProfile(null, name);
  }
  const p = profiles[key] = normaliseProfile(profiles[key], name);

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

/** Recognise secret hulls earned before their cosmetic awards existed. */
function backfillSecretShipAwards(prof) {
  const pairs = [
    ['reliquary', 'reliquary_unlocked'],
    ['lastlight', 'lastlight_unlocked'],
    ['mecha', 'mecha_unlocked'],
  ];
  for (const [ship, award] of pairs) {
    if (prof.ships.includes(ship) && !prof.achievements.includes(award)) {
      prof.achievements.push(award);
    }
  }
}

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const at = part.indexOf('=');
    if (at < 1) continue;
    out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return out;
}

function decodeProfileCookie(value) {
  if (!value || value.length > 3800) return null;
  try {
    const text = Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const data = JSON.parse(text);
    return data?.v === PROFILE_COOKIE_VERSION ? normaliseProfile(data.p) : null;
  } catch { return null; }
}

function requestProfileId(req, res = null) {
  const cookies = parseCookies(req.headers.cookie);
  let id = cookies[PROFILE_ID_COOKIE];
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id || '')) {
    id = crypto.randomUUID();
    if (res) {
      const forwardedHttps = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
      const secure = forwardedHttps || req.socket.encrypted ? '; Secure' : '';
      res.setHeader('Set-Cookie', `${PROFILE_ID_COOKIE}=${id}; Path=/; Max-Age=${PROFILE_MAX_AGE}; HttpOnly; SameSite=Lax${secure}`);
    }
  }
  return { id, cookieProfile: decodeProfileCookie(cookies[PROFILE_DATA_COOKIE]) };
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
  const url = f => `${MUSIC_BASE_URL || '/music'}/${encodeURIComponent(f)}`;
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

/** `pipe` alone leaves the file open for good when a listener skips the track. */
function streamTo(res, stream) {
  pipeline(stream, res, () => {});    // a dropped download is not an error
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
      streamTo(res, fs.createReadStream(file, { start, end }));
      return;
    }
  }

  res.writeHead(200, { ...head, 'Content-Length': stat.size });
  if (req.method === 'HEAD') { res.end(); return; }
  streamTo(res, fs.createReadStream(file));
}

const server = http.createServer(async (req, res) => {
  try {
    requestProfileId(req, res);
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

function sameOriginUpgrade(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // native clients and the integration harness
  try { return new URL(origin).host.toLowerCase() === String(req.headers.host || '').toLowerCase(); }
  catch { return false; }
}

const wss = new WebSocketServer({ server, verifyClient: sameOriginUpgrade });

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
    games: null,
    mode: 'standard',
    teamOf: new Map(),
    raceWinner: null,
    raceSettled: false,
    dropped: new Map(),   // browser profile id -> a seat held open for a reconnect
    clients: new Set(),
    hostId: null,
    lastPhase: PHASE.LOBBY,
    lastDraftTurn: null,
    frame: 0,
    idle: 0,
    paused: false,        // solo runs only
    faults: 0,
  };
  rooms.set(room.code, room);
  return room;
}

const terminalPhase = ph => ph === PHASE.GAME_OVER || ph === PHASE.VICTORY;
const raceActive = room => !!room?.games;
const roomGames = room => room?.games || (room?.game ? [room.game] : []);
const roomPlayers = room => roomGames(room).flatMap(g => [...g.players.values()]);
function gameFor(room, id) {
  if (!room) return null;
  if (!raceActive(room)) return room.game;
  const team = room.teamOf.get(id);
  if (team != null) return room.games[team] || null;
  return room.games.find(g => g.players.has(id)) || null;
}
const clientsFor = (room, team = null) => [...room.clients].filter(c =>
  team == null || room.teamOf.get(c.id) === team);

function sendRoomState(room) {
  for (const c of room.clients) send(c.ws, lobbyState(room, c));
}

/** Split the lobby into two independently simulated crews on one shared seed. */
function startRace(room) {
  const roster = roomPlayers(room).sort((a, b) => a.id - b.id);
  const { teams, valid } = raceTeams(roster);
  if (!valid) return false;
  const seed = crypto.randomInt(1, 0x7fffffff);
  const diff = roomGames(room)[0]?.diff?.id || room.game.diff.id;
  const games = [new Game({ seed, difficulty: diff }), new Game({ seed, difficulty: diff })];
  room.teamOf.clear();
  roster.forEach(old => {
    const team = teams.get(old.id);
    const p = games[team].addPlayer(old.id, old.name, old.shipId, old.meta, old.colorIdx);
    p.preference = old.preference;
    p.profileId = old.profileId;
    room.teamOf.set(p.id, team);
  });
  room.games = games;
  room.raceWinner = null;
  room.raceSettled = false;
  room.lastPhases = [null, null];
  room.lastDraftTurns = [null, null];
  room.frame = 0; room.snapAt = 0;
  for (const g of games) {
    // Keep all six lobby colours distinct, but centre each crew on its own field.
    let slot = -(g.players.size - 1) / 2;
    for (const p of g.players.values()) p.raceOffset = slot++;
    g.startRun();
  }
  linkRace(...games);
  return true;
}

/** Collapse paired race simulations back into one ordinary lobby roster. */
function returnToLobby(room) {
  const roster = roomPlayers(room);
  const diff = roomGames(room)[0]?.diff?.id || room.game.diff.id;
  const lobby = new Game({ difficulty: diff });
  lobby.coopetition = room.mode === 'coopetition';
  for (const old of roster) {
    const p = lobby.addPlayer(old.id, old.name, old.shipId, old.meta, old.colorIdx);
    p.preference = old.preference;
    p.profileId = old.profileId;
    p.ready = false;
  }
  room.game = lobby;
  room.games = null;
  room.teamOf.clear();
  room.raceWinner = null;
  room.raceSettled = false;
  room.lastPhase = PHASE.LOBBY;
  room.lastDraftTurn = null;
}

const axis = v => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);

let nextClientId = 1;

/**
 * Write an achievement to a profile and tell that client. Cosmetic, so it never
 * touches medals or unlocks — it just records that the thing happened.
 */
function grantProfile(owner, id, client = null) {
  const prof = getProfile(owner);
  if (prof.achievements.includes(id)) return false;
  prof.achievements.push(id);
  saveProfiles();
  if (client) {
    send(client.ws, { t: 'profile', profile: prof });
    send(client.ws, { t: 'achieved', id });
  }
  return true;
}

function grant(client, id) {
  return grantProfile(client, id, client);
}

/** Owning every permanent unlock is about your own shelf, so it is personal. */
function checkCollector(client) {
  const prof = getProfile(client);
  if (META_UPGRADES.every(m => prof.unlocked.includes(m.id))) grant(client, 'collector');
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function broadcast(room, obj) {
  const s = JSON.stringify(obj);
  for (const c of room.clients) if (c.ws.readyState === 1) c.ws.send(s);
}

function lobbyState(room, client = null) {
  const own = client ? gameFor(room, client.id) : roomGames(room)[0];
  const roster = roomPlayers(room).sort((a, b) => a.id - b.id);
  const lineup = room.mode === 'race' ? raceTeams(roster) : null;
  return {
    t: 'room',
    code: room.code,
    host: room.hostId,
    phase: own?.phase || PHASE.LOBBY,
    level: own?.level || 0,
    difficulty: (own || room.game).diff.id,
    mode: room.mode,
    coopetition: room.mode === 'coopetition',
    difficulties: DIFFICULTIES.map(d => ({ id: d.id, name: d.name, desc: d.desc })),
    raceReady: lineup?.valid,
    players: roster.map(p => ({
      id: p.id, name: p.name, ship: p.shipId, color: p.colorIdx,
      team: lineup ? (raceActive(room) ? room.teamOf : lineup.teams).get(p.id) : null,
      preference: p.preference ?? null,
      ready: p.ready, medals: getProfile(p.profileId).medals,
      owned: getProfile(p.profileId).ships, equipped: getProfile(p.profileId).equipped,
    })),
  };
}

/** Cores are shared, so every buy re-pushes the shop to the whole crew. */
function pushStarbase(room) {
  if (!room) return;
  for (const c of room.clients) {
    const g = gameFor(room, c.id);
    if (g?.phase !== PHASE.STARBASE) continue;
    const p = g.players.get(c.id);
    if (p) send(c.ws, { t: 'starbase', state: g.starbaseState(p) });
  }
}

/** A shared draft changes after every pick, so send each pilot their current view. */
function pushDraft(room) {
  if (!room) return;
  for (const c of room.clients) {
    const g = gameFor(room, c.id);
    if (g?.phase !== PHASE.DRAFT) continue;
    room.lastDraftTurn = g.coopetition ? (g.draftOrder[0] ?? null) : null;
    const picked = Object.fromEntries([...g.players.values()].map(p => [p.id, p.picked]));
    const p = g.players.get(c.id);
    if (!p) continue;
    c.openingRound = g.openingRound;
    send(c.ws, {
      t: 'draft', offers: p.offers || [], timer: g.phaseTimer,
      label: g.level === 0 || g.salvageOnly ? g.banner : undefined,
      salvage: p.salvage, salvageOnly: g.salvageOnly,
      coopetition: !!g.coopetition,
      turn: g.coopetition ? (g.draftOrder[0] ?? null) : null,
      order: g.coopetition ? [...g.draftOrder] : [],
      picked,
    });
  }
}

function freeColor(room) {
  const used = new Set(roomPlayers(room).map(p => p.colorIdx));
  for (let i = 0; i < PLAYER_COLORS.length; i++) if (!used.has(i)) return i;
  return 0;
}

function setRoomMode(room, client, mode) {
  const roster = roomPlayers(room);
  if (roster.length > roomCapacity(mode)) {
    send(client.ws, { t: 'err', m: 'Standard and Coopetition allow up to four pilots. Reduce the crew before switching.' });
    return;
  }
  if (raceActive(room)) returnToLobby(room);
  room.mode = mode;
  room.game.coopetition = mode === 'coopetition';
  if (mode !== 'race') {
    // A high-numbered race colour may still be occupied after others leave.
    for (const p of room.game.players.values()) {
      if (p.colorIdx >= MAX_PLAYERS) p.colorIdx = freeColor(room);
    }
  }
  sendRoomState(room);
}

// A dropped pilot keeps their run for a few minutes. Losing a 40-minute build
// to one flaky moment on the wifi is the worst thing that can happen in a
// co-op session, and it costs almost nothing to hold the seat open.
const RECONNECT_GRACE_MS = Math.max(100,
  Number(process.env.SC_RECONNECT_GRACE_MS) || 3 * 60 * 1000);
/** Is this room in the middle of a run, as opposed to sitting in the lobby? */
function runLive(room) {
  return roomGames(room).some(g => g.phase !== PHASE.LOBBY && !terminalPhase(g.phase));
}

/** Only a pilot flying alone may stop the clock. */
function setPaused(room, on) {
  const next = !!on && room.clients.size === 1 && !raceActive(room) && runLive(room);
  if (room.paused === next) return;
  room.paused = next;
  broadcast(room, { t: 'paused', v: next });
}

/**
 * The same browser is back while its old link still looks open, which is what
 * a wifi drop leaves behind. Retire that link and hand its seat over.
 */
function takeOver(client, room) {
  const old = [...room.clients].find(c => c !== client && c.profileId === client.profileId);
  if (!old) return;
  const wasHost = room.hostId === old.id;
  leaveRoom(old, { keepSeat: true });
  rooms.set(room.code, room);         // an emptied lobby would have been dropped
  if (wasHost) room.hostId = client.id;
  send(old.ws, { t: 'replaced' });
}

/** Forget seats nobody came back to. */
function sweepDropped(room) {
  const now = Date.now();
  for (const [k, d] of room.dropped) {
    if (now - d.at > RECONNECT_GRACE_MS) room.dropped.delete(k);
  }
}

function joinRoom(client, room) {
  const cap = roomCapacity(room.mode);
  if (roomPlayers(room).length >= cap) {
    send(client.ws, { t: 'err', m: `Room is full (${cap} max).` });
    return;
  }
  if (raceActive(room) && !runLive(room)) {
    send(client.ws, { t: 'err', m: 'Race finished. Wait for the host to return to the lobby.' });
    return;
  }
  client.room = room;
  room.clients.add(client);
  if (room.clients.size > 1) setPaused(room, false);
  const prof = getProfile(client);

  if ([...room.clients].some(c => c !== client && c.profileId === client.profileId)) {
    room.clients.delete(client);
    client.room = null;
    send(client.ws, { t: 'err', m: 'This browser is already aboard that crew.' });
    return;
  }

  // Same browser identity, same run, still inside the grace window? Put them back in
  // the seat they left — hull, refits, charges, escorts, score and all.
  sweepDropped(room);
  const seat = room.dropped.get(client.profileId);
  let p;
  if (seat && runLive(room)) {
    room.dropped.delete(client.profileId);
    p = seat.p;
    p.id = client.id;
    if (p.mecha) p.mecha.hold = null;
    p.snapHeld = false; p.snapT = 0;
    p.input = { l: 0, r: 0, u: 0, d: 0, f: 0, dash: 0 };
    // their old colour may have been handed out while they were away
    if (roomPlayers(room).some(q => q.colorIdx === p.colorIdx)) {
      p.colorIdx = freeColor(room);
    }
    if (raceActive(room)) {
      room.teamOf.set(client.id, seat.team);
      room.games[seat.team].players.set(client.id, p);
    } else room.game.players.set(client.id, p);
    if (p.mecha && !p.alive && p.wing.length) gameFor(room, client.id).dropHull(p, false, true);
    client.ship = p.shipId;
    send(client.ws, { t: 'err', m: `Welcome back — your run was held for you.` });
  } else {
    if (raceActive(room) && runLive(room)) {
      room.clients.delete(client);
      client.room = null;
      send(client.ws, { t: 'err', m: 'The Throne Race is already underway.' });
      return;
    }
    p = room.game.addPlayer(client.id, client.name, client.ship,
      loadoutFlags(prof.equipped), freeColor(room));
  }
  p.profileId = client.profileId;
  p.ready = false;
  if (seat && runLive(room)) gameFor(room, client.id)?.restorePlayerTurn(client.id);
  if (room.hostId == null) room.hostId = client.id;
  send(client.ws, { t: 'joined', code: room.code, id: client.id });
  sendRoomState(room);
  const joinedGame = gameFor(room, client.id);
  if (joinedGame?.phase === PHASE.DRAFT) pushDraft(room);
  else if (joinedGame?.phase === PHASE.STARBASE) pushStarbase(room);
}

function leaveRoom(client, { keepSeat = false } = {}) {
  const room = client.room;
  if (!room) return;
  room.clients.delete(client);
  room.paused = false;
  // a dropped link holds the seat; deliberately leaving gives it up
  const g = gameFor(room, client.id);
  const p = g?.players.get(client.id);
  if (keepSeat && p && runLive(room)) {
    room.dropped.set(client.profileId, { at: Date.now(), p, team: room.teamOf.get(client.id) });
  }
  g?.removePlayer(client.id);
  room.teamOf.delete(client.id);
  client.room = null;
  if (room.hostId === client.id) {
    const first = [...room.clients][0];
    room.hostId = first ? first.id : null;
  }
  sweepDropped(room);
  // keep an empty room alive only while somebody still has a seat waiting
  if (room.clients.size === 0 && room.dropped.size === 0) rooms.delete(room.code);
  else if (room.clients.size > 0) {
    if (roomGames(room).some(x => x.phase === PHASE.DRAFT)) pushDraft(room);
    else if (roomGames(room).some(x => x.phase === PHASE.STARBASE)) pushStarbase(room);
    else sendRoomState(room);
  }
}

wss.on('connection', (ws, req) => {
  const session = requestProfileId(req);
  const client = {
    id: nextClientId++, ws, name: 'Pilot', ship: 'scout', room: null,
    profileId: session.id, cookieProfile: session.cookieProfile, profileFresh: !profiles[session.id],
    msgAt: Date.now(), msgCount: 0,
  };
  if (client.cookieProfile) {
    profiles[client.profileId] = normaliseProfile(client.cookieProfile);
    client.profileFresh = false;
  }
  send(ws, {
    t: 'welcome', id: client.id,
    achievements: ACHIEVEMENTS,
    ships: SHIPS.map(s => ({
      id: s.id, name: s.name, blurb: s.blurb, cost: s.unlockCost, base: s.base,
      ability: ABILITIES[s.ability] || null,
      secret: !!s.secret,
      secretCover: s.secretCover || null,
      secretColor: s.secretColor || null,
    })),
    metaUpgrades: META_UPGRADES,
    loadoutSlots: LOADOUT_SLOTS,
    // enough for the client to draw its own sector chart
    finalSector: FINAL_SECTOR,
    bossSectors: Array.from({ length: FINAL_SECTOR }, (_, i) => i + 1)
      .filter(n => bossForSector(n))
      .map(n => ({ n, boss: bossForSector(n) })),
  });

  // One bad message must never take down everybody else's run.
  ws.on('message', raw => {
    try { onMessage(raw); } catch (e) { console.error('  · message failed:', e); }
  });
  function onMessage(raw) {
    if (Buffer.byteLength(raw) > 64 * 1024) { ws.close(1009); return; }
    const now = Date.now();
    if (now - (client.msgAt || 0) >= 1000) { client.msgAt = now; client.msgCount = 0; }
    if (++client.msgCount > 240) { ws.close(1008); return; }
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.t !== 'string') return;
    const room = client.room;
    const g = gameFor(room, client.id);

    switch (m.t) {
      case 'hello': {
        client.name = cleanName(m.name);
        // One-time migration from the old callsign-keyed store. Callsigns are
        // display-only after this point; the browser cookie owns the profile.
        const legacy = profiles[pilotKey(client.name)];
        if (client.profileFresh && legacy) profiles[client.profileId] = normaliseProfile(legacy, client.name);
        client.profileFresh = false;
        const prof = getProfile(client);
        prof.name = client.name;
        const unlockMecha = /iron/i.test(client.name) && /man/i.test(client.name) && !prof.ships.includes('mecha');
        if (unlockMecha) prof.ships.push('mecha');
        backfillSecretShipAwards(prof);
        client.ship = prof.ships.includes(m.ship) ? m.ship : 'scout';
        send(ws, { t: 'profile', profile: prof });
        if (unlockMecha) {
          send(ws, { t: 'secret', ship: 'mecha' });
          send(ws, { t: 'achieved', id: 'mecha_unlocked' });
        }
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
        if (!target) {
          send(ws, m.resume ? { t: 'gone' } : { t: 'err', m: 'No room with that code.' });
          break;
        }
        if (room) leaveRoom(client);
        if (m.resume) takeOver(client, target);
        joinRoom(client, target);
        break;
      }
      case 'leave': leaveRoom(client); break;
      case 'pause': if (room) setPaused(room, m.v); break;
      case 'ship': {
        const prof = getProfile(client);
        if (!prof.ships.includes(m.id)) { send(ws, { t: 'err', m: 'Ship not unlocked.' }); break; }
        client.ship = m.id;
        if (g && g.phase === PHASE.LOBBY) {
          const p = g.players.get(client.id);
          if (p) p.shipId = m.id;
          sendRoomState(room);
        }
        break;
      }
      case 'buyship': {
        const prof = getProfile(client);
        const s = shipById(m.id);
        if (!s || s.secret || prof.ships.includes(s.id)) break;
        if (prof.medals < s.unlockCost) { send(ws, { t: 'err', m: `Need ${s.unlockCost} medals.` }); break; }
        prof.medals -= s.unlockCost; prof.ships.push(s.id);
        saveProfiles();
        send(ws, { t: 'profile', profile: prof });
        checkCollector(client);            // that may have been the last one
        if (room) sendRoomState(room);
        break;
      }
      case 'buymeta': {
        const prof = getProfile(client);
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
        if (room) sendRoomState(room);
        break;
      }
      case 'equip': {
        const prof = getProfile(client);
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
        if (room) sendRoomState(room);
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
        sendRoomState(room);
        break;
      }
      // only the host sets the difficulty, and only before a run is underway
      case 'difficulty': {
        if (!g || client.id !== room.hostId) break;
        if (g.phase !== PHASE.LOBBY && g.phase !== PHASE.GAME_OVER && g.phase !== PHASE.VICTORY) break;
        g.diff = difficultyOf(m.v);
        sendRoomState(room);
        break;
      }
      // Coopetition makes between-sector choices exclusive and kill-ordered.
      case 'coopetition': {
        if (!g || client.id !== room.hostId) break;
        if (g.phase !== PHASE.LOBBY && g.phase !== PHASE.GAME_OVER && g.phase !== PHASE.VICTORY) break;
        setRoomMode(room, client, m.v ? 'coopetition' : 'standard');
        break;
      }
      case 'crew': {
        if (!g || room.mode !== 'race' || g.phase !== PHASE.LOBBY || ![null, 0, 1].includes(m.team)) break;
        const p = g.players.get(client.id);
        if (!p) break;
        p.preference = m.team;
        sendRoomState(room);
        break;
      }
      case 'sabotage': {
        if (!g || !raceActive(room) || !g.players.has(client.id)) break;
        sabotage(g, m.sector, m.id);
        break;
      }
      case 'mode': {
        if (!g || client.id !== room.hostId || g.phase !== PHASE.LOBBY) break;
        const mode = ['standard', 'coopetition', 'race'].includes(m.v) ? m.v : 'standard';
        setRoomMode(room, client, mode);
        break;
      }
      // Wipe this browser profile's meta progress. Deliberately only reachable from
      // the title screen, so nobody can reset out from under a live crew.
      case 'wipe': {
        if (g && g.phase !== PHASE.LOBBY && g.phase !== PHASE.GAME_OVER && g.phase !== PHASE.VICTORY) break;
        const prof = getProfile(client);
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
          sendRoomState(room);
        }
        send(client.ws, { t: 'profile', profile: prof });
        send(client.ws, { t: 'err', m: 'Progress reset — every medal and unlock is gone.' });
        break;
      }
      case 'start': {
        if (!g || client.id !== room.hostId) break;
        if (roomGames(room).some(x => x.phase !== PHASE.LOBBY && !terminalPhase(x.phase))) break;
        if (roomPlayers(room).length > roomCapacity(room.mode)) break;
        for (const p of roomPlayers(room)) {
          const prof = getProfile(p.profileId);
          p.meta = loadoutFlags(prof.equipped);
          p.shipId = prof.ships.includes(p.shipId) ? p.shipId : 'scout';
        }
        room.dropped.clear();
        if (room.mode === 'race') {
          if (!startRace(room)) {
            send(client.ws, { t: 'err', m: 'Balance the two crews with up to three pilots each. Change crew or select Auto.' });
            break;
          }
          sendRoomState(room);
          broadcast(room, { t: 'runstart', level: 1, race: 1 });
        } else {
          const launch = room.game;
          launch.coopetition = room.mode === 'coopetition';
          launch.startRun();
          room.lastPhase = null;
          broadcast(room, { t: 'runstart', level: launch.level });
        }
        // The client clears its refits on runstart, even when the new
        // starting loadout has the same number of entries as the old one.
        for (const c of room.clients) { c.refits = null; c.sabotageKey = null; }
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
          // a stick is a heading, a cursor or finger is a point to fly to
          sx: axis(m.sx), sy: axis(m.sy),
          ...(Number.isFinite(m.tx) && Number.isFinite(m.ty) ? { tx: m.tx, ty: m.ty } : {}),
        });
        break;
      }
      case 'suit': {
        if (g && (m.held === 0 || m.held === 1)) g.setSuitHeld(client.id, !!m.held, !!m.cancel);
        break;
      }
      case 'ability': {
        if (!g) break;
        if (m.held === 0 || m.held === 1) g.setAbilityHeld(client.id, !!m.held);
        else g.useAbility(client.id);       // tolerate clients from before hold-to-channel
        break;
      }
      case 'pick': {
        if (!g) break;
        if (g.choose(client.id, m.id)) pushDraft(room);
        break;
      }
      case 'toLobby': {
        if (!g || client.id !== room.hostId) break;
        returnToLobby(room);
        sendRoomState(room);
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
        else if (m.op === 'wipe') {
          g.lives = 0;
          for (const p of g.players.values()) { p.alive = false; p.out = true; }
          g.phase = PHASE.GAME_OVER;
          g.finish(false);
        } else if (m.op === 'win') {
          g.level = FINAL_SECTOR;
          g.phase = PHASE.VICTORY;
          g.finish(true);
        }
        break;
      }
      case 'ping': send(ws, { t: 'pong', ts: m.ts }); break;
    }
  }

  ws.on('close', () => leaveRoom(client, { keepSeat: true }));
  ws.on('error', () => {});
});

// Only a real wipe counts. Losing a race because the other crew won does not.
function checkRunUnlocks(g, recipients) {
  const lostToPraetor = g.phase === PHASE.GAME_OVER &&
    g.enemies.some(e => e.isBoss && e.bt === BOSS.PREATOR && e.hp > 0);
  // These are this crew's encounter awards for this run. The twin Viziers
  // award their entry only after the second real hull falls.
  const archiveComplete = [BOSS.WARDEN, BOSS.PREATOR, BOSS.VIZIER, BOSS.EMPEROR]
    .every(id => g.awards.has(id));
  if (!lostToPraetor && !archiveComplete) return;
  for (const p of g.players.values()) {
    const prof = getProfile(p.profileId);
    const c = recipients.find(x => x.id === p.id);
    if (lostToPraetor && !prof.ships.includes('reliquary')) {
      prof.ships.push('reliquary');
      if (c) send(c.ws, { t: 'secret', ship: 'reliquary' });
      grantProfile(p.profileId, 'reliquary_unlocked', c);
    }
    if (archiveComplete && !prof.ships.includes('lastlight')) {
      prof.ships.push('lastlight');
      if (c) send(c.ws, { t: 'secret', ship: 'lastlight' });
      grantProfile(p.profileId, 'lastlight_unlocked', c);
    }
  }
}

function bankRun(g) {
  for (const p of g.players.values()) {
    const prof = getProfile(p.profileId);
    prof.medals += g.medals;
    prof.runs = (prof.runs || 0) + 1;
    prof.best = Math.max(prof.best || 0, g.level);
  }
}

function raceProgress(g) {
  const boss = (g.bossRef && g.enemies.includes(g.bossRef))
    ? g.bossRef : g.enemies.find(e => e.isBoss && !e.decoy);
  const bar = boss ? g.bossBar(boss) : null;
  return {
    lv: g.level, ph: g.phase, li: g.lives, sc: g.score,
    boss: bar ? { n: bar.n, p: bar.m > 0 ? Math.max(0, bar.h / bar.m) : 0 } : null,
  };
}

function finishRace(room, winner) {
  if (room.raceSettled) return;
  room.raceWinner = winner;
  room.raceSettled = true;
  for (let team = 0; team < 2; team++) {
    const g = room.games[team];
    const recipients = clientsFor(room, team);
    // A crew can finish its archive while the rival wins. Check both crews
    // before marking the runner-up defeated, which is not a Praetor wipe.
    checkRunUnlocks(g, recipients);
    if (team !== winner && !g.runOver) {
      g.phase = PHASE.GAME_OVER;
      g.finish(false);
      g.banner = 'THE RIVAL CREW CLAIMED THE THRONE';
    }
    g.finalStats ||= { won: team === winner, level: g.level, score: g.score,
      cores: g.totalCores(), medals: g.medals, contracts: g.contractsDone, players: [] };
    g.finalStats.race = {
      won: team === winner, team,
      rivalLevel: room.games[1 - team].level,
      rivalScore: room.games[1 - team].score,
    };
    bankRun(g);
    if (team === winner) {
      for (const p of g.players.values()) {
        const c = recipients.find(x => x.id === p.id);
        grantProfile(p.profileId, 'throne_race', c);
      }
    }
    for (const c of recipients) {
      send(c.ws, { t: 'end', stats: g.finalStats, host: room.hostId });
      send(c.ws, { t: 'profile', profile: getProfile(c) });
    }
  }
  saveProfiles();
}

// --- global tick -----------------------------------------------------------
const dt = TICK_MS / 1000;
const MAX_FAULTS = 300;            // about five seconds of nothing but errors
const MAX_CATCHUP = 5;             // steps per callback; past this we have lost time
let last = Date.now();
let acc = 0;                       // real milliseconds owed to the simulation

const tickTimer = setInterval(() => {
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
    // A fault belongs to the crew that hit it, not to everyone on the server.
    try {
      tickRoom(room, steps);
      if (room.faults) room.faults--;
    } catch (e) {
      if (room.faults++ === 0) console.error(`  · crew ${room.code} hit an error:`, e);
      if (room.faults < MAX_FAULTS) continue;
      broadcast(room, { t: 'gone', m: 'That run hit an error it could not recover from.' });
      for (const c of room.clients) c.room = null;
      rooms.delete(room.code);
    }
  }
}, TICK_MS);

/** Advance one crew and send it what changed. */
function tickRoom(room, steps) {
    sweepDropped(room);
    if (room.clients.size === 0) {
      if (room.dropped.size === 0) rooms.delete(room.code);
      // A held reconnect seat freezes with the laptop that left it. Simulating
      // an empty battle wastes CPU and could kill the run before anyone returns.
      return;
    }
    if (room.paused) return;
    const games = roomGames(room);
    for (const g of games) for (let i = 0; i < steps; i++) g.step(dt);

    if (raceActive(room) && room.raceWinner == null) {
      for (let team = 0; team < games.length; team++) {
        const g = games[team];
        if (g.phase !== PHASE.GAME_OVER) continue;
        const recipients = clientsFor(room, team);
        checkRunUnlocks(g, recipients);
        const checkpoint = Math.max(0, Math.floor((g.level - 1) / 5) * 5);
        g.recoverRace(checkpoint);
        for (const c of recipients) send(c.ws, {
          t: 'racewipe', sector: checkpoint + 1,
          m: `CREW WIPED — returning to Sector ${checkpoint + 1}`,
        });
      }
      const winner = games.findIndex(g => g.phase === PHASE.VICTORY);
      if (winner >= 0) finishRace(room, winner);
    }

    for (let team = 0; team < games.length; team++) {
      const g = games[team];
      const recipients = raceActive(room) ? clientsFor(room, team) : [...room.clients];
      const priorPhase = raceActive(room) ? room.lastPhases[team] : room.lastPhase;
      const priorTurn = raceActive(room) ? room.lastDraftTurns[team] : room.lastDraftTurn;
      if (g.race) {
        // Refresh prices and contract eligibility even for an automatic curse.
        if (g.phase === PHASE.STARBASE && g.race.notices.length) pushStarbase(room);
        for (const message of g.race.notices.splice(0)) {
          for (const c of recipients) send(c.ws, { t: 'raceNotice', message });
        }
        if (g.phase === PHASE.SABOTAGE) {
          const sector = g.race.queue[0].sector;
          const choices = sabotageChoices(g);
          const key = sector + ':' + choices.map(o => o.id).join();
          for (const c of recipients) {
            if (c.sabotageKey === key) continue;
            c.sabotageKey = key;
            send(c.ws, { t: 'sabotage', sector, choices });
          }
        }
      }

    // A timeout or another Field Requisition can deal fresh cards without
    // leaving the draft phase, even when the first picker stays the same.
    const draftTurn = g.coopetition && g.phase === PHASE.DRAFT
      ? (g.draftOrder[0] ?? null) : null;
    if (g.phase === PHASE.DRAFT && g.phase === priorPhase &&
        (draftTurn !== priorTurn || recipients.some(c => c.openingRound !== g.openingRound))) {
      pushDraft(room);
    }

    // phase transition notifications
    if (g.phase !== priorPhase) {
      if (g.phase === PHASE.DRAFT) {
        pushDraft(room);
      }
      if (g.phase === PHASE.STARBASE) pushStarbase(room);
      if (!raceActive(room) && terminalPhase(g.phase)) {
        checkRunUnlocks(g, recipients);
        bankRun(g);
        saveProfiles();
        broadcast(room, { t: 'end', stats: g.finalStats, host: room.hostId });
        for (const c of room.clients) send(c.ws, { t: 'profile', profile: getProfile(c) });
      }
      if (raceActive(room)) room.lastPhases[team] = g.phase;
      else room.lastPhase = g.phase;
    }
    if (raceActive(room)) room.lastDraftTurns[team] = draftTurn;
    else room.lastDraftTurn = draftTurn;

    // The crew shares lives and the run itself, so it shares credit — an achievement
    // earned by anyone is written to every profile in the room
    for (const ev of g.events) {
      if (ev.t !== 'achieve') continue;
      for (const c of recipients) grant(c, ev.id);
    }

    // a pilot's refit list only changes on a draft or a purchase, so push it
    // when it does rather than paying for it in every snapshot
    for (const c of recipients) {
      const p = g.players.get(c.id);
      if (!p) continue;
      if (c.refits !== p.upgradeList.length) {
        c.refits = p.upgradeList.length;
        send(c.ws, { t: 'refits', list: p.upgradeList });
      }
    }

    }

    // Counted in simulation steps, not in callbacks. `setInterval` slips under
    // load — and it slips worst on a machine that is running the server and a
    // browser at once, which is the common case here — so the loop catches up
    // with several steps at a time. Ticking this once per callback meant every
    // late frame also delayed the snapshot: the sim stayed on time while the
    // picture of it arrived at 14Hz instead of 20, which reads as input lag.
    room.frame += steps;
    if (room.frame - (room.snapAt || 0) >= SNAPSHOT_EVERY && games.some(g => g.phase !== PHASE.LOBBY)) {
      room.snapAt = room.frame;
      for (let team = 0; team < games.length; team++) {
        const g = games[team];
        const snap = g.snapshot();
        if (raceActive(room)) snap.rc = {
          on: 1, team, winner: room.raceWinner,
          effects: SABOTAGE.filter(o => g.effects[o.id]).map(o =>
            o.name + (g.effects[o.id] > 1 ? ' ×' + g.effects[o.id] : '')),
          pending: g.race.queue.length,
          own: raceProgress(g), rival: raceProgress(games[1 - team]),
        };
        const recipients = raceActive(room) ? clientsFor(room, team) : [...room.clients];
        for (const c of recipients) {
          const wallet = g.players.get(c.id)?.cores ?? 0;
          send(c.ws, { t: 's', s: { ...snap, co: wallet } });
        }
      }
    }
}

server.listen(PORT, () => {
  const nets = os.networkInterfaces();
  const lan = Object.values(nets).flat()
    .filter(n => n && n.family === 'IPv4' && !n.internal)
    .map(n => n.address);
  console.log('\n  ★ STARFALL COVENANT');
  console.log(`  ├ you        http://localhost:${PORT}`);
  for (const ip of lan) console.log(`  ├ same wifi  http://${ip}:${PORT}`);
  console.log(`  └ over the internet:  npx localtunnel --port ${PORT}`);
  if (MUSIC_BASE_URL) console.log(`  · music      ${MUSIC_BASE_URL}`);
  console.log('\n  Create a crew, share the 4-letter code, launch.\n');
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(tickTimer);
  clearTimeout(saveTimer);
  try {
    await saveChain;
    await saveProfilesNow();
  } catch (e) {
    console.error('final profile save failed:', e.message);
  }
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref?.();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
