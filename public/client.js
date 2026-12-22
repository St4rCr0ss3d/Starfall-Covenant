// ---------------------------------------------------------------------------
// STARFALL COVENANT — client. Netcode, input, interpolation, UI.
// ---------------------------------------------------------------------------
import { Renderer, QUALITY, DEFAULT_QUALITY, WORLD_W, WORLD_H, COLORS, SCENES, hullReach, squadReach, squadDrop, suitStyle, SUIT_STATUS } from './render.js';
import { AudioDirector } from './audio.js';
import { PLAYER_BAND_TOP, ENEMY_FLAGS as EF, HUD_MECHANICS, steerVector, dashHeading, LAST_LIGHT_CORE_R, LAST_LIGHT_PARTS,
  MAX_PLAYERS, RACE_TEAM_SIZE, roomCapacity } from './protocol.js';

// mirrors PLAYER_BAND_TOP in server/constants.js (a test asserts they match)
const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];
// How far behind live we render. This is a *jitter* buffer, not a latency
// setting: it only has to cover the wobble in when snapshots arrive, not the
// distance to the server. On a LAN 100ms is plenty; across a continent
// snapshots bunch and straggle, and too small a buffer means the renderer runs
// out of future to interpolate into — which reads as stutter even at 60fps.
// So it is measured from the link rather than guessed at.
const INTERP_MIN = 70;
const INTERP_MAX = 420;
// snapshots are broadcast every 50ms; anything past this is a stall, not jitter
const JITTER_CEILING = 200;

// mirrors EF in server/game.js — a test asserts the two agree
// mirrors SQUAD.moxieMin/Max in server/ships.js (a test asserts they match)
const MOXIE_MIN = HUD_MECHANICS.moxieMin;
const MOXIE_MAX = HUD_MECHANICS.moxieMax;

// mirrors CHOIR in server/ships.js (likewise)
const CHOIR_GOLEM = HUD_MECHANICS.choirGolem;
const CHOIR_REVIVE = HUD_MECHANICS.choirRevive;
const CHOIR_TOTEM = HUD_MECHANICS.choirTotem;
const CHOIR_GOLEMS = HUD_MECHANICS.choirGolems;

// What the Choir can pay for right now, cheapest first — so the row reads as a
// ladder and you can see at a glance how far up it you are.
const CHOIR_SPEND = [
  ['TOTEM', CHOIR_TOTEM],
  ['RAISE', CHOIR_GOLEM],
  ['RESCUE', CHOIR_REVIVE],
];

// mirrors ARC in server/ships.js (likewise)
const ARC_SPREAD = HUD_MECHANICS.arcSpread;
const ARC_FACING = HUD_MECHANICS.arcFacing;
const ARC_PANELS = HUD_MECHANICS.arcPanels;

// mirrors RAIL.streakStep/streakMax in server/ships.js (likewise)
const RAIL_STEP = HUD_MECHANICS.railStep;
const RAIL_MAX = HUD_MECHANICS.railMax;
const RAIL_CAP = Math.ceil(RAIL_MAX / RAIL_STEP);

const renderer = new Renderer($('#game'));
const audio = new AudioDirector();

const state = {
  ws: null, id: null, room: null, host: null,
  ships: [], metaUpgrades: [], profile: null,
  buffer: [], latest: null, phase: 'lobby',
  offers: [], picked: null, draftTimer: 0,
  mode: 'standard', coopetition: false, draftTurn: null, draftOrder: [],
  crewPicked: {}, roomPlayers: [],
  predict: null, endStats: null, sb: null,
  flippedSecrets: new Set(),
  // link quality, measured from snapshot arrivals
  net: { gaps: [], last: 0, delay: INTERP_MIN, fps: 60, worst: 0 },
};

/**
 * Re-measure the jitter buffer from how snapshots are actually arriving. The
 * 90th-percentile gap is what we have to survive; anything smaller and the
 * renderer periodically runs dry.
 */
function retuneBuffer() {
  const g = state.net.gaps;
  if (g.length < 8) return;
  const sorted = [...g].sort((a, b) => a - b);
  const p90 = sorted[Math.floor(sorted.length * 0.9)];
  state.net.worst = sorted[sorted.length - 1];
  // Headroom over the worst normal gap, plus a small constant. The old
  // 1.6x + 40ms sat a local game at ~160ms of deliberate delay, which is a
  // sixth of a second of lag added to something with none.
  const want = p90 * 1.35 + 22;
  // ease toward the target so the picture never lurches when the link changes
  state.net.delay += (Math.max(INTERP_MIN, Math.min(INTERP_MAX, want)) - state.net.delay) * 0.15;
}

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------
function showScreen(id) {
  $$('.screen').forEach(s => s.classList.toggle('active', s.id === id));
}
function hideScreens() { $$('.screen').forEach(s => s.classList.remove('active')); }

let toastT = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('show'), 2600);
}

/**
 * A hull's display name. Ship ids are internal ('gaggle') and are not what to
 * put in front of a pilot ('THE LADS'), so every readout goes through here.
 */
function shipName(id) {
  return (state.ships || []).find(sh => sh.id === id)?.name || String(id || 'scout').toUpperCase();
}

function store(k, v) { try { if (v != null) localStorage.setItem(k, v); } catch {} }
function load(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }

/**
 * Render's free instances do not have durable application disks. Keep the
 * small progression record in the pilot's browser as well as on the server,
 * so a sleeping or rebuilt instance cannot erase a family's hangar.
 */
function persistProfileCookie(profile) {
  try {
    const json = JSON.stringify({ v: 1, p: profile });
    const bytes = new TextEncoder().encode(json);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const value = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (value.length > 3800) return;
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `sc_profile=${value}; Path=/; Max-Age=${60 * 60 * 24 * 365 * 2}; SameSite=Lax${secure}`;
  } catch { /* cookies can be disabled; the server backup still works locally */ }
}

// ---------------------------------------------------------------------------
// Networking
// ---------------------------------------------------------------------------
// The crew this tab belongs to. Kept per tab, so a refresh or a dropped link
// finds its own way back without anyone retyping the code.
const CREW_KEY = 'sc.crew';
function crewCode() { try { return sessionStorage.getItem(CREW_KEY) || ''; } catch { return ''; } }
function setCrewCode(code) {
  try { code ? sessionStorage.setItem(CREW_KEY, code) : sessionStorage.removeItem(CREW_KEY); } catch {}
}

/** Everything a finished, lost or abandoned crew leaves on this screen. */
function clearCrew() {
  releaseAll();
  closeMenu();
  state.latest = null; state.buffer.length = 0; state.frozen = null; state.paused = false;
  state.room = null; state.predict = null; state.phase = 'lobby';
  lastPhase = null; lastLevel = 0;
  showScreen('screen-title');
}

