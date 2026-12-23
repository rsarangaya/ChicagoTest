// DOM overlay: minimap and full map (painted once in a worker), stamina, speed, prompts, toasts, missions,
// dialogue, and the pause-menu settings. The DOM is only touched when a value changes.
// This module doubles as its own map-painting worker.
import { decode, fetchCity } from './city.worker.js';
import { LINES, STATIONS } from './cta.js';

const MAP_S = 0.5, MX = -1792, MZ = -2560, MW = 1792, MH = 2560; // pixels per metre, world origin, bitmap size

// ---------------------------------------------------------------- map painting (worker)
async function paintMap(url) {
  // the game has just downloaded this file, so take it from the browser cache
  const { buffer } = await fetchCity(url, null, { cache: 'force-cache' });
  const city = decode(buffer);
  const canvas = new OffscreenCanvas(MW, MH), g = canvas.getContext('2d');
  g.fillStyle = '#4f86a6';
  g.fillRect(0, 0, MW, MH);
  g.setTransform(MAP_S, 0, 0, MAP_S, -MX * MAP_S, -MZ * MAP_S);
  const trace = r => { g.moveTo(r[0], r[1]); for (let i = 2; i < r.length; i += 2) g.lineTo(r[i], r[i + 1]); g.closePath(); };
  const fill = (layer, color) => {
    g.fillStyle = g.strokeStyle = color; g.lineWidth = 1;
    for (const t of city.tiles) for (const poly of t.layers[layer]) { g.beginPath(); poly.forEach(trace); g.fill('evenodd'); g.stroke(); }
  };
  fill(1, '#b7a993'); fill(2, '#7d9a5c'); fill(3, '#d8c28c'); fill(4, '#8d8577');
  g.fillStyle = '#988a76';
  for (const t of city.tiles) for (const b of t.buildings) if (b.hi > 4 && b.lo < 1) { g.beginPath(); trace(b.ring); g.fill(); }
  fill(0, '#f3e6cc');
  g.lineCap = g.lineJoin = 'round';
  const line = (pts, w, color) => {
    g.strokeStyle = color; g.lineWidth = w; g.beginPath(); g.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
    g.stroke();
  };
  // CTA lines: shared track is drawn as parallel stripes
  for (const l of LINES) line(l.pts, 27, '#22170f');
  LINES.forEach(l => line(l.pts, 19, l.color));
  LINES.forEach((l, i) => { g.setLineDash([34, 34 * 4]); g.lineDashOffset = i * 34; g.lineCap = 'butt'; line(l.pts, 19, l.color); });
  g.setLineDash([]);
  for (const s of STATIONS) {
    g.beginPath(); g.arc(s.x, s.z, 15, 0, 7);
    g.fillStyle = '#fff8ea'; g.fill(); g.lineWidth = 6; g.strokeStyle = '#22170f'; g.stroke();
  }
  const bitmap = canvas.transferToImageBitmap();
  self.postMessage(bitmap, [bitmap]);
}
const inWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;
if (inWorker) self.onmessage = e => paintMap(e.data);

