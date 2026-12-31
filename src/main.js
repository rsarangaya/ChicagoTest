import * as THREE from 'three/webgpu';
import { createRenderer, gpuNote } from './gpu.js';
import { createMaterials, createEnvironment, FarShadow, uTime } from './materials.js';
import { City } from './city.js';
import { Collision } from './collision.js';
import { Menu } from './menu.js';
import { cullAll } from './cull.js';

// east sidewalk of the Michigan Avenue bridge approach, looking north along it
const SPAWN = { x: 141.9, z: 42, yaw: -0.18 };
const params = new URLSearchParams(location.search);
// ?view=x,y,z,heading,pitch (degrees; heading 0 = north, 90 = east) is a free camera without any game systems
const view = params.has('view') ? params.get('view').split(',').map(Number) : null;
// ?play skips the start menu (tests)
const playNow = params.has('play');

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

const start = view ? { x: view[0] || 0, z: view[2] || 0 } : SPAWN;

// optional modules of the other owners; view mode works without them
const modules = import.meta.glob(['./input.js', './camera.js', './player.js', './vehicles.js', './traffic.js', './people.js',
  './train.js', './money.js', './combat.js', './hud.js', './audio.js', './landmarks.js', './body.js', './subway.js']);
const load = (name) => {
  const f = modules[`./${name}.js`];
  if (!f) { console.warn(`module ${name}.js is missing`); return Promise.resolve({}); }
  return f().catch((err) => { console.error(`module ${name}.js failed to load`, err); return {}; });
};

const SYSTEMS = [['input', 'input', 'Input'], ['subway', 'subway', 'Subway'], ['player', 'player', 'Player'], ['vehicles', 'vehicles', 'Vehicles'],
  ['traffic', 'traffic', 'Traffic'], ['people', 'people', 'People'], ['train', 'train', 'Train'], ['combat', 'combat', 'Combat'],
  ['fares', 'money', 'Fares'], ['cam', 'camera', 'CameraRig'], ['hud', 'hud', 'Hud'], ['audio', 'audio', 'Audio']];

// a turn for the worker's messages and the streamer's timer
const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));

