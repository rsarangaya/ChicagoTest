// Saves and options in localStorage. Everything read back is checked: storage may be blocked, edited or old.
// No three.js here, so tools/test_save.mjs can run it in node.
export const VERSION = 1;
export const SLOTS = ['auto', '1', '2', '3'];
export const DEFAULT_OPTIONS = { fullscreen: true, ctrlSlide: false, invertY: false, rawMouse: true, voice: true };
const KEY = (id) => `chicago.save.${id}`;
const OPTIONS = 'chicago.options';
const TYPES = ['car', 'boat', 'heli'];
const LIMIT = 60000; // metres: nothing in the city is further from the origin

const num = (v, lo, hi) => typeof v === 'number' && v >= lo && v <= hi; // false for NaN
const str = (v, max) => typeof v === 'string' ? v.slice(0, max) : '';

/** A clean copy of a parsed save, or null. inCity(x, z) says whether a spot exists; a lost spot gives x = null. */
export function validate(raw, inCity = () => true) {
  if (!raw || typeof raw !== 'object' || raw.v !== VERSION || !num(raw.date, 0, 8.64e15)) return null;
  const spot = (o) => o && num(o.x, -LIMIT, LIMIT) && num(o.z, -LIMIT, LIMIT) && inCity(o.x, o.z);
  const height = (v) => num(v, -60, 700) ? v : undefined;
  const yaw = (v) => num(v, -1e4, 1e4) ? v : 0;
  const here = spot(raw);
  const v = raw.vehicle;
  const vehicle = v && TYPES.includes(v.type) && spot(v)
    ? { type: v.type, x: v.x, y: height(v.y), z: v.z, yaw: yaw(v.yaw), color: num(v.color, 0, 0xffffff) ? v.color : undefined,
      kind: v.kind === 1 || v.kind === 2 || v.kind === 3 || v.kind === 4 ? v.kind : 0 } : null; // saves from before kinds: a sedan
  const best = {};
  if (raw.best && typeof raw.best === 'object') {
    for (const [id, t] of Object.entries(raw.best)) if (/^\w{1,20}$/.test(id) && num(t, 0.01, 1e6)) best[id] = t;
  }
  return {
    v: VERSION, date: raw.date, play: num(raw.play, 0, 1e9) ? raw.play : 0, place: str(raw.place, 60) || 'Chicago',
    x: here ? raw.x : null, y: here ? height(raw.y) : undefined, z: here ? raw.z : null, yaw: yaw(raw.yaw),
    vehicle, inVehicle: !!vehicle && here && raw.inVehicle === true && vehicle.type !== 'boat',
    visited: Array.isArray(raw.visited) ? [...new Set(raw.visited.filter((n) => typeof n === 'string' && n.length < 80))].slice(0, 2000) : [],
    best,
  };
}

const local = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };

export class Store {
  constructor(storage = local(), inCity) {
    this.storage = storage;
    this.inCity = inCity;
  }

  /** null when the slot is empty, else { id, data } where data is null for a save that cannot be read. */
  read(id) {
    let text = null;
    try { text = this.storage?.getItem(KEY(id)) ?? null; } catch { return null; }
    if (text === null) return null;
    try { return { id, data: validate(JSON.parse(text), this.inCity) }; } catch { return { id, data: null }; }
  }

  newest() {
    let best = null;
    for (const id of SLOTS) {
      const s = this.read(id);
      if (s?.data && (!best || s.data.date > best.data.date)) best = s;
    }
    return best;
  }

  any() { return SLOTS.some((id) => this.read(id)); }

  write(id, data) {
    try { if (!this.storage) return false; this.storage.setItem(KEY(id), JSON.stringify(data)); return true; } catch { return false; }
  }

  remove(id) {
    try { this.storage?.removeItem(KEY(id)); return true; } catch { return false; }
  }

  options() {
    const o = { ...DEFAULT_OPTIONS };
    try {
      const raw = JSON.parse(this.storage?.getItem(OPTIONS) ?? 'null');
      for (const k of Object.keys(o)) if (typeof raw?.[k] === 'boolean') o[k] = raw[k];
    } catch { /* defaults */ }
    return o;
  }

  setOptions(o) { try { this.storage?.setItem(OPTIONS, JSON.stringify(o)); } catch { /* private mode */ } }

  /** Progress from before there were saves goes into slot 3, so that New Game cannot lose it. */
  migrate(spawn, now = Date.now()) {
    if (SLOTS.some((id) => this.read(id))) return false;
    let visited = [];
    try { visited = JSON.parse(this.storage?.getItem('chicago.visited') ?? '[]'); } catch { /* damaged */ }
    if (!Array.isArray(visited) || !visited.length) return false;
    const data = validate({ v: VERSION, date: now, place: 'Earlier progress', x: spawn.x, z: spawn.z, yaw: spawn.yaw, visited });
    return !!data && this.write('3', data);
  }
}

// ---------------------------------------------------------------- the running game
const spotOf = (v) => ({ type: v.type, x: v.pos.x, y: v.pos.y, z: v.pos.z, yaw: v.yaw, color: typeof v.color === 'number' ? v.color : undefined, kind: v.kind });

// open pavement near (x, z); over water or with nothing loaded, the last safe ground
function pavement(game, x, z, y, riding) {
  const P = game.player;
  // up on a deck stay up there: the last ground stood on, if it is close by and on this level
  if (!riding && y > 2) {
    const last = P.safe;
    if (last && Math.hypot(last.x - x, last.z - z) < 40 && last.y > 2 && Math.abs(last.y - y) < 3) return last;
    const deck = game.col?.floor?.(x, z, y + 0.5);
    if (deck > 2 && y - deck < 3) return { x, y: deck, z };
  }
  const s = P._landingSpot?.(x, z);
  if (s) return s;
  return P.safe && (P.safe.x || P.safe.z) ? P.safe : game.spawn;
}

