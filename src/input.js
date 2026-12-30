// Keyboard, pointer-lock mouse and standard gamepad.
// moveX: +1 = right. moveY: +1 = forward / throttle (WASD, arrows, left stick, triggers).
// mx/my: mouse (or right stick, already converted to pixels) delta for this frame.
// Gamepad buttons show up as key codes: A=Space B=KeyC X=ShiftLeft Y=KeyF LB=KeyQ RB=KeyE Back=KeyR Start=Escape R3=KeyV,
// d-pad left=KeyZ right=KeyX down=KeyG (turn signals and hazard lights) up=Digit1 (first choice).
const PAD_KEYS = ['Space', 'KeyC', 'ShiftLeft', 'KeyF', 'KeyQ', 'KeyE', null, null, 'KeyR', 'Escape', null, 'KeyV', 'Digit1', 'KeyG', 'KeyZ', 'KeyX'];
// Held back from the browser during play, on top of every Ctrl, Meta and Alt combination.
const BLOCK = new Set(['Space', 'Tab', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ControlLeft', 'ControlRight',
  'AltLeft', 'AltRight', 'ContextMenu', 'Slash', 'Quote', 'F1', 'F3', 'F5', 'F6', 'F7', 'F10']);

// the commit the build was made from, put in by vite.config.js
const BUILD = typeof __BUILD__ !== 'undefined' ? __BUILD__ : 'dev';

export class Input {
  constructor(game) {
    this.game = game;
    this.keys = new Set();
    this.pressed = new Set();
    this.padHeld = new Set();
    this.mx = 0; this.my = 0; this.wheel = 0;
    this.moveX = 0; this.moveY = 0;
    this.locked = false;
    this.kbLocked = false;
    this.fullscreenWanted = true; this.ctrlSlide = false; // options, set by the menu
    this.engaging = false; this.enteredAt = -1e9;
    // Chrome has no raw mouse input on Linux: asking for it first would waste the click
    this.rawMouse = !/Linux(?!.*Android)/.test(globalThis.navigator?.userAgent ?? ''); this.padLast = false; this.prevX = this.prevY = 0;
    this.rawOption = true; // "Raw mouse input" in the options
    this.heldRaw = false; this.lastError = ''; this.zeros = 0; this.wild = 0;
    this.lockAt = -1e9; this.engageAt = -1e9;
    this.padPrev = []; this.padIndex = 0; // per pad: what was down last frame, so that only a new press counts
    this.cursorX = this.cursorY = -1; // for turning at the window's edge while the lock is missing
    this.canvas = game?.renderer?.domElement ?? null;
    if (typeof window === 'undefined') return;

    addEventListener('keydown', (e) => {
      // a lost lock is taken back on the very next key or button (Escape is the pause key, and no gesture)
      if (e.code !== 'Escape') this.retake();
      if (this.holds(e)) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    // a lone Alt release opens the browser menu on Windows
    addEventListener('keyup', (e) => { if (e.code.startsWith('Alt') && this.playing()) e.preventDefault(); });
    const guard = (e) => { if (this.playing()) e.preventDefault(); };
    addEventListener('contextmenu', guard, true);
    // middle button scrolling, and the back and forward buttons
    const button = (e) => { if (e.button !== 0) guard(e); };
    for (const type of ['mousedown', 'mouseup', 'auxclick']) addEventListener(type, button, true);
    addEventListener('wheel', (e) => { if (e.ctrlKey || e.metaKey) guard(e); }, { capture: true, passive: false }); // zoom
    addEventListener('keyup', (e) => { this.keys.delete(e.code); });
    addEventListener('blur', () => this.clear());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.clear(); });
    addEventListener('mousedown', () => this.retake(), true);
    addEventListener('mousedown', (e) => {
      this.padLast = false;
      const code = 'Mouse' + e.button;
      this.keys.add(code); this.pressed.add(code);
    });
    addEventListener('mouseup', (e) => { this.keys.delete('Mouse' + e.button); });
    addEventListener('mousemove', (e) => {
      if (e.movementX || e.movementY) this.padLast = false; // any mouse movement takes over from a gamepad
      this.cursorX = e.clientX; this.cursorY = e.clientY;
      if (!this.locked && !this.playing()) return; // in play a free cursor still looks around
      if (this.locked) this.watchRaw(e.movementX, e.movementY);
      this.mouse(e.movementX, e.movementY);
    });
    addEventListener('wheel', (e) => { this.wheel += Math.sign(e.deltaY); }, { passive: true });
    document.addEventListener('pointerlockchange', () => {
      this.locked = !!document.pointerLockElement;
      if (this.locked) {
        this.prevX = this.prevY = this.zeros = this.wild = 0;
        this.cursorX = this.cursorY = -1;
      } else if (!this.playing()) this.clear(); // in play the keys held stay held while the lock is taken back
    });
    // a cursor that has left the window counts as resting at that edge
    document.addEventListener('mouseout', (e) => {
      if (e.relatedTarget || this.held()) return;
      this.cursorX = Math.max(0, Math.min(window.innerWidth, e.clientX));
      this.cursorY = Math.max(0, Math.min(window.innerHeight, e.clientY));
    });
    // only for browsers whose requestPointerLock returns no promise
    document.addEventListener('pointerlockerror', () => { if (this.noPromise) this.failed({ name: 'pointerlockerror', message: '' }); });
    this.canvas?.addEventListener('click', () => { if (this.playing()) this.engage(); });

    document.addEventListener('fullscreenchange', () => {
      // the change can drop the pointer a moment after the request was answered
      if (document.fullscreenElement) { this.enteredAt = performance.now(); this.lockKeys(); } else this.unlockKeys();
    });
    // Ctrl+W cannot be held back outside fullscreen, so ask before leaving a running game
    addEventListener('beforeunload', (e) => {
      if (!this.game?.running) return;
      e.preventDefault();
      e.returnValue = '';
    });
  }

