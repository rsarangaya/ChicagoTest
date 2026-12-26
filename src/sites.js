// Landmarks built by hand in place of what the map data extrudes. Each site: where it is, the ground it takes over
// (map buildings and trees inside `clear` are left out of the tiles, see regions.js). The module that builds it is
// named in src/sites.worker.js and exports build(): a generator that returns
//   { origin: [x, z], far, near, col, signs }
// far and near are mesh arrays for the city material (Mesh.arrays), col is what ColBuilder.build makes, signs are
// flat panels with lettering ({ c: [x, y, z], n: [nx, nz], w, h, kind, lines }). src/sitesview.js shows them.
// No imports here: the worker reads this too.
export const SITES = [
  {
    name: 'Wrigley Field', x: -2450, z: -6570,
    // x, z pairs: the ballpark between Waveland, Sheffield, Addison and Gallagher Way
    clear: [-2486, -6476, -2350, -6476, -2350, -6669, -2546, -6669, -2550, -6600, -2546, -6530, -2532, -6502, -2512, -6484],
  },
  {
    // ratefield.js: in place of the map's footprints (the buildings west and south of them stay)
    name: 'Rate Field', x: -640, z: 6570,
    clear: [-752, 6455, -662, 6455, -662, 6444, -620, 6444, -620, 6455, -510, 6455, -510, 6681, -752, 6681],
  },
  // the Museum Campus (museums.js), each in place of the map's footprint
  { name: 'Field Museum', x: 752, z: 2530, clear: [630, 2458, 878, 2458, 878, 2605, 630, 2605] },
  { name: 'Shedd Aquarium', x: 1012, z: 2377, clear: [928, 2300, 1106, 2300, 1106, 2448, 928, 2448] },
  { name: 'Adler Planetarium', x: 1605, z: 2515, clear: [1560, 2458, 1648, 2458, 1648, 2570, 1560, 2570] },
  {
    // Soldier Field (soldierfield.js): in place of the map's footprints
    name: 'Soldier Field', x: 769, z: 2960,
    clear: [655, 2755, 882, 2755, 882, 3132, 655, 3132],
  },
  {
    // the streets round it: built on and before the map's own houses, so nothing of the map is cleared
    name: 'Wrigleyville', x: -2450, z: -6550,
    clear: [],
  },
  {
    name: 'United Center', x: -3970, z: 924,
    // the arena and its atrium, which unitedcenter.js draws in the map's stead
    clear: [-4080, 853, -3850, 853, -3850, 992, -4080, 992],
  },
  {
    name: 'Kimball', x: -7190, z: -8720,
    // the inspection shop as mapped stands on the east platform: it is drawn by kimball.js beside it
    // (and the yard behind it, where the map's tracks through buildings had become tunnel walls)
    clear: [-7210.5, -8791, -7168, -8791, -7168, -8560, -7227, -8560, -7227, -8656, -7210.5, -8658],
  },
];

const inside = (p, x, z) => {
  let odd = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    if ((p[i + 1] > z) !== (p[j + 1] > z) && x < (p[j] - p[i]) * (z - p[i + 1]) / (p[j + 1] - p[i + 1]) + p[i]) odd = !odd;
  }
  return odd;
};

/** Is (x, z) on ground a site has taken over? */
export const cleared = (x, z) => SITES.some((s) => inside(s.clear, x, z));

/** Is the middle of this ring (flat x, z) on such ground? */
export function clearedRing(ring) {
  let x = 0, z = 0;
  for (let i = 0; i < ring.length; i += 2) { x += ring[i]; z += ring[i + 1]; }
  return cleared(x * 2 / ring.length, z * 2 / ring.length);
}
