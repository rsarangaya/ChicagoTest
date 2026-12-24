# Chicago

An open-world, third-person browser game on a true-scale, low-poly downtown Chicago. Run, dash and slide, drive cars,
sail boats, fly helicopters, ride the L and the buses, talk to characters and play timed missions. Desktop only,
keyboard and mouse (a standard gamepad also works).

**Play:** https://rsarangaya.github.io/ChicagoTest/

## Controls

| Key | Action |
|---|---|
| WASD, mouse | Move, look |
| Space | Jump, double jump, wall jump; handbrake in a car |
| Shift | Dash |
| C | Slide (Ctrl can be turned on in Options) |
| F | Enter, leave, board, talk |
| 1-3 | Reply in a conversation |
| Space / C, Q / E | Helicopter up / down, strafe |
| R | Reset vehicle |
| M | City map |
| Enter / Backspace | Retry / quit a mission |
| Esc | Pause |
| F3 | Statistics |

## Run locally

Needs Node 22.

```sh
npm ci
npm run dev      # development server
npm run build    # production build in dist/
npm run preview  # serve the build
```

Tests: `node tools/test_move.mjs`, `node tools/test_collision.mjs`, `node tools/test_life.mjs`.

## Map data

© OpenStreetMap contributors, Overture Maps Foundation. Map data is under the ODbL.