const LINK_CHECK_MS = 2000, LINK_DEAD_MS = 8000;

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}`);
  state.ws = ws;
  $('#connStatus').textContent = 'connecting…';

  // A dropped wifi link can look open for a minute, so ask rather than wait.
  // Judged only by a ping that went unanswered: a throttled background tab
  // sends them rarely but still hears the replies.
  let heard = performance.now(), pinged = 0;
  const beat = setInterval(() => {
    if (ws.readyState !== 1) return;
    const now = performance.now();
    if (pinged > heard) {
      if (now - pinged > LINK_DEAD_MS) { ws.onclose(); try { ws.close(); } catch {} }
      return;
    }
    pinged = now;
    send({ t: 'ping' });
  }, LINK_CHECK_MS);

  ws.onopen = () => {
    $('#connStatus').textContent = 'link established';
    sendHello();
    const code = crewCode();
    if (code) {
      $('#connStatus').textContent = `rejoining crew ${code}…`;
      send({ t: 'join', code, resume: 1 });
    }
  };
  ws.onclose = () => {
    clearInterval(beat);
    ws.onclose = ws.onmessage = null;
    clearCrew();
    const code = crewCode();
    if (code) $('#codeInput').value = code;
    $('#connStatus').textContent = code
      ? `link lost — rejoining crew ${code}…` : 'disconnected — retrying…';
    setTimeout(connect, 1500);
  };
  ws.onerror = () => {};
  ws.onmessage = ev => { heard = performance.now(); handle(JSON.parse(ev.data)); };
}

function send(o) {
  if (state.ws?.readyState === 1) state.ws.send(JSON.stringify(o));
}

function sendHello() {
  send({ t: 'hello', name: $('#nameInput').value.trim() || 'Pilot', ship: load('ship', 'scout') });
}

function handle(m) {
  switch (m.t) {
    case 'welcome':
      state.id = m.id;
      state.ships = m.ships;
      state.metaUpgrades = m.metaUpgrades;
      state.achievements = m.achievements || [];
      state.loadoutSlots = m.loadoutSlots || 2;
      state.finalSector = m.finalSector || 26;
      state.bossSectors = m.bossSectors || [];
      state.abilities = Object.fromEntries(
        (m.ships || []).filter(sh => sh.ability).map(sh => [sh.ability.id, sh.ability]));
      // the roster is what turns a hull id into a name, so anything already
      // drawn without it needs redrawing now that it has arrived
      if (state.roomPlayers?.length) renderCrew();
      break;

    case 'refits':
      state.refits = m.list || [];
      renderRefits();
      break;

    case 'secret':
      toast(m.ship === 'mecha' ? 'SUITS ONLINE — double-click THE LADS'
        : m.ship === 'lastlight'
        ? 'THE SUN REMEMBERS YOU — double-click the SCOUT'
        : 'SOMETHING FOLLOWED YOU BACK — double-click the BULWARK');
      break;

    case 'profile':
      state.profile = m.profile;
      if (load('ship', 'scout') === 'mecha' && m.profile.ships.includes('mecha')) state.flippedSecrets.add('mecha');
      persistProfileCookie(m.profile);
      $('#coreCount').textContent = m.profile.medals ?? 0;
      renderHangar();
      renderAwards();
      renderLobbyShips();
      break;

    case 'joined':
      state.room = m.code;
      setCrewCode(m.code);
      setText('#crewCode', m.code);
      setText('#menuCode', m.code);
      $('#connStatus').textContent = 'link established';
      $('#roomCode').textContent = m.code;
      showScreen('screen-lobby');
      break;

    case 'room':
      state.host = m.host;
      state.roomPlayers = m.players;
      state.difficulty = m.difficulty || 'normal';
      state.difficulties = m.difficulties || state.difficulties;
      state.mode = m.mode || (m.coopetition ? 'coopetition' : 'standard');
      state.raceReady = m.raceReady;
      state.coopetition = !!m.coopetition;
      $('#roomCode').textContent = m.code;
      renderCrew();
      if (m.phase === 'lobby') { lastPhase = 'lobby'; showScreen('screen-lobby'); }
      break;

    case 'runstart':
      hideScreens();
      state.buffer.length = 0;
      lastLevel = 0;
      state.refits = [];
      state.blots = null;
      renderRefits();
      audio.play('levelup');
      break;

    case 's': {
      if (!state.room) break;           // a last frame from a crew just left
      const s = m.s;
      const now = performance.now();
      if (state.net.last) {
        // Only genuine cadence wobble feeds the estimate. A two-second freeze
        // is a stall, not jitter, and letting it in would leave the buffer
        // permanently inflated long after the link recovered.
        const gap = now - state.net.last;
        if (gap >= 5 && gap <= JITTER_CEILING) {
          state.net.gaps.push(gap);
          if (state.net.gaps.length > 48) state.net.gaps.shift();
          retuneBuffer();
        }
      }
      state.net.last = now;
      state.buffer.push({ t: now, s });
      if (state.buffer.length > 24) state.buffer.shift();
      state.latest = s;
      renderer.handleEvents(s.ev);
      audio.handleEvents(s.ev, s.ps.find(p => p.i === state.id)?.c);
      onSector(s);
      onPhase(s.ph);
      break;
    }

    case 'raceNotice':
      toast(m.message);
      break;
    case 'sabotage':
      renderSabotage(m);
      showScreen('screen-sabotage');
      break;
    case 'draft':
      $('#draftTitle').textContent = m.label || 'SELECT AN UPGRADE';
      state.offers = m.offers || [];
      renderSalvage(m.salvage || [], !!m.salvageOnly);
      state.coopetition = !!m.coopetition;
      state.draftTurn = m.turn ?? null;
      state.draftOrder = m.order || [];
      state.crewPicked = m.picked || {};
      state.picked = state.crewPicked[state.id] || null;
      renderDraft();
      showScreen('screen-draft');
      break;

    case 'draftsync':
      state.crewPicked = m.picked || {};
      renderCrewPicks();
      break;

    case 'starbase':
      state.sb = m.state;
      renderStarbase();
      showScreen('screen-starbase');
      break;

    case 'end':
      state.endStats = m.stats;
      if (m.host != null) state.host = m.host;
      renderEnd(m.stats);
      showScreen('screen-end');
      break;

    case 'racewipe':
      toast(m.m || `CREW WIPED — returning to Sector ${m.sector}`);
      state.buffer.length = 0;
      lastLevel = 0;
      break;

    case 'achieved': {
      const a = (state.achievements || []).find(x => x.id === m.id);
      if (a) {
        const hint = m.id === 'mecha_unlocked' ? ' · Double-click THE LADS' : '';
        toast(`AWARD EARNED — ${a.name}${hint}`);
      }
      break;
    }

    // the crew this tab was trying to get back to no longer exists
    case 'gone':
      setCrewCode('');
      $('#codeInput').value = '';
      $('#connStatus').textContent = 'link established';
      clearCrew();
      toast(m.m || 'That crew has disbanded.');
      break;

    case 'replaced':
      setCrewCode('');
      clearCrew();
      toast('This crew is now open in another tab.');
      break;

    case 'paused':
      state.paused = !!m.v;
      if (!m.v) { state.buffer.length = 0; state.net.last = 0; }
      syncMenu();
      break;

    case 'err': toast(m.m); break;
  }
}

let lastPhase = null;
let lastLevel = 0;

// music follows the sector: a fresh track each sector, and each boss has its own
function onSector(s) {
  if (s.ph === 'lobby' || !s.lv) return;
  if (s.lv === lastLevel) return;
  lastLevel = s.lv;
  audio.sector(s.lv, s.bs || null);
}

function onPhase(ph) {
  state.phase = ph;
  if (ph === lastPhase) return;
  lastPhase = ph;
  if (ph === 'combat' || ph === 'intro' || ph === 'clear') hideScreens();
  if (ph === 'lobby') showScreen('screen-lobby');
  if (ph === 'lobby' || ph === 'gameover' || ph === 'victory') { lastLevel = 0; audio.menu(); }
  // undocking always advances the sector, so onSector puts the music back
  if (ph === 'starbase') audio.starbase();
  else state.sb = null;
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
const keys = new Set();
const abilityKeys = new Set();
let suitHeld = false;
const MAP = {
  ArrowLeft: 'l', KeyA: 'l', ArrowRight: 'r', KeyD: 'r',
  ArrowUp: 'u', KeyW: 'u', ArrowDown: 'd', KeyS: 'd',
  Space: 'f', ShiftLeft: 'dash', ShiftRight: 'dash', KeyJ: 'f', KeyK: 'dash',
  KeyQ: 'ab', KeyE: 'ab',
};

function typing() {
  const a = document.activeElement;
  if (!a || (a.tagName !== 'INPUT' && a.tagName !== 'TEXTAREA')) return false;
  // A slider or checkbox keeps focus after it is used. In flight that must not
  // take the stick away; in a menu its arrow keys are its own.
  return !(/^(range|checkbox)$/.test(a.type) && flying());
}

/** At the controls: aboard, with no screen or menu in the way. */
function flying() {
  return !!state.room && !menuOpen && !$$('.screen').some(s => s.classList.contains('active'));
}

// --- held controls -------------------------------------------------------
// Keyboard, mouse, pad and touch each hold a control in their own name, so
// letting go of one never releases what another is still holding.
const held = { f: new Set(), dash: new Set() };
const holding = a => keys.has(a) || !!held[a]?.size;
function hold(action, src, on) { if (on) held[action].add(src); else held[action].delete(src); }

function abilityDown(src) {
  const first = abilityKeys.size === 0;
  abilityKeys.add(src); keys.add('ab');
  if (first && state.room) send({ t: 'ability', held: 1 });
}
function abilityUp(src) {
  if (!abilityKeys.delete(src) || abilityKeys.size) return;
  keys.delete('ab');
  if (state.room) send({ t: 'ability', held: 0 });
}
function suitDown() {
  if (suitHeld || !state.room) return;
  suitHeld = true;
  send({ t: 'suit', held: 1 });
}
function suitUp(cancel = false) {
  if (!suitHeld) return;
  suitHeld = false;
  if (state.room) send(cancel ? { t: 'suit', held: 0, cancel: true } : { t: 'suit', held: 0 });
}
const flyingMecha = () => state.latest?.ps.find(p => p.i === state.id)?.s === 'mecha';

/** Let go of everything: focus lost, link lost, or a menu opened. */
function releaseAll() {
  suitUp(true);
  if (abilityKeys.size && state.room) send({ t: 'ability', held: 0 });
  abilityKeys.clear(); keys.clear();
  held.f.clear(); held.dash.clear();
  aim.x = null; pad.sx = pad.sy = 0;
  dropStick();
}

// --- steering without keys -----------------------------------------------
const aim = { x: null, y: null };       // a point to fly to
const thumb = { id: null, ox: 0, oy: 0, x: 0, y: 0 };   // the on-screen joystick
const pad = { sx: 0, sy: 0, was: [], used: false, spot: null };

/** The input packet, which is also what local prediction flies on. */
function currentInput() {
  const inp = {
    l: keys.has('l') ? 1 : 0, r: keys.has('r') ? 1 : 0,
    u: keys.has('u') ? 1 : 0, d: keys.has('d') ? 1 : 0,
    f: holding('f') ? 1 : 0, dash: holding('dash') ? 1 : 0,
    ab: keys.has('ab') ? 1 : 0,
  };
  if (pad.sx || pad.sy) { inp.sx = pad.sx; inp.sy = pad.sy; }
  else if (thumb.id != null) { inp.sx = thumb.x; inp.sy = thumb.y; }
  else if (aim.x != null) { inp.tx = aim.x; inp.ty = aim.y; }
  return inp;
}

/** Page coordinates to play-field coordinates. */
function toWorld(e) {
  const box = renderer.cv.getBoundingClientRect();
  return {
    x: ((e.clientX - box.left) * renderer.dpr - renderer.ox) / renderer.scale,
    y: ((e.clientY - box.top) * renderer.dpr - renderer.oy) / renderer.scale,
  };
}
function aimAt(x, y) {
  aim.x = Math.round(Math.max(0, Math.min(WORLD_W, x)));
  aim.y = Math.round(Math.max(0, Math.min(WORLD_H, y)));
}

const field = $('#game');
const MOUSE = { 0: 'f', 1: 'ab', 2: 'dash' };

// --- the on-screen joystick -----------------------------------------------
// It appears under the thumb wherever that lands. Pushing past the rim drags
// the base along, so turning back always answers at once rather than after the
// thumb has travelled all the way home. Holding it also fires.
const STICK_REACH = 38;       // css px from centre to full speed
const STICK_DEAD = 0.14;

function moveStick(cx, cy) {
  let dx = cx - thumb.ox, dy = cy - thumb.oy;
  const d = Math.hypot(dx, dy);
  if (d > STICK_REACH) {
    const over = (d - STICK_REACH) / d;
    thumb.ox += dx * over; thumb.oy += dy * over;
    dx -= dx * over; dy -= dy * over;
  }
  const n = Math.min(1, d / STICK_REACH);
  const k = n < STICK_DEAD ? 0 : (n - STICK_DEAD) / (1 - STICK_DEAD) / (Math.hypot(dx, dy) || 1);
  thumb.x = Math.round(dx * k * 100) / 100;
  thumb.y = Math.round(dy * k * 100) / 100;
  const el = $('#thumbstick');
  el.style.left = `${thumb.ox}px`; el.style.top = `${thumb.oy}px`;
  $('#thumbknob').style.transform = `translate(${dx}px,${dy}px)`;
}
function dropStick() {
  if (thumb.id == null) return;
  thumb.id = null; thumb.x = thumb.y = 0;
  hold('f', 'touch', false);
  const el = $('#thumbstick');
  el.classList.remove('on');
  el.style.left = el.style.top = $('#thumbknob').style.transform = '';
}

field.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'touch' || thumb.id != null || !flying()) return;
  thumb.id = e.pointerId; thumb.ox = e.clientX; thumb.oy = e.clientY;
  $('#thumbstick').classList.add('on');
  moveStick(e.clientX, e.clientY);
  hold('f', 'touch', true);
  field.setPointerCapture?.(e.pointerId);
  e.preventDefault();
});
function mouseButton(button, on) {
  const action = MOUSE[button];
  if (action === 'ab') { if (on) abilityDown('mouse'); else abilityUp('mouse'); }
  else if (action) hold(action, 'mouse', on);
}
// Mouse events, because pointer events report only the first of several buttons.
field.addEventListener('mousedown', e => {
  if (opts.mouse && flying()) { mouseButton(e.button, true); e.preventDefault(); }
});
addEventListener('mouseup', e => mouseButton(e.button, false));
addEventListener('pointermove', e => {
  if (e.pointerType === 'touch') {
    if (e.pointerId === thumb.id) moveStick(e.clientX, e.clientY);
  } else if (opts.mouse && flying()) {
    const w = toWorld(e);
    aimAt(w.x, w.y);
  }
});
const liftFinger = e => { if (e.pointerId === thumb.id) dropStick(); };
addEventListener('pointerup', liftFinger);
addEventListener('pointercancel', liftFinger);
field.addEventListener('contextmenu', e => { if (opts.mouse || thumb.id != null) e.preventDefault(); });

// on-screen buttons, shown once a finger has touched the screen
addEventListener('pointerdown', e => {
  if (e.pointerType === 'touch') $('#app').classList.add('touch');
});
$$('#touchpad [data-touch]').forEach(b => {
  const press = on => {
    const a = b.dataset.touch;
    if (a === 'dash') hold('dash', 'touch', on);
    else if (a === 'suit') { if (on) suitDown(); else suitUp(); }
    else if (on) abilityDown('touch'); else abilityUp('touch');
    b.classList.toggle('on', on);
  };
  b.addEventListener('pointerdown', e => { e.preventDefault(); if (flying()) press(true); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(t, () => press(false));
  b.addEventListener('contextmenu', e => e.preventDefault());
});

// --- gamepad ---------------------------------------------------------------
const PAD = { fire: [0, 7], dash: [1, 4], ability: [2, 5], suit: 3, start: 9, dpad: [12, 13, 14, 15] };
const PAD_DEAD = 0.18;

function pollPad() {
  const gp = [...(globalThis.navigator?.getGamepads?.() || [])].find(Boolean);
  if (!gp) {
    if (pad.used) { pad.used = false; pad.was = []; releaseAll(); padMark(null); }
    return;
  }
  const down = gp.buttons.map(b => b.pressed || b.value > 0.5);
  const hit = i => down[i] && !pad.was[i];
  const any = list => list.some(i => down[i]);
  let x = gp.axes[0] || 0, y = gp.axes[1] || 0;
  const n = Math.hypot(x, y);
  if (n < PAD_DEAD) x = y = 0;
  else { const k = Math.min(1, (n - PAD_DEAD) / (1 - PAD_DEAD)) / n; x *= k; y *= k; }
  const [u, d, l, r] = PAD.dpad;
  if (down.some(Boolean) || x || y) pad.used = true;

  if (hit(PAD.start) && state.room) toggleMenu();
  else if (flying()) {
    padMark(null);
    pad.sx = down[l] || down[r] ? (down[r] ? 1 : 0) - (down[l] ? 1 : 0) : Math.round(x * 100) / 100;
    pad.sy = down[u] || down[d] ? (down[d] ? 1 : 0) - (down[u] ? 1 : 0) : Math.round(y * 100) / 100;
    hold('f', 'pad', any(PAD.fire));
    hold('dash', 'pad', any(PAD.dash));
    if (any(PAD.ability)) abilityDown('pad'); else abilityUp('pad');
    if (hit(PAD.suit) && flyingMecha()) suitDown();
    if (!down[PAD.suit] && pad.was[PAD.suit]) suitUp();
  } else if (pad.used) {
    pad.sx = pad.sy = 0;
    padMenus({
      x: (hit(r) ? 1 : 0) - (hit(l) ? 1 : 0) || padFlick('x', x),
      y: (hit(d) ? 1 : 0) - (hit(u) ? 1 : 0) || padFlick('y', y),
      go: hit(0), back: hit(1),
    });
  }
  pad.was = down;
}

/** One push of the stick is one step through a menu, however long it is held. */
function padFlick(axis, v) {
  const key = `flick${axis}`, dir = Math.abs(v) > 0.6 ? Math.sign(v) : Math.abs(v) < 0.3 ? 0 : pad[key];
  const step = dir !== pad[key] ? dir : 0;
  pad[key] = dir;
  return step || 0;
}

let padEl = null;
function padMark(el) {
  if (padEl === el) return;
  padEl?.classList.remove('padfocus');
  padEl = el;
  el?.classList.add('padfocus');
}

/**
 * Walk whatever is on screen with a stick. The spot is remembered as a place
 * rather than an element, because these screens redraw themselves constantly.
 */
function padMenus({ x, y, go, back }) {
  if (back && menuOpen) { closeMenu(); return; }
  const layer = menuOpen ? $('#menu') : $$('.screen').find(s => s.classList.contains('active'));
  if (!layer) return;
  const spots = [...layer.querySelectorAll('button, .card, .ucard, input[type=checkbox]')]
    .filter(e => !e.disabled).map(e => ({ e, b: e.getBoundingClientRect() }))
    .filter(s => s.b.width > 0)
    .map(s => ({ e: s.e, x: s.b.left + s.b.width / 2, y: s.b.top + s.b.height / 2 }));
  if (!spots.length) return;
  const near = (from, list, cost) => list.reduce((a, s) => (cost(s) < cost(a) ? s : a), list[0]);
  if (pad.layer !== layer.id) { pad.layer = layer.id; pad.spot = null; pad.since = performance.now(); }
  let cur = pad.spot
    ? near(pad.spot, spots, s => Math.hypot(s.x - pad.spot.x, s.y - pad.spot.y))
    // the shop opens on its shelves, not on the button that leaves it
    : spots.find(s => s.e.classList.contains(layer.id === 'screen-starbase' ? 'ucard' : 'primary')) || spots[0];
  if (x || y) {
    // sideways stays in the row; up and down may drift to the nearest column
    const ahead = spots.filter(s => s !== cur && (s.x - cur.x) * x + (s.y - cur.y) * y > 4 &&
      (!x || Math.abs(s.y - cur.y) < Math.max(24, Math.abs(s.x - cur.x) * 0.2)));
    if (ahead.length) {
      cur = near(cur, ahead, s => x
        ? Math.abs(s.x - cur.x) + 3 * Math.abs(s.y - cur.y)
        : Math.abs(s.y - cur.y) + 0.6 * Math.abs(s.x - cur.x));
      cur.e.scrollIntoView?.({ block: 'nearest' });
      const b = cur.e.getBoundingClientRect();
      cur = { e: cur.e, x: b.left + b.width / 2, y: b.top + b.height / 2 };
    }
  }
  pad.spot = { x: cur.x, y: cur.y };
  padMark(cur.e);
  // a thumb still firing as the screen arrives must not choose anything
  if (go && performance.now() - pad.since > 600) cur.e.click();
}

// --- the in-flight menu ----------------------------------------------------
let menuOpen = false;
let leaveArmed = null;
const runLive = () => !!state.room && !['lobby', 'gameover', 'victory'].includes(state.phase);

function openMenu() {
  if (menuOpen || !runLive()) return;
  releaseAll();
  menuOpen = true;
  $('#menu').classList.add('on');
  send({ t: 'pause', v: 1 });           // the server only agrees for a lone pilot
  syncMenu();
}
function closeMenu() {
  if (!menuOpen) return;
  menuOpen = false;
  disarmLeave();
  $('#menu').classList.remove('on');
  document.activeElement?.blur?.();
  if (state.room) send({ t: 'pause', v: 0 });
}
function toggleMenu() { if (menuOpen) closeMenu(); else openMenu(); }
function syncMenu() {
  setText('#menuTitle', state.paused ? 'PAUSED' : 'MENU');
  setText('#menuNote', state.paused
    ? 'Everything is stopped until you come back.'
    : 'Your crew is still flying, so the run keeps going behind this.');
}
function disarmLeave() {
  clearTimeout(leaveArmed); leaveArmed = null;
  $('#btnQuit').classList.remove('armed');
  setText('#btnQuit', 'LEAVE RUN');
}
$('#btnMenu').onclick = () => { $('#btnMenu').blur?.(); toggleMenu(); };
$('#btnResume').onclick = closeMenu;
$('#btnQuit').onclick = () => {
  if (leaveArmed) { disarmLeave(); leaveCrew(); return; }
  $('#btnQuit').classList.add('armed');
  setText('#btnQuit', 'CLICK AGAIN TO LEAVE');
  leaveArmed = setTimeout(disarmLeave, 4000);
};

addEventListener('keydown', e => {
  if (e.code === 'Escape' && !e.repeat) { toggleMenu(); return; }
  if (menuOpen || typing()) return;
  if (e.code === 'KeyM') setOpt('bar', !opts.bar);
  if (e.code === 'KeyF') setOpt('fps', !opts.fps);
  if (e.code === 'KeyE' && (suitHeld || flyingMecha())) {
    if (!e.repeat) suitDown();
    e.preventDefault();
    return;
  }
  // Q is both a tap and a hold. Sending both edges lets the server distinguish
  // the Reliquary's 2.5-second channel without trusting a client-side timer.
  if (e.code === 'KeyQ' || e.code === 'KeyE') {
    abilityDown(e.code);
    e.preventDefault();
  } else if (MAP[e.code]) {
    keys.add(MAP[e.code]);
    // flying by hand drops the cursor until the mouse moves again
    if ('lrud'.includes(MAP[e.code])) aim.x = null;
    e.preventDefault();
  }
  if ($('#screen-draft').classList.contains('active')) {
    const n = { Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3 }[e.code];
    const myTurn = !state.coopetition || state.draftTurn === state.id;
    if (n != null && state.offers[n] && !state.picked && myTurn) pick(state.offers[n].id);
  }
});
addEventListener('keyup', e => {
  if (e.code === 'KeyE' && suitHeld) {
    suitUp();
    e.preventDefault();
    return;
  }
  if (e.code === 'KeyQ' || e.code === 'KeyE') {
    abilityUp(e.code);
    e.preventDefault();
  } else if (MAP[e.code]) { keys.delete(MAP[e.code]); e.preventDefault(); }
});
addEventListener('blur', releaseAll);

let lastInput = '';
setInterval(() => {
  pollPad();
  if (!state.room) return;
  const inp = { t: 'input', ...currentInput() };
  const sig = JSON.stringify(inp);
  if (sig !== lastInput || inp.f) { lastInput = sig; send(inp); }
  // 60Hz rather than 30: the packet only goes out when something changed, so
  // this costs almost nothing, and it halves the worst case between pressing a
  // key and the server hearing about it.
}, 1000 / 60);

// ---------------------------------------------------------------------------
// Interpolation + render loop
// ---------------------------------------------------------------------------
function lerp(a, b, k) { return a + (b - a) * k; }
function lerpAngle(a, b, k) {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * k;
}

function interpolated() {
  const buf = state.buffer;
  if (!buf.length) return null;
  const target = performance.now() - state.net.delay;

  let a = buf[0], b = buf[0];
  for (let i = 0; i < buf.length - 1; i++) {
    if (buf[i].t <= target && buf[i + 1].t >= target) { a = buf[i]; b = buf[i + 1]; break; }
    a = buf[buf.length - 2] || buf[0]; b = buf[buf.length - 1];
  }
  const span = b.t - a.t || 1;
  const k = Math.max(0, Math.min(1, (target - a.t) / span));

  const s = { ...b.s };

  // entities lerp by id
  const amap = new Map(a.s.ps.map(p => [p.i, p]));
  // escorts and fighters are positional too — without this they step at the
  // 30Hz snapshot rate while their pilot glides
  // Matched by id, not by slot. Escorts and fighters come and go constantly,
  // and pairing slot i with slot i meant that the frame after one of them left,
  // every craft behind it was interpolated toward the position of whichever
  // craft had taken its place — and inherited its heading flag for a frame,
  // which read on screen as the whole flight snapping round backwards.
  const lerpCraft = (prev, next) => {
    if (!next?.length) return next;
    if (!prev?.length) return next;
    const was = new Map();
    for (const c of prev) was.set(c[0], c);
    return next.map(c => {
      const q = was.get(c[0]);
      if (!q) return c;                        // launched since: no history to ease from
      return [c[0], lerp(q[1], c[1], k), lerp(q[2], c[2], k), ...c.slice(3)];
    });
  };
  s.ps = b.s.ps.map(p => {
    const q = amap.get(p.i);
    if (!q) return p;
    const jumped = p.s === 'lastlight' && p.ji !== q.ji;
    return {
      ...p,
      x: jumped ? p.x : lerp(q.x, p.x, k), y: jumped ? p.y : lerp(q.y, p.y, k),
      wg: lerpCraft(q.wg, p.wg),
      fg: lerpCraft(q.fg, p.fg),
      sf: lerpCraft(q.sf, p.sf),
      ta: p.ta?.map((ang, i) => lerpAngle(q.ta?.[i] ?? ang, ang, k)),
      sa: p.saw ? lerpAngle(q.sa ?? p.sa, p.sa, k) : undefined,
    };
  });
  s.am = lerpCraft(a.s.am, b.s.am);
  // Enemies arrive with their booleans packed into `q` and their defaults
  // omitted, so unpack them here — everything downstream still sees plain
  // named flags. Mirrors EF in server/game.js.
  const emap = new Map(a.s.es.map(e => [e.i, e]));
  s.es = b.s.es.map(e => {
    const p = emap.get(e.i);
    const q = e.q || 0;
    return {
      ...e,
      x: p ? lerp(p.x, e.x, k) : e.x,
      y: p ? lerp(p.y, e.y, k) : e.y,
      m: e.m ?? e.h,                      // omitted means it is at full health
      f: q & EF.FLASH, b: q & EF.BOSS, cl: q & EF.CLOAK, st: q & EF.DIVE,
      sd: q & EF.SHIELD, bu: q & EF.BUFF, cp: q & EF.CAPTIVE,
      sn: q & EF.STUN, sl: q & EF.SLOW, bp: q & EF.BURN, bo: q & EF.BOUNTY,
      marked: q & EF.MARKED,
    };
  });

  // bullets: rewind the newest snapshot to render-time with their velocity
  const dts = (target - b.t) / 1000;
  s.pb = b.s.pb.map(([x, y, r, c, vx, vy, kind]) => {
    const shot = [x + vx * dts, y + vy * dts, r, c];
    if (kind) shot.push(vx, vy, kind);
    return shot;
  });
  // keep everything after the velocity pair — kind, and an artillery mark
  s.eb = b.s.eb.map(([x, y, r, vx, vy, ...rest]) => [x + vx * dts, y + vy * dts, r, 0, 0, ...rest]);
  s.ev = [];
  return s;
}

// Client-side prediction for the local ship so steering feels instant.
function predictLocal(s, dt) {
  const me = s?.ps.find(p => p.i === state.id);
  if (!me || !me.a) { state.predict = null; state.steer = null; return; }
  const P = state.predict ||= { x: me.x, y: me.y, vx: 0, vy: 0, ji: me.ji };
  if (me.s === 'lastlight' && P.ji !== me.ji) {
    P.x = me.x; P.y = me.y; P.vx = 0; P.vy = 0; P.ji = me.ji;
  }

  const spd = (me.sp || 300) * (me.cs ? HUD_MECHANICS.choirChannelSlow : 1) *
    (me.snp * HUD_MECHANICS.snapHold >= 0.25 ? HUD_MECHANICS.snapSlow : 1) *
    (me.d && me.s !== 'lastlight' ? 3.1 * (me.ddm || 1) : 1);
  const inp = currentInput();
  let [ax, ay] = steerVector(inp, P.x, P.y, spd);
  state.steer = [ax, ay];
  if (me.sk) ax = ay = 0;                 // in shock: nobody has the stick
  // the server holds a cursor pilot's heading for the length of a dash
  if (!me.d) P.dash = null;
  else if (inp.tx != null) [ax, ay] = P.dash ||= dashHeading(ax, ay, P.vx, P.vy);
  P.vx += (ax * spd - P.vx) * Math.min(1, 14 * dt);
  P.vy += (ay * spd - P.vy) * Math.min(1, 14 * dt);
  P.x += P.vx * dt;
  P.y += P.vy * dt;

  // pull back toward the authoritative position
  P.x = lerp(P.x, me.x, Math.min(1, dt * 6));
  P.y = lerp(P.y, me.y, Math.min(1, dt * 6));
  let bx = 26, up = 0, down = 34;
  if (me.s === 'lastlight') {
    bx = up = down = LAST_LIGHT_CORE_R;
    for (let i = 0; i < LAST_LIGHT_PARTS.length; i++) {
      if (!((me.ll || 0) & (1 << i))) continue;
      const part = LAST_LIGHT_PARTS[i];
      bx = Math.max(bx, Math.abs(part.x) + part.r);
      up = Math.max(up, -part.y + part.r);
      down = Math.max(down, part.y + part.r);
    }
  }
  P.x = Math.max(bx, Math.min(WORLD_W - bx, P.x));
  P.y = Math.max(PLAYER_BAND_TOP + up, Math.min(WORLD_H - down, P.y));

  if (Math.hypot(P.x - me.x, P.y - me.y) > 220) { P.x = me.x; P.y = me.y; }
  me.x = P.x; me.y = P.y;
}

let prev = performance.now();
// ---------------------------------------------------------------------------
// Adaptive quality.
//
// The renderer has tiers; this decides which one the machine can afford. It
// watches the frame clock rather than guessing from hardware, because the same
// laptop is fine in sector 3 and drowning in sector 24 — the load is what
// changes, not the GPU.
//
// Down is fast and up is slow, deliberately: dropping a tier the moment things
// get heavy is what keeps the sector playable, but climbing back the moment it
// eases would oscillate on every explosion. AUTO stops the moment the pilot
// picks a tier by hand.
// ---------------------------------------------------------------------------
const QUAL_KEY = 'sc.quality';
const SLOW_MS = 21;              // ~48fps: below this a 60Hz display is dropping frames
const FAST_MS = 12.5;            // ~80fps: comfortably paying for the tier above
const gfx = {
  auto: true,
  level: DEFAULT_QUALITY,
  window: [],
  hold: 0,                       // seconds before another change is allowed
};

const QUAL_BLURB = {
  POTATO: 'no glow, lowest resolution',
  BALANCED: 'glow on the crew only',
  HIGH: 'full glow, slightly softer',
  FULL: 'everything, native resolution',
};

function applyQuality(level, { auto = false } = {}) {
  gfx.level = Math.max(0, Math.min(QUALITY.length - 1, level));
  const q = renderer.setQuality(gfx.level);
  gfx.hold = auto ? 6 : 2;
  gfx.window.length = 0;
  const btn = $('#btnQuality');
  if (btn) {
    btn.textContent = `${QUALITY[gfx.level].name}${gfx.auto ? '' : ' •'}`;
    btn.title = gfx.auto
      ? 'Graphics quality — adjusting itself. Open Settings to pin a level.'
      : 'Graphics quality — pinned. Open Settings to change it.';
  }
  renderQualityPick();
  return q;
}

/** AUTO plus one button per tier, highest first — the way people read a scale. */
function renderQualityPick() {
  const wrap = $('#qualPick');
  if (!wrap) return;
  const tiers = [...QUALITY].reverse();
  wrap.innerHTML =
    `<button data-q="auto" class="${gfx.auto ? 'on' : ''}">AUTO` +
    `<small>${gfx.auto ? `currently ${QUALITY[gfx.level].name.toLowerCase()}` : 'let the game decide'}</small></button>` +
    tiers.map(q => `<button data-q="${q.id}" class="${!gfx.auto && gfx.level === q.id ? 'on' : ''}">` +
      `${q.name}<small>${QUAL_BLURB[q.name] || ''}</small></button>`).join('');
}

function chooseQuality(pick) {
  if (pick === 'auto') { gfx.auto = true; applyQuality(gfx.level); }
  else { gfx.auto = false; applyQuality(Number(pick)); }
  try { store(QUAL_KEY, gfx.auto ? 'auto' : String(gfx.level)); } catch { /* ignore */ }
}

$('#qualPick')?.addEventListener('click', e => {
  const b = e.target.closest('button[data-q]');
  if (b) chooseQuality(b.dataset.q);
});

/** One frame's worth of evidence; steps the tier when the case is convincing. */
function watchFrames(ms) {
  if (!gfx.auto) return;
  const w = gfx.window;
  w.push(ms);
  if (w.length > 90) w.shift();                  // ~1.5s of history
  if (gfx.hold > 0 || w.length < 90) return;

  // the 80th percentile, so a single GC pause cannot demote the whole session
  const sorted = [...w].sort((a, b) => a - b);
  const p80 = sorted[Math.floor(sorted.length * 0.8)];

  if (p80 > SLOW_MS && gfx.level > 0) {
    const q = applyQuality(gfx.level - 1, { auto: true });
    toast(`GRAPHICS EASED TO ${q.name}`);
  } else if (p80 < FAST_MS && gfx.level < QUALITY.length - 1) {
    const q = applyQuality(gfx.level + 1, { auto: true });
    toast(`GRAPHICS RAISED TO ${q.name}`);
  }
}

let fpsAccum = 0, fpsFrames = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - prev) / 1000);
  prev = now;
  const t0 = performance.now();
  if (gfx.hold > 0) gfx.hold -= dt;

  // rolling frame rate, so a laggy session can be diagnosed rather than guessed
  fpsAccum += dt; fpsFrames++;
  if (fpsAccum >= 0.5) {
    state.net.fps = Math.round(fpsFrames / fpsAccum);
    fpsAccum = 0; fpsFrames = 0;
    const el = $('#netstat');
    if (el.classList.contains('on')) {
      const n = state.net;
      el.innerHTML = `${n.fps} fps · ${QUALITY[gfx.level].name}${gfx.auto ? ' (auto)' : ''}` +
        ` · frame ${state.net.frameMs?.toFixed(1) ?? '?'}ms` +
        ` · buffer ${Math.round(n.delay)}ms` +
        ` · gap ${Math.round(n.gaps.at(-1) || 0)}ms (worst ${Math.round(n.worst)})`;
    }
  }
  // Paused, the last frame is held: with no snapshots coming, anything drawn
  // from its velocity would sail on without the server.
  const still = state.frozen && (state.paused || !state.buffer.length);
  const s = still ? state.frozen : interpolated();
  if (s && !still) predictLocal(s, dt);
  state.frozen = s;
  renderer.draw(s, state.id, still ? 0 : dt);
  updateHud(s);
  if (state.phase === 'sabotage') setText('#sabotageTimer', Math.ceil(state.latest.pt) + 's');
  if (state.phase === 'draft') $('#draftTimer').textContent = state.draftTimer > 0 ? `${state.draftTimer.toFixed(0)}s` : '';
  if (state.phase === 'starbase') {
    $('#sbTimer').textContent = state.sbCountdown && state.draftTimer > 0
      ? `DEPARTURE IN ${state.draftTimer.toFixed(0)}s` : '';
    $('#sbTimer').classList.toggle('urgent', state.sbCountdown && state.draftTimer < 15);
    renderSbCrew();
  }
  if (s) { state.draftTimer = s.pt; state.sbCountdown = !!s.cd; }

  // measured around our own work, not wall-clock between frames: a browser
  // that throttles a background tab must not look like a slow GPU
  const ms = performance.now() - t0;
  state.net.frameMs = state.net.frameMs == null ? ms : state.net.frameMs * 0.9 + ms * 0.1;
  watchFrames(ms);
  requestAnimationFrame(frame);
}

// a pinned choice survives a reload; absent one, start at the default and adapt
const savedQuality = load(QUAL_KEY, 'auto');   // storage blocked: stay on auto
if (savedQuality !== 'auto') { gfx.auto = false; gfx.level = Number(savedQuality) || 0; }
applyQuality(gfx.level);

// the in-flight button cycles the same choices: FULL -> ... -> POTATO -> AUTO
$('#btnQuality')?.addEventListener('click', () => {
  if (gfx.auto) chooseQuality(QUALITY.length - 1);
  else if (gfx.level > 0) chooseQuality(gfx.level - 1);
  else chooseQuality('auto');
});

requestAnimationFrame(frame);

// ---------------------------------------------------------------------------
// Screens: hangar
// ---------------------------------------------------------------------------
function renderHangar() {
  const prof = state.profile;
  if (!prof) return;
  const cur = load('ship', 'scout');

  // Secret hulls borrow ordinary cards. Their server-authored cover lets the
  // roster grow without teaching this screen another one-off flip trick.
  $('#shipGrid').innerHTML = state.ships.filter(s => !s.secret).map(base => {
    const secret = secretForCover(base.id);
    const flipped = !!secret && state.flippedSecrets.has(secret.id) && prof.ships.includes(secret.id);
    const s = flipped ? secret : base;
    const owned = prof.ships.includes(s.id);
    return `<div class="card ship ${flipped ? `secret secret-${s.id}` : ''} ${owned ? '' : 'locked'} ${owned && cur === s.id ? 'sel' : ''}" data-ship="${s.id}" data-cover="${base.id}">
      <canvas class="shipart" width="120" height="120" data-hull="${s.id}"></canvas>
      <b>${s.name}</b><p>${s.blurb}</p>
      <p class="ability">${s.ability ? `◈ ${s.ability.name} — ${s.ability.desc}` : ''}</p>
      <p style="margin-top:6px;color:#4d6480;font-size:11px">${s.id === 'mecha' ? 'SUITS' : 'HULL'} ${s.base.maxHp} · DMG ${s.base.damage} · ROF ${s.base.fireRate}</p>
      ${owned ? '' : `<span class="cost">${secret && prof.ships.includes(secret.id) ? 'BUY ' : ''}★ ${s.cost}</span>`}
    </div>`;
  }).join('');
  paintShipArt();

  const unlocked = prof.unlocked || [];
  const equipped = prof.equipped || [];
  const slots = state.loadoutSlots || 2;
  $('#loadoutCount').textContent = `${equipped.length}/${slots}`;
  $('#loadoutHint').textContent = equipped.length >= slots
    ? 'Loadout full — click an equipped upgrade to swap it out.'
    : `Click an unlocked upgrade to equip it. ${slots - equipped.length} slot${slots - equipped.length === 1 ? '' : 's'} free.`;

  $('#metaGrid').innerHTML = state.metaUpgrades.map(u => {
    const own = unlocked.includes(u.id);
    const on = equipped.includes(u.id);
    const state_ = !own ? 'locked' : on ? 'equipped' : '';
    return `<div class="card meta ${state_}" data-meta="${u.id}" data-own="${own ? 1 : 0}">
      <b>${u.name}</b><p>${u.desc}</p>
      <span class="${own ? 'lvl' : 'cost'}">${own ? (on ? 'EQUIPPED' : 'OWNED') : `★ ${u.cost}`}</span>
    </div>`;
  }).join('');

  $$('#shipGrid .card').forEach(el => {
    const secret = secretForCover(el.dataset.cover);
    el.onclick = e => {
      const id = el.dataset.ship;
      if (state.profile.ships.includes(id)) selectHull(id);
      // Don't spend medals on a locked cover when flipping the card.
      else if (secret && prof.ships.includes(secret.id) && !e.target.closest('.cost')) return;
      else send({ t: 'buyship', id });
    };
    if (secret) el.ondblclick = () => flipSecret(secret, prof.ships.includes(secret.id));
  });
  $$('#metaGrid .card').forEach(el => el.onclick = () => {
    const id = el.dataset.meta;
    if (el.dataset.own === '1') send({ t: 'equip', id });
    else send({ t: 'buymeta', id });
  });
}

/** Paint each hull silhouette into its hangar card, using the game renderer. */
function paintShipArt() {
  $$('.shipart').forEach(cv => {
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.save();
    ctx.translate(cv.width / 2, cv.height / 2 - 4);
    // fit the hull to the card — the carrier is far bigger than a Scout and
    // at a fixed scale its nose and engines run off the top and bottom
    const fit = Math.min(1.9, (cv.width / 2 - 6) / hullReach(cv.dataset.hull));
    ctx.scale(fit, fit);
    renderer.ctx = ctx;
    renderer.drawHull(cv.dataset.hull, COLORS[0]);
    renderer.ctx = renderer.cv.getContext('2d');
    ctx.restore();
  });
}

/** The two meta upgrades this pilot is flying with, echoed into the lobby. */
function renderLobbyLoadout() {
  const prof = state.profile;
  if (!prof) return;
  const slots = state.loadoutSlots || 2;
  const eq = (prof.equipped || []).slice(0, slots);
  setText('#lobbySlots', `${eq.length}/${slots}`);
  $('#lobbyLoadout').innerHTML = Array.from({ length: slots }, (_, i) => {
    const m = state.metaUpgrades.find(u => u.id === eq[i]);
    return m
      ? `<div class="loadslot on"><b>${m.name}</b><p>${m.desc}</p></div>`
      : '<div class="loadslot"><b>EMPTY</b><p>Equip one in the Hangar before you launch.</p></div>';
  }).join('');
}

/** The awards shelf: everything on offer, lit if this browser profile has it. */
function renderAwards() {
  const list = state.achievements || [];
  const got = new Set(state.profile?.achievements || []);
  setText('#achCount', `${[...got].filter(id => list.some(a => a.id === id)).length}/${list.length}`);
  $('#achGrid').innerHTML = list.map(a => `
    <div class="ach ${got.has(a.id) ? 'on' : ''}">
      <i></i>
      <div>
        <b>${got.has(a.id) ? a.name : '— — —'}</b>
        <p>${a.desc}</p>
        ${a.personal ? '<small>yours alone</small>' : ''}
      </div>
    </div>`).join('');
}

// Preserve the clicked element until the browser dispatches dblclick.
function selectHull(id) {
  store('ship', id);
  send({ t: 'ship', id });
  $$('#shipGrid .card, #lobbyShips .card').forEach(el => el.classList.toggle('sel', el.dataset.ship === id));
}

function secretForCover(cover) {
  return state.ships.find(s => s.secret && s.secretCover === cover) || null;
}

/**
 * Flip the cover card, for anyone who has actually earned what is under it —
 * and fly whatever is now showing. Turning the card over and then having to
 * click it as well read as a bug the first time and as a chore after that.
 */
function flipSecret(secret, owned) {
  if (!owned) return;
  const flipped = state.flippedSecrets.has(secret.id);
  if (flipped) state.flippedSecrets.delete(secret.id);
  else state.flippedSecrets.add(secret.id);
  const pick = flipped ? secret.secretCover : secret.id;
  if (pick && state.profile.ships.includes(pick)) selectHull(pick);
  else selectHull('scout');
  audio.play('blink', 0.8);
  renderHangar();
  renderLobbyShips();
}

function renderLobbyShips() {
  const prof = state.profile;
  if (!prof) return;
  const cur = load('ship', 'scout');
  // the same card turns over here as in the hangar — picking a hull and
  // finding one should work the same way in both places
  $('#lobbyShips').innerHTML = state.ships
    .filter(s => !s.secret && (prof.ships.includes(s.id) || prof.ships.includes(secretForCover(s.id)?.id)))
    .map(base => {
      const secret = secretForCover(base.id);
      const owned = !!secret && prof.ships.includes(secret.id);
      const flipped = owned && state.flippedSecrets.has(secret.id);
      const s = flipped ? secret : base;
      return `<div class="card ship ${flipped ? `secret secret-${s.id}` : ''} ${cur === s.id ? 'sel' : ''}" data-ship="${s.id}" data-cover="${base.id}">
        <canvas class="shipart" width="120" height="120" data-hull="${s.id}"></canvas>
        <b>${s.name}</b><p>${s.blurb}</p>
        <p class="ability">${s.ability ? `◈ ${s.ability.name}` : ''}</p>
      </div>`;
    }).join('');
  paintShipArt();
  renderLobbyLoadout();
  $$('#lobbyShips .card').forEach(el => {
    el.onclick = () => {
      if (prof.ships.includes(el.dataset.ship)) selectHull(el.dataset.ship);
    };
    const secret = secretForCover(el.dataset.cover);
    if (secret) el.ondblclick = () => flipSecret(secret, prof.ships.includes(secret.id));
  });
}

function renderCrew() {
  const isHost = state.id === state.host;
  const race = state.mode === 'race';
  const list = $('#crewList');
  const pilotRow = p => `
    <div class="crewrow">
      <i class="dot" style="color:${COLORS[p.color]}"></i>
      <span class="nm">${p.name}</span>
      <span class="sh">${shipName(p.ship)}</span>
      ${p.id === state.host ? '<span class="host">HOST</span>' : ''}
    </div>`;
  list.classList.toggle('racecrews', race);
  list.innerHTML = race ? [0, 1].map(team => {
    const pilots = state.roomPlayers.filter(p => p.team === team);
    return `<div class="raceteam">
      <h3>CREW ${team ? 'B' : 'A'} <span>${pilots.length}/${RACE_TEAM_SIZE}</span></h3>
      ${pilots.map(pilotRow).join('') || '<span class="hint">Waiting for a pilot</span>'}
    </div>`;
  }).join('') : state.roomPlayers.map(pilotRow).join('');
  $('#crewPreference').hidden = !race;
  if (race) {
    const own = state.roomPlayers.find(p => p.id === state.id)?.preference ?? null;
    $$('#crewPreference [data-team]').forEach(btn => {
      const team = btn.dataset.team === 'auto' ? null : Number(btn.dataset.team);
      btn.setAttribute('aria-pressed', String(own === team));
      btn.onclick = () => send({ t: 'crew', team });
    });
  }
  const invalidRace = race && !state.raceReady;
  $('#btnStart').disabled = !isHost || invalidRace;
  const count = state.roomPlayers.length;
  const hint = invalidRace
    ? (count < 2 ? 'Waiting for a rival pilot.' : 'Keep crews within one pilot of each other. Change crew or select Auto.')
    : isHost ? 'Launch when ready.' : 'Waiting for the host to launch…';
  $('#lobbyHint').textContent = `${count}/${roomCapacity(state.mode)} pilots aboard. ${hint}`;
  renderDifficulty();
  renderCoopetition();
}

/** The host picks the difficulty; everyone else just sees what was chosen. */
function renderDifficulty() {
  const isHost = state.id === state.host;
  const list = state.difficulties || [];
  const cur = state.difficulty || 'normal';
  $('#diffPick').innerHTML = list.map(d => `
    <button class="diffbtn ${d.id === cur ? 'on' : ''}" data-diff="${d.id}"
      ${isHost ? '' : 'disabled'}>
      <b>${d.name}</b><small>${d.desc}</small>
    </button>`).join('') +
    (isHost ? '' : '<p class="hint">Only the host can change this.</p>');
}

/** Standard, sequential coopetition, or two independently simulated race crews. */
function renderCoopetition() {
  const isHost = state.id === state.host;
  const modes = [
    { id: 'standard', name: 'STANDARD', desc: 'One crew. Independent choices.' },
    { id: 'coopetition', name: 'COOPETITION', desc: 'Kill order. Exclusive choices.' },
    { id: 'race', name: 'THRONE RACE', desc: '1v1, 2v1, 2v2, 3v2 or 3v3. Beat the Emperor first.' },
  ];
  $('#coopPick').innerHTML = modes.map(m => `
    <button class="diffbtn ${state.mode === m.id ? 'on' : ''}" data-mode="${m.id}"
      ${isHost && state.roomPlayers.length <= roomCapacity(m.id) ? '' : 'disabled'}>
      <b>${m.name}</b><small>${m.desc}</small>
    </button>`).join('') +
    (state.roomPlayers.length > MAX_PLAYERS ? '<p class="hint">Standard and Coopetition allow up to four pilots.</p>'
      : isHost ? '' : '<p class="hint">Only the host can change this.</p>');
}

// ---------------------------------------------------------------------------
// Screens: draft
// ---------------------------------------------------------------------------
function pick(id) {
  state.picked = id;
  send({ t: 'pick', id });
  renderDraft();
}

function renderSalvage(cards, only) {
  $('#salvageRow').hidden = !cards.length;
  $('#draftCards').hidden = $('#draftHint').hidden = $('#crewPicks').hidden = only;
  $('#salvageCards').innerHTML = cards.map(o => `
    <div><small></small><b>${o.name}</b><p>${o.desc}</p></div>`).join('');
  $$('#salvageCards small').forEach((el, i) => {
    el.textContent = `SALVAGE RIGHTS · ${cards[i].pilot} · ${cards[i].kills} KILLS`;
  });
}

function renderSabotage({ sector, choices }) {
  $('#sabotageTitle').textContent = `RIVALS DOCKED · SECTOR ${sector}`;
  $('#sabotageTimer').textContent = '25s';
  const crew = $('#attackCrew'), pilot = $('#attackPilot');
  pilot.disabled = !choices.some(o => o.rarity === 'curse');
  const switchTab = curses => {
    crew.classList.toggle('selected', !curses);
    pilot.classList.toggle('selected', curses);
    $('#sabotageHint').textContent = curses
      ? 'Choose a permanent curse. One random eligible rival receives it immediately.'
      : 'Sector changes start with the next rival sector and last through retries.';
    const panel = $('#sabotageChoices');
    panel.innerHTML = choices.filter(o => (o.rarity === 'curse') === curses).map(o =>
      `<button class="${curses ? 'curse' : ''}" data-attack="${o.id}"><b>${o.name}</b><small>${o.desc}</small></button>`
    ).join('');
    panel.querySelectorAll('[data-attack]').forEach(btn => {
      btn.onclick = () => send({ t: 'sabotage', sector, id: btn.dataset.attack });
    });
  };
  crew.onclick = () => switchTab(false);
  pilot.onclick = () => switchTab(true);
  switchTab(false);
}

function renderDraft() {
  const myTurn = !state.coopetition || state.draftTurn === state.id;
  $('#draftCards').classList.toggle('four', state.offers.length > 3);
  $('#draftCards').classList.toggle('turnlocked', !myTurn);
  $('#draftCards').innerHTML = state.offers.map((o, i) => `
    <div class="ucard ${o.team ? 'team' : ''} ${o.rarity === 'contraband' ? 'contraband' : ''} ${state.picked ? 'chosen' : ''}" data-up="${o.id}">
      <span class="key">${i + 1}</span>
      <span class="rar r-${o.rarity}">${o.rarity.toUpperCase()}${o.team ? ' · CREW' : ''}${o.risk ? ' · RISK' : ''}</span>
      <b>${o.name}</b><p>${o.desc}</p>
    </div>`).join('');
  $$('#draftCards .ucard').forEach(el => el.onclick = () => { if (myTurn && !state.picked) pick(el.dataset.up); });
  const chooser = state.roomPlayers.find(p => p.id === state.draftTurn)?.name || 'Next pilot';
  $('#draftHint').textContent = state.coopetition
    ? (myTurn
      ? 'YOUR PICK — choose one refit. It will disappear for everyone else.'
      : (state.draftTurn == null ? 'All pilots have chosen.' : `${chooser} chooses next. Chosen refits are exclusive.`))
    : '';
  renderCrewPicks();
}

function renderCrewPicks() {
  const ps = state.latest?.ps || [];
  $('#crewPicks').innerHTML = ps.map(p =>
    `<span style="border-color:${COLORS[p.c]}55;color:${state.crewPicked[p.i] ? COLORS[p.c] : '#7d90a8'}">
      ${p.n} ${state.crewPicked[p.i] ? '✓ locked' : state.coopetition && p.i === state.draftTurn ? '★ choosing' : '…waiting'}</span>`).join('');
}

// ---------------------------------------------------------------------------
// In-flight HUD — the two side panels
// ---------------------------------------------------------------------------
const hudLast = {};
/** Only touch the DOM when a value actually changed. */
function setText(el, v) {
  const s = String(v);
  if (hudLast[el] === s) return;
  hudLast[el] = s;
  $(el).textContent = s;
}

const SCENE_PHASES = new Set(['intro', 'combat', 'clear', 'draft']);

function updateHudVisibility() {
  const inFlight = !!state.room && SCENE_PHASES.has(state.phase);
  const app = document.getElementById('app');
  const was = app.classList.contains('in-flight');
  app.classList.toggle('in-flight', inFlight);
  app.classList.toggle('run-live', runLive());
  app.classList.toggle('mecha', flyingMecha());
  renderer.hudOnCanvas = !inFlight || !panelsVisible();
  if (was !== inFlight) fitLayout();
}

function panelsVisible() {
  return matchMedia('(min-width:1180px)').matches;
}

/**
 * Widen the panels to swallow whatever letterboxing the play field would
 * otherwise leave, so the field sits flush against both HUDs. Falls back to a
 * sensible width when the window is too tall or too narrow to make that work.
 */
function fitLayout() {
  const app = document.getElementById('app');
  if (!app.classList.contains('in-flight') || !panelsVisible()) {
    app.style.removeProperty('--hudw');
    return;
  }
  const ideal = (innerWidth - innerHeight * (WORLD_W / WORLD_H)) / 2;
  app.style.setProperty('--hudw', `${Math.round(Math.max(212, Math.min(430, ideal)))}px`);
}

addEventListener('resize', fitLayout);

/**
 * Damage mottling, StarCraft-style: fixed blotches over the hull that light up
 * yellow then red as the ship takes hits. Positions are derived from the
 * pilot id so they stay put rather than crawling around between frames.
 */
function hullBlotches(seed, n = 14) {
  const out = [];
  let s = seed * 9301 + 49297;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  for (let i = 0; i < n; i++) {
    out.push({ x: (rnd() - 0.5) * 34, y: (rnd() - 0.5) * 40, r: 3 + rnd() * 5 });
  }
  return out;
}

const SCORCH_LIGHT = '#ffb02e';
const SCORCH_DEEP = '#ff2a1f';

/** Hull colour by condition: healthy, damaged, critical, gone. */
function hullState(me) {
  if (!me) return { col: '#44586e', label: '' };
  if (me.suits && (me.a || me.suits.flying)) return { col: suitStyle(me.suits.model).color, label: me.a ? '' : 'RECOVERING' };
  if (!me.a) return { col: '#4a5a6a', label: me.o ? 'GROUNDED' : 'SIGNAL LOST' };
  if (me.h <= 1) return { col: '#ff3b2f', label: 'CRITICAL' };
  // two hull left is low for anyone; on a big hull, half is the trigger
  if (me.h <= 2 || me.h / me.m <= 0.5) return { col: '#ffc23d', label: 'DAMAGED' };
  return { col: COLORS[me.c] || '#3df5ff', label: '' };
}

function drawShipPortrait(me) {
  const cv = $('#shipCanvas');
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (!me) return;

  const { col, label } = hullState(me);
  const dead = !me.a;
  ctx.save();
  // Fit whatever we're drawing to the panel. A carrier at the Scout's scale
  // runs off it; a squadron is wider still, and is measured at *max* headcount
  // so the picture holds still as lads are shot off it.
  const reach = me.sq ? squadReach(me.m) : hullReach(me.s || 'scout');
  // a barrier hull needs room around it for the panels, which sit well outside
  // the silhouette — drawn at the same zoom as everyone else they ran off the
  // panel edge and you could not read the one that was failing
  const fit = Math.min(3.4, 96 / reach) * (me.ac ? 0.62 : 1);
  // a V hangs below its leader, so lift it back to the middle of the panel
  const lift = me.sq ? squadDrop(me.m) * fit * 0.5 : 0;
  ctx.translate(cv.width / 2, cv.height / 2 + 6 - lift);
  ctx.scale(fit, fit);
  if (dead) ctx.globalAlpha = 0.22 + 0.1 * Math.sin(renderer.t * 3);

  // the panel has its own context, so it needs its own gate or it would draw
  // at full glow no matter which tier the play field is on. It also gets its
  // own allowance: sharing the field's would let a crowded sector strip the
  // glow off the portrait on some frames and not others, which flickers.
  renderer.installGlowGate(ctx);
  renderer.glowLeft = Math.max(renderer.glowLeft, renderer.q.playerGlow);
  renderer.ctx = ctx;
  if (me.sq) renderer.drawSquadron({ ...me, h: me.a ? me.h : 0 }, col);
  else if (me.suits) renderer.drawFlightArmor(0, suitStyle(me.suits.model));
  else if (me.s === 'lastlight') {
    renderer.drawLastLightShield(me);
    renderer.drawLastLight({ ...me, lh: 1 }, '#efff32');
  }
  else renderer.drawHull(me.s || 'scout', col);

  // damage: clip to the hull so the mottling can never spill off the ship
  const frac = me.m > 0 ? 1 - me.h / me.m : 0;
  if (frac > 0 && me.s !== 'lastlight') {
    const blots = (state.blots ||= hullBlotches(me.i || 1));
    const shown = Math.round(blots.length * frac);
    ctx.save();
    renderer.clipHull(me.s || 'scout');
    for (let i = 0; i < shown; i++) {
      const b = blots[i];
      // the deepest damage glows red and flickers, lighter scarring stays amber
      const deep = i < shown * 0.45 && frac > 0.5;
      const flick = deep ? 0.55 + 0.45 * Math.abs(Math.sin(renderer.t * 7 + i)) : 0.75;
      ctx.globalAlpha = flick;
      // scorch tones, deliberately a shade off the hull-condition colours
      ctx.fillStyle = deep ? SCORCH_DEEP : SCORCH_LIGHT;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  // The Bulwark's panels, drawn in front of the hull in the same arrangement
  // they occupy on the field — so the panel that is failing in the picture is
  // the panel that is failing under you.
  if (me.ac) drawPortraitBarrier(ctx, me, fit);

  ctx.restore();
  renderer.ctx = renderer.cv.getContext('2d');

  // condition banner across the portrait
  if (label) {
    ctx.save();
    if (dead) {
      // a dead pilot's feed breaks up
      ctx.fillStyle = 'rgba(4,8,18,.55)';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.strokeStyle = 'rgba(160,180,200,.18)';
      ctx.lineWidth = 1;
      for (let y = (renderer.t * 60) % 6; y < cv.height; y += 6) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(cv.width, y); ctx.stroke();
      }
    }
    const flash = 0.55 + 0.45 * Math.abs(Math.sin(renderer.t * (dead ? 3.5 : 6)));
    ctx.font = `600 ${dead ? 19 : 15}px Orbitron, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = dead ? `rgba(255,90,122,${flash})` : `rgba(${me.h <= 1 ? '255,59,47' : '255,194,61'},${flash})`;
    ctx.shadowBlur = 14;
    ctx.shadowColor = dead ? '#ff5a7a' : (me.h <= 1 ? '#ff3b2f' : '#ffc23d');
    // sit the label above the hull rather than across it — laid over the ship
    // it was unreadable against the scarring it is there to explain
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cv.width / 2, dead ? cv.height / 2 : 15);
    ctx.restore();
  }
}

