// DOM overlay: minimap, city map with fast travel, stamina, speed, prompts, toasts, missions and dialogue.
// The DOM is only touched when a value changes.
// This module doubles as its own map-painting worker: it paints one streamed region at a time.
import { unpackCity } from './city.worker.js';
import { openSource, REGION } from './regions.js';
import { LINES, STATIONS } from './cta.js';
import { chip } from './chip.js';

const MAP_S = 0.5, MAP_PX = REGION * MAP_S; // pixels per metre of a region's picture
const KEPT = 20;                             // region pictures held at once
const WATER = '#4f86a6';

// ---------------------------------------------------------------- map painting (worker)
function paintRegion(region) {
  const canvas = new OffscreenCanvas(MAP_PX, MAP_PX), g = canvas.getContext('2d');
  g.fillStyle = WATER;
  g.fillRect(0, 0, MAP_PX, MAP_PX);
  g.setTransform(MAP_S, 0, 0, MAP_S, -region.rx * REGION * MAP_S, -region.rz * REGION * MAP_S);
  const tiles = [...region.tiles.values()];
  const trace = r => { g.moveTo(r[0], r[1]); for (let i = 2; i < r.length; i += 2) g.lineTo(r[i], r[i + 1]); g.closePath(); };
  const fill = (layer, color) => {
    g.fillStyle = g.strokeStyle = color; g.lineWidth = 1;
    for (const t of tiles) for (const poly of t.layers[layer]) { g.beginPath(); poly.forEach(trace); g.fill('evenodd'); g.stroke(); }
  };
  fill(1, '#b7a993');
  g.fillStyle = '#a39887';   // parking lots
  for (const t of tiles) for (const [, poly] of t.lots ?? []) { g.beginPath(); poly.forEach(trace); g.fill('evenodd'); }
  fill(2, '#7d9a5c'); fill(3, '#d8c28c'); fill(4, '#8d8577');
  g.fillStyle = '#988a76';
  g.beginPath();
  for (const t of tiles) for (const b of t.buildings) if (b.hi > 4 && b.lo < 1) trace(b.ring);
  g.fill();
  fill(0, '#f3e6cc');
  return canvas.transferToImageBitmap();
}

/** Street names for the zoomed map: one per street every few hundred metres, along its longer blocks. */
function labelsFor(region) {
  const out = [], placed = new Map();
  for (const e of [...region.edges].sort((a, b) => b.len - a.len)) {
    if (!e.name || e.len < 40) continue;
    const p = e.pts;
    let k = 0, best = 0;
    for (let i = 0; i + 3 < p.length; i += 2) { const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); if (l > best) { best = l; k = i; } }
    const x = (p[k] + p[k + 2]) / 2, z = (p[k + 1] + p[k + 3]) / 2;
    let near = placed.get(e.name);
    if (!near) placed.set(e.name, near = []);
    if (near.some(q => Math.hypot(q[0] - x, q[1] - z) < 450)) continue;
    near.push([x, z]);
    let a = Math.atan2(p[k + 3] - p[k + 1], p[k + 2] - p[k]);
    if (a > Math.PI / 2) a -= Math.PI; else if (a < -Math.PI / 2) a += Math.PI;
    out.push({ t: e.name, x, z, a, c: e.cls });
  }
  return out;
}

const inWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;
if (inWorker) {
  let source = null;
  self.onmessage = async ({ data }) => {
    try {
      if (data.base) { source = openSource(data.base, data.mock); return; }
      const region = await (await source).get(data.rx, data.rz);
      if (!region) return self.postMessage({ key: data.key, bitmap: null, labels: [] });
      const bitmap = paintRegion(region);
      self.postMessage({ key: data.key, bitmap, labels: labelsFor(region) }, [bitmap]);
    } catch (err) { console.warn('map painting failed', err); self.postMessage({ key: data.key, bitmap: null, labels: [], failed: true }); }
  };
}

