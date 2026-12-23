import * as THREE from 'three/webgpu';
import { createRenderer, gpuNote } from './gpu.js';
import { createMaterials, createEnvironment, FarShadow, uTime } from './materials.js';
import { City } from './city.js';
import { Collision } from './collision.js';

const SPAWN = { x: 120, z: 60 };
const params = new URLSearchParams(location.search);
// ?view=x,y,z,heading,pitch (degrees; heading 0 = north, 90 = east) is a free camera without any game systems
const view = params.has('view') ? params.get('view').split(',').map(Number) : null;

const t0 = performance.now();
const timings = {};
const $ = (id) => document.getElementById(id);
const progress = (v, text) => {
  $('bar').style.width = `${Math.round(v * 100)}%`;
  if (text) $('loadtext').textContent = text;
};
const fail = (message) => {
  console.error(message);
  $('loadtext').textContent = String(message).split('\n')[0];
};

// start the download at once, in parallel with the renderer
const worker = new Worker(new URL('./city.worker.js', import.meta.url), { type: 'module' });
const queue = [];
let receive = (msg) => queue.push(msg);
worker.onmessage = (e) => receive(e.data);
worker.onerror = (e) => fail(e.message || 'worker failed');
const start = view ? { x: view[0] || 0, z: view[2] || 0 } : SPAWN;
worker.postMessage({ url: new URL('city.bin', document.baseURI).href, x: start.x, z: start.z });

// optional modules of the other owners; view mode works without them
const modules = import.meta.glob(['./input.js', './camera.js', './player.js', './vehicles.js', './traffic.js', './people.js',
  './train.js', './missions.js', './hud.js', './audio.js', './landmarks.js']);
const load = (name) => {
  const f = modules[`./${name}.js`];
  if (!f) { console.warn(`module ${name}.js is missing`); return Promise.resolve({}); }
  return f().catch((err) => { console.error(`module ${name}.js failed to load`, err); return {}; });
};

