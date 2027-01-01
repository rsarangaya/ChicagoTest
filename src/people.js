// Pedestrians: one instanced draw, limbs animated in the vertex shader from body.js pivots.
// States: walk, wait at crossing, chat, sit, phone, run, knocked, fight, dead, angry driver, and on the CTA: wait, board, ride, leave.
import {
  Mesh, BufferGeometry, InstancedBufferGeometry, BufferAttribute, InstancedBufferAttribute, InstancedInterleavedBuffer,
  InterleavedBufferAttribute, DynamicDrawUsage, MeshLambertNodeMaterial, Vector3, Color,
} from 'three/webgpu';
import { attribute, positionGeometry, normalGeometry, cameraPosition, clamp, vec3, float, uniformArray, cos, sin, max, select, varying, transformNormalToView, acos, atan, fract, min, mix } from 'three/tsl';
import { PARTS, PIVOTS } from './body.js';
import { boxes, instanced } from './bus.js';
import { addCulled, SHADOW_LAYER } from './cull.js';
import { putMatrix, addInteract, ready, clock, level, APART } from './traffic.js';
import { onRails, railsBetween, railsNear } from './rails.js';
import { Npc } from './npc.js';
import { earn } from './money.js';
import { crowdModel, loadModels } from './people_body.js';

export const POSE = { walk: 0, sit: 1, phone: 2, talk: 3, shout: 4 };
export const CROWD = 176;
const SHIRTS = [0xd9534a, 0x3f6fb5, 0xe8e2d4, 0x2f8f6b, 0xe0a33a, 0x8a5aa8, 0x333a45, 0xc4633f, 0x6fa8c7, 0xb8324f, 0xf1c9a0, 0x59724a];
const PANTS = [0x2b3650, 0x23262b, 0x6b5a45, 0x3d4a5c, 0x8d8a82, 0x4a3326];
const SKIN = [0xf0c4a0, 0xd9a07a, 0xb97a52, 0x8d5634, 0x66402a, 0xe8b490];
const HAIR = [0x1d1512, 0x3a2617, 0x6b4423, 0xb58a4a, 0x8c8c8c, 0x7a2e1c, 0x111111];
import { SEATS, STAND, DOOR_V } from './train.js';
const HIP = 0.95, FLOOR = 7.6, SPOTS = [...SEATS, ...STAND];
const STREET = 135;                                   // most people on the pavements around the player
const FOOT = [0, 0, 1, 1, 0.75, 0.28, 0.16, 0.3];     // how busy a metre of pavement is, by road class
const PER_METRE = 0.093;                              // people per weighted metre of street within 130 m
const GOES = 256;                                     // places looked at for one try that first lands on a raised stretch
const FAR = 150;                                      // and how far out they may be put (they are dropped beyond 160)
const FULL = 30, PER_STREET = 0.18;                   // most walkers one street gets: in all, and per metre
const BODY = 0.48;                                    // how near two people's middles may come
const poleKey = (x, z) => (Math.floor(x / 8) + 8192) * 16384 + Math.floor(z / 8) + 8192;
const bucket = (ix, iz) => ((ix * 73856093) ^ (iz * 19349663)) & 511;

/** A ~350 triangle person on body.js's skeleton. `limb` = (part, colour slot: skin, shirt, pants, hair, shoe). */
export function crowdGeometry() {
  const pos = [], limb = [], index = [];
  // rings bottom to top: [y, rx, rz, cx, cz]
  const loft = (part, slot, seg, rings) => {
    const first = pos.length / 3;
    const vert = (x, y, z) => { pos.push(x, y, z); limb.push(part, slot, part, 0); return pos.length / 3 - 1; };
    for (const [y, rx, rz, cx, cz] of rings) for (let i = 0; i < seg; i++) {
      const a = (i + 0.5) / seg * Math.PI * 2;
      vert(cx + Math.cos(a) * rx, y, cz + Math.sin(a) * rz);
    }
    for (let j = 0; j + 1 < rings.length; j++) for (let i = 0; i < seg; i++) {
      const a = first + j * seg + i, b = first + j * seg + (i + 1) % seg;
      index.push(a, a + seg, b, b, a + seg, b + seg);
    }
    const lo = rings[0], hi = rings[rings.length - 1], last = first + (rings.length - 1) * seg;
    const pb = vert(lo[3], lo[0] - 0.01, lo[4]), pt = vert(hi[3], hi[0] + 0.02, hi[4]);
    for (let i = 0; i < seg; i++) index.push(pb, first + i, first + (i + 1) % seg, pt, last + (i + 1) % seg, last + i);
  };
  const P = PARTS;
  for (const s of [-1, 1]) {
    const L = s < 0, x = 0.095 * s;
    loft(L ? P.footL : P.footR, 4, 4, [[0.02, 0.085, 0.17, x, -0.045], [0.11, 0.07, 0.11, x, -0.02]]);
    loft(L ? P.shinL : P.shinR, 2, 5, [[0.1, 0.056, 0.06, x, 0], [0.51, 0.07, 0.072, x, 0]]);
    loft(L ? P.thighL : P.thighR, 2, 5, [[0.49, 0.072, 0.075, x, 0], [0.92, 0.095, 0.1, x * 0.95, 0]]);
    loft(L ? P.upperArmL : P.upperArmR, 1, 5, [[1.13, 0.048, 0.05, 0.247 * s, 0], [1.42, 0.068, 0.07, 0.212 * s, 0]]);
    loft(L ? P.foreArmL : P.foreArmR, 1, 5, [[0.9, 0.042, 0.044, 0.253 * s, 0], [1.14, 0.05, 0.052, 0.246 * s, 0]]);
    loft(L ? P.foreArmL : P.foreArmR, 0, 4, [[0.79, 0.03, 0.045, 0.255 * s, 0], [0.9, 0.034, 0.045, 0.254 * s, 0]]);
  }
  loft(P.hips, 2, 6, [[0.86, 0.15, 0.11, 0, 0], [1.06, 0.16, 0.11, 0, 0]]);
  loft(P.chest, 1, 6, [[1.04, 0.158, 0.11, 0, 0], [1.3, 0.2, 0.135, 0, 0], [1.475, 0.17, 0.1, 0, 0]]);
  loft(P.head, 0, 6, [[1.47, 0.06, 0.06, 0, 0], [1.61, 0.1, 0.11, 0, 0], [1.76, 0.1, 0.11, 0, 0]]);
  loft(P.head, 3, 6, [[1.66, 0.105, 0.09, 0, 0.045], [1.8, 0.1, 0.11, 0, 0.012]]);
  const flat = new BufferGeometry();
  flat.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  flat.setIndex(index);
  flat.computeVertexNormals();
  const geo = new InstancedBufferGeometry();
  geo.setIndex(flat.getIndex());
  geo.setAttribute('position', flat.getAttribute('position'));
  geo.setAttribute('normal', flat.getAttribute('normal'));
  geo.setAttribute('limb', new BufferAttribute(new Float32Array(limb), 4));
  return geo;
}

// The walk is worked out per vertex: each foot is planted and travels back under the hips at the walker's own pace,
// then swings through; the knee follows from where the foot has to be. Hips dip and rise, the trunk leans into a run
// and turns against the legs, and the arms swing opposite. A vertex near a joint goes partly with each bone.
const L1 = 0.42, L2 = 0.41, LEG_TOP = 0.92, ANKLE = 0.09; // m, body.js's pivots

