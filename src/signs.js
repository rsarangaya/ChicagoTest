// Shared sign text (makeTextAtlas) plus the street signs and station name boards.
import * as THREE from 'three/webgpu';
import { attribute, float, frontFacing, mix, step, texture, uv, vec2, vec3 } from 'three/tsl';
import { STATIONS, LINES } from './cta.js';
import { frontWall } from './stationmore.js';
import { ROAD, SPEEDS } from './stops.js';
import { culled } from './cull.js';
import { shove } from './clearance.js';

// ---------------------------------------------------------------- text atlas
// labels: [{ text, bg, fg, stripe?, sub?, w, h }]
//   w, h    cell size in pixels. Values of h up to 8 are taken as metres and drawn at 128 px/m.
//   text    "\n" splits lines. Long lines are squeezed to fit.
//   stripe  colour or array of colours, drawn as a band along the bottom
//   sub     small text stacked at the right end (block number on a street blade)
//   border  colour of a thin frame just inside the edge
//   size    text height as a share of the cell (default 0.74)
//   bg, fg, stripe: CSS colour strings or 0xrrggbb numbers
// Returns { texture, uv(i), ready, width, height }.
//   uv(i) -> [u0, v0, u1, v1], bottom-left and top-right in ordinary geometry uv space (v up),
//   so a quad samples mix(vec2(u0, v0), vec2(u1, v1), uv()).
// Drawing is spread over frames (about 3 ms each); `ready` resolves when the texture is complete.
const PAD = 4, WIDTH = 2048, MAX_HEIGHT = 4096, SLICE_MS = 3;
const FONT = '"Arial Narrow", "Roboto Condensed", "Helvetica Neue Condensed", "Liberation Sans Narrow", "Nimbus Sans Narrow", Arial, "Helvetica Neue", Helvetica, sans-serif';
const css = (c, fallback) => (typeof c === 'number' ? '#' + c.toString(16).padStart(6, '0') : c || fallback);

export function packLabels(labels, shrink = 1) {
  const cells = labels.map((l) => {
    const k = (l.h <= 8 ? 128 : 1) * shrink;
    const w = Math.min(WIDTH - PAD * 2, Math.max(8, Math.round((l.w || 4) * k)));
    return { w, h: Math.max(8, Math.round((l.h || 1) * k)), x: 0, y: 0 };
  });
  // shelf packing, tallest first
  const order = cells.map((_, i) => i).sort((a, b) => cells[b].h - cells[a].h);
  let x = 0, y = 0, shelf = 0;
  for (const i of order) {
    const c = cells[i], w = c.w + PAD * 2, h = c.h + PAD * 2;
    if (x + w > WIDTH) { x = 0; y += shelf; shelf = 0; }
    c.x = x + PAD; c.y = y + PAD;
    x += w; shelf = Math.max(shelf, h);
  }
  const used = y + shelf;
  if (used > MAX_HEIGHT && shrink > 0.3) return packLabels(labels, shrink * Math.sqrt(MAX_HEIGHT / used) * 0.97);
  const height = Math.ceil(Math.max(64, used) / 64) * 64;
  return { cells, height: Math.min(height, MAX_HEIGHT) };
}