async function main() {
  const made = await createRenderer($('game'));
  const { renderer, canvas, backend, gpu } = made;
  timings.renderer = performance.now() - t0;
  renderer.shadowMap.enabled = true;

  const baseRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  let scale = 1;
  renderer.setPixelRatio(baseRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.4, 14000);
  camera.position.set(start.x, 8, start.z + 20);
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  const farShadow = new FarShadow();
  const materials = createMaterials(farShadow);
  const env = createEnvironment(scene, farShadow);
  const water = new THREE.Mesh(new THREE.PlaneGeometry(36000, 36000).rotateX(-Math.PI / 2), materials.water);
  water.position.y = -5;
  scene.add(water);

  const game = {
    scene, camera, renderer, city: null, col: new Collision(), input: null, cam: null, player: null, vehicles: null,
    traffic: null, people: null, train: null, missions: null, hud: null, audio: null, time: 0, dt: 0, paused: false,
  };
  game.city = new City(game, materials, farShadow);
  window.__game = game;

  // ---------- city streaming ----------
  let tileCount = 0;
  let ready;
  const nearReady = new Promise((r) => { ready = r; });
  receive = (msg) => {
    if (msg.type === 'progress') {
      if (!tileCount) progress(0.05 + 0.6 * (msg.total ? Math.min(1, msg.loaded / msg.total) : 0.5), 'Downloading the map');
    } else if (msg.type === 'meta') {
      Object.assign(timings, { fetch: msg.timing.fetch, decode: msg.timing.decode, bytes: msg.timing.bytes });
      game.city.init(msg);
      progress(0.7, 'Building the streets');
    } else if (msg.type === 'tile') {
      game.city.addTile(msg);
      tileCount++;
      if (tileCount <= 4) progress(0.7 + tileCount * 0.04, 'Building the streets');
      if (tileCount === 4) { timings.nearTiles = performance.now() - t0; ready(); }
    } else if (msg.type === 'far') {
      game.city.addFar(msg.mesh);
    } else if (msg.type === 'done') {
      timings.allTiles = performance.now() - t0;
      timings.meshing = msg.mesh;
      farShadow.dirty = true;
      farShadow.last = -1e9;
      worker.terminate();
      ready();
    } else if (msg.type === 'error') fail(msg.message);
  };
  queue.splice(0).forEach(receive);
  await nearReady;

  const landmarks = await load('landmarks');
  if (landmarks.addLandmarks) {
    const before = new Set(scene.children);
    try {
      landmarks.addLandmarks(scene);
      for (const child of scene.children) {
        if (before.has(child)) continue;
        child.updateMatrixWorld(true);
        child.traverse((o) => { if (o.isMesh && !o.isInstancedMesh && o.castShadow) farShadow.addCaster(o.geometry, o.matrixWorld); });
      }
    } catch (err) { console.error('addLandmarks failed', err); }
  }

  // ---------- game systems or free camera ----------
  const systems = [];
  let freeCamera = null;
  if (view) freeCamera = makeFreeCamera(camera, canvas, view);
  else {
    const list = [['input', 'input', 'Input'], ['player', 'player', 'Player'], ['vehicles', 'vehicles', 'Vehicles'],
      ['traffic', 'traffic', 'Traffic'], ['people', 'people', 'People'], ['train', 'train', 'Train'],
      ['missions', 'missions', 'Missions'], ['cam', 'camera', 'CameraRig'], ['hud', 'hud', 'Hud'], ['audio', 'audio', 'Audio']];
    const loaded = await Promise.all(list.map(([, file]) => load(file)));
    list.forEach(([key, file, name], i) => {
      const Ctor = loaded[i][name];
      if (!Ctor) return;
      try {
        game[key] = new Ctor(game);
        systems.push({ key, system: game[key] });
      } catch (err) { console.error(`${file}.js: new ${name} failed`, err); }
    });
    const spot = findSpawn(game.col, game.city.posts);
    if (game.player?.teleport) game.player.teleport(spot.x, spot.z);
    else {
      console.warn('no player module, using the free camera');
      freeCamera = makeFreeCamera(camera, canvas, [spot.x, 2, spot.z, 300, 5]);
    }
  }

  // ---------- pause ----------
  const pauseEl = $('pause');
  const setPaused = (on) => {
    if (view || game.paused === on) return;
    game.paused = on;
    pauseEl.hidden = !on;
  };
  const lock = () => {
    if (game.input?.lock) game.input.lock();
    else canvas.requestPointerLock?.()?.catch?.(() => {});
  };
  let wasLocked = false;
  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === canvas;
    if (wasLocked && !locked) setPaused(true);
    wasLocked = locked;
  });
  window.addEventListener('blur', () => setPaused(true));
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') setPaused(!game.paused);
    else if (e.code === 'F3') { e.preventDefault(); $('stats').hidden = !$('stats').hidden; }
  });
  pauseEl.addEventListener('click', () => { setPaused(false); lock(); });
  // gamepad Start, polled here because input is not updated while paused
  let startHeld = false;
  const pollStart = () => {
    const pads = navigator.getGamepads?.();
    let down = false;
    for (let i = 0; pads && i < pads.length; i++) if (pads[i]?.buttons[9]?.pressed) down = true;
    if (down && !startHeld) setPaused(!game.paused);
    startHeld = down;
  };
  if (!view) {
    gpuNote(gpu, pauseEl.querySelector('.panel'));
    // the start screen is the pause screen with another title
    game.paused = true;
    $('pause-title').textContent = 'Chicago';
    $('pause-hint').textContent = 'Click to play';
    pauseEl.hidden = false;
    pauseEl.addEventListener('click', () => {
      $('pause-title').textContent = 'Paused';
      $('pause-hint').textContent = 'Click to resume';
    }, { once: true });
  }

  // ---------- warm up: compile shaders before the bar is gone ----------
  const focus = new THREE.Vector3();
  const getFocus = () => (freeCamera ? freeCamera.focus : game.player?.focus || focus.copy(camera.position).setY(0));
  const runSystems = (dt) => {
    for (let i = 0; i < systems.length; i++) {
      const s = systems[i];
      if (!s.system.update) continue;
      try { s.system.update(dt); } catch (err) {
        if (!s.failed) console.error(`${s.key}.update failed`, err);
        s.failed = true;
      }
    }
  };
  progress(0.9, 'Preparing graphics');
  runSystems(0); // lets the camera rig take its place
  env.setFocus(getFocus());
  game.city.update();
  const tc = performance.now();
  await renderer.compileAsync(scene, camera);
  timings.compileAsync = performance.now() - tc;
  farShadow.update(renderer, performance.now(), true);
  timings.farShadow = performance.now() - tc - timings.compileAsync;
  renderer.render(scene, camera);
  timings.compile = performance.now() - tc;
  timings.playable = performance.now() - t0;
  progress(1, 'Ready');
  $('loading').remove();

  const warm = makeWarmup(renderer, scene, camera);

  // ---------- loop ----------
  const statsEl = $('stats');
  let last = performance.now(), acc = 0, frames = 0, cpu = 0, goodFor = 0, windows = 0;
  const stats = { fps: 0, ms: 0, cpuMs: 0, drawCalls: 0, triangles: 0, backend, gpu, timings, scale: 1 };
  game.stats = stats;
  let ratio = 0; // pending resolution change, applied before drawing so the canvas is never shown empty
  renderer.setAnimationLoop(() => {
    if (ratio) { renderer.setPixelRatio(ratio); ratio = 0; }
    pollStart();
    const now = performance.now();
    const raw = (now - last) / 1000;
    last = now;
    const dt = Math.min(0.05, raw);
    game.dt = game.paused ? 0 : dt;
    if (!game.paused) {
      game.time += dt;
      runSystems(dt);
    }
    if (freeCamera) freeCamera.update(dt);
    uTime.value = game.time;
    game.city.update();
    env.setFocus(getFocus());
    farShadow.update(renderer, now, false);
    renderer.render(scene, camera);
    warm(now);
    game.input?.endFrame?.();

    cpu += performance.now() - now;
    acc += raw;
    frames++;
    if (acc < 1) return;
    stats.fps = frames / acc;
    stats.ms = acc / frames * 1000;
    stats.cpuMs = cpu / frames;
    stats.drawCalls = renderer.info.render.drawCalls;
    stats.triangles = renderer.info.render.triangles;
    // lower the resolution while slow, raise it again after a calm stretch
    if (++windows > 4 && !view && !game.paused && !document.hidden) {
      if (stats.fps < 50 && scale > 0.6) { scale = Math.max(0.6, scale - 0.1); ratio = baseRatio * scale; goodFor = 0; }
      else if (stats.fps > 58 && scale < 1 && ++goodFor > 8) { scale = Math.min(1, scale + 0.1); ratio = baseRatio * scale; goodFor = 0; }
    }
    stats.scale = scale;
    acc = frames = cpu = 0;
    if (!statsEl.hidden) {
      statsEl.textContent = `${stats.fps.toFixed(0)} fps  ${stats.ms.toFixed(1)} ms (js ${stats.cpuMs.toFixed(1)})\n`
        + `${stats.drawCalls} draw calls  ${(stats.triangles / 1000).toFixed(0)}k triangles\n`
        + `${backend}  scale ${(baseRatio * scale).toFixed(2)}\n${gpu}\n`
        + `playable ${(timings.playable / 1000).toFixed(2)} s, all tiles ${timings.allTiles ? (timings.allTiles / 1000).toFixed(2) + ' s' : '...'}`;
    }
  });
}

