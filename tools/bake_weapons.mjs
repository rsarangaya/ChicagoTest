// The soldier model's weapons -> src/weapon_models.js. Same source as bake_people.mjs (Quaternius, CC0):
//   node tools/bake_weapons.mjs <unpacked>/package/library/lowpoly
// Out: metres, origin at the grip, the barrel (or blade) along -y and the top towards -z, which is how they lie in
// a hand at the end of an arm that points forwards.
import { readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

// in each mesh's own frame: the way it points, its top, where the hand holds it, and half its real length
const WEAPONS = {
  knife: { mesh: 'Knife_1', fore: [0, 0, 1], up: [-1, 0, 0], grip: [0, 0, -0.65], half: 0.17 },
  pistol: { mesh: 'Pistol', fore: [1, 0, 0], up: [0, 0, 1], grip: [-0.62, 0, -0.3], half: 0.12 },
  smg: { mesh: 'SMG', fore: [-1, 0, 0], up: [0, -1, 0], grip: [0.74, 0.25, 0], half: 0.27 },
  shotgun: { mesh: 'Shotgun', fore: [-1, 0, 0], up: [0, -1, 0], grip: [0.34, 0.06, 0], half: 0.46 },
};

const buf = readFileSync(`${process.argv[2]}/soldier.glb`);
const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
const b64 = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
let out = '// Made by tools/bake_weapons.mjs from a Quaternius model (CC0, quaternius.com). Do not edit.\nexport const WEAPON_MODELS = {\n';
for (const [name, w] of Object.entries(WEAPONS)) {
  const fore = new Vector3(...w.fore), up = new Vector3(...w.up), side = new Vector3().crossVectors(fore, up), grip = new Vector3(...w.grip);
  const pos = [], col = [];
  gltf.scene.traverse((o) => {
    if (!o.isMesh || !new RegExp(`^${w.mesh}_\\d`).test(o.name)) return;
    const at = o.geometry.attributes.position, idx = o.geometry.index, v = new Vector3(), c = o.material.color;
    for (let i = 0; i < idx.count; i++) {
      v.fromBufferAttribute(at, idx.getX(i)).sub(grip);
      pos.push(Math.round(v.dot(side) * w.half * 8000), Math.round(-v.dot(fore) * w.half * 8000), Math.round(-v.dot(up) * w.half * 8000));
      col.push(Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255));
    }
  });
  console.log(name, pos.length / 9, 'triangles');
  out += `  ${name}: ${JSON.stringify({ pos: b64(new Int16Array(pos)), col: b64(new Uint8Array(col)) })},\n`;
}
writeFileSync(new URL('../src/weapon_models.js', import.meta.url), `${out}};\n`);