// ---------------------------------------------------------------- overlay
const CSS = `
#hud{position:fixed;inset:0;pointer-events:none;z-index:5;color:#fbf3e4;font:14px/1.35 system-ui,sans-serif;text-shadow:0 1px 2px #000c}
#hud div{box-sizing:border-box}
#hud .p{background:linear-gradient(#1b2433e6,#131a26e6);border:1px solid #f2b66155;border-radius:10px;box-shadow:0 4px 18px #0005}
#hud [hidden]{display:none!important}
body:has(#pause:not([hidden])) #hud{display:none}
#hud-set input{accent-color:#f2b661}
#hud-street{position:absolute;left:18px;bottom:10px;width:210px;text-align:center;font-weight:700;letter-spacing:.04em;white-space:nowrap}
#hud-mini{position:absolute;left:18px;bottom:36px;width:204px;height:204px;border-radius:50%;border:3px solid #f7e3bd;box-shadow:0 4px 18px #0007;background:#4f86a6}
#hud-pips{position:absolute;left:50%;bottom:26px;transform:translateX(-50%);display:flex;gap:7px}
#hud-pips i{width:34px;height:8px;border-radius:4px;background:#1b2433cc;border:1px solid #fff6;overflow:hidden}
#hud-pips b{display:block;height:100%;width:100%;background:#ffc35c;transform-origin:left}
#hud-speed{position:absolute;right:20px;bottom:20px;padding:10px 18px;text-align:right;min-width:132px}
#hud-speed b{font-size:34px;font-weight:800;font-variant-numeric:tabular-nums}
#hud-speed span{margin-left:5px;color:#f2b661}
#hud-prompt{position:absolute;left:50%;bottom:58px;transform:translateX(-50%);padding:8px 16px;white-space:pre;font-weight:600}
#hud-toasts{position:absolute;left:50%;top:84px;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:6px;width:min(560px,80vw)}
#hud-toasts div{padding:8px 16px;text-align:center}
#hud-mission{position:absolute;right:20px;top:20px;padding:12px 18px;text-align:right;max-width:440px}
#hud-mission b{display:block;font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:#f2b661}
#hud-mission em{display:block;font:800 34px/1.15 system-ui;font-style:normal;font-variant-numeric:tabular-nums}
#hud-mission small{opacity:.85}
#hud-nav{position:absolute;left:50%;top:22px;transform:translateX(-50%);display:flex;align-items:center;gap:10px;padding:6px 16px 6px 10px;font-weight:700}
#hud-nav svg{width:30px;height:30px}
#hud-talk{position:absolute;left:50%;bottom:104px;transform:translateX(-50%);width:min(600px,86vw);padding:16px 22px}
#hud-talk b{display:block;color:#f2b661;letter-spacing:.08em;margin-bottom:4px}
#hud-talk p{margin:0 0 10px;font-size:15px}
#hud-talk div{opacity:.92}
#hud-talk kbd{display:inline-block;width:20px;margin-right:8px;text-align:center;border:1px solid #f2b661aa;border-radius:4px;color:#f2b661;font:700 12px/18px system-ui}
#hud-full{position:absolute;inset:0;z-index:2;background:#0b1017d9;display:flex;align-items:center;justify-content:center;gap:28px}
#hud-full canvas{height:92vh;border-radius:8px;border:2px solid #f7e3bd}
#hud-full ul{list-style:none;margin:0;padding:16px 20px;line-height:2}
#hud-full li i{display:inline-block;width:22px;height:7px;border-radius:3px;margin-right:9px;vertical-align:middle}
#hud-set{margin:14px auto 0;display:grid;grid-template-columns:auto 200px;gap:6px 12px;justify-content:center;align-items:center;cursor:default;text-align:right}
#hud-set button{grid-column:1/3;justify-self:center;font:inherit;color:inherit;background:#f2b66126;border:1px solid #f2b66188;border-radius:6px;padding:4px 16px;cursor:pointer}
`;
const KEYS = 'WASD move &middot; mouse look &middot; Space jump / double jump / wall jump &middot; Shift dash &middot; Ctrl or C slide<br>'
  + 'F enter, leave, board, talk &middot; 1-3 reply &middot; Space handbrake &middot; heli: Space up, Ctrl down, Q / E strafe &middot; R reset vehicle<br>'
  + 'M city map &middot; Enter retry &middot; Backspace quit mission &middot; Esc pause &middot; F3 statistics';
const CREDIT = '© OpenStreetMap contributors, Overture Maps Foundation';