// ---------------------------------------------------------------- the coarse whole-city layer
/** public/city/far.json: land, parks, main roads, rail and tall buildings in 4 m units, as paths in metres. */
async function loadFar() {
  const res = await fetch(new URL('city/far.json', document.baseURI).href);
  if (!res.ok) return null;
  const data = await res.json();
  const buf = await unpackCity(data), u = new Uint16Array(buf), s = new Int16Array(buf), k = data[1]?.unit ?? 4;
  let i = 0;
  const ring = (path, close) => {
    const n = u[i++];
    let x = 0, z = 0;
    for (let j = 0; j < n; j++) {
      x += s[i++]; z += s[i++];
      if (j) path.lineTo(x * k, z * k); else path.moveTo(x * k, z * k);
    }
    if (close) path.closePath();
  };
  const polys = () => {
    const path = new Path2D();
    for (let p = u[i++]; p > 0; p--) for (let r = u[i++]; r > 0; r--) ring(path, true);
    return path;
  };
  const byClass = count => {
    const paths = Array.from({ length: count }, () => new Path2D());
    for (let p = u[i++]; p > 0; p--) ring(paths[Math.min(count - 1, u[i++])], false);
    return paths;
  };
  const land = polys(), parks = polys(), roads = byClass(4), rail = byClass(2), tall = new Path2D();
  for (let p = u[i++]; p > 0; p--) { i += 3; ring(tall, true); }
  return { land, parks, roads, rail, tall };
}

// ---------------------------------------------------------------- places
const place = (name, lon, lat, r = 150) => ({ name, x: (lon + 87.626) * 82873, z: (41.889 - lat) * 111080, r, kind: 'sight' });
const PLACES = [
  place('Millennium Park', -87.6226, 41.8826), place('Willis Tower', -87.6359, 41.8789), place('Navy Pier', -87.6050, 41.8917, 220),
  place('Buckingham Fountain', -87.6189, 41.8758), place('Water Tower', -87.6244, 41.8972), place('Merchandise Mart', -87.6354, 41.8885),
  place('Wrigley Field', -87.6553, 41.9484, 220), place('United Center', -87.6742, 41.8807, 220), place('Rate Field', -87.6338, 41.8299, 220),
  place('Soldier Field', -87.6167, 41.8623, 220), place('Museum of Science and Industry', -87.5830, 41.7906, 220),
  place('Lincoln Park Zoo', -87.6337, 41.9214, 220), place('Garfield Park Conservatory', -87.7173, 41.8862, 200),
  place('University of Chicago', -87.5987, 41.7886, 250), place('Chinatown Gate', -87.6320, 41.8534),
  place('Logan Square', -87.7087, 41.9286), place('Humboldt Park', -87.7025, 41.9058, 250), place('Uptown', -87.6598, 41.9692, 200),
  place('Pullman', -87.6090, 41.6940, 250), place('Midway Airport', -87.7522, 41.7868, 400), place("O'Hare Airport", -87.9048, 41.9786, 700),
  // five stations are called Western: after the first of a name, the line tells them apart
  ...STATIONS.map((s, i) => ({
    name: STATIONS.findIndex(o => o.name === s.name) === i ? s.name : `${s.name} (${s.lines.join(', ')})`,
    x: s.x, z: s.z, r: s.underground ? 12 : 45, kind: 'station',
  })),
];

/** The neighbourhood at (x, z): the one whose outline holds it, else the nearest named point within 1.5 km. */
export function areaAt(areas, x, z) {
  let best = null, bd = 1500;
  for (const a of areas) {
    if (!a.rings) {
      const d = Math.hypot(a.x - x, a.z - z);
      if (d < bd) { bd = d; best = a; }
      continue;
    }
    for (const r of a.rings) {
      let inside = false;
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        if ((r[i + 1] > z) !== (r[j + 1] > z) && x < (r[j] - r[i]) * (z - r[i + 1]) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
      }
      if (inside) return a.name;
    }
  }
  return best?.name ?? null;
}

