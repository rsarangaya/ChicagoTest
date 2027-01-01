// Health and weapons, with the handling of a modern shooter: hold the right button to aim (tight, zoomed, slower),
// recoil that climbs and settles back, spread that blooms with rapid fire, magazines and reloads, hit markers,
// damage numbers and head shots. Left click (or Q) fires, R reloads, 1-5 or the wheel change weapon.
// Weapon shapes are fetched after the start; sounds are made in code.
import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  OctahedronGeometry, Vector3,
} from 'three/webgpu';
import { PARTS } from './body.js';

// spread and recoil in radians; `muzzle` in metres ahead of the grip; `boom`: the crack, the thump, its loudness
export const WEAPONS = [
  { id: 'fists', name: 'Fists', melee: true, damage: 50, range: 1.9, every: 0.4 },
  { id: 'knife', name: 'Knife', melee: true, damage: 100, range: 2, every: 0.5 },
  {
    id: 'pistol', name: 'Pistol', damage: 34, head: 1.75, range: 90, every: 0.15, pellets: 1, mag: 14, reload: 1.25,
    hip: 0.02, ads: 0.002, bloom: 0.012, up: 0.016, side: [0.002, -0.003, 0.004, -0.002], punch: 0.9, muzzle: 0.19,
    boom: [2600, 190, 0.5],
  },
  {
    id: 'smg', name: 'SMG', damage: 15, head: 1.5, range: 70, every: 0.068, pellets: 1, auto: true, mag: 24, reload: 1.6,
    hip: 0.028, ads: 0.007, bloom: 0.004, up: 0.0085, side: [0.001, 0.003, 0.004, 0.004, 0.001, -0.004, -0.005, -0.004, -0.001, 0.003], punch: 0.35, muzzle: 0.4,
    boom: [3400, 230, 0.34],
  },
  {
    id: 'shotgun', name: 'Shotgun', damage: 13, head: 1.3, range: 35, every: 0.8, pellets: 8, mag: 6, reload: 2.4,
    hip: 0.065, ads: 0.045, bloom: 0.01, up: 0.05, side: [0.006, -0.006], punch: 2.8, muzzle: 0.65,
    boom: [1500, 110, 0.8],
  },
];
export const HEALTH = 100;
const REST = 8, HEAL = 4; // s without harm before health comes back, and how fast
const DOWN = 2.5;         // s on the ground before the player is back on their feet at the start
const DRAW = 0.28;        // s to bring a weapon out
const SPARKS = 48, NUMBERS = 8;

/** How far along the ray (o, unit d) it first enters the ball at (x, y, z), or Infinity. */
function ball(o, d, x, y, z, r) {
  const ex = x - o.x, ey = y - o.y, ez = z - o.z, t = ex * d.x + ey * d.y + ez * d.z;
  if (t < 0) return Infinity;
  const miss = ex * ex + ey * ey + ez * ez - t * t;
  return miss > r * r ? Infinity : t - Math.sqrt(r * r - miss);
}

export class Combat {
  constructor(game) {
    this.game = game;
    game.health = HEALTH;
    game.combat = this;
    this.n = 0; this.cool = 0; this.hurtT = REST; this.down = 0; this.raised = 0; this.flashT = 0;
    this.ammo = WEAPONS.map((w) => w.mag ?? 0);
    this.reloading = 0; this.queued = 0; this.bloom = 0; this.shots = 0; this.kickUp = 0; this.kickSide = 0; this.climbed = 0; this.quiet = 1;
    this.o = new Vector3(); this.d = new Vector3(); this.r = new Vector3(); this.from = new Vector3(); this.to = new Vector3();
    this.guns = null; this.el = null;
    const glow = new MeshBasicMaterial({ color: 0xffd27a });
    this.tracer = new Mesh(new BoxGeometry(0.014, 0.014, 1), glow);
    this.flash = new Mesh(new OctahedronGeometry(0.09), glow);
    for (const m of [this.tracer, this.flash]) { m.visible = false; m.frustumCulled = false; game.scene?.add(m); }
    // sparks where bullets strike: one draw call, and only while there are any
    this.sparks = new InstancedMesh(new OctahedronGeometry(1), new MeshBasicMaterial({ color: 0xffffff }), SPARKS);
    this.sparks.frustumCulled = false; this.sparks.visible = false;
    this.spark = Array.from({ length: SPARKS }, () => ({ life: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }));
    this.sparkI = 0; this.sparkOn = 0; this.m4 = new Matrix4();
    this.dust = new Color(0xffd9a0); this.red = new Color(0xc0281c);
    for (let i = 0; i < SPARKS; i++) { this.sparks.setMatrixAt(i, this.m4.makeScale(0, 0, 0)); this.sparks.setColorAt(i, this.dust); }
    game.scene?.add(this.sparks);
    if (typeof window === 'undefined' || !game.scene) return;
    addEventListener('contextmenu', (e) => e.preventDefault());
    import('./weapon_models.js').then((m) => this._arm(m.WEAPON_MODELS));
    this._hud();
  }

