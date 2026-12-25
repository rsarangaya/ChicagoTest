// Instanced things are drawn only where they can be seen: the view gets the instances in the camera's frustum, the sun's
// near shadow map those in its box (the light is parallel: what casts into the box lies over it, seen from the sun).
// The owner keeps writing its own InstancedMesh as before, which is never put into the scene; two twins of it are
// drawn instead, filled just before each frame from the frame's own camera. No more draw calls than before.
import * as THREE from 'three/webgpu';

export const SHADOW_LAYER = 1; // seen by the sun's shadow camera and not by the game's
const all = [];

function twin(src) {
  let geometry = src.geometry;
  const own = [];
  if (Object.values(geometry.attributes).some((a) => a.isInstancedBufferAttribute)) {
    // the same vertices, its own per-instance attributes
    geometry = new THREE.BufferGeometry();
    geometry.index = src.geometry.index;
    geometry.boundingSphere = src.geometry.boundingSphere;
    for (const [name, a] of Object.entries(src.geometry.attributes)) {
      const b = a.isInstancedBufferAttribute ? new THREE.InstancedBufferAttribute(new a.array.constructor(a.array.length), a.itemSize, a.normalized) : a;
      if (b !== a) own.push([a, b, { start: 0, count: 0 }]);
      geometry.setAttribute(name, b);
    }
  }
  const mesh = new THREE.InstancedMesh(geometry, src.material, src.instanceMatrix.count);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.userData.source = src;
  return { mesh, own, matrix: [src, mesh, { start: 0, count: 0 }], color: null, sel: new Int32Array(src.instanceMatrix.count), n: -1 };
}

// copy the chosen instances of one attribute and have only those uploaded
function gather(from, to, range, sel, n) {
  const a = from.array, b = to.array, k = from.itemSize;
  for (let i = 0; i < n; i++) for (let j = 0, s = sel[i] * k, d = i * k; j < k; j++) b[d + j] = a[s + j];
  if (!n) return;
  range.count = n * k;
  to.updateRanges.length = 0;
  to.updateRanges.push(range);
  to.needsUpdate = true;
}

class Culled {
  constructor(scene, src, pad, shadow) {
    this.src = src;
    this.pad = pad; // m beyond the geometry's own sphere, for what a shader moves
    if (!src.geometry.boundingSphere) src.geometry.computeBoundingSphere();
    this.view = twin(src);
    this.view.mesh.receiveShadow = src.receiveShadow;
    scene.add(this.view.mesh);
    this.cast = null;
    if (shadow) {
      this.cast = twin(src);
      this.cast.mesh.layers.set(SHADOW_LAYER);
      this.cast.mesh.castShadow = true;
      scene.add(this.cast.mesh);
    }
    const capacity = src.instanceMatrix.count;
    this.spheres = new Float32Array(capacity * 4);
    this.index = new Int32Array(capacity);
    this.live = 0;
    this.seen = [-1, -1, -1, -1]; // the source's versions and count as last read
  }

  // where each instance is, once for every change of the source; a slot hidden by a zero scale is left out
  measure() {
    const src = this.src, c = src.geometry.boundingSphere.center, r = src.geometry.boundingSphere.radius;
    const M = src.instanceMatrix.array, S = this.spheres, p = src.position;
    let live = 0;
    for (let i = 0, n = Math.min(src.count, this.index.length); i < n; i++) {
      const o = i * 16;
      const a = M[o] * M[o] + M[o + 1] * M[o + 1] + M[o + 2] * M[o + 2];
      const b = M[o + 4] * M[o + 4] + M[o + 5] * M[o + 5] + M[o + 6] * M[o + 6];
      const d = M[o + 8] * M[o + 8] + M[o + 9] * M[o + 9] + M[o + 10] * M[o + 10];
      const scale = Math.sqrt(Math.max(a, b, d));
      if (!(scale > 1e-4)) continue;
      S[live * 4] = p.x + M[o] * c.x + M[o + 4] * c.y + M[o + 8] * c.z + M[o + 12];
      S[live * 4 + 1] = p.y + M[o + 1] * c.x + M[o + 5] * c.y + M[o + 9] * c.z + M[o + 13];
      S[live * 4 + 2] = p.z + M[o + 2] * c.x + M[o + 6] * c.y + M[o + 10] * c.z + M[o + 14];
      S[live * 4 + 3] = r * scale + this.pad;
      this.index[live++] = i;
    }
    this.live = live;
  }

