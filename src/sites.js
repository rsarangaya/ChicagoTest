// Landmarks built by hand in place of what the map data extrudes. Each site: where it is, the ground it takes over
// (map buildings and trees inside `clear` are left out of the tiles, see regions.js). The module that builds it is
// named in src/sites.worker.js and exports build(): a generator that returns
//   { origin: [x, z], far, near, col, signs }
// far and near are mesh arrays for the city material (Mesh.arrays), col is what ColBuilder.build makes, signs are
// flat panels with lettering ({ c: [x, y, z], n: [nx, nz], w, h, kind, lines }). src/sitesview.js shows them.
// No imports here: the worker reads this too.

// a round or square clearing as an outline
const round = (x, z, r, n = 12) => Array.from({ length: n }, (_, i) => [x + Math.cos(i / n * Math.PI * 2) * r, z + Math.sin(i / n * Math.PI * 2) * r]).flat();
const rect = (x0, z0, x1, z1) => [x0, z0, x1, z0, x1, z1, x0, z1];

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
  {
    // msi.js: in place of the map's footprint (the little block east of it stays)
    name: 'Museum of Science and Industry', x: 3569, z: 10915,
    clear: [3390, 10826, 3748, 10826, 3748, 10885, 3690, 10885, 3690, 10928, 3748, 10928, 3748, 11002, 3390, 11002],
  },
  { name: 'Garfield Park Conservatory', x: -7615, z: 260, clear: [-7702, 134, -7537, 134, -7537, 345, -7702, 345] }, // conservatory.js
  { name: 'Chinatown Gate', x: -499, z: 4043, clear: [-508.5, 4040, -489, 4040, -489, 4046, -508.5, 4046] }, // monuments.js
  { name: 'Logan Square Column', x: -6738, z: -4375, clear: round(-6737.9, -4375.4, 12.5) }, // the trees hid it
  { name: 'Uptown', x: -2700, z: -8915, clear: [-2679, -8967.5, -2629.5, -8967.5, -2629.5, -8901, -2679, -8901] }, // uptown.js: the Aragon; the Green Mill's building stays
  { // zoo.js: the three gates, the older brick houses and the paddocks; everything else of the zoo is the map's
    name: 'Lincoln Park Zoo', x: -640, z: -3660,
    clear: [
      [-643, -3632, -573, -3632, -573, -3566, -570, -3566, -570, -3532, -622, -3532, -622, -3566, -643, -3566], // the Lion House and the hall south of it
      rect(-557, -3566, -516, -3500),
      rect(-774, -3648, -730, -3622), rect(-564, -3649, -520, -3624), rect(-704, -3918, -684, -3868), // the gates, with the way up to them
      rect(-643, -3646, -573, -3632), rect(-622, -3532, -573, -3518), rect(-574, -3566, -557, -3500), // before the halls' doors
      rect(-766, -3836, -742, -3804), rect(-766, -3800, -742, -3768), rect(-800, -3780, -776, -3748), rect(-800, -3740, -768, -3716),
      rect(-764, -3722, -732, -3698), rect(-606, -3718, -582, -3686), rect(-726, -3584, -694, -3560), // the paddocks
    ],
  },
  { name: 'Lincoln Park Conservatory', x: -750, z: -3930, clear: rect(-797, -3998, -703, -3866) }, // zoo.js
  { name: 'South Pond', x: -566, z: -3316, clear: rect(-576, -3328, -556, -3304) }, // zoo.js: the boardwalk's arch
  { // uchicago.js: the quadrangles, the chapel, the Mansueto dome, Robie House; the rest of the campus is the map's
    name: 'University of Chicago', x: 2250, z: 11030, grounds: rect(1800, 10640, 2540, 11250),
    clear: [
      rect(2056, 10848, 2130, 10902), rect(2120, 10847, 2176, 10875), rect(2166, 10850, 2197, 10871), rect(2187, 10846, 2236, 10874), rect(2225, 10848, 2281, 10885),
      rect(2277, 10845, 2296, 10864), rect(2270, 10844, 2308, 10907), rect(2127, 10885, 2166, 10928), rect(2210, 10883, 2237, 10926), rect(2057, 10892, 2105, 10974),
      rect(2271, 10897, 2302, 10956), rect(2110, 10938, 2174, 10994), rect(2192, 10936, 2252, 10993), rect(2242, 10941, 2302, 10991), rect(2057, 10964, 2121, 11011),
      rect(2065, 11006, 2092, 11083), rect(2058, 11079, 2097, 11142), rect(2114, 11096, 2170, 11145), rect(2099, 11134, 2138, 11154), rect(2242, 11094, 2289, 11127),
      rect(2201, 11094, 2252, 11155), rect(2282, 11087, 2314, 11138), rect(2062, 11132, 2088, 11199), rect(2063, 11189, 2087, 11224), rect(2061, 11203, 2112, 11240),
      rect(2102, 11204, 2155, 11240), rect(2144, 11203, 2233, 11240), rect(2222, 11200, 2278, 11237), rect(2288, 11185, 2311, 11221), rect(2273, 11210, 2315, 11239),
      rect(2286, 11145, 2313, 11196), rect(2287, 11128, 2310, 11155), rect(2213, 11143, 2246, 11213), rect(2135, 11144, 2162, 11214), rect(2133, 10865, 2147, 10895),
      rect(2216, 10863, 2230, 10893), rect(2377, 11116, 2423, 11213), rect(2401, 11138, 2423, 11161), rect(2466, 11005, 2517, 11034), rect(2059, 10740, 2111, 10818),
    ],
  },
  { // pullman.js: the Administration Building, the Hotel Florence and two blocks of row houses
    name: 'Pullman', x: 1440, z: 21850, grounds: rect(1150, 21400, 1570, 22150),
    clear: [
      [1404, 21518, 1452, 21518, 1452, 21650, 1404, 21650], rect(1386, 21577, 1404, 21589), rect(1394, 21806, 1452, 21871),
      rect(1466, 21808, 1542, 21985), rect(1370, 22008, 1455, 22100),
    ],
  },
  { // humboldt.js: the boathouse, with the ground before its arches kept clear of trees
    name: 'Humboldt Boathouse', x: -6378, z: -2011, grounds: rect(-6440, -2050, -6316, -1966),
    clear: [-6355, -1968, -6366, -1980, -6398, -1990, -6418, -1987, -6434, -2016, -6428, -2030, -6398, -2046, -6362, -2036, -6338, -2029, -6320, -1994, -6328, -1978],
  },
  // humboldt.js: the poles of the steel flags over Division Street
  { name: 'Paseo Boricua East', x: -5145, z: -1556, clear: [rect(-5147, -1568, -5143, -1564.5), rect(-5147, -1548.5, -5143, -1545)] },
  { name: 'Paseo Boricua West', x: -5962, z: -1547, clear: [rect(-5964, -1557.5, -5960, -1554), rect(-5964, -1538, -5960, -1534.5)] },
  // airports.js. load, drop, near and solid: these are far bigger than the others (sitesview.js); flat: paint casts
  // no shadow. A terminal's clear squares sit on the middles of the map's buildings it draws itself.
  { name: 'Midway Airfield', x: -10450, z: 11500, load: 3600, drop: 4400, near: 2400, solid: 1800, flat: true, clear: [],
    bare: [-11262, 10712, -9440, 10700, -9440, 11750, -9668, 12262, -11215, 12298, -11290, 10740] },
  { name: 'Midway Terminal', x: -9640, z: 11240, near: 900, clear: [rect(-9838.9, 11297.1, -9836.9, 11299.1), rect(-9605.6, 11088.4, -9603.6, 11090.4), rect(-9632.2, 11193.4, -9630.2, 11195.4), rect(-9620.7, 11482.4, -9618.7, 11484.4), rect(-9622.7, 11536.3, -9620.7, 11538.3), rect(-9495.5, 11206.8, -9493.5, 11208.8), rect(-9522.2, 11179.9, -9520.2, 11181.9), rect(-9490.7, 11210.7, -9488.7, 11212.7), rect(-9527.8, 11170.7, -9525.8, 11172.7), rect(-9540.8, 11150.2, -9538.8, 11152.2), rect(-9551.6, 11169.7, -9549.6, 11171.7), rect(-9586.6, 11185.8, -9584.6, 11187.8), rect(-9493.7, 11318.7, -9491.7, 11320.7), rect(-9611.0, 11638.9, -9609.0, 11640.9), rect(-9462.7, 11091.9, -9460.7, 11093.9), rect(-9448.8, 11176.7, -9446.8, 11178.7), rect(-9428.1, 11252.4, -9426.1, 11254.4)] },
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

