// All the look of the static world: city material, sky, haze, water, trees/lamps/signals, sun and both shadow maps.
import * as THREE from 'three/webgpu';
import {
  Fn, If, float, vec2, vec3, vec4, color, attribute, uniform, uv, texture, positionWorld, positionLocal,
  normalWorld, normalWorldGeometry, cameraPosition, fwidth, fract, floor, mix, clamp, smoothstep, dot,
  normalize, reflect, exp, pow, max, min, abs, length, sin, cos, fog, mod, atan,
} from 'three/tsl';

export const SUN_DIR = new THREE.Vector3(-0.557, 0.616, 0.557).normalize(); // south-west, 38 deg up
export const uTime = uniform(0);
const uFocus = uniform(new THREE.Vector3());
const sunDir = vec3(SUN_DIR.x, SUN_DIR.y, SUN_DIR.z);

// light-space basis shared by both shadow maps
const LF = SUN_DIR.clone().negate();
const LR = new THREE.Vector3().crossVectors(LF, new THREE.Vector3(0, 1, 0)).normalize();
const LU = new THREE.Vector3().crossVectors(LR, LF).normalize();
const vR = vec3(LR.x, LR.y, LR.z), vU = vec3(LU.x, LU.y, LU.z), vF = vec3(LF.x, LF.y, LF.z);

// ---------------------------------------------------------------- noise and band limiting
const hash = (p) => {
  const q = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  q.addAssign(dot(q, q.yzx.add(33.33)));
  return fract(q.x.add(q.y).mul(q.z));
};
const vnoise = (p) => {
  const i = floor(p), f = fract(p), s = f.mul(f).mul(f.mul(-2).add(3));
  return mix(
    mix(hash(i), hash(i.add(vec2(1, 0))), s.x),
    mix(hash(i.add(vec2(0, 1))), hash(i.add(vec2(1, 1))), s.x), s.y);
};
// value noise around 0, faded out before its cells get smaller than a pixel
const fnoise = (p, w) => vnoise(p).sub(0.5).mul(float(1).sub(smoothstep(0.3, 0.9, w)));
// box-filtered periodic pulse: share of [x - w/2, x + w/2] where fract(x) is inside [lo, hi]
const pulse = (x, lo, hi, w) => {
  const fw = max(w, 1e-4), k = hi - lo;
  const I = (t) => floor(t).mul(k).add(clamp(fract(t).sub(lo), 0, k));
  return clamp(I(x.add(fw.mul(0.5))).sub(I(x.sub(fw.mul(0.5)))).div(fw), 0, 1);
};

// ---------------------------------------------------------------- sky
const ZENITH = color(0x3f74bd), HORIZON = color(0xbccfe0), WARM = color(0xf0cfa4);
const sunXZ = vec2(SUN_DIR.x, SUN_DIR.z).normalize();
const hazeColor = (d) => {
  const s = max(dot(normalize(d.xz.add(vec2(1e-5, 0))), sunXZ), 0);
  return mix(HORIZON, WARM, s.mul(s).mul(s).mul(0.85));
};
const skyBase = (d) => {
  const h = max(d.y, 0);
  const s = max(dot(d, sunDir), 0);
  return mix(hazeColor(d), ZENITH, pow(h, 0.55)).add(color(0xffd9a0).mul(pow(s, 8).mul(0.3)));
};
const skyNode = Fn(() => {
  const d = normalize(normalWorldGeometry).toVar();
  const s = max(dot(d, sunDir), 0);
  const col = skyBase(d).add(color(0xfff0cc).mul(pow(s, 900).mul(3))).toVar();
  const p = d.xz.div(max(d.y, 0).add(0.13)).mul(1.3).add(vec2(uTime.mul(0.002), 0)).toVar();
  const n = vnoise(p).mul(0.5).add(vnoise(p.mul(2.13).add(7.1)).mul(0.27)).add(vnoise(p.mul(4.7).add(3.3)).mul(0.15))
    .add(vnoise(p.mul(10.3)).mul(0.08));
  const c = smoothstep(0.5, 0.78, n).mul(smoothstep(0.02, 0.22, d.y)).mul(0.85);
  const cloud = mix(color(0xd9dde6), color(0xfff4e4), smoothstep(0.55, 0.85, n)).add(color(0xffc888).mul(pow(s, 4).mul(0.35)));
  return mix(col, cloud, c);
})();