  update(viewPlanes, castPlanes) {
    const src = this.src;
    const colour = src.instanceColor ? src.instanceColor.version : 0, own = this.view.own, seen = this.seen;
    let others = 0;
    for (let i = 0; i < own.length; i++) others += own[i][0].version;
    const changed = src.instanceMatrix.version !== seen[0] || src.count !== seen[1] || colour !== seen[2] || others !== seen[3];
    if (changed) {
      seen[0] = src.instanceMatrix.version; seen[1] = src.count; seen[2] = colour; seen[3] = others;
      this.measure();
    }
    this.fill(this.view, viewPlanes, changed);
    if (this.cast) this.fill(this.cast, castPlanes, changed);
  }

  fill(t, P, changed) {
    const S = this.spheres, sel = t.sel;
    let n = 0, moved = changed;
    for (let i = 0; i < this.live; i++) {
      const x = S[i * 4], y = S[i * 4 + 1], z = S[i * 4 + 2], r = -S[i * 4 + 3];
      if (P[0] * x + P[1] * y + P[2] * z + P[3] < r || P[4] * x + P[5] * y + P[6] * z + P[7] < r
        || P[8] * x + P[9] * y + P[10] * z + P[11] < r || P[12] * x + P[13] * y + P[14] * z + P[15] < r) continue;
      const k = this.index[i];
      if (sel[n] !== k) { sel[n] = k; moved = true; }
      n++;
    }
    const src = this.src, mesh = t.mesh;
    mesh.visible = src.visible;
    if (!mesh.position.equals(src.position)) moved = true;
    if (!moved && n === t.n) return;
    t.n = n;
    mesh.count = n;
    mesh.position.copy(src.position);
    mesh.updateMatrix();
    mesh.matrixWorldNeedsUpdate = true;
    gather(src.instanceMatrix, mesh.instanceMatrix, t.matrix[2], sel, n);
    if (src.instanceColor) {
      if (!mesh.instanceColor) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(src.instanceColor.array.length).fill(1), 3);
      gather(src.instanceColor, mesh.instanceColor, t.color ??= { start: 0, count: 0 }, sel, n);
    }
    for (const [a, b, range] of t.own) gather(a, b, range, sel, n);
  }
}

/**
 * Draw the instances of src only where they are seen. src is not to be added to the scene; its count, visible,
 * position and instance attributes (with needsUpdate) are followed. shadow: whether they cast the sun's near shadow.
 */
export function culled(scene, src, { pad = 1, shadow = src.castShadow } = {}) {
  const c = new Culled(scene, src, pad, shadow);
  // the colours must be there when the shader is built
  if (src.instanceColor) for (const t of [c.view, c.cast]) if (t) t.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(src.instanceColor.array.length).fill(1), 3);
  all.push(c);
  return c;
}

const m4 = new THREE.Matrix4(), viewPlanes = new Float64Array(16), castPlanes = new Float64Array(16);
// the four side planes of what a camera sees, unit normals inward: left, right, bottom, top
function sides(camera, out) {
  const e = m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
  for (let k = 0; k < 4; k++) {
    const row = k >> 1, sign = k & 1 ? -1 : 1;
    const x = e[3] + sign * e[row], y = e[7] + sign * e[4 + row], z = e[11] + sign * e[8 + row], w = e[15] + sign * e[12 + row];
    const l = Math.sqrt(x * x + y * y + z * z);
    out[k * 4] = x / l; out[k * 4 + 1] = y / l; out[k * 4 + 2] = z / l; out[k * 4 + 3] = w / l;
  }
}

let ready = null;
/** Call with the frame's camera, after it has moved and before it is rendered. */
export function cullAll(camera, sun) {
  if (ready !== sun) {
    ready = sun;
    sun.shadow.camera.layers.enable(SHADOW_LAYER);
    sun.shadow.camera.updateProjectionMatrix();
  }
  camera.updateMatrixWorld();
  sun.updateMatrixWorld();
  sun.target.updateMatrixWorld();
  sun.shadow.updateMatrices(sun);
  sides(camera, viewPlanes);
  sides(sun.shadow.camera, castPlanes);
  for (let i = 0; i < all.length; i++) all[i].update(viewPlanes, castPlanes);
}

/** Something with its own way of drawing only what is seen: update(viewPlanes, castPlanes) is called each frame. */
export const addCulled = (c) => { all.push(c); };
