# Status

Updated 2026-12-31. Plan and order of work: `PLAN.md`.

**Live** (https://rsarangaya.github.io/ChicagoTest/): turn signals, drive-throughs, the lakefront and Calumet landmarks and the lower streets included.

**Subway stations** (Underground, part 2; released 2026-12-31): the 21 Red and Blue Line underground stations are open (src/subway.js). One design: an
island platform with columns, benches, lamps, name boards and a stair; trains stop, open, announce and carry riders there. Walking into the stairwell painted
on the pavement fades down to the platform (some entrances are up to 90 m from their platforms), and the platform's stair fades back up. Round the stations the
two tracks are eased apart to 7.6 m, out of sight in the tunnels. Every station is checked by tools/audit_subway.mjs. Left out: mezzanines, fare gates,
transfers underground (Jackson and the like are two separate stations), side platforms where the real station has them. Colours, sizes and fittings are
not compared with photos; the continuous State and Dearborn Street platforms are drawn as separate stations.

**Lower streets** (Underground, part 1; released 2026-12-31): about 11.5 km of Lower Wacker, Michigan, Columbus, Illinois, Grand, South Water, Randolph and
others, one level at -4.9 m under the street (tools/lower.py, src/lower.js), with walls, columns, ceiling and lamps, entered by 7 of the ramps that ended in
closed mouths. Driven by script on three routes without a hit. Left out: the bridges' lower decks (they would stand in the boats' way), service drives, 645 m
no ramp reaches. The three levels around Randolph are one. Seven one-way stretches end with no way on. The two Congress ramps are about 11% steep. Lower Wacker's
open river side is a wall. Heights, widths, columns and lamps are not compared with photos. At most 14 traffic cars are below while the player is above.
tools/audit_dips.mjs now reports 49 points: barriers that were there before (it looks at more streets now) and lane edges brushing two ramps' walls.

## Now
| Piece | Who | State |
|---|---|---|
| Helicopter and boat places | MOVE | released 2026-12-26 (tools/check_spawns.mjs); left: the Grand Tour helicopter starts beside a park tree |
| Dark strip on the far land, seen from high up | WORLD | released 2026-12-30: land past the far shadow map's depth range read as shadowed |
| Calumet bridges and Skyway, harbours and beaches | WORLD | released 2026-12-30: see below |
| Underground | | lower streets and subway stations released; next: opening bridges |
| Action, Godot | | after that, in the order of `PLAN.md` |

**Calumet, Skyway, harbours, beaches** (WORLD): four bascule bridges, seven rail or road lift bridges, the Skyway's truss on the road's own deck (23 m over the
water, the real one is 38 m), ten harbours with docks, gangways and about 5,600 boats, 16 beaches with chairs, umbrellas, nets and buoys, the North Avenue and
63rd Street beach houses, the Chicago Harbor Lighthouse. Positions and docks are the map's; shapes, sizes, colours, which boats are where and which lift span
stands raised are estimates. Not compared with photos. Landmark roofs are solid from above (they let the player and helicopters through).

**Owner's notes, 2026-12-26, fourth round**
- Released: trains at the L's own speed (25 m/s top, 1.3 m/s2, 8 s stops); the camera in a car, helicopter, boat or train view no longer comes back by itself.
- Released 2026-12-27: station name boards clear of posts, platform guard railings, platform benches to sit on (tools/audit_platforms.mjs). Left: 7
  station-house names still covered, 20 m of edge at Sheridan without a rail.
- Released 2026-12-27: DO NOT ENTER at the correct end of one-way streets, lane paint matching traffic (Irving Park 2 each way), 641 one-way and
  width corrections, no business across a street from its mapped point. Left: 61 roads one-way against the city's data (docs/road-disagreements.tsv);
  no lane counts in the sources, so 3+ lane streets show 2; 182 businesses no longer placed.
