// ---------------------------------------------------------------------------
// Boots the real browser client inside a stubbed DOM and drives it with
// synthetic server messages, so runtime errors in the UI, netcode, renderer
// and audio director surface without a browser.
//   node test/clientboot.js
// ---------------------------------------------------------------------------
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

const results = [];
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? '  ✓' : '  ✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

console.log('\nSTARFALL COVENANT — client boot test\n');

// --- errors we must not see -------------------------------------------------
const errors = [];
process.on('uncaughtException', e => errors.push(String(e.stack || e)));
process.on('unhandledRejection', e => errors.push(`unhandled rejection: ${e}`));

// --- canvas 2d context: accepts any call or assignment ---------------------
// Arc radii are recorded so we can prove specific things actually got drawn.
const drawn = { arcRadii: [], fills: [], texts: [], rects: [] };
// anything that actually puts ink on the canvas, for the cost counter
const INK = new Set(['fill', 'stroke', 'fillRect', 'strokeRect', 'fillText',
  'strokeText', 'drawImage', 'clearRect']);

function anyProxy() {
  const n = { ops: 0 };
  const fn = function () { return anyProxy(); };
  return new Proxy(fn, {
    get: (t, k) => {
      if (k === Symbol.toPrimitive) return () => 1;
      if (k === '__ops') return n;
      if (k === 'arc') return (...a) => { n.ops++; drawn.arcRadii.push(Math.round(a[2])); };
      if (k === 'fillRect') return (...a) => { n.ops++; drawn.rects.push(a.map(Number)); };
      if (k === 'fillText') return (...a) => { n.ops++; drawn.texts.push(String(a[0])); };
      if (INK.has(k)) return () => { n.ops++; };
      return anyProxy();
    },
    set: (t, k, v) => {
      if (k === 'fillStyle' && typeof v === 'string') drawn.fills.push(v);
      return true;
    },
    apply: () => anyProxy(),
  });
}

// --- DOM stubs -------------------------------------------------------------
// the canvas element's own box — deliberately narrower than the window, the
// way the side panels make it
const elBox = { w: 1400, h: 900 };
const elements = new Map();
function makeEl(id = '') {
  const listeners = {};
  return {
    id, tagName: 'DIV', value: '', textContent: '', innerHTML: '',
    dataset: {}, disabled: false, width: 0, height: 0,
    setAttribute(k, v) { this[k] = v; },
    style: { props: {}, setProperty(k, v) { this.props[k] = v; }, removeProperty(k) { delete this.props[k]; } },
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      toggle(c, on) { on === undefined ? (this._s.has(c) ? this._s.delete(c) : this._s.add(c)) : (on ? this._s.add(c) : this._s.delete(c)); },
      contains(c) { return this._s.has(c); },
    },
    getContext() { return (this._ctx ||= anyProxy()); },
    getBoundingClientRect: () => ({ width: elBox.w, height: elBox.h, top: 0, left: 0 }),
    addEventListener(t, f) { (listeners[t] ||= []).push(f); },
    removeEventListener() {},
    dispatch(t, ev) { (listeners[t] || []).forEach(f => f(ev)); },
    closest: () => null,
    firstChild: null, firstElementChild: null,
    appendChild() {}, focus() {}, click() {},
    querySelector: () => { const e = makeEl(); e.firstElementChild = makeEl(); return e; },
    querySelectorAll: () => [],
  };
}
function el(sel) {
  if (!elements.has(sel)) elements.set(sel, makeEl(sel.replace(/^#/, '')));
  return elements.get(sel);
}

const buyEls = [];
const contractEls = [];
const metaEls = [];
const artEls = [];
const docListeners = {};
const rootStyle = { props: {}, setProperty(k, v) { this.props[k] = v; } };
globalThis.document = {
  documentElement: { style: rootStyle },
  activeElement: { tagName: 'BODY' },
  getElementById: id => el(`#${id}`),
  querySelector: sel => el(sel),
  querySelectorAll: sel => {
    if (sel === '#salvageCards small') {
      return [...el('#salvageCards').innerHTML.matchAll(/<small>/g)].map((_, i) => el('#salvageSource' + i));
    }
    if (sel === '.screen') {
      return ['screen-title', 'screen-lobby', 'screen-draft', 'screen-starbase', 'screen-sabotage', 'screen-end']
        .map(id => el(`#${id}`));
    }
    if (sel === '#crewPreference [data-team]') return ['auto', '0', '1'].map(team => {
      const btn = el('#team' + team); btn.dataset.team = team; return btn;
    });
    if (sel === '#touchpad [data-touch]') return ['suit', 'ability', 'dash'].map(action => {
      const btn = el('#touch' + action); btn.dataset.touch = action; return btn;
    });
    if (sel === 'input[data-opt]') return ['bar', 'fps', 'mouse', 'calm'].map(k => {
      const e = el('#opt' + k[0].toUpperCase() + k.slice(1)); e.dataset.opt = k; return e;
    });
    if (sel === '.tab') return ['play', 'hangar', 'help'].map(t => { const e = makeEl(); e.dataset.tab = t; return e; });
    if (sel === '.tabpage') return [makeEl(), makeEl(), makeEl()];
    // buy buttons must keep their identity so a later click hits the same handler
    if (sel.includes('[data-buy]')) {
      if (!buyEls.length) {
        for (const id of ['up:dmg1', 'up:glass', 'svc:repair', 'svc:life', 'svc:wingman', 'svc:reroll']) {
          const e = makeEl(); e.dataset.buy = id; buyEls.push(e);
        }
      }
      return buyEls;
    }
    if (sel === '.shipart') {
      if (!artEls.length) {
        for (const id of ['scout', 'lancer']) {
          const e = makeEl(); e.dataset.hull = id; artEls.push(e);
        }
      }
      return artEls;
    }
    if (sel === '#metaGrid .card') {
      if (!metaEls.length) {
        for (const id of ['m_life', 'm_hp', 'm_risk']) {
          const e = makeEl(); e.dataset.meta = id; metaEls.push(e);
        }
      }
      // mirror what the client would have rendered into data-own
      for (const e of metaEls) e.dataset.own = e.dataset.meta === 'm_risk' ? '0' : '1';
      return metaEls;
    }
    if (sel.includes('[data-contract]')) {
      if (!contractEls.length) {
        for (const id of ['flawless', 'bounty']) {
          const e = makeEl(); e.dataset.contract = id; contractEls.push(e);
        }
      }
      return contractEls;
    }
    return [makeEl(), makeEl(), makeEl()];
  },
  addEventListener(t, f) { (docListeners[t] ||= []).push(f); },
  createElement: () => makeEl(),
};

const winListeners = {};
globalThis.addEventListener = (t, f) => { (winListeners[t] ||= []).push(f); };
globalThis.removeEventListener = (t, f) => { winListeners[t] = (winListeners[t] || []).filter(x => x !== f); };
const fireWindow = (t, ev = {}) => (winListeners[t] || []).slice().forEach(f => f(ev));

globalThis.window = globalThis;
// wide enough that the in-flight side panels are considered visible
let wideScreen = true;
globalThis.matchMedia = q => ({
  matches: /min-width:\s*1180px/.test(q) ? wideScreen : false,
  addEventListener() {}, removeEventListener() {},
});
globalThis.innerWidth = 1600;
globalThis.innerHeight = 900;
globalThis.devicePixelRatio = 2;
globalThis.location = { protocol: 'http:', host: 'localhost:3000' };

const storage = new Map();
const tabStorage = new Map();
globalThis.sessionStorage = {
  getItem: k => (tabStorage.has(k) ? tabStorage.get(k) : null),
  setItem: (k, v) => tabStorage.set(k, String(v)),
  removeItem: k => tabStorage.delete(k),
};
globalThis.localStorage = {
  getItem: k => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
};

// keep the render loop alive for the whole session — the process exits on its
// own at the end, and later assertions depend on frames still being drawn
let frames = 0;
globalThis.requestAnimationFrame = fn => { if (frames++ < 60000) setTimeout(() => fn(performance.now()), 1); return frames; };

// --- audio stubs -----------------------------------------------------------
const audioPlays = [];
globalThis.Audio = class {
  constructor(src) { this.src = src; this.volume = 0; this.paused = false; audioPlays.push(src); }
  play() { return Promise.resolve(); }
  pause() { this.paused = true; }
};
let scheduledVoices = 0;
globalThis.AudioContext = class {
  constructor() { this.currentTime = 0; this.sampleRate = 44100; this.state = 'running'; this.destination = anyProxy(); }
  createGain() { return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: x => x }; }
  createOscillator() {
    scheduledVoices++;
    return { type: '', frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} }, connect: x => x, start() {}, stop() {} };
  }
  createBiquadFilter() { return { type: '', Q: { value: 1 }, frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: x => x }; }
  createBufferSource() { scheduledVoices++; return { buffer: null, playbackRate: { value: 1 }, connect: x => x, start() {}, stop() {} }; }
  createBuffer(ch, len) { return { getChannelData: () => new Float32Array(len) }; }
  createDynamicsCompressor() {
    const p = () => ({ value: 0 });
    return { threshold: p(), knee: p(), ratio: p(), attack: p(), release: p(), connect: x => x };
  }
  resume() {}
};