// The landmarks of src/landmarks.js, whose boxes stay in the map data (for collision): only no business hangs
// its sign on them. x, z, half sizes.
const HAND = [
  [240.8, -1090.8, 45, 30], [-260.2, 115.8, 19, 19], [-206.1, 88, 19, 19], [129.6, -907.6, 10, 10], // 875 N Michigan, Marina City, Water Tower
  [220.5, 701.5, 14, 14], [582.5, 1466, 25, 25], [1535, -300, 14, 16], // Cloud Gate, Buckingham Fountain, Centennial Wheel
];

/** May no business have a sign at (x, z): a landmark's ground, or one of the landmarks built by hand? */
export const unsigned = (x, z) => cleared(x, z) || HAND.some(([hx, hz, a, b]) => Math.abs(x - hx) <= a && Math.abs(z - hz) <= b);

/** Is (x, z) on a landmark's wider grounds (a campus, a historic district), where nothing has a shop front? */
export const onGrounds = (x, z) => SITES.some((s) => s.grounds && inside(s.grounds, x, z));

/** Is (x, z) on an airfield, where no tree or street furniture stands? Buildings there stay. */
export const treeless = (x, z) => SITES.some((s) => s.bare && inside(s.bare, x, z));

/** Is (x, z) on ground a site has taken over? */
export const cleared = (x, z) => SITES.some((s) => (Array.isArray(s.clear[0]) ? s.clear.some((p) => inside(p, x, z)) : inside(s.clear, x, z)));


/** Is the middle of this ring (flat x, z) on such ground? */
export function clearedRing(ring) {
  let x = 0, z = 0;
  for (let i = 0; i < ring.length; i += 2) { x += ring[i]; z += ring[i + 1]; }
  return cleared(x * 2 / ring.length, z * 2 / ring.length);
}