/**
 * The three Arc Barrier panels on the hull portrait. Deliberately the same
 * geometry and the same red-to-blue ramp as the field, so a glance at either
 * one tells you the same thing. A broken panel is drawn as a hollow outline
 * rather than omitted — on the field its absence is the information, but in a
 * status panel you need to see that it exists and is gone.
 */
function drawPortraitBarrier(ctx, me, fit) {
  const cond = me.ac || [];
  const down = me.ad || [];
  const half = ARC_SPREAD / 2;
  const step = ARC_SPREAD / ARC_PANELS;
  const rBase = 62 / Math.max(0.35, fit);      // sit clear of the hull at any zoom
  ctx.save();
  for (let i = 0; i < cond.length; i++) {
    const frac = Math.max(0, Math.min(1, (cond[i] || 0) / 100));
    const a0 = ARC_FACING - half + i * step;
    const broken = !!down[i];
    const hue = 8 + 190 * frac;
    ctx.strokeStyle = broken ? 'rgba(150,60,60,.42)' : `hsl(${hue} 100% ${58 + 12 * frac}%)`;
    ctx.globalAlpha = broken ? 1 : 0.45 + 0.5 * frac;
    ctx.setLineDash(broken ? [4, 5] : []);
    ctx.lineWidth = broken ? 2 : 4.5;
    ctx.beginPath();
    ctx.arc(0, 0, rBase + 16 * frac, a0 + 0.05, a0 + step - 0.05);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.restore();
}

/**
 * A dead sensor panel, painted once and left alone. Deliberately flat: no
 * glow, no gradient, no animation, nothing that would need a second frame.
 */
function drawJammed(cv, label, sub) {
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);

  ctx.fillStyle = 'rgba(8,12,22,.55)';
  ctx.fillRect(0, 0, W, H);

  // dead-channel scanlines, in one path
  ctx.strokeStyle = 'rgba(140,160,185,.10)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let y = 3; y < H; y += 5) { ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); }
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255,140,90,.75)';
  ctx.font = '600 13px Orbitron, sans-serif';
  ctx.fillText(label, W / 2, H / 2 - 7);
  ctx.fillStyle = 'rgba(160,180,205,.45)';
  ctx.font = '11px Chakra Petch, sans-serif';
  ctx.fillText(sub, W / 2, H / 2 + 10);
}