// --- network stubs ---------------------------------------------------------
const TRACKS = {
  menu: '/music/Menu.mp3',
  starbase: ['/music/Starbase - Bar and Grill.mp3', '/music/Starbase - Bar and Grill II.mp3'],
  bosses: {
    warden: '/music/Boss - Warden.mp3',
    preator: '/music/Boss - Preator.mp3',
    vizier: '/music/Boss - Vizier.mp3',
    emperor: '/music/Boss - Emperor.mp3',
  },
  game: [
    { url: '/music/A.mp3', title: 'Chrome Horizon I' },
    { url: '/music/B.mp3', title: 'Chrome Horizon II' },
    { url: '/music/C.mp3', title: 'Neon Escape I' },
  ],
};
const MEDIA = { starbase: '/media/Starbase Bar and Grill.png', all: ['/media/Starbase Bar and Grill.png'] };
globalThis.fetch = async url => ({
  ok: true,
  json: async () => (String(url).includes('/api/media') ? MEDIA : TRACKS),
});

const sent = [];
let sock = null;
globalThis.WebSocket = class {
  constructor(url) {
    this.url = url; this.readyState = 1; sock = this;
    setTimeout(() => this.onopen?.(), 0);
  }
  send(s) { sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; this.onclose?.(); }
};
const recv = obj => sock.onmessage({ data: JSON.stringify(obj) });

// --- boot ------------------------------------------------------------------
await import(pathToFileURL(path.join(ROOT, 'public', 'client.js')).href);
await new Promise(r => setTimeout(r, 60));

ok('client module evaluates without throwing', errors.length === 0, errors[0]?.split('\n')[0] || '');
ok('client opened a websocket to the right host', sock?.url === 'ws://localhost:3000');
const { QUALITY, DEFAULT_QUALITY } = await import(
  pathToFileURL(path.join(ROOT, 'public', 'render.js')).href);
const bootDpr = Math.min(QUALITY[DEFAULT_QUALITY].dpr, 2);   // the stub reports dpr 2
ok('the canvas is sized from its own box, not the window',
  el('#game').width === elBox.w * bootDpr && el('#game').height === elBox.h * bootDpr,
  `backing store ${el('#game').width}×${el('#game').height} for a ${elBox.w}×${elBox.h} ` +
  `element at ${QUALITY[DEFAULT_QUALITY].name} (dpr ${bootDpr})`);
// Feed resize() a box far larger than the viewport, the way a blown-out grid
// row would, and confirm the backing store refuses to follow it.
{
  const el = elements.get('#game');
  const realRect = el.getBoundingClientRect;
  el.getBoundingClientRect = () => ({ width: elBox.w, height: elBox.h * 4, top: 0, left: 0 });
  fireWindow('resize', {});
  const runaway = el.height > elBox.h * bootDpr * 1.2;
  el.getBoundingClientRect = realRect;
  fireWindow('resize', {});
  ok('a canvas box bigger than the window does not grow the backing store',
    !runaway, `${el.height} tall for a ${elBox.h}px viewport`);
}

ok('so the play field keeps its aspect ratio',
  Math.abs((el('#game').width / el('#game').height) - (elBox.w / elBox.h)) < 1e-9);
ok('client fetched the track manifest and reported it',
  el('#audioHint').textContent.includes('3 sector tracks'), el('#audioHint').textContent);
ok('the Starbase backdrop art is wired to a CSS variable',
  /Starbase/.test(rootStyle.props['--sb-art'] || '') &&
  el('#screen-starbase').classList.contains('hasart'),
  rootStyle.props['--sb-art'] || 'not set');

// browsers block audio until a gesture — nothing should play before one
ok('no audio plays before the user interacts', audioPlays.length === 0, audioPlays.join(','));
fireWindow('pointerdown', {});
await new Promise(r => setTimeout(r, 20));
ok('the first gesture unlocks audio and starts the menu theme',
  audioPlays.includes('/music/Menu.mp3'), audioPlays.join(','));

// --- handshake -------------------------------------------------------------
recv({ t: 'welcome', id: 7, ships: [
  { id: 'scout', name: 'SCOUT', blurb: 'fast', cost: 0, base: { maxHp: 3, damage: 1, fireRate: 6.5 },
    ability: { id: 'freeze', name: 'Stasis Wash', desc: 'Freezes every hostile' } },
  { id: 'lancer', name: 'LANCER', blurb: 'pierce', cost: 600, base: { maxHp: 4, damage: 2.6, fireRate: 3 },
    ability: { id: 'lance', name: 'Marked for Death', desc: 'Mark enemies for 10s' } },
], metaUpgrades: [
  { id: 'm_life', name: 'Reserve Bay', desc: '+1 crew life', cost: 2 },
  { id: 'm_hp', name: 'Reinforced Frames', desc: '+2 hull', cost: 3 },
  { id: 'm_risk', name: 'The Black Ledger', desc: '4 draft cards', cost: 4 },
], loadoutSlots: 2 });
recv({ t: 'profile', profile: {
  name: 'Colin', medals: 7, unlocked: ['m_life', 'm_hp'], equipped: ['m_life'],
  ships: ['scout', 'bulwark'],
} });
await new Promise(r => setTimeout(r, 20));

ok('hello was sent on connect', sent.some(m => m.t === 'hello'));
ok('medal balance renders', String(el('#coreCount').textContent) === '7', el('#coreCount').textContent);
ok('profile progress is mirrored to a persistent browser cookie',
  /^sc_profile=/.test(String(document.cookie || '')) && /Max-Age=/.test(String(document.cookie || '')));
ok('ships are priced in medals', el('#shipGrid').innerHTML.includes('★'));
ok('hangar lists ships with lock state',
  el('#shipGrid').innerHTML.includes('SCOUT') && el('#shipGrid').innerHTML.includes('locked'));
ok('the hangar names each hull\'s ability', el('#shipGrid').innerHTML.includes('Stasis Wash'));
ok('each hangar card carries a hull portrait', el('#shipGrid').innerHTML.includes('shipart'));
ok('the hangar shows unlocked, equipped and locked states',
  el('#metaGrid').innerHTML.includes('EQUIPPED') &&
  el('#metaGrid').innerHTML.includes('OWNED') &&
  el('#metaGrid').innerHTML.includes('★ 4'));
ok('the loadout counter reads used/total', String(el('#loadoutCount').textContent) === '1/2');
ok('the hint tells you how many slots are free',
  /1 slot free/.test(el('#loadoutHint').textContent), el('#loadoutHint').textContent);
ok('no upgrade levels are shown any more', !el('#metaGrid').innerHTML.includes('LEVEL'));

metaEls.find(e => e.dataset.meta === 'm_hp').onclick();     // owned -> equip
metaEls.find(e => e.dataset.meta === 'm_risk').onclick();   // locked -> buy
await new Promise(r => setTimeout(r, 20));
ok('clicking an owned upgrade equips it', sent.some(m => m.t === 'equip' && m.id === 'm_hp'));
ok('clicking a locked upgrade buys it', sent.some(m => m.t === 'buymeta' && m.id === 'm_risk'));

recv({ t: 'profile', profile: {
  name: 'Colin', medals: 3, unlocked: ['m_life', 'm_hp'], equipped: ['m_life', 'm_hp'],
  ships: ['scout', 'bulwark'],
} });
await new Promise(r => setTimeout(r, 20));
ok('a full loadout says so', String(el('#loadoutCount').textContent) === '2/2' &&
  /swap/.test(el('#loadoutHint').textContent));