- Released 2026-12-30: turn signals and hazards (Z, X, G); 44 drive-throughs where a lane fits (the data does not say which real places have one).
- Released 2026-12-30: side and residential streets with no direction in the map source, or running against the city, follow the city's centre lines
  (tools/road_fixes.py rule "city"). One-way against the city: 61 -> 26 roads; two-way here but one-way in the city: 714 -> 346 (the rest are main streets,
  would cut a street off, or would be head-on). Left as mapped: 1,283 one-way here, two-way in the city.
- Released 2026-12-31: lane counts from OpenStreetMap (ODbL) on 14,559 road pieces, carried along their street to 6,126 more; up to 7 lanes each way are
  painted, traffic drives the inner and kerb lanes. Side streets and untagged roads go by width; a two-way tertiary with no count has one each way.
  Alleys: every one in the map source inside the game is painted; ones that are missing are not in the source (need the owner's examples).
- Released 2026-12-31: highway crossings drawn flat now pass over and under (tools/separate.py; crossing points running through each other 178 -> 124 in
  all, 31 on highways). Left: the Skyway toll plaza and the roundabout west of O'Hare (one surface on purpose), 7 highway points where neither road can
  move alone, and the downtown double decks (with the Underground).
- Open: owner reports many inaccurate roads and highways and missing or unfinished buildings. Next: compare the whole map with the city's footprints and
  centre lines, then fix from that list.

**O'Hare and the road work are released (2026-12-26).** Roads (MAP): 6 missing links drawn (about 600 m), 904 short stubs taken up, 1,095 street ends with
a kerb and a red and white barrier, park drives in one surface, tunnel mouths in building faces or as sunk ramps (MAP's counts). Reviewed: six tests, the
dip, mouth and highway audits, and pictures of 4 ramps and 2 mouths near downtown; the other mouths were not looked at one by one.

## Owner's notes, third round, and the landmarks (2026-12-26)
- Released: everything in the next two sections.
- Roads that go nowhere (MAP): released is the ramp under Lake Shore Drive at Oak Street (tools/dips.py, src/dips.js, tools/audit_dips.mjs), driven
  through by script at 50 to 110 km/h. The rest: see "Now".
- Wrigleyville (WORLD, PLAN 4e): released 2026-12-26 (src/wrigleyville.js; greystones are a house variant in city.worker.js, GREYSTONE_AREAS): rooftop
  seats on 11 houses, Gallagher Way with benches, bar fronts on Clark, greystones with bays, Addison's tan station house and lift shaft (does not move).
  From the map and written sources, not compared with photos.
- Released 2026-12-26: **United Center** (src/unitedcenter.js; walk in at Gate 4 to the court and the stands; lit interiors by style S.lit, no lights; from
  written sources, not compared with photos) and **stairs**: all 349 station stairs, bridges and ramps walked by the real step code
  (tools/audit_stairs.mjs), 63 of 4,188 walks stuck -> 0; the track deck is open over Roosevelt's stairs.
- Released 2026-12-26: **Soldier Field** (src/soldierfield.js: colonnades, cantilevered west stands, suites on the east, walk in at the south gate to the
  field and the lower seats) and the **Museum Campus** (Field Museum with a hall to walk through, Shedd Aquarium, Adler Planetarium). From the map's
  outlines and written sources; heights, colours and column counts are estimates, not compared with photos.
- Released 2026-12-26: **Rate Field** (src/ratefield.js: in at the gate on 35th Street, field, lower seats). Shop signs are dropped where a landmark
  replaced their building (29 of them); each landmark has a view in tools/audit_flicker.mjs.
- Released 2026-12-26: **Museum of Science and Industry** and **Garfield Park Conservatory** (outsides only).
- Released 2026-12-26: **Chinatown gate**, **Logan Square column**, **Uptown** (Aragon, Green Mill board). Sizes, colours and the characters on the gate's
  board are not checked against photos.
- Released 2026-12-26: **Lincoln Park Zoo** (three gates, Lion House, seven paddocks with 28 animals, Conservatory, pond arch). Buildings in parks have no
  shop windows. Where gates, paddocks and arch stand is a guess; the rhinos were reshaped one build later.
- Released 2026-12-26: **University of Chicago** (main quadrangles, Harper Library, Rockefeller Chapel, Mansueto dome, Robie House; outsides only).
- Released 2026-12-26: **Pullman** (clock tower building, Hotel Florence, two blocks of row houses) and **Humboldt Park** (boathouse, two steel flags over
  Division Street). Sizes, colours and the flags' exact places are estimates.
- Released 2026-12-26: **Midway** (marked runways, fence, terminal and concourses, tower, 27 parked airliners). Gates, tower, fence line and colours are estimates.
- Released 2026-12-26: **O'Hare** (whole airfield, marked runways, fence, terminals 1, 2, 3 and 5, tower, garage, 79 parked airliners). Details are estimates.
- None of these landmarks has been compared with photos.
- Speed check in test_life: its limit (3.0 ms) was missed by 0.1 to 0.3 ms at Rate Field on a busy machine; the live version missed it by as much side by side.
- Later: missing line ends (Dempster-Skokie, Evanston to Linden, Forest Park's other platforms); arrivals at Kimball do not alternate; 550 m of track under low road ramps.

## Kimball, tracks, highway signs, people off the rails (released 2026-12-26)
- **Kimball** (src/kimball.js, src/yards.js): island platform open on both sides, side platform, white canopies, station house, shop, yard with trains.
- **Tracks:** false underground stretches removed on five lines; blocked or unsupported track 11,372 m -> 550 m (tools/audit_track.mjs), the rest mostly
  road ramps that cross too low.
- **Highway signs** (tools/highway.py, highway_place.mjs, audit_highway.mjs): route shields, guide gantries, entrance, wrong way, speed limit, merge, curve,
  name, travel-time boards. No mile markers: the data has none. After road changes: `bake_shops.mjs`, then `audit_highway.mjs`.
- **People** no longer use walk paths in a train's way (3 places, 240 m; src/rails.js, tools/audit_rails.mjs).

## Crossings, bus stops, buildings, announcements (released 2026-12-26)
- **Level crossings** (src/crossings.js, src/xings.js baked by tools/bake_crossings.mjs, tools/test_crossings.mjs): 23 sites with gates, lamps, bell. Cars
  wait until there is room behind; a train stops short of what is left on the tracks. A lowered arm gives way to the player's car.
- **Bus stops**: one bench, the shelter's own, to sit on; a sign at all 49 stops with route and direction.
- **Buildings**: 1,950 of 1,992 free-standing roofs got posts (42 left, over a road or against a wall). Pitched roofs follow the walls: 122,592 had a
  fault, 12 left (tools/audit_buildings.mjs, audit_roofs.mjs). About +3.4% triangles.
- **Announcements** aboard (src/voice.js): the browser's own speech, volume and on/off in Options. Not heard by anyone yet (no voices in the test browser).
- test_life update time 0.55 -> 0.53 ms at reference pace, worst region frame 3.5 ms both.

## Wrigley Field and four fixes for the trains (released 2026-12-25)
- **Wrigley Field** (src/wrigley.js; hook for more landmarks: src/sites.js, sites.worker.js, sitesview.js): marquee, two decks, ivy wall, scoreboard,
  bleachers, field; walk in at Clark and Addison or the bleacher gate. 56.6k triangles near, 527 far, loaded within 2 km. Not compared with photos
  (Wikimedia limited us). The camera touches geometry in 0.24 % of frames inside.
- Riders keep their place in a moving train (they trailed it by one frame).
- The train view (V) ends only by V, getting off, or holding a walking key for 0.25 s.
- Name boards stand along the track; 73 of 1,126 hung in a train's way, now 0 (tools/audit_stations.mjs). Left: posts at Sheridan (up to 0.5 m).

## Only what is in sight is drawn (released 2026-12-25)
- src/cull.js: props, signs, trains, cars, buses and people are drawn only in the camera's view, and cast only near the shadow box.
- WebGPU, 640x360, triangles before -> after: start 1.77 -> 0.55 M (82 -> 51 draw calls), downtown street 1.23 -> 0.67 M, Belmont 0.95 -> 0.62 M.
  Same picture (0 to 19 pixels differ). Culling costs about 0.2 ms a frame here. Playable 1.93 -> 1.82 s (local, software renderer).
- A resolution step that gains under 8% is taken back (not yet tried in a browser).

## Railings (released 2026-12-25)
- Stair handrails and porch rails hold the player (before: walked through in 1,639 of 2,160 and 96 of 144 tries); platform rails are
  solid to the floor; bridge rails and parapets are as thick as drawn; limbs keep out (`stationRails` in src/city.js, src/player.js).
- Left: a hand or foot can graze a rail in a dash, slide or jump, mostly on stairs. Bikes and traffic cars were not probed.

## Train view, train signs and graphics card (released 2026-12-25)
- V while riding shows the train from outside, like the car's camera; from the side it comes down to the windows.
- Trains, the platform panel and all prompts name only the destination, on the line's colour ("LOOP" on brown).
- The menus show the card in use. If WebGPU gets a weak chip, WebGL2 is asked for the strong one. A page cannot force it:
  the note gives the Windows setting and a start command (`--force_high_performance_gpu`).
- Measured on the owner's laptop (RTX A3000 + Intel UHD): Intel 28 fps at scale 0.60; with the start command 120 fps at scale 1.00,
  115 draw calls, 2.08 M triangles, playable 4.7 s.

## Road levels, exit signs, train tracks and driving (released 2026-12-25)
- **Road levels.** Heights for about 5,200 road stretches (`tools/levels.py`), overlapping roads eased to one height (`tools/slope.mjs` and the drape in `src/decks.js`), decks, ramps, parapets, piers, barriers where a deck ends;
  traffic, driving, camera, missions and street names follow them. Roads run through the Old Post Office, at Wells St, in Hubbard's Cave, on W Randolph and others that used to stop.
- **Trains clear of the streets.** 48 real level crossings are left (Brown, Yellow, Purple, Pink). Rosemont is drawn as a raised station so that the Blue Line clears N River Rd; the real one is at grade.
- **Exit signs** from `tools/exits.json`; 11 ramps have no room for one, 96 lie outside the map. No exit numbers: the data has none.
- **Tracks** (`src/tracks.js`, `tools/tracks.py`): rails, ties, ballast, third rail on CTA lines.
- **Driving** (PLAN.md, "Driving upgrade"): grip per axle, weight, gears, five car types, surfaces, tyre marks, smoke, crashes that push cars, cruise control on C. Not done: visible damage. Not tried: sounds by ear, a real gamepad, a real graphics card.
- Measured against the previous release (software renderer): playable 1.92-2.01 -> 1.99-2.14 s, draw calls downtown 91 -> 95, triangles +6% there and +39% at the Circle Interchange, city files 32.5 -> 32.8 MB gzipped.
  test_cta p99.9 1.8 ms, test_life 2.4 ms on a quiet machine. An autopilot drove over 110 km of motorways, ramps and main roads: no wall hit, no fall, no step over 12 cm.

Known gaps:
- About 50 places in the whole city where overlapping lanes differ by more than 30 cm, 5 of them over 50 cm: (976,-198) Lake Shore Drive, (3355,15100), (-1673,1702), (-1621,1196), (-24970,-13183).
- Traffic can float or sink by more than 30 cm at some 200 points where roads overlap.
- The Old Post Office is split in two over the expressway (landmark job); E Hubbard crosses N Wabash at its height, really it passes below; S Clark and others that go underground end in barriers.
- Roosevelt Rd viaduct dips over the yard (-784, 2404); freight tracks go through roads at (-3563, 5751) and (-1450, 4470), no trains run there; West Loop tracks that the data puts on the ground stop at each street (-1600, 100);
  railway land without mapped tracks is plain paving (Grant Park).

City build order: `cta_city.py` ... -> `levels.py` (needs region files without heights) -> `dips.py` (short underpasses; check with `audit_dips.mjs`) -> `mouths.py` (closed road ends: ramps, mouths in faces, pieces taken up; once only) -> `drives.py` (service stubs, park drives; once only; `audit_drives.py`) -> `portals.py` (writes src/portals.js; `audit_mouths.mjs`) -> `slope.mjs` (once only) -> `road_fixes.py` then `road_apply.py` (one-way and pinched blocks; `audit_oneway.py`, `audit_noentry.mjs`; disagreements in docs/road-disagreements.tsv) -> `separate.py` (flat highway crossings) -> `lower.py <data_dir>` (the lower streets; once only) -> `lanes_bake.py` (lane counts, after anything that rewrites roads; counts from `osm_ways_fetch.py` and `osm_lanes.py`; `audit_lanes.mjs`) -> `tracks.py` -> `bake_shops.mjs` -> `audit_shops.mjs` -> `audit_drivethru.mjs` (a lane it cannot drive goes into tools/drivethru_blocked.json, then bake again); then `kimball.mjs` and the trains' space: `trackbed.py clear` -> `audit_track.mjs --json=F` -> `trackbed.py bed F` -> `audit_track.mjs`. Whenever the lines move: `bake_crossings.mjs` (rewrites src/xings.js), then `test_crossings.mjs`.

## Owner's notes, second round (released 2026-12-25)
- Mouse: locked before fullscreen can use up the click; a lost lock is taken back silently, never a pause or prompt; F3 ends with the lock state and the build id. Not confirmed on the owner's computer.
- Ground: curbs and sidewalks from the city's survey (2010-2011), Overture where rebuilt since; empty land is grass or lots; Grant Park and the zoo are lawns; generated park trees up to full size.
- Whole-city audit, before -> after: buildings in a road 2,082 -> 102 (96 on O'Hare's apron), over a road edge 10,907 -> 41, walls across a lane 188 -> 0, station stairs in a road 66 -> 0,
  dead ends within 8 m of another street 702 -> 179. Slightly worse: stoops over water or no ground 19 -> 57.
- Businesses (`tools/places.py <data> <city centerlines.json>`, `tools/bake_shops.mjs`; `audit_shop_sides.py` checks the side of the road): about 18,000 signs, 608 gas stations (some 550 with canopy and pumps), store fronts for big and freestanding stores, 41 hospitals with H signs.
  After every city build run `node tools/bake_shops.mjs`, then `node tools/audit_shops.mjs`.
- Stations: platforms as mapped at 107 of 115 stations; Red Line on the middle tracks; Purple Express calls at Wilson.
- Traffic changes lanes round a parked car. Credits page in the menus.
- Measured against the previous release (software renderer): playable 1.67 -> 1.69 s, draw calls downtown 103 -> 105, triangles +4%, city files 31.6 -> 32.4 MB gzipped, tile building level;
  after fast travel the city filled in somewhat slower in this test (about 45 against 58 tiles after 7 s, runs vary by half). test_life p99.9 2.5 ms, test_cta 2.3 ms.
- Known gaps: at 9 hospitals the emergency entrance does not use the mapped position (Northwestern, Rush, UI Health, Rush Oak Park, Saint Francis,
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
Known limits: Purple ends at Howard and Yellow at Oakton-Skokie, underground stations were shut until 2026-12-31, Belmont and Fullerton are plain from the street,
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

On the owner's laptop (RTX A3000): 120 FPS, 115 draw calls, 2.08 M triangles, playable in 4.7 s, measured 2026-12-25, before the landmarks. Not measured since.

## Known gaps
- The land itself is flat. Overpasses, ramps, expressways and the lower streets have their heights.
- Building fronts are generated patterns; some heights are estimates.
- Most landmarks can only be seen from outside; Wrigley Field, United Center, Soldier Field, Rate Field and the Field Museum's hall can be entered.
- Suburbs are only a coarse distant view.
- Station stairs are open straight flights, mezzanines cannot be entered, and a few station houses are missing.
- Harbour and helicopter pad positions outside downtown are estimates.
- Ctrl+W can only be blocked in fullscreen in Chrome and Edge; needs a hand check.

## Run it
`npm install`, then `npm run dev` and open the printed address. `?webgl` forces WebGL2, F3 shows FPS.

## Released 2026-12-31: money, killing, turnstiles (owner's request)
- The five missions are gone (the named characters stay, with tips). Cash on the HUD, kept in the save; a new game starts with $20.
- Left click or Q (gamepad LB) punches: two kill. The player's car at 8 m/s or more kills. A death pays $5 to $40; the body goes after 20 s.
  Riders inside trains and the named characters cannot be hurt. No police yet.
- Turnstiles at the foot of every street stair and at subway entrances (src/money.js): $2.50 to go in, free to come out, no entry without it.
  Buses and drive-throughs are still free.
- Next: downloaded CC0 models for people (PLAN.md, "Premade models"); opening bridges; then the phone.

## Released 2026-12-31: downloaded people models (owner's request)
- Quaternius "worker" and "adventurer" (CC0, from npm @netforge/asset-library-files 0.2.0), converted by `tools/bake_people.mjs` into the game's 13 parts
  (src/people_models.js, 89 KB gzipped, fetched after the start). Crowd: the models within 35 m (two body types), the old plain shape beyond and in shadows.
  The player is the adventurer at 7,000 triangles.
- No female body in that pack yet. Its soldier carries a pistol, SMG, shotgun and rifle, for the weapons step.

## Released 2026-12-31: weapons and combat (owner: gun feel like Apex Legends)
- Fists, knife, pistol, SMG, shotgun (src/combat.js; models from the same CC0 soldier, `tools/bake_weapons.mjs`, fetched after the start).
- Hold right button to aim (zoom, tighter, slower), recoil that climbs in a pattern and settles, spread bloom shown by the crosshair, magazines and reload (R),
  hit markers, stacking damage numbers, head shots, tracers, muzzle flash, sparks. 100 health for everyone; yours comes back after 8 s unharmed.
- Gunfire sends people running; some of those hurt hit back. Cars stop bullets and are not damaged yet. Not yet: ammo pickups or buying, gamepad aiming.


## Branches (owner, 2027-01-01)
- `A`: a frozen save of build 0594696, perhaps the base map for a separate fighting game later. Don't push to it.
- `B`: the live branch. A push to B deploys (.github/workflows/pages.yml). `main` no longer deploys.

## Released 2027-01-01: pedestrian walk fixed (owner: "legs look broken, movement cleaner like Apex")
- The right foot turned about the hip instead of the knee, and the downloaded models had one bone per vertex. New walk and run in people.js
  `crowdMaterial`: planted feet with solved knees, level soles, hip bob, lean and counter-turn, opposite arm swing, eased starts and stops;
  joints blend on the close-up models (precompiled when they arrive). Branch `A` still has the old walk.
  Optimised: one leg solved per vertex, sines and cosines computed once, far figures and shadows skip joint blending.

## Released 2027-01-01: pedestrians stand upright (owner: "looks worse")
- The first new walk crouched (hips a few cm low: 26 degrees of knee bend where it should be nearly straight) and the converted models floated
  7 cm with their shoes flattened (their foot bone lies on the floor, not at the ankle). Both fixed; checked in WebGL2 only (no WebGPU here).