async function main() {
  // every module is asked for at once, so that none waits for the network after the ground
  const loading = Object.fromEntries((view ? ['landmarks'] : ['landmarks', 'body', ...SYSTEMS.map((s) => s[1])]).map((name) => [name, load(name)]));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.4, 14000);
  camera.position.set(start.x, 8, start.z + 20);
  const farShadow = new FarShadow();
  const materials = createMaterials(farShadow);
  const game = {
    scene, camera, renderer: null, city: null, col: new Collision(), input: null, cam: null, player: null, vehicles: null,
    traffic: null, people: null, train: null, fares: null, money: undefined, hud: null, audio: null, time: 0, dt: 0, paused: !view, spawn: SPAWN, menu: null,
  };
  window.__game = game;

  // the map download starts at once, in parallel with the renderer
  game.city = new City(game, materials, farShadow);
  game.city.onError = fail;
  game.city.start(document.baseURI);
  const spawnFocus = new THREE.Vector3(start.x, 0, start.z);
  let spawnReady = false;
  progress(0.1, 'Downloading the map');
  const ground = game.city.prefetch(start.x, start.z).then(() => { spawnReady = true; });
  // no frames yet: pump the streamer while the first tiles come in
  const pump = setInterval(() => {
    game.city.update(spawnFocus, 30);
    const n = game.city.stats.loaded;
    if (n) progress(0.7 + Math.min(n, 4) * 0.04, 'Building the streets');
  }, 16);

  const made = await createRenderer($('game'));
  const { renderer, canvas, backend, gpu } = made;
  timings.renderer = performance.now() - t0;
  renderer.shadowMap.enabled = true;
  renderer.highPrecision = true; // model-view on the CPU: no jitter tens of kilometres out
  game.renderer = renderer;

  const baseRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  let scale = 1;
  renderer.setPixelRatio(baseRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  const env = createEnvironment(scene, farShadow);
  const water = new THREE.Mesh(new THREE.PlaneGeometry(36000, 36000).rotateX(-Math.PI / 2), materials.water);
  water.position.y = -5;
  scene.add(water);

  // the landmarks need no ground: they are built while it is waited for, in pieces, so that tiles keep coming
  const landmarks = await loading.landmarks;
  if (landmarks.landmarkSteps) {
    try {
      const steps = landmarks.landmarkSteps(scene, camera);
      for (let done = false; !done;) {
        const before = new Set(scene.children); // tiles arrive between the pieces: only this one's children are meant
        done = steps.next().done;
        for (const child of scene.children) {
          if (before.has(child)) continue;
          child.updateMatrixWorld(true);
          child.traverse((o) => { if (o.isMesh && !o.isInstancedMesh && o.castShadow) farShadow.addCaster(o.geometry, o.matrixWorld); });
        }
        await breathe();
      }
    } catch (err) { console.error('addLandmarks failed', err); }
  }
  // the fleet's shapes are kept once made (src/body.js): made now, the traffic finds them
  const body = await loading.body;
  try {
    body?.fleetGeometry?.().dispose();
    await breathe();
    body?.fleetGeometry?.({ low: true }).dispose();
  } catch (err) { console.error('the fleet could not be prepared', err); }

  await ground;
  clearInterval(pump);
  timings.nearTiles = performance.now() - t0;

  // ---------- game systems or free camera ----------
  const systems = [];
  let freeCamera = null;
  if (view) freeCamera = makeFreeCamera(camera, canvas, view);
  else {
    const loaded = await Promise.all(SYSTEMS.map(([, file]) => loading[file]));
    SYSTEMS.forEach(([key, file, name], i) => {
      const Ctor = loaded[i][name];
      if (!Ctor) return;
      try {
        game[key] = new Ctor(game, key === 'train' ? { defer: true } : undefined);
        systems.push({ key, system: game[key] });
      } catch (err) { console.error(`${file}.js: new ${name} failed`, err); }
    });
    if (game.player?.teleport) {
      game.player.teleport(SPAWN.x, SPAWN.z);
      game.player.yaw = SPAWN.yaw;
      game.cam?.snap?.(SPAWN.yaw);
      // a car to take, on the plaza beside the sidewalk, out of the traffic
      const car = game.vehicles?.spawn('car', 147, 57, SPAWN.yaw);
      if (car) { car.parked = true; game.startCar = car; }
    } else {
      console.warn('no player module, using the free camera');
      freeCamera = makeFreeCamera(camera, canvas, [SPAWN.x, 2, SPAWN.z, 10, 5]);
    }
  }

  // ---------- menus and pause ----------
  if (!view) {
    game.menu = new Menu(game);
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'F3' || e.ctrlKey || e.altKey || e.metaKey) return;
      if (!game.paused) e.preventDefault(); // in menus F3 stays the browser's
      $('stats').hidden = !$('stats').hidden;
    });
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
  game.city.update(getFocus());
  cullAll(camera, env.sun);
  const tc = performance.now();
  await renderer.compileAsync(scene, camera);
  timings.compileAsync = performance.now() - tc;
  farShadow.update(renderer, performance.now(), getFocus(), true);
  timings.farShadow = performance.now() - tc - timings.compileAsync;
  renderer.render(scene, camera);
  timings.compile = performance.now() - tc;
  timings.playable = performance.now() - t0;
  progress(1, 'Ready');
  $('loading').remove();
  if (game.menu) {
    gpuNote(gpu, backend, $('pause').querySelector('.panel'));
    if (playNow) game.menu.playNow();
    else game.menu.open('start');
  }

  game.train?.begin?.();   // the CTA's lines and timetable are built behind the first frames
  const warm = makeWarmup(renderer, scene, camera);

  // ---------- loop ----------
  const statsEl = $('stats');
  let last = performance.now(), acc = 0, frames = 0, cpu = 0, goodFor = 0, windows = 0;
  let before = 0, settle = 0, hold = 0; // the last step down on trial: frame time before it, and how long not to try again
  const stats = { fps: 0, ms: 0, cpuMs: 0, drawCalls: 0, triangles: 0, backend, gpu, timings, scale: 1 };
  game.stats = stats;
  let ratio = 0; // pending resolution change, applied before drawing so the canvas is never shown empty
  renderer.setAnimationLoop(() => {
    if (ratio) { renderer.setPixelRatio(ratio); ratio = 0; }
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
    game.menu?.tick(dt, camera);
    uTime.value = game.time;
    const at = getFocus();
    game.city.update(at);
    env.setFocus(at);
    water.position.x = camera.position.x;
    water.position.z = camera.position.z;
    farShadow.update(renderer, now, at, false);
    if (!timings.allTiles && !game.city.stats.pending && spawnReady) timings.allTiles = performance.now() - t0;
    cullAll(camera, env.sun); // after everything that moves the camera this frame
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
      // where the geometry is what limits, fewer pixels only blur: a step down that gains under 8 % is taken back
      if (before) {
        if (settle) settle--; // the second after a change also pays for the new buffers: judged on the one after
        else {
          if (stats.ms > before * 0.92) { scale = Math.min(1, scale + 0.1); ratio = baseRatio * scale; hold = 90; }
          before = 0;
        }
      } else if (hold) hold--;
      else if (stats.fps < 50 && scale > 0.6) { before = stats.ms; settle = 1; scale = Math.max(0.6, scale - 0.1); ratio = baseRatio * scale; goodFor = 0; }
      if (before) goodFor = 0;
      else if (stats.fps > 58 && scale < 1 && ++goodFor > 8) { scale = Math.min(1, scale + 0.1); ratio = baseRatio * scale; goodFor = 0; }
    }
    stats.scale = scale;
    acc = frames = cpu = 0;
    if (!statsEl.hidden) {
      statsEl.textContent = `${stats.fps.toFixed(0)} fps  ${stats.ms.toFixed(1)} ms (js ${stats.cpuMs.toFixed(1)})\n`
        + `${stats.drawCalls} draw calls  ${(stats.triangles / 1000).toFixed(0)}k triangles\n`
        + `${backend}  scale ${(baseRatio * scale).toFixed(2)}\n${gpu}\n`
        + `playable ${(timings.playable / 1000).toFixed(2)} s\n`
        + `tiles ${game.city.stats.tiles} (${game.city.stats.full} full), regions ${game.city.stats.regions}, pending ${game.city.stats.pending}, `
        + `stream worst ${game.city.stats.worstMs.toFixed(1)} ms\n${game.input?.status?.() ?? ''}`;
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
