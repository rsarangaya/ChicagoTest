// The one rule for how many lanes a road has each way. Traffic drives by it and the lane paint (city.worker.js) is laid
// by it, so the dashes lie between the cars. e.lanes is baked into the map from OpenStreetMap (tools/lanes_bake.py): the
// count with the edge's points | the count against them << 4, 0 where nothing is known. Then the width decides: two-way,
// two lanes each way from 12.4 m; one-way, two from 9 m. Side streets with parked cars have one.
export const MOST_LANES = 7;
export const parking = (e) => (e.cls === 5 || e.cls === 6) && e.w >= 8;
export function lanesPerWay(e, back = 0) {
  if (parking(e)) return 1;
  const n = back ? e.lanes >> 4 : e.lanes & 15;
  // as many as fit: 2.7 m a lane at least
  if (n) return Math.max(1, Math.min(n, MOST_LANES, Math.floor(e.w / (e.oneway ? 2.7 : 5.4) + 1e-3)));
  return e.w >= (e.oneway ? 9 : 12.4) - 1e-3 ? 2 : 1;
}