/**
 * A flight stick that mirrors your own input. Driven straight off the local
 * key state rather than the snapshot, so it responds with no network lag.
 */
function drawFlightStick(me) {
  const cv = $('#stickCanvas');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);

  const [ax, ay] = state.steer || [0, 0];
  const st = (state.stick ||= { x: 0, y: 0 });
  st.x += (ax - st.x) * 0.25;
  st.y += (ay - st.y) * 0.25;

  const cx = W * 0.36, cy = H * 0.55, reach = 24;
  const tipX = cx + st.x * reach, tipY = cy + st.y * reach * 0.7;

  // gimbal plate
  ctx.strokeStyle = 'rgba(61,245,255,.22)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.ellipse(cx, cy + 16, 34, 12, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.ellipse(cx, cy + 16, 20, 7, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = 'rgba(61,245,255,.12)';
  ctx.beginPath(); ctx.moveTo(cx - 34, cy + 16); ctx.lineTo(cx + 34, cy + 16); ctx.stroke();

  // shaft
  ctx.strokeStyle = '#3df5ff';
  ctx.shadowBlur = 10; ctx.shadowColor = '#3df5ff';
  ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(cx, cy + 16); ctx.lineTo(tipX, tipY - 10); ctx.stroke();

  // grip, tilting with the stick
  ctx.save();
  ctx.translate(tipX, tipY - 10);
  ctx.rotate(st.x * 0.5);
  ctx.fillStyle = 'rgba(6,14,28,.95)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(-7, 4); ctx.lineTo(-6, -12); ctx.lineTo(6, -12); ctx.lineTo(7, 4);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  // trigger light
  ctx.fillStyle = holding('f') ? '#ff4d4d' : 'rgba(255,77,77,.18)';
  ctx.shadowColor = '#ff4d4d';
  ctx.shadowBlur = holding('f') ? 14 : 0;
  ctx.beginPath(); ctx.arc(0, -6, 3, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  ctx.shadowBlur = 0;

  // Boost gauge doubles as the Last Light's tactical-jump plotter.
  const cd = Math.max(0, me?.dc ?? 0);
  const cdm = me?.dcm || 1;
  const tactical = me?.s === 'lastlight';
  const charge = tactical ? (me?.jc || 0) : Math.max(0, Math.min(1, cdm > 0 ? 1 - cd / cdm : 1));
  const ready = tactical ? cd <= 0 : charge >= 1;
  const pulse = ready ? 0.66 + 0.34 * Math.sin(performance.now() * 0.006) : 0;

  const gx = W - 42, gy = cy - 22, gw = 22, gh = 44;
  ctx.lineWidth = 2;
  ctx.strokeStyle = ready
    ? `rgba(140,255,77,${(0.55 + 0.45 * pulse).toFixed(3)})`
    : 'rgba(140,255,77,.28)';
  ctx.shadowColor = '#8cff4d';
  ctx.shadowBlur = ready ? 6 + 10 * pulse : 0;
  ctx.strokeRect(gx, gy, gw, gh);
  ctx.shadowBlur = 0;

  // the column itself, rising from the bottom of the gauge
  const inner = gh - 4;
  const fill = Math.max(1, inner * charge);
  ctx.fillStyle = ready
    ? `rgba(140,255,77,${(0.55 + 0.4 * pulse).toFixed(3)})`
    : 'rgba(140,255,77,.42)';
  ctx.fillRect(gx + 2, gy + 2 + (inner - fill), gw - 4, fill);

  // tick marks so partial charge is readable at a glance
  ctx.strokeStyle = 'rgba(4,10,20,.55)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    const ty = gy + 2 + (inner * i) / 4;
    ctx.beginPath(); ctx.moveTo(gx + 2, ty); ctx.lineTo(gx + gw - 2, ty); ctx.stroke();
  }

  ctx.font = '600 7px Orbitron, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = ready
    ? `rgba(140,255,77,${(0.6 + 0.4 * pulse).toFixed(3)})`
    : 'rgba(140,255,77,.45)';
  ctx.fillText(tactical ? (!ready ? `${cd.toFixed(1)}s` : charge > 0 ? 'PLOT' : 'JUMP')
    : ready ? 'BOOST' : `${cd.toFixed(1)}s`,
    gx + gw / 2, gy + gh + 10);
}

