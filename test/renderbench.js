/**
 * Render bench. There is no browser here, so instead of timing pixels this
 * counts the *work handed to the GPU* — draw calls, state changes, gradient
 * builds and blurred passes — for a real late-sector frame at each quality
 * tier.
 *
 *   node test/renderbench.js
 *
 * Op counts are a good proxy for canvas cost, and blurred passes are weighted
 * because shadowBlur is a full gaussian over the shape's bounding box: on
 * integrated graphics one blurred stroke can cost more than a hundred plain
 * fills. The weighting below is deliberately conservative.
 */
import { Game } from '../server/game.js';
import { PHASE } from '../server/constants.js';

const BLUR_WEIGHT = 40;      // one blurred draw ~= this many plain ones

/** A canvas context that draws nothing and remembers everything. */
function recorder() {
  const n = {
    ops: 0, fills: 0, strokes: 0, paths: 0, blurred: 0,
    gradients: 0, saves: 0, states: 0, images: 0, text: 0,
  };
  let blur = 0;
  const ctx = {
    canvas: null,
    _n: n,
    // state
    set shadowBlur(v) { blur = v; n.states++; },
    get shadowBlur() { return blur; },
    set fillStyle(v) { n.states++; }, get fillStyle() { return '#000'; },
    set strokeStyle(v) { n.states++; }, get strokeStyle() { return '#000'; },
    set globalAlpha(v) { n.states++; }, get globalAlpha() { return 1; },
    set lineWidth(v) { n.states++; }, get lineWidth() { return 1; },
    set shadowColor(v) { n.states++; }, get shadowColor() { return '#000'; },
    set font(v) { n.states++; }, get font() { return '10px sans'; },
    set textAlign(v) { }, get textAlign() { return 'left'; },
    set textBaseline(v) { }, get textBaseline() { return 'top'; },
    set lineCap(v) { }, set lineJoin(v) { }, set globalCompositeOperation(v) { n.states++; },
    set filter(v) { n.states++; },
  };
  const draw = ['fill', 'stroke', 'fillRect', 'strokeRect', 'fillText', 'strokeText', 'drawImage'];
  const path = ['beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'ellipse', 'rect',
    'quadraticCurveTo', 'bezierCurveTo', 'arcTo', 'roundRect'];
  const plain = ['save', 'restore', 'translate', 'rotate', 'scale', 'setTransform',
    'clearRect', 'clip', 'setLineDash', 'transform', 'resetTransform', 'measureText'];

  for (const m of draw) {
    ctx[m] = () => {
      n.ops++;
      if (blur > 0) n.blurred++;
      if (m.includes('Text')) n.text++;
      else if (m === 'drawImage') n.images++;
      else if (m.includes('stroke')) n.strokes++;
      else n.fills++;
    };
  }
  for (const m of path) ctx[m] = () => { n.paths++; };
  for (const m of plain) {
    ctx[m] = () => { if (m === 'save') n.saves++; return m === 'measureText' ? { width: 10 } : undefined; };
  }
  const grad = () => { n.gradients++; return { addColorStop() {} }; };
  ctx.createLinearGradient = grad;
  ctx.createRadialGradient = grad;
  ctx.createPattern = () => null;
  return ctx;
}

function fakeCanvas() {
  const ctx = recorder();
  const cv = {
    width: 1400, height: 900,
    getContext: () => ctx,
    getBoundingClientRect: () => ({ width: 1400, height: 900 }),
  };
  ctx.canvas = cv;
  return cv;
}

// a headless renderer needs just enough of a browser to construct
globalThis.devicePixelRatio = 2;
globalThis.addEventListener = () => {};
globalThis.innerWidth = 1400; globalThis.innerHeight = 900;
globalThis.document = { createElement: () => fakeCanvas() };

const { Renderer, QUALITY } = await import('../public/render.js');

/** A busy late-sector frame, taken from the real simulation. */
function lateFrame(level = 24) {
  const g = new Game({ seed: 77 });
  for (let i = 0; i < 4; i++) {
    g.addPlayer(i + 1, `Bot${i + 1}`, ['scout', 'bulwark', 'weaver', 'vanguard'][i], {}, i);
  }
  g.startRun();
  g.level = level - 1;
  for (const p of g.players.values()) { p.stats.fireRate *= 2; p.stats.shots = 3; }
  g.beginLevel();
  let best = null;
  for (let i = 0; i < 60 * 25; i++) {
    for (const p of g.players.values()) {
      p.invuln = 999;
      g.setInput(p.id, { f: 1, mx: Math.sin(i * 0.03) * 0.9, my: 0 });
    }
    g.step(1 / 60);
    g.events.length = 0;
    if (g.phase !== PHASE.COMBAT) g.phase = PHASE.COMBAT;
    const load = g.enemies.length + g.pbullets.length + g.ebullets.length;
    if (!best || load > best.load) best = { load, snap: g.snapshot() };
  }
  return best;
}

const { snap, load } = lateFrame();
console.log(`\n  a real sector-24 frame: ${snap.es.length} enemies, ` +
  `${snap.pb.length} player rounds, ${snap.eb.length} enemy rounds (${load} entities)\n`);

console.log('  tier       dpr   pixels    draws   blurred  grads  states   weighted cost');
console.log('  ' + '-'.repeat(74));

const results = [];
for (let i = 0; i < QUALITY.length; i++) {
  const cv = fakeCanvas();
  const r = new Renderer(cv);
  r.setQuality(i);
  // some particles and rings on the field, as there always are in a firefight
  for (let k = 0; k < 12; k++) r.burst(300 + k * 40, 400, '#f0f', 14);
  const ctx = cv.getContext();
  const before = { ...ctx._n };
  const FRAMES = 30;
  for (let f = 0; f < FRAMES; f++) r.draw(snap, 1, 1 / 60);
  const n = ctx._n;
  const per = k => (n[k] - before[k]) / FRAMES;

  const q = QUALITY[i];
  const dpr = Math.min(q.dpr, 2);
  const pixels = (1400 * dpr * 900 * dpr) / 1e6;
  const cost = per('ops') + per('blurred') * BLUR_WEIGHT + per('gradients') * 6;
  results.push({ q, cost, ops: per('ops'), blurred: per('blurred') });
  console.log(
    `  ${q.name.padEnd(9)} ${String(dpr).padStart(4)}  ${pixels.toFixed(1).padStart(5)}MP  ` +
    `${per('ops').toFixed(0).padStart(6)}  ${per('blurred').toFixed(0).padStart(8)}  ` +
    `${per('gradients').toFixed(0).padStart(5)}  ${per('states').toFixed(0).padStart(6)}  ` +
    `${cost.toFixed(0).padStart(12)}`);
}

const full = results[results.length - 1], potato = results[0];
console.log(`\n  POTATO does ${(full.cost / potato.cost).toFixed(1)}x less work than FULL ` +
  `(${full.blurred.toFixed(0)} blurred passes per frame -> ${potato.blurred.toFixed(0)}).`);
console.log(`  Counting resolution too, that is ~${((full.cost * 4) / (potato.cost * 0.5625)).toFixed(0)}x ` +
  `fewer pixels-times-operations.\n`);