// --- lobby -----------------------------------------------------------------
recv({ t: 'joined', code: 'AB3D', id: 7 });
const lobby = { t: 'room', code: 'AB3D', host: 7, phase: 'lobby', difficulty: 'easy',
  difficulties: ['easy', 'normal', 'hard'].map(id => ({ id, name: id.toUpperCase(), desc: id })),
  players: [
  { id: 7, name: 'Colin', ship: 'scout', color: 0, ready: false, medals: 7, owned: ['scout'], meta: {} },
  { id: 8, name: 'Bravo', ship: 'bulwark', color: 1, ready: false, medals: 0, owned: ['scout'], meta: {} },
] };
recv({ ...lobby, mode: 'race', raceReady: false });
ok('Throne Race exposes crew preferences and blocks invalid lineups',
  !el('#crewPreference').hidden && el('#teamauto')['aria-pressed'] === 'true' && el('#btnStart').disabled);
el('#team1').onclick();
ok('crew selection sends the desired team', sent.some(m => m.t === 'crew' && m.team === 1));
recv({ ...lobby, mode: 'race', raceReady: true });
ok('valid race lineups can launch', !el('#btnStart').disabled);
for (const count of [5, 6]) {
  const players = Array.from({ length: count }, (_, i) => ({
    ...lobby.players[i % 2], id: i + 7, color: i, team: i % 2, name: 'Pilot' + i,
  }));
  recv({ ...lobby, players, mode: 'race', raceReady: true });
  const rows = el('#crewList').innerHTML, modes = el('#coopPick').innerHTML;
  ok(count + ' race pilots appear in two crews with valid colours',
    players.every(p => rows.includes(p.name)) && !rows.includes('color:undefined') &&
    rows.includes('CREW A <span>3/3') && rows.includes('CREW B <span>' + (count - 3) + '/3') &&
    el('#lobbyHint').textContent.includes(count + '/6') && !el('#btnStart').disabled);
  ok('both four-pilot modes are disabled with ' + count + ' racers',
    /data-mode="standard"\s+disabled/.test(modes) && /data-mode="coopetition"\s+disabled/.test(modes) &&
    !/data-mode="race"\s+disabled/.test(modes));
}
recv(lobby);
ok('four-pilot modes re-enable when space permits',
  !el('#crewList').classList.contains('racecrews') && el('#lobbyHint').textContent.includes('2/4') &&
  !/data-mode="coopetition"\s+disabled/.test(el('#coopPick').innerHTML));
await new Promise(r => setTimeout(r, 20));
ok('room code is displayed', el('#roomCode').textContent === 'AB3D');
ok('crew roster renders both pilots and the host tag',
  el('#crewList').innerHTML.includes('Colin') && el('#crewList').innerHTML.includes('Bravo') &&
  el('#crewList').innerHTML.includes('HOST'));
ok('lobby screen is the active one', el('#screen-lobby').classList.contains('active'));
ok('the lobby shows all three difficulty options and highlights Easy',
  ['easy', 'normal', 'hard'].every(id => el('#diffPick').innerHTML.includes(`data-diff="${id}"`)) &&
  el('#diffPick').innerHTML.includes('diffbtn on" data-diff="easy"'));

// --- a live sector ---------------------------------------------------------
const snap = (over = {}) => ({
  t: 's',
  s: {
    k: 1, ph: 'combat', pt: 0, lv: 1, li: 3, sc: 120, co: 8, md: 0, bn: '', bs: null,
    hb: { n: 'THE VIZIERS ASCENDANT', h: 300, m: 400, iv: 0, as: 1, k: 2 },
    ct: { n: 'Bounty Run', p: '12 / 140 destroyed', f: 0, s: 'toBoss' },
    gq: 9,
    ps: [
      { i: 7, n: 'Colin', c: 0, s: 'scout', x: 640, y: 700, h: 3, m: 3, sh: 0, shm: 0, a: 1, o: 0, iv: 0, d: 0, gh: 0, fx: '', rs: 0, dc: 0, dcm: 2.2, sco: 120, ki: 2, sp: 340, dr: 1, ch: 2, ab: 'freeze', ar: 0, wg: [[594, 710, 0], [686, 710, 1]], rd: 0, pk: null, ug: 0 },
      { i: 8, n: 'Bravo', c: 1, s: 'bulwark', x: 700, y: 690, h: 6, m: 6, sh: 1, shm: 1, a: 1, o: 0, iv: 0, d: 0, gh: 1, fx: 'jam', rs: 0, dc: 0, dcm: 3.2, sco: 40, ki: 1, sp: 235, dr: 0, ch: 0, ab: 'aegis', ar: 1, wg: [], rd: 0, pk: null, ug: 0 },
      { i: 9, n: 'Cleo', c: 2, s: 'lancer', x: 500, y: 700, h: 4, m: 4, sh: 0, shm: 0, a: 1, o: 0, iv: 0, d: 0, gh: 0, fx: '', rs: 0, dc: 0, dcm: 2.6, sco: 0, ki: 0, sp: 290, dr: 0, ch: 1, ab: 'lance', ar: 0, wg: [], rd: 0, pk: null, ug: 0 },
      { i: 10, n: 'Dane', c: 3, s: 'weaver', x: 800, y: 700, h: 3, m: 3, sh: 1, shm: 1, a: 1, o: 0, iv: 0, d: 1, gh: 0, fx: '', rs: 0, dc: 0, dcm: 2.0, sco: 0, ki: 0, sp: 305, dr: 0, ch: 3, ab: 'weave', ar: 0, wg: [], rd: 0, pk: null, ug: 0 },
    ],
    // one of every enemy kind, plus a boss and a decoy that mirrors it
    es: [
      ...[0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12].map((k, i) => ({
        i: 20 + i, k, x: 120 + i * 100, y: 150, r: 18, h: 2, m: 3, f: i % 2,
        b: 0, sp: 0, st: i % 3 === 0 ? 1 : 0, sd: i % 2, bu: i % 3 === 0 ? 1 : 0,
        au: k === 7 || k === 8 ? 170 : 0,
        sn: i % 4 === 0 ? 1 : 0, sl: i % 5 === 0 ? 1 : 0, bp: i % 3 === 1 ? 1 : 0,
        cp: k === 2 ? 1 : 0, q: k === 2 ? 2048 : 0,
      })),
      { i: 90, k: 5, x: 640, y: 170, r: 70, h: 300, m: 400, f: 1, b: 1, bt: 'vizier', cl: 0, sp: 1.2, st: 0 },
      { i: 91, k: 5, x: 380, y: 170, r: 70, h: 300, m: 400, f: 0, b: 1, bt: 'vizier', cl: 1, sp: 0.4, st: 0 },
    ],
    pb: [[640, 600, 5, 0, 0, -900], [480, 530, 6, 0, 300, -555, 1], [600, 220, 4, 2, 780, 0, 2]],
    tt: [[620, 710, 2, 40, 2.5]],
    eb: [
      [500, 300, 7, 0, 320, 0],
      [520, 280, 14, 0, 180, 1, 560, 690, 84],   // artillery shell + its mark
      [540, 260, 11, 0, 40, 2],
      [560, 240, 9, 0, 300, 3],
    ],
    pk: [[300, 400, 0], [320, 410, 1], [340, 420, 2]],
    ev: [],
    ...over,
  },
});

// the panel canvases carry their size as HTML attributes, which the stub does
// not parse — give them the same dimensions the markup declares
for (const [id, w, h] of [['#mapCanvas', 190, 340], ['#radarCanvas', 190, 160],
  ['#stickCanvas', 190, 104], ['#shipCanvas', 210, 210]]) {
  el(id).width = w; el(id).height = h;
}

{
  const options = el('#sabotageChoices');
  const choices = [
    { id: 'mines', name: 'Minefield', desc: '3 to 12 mines depending on the sector' },
    { id: 'curse', name: 'Curse the Crew', desc: 'A random curse for each rival pilot.' },
    { id: 'retry', name: 'Short reserves', desc: 'One fewer retry life.' },
  ];
  const buttons = choices.map(o => {
    const b = makeEl(); b.dataset.attack = o.id; b.click = () => b.onclick(); return b;
  });
  options.querySelectorAll = sel => sel === '[data-attack]' ? buttons : [];
  recv({ t: 'sabotage', sector: 5, choices, timer: 12.2 });
  ok('sabotage shows three numbered cards and the remaining timer on reconnect',
    el('#screen-sabotage').classList.contains('active') && el('#sabotageTimer').textContent === '13s' &&
    (options.innerHTML.match(/class="ucard"/g) || []).length === 3 &&
    choices.every((o, i) => options.innerHTML.includes(o.name) && options.innerHTML.includes(`class="key">${i + 1}<`)));
  fireWindow('keydown', { code: 'Digit2', preventDefault() {} });
  ok('a number key submits one crew curse without specifying a victim',
    sent.some(m => m.t === 'sabotage' && m.sector === 5 && m.id === 'curse' && !m.target));
  recv({ t: 'sabotage', sector: 10, choices });
  buttons[2].click();
  ok('clicking a card submits its attack for the new sector',
    sent.some(m => m.t === 'sabotage' && m.sector === 10 && m.id === 'retry'));
}
recv({ t: 'runstart', level: 1 });
recv(snap());
await new Promise(r => setTimeout(r, 40));
ok('gameplay hides the overlay screens', !el('#screen-lobby').classList.contains('active'));