/**
 * A sweeping proximity scope centred on your ship. Contacts light up as the
 * sweep crosses them and decay behind it; anything past the scope's range is
 * marked as a tick on the rim so you still know it is out there.
 */
const RADAR_RANGE = 620;
function drawRadar(s, me) {
  const cv = $('#radarCanvas');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);

  const cx = W / 2, cy = H / 2 - 4, R = Math.min(W, H) / 2 - 12;
  const TAU = Math.PI * 2;
  const sweep = ((performance.now() * 0.0013) % 1) * TAU;

  // scope face
  ctx.strokeStyle = 'rgba(61,245,255,.16)';
  ctx.lineWidth = 1;
  for (const f of [1, 0.66, 0.33]) {
    ctx.beginPath(); ctx.arc(cx, cy, R * f, 0, TAU); ctx.stroke();
  }
  ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
  ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();

  // the sweep and its decaying wake
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.clip();
  for (let i = 0; i < 12; i++) {
    const a = sweep - i * 0.055;
    ctx.strokeStyle = `rgba(61,245,255,${(0.2 * (1 - i / 12)).toFixed(3)})`;
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(61,245,255,.8)';
  ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(sweep) * R, cy + Math.sin(sweep) * R); ctx.stroke();
  ctx.restore();

  // contacts
  let far = 0;
  if (me) {
    for (const e of (s.es || [])) {
      const dx = e.x - me.x, dy = e.y - me.y;
      const d = Math.hypot(dx, dy);
      const a = Math.atan2(dy, dx);
      // how far the sweep has travelled since it last crossed this bearing
      const behind = (sweep - a + TAU * 2) % TAU;
      const lit = Math.max(0.06, 1 - behind / (TAU * 0.9));

      if (d > RADAR_RANGE) {                       // off-scope: tick the rim
        far++;
        ctx.strokeStyle = `rgba(255,120,120,${(0.5 * lit).toFixed(3)})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * (R + 1), cy + Math.sin(a) * (R + 1));
        ctx.lineTo(cx + Math.cos(a) * (R + 5), cy + Math.sin(a) * (R + 5));
        ctx.stroke();
        continue;
      }

      const bx = cx + Math.cos(a) * (d / RADAR_RANGE) * R;
      const by = cy + Math.sin(a) * (d / RADAR_RANGE) * R;
      const col = e.b ? '255,47,160' : e.au ? '61,245,255' : e.st ? '255,178,46' : '255,90,90';
      const size = e.b ? 5 : e.au ? 3.4 : 2.6;

      ctx.fillStyle = `rgba(${col},${lit.toFixed(3)})`;
      ctx.shadowColor = `rgba(${col},.9)`;
      ctx.shadowBlur = 8 * lit;
      ctx.beginPath(); ctx.arc(bx, by, size, 0, TAU); ctx.fill();
      ctx.shadowBlur = 0;
      if (e.b) {                                   // bosses get a ranging ring
        ctx.strokeStyle = `rgba(${col},${(lit * 0.8).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(bx, by, size + 3.5 + 2 * (1 - lit), 0, TAU); ctx.stroke();
      }
    }
  }

  // you, at the middle of it all
  ctx.fillStyle = '#eaf6ff';
  ctx.shadowColor = '#3df5ff'; ctx.shadowBlur = 8;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 5); ctx.lineTo(cx + 4, cy + 4); ctx.lineTo(cx, cy + 2); ctx.lineTo(cx - 4, cy + 4);
  ctx.closePath(); ctx.fill();
  ctx.shadowBlur = 0;

  const total = (s.es || []).length;
  ctx.font = '600 8px Orbitron, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillStyle = total ? 'rgba(255,120,120,.85)' : 'rgba(140,255,77,.7)';
  ctx.fillText(total ? `${total} CONTACT${total > 1 ? 'S' : ''}` : 'SCOPE CLEAR', 6, H - 5);
  if (far) {
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,120,120,.5)';
    ctx.fillText(`${far} FAR`, W - 6, H - 5);
  }
}