export class Hud {
  constructor(game) {
    this.game = game;
    this.cache = new Map();
    this.text = null; this.hintText = null; this.toasts = [];
    this.mapImage = null; this.acc = 0; this.full = false; this.nav = null; this.mission = null;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    const root = this.root = document.createElement('div');
    root.id = 'hud';
    root.innerHTML = `
      <div id="hud-full" hidden><canvas width="${MW / 2}" height="${MH / 2}"></canvas><ul class="p"></ul></div>
      <canvas id="hud-mini" width="408" height="408"></canvas>
      <div id="hud-street"></div>
      <div id="hud-pips"><i><b></b></i><i><b></b></i><i><b></b></i></div>
      <div id="hud-speed" class="p" hidden><b></b><span>mph</span><div></div></div>
      <div id="hud-nav" class="p" hidden><svg viewBox="-16 -16 32 32"><path d="M0-13 10 9 0 4-10 9Z" fill="#59d8ff" stroke="#0b1017" stroke-width="1.5"/></svg><span></span></div>
      <div id="hud-mission" class="p" hidden><b></b><em></em><small></small></div>
      <div id="hud-toasts"></div>
      <div id="hud-talk" class="p" hidden><b></b><p></p><div></div></div>
      <div id="hud-prompt" class="p" hidden></div>`;
    document.body.append(root);
    const $ = s => root.querySelector(s);
    this.el = {
      mini: $('#hud-mini'), street: $('#hud-street'), pips: $('#hud-pips'), pipBars: root.querySelectorAll('#hud-pips b'),
      speed: $('#hud-speed'), speedN: $('#hud-speed b'), alt: $('#hud-speed div'),
      nav: $('#hud-nav'), arrow: $('#hud-nav svg'), dist: $('#hud-nav span'),
      mission: $('#hud-mission'), mTitle: $('#hud-mission b'), mTime: $('#hud-mission em'), mLine: $('#hud-mission small'),
      toasts: $('#hud-toasts'), talk: $('#hud-talk'), talkName: $('#hud-talk b'), talkText: $('#hud-talk p'), talkList: $('#hud-talk div'),
      prompt: $('#hud-prompt'), full: $('#hud-full'), fullCanvas: $('#hud-full canvas'), legend: $('#hud-full ul'),
    };
    this.mini = this.el.mini.getContext('2d');
    const seen = new Set();
    this.el.legend.innerHTML = LINES.filter(l => !seen.has(l.name) && seen.add(l.name)).map(l => `<li><i style="background:${l.color}"></i>${l.name} Line</li>`).join('')
      + '<li><i style="background:#ffa83a"></i>Mission</li><li><i style="background:#59d8ff"></i>Objective</li><li style="opacity:.7">M to close</li>';
    this._pause();
    this._map();
  }

  _map() {
    try {
      const w = new Worker(new URL('./hud.js', import.meta.url), { type: 'module' });
      w.onmessage = e => { this.mapImage = e.data; this.acc = 1; w.terminate(); };
      w.onerror = e => console.warn('map painting failed', e.message);
      w.postMessage(new URL('city.json', document.baseURI).href);
    } catch (err) { console.warn('no map', err); }
  }

  _pause() {
    const pause = document.getElementById('pause'), panel = pause?.querySelector('.panel');
    if (!panel) return;
    const keys = panel.querySelector('.keys');
    if (keys) keys.innerHTML = KEYS;
    if (!panel.textContent.includes('Overture Maps')) panel.insertAdjacentHTML('beforeend', `<div class="credit">Map data ${CREDIT}</div>`);
    const set = document.createElement('div');
    set.id = 'hud-set';
    set.innerHTML = '<label>Mouse sensitivity</label><input type="range" min="0.2" max="3" step="0.05" value="1">'
      + '<label>Volume</label><input type="range" min="0" max="1" step="0.02" value="0.7"><button type="button" hidden>Restart mission</button>';
    for (const e of ['click', 'keydown', 'pointerdown']) set.addEventListener(e, ev => ev.stopPropagation());
    (keys ?? panel).after(set);
    const [sens, vol] = set.querySelectorAll('input');
    let s = 1, v = 0.7;
    try { s = parseFloat(localStorage.getItem('chicago.sensitivity')) || 1; v = parseFloat(localStorage.getItem('chicago.volume') ?? 0.7); } catch { /* private mode */ }
    sens.value = s; vol.value = v;
    this.sensScale = s;
    sens.addEventListener('input', () => {
      this.sensScale = +sens.value;
      this._applySensitivity();
      try { localStorage.setItem('chicago.sensitivity', sens.value); } catch { /* private mode */ }
    });
    vol.addEventListener('input', () => this.game.audio?.setVolume(+vol.value));
    this.restart = set.querySelector('button');
    // the click then goes on to resume the game
    this.restart.addEventListener('click', () => { this.game.missions?.restart(); pause.click(); });
  }

  _applySensitivity() {
    const cam = this.game.cam;
    if (!cam?.sensitivity) return;
    this.baseSens ??= cam.sensitivity;
    cam.sensitivity = this.baseSens * (this.sensScale ?? 1);
  }

