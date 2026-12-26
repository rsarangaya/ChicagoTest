/*
 * A machine's speed moves with its load, so frame times are judged against a fixed piece of work of the same kind (walking
 * objects, grid lookups, a little maths) done right after every frame: a slower moment slows both alike.
 */
const REF = Array.from({ length: 600 }, (_, i) => ({ x: (i * 37 % 251) / 2, z: (i * 91 % 241) / 2, hx: Math.cos(i), hz: Math.sin(i), v: i % 13, gap: 0 }));
const HEAD = new Int32Array(1024), NEXT = new Int32Array(REF.length);
export function reference() {
  HEAD.fill(-1);
  for (let i = 0; i < REF.length; i++) { const o = REF[i], k = ((o.x / 12 | 0) * 73856093 ^ (o.z / 12 | 0) * 19349663) & 1023; NEXT[i] = HEAD[k]; HEAD[k] = i; }
  let sum = 0;
  for (let i = 0; i < REF.length; i++) {
    const o = REF[i];
    let gap = 1e3;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (let j = HEAD[(((o.x / 12 | 0) + a) * 73856093 ^ ((o.z / 12 | 0) + b) * 19349663) & 1023]; j >= 0; j = NEXT[j]) {
        const q = REF[j], dx = q.x - o.x, dz = q.z - o.z, along = dx * o.hx + dz * o.hz;
        if (q !== o && along > 0 && along < gap && Math.abs(dz * o.hx - dx * o.hz) < 2) gap = Math.hypot(dx, dz);
      }
    }
    o.gap = gap; sum += gap + Math.sqrt(o.v + 1);
  }
  return sum;
}
export const REF_MS = +process.env.REF_MS || 0.4;   // what reference() takes where the limits below were set
