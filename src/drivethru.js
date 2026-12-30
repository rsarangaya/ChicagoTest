// Using a drive-through from the car: stop at the menu board and order on 1 to 3, then stop at the window.
// Where the lanes are comes with the tiles' businesses (tools/shops_place.mjs, shopsite.js).
import BRANDS from './brands.json' with { type: 'json' };

const NAME = new Map(BRANDS.map(([key, name]) => [key, name]));
const REACH = 2.8, STOPPED = 1.2; // m from a stop that counts as at it; m/s that counts as stopped
const ORDERS = ['meal', 'snack', 'drink'], KEYS = ['Digit1', 'Digit2', 'Digit3'];
const WAIT = 'Order at the menu board first';

const near = (at, x, z, r) => (x - at[0]) ** 2 + (z - at[1]) ** 2 < r * r;

export class DriveThru {
  constructor(game) {
    this.game = game;
    this.order = null; // {at: the lane, what}
    this.served = null; // the lane just picked up at, until the car has left the window
  }

  // once a frame with the car being driven, or null
  update(car) {
    const g = this.game, tiles = g.city?.shops?.tiles;
    if (!car || car.type !== 'car' || !tiles) { this.order = this.served = null; return; }
    const x = car.pos.x, z = car.pos.z;
    if (this.served && !near(this.served.window, x, z, 14)) this.served = null;
    if (this.order && !near(this.order.at.window, x, z, 60)) this.order = null;
    for (const { drives } of tiles.values()) {
      for (let i = 0; drives && i < drives.length; i++) {
        const d = drives[i];
        if (near(d.window, x, z, REACH)) { this._window(d, car); return; }
        if (near(d.board, x, z, REACH) && !this.served) { this._board(d, car); return; }
      }
    }
  }

  _board(d, car) {
    if (car.speed > STOPPED) return;
    if (this.order && this.order.at === d) { say(this.game, this.order.say); return; }
    d.ask ??= `${NAME.get(d.brand) ?? 'Drive-through'}:   1  meal    2  snack    3  drink`;
    say(this.game, d.ask);
    for (let i = 0; i < KEYS.length; i++) {
      if (!this.game.input?.hit(KEYS[i])) continue;
      this.order = { at: d, what: ORDERS[i], say: `One ${ORDERS[i]}. Pull up to the window` };
      this.game.audio?.chime?.('talk');
    }
  }

  _window(d, car) {
    if (this.served) return;
    if (this.order?.at !== d) { say(this.game, WAIT); return; }
    if (car.speed > STOPPED) return;
    const P = this.game.player;
    if (P) P.stamina = 3;
    this.game.hud?.toast?.(`Here is your ${this.order.what}. Stamina full`);
    this.game.audio?.chime?.('door');
    this.served = d;
    this.order = null;
  }
}

const say = (game, text) => game.hud?.hint?.(text);