const hazeNode = () => {
  const v = positionWorld.sub(cameraPosition);
  const d = length(v);
  const k = exp(max(positionWorld.y, 0).div(-500)).mul(1 / 7500);
  return fog(hazeColor(v.div(max(d, 1e-3))), float(1).sub(exp(max(d.sub(120), 0).mul(k).negate())));
};

// ---------------------------------------------------------------- whole-city shadow map
const FAR_SIZE = 4096;
export class FarShadow {
  constructor() {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const p = new THREE.Vector3();
    for (const x of [-1850, 1850]) for (const y of [-8, 460]) for (const z of [-2620, 2620]) {
      p.set(x, y, z);
      [p.dot(LR), p.dot(LU), p.dot(LF)].forEach((v, i) => { lo[i] = Math.min(lo[i], v); hi[i] = Math.max(hi[i], v); });
    }
    const w = hi[0] - lo[0], h = hi[1] - lo[1], depth = hi[2] - lo[2];
    this.target = new THREE.RenderTarget(FAR_SIZE, FAR_SIZE, {
      type: THREE.FloatType, format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      generateMipmaps: false, depthBuffer: true,
    });
    const cam = new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 1, depth + 20);
    cam.position.set(0, 0, 0)
      .addScaledVector(LR, (lo[0] + hi[0]) / 2).addScaledVector(LU, (lo[1] + hi[1]) / 2).addScaledVector(LF, lo[2] - 10);
    cam.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(LR, LU, SUN_DIR));
    cam.updateMatrixWorld();
    this.camera = cam;
    this.scene = new THREE.Scene();
    this.material = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, fog: false });
    this.material.colorNode = vec4(vec3(dot(positionWorld, vF).sub(lo[2]).div(depth)), 1);
    this.dirty = false;
    this.last = -1e9;
    this._clear = new THREE.Color();
    this.renders = 0;

    const tex = this.target.texture;
    const bias = 1.3 / depth;
    // 1 = lit, 0 = shadowed
    this.lit = (wp) => {
      const st = vec2(dot(wp, vR).sub(lo[0]).div(w), float(1).sub(dot(wp, vU).sub(lo[1]).div(h)));
      const tc = st.mul(FAR_SIZE).sub(0.5), i = floor(tc).add(0.5), f = fract(tc);
      const z = dot(wp, vF).sub(lo[2]).div(depth).sub(bias);
      const tap = (x, y) => texture(tex, i.add(vec2(x, y)).div(FAR_SIZE)).level(0).x.greaterThanEqual(z).toFloat();
      const s = mix(mix(tap(0, 0), tap(1, 0), f.x), mix(tap(0, 1), tap(1, 1), f.x), f.y);
      const inside = st.x.greaterThan(0).and(st.x.lessThan(1)).and(st.y.greaterThan(0)).and(st.y.lessThan(1));
      return inside.select(s, float(1));
    };
  }

  addCaster(geometry, matrixWorld) {
    const m = new THREE.Mesh(geometry, this.material);
    if (matrixWorld) { m.matrixAutoUpdate = false; m.matrix.copy(matrixWorld); }
    this.scene.add(m);
    this.dirty = true;
  }

  // render in batches while tiles stream in
  update(renderer, now, force) {
    if (!this.dirty || (!force && now - this.last < 1200)) return;
    this.dirty = false;
    this.last = now;
    this.renders++;
    const prev = renderer.getRenderTarget();
    renderer.getClearColor(this._clear);
    const alpha = renderer.getClearAlpha();
    renderer.setClearColor(0xffffff, 1);
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(prev);
    renderer.setClearColor(this._clear, alpha);
  }
}

