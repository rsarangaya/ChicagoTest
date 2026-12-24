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
    this.everLocked = false; this.noLock = false; // noLock: this page can never have the pointer (a sandboxed embed)
    // Chrome has no raw mouse input on Linux: asking for it first would waste the click
    this.rawMouse = !/Linux(?!.*Android)/.test(globalThis.navigator?.userAgent ?? ''); this.padLast = false; this.prevX = this.prevY = 0;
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
      this.padLast = false;
      if (e.target === this.canvas) this.dragging = true;
      const code = 'Mouse' + e.button;
      this.keys.add(code); this.pressed.add(code);
    });
    addEventListener('mouseup', (e) => { this.dragging = false; this.keys.delete('Mouse' + e.button); });
    addEventListener('mousemove', (e) => {
      // without pointer lock (refused in some embeds) holding a button and dragging looks around
      if (!this.locked && !(this.dragging && e.buttons)) return;
      this.padLast = false;
      this.mouse(e.movementX, e.movementY);
    });
    addEventListener('wheel', (e) => { this.wheel += Math.sign(e.deltaY); }, { passive: true });
    document.addEventListener('pointerlockchange', () => {
      this.locked = !!document.pointerLockElement;
      if (this.locked) { this.everLocked = true; this.noLock = false; this.prevX = this.prevY = 0; } else this.clear();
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

  /** Playing with a mouse that is not captured: the cursor would stop at the screen edge and look only one way. */
  needsLock() {
    return !!this.canvas && !this.locked && !this.noLock && !this.padLast && !this.entering()
      && typeof document !== 'undefined' && document.pointerLockElement !== this.canvas && !!this.canvas.requestPointerLock;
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
    if (this.engaging) return;
    this.engaging = true;
    if (this.playing()) this.lock();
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
    if (!c?.requestPointerLock || document.pointerLockElement === c) return;
    // only a sandboxed embed refuses a page that never had the pointer with a SecurityError
    const no = (err) => { if (err?.name === 'SecurityError' && !this.everLocked) this.noLock = true; };
    const plain = () => { try { c.requestPointerLock()?.catch?.(no); } catch { /* needs a gesture */ } };
    if (!this.rawMouse) { plain(); return; }
    try {
      const p = c.requestPointerLock({ unadjustedMovement: true });
      // where raw input is not offered, remember it: the next click asks the plain way at once
      p?.catch?.((err) => { if (err?.name === 'NotSupportedError') { this.rawMouse = false; plain(); } else no(err); });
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
      if (lm > 0.15 || pad.buttons.some((button) => button.pressed)) this.padLast = true;
      if (lm > 0.15) {
        const s = Math.min(1, (lm - 0.15) / 0.8) / lm;
        x += lx * s; y -= ly * s;
      }
      y += (pad.buttons[7]?.value ?? 0) - (pad.buttons[6]?.value ?? 0);
      const rx = a[2], ry = a[3], rm = Math.hypot(rx, ry);
      if (rm > 0.12) {
        this.padLast = true;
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
