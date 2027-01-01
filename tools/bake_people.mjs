// Downloaded people models -> src/people_models.js, in the game's own 13 parts (body.js PARTS), posed on its pivots.
// Models: Quaternius "worker" and "adventurer" (CC0), from the npm package @netforge/asset-library-files 0.2.0:
//   npm pack @netforge/asset-library-files@0.2.0 && tar -xzf netforge-asset-library-files-0.2.0.tgz
//   node tools/bake_people.mjs <unpacked>/package/library/lowpoly
import { readFileSync, writeFileSync } from 'node:fs';
import { Vector3, Quaternion } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { MeshoptSimplifier } from 'three/examples/jsm/libs/meshopt_simplifier.module.js';
import { PARTS as P, PIVOTS } from '../src/body.js';

const dir = process.argv[2];
const HEIGHT = 1.8;
const SKIN = 0, SHIRT = 1, PANTS = 2, HAIR = 3, DARK = 4;

const partOf = (bone) => {
  const side = bone.endsWith('R') ? 'R' : 'L';
  if (/^(Shoulder|Abdomen|Torso|Chest)/.test(bone)) return P.chest;
  if (/^(Neck|Head)/.test(bone)) return P.head;
  if (/^UpperArm/.test(bone)) return P[`upperArm${side}`];
  if (/^(LowerArm|Wrist|Palm|MiddleHand|Fingers|Thumb|Index|Middle|Ring|Pinky)/.test(bone)) return P[`foreArm${side}`];
  if (/^UpperLeg/.test(bone)) return P[`thigh${side}`];
  if (/^LowerLeg/.test(bone)) return P[`shin${side}`];
  if (/^(Foot|PT)/.test(bone) && !/Pole/.test(bone)) return P[`foot${side}`];
  return P.hips;
};

async function read(name) {
  const buf = readFileSync(`${dir}/${name}.glb`);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  // the models face +z, the game's people -z
  const turn = (v) => v.set(-v.x, v.y, -v.z);
  const joints = {}, verts = [], tris = [];
  root.traverse((o) => { if (o.isBone) joints[o.name] = turn(o.getWorldPosition(new Vector3())); });
  root.traverse((o) => {
    if (!o.isMesh) return;
    const at = o.geometry.attributes.position, base = verts.length;
    for (let i = 0; i < at.count; i++) {
      const v = o.getVertexPosition(i, new Vector3()).applyMatrix4(o.matrixWorld);
      const w = new Map();
      if (o.isSkinnedMesh) {
        for (let k = 0; k < 4; k++) {
          const weight = o.geometry.attributes.skinWeight.getComponent(i, k);
          if (weight <= 0) continue;
          const part = partOf(o.skeleton.bones[o.geometry.attributes.skinIndex.getComponent(i, k)].name);
          w.set(part, (w.get(part) ?? 0) + weight);
        }
      } else {
        let b = o.parent;
        while (b && !b.isBone) b = b.parent;
        w.set(partOf(b?.name ?? 'Torso'), 1);
      }
      const [a, b] = [...w].sort((x, y) => y[1] - x[1]);
      const mat = o.material.name, mesh = o.name;
      const slot = /Skin/.test(mat) ? SKIN : /Hair|Eyebrows/.test(mat) ? HAIR : /Eye|Socks/.test(mat) ? DARK
        : /Shirt|_Body/.test(mat) || /_Body/.test(mesh) ? SHIRT : /Pants|_Legs/.test(mat) || /_Legs/.test(mesh) ? PANTS
          : /_Head/.test(mesh) ? HAIR : DARK;
      // long trousers: the worker model wears shorts
      const leg = a[0] === P.shinL || a[0] === P.shinR || a[0] === P.thighL || a[0] === P.thighR;
      const covered = leg && slot !== DARK ? PANTS : slot;
      verts.push({ p: turn(v), part: a[0], other: b?.[0] ?? a[0], blend: b ? b[1] / (a[1] + b[1]) : 0, slot: covered });
    }
    const idx = o.geometry.index;
    for (let i = 0; i < (idx ? idx.count : at.count); i++) tris.push(base + (idx ? idx.getX(i) : i));
  });
  return { joints, verts, tris };
}