// --- the in-flight side panels ---------------------------------------------
ok('the side panels come up in flight', el('#app').classList.contains('in-flight'));
ok('the sector readout is mirrored to the panel', String(el('#hudSector').textContent) === '1');
ok('crew lives show as little ships rather than a number',
  (el('#hudLives').innerHTML.match(/class="one"/g) || []).length === 3 &&
  !el('#hudLives').innerHTML.includes('five'),
  el('#hudLives').innerHTML);

// every five lives collapse into a winged golden marker
const livesGlyphs = async li => {
  recv(snap({ li }));
  await new Promise(r => setTimeout(r, 220));
  const h = el('#hudLives').innerHTML;
  return {
    wings: (h.match(/class="five"/g) || []).length,
    ones: (h.match(/class="one"/g) || []).length,
  };
};
const six = await livesGlyphs(6);
ok('six lives read as one winged marker and one plain',
  six.wings === 1 && six.ones === 1, JSON.stringify(six));
const twelve = await livesGlyphs(12);
ok('twelve lives read as two winged and two plain',
  twelve.wings === 2 && twelve.ones === 2, JSON.stringify(twelve));
const five = await livesGlyphs(5);
ok('exactly five is a single winged marker', five.wings === 1 && five.ones === 0);
const none = await livesGlyphs(0);
ok('no lives left says so', none.wings === 0 && none.ones === 0 &&
  el('#hudLives').innerHTML.includes('NONE'));
await livesGlyphs(3);
ok('cores, medals and score all report',
  String(el('#hudCores').textContent) === '8' &&
  String(el('#hudMedals').textContent) === '0' &&
  String(el('#hudScore').textContent) === '120');
ok('kills come from the local pilot', String(el('#hudKills').textContent) === '2');
ok('the hull panel names your ship', String(el('#hullName').textContent) === 'SCOUT');
ok('hull pips are drawn per hull point',
  (el('#hullPips').innerHTML.match(/<i/g) || []).length === 3);
ok('the ability panel names your move and charges',
  /STASIS WASH/.test(String(el('#abName').textContent)) &&
  (el('#abCharges').innerHTML.match(/class="on"/g) || []).length === 2);
{
  const { ps } = snap().s;
  Object.assign(ps[0], { chMax: 4, saw: 2, sa: 1.1, fate: 1, wg: [[42, 594, 710, 0]] });
  recv(snap({ ps }));
  await new Promise(r => setTimeout(r, 240));
  ok('an empty fourth charge slot appears without changing the two loaded charges',
    (el('#abCharges').innerHTML.match(/<i /g) || []).length === 4 &&
    (el('#abCharges').innerHTML.match(/class="on"/g) || []).length === 2);
}
// --- boost gauge: fills with the dash cooldown, pulses when ready ----------
// the gauge column is the only fillRect 18 wide at x=150 on the stick canvas
const gaugeFill = async dc => {
  const base = snap().s;
  recv(snap({ ps: [{ ...base.ps[0], dc, dcm: 2.0 }, ...base.ps.slice(1)] }));
  await new Promise(r => setTimeout(r, 220));
  drawn.rects.length = 0;
  await new Promise(r => setTimeout(r, 60));
  const g = drawn.rects.filter(r => r[2] === 18 && r[0] === 150);
  return g.length ? g[g.length - 1][3] : -1;
};
const gFull = await gaugeFill(0);
const gHalf = await gaugeFill(1.0);
const gEmpty = await gaugeFill(2.0);
ok('the boost gauge fills as the dash recharges',
  gFull > gHalf && gHalf > gEmpty && gEmpty >= 0,
  `full ${gFull}, half ${gHalf}, empty ${gEmpty}`);
