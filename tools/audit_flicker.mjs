// Flicker checks. node tools/audit_flicker.mjs [--every n] [--top n]
//   --render http://localhost:5173 [--webgpu]   instead: in a real browser, draw views twice with every mesh's
//   triangles in the opposite order. Only surfaces fighting for depth change. Needs `npm run dev` and playwright.
//
// Surfaces that fight for the same pixels, over the whole city.
// Two triangles fight when they face the same way, lie within 2 mm of one plane, overlap, and do not look the same
// there (colour, style or texture coordinates). Only overlaps that can be seen are counted: not those inside a building.
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { openSource, tileJob, farJob, regionsFor, REGION, TILE } from '../src/regions.js';

const arg = (name, d) => { const i = process.argv.indexOf(name); return i < 0 ? d : +process.argv[i + 1]; };
const EVERY = arg('--every', 1), TOP = arg('--top', 8);
const url = process.argv.indexOf('--render');
if (url >= 0) {
  await render(process.argv[url + 1], process.argv.includes('--webgpu'));
  process.exit();
}

async function render(base, webgpu) {
  const { createRequire } = await import('node:module');
  const { chromium } = createRequire(import.meta.url)('playwright');
  const VIEWS = { aqua: '915,75,-360,0,0', lakeshore: '760,110,-380,315,-10', lake: '750,200,-250,30,-15', heli: '300,400,600,0,-35',
    street: '676,3,-380,0,20', wrigleyville: '-2560,20,-7300,200,-8', clarkLake: '-405,10.5,356,270,-6', loop: '0,14,300,200,-3', platform: '-2268,9.2,-5622,62,-30', yard: '-7385,14,8260,0,-18',
    // the hand-built landmarks of src/sites.js
    unitedOut: '-3840,40,830,230,-15', unitedIn: '-4035,16,890,125,-15', soldier: '930,120,3150,325,-35', fieldMus: '742,5,2660,0,9',
    shedd: '900,70,2480,50,-25', adler: '1520,5,2515,90,9', rateField: '-480,200,6780,315,-32', gallagher: '-2570,35,-6440,30,-30', msi: '3640,120,11160,335,-30', conservatory: '-7440,90,420,315,-30', gate: '-496,5,4070,0,5', column: '-6738,6,-4335,0,14', aragon: '-2653,2,-8880,0,6', greenMill: '-2787,5,-8893,312,10', zooGate: '-775,4,-3635,90,4', zoo: '-700,110,-3560,0,-30', zooConservatory: '-770,20,-3830,0,-12', pondArch: '-562.9,3,-3333.7,170,4', ucSouth: '2250,6,11300,315,12', ucQuad: '2180,3,11000,180,10', ucChapel: '2400,6,11275,0,18', ucDome: '2130,25,10830,315,-12', ucRobie: '2500,4,11060,345,4', pullmanClock: '1368,3,21583,90,16', pullmanHotel: '1374,4,21880,60,10', pullmanRows: '1556,6,21880,270,-4', boathouse: '-6340,3,-1955,328,4', flagEast: '-5110,3,-1553,270,14', flagWest: '-6000,3,-1542,90,14', midwayRunway: '-11170,30,10846,134,-14', midwayApron: '-9950,70,11420,70,-22', midwayBridge: '-9574,3,11330,0,8', midwayHigh: '-10450,400,12500,0,-30', midwayFence: '-10415,3,10691,180,0', midwayTower: '-10420,8,12180,330,10', ohareCore: '-23100,350,-8900,350,-20', ohareGlass: '-23700,40,-9750,45,-10', ohareTerminals: '-23050,90,-9150,0,-20', ohareRunway: '-25360,30,-8890,90,-12', ohareBlue: '-22850,4,-9957,270,0', ohareFence: '-23530,3,-7159,0,0', bridge92: '7058,30,18033,330,-14', bridge95: '6830,22,18539,20,-14', bridge100: '6960,20,19523,330,-14', bridge106: '6610,18,20758,20,-13', calumetLifts: '6767,45,18972,35,-5', torrenceLift: '5417,35,24494,55,-8', nickelLift: '4988,30,24815,70,-5', css130: '4491,30,25513,200,-6', skyway: '6690,70,19327,35,-8', skywayDeck: '6786,23,18942,132,5', montroseHbr: '-911,90,-8394,200,-20', belmontHbr: '-674,90,-6001,280,-19', diverseyHbr: '-376,90,-4411,290,-20', dusableHbr: '1401,70,255,240,-18', monroeHbr: '1303,80,1050,240,-16', burnhamHbr: '1497,100,2948,260,-19', harbor31: '2022,100,5610,240,-21', harbor59: '3957,50,11118,220,-20', jacksonHbr: '4164,70,12139,220,-19', calumetHbr: '8467,55,19875,240,-19', dockNear: '-905,0,-6010,315,-14', northBeach: '210,55,-3033,260,-16', northHouse: '204,22,-2642,325,-11', volleyball: '-185,12,-3225,345,-14', oakBeach: '321,30,-1635,210,-15', montroseBeach: '-677,55,-8675,240,-15', rainbowBeach: '6573,55,14309,250,-15', beach63: '4485,40,11887,250,-13', house63: '4390,18,11847,210,-7', harbourLight: '2900,12,27,30,-5' };
  const args = webgpu ? ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=vulkan', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
  for (const [name, view] of Object.entries(VIEWS)) {
    const browser = await chromium.launch({ channel: 'chromium', args });
    const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    await page.goto(`${base}/?${webgpu ? 'webgpu' : 'webgl'}&view=${view}`);
    await page.waitForFunction(() => window.__game?.stats?.timings?.allTiles, null, { timeout: 120000 });
    await page.waitForTimeout(9000); // the landmarks are built in workers after the tiles
    const r = await page.evaluate(async () => {
      const G = window.__game, R = G.renderer;
      R.setAnimationLoop(null);
      const k = document.createElement('canvas'); k.width = 960; k.height = 540;
      const x = k.getContext('2d', { willReadFrequently: true });
      const grab = () => { R.render(G.scene, G.camera); x.drawImage(R.domElement, 0, 0, 960, 540); return x.getImageData(0, 0, 960, 540).data.slice(); };
      const geometries = new Set();
      G.scene.traverse((o) => { if (o.isMesh && !o.isInstancedMesh && o.geometry.attributes.position) geometries.add(o.geometry); });
      for (const g of geometries) if (!g.index) g.setIndex(Array.from({ length: g.attributes.position.count }, (_, i) => i));
      const flip = () => {
        for (const g of geometries) {
          const a = g.index.array;
          for (let i = 0, j = a.length - 3; i < j; i += 3, j -= 3) for (let v = 0; v < 3; v++) { const t = a[i + v]; a[i + v] = a[j + v]; a[j + v] = t; }
          g.index.needsUpdate = true;
        }
      };
      grab();
      const A = grab();
      flip(); grab();
      const B = grab();
      let n = 0;
      for (let q = 0; q < A.length; q += 4) if (Math.abs(A[q] - B[q]) + Math.abs(A[q + 1] - B[q + 1]) + Math.abs(A[q + 2] - B[q + 2]) > 24) n++;
      return { n, backend: G.stats.backend };
    });
    console.log(`${r.backend}  ${name.padEnd(14)} ${String(r.n).padStart(7)} fighting pixels of 518400`);
    await browser.close();
  }
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  if (!String(url).startsWith('file:')) return realFetch(url);
  const path = fileURLToPath(url);
  return fs.existsSync(path) ? new Response(fs.readFileSync(path)) : new Response('', { status: 404 });
};