  /**
   * One mouse step. Some browsers report a single huge false jump (right after locking, or against the real
   * motion), which is dropped. A fast sweep, which at a low frame rate is also hundreds of pixels per event, is kept.
   */
  mouse(x, y) {
    const jump = (m, prev) => Math.abs(m) > 600 && (Math.abs(prev) < 40 || m * prev < 0);
    if (!jump(x, this.prevX)) this.mx += x;
    if (!jump(y, this.prevY)) this.my += y;
    this.prevX = x; this.prevY = y;
  }

  held() { return !!this.canvas && typeof document !== 'undefined' && document.pointerLockElement === this.canvas; }

  /** In play without the pointer: ask for it. Silent, the game goes on. */
  retake() {
    if (!this.playing()) return;
    if (this.held()) this.upgrade(); else this.lock();
  }

  /** Every frame, paused or not: retry now and then (no click needed after a lock the page gave up itself). */
  keep() {
    const playing = this.playing();
    if (playing && !this.held() && performance.now() - this.lockAt > 1400) this.lock();
    const style = typeof document !== 'undefined' ? document.documentElement?.style : null, cursor = playing ? 'none' : '';
    if (style && style.cursor !== cursor) style.cursor = cursor;
  }

  /** A deliberate press or push on a gamepad. */
  usePad(index = this.padIndex) { this.padIndex = index; this.padLast = true; }

  /** Raw input that has gone dead or absolute: many moves of nothing, or jumps no hand makes. */
  watchRaw(x, y) {
    if (!this.heldRaw) return;
    if (!x && !y) this.zeros++; else this.zeros = 0;
    if (Math.abs(x) > 3000 || Math.abs(y) > 3000) this.wild++;
    if (this.zeros < 60 && this.wild < 3) return;
    this.rawMouse = false; this.heldRaw = false;
    this.lastError = 'raw input misbehaved, now plain';
    // asking again while locked changes the options of the lock
    try { this.canvas.requestPointerLock()?.catch?.(() => {}); } catch { /* the next lock is plain */ }
  }

