// Named characters at fixed places: talk with F, pick a reply with 1-3, get missions and hints.
import { Mesh, OctahedronGeometry, MeshBasicMaterial, Vector3 } from 'three/webgpu';
import { addInteract, ready } from './traffic.js';
import { Figures, POSE } from './people.js';
import { MISSIONS, at, fmt } from './missions.js';

// look: skin, shirt, pants, hair
const CAST = [
  { name: 'Dee', ...at(-87.62385, 41.88245), dx: -1, dz: 5, look: [0x8d5634, 0xff6a3d, 0x23262b, 0x111111], mission: 0,
    hello: 'You move like a tourist. Want to fix that? My course runs right across the park.',
    tip: 'Dash, then jump out of it: you keep the speed. Double jump for the high rings. Hold Ctrl when fast to slide.' },
  { name: 'Manny', ...at(-87.62440, 41.88250), dx: 9, dz: 4, look: [0xd9a07a, 0xf2c230, 0x2b3650, 0x8c8c8c], mission: 1,
    hello: 'My back is shot and I got a fare waiting. You drive, I count the money.',
    tip: 'Brake before the corner, tap the handbrake, and get back on the gas early. The Loop punishes late braking.' },
  { name: 'Captain Rosa', ...at(-87.63690, 41.88640), dx: -5, dz: -2, look: [0xb97a52, 0x1f3b6b, 0xe8e2d4, 0x3a2617], mission: 2,
    hello: 'Wolf Point to open water. The bridges are low and the river does not forgive daydreaming.',
    tip: 'Stay mid channel and swing wide before the bends. The boat drifts, so turn early.' },
  { name: 'Skip', ...at(-87.62180, 41.88200), dx: 5, dz: -2, look: [0xf0c4a0, 0x6b7a4a, 0x4a3326, 0xb58a4a], mission: 3,
    hello: 'I fly the news chopper. Well, I did. Think you can thread the towers?',
    tip: 'Climb first, then travel. Let go of the stick and she levels herself out.' },
  { name: 'Alderman Okafor', ...at(-87.62440, 41.88560), dx: -5, dz: -3, look: [0x66402a, 0x333a45, 0x23262b, 0x8c8c8c], mission: 4,
    hello: 'The city needs someone who can cross it any way there is. Feet, wheels, water, air.',
    tip: 'Learn each leg on its own first. The Grand Tour is all of them back to back.' },
  { name: 'Lou', x: 151, z: 45, dx: 0, dz: 0, look: [0xe8b490, 0xe8e2d4, 0x6b5a45, 0x6b4423],
    hello: 'Hot dogs! No ketchup, do not even ask. New in town?',
    tip: 'Dee runs folks ragged over in Millennium Park. Manny is down Michigan Avenue. Look for the orange beams.',
    extra: ['How do I get around?', 'Any car is yours with F, though the driver will have words. The L stairs are right on the pavement, walk up and hop on.'] },
  { name: 'Ellie', ...at(-87.63095, 41.88570), dx: 0, dz: 6, look: [0xd9a07a, 0x2f8f6b, 0x3d4a5c, 0x7a2e1c],
    hello: 'CTA ambassador, at your service. Five elevated lines, and every one of them shows up eventually.',
    tip: 'Take the stairs at Clark/Lake. Wait on the platform, walk in when the doors open or press F. The roof is not a seat.',
    extra: ['Which line goes where?', 'Brown runs the Loop counter-clockwise and back north. Orange, Pink and Purple go clockwise. Green passes straight through.'] },
  { name: 'Jo', ...at(-87.62780, 41.88220), dx: 9, dz: 8, look: [0xb97a52, 0x8a5aa8, 0x2b3650, 0x1d1512],
    hello: 'I play the corner of State and Madison. Drop a compliment, I am all out of change.',
    tip: 'Press M for the big map. The beams are work, the coloured lines are trains.',
    extra: ['Play me something', 'This one is about a man who parked on a snow route. It does not end well.'] },
];

export class Npc {
  constructor(game, people) {
    this.game = game;
    this.figures = new Figures(game.scene, CAST.length);
    this.list = CAST.map((c, i) => {
      this.figures.colour(i, ...c.look, 1.02);
      return { ...c, i, x: c.x + c.dx, z: c.z + c.dz, y: 0.12, yaw: 0, snapped: false, mood: null };
    });
    // a diamond bobbing over everyone who has a job for you
    const gem = new OctahedronGeometry(0.22);
    const mat = new MeshBasicMaterial({ color: 0xffc247 });
    this.gems = this.list.filter(n => n.mission !== undefined).map(n => { const m = new Mesh(gem, mat); m.userData.npc = n; game.scene?.add(m); return m; });
    this.talking = null; this.node = null; this.t = 0;
    this._p = new Vector3();
    addInteract(game, p => this.interact(p));
    game.missions?.onResult?.(r => this.react(r));
    this.hooked = !!game.missions;
    this.near = null;
  }