function crowdMaterial(smooth = false) {
  const limb = attribute('limb', 'vec4'), inst = attribute('inst', 'vec4'), anim = attribute('anim', 'vec4');
  const phase = anim.x, amp = anim.y, pose = anim.z, lie = anim.w, slot = limb.y;
  const P = v => pose.greaterThan(v - 0.5).and(pose.lessThan(v + 0.5));
  const sitting = P(POSE.sit), phone = P(POSE.phone), talk = P(POSE.talk), shout = P(POSE.shout);
  const walkAmp = select(pose.lessThan(0.5), amp, float(0));
  const going = clamp(walkAmp.div(0.5), 0, 1), run = clamp(walkAmp.sub(0.8).div(0.35), 0, 1);
  const duty = mix(float(0.58), float(0.36), run); // of a stride that a foot is on the ground
  // as far as the walker moves while that foot is down (people.js _walkTo turns the phase to match)
  const travel = min(float(0.8), duty.mul(walkAmp.mul(0.44).add(0.72))).mul(going);
  const turns = phase.div(Math.PI * 2);
  // The hips: a walker vaults over a straight leg, highest as it passes underneath and lowest with both feet down; a
  // runner is lowest there instead. A few centimetres too low shows as a crouch, the legs being nearly straight.
  const low = float(1).sub(cos(turns.sub(duty.mul(0.5)).mul(Math.PI * 4))).mul(0.5); // 0 mid-stance, 1 between
  const rise = mix(low.mul(-0.056).sub(0.004), low.mul(0.02).sub(0.025), run).mul(going);
  const hipY = rise.add(LEG_TOP);
  const rightSide = part => { const is = v => part.equal(v); return is(5).or(is(6)).or(is(9)).or(is(10)).or(is(12)); };
  const right = smooth ? rightSide(limb.x).or(rightSide(limb.z)) : rightSide(limb.x);
  const leg = shift => {
    const u = fract(turns.add(shift)), down = u.lessThan(duty);
    const s = clamp(u.sub(duty).div(float(1).sub(duty)), 0, 1), arc = sin(s.mul(Math.PI));
    const ahead = select(down, float(0.5).sub(u.div(duty)), s.mul(s).mul(float(3).sub(s.mul(2))).sub(0.5)).mul(travel);
    const lift = select(down, float(0), arc.mul(run.mul(0.12).add(0.08))).mul(going);
    const h = hipY.sub(ANKLE).sub(lift);
    const d = clamp(ahead.mul(ahead).add(h.mul(h)).sqrt(), 0.2, L1 + L2 - 0.001);
    const beta = acos(clamp(d.mul(d).add(L1 * L1 - L2 * L2).div(d.mul(2 * L1)), -1, 1));
    const knee = acos(clamp(float(L1 * L1 + L2 * L2).sub(d.mul(d)).div(2 * L1 * L2), -1, 1));
    const thigh = atan(ahead.div(h)).add(beta), shin = knee.sub(Math.PI);
    const toe = select(down, float(0), arc.mul(-0.45)).mul(going);
    // arms go with the other leg: forward when this foot is behind
    const swing = cos(u.sub(0.04).mul(Math.PI * 2)).mul(walkAmp).mul(run.mul(-0.35).add(-0.45));
    return {
      thigh: select(sitting, float(1.5), thigh), shin: select(sitting, float(-1.5), shin),
      foot: select(sitting, float(0), toe.sub(thigh).sub(shin)), swing,
    };
  };
  const mine = leg(select(right, float(0.5), float(0)));
  const lean = walkAmp.mul(run.mul(0.08).add(0.03));
  const twist = cos(turns.mul(Math.PI * 2)).mul(walkAmp).mul(-0.11);

  const pivots = uniformArray(PIVOTS.map(p => new Vector3(...p)), 'vec3');
  const pivot = i => pivots.element(i.toInt());
  const trig = a => [cos(a), sin(a)];
  const rot = (p, o, [c, s]) => {
    const q = p.sub(o);
    return vec3(q.x, q.y.mul(c).sub(q.z.mul(s)), q.y.mul(s).add(q.z.mul(c))).add(o);
  };
  const about = (p, [c, s]) => { // round the upright axis
    return vec3(p.x.mul(c).add(p.z.mul(s)), p.y, p.z.mul(c).sub(p.x.mul(s)));
  };
  const zero = vec3(0, 0, 0);
  /** Position and normal of this vertex as the bone `part` would carry it. */
  const bone = part => {
    const is = v => part.equal(v);
    const isUA = is(3).or(is(5)), isFA = is(4).or(is(6)), isTh = is(7).or(is(9)), isSh = is(8).or(is(10)), isFt = is(11).or(is(12));
    const isHead = is(2), upper = part.greaterThan(0.5).and(part.lessThan(6.5));
    const { thigh, shin, foot, swing } = mine;
    let aUA = select(sitting, float(0.35), swing.sub(run.mul(0.2))); // running, the elbows go back
    aUA = select(phone.and(right), float(0.4), aUA);
    aUA = select(talk.and(right), sin(phase.mul(1.3)).mul(0.3).add(0.55), aUA);
    aUA = select(shout, sin(phase.add(select(right, float(Math.PI), float(0)))).mul(0.35).add(2.5), aUA);
    let aFA = run.mul(0.9).add(0.18).add(walkAmp.mul(0.2)).add(swing.mul(0.4));
    aFA = select(sitting, float(0.75), aFA);
    aFA = select(phone.and(right), float(1.7), aFA);
    aFA = select(talk.and(right), sin(phase.mul(1.9)).mul(0.4).add(1.2), aFA);
    aFA = select(shout, float(0.6), aFA);
    const aHead = select(phone, float(-0.4), select(talk, sin(phase.mul(0.9)).mul(0.08), lean.mul(0.7)));
    const own = select(isUA, aUA, select(isFA, aFA, select(isTh, thigh, select(isSh, shin, select(isFt, foot, select(isHead, aHead, float(0)))))));
    // then what hangs from it: the fore arm on the upper arm, the shin on the thigh, the foot on shin and thigh
    const p1 = select(isFA, select(right, float(5), float(3)), select(isSh, select(right, float(9), float(7)), select(isFt, select(right, float(10), float(8)), float(0))));
    const a1 = select(isFA, aUA, select(isSh, thigh, select(isFt, shin, float(0))));
    const p2 = select(right, float(9), float(7)), a2 = select(isFt, thigh, float(0));
    // and for all above the hips, the lean and the turn of the trunk
    const a3 = select(upper, lean.negate(), float(0)), a4 = select(upper, twist, float(0));
    const t0 = trig(own), t1 = trig(a1), t2 = trig(a2), t3 = trig(a3), t4 = trig(a4);
    const chain = (v, o, o1, o2, o3) => about(rot(rot(rot(rot(v, o, t0), o1, t1), o2, t2), o3, t3), t4);
    return {
      p: chain(positionGeometry, pivot(part), pivot(p1), pivot(p2), pivot(float(0))).add(vec3(0, select(sitting, float(0), rise), 0)),
      n: chain(normalGeometry, zero, zero, zero, zero),
    };
  };
  // only the models close by bend smoothly at their joints: far off, each vertex simply goes with its own bone
  const a = bone(limb.x), other = smooth ? bone(limb.z) : a, share = smooth ? limb.w : float(0);

  const heading = trig(inst.w), down = trig(lie);
  const turn = p => about(p, heading);
  const size = attribute('size', 'float');
  const p = rot(smooth ? mix(a.p, other.p, share) : a.p, vec3(0, 0.12, 0), down);
  // anyone almost in the lens is collapsed to a point (the shadow camera is far away, so shadows stay)
  const eyeY = clamp(cameraPosition.y, inst.y, inst.y.add(1.8));
  const inLens = cameraPosition.sub(vec3(inst.x, eyeY, inst.z)).length().lessThan(1.2);
  const position = select(inLens, inst.xyz, turn(p.mul(size)).add(inst.xyz));
  const n = turn(rot(smooth ? mix(a.n, other.n, share) : a.n, zero, down));

  const m = new MeshLambertNodeMaterial();
  m.positionNode = position;
  m.normalNode = transformNormalToView(varying(n)).normalize();
  const s = varying(slot);
  m.colorNode = select(s.lessThan(0.5), attribute('cSkin', 'vec3'),
    select(s.lessThan(1.5), attribute('cShirt', 'vec3'),
      select(s.lessThan(2.5), attribute('cPants', 'vec3'),
        select(s.lessThan(3.5), attribute('cHair', 'vec3'), vec3(0.025, 0.022, 0.02))))); // shoes
  return m;
}

const HEALTH = 100, DEADLY = 8, BODY_STAYS = 20; // two punches' worth, m/s of the player's car, s
const FIGHTERS = 0.35; // of those hurt, how many hit back
const CLOSE = 35; // m: nearer than this, the models
const REACH = 1.6; // m around a person's middle: raised arms, lying down
function upload(buffer, range, count) {
  range.count = count;
  buffer.updateRanges.length = 0;
  buffer.updateRanges.push(range);
  buffer.needsUpdate = true;
}

/** An instanced crowd of `count` people. set() places one, colour() dresses one, flush() uploads. */
export class Figures {
  constructor(scene, count) {
    const geo = this.geometry = crowdGeometry();
    geo.instanceCount = count;
    const dyn = n => { const a = new InstancedBufferAttribute(new Float32Array(count * n), n); a.setUsage(DynamicDrawUsage); return a; };
    this.inst = dyn(4); this.anim = dyn(4);
    geo.setAttribute('inst', this.inst);
    geo.setAttribute('anim', this.anim);
    // one buffer for all colours and the size: stays within the 8 vertex buffer limit
    this.look = new InstancedInterleavedBuffer(new Float32Array(count * 13), 13);
    ['cSkin', 'cShirt', 'cPants', 'cHair'].forEach((n, i) => geo.setAttribute(n, new InterleavedBufferAttribute(this.look, 3, i * 3)));
    geo.setAttribute('size', new InterleavedBufferAttribute(this.look, 1, 12));
    this.mesh = new Mesh(geo, crowdMaterial());
    this.mesh.frustumCulled = false; this.mesh.castShadow = true; this.mesh.receiveShadow = true;
    // this mesh is what set() writes to; two twins of it are drawn, with those in view and those casting into the
    // sun's near shadow map (cull.js)
    // two twins draw it: those in view and those casting into the sun's near shadow map. Close to the camera the
    // downloaded models take over from this plain shape, two kinds of them, once they have come in.
    this.eye = null; this.close = null;
    this.twins = !scene ? [] : [false, true].map((cast) => this._twin(scene, geo, count, cast));
    if (scene) addCulled(this);
    this._c = new Color();
  }
  _twin(scene, geo, count, cast, material = this.mesh.material) {
    const g = new InstancedBufferGeometry();
    g.setIndex(geo.index);
    for (const n of ['position', 'normal', 'limb']) g.setAttribute(n, geo.getAttribute(n));
    // static usage: with DynamicDrawUsage three uploads the whole buffer every frame
    const inst = new InstancedBufferAttribute(new Float32Array(count * 4), 4), anim = new InstancedBufferAttribute(new Float32Array(count * 4), 4), look = new InstancedInterleavedBuffer(new Float32Array(count * 13), 13);
    g.setAttribute('inst', inst);
    g.setAttribute('anim', anim);
    ['cSkin', 'cShirt', 'cPants', 'cHair'].forEach((n, i) => g.setAttribute(n, new InterleavedBufferAttribute(look, 3, i * 3)));
    g.setAttribute('size', new InterleavedBufferAttribute(look, 1, 12));
    g.instanceCount = 0;
    const mesh = new Mesh(g, material);
    mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.castShadow = cast; mesh.visible = false;
    mesh.userData.source = this.mesh;
    if (cast) mesh.layers.set(SHADOW_LAYER);
    scene.add(mesh);
    return { mesh, inst, anim, look, range: [{ start: 0, count: 0 }, { start: 0, count: 0 }, { start: 0, count: 0 }] };
  }
  /** The models for those near: data from people_models.js. Resolves when their shader is ready. */
  dress(scene, models, renderer, camera) {
    const count = this.inst.count;
    const smooth = crowdMaterial(true);
    this.close = [crowdModel(models.PLAIN), crowdModel(models.PACK)].map((g) => this._twin(scene, g, count, false, smooth));
    // built now, in the background, so that nothing stalls the first time someone comes close
    return Promise.all(!renderer?.compileAsync ? [] : this.close.map((t) => {
      t.mesh.visible = true;
      const done = renderer.compileAsync(t.mesh, camera, scene);
      t.mesh.visible = false;
      return done;
    })).catch((err) => console.warn('people shader', err));
  }
  /** Fills the twins for this frame's camera and shadow box (cullAll). */
  update(viewPlanes, castPlanes) {
    const near = this.close && this.eye;
    this._gather(this.twins[0], viewPlanes, near ? 0 : -1);
    if (this.close) for (let k = 0; k < 2; k++) this._gather(this.close[k], viewPlanes, near ? k + 1 : -2);
    this._gather(this.twins[1], castPlanes, -1);
  }
  /** `which`: -1 everyone, 0 those far, 1 and 2 those near in body one or two, -2 nobody. */
  _gather(t, P, which) {
    const A = this.inst.array, B = this.anim.array, L = this.look.array, eye = this.eye;
    const a = t.inst.array, b = t.anim.array, l = t.look.array;
    let n = 0;
    for (let i = 0, count = which === -2 ? 0 : this.geometry.instanceCount; i < count; i++) {
      const o = i * 4, x = A[o], y = A[o + 1] + 0.9, z = A[o + 2];
      // hidden, or wholly outside one of the four sides
      if (y < -400 || P[0] * x + P[1] * y + P[2] * z + P[3] < -REACH || P[4] * x + P[5] * y + P[6] * z + P[7] < -REACH
        || P[8] * x + P[9] * y + P[10] * z + P[11] < -REACH || P[12] * x + P[13] * y + P[14] * z + P[15] < -REACH) continue;
      if (which >= 0) {
        const near = (x - eye.x) ** 2 + (y - eye.y) ** 2 + (z - eye.z) ** 2 < CLOSE * CLOSE;
        if (which === 0 ? near : !near || (i % 3 === 0) !== (which === 2)) continue;
      }
      for (let k = 0; k < 4; k++) { a[n * 4 + k] = A[o + k]; b[n * 4 + k] = B[o + k]; }
      for (let k = 0; k < 13; k++) l[n * 13 + k] = L[i * 13 + k];
      n++;
    }
    t.mesh.geometry.instanceCount = n;
    // with none it is compiled at load but not drawn; the near ones have the same shader
    t.mesh.visible = this.mesh.visible && which !== -2 && (n > 0 || which < 1); // with none it is not drawn
    if (n) { upload(t.inst, t.range[0], n * 4); upload(t.anim, t.range[1], n * 4); upload(t.look, t.range[2], n * 13); }
  }
  colour(i, skin, shirt, pants, hair, size = 1) {
    const a = this.look.array, o = i * 13;
    for (const [k, hex] of [skin, shirt, pants, hair].entries()) { this._c.setHex(hex); a[o + k * 3] = this._c.r; a[o + k * 3 + 1] = this._c.g; a[o + k * 3 + 2] = this._c.b; }
    a[o + 12] = size;
    this.look.needsUpdate = true;
  }
  /** yaw uses the body.js convention (forward = -z at 0). */
  set(i, x, y, z, yaw, phase, amp, pose, lie) {
    const a = this.inst.array, b = this.anim.array, o = i * 4;
    a[o] = x; a[o + 1] = y; a[o + 2] = z; a[o + 3] = yaw;
    b[o] = phase; b[o + 1] += (amp - b[o + 1]) * 0.2; b[o + 2] = pose; b[o + 3] = lie; // the stride eases in and out
  }
  hide(i) { this.inst.array[i * 4 + 1] = -500; }
  flush() { this.inst.needsUpdate = true; this.anim.needsUpdate = true; }
}

