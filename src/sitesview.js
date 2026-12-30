// Shows the hand-built landmarks of src/sites.js as the player comes near: made in a worker, the coarse mesh
// far off, the full one (with its lettering and its collision) close by. City.update drives it.
import * as THREE from 'three/webgpu';
import { texture, uv } from 'three/tsl';
import { SITES } from './sites.js';

const LOAD = 2000, DROP = 2600, NEAR = 420, SOLID = 700, HYSTERESIS = 60; // m from the site's middle
const AT_HAND = 300;

function geometry(a) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(a.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(a.normal, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(a.uv, 2));
  g.setAttribute('tint', new THREE.BufferAttribute(a.tint, 4, true));
  g.setIndex(new THREE.BufferAttribute(a.index, 1));
  const [x, y, z, r] = a.sphere;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, y, z), r);
  return g;
}

// the panels with lettering: one mesh, one picture (src/signpaint.js)
function lettering({ image, position, uv: at, index }) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(at, 2));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  g.computeBoundingSphere();
  const map = new THREE.Texture(image);
  map.flipY = false;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;
  const material = new THREE.MeshBasicNodeMaterial();
  material.colorNode = texture(map, uv()).mul(0.92); // lit signs: the same by day and night
  return new THREE.Mesh(g, material);
}

export class Sites {
  constructor(game, materials, farShadow) {
    this.game = game;
    this.materials = materials;
    this.farShadow = farShadow;
    this.list = SITES.map((site) => ({ site, state: 'none', worker: null, made: null, far: null, near: null, text: null, casters: [], solid: false }));
  }

  _mesh(data, origin, cast) {
    const mesh = new THREE.Mesh(geometry(data), this.materials.city);
    mesh.position.set(origin[0], 0, origin[1]);
    mesh.updateMatrix();
    mesh.matrixWorld.copy(mesh.matrix);
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = true;
    mesh.castShadow = cast;
    mesh.visible = false;
    this.game.scene.add(mesh);
    return mesh;
  }

  _finish(e, made) {
    e.made = made;
    e.state = 'ready';
    e.far = this._mesh(made.far, made.origin, false);
    e.near = this._mesh(made.near, made.origin, !e.site.flat);
    // the animals: one mesh a kind, drawn many times; shown with the near mesh only
    e.herds = (made.herds ?? []).map(({ data, at }) => {
      const n = at.length / 5, mesh = new THREE.InstancedMesh(geometry(data), this.materials.city, n), m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
      for (let i = 0; i < n; i++) {
        const [x, y, z, yaw, k] = at.subarray(i * 5, i * 5 + 5);
        mesh.setMatrixAt(i, m.compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(up, yaw), new THREE.Vector3(k, k, k)));
      }
      mesh.computeBoundingSphere();
      mesh.receiveShadow = true;
      mesh.visible = false;
      this.game.scene.add(mesh);
      return mesh;
    });
    if (made.text) {
      const text = e.text = lettering(made.text);
      text.position.set(made.origin[0], 0, made.origin[1]);
      text.updateMatrix();
      text.matrixWorld.copy(text.matrix);
      text.matrixAutoUpdate = false;
      text.visible = false;
      this.game.scene.add(text);
    }
    e.casters = e.site.flat ? [] : [this.farShadow.addCaster(e.near.geometry, e.near.matrix)];
  }

  // the worker lives for one build
  _start(e) {
    e.state = 'building';
    const worker = e.worker = new Worker(new URL('./sites.worker.js', import.meta.url), { type: 'module' });
    const end = () => { worker.terminate(); e.worker = null; };
    worker.onmessage = ({ data }) => {
      if (data === 'ready') { worker.postMessage(e.site.name); return; }
      end();
      this._finish(e, data);
    };
    worker.onerror = (err) => { end(); e.state = 'failed'; console.error(`${e.site.name} could not be built`, err.message); };
  }

  _drop(e) {
    for (const mesh of [e.far, e.near, e.text]) {
      if (!mesh) continue;
      this.game.scene.remove(mesh);
      mesh.geometry.dispose();
      if (mesh === e.text) { mesh.material.colorNode = null; mesh.material.dispose(); }
    }
    for (const mesh of e.herds ?? []) { this.game.scene.remove(mesh); mesh.geometry.dispose(); mesh.dispose(); }
    e.herds = [];
    for (const c of e.casters) if (c) this.farShadow.removeCaster(c);
    e.worker?.terminate();
    if (e.solid) this.game.col.removeTile(e.made.col);
    Object.assign(e, { state: 'none', worker: null, made: null, far: null, near: null, text: null, casters: [], solid: false });
  }

  // the free seat of a landmark's bench within 1.4 m (player.seats); made.seats: x, z, yaw for each bench of two
  _seatAt(pos, out) {
    let best = 1.4;
    for (const e of this.list) {
      const b = e.solid && e.made.seats;
      if (!b || Math.abs(pos.y - 0.12) > 1) continue;
      for (let i = 0; i < b.length; i += 3) {
        const c = Math.cos(b[i + 2]), s = Math.sin(b[i + 2]);
        for (const k of [-0.45, 0.45]) {
          const x = b[i] + c * k, z = b[i + 1] - s * k, d = Math.hypot(x - pos.x, z - pos.z);
          if (d < best) { best = d; out.x = x; out.y = 0.12; out.z = z; out.yaw = b[i + 2]; out.car = null; }
        }
      }
    }
    return best < 1.4;
  }

  /** focus: where the player is; eye: the camera. */
  update(focus, eye) {
    if (!this._seats && this.game.player?.seats) {
      this._seats = true;
      this.game.player.seats.add((at, out) => this._seatAt(at, out));
    }
    let next = null, nearest = Infinity, building = false;
    for (const e of this.list) {
      const d = Math.hypot(focus.x - e.site.x, focus.z - e.site.z);
      if (e.state === 'building') building = true;
      if (e.state === 'none') {
        if (d < nearest && d <= (e.site.load ?? LOAD)) { next = e; nearest = d; }
      } else if (e.state === 'ready') {
        if (d > (e.site.drop ?? DROP)) { this._drop(e); continue; }
        const solid = d < (e.site.solid ?? SOLID) + (e.solid ? HYSTERESIS : 0);
        if (solid !== e.solid) {
          if (solid) this.game.col.addTile(e.made.col); else this.game.col.removeTile(e.made.col);
          e.solid = solid;
        }
        const s = e.made.near.sphere;
        const see = Math.hypot(eye.x - e.made.origin[0] - s[0], eye.y - s[1], eye.z - e.made.origin[1] - s[2]);
        const near = see < (e.site.near ?? NEAR) + (e.near.visible ? HYSTERESIS : 0);
        e.near.visible = near;
        e.far.visible = !near;
        if (e.text) e.text.visible = near;
        for (const mesh of e.herds) mesh.visible = near;
      }
    }
    // One landmark at a time, the nearest first: several workers at once slow the map's own loading. Until the game
    // is playable (main.js then sets game.stats) only one the player may be standing in is started at all.
    if (next && !building && (this.game.stats || nearest < AT_HAND) && typeof Worker !== 'undefined') this._start(next);
  }
}
