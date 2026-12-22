// ---------------------------------------------------------------------------
// Audio: streamed music from /music with crossfades, plus a bank of arcade
// sound effects synthesized live in the Web Audio API (no sfx files needed).
// ---------------------------------------------------------------------------

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const rand = (a, b) => a + Math.random() * (b - a);

// ---------------------------------------------------------------------------
// Music — HTMLAudioElements so long mp3s stream instead of fully decoding.
// ---------------------------------------------------------------------------
class MusicPlayer {
  constructor() {
    this.vol = LS.get('musicVol', 0.45);
    this.cur = null;
    this.curUrl = null;
    this.pending = null;
    this.unlocked = false;
    this.fades = [];
    this._tickBound = () => this._tick();
    requestAnimationFrame(this._tickBound);
  }

  setVolume(v) {
    this.vol = Math.max(0, Math.min(1, v));
    LS.set('musicVol', this.vol);
    if (this.cur && !this.cur._fading) this.cur.volume = this.vol;
    if (this.vol === 0) this.cur?.pause();
    else if (this.cur?.paused && this.unlocked) this.cur.play().catch(() => {});
  }

  /** Crossfade to `url`. Re-requesting the current track is a no-op. */
  play(url, { fade = 1.4 } = {}) {
    if (!url || this.curUrl === url) return;
    this.curUrl = url;
    if (!this.unlocked) { this.pending = url; return; }

    const next = new Audio(url);
    next.loop = true;
    next.preload = 'auto';
    next.volume = 0;
    next._fading = true;
    const p = next.play();
    if (p?.catch) p.catch(() => { this.pending = url; });

    if (this.cur) this._fade(this.cur, 0, fade, el => { el.pause(); el.src = ''; });
    this._fade(next, this.vol, fade, el => { el._fading = false; });
    this.cur = next;
    if (this.vol === 0) next.pause();   // muted: don't burn cycles decoding
  }

  /** Drop almost to nothing, then swell back. */
  duck(secs = 3) {
    if (!this.cur || this.vol === 0) return;
    this.cur.volume = this.vol * 0.08;
    this._fade(this.cur, this.vol, secs);
  }

  stop(fade = 1.0) {
    this.curUrl = null;
    if (this.cur) this._fade(this.cur, 0, fade, el => { el.pause(); el.src = ''; });
    this.cur = null;
  }

  unlock() {
    this.unlocked = true;
    if (this.pending) { const u = this.pending; this.pending = null; this.curUrl = null; this.play(u, { fade: 0.8 }); }
    else if (this.cur?.paused && this.vol > 0) this.cur.play().catch(() => {});
  }

  _fade(el, to, secs, done) {
    this.fades = this.fades.filter(f => f.el !== el);
    this.fades.push({ el, from: el.volume, to, t: 0, secs: Math.max(0.01, secs), done });
  }

  _tick() {
    const now = performance.now();
    const dt = Math.min(0.05, (now - (this._last || now)) / 1000);
    this._last = now;
    for (let i = this.fades.length - 1; i >= 0; i--) {
      const f = this.fades[i];
      f.t += dt;
      const k = Math.min(1, f.t / f.secs);
      const target = f.to === 0 ? f.to : this.vol; // always land on the live volume
      try { f.el.volume = Math.max(0, Math.min(1, f.from + (target - f.from) * k)); } catch {}
      if (k >= 1) { this.fades.splice(i, 1); f.done?.(f.el); }
    }
    requestAnimationFrame(this._tickBound);
  }
}

// ---------------------------------------------------------------------------
// SFX — everything below is generated from oscillators and noise buffers.
// ---------------------------------------------------------------------------
class SfxBank {
  constructor() {
    this.vol = LS.get('sfxVol', 0.6);
    this.ctx = null;
    this.master = null;
    this.last = new Map();   // per-sound rate limiting
    this.voices = 0;
  }

  setVolume(v) {
    this.vol = Math.max(0, Math.min(1, v));
    LS.set('sfxVol', this.vol);
    if (this.master) this.master.gain.value = this.vol;
  }

  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    // a compressor keeps a screen full of explosions from clipping
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.knee.value = 24;
    comp.ratio.value = 8; comp.attack.value = 0.003; comp.release.value = 0.25;
    this.master = this.ctx.createGain();
    this.master.gain.value = this.vol;
    this.master.connect(comp).connect(this.ctx.destination);
    this.noiseBuf = this._makeNoise(1.2);
  }

  _makeNoise(secs) {
    const n = Math.floor(this.ctx.sampleRate * secs);
    const buf = this.ctx.createBuffer(1, n, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  _budget() {
    // hard cap on simultaneous voices so a boss wave can't turn into mush
    if (this.voices > 22) return false;
    this.voices++;
    setTimeout(() => { this.voices--; }, 600);
    return true;
  }

  /** Pitched blip / sweep. */
  tone({ f0 = 440, f1 = f0, type = 'square', dur = 0.12, gain = 0.3, delay = 0, attack = 0.005, curve = 'exp' }) {
    if (!this.ctx || this.vol === 0) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, f0), t);
    if (f1 !== f0) {
      if (curve === 'exp') osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
      else osc.frequency.linearRampToValueAtTime(Math.max(20, f1), t + dur);
    }
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.master);
    osc.start(t); osc.stop(t + dur + 0.02);
  }

  /** Filtered noise burst — impacts, whooshes, explosions. */
  noise({ dur = 0.3, gain = 0.3, f0 = 1200, f1 = 200, type = 'lowpass', q = 1, delay = 0 }) {
    if (!this.ctx || this.vol === 0) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.playbackRate.value = rand(0.9, 1.1);
    const flt = this.ctx.createBiquadFilter();
    flt.type = type; flt.Q.value = q;
    flt.frequency.setValueAtTime(Math.max(40, f0), t);
    flt.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0002, gain), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(flt).connect(g).connect(this.master);
    src.start(t); src.stop(t + dur + 0.02);
  }

  /** Play a named effect. `v` scales volume (used to quiet down distant allies). */
  play(name, v = 1) {
    if (!this.ctx || this.vol === 0 || v <= 0) return;
    const now = performance.now();
    const gap = RATE_LIMIT[name] || 0;
    if (gap) {
      const prev = this.last.get(name) || 0;
      if (now - prev < gap) return;
      this.last.set(name, now);
    }
    // Sounds you caused yourself must never be eaten by the voice budget —
    // a firefight easily saturates it, which is exactly when you dash.
    if (!PRIORITY.has(name) && !this._budget()) return;
    const fn = SOUNDS[name];
    if (fn) fn(this, v);
  }
}

const BOSS_TITLES = {
  warden: 'The Warden', preator: 'The Praetor',
  vizier: 'The Vizier', emperor: 'The Emperor',
};

