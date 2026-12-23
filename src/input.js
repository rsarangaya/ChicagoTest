// Keyboard, pointer-lock mouse and standard gamepad.
// moveX: +1 = right. moveY: +1 = forward / throttle (WASD, arrows, left stick, triggers).
// mx/my: mouse (or right stick, already converted to pixels) delta for this frame.
// Gamepad buttons show up as key codes: A=Space B=KeyC X=ShiftLeft Y=KeyF LB=KeyQ RB=KeyE Back=KeyR Start=Escape.
const PAD_KEYS = ['Space', 'KeyC', 'ShiftLeft', 'KeyF', 'KeyQ', 'KeyE', null, null, 'KeyR', 'Escape'];
const BLOCK = new Set(['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ControlLeft', 'ControlRight', 'AltLeft']);

export class Input {
  constructor(game) {
    this.game = game;
    this.keys = new Set();
    this.pressed = new Set();
    this.padHeld = new Set();
    this.mx = 0; this.my = 0; this.wheel = 0;
    this.moveX = 0; this.moveY = 0;
    this.locked = false;
    this.canvas = game?.renderer?.domElement ?? null;
    if (typeof window === 'undefined') return;

    addEventListener('keydown', (e) => {
      if (BLOCK.has(e.code) || (e.ctrlKey && this.locked)) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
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
    this.canvas?.addEventListener('click', () => this.lock());

    // Ctrl is slide / heli down, so Ctrl+W would close the tab in the middle of play.
    // In fullscreen the browser lets a page keep its shortcuts; otherwise ask before leaving while playing.
    document.addEventListener('fullscreenchange', () => this.lockKeys());
    addEventListener('beforeunload', (e) => {
      if (!this.playing()) return;
      e.preventDefault();
      e.returnValue = '';
    });
  }

  playing() { return !!this.game && this.game.paused === false; }

  lockKeys() {
    const kb = typeof navigator !== 'undefined' ? navigator.keyboard : null;
    if (!kb?.lock) return;
    // Escape is left to the browser so leaving fullscreen stays a single press
    if (document.fullscreenElement) kb.lock(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyT', 'KeyN', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'ControlLeft', 'ControlRight']).catch(() => {});
    else kb.unlock?.();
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

  down(code) { return this.keys.has(code) || this.padHeld.has(code); }
  hit(code) { return this.pressed.has(code); }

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