const wrap = a => a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2));
const key = (x, z) => (Math.floor(x / 64) + 4096) * 16384 + Math.floor(z / 64) + 4096;

export class People {
  constructor(game) {
    this.game = game;
    this.figures = new Figures(game.scene, CROWD);
    if (game.scene && typeof window !== 'undefined') loadModels().then((m) => { for (const f of [this.figures, this.npc.figures]) f.dress(game.scene, m, game.renderer, game.camera); });
    this.list = [];
    for (let i = 0; i < CROWD; i++) {
      this.list.push({ i, state: null, x: 0, y: 0, z: 0, yaw: 0, vy: 0, vx: 0, vz: 0, phase: 0, amp: 0, pose: 0, lie: 0, size: 1,
        crossing: false, ty: undefined, e: 0, side: 1, s: 0, dir: 1, speed: 1.4, t: 0, tx: 0, tz: 0, node: -1, train: null, car: null, u: 0, v: 0, seat: 0, door: 0, plat: null, leg: 0, buddy: null, xw: null, end: 0, cool: 0, ox: 0, oz: 0, walled: false, hp: HEALTH, ground: 0, benched: false, foe: false });
      this.figures.hide(i);
    }
    const bench = boxes([
      [0, 0.45, 0, 1.6, 0.07, 0.45, 0x6b4a32], [0, 0.82, 0.24, 1.6, 0.35, 0.06, 0x6b4a32],
      [-0.7, 0.22, 0, 0.08, 0.45, 0.42, 0x2a2e31], [0.7, 0.22, 0, 0.08, 0.45, 0.42, 0x2a2e31],
    ]);
    this.benches = instanced(game.scene, bench, CROWD);
    this.at = new Map();           // node -> edges with pavements
    this.cells = new Map();        // 64 m cell -> edges whose middle is here (spawning)
    this.along = new Map();        // every cell an edge passes through, for finding the pavement nearby
    this.kept = new Map();         // edge -> what to take back out of those when its region goes
    this.shut = new WeakMap();     // edge -> the stretches of each side's pavement that lie on the rails (rails.js)
    this.walks = new Map();        // 64 m cell -> crosswalks with a kerb in it
    this.poles = new Map();        // 8 m cell -> [x, z, radius, ...] of trees, lamps and signal poles
    this.tilePoles = new Map();
    this.head = new Int32Array(512); this.next = new Int32Array(CROWD); // who is where, 2 m squares, anew each frame
    this.tileWalks = new Map();
    this.fair = new WeakMap();      // edge object -> [left, right] side fit to walk
    this.E = [];                   // edge objects taken in, by id
    this.jobs = game.jobs;         // run by traffic; without it everything is done at once
    this.target = STREET;
    this.fill = true;
    this.filling = 0;
    game.city.on('region', ev => this._region(ev));
    game.city.on('tile', ev => this._tile(ev));
    this.jobs?.flush(); // what is loaded at start is taken in at once
    this._off = { x: 0, z: 0 };
    this._p = new Vector3(); this._q = { x: 0, z: 0, nx: 0, nz: 0 }; this._dir = new Vector3(); this._v = new Vector3();
    this.seed = 991;
    this.last = null; this.frame = 0; this.platT = 0;
    this.doorSeen = new Set();
    this.npc = game.npc = new Npc(game, this);
  }

  rand() { this.seed = (this.seed * 16807) % 2147483647; return (this.seed - 1) / 2147483646; }
  pick(a) { return a[(this.rand() * a.length) | 0]; }

  /** Edge i has been taken in and is still the same road. */
  known(i) { const e = this.E[i]; return !!e && e === this.game.city.graph.edges[i]; }

  _queue(job) { if (this.jobs) this.jobs.add(job); else while (!job.next().done); }

  // the event only drops the walkers on roads that are going; the lists are worked through later, a few at a time
  _region(ev) {
    const g = this.game.city.graph, edges = new Int32Array(ev.edges);
    const objects = new Array(edges.length);
    for (let i = 0; i < edges.length; i++) objects[i] = g.edges[edges[i]];
    if (ev.type === 'remove') {
      const gone = new Set(edges);
      for (const p of this.list) if (p.state && p.e >= 0 && gone.has(p.e)) this.remove(p);
    }
    this._queue(this._regionJob(ev.type === 'add', edges, objects));
  }

  *_regionJob(add, edges, objects) {
    const g = this.game.city.graph;
    for (let j = 0; j < edges.length; j++) {
      if ((j & 31) === 31) yield;
      const i = edges[j], e = objects[j];
      if (!e) continue;
      if (!add) { if (this.E[i] === e) { this._removeEdge(i); this.E[i] = null; } continue; }
      if (g.edges[i] !== e) continue;
      this._removeEdge(i);
      this.E[i] = e;
      if (e.cls === 0 || e.cls === 1 || e.len < 8) continue; // no pavements on motorways
      this._shutStretches(e);
      for (const n of [e.a, e.b]) { let list = this.at.get(n); if (!list) this.at.set(n, list = []); list.push(i); }
      const cells = new Set();
      for (let k = 0; k + 3 < e.pts.length; k += 2) {
        const n = Math.ceil(Math.hypot(e.pts[k + 2] - e.pts[k], e.pts[k + 3] - e.pts[k + 1]) / 24) || 1;
        for (let s = 0; s <= n; s++) cells.add(key(e.pts[k] + (e.pts[k + 2] - e.pts[k]) * s / n, e.pts[k + 1] + (e.pts[k + 3] - e.pts[k + 1]) * s / n));
      }
      for (const c of cells) { let set = this.along.get(c); if (!set) this.along.set(c, set = new Set()); set.add(i); }
      const m = (e.pts.length >> 2) << 1, home = key(e.pts[m], e.pts[m + 1]);
      let cell = this.cells.get(home);
      if (!cell) this.cells.set(home, cell = { list: [], supply: 0 });
      const supply = Math.min(e.len, 300) * FOOT[e.cls] * (e.w < 6 ? 0.15 : 1); // alleys are mostly empty
      cell.list.push(i); cell.supply += supply;
      this.kept.set(i, { a: e.a, b: e.b, cells, home, supply });
    }
  }

  /** Decided once, as the edge is taken in: where along each side nobody walks, as [from, to, from, to ...]. */
  _shutStretches(e) {
    const p = e.pts, pad = e.w / 2 + 4;
    let x0 = p[0], x1 = p[0], z0 = p[1], z1 = p[1];
    for (let k = 2; k < p.length; k += 2) { x0 = Math.min(x0, p[k]); x1 = Math.max(x1, p[k]); z0 = Math.min(z0, p[k + 1]); z1 = Math.max(z1, p[k + 1]); }
    if (!railsNear(x0 - pad, z0 - pad, x1 + pad, z1 + pad)) return;
    const q = {}, sides = [[], []];
    for (let k = 0; k < 2; k++) for (let s = 0; s <= e.len; s += 0.5) {
      this._walkPoint(e, s, k ? 1 : -1, q);
      if (q.high || !onRails(q.x, q.z)) continue;
      const v = sides[k];
      if (v.length && s - 0.5 <= v[v.length - 1]) v[v.length - 1] = s + 0.5; else v.push(s - 0.5, s + 0.5);
    }
    if (sides[0].length || sides[1].length) this.shut.set(e, sides);
  }

  _isShut(e, side, s) {
    const v = this.shut.get(e)?.[side > 0 ? 1 : 0];
    if (v) for (let i = 0; i < v.length; i += 2) if (s >= v[i] && s <= v[i + 1]) return true;
    return false;
  }

  _removeEdge(i) {
    const k = this.kept.get(i);
    if (!k) return;
    for (const n of [k.a, k.b]) {
      const list = this.at.get(n), j = list?.indexOf(i) ?? -1;
      if (j >= 0) list.splice(j, 1);
      if (list && !list.length) this.at.delete(n);
    }
    for (const c of k.cells) { const set = this.along.get(c); set.delete(i); if (!set.size) this.along.delete(c); }
    const cell = this.cells.get(k.home);
    cell.list.splice(cell.list.indexOf(i), 1); cell.supply -= k.supply;
    if (!cell.list.length) this.cells.delete(k.home);
    this.kept.delete(i);
  }

  /** The crosswalks a tile paints at its signalled intersections, with a kerb point at each end. */
  _tile(ev) {
    this._queue(this._tileJob(ev.type, ev.key, ev.crossings));
    for (const [k, x] of this.tilePoles.get(ev.key) ?? []) {
      const list = this.poles.get(k), i = list?.indexOf(x) ?? -1;
      if (i >= 0) list.splice(i, 3);
      if (list && !list.length) this.poles.delete(k);
    }
    this.tilePoles.delete(ev.key);
    const t = ev.type === 'add' && this.game.city.tiles?.get(ev.key);
    if (t?.props) this._queue(this._poleJob(ev.key, t, t.props));
  }