  _set(el, prop, value) {
    let c = this.cache.get(el);
    if (!c) this.cache.set(el, c = {});
    if (c[prop] === value) return false;
    c[prop] = value;
    if (prop === 'text') el.textContent = value;
    else if (prop === 'hidden') el.hidden = value;
    else el.style[prop] = value;
    return true;
  }

  // ---------- interface ----------
  prompt(text) { this.text = text; }
  /** Like prompt(), but lasts for this frame only. */
  hint(text) { this.hintText = text; }
  toast(text) {
    const last = this.toasts[this.toasts.length - 1];
    if (last && last.text === text) { last.t = 4.5; return; }
    const el = document.createElement('div');
    el.className = 'p'; el.textContent = text;
    this.el.toasts.append(el);
    this.toasts.push({ el, text, t: 4.5 });
    if (this.toasts.length > 3) this.toasts.shift().el.remove();
  }
  setMission(m) {
    this._set(this.el.mission, 'hidden', !m);
    if (this.restart) this._set(this.restart, 'hidden', !m);
    if (!m) return;
    this._set(this.el.mTitle, 'text', m.title);
    this._set(this.el.mTime, 'text', m.time);
    this._set(this.el.mLine, 'text', m.line);
  }
  setNav(angle, dist, dy, target) {
    if (angle === null || angle === undefined) { this.nav = null; this._set(this.el.nav, 'hidden', true); return; }
    this.nav = target;
    this._set(this.el.nav, 'hidden', false);
    this._set(this.el.arrow, 'transform', `rotate(${Math.round(angle * 57.3 / 3) * 3}deg)`);
    const d = dist < 1000 ? `${Math.round(dist)} m` : `${(dist / 1000).toFixed(1)} km`;
    this._set(this.el.dist, 'text', dy == null || Math.abs(dy) < 15 ? d : `${d}  ${dy > 0 ? '▲' : '▼'} ${Math.round(Math.abs(dy))} m`);
  }
  dialogue(name, text, choices) {
    this.talking = !!name;
    this._set(this.el.talk, 'hidden', !name);
    if (!name) return;
    this.el.talkName.textContent = name;
    this.el.talkText.textContent = text;
    this.el.talkList.replaceChildren(...choices.map((c, i) => {
      const row = document.createElement('div'), k = document.createElement('kbd');
      k.textContent = i + 1;
      row.append(k, c);
      return row;
    }));
  }

  update(dt) {
    const game = this.game, P = game.player;
    if (!P) return;
    if (this.baseSens === undefined && game.cam?.sensitivity) this._applySensitivity();
    const hint = this.talking ? null : this.hintText || this.text;
    this.hintText = null;
    this._set(this.el.prompt, 'hidden', !hint || this.full);
    if (hint) this._set(this.el.prompt, 'text', hint);
    for (let i = this.toasts.length - 1; i >= 0; i--) {
      const t = this.toasts[i];
      if ((t.t -= dt) <= 0) { t.el.remove(); this.toasts.splice(i, 1); }
    }
    const foot = P.mode === 'foot';
    this._set(this.el.pips, 'hidden', !foot || !!this.talking);
    if (foot) for (let i = 0; i < 3; i++) this._set(this.el.pipBars[i], 'transform', `scaleX(${(Math.round(Math.max(0, Math.min(1, P.stamina - i)) * 20) / 20)})`);
    const v = P.vehicle;
    this._set(this.el.speed, 'hidden', foot || !v);
    if (!foot && v) {
      this._set(this.el.speedN, 'text', String(Math.round(Math.hypot(v.vel.x, v.vel.z) * 2.237)));
      this._set(this.el.alt, 'text', P.mode === 'heli' ? `altitude ${Math.round(v.pos.y * 3.281 / 10) * 10} ft` : '');
    }
    if (game.input?.hit('KeyM')) { this.full = !this.full; this._set(this.el.full, 'hidden', !this.full); this.acc = 1; }
    if ((this.acc += dt) >= (this.full ? 0.1 : 1 / 30)) {
      this.acc = 0;
      if (this.full) this._drawFull(); else this._drawMini();
      this._set(this.el.street, 'text', game.city.streetAt?.(P.pos.x, P.pos.z) ?? '');
    }
  }

