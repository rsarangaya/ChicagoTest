// All sound is synthesised with WebAudio. Nothing is created until the first click or key press.
import { CAR_TYPES } from './vehicles.js';
import { CAR_KINDS } from './body.js';

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

export class Audio {
  constructor(game) {
    this.game = game;
    this.ctx = null;
    this.volume = 0.7;
    try { const v = parseFloat(localStorage.getItem('chicago.volume')); if (v >= 0 && v <= 1) this.volume = v; } catch { /* private mode */ }
    this.stepDist = 0; this.wasAir = false; this.lastStamina = 3; this.lastVy = 0; this.fallV = 0;
    if (typeof window !== 'undefined') {
      const start = () => this.start();
      window.addEventListener('pointerdown', start, { once: true });
      window.addEventListener('keydown', start, { once: true });
    }
  }

  start() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(ctx.destination);
    const n = ctx.sampleRate * 2, buf = this.noise = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;

    const gain = v => { const g = ctx.createGain(); g.gain.value = v; g.connect(this.master); return g; };
    const filt = (type, f, q, out) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.connect(out); return b; };
    const loop = (out, rate = 1) => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate; s.connect(out); s.start(0, Math.random()); return s; };
    const osc = (type, f, out) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.connect(out); o.start(); return o; };

    // engine: two detuned oscillators through a low-pass
    this.engG = gain(0); this.engF = filt('lowpass', 500, 2, this.engG);
    this.eng1 = osc('sawtooth', 50, this.engF); this.eng2 = osc('square', 25.3, this.engF);
    this.skidG = gain(0); this.skidF = filt('bandpass', 1900, 9, this.skidG); loop(this.skidF);
    this.rollG = gain(0); this.rollF = filt('lowpass', 300, 0.8, this.rollG); loop(this.rollF, 0.9); // tyres on the ground
    this.boatG = gain(0); this.boatF = filt('lowpass', 700, 1, this.boatG); loop(this.boatF, 0.7);
    // helicopter: noise chopped by an LFO
    this.heliG = gain(0);
    const chop = ctx.createGain(); chop.gain.value = 0.5; chop.connect(this.heliG);
    const hf = filt('lowpass', 420, 1, chop); loop(hf, 0.8); osc('triangle', 62, hf);
    const lfoDepth = ctx.createGain(); lfoDepth.gain.value = 0.5; lfoDepth.connect(chop.gain);
    this.lfo = osc('sine', 13, lfoDepth);
    this.windG = gain(0); this.windF = filt('bandpass', 500, 0.7, this.windG); loop(this.windF);
    this.cityG = gain(0.05); const cf = filt('lowpass', 260, 0.5, this.cityG); loop(cf, 0.5);
    this.trainG = gain(0); this.trainF = filt('lowpass', 380, 3, this.trainG); loop(this.trainF, 0.6);
    this.clack = 0;
  }

  setVolume(v) {
    this.volume = clamp(v, 0, 1);
    if (this.master) this.master.gain.value = this.volume;
    try { localStorage.setItem('chicago.volume', String(this.volume)); } catch { /* private mode */ }
  }

  _set(param, v, t = 0.08) { param.setTargetAtTime(v, this.ctx.currentTime, t); }

  /** Short filtered noise burst. */
  burst(freq, q, dur, vol, type = 'bandpass', sweep = 0) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = this.noise;
    f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
    if (sweep) f.frequency.exponentialRampToValueAtTime(Math.max(40, freq * sweep), t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(this.master);
    s.start(t, Math.random() * 1.5, dur + 0.02);
  }

  tone(freq, dur, vol, delay = 0, type = 'sine', to = 0) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + delay, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.012); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  }

  chime(kind = 'check') {
    const notes = {
      check: [880, 1320], start: [523, 659, 784], fail: [330, 247, 196], cta: [659, 523], door: [784, 622],
      gold: [784, 988, 1175, 1568], silver: [659, 831, 988, 1319], bronze: [523, 659, 784, 1047], talk: [620], toast: [990],
    }[kind] || [880];
    const step = kind === 'cta' || kind === 'door' ? 0.22 : 0.09;
    for (let i = 0; i < notes.length; i++) this.tone(notes[i], kind === 'talk' ? 0.08 : 0.35, 0.14, i * step, 'triangle');
  }

  /** Volume by distance from the player. */
  _near(x, z) {
    const p = this.game.player?.pos;
    return p ? clamp(1 - Math.hypot(x - p.x, z - p.z) / 60, 0, 1) : 0;
  }
  honk(x, z) {
    const v = this._near(x, z) * 0.12;
    if (v > 0.005) { this.tone(392, 0.45, v, 0, 'sawtooth'); this.tone(494, 0.45, v, 0, 'sawtooth'); }
  }
  shout(x, z) {
    const v = this._near(x, z) * 0.2;
    if (v > 0.005) { this.tone(240, 0.18, v, 0, 'sawtooth', 340); this.tone(300, 0.3, v, 0.2, 'sawtooth', 180); }
  }
  crash(speed) { this.burst(300, 0.6, 0.35, clamp(speed / 30, 0.1, 0.7), 'lowpass'); }
  splash() { this.burst(900, 0.5, 0.6, 0.35, 'lowpass', 0.3); }

  update(dt) {
    const ctx = this.ctx, game = this.game, P = game.player;
    if (!ctx || !P) return;
    if (ctx.state === 'suspended' && !game.paused) ctx.resume();
    const quiet = game.paused ? 0 : 1;
    this._set(this.master.gain, this.volume * quiet, 0.05);
    const vel = P.vehicle?.vel ?? P.vel;
    const hs = Math.hypot(vel.x, vel.z), mode = P.mode;

    if (mode === 'foot') {
      const vy = P.vel.y, ground = P.grounded ?? P.onGround ?? Math.abs(vy) < 0.6;
      const riding = !!(P.riding || game.train?.riding);
      if (ground && hs > 1 && !riding) {
        this.stepDist += hs * dt;
        const stride = hs > 8 ? 2.3 : 1.7;
        if (this.stepDist > stride) { this.stepDist = 0; this.burst(420 + Math.random() * 160, 1.2, 0.07, 0.05 + hs * 0.008, 'lowpass'); }
      }
      if (vy - this.lastVy > 5 && vy > 3) this.burst(500, 1, 0.14, 0.13, 'bandpass', 2.4);       // jump
      if (vy > -1 && this.lastVy < -6) { this.burst(200, 0.8, 0.16, clamp(-this.lastVy / 40, 0.1, 0.5), 'lowpass'); } // land
      if (P.stamina < this.lastStamina - 0.6 && vy - this.lastVy < 5) this.burst(1400, 0.8, 0.22, 0.2, 'bandpass', 0.35); // dash
      this.lastVy = vy;
    } else this.lastVy = 0;
    this.lastStamina = P.stamina ?? 3;

    let eng = 0, skid = 0, roll = 0, boat = 0, heli = 0;
    const thr = Math.min(1, Math.abs(game.input?.moveY ?? 0) + (game.input?.down?.('KeyW') || game.input?.down?.('Space') ? 1 : 0));
    const v = P.vehicle;
    if (mode !== 'car') this.hitCar = null;
    if (mode === 'car' && v) {
      if (v !== this.hitCar) { this.hitCar = v; this.hitSeq = v.hitSeq; }
      // the note follows the revs: it climbs through a gear and falls on the change
      const rpm = v.rpm ?? 0.2, gas = Math.min(1, Math.abs(v.throttle ?? 0));
      const f = (26 + rpm * 122) * (CAR_TYPES[CAR_KINDS[v.kind]?.name]?.note ?? 1);
      this._set(this.eng1.frequency, f, 0.04); this._set(this.eng2.frequency, f * 0.502, 0.04);
      this._set(this.engF.frequency, 220 + gas * 650 + rpm * 900);
      eng = (0.035 + rpm * 0.025 + gas * 0.045) * (v.shiftT > 0 ? 0.55 : 1);
      const slide = v.skid ?? 0, loose = v.surf > 1;
      skid = loose ? 0 : slide * slide * 0.17; // only paving squeals
      this._set(this.skidF.frequency, 2150 - slide * 500, 0.05);
      roll = v.grounded ? clamp(hs / 45, 0, 1) * (loose ? 0.3 : 0.09) + (loose ? slide * 0.1 : 0) : 0;
      this._set(this.rollF.frequency, loose ? 900 + hs * 20 : 180 + hs * 9);
      if (v.hitSeq !== this.hitSeq) { // a wall, a post or a hard landing (traffic calls crash itself)
        if (this.hitSeq !== undefined && v === this.hitCar) this.crash(v.hitSpeed * 1.5);
        this.hitSeq = v.hitSeq; this.hitCar = v;
      }
    } else if (mode === 'boat') {
      const f = 34 + hs * 2.2 + thr * 14;
      this._set(this.eng1.frequency, f); this._set(this.eng2.frequency, f * 0.51);
      this._set(this.engF.frequency, 300 + hs * 14);
      eng = 0.06 + thr * 0.03;
      boat = clamp(hs / 25, 0.05, 1) * 0.22;
      this._set(this.boatF.frequency, 500 + hs * 50);
    } else if (mode === 'heli') {
      heli = 0.3;
      this._set(this.lfo.frequency, 12 + thr * 3);
    }
    this._set(this.engG.gain, eng); this._set(this.skidG.gain, skid, 0.04); this._set(this.rollG.gain, roll, 0.1);
    this._set(this.boatG.gain, boat); this._set(this.heliG.gain, heli, 0.3);
    const air = Math.hypot(vel.x, vel.y, vel.z), h = P.pos.y;
    this._set(this.windG.gain, clamp((air - 8) / 60, 0, 0.22) + clamp((h - 20) / 600, 0, 0.12), 0.2);
    this._set(this.windF.frequency, 300 + air * 14 + h * 1.5, 0.2);
    this._set(this.cityG.gain, 0.06 * clamp(1 - h / 250, 0.2, 1), 0.5);

    const tr = game.train;
    const td = tr?.nearDist ?? 1e9, ts = tr?.nearSpeed ?? 0;
    const tg = clamp(1 - td / 90, 0, 1) ** 2 * clamp(ts / 10, 0, 1);
    this._set(this.trainG.gain, tg * 0.4, 0.15);
    if (tg > 0.05 && (this.clack += dt * ts) > 9) { this.clack = 0; this.burst(160, 2, 0.08, tg * 0.3, 'lowpass'); }
  }
}
