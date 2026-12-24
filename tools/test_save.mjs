// Saves, their checking, and which keys are held back from the browser. node tools/test_save.mjs
import { Store, validate, capture, restore, newRun, VERSION } from '../src/save.js';

let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`); };

const memory = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, map: m };
};
const good = { v: VERSION, date: 1000, play: 90, place: 'Navy Pier', x: 100, y: 0.1, z: 50, yaw: 1, vehicle: { type: 'car', x: 110, y: 0, z: 50, yaw: 2 }, inVehicle: true, visited: ['Navy Pier'], best: { plaza: 40 } };
const inCity = (x, z) => Math.abs(x) < 5000 && Math.abs(z) < 5000;

{
  const d = validate(good, inCity);
  check('a good save reads back', d.x === 100 && d.vehicle.type === 'car' && d.inVehicle && d.visited[0] === 'Navy Pier' && d.best.plaza === 40);
  check('old or unknown version refused', validate({ ...good, v: 0 }) === null && validate({ ...good, v: 2 }) === null);
  check('junk refused', [null, 5, 'x', [], {}, { v: 1 }].every((r) => validate(r) === null));
  const nan = validate({ ...good, x: NaN, yaw: 'north', play: -4, y: 1e9 }, inCity);
  check('NaN and wrong types fall back', nan.x === null && nan.yaw === 0 && nan.play === 0 && !nan.inVehicle);
  const far = validate({ ...good, x: 9000, vehicle: { type: 'car', x: 9000, z: 0 } }, inCity);
  check('out of the city: no spot, no vehicle', far.x === null && far.vehicle === null);
  check('unknown vehicle dropped', validate({ ...good, vehicle: { type: 'tank', x: 0, z: 0 } }).vehicle === null);
  check('bad lists and times cleaned', (() => { const r = validate({ ...good, visited: [1, 'a', 'a', null], best: { plaza: -1, 'a b': 3, fare: 'x', river: 12 } }); return r.visited.join() === 'a' && Object.keys(r.best).join() === 'river'; })());
}
{
  const s = memory({ 'chicago.save.1': '{not json', 'chicago.save.2': JSON.stringify(good), 'chicago.save.auto': JSON.stringify({ ...good, date: 2000 }) });
  const store = new Store(s, inCity);
  check('corrupt slot is listed as damaged', store.read('1').data === null && store.read('3') === null);
  check('newest wins', store.newest().id === 'auto');
  store.remove('auto');
  check('delete', store.read('auto') === null && store.newest().id === '2');
  const blocked = new Store({ getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); }, removeItem() { throw new Error('no'); } });
  check('blocked storage never throws', blocked.newest() === null && !blocked.any() && blocked.write('1', good) === false && blocked.remove('1') === false && blocked.options().fullscreen === true);
  blocked.setOptions({});
  check('no storage at all', new Store(null).write('1', good) === false && new Store(null).newest() === null);
  check('options are checked', (() => { const o = new Store(memory({ 'chicago.options': '{"fullscreen":false,"ctrlSlide":"yes"}' })).options(); return !o.fullscreen && o.ctrlSlide === false && !o.invertY; })());
}
{
  const s = memory({ 'chicago.visited': '["Uptown","Pullman"]', 'chicago.best.plaza': '33.00' });
  const store = new Store(s);
  check('earlier progress moves into slot 3', store.migrate({ x: 1, z: 2, yaw: 0 }, 5) && store.read('3').data.visited.length === 2 && s.map.get('chicago.best.plaza') === '33.00');
  check('only once', !store.migrate({ x: 1, z: 2, yaw: 0 }, 6));
}

// ---------------------------------------------------------------- capture and restore against a mock game
const vec = (x = 0, y = 0, z = 0) => ({ x, y, z });
function mock() {
  const calls = [];
  const player = {
    mode: 'foot', state: 'ground', grounded: true, pos: vec(10, 0.1, 20), yaw: 0.5, safe: vec(3, 0.1, 4), riding: false, sitting: null,
    _landingSpot: (x, z) => ({ x: x + 1, y: 0.12, z: z + 1 }),
    reset(x, z, y, yaw) { calls.push(['reset', x, z, y, yaw]); this.mode = 'foot'; this.pos = vec(x, y ?? 0, z); },
  };
  const vehicles = {
    current: null, lastUsed: null, list: [],
    spawn(type, x, z, yaw, color) { const v = { type, color, yaw, pos: vec(x, 0, z), p: vec(x, 0, z), prev: vec(x, 0, z), grounded: true }; this.list.push(v); return v; },
    enter(v) { this.current = this.lastUsed = v; player.mode = v.type; },
    abandon() { this.current = null; },
    release(v) { this.list = this.list.filter((q) => q !== v); if (this.lastUsed === v) this.lastUsed = null; },
  };
  const game = {
    spawn: { x: 141.9, z: 42, yaw: -0.18 }, player, vehicles, playTime: 61.4,
    city: { prefetch: () => Promise.resolve(), ready: () => true },
    train: { riding: null }, traffic: { buses: { riding: null, near: null } },
    missions: { best: { plaza: 50 }, reset: () => calls.push(['missions']) },
    hud: { visited: new Set(['Uptown']), placeName: () => 'Uptown', reset() {}, setVisited(v) { this.visited = new Set(v); } },
  };
  return { game, player, vehicles, calls };
}
const roundTrip = (game) => validate(JSON.parse(JSON.stringify(capture(game, 123))));
{
  const { game, player, vehicles } = mock();
  let d = roundTrip(game);
  check('on foot: where you stand', d.x === 10 && d.z === 20 && d.yaw === 0.5 && d.vehicle === null && d.play === 61 && d.place === 'Uptown' && d.visited[0] === 'Uptown' && d.best.plaza === 50);
  for (const [what, set] of [['swimming', { state: 'swim', grounded: false }], ['in the air', { state: 'air', grounded: false }], ['on a train', { riding: true }], ['seated', { sitting: {} }]]) {
    const m = mock();
    Object.assign(m.player, set);
    d = roundTrip(m.game);
    check(`${what}: nearest pavement`, d.x === 11 && d.z === 21);
  }
  const car = vehicles.spawn('car', 200, 300, 1.2, 0xff0000);
  vehicles.lastUsed = car;
  d = roundTrip(game);
  check('the car you left is remembered', d.vehicle.x === 200 && d.vehicle.color === 0xff0000 && !d.inVehicle && d.x === 10);
  vehicles.enter(car);
  d = roundTrip(game);
  check('driving: in the car', d.inVehicle && d.x === 200 && d.yaw === 1.2);
  const boat = vehicles.spawn('boat', 400, 0, 0);
  vehicles.abandon(); vehicles.enter(boat);
  d = roundTrip(game);
  check('in a boat: ashore, boat where it floats', !d.inVehicle && d.x === 401 && d.vehicle.type === 'boat' && d.vehicle.x === 400);
  const heli = vehicles.spawn('heli', 500, 0, 0);
  vehicles.abandon(); vehicles.enter(heli);
  heli.grounded = false; heli.pos.y = 120;
  d = roundTrip(game);
  check('flying: on the pavement with the helicopter beside', !d.inVehicle && d.x === 501 && d.y === 0.12 && d.vehicle.y === 0.12 && d.vehicle.type === 'heli');
  player._landingSpot = () => null;
  d = roundTrip(game);
  check('nothing to land on: last safe ground', d.x === 3 && d.z === 4);
}
{
  const { game, vehicles, calls } = mock();
  const old = vehicles.spawn('car', 0, 0, 0);
  vehicles.enter(old);
  game.train.riding = {}; game.traffic.buses.riding = {};
  const ok = await restore(game, validate(good));
  check('load: rides and missions end', ok && !game.train.riding && !game.traffic.buses.riding && calls.some((c) => c[0] === 'missions'));
  check('load: place, car, progress', calls.find((c) => c[0] === 'reset')[1] === 100 && vehicles.current?.pos.x === 110 && !vehicles.list.includes(old) && game.playTime === 90 && game.hud.visited.has('Navy Pier'));
  check('load keeps the better time', game.missions.best.plaza === 40);
  await restore(game, validate({ ...good, best: { plaza: 99 } }));
  check('never a worse one', game.missions.best.plaza === 40);
  const found = await restore(game, validate({ ...good, x: NaN }));
  check('a lost spot goes to the start', !found && calls.filter((c) => c[0] === 'reset').at(-1)[1] === 141.9);
  await restore(game, newRun(game.spawn));
  check('new game: start spot, parked car, progress cleared, best kept', game.playTime === 0 && !vehicles.current && game.startCar?.pos.x === 147 && game.hud.visited.size === 0 && game.missions.best.plaza === 40);
  game.city.prefetch = () => Promise.reject(new Error('offline'));
  check('a map that will not load is an error, not a move', await restore(game, validate(good)).then(() => false, () => true));
}

// ---------------------------------------------------------------- saving while seated
{
  const game = mock(), P = game.player;
  P.sitting = { bench: true }; P.state = 'sit'; P.standSpot = () => ({ x: 10.6, y: 0.12, z: 20 });
  const d = roundTrip(game);
  check('seated on a bench: loads standing beside it', d.x === 10.6 && d.z === 20 && d.y === 0.12);
  P.sitting = { car: {}, pos: vec(10, 7.6, 20) };
  const e = roundTrip(game);
  check('seated on a train: loads on the pavement', e.x === 11 && e.z === 21);
}

// ---------------------------------------------------------------- keys held back from the browser
{
  const handlers = {};
  const on = (type, fn) => (handlers[type] ??= []).push(fn);
  globalThis.window = globalThis;
  globalThis.addEventListener = on;
  globalThis.document = { addEventListener: on, fullscreenElement: {}, pointerLockElement: null };
  let locks = 0, unlocks = 0;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { keyboard: { lock: async (...a) => { locks += 1 + a.length * 100; }, unlock: () => { unlocks++; } } } });
  const { Input } = await import('../src/input.js');
  const game = { paused: true, running: false };
  const input = new Input(game);
  const press = (code, mods = {}) => {
    let held = false;
    const e = { code, repeat: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods, preventDefault: () => { held = true; } };
    for (const fn of handlers.keydown) fn(e);
    for (const fn of handlers.keyup) fn({ ...e, preventDefault() {} });
    return held;
  };
  const combos = [...'BSPFGDRHJUOWTN'].map((k) => ['Key' + k, { ctrlKey: true }]).concat([['Equal', { ctrlKey: true }], ['Minus', { ctrlKey: true }], ['Digit0', { ctrlKey: true }], ['KeyS', { metaKey: true }], ['ArrowLeft', { altKey: true }], ['Tab'], ['Backspace'], ['F1'], ['F3'], ['F5'], ['F6'], ['F7']]);
  check('menus leave every shortcut alone', combos.every(([c, m]) => !press(c, m)));
  game.paused = false; game.running = true;
  check('play holds them all back', combos.every(([c, m]) => press(c, m)));
  check('F11, F12 and Ctrl+Shift+I stay', !press('F11') && !press('F12') && !press('KeyI', { ctrlKey: true, shiftKey: true }) && !press('KeyW'));
  await input.lockKeys();
  check('every key locked, Escape included', locks === 1 && input.kbLocked);
  input.keys.add('ControlLeft');
  const off = input.down('ControlLeft');
  input.ctrlSlide = true;
  const on2 = input.down('ControlLeft');
  input.release();
  input.keys.add('ControlLeft');
  check('Ctrl slides only when asked for and locked', !off && on2 && !input.down('ControlLeft') && unlocks > 0 && !input.kbLocked);
}
/* ---- the mouse: never play on with a cursor that stops at the screen edge */
{
  const { Input } = await import('../src/input.js');
  const { Menu } = await import('../src/menu.js');
  const order = [];
  const canvas = { addEventListener() {}, requestPointerLock: async () => { order.push('pointer'); } };
  document.fullscreenElement = null;
  document.documentElement = { requestFullscreen: async () => { order.push('fullscreen'); } };
  const game = { paused: false, running: true };
  const input = new Input(game);
  input.canvas = canvas;
  await input.engage();
  check('the pointer is asked for while the click still counts, before fullscreen', order[0] === 'pointer' && order.includes('fullscreen'), order.join());
  input.enteredAt = -1e9;
  check('a free cursor in play needs the lock', input.needsLock());
  document.pointerLockElement = canvas;
  check('a captured one does not', !input.needsLock());
  document.pointerLockElement = null;
  const sum = (steps) => { input.mx = input.my = 0; input.prevX = input.prevY = 0; for (const [x, y] of steps) input.mouse(x, y); return input.mx; };
  check('a fast sweep is kept, both ways', sum([[200, 0], [700, 0], [900, 0]]) === 1800 && sum([[-200, 0], [-700, 0], [-900, 0]]) === -1800);
  check('a lone false jump is dropped', sum([[900, 0], [5, 0]]) === 5 && sum([[-80, 0], [700, 0], [-80, 0]]) === -160);
  let asked = 0;
  const menu = Object.assign(Object.create(Menu.prototype), { game, needLock: true, _pad() {}, askClick() { asked++; } });
  game.input = input;
  const now = performance.now.bind(performance);
  let t = 0;
  performance.now = () => t;
  input.enteredAt = -1e9;
  const tick = (n) => { for (let i = 0; i < n; i++) { t += 100; menu.tick(0.05, null); } };
  tick(4);
  check('a moment to be granted it', asked === 0);
  tick(4);
  check('then "click to continue"', asked === 1, `${asked}`);
  asked = 0; input.padLast = true; tick(20);
  check('not while on a gamepad', asked === 0);
  input.padLast = false; input.noLock = true; tick(20);
  check('nor where the page can never have the mouse', asked === 0);
  input.noLock = false; document.pointerLockElement = canvas; tick(20);
  check('nor with the pointer held', asked === 0);
  performance.now = now;
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