// Shaders for things outside the first view (boats, trains, far landmarks) are built in the background,
// one new material and geometry layout at a time, so nothing stalls when it first comes into sight.
function makeWarmup(renderer, scene, camera) {
  const done = new Set();
  let queue = [], busy = false, nextScan = 0;
  const key = (o) => `${o.material.uuid}|${Object.keys(o.geometry.attributes)}|${o.isInstancedMesh ? (o.instanceColor ? 2 : 1) : 0}|${o.receiveShadow}`;
  const scan = () => scene.traverse((o) => {
    if (!o.isMesh || Array.isArray(o.material)) return;
    const k = key(o);
    if (!done.has(k)) { done.add(k); queue.push(o); }
  });
  return (now) => {
    if (busy) return;
    if (!queue.length) {
      if (now < nextScan) return;
      nextScan = now + 2000;
      scan();
      if (!queue.length) return;
    }
    const object = queue.pop();
    if (!object.parent) return;
    // visible and unculled only while compileAsync collects it, which happens synchronously
    const hidden = [];
    for (let o = object; o && o !== scene; o = o.parent) if (!o.visible) { hidden.push(o); o.visible = true; }
    const culled = object.frustumCulled;
    object.frustumCulled = false;
    busy = true;
    renderer.compileAsync(object, camera, scene).catch((err) => console.warn('warm-up failed', err)).finally(() => { busy = false; });
    object.frustumCulled = culled;
    for (const o of hidden) o.visible = false;
  };
}

