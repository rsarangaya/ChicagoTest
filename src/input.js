// Keyboard, pointer-lock mouse and standard gamepad.
// moveX: +1 = right. moveY: +1 = forward / throttle (WASD, arrows, left stick, triggers).
// mx/my: mouse (or right stick, already converted to pixels) delta for this frame.
// Gamepad buttons show up as key codes: A=Space B=KeyC X=ShiftLeft Y=KeyF LB=KeyQ RB=KeyE Back=KeyR Start=Escape.
const PAD_KEYS = ['Space', 'KeyC', 'ShiftLeft', 'KeyF', 'KeyQ', 'KeyE', null, null, 'KeyR', 'Escape'];
// Held back from the browser during play, on top of every Ctrl, Meta and Alt combination.
const BLOCK = new Set(['Space', 'Tab', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ControlLeft', 'ControlRight',
  'AltLeft', 'AltRight', 'ContextMenu', 'Slash', 'Quote', 'F1', 'F3', 'F5', 'F6', 'F7', 'F10']);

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
    this.canvas = game?.renderer?.domElement ?? null;
    if (typeof window === 'undefined') return;

    addEventListener('keydown', (e) => {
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
    addEventListener('mousedown', (e) => {
      if (e.target === this.canvas) this.dragging = true;
      const code = 'Mouse' + e.button;
      this.keys.add(code); this.pressed.add(code);
    });
    addEventListener('mouseup', (e) => { this.dragging = false; this.keys.delete('Mouse' + e.button); });
    addEventListener('mousemove', (e) => {
      // without pointer lock (refused in some embeds) holding a button and dragging looks around
      if (!this.locked && !(this.dragging && e.buttons)) return;
      // some browsers emit a huge spurious delta right after locking
      if (Math.abs(e.movementX) > 600 || Math.abs(e.movementY) > 600) return;
      this.mx += e.movementX; this.my += e.movementY;
    });
    addEventListener('wheel', (e) => { this.wheel += Math.sign(e.deltaY); }, { passive: true });
    document.addEventListener('pointerlockchange', () => {
      this.locked = !!document.pointerLockElement;
      if (!this.locked) this.clear();
    });
    this.canvas?.addEventListener('click', () => { if (this.playing()) this.engage(); });

    document.addEventListener('fullscreenchange', () => {
      if (document.fullscreenElement) this.lockKeys(); else this.unlockKeys();
    });
    // Ctrl+W cannot be held back outside fullscreen, so ask before leaving a running game
    addEventListener('beforeunload', (e) => {
      if (!this.game?.running) return;
      e.preventDefault();
      e.returnValue = '';
    });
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
   * Fullscreen, then keyboard lock (every key, Escape included: one press pauses, holding it leaves fullscreen),
   * then pointer lock. Call from a click or key press. Whatever is refused, the game plays on in the window.
   */
  async engage() {
    if (this.engaging) return;
    this.engaging = true;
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
  entering() { return this.engaging || performance.now() - this.enteredAt < 800; }

  /** Back into the game from a menu. */
  resume() {
    this.clear();
    // buttons still held from using the menu are not presses
    const pads = typeof navigator !== 'undefined' ? navigator.getGamepads?.() : null;
    for (let i = 0; pads && i < pads.length; i++) {
      for (let b = 0; b < PAD_KEYS.length; b++) if (PAD_KEYS[b] && pads[i]?.buttons[b]?.pressed) this.padHeld.add(PAD_KEYS[b]);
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

  lock() {
    const c = this.canvas;
    if (!c || document.pointerLockElement === c) return;
    const plain = () => { try { c.requestPointerLock()?.catch?.(() => {}); } catch { /* needs a gesture */ } };
    try {
      const p = c.requestPointerLock({ unadjustedMovement: true });
      p?.catch?.((err) => { if (err?.name === 'NotSupportedError') plain(); });
    } catch { plain(); }
  }

  clear() {
    this.keys.clear(); this.pressed.clear(); this.padHeld.clear();
    this.mx = this.my = this.wheel = this.moveX = this.moveY = 0;
    this.dragging = false;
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
    let pad = null;
    if (pads) for (let i = 0; i < pads.length; i++) if (pads[i] && pads[i].mapping === 'standard') { pad = pads[i]; break; }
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
    this.moveX = Math.max(-1, Math.min(1, x));
    this.moveY = Math.max(-1, Math.min(1, y));
  }

  endFrame() {
    this.pressed.clear();
    this.mx = this.my = this.wheel = 0;
  }
}
