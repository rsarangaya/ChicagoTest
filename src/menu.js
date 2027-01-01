// Start menu, pause menu and their pages, in plain DOM inside #pause. Also decides when the game is paused,
// runs the autosave and drifts the camera behind the start menu.
import * as THREE from 'three/webgpu';
import { Store, SLOTS, capture, restore, newRun } from './save.js';

const CONTROLS = [
  ['On foot', 'WASD move, mouse look, Space jump / double jump / wall jump, Shift dash, C slide'],
  ['Actions', 'F enter, leave, board, talk; 1-3 reply'],
  ['On a train', 'E sit, V train view'],
  ['Driving', 'W gas, S brake and reverse, A / D steer, C cruise control, Space handbrake, H horn, Z / X left and right turn signal, G hazard lights, R reset vehicle'],
  ['Drive-through', 'Stop at the menu board and order with 1-3 (gamepad d-pad up), then stop at the window'],
  ['Helicopter', 'Space up, C down, Q / E strafe'],
  ['Map and missions', 'M city map, Enter retry, Backspace quit mission'],
  ['Game', 'Esc pause (hold Esc to leave fullscreen), F3 statistics'],
  ['Gamepad', 'Left stick move, right stick look, triggers throttle, A jump, B slide / cruise, X dash, Y enter, right stick press train view, d-pad left / right turn signals and down hazard lights, Start pause'],
];
const AUTOSAVE = 60; // seconds of play
// the City of Chicago's terms ask for exactly this text
const CITY_TERMS = 'This site provides applications using data that has been modified for use from its original source, www.cityofchicago.org, the official website of the City of Chicago. The City of Chicago makes no claims as to the content, accuracy, timeliness, or completeness of any of the data provided at this site. The data provided at this site is subject to change at any time. It is understood that the data provided at this site is being used at one\'s own risk.';