// ---------------------------------------------------------------- overlay
const CSS = `
#hud{position:fixed;inset:0;pointer-events:none;z-index:5;color:#fbf3e4;font:14px/1.35 system-ui,sans-serif;text-shadow:0 1px 2px #000c}
#hud div{box-sizing:border-box}
#hud .p{background:linear-gradient(#1b2433e6,#131a26e6);border:1px solid #f2b66155;border-radius:10px;box-shadow:0 4px 18px #0005}
#hud [hidden]{display:none!important}
body:has(#pause:not([hidden])) #hud{display:none}
#hud-street{position:absolute;left:18px;bottom:10px;width:210px;text-align:center;font-weight:700;letter-spacing:.04em;white-space:nowrap}
#hud-mini{position:absolute;left:18px;bottom:36px;width:204px;height:204px;border-radius:50%;border:3px solid #f7e3bd;box-shadow:0 4px 18px #0007;background:#4f86a6}
#hud-pips{position:absolute;left:50%;bottom:26px;transform:translateX(-50%);display:flex;gap:7px}
#hud-pips i{width:34px;height:8px;border-radius:4px;background:#1b2433cc;border:1px solid #fff6;overflow:hidden}
#hud-pips b{display:block;height:100%;width:100%;background:#ffc35c;transform-origin:left}
#hud-speed{position:absolute;right:20px;bottom:20px;padding:10px 18px;text-align:right;min-width:132px}
#hud-speed b{font-size:34px;font-weight:800;font-variant-numeric:tabular-nums}
#hud-speed span{margin-left:5px;color:#f2b661}
#hud-signals{position:absolute;right:20px;bottom:128px;width:132px;display:flex;justify-content:space-between;font:800 30px/1 system-ui;color:#ffb21f}
#hud-signals i{font-style:normal;visibility:hidden}
#hud-prompt{position:absolute;left:50%;bottom:58px;transform:translateX(-50%);padding:8px 16px;white-space:pre;font-weight:600}
#hud-toasts{position:absolute;left:50%;top:84px;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:6px;width:min(560px,80vw)}
#hud-toasts div{padding:8px 16px;text-align:center}
#hud-trains{position:absolute;right:20px;top:42%;min-width:250px;max-width:380px;padding:9px 0 4px;background:#0b0c0ef0;border:2px solid #c3c9cf;border-radius:5px;box-shadow:0 4px 18px #0007;text-shadow:none}
#hud-trains h4{margin:0 14px 6px;font-size:14px;color:#f2f4f6}
#hud-trains p{display:flex;align-items:center;gap:14px;margin:3px 6px;padding:6px 9px;border-radius:3px;font:700 15px ui-monospace,monospace;text-transform:uppercase;text-shadow:none}
#hud-trains span{flex:1;line-height:1.2}
#hud-trains b{white-space:nowrap}
.hud-line{display:inline-block;padding:0 8px;border-radius:3px;font-weight:700;text-transform:uppercase;white-space:nowrap;text-shadow:none}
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
#hud-full{position:absolute;inset:0;z-index:2;background:#4f86a6}
#hud-full canvas{position:absolute;inset:0;width:100%;height:100%}
#hud-full ul{position:absolute;right:16px;top:16px;list-style:none;margin:0;padding:12px 18px;line-height:1.9}
#hud-fade{position:absolute;inset:0;z-index:3;background:#05080c;opacity:0;transition:opacity .25s}
#hud-full li i{display:inline-block;width:22px;height:7px;border-radius:3px;margin-right:9px;vertical-align:middle}
`;
export class Hud {
  constructor(game) {
    this.game = game;
    this.cache = new Map();
    this.text = null; this.hintText = null; this.toasts = [];
    this.acc = 0; this.full = false; this.nav = null; this.mission = null;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    const root = this.root = document.createElement('div');
    root.id = 'hud';
    root.innerHTML = `
      <div id="hud-full" hidden><canvas></canvas><ul class="p"></ul></div>
      <div id="hud-fade"></div>
      <canvas id="hud-mini" width="408" height="408"></canvas>
      <div id="hud-street"></div>
      <div id="hud-pips"><i><b></b></i><i><b></b></i><i><b></b></i></div>
      <div id="hud-speed" class="p" hidden><b></b><span>mph</span><div></div></div>
      <div id="hud-signals"><i>◀</i><i>▶</i></div>
      <div id="hud-nav" class="p" hidden><svg viewBox="-16 -16 32 32"><path d="M0-13 10 9 0 4-10 9Z" fill="#59d8ff" stroke="#0b1017" stroke-width="1.5"/></svg><span></span></div>
      <div id="hud-mission" class="p" hidden><b></b><em></em><small></small></div>
      <div id="hud-trains" hidden></div>
      <div id="hud-toasts"></div>
      <div id="hud-talk" class="p" hidden><b></b><p></p><div></div></div>
      <div id="hud-prompt" class="p" hidden></div>`;
    document.body.append(root);
    const $ = s => root.querySelector(s);
    this.el = {
      mini: $('#hud-mini'), street: $('#hud-street'), pips: $('#hud-pips'), pipBars: root.querySelectorAll('#hud-pips b'),
      speed: $('#hud-speed'), speedN: $('#hud-speed b'), alt: $('#hud-speed div'), signalL: $('#hud-signals i:first-child'), signalR: $('#hud-signals i:last-child'),
      nav: $('#hud-nav'), arrow: $('#hud-nav svg'), dist: $('#hud-nav span'),
      mission: $('#hud-mission'), mTitle: $('#hud-mission b'), mTime: $('#hud-mission em'), mLine: $('#hud-mission small'),
      toasts: $('#hud-toasts'), talk: $('#hud-talk'), talkName: $('#hud-talk b'), talkText: $('#hud-talk p'), talkList: $('#hud-talk div'),
      prompt: $('#hud-prompt'), full: $('#hud-full'), fullCanvas: $('#hud-full canvas'), legend: $('#hud-full ul'), fade: $('#hud-fade'),
    };
    this.mini = this.el.mini.getContext('2d');
    const seen = new Set();
    this.el.legend.innerHTML = LINES.filter(l => !seen.has(l.name) && seen.add(l.name)).map(l => `<li><i style="background:${l.color}"></i>${l.name} Line</li>`).join('')
      + '<li><i style="background:#ffa83a"></i>Mission</li><li><i style="background:#59d8ff"></i>Objective</li>'
      + '<li style="opacity:.8">Drag to pan, scroll to zoom<br>Click a place you have been to travel there<br>C centre &middot; M close</li>';
    this.pictures = new Map();   // region key -> { bitmap, labels, used }
    this.far = undefined;        // coarse city layer, fetched the first time the map opens
    this.view = { x: 0, z: 0, k: 0.4, w: 1, h: 1, cx: 0, cy: 0, drag: null, moved: 0, dirty: true };
    this.visited = new Set();
    try { for (const n of JSON.parse(localStorage.getItem('chicago.visited') ?? '[]')) this.visited.add(n); } catch { /* private mode */ }
    this.lookT = 0; this.tick = 0;
    this.areas = []; this.area = undefined; this.areaNext = null; this.areaT = 0;
    this.paths = LINES.map(l => {
      const path = new Path2D(), p = l.pts;
      path.moveTo(p[0], p[1]);
      for (let i = 2; i < p.length; i += 2) path.lineTo(p[i], p[i + 1]);
      return path;
    });
    fetch(new URL('city/areas.json', document.baseURI)).then(r => r.ok ? r.json() : null).then(j => { if (j) this.areas = j.areas; }).catch(() => {});
    this.base = document.createElement('canvas');
    this._map();
    this._mouse();
  }

