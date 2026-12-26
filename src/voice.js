// Announcements aboard the trains, in the browser's own speech (speechSynthesis: nothing is downloaded, and no CTA
// recording or voice is used or imitated). Said after the chime the train code plays, one at a time, never queued:
// a new one takes the place of the old. Silent when turned off, stopped, or where the browser cannot speak.

const DELAY = 0.7;      // s from the chime to the words
const KEY = 'chicago.voiceVolume';
// en-US voices that are a man's, by the names the browsers give them
const MEN = /\b(guy|davis|david|mark|christopher|eric|andrew|brian|roger|steffan|tony|alex|aaron|fred|male)\b/i;

/** A station's name as it is to be said. */
export const spoken = (name) => name.replace(/\s*\/\s*/g, ' and ').replace(/-/g, ' ');

export class Voice {
  constructor(game, synth = globalThis.speechSynthesis, Utterance = globalThis.SpeechSynthesisUtterance) {
    this.game = game;
    this.synth = synth; this.Utterance = Utterance;
    this.volume = 0.9;
    try { const v = parseFloat(localStorage.getItem(KEY)); if (v >= 0 && v <= 1) this.volume = v; } catch { /* private mode */ }
    this.pending = null; this.wait = 0;
    this._voice = null;
    try {
      synth?.getVoices(); // the list loads by itself: asking early has it there in time
      synth?.addEventListener?.('voiceschanged', () => { this._voice = null; });
    } catch { /* no speech */ }
  }

  get on() { return this.game.menu?.options?.voice !== false; }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    try { localStorage.setItem(KEY, String(this.volume)); } catch { /* private mode */ }
  }

  /** A calm man's American voice if there is one, else any American, else any English. */
  pick() {
    if (this._voice) return this._voice;
    const all = this.synth.getVoices(), us = all.filter((v) => /^en[-_]US/i.test(v.lang));
    return this._voice = us.find((v) => MEN.test(v.name)) ?? us[0] ?? all.find((v) => /^en/i.test(v.lang)) ?? null;
  }

  say(text) {
    this.stop();
    if (!this.synth || !this.Utterance || !this.on) return;
    this.pending = text; this.wait = DELAY;
  }

  update(dt) {
    if (this.pending === null || (this.wait -= dt) > 0) return;
    const text = this.pending;
    this.pending = null;
    const volume = this.volume * (this.game.audio?.volume ?? 1);
    if (!this.on || volume <= 0) return;
    try {
      const u = new this.Utterance(text), voice = this.pick();
      if (voice) u.voice = voice;
      u.lang = voice?.lang ?? 'en-US'; u.rate = 0.92; u.pitch = 0.9; u.volume = volume;
      this.synth.speak(u);
    } catch { /* speech that fails is not worth a broken frame */ }
  }

  stop() {
    this.pending = null;
    try { if (this.synth?.speaking || this.synth?.pending) this.synth.cancel(); } catch { /* no speech */ }
  }
}
