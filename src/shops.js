// Names over the shop doors, brand signs, tall roadside signs and gas price boards of the loaded tiles
// (placed by shopsite.js). One instanced draw, one atlas painted as signs come near.
import { culled } from './cull.js';
import * as THREE from 'three/webgpu';
import { makeSignMaterial } from './signs.js';
import BRANDS from './brands.json' with { type: 'json' };
import { TWO_LINES } from './shopsite.js';

const BRAND = new Map(BRANDS.map(([key, name, sub, bg, fg]) => [key, { name, sub, bg, fg }]));
const GAS = { name: 'GAS', sub: 'food mart', bg: '#2f5d50', fg: '#ffffff' };
// a hospital's name in plain lettering (its own text), and the red sign over its emergency entrance
const HOSPITAL = { bg: '#e9e6de', fg: '#17324f' };
const EMERGENCY = { name: 'EMERGENCY', bg: '#b3202a', fg: '#ffffff' };
const AW = 1024, AH = 2048;
// atlas block per kind of sign: cells across, cell height, rows, and how far off it is drawn (m)
const KINDS = [
  { cols: 4, h: 40, rows: 22, range: 90 },  // 0 shop names
  { cols: 4, h: 40, rows: 6, range: 220 },  // 1 brand, on a wall or canopy
  { cols: 4, h: 120, rows: 3, range: 400 }, // 2 brand, tall roadside sign
  { cols: 4, h: 160, rows: 1, range: 250 }, // 3 gas prices
  { cols: 2, h: 88, rows: 3, range: 400 },  // 4 brand or hospital, across the front of a big building
  { cols: 6, h: 104, rows: 1, range: 60 },  // 5 a drive-through's menu board
];
const NEUTRAL = ['#2c333a', '#3b2f2a', '#23403a', '#40282c', '#2a3048', '#4a4438'];
const FONT = '"Arial Narrow", "Roboto Condensed", "Liberation Sans Narrow", Arial, Helvetica, sans-serif';
const CELL = 32, HIGH = 150, CAPACITY = 640, SLICE_MS = 2;

const m4 = new THREE.Matrix4(), quat = new THREE.Quaternion(), pos = new THREE.Vector3(), size = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
const hash = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return h >>> 0; };

/** Which atlas kind a sign of label [brand, text] and this shape is. Roadside signs are the thick ones. */
export const kindOf = (key, text, height, depth) => (text === '$' ? 3 : text === '#menu' ? 5 : !key ? 0 : depth > 0.2 ? 2 : height > 0.9 ? 4 : 1);

