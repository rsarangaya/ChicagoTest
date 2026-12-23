// The streamed city on the main thread: meshes per tile, instanced props, traffic signals.
import * as THREE from 'three/webgpu';
import { addSigns } from './signs.js';

const SIGNAL_CYCLE = 30; // s: 12 green, 3 yellow, then the other axis
const MARKS_RANGE = 600, TREE_RANGE = 800, LAMP_RANGE = 450;

function geometry(a) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(a.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(a.normal, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(a.uv, 2));
  g.setAttribute('tint', new THREE.BufferAttribute(a.tint, 4, true));
  g.setIndex(new THREE.BufferAttribute(a.index, 1));
  g.computeBoundingSphere();
  return g;
}

// merge simple primitives into one vertex-coloured geometry
function assemble(parts, extra) {
  const pos = [], nor = [], col = [], lamp = [];
  const c = new THREE.Color();
  for (const [src, hex, tag] of parts) {
    const g = src.index ? src.toNonIndexed() : src;
    c.set(hex);
    pos.push(...g.attributes.position.array);
    nor.push(...g.attributes.normal.array);
    for (let i = 0; i < g.attributes.position.count; i++) {
      col.push(c.r, c.g, c.b);
      lamp.push(...(tag || [0, -1]));
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  if (extra) out.setAttribute('lamp', new THREE.Float32BufferAttribute(lamp, 2));
  return out;
}

const boxAt = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

function treeGeometry() {
  return assemble([
    [new THREE.CylinderGeometry(0.13, 0.22, 2.6, 5, 1, true).translate(0, 1.3, 0), 0x5a4332],
    [new THREE.IcosahedronGeometry(1.9, 0).scale(1, 0.95, 1).translate(0, 3.7, 0), 0x5d8a3a],
    [new THREE.OctahedronGeometry(1.35, 0).rotateY(0.6).translate(0.5, 5.0, 0.3), 0x719c42],
  ]);
}

function lampGeometry() {
  return assemble([
    [new THREE.CylinderGeometry(0.08, 0.13, 6.4, 5, 1, true).translate(0, 3.2, 0), 0x2d3236],
    [boxAt(0.09, 0.09, 1.5, 0, 6.35, -0.7), 0x2d3236],
    [boxAt(0.32, 0.16, 0.6, 0, 6.3, -1.45), 0x3a4044],
    [boxAt(0.24, 0.05, 0.45, 0, 6.2, -1.45), 0xfff0c8],
  ]);
}

function signalGeometry() {
  const parts = [
    [new THREE.CylinderGeometry(0.09, 0.12, 4.4, 6, 1, true).translate(0, 2.2, 0), 0x2a2e31],
    [boxAt(0.42, 1.16, 0.42, 0, 4.9, 0), 0x1c1f22],
  ];
  const colors = [0x27e06a, 0xffc22e, 0xff3528];
  for (let face = 0; face < 4; face++) {
    const axis = face & 1; // faces +-z serve north-south traffic
    for (let lamp = 0; lamp < 3; lamp++) {
      const g = new THREE.CircleGeometry(0.13, 8).translate(0, 4.56 + lamp * 0.34, 0.215).rotateY(face * Math.PI / 2);
      parts.push([g, colors[lamp], [axis, lamp]]);
    }
  }
  return assemble(parts, true);
}

export class City {
  constructor(game, materials, farShadow) {
    this.game = game;
    this.materials = materials;
    this.farShadow = farShadow;
    this.tiles = [];
    this.graph = null;
    this.loop = null;
    this.lLines = null;
    this.bounds = { x0: -1792, z0: -2560, x1: 1792, z1: 2560 };
    this.treeGeo = treeGeometry();
    this.lampGeo = lampGeometry();
    this._offset = null;
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._p = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
  }

  init(meta) {
    this.graph = meta.graph;
    this.loop = meta.loop;
    this.lLines = meta.lLines;
    this.posts = meta.posts; // x, z, yaw, node per traffic light
    this._offset = meta.offsets; // one phase per real intersection
    this._indexStreets(meta);
    this.streetSigns = meta.signs?.report || []; // {x, z, names} per signed corner
    this.signs = addSigns(this.game.scene, meta.signs || { labels: [{ text: '', bg: '#3a3f44', w: 16, h: 16 }], boxes: [] });

    const posts = meta.posts, n = posts.length / 4;
    if (!n) return;
    const geo = signalGeometry();
    const offsets = new Float32Array(n);
    const mesh = new THREE.InstancedMesh(geo, this.materials.signal, n);
    for (let i = 0; i < n; i++) {
      this._q.setFromAxisAngle(this._up, posts[i * 4 + 2]);
      this._m.compose(this._p.set(posts[i * 4], 0, posts[i * 4 + 1]), this._q, this._s.set(1, 1, 1));
      mesh.setMatrixAt(i, this._m);
      offsets[i] = this._offset[posts[i * 4 + 3]];
    }
    geo.setAttribute('offset', new THREE.InstancedBufferAttribute(offsets, 1));
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    mesh.computeBoundingSphere();
    this.game.scene.add(mesh);
  }

  // named road segments in 32 m cells, for streetAt
  _indexStreets({ names, edgeName, graph }) {
    const x0 = this.bounds.x0, z0 = this.bounds.z0, cell = 32, reach = 20;
    const nx = Math.ceil((this.bounds.x1 - x0) / cell), nz = Math.ceil((this.bounds.z1 - z0) / cell);
    const segs = [], lists = new Map();
    graph.edges.forEach((e, i) => {
      const id = edgeName[i];
      if (id < 0) return;
      const p = e.pts;
      for (let k = 0; k + 3 < p.length; k += 2) {
        const s = segs.length / 6;
        segs.push(p[k], p[k + 1], p[k + 2], p[k + 3], e.w / 2, id);
        const cx = (v) => Math.min(nx - 1, Math.max(0, Math.floor((v - x0) / cell)));
        const cz = (v) => Math.min(nz - 1, Math.max(0, Math.floor((v - z0) / cell)));
        for (let z = cz(Math.min(p[k + 1], p[k + 3]) - reach); z <= cz(Math.max(p[k + 1], p[k + 3]) + reach); z++) {
          for (let x = cx(Math.min(p[k], p[k + 2]) - reach); x <= cx(Math.max(p[k], p[k + 2]) + reach); x++) {
            const c = z * nx + x;
            if (!lists.has(c)) lists.set(c, []);
            lists.get(c).push(s);
          }
        }
      }
    });
    const start = new Uint32Array(nx * nz + 1);
    for (let c = 0; c < nx * nz; c++) start[c + 1] = start[c] + (lists.get(c)?.length || 0);
    const items = new Uint32Array(start[nx * nz]);
    for (const [c, l] of lists) items.set(l, start[c]);
    this._streets = { names, x0, z0, cell, nx, nz, reach, start, items, segs: Float32Array.from(segs) };
  }

  // name of the nearest named road within about 20 m, or null
  streetAt(x, z) {
    const s = this._streets;
    if (!s) return null;
    const cx = Math.floor((x - s.x0) / s.cell), cz = Math.floor((z - s.z0) / s.cell);
    if (cx < 0 || cz < 0 || cx >= s.nx || cz >= s.nz) return null;
    const c = cz * s.nx + cx, S = s.segs;
    let best = s.reach, id = -1;
    for (let i = s.start[c], end = s.start[c + 1]; i < end; i++) {
      const o = s.items[i] * 6;
      const ax = S[o], az = S[o + 1], dx = S[o + 2] - ax, dz = S[o + 3] - az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = x - ax - dx * t, ez = z - az - dz * t;
      // distance from the kerb, so a wide avenue beats the alley beside it
      const d = Math.max(0, Math.sqrt(ex * ex + ez * ez) - S[o + 4]) + Math.sqrt(ex * ex + ez * ez) * 0.02;
      if (d < best) { best = d; id = S[o + 5]; }
    }
    return id < 0 ? null : s.names[id];
  }

  _static(geo, material, cast) {
    const mesh = new THREE.Mesh(geo, material);
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = true;
    mesh.castShadow = cast;
    this.game.scene.add(mesh);
    return mesh;
  }

  _instances(data, stride, geo, material, place) {
    const n = data.length / stride;
    if (!n) return null;
    const mesh = new THREE.InstancedMesh(geo, material, n);
    for (let i = 0; i < n; i++) place(mesh, i, i * stride);
    mesh.computeBoundingSphere();
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    this.game.scene.add(mesh);
    return mesh;
  }

  addTile(msg) {
    const { x0, z0, x1, z1, props } = msg;
    const tile = { x0, z0, x1, z1, mesh: null, marks: null, trees: null, lamps: null };
    if (msg.mesh.index.length) {
      tile.mesh = this._static(geometry(msg.mesh), this.materials.city, true);
      this.farShadow.addCaster(tile.mesh.geometry);
    }
    if (msg.marks.index.length) tile.marks = this._static(geometry(msg.marks), this.materials.marks, false);
    const color = new THREE.Color();
    const t = props.trees;
    tile.trees = this._instances(t, 4, this.treeGeo, this.materials.tree, (mesh, i, o) => {
      const s = t[o + 2];
      this._q.setFromAxisAngle(this._up, t[o + 3] * 6.283);
      this._m.compose(this._p.set(t[o], 0.12, t[o + 1]), this._q, this._s.set(s, s * (0.9 + t[o + 3] * 0.3), s));
      mesh.setMatrixAt(i, this._m);
      mesh.setColorAt(i, color.setRGB(0.85 + t[o + 3] * 0.45, 0.9 + ((t[o + 3] * 7) % 1) * 0.2, 0.8 + ((t[o + 3] * 13) % 1) * 0.3));
    });
    const l = props.lamps;
    tile.lamps = this._instances(l, 3, this.lampGeo, this.materials.lamp, (mesh, i, o) => {
      this._q.setFromAxisAngle(this._up, l[o + 2]);
      this._m.compose(this._p.set(l[o], 0.12, l[o + 1]), this._q, this._s.set(1, 1, 1));
      mesh.setMatrixAt(i, this._m);
    });
    this.tiles.push(tile);
    this.game.col.addTile(msg.col);
  }

  addFar(data) {
    const mesh = this._static(geometry(data), this.materials.city, false);
    mesh.receiveShadow = true;
  }

  // small detail is only drawn near the camera
  update() {
    const p = this.game.camera.position;
    this.signs?.update(p);
    const tiles = this.tiles;
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      const dx = Math.max(t.x0 - p.x, 0, p.x - t.x1), dz = Math.max(t.z0 - p.z, 0, p.z - t.z1);
      const d = Math.sqrt(dx * dx + dz * dz + p.y * p.y);
      if (t.marks) t.marks.visible = d < MARKS_RANGE;
      if (t.trees) t.trees.visible = d < TREE_RANGE;
      if (t.lamps) t.lamps.visible = d < LAMP_RANGE;
    }
  }

  // 0 green, 1 yellow, 2 red for traffic travelling along (dirx, dirz) into the node
  signal(node, dirx, dirz) {
    const axis = Math.abs(dirx) > Math.abs(dirz) ? 1 : 0;
    const t = (this.game.time + this._offset[node] + axis * 15) % SIGNAL_CYCLE;
    return t < 12 ? 0 : t < 15 ? 1 : 2;
  }
}