// Player-initiated feedback that must always be heard, budget or no budget.
// These are all rate-limited anyway, so they cannot run away with the mix.
const PRIORITY = new Set(['dash', 'hurt', 'shieldhit', 'freeze', 'aegis', 'weave', 'ability',
  'field', 'sortie', 'fighterdown', 'arcbreak', 'starfall', 'rift',
  'exhume', 'hulldrop', 'shrine', 'requiemcharge', 'snapwarn', 'snap']);

// minimum milliseconds between repeats of the same sound
const RATE_LIMIT = {
  shoot: 45, hit: 40, boom: 30, hurt: 120, shieldhit: 90,
  dash: 90, pickup: 55, bossatk: 140, summon: 250, drone: 90, pyre: 110, streakbreak: 220,
  arcup: 160, arcdown: 160, arcmend: 200, sawfire: 60, arcram: 90,
  rifttrip: 120, riftclose: 140, thread: 90, snared: 45, spent: 130,
  golem: 200, golemdown: 140, amalgam: 90,
  launch: 70, recover: 90, fighterdown: 80, rebuild: 120, fieldblock: 60,
  deflect: 70, softhit: 70, chain: 60, mine: 200, minepop: 90, wingdown: 80,
  shellfire: 90, shellburst: 60, stun: 70, arcblock: 50, weave: 120,
  incoming: 140, ramming: 110, escaped: 120, pincer: 130,
};

