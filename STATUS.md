# Status

Updated 2026-12-24. Plan and order of work: `PLAN.md`.

**Live** (https://rsarangaya.github.io/ChicagoTest/, released 2026-12-24): the whole city, streamed, with start menu and saved games.
**Next:** clipping fixes, then all CTA lines.

## Released: full map and start menu
204 regions (39 MB, median 208 KB each), streaming, neighbourhood look, traffic and people everywhere, city map with fast travel, vehicles around the city,
start and pause menus, saves, browser shortcuts blocked in play. All tests passed; toured 8 neighbourhoods locally and 2 on the live page without errors.
Ctrl+W in fullscreen still needs a hand check in Chrome or Edge.

## Now: clipping check (owner's request)
| Piece | Owner | State |
|---|---|---|
| Camera, player, vehicles, parked cars at junction mouths | MOVE | done; rotor edges can still graze pitched roofs (19 of 135 samples, max 0.39 m) |
| Static city: props in buildings or roads, flickering surfaces, collision matches what is drawn | WORLD | started |
| People, traffic, buses, trains | LIFE | done: overlapping people 2,882 -> 4, cars in vehicles 109 -> 8 in the same samples |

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
| | Downtown-only version | Whole city (live) |
|---|---|---|
| Playable | 2.3-3.2 s | 2.3 s on the live page |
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