// ---------------------------------------------------------------- sun, sky, fog
const NEAR_HALF = 75, NEAR_MAP = 2048;
export function createEnvironment(scene, far) {
  scene.backgroundNode = skyNode;
  scene.fogNode = hazeNode();

  const sun = new THREE.DirectionalLight(0xffd6a0, 4.3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(NEAR_MAP, NEAR_MAP);
  const c = sun.shadow.camera;
  c.left = c.bottom = -NEAR_HALF;
  c.right = c.top = NEAR_HALF;
  c.near = 10;
  c.far = 2600;
  sun.shadow.bias = -0.00004;
  sun.shadow.normalBias = 0.12;
  const hemi = new THREE.HemisphereLight(0xc6cfde, 0xa08a72, 2.05);
  scene.add(sun, sun.target, hemi);

  const texel = NEAR_HALF * 2 / NEAR_MAP;
  const p = new THREE.Vector3();
  const setFocus = (focus) => {
    const r = Math.round(focus.dot(LR) / texel) * texel;
    const u = Math.round(focus.dot(LU) / texel) * texel;
    const f = Math.round(focus.dot(LF));
    p.set(0, 0, 0).addScaledVector(LR, r).addScaledVector(LU, u).addScaledVector(LF, f);
    sun.target.position.copy(p);
    sun.position.copy(p).addScaledVector(SUN_DIR, 1200);
    uFocus.value.copy(p);
  };
  setFocus(new THREE.Vector3());
  return { sun, hemi, setFocus };
}

// blend the near (dynamic) shadow map into the whole-city one with distance
export function joinFarShadow(material, far) {
  material.receivedShadowNode = Fn(([shadow]) => {
    const rel = positionWorld.sub(uFocus);
    const edge = max(abs(dot(rel, vR)), abs(dot(rel, vU)));
    const distant = far.lit(positionWorld.add(normalWorld.mul(1.3)));
    return mix(shadow, distant, smoothstep(NEAR_HALF - 20, NEAR_HALF - 4, edge));
  });
  return material;
}

// ---------------------------------------------------------------- city surface
const tintNode = attribute('tint', 'vec4');
const styleNode = floor(tintNode.w.mul(255).add(0.5));
const linear = (c) => pow(c, vec3(2.2));

// rgb = diffuse colour, a = share of the surface that mirrors the sky
const surface = Fn(() => {
  const st = styleNode.toVar();
  const base = linear(tintNode.xyz).toVar();
  const q = uv().toVar();
  const P = positionWorld.toVar();
  // derivatives must be taken outside the branches
  const fq = fwidth(q).toVar();
  const fp = fwidth(P).toVar();
  const wx = max(fp.x, fp.z).toVar();
  // whole numbers: an interpolated tint jitters in the last bits, which a hash would turn into speckle
  const id3 = floor(tintNode.xyz.mul(255).add(0.5)).toVar();
  const col = base.toVar();
  const refl = float(0).toVar();

  If(st.greaterThan(0.5).and(st.lessThan(5.5)), () => {
    const u = q.x, v = q.y, wu = fq.x, wv = fq.y;
    const seed = floor(u).add(floor(v).mul(37)).toVar();
    const rnd = hash(vec2(seed, id3.x.mul(7).add(id3.y.mul(3))));
    const vis = float(1).sub(smoothstep(0.2, 0.6, max(wu, wv)));
    const glass = vec3(0.035, 0.06, 0.09).toVar();
    const wall = base.toVar();
    const win = float(0).toVar();
    const F0 = float(0.1).toVar();

    If(st.lessThan(1.5), () => { // masonry: punched windows, sills, meeting rail
      const brick = fnoise(vec2(u.mul(5), v.mul(11)), max(wu.mul(5), wv.mul(11)));
      wall.assign(base.mul(brick.mul(0.22).add(1)));
      const sill = pulse(v, 0.16, 0.24, wv).mul(pulse(u, 0.17, 0.83, wu));
      const lintel = pulse(v, 0.83, 0.89, wv).mul(pulse(u, 0.19, 0.81, wu));
      wall.assign(mix(wall, base.mul(0.45).add(vec3(0.3, 0.27, 0.22)), max(sill, lintel)));
      win.assign(pulse(u, 0.23, 0.77, wu).mul(pulse(v, 0.24, 0.83, wv)));
      const rail = max(pulse(v, 0.52, 0.56, wv), pulse(u, 0.485, 0.515, wu));
      glass.assign(mix(glass, vec3(0.45, 0.43, 0.38), rail));
    }).ElseIf(st.lessThan(2.5), () => { // curtain wall
      wall.assign(base.mul(0.42));
      win.assign(pulse(u, 0.04, 0.96, wu).mul(pulse(v, 0.2, 0.98, wv)));
      glass.assign(base.mul(0.3));
      F0.assign(0.34);
    }).ElseIf(st.lessThan(3.5), () => { // dark steel grid
      wall.assign(base.mul(0.9));
      win.assign(pulse(u, 0.1, 0.9, wu).mul(pulse(v, 0.14, 0.86, wv)));
      glass.assign(vec3(0.028, 0.03, 0.035));
      F0.assign(0.17);
    }).ElseIf(st.lessThan(4.5), () => { // concrete bands, ribbon windows
      wall.assign(base.mul(fnoise(vec2(u.mul(2), v.mul(3)), max(wu.mul(2), wv.mul(3))).mul(0.1).add(1)));
      win.assign(pulse(v, 0.4, 0.86, wv).mul(pulse(u, 0.015, 0.985, wu)));
      F0.assign(0.14);
    }).Else(() => { // vertical piers
      const spandrel = pulse(u, 0.3, 0.95, wu).mul(pulse(v, 0, 0.22, wv));
      wall.assign(mix(base, base.mul(0.42), spandrel));
      win.assign(pulse(u, 0.34, 0.91, wu).mul(pulse(v, 0.22, 0.97, wv)));
      F0.assign(0.15);
    });

    // blinds and dim interiors differ per window near by
    const blind = smoothstep(0.72, 0.74, rnd).mul(vis);
    glass.assign(mix(glass, vec3(0.34, 0.3, 0.23), blind.mul(st.greaterThan(2.5).or(st.lessThan(1.5)).select(float(0.75), float(0.12)))));
    glass.mulAssign(rnd.sub(0.5).mul(vis).mul(0.5).add(1));

    // shop fronts on the ground floor
    const ground = clamp(float(1).sub(v).div(max(wv, 1e-4)).add(0.5), 0, 1);
    If(v.lessThan(1.5), () => {
      // two panes and a transom per bay
      const shop = pulse(u, 0.07, 0.93, wu).mul(pulse(v, 0.04, 0.68, wv))
        .mul(pulse(u.mul(2), 0.02, 0.98, wu.mul(2))).mul(float(1).sub(pulse(v, 0.53, 0.56, wv)));
      const sign = pulse(v, 0.74, 0.91, wv).mul(pulse(u, 0.03, 0.97, wu));
      const id = floor(u.div(2)).add(id3.z);
      const hue = vec3(hash(vec2(id, 1.3)), hash(vec2(id, 4.7)), hash(vec2(id, 9.1)));
      // muted awning colours with a row of pale lettering blocks
      const awning = mix(vec3(0.07, 0.065, 0.06), hue.mul(hue).mul(0.4), 0.5);
      const letters = pulse(v, 0.805, 0.85, wv).mul(pulse(u.mul(11), 0.2, 0.8, wu.mul(11)))
        .mul(pulse(u.div(2), 0.22, 0.78, wu.div(2)));
      const front = mix(base.mul(0.55), mix(awning, vec3(0.6, 0.55, 0.42), letters), sign);
      const lamp = hash(vec2(floor(u), id3.x));
      const warm = mix(vec3(0.05, 0.06, 0.07), vec3(0.2, 0.13, 0.06), lamp)
        .mul(fnoise(vec2(u.mul(5), v.mul(6)), max(wu.mul(5), wv.mul(6))).mul(1.1).add(1));
      wall.assign(mix(wall, front, ground));
      glass.assign(mix(glass, warm, ground));
      win.assign(mix(win, shop, ground));
    });
    col.assign(mix(wall, glass, win));
    const V = normalize(cameraPosition.sub(P));
    const fres = pow(float(1).sub(max(dot(normalWorld, V), 0)), 5);
    refl.assign(F0.add(float(1).sub(F0).mul(fres).mul(0.7)).mul(win));
  }).ElseIf(st.lessThan(0.5), () => { // plain: roof structures, trim, steel decks
    col.assign(base.mul(float(1).sub(pulse(P.y.div(3.5), 0, 0.05, fp.y.div(3.5)).mul(0.18))));
  }).ElseIf(st.lessThan(6.5), () => { // roofs
    const n = fnoise(P.xz.mul(0.16), wx.mul(0.16)).mul(0.28).add(fnoise(P.xz.mul(1.7), wx.mul(1.7)).mul(0.14));
    const seams = pulse(P.x.div(5), 0, 0.025, fp.x.div(5));
    col.assign(base.mul(n.add(1).sub(seams.mul(0.12))));
  }).ElseIf(st.lessThan(7.5), () => { // asphalt
    const n = fnoise(P.xz.mul(0.09), wx.mul(0.09)).mul(0.3).add(fnoise(P.xz.mul(3.1), wx.mul(3.1)).mul(0.22))
      .add(fnoise(P.xz.mul(0.7), wx.mul(0.7)).mul(0.1));
    col.assign(base.mul(n.add(1)));
  }).ElseIf(st.lessThan(8.5), () => { // pavement slabs
    const s = P.xz.div(1.6), w = fp.xz.div(1.6);
    const slab = pulse(s.x, 0.012, 0.988, w.x).mul(pulse(s.y, 0.012, 0.988, w.y));
    const tone = hash(floor(s)).sub(0.5).mul(float(1).sub(smoothstep(0.2, 0.7, wx.div(1.6))));
    const stain = fnoise(P.xz.mul(0.23), wx.mul(0.23)).mul(0.18);
    col.assign(base.mul(slab.mul(0.3).add(0.71).add(tone.mul(0.1)).add(stain)));
  }).ElseIf(st.lessThan(9.5), () => { // grass
    const a = fnoise(P.xz.mul(0.11), wx.mul(0.11));
    const n = fnoise(P.xz.mul(1.1), wx.mul(1.1)).mul(0.35).add(fnoise(P.xz.mul(4.5), wx.mul(4.5)).mul(0.3));
    col.assign(mix(base, base.mul(vec3(1.35, 1.15, 0.6)), a.add(0.2).clamp(0, 1)).mul(n.add(0.95)));
  }).ElseIf(st.lessThan(11.5), () => { // sand, ballast
    const n = fnoise(P.xz.mul(0.3), wx.mul(0.3)).mul(0.16).add(fnoise(P.xz.mul(4), wx.mul(4)).mul(st.lessThan(10.5).select(float(0.2), float(0.7))));
    col.assign(base.mul(n.add(1)));
  }).ElseIf(st.lessThan(12.5), () => { // river wall stone
    const row = q.y.div(0.75), wr = fq.y.div(0.75);
    const brick = q.x.div(1.9).add(floor(row).mul(0.43));
    const joint = pulse(row, 0.06, 1, wr).mul(pulse(brick, 0.02, 1, fq.x.div(1.9)));
    const tone = hash(vec2(floor(brick), floor(row))).sub(0.5).mul(float(1).sub(smoothstep(0.2, 0.7, wr)));
    const wet = smoothstep(-4.7, -3.6, P.y).mul(0.55).add(0.45);
    col.assign(base.mul(joint.mul(0.35).add(0.66).add(tone.mul(0.22))).mul(wet));
  }).ElseIf(st.lessThan(14.5), () => { // paint and steel
    col.assign(base.mul(fnoise(P.xz.mul(2.3), wx.mul(2.3)).mul(0.14).add(1)));
  }).ElseIf(st.lessThan(15.5), () => { // water tank staves and hoops
    const staves = pulse(q.x, 0, 0.12, fq.x);
    const hoops = pulse(q.y.div(0.9), 0, 0.09, fq.y.div(0.9));
    col.assign(mix(base.mul(float(1.05).sub(staves.mul(0.35))), vec3(0.03), hoops));
  }).Else(() => { // underside of decks and overhangs
    // steel cross beams
    const beam = max(pulse(P.x.div(2.4), 0, 0.16, fp.x.div(2.4)), pulse(P.z.div(2.4), 0, 0.16, fp.z.div(2.4)));
    col.assign(base.mul(float(1.25).sub(beam.mul(0.55))));
  });

  // street canyons: walls darken towards the ground
  const vertical = float(1).sub(abs(normalWorld.y));
  const ao = mix(float(1), smoothstep(0, 22, P.y).mul(0.3).add(0.7), vertical.mul(st.lessThan(11.5).select(float(1), float(0))));
  return vec4(col.mul(ao).mul(float(1).sub(refl)), refl);
});

// what glass reflects: sky above a soft horizon, with blocky neighbours that fade out with distance
const mirrored = Fn(() => {
  const v = positionWorld.sub(cameraPosition);
  const dist = length(v);
  const R = reflect(v.div(max(dist, 1e-3)), normalize(normalWorld)).toVar();
  const pane = hash(floor(uv()).add(11.5)).sub(0.5);
  const y = R.y.add(pane.mul(0.025).mul(float(1).sub(smoothstep(60, 300, dist))));
  const sky = skyBase(vec3(R.x, max(y, 0), R.z));
  const town = mix(color(0x6d6c70), hazeColor(R), 0.35);
  const soft = mix(town, sky, smoothstep(-0.12, 0.3, y));
  // flat-topped silhouettes, one per slice of the compass
  const slice = atan(R.z, R.x).mul(3.5);
  const top = hash(vec2(floor(slice), 7)).mul(0.2).add(0.03);
  const aa = fwidth(R.y).add(0.004);
  const block = float(1).sub(smoothstep(top.sub(aa), top.add(aa), R.y)).mul(float(1).sub(smoothstep(50, 350, dist)));
  return mix(soft, town.mul(0.85), block.mul(0.55));
});

const lambert = (opts) => new THREE.MeshLambertNodeMaterial(opts);

export function createMaterials(far) {
  const surf = surface();
  const city = lambert();
  city.colorNode = surf.xyz;
  city.emissiveNode = mirrored().mul(surf.w);
  joinFarShadow(city, far);

  // paint and rails sit just above the road
  const marks = lambert();
  marks.colorNode = surf.xyz;
  marks.polygonOffset = true;
  marks.polygonOffsetFactor = -1;
  marks.polygonOffsetUnits = -4;
  joinFarShadow(marks, far);

  return { city, marks, water: waterMaterial(far), tree: treeMaterial(far), lamp: joinFarShadow(lambert({ vertexColors: true }), far), signal: signalMaterial(far) };
}

function treeMaterial(far) {
  const m = lambert({ vertexColors: true });
  // positionLocal already holds the instanced position
  m.positionNode = Fn(() => {
    const p = positionLocal.toVar();
    const k = max(p.y.sub(2.2), 0).mul(0.022);
    const phase = p.x.mul(0.13).add(p.z.mul(0.11));
    p.x.addAssign(sin(uTime.mul(1.6).add(phase)).mul(k));
    p.z.addAssign(cos(uTime.mul(1.25).add(phase.mul(1.7))).mul(k).mul(0.7));
    return p;
  })();
  return joinFarShadow(m, far);
}

// heads: attribute lamp = (axis 0 N-S / 1 E-W, lamp 0 green / 1 yellow / 2 red, or -1 for the pole)
function signalMaterial(far) {
  const m = lambert({ vertexColors: true });
  const lamp = attribute('lamp', 'vec2');
  const phase = mod(uTime.add(attribute('offset', 'float')).add(lamp.x.mul(15)), 30);
  const state = phase.lessThan(12).select(float(0), phase.lessThan(15).select(float(1), float(2)));
  const isLamp = lamp.y.greaterThan(-0.5);
  const on = isLamp.and(abs(state.sub(lamp.y)).lessThan(0.5));
  const col = attribute('color', 'vec3');
  m.colorNode = isLamp.select(col.mul(0.08), col);
  m.emissiveNode = on.select(col.mul(1.6), vec3(0));
  return joinFarShadow(m, far);
}

// ---------------------------------------------------------------- water
function waterMaterial(far) {
  const m = new THREE.MeshBasicNodeMaterial();
  m.colorNode = Fn(() => {
    const P = positionWorld.toVar();
    const toCam = cameraPosition.sub(P);
    const V = normalize(toCam).toVar();
    const fw = fwidth(P.xz).toVar();
    const w = max(fw.x, fw.y).toVar();
    const g = vec2(0).toVar();
    // sum of travelling waves, each dropped once it is finer than a few pixels
    const wave = (dx, dz, len, amp, speed) => {
      const k = 6.2832 / len;
      const ph = P.x.mul(dx * k).add(P.z.mul(dz * k)).add(uTime.mul(speed)).add(vnoise(P.xz.mul(0.9 / len)).mul(5));
      const fade = float(1).sub(smoothstep(0.12, 0.45, w.div(len)));
      g.addAssign(vec2(dx, dz).mul(cos(ph).mul(amp).mul(fade)));
    };
    wave(0.8, 0.6, 9.0, 0.05, 1.6);
    wave(-0.45, 0.89, 4.7, 0.045, 2.2);
    wave(0.97, -0.24, 2.6, 0.04, 2.9);
    wave(-0.9, -0.43, 1.4, 0.035, 3.7);
    wave(0.2, 0.98, 23.0, 0.03, 0.9);
    const N = normalize(vec3(g.x.negate(), 1, g.y.negate())).toVar();
    const R = reflect(V.negate(), N).toVar();
    R.y.assign(abs(R.y));
    const fres = float(0.04).add(pow(float(1).sub(max(dot(N, V), 0)), 4).mul(0.8));
    const lit = far.lit(P.add(vec3(0, 0.4, 0))).toVar();
    const depth = mix(color(0x123a41), color(0x1d6468), vnoise(P.xz.mul(0.012)));
    const body = depth.mul(lit.mul(0.45).add(0.65));
    // near banks and towers the mirror picks up the city rather than open sky
    const refl = mix(color(0x55585c), skyBase(R), smoothstep(0.02, 0.2, R.y));
    const col = mix(body, refl, fres).toVar();
    // sun glitter: a faint sheen plus small twinkling points, never enough to flood to white
    const glint = max(dot(R, sunDir), 0);
    const dist = toCam.length();
    const drift = uTime.mul(0.9);
    const dots = smoothstep(0.74, 0.9, vnoise(P.xz.mul(7).add(drift))).mul(smoothstep(0.55, 0.8, vnoise(P.xz.mul(2.3).sub(drift.mul(0.7)))));
    const fade = smoothstep(1.5, 7, dist).mul(float(1).sub(smoothstep(60, 220, dist))).mul(float(1).sub(smoothstep(0.07, 0.22, w)));
    const spec = pow(glint, 90).mul(dots).mul(fade).mul(0.7).add(pow(glint, 160).mul(0.12)).mul(lit);
    col.addAssign(color(0xffdfb0).mul(spec));
    return vec4(col, 1);
  })();
  return m;
}