const SOUNDS = {
  shoot: (s, v) => {
    s.tone({ f0: rand(900, 1050), f1: 380, type: 'square', dur: 0.07, gain: 0.055 * v });
    s.noise({ dur: 0.05, gain: 0.03 * v, f0: 3000, f1: 800, type: 'highpass' });
  },
  hit: (s, v) => {
    s.tone({ f0: rand(1500, 1900), f1: 700, type: 'triangle', dur: 0.05, gain: 0.05 * v });
    s.noise({ dur: 0.05, gain: 0.05 * v, f0: 4000, f1: 1500, type: 'highpass' });
  },
  boom: (s, v) => {
    s.noise({ dur: 0.34, gain: 0.24 * v, f0: 2200, f1: 180, type: 'lowpass' });
    s.tone({ f0: 180, f1: 55, type: 'sine', dur: 0.3, gain: 0.16 * v });
  },
  boomBig: (s, v) => {
    s.noise({ dur: 0.85, gain: 0.34 * v, f0: 2600, f1: 90, type: 'lowpass' });
    s.tone({ f0: 150, f1: 38, type: 'sine', dur: 0.75, gain: 0.3 * v });
    s.tone({ f0: 90, f1: 30, type: 'triangle', dur: 0.9, gain: 0.18 * v, delay: 0.04 });
  },
  boomBoss: (s, v) => {
    s.noise({ dur: 1.6, gain: 0.4 * v, f0: 3200, f1: 60, type: 'lowpass' });
    s.tone({ f0: 200, f1: 28, type: 'sine', dur: 1.4, gain: 0.34 * v });
    for (let i = 0; i < 5; i++) {
      s.noise({ dur: 0.4, gain: 0.16 * v, f0: 1800, f1: 120, type: 'lowpass', delay: 0.12 + i * 0.13 });
    }
  },
  hurt: (s, v) => {
    s.tone({ f0: 420, f1: 90, type: 'sawtooth', dur: 0.3, gain: 0.24 * v });
    s.noise({ dur: 0.22, gain: 0.18 * v, f0: 1200, f1: 200, type: 'bandpass', q: 2 });
  },
  shieldhit: (s, v) => {
    s.tone({ f0: 1400, f1: 900, type: 'sine', dur: 0.28, gain: 0.14 * v });
    s.tone({ f0: 2100, f1: 1500, type: 'sine', dur: 0.22, gain: 0.09 * v, delay: 0.02 });
    s.noise({ dur: 0.2, gain: 0.07 * v, f0: 5000, f1: 2200, type: 'bandpass', q: 6 });
  },
  // A thruster kick: bright ignition transient, a body of air rushing past,
  // and a pitched-down thump underneath so it reads over a firefight.
  dash: (s, v) => {
    s.noise({ dur: 0.05, gain: 0.20 * v, f0: 6000, f1: 2400, type: 'highpass' });
    s.noise({ dur: 0.30, gain: 0.26 * v, f0: 420, f1: 2600, type: 'bandpass', q: 0.9 });
    s.noise({ dur: 0.22, gain: 0.14 * v, f0: 2600, f1: 500, type: 'bandpass', q: 0.9, delay: 0.09 });
    s.tone({ f0: 520, f1: 120, type: 'triangle', dur: 0.24, gain: 0.16 * v });
    s.tone({ f0: rand(150, 190), f1: 60, type: 'sine', dur: 0.20, gain: 0.13 * v, delay: 0.01 });
  },
  // A round running out of puff. Deliberately almost nothing — this happens a
  // lot, and it should read as absence rather than as an event.
  spent: (s, v) => {
    s.tone({ f0: 300, f1: 170, type: 'sine', dur: 0.06, gain: 0.018 * v });
  },
  // A strand being spun between two targets.
  thread: (s, v) => {
    s.tone({ f0: 1400, f1: 2100, type: 'sine', dur: 0.07, gain: 0.035 * v });
  },
  // A round hitting the field and giving up.
  snared: (s, v) => {
    s.tone({ f0: 620, f1: 190, type: 'sine', dur: 0.12, gain: 0.035 * v });
  },
  // The field letting go.
  snareoff: (s, v) => {
    s.tone({ f0: 420, f1: 150, type: 'triangle', dur: 0.26, gain: 0.07 * v });
    s.noise({ dur: 0.18, gain: 0.04 * v, f0: 1600, f1: 300, type: 'bandpass', q: 0.9 });
  },
  // Wreckage getting up: a grinding, gravelly heave.
  golem: (s, v) => {
    s.noise({ dur: 0.34, gain: 0.15 * v, f0: 180, f1: 60, type: 'lowpass' });
    s.tone({ f0: 90, f1: 180, type: 'sawtooth', dur: 0.28, gain: 0.11 * v });
    s.tone({ f0: 300, f1: 140, type: 'triangle', dur: 0.18, gain: 0.06 * v, delay: 0.10 });
  },
  golemdown: (s, v) => {
    s.noise({ dur: 0.22, gain: 0.13 * v, f0: 900, f1: 120, type: 'lowpass' });
    s.tone({ f0: 160, f1: 50, type: 'square', dur: 0.20, gain: 0.08 * v });
  },
  // A crewmate's wreck falling away — a slow, mournful two-note toll.
  hulldrop: (s, v) => {
    s.tone({ f0: 300, f1: 210, type: 'sine', dur: 0.42, gain: 0.09 * v });
    s.tone({ f0: 200, f1: 140, type: 'sine', dur: 0.50, gain: 0.07 * v, delay: 0.16 });
  },
  // And somebody being pulled back out of one.
  exhume: (s, v) => {
    s.tone({ f0: 160, f1: 640, type: 'triangle', dur: 0.34, gain: 0.14 * v });
    s.tone({ f0: 320, f1: 960, type: 'sine', dur: 0.30, gain: 0.10 * v, delay: 0.06 });
    s.noise({ dur: 0.20, gain: 0.07 * v, f0: 400, f1: 3000, type: 'bandpass', q: 0.8 });
  },
  // The shrine going down, standing, and finally guttering out.
  shrine: (s, v) => {
    s.tone({ f0: 60, f1: 40, type: 'sawtooth', dur: 0.70, gain: 0.17 * v });
    s.tone({ f0: 480, f1: 120, type: 'triangle', dur: 0.40, gain: 0.10 * v });
    s.noise({ dur: 0.50, gain: 0.09 * v, f0: 200, f1: 1400, type: 'bandpass', q: 0.6 });
  },
  // A press that could not be paid for. Flat and short — a refusal, not an event.
  nochoir: (s, v) => {
    s.tone({ f0: 210, f1: 150, type: 'square', dur: 0.09, gain: 0.05 * v });
  },
  // A full Choir collapsing inward and resolving as a fresh Requiem charge.
  snapwarn: (s, v) => {      // a gauntlet drinking everything in the room
    s.tone({ f0: 70, f1: 520, type: 'sawtooth', dur: 1.25, gain: 0.10 * v });
    s.tone({ f0: 210, f1: 1560, type: 'sine', dur: 1.25, gain: 0.07 * v });
  },
  snap: (s, v) => {          // one dry click, then the floor drops out
    s.noise({ dur: 0.05, gain: 0.55 * v, f0: 3800, f1: 1400, type: 'bandpass', q: 1.2 });
    s.tone({ f0: 1500, f1: 260, type: 'square', dur: 0.05, gain: 0.16 * v });
    s.tone({ f0: 88, f1: 26, type: 'sine', dur: 1.6, gain: 0.34 * v, delay: 0.09 });
    s.noise({ dur: 1.1, gain: 0.12 * v, f0: 2600, f1: 300, type: 'bandpass', q: 0.5, delay: 0.25 });
  },
  requiemcharge: (s, v) => {
    s.tone({ f0: 110, f1: 760, type: 'sawtooth', dur: 0.55, gain: 0.13 * v });
    s.tone({ f0: 330, f1: 1320, type: 'sine', dur: 0.48, gain: 0.10 * v, delay: 0.08 });
    s.noise({ dur: 0.38, gain: 0.10 * v, f0: 280, f1: 3200, type: 'bandpass', q: 0.8 });
  },
  shrineoff: (s, v) => {
    s.tone({ f0: 220, f1: 60, type: 'triangle', dur: 0.40, gain: 0.07 * v });
  },
  totempulse: (s, v) => {
    s.tone({ f0: 440, f1: 660, type: 'sine', dur: 0.22, gain: 0.06 * v });
    s.tone({ f0: 660, f1: 880, type: 'sine', dur: 0.30, gain: 0.04 * v, delay: 0.08 });
  },
  // A body launched by the shrine.
  amalgam: (s, v) => {
    s.tone({ f0: 220, f1: 480, type: 'square', dur: 0.12, gain: 0.055 * v });
    s.noise({ dur: 0.09, gain: 0.05 * v, f0: 700, f1: 2200, type: 'bandpass', q: 1.0 });
  },
  // A rift tearing open: a swallow, then the far end ringing.
  rift: (s, v) => {
    s.tone({ f0: 900, f1: 180, type: 'sine', dur: 0.20, gain: 0.13 * v });
    s.tone({ f0: 220, f1: 1400, type: 'triangle', dur: 0.22, gain: 0.10 * v, delay: 0.07 });
    s.noise({ dur: 0.16, gain: 0.10 * v, f0: 400, f1: 3600, type: 'bandpass', q: 0.8 });
  },
  // Somebody else taking the lane.
  rifttrip: (s, v) => {
    s.tone({ f0: 380, f1: 1050, type: 'sine', dur: 0.14, gain: 0.08 * v });
    s.noise({ dur: 0.08, gain: 0.05 * v, f0: 900, f1: 2800, type: 'bandpass', q: 1.1 });
  },
  // And it closing behind them.
  riftclose: (s, v) => {
    s.tone({ f0: 520, f1: 130, type: 'sine', dur: 0.18, gain: 0.055 * v });
  },
  // The throne winding up. Long, low and unhurried — you are meant to hear it
  // over everything else and know you have about a second.
  starfall: (s, v) => {
    s.tone({ f0: 70, f1: 42, type: 'sawtooth', dur: 1.15, gain: 0.20 * v });
    s.tone({ f0: 140, f1: 900, type: 'triangle', dur: 1.05, gain: 0.13 * v });
    s.tone({ f0: 210, f1: 1350, type: 'sine', dur: 1.05, gain: 0.09 * v, delay: 0.06 });
    s.noise({ dur: 1.1, gain: 0.10 * v, f0: 200, f1: 3400, type: 'bandpass', q: 0.7 });
    s.tone({ f0: 1200, f1: 300, type: 'square', dur: 0.22, gain: 0.10 * v, delay: 1.05 });
  },
  // A hull bouncing off a raised panel.
  arcram: (s, v) => {
    s.tone({ f0: 260, f1: 90, type: 'square', dur: 0.14, gain: 0.11 * v });
    s.noise({ dur: 0.09, gain: 0.12 * v, f0: 2600, f1: 700, type: 'bandpass', q: 1.0 });
  },
  // A sabotage ring letting go.
  sawfire: (s, v) => {
    s.tone({ f0: 700, f1: 1250, type: 'sine', dur: 0.10, gain: 0.05 * v });
  },
  // A shield panel giving out: a sharp crack, then the hum collapsing.
  arcbreak: (s, v) => {
    s.noise({ dur: 0.06, gain: 0.22 * v, f0: 5200, f1: 1400, type: 'highpass' });
    s.tone({ f0: 300, f1: 70, type: 'sawtooth', dur: 0.30, gain: 0.16 * v });
    s.tone({ f0: 940, f1: 210, type: 'triangle', dur: 0.20, gain: 0.10 * v, delay: 0.02 });
  },
  // And one coming back: a soft rising latch.
  arcmend: (s, v) => {
    s.tone({ f0: 340, f1: 660, type: 'sine', dur: 0.16, gain: 0.075 * v });
    s.noise({ dur: 0.05, gain: 0.035 * v, f0: 1200, f1: 3200, type: 'bandpass', q: 1.2 });
  },
  // The barrier coming up, and going away again.
  arcup: (s, v) => {
    s.tone({ f0: 180, f1: 480, type: 'triangle', dur: 0.18, gain: 0.10 * v });
    s.noise({ dur: 0.10, gain: 0.06 * v, f0: 700, f1: 2600, type: 'bandpass', q: 0.8 });
  },
  arcdown: (s, v) => {
    s.tone({ f0: 480, f1: 170, type: 'triangle', dur: 0.16, gain: 0.075 * v });
  },
  // A marksman's run coming apart: a rung falling away, then nothing.
  streakbreak: (s, v) => {
    s.tone({ f0: 880, f1: 440, type: 'triangle', dur: 0.10, gain: 0.10 * v });
    s.tone({ f0: 440, f1: 190, type: 'sine', dur: 0.16, gain: 0.085 * v, delay: 0.07 });
    s.noise({ dur: 0.05, gain: 0.04 * v, f0: 1800, f1: 500, type: 'bandpass', q: 1.1 });
  },
  // A refit signed over to a crewmate — a stamp and a rising confirmation.
  gift: (s, v) => {
    s.tone({ f0: 520, f1: 780, type: 'triangle', dur: 0.12, gain: 0.09 * v });
    s.tone({ f0: 780, f1: 1170, type: 'triangle', dur: 0.14, gain: 0.08 * v, delay: 0.09 });
    s.noise({ dur: 0.05, gain: 0.05 * v, f0: 4200, f1: 2000, type: 'highpass' });
  },

  // Starcoin settling: a till, then a rising fanfare if it paid.
  payout: (s, v) => {
    s.tone({ f0: 900, f1: 1300, type: 'square', dur: 0.08, gain: 0.07 * v });
    [0, 1, 2].forEach(i => s.tone({
      f0: 700 + i * 260, f1: 900 + i * 300,
      type: 'triangle', dur: 0.14, gain: 0.09 * v, delay: 0.07 + i * 0.08,
    }));
  },
  // ...or a sagging one if it did not.
  payoutdown: (s, v) => {
    s.tone({ f0: 900, f1: 500, type: 'square', dur: 0.08, gain: 0.07 * v });
    [0, 1, 2].forEach(i => s.tone({
      f0: 620 - i * 130, f1: 480 - i * 110,
      type: 'triangle', dur: 0.18, gain: 0.09 * v, delay: 0.07 + i * 0.09,
    }));
  },

  // A coin on the bar and glasses touching — you tipped the server.
  tip: (s, v) => {
    s.tone({ f0: rand(2200, 2600), f1: 1900, type: 'sine', dur: 0.5, gain: 0.08 * v });
    s.tone({ f0: rand(2900, 3300), f1: 2500, type: 'sine', dur: 0.44, gain: 0.06 * v, delay: 0.05 });
    s.noise({ dur: 0.05, gain: 0.05 * v, f0: 5000, f1: 3000, type: 'highpass' });
  },

  // --- the Vanguard -------------------------------------------------------
  // A catapult shot: steam, then the fighter tearing away off the deck.
  launch: (s, v) => {
    s.noise({ dur: 0.13, gain: 0.13 * v, f0: 1800, f1: 5200, type: 'bandpass', q: 1.1 });
    s.tone({ f0: 240, f1: 900, type: 'sawtooth', dur: 0.16, gain: 0.08 * v });
  },
  // Trap caught, fighter aboard — a soft double clunk.
  recover: (s, v) => {
    s.tone({ f0: 420, f1: 210, type: 'triangle', dur: 0.09, gain: 0.07 * v });
    s.tone({ f0: 250, f1: 140, type: 'sine', dur: 0.1, gain: 0.05 * v, delay: 0.06 });
  },
  fighterdown: (s, v) => {
    s.noise({ dur: 0.26, gain: 0.16 * v, f0: 1600, f1: 200, type: 'lowpass' });
    s.tone({ f0: 700, f1: 90, type: 'sawtooth', dur: 0.24, gain: 0.09 * v });
  },
  // A replacement rolled up out of the hangar.
  rebuild: (s, v) => {
    s.tone({ f0: 300, f1: 620, type: 'triangle', dur: 0.14, gain: 0.07 * v });
    s.tone({ f0: 620, f1: 900, type: 'sine', dur: 0.1, gain: 0.05 * v, delay: 0.1 });
  },
  // The forcefield slamming up around the carrier.
  field: (s, v) => {
    s.tone({ f0: 90, f1: 300, type: 'sine', dur: 0.4, gain: 0.16 * v });
    s.tone({ f0: 700, f1: 1500, type: 'triangle', dur: 0.3, gain: 0.09 * v });
    s.noise({ dur: 0.34, gain: 0.11 * v, f0: 400, f1: 2600, type: 'bandpass', q: 2.4 });
  },
  fieldblock: (s, v) => {
    s.tone({ f0: rand(1500, 2100), f1: 900, type: 'sine', dur: 0.06, gain: 0.05 * v });
  },
  // Every catapult firing at once.
  sortie: (s, v) => {
    [0, 0.06, 0.12, 0.18].forEach((d, i) => {
      s.noise({ dur: 0.14, gain: 0.13 * v, f0: 1500 + i * 350, f1: 5200, type: 'bandpass', q: 1.1, delay: d });
      s.tone({ f0: 220 + i * 60, f1: 1000, type: 'sawtooth', dur: 0.18, gain: 0.07 * v, delay: d });
    });
  },

  // Pyre Doctrine landing on a burning target — a dry flare-up, not a boom.
  pyre: (s, v) => {
    s.noise({ dur: 0.16, gain: 0.13 * v, f0: 900, f1: 3400, type: 'bandpass', q: 1.6 });
    s.tone({ f0: rand(320, 420), f1: 1250, type: 'sawtooth', dur: 0.11, gain: 0.06 * v });
  },
  spawn: (s, v) => {
    [440, 660, 880].forEach((f, i) =>
      s.tone({ f0: f, f1: f * 1.5, type: 'triangle', dur: 0.16, gain: 0.12 * v, delay: i * 0.07 }));
  },
  pickup: (s, v) => {
    s.tone({ f0: 1050, f1: 1600, type: 'square', dur: 0.09, gain: 0.09 * v });
  },
  pickupHeal: (s, v) => {
    [660, 880, 1320].forEach((f, i) =>
      s.tone({ f0: f, f1: f, type: 'sine', dur: 0.16, gain: 0.12 * v, delay: i * 0.055 }));
  },
  pickupLife: (s, v) => {
    [523, 659, 784, 1046].forEach((f, i) =>
      s.tone({ f0: f, f1: f, type: 'square', dur: 0.15, gain: 0.11 * v, delay: i * 0.07 }));
  },
  clear: (s, v) => {
    [523, 659, 784, 1046, 1318].forEach((f, i) =>
      s.tone({ f0: f, f1: f, type: 'triangle', dur: 0.26, gain: 0.13 * v, delay: i * 0.09 }));
  },
  boss: (s, v) => {
    s.tone({ f0: 60, f1: 42, type: 'sawtooth', dur: 1.8, gain: 0.26 * v });
    s.tone({ f0: 300, f1: 1100, type: 'sawtooth', dur: 1.1, gain: 0.12 * v });
    s.tone({ f0: 1100, f1: 300, type: 'sawtooth', dur: 1.0, gain: 0.12 * v, delay: 1.0 });
    s.noise({ dur: 1.6, gain: 0.14 * v, f0: 200, f1: 60, type: 'lowpass' });
  },
  bossphase: (s, v) => {
    s.tone({ f0: 900, f1: 140, type: 'sawtooth', dur: 0.7, gain: 0.2 * v });
    s.noise({ dur: 0.7, gain: 0.16 * v, f0: 2400, f1: 200, type: 'lowpass' });
  },
  bossatk: (s, v) => {
    s.tone({ f0: 320, f1: 120, type: 'sawtooth', dur: 0.26, gain: 0.1 * v });
    s.noise({ dur: 0.24, gain: 0.08 * v, f0: 900, f1: 200, type: 'lowpass' });
  },
  summon: (s, v) => {
    for (let i = 0; i < 4; i++) {
      s.tone({ f0: 300 + i * 90, f1: 900 + i * 120, type: 'square', dur: 0.13, gain: 0.07 * v, delay: i * 0.06 });
    }
  },
  pick: (s, v) => {
    s.tone({ f0: 780, f1: 780, type: 'square', dur: 0.09, gain: 0.12 * v });
    s.tone({ f0: 1170, f1: 1170, type: 'square', dur: 0.16, gain: 0.12 * v, delay: 0.08 });
  },
  click: (s, v) => {
    s.tone({ f0: 900, f1: 1300, type: 'square', dur: 0.05, gain: 0.07 * v });
  },
  levelup: (s, v) => {
    [392, 523, 659].forEach((f, i) =>
      s.tone({ f0: f, f1: f, type: 'sawtooth', dur: 0.2, gain: 0.1 * v, delay: i * 0.08 }));
  },
  win: (s, v) => {
    [523, 659, 784, 1046, 1318, 1568].forEach((f, i) =>
      s.tone({ f0: f, f1: f, type: 'square', dur: 0.34, gain: 0.14 * v, delay: i * 0.13 }));
  },
  lose: (s, v) => {
    [440, 392, 330, 220].forEach((f, i) =>
      s.tone({ f0: f, f1: f * 0.92, type: 'sawtooth', dur: 0.5, gain: 0.15 * v, delay: i * 0.22 }));
    s.noise({ dur: 1.6, gain: 0.12 * v, f0: 600, f1: 60, type: 'lowpass', delay: 0.2 });
  },

  // --- armour, guards and trickery -------------------------------------
  deflect: (s, v) => {   // hit something you currently cannot hurt
    s.tone({ f0: 260, f1: 190, type: 'square', dur: 0.09, gain: 0.09 * v });
    s.noise({ dur: 0.08, gain: 0.07 * v, f0: 900, f1: 300, type: 'bandpass', q: 4 });
  },
  softhit: (s, v) => {   // shielded by a Warder — damage got soaked
    s.tone({ f0: 700, f1: 460, type: 'sine', dur: 0.07, gain: 0.05 * v });
  },
  aegis: (s, v) => {     // the Warden raises its ring
    s.tone({ f0: 180, f1: 420, type: 'sawtooth', dur: 0.7, gain: 0.16 * v });
    [0, 0.09, 0.18, 0.27].forEach((d, i) =>
      s.tone({ f0: 520 + i * 130, f1: 520 + i * 130, type: 'square', dur: 0.12, gain: 0.08 * v, delay: d }));
  },
  decoy: (s, v) => {
    s.tone({ f0: 900, f1: 300, type: 'triangle', dur: 0.4, gain: 0.12 * v });
    s.tone({ f0: 880, f1: 320, type: 'triangle', dur: 0.4, gain: 0.1 * v, delay: 0.06 });
  },
  decoypop: (s, v) => {
    s.tone({ f0: 620, f1: 1400, type: 'sine', dur: 0.22, gain: 0.11 * v });
    s.noise({ dur: 0.2, gain: 0.09 * v, f0: 3000, f1: 900, type: 'highpass' });
  },
  blink: (s, v) => {
    s.tone({ f0: 1500, f1: 250, type: 'sine', dur: 0.26, gain: 0.11 * v });
    s.noise({ dur: 0.22, gain: 0.08 * v, f0: 4000, f1: 400, type: 'bandpass', q: 3 });
  },
  charge: (s, v) => {    // the Praetor winds up a ram
    s.tone({ f0: 120, f1: 520, type: 'sawtooth', dur: 0.75, gain: 0.2 * v });
    s.noise({ dur: 0.7, gain: 0.14 * v, f0: 300, f1: 2400, type: 'bandpass', q: 1.5 });
  },
  mine: (s, v) => {
    s.tone({ f0: 700, f1: 700, type: 'square', dur: 0.06, gain: 0.07 * v });
    s.tone({ f0: 700, f1: 700, type: 'square', dur: 0.06, gain: 0.07 * v, delay: 0.16 });
  },
  minepop: (s, v) => {
    s.noise({ dur: 0.4, gain: 0.2 * v, f0: 2600, f1: 200, type: 'lowpass' });
    s.tone({ f0: 220, f1: 60, type: 'sine', dur: 0.35, gain: 0.15 * v });
  },
  sabotage: (s, v) => {
    s.tone({ f0: 300, f1: 1200, type: 'square', dur: 0.3, gain: 0.1 * v });
    s.tone({ f0: 1200, f1: 300, type: 'square', dur: 0.3, gain: 0.1 * v, delay: 0.12 });
  },
  hex: (s, v) => {       // a system just went offline on your ship
    s.tone({ f0: 520, f1: 130, type: 'sawtooth', dur: 0.5, gain: 0.2 * v });
    s.noise({ dur: 0.45, gain: 0.14 * v, f0: 1800, f1: 160, type: 'lowpass' });
    s.tone({ f0: 90, f1: 70, type: 'square', dur: 0.5, gain: 0.1 * v, delay: 0.05 });
  },
  phase: (s, v) => {     // Phantom Protocol triggers
    s.tone({ f0: 400, f1: 2000, type: 'sine', dur: 0.35, gain: 0.12 * v });
    s.noise({ dur: 0.3, gain: 0.07 * v, f0: 800, f1: 6000, type: 'bandpass', q: 2 });
  },
  chain: (s, v) => {
    s.tone({ f0: rand(1800, 2400), f1: rand(700, 1100), type: 'sawtooth', dur: 0.09, gain: 0.06 * v });
  },
  // --- running battles ---------------------------------------------------
  ascend: (s, v) => {      // the Emperor refuses to die
    [110, 146, 220].forEach((f, i) =>
      s.tone({ f0: f, f1: f * 0.5, type: 'sawtooth', dur: 1.8, gain: 0.22 * v, delay: i * 0.05 }));
    [1319, 1568, 2093].forEach((f, i) =>
      s.tone({ f0: f * 0.5, f1: f, type: 'square', dur: 0.9, gain: 0.12 * v, delay: 0.5 + i * 0.14 }));
    s.noise({ dur: 2.2, gain: 0.2 * v, f0: 120, f1: 4000, type: 'bandpass', q: 0.8 });
  },
  rescue: (s, v) => {      // a captured escort joins your wing
    [523, 784, 1046, 1568].forEach((f, i) =>
      s.tone({ f0: f, f1: f * 1.25, type: 'triangle', dur: 0.3, gain: 0.13 * v, delay: i * 0.08 }));
  },
  shieldup: (s, v) => {
    s.tone({ f0: 700, f1: 1500, type: 'sine', dur: 0.26, gain: 0.09 * v });
    s.noise({ dur: 0.22, gain: 0.05 * v, f0: 1200, f1: 5000, type: 'bandpass', q: 3 });
  },
  pincer: (s, v) => {
    s.tone({ f0: 300, f1: 620, type: 'sawtooth', dur: 0.22, gain: 0.1 * v });
    s.tone({ f0: 620, f1: 300, type: 'sawtooth', dur: 0.22, gain: 0.1 * v, delay: 0.04 });
  },
  ambush: (s, v) => {      // the sector turned out to be a trap
    [0, 0.34, 0.68].forEach(d => {
      s.tone({ f0: 740, f1: 990, type: 'square', dur: 0.22, gain: 0.17 * v, delay: d });
      s.tone({ f0: 494, f1: 660, type: 'square', dur: 0.22, gain: 0.12 * v, delay: d + 0.16 });
    });
    s.noise({ dur: 1.1, gain: 0.09 * v, f0: 300, f1: 90, type: 'lowpass' });
  },
  incoming: (s, v) => {    // something is about to come through that corner
    s.tone({ f0: 880, f1: 880, type: 'square', dur: 0.07, gain: 0.07 * v });
    s.tone({ f0: 660, f1: 660, type: 'square', dur: 0.07, gain: 0.06 * v, delay: 0.1 });
  },
  ramming: (s, v) => {
    s.noise({ dur: 0.3, gain: 0.1 * v, f0: 500, f1: 2600, type: 'bandpass', q: 1.4 });
    s.tone({ f0: 180, f1: 520, type: 'sawtooth', dur: 0.26, gain: 0.08 * v });
  },
  escaped: (s, v) => {     // that one got away, and took its salvage with it
    s.tone({ f0: 520, f1: 300, type: 'sine', dur: 0.16, gain: 0.05 * v });
  },

  // --- ship abilities ----------------------------------------------------
  ability: (s, v) => {     // the charge going in
    s.tone({ f0: 220, f1: 880, type: 'square', dur: 0.28, gain: 0.14 * v });
    s.noise({ dur: 0.3, gain: 0.1 * v, f0: 400, f1: 4000, type: 'bandpass', q: 1.5 });
  },
  freeze: (s, v) => {      // Stasis Wash — everything stops
    s.tone({ f0: 1800, f1: 240, type: 'sine', dur: 0.9, gain: 0.2 * v });
    [1568, 2093, 2637].forEach((f, i) =>
      s.tone({ f0: f, f1: f, type: 'triangle', dur: 0.5, gain: 0.1 * v, delay: i * 0.06 }));
    s.noise({ dur: 0.8, gain: 0.1 * v, f0: 6000, f1: 500, type: 'lowpass' });
  },
  weave: (s, v) => {       // Weave of Life
    [523, 659, 784, 1046].forEach((f, i) =>
      s.tone({ f0: f, f1: f * 1.5, type: 'sine', dur: 0.4, gain: 0.11 * v, delay: i * 0.07 }));
  },
  arcblock: (s, v) => {
    s.tone({ f0: rand(900, 1300), f1: rand(400, 600), type: 'sine', dur: 0.07, gain: 0.05 * v });
  },
  stun: (s, v) => {
    s.tone({ f0: 1400, f1: 2600, type: 'square', dur: 0.09, gain: 0.07 * v });
    s.noise({ dur: 0.12, gain: 0.05 * v, f0: 4000, f1: 1200, type: 'bandpass', q: 5 });
  },

  // --- rewards and the starbase ----------------------------------------
  medal: (s, v) => {
    [784, 988, 1319, 1568].forEach((f, i) =>
      s.tone({ f0: f, f1: f, type: 'triangle', dur: 0.4, gain: 0.14 * v, delay: i * 0.11 }));
  },
  starbase: (s, v) => {
    [523, 698, 880].forEach((f, i) =>
      s.tone({ f0: f, f1: f, type: 'sine', dur: 0.5, gain: 0.11 * v, delay: i * 0.1 }));
  },
  buy: (s, v) => {
    s.tone({ f0: 1000, f1: 1500, type: 'square', dur: 0.07, gain: 0.1 * v });
    s.tone({ f0: 1500, f1: 2000, type: 'square', dur: 0.09, gain: 0.09 * v, delay: 0.06 });
  },
  nofunds: (s, v) => {
    s.tone({ f0: 300, f1: 190, type: 'square', dur: 0.16, gain: 0.12 * v });
  },

  // --- artillery --------------------------------------------------------
  shellfire: (s, v) => {   // the thump of a shell leaving the tube
    s.tone({ f0: 150, f1: 70, type: 'square', dur: 0.16, gain: 0.12 * v });
    s.noise({ dur: 0.18, gain: 0.09 * v, f0: 900, f1: 200, type: 'lowpass' });
  },
  shellburst: (s, v) => {  // and the crater it leaves
    s.noise({ dur: 0.6, gain: 0.3 * v, f0: 2400, f1: 90, type: 'lowpass' });
    s.tone({ f0: 190, f1: 42, type: 'sine', dur: 0.5, gain: 0.26 * v });
    s.tone({ f0: 80, f1: 34, type: 'triangle', dur: 0.6, gain: 0.16 * v, delay: 0.03 });
  },

  // --- escorts and contracts -------------------------------------------
  wingup: (s, v) => {      // an escort joins formation
    [523, 784].forEach((f, i) =>
      s.tone({ f0: f, f1: f * 1.5, type: 'triangle', dur: 0.2, gain: 0.11 * v, delay: i * 0.09 }));
    s.noise({ dur: 0.25, gain: 0.06 * v, f0: 600, f1: 2600, type: 'bandpass', q: 2 });
  },
  wingdown: (s, v) => {    // and takes the hit meant for you
    s.tone({ f0: 620, f1: 140, type: 'sawtooth', dur: 0.36, gain: 0.18 * v });
    s.noise({ dur: 0.34, gain: 0.16 * v, f0: 2000, f1: 200, type: 'lowpass' });
  },
  contract: (s, v) => {    // signed
    s.tone({ f0: 440, f1: 440, type: 'square', dur: 0.1, gain: 0.1 * v });
    s.tone({ f0: 660, f1: 660, type: 'square', dur: 0.14, gain: 0.1 * v, delay: 0.09 });
    s.tone({ f0: 880, f1: 880, type: 'square', dur: 0.2, gain: 0.1 * v, delay: 0.19 });
  },
  contractdone: (s, v) => {
    [659, 880, 1046, 1319].forEach((f, i) =>
      s.tone({ f0: f, f1: f, type: 'triangle', dur: 0.34, gain: 0.14 * v, delay: i * 0.1 }));
  },
  contractfail: (s, v) => {
    [392, 330, 262].forEach((f, i) =>
      s.tone({ f0: f, f1: f * 0.94, type: 'sawtooth', dur: 0.34, gain: 0.13 * v, delay: i * 0.14 }));
  },
};