const EPS = 0.002; // m between planes
const STYLE = (m, v) => m.tint[v * 4 + 3];
const NAMES = ['plain', 'masonry', 'curtain', 'steel', 'concrete', 'piers', 'roof', 'asphalt', 'walk', 'grass', 'sand', 'ballast', 'stone', 'wood', 'metal', 'tank', 'under', 'house', 'industry', 'lot', 'paint', 'track'];
const UV_STYLE = (s) => (s >= 1 && s <= 5) || s === 12 || s === 15 || s >= 17 && s <= 19;

const inRing = (r, x, z) => {
  let c = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    if ((r[i + 1] > z) !== (r[j + 1] > z) && x < (r[j] - r[i]) * (z - r[i + 1]) / (r[j + 1] - r[i + 1]) + r[i]) c = !c;
  }
  return c;
};

// clip polygon a by the triangle b (counter-clockwise), both flat [x, y, ...]
function clip(a, b) {
  let out = a;
  for (let i = 0; i < 6 && out.length; i += 2) {
    const ax = b[i], ay = b[i + 1], bx = b[(i + 2) % 6], by = b[(i + 3) % 6];
    const side = (x, y) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    const inp = out; out = [];
    for (let k = 0; k < inp.length; k += 2) {
      const px = inp[k], py = inp[k + 1], qx = inp[(k + 2) % inp.length], qy = inp[(k + 3) % inp.length];
      const p = side(px, py), q = side(qx, qy);
      if (p >= 0) out.push(px, py);
      if ((p >= 0) !== (q >= 0)) { const t = p / (p - q); out.push(px + (qx - px) * t, py + (qy - py) * t); }
    }
  }
  return out;
}
const area = (p) => { let s = 0; for (let i = 0; i < p.length; i += 2) s += p[i] * p[(i + 3) % p.length] - p[(i + 2) % p.length] * p[i + 1]; return s / 2; };

