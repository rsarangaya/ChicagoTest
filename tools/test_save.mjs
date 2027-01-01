// Saves, their checking, and which keys are held back from the browser. node tools/test_save.mjs
import { Store, validate, capture, restore, newRun, VERSION } from '../src/save.js';

let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`); };

const memory = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, map: m };
};
const good = { v: VERSION, date: 1000, play: 90, place: 'Navy Pier', x: 100, y: 0.1, z: 50, yaw: 1, vehicle: { type: 'car', x: 110, y: 0, z: 50, yaw: 2 }, inVehicle: true, visited: ['Navy Pier'], money: 75 };
const inCity = (x, z) => Math.abs(x) < 5000 && Math.abs(z) < 5000;

{
  const d = validate(good, inCity);
  check('a good save reads back', d.x === 100 && d.vehicle.type === 'car' && d.inVehicle && d.visited[0] === 'Navy Pier' && d.money === 75);
  check('old or unknown version refused', validate({ ...good, v: 0 }) === null && validate({ ...good, v: 2 }) === null);
  check('junk refused', [null, 5, 'x', [], {}, { v: 1 }].every((r) => validate(r) === null));
  const nan = validate({ ...good, x: NaN, yaw: 'north', play: -4, y: 1e9 }, inCity);
  check('NaN and wrong types fall back', nan.x === null && nan.yaw === 0 && nan.play === 0 && !nan.inVehicle);
  const far = validate({ ...good, x: 9000, vehicle: { type: 'car', x: 9000, z: 0 } }, inCity);
  check('out of the city: no spot, no vehicle', far.x === null && far.vehicle === null);
  check('unknown vehicle dropped', validate({ ...good, vehicle: { type: 'tank', x: 0, z: 0 } }).vehicle === null);
  check('bad lists and money cleaned', (() => { const r = validate({ ...good, visited: [1, 'a', 'a', null], money: -5 }); return r.visited.join() === 'a' && r.money === 20; })());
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
  check('options are checked', (() => { const o = new Store(memory({ 'chicago.options': '{"fullscreen":false,"ctrlSlide":"yes"}' })).options(); return !o.fullscreen && o.ctrlSlide === false && !o.invertY && o.rawMouse === true; })());
check('announcements are on unless turned off', new Store(memory({})).options().voice === true && new Store(memory({ 'chicago.options': '{"voice":false}' })).options().voice === false);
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
    money: 50,
    hud: { visited: new Set(['Uptown']), placeName: () => 'Uptown', reset() {}, setVisited(v) { this.visited = new Set(v); } },
  };
  return { game, player, vehicles, calls };
}
const roundTrip = (game) => validate(JSON.parse(JSON.stringify(capture(game, 123))));
{
  const { game, player, vehicles } = mock();
  let d = roundTrip(game);
  check('on foot: where you stand', d.x === 10 && d.z === 20 && d.yaw === 0.5 && d.vehicle === null && d.play === 61 && d.place === 'Uptown' && d.visited[0] === 'Uptown' && d.money === 50);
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
  check('load: rides end', ok && !game.train.riding && !game.traffic.buses.riding);
  check('load: place, car, progress', calls.find((c) => c[0] === 'reset')[1] === 100 && vehicles.current?.pos.x === 110 && !vehicles.list.includes(old) && game.playTime === 90 && game.hud.visited.has('Navy Pier'));
  check('load brings the money back', game.money === 75);
  const found = await restore(game, validate({ ...good, x: NaN }));
  check('a lost spot goes to the start', !found && calls.filter((c) => c[0] === 'reset').at(-1)[1] === 141.9);
  await restore(game, newRun(game.spawn));
  check('new game: start spot, parked car, progress and money cleared', game.playTime === 0 && !vehicles.current && game.startCar?.pos.x === 147 && game.hud.visited.size === 0 && game.money === 20);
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
  const handlers = globalThis.handlers = {};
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
  const sum = (steps) => { input.mx = input.my = 0; input.prevX = input.prevY = 0; for (const [x, y] of steps) input.mouse(x, y); return input.mx; };
  check('a fast sweep is kept, both ways', sum([[200, 0], [700, 0], [900, 0]]) === 1800 && sum([[-200, 0], [-700, 0], [-900, 0]]) === -1800);
  check('a lone false jump is dropped', sum([[900, 0], [5, 0]]) === 5 && sum([[-80, 0], [700, 0], [-80, 0]]) === -160);
  game.input = input;
  const now = performance.now.bind(performance);
  let t = 100000;
  performance.now = () => t;
  let calls = 0, refuse = null, raw = true;
  canvas.requestPointerLock = async (o) => {
    if (o) { if (!raw) throw Object.assign(new Error('no raw'), { name: 'NotSupportedError' }); return; }
    calls++; if (refuse) throw Object.assign(new Error('too soon'), { name: refuse }); document.pointerLockElement = canvas;
  };
  document.documentElement.style = {};
  input.rawMouse = true; input.enteredAt = -1e9; input.fullscreenWanted = false;
  const settle = async () => { await null; await null; await null; };
  const event = (type, e) => { for (const fn of handlers[type] ?? []) fn({ code: '', button: 0, repeat: false, target: null, buttons: 0, preventDefault() {}, ...e }); };

  // ---- a missing lock is taken back without a word
  refuse = 'NotAllowedError';
  input.keep(); await settle();
  check('in play with no lock it asks, and hides the cursor', calls === 1 && !game.paused && document.documentElement.style.cursor === 'none');
  check('and keeps the refusal for F3', /NotAllowedError/.test(input.status()), input.status());
  input.keep(); await settle();
  check('not every frame', calls === 1);
  t += 1500; input.keep(); await settle();
  check('but again after a while', calls === 2);
  event('keydown', { code: 'Escape' }); await settle();
  check('not on Escape', calls === 2);
  event('keydown', { code: 'KeyW' }); await settle();
  check('at once on any key', calls === 3);
  refuse = null;
  event('mousedown', {}); await settle();
  check('or mouse button', calls === 4 && input.held());
  t += 5000; input.keep(); event('keydown', { code: 'KeyA' });
  check('nothing to do while it is held', calls === 4);
  check('F3 line says so', /^mouse locked, raw, input mouse, lock error .*, build \w+/.test(input.status()), input.status());
  game.paused = true; document.pointerLockElement = null; t += 5000; input.keep(); event('keydown', { code: 'KeyA' });
  check('menus leave the mouse free', calls === 4 && document.documentElement.style.cursor === '');
  game.paused = false; input.clear();

  // ---- no raw input here: the lock from that click stands
  game.paused = false; raw = false; input.rawMouse = true; input.heldRaw = false; calls = 0;
  input.lock(); await settle();
  check('raw input refused: still locked, plain', input.held() && calls === 1 && !input.rawMouse && !input.heldRaw);
  raw = true; input.rawMouse = true; input.upgrade(); await settle();
  check('raw input added to a held lock', input.heldRaw);

  // ---- until then the view turns while the cursor rests at an edge
  globalThis.innerWidth = 1000; globalThis.innerHeight = 800;
  document.pointerLockElement = null;
  const rest = (x, y) => { input.mx = input.my = 0; input.cursorX = x; input.cursorY = y; for (let i = 0; i < 100; i++) input.update(0.05); return [input.mx, input.my]; };
  check('resting at either edge keeps turning', rest(999, 400)[0] > 3000 && rest(0, 400)[0] < -3000 && rest(500, 799)[1] > 1000);
  check('and the middle does not', rest(500, 400)[0] === 0 && rest(500, 400)[1] === 0);
  document.pointerLockElement = canvas;
  check('nor anywhere with the lock', rest(999, 400)[0] === 0);
  document.pointerLockElement = null; input.cursorX = input.cursorY = -1; input.mx = input.my = 0;
  event('mousemove', { movementX: 40, movementY: 0, clientX: 300, clientY: 300 });
  check('a free cursor still looks around', input.mx === 40);

  // ---- a gamepad that drifts, or has a button stuck down
  const pad = { mapping: 'standard', axes: [0.3, 0, 0, 0.35], buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })) };
  navigator.getGamepads = () => [pad];
  input.clear();
  for (let i = 0; i < 100; i++) input.update(0.016);
  check('a drifting stick is not a gamepad in use, and turns nothing', !input.padLast && input.mx === 0 && input.my === 0 && input.moveX === 0);
  pad.buttons[2] = { pressed: true, value: 1 }; pad.axes = [0, 0, 1, 0];
  input.update(0.016);
  check('a press and a full push are', input.padLast && input.mx > 0);
  event('mousemove', { movementX: 3, movementY: 0, clientX: 500, clientY: 400 }); input.endFrame();
  for (let i = 0; i < 100; i++) input.update(0.016);
  check('the mouse takes over, from a stuck button and stick too', !input.padLast && input.mx === 0 && !input.padHeld.size);
  navigator.getGamepads = () => [];

  // ---- raw input gone dead: back to plain
  input.rawMouse = true; input.heldRaw = true; calls = 0;
  for (let i = 0; i < 59; i++) input.watchRaw(0, 0);
  input.watchRaw(1, 0);
  check('a still moment is not', input.heldRaw && !calls);
  for (let i = 0; i < 60; i++) input.watchRaw(0, 0);
  check('sixty moves of nothing are', !input.heldRaw && !input.rawMouse && calls === 1);
  performance.now = now;
}
// ---------------------------------------------------------------- what the game asks of the screen is there
{
  const { readdirSync, readFileSync } = await import('node:fs');
  const { Hud } = await import('../src/hud.js');
  const src = new URL('../src/', import.meta.url), asked = new Set(['reset']);
  for (const f of readdirSync(src)) if (f.endsWith('.js')) for (const m of readFileSync(new URL(f, src), 'utf8').matchAll(/\bhud\??\.([a-zA-Z_]+)(?:\?\.)?\(/g)) asked.add(m[1]);
  for (const m of readFileSync(new URL('hud.js', src), 'utf8').matchAll(/\bthis\.([a-zA-Z_]+)\(/g)) asked.add(m[1]);
  const missing = [...asked].filter((n) => typeof Hud.prototype[n] !== 'function');
  check('the screen has everything that is called on it', !missing.length, missing.join(' '));
  // New Game and Load Game start by clearing it
  const hud = Object.assign(Object.create(Hud.prototype), { toasts: [], el: { talk: {} }, cache: new Map(), _open() {} });
  let cleared = true;
  try { hud.reset(); } catch (err) { cleared = err.message; }
  check('and it can be cleared for a new game', cleared === true, cleared === true ? '' : cleared);
}

// ---------------------------------------------------------------- the credits page
{
  const { Menu } = await import('../src/menu.js');
  const node = (tag) => ({ tag, kids: [], append(...k) { this.kids.push(...k); }, addEventListener() {} });
  document.createElement = node;
  const menu = Object.assign(Object.create(Menu.prototype), { title: {}, game: {}, store: { newest: () => null, any: () => false }, _go: (name) => name });
  const ids = (list) => list.filter(Boolean).map((b) => b.id);
  check('Credits is in the start and pause menus', ids(menu._start()).includes('menu-credits') && ids(menu._pause()).includes('menu-credits'));
  const links = [], words = (e) => typeof e === 'string' ? e : (e.tag === 'a' && links.push(e), e.textContent ?? e.kids.map(words).join(''));
  const page = menu._credits(), all = page.map(words).join('\n');
  check('it names the map and places sources', /OpenStreetMap contributors \(ODbL\), Overture Maps Foundation/.test(all) && /Foursquare Labs/.test(all) && /Not affiliated with or endorsed by the CTA/.test(all));
  check('with the City of Chicago terms', all.includes('This site provides applications using data that has been modified for use from its original source, www.cityofchicago.org,') && all.includes("being used at one's own risk."));
  check('links open in a new tab, the places licences among them', links.length === 3 && links.every((a) => a.target === '_blank') && links.some((a) => a.href === 'city/PLACES-LICENSE.txt'));
}
// ---------------------------------------------------------------- which graphics card
{
  const { isWeakGpu, cleanGpu, launchCommand } = await import('../src/gpu.js');
  const angle = (v, r) => `ANGLE (${v}, ${r} Direct3D11 vs_5_0 ps_5_0, D3D11)`;
  const weak = [angle('Intel', 'Intel(R) UHD Graphics (0x00009A60)'), angle('Intel', 'Intel(R) Iris(R) Xe Graphics (0x000046A6)'),
    angle('AMD', 'AMD Radeon(TM) Graphics (0x00001638)'), 'intel gen-12lp', 'intel xe-lpg'];
  const strong = [angle('NVIDIA', 'NVIDIA RTX A3000 Laptop GPU (0x000024B6)'), 'nvidia ampere', 'Intel(R) Arc(TM) A770 Graphics', angle('Intel', 'Intel(R) Arc(TM) Graphics')];
  check('built-in chips are flagged', weak.every((n) => isWeakGpu(n)));
  check('cards and Arc are not', strong.every((n) => !isWeakGpu(n)));
  check('names are cleaned', cleanGpu(strong[0]) === 'NVIDIA RTX A3000' && cleanGpu(weak[0]) === 'Intel UHD Graphics'
    && cleanGpu(weak[1]) === 'Intel Iris Xe Graphics' && cleanGpu('nvidia ampere') === 'NVIDIA ampere');
  const win = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36';
  check('the start command, for Chrome and Edge on Windows only', launchCommand(win, 'https://a.example', '/g/') === 'chrome --force_high_performance_gpu --user-data-dir=%LOCALAPPDATA%\\ChicagoGame --app=https://a.example/g/'
    && launchCommand(`${win} Edg/140.0`, 'https://a.example', '/g/').startsWith('msedge ') && launchCommand('Mozilla/5.0 (Macintosh) Chrome/140.0', 'https://a.example', '/') === null);
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