/** Moves every vertex so that the model's joints lie on the game's pivots. */
function pose({ joints, verts }) {
  let lo = Infinity, hi = -Infinity;
  for (const v of verts) { lo = Math.min(lo, v.p.y); hi = Math.max(hi, v.p.y); }
  const k = HEIGHT / (hi - lo);
  const fit = (p) => p.set(p.x * k, (p.y - lo) * k, p.z * k);
  for (const v of verts) fit(v.p);
  const J = {};
  for (const [n, p] of Object.entries(joints)) J[n] = fit(p.clone());
  const hip = J.Hips.y, neck = J.Neck.y;
  const wide = Math.min(1.3, Math.max(0.8, 0.215 / Math.abs(J.UpperArmL.x)));
  const centre = J.Hips.z;
  // trunk and head: heights stretched between hip, neck and crown; the shoulders set the width
  const trunk = (p) => {
    const y = p.y < neck ? 0.95 + (p.y - hip) * (1.5 - 0.95) / (neck - hip) : 1.5 + (p.y - neck) * (HEIGHT - 1.5) / (HEIGHT - neck);
    p.set(p.x * (p.y < neck ? wide : 1), y, p.z - centre);
  };
  const limbs = new Map();
  for (const s of ['L', 'R']) {
    const x = s === 'L' ? -1 : 1;
    const wrist = J[`Wrist${s}`] ?? J[`Palm${s}`];
    const seg = (part, a, b, ta, tb) => {
      const d = b.clone().sub(a), t = tb.clone().sub(ta);
      limbs.set(part, { a, axis: d.clone().normalize(), stretch: t.length() / d.length(), turn: new Quaternion().setFromUnitVectors(d.normalize(), t.normalize()), to: ta });
    };
    const piv = (n) => new Vector3(...PIVOTS[P[`${n}${s}`]]);
    seg(P[`upperArm${s}`], J[`UpperArm${s}`], J[`LowerArm${s}`], piv('upperArm'), piv('foreArm'));
    seg(P[`foreArm${s}`], J[`LowerArm${s}`], wrist, piv('foreArm'), new Vector3(0.253 * x, 0.88, 0));
    seg(P[`thigh${s}`], J[`UpperLeg${s}`], J[`LowerLeg${s}`], piv('thigh'), piv('shin'));
    // these models' foot bone lies on the floor (an IK handle), not at the ankle: the ankle is above it, and the
    // shoe keeps its height, moved only sideways and along
    const foot = J[`Foot${s}`], ankle = new Vector3(foot.x, piv('foot').y, foot.z);
    seg(P[`shin${s}`], J[`LowerLeg${s}`], ankle, piv('shin'), piv('foot'));
    limbs.set(P[`foot${s}`], { a: ankle, to: piv('foot') });
  }
  const move = (part, p) => {
    const l = limbs.get(part);
    if (!l) { trunk(p); return p; }
    p.sub(l.a);
    if (l.turn) p.addScaledVector(l.axis, p.dot(l.axis) * (l.stretch - 1)).applyQuaternion(l.turn);
    return p.add(l.to);
  };
  const q = new Vector3();
  for (const v of verts) {
    q.copy(v.p);
    move(v.part, v.p);
    if (v.blend > 0) v.p.lerp(move(v.other, q), v.blend); // a joint's skin goes with both its bones
  }
}

/** Welds what is the same, drops to `target` triangles if more, and packs. */
async function pack({ verts, tris }, target) {
  const seen = new Map(), out = [];
  const map = verts.map((v) => {
    const key = `${Math.round(v.p.x * 1000)},${Math.round(v.p.y * 1000)},${Math.round(v.p.z * 1000)},${v.part},${v.slot}`;
    if (!seen.has(key)) { seen.set(key, out.length); out.push(v); }
    return seen.get(key);
  });
  let index = new Uint32Array(tris.map((i) => map[i]));
  if (target && index.length / 3 > target) {
    await MeshoptSimplifier.ready;
    const pos = new Float32Array(out.length * 3), attr = new Float32Array(out.length);
    out.forEach((v, i) => { pos.set([v.p.x, v.p.y, v.p.z], i * 3); attr[i] = v.slot; });
    // the colour slot as an attribute keeps the edges between shirt, skin and trousers
    [index] = MeshoptSimplifier.simplifyWithAttributes(index, pos, 3, attr, 1, [0.5], null, target * 3, 0.05, ['Prune']);
  }
  const used = new Map(), kept = [];
  const idx = new Uint16Array(index.length);
  index.forEach((i, n) => { if (!used.has(i)) { used.set(i, kept.length); kept.push(out[i]); } idx[n] = used.get(i); });
  const pos = new Int16Array(kept.length * 3), info = new Uint8Array(kept.length * 4);
  kept.forEach((v, i) => {
    pos.set([v.p.x, v.p.y, v.p.z].map((c) => Math.round(c * 2000)), i * 3);
    info.set([v.part, v.slot, v.other, Math.round(v.blend * 255)], i * 4);
  });
  const b64 = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
  return { verts: kept.length, tris: idx.length / 3, pos: b64(pos), info: b64(info), index: b64(idx) };
}

const worker = await read('worker'); pose(worker);
const adventurer = await read('adventurer'); pose(adventurer);
const bodies = { plain: await pack(worker), pack: await pack(adventurer, 2200), player: await pack(adventurer, 7000) };
for (const [n, b] of Object.entries(bodies)) console.log(n, b.verts, 'vertices', b.tris, 'triangles', Math.round((b.pos.length + b.info.length + b.index.length) / 1024), 'KB');
writeFileSync(new URL('../src/people_models.js', import.meta.url),
  '// Made by tools/bake_people.mjs from Quaternius models (CC0, quaternius.com). Do not edit.\n'
  + Object.entries(bodies).map(([n, b]) => `export const ${n.toUpperCase()} = ${JSON.stringify(b)};\n`).join(''));
