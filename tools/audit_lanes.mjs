// Lanes of the main streets (secondary to primary and tertiary): the dashes against the lanes the traffic drives in, and
// jumps in the count along one street (counts from OpenStreetMap, or the width: src/lanes.js). This checks the game
// against itself. Unnamed roads and expressways are left out.
//   node tools/dump_roads.mjs roads.json && node tools/audit_lanes.mjs roads.json [--old] [--street "W Irving Park Rd"]
// --old: the rules before lanes.js (paint by width alone, traffic two lanes from 13 m)
import { readFileSync } from 'node:fs';
import { lanesPerWay, parking } from '../src/lanes.js';

const [file, ...rest] = process.argv.slice(2), old = rest.includes('--old');
const street = rest.includes('--street') ? rest[rest.indexOf('--street') + 1] : null;
const paint = (e) => (old
  ? (e.oneway ? Math.max(1, Math.round(e.w / 3.4)) : Math.max(1, Math.floor(e.w / 2 / 3.1)))
  : Math.min(lanesPerWay(e), Math.max(1, Math.floor(e.w / (e.oneway ? 2.5 : 5)))));
const drive = (e) => (old ? (parking(e) ? 1 : e.w >= (e.oneway ? 9 : 13) ? 2 : 1) : lanesPerWay(e));

const all = JSON.parse(readFileSync(file)).edges.map((e) => ({ ...e, oneway: e.o }));
const edges = all.filter((e) => e.name && e.cls >= 2 && e.cls <= 4 && (!street || e.name === street));
const len = (p) => p.reduce((s, _, i) => (i >= 2 && !(i & 1) ? s + Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]) : s), 0);
const key = (x, z) => `${Math.round(x * 10)},${Math.round(z * 10)}`;
const at = new Map();
let differ = 0, differM = 0, total = 0;
const painted = {}, driven = {};
for (const e of edges) {
  const L = len(e.p);
  total += L;
  if (paint(e) !== drive(e)) { differ++; differM += L; }
  painted[paint(e)] = (painted[paint(e)] || 0) + L;
  driven[drive(e)] = (driven[drive(e)] || 0) + L;
  for (const k of [key(e.p[0], e.p[1]), key(e.p.at(-2), e.p.at(-1))]) (at.get(`${e.name}|${k}`) ?? at.set(`${e.name}|${k}`, []).get(`${e.name}|${k}`)).push(e);
}
let jumps = 0, drives = 0;
for (const l of at.values()) {
  if (l.length !== 2) continue; // the street simply carries on here
  if (paint(l[0]) !== paint(l[1])) jumps++;
  if (drive(l[0]) !== drive(l[1])) drives++;
}
const km = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +(v / 1000).toFixed(1)]));
console.log(`${street ?? 'main streets'}: ${edges.length} roads, ${(total / 1000).toFixed(1)} km`);
console.log(`  painted lanes per direction, km: ${JSON.stringify(km(painted))}`);
console.log(`  lanes by the traffic's rule, km:  ${JSON.stringify(km(driven))}`);
console.log(`  dashes disagree with the traffic: ${differ} roads, ${(differM / 1000).toFixed(1)} km`);
console.log(`  count jumps where the street carries on: painted ${jumps}, driven ${drives}`);