// ---------------------------------------------------------------------------
// Public facade
// ---------------------------------------------------------------------------
export class AudioDirector {
  constructor() {
    this.music = new MusicPlayer();
    this.sfx = new SfxBank();
    this.tracks = { menu: null, game: [] };
    this.bossTrack = null;
    this.playlist = [];
    this.queue = [];
    this.sectorTrack = null;
    this.ready = false;
    this.unlocked = false;
    this.onTrack = null;      // (title, kind) => void — for the now-playing toast
  }

  _announce(title, kind) {
    this.nowPlaying = title;
    if (title && this.onTrack) this.onTrack(title, kind);
  }

  async load() {
    try {
      const r = await fetch('/api/tracks');
      this.tracks = await r.json();
    } catch { this.tracks = { menu: null, starbase: [], bosses: {}, game: [] }; }
    if (typeof this.tracks.starbase === 'string') this.tracks.starbase = [this.tracks.starbase];
    this.tracks.starbase ||= [];

    const game = this.tracks.game || [];
    this.bossTracks = this.tracks.bosses || {};
    const named = Object.keys(this.bossTracks).length > 0;

    if (this.tracks.bossSpare) {
      // a spare "Boss - …" file covers any encounter without its own theme
      this.playlist = game.slice();
      this.bossTrack = { url: this.tracks.bossSpare, title: 'Boss' };
    } else if (named) {
      // every boss has its own file — the whole rotation stays in play
      this.playlist = game.slice();
      this.bossTrack = null;
    } else if (game.length > 1) {
      // no dedicated boss files: hold the last track back for Wardens
      const idx = game.length - 1;
      this.bossTrack = game[idx];
      this.playlist = game.filter((_, i) => i !== idx);
    } else {
      this.bossTrack = game[0] || null;
      this.playlist = game.slice();
    }
    this.ready = true;
    return this.tracks;
  }