  *_snap(n) {
    const col = this.game.col;
    if (!col) return true;
    let job = null, tried = 0;
    if (n.mission !== undefined) { if (this.game.missions?.settleSteps) yield* this.game.missions.settleSteps(n.mission); job = MISSIONS[n.mission].start; n.x = job.x + n.dx; n.z = job.z + n.dz; }
    for (let r = 0; r <= 24; r += 2) for (let k = 0; k < (r ? 12 : 1); k++) {
      const x = n.x + Math.cos(k / 12 * 6.283) * r, z = n.z + Math.sin(k / 12 * 6.283) * r;
      if ((++tried & 7) === 0) yield;
      // clear of the mission ring, or walking up to talk would start the job
      if (job && Math.hypot(x - job.x, z - job.z) < 4.6) continue;
      const y = col.floor(x, z, 1.2);
      if (!(y > 0.08 && y < 0.3) || col.floor(x, z, 1000) > 3) continue; // pavement, open sky
      this._p.set(x, y, z);
      if (col.push(this._p, 0.8, y + 0.4, y + 1.7)) continue;
      n.x = x; n.z = z; n.y = y;
      return true;
    }
    return true;
  }

  *_snapJob(n) { n.snapped = yield* this._snap(n); n.snapping = false; }

  react(result) {
    const i = MISSIONS.findIndex(m => m.id === result.id), n = this.list.find(n => n.mission === i);
    if (!n) return;
    n.mood = result.failed ? 'Rough one. Shake it off and go again.'
      : result.medal === 'gold' ? `Gold in ${fmt(result.time)}! I have never seen it done like that.`
        : result.medal ? `A ${result.medal} in ${fmt(result.time)}. Good. There is more in you.`
          : `${fmt(result.time)}. You finished, I will give you that.`;
    this.game.hud?.toast?.(`${n.name}: ${n.mood}`);
  }

  interact(player) {
    if (this.talking) { this.close(); return true; }
    // a bus standing with its doors open beside the player comes first
    if ((this.game.traffic?.buses?.near?.doors ?? 0) > 0.9) return false;
    const n = this.near;
    if (!n || Math.hypot(n.x - player.pos.x, n.z - player.pos.z) > 2.8) return false;
    this.talking = n;
    this.game.audio?.chime?.('talk');
    const choices = [];
    if (n.mission !== undefined) choices.push(['I am in', null, () => this.game.missions?.start(n.mission)]);
    choices.push(['Any tips?', n.tip]);
    if (n.extra) choices.push(n.extra);
    choices.push(['See you']);
    this.node = choices;
    this._say(n.mood ?? n.hello, choices);
    return true;
  }

  _say(text, choices) {
    this.game.hud?.dialogue?.(this.talking.name, text, choices.map(c => c[0]));
  }

  choose(k) {
    const c = this.node?.[k];
    if (!c) return;
    this.game.audio?.chime?.('talk');
    if (c[2]) { this.close(); c[2](); return; }
    if (!c[1]) { this.close(); return; }
    this.node = [...this.node.filter(o => o !== c && o[1] !== undefined), ...this.node.filter(o => o[2]), ['See you']]
      .filter((o, i, a) => a.findIndex(p => p[0] === o[0]) === i);
    this._say(c[1], this.node);
  }

  close() { this.talking = this.node = null; this.game.hud?.dialogue?.(null); }

  update(dt) {
    const game = this.game, P = game.player;
    if (!P) return;
    if (!this.hooked && game.missions?.onResult) { game.missions.onResult(r => this.react(r)); this.hooked = true; }
    this.t += dt;
    this.near = null;
    for (const n of this.list) {
      const d = Math.hypot(n.x - P.pos.x, n.z - P.pos.z);
      // once the ground is in and before the player is close enough to see it move
      if (!n.snapped && !n.snapping && d < 300 && ready(game, n.x, n.z)) {
        n.snapping = true;
        const job = this._snapJob(n);
        if (game.jobs) game.jobs.add(job); else while (!job.next().done);
      }
      const facing = d < 8;
      if (facing) {
        const want = Math.atan2(-(P.pos.x - n.x), -(P.pos.z - n.z));
        n.yaw += Math.atan2(Math.sin(want - n.yaw), Math.cos(want - n.yaw)) * Math.min(1, dt * 6);
      }
      this.figures.set(n.i, n.x, n.y, n.z, n.yaw, this.t * 3 + n.i, 0, this.talking === n ? POSE.talk : 0, 0);
      if (d < 2.8 && P.mode === 'foot' && Math.abs(P.pos.y - n.y) < 1.5) this.near = n;
    }
    this.figures.flush();
    for (const g of this.gems) {
      const n = g.userData.npc;
      g.position.set(n.x, n.y + 2.35 + Math.sin(this.t * 2 + n.i) * 0.12, n.z);
      g.rotation.y = this.t * 1.5;
      g.visible = game.missions?.active === null || game.missions?.active === undefined;
    }
    if (this.talking) {
      for (let k = 0; k < 3; k++) if (game.input?.hit(`Digit${k + 1}`)) this.choose(k);
      if (this.talking && Math.hypot(this.talking.x - P.pos.x, this.talking.z - P.pos.z) > 5) this.close();
    } else if (this.near) {
      const h = game.hud, text = `F  talk to ${this.near.name}`;
      if (h?.hint) h.hint(text); else h?.prompt?.(text);
    }
  }
}
