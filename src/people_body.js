// Geometry from the baked models (people_models.js, made by tools/bake_people.mjs): for the crowd's vertex
// animation and for the player's bones. The data is fetched after the start, so nothing waits for it.
import { BufferAttribute, BufferGeometry, Color, InstancedBufferGeometry, Uint16BufferAttribute, Float32BufferAttribute } from 'three/webgpu';

export const loadModels = () => import('./people_models.js');

const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

function decode(data) {
  const p = new Int16Array(bytes(data.pos).buffer), pos = new Float32Array(p.length);
  for (let i = 0; i < p.length; i++) pos[i] = p[i] / 2000;
  const flat = new BufferGeometry();
  flat.setAttribute('position', new BufferAttribute(pos, 3));
  flat.setIndex(new BufferAttribute(new Uint16Array(bytes(data.index).buffer), 1));
  flat.computeVertexNormals();
  return { flat, info: bytes(data.info) }; // per vertex: part, colour slot, second part, its share
}

/** An instanced body for Figures: position, normal and limb (part, colour slot). */
export function crowdModel(data) {
  const { flat, info } = decode(data);
  const limb = new Float32Array(info.length); // part, colour slot, second part, how much of it
  for (let i = 0; i < info.length; i += 4) { limb[i] = info[i]; limb[i + 1] = info[i + 1]; limb[i + 2] = info[i + 2]; limb[i + 3] = info[i + 3] / 255; }
  const geo = new InstancedBufferGeometry();
  geo.setIndex(flat.getIndex());
  geo.setAttribute('position', flat.getAttribute('position'));
  geo.setAttribute('normal', flat.getAttribute('normal'));
  geo.setAttribute('limb', new BufferAttribute(limb, 4));
  return geo;
}

/** A skinned body like body.js personGeometry(); colours by slot: skin, shirt, trousers, hair, boots and pack. */
export function skinnedModel(data, colours = [0xc98f6b, 0xe0563a, 0x2e3a55, 0x33211a, 0x2a2a30]) {
  const { flat, info } = decode(data);
  const n = info.length / 4, rgb = colours.map((c) => new Color(c));
  const col = new Float32Array(n * 3), part = new Float32Array(n), paint = new Float32Array(n), si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const [bone, slot, other, share] = info.subarray(i * 4, i * 4 + 4), c = rgb[slot];
    col.set([c.r, c.g, c.b], i * 3);
    part[i] = bone; paint[i] = slot === 1 ? 1 : 0;
    si.set([bone, other], i * 4); sw.set([1 - share / 255, share / 255], i * 4);
  }
  flat.setAttribute('color', new Float32BufferAttribute(col, 3));
  flat.setAttribute('part', new Float32BufferAttribute(part, 1));
  flat.setAttribute('paint', new Float32BufferAttribute(paint, 1));
  flat.setAttribute('skinIndex', new Uint16BufferAttribute(si, 4));
  flat.setAttribute('skinWeight', new Float32BufferAttribute(sw, 4));
  flat.computeBoundingSphere();
  return flat;
}
