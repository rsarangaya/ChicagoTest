# Status

Updated 2026-12-24. Plan and order of work: `PLAN.md`.

**Live** (https://rsarangaya.github.io/ChicagoTest/): downtown with matched stations, trains and buses.
**On the branch, not live:** the whole city, streamed. **Next release:** full map + start menu. **After that:** all CTA lines.

## Next release: full map and start menu
| Piece | Owner | State |
|---|---|---|
| Region files for all of Chicago | MAP | done: 204 regions, 39 MB (median 208 KB each) |
| Streaming, detail rings, neighbourhood look | WORLD | done; parking lots stay plain pavement until the next map data build (with the CTA lines) |
| Traffic, people, city map with fast travel | LIFE | junction jams fixed (0 of 80 runs); downtown still gridlocks slowly when the player stays put for minutes, being fixed |
| Movement across regions, vehicles around the city | MOVE | done |
| Start menu, saves, shortcuts blocked in play | MOVE | done, scales with the screen; Ctrl+W in fullscreen needs a hand check in Chrome or Edge |
| Full test | Opus | tour of 8 neighbourhoods passed; left: all tests once more after the gridlock fix, then the live page |

## After that, in the owner's order
| Piece | Owner | State |
|---|---|---|
| All eight CTA lines, about 145 stations | MAP, then LIFE | map data in progress in a scratch folder |
| Landmarks outside downtown, with Wrigley Field | MAP | not started |
| Wrigleyville matched to photos | MAP + WORLD | not started |
| Underground: Lower Wacker, Red/Blue subway stations, opening bridges | | not started |
| Action: police and chases, more missions, combat if wanted | | not started |
| Godot version | | after everything above |

## Done and live (downtown)
Map, 11 landmarks, movement, cars, boats, helicopters, traffic, people, 8 named characters, missions, 13 L stations matched to photos (`docs/stations.md`),
five line routes with running trains, buses, destination signs, street signs, sound, GitHub Pages release on every push to `main`.

## Measured (no graphics card: software renderer)
| | Live downtown | Whole city (branch) |
|---|---|---|
| Playable | 2.3-3.2 s on the live page | 2.5-3.4 s locally (pre-streaming build on the same machine: 3.8-4.0 s) |
| Draw calls | 88-143 | up to 117 on the test flights |
| Triangles | | up to 1.72 M |
| Streaming work per frame (CPU time) | | p99 1.4 ms, worst 9.3 ms (1 of 10,509 frames over 6 ms) |
| City life work per frame | | p99.9 1.3 ms, worst 3.8 ms |
| JS memory | | 80 MB, peak 175 MB on a flight to O'Hare |

FPS on a real graphics card is **not measured**; it needs the owner's F3 numbers.

## Known gaps
- Land is flat; expressways, embankments and stacked streets are all at street level.
- Building fronts are generated patterns; some heights are estimates.
- Outside downtown there are no stations, trains or landmark models yet. Suburbs are only a coarse distant view.
- Station stairs are open straight flights, mezzanines cannot be entered, and a few station houses are missing.
- Pedestrians pass through each other. Train cars are not connected inside.
- Harbour and helicopter pad positions outside downtown are estimates.
- Ctrl+W can only be blocked in fullscreen in Chrome and Edge; needs a hand check.

## Run it
`npm install`, then `npm run dev` and open the printed address. `?webgl` forces WebGL2, F3 shows FPS.