// a clear patch of pavement near the Michigan Avenue bridge
function findSpawn(col, posts = []) {
  const nearPole = (x, z) => {
    for (let i = 0; i < posts.length; i += 4) if (Math.hypot(posts[i] - x, posts[i + 1] - z) < 14) return true;
    return false;
  };
  const p = { x: 0, z: 0 };
  for (let r = 0; r < 80; r += 2) {
    for (let a = 0; a < 6.28; a += 2 / Math.max(2, r)) {
      p.x = SPAWN.x + Math.cos(a) * r;
      p.z = SPAWN.z + Math.sin(a) * r;
      const paved = (dx, dz) => Math.abs(col.floor(p.x + dx, p.z + dz, 3) - 0.12) < 0.02;
      if (nearPole(p.x, p.z) || !paved(0, 0) || !paved(1.5, 0) || !paved(-1.5, 0) || !paved(0, 1.5) || !paved(0, -1.5)) continue;
      const x = p.x, z = p.z;
      if (!col.push(p, 2, 0.3, 2)) return p;
      p.x = x; p.z = z;
    }
  }
  return { x: SPAWN.x, z: SPAWN.z };
}

function makeFreeCamera(camera, canvas, v) {
  let [x = 0, y = 30, z = 0, heading = 0, pitch = 0] = v;
  let yaw = -heading * Math.PI / 180;
  pitch = pitch * Math.PI / 180;
  camera.position.set(x, y, z);
  camera.rotation.order = 'YXZ';
  const keys = new Set();
  window.addEventListener('keydown', (e) => keys.add(e.code));
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  canvas.addEventListener('pointermove', (e) => {
    if (!(e.buttons & 1) && document.pointerLockElement !== canvas) return;
    yaw -= e.movementX * 0.003;
    pitch = Math.max(-1.55, Math.min(1.55, pitch - e.movementY * 0.003));
  });
  const focus = new THREE.Vector3(), dir = new THREE.Vector3();
  const axis = (a, b) => (keys.has(a) ? 1 : 0) - (keys.has(b) ? 1 : 0);
  const update = (dt) => {
    camera.rotation.set(pitch, yaw, 0);
    const speed = (keys.has('ShiftLeft') ? 250 : 40) * dt;
    const f = axis('KeyW', 'KeyS') * speed, s = axis('KeyD', 'KeyA') * speed;
    camera.position.x += -Math.sin(yaw) * f + Math.cos(yaw) * s;
    camera.position.z += -Math.cos(yaw) * f - Math.sin(yaw) * s;
    camera.position.y += axis('Space', 'KeyC') * speed;
    camera.getWorldDirection(dir);
    const reach = Math.max(15, Math.min(55, camera.position.y / Math.max(0.08, -dir.y)));
    focus.copy(camera.position).addScaledVector(dir, reach).setY(0);
  };
  update(0);
  return { update, focus };
}

main().catch((err) => fail(err.stack || err));
