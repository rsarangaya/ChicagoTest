# Status

Updated 2026-12-25. Plan and order of work: `PLAN.md`.

**Live** (https://rsarangaya.github.io/ChicagoTest/, released 2026-12-25): the whole city, streamed, with everything below.
**Next release:** overpasses, ramps and highway exits; station details (done, waiting: real-size station houses, open steel under the L, roofed Loop stairs). Then landmarks.

## In progress: road levels and driving (on the development branch, NOT ready for release)
Done: heights for 4,800 road stretches (`tools/levels.py`, written into the region files), decks, ramps, parapets and piers (`src/decks.js`), traffic, driving, camera, street names and missions on levels, station details.
Coding agents stopped on a weekly usage limit until 2026-12-30 17:00 UTC. First whole-city test with real decks, 2026-12-25:
- test_save, test_move, test_collision pass. test_cta: only its frame time fails (p99.9 4.35 ms, 2.3 before; repeat on a quiet machine, then look for the cause).
- test_life, 4 failures: cars over kerbs in 330 of 9,526 looks (limit 4 in 1,000), traffic at the start slower (6.3 -> 4.8 m/s), `takeNearest` in one of 20 seeded runs, frame time p99.9 3.5 ms (limit 3).
  First guess for the kerbs, not checked: the test compares cars on a deck with the pavement below it.
- `tools/audit_shops.mjs` crashes: `inRoad is not defined`, line 85.
- 84 of 2,460 clearances not fully met (71 not separated, 13 low; list from `levels.py --report`); 9 road stretches steeper than 9 %.
To do: these, look at every unmet crossing, exit signs (`tools/exits.json`; labels known for 1,184 of 1,286 ramps), heights in `far.json`, speed comparison with the live game, then the driving upgrade (PLAN.md).
`levels.py` needs region files without heights: take them from commit 450dc31.

## Owner's notes, second round (released 2026-12-25)
- Mouse: locked before fullscreen can use up the click; a lost lock is taken back silently, never a pause or prompt; F3 ends with the lock state and the build id. Not confirmed on the owner's computer.
- Ground: curbs and sidewalks from the city's survey (2010-2011), Overture where rebuilt since; empty land is grass or lots; Grant Park and the zoo are lawns; generated park trees up to full size.
- Whole-city audit, before -> after: buildings in a road 2,082 -> 102 (96 on O'Hare's apron), over a road edge 10,907 -> 41, walls across a lane 188 -> 0, station stairs in a road 66 -> 0,
  dead ends within 8 m of another street 702 -> 179. Slightly worse: stoops over water or no ground 19 -> 57.
- Businesses (`tools/places.py`, `tools/bake_shops.mjs`): about 18,000 signs, 608 gas stations (some 550 with canopy and pumps), store fronts for big and freestanding stores, 41 hospitals with H signs.
  After every city build run `node tools/bake_shops.mjs`, then `node tools/audit_shops.mjs`.
- Stations: platforms as mapped at 107 of 115 stations; Red Line on the middle tracks; Purple Express calls at Wilson.
- Traffic changes lanes round a parked car. Credits page in the menus.
- Measured against the previous release (software renderer): playable 1.67 -> 1.69 s, draw calls downtown 103 -> 105, triangles +4%, city files 31.6 -> 32.4 MB gzipped, tile building level;
  after fast travel the city filled in somewhat slower in this test (about 45 against 58 tiles after 7 s, runs vary by half). test_life p99.9 2.5 ms, test_cta 2.3 ms.
- Known gaps: rail beds at ground level are plain brown strips; at 9 hospitals the emergency entrance does not use the mapped position (Northwestern, Rush, UI Health, Rush Oak Park, Saint Francis,
  University of Chicago, Trinity, Resurrection, Saint Joseph); about a dozen smaller hospitals not confirmed as open in 2026.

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

## Owner's notes (released 2026-12-24)
Train seats and poles no longer clip; sit on trains and street benches (E); cabs with an operator at both ends; walk from car to car; the next train for your side of the platform;
bus stops off the roadway (10 of 49 were wrong, now 0); trash cans, benches, stop, one-way, do-not-enter and speed limit signs; traffic obeys the stop signs.
Things standing in a roadway: 1,653 trees, 331 lamps, 251 poles -> 0. The camera sticking was the game running without the mouse captured; it now asks for a click.
Not confirmed on the owner's computer.
Trees, lamps and benches used to stay away while the city was loading; they now come within about a quarter of a second.
Loading and frame cost are unchanged within noise; about 5 more draw calls (98 -> 103 downtown).

## Flicker
Overlapping buildings had walls on exactly the same plane: up to 190,945 of 518,400 pixels fighting, now 0-9 in 8 views; 644,328 m2 -> 12,180 m2 across the city.
Distant shadows vanished for a second or more when tiles loaded (6 of 27 maps, now 0 of 26). `tools/audit_flicker.mjs` checks both.
Left: small wood trim on houses, thin lane lines shimmering far away. Not tested on a real graphics card.

## After that, in the owner's order
| Piece | Owner | State |
|---|---|---|
| Overpasses, ramps and highway exits | MAP + all | drafted (`tools/levels.py`, not in the repository yet) |
| Station details, second part | LIFE | done, needs the next city build |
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
- Outside downtown there are no landmark models yet. Suburbs are only a coarse distant view.
- Station stairs are open straight flights, mezzanines cannot be entered, and a few station houses are missing.
- Harbour and helicopter pad positions outside downtown are estimates.
- Ctrl+W can only be blocked in fullscreen in Chrome and Edge; needs a hand check.

## Run it
`npm install`, then `npm run dev` and open the printed address. `?webgl` forces WebGL2, F3 shows FPS.