function fitText(ctx, text, cx, cy, maxW, size) {
  ctx.font = `bold ${size}px ${FONT}`;
  const w = ctx.measureText(text).width;
  ctx.save();
  ctx.translate(cx, cy);
  if (w > maxW) ctx.scale(maxW / w, 1);
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function drawLabel(ctx, l, c) {
  const { x, y, w, h } = c;
  const bg = css(l.bg, '#00664f'), fg = css(l.fg, '#ffffff');
  // the padding carries the background colour, so mipmaps never bleed a neighbour in
  ctx.fillStyle = bg;
  ctx.fillRect(x - PAD, y - PAD, w + PAD * 2, h + PAD * 2);
  if (l.shape) return drawShield(ctx, l, c);
  let textH = h;
  const stripes = l.stripe === undefined ? [] : [].concat(l.stripe);
  if (stripes.length) {
    const band = Math.max(4, Math.round(h * 0.2));
    textH = h - band;
    stripes.forEach((s, k) => {
      ctx.fillStyle = css(s, fg);
      const a = Math.round(x + w * k / stripes.length), b = Math.round(x + w * (k + 1) / stripes.length);
      ctx.fillRect(k ? a : a - PAD, y + textH, b - a + (k ? 0 : PAD) + (k === stripes.length - 1 ? PAD : 0), band + PAD);
    });
  }
  if (l.border) {
    const t = Math.max(2, Math.round(textH * 0.05));
    ctx.strokeStyle = css(l.border, fg);
    ctx.lineWidth = t;
    ctx.strokeRect(x + t * 1.5, y + t * 1.5, w - t * 3, textH - t * 3);
  }
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const margin = Math.max(3, textH * (l.border ? 0.16 : 0.1));
  let left = x + margin, width = w - margin * 2;
  if (l.sub) {
    const subW = Math.min(w * 0.24, textH * 0.95);
    const lines = String(l.sub).split(' ');
    const size = textH * 0.36;
    lines.forEach((s, k) => fitText(ctx, s, x + w - margin - subW / 2, y + textH / 2 + (k - (lines.length - 1) / 2) * size * 1.02, subW, size));
    width -= subW + margin;
  }
  const lines = String(l.text).split('\n');
  const size = textH * (lines.length > 1 ? 0.84 / lines.length : l.size || 0.74);
  lines.forEach((s, k) => fitText(ctx, s, left + width / 2, y + textH / 2 + (k - (lines.length - 1) / 2) * size * 1.08 + size * 0.04, width, size));
}

// the square plates of the expressways: interstate and US route shields, do not enter
function drawShield(ctx, l, { x, y, w, h }) {
  const path = (points) => { ctx.beginPath(); points.forEach(([a, b], i) => ctx[i ? 'lineTo' : 'moveTo'](x + a * w, y + b * h)); ctx.closePath(); ctx.fill(); };
  const band = (colour, a, b, ww, hh) => { ctx.fillStyle = colour; ctx.fillRect(x + a * w, y + b * h, ww * w, hh * h); };
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (l.shape === 'N') {
    band('#f2f2ee', 0, 0, 1, 1);
    ctx.fillStyle = '#b5121b';
    ctx.beginPath();
    ctx.arc(x + w / 2, y + h / 2, h * 0.47, 0, Math.PI * 2);
    ctx.fill();
    band('#f2f2ee', 0.18, 0.41, 0.64, 0.18);
    return;
  }
  band(l.shape === 'I' ? '#00694e' : '#111214', 0, 0, 1, 1);
  const outline = [[0.08, 0.1], [0.3, 0.14], [0.5, 0.06], [0.7, 0.14], [0.92, 0.1], [0.97, 0.3], [0.9, 0.62], [0.74, 0.82], [0.5, 0.96], [0.26, 0.82], [0.1, 0.62], [0.03, 0.3]];
  ctx.fillStyle = '#f2f2ee';
  path(outline);
  const inner = outline.map(([a, b]) => [0.5 + (a - 0.5) * 0.9, 0.5 + (b - 0.5) * 0.9]);
  if (l.shape === 'I') {
    ctx.fillStyle = '#1f3f8f';
    path(inner);
    ctx.fillStyle = '#b5121b';
    path([...inner.slice(0, 6), [0.89, 0.31], [0.11, 0.31], inner[11]]);
  }
  ctx.fillStyle = l.shape === 'I' ? '#ffffff' : '#111214';
  fitText(ctx, String(l.text), x + w / 2, y + h * (l.shape === 'I' ? 0.6 : 0.52), w * 0.7, h * 0.46);
}

export function makeTextAtlas(labels) {
  const { cells, height } = packLabels(labels);
  // without a DOM or a 2D context (node tests) the layout and uv() still work; nothing is drawn
  const canvas = typeof document === 'undefined' ? { width: 0, height: 0 } : document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = height;
  const ctx = canvas.getContext?.('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;

  let next = 0, done;
  const ready = new Promise((r) => { done = r; });
  const step = () => {
    const t = performance.now();
    if (!ctx) next = labels.length;
    while (next < labels.length && performance.now() - t < SLICE_MS) { drawLabel(ctx, labels[next], cells[next]); next++; }
    if (next < labels.length) setTimeout(step, 16);
    else { texture.needsUpdate = true; done(); }
  };
  step();

  const rects = cells.map((c) => Object.freeze([
    (c.x + 0.5) / WIDTH, 1 - (c.y + c.h - 0.5) / height, (c.x + c.w - 0.5) / WIDTH, 1 - (c.y + 0.5) / height,
  ]));
  return { texture, uv: (i) => rects[i], ready, width: WIDTH, height };
}

// ---------------------------------------------------------------- instanced sign boxes
// A unit box whose two large faces (+z, -z) show the whole atlas cell, unmirrored from either side.
// Its other faces take the cell's corner colour.
function signBox() {
  const g = new THREE.BoxGeometry(1, 1, 1);
  const uv = g.attributes.uv, n = g.attributes.normal;
  for (let i = 0; i < uv.count; i++) if (Math.abs(n.getZ(i)) < 0.5) uv.setXY(i, 0.01, 0.01);
  return g;
}

/** Material for instanced quads or boxes that carry a per-instance vec4 attribute "rect" = atlas.uv(i). */
export function makeSignMaterial(atlas) {
  const rect = attribute('rect', 'vec4');
  const colour = texture(atlas.texture, mix(rect.xy, rect.zw, uv()), null).bias(-0.35);
  const material = new THREE.MeshLambertNodeMaterial();
  material.colorNode = colour.rgb.mul(0.6);
  material.emissiveNode = colour.rgb.mul(0.42); // retroreflective: still readable in shade
  return material;
}

const RANGE = 350, CELL = 64; // m: signs further off are not drawn
const HIGH = 120; // m: from higher up no sign can be read

const m4 = new THREE.Matrix4(), quat = new THREE.Quaternion(), pos = new THREE.Vector3(), size = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);

/**
 * One instanced draw of sign boxes near the camera. items are [x, y, z, yaw, width, height, depth, label];
 * the mesh sits at the middle of the camera's cell, so instance offsets stay small far from the origin.
 */
class SignBoxes {
  constructor(atlas, capacity) {
    const geometry = signBox();
    this.rects = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.rects.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('rect', this.rects);
    const mesh = this.mesh = new THREE.InstancedMesh(geometry, makeSignMaterial(atlas), capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    mesh.count = 0;
    this.capacity = capacity;
  }

  begin(x, z) {
    this.mesh.position.set(x, 0, z);
    this.mesh.updateMatrix();
    this.mesh.matrixWorldNeedsUpdate = true;
    this.mesh.count = 0;
  }

  add(items, o, rect) {
    const i = this.mesh.count;
    if (i >= this.capacity) return;
    quat.setFromAxisAngle(UP, items[o + 3]);
    pos.set(items[o] - this.mesh.position.x, items[o + 1], items[o + 2] - this.mesh.position.z);
    this.mesh.setMatrixAt(i, m4.compose(pos, quat, size.set(items[o + 4], items[o + 5], items[o + 6])));
    this.rects.array.set(rect, i * 4);
    this.mesh.count = i + 1;
  }

  end() {
    this.mesh.instanceMatrix.needsUpdate = true;
    this.rects.needsUpdate = true;
  }
}

const near = (items, o, x, z) => {
  const dx = items[o] - x, dz = items[o + 2] - z;
  return dx * dx + dz * dz < RANGE * RANGE;
};

// ---------------------------------------------------------------- street signs, refilled from the loaded tiles
const AW = 1024, AH = 2048;
const NAME_W = 256, NAME_H = 64, NAME_ROWS = 24; // names on top
const NUM = 64; // block numbers below
export class StreetSigns {
  constructor(scene) {
    const canvas = typeof document === 'undefined' ? { width: 0, height: 0 } : document.createElement('canvas');
    canvas.width = AW;
    canvas.height = AH;
    this.ctx = canvas.getContext?.('2d');
    this.ctx?.fillRect(0, 0, AW, AH);
    const tex = this.texture = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    const slots = (x0, y0, w, h, cols, rows) => Array.from({ length: cols * rows }, (_, i) => ({
      cell: { x: x0 + (i % cols) * w + PAD, y: y0 + ((i / cols) | 0) * h + PAD, w: w - PAD * 2, h: h - PAD * 2 }, key: null, used: 0,
    }));
    this.names = slots(0, 0, NAME_W, NAME_H, AW / NAME_W, NAME_ROWS);
    this.numbers = slots(0, NAME_H * NAME_ROWS, NUM, NUM, AW / NUM, (AH - NAME_H * NAME_ROWS) / NUM);
    this.byKey = new Map();
    this.stamp = 0;
    this.drawn = false;
    // the first number slot is the plain grey of posts and arms
    this.blank = this._slot(this.numbers, ' ', { text: '', bg: '#3a3f44' });
    this.boxes = new SignBoxes({ texture: tex }, 3072);
    this.tiles = new Map(); // key -> { boxes, labels }
    this.cell = '';
    this.dirty = false;
    culled(scene, this.boxes.mesh);
  }

  add(key, data) { this.tiles.set(key, data); this.dirty = true; }

  remove(key) { if (this.tiles.delete(key)) this.dirty = true; }

  _slot(slots, key, label) {
    let slot = this.byKey.get(key);
    if (!slot) {
      for (const c of slots) if (c !== this.blank && (!slot || c.used < slot.used)) slot = c;
      if (slot.used === this.stamp && this.stamp) return this.blank; // all on show
      if (slot.key !== null) this.byKey.delete(slot.key);
      slot.key = key;
      this.byKey.set(key, slot);
      const c = slot.cell;
      slot.rect = [(c.x + 0.5) / AW, 1 - (c.y + c.h - 0.5) / AH, (c.x + c.w - 0.5) / AW, 1 - (c.y + 0.5) / AH];
      if (this.ctx) { drawLabel(this.ctx, label, c); this.drawn = true; }
    }
    slot.used = this.stamp;
    return slot;
  }

  update(at) {
    const cx = Math.floor(at.x / CELL), cz = Math.floor(at.z / CELL), high = at.y > HIGH;
    const cell = `${cx},${cz},${high}`;
    if (cell === this.cell && !this.dirty) return;
    this.cell = cell;
    this.dirty = false;
    this.stamp++;
    const mx = (cx + 0.5) * CELL, mz = (cz + 0.5) * CELL;
    this.boxes.begin(mx, mz);
    if (!high) {
      for (const { boxes, labels } of this.tiles.values()) {
        for (let o = 0; o < boxes.length; o += 8) {
          if (!near(boxes, o, mx, mz)) continue;
          const l = labels[boxes[o + 7]];
          const slot = !l.text ? this.blank
            : this._slot(l.w > 100 ? this.names : this.numbers, `${l.w > 100 ? 'n' : 'b'}${l.border ? 'x' : ''}${l.shape ?? ''}${l.bg}${l.text}`, l);
          this.boxes.add(boxes, o, slot.rect);
        }
      }
    }
    this.boxes.end();
    if (this.drawn) { this.texture.needsUpdate = true; this.drawn = false; }
  }
}

// ---------------------------------------------------------------- station name boards
const hex = (c) => css(c, '#888888');
// every board and post stays out of the trains' way: moved straight from the track until both ends are clear
export function outOfTheWay(x, y, z, yaw, w, h, d) {
  for (let round = 0; round < 3; round++) {
    let mx = 0, mz = 0;
    for (const a of [-0.5, -0.25, 0, 0.25, 0.5]) {
      for (const v of [-h / 2, h / 2]) {
        const [px, pz] = shove(x + Math.cos(yaw) * a * w, y + v, z - Math.sin(yaw) * a * w, d / 2 + 0.02);
        if (Math.hypot(px, pz) > Math.hypot(mx, mz)) { mx = px; mz = pz; }
      }
    }
    if (!mx && !mz) break;
    x += mx;
    z += mz;
  }
  return [x, z];
}
// appends boards to items / labels: names on the platforms and at the foot of each stair
export function stationBoards(labels, items) {
  const cta = labels.push({ text: 'cta', bg: '#00458c', fg: '#ffffff', w: 130, h: 92 }) - 1;
  const colours = new Map(LINES.map((l) => [l.name, hex(l.color)]));
  const add = (x, y, z, yaw, w, h, d, l) => {
    [x, z] = outOfTheWay(x, y, z, yaw, w, h, d);
    items.push(x, y, z, yaw, w, h, d, l);
  };
  for (const st of STATIONS) {
    const stripe = st.lines.map((n) => colours.get(n) || colours.get(`${n} Line`) || '#888888');
    const big = labels.push({ text: st.name, bg: '#10151b', fg: '#ffffff', stripe, w: 440, h: 92 }) - 1;
    for (const pl of st.platforms) {
      const len = Math.hypot(pl.dirx, pl.dirz) || 1, dx = pl.dirx / len, dz = pl.dirz / len;
      // MAP may give the exact spots; otherwise three boards along the side away from the track
      let spots = pl.signs;
      if (!spots?.length) spots = [-0.3, 0, 0.3].map((f) => ({ x: pl.x + dx * f * pl.len - dz * 1.2, z: pl.z + dz * f * pl.len + dx * 1.2 }));
      const legs = pl.signs?.length; // stations.js stands the boards it is told about on legs of its own
      for (const sp of spots) {
        // yaw: front normal (sin yaw, cos yaw), so the board runs along (cos yaw, -sin yaw)
        const floor = pl.floor ?? 7.6, x = sp.x, z = sp.z, y = sp.y ?? floor + 2.15, yaw = sp.yaw ?? Math.atan2(-dz, dx);
        add(x, y, z, yaw, 2.4, 0.5, 0.1, big); // thick enough to hide the 8 cm legs behind its faces
        if (!legs) for (const side of [-1.05, 1.05]) add(x + Math.cos(yaw) * side, (y - 0.25 + floor) / 2, z - Math.sin(yaw) * side, yaw, 0.07, y - 0.25 - floor, 0.07, 0);
      }
    }
    for (const h of st.houses) {   // on each station house: the CTA mark and the name over the doors (stations.js)
      if (!h.ring) continue;
      const r = h.ring, n = r.length / 2;
      const i = frontWall(r, `${st.name}/${st.lines[0]}`), j = (i + 1) % n;
      const longest = Math.hypot(r[j * 2] - r[i * 2], r[j * 2 + 1] - r[i * 2 + 1]);
      const ux = (r[j * 2] - r[i * 2]) / longest, uz = (r[j * 2 + 1] - r[i * 2 + 1]) / longest;
      const x = (r[i * 2] + r[j * 2]) / 2, z = (r[i * 2 + 1] + r[j * 2 + 1]) / 2;
      const y = h.y0 ? h.y1 - 0.45 : Math.max(3.0, Math.min(3.35, h.y1 - 0.45)), yaw = Math.atan2(uz, -ux), out = 0.16;
      const w = Math.min(3.6, longest - 0.9);
      if (w < 1.4) continue;
      add(x + uz * out + ux * 0.45, y, z - ux * out + uz * 0.45, yaw, w - 0.9, 0.52, 0.06, big);
      add(x + uz * out - ux * (w / 2), y, z - ux * out - uz * (w / 2), yaw, 0.75, 0.52, 0.07, cta);
    }
    for (const foot of st.stairs) {
      if (!st.platforms.length) {   // a subway entrance: the name beside its kiosk
        const yaw = st.entrance?.yaw ?? 0;
        add(foot.x, 2.95, foot.z, yaw, 2.2, 0.46, 0.07, big);
        add(foot.x, 1.42, foot.z, yaw, 0.09, 2.6, 0.09, 0);
        continue;
      }
      // nearest platform gives the way the stair runs
      let pl = st.platforms[0], best = Infinity;
      for (const c of st.platforms) {
        const d = Math.hypot(c.x - foot.x, c.z - foot.z);
        if (d < best) { best = d; pl = c; }
      }
      const len = Math.hypot(pl.dirx, pl.dirz) || 1, dx = pl.dirx / len, dz = pl.dirz / len;
      // along the track like every other name board (front and back both lettered), above head height on a post
      // at the side of the steps
      // (tools/platforms_place.mjs gives another spot where a post or a stair would stand in front of it)
      const [x, z] = foot.sign ?? [foot.x - dz * 1.5, foot.z + dx * 1.5], yaw = Math.atan2(-dz, dx);
      add(x, 2.95, z, yaw, 2.2, 0.46, 0.07, big);
      add(x, 1.42, z, yaw, 0.09, 2.6, 0.09, 0);
    }
  }
}

// Board atlas: a few slots, repainted with whatever stations are near (10 names at most within RANGE).
const BW = 1024, BH = 1024, SLOT_W = 448, SLOT_H = 100;

/**
 * Name boards of every station: one draw, only the near ones. Returns update(camera position), to be
 * called each frame. Nothing is painted or uploaded until the game has drawn its first frame
 * (window.__game.stats); painting is then spread over frames and the boards appear when it is done.
 */
export function stationSigns(scene) {
  const labels = [{ text: '', bg: '#3a3f44', w: 16, h: 16 }], list = [];
  stationBoards(labels, list);
  if (!list.length) return () => {};
  const items = Float32Array.from(list);
  const headless = typeof document === 'undefined'; // node tests: nothing is drawn, everything at once
  const canvas = headless ? { width: 0, height: 0 } : document.createElement('canvas');
  canvas.width = BW;
  canvas.height = BH;
  const ctx = canvas.getContext?.('2d');
  // not a CanvasTexture: that one is uploaded, still empty, by the first material that compiles with it
  const tex = new THREE.Texture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  const slots = Array.from({ length: Math.floor(BW / SLOT_W) * Math.floor(BH / SLOT_H) }, (_, i) => ({
    x: (i % Math.floor(BW / SLOT_W)) * SLOT_W + PAD, y: Math.floor(i / Math.floor(BW / SLOT_W)) * SLOT_H + PAD,
    label: -1, used: 0, rect: [0, 0, 0, 0],
  }));
  const slotOf = new Map();
  const boxes = new SignBoxes({ texture: tex }, 768);
  boxes.mesh.visible = false;
  culled(scene, boxes.mesh);

  const paint = (label, stamp) => {
    let slot = null;
    for (const s of slots) if (s.used < stamp && (!slot || s.used < slot.used)) slot = s;
    if (!slot) return;
    slotOf.delete(slot.label);
    slotOf.set(label, slot);
    slot.label = label;
    slot.used = stamp;
    const { w, h } = labels[label], { x, y } = slot;
    slot.rect = [(x + 0.5) / BW, 1 - (y + h - 0.5) / BH, (x + w - 0.5) / BW, 1 - (y + 0.5) / BH];
    if (ctx) drawLabel(ctx, labels[label], { x, y, w, h });
  };

  let cell = '', mx = 0, mz = 0, stamp = 0, stale = false;
  let shown = [], todo = null; // box offsets of this cell, and the labels it still needs painted
  return (at) => {
    const cx = Math.floor(at.x / CELL), cz = Math.floor(at.z / CELL), high = at.y > HIGH;
    const key = `${cx},${cz},${high}`;
    if (key !== cell) {
      cell = key;
      mx = (cx + 0.5) * CELL;
      mz = (cz + 0.5) * CELL;
      shown = [];
      for (let o = 0; o < items.length && !high; o += 8) if (near(items, o, mx, mz)) shown.push(o);
      stamp++;
      todo = [];
      for (const label of new Set(shown.map((o) => items[o + 7]))) {
        const slot = slotOf.get(label);
        if (slot) slot.used = stamp;
        else todo.push(label);
      }
    }
    if (!todo || (!headless && !window.__game?.stats)) return;
    const t = performance.now();
    while (todo.length && (headless || performance.now() - t < SLICE_MS)) {
      paint(todo.pop(), stamp);
      stale = true;
    }
    if (todo.length) return;
    todo = null;
    // instances and texture change in the same frame
    boxes.begin(mx, mz);
    for (const o of shown) boxes.add(items, o, (slotOf.get(items[o + 7]) || slots[0]).rect);
    boxes.end();
    if (stale) { tex.needsUpdate = true; stale = false; }
    boxes.mesh.visible = true;
  };
}

// ---------------------------------------------------------------- road signs: STOP, ONE WAY, DO NOT ENTER, SPEED LIMIT
const RS = 256, RW = 1024, RH = 1024; // atlas cell and size
const ROAD_FONT = '"Overpass", "Highway Gothic", "Roboto Condensed", "Liberation Sans Narrow", "Arial Narrow", Arial, sans-serif';
const FACES = ROAD.hospital + 1;
// each face fills its cell, stretched to the sign's shape by the quad it is shown on
const faceRect = (i) => [(i % 4 * RS + 1) / RW, 1 - (Math.floor(i / 4) * RS + RS - 1) / RH, (i % 4 * RS + RS - 1) / RW, 1 - (Math.floor(i / 4) * RS + 1) / RH];

function paintRoadFaces(ctx) {
  const RED = '#b5121b', WHITE = '#f4f4f0', BLACK = '#111214';
  const at = (i, fn) => {
    ctx.save();
    ctx.translate(i % 4 * RS, Math.floor(i / 4) * RS);
    ctx.beginPath();
    ctx.rect(0, 0, RS, RS);
    ctx.clip();
    fn();
    ctx.restore();
  };
  const fill = (colour, x, y, w, h) => { ctx.fillStyle = colour; ctx.fillRect(x, y, w, h); };
  // sx: undoes the stretch of a sign that is not square
  const text = (t, y, size, colour, sx = 1, maxW = RS * 0.86) => {
    ctx.fillStyle = colour;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `bold ${size}px ${ROAD_FONT}`;
    ctx.save();
    ctx.translate(RS / 2, y);
    ctx.scale(Math.min(sx, maxW / ctx.measureText(t).width), 1);
    ctx.fillText(t, 0, 0);
    ctx.restore();
  };
  const octagon = (r, colour) => {
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const a = Math.PI / 8 + k * Math.PI / 4;
      ctx.lineTo(RS / 2 + Math.cos(a) * r / Math.cos(Math.PI / 8), RS / 2 + Math.sin(a) * r / Math.cos(Math.PI / 8));
    }
    ctx.fillStyle = colour;
    ctx.fill();
  };
  at(ROAD.stop, () => {
    octagon(128, WHITE);
    octagon(118, RED);
    text('STOP', 134, 96, WHITE, 0.9, 210);
  });
  at(ROAD.allWay, () => {
    fill(WHITE, 0, 0, RS, RS);
    fill(RED, 6, 14, RS - 12, RS - 28);
    ctx.save();
    ctx.translate(0, RS / 2);
    ctx.scale(1, 2.5); // the plate is 5 : 2
    text('ALL WAY', 3, 62, WHITE, 1, 224);
    ctx.restore();
  });
  for (const [face, dir] of [[ROAD.oneLeft, -1], [ROAD.oneRight, 1]]) {
    at(face, () => {
      fill(BLACK, 0, 0, RS, RS);
      fill(WHITE, 6, 16, RS - 12, RS - 32);
      fill(BLACK, 10, 26, RS - 20, RS - 52);
      // the arrow, pointing dir, with the legend inside it (the sign is 3 : 1)
      const x = (v) => (dir > 0 ? v : RS - v);
      ctx.beginPath();
      for (const [a, b] of [[20, 76], [184, 76], [184, 44], [240, 128], [184, 212], [184, 180], [20, 180]]) ctx.lineTo(x(a), b);
      ctx.fillStyle = WHITE;
      ctx.fill();
      ctx.save();
      ctx.translate(RS / 2 - dir * 22, RS / 2);
      ctx.scale(1, 3);
      ctx.translate(-RS / 2, 0);
      text('ONE WAY', 1, 28, BLACK, 1, 148);
      ctx.restore();
    });
  }
  at(ROAD.noEntry, () => {
    fill(WHITE, 0, 0, RS, RS);
    ctx.fillStyle = RED;
    ctx.beginPath();
    ctx.arc(RS / 2, RS / 2, 118, 0, Math.PI * 2);
    ctx.fill();
    fill(WHITE, 50, 110, 156, 36);
    text('DO NOT', 68, 38, WHITE, 1, 150);
    text('ENTER', 188, 38, WHITE, 1, 150);
  });
  at(ROAD.hospital, () => {
    fill('#1f4f9c', 0, 0, RS, RS);
    ctx.strokeStyle = WHITE;
    ctx.lineWidth = 8;
    ctx.strokeRect(10, 10, RS - 20, RS - 20);
    text('H', 108, 150, WHITE, 1.1);
    text('HOSPITAL', 212, 40, WHITE, 1, 200);
  });
  SPEEDS.forEach((v, i) => at(ROAD.speed + i, () => {
    fill(WHITE, 0, 0, RS, RS);
    ctx.strokeStyle = BLACK;
    ctx.lineWidth = 8;
    ctx.strokeRect(12, 10, RS - 24, RS - 20);
    text('SPEED', 44, 46, BLACK, 1.2);
    text('LIMIT', 88, 46, BLACK, 1.2);
    text(String(v), 176, 132, BLACK, 1.15);
  }));
}

// a quad whose front (+z) shows its atlas cell and whose back is bare aluminium in the same outline
function roadMaterial(tex) {
  const rect = attribute('rect', 'vec4');
  // mirrored behind, so that the outline matches
  const at = vec2(mix(float(1).sub(uv().x), uv().x, step(0.5, float(frontFacing))), uv().y);
  const sample = texture(tex, mix(rect.xy, rect.zw, at)).bias(-0.5);
  const material = new THREE.MeshLambertNodeMaterial({ side: THREE.DoubleSide });
  const colour = mix(vec3(0.22, 0.23, 0.24), sample.rgb, step(0.5, float(frontFacing)));
  material.colorNode = colour.mul(0.6);
  material.emissiveNode = colour.mul(0.4);
  material.opacityNode = sample.a;
  material.alphaTest = 0.5;
  return material;
}

/**
 * The road signs of the loaded tiles, one draw. cards per tile: x, y, z, yaw, width, height, face.
 * Painted and shown once the game has drawn its first frame.
 */
export class RoadSigns {
  constructor(scene, capacity = 1536) {
    const canvas = this.canvas = typeof document === 'undefined' ? null : document.createElement('canvas');
    if (canvas) { canvas.width = RW; canvas.height = RH; }
    const tex = this.texture = new THREE.Texture(canvas ?? undefined); // nothing is uploaded before it is painted
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    const geometry = new THREE.PlaneGeometry(1, 1);
    this.rects = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.rects.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('rect', this.rects);
    const mesh = this.mesh = new THREE.InstancedMesh(geometry, roadMaterial(tex), capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.count = 0;
    culled(scene, mesh);
    this.capacity = capacity;
    this.tiles = new Map();
    this.cell = '';
    this.dirty = false;
  }

  add(key, cards) { this.tiles.set(key, cards); this.dirty = true; }

  remove(key) { if (this.tiles.delete(key)) this.dirty = true; }

  update(at) {
    if (!this.mesh.visible) {
      if (!this.canvas || !window.__game?.stats) return;
      const ctx = this.canvas.getContext('2d');
      if (!ctx) return;
      paintRoadFaces(ctx);
      this.texture.needsUpdate = true;
      this.mesh.visible = true;
    }
    const cx = Math.floor(at.x / CELL), cz = Math.floor(at.z / CELL), high = at.y > HIGH;
    const cell = `${cx},${cz},${high}`;
    if (cell === this.cell && !this.dirty) return;
    this.cell = cell;
    this.dirty = false;
    const mx = (cx + 0.5) * CELL, mz = (cz + 0.5) * CELL, mesh = this.mesh;
    mesh.position.set(mx, 0, mz);
    mesh.updateMatrix();
    mesh.matrixWorldNeedsUpdate = true;
    let n = 0;
    for (const cards of high ? [] : this.tiles.values()) {
      for (let o = 0; o < cards.length && n < this.capacity; o += 7) {
        if (!near(cards, o, mx, mz)) continue;
        quat.setFromAxisAngle(UP, cards[o + 3]);
        pos.set(cards[o] - mx, cards[o + 1], cards[o + 2] - mz);
        mesh.setMatrixAt(n, m4.compose(pos, quat, size.set(cards[o + 4], cards[o + 5], 1)));
        this.rects.array.set(faceRect(cards[o + 6]), n * 4);
        n++;
      }
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    this.rects.needsUpdate = true;
  }
}