  /** For the F3 panel. */
  status() {
    const locked = this.held();
    const raw = locked ? this.heldRaw : this.rawMouse && this.rawOption;
    return `mouse ${locked ? 'locked' : 'free'}, ${raw ? 'raw' : 'plain'}, `
      + `input ${this.padLast ? 'gamepad' : 'mouse'}, lock error ${this.lastError || 'none'}, build ${BUILD}`;
  }

  /** In the game, or loading into it: the keyboard is ours. */
  playing() { return !!this.game && (this.game.paused === false || this.game.loading === true); }

  /** Whether this key press is kept from the browser. */
  holds(e) {
    if (!this.playing()) return false;
    if (e.code === 'F11' || e.code === 'F12' || (e.ctrlKey && e.shiftKey && e.code === 'KeyI')) return false;
    return e.ctrlKey || e.metaKey || e.altKey || BLOCK.has(e.code);
  }

  /**
   * Pointer lock, fullscreen, keyboard lock (every key, Escape included: one press pauses, holding it leaves
   * fullscreen). Call from a click or key press. The pointer is asked for first, while the click still counts:
   * going fullscreen uses it up, and the browser then refuses the lock.
   */
  async engage() {
    if (this.playing()) this.lock();
    if (this.engaging && performance.now() - this.engageAt < 3000) return;
    this.engaging = true;
    this.engageAt = performance.now();
    try {
      const root = document.documentElement;
      if (this.fullscreenWanted && !document.fullscreenElement && root.requestFullscreen) {
        await root.requestFullscreen({ navigationUI: 'hide' });
        this.enteredAt = performance.now();
      }
    } catch { /* embedded, or no gesture */ }
    await this.lockKeys();
    if (this.playing()) this.lock();
    this.engaging = false;
  }

  /** True while going fullscreen: a blur or a lost pointer lock then is not the player leaving. */
  entering() {
    const now = performance.now();
    return (this.engaging && now - this.engageAt < 3000) || now - this.enteredAt < 800;
  }

  /** Back into the game from a menu. */
  resume() {
    this.clear();
    // buttons still held from using the menu are not presses
    const pads = typeof navigator !== 'undefined' ? navigator.getGamepads?.() : null;
    for (let i = 0; pads && i < pads.length; i++) {
      const prev = this.padPrev[i] ??= { buttons: [], stick: false };
      for (let b = 0; b < PAD_KEYS.length; b++) {
        prev.buttons[b] = !!pads[i]?.buttons[b]?.pressed;
        if (PAD_KEYS[b] && prev.buttons[b]) this.padHeld.add(PAD_KEYS[b]);
      }
    }
    return this.engage();
  }

  /** A menu is up: give the keyboard and mouse back. */
  release() {
    this.unlockKeys();
    if (document.pointerLockElement) document.exitPointerLock?.();
    this.clear();
  }

  lockKeys() {
    const kb = typeof navigator !== 'undefined' ? navigator.keyboard : null;
    if (!kb?.lock || !document.fullscreenElement || !this.playing()) return Promise.resolve();
    // a second lock() would abort the first, so callers share the one in flight
    return this.locking ??= kb.lock().then(() => {
      this.kbLocked = true;
      if (!this.playing()) this.unlockKeys();
    }, () => { this.kbLocked = false; }).finally(() => { this.locking = null; });
  }

  unlockKeys() {
    this.kbLocked = false;
    this.locking = null;
    if (typeof navigator !== 'undefined') navigator.keyboard?.unlock?.();
  }

  // The plain lock is asked for first: it cannot be refused for want of raw input, and by the time such a refusal
  // came back fullscreen would have used up the click, leaving no lock at all. Raw input is added to a held lock.
  lock() {
    const c = this.canvas;
    if (!c?.requestPointerLock || document.pointerLockElement === c) return;
    this.lockAt = performance.now();
    let p;
    try { p = c.requestPointerLock(); } catch (err) { this.failed(err); return; }
    this.heldRaw = false;
    this.noPromise = !p?.then;
    p?.then?.(() => this.upgrade(), (err) => this.failed(err));
  }

