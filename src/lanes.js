// The one rule for how many lanes a road has each way. Traffic drives by it and the lane paint (city.worker.js) is laid
// by it, so the dashes lie between the cars. No source the map is built from carries lane counts (Overture has none for
// Chicago, nor do the city's street centre lines), so they follow from the width. Two-way: two lanes each way from
// 12.4 m (4 x 3.1 m). One-way: two from 9 m. Side streets with parked cars have one.
export const parking = (e) => (e.cls === 5 || e.cls === 6) && e.w >= 8;
export const lanesPerWay = (e) => (parking(e) ? 1 : e.w >= (e.oneway ? 9 : 12.4) - 1e-3 ? 2 : 1);