  /** Browsers block audio until a gesture; call this from the first one. */
  unlock() {
    if (this.unlocked) return;
    this.unlocked = true;
    this.sfx.init();
    this.music.unlock();
  }

  _shuffle() {
    const pool = this.playlist.slice();
    for (let i = pool.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    // avoid replaying the track that just finished back-to-back
    if (pool.length > 1 && this.sectorTrack && pool[0].url === this.sectorTrack) {
      pool.push(pool.shift());
    }
    this.queue = pool;
  }

  menu() {
    this.sectorTrack = null;
    if (this.tracks.menu) this.music.play(this.tracks.menu);
    else this.music.stop();
  }

  /** The Starbase has its own lounge tracks — one picked per visit. */
  starbase() {
    const list = this.tracks.starbase || [];
    if (!list.length) return;
    let url = list[(Math.random() * list.length) | 0];
    if (list.length > 1 && url === this._lastStarbase) {
      url = list[(list.indexOf(url) + 1) % list.length];
    }
    this._lastStarbase = url;
    this.sectorTrack = url;
    this.music.play(url, { fade: 1.0 });
    const name = decodeURIComponent(url.split('/').pop() || '').replace(/\.[^.]+$/, '');
    this._announce(name || 'Starbase', 'starbase');
  }

  /**
   * Called on every sector change. `bossId` (warden/preator/vizier/emperor)
   * selects that encounter's theme; otherwise we pull from the rotation.
   */
  sector(level, bossId) {
    if (bossId && this.bossTracks?.[bossId]) {
      const url = this.bossTracks[bossId];
      this.sectorTrack = url;
      this.music.play(url, { fade: 0.8 });
      this._announce(BOSS_TITLES[bossId] || 'Boss', 'boss');
      return;
    }
    if (bossId && this.bossTrack) {
      this.sectorTrack = this.bossTrack.url;
      this.music.play(this.bossTrack.url, { fade: 0.9 });
      this._announce(this.bossTrack.title, 'boss');
      return;
    }
    if (!this.playlist.length) return;
    if (!this.queue.length) this._shuffle();
    const t = this.queue.shift();
    this.sectorTrack = t.url;
    this.music.play(t.url, { fade: 1.2 });
    this._announce(t.title, 'sector');
  }

  stopMusic() { this.music.stop(); }

  play(name, v = 1) { this.sfx.play(name, v); }

  /** Turn a server event stream into sound. `mine` is the local colour index. */
  handleEvents(events, mine) {
    for (const e of events) {
      const own = e.c === mine;
      switch (e.t) {
        case 'shoot': this.play('shoot', own ? 1 : 0.45); break;
        case 'hit': this.play('hit', own ? 0.9 : 0.55); break;
        case 'boom':
          if (e.big === 2) this.play('boomBoss', 1);
          else if (e.big === 1) this.play('boomBig', own ? 1 : 0.8);
          else this.play('boom', 0.8);
          break;
        case 'hurt': this.play('hurt', own ? 1 : 0.6); break;
        case 'fate':
        case 'shieldhit': this.play('shieldhit', own ? 1 : 0.6); break;
        case 'dash': this.play('dash', own ? 0.9 : 0.4); break;
        case 'spawn': this.play('spawn', own ? 1 : 0.6); break;
        case 'pickup':
          this.play(e.k === 'heal' ? 'pickupHeal' : e.k === 'life' ? 'pickupLife' : 'pickup', 1);
          break;
        case 'clear': this.play('clear', 1); break;
        case 'boss': this.play('boss', 1); break;
        case 'bossphase': this.play('bossphase', 1); break;
        case 'bossatk': this.play('bossatk', 0.7); break;
        case 'summon': this.play('summon', 0.8); break;
        case 'pick': this.play('pick', 1); break;
        case 'runend': this.play(e.won ? 'win' : 'lose', 1); break;
        // support, guards and the Vizier's bag of tricks
        case 'deflect': this.play('deflect', 0.8); break;
        case 'softhit': this.play('softhit', 0.7); break;
        case 'aegis': this.play('aegis', 1); break;
        case 'decoy': this.play('decoy', 1); break;
        case 'decoypop': this.play('decoypop', 1); break;
        case 'blink': this.play('blink', 0.9); break;
        // only your own run breaking is worth hearing
        case 'streakbreak': if (own) this.play('streakbreak', 1); break;
        case 'golem': this.play('golem', own ? 1 : 0.5); break;
        case 'golemdown': this.play('golemdown', own ? 0.9 : 0.45); break;
        case 'hulldrop': this.play('hulldrop', 1); break;
        case 'exhume': this.play('exhume', 1); break;
        case 'shrine': this.play('shrine', 1); break;
        case 'nochoir': if (own) this.play('nochoir', 0.7); break;
        case 'requiemcharge': if (own) this.play('requiemcharge', 1); break;
        case 'partdown': this.play('arcbreak', own ? 1 : 0.5); break;
        case 'desync': this.play('phase', own ? 0.9 : 0.45); break;
        case 'sunrise': this.play('ability', own ? 1 : 0.55); break;
        case 'sunset': this.play('phase', own ? 0.7 : 0.35); break;
        case 'shrineoff': if (own) this.play('shrineoff', 0.6); break;
        case 'totempulse': this.play('totempulse', 0.65); break;
        case 'totemdown': this.play('golemdown', 0.65); break;
        case 'amalgam': this.play('amalgam', own ? 0.7 : 0.35); break;
        case 'spent': if (own) this.play('spent', 0.25); break;
        case 'thread': this.play('thread', 0.35); break;
        case 'snared': this.play('snared', 0.3); break;
        case 'snareoff': if (own) this.play('snareoff', 0.7); break;
        case 'rift': this.play('rift', own ? 1 : 0.5); break;
        case 'rifttrip': this.play('rifttrip', own ? 0.9 : 0.45); break;
        case 'riftclose': this.play('riftclose', 0.4); break;
        case 'starfall': this.play('starfall', 1); break;
        case 'arcram': this.play('arcram', own ? 0.9 : 0.45); break;
        case 'sawfire': this.play('sawfire', 0.5); break;
        case 'arcbreak': this.play('arcbreak', own ? 1 : 0.55); break;
        case 'arcmend': if (own) this.play('arcmend', 0.8); break;
        case 'arcup': this.play('arcup', own ? 0.85 : 0.4); break;
        case 'arcdown': if (own) this.play('arcdown', 0.6); break;
        case 'charge': this.play('charge', 1); break;
        case 'mine': this.play('mine', 0.8); break;
        case 'minepop': this.play('minepop', 0.9); break;
        case 'shellfire': this.play('shellfire', 0.7); break;
        case 'shellburst': this.play('shellburst', 1); break;
        case 'sabotage': this.play('sabotage', 0.9); break;
        case 'hex': this.play('hex', own ? 1 : 0.5); break;
        case 'phase': this.play('phase', own ? 1 : 0.5); break;
        case 'chain': this.play('chain', 0.7); break;
        case 'stun': this.play('stun', 0.7); break;
        case 'pyre': this.play('pyre', own ? 0.8 : 0.35); break;
        case 'launch': this.play('launch', own ? 0.7 : 0.3); break;
        case 'recover': this.play('recover', own ? 0.55 : 0.22); break;
        case 'fighterdown': this.play('fighterdown', own ? 0.9 : 0.4); break;
        case 'rebuild': this.play('rebuild', own ? 0.7 : 0.3); break;
        case 'field': this.play('field', own ? 1 : 0.5); break;
        case 'fieldblock': this.play('fieldblock', own ? 0.5 : 0.2); break;
        case 'sortie': this.play('sortie', own ? 1 : 0.5); break;
        case 'tip': this.play('tip', 1); break;
        // the whole crew hears an award land, the instant it lands
        case 'achieve': this.play('medal', 1); break;
        case 'payout': this.play(e.up ? 'payout' : 'payoutdown', 1); break;
        case 'gift': this.play('gift', own ? 1 : 0.6); break;
        case 'ambush': this.play('ambush', 1); break;
        case 'bounty': this.play('medal', 1); break;
        case 'snapwarn': this.play('snapwarn', own ? 1 : 0.7); break;
        case 'snap': this.play('snap', 1); this.music.duck(); break;
        case 'supernova': this.play('boomBoss', 1); break;
        case 'ascend': this.play('ascend', 1); break;
        case 'pincer': this.play('pincer', 0.7); break;
        case 'rescue': this.play('rescue', 1); break;
        case 'shieldup': this.play('shieldup', own ? 0.9 : 0.5); break;
        case 'undock': this.play('click', 1); break;
        case 'incoming': this.play('incoming', 0.8); break;
        case 'ramming': this.play('ramming', 0.6); break;
        case 'escaped': this.play('escaped', 0.4); break;
        case 'ability': this.play('ability', 1); break;
        case 'freeze': this.play('freeze', 1); break;
        case 'weave': this.play('weave', own ? 1 : 0.6); break;
        case 'arcblock': this.play('arcblock', 0.5); break;
        // rewards and the starbase
        case 'medal': this.play('medal', 1); break;
        case 'starbase': this.play('starbase', 1); break;
        case 'buy': this.play('buy', 1); break;
        case 'nofunds': this.play('nofunds', 1); break;
        // escorts and contracts
        case 'wingup': this.play('wingup', own ? 1 : 0.6); break;
        case 'wingdown': this.play('wingdown', own ? 1 : 0.6); break;
        case 'contract': this.play('contract', 1); break;
        case 'contractdone': this.play('contractdone', 1); break;
        case 'contractfail': this.play('contractfail', 1); break;
      }
    }
  }
}

export const SFX_NAMES = Object.keys(SOUNDS);
