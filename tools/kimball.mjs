// Kimball as it is (Wikipedia, chicago-l.org, the map's own platform outlines): track 1, island platform, tracks 2
// and 3, side platform. The city build makes only the platform the Brown Line stops at, as a side one; this makes it
// the island and adds the east platform, which no train of the game stops at. Run after a city build; running it
// again changes nothing: node tools/kimball.mjs
import fs from 'node:fs';

const file = new URL('../src/cta.js', import.meta.url);
const r = (v) => Math.round(v * 100) / 100;
const lines = fs.readFileSync(file, 'utf8').split('\n');
const i = lines.findIndex((l) => l.includes('"name":"Kimball"'));
const st = JSON.parse(lines[i].trim().replace(/,$/, ''));
const main = st.platforms[0];
Object.assign(main, { island: 1, mid: r(1.6 + main.w / 2), cover: 63 });
// open on both sides: no railing, the name boards and benches down the middle, the boards between the canopy's posts
const middle = (z) => r(-7227.9 + (z + 8797.07) * 0.0236 + main.mid);
Object.assign(main, { rails: [], bench: r(main.mid - 0.25), signs: [-8763.4, -8736.4, -8700.4].map((z) => ({ x: middle(z), y: r(main.floor + 2.1), z, yaw: -1.547 })) });

// beside track 3 of the map, which runs from (-7216.85, -8788) to (-7213.8, -8659)
const track = (z) => -7213.8 + (z + 8658) * 3 / 128, z0 = -8794, z1 = -8663, len = z1 - z0;
const l = Math.hypot(track(z1) - track(z0), len), dirx = (track(z1) - track(z0)) / l, dirz = len / l, w = 3, floor = main.floor;
const at = (z, off) => [r(track(z) + off), r(z)];
const sign = (z) => { const [x, zz] = at(z, 4.35); return { x, y: r(floor + 2.1), z: zz, yaw: -1.547 }; };
const [cx, cz] = at((z0 + z1) / 2, 3.1);
const east = {
  x: cx, z: cz, dirx: Math.round(dirx * 1000) / 1000, dirz: Math.round(dirz * 1000) / 1000, len: Math.round(len), side: -1, island: 0, w,
  mid: 1.8, cover: 63, floor, idle: true, axis: Array.from({ length: 21 }, (_, n) => at(z0 + len * n / 20, 0)).flat(), edge: Array(21).fill(1.6 + w),
  rails: [], taken: [], flights: [[r(track(-8796) + 3.1), -8796, r(track(-8794) + 3.1), -8794, 2.2, 0.12, floor]],
  signs: [sign(-8765), sign(-8715)], benches: [], breaks: [],
};
// packed as tools/pack.py does it: differences of differences in centimetres
const diff = (v) => v.map((x, i) => x - (i >= 2 ? v[i - 2] : 0)), d = diff(east.axis.map((v) => Math.round(v * 100)));
east.axis = [...d.slice(0, 4), ...diff(d.slice(2)).slice(2)];
east.edge = r(1.6 + w);
st.platforms = [main, east];
st.stairs = [...st.stairs.slice(0, 2), { x: r(track(-8797) + 3.1), z: -8796.5 }]; // the foot of its steps
lines[i] = `  ${JSON.stringify(st)},`;
fs.writeFileSync(file, lines.join('\n'));
console.log('Kimball:', st.platforms.length, 'platforms');
