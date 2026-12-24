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

## All eight CTA lines (released 2026-12-24)
Trains ride end to end in all 14 directions; 136 stations, subway tunnels, parking lots, neighbourhood names. 251 mapped station parts removed, 113 became
station houses, 50 canopies (docs/station-buildings.tsv). Station designs compared with photos; every platform outside downtown can be reached from the street.
Streaming frame time p99.9 2.5-2.6 ms (2.3-2.5 before) when timed alone; run test_life by itself, it is timing-sensitive.
Known limits: Purple ends at Howard and Yellow at Oakton-Skokie, underground stations stay shut, Belmont and Fullerton are plain from the street,
Howard's roof braces look crooked, O'Hare is only an entrance.

**Next:** 4,776 buildings standing in roads, 32 in water, 1,992 overlapping (map data).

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