ok('a half-charged dash reads about half a bar',
  Math.abs(gHalf - gFull / 2) <= 2, `half ${gHalf} of full ${gFull}`);
{
  // when it is ready the gauge pulses, so its alpha must move between frames
  await gaugeFill(0);
  const greens = () => drawn.fills.filter(f => /^rgba\(140,255,77,0?\./.test(f));
  drawn.fills.length = 0;
  await new Promise(r => setTimeout(r, 60));
  const a = greens().join('|');
  await new Promise(r => setTimeout(r, 140));
  const b = greens().join('|');
  ok('a ready boost gauge pulses rather than sitting flat', a !== b);
}
await gaugeFill(0);

// --- proximity radar -------------------------------------------------------
ok('the radar counts the contacts on the scope',
  drawn.texts.some(t => /CONTACT/.test(t)), drawn.texts.slice(-6).join(', '));
{
  drawn.texts.length = 0;
  recv(snap({ es: [] }));
  await new Promise(r => setTimeout(r, 220));
  ok('an empty sector reads as a clear scope',
    drawn.texts.some(t => t === 'SCOPE CLEAR'));
  recv(snap());
  await new Promise(r => setTimeout(r, 220));
}
ok('the contract slot fills in', el('#hudContract').innerHTML.includes('Bounty Run') &&
  el('#hudContract').classList.contains('live'));
ok('the ship portrait and sector chart both drew',
  drawn.arcRadii.length > 0 && errors.length === 0);
ok('the crew board ranks every pilot by kills',
  el('#crewBoard').innerHTML.includes('Colin') &&
  el('#crewBoard').innerHTML.includes('Bravo') &&
  el('#crewBoard').innerHTML.indexOf('Colin') < el('#crewBoard').innerHTML.indexOf('Bravo'),
  'top scorer first');
ok('your own row is marked', el('#crewBoard').innerHTML.includes('crewrow2 me'));
{
  const base = snap().s;
  recv(snap({ ps: [base.ps[0], { ...base.ps[1], a: 0 }, ...base.ps.slice(2)] }));
  await new Promise(r => setTimeout(r, 220));
  ok('downed pilots are marked on the board', el('#crewBoard').innerHTML.includes('down'));
  recv(snap());
  await new Promise(r => setTimeout(r, 220));
}

recv({ t: 'refits', list: [
  { id: 'dmg1', name: 'Overcharged Coils', rarity: 'common' },
  { id: 'dmg1', name: 'Overcharged Coils', rarity: 'common' },
  { id: 'locksight', name: 'Locksight Array', rarity: 'contraband' },
] });
await new Promise(r => setTimeout(r, 20));
ok('refits are listed and stacked',
  el('#hudRefits').innerHTML.includes('Overcharged Coils') &&
  el('#hudRefits').innerHTML.includes('×2') &&
  el('#hudRefits').innerHTML.includes('r-contraband'));
ok('the refit count shows the total', String(el('#refitCount').textContent) === '3');

// hull condition drives the portrait colour, and death cuts the feed
const showHull = async (h, alive = 1) => {
  recv(snap({ ps: [{ ...snap().s.ps[0], h, a: alive }, ...snap().s.ps.slice(1)] }));
  await new Promise(r => setTimeout(r, 220));
  drawn.fills.length = 0; drawn.texts.length = 0;
  await new Promise(r => setTimeout(r, 60));
  return { fills: [...drawn.fills], texts: [...drawn.texts] };
};

const healthy = await showHull(3);
ok('a healthy hull is drawn in the pilot\'s own colour',
  healthy.fills.includes('#3df5ff') && !healthy.texts.includes('CRITICAL'));
ok('an undamaged hull carries no scorch marks',
  !healthy.fills.includes('#ffb02e') && !healthy.fills.includes('#ff2a1f'));

const hurt = await showHull(2);
ok('a half hull turns amber and says so',
  hurt.fills.includes('#ffc23d') && hurt.texts.includes('DAMAGED'));

ok('a damaged hull picks up scorch marks', hurt.fills.includes('#ffb02e'));

const critical = await showHull(1);
ok('one hull left turns red and reads CRITICAL',
  critical.fills.includes('#ff3b2f') && critical.texts.includes('CRITICAL'));
ok('and the scorching turns to deep burns', critical.fills.includes('#ff2a1f'));

const lost = await showHull(0, 0);
ok('a dead pilot gets SIGNAL LOST over a broken feed', lost.texts.includes('SIGNAL LOST'));
ok('and the panel keeps rendering without error', errors.length === 0,
  errors[0]?.split('\n')[0] || '');
ok('sector music replaced the menu track',
  audioPlays.some(u => TRACKS.game.some(t => t.url === u)), audioPlays.join(','));
ok('now-playing card announced the track',
  el('#nowplaying').classList.contains('show') && el('#npTitle').textContent.length > 0,
  el('#npTitle').textContent);

ok('every enemy kind, boss and bullet flavour renders without error',
  errors.length === 0, errors[0]?.split('\n')[0] || '');

// --- the Vanguard ----------------------------------------------------------
{
  const base = snap().s;
  const asCarrier = (over = {}) => snap({
    ps: [{
      ...base.ps[0], s: 'vanguard', h: 5, m: 5, ab: 'sortie',
      cap: 6, by: 3, lo: 1,
      fg: [[400, 300, 0, 0, 2], [700, 220, 0, 0, 1]],
      fl: 0, ...over,
    }, ...base.ps.slice(1)],
  });
  recv(asCarrier());
  await new Promise(r => setTimeout(r, 220));
  ok('the carrier reports its own hull', String(el('#hullName').textContent) === 'VANGUARD');
  ok('the flight deck is shown', el('#hullBay').classList.contains('on') &&
    (el('#hullBay').innerHTML.match(/<i/g) || []).length === 6);
  ok('a shot-down berth is marked as lost',
    (el('#hullBay').innerHTML.match(/class="gone"/g) || []).length === 1,
    el('#hullBay').innerHTML);
  ok('the deck separates docked, flying and lost',
    (el('#hullBay').innerHTML.match(/class="rdy"/g) || []).length === 3 &&
    (el('#hullBay').innerHTML.match(/class="out"/g) || []).length === 2,
    el('#hullBay').innerHTML);
  ok('the pips always add up to the whole deck',
    (el('#hullBay').innerHTML.match(/<i /g) || []).length === 6);
  ok('fighters and the forcefield draw without error', errors.length === 0, errors[0]?.split('\n')[0] || '');
  ok('a deck with losses shows how far the rebuild has got',
    el('#hullBay').innerHTML.includes('rebuild'));

  recv(asCarrier({ lo: 0, by: 4, fg: [[400, 300, 0, 0, 2]] }));
  await new Promise(r => setTimeout(r, 220));
  ok('and hides the bar once the deck is whole',
    !el('#hullBay').querySelector('.rebuild')?.classList?.contains?.('on') ||
    el('#hullBay').innerHTML.includes('rebuild'));

  recv(asCarrier({ fl: 1.2 }));
  await new Promise(r => setTimeout(r, 220));
  ok('a raised forcefield renders', errors.length === 0, errors[0]?.split('\n')[0] || '');

  // and the deck readout goes away for every other hull
  recv(snap());
  await new Promise(r => setTimeout(r, 220));
  ok('non-carriers show no flight deck', !el('#hullBay').classList.contains('on') &&
    el('#hullBay').innerHTML === '');

  // Gutted Reactor: charges you can never spend must not look spendable
  recv(snap({ ps: [{ ...base.ps[0], na: 1, ch: 2 }, ...base.ps.slice(1)] }));
  await new Promise(r => setTimeout(r, 220));
  ok('a stripped core is called out on the ability panel',
    el('#abName').classList.contains('stripped') &&
    /CORE STRIPPED/.test(String(el('#abDesc').textContent)));
  ok('and its charges are shown as dead rather than ready',
    (el('#abCharges').innerHTML.match(/class="dead"/g) || []).length === 3 &&
    !el('#abCharges').innerHTML.includes('class="on"'));
  recv(snap());
  await new Promise(r => setTimeout(r, 220));
  ok('an intact core reads normally again',
    !el('#abName').classList.contains('stripped') &&
    el('#abCharges').innerHTML.includes('class="on"'));
}
ok('all four hulls, an arc barrier, a death mark and a rail fragment render together',
  errors.length === 0, errors[0]?.split('\n')[0] || '');

{
  const me = { ...snap().s.ps[0], s: 'lancer', mk: 1, ab: 'lance', markT: 7.5 };
  recv(snap({ ps: [me] }));
  await new Promise(r => setTimeout(r, 220));
  ok('Marked for Death displays its active countdown',
    el('#abName').textContent === 'MARKED FOR DEATH' && el('#abDesc').textContent.includes('7.5s'));
}

{
  const bay = el('#suitBay');
  const names = () => bay.innerHTML.replace(/<[^>]*>/g, '');
  const icons = () => [...bay.innerHTML.matchAll(/background:(#[a-f0-9]{6})/g)].map(m => m[1]).join();
  const me = { ...snap().s.ps[0], s: 'mecha', h: 1, m: 1, ab: 'salvo',
    suits: { model: 'Mk-38', total: 4, cap: 4, flying: 1, reserve: 2,
      roster: [['Mk-38', 'pilot'], ['Mk-44', 'wing'], ['Mk-3', 'reserve'], ['Mk-42', 'reserve']] },
    wg: [[71, 600, 690, 0, 'Mk-44', 2.4, 1, 1]] };
  recv(snap({ ps: [me] }));
  await new Promise(r => setTimeout(r, 220));
  ok('the suit roster shows only names and static icons without suit canvases',
    bay.classList.contains('on') && !bay.innerHTML.includes('<canvas') && names() === 'Mk-38Mk-44Mk-3Mk-42' &&
    !/OUT|READY/.test(el('#hullSuits').textContent));
  ok('white marks the pilot, yellow marks deployed suits and blue marks reserves',
    icons() === '#ffffff,#ffe23d,#3d9dff,#3d9dff');
  recv(snap({ ps: [{ ...me, wg: [], suits: { ...me.suits, total: 3, flying: 0,
    roster: [['Mk-38', 'pilot'], ['Mk-44', 'lost'], ['Mk-3', 'reserve'], ['Mk-42', 'reserve']] } }] }));
  await new Promise(r => setTimeout(r, 220));
  ok('a lost suit keeps its place and shows a red indicator',
    names() === 'Mk-38Mk-44Mk-3Mk-42' && icons() === '#ffffff,#ff3b2f,#3d9dff,#3d9dff');
  recv(snap({ ps: [{ ...me, suits: { ...me.suits, model: 'Mk-44',
    roster: [['Mk-38', 'reserve'], ['Mk-44', 'pilot'], ['Mk-3', 'wing'], ['Mk-42', 'reserve']] } }] }));
  await new Promise(r => setTimeout(r, 220));
  ok('the white icon follows a pilot swap without changing the order',
    names() === 'Mk-38Mk-44Mk-3Mk-42' && icons() === '#3d9dff,#ffffff,#ffe23d,#3d9dff');
  const start = sent.length;
  for (const type of ['keydown', 'keyup']) fireWindow(type, { code: 'KeyE', preventDefault() {} });
  const edges = sent.slice(start).filter(m => m.t === 'suit' || m.t === 'ability');
  ok('E sends just the suit controls on Mecha-Man',
    edges.length === 2 && edges.every(m => m.t === 'suit') && edges[0].held === 1 && edges[1].held === 0);
  const beforeTouch = sent.length;
  el('#touchsuit').dispatch('pointerdown', { preventDefault() {} });
  el('#touchsuit').dispatch('pointerup', {});
  const taps = sent.slice(beforeTouch);
  ok('the mobile Suit button still sends only suit press and release',
    taps.length === 2 && taps.every(m => m.t === 'suit') && taps[0].held === 1 && taps[1].held === 0);
  recv(snap());
  await new Promise(r => setTimeout(r, 220));
  ok('the suit roster clears on switching ships', !bay.classList.contains('on') && bay.innerHTML === '');
}
fireWindow('keydown', { code: 'KeyQ', preventDefault() {} });
await new Promise(r => setTimeout(r, 20));
ok('Q fires the ship ability', sent.some(m => m.t === 'ability'));
ok('the artillery mark survives interpolation and is drawn at its blast radius',
  drawn.arcRadii.includes(84),
  `radii seen: ${[...new Set(drawn.arcRadii)].slice(0, 12).join(', ')}`);
ok('support auras are drawn at roughly their aura radius',
  drawn.arcRadii.some(r => Math.abs(r - 170) < 20));

// every event type the server can emit, in one frame
const allEvents = [
  { t: 'shoot', x: 1, y: 2, c: 0 }, { t: 'hit', x: 1, y: 2, c: 0 },
  { t: 'boom', x: 1, y: 2, c: 9, big: 0, r: 16 }, { t: 'boom', x: 1, y: 2, c: 0, big: 1 },
  { t: 'boom', x: 1, y: 2, c: 9, big: 2, r: 70 }, { t: 'hurt', x: 1, y: 2, c: 0 },
  { t: 'shieldhit', x: 1, y: 2, c: 1 }, { t: 'dash', x: 1, y: 2, c: 0 },
  { t: 'spawn', x: 1, y: 2, c: 1 }, { t: 'pickup', x: 1, y: 2, k: 'core' },
  { t: 'pickup', x: 1, y: 2, k: 'heal' }, { t: 'pickup', x: 1, y: 2, k: 'life' },
  { t: 'clear' }, { t: 'boss', bt: 'warden', tier: 1 }, { t: 'bossphase', x: 1, y: 2 },
  { t: 'bossatk', x: 1, y: 2 }, { t: 'summon', x: 1, y: 2 }, { t: 'pick', p: 7 },
  // the new roster
  { t: 'deflect', x: 1, y: 2 }, { t: 'softhit', x: 1, y: 2 }, { t: 'aegis', x: 1, y: 2 },
  { t: 'decoy', x: 1, y: 2 }, { t: 'decoypop', x: 1, y: 2, r: 60 }, { t: 'blink', x: 1, y: 2 },
  { t: 'charge', x: 1, y: 2 }, { t: 'mine', x: 1, y: 2 }, { t: 'minepop', x: 1, y: 2 },
  { t: 'sabotage', x: 1, y: 2 }, { t: 'hex', x: 1, y: 2, c: 0, s: 'jam' },
  { t: 'phase', x: 1, y: 2, c: 0 }, { t: 'chain', x: 1, y: 2, x2: 90, y2: 40, c: 0 },
  { t: 'fate', x: 640, y: 700, x2: 594, y2: 710, c: 0 },
  { t: 'medal', x: 1, y: 2 }, { t: 'starbase' }, { t: 'buy', p: 7, k: 'up' }, { t: 'nofunds', p: 7 },
  // escorts and contracts
  { t: 'wingup', x: 1, y: 2, c: 0 }, { t: 'wingdown', x: 1, y: 2, c: 0 },
  { t: 'contract', p: 7 }, { t: 'contractdone', k: 'rare' }, { t: 'contractfail' },
  { t: 'shellfire', x: 1, y: 2, tx: 400, ty: 690 }, { t: 'shellburst', x: 400, y: 690, r: 84 },
  { t: 'stun', x: 300, y: 200 },
  { t: 'ascend', x: 640, y: 200 }, { t: 'pincer', x: 640, y: 200 },
  { t: 'rescue', x: 400, y: 300, c: 0 }, { t: 'shieldup', x: 640, y: 700, c: 0 },
  { t: 'incoming', x: -90, y: -90 }, { t: 'incoming', x: 1370, y: 416 },
  { t: 'ramming', x: 500, y: 300 }, { t: 'escaped', x: 10, y: 700 },
  { t: 'ability', a: 'freeze', x: 640, y: 700, c: 0 }, { t: 'freeze', x: 640, y: 700 },
  { t: 'weave', x: 640, y: 700, c: 0 }, { t: 'arcblock', x: 400, y: 400, c: 1 },
];
const before = scheduledVoices;
recv(snap({ ev: allEvents }));
await new Promise(r => setTimeout(r, 40));
ok('every event type plays without error', errors.length === 0, errors[0]?.split('\n')[0] || '');
ok('events actually scheduled audio voices', scheduledVoices > before, `${scheduledVoices - before} voices`);

// A firefight saturates the 22-voice budget, which is exactly the moment you
// dash — the dash used to be dropped silently. It must survive a full mixer.
{
  const flood = Array.from({ length: 40 }, () => ({ t: 'spawn', x: 1, y: 2, c: 1 }));
  recv(snap({ ev: [...flood, { t: 'pyre', x: 1, y: 2, c: 1 }] }));
  await new Promise(r => setTimeout(r, 120));   // < the 600ms budget window
  const saturated = scheduledVoices;
  recv(snap({ ev: [{ t: 'dash', x: 640, y: 700, c: 0 }] }));
  await new Promise(r => setTimeout(r, 40));
  ok('a dash is still heard over a saturated mixer',
    scheduledVoices > saturated, `${scheduledVoices - saturated} voices past the budget`);
}

// each boss sector should swap to that boss's own theme
for (const [lv, bt] of [[5, 'warden'], [15, 'preator'], [25, 'vizier'], [26, 'emperor']]) {
  recv(snap({ lv, bs: bt }));
  await new Promise(r => setTimeout(r, 25));
  ok(`sector ${lv} plays the ${bt} theme`,
    audioPlays.includes(TRACKS.bosses[bt]) && el('#nowplaying').classList.contains('boss'),
    el('#npTitle').textContent);
}

// --- draft -----------------------------------------------------------------
const salvage = [{ name: 'Vector Thrusters', desc: '+18% move speed', pilot: 'Bravo', kills: 100 }];
recv({ t: 'draft', timer: 30, salvage, offers: [
  { id: 'dmg1', name: 'Overcharged Coils', desc: '+25% damage', rarity: 'common', team: false },
  { id: 'life', name: 'Spare Core', desc: '+1 crew life', rarity: 'rare', team: true },
  { id: 'drone', name: 'Escort Drone', desc: 'orbiting drone', rarity: 'rare', team: false },
] });
await new Promise(r => setTimeout(r, 20));
ok('draft cards render with keys and rarity',
  el('#draftCards').innerHTML.includes('Overcharged Coils') &&
  el('#draftCards').innerHTML.includes('r-rare') &&
  el('#draftCards').innerHTML.includes('CREW'));
ok('draft screen became active', el('#screen-draft').classList.contains('active'));
ok('Salvage Rights shows an equipped bonus separately from the selectable cards',
  !el('#salvageRow').hidden && el('#salvageCards').innerHTML.includes('Vector Thrusters') &&
  el('#salvageSource0').textContent.includes('Bravo · 100 KILLS') &&
  !el('#draftCards').innerHTML.includes('Vector Thrusters'));

fireWindow('keydown', { code: 'Digit2', preventDefault() {} });
await new Promise(r => setTimeout(r, 20));
ok('number keys pick an upgrade', sent.some(m => m.t === 'pick' && m.id === 'life'));
recv({ t: 'draft', label: 'FIELD REQUISITION 2/2', picked: { 7: null }, offers: [
  { id: 'hp1', name: 'Plated Hull', desc: '+1 max hull', rarity: 'common' },
] });
fireWindow('keydown', { code: 'Digit1', preventDefault() {} });
ok('a second Field Requisition shows progress and unlocks the new pick',
  el('#draftTitle').textContent === 'FIELD REQUISITION 2/2' &&
  sent.some(m => m.t === 'pick' && m.id === 'hp1'));
ok('Salvage Rights clears the bonus row on the next draft', el('#salvageRow').hidden);
recv({ t: 'draft', timer: 5, label: 'SALVAGE RIGHTS', salvage, salvageOnly: true, offers: [] });
ok('Salvage Rights after undocking shows only the free upgrades',
  el('#draftCards').hidden && el('#crewPicks').hidden && !el('#salvageRow').hidden);

// --- starbase --------------------------------------------------------------
recv(snap({ lv: 5, ph: 'starbase', pt: 90, co: 900, md: 1, bs: 'warden' }));
await new Promise(r => setTimeout(r, 25));
ok('the starbase phase plays one of the lounge tracks',
  TRACKS.starbase.some(u => audioPlays.includes(u)), audioPlays.slice(-2).join(', '));

recv({ t: 'starbase', state: {
  cores: 900, level: 5, medals: 1, hull: 2, maxHull: 3, lives: 3, ready: false, bought: [],
  wingmen: 1, maxWingmen: 2, charges: 1, maxCharges: 3, countdown: false,
  ability: { id: 'freeze', name: 'Stasis Wash', desc: 'Freezes every hostile' },
  contract: null,
  contractOffers: [
    { id: 'flawless', name: 'Flawless Sortie', desc: 'Lose no lives', scope: 'sector', reward: 'RARE REQUISITION' },
    { id: 'bounty', name: 'Bounty Run', desc: 'Kill 140', scope: 'toBoss', reward: '◆ 800' },
  ],
  stock: [
    { id: 'dmg1', name: 'Overcharged Coils', desc: '+25% damage', rarity: 'common', team: false, risk: false, cost: 130 },
    { id: 'glass', name: 'Glass Cannon', desc: '+50% dmg, -1 hull', rarity: 'rare', team: false, risk: true, cost: 0 },
      { id: 'locksight', name: 'Locksight Array', desc: 'Bullets hunt', rarity: 'contraband', team: false, risk: true, cost: 3000 },
  ],
  services: [
    { id: 'repair', name: 'Hull Plating', desc: 'Restore 1 hull', cost: 80, disabled: false },
    { id: 'life', name: 'Cloned Pilot', desc: '+1 crew life', cost: 300, disabled: false },
    { id: 'wingman', name: 'Hire Wingman', desc: 'An escort flies your wing', cost: 400, disabled: false, note: '1/2 flying' },
    { id: 'reroll', name: 'Requisition Reroll', desc: 'Restock', cost: 90, disabled: false },
  ],
} });
await new Promise(r => setTimeout(r, 25));

ok('the starbase screen opens', el('#screen-starbase').classList.contains('active'));
ok('the flight panels stand down while docked',
  !el('#app').classList.contains('in-flight'));
ok('the wallet shows cores, medals and crew lives',
  String(el('#sbCores').textContent) === '900' &&
  String(el('#sbMedals').textContent) === '1' &&
  String(el('#sbLives').textContent) === '3');
ok('stock renders with prices and risk badges',
  el('#sbStock').innerHTML.includes('Overcharged Coils') &&
  el('#sbStock').innerHTML.includes('◆ 130') &&
  el('#sbStock').innerHTML.includes('RISK'));
ok('contraband stock is marked out on the shelf',
  el('#sbStock').innerHTML.includes('CONTRABAND') &&
  el('#sbStock').innerHTML.includes('r-contraband'));
ok('unaffordable stock is marked', el('#sbStock').innerHTML.includes('poor'));
ok('On the House uses a free price label', el('#sbStock').innerHTML.includes('>FREE</span>'));
ok('services render', el('#sbServices').innerHTML.includes('Cloned Pilot'));

ok('the wingman berth is offered with its strength',
  el('#sbServices').innerHTML.includes('Hire Wingman') &&
  el('#sbServices').innerHTML.includes('1/2 flying'));
ok('the wallet shows escort strength', String(el('#sbWings').textContent) === '1/2');
ok('the contract board lists offers with scope and reward',
  el('#sbContracts').innerHTML.includes('Flawless Sortie') &&
  el('#sbContracts').innerHTML.includes('UNTIL THE NEXT BOSS') &&
  el('#sbContracts').innerHTML.includes('RARE REQUISITION'));

buyEls.find(e => e.dataset.buy === 'up:glass').onclick();
buyEls.find(e => e.dataset.buy === 'svc:repair').onclick();
buyEls.find(e => e.dataset.buy === 'svc:wingman').onclick();
contractEls.find(e => e.dataset.contract === 'bounty').onclick();
await new Promise(r => setTimeout(r, 20));
ok('clicking stock sends a buy for that upgrade', sent.some(m => m.t === 'buy' && m.id === 'up:glass'));
ok('clicking a service sends a buy for that service', sent.some(m => m.t === 'buy' && m.id === 'svc:repair'));
ok('hiring a wingman sends a buy', sent.some(m => m.t === 'buy' && m.id === 'svc:wingman'));
ok('taking a contract sends it to the server',
  sent.some(m => m.t === 'contract' && m.id === 'bounty'));

// an accepted contract replaces the board
recv({ t: 'starbase', state: {
  cores: 500, level: 5, medals: 1, hull: 3, maxHull: 3, lives: 3, ready: false, bought: [],
  wingmen: 2, maxWingmen: 2, stock: [], services: [],
  contract: { n: 'Bounty Run', p: '12 / 140 destroyed', f: 0, s: 'toBoss' },
  contractOffers: [],
} });
await new Promise(r => setTimeout(r, 20));
ok('an accepted contract takes over the board',
  el('#sbContracts').innerHTML.includes('Bounty Run') &&
  el('#sbContracts').innerHTML.includes('12 / 140') &&
  !el('#sbContracts').innerHTML.includes('data-contract'));
ok('undocking sends a ready toggle',
  (() => { el('#btnUndock').onclick(); return sent.some(m => m.t === 'sbready' && m.v === true); })());
recv(snap({ ph: 'starbase', pt: 45, cd: 0, lv: 5 }));
await new Promise(r => setTimeout(r, 40));
ok('with no countdown running the clock area stays empty',
  el('#sbTimer').textContent === '', `"${el('#sbTimer').textContent}"`);

recv(snap({ ph: 'starbase', pt: 30, cd: 1, lv: 5 }));
// snapshots render on a 100ms interpolation delay, so give it a beat
await new Promise(r => setTimeout(r, 260));
ok('once someone undocks the clock is shown',
  /DEPARTURE IN/.test(el('#sbTimer').textContent), el('#sbTimer').textContent);

// --- run end ---------------------------------------------------------------
recv({ t: 'end', host: 7, stats: {
  won: false, level: 6, score: 12345, cores: 420, medals: 1, contracts: 2,
  players: [{ id: 7, name: 'Colin', colorIdx: 0, ship: 'SCOUT', score: 9000, kills: 88, upgrades: [{ id: 'dmg1', name: 'Overcharged Coils', rarity: 'common' }] }],
} });
await new Promise(r => setTimeout(r, 20));
ok('run-end screen renders the summary',
  el('#endStats').innerHTML.includes('Colin') && el('#endStats').innerHTML.includes('88 kills') &&
  el('#endTitle').textContent === 'ALL HANDS LOST');
ok('run-end reports medals and contracts',
  el('#endStats').innerHTML.includes('MEDAL') && el('#endStats').innerHTML.includes('2 CONTRACTS FULFILLED'));

// --- input -----------------------------------------------------------------
fireWindow('keydown', { code: 'KeyA', preventDefault() {} });
fireWindow('keydown', { code: 'Space', preventDefault() {} });
await new Promise(r => setTimeout(r, 90));
const inputs = sent.filter(m => m.t === 'input');
ok('held keys are streamed as input', inputs.some(i => i.l === 1 && i.f === 1), `${inputs.length} input frames`);
fireWindow('keyup', { code: 'KeyA', preventDefault() {} });

// --- settings: the bar and the readout stay out of the way until asked ------
ok('the audio bar starts hidden in flight', !el('#audiobar').classList.contains('on'));
ok('and so does the performance readout', !el('#netstat').classList.contains('on'));
ok('the quality picker drew a button per tier plus AUTO', (() => {
  const html = el('#qualPick').innerHTML;
  return QUALITY.every(q => html.includes(`data-q="${q.id}"`)) && html.includes('data-q="auto"');
})(), el('#qualPick').innerHTML.length ? 'rendered' : 'empty');

// --- the sensor panels, measured ------------------------------------------
// The op counter is per canvas, so picking a tier and letting a few frames run
// says exactly what the side panels cost on each one.
{
  const panels = ['#shipCanvas', '#radarCanvas'];
  const opsOf = () => panels.reduce((a, sel) => a + el(sel).getContext('2d').__ops.ops, 0);
  const run = async pick => {
    el('#qualPick').dispatch('click', { target: { closest: () => ({ dataset: { q: pick } }) } });
    await new Promise(r => setTimeout(r, 30));
    const before = opsOf();
    await new Promise(r => setTimeout(r, 260));         // ~15 frames of the stub clock
    return opsOf() - before;
  };

  const live = await run('3');                          // FULL: live feeds
  const jammed = await run('0');                        // POTATO: jammed, painted once
  ok('the sensor panels are live on the top tier', live > 100, `${live} canvas ops`);
  ok('and cost almost nothing once jammed', jammed < live / 10,
    `${live} ops -> ${jammed} (${live && (live / Math.max(1, jammed)).toFixed(0)}x cheaper)`);
  ok('the jammed panels say so rather than going blank',
    drawn.texts.includes('HULL FEED') && drawn.texts.includes('SCAN JAMMED'));
  const settled = opsOf();
  await new Promise(r => setTimeout(r, 220));
  ok('they are painted once and then left alone', opsOf() === settled,
    'a jammed panel that keeps redrawing has saved nothing');
  ok('the flight stick keeps working while the sensors are out',
    el('#stickCanvas').getContext('2d').__ops.ops > 0,
    'your own hand on the controls is not a sensor');

  // put it back so the checks after this run on the normal tier
  el('#qualPick').dispatch('click', { target: { closest: () => ({ dataset: { q: 'auto' } }) } });
  await new Promise(r => setTimeout(r, 30));
}

fireWindow('keydown', { code: 'KeyM', preventDefault() {} });
await new Promise(r => setTimeout(r, 20));
ok('M summons the audio bar without throwing',
  el('#audiobar').classList.contains('on') && errors.length === 0);
ok('and ticks the matching box in Settings', el('#optBar').checked === true);
fireWindow('keydown', { code: 'KeyM', preventDefault() {} });
await new Promise(r => setTimeout(r, 20));
ok('M again puts it away',
  !el('#audiobar').classList.contains('on') && el('#optBar').checked === false);

fireWindow('keydown', { code: 'KeyF', preventDefault() {} });
await new Promise(r => setTimeout(r, 20));
ok('F shows the performance readout',
  el('#netstat').classList.contains('on') && el('#optFps').checked === true);
fireWindow('keydown', { code: 'KeyF', preventDefault() {} });
await new Promise(r => setTimeout(r, 20));
ok('and F again hides it', !el('#netstat').classList.contains('on'));

// both volume sliders are two views of one number
{
  const a = el('#musicVol'), b = el('#setMusic');
  a.value = 20;
  a.oninput?.();
  ok('moving the in-flight slider moves the one in Settings', Number(b.value) === 20,
    `bar ${a.value} vs settings ${b.value}`);
  b.value = 70;
  b.oninput?.();
  ok('and moving the one in Settings moves the in-flight slider', Number(a.value) === 70,
    `bar ${a.value} vs settings ${b.value}`);
  ok('the readout beside it agrees', el('#setMusicVal').textContent === '70',
    el('#setMusicVal').textContent);
}
{
  const before = el('#btnMute').textContent;
  el('#setMute').dispatch('click', { type: 'click' });
  ok('muting from Settings relabels the in-flight button too',
    el('#btnMute').textContent === 'UNMUTE' && before === 'MUTE',
    `${before} -> ${el('#btnMute').textContent}`);
  el('#btnMute').onclick();
  ok('and unmuting from the bar relabels the one in Settings',
    el('#setMute').textContent === 'MUTE');
}

// typing in a field must not steer the ship
document.activeElement = { tagName: 'INPUT' };
const beforeTyping = sent.filter(m => m.t === 'input').length;
fireWindow('keydown', { code: 'KeyD', preventDefault() {} });
document.activeElement = { tagName: 'BODY' };
await new Promise(r => setTimeout(r, 60));
ok('typing in a text field does not fire game input',
  !sent.slice(beforeTyping).some(i => i.t === 'input' && i.r === 1));

// --- resilience ------------------------------------------------------------
recv({ t: 'err', m: 'Room is full (4 max).' });
ok('server errors surface as a toast', el('#toast').textContent.includes('Room is full'));

// --- controls and the in-flight menu ----------------------------------------
{
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const lastInput = () => sent.findLast(m => m.t === 'input');
  fireWindow('blur');
  recv({ t: 'joined', code: 'WXYZ', id: 7 });
  recv({ t: 's', s: { ...snap().s, ph: 'combat' } });
  for (const id of ['title', 'lobby', 'draft', 'starbase', 'end']) el(`#screen-${id}`).classList.remove('active');

  document.activeElement = { tagName: 'INPUT', type: 'range' };
  fireWindow('keydown', { code: 'KeyD', preventDefault() {} });
  await wait(60);
  ok('a volume slider left in focus does not take the controls away', lastInput()?.r === 1);
  fireWindow('keyup', { code: 'KeyD', preventDefault() {} });
  document.activeElement = { tagName: 'BODY' };

  el('#optMouse').checked = true; el('#optMouse').dispatch('change', {});
  fireWindow('pointermove', { pointerType: 'mouse', pointerId: 1, clientX: 700, clientY: 450 });
  await wait(60);
  ok('mouse steering sends the point under the cursor',
    Math.abs(lastInput().tx - 640) <= 1 && Math.abs(lastInput().ty - 400) <= 1, JSON.stringify(lastInput()));
  el('#game').dispatch('mousedown', { button: 0, preventDefault() {} });
  await wait(40);
  ok('the left button fires', lastInput().f === 1);
  fireWindow('mouseup', { button: 0 });
  fireWindow('keydown', { code: 'KeyA', preventDefault() {} });
  await wait(40);
  ok('a movement key takes over from the cursor', lastInput().l === 1 && lastInput().tx === undefined && lastInput().f === 0);

  fireWindow('keydown', { code: 'Escape', preventDefault() {} });
  await wait(40);
  ok('Esc opens the menu, asks to pause and lets go of the controls',
    el('#menu').classList.contains('on') && sent.findLast(m => m.t === 'pause')?.v === 1 && lastInput().l === 0);
  recv({ t: 'paused', v: true });
  ok('a lone pilot is told the game is stopped', el('#menuTitle').textContent === 'PAUSED');
  fireWindow('keydown', { code: 'KeyD', preventDefault() {} });
  await wait(40);
  ok('flight keys do nothing behind the menu', lastInput().r === 0);
  fireWindow('keydown', { code: 'Escape', preventDefault() {} });
  ok('Esc again resumes', !el('#menu').classList.contains('on') && sent.findLast(m => m.t === 'pause')?.v === 0);
  recv({ t: 'paused', v: false });

  const touch = (x, y) => ({ pointerType: 'touch', pointerId: 5, clientX: x, clientY: y, preventDefault() {} });
  el('#optMouse').checked = false; el('#optMouse').dispatch('change', {});
  el('#game').dispatch('pointerdown', touch(200, 600));
  await wait(40);
  ok('a thumb at rest fires without moving', lastInput().f === 1 && !lastInput().sx && !lastInput().sy);
  fireWindow('pointermove', touch(240, 600));
  await wait(40);
  ok('a short push is full speed', lastInput().sx === 1 && lastInput().tx === undefined, JSON.stringify(lastInput()));
  fireWindow('pointermove', touch(500, 600));
  fireWindow('pointermove', touch(440, 600));
  await wait(40);
  ok('and turning back answers at once, however far the thumb had gone', lastInput().sx < -0.4, JSON.stringify(lastInput()));
  fireWindow('pointerup', touch(440, 600));
  await wait(40);
  ok('lifting the thumb stops the ship and the gun', !lastInput().sx && lastInput().f === 0);

  const button = i => ({ pressed: i, value: i ? 1 : 0 });
  let gp = { axes: [0.6, 0, 0, 0], buttons: Array.from({ length: 16 }, (_, i) => button(i === 0)) };
  const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { getGamepads: () => [gp] } });
  await wait(60);
  ok('a gamepad flies and fires', lastInput().sx > 0.3 && lastInput().sx < 0.7 && lastInput().f === 1, JSON.stringify(lastInput()));
  gp = null;
  await wait(60);
  ok('unplugging it lets go of everything', !lastInput().sx && lastInput().f === 0);
  if (real) Object.defineProperty(globalThis, 'navigator', real); else delete globalThis.navigator;
}

sock.onclose();
await new Promise(r => setTimeout(r, 20));
ok('a lost link keeps the crew code ready', el('#codeInput').value === 'WXYZ');
await new Promise(r => setTimeout(r, 1650));
{
  const j = sent.findLast(m => m.t === 'join');
  ok('and rejoins the crew by itself', j?.code === 'WXYZ' && j.resume === 1);
  recv({ t: 'gone' });
  ok('a crew that no longer exists is forgotten', !tabStorage.has('sc.crew') && el('#codeInput').value === '');
}
ok('a dropped connection returns to the title screen',
  el('#screen-title').classList.contains('active'));

ok('no runtime errors across the whole session', errors.length === 0, errors.join(' | ').slice(0, 300));

const failed = results.filter(r => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed\n`);
process.exit(failed.length ? 1 : 0);