  _map() {
    try {
      const w = this.painter = new Worker(new URL('./hud.js', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => {
        const p = this.pictures.get(data.key);
        if (data.failed) { this.pictures.delete(data.key); return; }
        if (!p) { data.bitmap?.close(); return; }
        p.bitmap = data.bitmap; p.labels = data.labels;
        this.view.dirty = true; this.acc = 1;
      };
      w.onerror = e => console.warn('map painting failed', e.message);
      w.postMessage({ base: document.baseURI, mock: new URLSearchParams(location.search).get('mock') });
    } catch (err) { console.warn('no map', err); }
  }

  /** The picture of region (rx, rz), asking for it if need be. */
  _picture(rx, rz) {
    const key = `${rx}_${rz}`;
    let p = this.pictures.get(key);
    if (!p) {
      // one request at a time would starve the far corner; a few in flight keep the worker fed without a queue of stale ones
      let waiting = 0;
      for (const q of this.pictures.values()) if (q.bitmap === undefined) waiting++;
      if (waiting >= 3 || !this.painter) return null;
      this.pictures.set(key, p = { bitmap: undefined, labels: [], used: 0 });
      this.painter.postMessage({ key, rx, rz });
      if (this.pictures.size > KEPT) {
        let old = null, age = this.tick;
        for (const [k, q] of this.pictures) if (q.bitmap !== undefined && q.used < age) { age = q.used; old = k; }
        if (old) { this.pictures.get(old).bitmap?.close(); this.pictures.delete(old); }
      }
    }
    p.used = this.tick;
    return p;
  }

  // ---------- full map controls ----------
  // Taken in the capture phase so the camera does not turn and the player does not act underneath the map.
  _mouse() {
    const v = this.view;
    const at = e => {
      if (document.pointerLockElement) { v.cx += e.movementX; v.cy += e.movementY; }
      else { v.cx = e.clientX; v.cy = e.clientY; }
      v.cx = Math.max(0, Math.min(innerWidth, v.cx)); v.cy = Math.max(0, Math.min(innerHeight, v.cy));
    };
    const take = (type, fn) => addEventListener(type, e => {
      if (!this.full || this.game.paused) return;
      fn(e);
      e.stopImmediatePropagation();
    }, { capture: true, passive: false });
    take('mousemove', e => {
      const px = v.cx, py = v.cy;
      at(e);
      if (v.drag && !(e.buttons & 1)) v.drag = false; // let go while the game was paused
      if (!v.drag) return;
      // the mouse's own travel counts too: a locked cursor held at the edge does not move on the map
      v.moved += Math.max(Math.abs(v.cx - px) + Math.abs(v.cy - py), Math.abs(e.movementX) + Math.abs(e.movementY));
      v.x -= (v.cx - px) / v.k; v.z -= (v.cy - py) / v.k; v.dirty = true;
    });
    take('mousedown', e => { if (e.button === 0) { if (!document.pointerLockElement) at(e); v.drag = true; v.moved = 0; } });
    take('mouseup', () => { if (v.drag && v.moved < 6) this._pick(); v.drag = false; });
    take('wheel', e => {
      const wx = v.x + (v.cx - v.w / 2) / v.k, wz = v.z + (v.cy - v.h / 2) / v.k;
      v.k = Math.max(0.018, Math.min(2.5, v.k * (e.deltaY < 0 ? 1.25 : 0.8)));
      v.x = wx - (v.cx - v.w / 2) / v.k; v.z = wz - (v.cy - v.h / 2) / v.k; v.dirty = true;
      e.preventDefault();
    });
    take('click', () => {});
  }

  /** The visited place under the cursor, if any. */
  _under() {
    const v = this.view;
    let best = null, bd = 16 * 16;
    for (const p of PLACES) {
      if (!this.visited.has(p.name)) continue;
      const d = ((p.x - v.x) * v.k + v.w / 2 - v.cx) ** 2 + ((p.z - v.z) * v.k + v.h / 2 - v.cy) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  _pick() {
    const p = this._under(), player = this.game.player;
    if (!p || !player) return;
    if (this.game.missions?.active != null) { this.toast('Finish or quit the mission first'); return; }
    this._open(false);
    this.toast(`Travelling to ${p.name}`);
    if (player.travel) player.travel(p.x, p.z);
    else Promise.resolve(this.game.city.prefetch?.(p.x, p.z)).then(() => player.teleport(p.x, p.z));
  }

  _open(on) {
    this.full = on;
    this._set(this.el.full, 'hidden', !on);
    if (!on) return;
    const v = this.view, P = this.game.player, pos = P.vehicle && P.mode !== 'foot' ? P.vehicle.pos : P.pos;
    v.x = pos.x; v.z = pos.z; v.cx = innerWidth / 2; v.cy = innerHeight / 2; v.drag = false; v.dirty = true;
    this.game.input?.clear?.();
    if (this.far === undefined) {
      this.far = null;
      loadFar().then(f => { this.far = f; v.dirty = true; }, e => console.warn('no city layer', e));
    }
  }

  /** Fade to black (1) and back (0), for fast travel. */
  fade(to, seconds = 0.25) {
    this.el.fade.style.transition = `opacity ${seconds}s`;
    this.el.fade.style.opacity = to;
  }

  /** Says which neighbourhood the player has come into, once they are properly in it. */
  _enter(pos) {
    if (!this.areas.length) return;
    const now = areaAt(this.areas, pos.x, pos.z);
    if (now !== this.areaNext) { this.areaNext = now; this.areaT = 0; return; }
    if (++this.areaT < 3 || now === this.area) return;
    this.area = now;
    if (now) this.toast(`Entering ${now}`);
  }

  _there(P) { return P.pos.y < 14 && (P.mode !== 'heli' || !!P.vehicle?.grounded); }

  _discover(pos) {
    for (const p of PLACES) {
      if (this.visited.has(p.name) || (p.x - pos.x) ** 2 + (p.z - pos.z) ** 2 > p.r * p.r) continue;
      this.visited.add(p.name);
      this.toast(`Discovered: ${p.name}`);
      try { localStorage.setItem('chicago.visited', JSON.stringify([...this.visited])); } catch { /* private mode */ }
      return;
    }
  }

  // ---------- saves ----------
  /** A name for a save made here. */
  placeName(x, z, y) {
    let best = null, bd = 350 * 350;
    for (const p of PLACES) {
      const d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    return best?.name ?? this.game.city.streetAt?.(x, z, y) ?? 'Chicago';
  }

  setVisited(names) {
    this.visited = new Set(names);
    try { localStorage.setItem('chicago.visited', JSON.stringify(names)); } catch { /* private mode */ }
  }

  /** Nothing left over from the run that ends here. */
  reset() {
    this.area = undefined;
    this._open(false);
    for (const t of this.toasts) t.el.remove();
    this.toasts.length = 0;
    this.text = this.hintText = null;
    this.dialogue(null);
    this.setMission(null);
    this.setNav(null);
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
  /** The next trains at the player's platform edge ({ station, rows }), or null away from a platform. Stays until changed. */
  trains(info) {
    const rows = (info?.rows ?? []).map(r => ({ ...chip(r.color, r.dest), when: r.s < 0 ? '' : r.s < 60 ? 'Due' : `${Math.round(r.s / 60)} min` }));
    const key = info ? JSON.stringify([info.station, rows]) : '';
    if (key === this._trains) return;
    this._trains = key;
    const make = (tag, ...children) => { const el = document.createElement(tag); el.append(...children); return el; };
    const el = this.root.querySelector('#hud-trains');
    el.replaceChildren(...(info ? [make('h4', info.station)] : []), ...rows.map(r => {
      const row = make('p', make('span', r.dest), make('b', r.when));
      row.style.background = r.color; row.style.color = r.ink;
      return row;
    }));
    el.hidden = !info;
  }
  /** A prompt's or toast's text: a string, or a list of strings and line chips (chip.js), built as elements. */
  _fill(el, text) {
    el.replaceChildren(...[].concat(text).map(p => {
      if (typeof p === 'string') return p;
      const s = document.createElement('span');
      s.className = 'hud-line'; s.textContent = p.dest; s.style.background = p.color; s.style.color = p.ink;
      return s;
    }));
  }
  /** Like prompt(), but lasts for this frame only. */
  hint(text) { this.hintText = text; }
  toast(text) {
    const last = this.toasts[this.toasts.length - 1], key = JSON.stringify(text);
    if (last && last.key === key) { last.t = 4.5; return; }
    const el = document.createElement('div');
    el.className = 'p'; this._fill(el, text);
    this.el.toasts.append(el);
    this.toasts.push({ el, key, t: 4.5 });
    if (this.toasts.length > 3) this.toasts.shift().el.remove();
  }
  setMission(m) {
    this._set(this.el.mission, 'hidden', !m);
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
    const hint = this.talking ? null : this.hintText || this.text;
    this.hintText = null;
    this._set(this.el.prompt, 'hidden', !hint || this.full);
    const said = hint ? JSON.stringify(hint) : null;
    if (hint && said !== this._said) { this._said = said; this._fill(this.el.prompt, hint); }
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
      this._set(this.el.alt, 'text', P.mode === 'heli' ? `altitude ${Math.round(v.pos.y * 3.281 / 10) * 10} ft` : v.cruise ? `CRUISE ${Math.round(v.cruise * 2.237)}` : '');
    }
    const lit = !foot && v && game.vehicles?.blinkOn ? v.signal : 0;
    this._set(this.el.signalL, 'visibility', lit === -1 || lit === 2 ? 'visible' : 'hidden');
    this._set(this.el.signalR, 'visibility', lit === 1 || lit === 2 ? 'visible' : 'hidden');
    if (game.input?.hit('KeyM')) { this._open(!this.full); this.acc = 1; }
    if (this.full && game.input?.hit('KeyC')) { const v = this.view; v.x = P.pos.x; v.z = P.pos.z; v.dirty = true; }
    // down on the ground or up on a deck (they reach 12.1 m), but not from a helicopter in the air
    if ((this.lookT += dt) > 0.5) { this.lookT = 0; if (this._there(P)) { this._discover(P.pos); this._enter(P.pos); } }
    this.tick++;
    if ((this.acc += dt) >= (this.full ? 0 : 1 / 30)) {
      this.acc = 0;
      if (this.full) this._drawFull(); else this._drawMini();
      this._set(this.el.street, 'text', game.city.streetAt?.(P.pos.x, P.pos.z, P.mode === 'heli' ? undefined : P.pos.y) ?? '');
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
    g.fillStyle = WATER;
    g.fillRect(0, 0, size, size);
    g.translate(c, c); g.rotate(yaw);
    g.scale(zoom, zoom); g.translate(-pos.x, -pos.z);
    // the pictures of the regions the circle can reach
    const reach = c * 1.05 / zoom;
    for (let rx = Math.floor((pos.x - reach) / REGION); rx <= Math.floor((pos.x + reach) / REGION); rx++) {
      for (let rz = Math.floor((pos.z - reach) / REGION); rz <= Math.floor((pos.z + reach) / REGION); rz++) {
        const p = this._picture(rx, rz);
        if (p?.bitmap) g.drawImage(p.bitmap, rx * REGION, rz * REGION, REGION, REGION);
      }
    }
    this._lines(g, 1);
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

  /** CTA lines and stations, in world coordinates. k: metres of width per unit. */
  _lines(g, k) {
    g.lineCap = g.lineJoin = 'round';
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < LINES.length; i++) {
      g.lineWidth = (pass ? 19 : 27) * k; g.strokeStyle = pass ? LINES[i].color : '#22170f'; g.stroke(this.paths[i]);
    }
    g.fillStyle = '#fff8ea'; g.strokeStyle = '#22170f'; g.lineWidth = 6 * k;
    for (const s of STATIONS) { g.beginPath(); g.arc(s.x, s.z, 15 * k, 0, 7); g.fill(); g.stroke(); }
  }

  /** Everything on the full map that only changes when the view does. */
  _drawBase() {
    const v = this.view, g = this.base.getContext('2d'), dpr = this.dpr;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = WATER;
    g.fillRect(0, 0, this.base.width, this.base.height);
    g.setTransform(v.k * dpr, 0, 0, v.k * dpr, (v.w / 2 - v.x * v.k) * dpr, (v.h / 2 - v.z * v.k) * dpr);
    const x0 = v.x - v.w / 2 / v.k, x1 = v.x + v.w / 2 / v.k, z0 = v.z - v.h / 2 / v.k, z1 = v.z + v.h / 2 / v.k;
    const far = this.far, px = 1 / v.k; // metres per screen pixel
    g.lineCap = g.lineJoin = 'round';
    if (far) {
      g.fillStyle = '#b7a993'; g.fill(far.land, 'evenodd');
      g.fillStyle = '#7d9a5c'; g.fill(far.parks, 'evenodd');
      if (v.k > 0.05) { g.fillStyle = '#8d7f6b'; g.fill(far.tall); }
      for (let c = 3; c >= 0; c--) { g.lineWidth = Math.max([22, 20, 16, 13][c], [2.6, 2, 1.4, 0.9][c] * px); g.strokeStyle = c < 2 ? '#f6c96a' : '#f3e6cc'; g.stroke(far.roads[c]); }
      g.lineWidth = Math.max(6, px); g.strokeStyle = '#5a5148';
      g.stroke(far.rail[0]); g.stroke(far.rail[1]);
    }
    // close up, the region pictures carry every street and building
    if (v.k >= 0.16 || !far) {
      for (let rx = Math.floor(x0 / REGION); rx <= Math.floor(x1 / REGION); rx++) {
        for (let rz = Math.floor(z0 / REGION); rz <= Math.floor(z1 / REGION); rz++) {
          const p = this._picture(rx, rz);
          if (p?.bitmap) g.drawImage(p.bitmap, rx * REGION, rz * REGION, REGION, REGION);
          else if (!p || p.bitmap === undefined) v.again = true;
        }
      }
    }
    this._lines(g, Math.max(0.3, px * 0.22));
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    if (v.k >= 0.45) {
      g.font = '600 12px system-ui';
      const taken = [];
      for (const p of this.pictures.values()) for (const l of p.labels) {
        if (l.x < x0 || l.x > x1 || l.z < z0 || l.z > z1 || (l.c > 4 && v.k < 0.8)) continue;
        const x = (l.x - x0) * v.k, y = (l.z - z0) * v.k;
        if (taken.some(t => Math.abs(t[0] - x) < 70 && Math.abs(t[1] - y) < 16)) continue;
        taken.push([x, y]);
        g.save(); g.translate(x, y); g.rotate(l.a);
        g.lineWidth = 3; g.strokeStyle = '#fff6e6'; g.strokeText(l.t, 0, 0);
        g.fillStyle = '#2a2016'; g.fillText(l.t, 0, 0);
        g.restore();
      }
    }
    g.textBaseline = 'alphabetic';
  }

  _drawFull() {
    const game = this.game, P = game.player, v = this.view, canvas = this.el.fullCanvas, g = canvas.getContext('2d');
    const dpr = this.dpr = Math.min(1.5, devicePixelRatio || 1);
    v.w = innerWidth; v.h = innerHeight;
    const W = Math.round(v.w * dpr), H = Math.round(v.h * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = this.base.width = W; canvas.height = this.base.height = H; v.dirty = true; }
    if (v.dirty || (v.again && this.tick % 10 === 0)) { v.dirty = v.again = false; this._drawBase(); }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.base, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const X = x => (x - v.x) * v.k + v.w / 2, Y = z => (z - v.z) * v.k + v.h / 2;
    g.font = '600 13px system-ui'; g.textAlign = 'left'; g.lineJoin = 'round';
    const over = this._under();
    for (const p of PLACES) {
      const x = X(p.x), y = Y(p.z), seen = this.visited.has(p.name), station = p.kind === 'station';
      if (x < -50 || y < -50 || x > v.w + 50 || y > v.h + 50) continue;
      if (!seen) { if (!station && v.k > 0.05) this._dot(g, x, y, 3, '#9a948a'); continue; }
      this._dot(g, x, y, p === over ? 8 : 5, station ? '#fff8ea' : '#e8503a');
      if (!station || v.k > 0.3 || p === over) this._label(g, p.name, x + 10, y + 4);
    }
    if (v.k < 0.2) {   // neighbourhood names over the whole city
      g.textAlign = 'center';
      const taken = [];
      for (const a of this.areas) {
        if (!a.rings) continue;
        const x = X(a.x), y = Y(a.z);
        if (x < 0 || y < 0 || x > v.w || y > v.h || taken.some(t => Math.abs(t[0] - x) < 110 && Math.abs(t[1] - y) < 20)) continue;
        taken.push([x, y]);
        this._label(g, a.name, x, y);
      }
      g.textAlign = 'left';
    }
    for (const m of game.missions?.list ?? []) {
      if (game.missions?.active !== null) break;
      this._dot(g, X(m.start.x), Y(m.start.z), 7, '#ffa83a');
    }
    if (this.nav) this._dot(g, X(this.nav.x), Y(this.nav.z), 7, '#59d8ff');
    const pos = P.vehicle && P.mode !== 'foot' ? P.vehicle.pos : P.pos;
    this._arrow(g, X(pos.x), Y(pos.z), -P.yaw, 14);
    // cursor (the real one is hidden while the mouse is locked)
    g.beginPath(); g.moveTo(v.cx - 9, v.cy); g.lineTo(v.cx + 9, v.cy); g.moveTo(v.cx, v.cy - 9); g.lineTo(v.cx, v.cy + 9);
    g.lineWidth = 4; g.strokeStyle = '#1b1208'; g.stroke(); g.lineWidth = 2; g.strokeStyle = '#fff6e6'; g.stroke();
    if (over) this._label(g, `Travel to ${over.name}`, v.cx + 14, v.cy + 22);
  }
}
