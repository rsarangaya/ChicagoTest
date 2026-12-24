# Status

Updated 2026-12-24. Plan and order of work: `PLAN.md`.

**Live** (https://rsarangaya.github.io/ChicagoTest/, released 2026-12-24): the whole city, streamed, with start menu and saved games.
**Next:** all CTA lines.

## Released: full map and start menu
204 regions (39 MB, median 208 KB each), streaming, neighbourhood look, traffic and people everywhere, city map with fast travel, vehicles around the city,
start and pause menus, saves, browser shortcuts blocked in play. All tests passed; toured 8 neighbourhoods locally and 2 on the live page without errors.
Ctrl+W in fullscreen still needs a hand check in Chrome or Edge.

## Released: clipping fixes (2026-12-24)
Same audits before and after: camera cutting through walls 160 -> 0 of 1,350; cars in walls 196 -> 12 of 405; people in each other 2,882 -> 4;
trees through facades 2,491 -> 0; walls you could walk through 6,818 -> 2; porches in other buildings 16,183 -> 27. Character limbs now animate.
Left: rotor tips can graze pitched roofs, hands and feet can poke into walls in a jump or slide, and 4,776 buildings stand in roads in the map data (fixed with the CTA map build).

## Now: all eight CTA lines
Built and tested in MAP's worktree, not yet released: trains on all eight lines (136 stations, 102 above ground with
platforms), parking lots, neighbourhood names, and a station pass that turns the map's station footprints into station
houses, canopies or nothing (`docs/station-buildings.tsv` lists each one). Station checks: `node tools/test_cta.mjs`.

Known limits of this release: no Evanston stations (Purple ends at Howard here); the Yellow Line ends at
Oakton-Skokie; underground stations are entrances only; station designs outside downtown are simplified.
Buildings standing in roads or water and overlapping each other are left for the next release.

## After that, in the owner's order
| Piece | Owner | State |
|---|---|---|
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
- Train cars are not connected inside.
- Harbour and helicopter pad positions outside downtown are estimates.
- Ctrl+W can only be blocked in fullscreen in Chrome and Edge; needs a hand check.

## Run it
`npm install`, then `npm run dev` and open the printed address. `?webgl` forces WebGL2, F3 shows FPS.