function renderCrewBoard(s) {
  const rows = [...s.ps].sort((a, b) => b.ki - a.ki);
  const key = rows.map(p => `${p.i}:${p.ki}:${p.a}${p.o}`).join('|');
  if (hudLast.crew === key) return;
  hudLast.crew = key;
  $('#crewBoard').innerHTML = rows.map((p, i) => {
    const cls = [
      'crewrow2',
      p.i === state.id ? 'me' : '',
      !p.a ? 'down' : '',
    ].filter(Boolean).join(' ');
    return `<div class="${cls}">
      <i style="color:${COLORS[p.c]}"></i>
      <span class="nm">${p.n}</span>
      <span class="kc ${i === 0 && p.ki > 0 ? 'lead' : ''}">${p.ki}</span>
    </div>`;
  }).join('');
}

const LABEL_GAP = 11;   // minimum rows between two boss captions
function drawSectorChart(level) {
  const cv = $('#mapCanvas');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);

  const total = state.finalSector || 26;
  const x = 34;
  // the rail stops short of the ends so the START / THRONE captions have a band
  // of their own — sector 26 sits exactly on `top`, and used to print straight
  // through the THRONE caption
  const top = 32, bot = H - 32;
  const at = n => bot - ((n - 1) / (total - 1)) * (bot - top);
  const bosses = new Map((state.bossSectors || []).map(b => [b.n, b.boss]));

  // the road travelled, and the road left
  ctx.strokeStyle = 'rgba(61,245,255,.16)';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bot); ctx.stroke();
  ctx.strokeStyle = 'rgba(61,245,255,.65)';
  ctx.beginPath(); ctx.moveTo(x, bot); ctx.lineTo(x, at(level || 1)); ctx.stroke();

  ctx.font = '600 8px Orbitron, sans-serif';
  ctx.textBaseline = 'middle';
  let lastLabelY = -99;   // nudge labels apart when two markers sit close

  for (let n = 1; n <= total; n++) {
    const y = at(n);
    const boss = bosses.get(n);
    const done = n < (level || 1);
    const here = n === level;

    if (boss) {
      ctx.fillStyle = here ? '#ff2fa0' : done ? 'rgba(255,47,160,.5)' : 'rgba(255,47,160,.28)';
      ctx.beginPath();
      ctx.moveTo(x, y - 6); ctx.lineTo(x + 6, y); ctx.lineTo(x, y + 6); ctx.lineTo(x - 6, y);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = here ? '#ffd0f0' : 'rgba(255,208,240,.55)';
      ctx.textAlign = 'left';
      const ly = Math.abs(y - lastLabelY) < LABEL_GAP ? lastLabelY - LABEL_GAP : y;
      lastLabelY = ly;
      // if a label had to be pushed clear, tie it back to its own marker
      if (Math.abs(ly - y) > 1.5) {
        ctx.strokeStyle = 'rgba(255,47,160,.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 7, y); ctx.lineTo(x + 10, ly); ctx.stroke();
      }
      ctx.fillText(boss === 'preator' ? 'PRAETOR' : String(boss).toUpperCase(), x + 12, ly);
    } else {
      ctx.fillStyle = here ? '#3df5ff' : done ? 'rgba(61,245,255,.45)' : 'rgba(125,144,168,.35)';
      ctx.beginPath(); ctx.arc(x, y, here ? 4 : 2.5, 0, Math.PI * 2); ctx.fill();
    }
    if (here) {
      ctx.strokeStyle = '#3df5ff'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#eaffff'; ctx.textAlign = 'left';
      ctx.font = '600 10px Orbitron, sans-serif';
      if (!boss) ctx.fillText(`SECTOR ${n}`, x + 14, y);
      ctx.font = '600 8px Orbitron, sans-serif';
    }
  }

  // end captions live outside the rail so no marker label can share their row
  ctx.textAlign = 'left';
  ctx.font = '600 8px Orbitron, sans-serif';
  ctx.fillStyle = 'rgba(125,144,168,.7)';
  ctx.fillText('START', x - 22, H - 12);
  ctx.fillStyle = 'rgba(255,47,160,.6)';
  ctx.fillText('THRONE', x - 22, 13);
}

function updateSuitBay(suits) {
  // Interpolated frames share the latest snapshot's roster.
  if (hudLast.suitRoster === suits?.roster) return;
  hudLast.suitRoster = suits?.roster;
  const roster = suits?.roster || [];
  const key = roster.join('|');
  if (hudLast.suitBay === key) return;
  hudLast.suitBay = key;
  const bay = $('#suitBay');
  const slots = roster.map(([model, state]) => {
    const status = SUIT_STATUS[state];
    if (!status) return '';
    return `<div class="suit-slot"><i role="img" aria-label="${status.label}" style="background:${status.color}"></i>${model}</div>`;
  }).join('');
  bay.classList.toggle('on', !!slots);
  bay.innerHTML = slots;
}

