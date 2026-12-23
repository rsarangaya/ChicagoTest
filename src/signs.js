// Shared sign text (makeTextAtlas) plus the street signs and station name boards.
import * as THREE from 'three/webgpu';
import { attribute, mix, texture, uv } from 'three/tsl';
import { STATIONS, LINES } from './cta.js';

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

/**
 * items: Float32Array of x, y, z, yaw, width, height, depth, label. One draw call.
 * update(camera position) keeps only the boxes within range in the instance buffers.
 */
export function signMesh(items, atlas) {
  const n = items.length / 8;
  const geometry = signBox();
  const matrices = new Float32Array(n * 16), rects = new Float32Array(n * 4);
  const mesh = new THREE.InstancedMesh(geometry, makeSignMaterial(atlas), n);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < n; i++) {
    const o = i * 8;
    q.setFromAxisAngle(up, items[o + 3]);
    m.compose(p.set(items[o], items[o + 1], items[o + 2]), q, s.set(items[o + 4], items[o + 5], items[o + 6])).toArray(matrices, i * 16);
    rects.set(atlas.uv(items[o + 7]), i * 4);
  }
  const live = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
  live.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('rect', live);
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = false;

  let lastX = NaN, lastZ = NaN, lastY = NaN;
  const update = (at) => {
    const cx = Math.floor(at.x / CELL), cz = Math.floor(at.z / CELL), high = at.y > 120;
    if (cx === lastX && cz === lastZ && high === lastY) return;
    lastX = cx; lastZ = cz; lastY = high;
    const mx = (cx + 0.5) * CELL, mz = (cz + 0.5) * CELL, out = mesh.instanceMatrix.array, r = live.array;
    let count = 0;
    for (let i = 0; i < n && !high; i++) {
      const dx = items[i * 8] - mx, dz = items[i * 8 + 2] - mz;
      if (dx * dx + dz * dz > RANGE * RANGE) continue;
      for (let k = 0; k < 16; k++) out[count * 16 + k] = matrices[i * 16 + k];
      for (let k = 0; k < 4; k++) r[count * 4 + k] = rects[i * 4 + k];
      count++;
    }
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
    live.needsUpdate = true;
  };
  return { mesh, update };
}

// ---------------------------------------------------------------- station name boards
const hex = (c) => css(c, '#888888');
// appends boards to items / labels: names on the platforms and at the foot of each stair
function stationBoards(labels, items) {
  const colours = new Map(LINES.map((l) => [l.name, hex(l.color)]));
  const add = (x, y, z, yaw, w, h, d, l) => items.push(x, y, z, yaw, w, h, d, l);
  for (const st of STATIONS) {
    const stripe = st.lines.map((n) => colours.get(n) || colours.get(`${n} Line`) || '#888888');
    const big = labels.push({ text: st.name, bg: '#10151b', fg: '#ffffff', stripe, w: 440, h: 92 }) - 1;
    for (const pl of st.platforms) {
      const len = Math.hypot(pl.dirx, pl.dirz) || 1, dx = pl.dirx / len, dz = pl.dirz / len;
      // MAP may give the exact spots; otherwise three boards along the side away from the track
      let spots = pl.signs;
      if (!spots?.length) spots = [-0.3, 0, 0.3].map((f) => ({ x: pl.x + dx * f * pl.len - dz * 1.2, z: pl.z + dz * f * pl.len + dx * 1.2 }));
      for (const sp of spots) {
        // yaw: front normal (sin yaw, cos yaw), so the board runs along (cos yaw, -sin yaw)
        const x = sp.x, z = sp.z, y = sp.y ?? 9.75, yaw = sp.yaw ?? Math.atan2(-dz, dx);
        add(x, y, z, yaw, 2.4, 0.5, 0.06, big);
        for (const side of [-1.05, 1.05]) add(x + Math.cos(yaw) * side, (y - 0.25 + 7.6) / 2, z - Math.sin(yaw) * side, yaw, 0.07, y - 0.25 - 7.6, 0.07, 0);
      }
    }
    for (const foot of st.stairs) {
      // nearest platform gives the way the stair runs
      let pl = st.platforms[0], best = Infinity;
      for (const c of st.platforms) {
        const d = Math.hypot(c.x - foot.x, c.z - foot.z);
        if (d < best) { best = d; pl = c; }
      }
      const len = Math.hypot(pl.dirx, pl.dirz) || 1, dx = pl.dirx / len, dz = pl.dirz / len;
      // facing along the track, hung above head height on a post at the side of the steps
      const x = foot.x - dz * 1.5, z = foot.z + dx * 1.5, yaw = Math.atan2(-dx, -dz);
      add(x, 2.95, z, yaw, 2.2, 0.46, 0.07, big);
      add(x, 1.42, z, yaw, 0.09, 2.6, 0.09, 0);
    }
  }
}

// ---------------------------------------------------------------- street signs and station boards
/** data: { labels, boxes } from the worker. Adds one instanced mesh to the scene, hidden until its text is drawn. */
export function addSigns(scene, data) {
  const labels = data.labels.slice(), items = Array.from(data.boxes);
  stationBoards(labels, items);
  if (!items.length) return null;
  const atlas = makeTextAtlas(labels);
  const { mesh, update } = signMesh(Float32Array.from(items), atlas);
  mesh.visible = false;
  atlas.ready.then(() => { mesh.visible = true; });
  scene.add(mesh);
  return { mesh, atlas, update, count: items.length / 8 };
}