  _dot(g, x, y, r, color) {
    g.beginPath(); g.arc(x, y, r, 0, 7);
    g.fillStyle = color; g.fill();
    g.lineWidth = 3; g.strokeStyle = '#1b1208'; g.stroke();
  }
  _arrow(g, x, y, angle, r) {
    g.save(); g.translate(x, y); g.rotate(angle);
    g.beginPath(); g.moveTo(0, -r); g.lineTo(r * 0.72, r * 0.75); g.lineTo(0, r * 0.35); g.lineTo(-r * 0.72, r * 0.75); g.closePath();
    g.fillStyle = '#ff7a2f'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#fff6e6'; g.stroke();
    g.restore();
  }
  _label(g, text, x, y) {
    g.lineWidth = 4; g.strokeStyle = '#1b1208cc'; g.strokeText(text, x, y);
    g.fillStyle = '#fff6e6'; g.fillText(text, x, y);
  }

  _drawMini() {
    const game = this.game, P = game.player, g = this.mini, size = 408, c = size / 2;
    const pos = P.vehicle && P.mode !== 'foot' ? P.vehicle.pos : P.pos;
    const yaw = game.cam?.yaw ?? 0;
    const zoom = P.mode === 'heli' ? 0.55 : P.mode === 'foot' ? 1.5 : 1; // screen px per metre
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#4f86a6';
    g.fillRect(0, 0, size, size);
    g.translate(c, c); g.rotate(yaw);
    if (this.mapImage) {
      const k = zoom / MAP_S;
      g.drawImage(this.mapImage, (MX - pos.x) * zoom, (MZ - pos.z) * zoom, MW * k, MH * k);
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    let X = 0, Y = 0;
    const place = (x, z, clampIt) => {
      const dx = (x - pos.x) * zoom, dz = (z - pos.z) * zoom;
      X = dx * cos - dz * sin; Y = dx * sin + dz * cos;
      const d = Math.hypot(X, Y), max = c - 20;
      if (d > max) { if (!clampIt) return false; X *= max / d; Y *= max / d; }
      X += c; Y += c;
      return true;
    };
    g.font = '600 19px system-ui'; g.textAlign = 'center'; g.lineJoin = 'round';
    for (const s of STATIONS) if (place(s.x, s.z, false)) this._label(g, s.name, X, Y - 14);
    if (game.missions?.active === null) for (const m of game.missions.list) if (place(m.start.x, m.start.z, false)) this._dot(g, X, Y, 9, '#ffa83a');
    if (this.nav && place(this.nav.x, this.nav.z, true)) this._dot(g, X, Y, 11, '#59d8ff');
    this._arrow(g, c, c, yaw - P.yaw, 17);
    place(pos.x, pos.z - 1e5, true);
    g.font = '800 22px system-ui'; this._label(g, 'N', X, Y + 8);
  }

  _drawFull() {
    const game = this.game, P = game.player, g = this.el.fullCanvas.getContext('2d');
    const k = MAP_S / 2, pos = P.vehicle && P.mode !== 'foot' ? P.vehicle.pos : P.pos;
    const X = x => (x - MX) * k, Y = z => (z - MZ) * k;
    g.fillStyle = '#4f86a6';
    g.fillRect(0, 0, MW / 2, MH / 2);
    if (this.mapImage) g.drawImage(this.mapImage, 0, 0, MW / 2, MH / 2);
    g.font = '600 21px system-ui'; g.textAlign = 'left'; g.lineJoin = 'round';
    // names alternate sides so the Loop stays readable
    for (const s of STATIONS) {
      const left = s.x < -330;
      g.textAlign = left ? 'right' : 'left';
      this._label(g, s.name, X(s.x) + (left ? -12 : 12), Y(s.z) + (s.z > 300 && s.z < 400 ? -12 : 7));
    }
    for (const m of game.missions?.list ?? []) {
      if (game.missions?.active !== null) break;
      this._dot(g, X(m.start.x), Y(m.start.z), 9, '#ffa83a');
    }
    if (this.nav) this._dot(g, X(this.nav.x), Y(this.nav.z), 8, '#59d8ff');
    this._arrow(g, X(pos.x), Y(pos.z), -P.yaw, 19);
  }
}