const el = (tag, props, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
const playTime = (s) => s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`;
const when = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const slotName = (id) => id === 'auto' ? 'Autosave' : `Slot ${id}`;

export class Menu {
  constructor(game) {
    this.game = game;
    this.store = new Store(undefined, (x, z) => game.city?.playable?.(x, z) ?? true);
    this.options = this.store.options();
    this.overlay = document.getElementById('pause');
    this.title = document.getElementById('pause-title');
    this.hint = document.getElementById('pause-hint');
    this.body = document.getElementById('menu');
    this.fade = document.getElementById('menu-fade');
    this.screen = null;        // name of the page shown, null during play
    this.stack = [];           // pages to go back to, as [name, argument, focused index]
    this.arg = null;
    this.saveTimer = 0;
    this.padBits = 0;
    this.pausedAt = 0;
    this.drift = { on: false, t: 0, q: new THREE.Quaternion(), turn: new THREE.Quaternion(), up: new THREE.Vector3(0, 1, 0) };
    this.still = !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    game.running = false; game.loading = false; game.playTime = 0;
    this.apply();
    this.store.migrate(game.spawn);
    this._listen();
  }

  apply() {
    const { input, cam } = this.game, o = this.options;
    if (input) { input.fullscreenWanted = o.fullscreen; input.ctrlSlide = o.ctrlSlide; input.rawOption = o.rawMouse; }
    if (cam) cam.invertY = o.invertY;
  }

  _listen() {
    const game = this.game, canvas = game.renderer?.domElement;
    addEventListener('keydown', (e) => this._key(e));
    let wasLocked = false;
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === canvas;
      // The browser takes the lock away for Escape, so that pauses. Not while going fullscreen, which can drop it
      // for a moment, nor with the keyboard locked, where Escape arrives as a key: input takes it back.
      if (wasLocked && !locked && !game.input?.entering?.() && !(game.input?.kbLocked && document.fullscreenElement)) this.pause();
      wasLocked = locked;
      // granted late, after the player went to a menu: give it back
      if (locked && game.running && game.paused && !game.loading) document.exitPointerLock?.();
    });
    addEventListener('blur', () => { if (!game.input?.entering?.()) this.pause(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { this.pause(); this.autosave(); } });
    addEventListener('pagehide', () => this.autosave());
    game.missions?.onResult?.(() => this.autosave());
  }

  // ---------- state ----------
  pause() {
    const game = this.game;
    if (!game.running || game.paused || game.loading) return;
    game.paused = true;
    game.train?.voice?.stop();
    this.pausedAt = performance.now();
    game.input?.release?.();
    this.autosave();
    this.open('pause');
  }

  resume() {
    const game = this.game;
    if (!game.running || !game.paused) return;
    this._close();
    game.paused = false;
    game.input?.resume?.();
  }

  /** ?play: straight into the game, for tests. */
  playNow() {
    this.game.running = true;
    this.game.paused = false;
    this._close();
  }

  _close() {
    this.screen = null; this.stack.length = 0; this.drift.on = false;
    this.overlay.hidden = true;
    document.activeElement?.blur?.();
  }

  /** Loads `data` behind a fade and starts playing. Called from a click or key, which fullscreen needs. */
  async begin(data) {
    const game = this.game;
    if (game.loading) return;
    game.loading = true;
    game.paused = true;
    game.train?.voice?.stop();
    this.fade.hidden = false;
    document.activeElement?.blur?.();
    game.input?.resume?.();
    try {
      await new Promise((r) => setTimeout(r, 200)); // let the fade cover the jump
      const found = await restore(game, data);
      game.running = true;
      game.paused = false;
      this.saveTimer = 0;
      this._close();
      if (!found) game.hud?.toast?.('That spot is no longer on the map: you are back at the river');
    } catch (err) {
      console.error('could not load', err);
      game.input?.release?.();
      this.stack.length = 0;
      this.open(game.running ? 'pause' : 'start');
      // the reason itself, so that a picture of this screen says what went wrong
      this.hint.textContent = `Could not load that save: ${String(err?.message || err).slice(0, 220)}. Reload the page (Ctrl+F5) and try again.`;
    }
    game.loading = false;
    this.fade.hidden = true;
    game.input?.clear?.();
  }

  autosave() {
    const game = this.game;
    if (!game.running || game.loading || !game.player || game.player.traveling) return false;
    this.saveTimer = 0;
    try { return this.store.write('auto', capture(game)); } catch (err) { console.warn('autosave failed', err); return false; }
  }

  quitToMenu() {
    const game = this.game;
    this.autosave();
    game.missions?.quit?.();
    game.hud?.reset?.();
    game.running = false;
    game.paused = true;
    this.stack.length = 0;
    this.open('start');
  }

  exit() {
    const game = this.game;
    this.autosave();
    game.running = false;
    game.paused = true;
    game.input?.release?.();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    window.close(); // only works for a window a script opened
    this.stack.length = 0;
    this.open('closed');
  }

  // ---------- pages ----------
  /** Shows a page; push keeps the current one for Back. */
  open(name, arg = null, push = false, focus = 0) {
    if (push && this.screen) this.stack.push([this.screen, this.arg, this._items().indexOf(document.activeElement)]);
    this.screen = name; this.arg = arg;
    this.overlay.hidden = false;
    this.overlay.dataset.screen = name;
    this.title.textContent = 'Chicago';
    this.hint.textContent = '';
    this.body.replaceChildren(...this[`_${name}`](arg).filter(Boolean));
    const items = this._items();
    (items[focus] ?? items[0])?.focus();
  }

  back() {
    const to = this.stack.pop();
    if (to) this.open(to[0], to[1], false, Math.max(0, to[2]));
    else if (this.screen === 'pause') this.resume();
    else if (this.screen === 'closed') this.open('start');
  }

  /** Redraws the current page, keeping the focus where it was. */
  _refresh(message) {
    const i = this._items().indexOf(document.activeElement);
    this.open(this.screen, this.arg, false, Math.max(0, i));
    if (message) this.hint.textContent = message;
  }

  _items() {
    // the graphics tip is hidden on most pages, and a hidden button cannot take the focus
    return [...this.overlay.querySelectorAll('button:not([disabled]), input, a[href]')].filter((e) => e.getClientRects().length);
  }

  _button(label, fn, props) {
    const b = el('button', { type: 'button', ...props }, label);
    b.addEventListener('click', fn);
    return b;
  }

  _backButton() { return this._button('Back', () => this.back(), { id: 'menu-back' }); }

  _go(name) { return () => this.open(name, null, true); }

  _ask(message, yes, fn) { this.open('confirm', { message, yes, fn }, true); }

  _start() {
    const latest = this.store.newest(), any = this.store.any();
    const fresh = () => {
      const go = () => this.begin(newRun(this.game.spawn));
      if (this.store.read('auto')) this._ask('Start a new game? It replaces the autosave. Your save slots, best times and settings are kept.', 'Start new game', go);
      else go();
    };
    return [
      latest && this._button(el('span', {}, 'Continue', el('small', {}, `${latest.data.place} · ${playTime(latest.data.play)}`)), () => this.begin(this.store.read(latest.id)?.data ?? latest.data), { id: 'menu-continue' }),
      this._button('New Game', fresh, { id: 'menu-new' }),
      this._button('Load Game', this._go('load'), { id: 'menu-load', disabled: !any }),
      this._button('Options', this._go('options'), { id: 'menu-options' }),
      this._button('Controls', this._go('controls'), { id: 'menu-controls' }),
      this._button('Credits', this._go('credits'), { id: 'menu-credits' }),
      this._button('Exit', () => this.exit(), { id: 'menu-exit' }),
    ];
  }

  _pause() {
    this.title.textContent = 'Paused';
    const missions = this.game.missions;
    return [
      this._button('Resume', () => this.resume(), { id: 'menu-resume' }),
      missions?.active != null && this._button('Restart mission', () => { this.resume(); missions.restart(); }, { id: 'menu-restart' }),
      this._button('Save Game', this._go('save'), { id: 'menu-save' }),
      this._button('Load Game', this._go('load'), { id: 'menu-load', disabled: !this.store.any() }),
      this._button('Options', this._go('options'), { id: 'menu-options' }),
      this._button('Controls', this._go('controls'), { id: 'menu-controls' }),
      this._button('Credits', this._go('credits'), { id: 'menu-credits' }),
      this._button('Quit to Main Menu', () => this.quitToMenu(), { id: 'menu-quit' }),
    ];
  }

  _describe(id, slot) {
    const d = slot?.data;
    return el('span', {}, `${slotName(id)}${d ? ` · ${d.place}` : slot ? ' · damaged or old save' : ' · empty'}`,
      el('small', {}, d ? `${when(d.date)} · ${playTime(d.play)} played` : ' '));
  }

  _load() {
    this.title.textContent = 'Load Game';
    const rows = SLOTS.map((id) => {
      const slot = this.store.read(id);
      const load = this._button(this._describe(id, slot), () => this.begin(slot.data), { id: `menu-slot-${id}`, disabled: !slot?.data });
      const del = slot && this._button('Delete', () => this._ask(`Delete ${slotName(id)}? This cannot be undone.`, 'Delete', () => { this.store.remove(id); this.back(); }), { id: `menu-delete-${id}`, className: 'small' });
      return el('div', { className: 'row' }, load, ...(del ? [del] : []));
    });
    return [...rows, this._backButton()];
  }

  _save() {
    this.title.textContent = 'Save Game';
    const note = el('p', {}, this.game.missions?.active != null
      ? 'The mission you are on is not saved: loading puts you here without it.'
      : 'Missions in progress are not saved. In a train, bus, boat or in the air you come back on the nearest pavement.');
    const rows = SLOTS.slice(1).map((id) => {
      const slot = this.store.read(id);
      const write = () => {
        const ok = this.store.write(id, capture(this.game));
        const message = ok ? `Saved to ${slotName(id)}.` : 'Could not save: this browser is blocking or out of storage.';
        if (this.screen === 'confirm') this.back();
        this._refresh(message);
      };
      return el('div', { className: 'row' }, this._button(this._describe(id, slot),
        () => slot ? this._ask(`Overwrite ${slotName(id)}?`, 'Overwrite', write) : write(), { id: `menu-slot-${id}` }));
    });
    return [note, ...rows, this._backButton()];
  }

  _options() {
    this.title.textContent = 'Options';
    const { cam, audio } = this.game, o = this.options;
    const slider = (id, label, min, max, step, value, fn) => {
      const input = el('input', { type: 'range', id, min, max, step });
      input.value = value;
      input.addEventListener('input', () => fn(+input.value));
      return el('label', { className: 'row' }, el('span', {}, label), input);
    };
    const toggle = (id, label, key, note) => {
      const state = () => o[key] ? 'On' : 'Off';
      const b = this._button(el('span', {}, `${label}: ${state()}`, ...(note ? [el('small', {}, note)] : [])), () => {
        o[key] = !o[key];
        this.store.setOptions(o);
        this.apply();
        this._refresh();
      }, { id });
      b.setAttribute('role', 'switch');
      b.setAttribute('aria-checked', String(o[key]));
      return b;
    };
    return [
      slider('menu-sensitivity', 'Mouse sensitivity', 0.2, 3, 0.05, cam?.sensScale ?? 1, (v) => cam?.setSensitivityScale?.(v)),
      slider('menu-volume', 'Volume', 0, 1, 0.02, audio?.volume ?? 0.7, (v) => audio?.setVolume?.(v)),
      slider('menu-voice-volume', 'Announcement volume', 0, 1, 0.02, this.game.train?.voice?.volume ?? 0.9, (v) => this.game.train?.voice?.setVolume(v)),
      toggle('menu-voice', 'Train announcements', 'voice', 'Spoken aboard, in your browser\u2019s own voice'),
      toggle('menu-invert', 'Invert mouse Y', 'invertY'),
      toggle('menu-raw', 'Raw mouse input', 'rawMouse', 'Turn off if looking around sticks, jumps or stops'),
      toggle('menu-fullscreen', 'Fullscreen while playing', 'fullscreen', 'Lets Chrome and Edge keep Ctrl+W and other shortcuts from closing the game'),
      toggle('menu-ctrl', 'Ctrl also slides and descends', 'ctrlSlide', 'Only in fullscreen with the keyboard locked. C always works'),
      this._backButton(),
    ];
  }

  _controls() {
    this.title.textContent = 'Controls';
    const list = el('dl', {});
    for (const [name, keys] of CONTROLS) list.append(el('dt', {}, name), el('dd', {}, keys));
    return [list, this._backButton()];
  }

  _credits() {
    this.title.textContent = 'Credits';
    // a new tab, so that the game stays as it is
    const link = (text, href) => el('a', { href, target: '_blank', rel: 'noopener', textContent: text });
    return [
      el('p', {}, 'Map data: \u00a9 ', link('OpenStreetMap contributors', 'https://www.openstreetmap.org/copyright'), ' (ODbL), ', link('Overture Maps Foundation', 'https://overturemaps.org'), '.'),
      el('p', {}, 'Places: Overture Maps (CDLA Permissive 2.0), \u00a9 Foursquare Labs, Inc. (Apache 2.0), AllThePlaces. ', link('Licences', 'city/PLACES-LICENSE.txt')),
      el('p', {}, 'City of Chicago data (curbs, sidewalks, building footprints):'),
      el('p', {}, CITY_TERMS),
      el('p', {}, 'Not affiliated with or endorsed by the CTA, the City of Chicago or any of the businesses shown.'),
      this._backButton(),
    ];
  }

  _confirm({ message, yes, fn }) {
    this.title.textContent = 'Are you sure?';
    return [el('p', {}, message), this._button('Cancel', () => this.back(), { id: 'menu-no' }), this._button(yes, fn, { id: 'menu-yes' })];
  }

  _closed() {
    const saved = !!this.store.newest();
    return [
      el('p', {}, saved ? 'Game saved. You can close this tab now.' : 'You can close this tab now.'),
      this._button('Back to menu', () => this.open('start'), { id: 'menu-return' }),
    ];
  }

  // ---------- keyboard and gamepad ----------
  _key(e) {
    const game = this.game;
    if (game.loading) return;
    if (!this.screen) {
      if (e.code === 'Escape' && !e.repeat) { e.preventDefault(); this.pause(); }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return; // browser shortcuts work in menus
    const range = e.target?.type === 'range';
    let step = 0;
    if (e.code === 'Escape') {
      // the press that opened the menu must not close it again
      if (!e.repeat && performance.now() - this.pausedAt > 250) { e.preventDefault(); this.back(); }
      return;
    } else if (e.code === 'ArrowUp' || (e.code === 'ArrowLeft' && !range)) step = -1;
    else if (e.code === 'ArrowDown' || (e.code === 'ArrowRight' && !range)) step = 1;
    else if (e.code === 'Tab') step = e.shiftKey ? -1 : 1;
    else return;
    e.preventDefault();
    this._move(step);
  }

  _move(step) {
    const items = this._items(), n = items.length;
    if (!n) return;
    const i = items.indexOf(document.activeElement);
    const next = items[i < 0 ? 0 : (i + step + n) % n];
    next.focus();
    next.scrollIntoView?.({ block: 'nearest' });
  }

  _pad() {
    const pads = navigator.getGamepads?.();
    let bits = 0;
    for (let i = 0; pads && i < pads.length; i++) {
      const p = pads[i];
      if (!p) continue;
      for (const b of [0, 1, 9, 12, 13, 14, 15]) if (p.buttons[b]?.pressed) bits |= 1 << b;
      if (p.axes[1] < -0.6) bits |= 1 << 12;
      if (p.axes[1] > 0.6) bits |= 1 << 13;
    }
    const hit = bits & ~this.padBits;
    this.padBits = bits;
    if (hit) this.game.input?.usePad?.();
    if (!hit || this.game.loading) return;
    if (!this.screen) { if (hit & 1 << 9) this.pause(); return; }
    const at = document.activeElement;
    if (hit & 1 << 9 && this.game.running) this.resume();
    else if (hit & 1 << 1) this.back();
    else if (hit & 1 && this.overlay.contains(at)) at.click?.();
    else if (hit & 1 << 12) this._move(-1);
    else if (hit & 1 << 13) this._move(1);
    else if (hit & (1 << 14 | 1 << 15) && at?.type === 'range') {
      if (hit & 1 << 14) at.stepDown(); else at.stepUp();
      at.dispatchEvent(new Event('input'));
    }
  }

  // ---------- every frame ----------
  tick(dt, camera) {
    const game = this.game;
    this._pad();
    game.input?.keep?.();
    if (game.running && !game.paused) {
      game.playTime += dt;
      if ((this.saveTimer += dt) >= AUTOSAVE) this.autosave();
    } else if (!game.running && this.screen && !this.still) {
      // behind the start menu: a slow look left and right over the city
      const d = this.drift;
      if (!d.on) { d.on = true; d.t = 0; d.q.copy(camera.quaternion); }
      d.t += dt;
      d.turn.setFromAxisAngle(d.up, Math.sin(d.t * 0.07) * 0.45);
      camera.quaternion.copy(d.turn).multiply(d.q);
    }
  }
}