  get weapon() { return WEAPONS[this.n]; }

  _arm(models) {
    const P = this.game.player;
    this.hand = P?.bones?.[PARTS.foreArmR];
    if (!this.hand) return;
    this.grip = new Matrix4().makeTranslation(0.008, -0.31, 0); // the hand, below the elbow
    const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.3, flatShading: true });
    this.guns = {};
    for (const [id, data] of Object.entries(models)) {
      const p = new Int16Array(bytes(data.pos).buffer), pos = new Float32Array(p.length);
      for (let i = 0; i < p.length; i++) pos[i] = p[i] / 8000;
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setAttribute('color', new BufferAttribute(bytes(data.col), 3, true));
      g.computeVertexNormals();
      const mesh = new Mesh(g, material);
      mesh.matrixAutoUpdate = false; // the bones are outside the scene: update() carries it with the hand
      mesh.visible = false; mesh.castShadow = true; mesh.frustumCulled = false;
      P.mesh.add(mesh);
      this.guns[id] = mesh;
    }
  }

  // ---------------------------------------------------------------- the screen

  _hud() {
    const style = document.createElement('style');
    style.textContent = `#c-all>*{position:fixed;pointer-events:none}
#c-hp{right:20px;top:66px;width:170px;height:10px;background:#0b1017b0;border-radius:6px;overflow:hidden}
#c-hp b{display:block;height:100%;background:#e0563a;transform-origin:left}
#c-w{right:20px;bottom:18px;font:700 15px system-ui;color:#fff;text-align:right;text-shadow:0 1px 3px #000}
#c-w b{display:block;font-size:34px;line-height:1.1;font-variant-numeric:tabular-nums}
#c-w b small{font-size:15px;opacity:.6}
#c-x,#c-hit{left:50%;top:50%;width:0;height:0}
#c-x i{position:absolute;background:#fff;box-shadow:0 0 2px #000;width:2px;height:8px;margin:-4px 0 0 -1px}
#c-x i:nth-child(n+3){width:8px;height:2px;margin:-1px 0 0 -4px}
#c-x u{position:absolute;width:4px;height:4px;margin:-2px;border-radius:50%;background:#fff;box-shadow:0 0 2px #000}
#c-hit{opacity:0}
#c-hit i{position:absolute;width:11px;height:2px;margin:-1px 0 0 -5.5px;background:#fff;box-shadow:0 0 2px #000}
#c-re{left:50%;top:calc(50% + 34px);width:90px;margin-left:-45px;height:4px;background:#0009;border-radius:2px;overflow:hidden}
#c-re b{display:block;height:100%;background:#fff;transform-origin:left}
#c-all>.c-n{left:0;top:0;font:800 19px system-ui;color:#fff;text-shadow:0 1px 3px #000,0 0 2px #000;will-change:transform;opacity:0}
#c-red{inset:0;background:radial-gradient(transparent 40%,#a00c);opacity:0}`;
    document.head.append(style);
    const root = document.createElement('div');
    root.id = 'c-all';
    root.innerHTML = '<div id="c-red"></div><div id="c-hp"><b></b></div><div id="c-w"></div><div id="c-x" hidden><i></i><i></i><i></i><i></i><u></u></div>'
      + '<div id="c-hit"><i></i><i></i><i></i><i></i></div><div id="c-re" hidden><b></b></div>' + '<div class="c-n"></div>'.repeat(NUMBERS);
    document.body.append(root);
    const q = (s) => root.querySelector(s);
    this.el = {
      root, hp: q('#c-hp b'), name: q('#c-w'), cross: q('#c-x'), ticks: [...root.querySelectorAll('#c-x i')], red: q('#c-red'),
      hit: q('#c-hit'), hits: [...root.querySelectorAll('#c-hit i')], re: q('#c-re'), reBar: q('#c-re b'),
    };
    this.nums = [...root.querySelectorAll('.c-n')].map((e) => ({ e, life: 0, pop: 0, who: null, total: 0, x: 0, y: 0, z: 0 }));
    this.numI = 0; this.hitT = 0; this.p = new Vector3();
    this.shown = { hp: -1, ammo: -2, cross: false, gap: -1, red: -1, on: true, re: false };
  }

  /** A bullet or a blow landed on someone. */
  _landed(person, damage, head, dead, x, y, z) {
    const audio = this.game.audio;
    if (dead) { audio?.tone?.(1250, 0.09, 0.22, 0, 'square'); audio?.tone?.(1870, 0.16, 0.2, 0.07, 'square'); }
    else if (head) audio?.tone?.(2300, 0.1, 0.24, 0, 'triangle');
    else audio?.tone?.(1500, 0.045, 0.16, 0, 'triangle');
    if (!this.el) return;
    this.hitT = dead ? 0.35 : 0.18;
    const colour = dead ? '#ff3b30' : head ? '#ffd23f' : '#fff';
    for (let k = 0; k < 4; k++) {
      const s = this.el.hits[k].style;
      s.background = colour;
      s.transform = `rotate(${45 + k * 90}deg) translateX(${dead ? 13 : 11}px) scaleX(${dead ? 1.5 : 1})`;
    }
    // hits on the same one run together into one growing number
    let n = this.nums.find((m) => m.who === person && m.life > 0.35);
    if (!n) { n = this.nums[this.numI = (this.numI + 1) % NUMBERS]; n.who = person; n.total = 0; }
    n.total += damage; n.life = 1; n.pop = 1; n.x = x; n.y = y + 0.25; n.z = z;
    n.e.textContent = n.total;
    n.e.style.color = colour;
  }

  // ---------------------------------------------------------------- health

  /** Harm to the player: by a car or a fist. */
  hurt(n) {
    const game = this.game;
    if (this.down > 0 || !(n > 0)) return;
    game.health = Math.max(0, game.health - n);
    this.hurtT = 0;
    if (game.health > 0) return;
    this.down = DOWN;
    this.reloading = 0;
    game.hud?.toast?.('You were taken out');
    game.hud?.fade?.(1, 1.5);
    game.audio?.chime?.('fail');
  }

  _revive() {
    const game = this.game, P = game.player, s = game.spawn;
    game.health = HEALTH;
    this.refill();
    game.vehicles?.exit?.();
    P.state = 'ground'; P.knockT = 0;
    if (P.travel) P.travel(s.x, s.z); else P.teleport(s.x, s.z);
    game.hud?.fade?.(0, 0.6);
  }

  refill() { this.reloading = 0; for (let i = 0; i < WEAPONS.length; i++) this.ammo[i] = WEAPONS[i].mag ?? 0; }

  // ---------------------------------------------------------------- weapons

  select(n) {
    const next = (n + WEAPONS.length) % WEAPONS.length;
    if (next === this.n) return;
    this.n = next;
    this.cool = DRAW; this.reloading = 0; this.queued = 0; this.bloom = 0; this.shots = 0;
    this.game.audio?.burst?.(2200, 3, 0.05, 0.08);
  }

  reload() {
    const w = this.weapon;
    if (w.melee || this.reloading > 0 || this.ammo[this.n] >= w.mag) return;
    this.reloading = w.reload;
    this.game.audio?.burst?.(1700, 4, 0.06, 0.18);
    this.game.audio?.tone?.(240, 0.08, 0.1, w.reload * 0.55, 'square');
  }

  _reloaded() {
    this.ammo[this.n] = this.weapon.mag;
    this.shots = 0;
    this.game.audio?.burst?.(2600, 4, 0.05, 0.22);
    this.game.audio?.burst?.(1100, 3, 0.07, 0.2);
  }

  /** The angle shots stray by just now. */
  spread() {
    const w = this.weapon, P = this.game.player;
    if (w.melee) return 0;
    const moving = Math.min(1, (P.speed ?? 0) / 7), air = P.grounded === false ? 0.02 : 0;
    return (P.aiming ? w.ads + this.bloom * 0.3 : w.hip * (1 + moving * 0.6) + this.bloom) + air * (P.aiming ? 0.4 : 1);
  }

  _melee() {
    const game = this.game, P = game.player, w = this.weapon;
    this.cool = w.every;
    game.camera.getWorldDirection(this.d);
    const fl = Math.hypot(this.d.x, this.d.z) || 1, fx = this.d.x / fl, fz = this.d.z / fl;
    P.yaw = Math.atan2(-fx, -fz);
    P.punchT = w.every;
    const hit = game.people?.punch(P.pos.x, P.pos.y, P.pos.z, fx, fz, w.damage, w.range);
    if (hit) {
      P.yaw = Math.atan2(-(hit.x - P.pos.x), -(hit.z - P.pos.z));
      this._landed(hit, w.damage, false, hit.state === 'dead', hit.x, hit.y + 1.6, hit.z);
      if (game.cam) game.cam.kick += 1.2;
    }
    game.audio?.burst?.(hit ? 180 : 700, 1, 0.09, hit ? 0.45 : 0.08, 'lowpass');
  }

  _fire() {
    const game = this.game, P = game.player, w = this.weapon;
    if (this.ammo[this.n] <= 0) { this.reload(); return; }
    this.cool = w.every;
    this.ammo[this.n]--;
    this.raised = 1.2; this.quiet = 0;
    game.camera.getWorldDirection(this.d);
    const fl = Math.hypot(this.d.x, this.d.z) || 1, fx = this.d.x / fl, fz = this.d.z / fl;
    P.yaw = Math.atan2(-fx, -fz);
    const [crack, thump, loud] = w.boom;
    game.audio?.burst?.(crack, 0.6, 0.05, loud, 'highpass');
    game.audio?.burst?.(crack * 0.45, 0.7, w.every < 0.1 ? 0.09 : 0.2, loud, 'lowpass', 0.25);
    game.audio?.tone?.(thump, 0.09, loud * 0.8, 0, 'sine', thump * 0.35);
    game.people?.panic(P.pos.x, P.pos.z, 45);
    const o = this.o.copy(game.camera.position);
    // only what is in front of the player, not between them and the camera
    const near = Math.max(0, (P.pos.x - o.x) * this.d.x + (P.pos.y + 1.4 - o.y) * this.d.y + (P.pos.z - o.z) * this.d.z);
    o.addScaledVector(this.d, near);
    const stray = this.spread();
    for (let k = 0; k < w.pellets; k++) {
      // anywhere in a circle of that angle
      const a = Math.random() * Math.PI * 2, s = Math.sqrt(Math.random()) * stray, side = Math.cos(a) * s;
      const r = this.r.copy(this.d);
      r.x -= fz * side; r.z += fx * side; r.y += Math.sin(a) * s;
      r.normalize();
      const reach = this.shot(o, r, w.range, w.damage, w.head);
      if (k === 0) this.to.copy(o).addScaledVector(r, reach);
    }
    // recoil: up, and to the side in a pattern that can be learned
    const steady = P.aiming ? 0.8 : 1;
    this.kickUp += w.up * steady;
    this.kickSide += w.side[this.shots++ % w.side.length] * steady;
    this.bloom = Math.min(this.bloom + w.bloom, w.bloom * 5);
    if (game.cam) game.cam.kick += w.punch;
    P.armKick = Math.min(0.35, (P.armKick ?? 0) + w.up * 5);
    this._muzzle(P, fx, fz);
    if (this.ammo[this.n] <= 0) this.reload();
  }

  _muzzle(P, fx, fz) {
    const gun = this.guns?.[this.weapon.id], hand = this.from;
    if (gun) hand.set(0, -this.weapon.muzzle, -0.05).applyMatrix4(gun.matrixWorld);
    // before the gun has been drawn once its matrix is not set: then about where it will be
    if (!gun || Math.abs(hand.x - P.pos.x) > 2 || Math.abs(hand.z - P.pos.z) > 2) hand.set(P.pos.x + fx * 0.75 - fz * 0.22, P.pos.y + 1.38, P.pos.z + fz * 0.75 + fx * 0.22);
    this.flash.position.copy(hand);
    this.flash.scale.setScalar(0.7 + Math.random() * 0.8);
    this.flash.rotation.set(Math.random() * 3, Math.random() * 3, 0);
    this.tracer.position.copy(hand).add(this.to).multiplyScalar(0.5);
    this.tracer.scale.z = Math.max(0.1, hand.distanceTo(this.to));
    this.tracer.lookAt(this.to);
    this.flash.visible = this.tracer.visible = true;
    this.flashT = 0.045;
  }

  _burst(x, y, z, colour, n) {
    for (let k = 0; k < n; k++) {
      const i = this.sparkI = (this.sparkI + 1) % SPARKS, s = this.spark[i];
      s.life = 0.16 + Math.random() * 0.14;
      s.x = x; s.y = y; s.z = z;
      s.vx = (Math.random() - 0.5) * 4; s.vy = Math.random() * 3; s.vz = (Math.random() - 0.5) * 4;
      this.sparks.setColorAt(i, colour);
    }
    this.sparks.instanceColor.needsUpdate = true;
    this.sparkOn = 0.35;
    this.sparks.visible = true;
  }

  _fly(dt) {
    if (this.sparkOn <= 0) return;
    this.sparkOn -= dt;
    for (let i = 0; i < SPARKS; i++) {
      const s = this.spark[i];
      let size = 0;
      if (s.life > 0) {
        s.life -= dt; s.vy -= 12 * dt;
        s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
        size = Math.max(0, s.life) * 0.16;
      }
      this.m4.makeScale(size, size, size).setPosition(s.x, s.y, s.z);
      this.sparks.setMatrixAt(i, this.m4);
    }
    this.sparks.instanceMatrix.needsUpdate = true;
    if (this.sparkOn <= 0) this.sparks.visible = false;
  }

  /** One bullet: the first wall, car or person in its way. Returns how far it flew. */
  shot(o, d, range, damage, head = 1) {
    const game = this.game;
    let reach = game.col ? game.col.ray(o.x, o.y, o.z, d.x, d.y, d.z, range, 0) : range;
    const cars = game.traffic?.cars;
    if (cars) for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (!c.active) continue;
      const t = ball(o, d, c.x, c.y + 0.7, c.z, 1.05);
      if (t < reach) reach = t;
    }
    const hit = game.people?.aimed(o, d, reach), far = hit ? hit.t : reach - 0.05;
    const x = o.x + d.x * far, y = o.y + d.y * far, z = o.z + d.z * far;
    if (hit) {
      const n = Math.round(damage * (hit.head ? head : 1));
      game.people.damage(hit.person, n, d.x, d.z);
      this._landed(hit.person, n, hit.head, hit.person.state === 'dead', x, y, z);
      this._burst(x, y, z, this.red, 3);
      return hit.t;
    }
    if (reach < range) this._burst(x, y, z, this.dust, 4);
    return reach;
  }

  // ---------------------------------------------------------------- every frame

  update(dt) {
    const game = this.game, P = game.player, input = game.input;
    if (!P) return;
    this.cool -= dt; this.hurtT += dt; this.raised -= dt; this.quiet += dt; this.queued -= dt;
    this.bloom *= Math.exp(-6 * dt);
    if (P.armKick) P.armKick *= Math.exp(-14 * dt);
    if (this.flashT > 0 && (this.flashT -= dt) <= 0) this.flash.visible = this.tracer.visible = false;
    this._fly(dt);
    if (this.down > 0) {
      if ((this.down -= dt) <= 0) this._revive();
    } else if (this.hurtT > REST && game.health < HEALTH) game.health = Math.min(HEALTH, game.health + HEAL * dt);
    const free = P.mode === 'foot' && !P.sitting && !P.riding && !P.traveling && this.down <= 0 && !game.hud?.full;
    const talking = !!game.people?.npc?.talking;
    if (free && input) {
      if (!talking) for (let i = 0; i < WEAPONS.length; i++) if (input.hit(`Digit${i + 1}`)) this.select(i);
      if (input.wheel) this.select(this.n + Math.sign(input.wheel));
      if (input.hit('KeyG')) this.select(this.n + 1);
      if (input.hit('KeyR')) this.reload();
    }
    const w = this.weapon, gun = !w.melee, able = free && P.state !== 'knocked' && P.state !== 'swim';
    if (!able) this.reloading = 0;
    else if (this.reloading > 0 && (this.reloading -= dt) <= 0) this._reloaded();
    P.aiming = able && gun && !!input?.down('Mouse2');
    if (able && input) {
      if (input.hit('Mouse0') || input.hit('KeyQ')) this.queued = 0.12; // a click just before the gun is ready still counts
      const want = this.queued > 0 || (w.auto && (input.down('Mouse0') || input.down('KeyQ')));
      if (want && this.cool <= 0 && this.reloading <= 0) {
        this.queued = 0;
        if (gun) this._fire(); else this._melee();
      }
    }
    this._recoil(dt, input);
    P.gunUp = able && gun && (P.aiming || this.raised > 0) && this.reloading <= 0;
    if (P.gunUp) {
      game.camera.getWorldDirection(this.d);
      P.aimYaw = Math.atan2(-this.d.x, -this.d.z);
      P.aimPitch = Math.asin(Math.max(-1, Math.min(1, this.d.y)));
    }
    if (this.guns) for (const id in this.guns) {
      const mesh = this.guns[id];
      if (!(mesh.visible = free && id === w.id)) continue;
      mesh.matrix.multiplyMatrices(this.hand.matrixWorld, this.grip);
      mesh.matrixWorldNeedsUpdate = true;
    }
    if (this.el) this._show(dt, free, gun);
  }

  _recoil(dt, input) {
    const cam = this.game.cam;
    if (!cam) return;
    // the kick goes in over a few frames, so it is felt rather than seen as a jump
    const k = Math.min(1, dt * 28), up = this.kickUp * k, side = this.kickSide * k;
    this.kickUp -= up; this.kickSide -= side;
    cam.pitch = Math.min(1.2, cam.pitch + up); cam.yaw += side;
    this.climbed += up;
    // pulling down against it counts, so the view does not then settle below where it was aimed
    if (input?.my > 0) this.climbed = Math.max(0, this.climbed - input.my * (cam.sensitivity ?? 0.002));
    if (this.quiet > 0.13 && this.climbed > 0) {
      const back = this.climbed * Math.min(1, dt * 9);
      cam.pitch -= back * 0.75; this.climbed -= back;
      if (this.climbed < 0.001) this.climbed = 0;
    }
    if (this.quiet > 0.35) this.shots = 0;
  }

  _show(dt, free, gun) {
    const e = this.el, s = this.shown, game = this.game, w = this.weapon, cam = game.camera;
    const hp = Math.round(game.health), cross = free && gun, re = this.reloading > 0;
    const ammo = free ? this.n * 1000 + this.ammo[this.n] * 2 + (re ? 1 : 0) : -1; // the text is rebuilt only when this changes
    const red = Math.round(Math.max(0, 1 - this.hurtT) * 10) / 10;
    if (hp !== s.hp) e.hp.style.transform = `scaleX(${(s.hp = hp) / HEALTH})`;
    if (ammo !== s.ammo) {
      s.ammo = ammo;
      e.name.innerHTML = !free ? '' : gun ? `<b>${this.ammo[this.n]} <small>/ ${w.mag}</small></b>${re ? 'Reloading' : w.name}` : w.name;
    }
    if (cross !== s.cross) e.cross.hidden = !(s.cross = cross);
    if (cross) {
      // the four ticks stand where the shots can stray to
      const gap = Math.round(this.spread() / Math.tan((cam.fov * Math.PI) / 360) * (window.innerHeight / 2)) + 5;
      if (gap !== s.gap) {
        s.gap = gap;
        e.ticks[0].style.transform = `translateY(${-gap}px)`; e.ticks[1].style.transform = `translateY(${gap}px)`;
        e.ticks[2].style.transform = `translateX(${-gap}px)`; e.ticks[3].style.transform = `translateX(${gap}px)`;
      }
    }
    if (re !== s.re) e.re.hidden = !(s.re = re);
    if (re) e.reBar.style.transform = `scaleX(${1 - this.reloading / w.reload})`;
    if (red !== s.red) e.red.style.opacity = s.red = red;
    if (this.hitT > 0) e.hit.style.opacity = Math.max(0, Math.min(1, (this.hitT -= dt) * 8));
    for (let i = 0; i < NUMBERS; i++) {
      const n = this.nums[i];
      if (n.life <= 0) continue;
      n.life -= dt; n.pop = Math.max(0, n.pop - dt * 7);
      const p = this.p.set(n.x, n.y + (1 - n.life) * 0.35, n.z).project(cam);
      const seen = n.life > 0 && p.z < 1;
      n.e.style.opacity = seen ? Math.min(1, n.life * 3) : 0;
      if (seen) n.e.style.transform = `translate(${((p.x + 1) / 2 * window.innerWidth + 14) | 0}px,${((1 - p.y) / 2 * window.innerHeight - 26) | 0}px) scale(${1 + n.pop * 0.5})`;
    }
    const on = !game.paused;
    if (on !== s.on) e.root.hidden = !(s.on = on);
  }
}