/** Fighting overlaps among the triangles of one mesh. hidden(x, y, z): the point is inside something solid. */
function fights(mesh, hidden, report) {
  const P = mesh.position, N = mesh.normal, U = mesh.uv, T = mesh.tint, ix = mesh.index;
  const planes = new Map();
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t], b = ix[t + 1], c = ix[t + 2];
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 0.02) continue; // under 100 cm2
    nx /= l; ny /= l; nz /= l;
    const d = nx * P[a * 3] + ny * P[a * 3 + 1] + nz * P[a * 3 + 2];
    // the plane's axes
    const h = Math.hypot(nx, nz);
    const e1 = h > 1e-6 ? [-nz / h, 0, nx / h] : [1, 0, 0];
    const e2 = [ny * e1[2] - nz * e1[1], nz * e1[0] - nx * e1[2], nx * e1[1] - ny * e1[0]];
    const flat = [], uv = [];
    for (const v of [a, b, c]) {
      flat.push(P[v * 3] * e1[0] + P[v * 3 + 1] * e1[1] + P[v * 3 + 2] * e1[2], P[v * 3] * e2[0] + P[v * 3 + 1] * e2[1] + P[v * 3 + 2] * e2[2]);
      uv.push(U[v * 2], U[v * 2 + 1]);
    }
    if (area(flat) < 0) for (const q of [flat, uv]) { [q[2], q[4]] = [q[4], q[2]]; [q[3], q[5]] = [q[5], q[3]]; }
    const tri = { flat, uv, d, n: [nx, ny, nz], e1, e2, style: STYLE(mesh, a), tint: `${T[a * 4]},${T[a * 4 + 1]},${T[a * 4 + 2]}`,
      x0: Math.min(flat[0], flat[2], flat[4]), x1: Math.max(flat[0], flat[2], flat[4]), y0: Math.min(flat[1], flat[3], flat[5]), y1: Math.max(flat[1], flat[3], flat[5]) };
    const key = `${Math.round(nx * 200)},${Math.round(ny * 200)},${Math.round(nz * 200)}`;
    let list = planes.get(key);
    if (!list) planes.set(key, list = []);
    list.push(tri);
  }
  for (const list of planes.values()) {
    list.sort((a, b) => a.d - b.d);
    for (let i = 0; i < list.length; i++) {
      const A = list[i];
      for (let j = i + 1; j < list.length && list[j].d - A.d <= EPS; j++) {
        const B = list[j];
        if (A.x1 <= B.x0 || B.x1 <= A.x0 || A.y1 <= B.y0 || B.y1 <= A.y0) continue;
        const poly = clip(A.flat, B.flat);
        if (poly.length < 6) continue;
        const s = area(poly);
        if (s < 0.05) continue;
        let x = 0, y = 0;
        for (let k = 0; k < poly.length; k += 2) { x += poly[k] * 2 / poly.length; y += poly[k + 1] * 2 / poly.length; }
        if (A.style === B.style && A.tint === B.tint) {
          if (!UV_STYLE(A.style)) continue;
          const at = (t) => {
            const f = t.flat, den = (f[2] - f[0]) * (f[5] - f[1]) - (f[4] - f[0]) * (f[3] - f[1]);
            const w1 = ((x - f[0]) * (f[5] - f[1]) - (f[4] - f[0]) * (y - f[1])) / den, w2 = ((f[2] - f[0]) * (y - f[1]) - (x - f[0]) * (f[3] - f[1])) / den;
            return [0, 1].map((c) => t.uv[c] * (1 - w1 - w2) + t.uv[2 + c] * w1 + t.uv[4 + c] * w2);
          };
          const a = at(A), b = at(B), off = (p, q) => { const d = Math.abs(p - q) % 1; return Math.min(d, 1 - d); };
          if (off(a[0], b[0]) < 0.02 && off(a[1], b[1]) < 0.02) continue;
        }
        // back to the world, a hand's breadth out of the plane
        const n = A.n, q = [0, 1, 2].map((k) => A.e1[k] * x + A.e2[k] * y + n[k] * (A.d + 0.05));
        if (hidden(q[0], q[1], q[2])) continue;
        const up = Math.abs(n[1]) > 0.7;
        report({ kind: `${up ? (n[1] > 0 ? 'flat' : 'ceiling') : 'wall'} ${NAMES[A.style] ?? A.style}/${NAMES[B.style] ?? B.style}`, area: s, nx: n[0], ny: n[1], nz: n[2], x: q[0], y: q[1], z: q[2], gap: B.d - A.d });
      }
    }
  }
}