function line(ctx, text, x, y, size, maxW) {
  ctx.font = `bold ${size}px ${FONT}`;
  const w = ctx.measureText(text).width;
  ctx.save();
  ctx.translate(x, y);
  if (w > maxW) ctx.scale(maxW / w, 1);
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function draw(ctx, kind, key, text, x, y, w, h) {
  const b = key === 'hosp' ? { ...HOSPITAL, name: text } : key === 'er' ? EMERGENCY : BRAND.get(key) ?? (key === 'gas' ? GAS : null);
  ctx.fillStyle = b ? b.bg : NEUTRAL[hash(text) % NEUTRAL.length];
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = b ? b.fg : '#f1ead8';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cx = x + w / 2, room = w - 14;
  if (kind === 5) {
    // the brand's band, then the three things to order, on keys 1 to 3
    ctx.fillStyle = '#f1ead8';
    ctx.fillRect(x + 4, y + h * 0.3, w - 8, h * 0.7 - 4);
    ctx.fillStyle = b.fg;
    line(ctx, b.name, cx, y + h * 0.16, h * 0.2, room);
    ctx.fillStyle = '#222222';
    ['1  MEAL', '2  SNACK', '3  DRINK'].forEach((item, i) => line(ctx, item, cx, y + h * (0.43 + i * 0.21), h * 0.17, room));
  } else if (text[0] === '#') {
    line(ctx, text.slice(1), cx, y + h * 0.54, h * 0.74, room);
  } else if (kind === 3) {
    // made-up prices, a little different from brand to brand
    const base = 339 + (hash(key) % 5) * 10;
    [['REGULAR', 0], ['PLUS', 50], ['DIESEL', 70]].forEach(([grade, more], i) => {
      const row = y + h * (i + 0.5) / 3;
      ctx.textAlign = 'left';
      line(ctx, grade, x + 14, row, h * 0.2, w * 0.5);
      ctx.textAlign = 'right';
      line(ctx, `${((base + more) / 100).toFixed(2)}`, x + w - 14, row, h * 0.28, w * 0.4);
    });
  } else if (kind === 2) {
    line(ctx, b.name, cx, y + h * (b.sub ? 0.42 : 0.52), h * 0.46, room);
    if (b.sub) line(ctx, b.sub, cx, y + h * 0.79, h * 0.2, room);
  } else if (key === 'hosp' && text.length > TWO_LINES) {
    // broken at the space nearest the middle
    const spaces = [...text.matchAll(/ /g)].map((m) => m.index), mid = text.length / 2;
    const cut = spaces.sort((p, q) => Math.abs(p - mid) - Math.abs(q - mid))[0] ?? text.length;
    line(ctx, text.slice(0, cut), cx, y + h * 0.3, h * 0.52, room);
    line(ctx, text.slice(cut + 1), cx, y + h * 0.76, h * 0.52, room);
  } else line(ctx, b ? b.name : text, cx, y + h * 0.54, h * (b ? 0.82 : 0.7), room - (kind === 4 ? 30 : 0));
}

export class ShopSigns {
  constructor(scene) {
    const canvas = this.canvas = typeof document === 'undefined' ? null : document.createElement('canvas');
    if (canvas) { canvas.width = AW; canvas.height = AH; }
    this.ctx = canvas?.getContext('2d');
    const tex = this.texture = new THREE.Texture(canvas ?? undefined); // nothing is uploaded before it is painted
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    let top = 0;
    this.slots = KINDS.map(({ cols, h, rows }) => {
      const y0 = top, across = AW / cols;
      top += h * rows;
      return Array.from({ length: cols * rows }, (_, i) => {
        const x = (i % cols) * across + 2, y = y0 + Math.floor(i / cols) * h + 2, w = across - 4, height = h - 4;
        return { x, y, w, h: height, key: null, used: 0, rect: [(x + 0.5) / AW, 1 - (y + height - 0.5) / AH, (x + w - 0.5) / AW, 1 - (y + 0.5) / AH] };
      });
    });
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const uv = geometry.attributes.uv, n = geometry.attributes.normal;
    for (let i = 0; i < uv.count; i++) if (Math.abs(n.getZ(i)) < 0.5) uv.setXY(i, 0.01, 0.01); // edges: the background colour
    this.rects = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4);
    geometry.setAttribute('rect', this.rects);
    const mesh = this.mesh = new THREE.InstancedMesh(geometry, makeSignMaterial({ texture: tex }), CAPACITY);
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.count = 0;
    culled(scene, mesh);
    this.tiles = new Map(); // key -> {items, labels}
    this.byKey = new Map();
    this.cx = this.cz = NaN;
    this.dirty = false;
    this.stamp = 0;
    this.todo = []; // [slot, kind, key, text] still to paint
    this.shown = null; // [items, offset, slot] waiting for the paint
  }

  add(key, data) { if (data) { this.tiles.set(key, data); this.dirty = true; } }

  remove(key) { if (this.tiles.delete(key)) this.dirty = true; }

  /** Whether (x, z) is by the way in or out of a drive-through, where no car is parked. */
  mouth(x, z) {
    for (const { drives } of this.tiles.values()) {
      for (let i = 0; drives && i < drives.length; i++) {
        const p = drives[i].path;
        if ((x - p[0]) ** 2 + (z - p[1]) ** 2 < 36 || (x - p[p.length - 2]) ** 2 + (z - p[p.length - 1]) ** 2 < 36) return true;
      }
    }
    return false;
  }

  _pick(at, mx, mz, high) {
    const near = [];
    for (const { items, labels } of high ? [] : this.tiles.values()) {
      for (let o = 0; o < items.length; o += 8) {
        const [key, text] = labels[items[o + 7]], kind = kindOf(key, text, items[o + 5], items[o + 6]);
        const d = Math.hypot(items[o] - mx, items[o + 2] - mz);
        if (d < KINDS[kind].range) near.push({ d, items, o, key, text, kind });
      }
    }
    near.sort((a, b) => a.d - b.d); // the nearest get the slots
    this.stamp++;
    this.todo.length = 0;
    this.shown = [];
    for (const s of near) {
      if (this.shown.length >= CAPACITY) break;
      const id = `${s.kind}|${s.key}|${s.kind === 3 ? '' : s.key && s.key !== 'hosp' && s.text[0] !== '#' ? '' : s.text}`;
      let slot = this.byKey.get(id);
      if (!slot) {
        for (const c of this.slots[s.kind]) if (!slot || c.used < slot.used) slot = c;
        if (slot.used === this.stamp) continue; // all on show
        this.byKey.delete(slot.key);
        slot.key = id;
        this.byKey.set(id, slot);
        this.todo.push(slot, s);
      }
      slot.used = this.stamp;
      this.shown.push(s.items, s.o, slot);
    }
  }

  update(at) {
    if (!this.ctx || !window.__game?.stats) return;
    const cx = Math.floor(at.x / CELL), cz = Math.floor(at.z / CELL), high = at.y > HIGH;
    const mx = (cx + 0.5) * CELL, mz = (cz + 0.5) * CELL;
    if (cx !== this.cx || cz !== this.cz || high !== this.high || this.dirty) {
      this.cx = cx; this.cz = cz; this.high = high;
      this.dirty = false;
      // slots chosen but never painted are chosen again
      for (let i = 0; i < this.todo.length; i += 2) { this.byKey.delete(this.todo[i].key); this.todo[i].key = null; }
      this._pick(at, mx, mz, high);
    }
    if (!this.shown) return;
    if (this.todo.length) {
      const t = performance.now();
      while (this.todo.length && performance.now() - t < SLICE_MS) {
        const s = this.todo.pop(), slot = this.todo.pop();
        draw(this.ctx, s.kind, s.key, s.text, slot.x, slot.y, slot.w, slot.h);
      }
      this.stale = true;
      if (this.todo.length) return;
    }
    // instances and texture change in the same frame
    const mesh = this.mesh, list = this.shown;
    mesh.position.set(mx, 0, mz);
    mesh.updateMatrix();
    mesh.matrixWorldNeedsUpdate = true;
    mesh.count = list.length / 3;
    for (let i = 0; i < mesh.count; i++) {
      const items = list[i * 3], o = list[i * 3 + 1];
      quat.setFromAxisAngle(UP, items[o + 3]);
      pos.set(items[o] - mx, items[o + 1], items[o + 2] - mz);
      mesh.setMatrixAt(i, m4.compose(pos, quat, size.set(items[o + 4], items[o + 5], items[o + 6])));
      this.rects.array.set(list[i * 3 + 2].rect, i * 4);
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.rects.needsUpdate = true;
    if (this.stale) { this.texture.needsUpdate = true; this.stale = false; }
    mesh.visible = mesh.count > 0;
    this.shown = null;
  }
}