  upgrade() {
    if (!this.held() || this.heldRaw || !this.rawMouse || !this.rawOption) return;
    const no = (err) => { if (err?.name === 'NotSupportedError') this.rawMouse = false; else this.failed(err); };
    try { this.canvas.requestPointerLock({ unadjustedMovement: true })?.then?.(() => { this.heldRaw = true; }, no); } catch (err) { no(err); }
  }

  // shown by F3; the next key, button or timer asks again
  failed(err) { this.lastError = `${err?.name ?? 'Error'}${err?.message ? `: ${err.message.slice(0, 80)}` : ''}`; }

  clear() {
    this.keys.clear(); this.pressed.clear(); this.padHeld.clear();
    this.mx = this.my = this.wheel = this.moveX = this.moveY = 0;
  }

  // Ctrl is only a game key when asked for and when the browser cannot turn Ctrl+W into a closed tab
  _off(code) { return code === 'ControlLeft' && !(this.ctrlSlide && this.kbLocked); }
  down(code) { return !this._off(code) && (this.keys.has(code) || this.padHeld.has(code)); }
  hit(code) { return !this._off(code) && this.pressed.has(code); }

  update(dt) {
    const k = this.keys;
    let x = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    let y = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : null;
    // A gamepad counts only after a new button press or a stick pushed well past any drift: one that rests
    // off centre, or a virtual one with a button stuck down, would otherwise turn the camera for ever.
    if (pads) for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (!p || p.mapping !== 'standard') continue;
      const prev = this.padPrev[i] ??= { buttons: [], stick: false };
      for (let b = 0; b < p.buttons.length; b++) {
        const down = !!p.buttons[b]?.pressed;
        if (down && !prev.buttons[b]) this.usePad(i);
        prev.buttons[b] = down;
      }
      const m = Math.max(Math.hypot(p.axes[0], p.axes[1]), Math.hypot(p.axes[2], p.axes[3]));
      if (m > 0.5 && !prev.stick) { prev.stick = true; this.usePad(i); } else if (m < 0.3) prev.stick = false;
    }
    const pad = this.padLast ? pads?.[this.padIndex] : null;
    if (pad) {
      const a = pad.axes;
      const lx = a[0], ly = a[1], lm = Math.hypot(lx, ly);
      if (lm > 0.15) {
        const s = Math.min(1, (lm - 0.15) / 0.8) / lm;
        x += lx * s; y -= ly * s;
      }
      y += (pad.buttons[7]?.value ?? 0) - (pad.buttons[6]?.value ?? 0);
      const rx = a[2], ry = a[3], rm = Math.hypot(rx, ry);
      if (rm > 0.12) {
        const t = Math.min(1, (rm - 0.12) / 0.85);
        const s = (t * t / rm) * dt * 1400;
        this.mx += rx * s; this.my += ry * s * 0.7;
      }
      for (let i = 0; i < PAD_KEYS.length; i++) {
        const code = PAD_KEYS[i];
        if (!code) continue;
        if (pad.buttons[i]?.pressed) {
          if (!this.padHeld.has(code)) { this.padHeld.add(code); this.pressed.add(code); }
        } else this.padHeld.delete(code);
      }
    } else if (this.padHeld.size) this.padHeld.clear();
    if (!this.held() && !this.padLast) this.edgeTurn(dt);
    this.moveX = Math.max(-1, Math.min(1, x));
    this.moveY = Math.max(-1, Math.min(1, y));
  }

  /** While the lock is missing, a cursor resting at the window's edge keeps turning the view. */
  edgeTurn(dt) {
    if (this.cursorX < 0 || this.game?.hud?.full) return;
    const push = (at, size) => {
      const edge = Math.max(24, size * 0.06);
      return at < edge ? -Math.min(1, (edge - at) / edge * 1.5) : at > size - edge ? Math.min(1, (at - size + edge) / edge * 1.5) : 0;
    };
    this.mx += push(this.cursorX, window.innerWidth) * 900 * dt;
    this.my += push(this.cursorY, window.innerHeight) * 450 * dt;
  }

  endFrame() {
    this.pressed.clear();
    this.mx = this.my = this.wheel = 0;
  }
}