const source = await openSource(pathToFileURL(new URL('../public/', import.meta.url).pathname).href);
const index = JSON.parse(fs.readFileSync(new URL('../public/city/index.json', import.meta.url)));
const cache = new Map();
const region = async (rx, rz) => {
  const key = `${rx}_${rz}`;
  if (!cache.has(key)) {
    cache.set(key, await source.get(rx, rz));
    if (cache.size > 24) cache.delete(cache.keys().next().value);
  }
  return cache.get(key);
};
const totals = new Map(), found = [];
let tiles = 0, n = 0;
const add = (f) => {
  const t = totals.get(f.kind) ?? { n: 0, area: 0 };
  t.n++; t.area += f.area; totals.set(f.kind, t);
  found.push(f);
  if (found.length > 4000) { found.sort((a, b) => b.area - a.area); found.length = 2000; }
};
for (const [rx, rz] of [...index.regions].sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
  const own = await region(rx, rz);
  for (const t of own.tiles.values()) {
    if (n++ % EVERY) continue;
    const regions = new Map();
    for (const [x, z] of regionsFor(t.tx, t.tz)) { const r = await region(x, z); if (r) regions.set(`${x}_${z}`, r); }
    const job = tileJob(regions, t.tx, t.tz, 0);
    tiles++;
    // buildings around, in tile coordinates, to drop overlaps nobody can see
    const near = [];
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const o = regions.get(`${Math.floor((t.tx + dx) / 4)}_${Math.floor((t.tz + dz) / 4)}`)?.tiles.get(`${t.tx + dx}_${t.tz + dz}`);
      for (const b of o?.buildings ?? []) {
        const ring = b.ring.map((v, i) => v - (i & 1 ? job.oz : job.ox));
        near.push({ ring, lo: b.lo, hi: b.hi, x0: Math.min(...ring.filter((_, i) => !(i & 1))), x1: Math.max(...ring.filter((_, i) => !(i & 1))) });
      }
    }
    const hidden = (x, y, z) => near.some((b) => b.lo < y && b.hi > y && x >= b.x0 && x <= b.x1 && inRing(b.ring, x, z));
    const out = (f) => { f.x += job.ox; f.z += job.oz; add(f); };
    if (job.mesh.index.length) fights(job.mesh, hidden, out);
    if (job.marks?.index.length) fights(job.marks, () => false, (f) => out({ ...f, kind: `marks ${f.kind}` }));
    if (tiles % 200 === 0) process.stderr.write(`${tiles} tiles\r`);
  }
}
// the far layer
for (const c of farJob(await source.far())) fights(c.mesh, () => false, (f) => add({ ...f, x: f.x + c.ox, z: f.z + c.oz, kind: `far ${f.kind}` }));

// a far shadow map still being drawn must take casters that arrive meanwhile, or their shadows blink out
{
  const { FarShadow } = await import('../src/materials.js');
  const { BoxGeometry, Color } = await import('three/webgpu');
  const far = new FarShadow(), seen = new Set();
  const renderer = { getRenderTarget: () => null, setRenderTarget() {}, getClearColor: (c) => c.copy(new Color()), getClearAlpha: () => 1,
    setClearColor() {}, autoClear: true, render: (scene) => { for (const m of scene.children) if (m.visible) seen.add(m); } };
  const big = () => new BoxGeometry(1, 1, 1, 100, 100, 100); // one to a slice
  for (let i = 0; i < 4; i++) far.addCaster(big());
  far.update(renderer, 1e4, { x: 0, y: 0, z: 0 }, false);
  far.addCaster(big());
  for (let i = 0; i < 20 && !far.renders; i++) far.update(renderer, 1e4, { x: 0, y: 0, z: 0 }, false);
  console.log(`far shadow: ${far.scene.children.length - seen.size} casters missing from the map that was shown (of ${far.scene.children.length})`);
}

let sum = 0, count = 0;
console.log(`${tiles} tiles and the far layer`);
for (const [kind, t] of [...totals].sort((a, b) => b[1].area - a[1].area)) { sum += t.area; count += t.n; console.log(`${kind.padEnd(34)} ${String(t.n).padStart(7)} overlaps ${t.area.toFixed(0).padStart(8)} m2`); }
console.log(`TOTAL ${count} overlaps, ${sum.toFixed(0)} m2`);
found.sort((a, b) => b.area - a.area);
for (const f of found.slice(0, TOP)) console.log(`  ${f.kind}  ${f.area.toFixed(0)} m2 at ${f.x.toFixed(0)},${f.y.toFixed(1)},${f.z.toFixed(0)}  gap ${(f.gap * 1000).toFixed(1)} mm  facing ${f.nx.toFixed(2)},${f.nz.toFixed(2)}`);