function updateHud(s) {
  updateHudVisibility();
  if (!s || !panelsVisible()) return;
  const me = s.ps.find(p => p.i === state.id);

  const race = $('#racePanel');
  race?.classList.toggle('on', !!s.rc?.on);
  if (s.rc?.on) {
    const progress = x => Math.max(0, Math.min(100,
      ((Math.max(1, x.lv) - 1) / (state.finalSector || 26)) * 100));
    const label = x => `S${x.lv} · ${Math.max(0, x.li)} LIVES`;
    setText('#raceOwnText', label(s.rc.own));
    setText('#raceRivalText', label(s.rc.rival));
    $('#raceOwnBar').style.width = `${progress(s.rc.own)}%`;
    $('#raceRivalBar').style.width = `${progress(s.rc.rival)}%`;
    const boss = s.rc.rival.boss;
    setText('#raceEffects', [
      ...(s.rc.pending ? [`SABOTAGE PENDING ×${s.rc.pending}`] : []),
      ...(s.rc.effects || []),
    ].join(' · '));
    setText('#raceDetail', boss
      ? `RIVAL ${boss.n}: ${Math.ceil(boss.p * 100)}%`
      : s.rc.rival.ph === 'sabotage' ? 'RIVAL CHOOSING SABOTAGE'
      : s.rc.rival.ph === 'starbase' ? 'RIVAL DOCKED AT STARBASE'
        : s.rc.rival.ph === 'draft' ? 'RIVAL SELECTING A REFIT'
          : s.rc.own.lv === s.rc.rival.lv ? 'CREWS RUNNING NECK AND NECK'
            : s.rc.own.lv > s.rc.rival.lv ? 'YOUR CREW LEADS' : 'RIVAL CREW LEADS');
  }

  setText('#hudSector', s.lv);
  if (hudLast.lives !== String(s.li)) {
    hudLast.lives = String(s.li);
    // every five lives collapse into one golden winged marker
    let wings = Math.floor(s.li / 5);
    let singles = s.li % 5;
    let extra = 0;
    while (wings + singles > 9) {           // absurd stockpiles get a tally
      if (wings > 4) { wings--; extra += 5; } else { singles--; extra += 1; }
    }
    $('#hudLives').innerHTML =
      Array.from({ length: wings }, () => '<i class="five"></i>').join('') +
      Array.from({ length: singles }, () => '<i class="one"></i>').join('') +
      (extra ? `<u>+${extra}</u>` : '') +
      (s.li === 0 ? '<u class="none">NONE</u>' : '');
  }
  setText('#hudCores', s.co.toLocaleString());
  setText('#hudMedals', s.md);
  setText('#hudScore', s.sc.toLocaleString());
  setText('#hudKills', me?.ki ?? 0);
  // the roster carries the display name — the id is not what to show a pilot
  setText('#hullName', me?.suits ? `MECHA-MAN · ${me.suits.model}` : shipName(me?.s));
  const suits = me?.suits;
  if (hudLast.suitModel !== suits?.model) {
    hudLast.suitModel = suits?.model;
    if (suits) $('#hullSuits').style.color = suitStyle(suits.model).highlight;
  }
  setText('#hullSuits', suits ? `${suits.kit || ''}${suits.armor ? ' · +1 ARMOR' : ''}` : '');
  updateSuitBay(suits);

  // hull pips + shield
  if (me && hudLast.hull !== `${me.h}/${me.m}`) {
    hudLast.hull = `${me.h}/${me.m}`;
    $('#hullPips').innerHTML = Array.from({ length: me.m },
      (_, i) => `<i class="${i < me.h ? 'on' : ''}"></i>`).join('');
  }
  if (me && hudLast.shield !== `${me.sh}/${me.shm}`) {
    hudLast.shield = `${me.sh}/${me.shm}`;
    $('#hullShield').innerHTML = Array.from({ length: me.shm },
      (_, i) => `<i class="${i < me.sh ? 'on' : ''}"></i>`).join('');
  }
  // The portrait itself is the damage-control board: absent systems remain as
  // red ghosts in their true location instead of becoming a list of names.
  const light = $('#hullLight');
  if (light) {
    const on = me?.s === 'lastlight';
    light.classList.toggle('on', on);
    const lightKey = on ? `${me.ll}|${me.ld}|${me.lx}|${me.su > 0 ? 1 : 0}|${me.lm}|${me.a}|${me.h}/${me.m}|${me.lr}|${me.lb}|${me.sf?.length}` : '';
    if (hudLast.light !== lightKey) {
      hudLast.light = lightKey;
      if (on) {
        const active = (me.sf || []).reduce((n, f) => {
          n[f[4] < 0 ? 0 : 1]++; return n;
        }, [0, 0]);
        const berths = [0, 1].map(side => Array.from({ length: 2 }, (_, i) => {
          const ready = me.lr?.[side] || 0, rebuilding = me.lb?.[side] || 0;
          const cls = i < ready ? 'ready' : i < ready + active[side]
            ? 'sortie' : rebuilding ? 'rebuild' : 'empty';
          return `<i class="${cls}"></i>`;
        }).join('')).join('<span></span>');
        light.innerHTML =
          `<div class="lightcore"><span>FLAGSHIP CORE</span><b>${me.a ? 'ONLINE' : 'DARK'} · ${me.h}/${me.m} HP</b></div>` +
          '<div class="lightparadox"><span>PARADOX</span><u><b></b></u><em></em></div>' +
          '<div class="lightlegend"><i></i> RED GHOST · DESTROYED SYSTEM</div>' +
          `<div class="lightberths"><b>SERAPH BAYS</b>${berths}</div>`;
      } else light.innerHTML = '';
    }
    if (on) {
      const paradox = Math.max(0, Math.min(100, me.px || 0));
      const fill = light.querySelector('.lightparadox u b');
      const num = light.querySelector('.lightparadox em');
      if (fill) fill.style.width = `${paradox}%`;
      if (num) num.textContent = `${paradox}%`;
      light.classList.toggle('hot', paradox >= 85);
    }
  }
  // carrier only: docked / flying / shot down, so you can read the deck
  const bayKey = me?.cap ? `${me.by}/${me.fg?.length ?? 0}/${me.lo}` : '';
  if (hudLast.bay !== bayKey) {
    hudLast.bay = bayKey;
    const bay = $('#hullBay');
    bay.classList.toggle('on', !!me?.cap);
    if (me?.cap) {
      // Drawn from the counts themselves rather than by filling the leftover
      // slots — deriving "lost" positionally means a single off-by-one
      // silently drops the red pips instead of showing a wrong one.
      const out = me.fg?.length ?? 0;
      const pip = (n, cls) => `<i class="${cls}"></i>`.repeat(Math.max(0, n));
      const shown = Math.min(me.cap, me.by + out + me.lo);
      bay.innerHTML = '<span>BAY</span>' +
        pip(me.by, 'rdy') +                      // aboard
        pip(out, 'out') +                        // flying a sortie
        pip(me.lo, 'gone') +                     // shot down, awaiting rebuild
        pip(me.cap - shown, 'gone') +            // anything unaccounted for
        '<u class="rebuild"><b></b></u>';
    } else bay.innerHTML = '';
  }
  // The Lads only: Moxie, which decays every frame, so none of it can be cached
  const mox = $('#hullMox');
  if (mox) {
    const on = !!me?.sq;
    if (mox.classList.contains('on') !== on) {
      mox.classList.toggle('on', on);
      mox.innerHTML = on
        ? '<div class="moxhead">MOXIE<b>x1.0</b></div><u><b></b></u>'
        : '';
    }
    if (on) {
      const m = me.mx ?? MOXIE_MIN;
      const frac = (m - MOXIE_MIN) / (MOXIE_MAX - MOXIE_MIN);
      const lost = Math.max(0, (me.m ?? 0) - (me.h ?? 0));
      // what the meter is actually buying you right now, in lads-worth of fire
      const rate = (me.h ?? 0) + m * lost;
      mox.classList.toggle('hot', frac >= 0.66);
      const fill = mox.querySelector('u b');
      if (fill) fill.style.width = `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`;
      const num = mox.querySelector('.moxhead b');
      if (num) num.textContent = `x${rate.toFixed(1)}`;
    }
  }

  // The Lancer's hit streak. Pips rather than a bar: it is a count of rounds
  // that landed, and it is lost whole rather than drained, so it should read
  // like ammunition and not like a charge.
  const rail = $('#hullRail');
  if (rail) {
    const on = !!me?.mk;
    const key = on ? `${me.st}` : '';
    if (hudLast.rail !== `${on}|${key}`) {
      hudLast.rail = `${on}|${key}`;
      rail.classList.toggle('on', on);
      if (on) {
        const n = me.st || 0;
        const mult = 1 + Math.min(RAIL_MAX, n * RAIL_STEP);
        rail.classList.toggle('max', n >= RAIL_CAP);
        rail.innerHTML =
          `<div class="railhead">HIT STREAK<b>x${mult.toFixed(1)}</b></div><u>` +
          Array.from({ length: RAIL_CAP }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('') +
          '</u>';
      } else rail.innerHTML = '';
    }
  }

  // The Choir. Scrap in, bodies out — the meter, the wall it has paid for, and
  // the summoning bar that fills while she holds still.
  const choir = $('#hullChoir');
  if (choir) {
    const on = me?.chm > 0;
    if (choir.classList.contains('on') !== on) {
      choir.classList.toggle('on', on);
      choir.innerHTML = on
        ? '<div class="chhead">CHOIR<b>0</b></div><u><b></b><i></i></u>' +
          '<div class="chgolems"></div><span class="chstill"><b></b></span>' +
          `<div class="chspend">${CHOIR_SPEND.map(([n]) => `<em data-k="${n}">${n}</em>`).join('')}</div>`
        : '';
    }
    if (on) {
      const frac = Math.max(0, Math.min(1, me.ch2 / me.chm));
      choir.querySelector('u b').style.width = `${Math.round(frac * 100)}%`;
      choir.querySelector('u i').style.left = `${Math.round(CHOIR_GOLEM * 100)}%`;
      choir.querySelector('.chhead b').textContent = `${me.ch2}/${me.chm}`;
      const held = me.gl?.length ?? 0;
      const pips = choir.querySelector('.chgolems');
      if (pips.childElementCount !== CHOIR_GOLEMS || pips.dataset.n !== String(held)) {
        pips.dataset.n = String(held);
        pips.innerHTML = Array.from({ length: CHOIR_GOLEMS },
          (_, i) => `<s class="${i < held ? 'on' : ''}"></s>`).join('');
      }
      const channel = choir.querySelector('.chstill');
      channel.classList.toggle('requiem', me.cs === 2);
      channel.querySelector('b').style.width = `${Math.round((me.cp || 0) * 100)}%`;

      // what she can actually afford this second
      const spend = choir.querySelectorAll('.chspend em');
      CHOIR_SPEND.forEach(([, share], i) => {
        const el = spend[i];
        if (el) el.classList.toggle('on', me.ch2 >= share * me.chm);
      });
    }
  }

  // the rebuild bar ticks every frame, so it lives outside the cached redraw
  if (me?.cap) {
    const bar = $('#hullBay .rebuild');
    if (bar) {
      bar.classList.toggle('on', me.lo > 0);
      const fill = bar.firstElementChild || bar.firstChild;
      if (me.lo > 0 && fill) fill.style.width = `${Math.round((me.rb || 0) * 100)}%`;
    }
  }

  // The three live side-panel canvases are a second full render every frame —
  // portrait, radar sweep and stick. None of them need 60Hz to read correctly,
  // so on a slower tier they run at their own rate and the play field keeps
  // the budget.
  const tier = QUALITY[gfx.level];
  const hudHz = tier.hudHz;
  const nowMs = performance.now();
  const paintPanels = hudHz >= 60 || nowMs - (hudLast.panelAt || 0) >= 1000 / hudHz;
  if (paintPanels) hudLast.panelAt = nowMs;

  // On the bottom tier the sensor panels stop being live feeds entirely: they
  // are painted once as dead screens and then never touched again. The ship
  // portrait is the whole hull re-rendered with its glow every frame, and the
  // radar is a sweeping gradient over a full redraw — between them the side
  // panels can cost more than the play field.
  //
  // Jamming them is honest rather than a blank rectangle: the Rim is hostile
  // and the Covenant's ships are held together with scrap, so a pilot running
  // on nothing losing his sensors reads as the setting rather than as a
  // missing feature. The flight stick stays live — that one is your own hand
  // on the controls, not a sensor, and it is cheap.
  if (!tier.sensors) {
    const stamp = `${gfx.level}|${$('#shipCanvas').width}|${me ? 1 : 0}`;
    if (hudLast.jammed !== stamp) {
      hudLast.jammed = stamp;
      drawJammed($('#shipCanvas'), 'HULL FEED', 'sensors offline');
      drawJammed($('#radarCanvas'), 'SCAN JAMMED', 'low-power mode');
    }
  } else {
    hudLast.jammed = null;
      if (paintPanels) drawShipPortrait(me);
  }

  // ability + dash
  const ab = state.abilities?.[me?.ab] || null;
  const dead = !!me?.na;                    // Gutted Reactor — the core is gone
  const totem = me?.ab === 'requiem' && me.shrine && !dead;
  setText('#abName', totem ? 'HEALING TOTEM' : ab ? ab.name.toUpperCase() : 'ABILITY');
  setText('#abDesc', dead
    ? 'CORE STRIPPED — the reactor was gutted for rate of fire. No charge will ever fire again.'
    : me?.snp > 0.17 ? 'Hold it. Let go now and nothing is spent.'
    : me?.snr ? 'THE SNAP IS READY · hold Q for 1.5s. Half of them turn to dust, and so does your suit. Tap for Solar Salvo.'
    : me?.markT ? `${me.markT.toFixed(1)}s left · Shoot the gold targets for +50% damage. Kills spread the mark.`
    : totem ? `Tap Q for 20% Choir. Heals 1 hull every 4s nearby. ${HUD_MECHANICS.totemHp} HP, lasts 45s. Hold with full Choir to make a charge.`
      : (ab ? ab.desc : ''));
  // A held ability has no charges to count, so the tracker shows the thing that
  // actually limits it instead: the condition of the three panels. Leaving the
  // charge diamonds up for a Bulwark implied a resource it does not have and
  // cannot buy.
  const heldKey = me?.ac ? `h${me.ac.join(',')}|${(me.ad || []).join(',')}|${me.ar}` : '';
  const chargeKey = me && `${me.ch}/${me.chMax}/${me.na}${heldKey}`;
  if (me && hudLast.charges !== chargeKey) {
    hudLast.charges = chargeKey;
    const box = $('#abCharges');
    box.classList.toggle('held', !!me.ac);
    if (me.ac && !dead) {
      box.innerHTML =
        `<span class="heldtag ${me.ar ? 'live' : ''}">${me.ar ? 'RAISED' : 'HOLD Q'}</span>` +
        me.ac.map((c, i) => {
          const frac = Math.max(0, Math.min(100, c));
          const broken = (me.ad || [])[i];
          return `<u class="${broken ? 'broken' : ''}"><b style="width:${frac}%;` +
            `background:hsl(${8 + 190 * (frac / 100)} 100% 60%)"></b></u>`;
        }).join('');
    } else {
      box.innerHTML = Array.from({ length: me.chMax ?? 3 },
        (_, i) => `<i class="${dead ? 'dead' : i < me.ch ? 'on' : ''}"></i>`).join('');
    }
  }
  $('#abName').classList.toggle('stripped', dead);
  $('#abDesc').classList.toggle('stripped', dead);
  // contract
  const slot = $('#hudContract');
  if (hudLast.ct !== JSON.stringify(s.ct)) {
    hudLast.ct = JSON.stringify(s.ct);
    slot.classList.toggle('live', !!s.ct && !s.ct.f);
    slot.classList.toggle('failed', !!s.ct?.f);
    slot.classList.toggle('fulfilled', !!s.ct?.done);
    slot.innerHTML = s.ct
      ? `<h4>CONTRACT</h4><div class="cname">${s.ct.n}</div>
         <div class="cprog">${s.ct.p}</div>
         <div class="cscope">${s.ct.done || s.ct.f ? 'RESULT HELD UNTIL STARBASE' :
           s.ct.s === 'sector' ? 'OBJECTIVE: THIS SECTOR' : 'OBJECTIVE: UNTIL THE NEXT BOSS'}</div>
         <div class="cmod">${s.ct.mod}</div>`
      : '<h4>CONTRACT</h4><div class="empty">NONE SIGNED</div>';
  }

  renderCrewBoard(s);
  if (paintPanels) {
    if (tier.sensors) drawRadar(s, me);
    drawFlightStick(me);
  }

  // sector chart, redrawn only when the position moves
  if (hudLast.map !== `${s.lv}`) { hudLast.map = `${s.lv}`; drawSectorChart(s.lv); }
}

function renderRefits() {
  const list = state.refits || [];
  setText('#refitCount', list.length);
  const counts = new Map();
  for (const u of list) {
    const k = `${u.name}|${u.rarity}`;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  $('#hudRefits').innerHTML = counts.size
    ? [...counts].map(([k, n]) => {
      const [name, rarity] = k.split('|');
      const desc = rarity === 'curse' ? list.find(item => item.name === name)?.desc : '';
      return `<span class="r-${rarity}"${desc ? ` title="${desc}"` : ''}>${name}${n > 1 ? ` <b>×${n}</b>` : ''}</span>`;
    }).join('')
    : '<span class="none">NOTHING FITTED YET</span>';
}

// ---------------------------------------------------------------------------
// Screens: starbase
// ---------------------------------------------------------------------------
function buy(id) { send({ t: 'buy', id }); }

function acceptContract(id) { send({ t: 'contract', id }); }

function renderStarbase() {
  const sb = state.sb;
  if (!sb) return;
  const locked = !!sb.locked;
  $('#screen-starbase').classList.toggle('turnlocked', locked);
  $('#sbCores').textContent = sb.cores.toLocaleString();
  $('#sbMedals').textContent = sb.medals;
  $('#sbLives').textContent = sb.lives;
  $('#sbWings').textContent = `${sb.wingmen ?? 0}/${sb.maxWingmen ?? 2}`;
  $('#sbCharges').textContent = `${sb.charges ?? 0}/${sb.maxCharges ?? 3}`;

  $('#sbStock').innerHTML = sb.stock.length ? sb.stock.map(o => {
    const poor = sb.cores < o.cost;
    return `<div class="ucard buyable ${o.team ? 'team' : ''} ${o.rarity === 'contraband' ? 'contraband' : ''} ${poor ? 'poor' : ''}" data-buy="up:${o.id}">
      <span class="rar r-${o.rarity}">${o.rarity.toUpperCase()}${o.team ? ' · CREW' : ''}${o.risk ? ' · RISK' : ''}</span>
      <b>${o.name}</b><p>${o.desc}</p>
      <span class="price">${o.cost === 0 ? 'FREE' : '◆ ' + o.cost}</span>
    </div>`;
  }).join('') : '<p class="hint">Shelves cleared. Nothing left but the house wine.</p>';

  // a Starcoin position settling is the first thing the crew should see
  const po = $('#sbPayout');
  po.classList.toggle('on', !!sb.payout);
  po.classList.toggle('down', !!sb.payout && sb.payout.paid < sb.payout.staked);
  po.innerHTML = sb.payout
    ? `<b>STARCOIN CASHED OUT</b>
       <span>◆ ${sb.payout.staked.toLocaleString()} staked
       · <i>×${sb.payout.mult.toFixed(2)}</i>
       · <u>◆ ${sb.payout.paid.toLocaleString()} returned</u></span>`
    : '';

  // the reroll restocks the shelves, so it sits on their heading
  const rr = $('#btnReroll');
  if (sb.reroll) {
    const poor = sb.cores < sb.reroll.cost;
    rr.textContent = sb.reroll.free ? 'REROLL · FREE' : `REROLL ◆ ${sb.reroll.cost}`;
    rr.classList.toggle('poor', poor && !sb.reroll.free);
  }

  $('#sbServices').innerHTML = sb.services.map(sv => {
    const poor = sb.cores < sv.cost;
    return `<div class="ucard svc ${sv.disabled ? 'sold' : ''} ${poor ? 'poor' : ''}" data-buy="svc:${sv.id}">
      <b>${sv.name}</b>${sv.desc ? `<p>${sv.desc}</p>` : ''}
      ${sv.note ? `<p class="note">${sv.note}</p>` : ''}
      <span class="price">◆ ${sv.cost}</span>
    </div>`;
  }).join('');

  // contract board — one crew job at a time
  const board = $('#sbContracts');
  if (sb.contract) {
    $('#sbContractHead').textContent = sb.contract.done ? 'CONTRACT PAID' : 'ACTIVE CONTRACT';
    board.innerHTML = `<div class="ucard contract active ${sb.contract.done ? 'curse' : ''} ${sb.contract.f ? 'failed' : ''}">
      <span class="rar">${sb.contract.done ? 'CURSE ACCEPTED' : sb.contract.s === 'sector' ? 'THIS SECTOR' : 'UNTIL THE NEXT BOSS'}</span>
      <b>${sb.contract.n}</b>
      <p class="prog">${sb.contract.p}</p>
      <p class="note">${sb.contract.done ? 'PERMANENT' : sb.contract.n === 'Regicide' ? 'FINAL SECTOR' : 'NEXT 5 SECTORS'} · ${sb.contract.mod}</p>
    </div>`;
  } else if (sb.contractOffers?.length) {
    $('#sbContractHead').textContent = 'CONTRACT BOARD';
    board.innerHTML = sb.contractOffers.map(c => `
      <div class="ucard contract ${c.curse ? 'curse' : ''} ${c.disabled ? 'chosen' : ''}" data-contract="${c.id}">
        <span class="rar">${c.curse ? 'CURSE · PAID NOW' : c.scope === 'sector' ? 'THIS SECTOR' : 'UNTIL THE NEXT BOSS'}</span>
        <b>${c.name}</b><p>${c.desc}</p>
        <p class="note">${c.curse ? 'PERMANENT' : c.id === 'regicide' ? 'FINAL SECTOR' : 'NEXT 5 SECTORS'} · ${c.modifier}</p>
        <span class="price gold">${c.reward}</span>
      </div>`).join('');
  } else {
    $('#sbContractHead').textContent = 'CONTRACT BOARD';
    board.innerHTML = '<p class="hint">The board is empty. Come back after the next job.</p>';
  }

  $$('#sbStock [data-buy], #sbServices [data-buy], #btnReroll').forEach(el =>
    el.onclick = () => { if (!locked) buy(el.dataset.buy); });
  $$('#sbContracts [data-contract]').forEach(el =>
    el.onclick = () => { if (!locked && !el.classList.contains('chosen')) acceptContract(el.dataset.contract); });

  const me = (state.latest?.ps || []).find(p => p.i === state.id);
  $('#sbHint').textContent = sb.bought.length
    ? `Fitted this stop: ${sb.bought.map(b => b.name).join(', ')}`
    : 'Shore leave. Your wallet and shelves are yours; everyone may shop at once.';
  $('#btnUndock').textContent = sb.ready ? 'STANDING BY…' : 'UNDOCK';
  $('#btnUndock').disabled = locked || !!sb.ready;
  $('#btnUndock').classList.toggle('primary', !locked && !sb.ready);
  renderSbCrew();
  if (me) $('#sbHint').title = `Hull ${sb.hull}/${sb.maxHull}`;
}

function renderSbCrew() {
  const ps = state.latest?.ps || [];
  $('#sbCrew').innerHTML = ps.map(p =>
    `<span style="border-color:${COLORS[p.c]}55;color:${p.rd ? COLORS[p.c] : '#7d90a8'}">
      ${p.n} ${p.rd ? '✓ undocked' : '…shopping'}</span>`).join('');
}

// ---------------------------------------------------------------------------
// Screens: end
// ---------------------------------------------------------------------------
function renderEnd(st) {
  if (!st) return;
  const raceWon = st.race?.won;
  $('#endTitle').textContent = st.race
    ? (raceWon ? 'THRONE CLAIMED' : 'RIVAL CLAIMED THE THRONE')
    : st.won ? 'COVENANT FULFILLED' : 'ALL HANDS LOST';
  $('#endTitle').classList.toggle('won', st.race ? !!raceWon : !!st.won);
  $('#endStats').innerHTML = `
    <div class="endrow"><span class="bigline">SECTOR ${st.level} · SCORE ${st.score.toLocaleString()} · ★ ${st.medals ?? 0} MEDAL${st.medals === 1 ? '' : 'S'} EARNED${st.contracts ? ` · ${st.contracts} CONTRACT${st.contracts === 1 ? '' : 'S'} FULFILLED` : ''}</span></div>
    ${st.race ? `<div class="endrow"><span class="bigline">RIVAL SECTOR ${st.race.rivalLevel} · RIVAL SCORE ${st.race.rivalScore.toLocaleString()}</span></div>` : ''}
    ${st.players.map(p => `
      <div class="endrow">
        <i class="dot" style="color:${COLORS[p.colorIdx]}"></i>
        <span class="nm">${p.name}</span>
        <span class="st">${shipName(p.ship)} · ${p.kills} kills · ${p.score.toLocaleString()} pts</span>
        <span class="ups">${p.upgrades.map(u => u.name).join(' · ') || 'no upgrades drafted'}</span>
      </div>`).join('')}`;
  $('#btnAgain').disabled = state.id !== state.host;
}

// ---------------------------------------------------------------------------
// Audio wiring
// ---------------------------------------------------------------------------
let npTimer = null;
audio.onTrack = (title, kind) => {
  const el = $('#nowplaying');
  $('#npTitle').textContent = title;
  el.classList.toggle('boss', kind === 'boss');
  el.classList.add('show');
  clearTimeout(npTimer);
  npTimer = setTimeout(() => el.classList.remove('show'), 8000);
};

// artwork dropped into "misc media" — the bar gets its own backdrop
fetch('/api/media')
  .then(r => r.json())
  .then(m => {
    if (m.starbase) {
      document.documentElement.style.setProperty('--sb-art', `url("${m.starbase}")`);
      $('#screen-starbase').classList.add('hasart');
    }
  })
  .catch(() => {});

audio.load().then(t => {
  const n = (t.game || []).length;
  const msg = t.menu || n
    ? `${n} sector track${n === 1 ? '' : 's'} loaded`
    : 'no music found in the music/ folder';
  setText('#audioHint', msg);
  setText('#setAudioHint', msg);
});

// browsers refuse to play audio until the user interacts with the page
function unlockAudio() {
  audio.unlock();
  if (!state.room || state.phase === 'lobby') audio.menu();
  removeEventListener('pointerdown', unlockAudio);
  removeEventListener('keydown', unlockAudio);
}
addEventListener('pointerdown', unlockAudio);
addEventListener('keydown', unlockAudio);

// ---------------------------------------------------------------------------
// Settings.
//
// The Settings tab and the little in-flight bar are two views of one model, so
// a slider moved in either place moves in both. Everything routes through
// `syncSettings()` rather than each control updating its opposite number,
// which is how those pairs drift apart.
// ---------------------------------------------------------------------------
const opts = {
  bar: load('opt.bar', '0') === '1',      // audio bar pinned visible in flight
  fps: load('opt.fps', '0') === '1',      // performance readout pinned visible
  mouse: load('opt.mouse', '0') === '1',  // fly toward the cursor
  // less shaking and flashing; follows the system setting until it is changed
  calm: load('opt.calm', matchMedia('(prefers-reduced-motion: reduce)').matches ? '1' : '0') === '1',
};

const optBoxes = $$('input[data-opt]');

function setOpt(k, v) {
  opts[k] = !!v;
  if (k === 'mouse') aim.x = null;
  store(`opt.${k}`, v ? '1' : '0');
  syncSettings();
}

const musicSliders = ['#musicVol', '#setMusic', '#menuMusic'];
const sfxSliders = ['#sfxVol', '#setSfx', '#menuSfx'];

/** Push the live state out to every control that shows it. */
function syncSettings() {
  const mv = Math.round(audio.music.vol * 100);
  const sv = Math.round(audio.sfx.vol * 100);
  for (const sel of musicSliders) { const el = $(sel); if (el) el.value = mv; }
  for (const sel of sfxSliders) { const el = $(sel); if (el) el.value = sv; }
  setText('#setMusicVal', mv);
  setText('#setSfxVal', sv);

  const muted = premute !== null;
  for (const sel of ['#btnMute', '#setMute']) {
    const b = $(sel);
    if (!b) continue;
    b.textContent = muted ? 'UNMUTE' : 'MUTE';
    b.classList.toggle('on', muted);
  }

  $('#audiobar')?.classList.toggle('on', opts.bar);
  $('#netstat')?.classList.toggle('on', opts.fps);
  $('#app').classList.toggle('mousefly', opts.mouse);
  $('#app').classList.toggle('calm', opts.calm);
  renderer.calm = opts.calm;
  for (const el of optBoxes) el.checked = opts[el.dataset.opt];
  renderQualityPick();
}

for (const sel of musicSliders) {
  const el = $(sel);
  if (el) el.oninput = () => { audio.music.setVolume(el.value / 100); syncSettings(); };
}
for (const sel of sfxSliders) {
  const el = $(sel);
  if (el) el.oninput = () => { audio.sfx.setVolume(el.value / 100); audio.play('click'); syncSettings(); };
}

let premute = null;
function toggleMute() {
  if (premute === null) {
    premute = [audio.music.vol, audio.sfx.vol];
    audio.music.setVolume(0); audio.sfx.setVolume(0);
    toast('Audio muted');
  } else {
    audio.music.setVolume(premute[0]); audio.sfx.setVolume(premute[1]);
    premute = null;
    toast('Audio on');
  }
  syncSettings();
}
$('#btnMute').onclick = toggleMute;
$('#setMute')?.addEventListener('click', toggleMute);
for (const el of optBoxes) el.addEventListener('change', () => setOpt(el.dataset.opt, el.checked));

// one pass at boot so the saved choices are actually in force
syncSettings();

// a click on anything button-ish gets a blip
document.addEventListener('click', e => {
  if (e.target.closest('.btn, .tab, .card')) audio.play('click');
}, true);

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
$('#nameInput').value = load('name', '');
$('#nameInput').oninput = () => { store('name', $('#nameInput').value); sendHello(); };

$$('.tab').forEach(t => t.onclick = () => {
  $$('.tab').forEach(x => x.classList.remove('active'));
  $$('.tabpage').forEach(x => x.classList.remove('active'));
  t.classList.add('active');
  $(`#tab-${t.dataset.tab}`).classList.add('active');
});

$('#btnCreate').onclick = () => { sendHello(); send({ t: 'create' }); };
$('#btnJoin').onclick = () => {
  const code = $('#codeInput').value.trim().toUpperCase();
  if (code.length !== 4) return toast('Enter a 4-letter crew code.');
  sendHello(); send({ t: 'join', code });
};
$('#codeInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('#btnJoin').click(); });

$('#btnCopy').onclick = async () => {
  try { await navigator.clipboard.writeText(state.room); toast('Code copied.'); }
  catch { toast(`Code: ${state.room}`); }
};
function leaveCrew() {
  send({ t: 'leave' });
  setCrewCode('');
  $('#codeInput').value = '';
  clearCrew();
  audio.menu();
}
$('#btnLeave').onclick = leaveCrew;
// Wiping progress is destructive and unrecoverable, so it takes two clicks.
let wipeArmed = null;
$('#btnWipe').onclick = () => {
  const b = $('#btnWipe');
  if (wipeArmed) {
    clearTimeout(wipeArmed); wipeArmed = null;
    b.classList.remove('armed');
    b.textContent = 'RESET PROGRESS';
    setText('#wipeHint', 'Clears every medal, unlock and ship saved in this browser — start fresh.');
    send({ t: 'wipe' });
    audio.play('click');
    return;
  }
  b.classList.add('armed');
  b.textContent = 'CLICK AGAIN TO WIPE';
  setText('#wipeHint', 'This cannot be undone. Every medal, unlock and ship goes back to zero.');
  wipeArmed = setTimeout(() => {
    wipeArmed = null;
    b.classList.remove('armed');
    b.textContent = 'RESET PROGRESS';
    setText('#wipeHint', 'Clears every medal, unlock and ship saved in this browser — start fresh.');
  }, 4000);
};

$('#btnStart').onclick = () => send({ t: 'start' });
$('#diffPick').onclick = e => {
  const b = e.target.closest?.('[data-diff]');
  if (!b || b.disabled || state.id !== state.host) return;
  send({ t: 'difficulty', v: b.dataset.diff });
  audio.play('click');
};
$('#coopPick').onclick = e => {
  const b = e.target.closest?.('[data-mode]');
  if (!b || b.disabled || state.id !== state.host) return;
  send({ t: 'mode', v: b.dataset.mode });
  audio.play('click');
};
$('#btnUndock').onclick = () => {
  if (!state.sb?.locked && !state.sb?.ready) send({ t: 'sbready', v: true });
};
$('#btnAgain').onclick = () => send({ t: 'start' });
$('#btnEndLobby').onclick = () => { send({ t: 'toLobby' }); showScreen('screen-lobby'); };

connect();