export function capture(game, now = Date.now()) {
  const P = game.player, veh = game.vehicles;
  const driving = P.mode !== 'foot' ? veh?.current : null;
  const car = driving ?? veh?.lastUsed ?? null;
  const riding = !!(P.riding || P.sitting || game.train?.riding || game.traffic?.buses?.riding);
  const settled = (v) => v.type === 'boat' || v.grounded !== false;
  let vehicle = car ? spotOf(car) : null, inVehicle = false, x, y, z, yaw = P.yaw;
  if (driving && driving.type !== 'boat' && settled(driving)) {
    ({ x, y, z } = driving.pos);
    yaw = driving.yaw;
    inVehicle = true;
  } else if (!driving && P.sitting?.bench) {
    ({ x, y, z } = P.standSpot()); // loads standing beside the seat
  } else if (!driving && !riding && P.grounded && !['swim', 'knocked', 'air'].includes(P.state)) {
    ({ x, y, z } = P.pos);
  } else {
    const from = driving ? driving.pos : P.pos, s = pavement(game, from.x, from.z, from.y, riding);
    ({ x, y, z } = s);
    // a flying helicopter comes back standing where the player does
    if (vehicle && !settled(car)) vehicle = { ...vehicle, x: x + 4, y, z };
  }
  const best = { ...(game.missions?.best ?? {}) };
  return {
    v: VERSION, date: now, play: Math.round(game.playTime ?? 0), place: game.hud?.placeName?.(x, z, y) ?? 'Chicago',
    x, y, z, yaw, vehicle, inVehicle, visited: [...(game.hud?.visited ?? [])], best,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Loads the ground at (x, z) and waits until it can be stood on. */
async function load(city, x, z) {
  let failed = null, done = false;
  Promise.resolve(city?.prefetch?.(x, z)).then(() => { done = true; }, (e) => { failed = e; });
  for (let t = 0; t < 30000; t += 30) {
    await sleep(t ? 30 : 0);
    if (failed) throw failed;
    if (done && (city?.ready?.(x, z) ?? true)) return;
  }
  throw new Error(`the map did not load (${pieces(city, x, z)}${city?.lastError ? `; ${city.lastError}` : ''})`);
}

// how much of what prefetch waits for is there: the full-detail tiles within 200 m
function pieces(city, x, z) {
  let have = 0, want = 0;
  for (let tz = Math.floor((z - 200) / 512); tz * 512 <= z + 200; tz++) {
    for (let tx = Math.floor((x - 200) / 512); tx * 512 <= x + 200; tx++) {
      want++;
      if (city?.tiles?.get(`${tx}_${tz}`)?.lod === 0) have++;
    }
  }
  return `${have} of ${want} pieces at ${Math.round(x)}, ${Math.round(z)}`;
}

/** Puts the run into the state of `data` (validated, or newRun()). Missions and rides end; settings stay. */
export async function restore(game, data) {
  const { player: P, vehicles: veh } = game, spawn = game.spawn;
  const lost = data.x === null;
  const x = lost ? spawn.x : data.x, z = lost ? spawn.z : data.z, yaw = lost ? spawn.yaw : data.yaw;
  await load(game.city, x, z);
  if (game.train) game.train.riding = null;
  const buses = game.traffic?.buses;
  if (buses) buses.riding = buses.near = null;
  game.npc?.close?.();
  game.hud?.reset?.();
  veh?.abandon?.();
  for (const v of [veh?.lastUsed, game.startCar]) if (v) veh.release?.(v);
  game.startCar = null;
  P.reset(x, z, lost ? undefined : data.y, yaw);
  game.missions?.reset?.(P.pos);
  const s = data.vehicle;
  if (veh && s && Math.hypot(s.x - x, s.z - z) < 2400) {
    const v = veh.spawn(s.type, s.x, s.z, s.yaw, s.color, s.kind);
    if (v) {
      v.parked = true;
      // spawn() puts it on the street: a helicopter left on a roof goes back up there
      if (s.y !== undefined && s.type !== 'boat' && Math.abs(s.y - v.pos.y) > 0.3) {
        for (const p of [v.p, v.prev, v.pos]) if (p) p.y = s.y;
        if (v.group) v.group.position.y = s.y;
      }
      if (data.inVehicle) veh.enter(v);
      else if (data.fresh) game.startCar = v;
      else veh.lastUsed = v;
    }
  }
  game.cam?.snap?.(yaw);
  game.playTime = data.play;
  game.hud?.setVisited?.(data.visited);
  for (const [id, t] of Object.entries(data.best ?? {})) {
    const best = game.missions?.best;
    if (!best || best[id] <= t) continue;
    best[id] = t;
    try { globalThis.localStorage?.setItem(`chicago.best.${id}`, t.toFixed(2)); } catch { /* private mode */ }
  }
  return !lost;
}

export function newRun(spawn) {
  return {
    fresh: true, play: 0, x: spawn.x, z: spawn.z, yaw: spawn.yaw, visited: [], best: {}, inVehicle: false,
    // a car to take, on the plaza beside the sidewalk, out of the traffic
    vehicle: { type: 'car', x: 147, z: 57, yaw: spawn.yaw },
  };
}