  *_poleJob(key, t, props) {
    const mine = [];
    this.tilePoles.set(key, mine);
    for (const kind of ['trees', 'lamps', 'signals', 'cans', 'drums', 'benches']) {
      const m = props[kind]?.m;
      for (let i = 0; m && i < m.length; i += 16) {
        if ((i & 2047) === 0 && i) { yield; if (this.tilePoles.get(key) !== mine) return; }
        const cx = m[i + 12] + t.x0, cz = m[i + 14] + t.z0, r = kind === 'trees' ? Math.min(0.38, 0.17 * Math.hypot(m[i], m[i + 2])) : kind === 'cans' || kind === 'drums' ? 0.33 : kind === 'benches' ? 0.35 : 0.12;
        for (let end = kind === 'benches' ? -1 : 0; end <= (kind === 'benches' ? 1 : 0); end += 2) {   // a bench is long: one at each end
          const x = cx + m[i] * 0.55 * end, z = cz + m[i + 2] * 0.55 * end, k = poleKey(x, z);
          let list = this.poles.get(k);
          if (!list) this.poles.set(k, list = []);
          list.push(x, z, r); mine.push([k, x]);
        }
      }
    }
  }

  /** How far and which way person p, standing at (x, z), has to move to be out of everything: into this._off. */
  _clearOf(p, x, z) {
    const out = this._off;
    out.x = out.z = 0;
    const ix = Math.floor(x / 2), iz = Math.floor(z / 2);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (let j = this.head[bucket(ix + a, iz + b)]; j >= 0; j = this.next[j]) {
        const o = this.list[j];
        if (o === p || Math.abs(o.y - p.y) > 1.5) continue;
        let dx = x - (o.x + o.ox), dz = z - (o.z + o.oz), reach = BODY, share = 0.6;
        if (o.state === 'sit') { // a bench, long across the way the sitter faces
          const ux = Math.cos(o.yaw), uz = -Math.sin(o.yaw), t = Math.max(-0.75, Math.min(0.75, dx * ux + dz * uz));
          dx -= ux * t; dz -= uz * t; reach = 0.55; share = 1;
        }
        const d2 = dx * dx + dz * dz;
        if (d2 >= reach * reach) continue;
        let d = Math.sqrt(d2);
        if (d < 0.01) { dx = Math.cos(p.i * 2.4); dz = Math.sin(p.i * 2.4); d = 1; }
        const push = (reach - Math.sqrt(d2)) * share / d;
        // a little to the side as well, the same way round for both, so two meeting head on slip past
        out.x += (dx - dz * 0.5) * push; out.z += (dz + dx * 0.5) * push;
      }
    }
    if (p.y > 2) return out;
    for (let kx = Math.floor((x - 0.6) / 8), kx1 = Math.floor((x + 0.6) / 8); kx <= kx1; kx++)
    for (let kz = Math.floor((z - 0.6) / 8), kz1 = Math.floor((z + 0.6) / 8); kz <= kz1; kz++) {
      const list = this.poles.get((kx + 8192) * 16384 + kz + 8192);
      if (!list) continue;
      for (let i = 0; i < list.length; i += 3) {
        const dx = x - list[i], dz = z - list[i + 1], reach = list[i + 2] + 0.27, d2 = dx * dx + dz * dz;
        if (d2 >= reach * reach || d2 < 1e-6) continue;
        const d = Math.sqrt(d2), push = (reach - d) / d;
        out.x += (dx - dz * 0.6) * push; out.z += (dz + dx * 0.6) * push;
      }
    }
    const tr = this.game.traffic;
    if (tr?.hash) {
      const h = tr.hash, cs = h.cell;
      for (let cx = Math.floor((x - 7) / cs), x1 = Math.floor((x + 7) / cs); cx <= x1; cx++)
        for (let cz = Math.floor((z - 7) / cs), z1 = Math.floor((z + 7) / cs); cz <= z1; cz++)
          for (let id = h.head[h.key(cx, cz)]; id >= 0; id = h.next[id]) {
            const c = tr._ent(id), w = (c.type === 1 ? 1.3 : 0.93 + (c.dw || 0)) + 0.26;
            if (Math.abs(c.y - p.y) >= APART) continue;
            const along = (x - c.x) * c.hx + (z - c.z) * c.hz, right = (z - c.z) * c.hx - (x - c.x) * c.hz;
            const inA = c.half + 0.26 - Math.abs(along), inR = w - Math.abs(right);
            if (inA <= 0 || inR <= 0) continue;
            // out by the nearer face
            if (inR < inA) { const s = right < 0 ? -inR : inR; out.x -= c.hz * s; out.z += c.hx * s; }
            else { const s = along < 0 ? -inA : inA; out.x += c.hx * s; out.z += c.hz * s; }
          }
    }
    const P = this.game.player;
    if (P?.mode === 'foot' && Math.abs(P.pos.y - p.y) < 1.5) {
      const dx = x - P.pos.x, dz = z - P.pos.z, d = Math.hypot(dx, dz);
      if (d < 0.6 && d > 1e-3) { out.x += dx / d * (0.6 - d); out.z += dz / d * (0.6 - d); }
    }
    return out;
  }

  /** Whoever would be inside someone or something is drawn (and stays) a step aside until the way is clear. */
  _avoid(dt, p) {
    if (p.state === 'ride' || p.state === 'alight' || p.state === 'knocked' || p.state === 'dead' || p.state === 'sit' || (p.state === 'board' && p.leg)) { p.ox = p.oz = 0; return; }
    if (p.ox || p.oz) {
      const ease = Math.exp(-0.9 * dt);
      p.ox *= ease; p.oz *= ease;
      if (Math.abs(p.ox) + Math.abs(p.oz) < 0.01) p.ox = p.oz = 0;
    }
    const push = this._clearOf(p, p.x + p.ox, p.z + p.oz), l = Math.hypot(push.x, push.z);
    if (l > 0) {
      const k = Math.min(1, (0.02 + 3.5 * dt) / l);
      p.ox += push.x * k; p.oz += push.z * k;
      const far = Math.hypot(p.ox, p.oz);
      if (far > 1.6) { p.ox *= 1.6 / far; p.oz *= 1.6 / far; }
    }
    if (p.plat) { // never towards the platform edge
      const nx = -p.plat.dirz, nz = p.plat.dirx, in_ = p.ox * nx + p.oz * nz;
      if (in_ < -0.1) { p.ox -= nx * (in_ + 0.1); p.oz -= nz * (in_ + 0.1); }
    }
    const col = this.game.col;
    if (col && (p.walled || p.ox || p.oz || ((this.frame + p.i) & 15) === 0)) {
      const x = p.x + p.ox, z = p.z + p.oz, v = this._v;
      v.set(x, p.y, z);
      p.walled = col.push(v, 0.2, p.y + 0.5, p.y + 1.5);
      if (p.walled) { p.ox += v.x - x; p.oz += v.z - z; }
      // and never off the kerb to make room
      else if ((p.ox || p.oz) && p.y < 2 && !p.crossing && !p.hurry && !this._paved(x, z) && this._paved(p.x, p.z)) { p.ox *= 0.5; p.oz *= 0.5; }
    }
  }

  *_tileJob(type, tile, crossings) {
    for (const w of this.tileWalks.get(tile) ?? []) {
      for (const q of [w.a, w.b]) {
        const k = key(q[0], q[1]), list = this.walks.get(k), j = list?.indexOf(w) ?? -1;
        if (j >= 0) list.splice(j, 1);
        if (list && !list.length) this.walks.delete(k);
      }
      w.gone = true;
    }
    this.tileWalks.delete(tile);
    if (type !== 'add') return;
    const mine = [];
    this.tileWalks.set(tile, mine);
    let done = 0;
    for (const c of crossings ?? []) {
      if ((++done & 1) === 0) yield;
      const along = (d, lat) => [c.x + c.dx * d - c.dz * lat, c.z + c.dz * d + c.dx * lat];
      const kerb = (lat, out) => {
        for (let k = 1.1; k < 5; k += 0.6) {
          const p = along(c.D + 1.4, lat + out * k);
          if (this._paved(p[0], p[1])) return p;
        }
        return null;
      };
      const a = kerb(c.lo, -1), b = kerb(c.hi, 1);
      if (!a || !b) continue;
      const walk = { a, b, x: c.x, z: c.z, node: -1, gone: false };
      for (const p of [a, b]) {
        const k = key(p[0], p[1]);
        if (!this.walks.has(k)) this.walks.set(k, []);
        this.walks.get(k).push(walk);
      }
      mine.push(walk);
    }
  }

  /** The signalled node a crosswalk belongs to, or -1. */
  _walkNode(w) {
    const g = this.game.city.graph;
    if (w.node >= 0 && g.owner[w.node] >= 0 && g.out[w.node].length) return w.node;
    let best = -1, bd = 60 * 60;
    for (let dx = -64; dx <= 64; dx += 64) for (let dz = -64; dz <= 64; dz += 64) {
      for (const i of this.along.get(key(w.x + dx, w.z + dz)) ?? []) {
        if (!this.known(i)) continue;
        const e = g.edges[i];
        for (let end = 0; end < 2; end++) {
          const n = end ? e.b : e.a, d = (g.nx[n] - w.x) ** 2 + (g.nz[n] - w.z) ** 2;
          if (d < bd && g.owner[n] >= 0) { bd = d; best = n; }
        }
      }
    }
    return w.node = best;
  }

  /** Room the pavement needs to keep clear of the junction at node n. */
  _inset(n) {
    const list = this.at.get(n);
    if (!list || list.length < 2) return 0;
    let w = 0;
    for (const i of list) if (this.known(i)) w = Math.max(w, this.game.city.graph.edges[i].w);
    return w / 2 + 2.5;
  }

  _density(x, z) {
    let sum = 0;
    for (let dx = -128; dx <= 128; dx += 64) for (let dz = -128; dz <= 128; dz += 64) sum += this.cells.get(key(x + dx, z + dz))?.supply ?? 0;
    return Math.min(STREET, Math.round(sum * PER_METRE));
  }

  /** Head for a crosswalk whose kerb is within r metres along the pavement. */
  _useWalk(p, r) {
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const list = this.walks.get(key(p.x + dx * r, p.z + dz * r));
      if (!list) continue;
      for (const w of list) for (let end = 0; end < 2; end++) {
        const q = end ? w.b : w.a;
        if (Math.hypot(q[0] - p.x, q[1] - p.z) > r || this._roadOn(p.x, p.z, q[0], q[1]) > 1 || this._walkNode(w) < 0) continue;
        if (railsBetween(p.x, p.z, q[0], q[1]) || railsBetween(w.a[0], w.a[1], w.b[0], w.b[1])) continue;
        p.state = 'cross'; p.xw = w; p.end = end; p.leg = 0; p.t = 0; p.e = -1; p.crossing = true;
        return true;
      }
    }
    return false;
  }

  _cross(p, dt) {
    const w = p.xw, from = p.end ? w.b : w.a, to = p.end ? w.a : w.b;
    p.t += dt;
    if (p.leg === 0) {
      if (this._walkTo(p, from[0], from[1], p.speed, dt) < 0.2) { p.leg = 1; p.t = 0; }
    } else if (p.leg === 1) {
      const dx = to[0] - from[0], dz = to[1] - from[1];
      p.amp *= Math.exp(-8 * dt);
      p.yaw += wrap(Math.atan2(-dx, -dz) - p.yaw) * Math.min(1, dt * 5);
      // go with the parallel traffic, at the start of its green
      const node = w.gone ? -1 : this._walkNode(w), s = node < 0 ? 0 : this.game.city.signal(node, dx, dz);
      if (s === 0 && p.t > 0.5) p.leg = 2;
    } else if (this._walkTo(p, to[0], to[1], p.speed * 1.2, dt) < 0.2) {
      p.cool = 12;
      this._rejoin(p);
      return;
    }
    const y = this.game.col?.floor(p.x, p.z, 0.6) ?? 0.12;
    if (y > -0.4) p.y += (y - p.y) * Math.min(1, dt * 12);
  }

  /** A level crossing: nobody steps onto a closed one; whoever is on it keeps going, faster when it is closed. */
  _tracks(tracks, p, x0, z0, s0, e0, dt) {
    if (!tracks.at(p.x, p.z, 0.6)) return;
    if (p.state === 'phone' || p.state === 'chat' || p.state === 'sit') { p.state = 'walk'; p.pose = 0; p.cool = 8; } // no lingering there (nor stopping as they step on: still held back below)
    const site = tracks.at(p.x, p.z, 0.6, true);
    if (site && p.state === 'cross' && p.leg === 1) p.leg = 2; // no waiting for a green on the tracks
    if (!site || this._halt(tracks, site, p, x0, z0, s0, e0) || (p.state !== 'walk' && p.state !== 'cross')) return;
    const x = p.x, z = p.z, s = p.s, e = p.e;
    this._step(p, dt); // a second step: they hurry
    this._halt(tracks, site, p, x, z, s, e);
  }

  // not onto a closed crossing, nor from a clear spot on it into a train's way: puts them back where they stood
  _halt(tracks, site, p, x0, z0, s0, e0) {
    // a crossing worked as one with others (two tracks a little apart) is judged as one
    const g = site.group;
    let was = false, now = false, rail = false;
    for (let i = 0; i < g.length; i++) {
      was ||= tracks.inside(g[i], x0, z0, 0.6);
      now ||= tracks.onRail(g[i], p.x, p.z);
      rail ||= tracks.onRail(g[i], x0, z0);
    }
    if (was && !(now && !rail)) return false;
    p.x = x0; p.z = z0; p.amp = 0;
    if (p.e === e0) p.s = s0;
    return true;
  }

  /** Pavement point at arc length s of edge e, on side ±1. */
  _walkPoint(e, s, side, out) {
    const p = e.pts;
    let i = 0, rest = s, l = 0;
    for (;;) {
      l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
      if (rest <= l || i + 4 >= p.length) break;
      rest -= l; i += 2;
    }
    const dx = (p[i + 2] - p[i]) / (l || 1), dz = (p[i + 3] - p[i + 1]) / (l || 1), off = side * (e.w / 2 + 1.8);
    out.cx = p[i] + dx * rest; out.cz = p[i + 1] + dz * rest;
    out.x = out.cx - dz * off; out.z = out.cz + dx * off;
    out.dx = dx; out.dz = dz;
    out.high = !!e.lv && Math.abs(level.at(e, s)) > 0.6; // up on a ramp or a deck, or under the ground: nobody walks there
    return out;
  }

  /** Pavement, plaza or grass (y 0.12) - never the carriageway, water or indoors. */
  _paved(x, z) {
    const col = this.game.col;
    if (!col) return true;
    const y = col.floor(x, z, 0.6);
    return y > 0.08 && y < 0.3;
  }

  /** Whether one side of a street is pavement for most of its length. Some run along a second carriageway instead. */
  _fair(e, side) {
    let known = this.fair.get(e);
    if (!known) this.fair.set(e, known = [undefined, undefined]);
    const k = side > 0 ? 1 : 0;
    if (known[k] !== undefined) return known[k];
    const q = {}, cut = Math.min(9, e.len * 0.3);
    let on = 0, all = 0;
    for (let s = cut; s <= e.len - cut; s += 4) {
      this._walkPoint(e, s, side, q);
      if (!ready(this.game, q.x, q.z)) return true; // not all there yet: judge another time
      all++;
      if (this._paved(q.x, q.z)) on++;
    }
    return known[k] = on >= all * 0.7;
  }

  /** Height of walkable pavement at a walk point, or null if it is road, water or behind a wall. */
  _ground(q) {
    const col = this.game.col;
    if (q.high) return null;
    if (!col) return 0.12;
    if (!this._paved(q.x, q.z)) return null;
    const y = col.floor(q.x, q.z, 0.6);
    const dx = q.x - q.cx, dz = q.z - q.cz, d = Math.hypot(dx, dz);
    if (d > 0.1 && col.ray(q.cx, y + 1.2, q.cz, dx / d, 0, dz / d, d + 0.3) < d + 0.25) return null;
    return y;
  }

  /** How many metres of the straight walk a -> b are on the road. */
  _roadOn(ax, az, bx, bz) {
    const d = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(d / 1.5));
    let off = 0;
    for (let i = 1; i < n; i++) if (!this._paved(ax + (bx - ax) * i / n, az + (bz - az) * i / n)) off += d / n;
    return off;
  }

  _crowded(x, z, r) {
    for (const o of this.list) if (o.state && Math.abs(o.x - x) < r && Math.abs(o.z - z) < r && o.y < 2) return true;
    return false;
  }

  _free() { for (const p of this.list) if (!p.state) return p; return null; }

  _dress(p) {
    p.size = 0.92 + this.rand() * 0.14;
    this.figures.colour(p.i, this.pick(SKIN), this.pick(SHIRTS), this.pick(PANTS), this.pick(HAIR), p.size);
  }

  _reset(p, state) {
    p.ox = p.oz = 0; p.walled = false;
    p.hp = HEALTH; p.foe = false;
    p.state = state; p.crossing = false; p.ty = undefined; p.t = 0; p.lie = 0; p.pose = 0; p.amp = 0; p.vx = p.vz = p.vy = 0; p.train = p.car = p.plat = null; p.buddy = null; p.seat = p.door = 0;
    p.phase = this.rand() * 6.28;
    this._dress(p);
  }

  remove(p) {
    if (p.state === 'sit' || p.benched) { this.benches.instanceMatrix.array.fill(0, p.i * 16, p.i * 16 + 16); this.benches.instanceMatrix.needsUpdate = true; p.benched = false; }
    p.state = null;
    p.search = null;
    this.figures.hide(p.i);
  }

  _spawnStreet(fx, fz, cx, cz, anywhere) {
    const g = this.game.city.graph;
    let ei, e, s, side, q, up = false;
    // A try that lands up on a ramp or a deck, where nobody walks, goes on until it finds a place down on the ground
    // around: the people those stretches would have had are on the pavements nearby instead.
    for (let go = 0; ; go++) {
      if (go === GOES) return;
      const cell = this.cells.get(key(fx + (this.rand() - 0.5) * (up ? FAR * 2 : 240), fz + (this.rand() - 0.5) * (up ? FAR * 2 : 240)));
      if (cell) {
        ei = cell.list[(this.rand() * cell.list.length) | 0]; e = g.edges[ei];
        if (this.known(ei) && this.rand() * 200 <= Math.min(e.len, 200) * FOOT[e.cls] * (e.w < 6 ? 0.15 : 1)) {
          s = this.rand() * e.len; side = this.rand() < 0.5 ? -1 : 1;
          q = this._walkPoint(e, s, side, this._q);
          const dx = q.x - fx, dz = q.z - fz, d = Math.hypot(dx, dz);
          if (!(d > (up ? FAR : 125) || d < 9 || (!anywhere && (d < 30 || (d < 80 && dx * cx + dz * cz > -0.2 * d))))) {
            if (!q.high && !this._full(ei, e)) break;
            up = true;
          }
        }
      }
      if (!up) return;
    }
    if (!ready(this.game, q.x, q.z) || !this._fair(e, side)) return;
    if (this.game.train?.crossings?.at(q.x, q.z, 1) || this._isShut(e, side, s)) return;
    const y = this._ground(this._walkPoint(e, s, side, q));
    if (y === null || this._crowded(q.x, q.z, 3.5)) return;
    const p = this._free();
    if (!p) return;
    this._reset(p, 'walk');
    p.e = ei; p.side = side; p.s = s; p.dir = this.rand() < 0.5 ? -1 : 1;
    p.x = q.x; p.z = q.z; p.y = y; p.speed = 1.1 + this.rand() * 0.7;
    p.yaw = Math.atan2(-q.dx * p.dir, -q.dz * p.dir);
    const r = this.rand();
    if (r < 0.05) { p.state = 'phone'; p.t = 5 + this.rand() * 12; }
    else if (r < 0.1 && !this.game.traffic?.buses?.placed.some((o) => Math.hypot(o.x - q.x, o.z - q.z) < 8)) { // no bench of theirs by a shelter
      p.state = 'sit';
      p.yaw = Math.atan2((q.x - q.cx), (q.z - q.cz)); // facing the street
      putMatrix(this.benches.instanceMatrix.array, p.i, p.x, p.y, p.z, Math.sin(p.yaw), Math.cos(p.yaw));
      this.benches.instanceMatrix.needsUpdate = true;
    } else if (r < 0.17) {
      const o = this._free();
      if (!o || !this._paved(p.x + q.dx * 0.95, p.z + q.dz * 0.95) || onRails(p.x + q.dx * 0.95, p.z + q.dz * 0.95)) return;
      this._reset(o, 'chat');
      o.e = ei; o.side = side; o.s = s; o.dir = p.dir; o.speed = p.speed;
      o.x = p.x + q.dx * 0.95; o.z = p.z + q.dz * 0.95; o.y = y;
      p.state = 'chat';
      p.yaw = Math.atan2(-q.dx, -q.dz); o.yaw = Math.atan2(q.dx, q.dz);
      p.buddy = o; o.buddy = p;
      p.t = o.t = 8 + this.rand() * 25;
    }
  }

  /** Whether street ei has as many walkers as one gets, so that those sent on from raised stretches do not pile onto it. */
  _full(ei, e) {
    let n = 0;
    for (const o of this.list) if (o.state && !o.plat && o.e === ei) n++;
    return n >= Math.min(FULL, Math.ceil(e.len * PER_STREET));
  }

  /** Up to `tries` attempts at filling the pavements; returns how many are still wanted. */
  _spawn(tries, anywhere) {
    let street = 0;
    for (const p of this.list) if (p.state && !p.plat && p.state !== 'ride' && p.state !== 'alight') street++;
    const stop = clock.now() + 0.7;
    for (; tries > 0 && street < this.target && clock.now() < stop; tries--) {
      const before = this._free();
      this._spawnStreet(this._fx, this._fz, this._cx, this._cz, anywhere);
      if (before?.state) street++;
    }
    return this.target - street;
  }
  *_fillJob() {
    while (this.filling > 0 && this._spawn(8, true) > 0) { this.filling = Math.max(0, this.filling - 8); yield; }
    this.filling = 0;
  }

  /** The driver of a car the player just took: gets out, shouts, then walks off. */
  driverOut(x, z, hx, hz) {
    let p = this._free();
    if (!p) { p = this.list.find(p => p.state === 'walk'); if (!p) return; this.remove(p); }
    this._reset(p, 'angry');
    p.x = x + hz * 1.7; p.z = z - hx * 1.7; p.y = this.game.col?.floor(p.x, p.z, 0.6) ?? 0.02; p.t = 4.5;
    p.yaw = Math.atan2(hz, -hx);
    p.e = -1;
    this.game.audio?.shout?.(x, z);
    this.game.hud?.toast?.(this.pick(['Driver: Hey! That is my car!', 'Driver: Are you kidding me?', 'Driver: I just washed that!', 'Driver: Somebody stop them!']));
  }

  /** Sends p looking for the nearest pavement to carry on walking from. It is a search, so it is queued. */
  _rejoin(p) {
    if (p.search) return;
    const token = p.search = { state: p.state, t: p.t };
    this._queue(this._rejoinJob(p, token));
  }

  *_rejoinJob(p, token) {
    const g = this.game.city.graph, at = { x: 0, z: 0, nx: 0, nz: 0 }, x = p.x, z = p.z;
    let best = -1, bd = Infinity, bs = 0, side = 1, n = 0;
    // over before it was needed: removed, or doing something else by now (knocked down again)
    const stale = () => p.search !== token || p.state !== token.state || (p.state === 'knocked' && p.t < token.t);
    for (let dx = -64; dx <= 64; dx += 64) for (let dz = -64; dz <= 64; dz += 64) {
      for (const i of [...this.along.get(key(x + dx, z + dz)) ?? []]) {
        if (!this.known(i)) continue;
        const e = g.edges[i];
        for (let s = 0; s <= e.len; s += 4) for (let k = -1; k <= 1; k += 2) {
          if ((++n & 63) === 0) {
            yield;
            if (stale() || !this.known(i) || g.edges[i] !== e) { if (p.search === token) p.search = null; return; }
          }
          const q = this._walkPoint(e, s, k, at);
          let d = (q.x - x) ** 2 + (q.z - z) ** 2;
          if (d >= bd || !this._paved(q.x, q.z) || !this._fair(e, k) || this._isShut(e, k, s) || railsBetween(x, z, q.x, q.z)) continue;
          // a point reached without stepping into the road counts as much nearer
          if (this._roadOn(x, z, q.x, q.z) > 1) d += 3600;
          d += this.rand() * 25; // so that people coming off one kerb do not all head for one spot
          if (d < bd) { bd = d; best = i; bs = s; side = k; }
        }
      }
    }
    if (stale()) { if (p.search === token) p.search = null; return; }
    p.search = null;
    if (!this.known(best)) return this.remove(p);
    p.e = best; p.s = bs; p.side = side; p.state = 'walk'; p.ty = undefined; p.crossing = false; p.pose = 0; p.speed = 1.3;
  }

  _nextEdge(p) {
    const g = this.game.city.graph, e = g.edges[p.e], node = p.dir > 0 ? e.b : e.a;
    const signed = g.owner[node] >= 0;
    if (signed && p.cool <= 0 && this.rand() < 0.4 && this._useWalk(p, 12)) return;
    const list = this.at.get(node) ?? [], inset = this._inset(node);
    const here = this._walkPoint(e, p.s, p.side, this._q), ex = here.dx, ez = here.dz;
    let count = 0, pick = -1, pickS = 0, pickSide = 1, pickRoad = 0;
    for (const ei of list) {
      if (ei === p.e || !this.known(ei)) continue;
      const n = g.edges[ei], dir = n.a === node ? 1 : -1;
      const s = dir > 0 ? Math.min(inset, n.len * 0.45) : Math.max(n.len - inset, n.len * 0.55);
      for (let side = -1; side <= 1; side += 2) {
        if (!this._fair(n, side)) continue;
        const q = this._walkPoint(n, s, side, this._q), qx = q.x, qz = q.z;
        if (this._ground(q) === null || this._isShut(n, side, s) || railsBetween(p.x, p.z, qx, qz)) continue;
        const d = Math.hypot(qx - p.x, qz - p.z), road = this._roadOn(p.x, p.z, qx, qz);
        if (d > 45 || (signed && road > 1)) continue;
        if (road > 1) {
          // only square across: along the street we are on, or straight over it
          const c = Math.abs((qx - p.x) * ex + (qz - p.z) * ez) / d;
          if (d > 32 || (c > 0.35 && c < 0.93)) continue;
        }
        const weight = road > 1 ? 0.5 : 1;
        count += weight;
        if (this.rand() * count < weight) { pick = ei; pickS = s; pickSide = side; pickRoad = road; }
      }
    }
    if (pick < 0) { if (!signed || !this._useWalk(p, 14)) p.dir = -p.dir; return; }
    p.e = pick; p.s = pickS; p.side = pickSide; p.dir = g.edges[pick].a === node ? 1 : -1;
    p.crossing = pickRoad > 1;
  }

  _walkTo(p, x, z, speed, dt) {
    const dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz);
    const step = Math.min(d, speed * dt);
    if (d > 1e-3) {
      p.x += dx / d * step; p.z += dz / d * step;
      if (d > 0.05) p.yaw += wrap(Math.atan2(-dx, -dz) - p.yaw) * Math.min(1, dt * 8);
    }
    p.amp += (Math.min(1.15, speed * 0.55) - p.amp) * Math.min(1, dt * 8);
    // stride length grows with speed so feet match the ground
    p.phase += step / (0.72 + speed * 0.24) * Math.PI * 2;
    p.pose = 0;
    return d - step;
  }

  _walk(p, dt) {
    const g = this.game.city.graph, e = g.edges[p.e];
    let q = this._walkPoint(e, p.s, p.side, this._q);
    const off = Math.hypot(q.x - p.x, q.z - p.z), was = p.s;
    if (off < 0.5) {
      p.crossing = false;
      p.s += p.dir * p.speed * dt;
      const inA = Math.min(this._inset(e.a), e.len * 0.4), inB = Math.min(this._inset(e.b), e.len * 0.4);
      if ((p.dir > 0 && p.s > e.len - inB) || (p.dir < 0 && p.s < inA)) { this._nextEdge(p); return; }
      q = this._walkPoint(e, p.s, p.side, this._q);
    }
    // where the pavement line crosses a road mouth with no junction, hurry over it
    if (((this.frame + p.i) & 7) === 0) p.hurry = !this._paved(p.x, p.z);
    if (p.hurry) { p.s += p.dir * p.speed * (off < 0.5 ? 1.2 * dt : 0); q = this._walkPoint(e, p.s, p.side, this._q); }
    // at a stretch on the rails they turn round
    if (this._isShut(e, p.side, p.s) && !this._isShut(e, p.side, was)) { p.s = was; p.dir = -p.dir; q = this._walkPoint(e, p.s, p.side, this._q); }
    this._walkTo(p, q.x, q.z, p.hurry ? p.speed * 2.4 : off > 0.5 ? p.speed * 1.15 : p.speed * 1.02, dt);
    p.cool -= dt;
    // passing a crosswalk: sometimes use it
    if (((this.frame + p.i) & 15) === 0 && p.cool <= 0 && off < 0.5 && this.rand() < 0.3 && this._useWalk(p, 3)) return;
    // staggered: follow the kerb height and turn back from water and walls
    if (((this.frame + p.i) & 7) === 0) {
      if (off < 0.5) {
        const s = p.s + p.dir * 1.5;
        const ahead = this._walkPoint(e, Math.max(0, Math.min(e.len, s)), p.side, this._q);
        if (this._ground(ahead) === null) {
          // an alley or driveway mouth may be stepped over; anything wider means turn back
          const far = this._walkPoint(e, Math.max(0, Math.min(e.len, s + p.dir * 7)), p.side, this._q);
          if (this._ground(far) === null) p.dir = -p.dir;
        }
      }
      const y = this.game.col?.floor(p.x, p.z, 0.6) ?? 0.12;
      if (y > -0.4) p.ty = y;
    }
    if (p.ty !== undefined) p.y += (p.ty - p.y) * Math.min(1, dt * 12);
    if (this.rand() < dt * 0.004 && !p.crossing && this._paved(p.x, p.z)) { p.state = 'phone'; p.t = 4 + this.rand() * 8; }
  }

  /** The player's blow from (x, y, z) towards (dx, dz): whoever is nearest in front takes it. */
  punch(x, y, z, dx, dz, hurt = 50, reach = 1.9) {
    let best = null, bd = reach;
    for (const p of this.list) {
      if (!this._target(p) || Math.abs(p.y - y) > 1.2) continue;
      const ex = p.x - x, ez = p.z - z, d = Math.hypot(ex, ez);
      if (d >= bd || (d > 0.8 && (ex * dx + ez * dz) / d < 0.5)) continue;
      best = p; bd = d;
    }
    if (best) this.damage(best, hurt, dx, dz);
    return best;
  }

  _target(p) { return !!p.state && p.state !== 'dead' && p.state !== 'ride' && p.state !== 'alight'; }

  /** The first person on the ray (o, unit d) within max: { person, t, head }, or null. */
  aimed(o, d, max) {
    let best = null, bt = max, high = false;
    const flat = d.x * d.x + d.z * d.z || 1;
    for (const p of this.list) {
      if (!this._target(p)) continue;
      // nearest the upright line through them, then whether the bullet passes between their feet and head
      const t = ((p.x - o.x) * d.x + (p.z - o.z) * d.z) / flat;
      if (t < 0 || t >= bt || Math.hypot(o.x + d.x * t - p.x, o.z + d.z * t - p.z) > 0.38) continue;
      const h = o.y + d.y * t - p.y;
      const top = p.state === 'knocked' ? 0.8 : p.state === 'sit' ? 1.4 : 1.85;
      if (h < 0 || h > top) continue;
      best = p; bt = t; high = top > 1 && h > top - 0.33;
    }
    return best ? { person: best, t: bt, head: high } : null;
  }

  /** Harm to one of them, pushed towards (dx, dz). Some who live through it come for the player. */
  damage(p, n, dx, dz) {
    if ((p.hp -= n) <= 0) { this.kill(p, dx * 3, dz * 3); return; }
    if (p.plat || p.train || p.state === 'leave' || p.y >= 2) return; // on a platform they only take it
    if (p.state === 'sit') p.benched = true;
    if (p.state !== 'fight') p.foe = this.rand() < FIGHTERS;
    p.state = 'knocked'; p.t = 0; p.vx = dx * 3; p.vz = dz * 3; p.vy = 2;
    p.yaw = Math.atan2(dx, dz);
  }

  /** A shot at (x, z): everyone on the street within r makes off. */
  panic(x, z, r) {
    for (const p of this.list) {
      if (p.state !== 'walk' && p.state !== 'chat' && p.state !== 'phone' && p.state !== 'sit' && p.state !== 'run') continue;
      if (p.plat || p.y >= 2) continue;
      const ex = p.x - x, ez = p.z - z, d = Math.hypot(ex, ez);
      if (d > r) continue;
      if (p.state === 'sit') p.benched = true;
      if (p.buddy) { p.buddy.buddy = null; p.buddy.t = 0; p.buddy = null; }
      p.state = 'run'; p.t = 2 + this.rand() * 2; p.vx = ex / (d || 1) * 6; p.vz = ez / (d || 1) * 6; p.vy = 0;
    }
  }

  /** Dead where they are (thrown at vx, vz), and their money is the player's. */
  kill(p, vx, vz) {
    if (p.state === 'sit') p.benched = true;
    if (p.buddy) { p.buddy.buddy = null; p.buddy.t = 0; p.buddy = null; }
    // the floor under them: knocked down, they may be in the air
    p.ground = p.state === 'knocked' || p.state === 'run' ? p.ty ?? 0.12 : p.y;
    p.state = 'dead'; p.t = 0; p.vx = vx; p.vz = vz; p.vy = 2; p.amp = 0; p.pose = 0; p.search = null;
    const n = 5 + Math.floor(this.rand() * 36);
    earn(this.game, n);
    this.game.hud?.toast?.(`+$${n}`);
    this.game.audio?.chime?.('check');
  }

  /** Jump clear of cars and a sprinting player; get knocked down if a car arrives anyway. */
  _danger(p) {
    if (p.y > 2 || p.state === 'knocked' || p.state === 'dead') return;
    const tr = this.game.traffic, P = this.game.player;
    let ax = 0, az = 0, hit = 0, hvx = 0, hvz = 0, mine = false;
    const test = (x, z, vx, vz, reach) => {
      const dx = p.x - x, dz = p.z - z, d = Math.hypot(dx, dz), v = Math.hypot(vx, vz);
      if (v < 2.5) return;
      if (d < reach * 0.55) { hit = v; hvx = vx; hvz = vz; return; }
      const along = (dx * vx + dz * vz) / v, lat = (dz * vx - dx * vz) / v;
      if (along > 0 && along < 2 + v * 0.6 && Math.abs(lat) < reach) { const s = Math.sign(lat || 1); ax = -vz / v * s; az = vx / v * s; }
    };
    if (tr?.hash) {
      const h = tr.hash, cs = h.cell;
      for (let ix = Math.floor((p.x - 10) / cs); ix <= Math.floor((p.x + 10) / cs); ix++)
        for (let iz = Math.floor((p.z - 10) / cs); iz <= Math.floor((p.z + 10) / cs); iz++)
          for (let id = h.head[h.key(ix, iz)]; id >= 0; id = h.next[id]) {
            if (id >= tr.total) continue;
            const c = tr.cars[id];
            if (c.active && Math.abs(c.y - p.y) < APART) test(c.x, c.z, c.vx, c.vz, c.half + 0.2);
          }
    }
    if (P) {
      const v = P.mode === 'car' ? P.vehicle : null;
      if (v) {
        if (Math.abs(v.pos.y - p.y) < APART) {
          const before = hit;
          hit = 0;
          test(v.pos.x, v.pos.z, v.vel.x, v.vel.z, 2.6);
          if (hit) mine = true; else hit = before;
        }
      }
      else if (P.mode === 'foot' && Math.abs(P.pos.y - p.y) < 1.5 && Math.hypot(P.vel.x, P.vel.z) > 8) {
        const dx = p.x - P.pos.x, dz = p.z - P.pos.z, d = Math.hypot(dx, dz);
        if (d < 2.2 && dx * P.vel.x + dz * P.vel.z > 0) { ax = dx / (d || 1); az = dz / (d || 1); }
      }
    }
    if (p.state === 'sit') this.benches.instanceMatrix.needsUpdate = true;
    if (mine && hit >= DEADLY) this.kill(p, hvx * 0.6, hvz * 0.6);
    else if (hit) {
      p.state = 'knocked'; p.t = 0; p.vx = hvx * 0.6; p.vz = hvz * 0.6; p.vy = 3;
      p.yaw = Math.atan2(-hvx, -hvz) + Math.PI;
    } else if ((ax || az) && p.state !== 'run') {
      p.state = 'run'; p.t = 0.8; p.vx = ax * 5; p.vz = az * 5; p.vy = 3.2;
    }
  }

  _step(p, dt) {
    switch (p.state) {
      case 'walk': this._walk(p, dt); break;
      case 'cross': this._cross(p, dt); break;
      case 'phone': p.pose = POSE.phone; p.amp = 0; if ((p.t -= dt) <= 0) { if (p.plat) p.state = 'pwait'; else p.state = 'walk'; p.pose = 0; } break;
      case 'chat':
        p.pose = POSE.talk; p.amp = 0; p.phase += dt * 3;
        if ((p.t -= dt) <= 0) { p.state = 'walk'; p.pose = 0; }
        break;
      case 'sit': p.pose = POSE.sit; p.amp = 0; break;
      case 'angry':
        p.pose = POSE.shout; p.phase += dt * 11;
        if ((p.t -= dt) <= 0) this._rejoin(p);
        break;
      case 'run':
        p.t -= dt;
        {
          // jump clear, but never off the kerb into the traffic
          const x = p.x + p.vx * dt, z = p.z + p.vz * dt;
          if (this._paved(x, z) || !this._paved(p.x, p.z)) { p.x = x; p.z = z; } else p.vx = p.vz = 0;
        }
        this._p.set(p.x, p.y, p.z);
        if (this.game.col?.push(this._p, 0.3, p.y + 0.4, p.y + 1.6)) { p.x = this._p.x; p.z = this._p.z; }
        p.vy -= 16 * dt;
        p.y = Math.max(p.ty ?? 0.12, p.y + p.vy * dt);
        p.yaw += wrap(Math.atan2(-p.vx, -p.vz) - p.yaw) * Math.min(1, dt * 14);
        p.amp = 1.15; p.pose = 0; p.phase += dt * 13;
        if (p.t < 1) { p.vx *= Math.exp(-1.5 * dt); p.vz *= Math.exp(-1.5 * dt); }
        if (p.t <= 0) this._rejoin(p);
        break;
      case 'dead': {
        p.t += dt;
        const drag = Math.exp(-3 * dt);
        p.x += p.vx * dt; p.z += p.vz * dt; p.vx *= drag; p.vz *= drag;
        p.vy -= 16 * dt;
        p.y = Math.max(p.ground, p.y + p.vy * dt);
        p.lie = Math.min(1.5, p.t * 6);
        if (p.t > BODY_STAYS) this.remove(p);
        break;
      }
      case 'fight': {
        const P = this.game.player;
        p.t -= dt; p.cool -= dt;
        const d = P ? Math.hypot(P.pos.x - p.x, P.pos.z - p.z) : Infinity;
        if (p.t <= 0 || d > 30 || P.mode !== 'foot' || Math.abs(P.pos.y - p.y) > 1.5) { p.foe = false; p.pose = 0; this._rejoin(p); break; }
        if (d > 1.1) { p.pose = 0; this._walkTo(p, P.pos.x, P.pos.z, 3.6, dt); break; }
        p.amp = 0; p.pose = POSE.shout; p.phase += dt * 11;
        p.yaw = Math.atan2(-(P.pos.x - p.x), -(P.pos.z - p.z));
        if (p.cool <= 0) { p.cool = 1; this.game.combat?.hurt(7); this.game.audio?.burst?.(200, 1, 0.09, 0.3, 'lowpass'); }
        break;
      }
      case 'knocked': {
        p.t += dt;
        const drag = Math.exp(-3 * dt);
        p.x += p.vx * dt; p.z += p.vz * dt; p.vx *= drag; p.vz *= drag;
        p.vy -= 16 * dt;
        p.y = Math.max(p.y > 0.05 ? 0.02 : p.y, p.y + p.vy * dt);
        p.lie = p.t < 2.6 ? Math.min(1.5, p.t * 6) : Math.max(0, 1.5 - (p.t - 2.6) * 1.8);
        p.amp = 0.3 * Math.max(0, 1 - p.t); p.pose = 0;
        if (p.t > 3.6) {
          p.lie = 0;
          if (p.foe) { p.state = 'fight'; p.t = 15; p.cool = 0.5; } else this._rejoin(p);
        }
        break;
      }
      case 'pwait':
        p.amp *= Math.exp(-6 * dt);
        if (this.rand() < dt * 0.05) { p.state = 'phone'; p.t = 4 + this.rand() * 6; }
        break;
      case 'board': {
        const t = p.train;
        if (!t.active || (!t.atStop && p.leg === 0)) { p.state = 'pwait'; break; }
        const d = this.game.train.local(p.car, p.leg ? p.u : t.side * 2.1, p.v, FLOOR, this._v);
        if (this._walkTo(p, d.x, d.z, p.leg ? 1.8 : 2.2, dt) < 0.15) {
          if (p.leg === 0) { p.leg = 1; p.u = t.side * 0.75; }
          else { p.seat = this._spot(p, p.car); p.state = 'ride'; }
        }
        break;
      }
      case 'ride': {
        if (!p.train.active) { this.remove(p); break; }
        const spot = SPOTS[p.seat], arrived = this._inCar(p, spot[0], spot[1], dt);
        const sit = arrived && p.seat < SEATS.length;
        p.pose = sit ? POSE.sit : 0;
        // seated riders face across the car, standing ones along it
        if (arrived) p.yaw = Math.atan2(-p.car.hx, -p.car.hz) + (sit ? Math.sign(p.u) * Math.PI / 2 : 0);
        break;
      }
      case 'alight': {   // up from the seat and along the aisle to the door
        const t = p.train;
        if (!t.active) { this.remove(p); break; }
        if (!t.atStop || t.open < 0.5) { p.state = 'ride'; break; }
        p.pose = 0;
        if (!this._inCar(p, t.side * 0.75, p.door, dt)) break;
        const plat = t.atStop.platform, d = this.game.train.local(p.car, t.side * 2.6, p.door, FLOOR, this._v), way = this.rand() < 0.5 ? -1 : 1;
        p.state = 'leave'; p.tx = d.x; p.tz = d.z; p.leg = 0; p.t = 9;
        p.vx = plat.dirx * way * 9; p.vz = plat.dirz * way * 9;
        p.plat = plat;
        break;
      }
      case 'leave':
        p.t -= dt;
        if (p.leg === 0) { if (this._walkTo(p, p.tx, p.tz, 1.7, dt) < 0.15) { p.leg = 1; p.tx += p.vx; p.tz += p.vz; } }
        else if (this._walkTo(p, p.tx, p.tz, 1.5, dt) < 0.15) p.t = Math.min(p.t, 0);
        if (p.t <= 0) this.remove(p);
        break;
    }
  }

  /** Moves a passenger about inside its car, by the aisle; true once at (u, v). */
  _inCar(p, u, v, dt) {
    const step = 1.2 * dt, du0 = p.u, dv0 = p.v;
    if (Math.abs(v - p.v) > 0.01) {
      const aisle = u < 0 ? -0.25 : 0.25;
      if (Math.abs(p.u) > 0.4) p.u += Math.max(-step, Math.min(step, aisle - p.u));
      else p.v += Math.max(-step, Math.min(step, v - p.v));
    } else p.u += Math.max(-step, Math.min(step, u - p.u));
    const c = p.car, d = this.game.train.local(c, p.u, p.v, FLOOR, this._v), du = p.u - du0, dv = p.v - dv0;
    p.x = d.x; p.z = d.z; p.y = d.y;
    if (du === 0 && dv === 0) { p.amp = 0; return true; }
    p.amp = 0.6; p.phase += dt * 7;
    p.yaw = Math.atan2(-(c.hx * dv - c.hz * du), -(c.hz * dv + c.hx * du));
    return false;
  }

  /** A free place in a car: a seat for most, else standing room; never where the player is. */
  _spot(p, car) {
    let taken = 0;
    for (const o of this.list) if (o !== p && o.car === car && (o.state === 'ride' || o.state === 'alight')) taken |= 1 << o.seat;
    const sit = this.rand() < 0.7, n = SPOTS.length, start = (this.rand() * n) | 0, P = this.game.player?.pos;
    for (let pass = 0; pass < 2; pass++) for (let j = 0; j < n; j++) {
      const k = (start + j) % n;
      if (taken & (1 << k) || (!pass && (k < SEATS.length) !== sit)) continue;
      const d = P && this.game.train.local(car, SPOTS[k][0], SPOTS[k][1], FLOOR, this._v);
      if (d && Math.hypot(d.x - P.x, d.z - P.z) < 0.6 && Math.abs(d.y - P.y) < 1.5) continue;
      return k;
    }
    return SEATS.length;
  }

  /** Whether a passenger has seat k of this car (the player is not offered it). */
  seatTaken(car, k) {
    for (const o of this.list) if (o.seat === k && o.car === car && (o.state === 'ride' || o.state === 'alight')) return true;
    return false;
  }

  /** The train turned back: a car's right and forward swapped ends, its passengers stay where they are. */
  turned(cars) {
    for (const p of this.list) {
      if (!p.state || !cars.includes(p.car)) continue;
      p.u = -p.u; p.v = -p.v;
      if (p.door) p.door = -p.door;
      if (p.state === 'ride' || p.state === 'alight') p.seat = p.seat < SEATS.length ? SEATS.length - 1 - p.seat : 2 * SEATS.length + STAND.length - 1 - p.seat;
    }
  }

  /** Riders, waiting passengers and boarding around the stations near the player. */
  _stations(dt, fx, fz) {
    const train = this.game.train;
    if (!train?.trains) return;
    if ((this.platT -= dt) <= 0) {
      this.platT = 0.4;
      for (const st of train.stations) {
        if (Math.hypot(st.x - fx, st.z - fz) > 170 || !ready(this.game, st.x, st.z)) continue;
        for (const plat of st.platforms) {
          if (plat.idle) continue; // no train stops at it
          let n = 0, total = 0;
          for (const p of this.list) { if (p.plat) { total++; if (p.plat === plat) n++; } }
          if (n >= 7 || total >= 30) continue;
          const p = this._free();
          if (!p) return;
          this._reset(p, 'pwait');
          p.plat = plat; p.e = -1;
          const along = (this.rand() - 0.5) * 52, out = 0.3 + this.rand() * 0.8;
          // platforms sit to the right of their track
          p.x = plat.x + plat.dirx * along - plat.dirz * out; p.z = plat.z + plat.dirz * along + plat.dirx * out; p.y = plat.floor ?? FLOOR;
          p.yaw = Math.atan2(-plat.dirz, plat.dirx);
        }
      }
      // some passengers already aboard trains that come near
      for (const t of train.trains) {
        if (!t.active || Math.hypot(t.cars[1].x - fx, t.cars[1].z - fz) > 160) continue;
        let n = 0, total = 0;
        for (const p of this.list) if (p.state === 'ride' || p.state === 'alight') { total++; if (p.train === t) n++; }
        if (n >= 8 || total >= 30) continue;
        const p = this._free();
        if (!p) break;
        this._reset(p, 'ride');
        p.train = t; p.car = t.cars[(this.rand() * t.cars.length) | 0]; p.e = -1;
        p.seat = this._spot(p, p.car); p.u = SPOTS[p.seat][0]; p.v = SPOTS[p.seat][1];
      }
    }
    for (const t of train.trains) {
      if (!t.active || !t.atStop?.platform || t.open < 0.9) { if (!t.atStop) this.doorSeen.delete(t.id); continue; }
      const plat = t.atStop.platform;
      if (this.doorSeen.has(t.id) || Math.hypot(plat.x - fx, plat.z - fz) > 170) continue;
      this.doorSeen.add(t.id);
      // some get off ...
      for (const p of this.list) {
        if (p.state !== 'ride' || p.train !== t || this.rand() > 0.35) continue;
        p.state = 'alight'; p.door = (p.v < 0 ? -1 : 1) * DOOR_V;
      }
      // ... and those waiting here get on
      for (const p of this.list) {
        if ((p.state !== 'pwait' && !(p.state === 'phone' && p.plat)) || p.plat !== plat) continue;
        let bd = Infinity;
        for (const c of t.cars) for (let k = -1; k <= 1; k += 2) {
          const d = train.local(c, t.side * 2.1, k * 3.6, FLOOR, this._v), dist = (d.x - p.x) ** 2 + (d.z - p.z) ** 2;
          if (dist < bd) { bd = dist; p.car = c; p.v = k * 3.6 + (this.rand() - 0.5) * 0.5; }
        }
        if (bd < 14 * 14) { p.state = 'board'; p.train = t; p.leg = 0; p.pose = 0; p.plat = null; }
      }
    }
  }

  update(dt) {
    if (!(dt > 0)) return;
    const game = this.game, focus = game.player?.focus ?? game.player?.pos;
    if (!focus) return;
    this.frame++;
    this.figures.eye = this.npc.figures.eye = game.camera?.position ?? null;
    const fx = focus.x, fz = focus.z;
    let cx = 0, cz = 0;
    if (game.camera) { game.camera.getWorldDirection(this._dir); const l = Math.hypot(this._dir.x, this._dir.z) || 1; cx = this._dir.x / l; cz = this._dir.z / l; }
    if (!this.last) this.last = new Vector3(fx, 0, fz);
    else if (Math.hypot(fx - this.last.x, fz - this.last.z) > 80) {
      this.fill = true; this.filling = 0;
      for (const p of this.list) if (p.state && Math.hypot(p.x - fx, p.z - fz) > 130) this.remove(p);
    }
    this.last.set(fx, 0, fz);
    if (this.fill || this.frame % 20 === 0) this.target = this._density(fx, fz);
    this._fx = fx; this._fz = fz; this._cx = cx; this._cz = cz;
    if (this.fill && this.target > 0 && ready(game, fx, fz)) {
      this.fill = false;
      this.filling = 900;
      this._queue(this._fillJob());
    }
    if (!this.filling) this._spawn(6, false);
    this._stations(dt, fx, fz);
    const f = this.figures, tracks = this.game.train?.crossings;
    for (let i = 0; i < CROWD; i++) {
      const p = this.list[i];
      if (!p.state) continue;
      if (((this.frame + i) & 31) === 0 && Math.hypot(p.x - fx, p.z - fz) > (p.state === 'ride' || p.state === 'alight' ? 220 : 160)) { this.remove(p); continue; }
      if (p.state !== 'ride' && p.state !== 'alight' && ((this.frame + i) & 1) === 0) this._danger(p);
      const x0 = p.x, z0 = p.z, s0 = p.s, e0 = p.e;
      this._step(p, dt);
      if (tracks?.nearby(p.x, p.z) && p.y < 2 && p.state && p.state !== 'ride' && p.state !== 'alight' && p.state !== 'knocked' && p.state !== 'dead') this._tracks(tracks, p, x0, z0, s0, e0, dt);
    }
    const head = this.head, next = this.next;
    head.fill(-1);
    for (let i = 0; i < CROWD; i++) {
      const p = this.list[i];
      if (!p.state || p.state === 'ride' || p.state === 'alight') continue;
      const b = bucket(Math.floor((p.x + p.ox) / 2), Math.floor((p.z + p.oz) / 2));
      next[i] = head[b]; head[b] = i;
    }
    for (let i = 0; i < CROWD; i++) {
      const p = this.list[i];
      if (!p.state) continue;
      this._avoid(dt, p);
      this._show(i, p);
    }
    f.flush();
    this.npc.update(dt);
  }

  _show(i, p) {
    this.figures.set(i, p.x + p.ox, p.y - (p.pose === POSE.sit ? (HIP - 0.5) * p.size : 0) + (p.amp > 0.1 && !p.lie ? Math.abs(Math.cos(p.phase)) * 0.045 * p.amp : 0),
      p.z + p.oz, p.yaw, p.phase, p.amp, p.pose, p.lie);
  }

  /**
   * Puts the passengers where their cars are now. The trains call this once they have moved: they move after the
   * crowd has stepped, and a rider placed by the car of the frame before trails it by a frame's run, more or less
   * with every frame's length.
   */
  follow() {
    const train = this.game.train;
    let any = false;
    for (let i = 0; i < CROWD; i++) {
      const p = this.list[i];
      if (p.state !== 'ride' && p.state !== 'alight') continue;
      const c = p.car, d = train.local(c, p.u, p.v, FLOOR, this._v), turn = wrap(Math.atan2(-c.hx, -c.hz) - Math.atan2(-c.phx, -c.phz));
      p.x = d.x; p.y = d.y; p.z = d.z;
      if (Math.abs(turn) < 1) p.yaw += turn; // (more is the two ends changing places, not the car turning)
      this._show(i, p);
      any = true;
    }
    if (any) this.figures.flush();
  }
}

export { addInteract };
