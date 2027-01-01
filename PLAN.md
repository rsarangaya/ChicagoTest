# Chicago: plan

Third-person open-world browser game on a true-scale (1:1), low-poly Chicago, everything inside the city limits. Desktop only.
Opus plans and reviews; Sonnet writes the code. Progress lives in `STATUS.md`.

## Rules (from the owner)
- Performance and fast loading first, but never cut a corner the player can see or feel.
- One runtime dependency (three.js, `three/webgpu` + `three/tsl`). No texture, model or sound files: generate in code.
- WebGPU first, automatic WebGL2 fallback.
- **Always request the high-performance graphics card, on both backends.** `src/gpu.js` is the only place a renderer or context is created.
  three.js ignores `powerPreference` in its WebGL2 fallback, so gpu.js creates that context itself. The card in use shows in the F3 overlay,
  and the player gets a tip if the browser still picked an integrated or software one.
- Merge static scenery, instance repeats. No per-frame allocations. Heavy work in a worker.
- Loading bar; start when the area around the spawn is ready, stream the rest in nearest-first.
- Always third person: on foot, driving, sailing, flying.
- Movement must be clean and smooth, like Deadlock.
- Report real FPS, draw calls and load time before calling anything done.

## Order of work (decided by the owner)
1. **Downtown:** done and live.
2. **Full map and start menu** (4a, 4b, menu section): done and live.
3. **All eight CTA lines** (4c): done and live, apart from the line ends listed in `STATUS.md`.
4. **Landmarks outside downtown** (4d), with Wrigley Field: nearly done, see 4d.
5. **Wrigleyville** (4e): done and live, from the map and written sources; not compared with photos. Other neighbourhoods when the owner names them.
6. **Roads that go nowhere** (owner's note, 2026-12-26): Oak Street done; the other links, stubs, dead ends and tunnel ramps are built and wait for review.
7. **Underground:** Lower Wacker and other stacked streets, Red/Blue subway stations, opening bridges (called "phase 3" below).
8. **Action:** GTA-style elements, see "Action (phase 2)" below (called "phase 2" below). No wanted level, no quests.
9. **Godot version,** only after everything above is finished in the browser.

**Releases (owner, 2026-12-26: "Put them live"):** each piece goes live as soon as it passes all six tests and a look at it in the browser; the owner is told the build number (F3).

## Owner's notes, 2026-12-24 (do these right after the CTA release, before the landmarks)
- **LIFE:** train interior: benches and poles clip (with the car, people and each other). First and last car have a cab with an operator in it. The player can walk from car to car through the end doors. On a platform, the HUD says which train comes next (line, destination, minutes), only for the track on the player's side. Real screens only where we can tell that a station has them. Bus stops never in the roadway.
- **MOVE:** the camera sometimes stops turning one way while the other way still works. Sitting: on train seats and street benches (E to sit, E or moving to stand up).
- **WORLD:** trash cans, benches, stop signs, speed limit and one-way signs. An audit for things standing where they cannot be (stops, signs, benches, kiosks, stairs in a roadway, or floating, or inside a building).
- Sitting interface: anything with seats registers with `player.seats.add(provider)`; `provider(pos, out)` fills `{ x, y, z, yaw, car }` for the nearest free seat within 1.4 m and returns true. `car` is the train car the seat moves with, or null.
- Stop signs: `src/stops.js` (WORLD) decides which approaches have one, from the graph, for the sign meshes and for LIFE's traffic alike.

## Owner's notes, second round, 2026-12-24 (before the landmarks)
What the check found: the whole city lies on one level, so overpasses, ramps and expressways cross at grade; only trees mapped one by one are drawn (891 of 952 parks over 0.8 ha have
less than one per hectare); any ground without a mapped use becomes pavement; mapped businesses are not used at all. Google Maps data may not be copied into a game (its terms) and is not needed:
Overture places (free, open licence) has 334,000 places here with brand names, and photos may be looked at for reference.
1. **MOVE, mouse:** the mouse is locked to the game from the click on Play and never leaves it; no pausing and no prompt for a missing lock (owner's decision): it is taken back silently, and looking around never stops at a screen edge. Only Escape or switching windows frees it.
2. **MAP, ground:** nothing solid in a roadway (started), trees in parks, no stray scraps of path in grass, no empty pavement where there is a yard, a lot or a verge.
   Road widths, sidewalks and missing building heights come from the city's own survey (data.cityofchicago.org: curb lines 2010, sidewalks 2011, building footprints); where a road was rebuilt since, Overture wins.
3. **WORLD, businesses:** `tools/places.py` + `src/shops.js`: brand names on the real buildings, gas stations with canopy, pumps and price sign, a plain building with a parking lot where a business is mapped and no building is.
   Names as plain lettering in the brand's colours; no copied logos.
4. **LIFE, stations:** `src/stations.js` belongs to LIFE for this round. Compare with photos, busiest first, and rebuild what does not match.
5. **All, levels:** real overpasses, ramps and exits. Segment levels come from the data (`level_rules`). MAP writes a height per road vertex, WORLD meshes decks, ramps and walls and their collision,
   LIFE's traffic and MOVE's cars follow the height. Starts when 2 is in; MAP writes the format proposal into this file first. Lake Shore Drive, the Circle Interchange and the Ohio St ramps are the test cases.

**Release (owner's decision, 2026-12-24):** items 1-4 go live together in one release once all have passed; nothing earlier on its own. Item 5 is the release after that.
**Done 2026-12-25:** items 1-4, and hospitals (owner's request of the same day). Item 5 is next, together with the station details already built.

## Action (phase 2): owner's notes, 2026-12-31
"GTA elements": weapons, gangs, police, military and the rest of that kind, **but no wanted level (no stars) and no quests**. A phone for the player, and
paying for the train, bus, taxis and such.
1. **Phone and money** (first: the rest builds on it): a phone in the player's hand or on screen with the map, the balance, train and bus times and a taxi to call.
   Fares on the L and the bus, taxi by the distance, drive-through orders cost money. Money is kept in the save.
2. **Weapons and combat:** health, a few weapons (melee, pistol, long gun), aiming in third person, getting hurt and respawning.
3. **Gangs:** invented names, colours and turf; no real groups.
4. **Police:** patrols and cars that react to what happens near them and give up when the player gets away. No stars and no citywide hunt.
5. **Military:** soldiers, vehicles and a guarded site or two; same local reaction as the police.
All within the budgets below: instanced people, combat logic only near the player, sounds made in code.

**Premade models (owner, 2026-12-31):** use downloaded models for the people and weapons. This replaces "no model files" for those two only:
CC0 licence, shrunk and packed, people still drawn instanced, loaded after the first screen. Textures and sounds stay generated in code.

Open questions for the owner (ask before building step 1):
- How does the player earn money without quests? (Suggestion: optional taxi or delivery work from the phone, found money, robberies.)
- Do the missions already in the game (`src/missions.js`) stay, or go?

## World
- Metres. x = east, y = up, z = south. Origin lon -87.626, lat 41.889: x=(lon+87.626)*82873, z=(41.889-lat)*111080.
- Playable area: every 2048 m region that touches the city limits (204 regions of 4 x 4 tiles of 512 m). Player is kept 10 m inside it. Details in Phase 4.
- Road y=0, sidewalk/grass y=0.12, bridge underside y=-0.9, water surface `WATER_Y=-5`, L deck 5.6..6.6.
- `tools/fetch.py` -> `tools/build_map.py` -> `public/city/` (region files, index.json, far.json; base64 of gzipped little-endian int16 inside JSON, because the page host does not serve .bin).
  The region writer in `tools/` is the format's source of truth; `city.json` no longer exists. 0.1 m units, 0.4 m in the far ring. Rings: first point absolute, then deltas.
  Order: header; per tile (z outer, x inner): buildings, 6 ground layers (road, walk, grass, sand, rail, bridge underside),
  shore lines, bridge railing lines, trees; then graph nodes, edges, L loop, L track lines, far land, far buildings.
- Building style byte: 0 plain (roof, steel), 1 masonry, 2 glass, 3 dark steel grid, 4 concrete bands, 5 vertical piers, 6 house, 7 industrial.
- Map data licence is ODbL: "© OpenStreetMap contributors, Overture Maps Foundation" must stay visible in the pause menu.

## Files and interfaces (one owner each; do not edit another owner's file)
| File | Owner | Exports |
|---|---|---|
| tools/*.py, public/city/, src/landmarks.js, src/stations.js, src/cta.js | MAP | `addLandmarks(scene)`, `STATIONS, LINES` |
| index.html, vite.config.js, src/main.js, src/gpu.js, src/city.js, src/city.worker.js, src/materials.js, src/collision.js, src/regions.js, src/signs.js | WORLD | below |
| src/input.js, src/camera.js, src/player.js, src/vehicles.js, src/body.js, src/menu.js, src/save.js | MOVE | below |
| src/traffic.js, src/people.js, src/npc.js, src/train.js, src/bus.js, src/missions.js, src/hud.js, src/audio.js | LIFE | below |

`game` is one plain object created in main.js: `{scene, camera, renderer, city, col, input, cam, player, vehicles, traffic, people, train, missions, hud, audio, time, dt, paused}`.
Every system is `new X(game)` with `update(dt)`. dt is clamped to 0.05. Update order: input, player, vehicles, traffic, people, train, missions, camera, hud, audio, render, `input.endFrame()`.

- **Collision** (`game.col`), zero allocation:
  - `floor(x, z, yMax)` -> highest walkable surface y <= yMax, or -Infinity (over water)
  - `push(p, r, y0, y1)` -> moves p.x/p.z out of walls overlapping the [y0,y1] range; returns true on hit and sets `col.nx, col.nz` (unit normal)
  - `ray(ox,oy,oz, dx,dy,dz, max)` -> hit distance or max (walls, floors, roofs)
- **City** (`game.city`): `graph = {nx, nz: Float32Array, sig: Uint8Array, edges:[{a,b,cls,oneway,w,pts:Float32Array(x,z..),len}], out:[[edgeIndex*2 + (reversed?1:0)...] per node]}`; cls index: motorway, trunk, primary, secondary, tertiary, residential, unclassified, living_street. `loop: Float32Array(x,z..)`. `signal(node, dirx, dirz)` -> 0 green, 1 yellow, 2 red (time based, N-S and E-W alternate).
- **Input:** `down(code)`, `hit(code)` (this frame only), `mx, my` (mouse delta), `wheel`, gamepad merged into `moveX, moveY` (-1..1).
- **Player:** `pos` (feet, Vector3), `vel`, `yaw`, `mode: 'foot'|'car'|'boat'|'heli'`, `vehicle`, `stamina` 0..3, `teleport(x,z)`, `focus` (Vector3 used by camera, shadows, streaming).
- **Vehicles:** `list` of `{type, pos, vel, yaw, speed, occupied}`, `spawn(type,x,z,yaw,color)`, `nearest(pos,r)`, `enter(v)`, `exit()`. Car geometry comes from `body.js: carGeometry()`, person from `personGeometry()`; LIFE reuses both in instanced meshes.
- **Traffic:** `takeNearest(pos, r)` -> `{x,z,yaw,color}` and removes that car (MOVE turns it into a drivable one), `obstacles(x,z,r,fn)`; `player.hitBy(vx,vz)` knocks the player over.
- **HUD:** `prompt(text|null)`, `toast(text)`, `setMission({title, line, time}|null)`.

## Look
Stylized low-poly, late-afternoon sun from the south-west (elevation ~38 deg), warm light, cool shadows, light lake haze.
One city material for all static geometry; facades drawn in the shader from wall-space UVs already scaled to whole bays and floors
(no cut-off windows), windows fade to their average tone with distance (no shimmer). Shop-front ground floor. Sky-coloured
glass reflections. Roof boxes and Chicago water tanks. Near dynamic shadow map (140 m) + a whole-city shadow map drawn only when tiles arrive,
joined through `material.receivedShadowNode`.

## Movement targets
**On foot (Deadlock-like):** run 7 m/s, sprint ramps to 10.5 after 0.6 s of moving; ground accel reaches speed in ~0.12 s, stops in ~0.1 s, no ice.
Camera-relative strafing, body turns toward travel. Jump apex 1.5 m, gravity 24 (30 falling), 0.1 s coyote, 0.12 s buffer. Air control steers without killing momentum.
Double jump, dash (Shift, 0.22 s burst at ~19 m/s, any direction, ground or air) each use one of 3 stamina pips (1 back per 2.2 s).
Slide (Ctrl/C while fast): low friction, keeps dash speed, jump out of it keeps momentum (dash-jump and slide-jump are the skill moves).
Wall jump. Mantle ledges up to 2.4 m above feet. Swim; Space near the river wall climbs out. Falls never kill.
**Camera:** over the right shoulder, mouse look has zero smoothing; only position lag is eased (exponential, framerate independent). Pulls in at once for walls, eases back out. FOV widens with speed. No jitter at 30, 60, 144 Hz.
**Car:** arcade grip with handbrake drift, 0-100 km/h in ~5 s, ~190 km/h top, body roll/pitch, steering eases with speed, chase camera that swings behind but yields to the mouse.
**Boat:** planing hull, drift, bob, wake. **Helicopter:** W/S pitch, A/D yaw, Q/E strafe, Space/Ctrl up/down, self-levelling, lands on roofs.
F enters/exits anything, including traffic cars.

## CTA system
- **Lines (elevated, phase 1):** Brown, Orange, Pink, Purple Express and Green on their real tracks and in their real directions: Brown runs the Loop
  counter-clockwise; Orange, Pink and Purple clockwise; Green passes through both ways via Lake and Wabash. Lines enter and leave at the map edge.
- **Stations:** every real elevated station inside the map (the 8 Loop stations plus the ones on the approaches, such as Merchandise Mart, Chicago, Clinton,
  Roosevelt), at real positions. MAP builds platforms (top y=7.6, clear of trains), canopies and walkable stairs as ordinary boxes in `city.json`, so rendering and collision are free.
- **`src/cta.js`** (written by build_map.py): `STATIONS = [{name, x, z, lines, platforms:[{x,z,dirx,dirz,len}], stairs:[{x,z}]}]`,
  `LINES = [{name, color, closed, pts:[x,z,..], stops:[{station, s}]}]` (s = metres along pts; one entry per direction where needed).
- **Trains (LIFE):** simulated on shared track with spacing so they never overlap at junctions, braking, opening doors, ~12 s dwell, coloured line signs, next-train countdown and announcements.
- **Riding:** walk through open doors (or F), stand or walk inside while carried, get off at any stop, ride the roof. `train.floorAt(x,z,yMax)`, `train.velAt(x,z)`, `train.push(p,r,y0,y1)`; Player combines these with `col`.
- **Buses:** CTA buses on a few real routes (Michigan Ave, State, Madison/Washington), stops with shelters, board and ride as a passenger.
- **Map:** CTA lines in their colours and station names on the minimap and a full-screen map (M).
- **Later (phase 3):** Red and Blue line subways, which need an underground level.

**Platforms (2026-12-26).** After every city build run `node tools/kimball.mjs`, then `node tools/platforms_place.mjs` (adds `benchAt`, `guards`, `posts` and clear name-board
spots to `src/cta.js`), and check with `tools/audit_platforms.mjs` (boards hidden, open edges, benches without a seat). Platform benches register with `player.seats` in `src/city.js`.

## NPCs
- **Crowd:** instanced pedestrians with states: walk, wait at crossings, stand and chat, sit, look at phone, run from danger, get knocked down and get up, wait on platforms, board and leave trains.
- **Named characters:** ~8 people at fixed places, each with a look, a name and a few lines. F talks (small dialogue box with choices). They give the missions and hints, and react to your results.
- **Drivers:** honk when blocked, brake for you, get out and shout when you take their car.

## Signs and real stations (phase 1.5)
**Destination signs.** Every train and bus shows line and destination, front, rear and sides, readable from the street:
| Line | Inbound | Outbound |
|---|---|---|
| Brown | Loop | Kimball |
| Orange | Loop | Midway |
| Pink | Loop | 54th/Cermak |
| Purple Express | Loop | Linden |
| Green | Harlem/Lake (westbound) | Ashland/63rd and Cottage Grove, alternating (southbound) |

Signs are in the line colour and switch from Loop to the outbound terminal while circling the Loop. Announcements, platform countdown boards and the HUD
use the same wording ("Green Line to Harlem/Lake, 2 min"). Buses show route number, name and real destination (for example "20 Madison").

**Street signs.** Green Chicago blades with white text on signal poles and corners, one per crossing street, both sides, with real names from the map
("N Michigan Ave") and the Chicago block number (0 at State and Madison, 800 per mile). Current street name on the HUD under the minimap.
`city.json` becomes `[base64, {names:[...], edges:[nameIndex per graph edge, -1 for none]}]`.

**Shared text.** `src/signs.js` (WORLD): `makeTextAtlas(labels) -> {texture, uv(i)}` with labels `{text, bg, fg, stripe?, w, h}`; one canvas texture with
mipmaps, drawn at load. All signs instanced: at most 3 extra draw calls for streets and stations, 1-2 for vehicles.

**Stations.** Each station follows the real one, researched, not one template: platform type (side or island), length, canopy shape and colour, station house,
mezzanine, transfer bridge, stair positions by street corner, railings, windbreaks, real name signs. Facts and sources go in `docs/stations.md` before modelling.
Where the real station is closed or being rebuilt, model its last open form and say so.

## Phase 4: the whole city
All of Chicago inside the city limits at 1:1 (O'Hare to Hegewisch), streamed around the player. Downtown must stay at least as good and as fast as it is now.

**4a. Streaming core (MAP, WORLD)**
- **Regions** of 2048 m, index rx=floor(x/2048), rz=floor(z/2048), each 4 x 4 tiles of 512 m (tiles now aligned to multiples of 512). Every region that touches the
  city limits is playable (Overture `divisions` gives the boundary); beyond that only the far ring.
- `public/city/r_<rx>_<rz>.json` = `[base64 gzip int16, {names, edges}]`, same sections and order as city.json but coordinates relative to the region's north-west corner (0.1 m).
  Items belong to the region holding their centre; graph edges to the region holding their midpoint. Graph nodes are joined across regions by exact world position in 0.1 m units.
- `public/city/index.json` = `{version, regions:[[rx,rz,bytes]], bounds, boundary}`. `public/city/far.json` = whole-city coarse layer at 4 m units: water, parks, major roads,
  rail lines and every building >= 25 m, for the skyline and the city map. `city.json` goes away.
- **Rings:** full detail within ~700 m; simplified (no markings, props, garages, roof detail) to ~2 km; far layer beyond. Hysteresis, no popping that a player would notice, haze covers the hand-over.
- Load order: spawn tiles, view direction, then outward; prefetch ahead by velocity (helicopter 70 m/s must never outrun loading). Unload beyond ~3.5 km, freeing GPU and collision memory.
  Never fall through unloaded ground: hold or slow the player until collision exists.
- Uploads are spread over frames: no frame over 4 ms of streaming work.
- **Neighbourhood look:** Chicago's houses, not downtown blocks: gable, hip and flat roofs by footprint and height; bungalows, two-flats and three-flats with stoops, brick courtyard blocks,
  garages on alleys, corner shops on arterials, warehouses in industrial areas, parkway trees, wooden utility poles in alleys.

**4b. Life everywhere (LIFE, MOVE)**
- Traffic, people, signals, street signs and pedestrians work in any region through a graph that gains and loses regions at run time.
- City map (M) for the whole city with zoom and pan; click a station or landmark already visited to fast travel. Vehicles parked across the city, boats in harbours, helicopters at a few pads.
- Missions stay downtown first; then one per side of the city.

**4c. CTA everywhere**
- All eight lines on their real tracks with every station (about 145), by type (elevated, embankment, expressway median, street level), distinct designs where the real ones are distinctive.
- Red and Blue subway sections: trains run through tunnels between portals; underground stations come with the underground level (phase 3).
- Main bus routes on the arterial grid.

**4d. Landmarks outside downtown**
- **Live:** Wrigley Field, United Center, Soldier Field, Museum Campus, Rate Field, Museum of Science and Industry, Garfield Park Conservatory, Chinatown gate, Logan Square column,
  Uptown and Aragon, Lincoln Park Zoo, University of Chicago, Pullman, Humboldt Park, Midway, O'Hare.
- **Live (2026-12-30):** Calumet bridges and the Skyway's truss (`src/calumet.js`), harbours, beaches and the harbour light (`src/lakefront.js`;
  `tools/lakefront.py` makes `src/lakefront_data.js` from the map's source).
- Rules learnt: stand on the map's outline; openings over paths; no trees, signs or shop windows left from the building replaced (checked on the running game's lists, not on the
  rule alone); a view of each in `tools/audit_flicker.mjs`; what is not in a source is reported as an estimate.

**4e. Hand-matched neighbourhoods (owner's order: after 4c and 4d)**
1. **Wrigleyville:** Clark, Addison, Sheffield, Waveland and the blocks around them, matched to photos: Wrigley Field's surroundings and Gallagher Way, the rooftop
   grandstands on Waveland and Sheffield, the Clark Street bars, Addison station (Red Line) and the typical greystones and three-flats. Wrigley Field itself comes with 4d.
   Real business names and logos only as plain, generic signs unless the owner decides otherwise. Reference photos never go in the repo.

**Budgets:** first playable no slower than today, <= 250 draw calls, <= 3 M triangles in view, JS heap + buffers <= 1 GB, <= 60 MB repo data, median region <= 350 KB gzipped.
Hills are not drawn; road heights are phase 5.

## Start menu, saves and browser shortcuts
- Start menu: Continue, New Game, Load Game, Options, Exit. Pause menu: Resume, Save, Load, Options, Quit to Main Menu.
- During play every browser shortcut the page can catch is blocked; in menus they work normally. Ctrl+W, Ctrl+T and Ctrl+N can only be blocked in fullscreen with keyboard lock
  (Chrome, Edge), so play starts in fullscreen by default. Elsewhere the browser asks before closing. C is slide and descend; Ctrl only as an option.
- Saves live in the browser (localStorage): 3 slots and an autosave. A page cannot close its own tab, so Exit saves and says the tab can be closed.

## Phase 5: road levels (interfaces; MAP writes, WORLD draws, LIFE and MOVE follow)
The ground stays at y = 0. Roads are only ever raised, never dug: where the real street dips under a viaduct, the viaduct goes up instead. River bridges, Lower Wacker and tunnels stay as they are.
Dry run of `tools/levels.py` on the live city: 1,460 road crossings without a junction, 3,970 of 67,451 edges raised, steepest 9 %, highest 12.1 m, 65 KB for the whole city;
2,460 clearances wanted, 72 not met (Circle Interchange among them).
- **File:** a last section in each region file, after lots and parks: `count`, then per raised edge `edge index, n, n x (ds, y)`, both in 0.1 m along the edge's `pts`. No section = all flat. Old readers must not be handed new files.
- **Graph (`city.graph`, WORLD):** a raised edge gets `lv: Float32Array [s0, y0, s1, y1, ..]`, a flat one `lv: null`; nodes get `ny: Float32Array`. `heightAt(edge, s)` in `src/regions.js` returns the road surface,
  linear between points, no allocation. Everything that follows an edge uses it; nobody computes heights another way.
- **Drawing (WORLD):** deck 0.9 m thick, concrete parapet 0.85 m, piers no more than about 30 m apart and never in a carriageway, on tracks or on a crosswalk; earth or a wall under ramps lower than 2.5 m, open above.
  Markings, lamps and signs sit on the deck. Decks are part of the tile mesh (no new draw call); far tiles get a plain ribbon. Collision: deck top walkable and drivable, underside solid, parapets solid.
- **Ground under a deck (MAP):** the asphalt that belonged only to the raised road becomes pavement or grass; buildings, trees and props must not reach into a deck or its clearance.
- **Exits (MAP data, WORLD signs):** green signs at the real ramps with route, destination and street from Overture (1,184 of 1,286 ramps have them); it has no exit numbers, so none are shown. `tools/exits.json`, baked into the `p_` files.
- **Traffic, buses, people (LIFE):** height and pitch from `heightAt`; vehicles on different levels (more than 3 m apart) ignore each other; no pedestrians on motorways or ramps.
- **Driving (MOVE):** cars keep contact on slopes to 9 % and crests, never drop through or snap between levels, respawn on the level they were on; camera does not cut through a deck from below; city map and prompts take the nearest level.
- **Budget:** at most +6 draw calls, +5 % triangles, tile building at most +10 %, and nothing on the first screen's download beyond the heights.
- **Test places:** Circle Interchange, Lake Shore Drive at Wacker/Grand and at the Museum Campus, the Ohio St ramps, Kennedy at Belmont, Dan Ryan at 63rd, Skyway, a street under the L and a street under a railway viaduct.

## Driving upgrade (owner's request, 2026-12-25; MOVE)
Today: one kind of car, one top speed (53 m/s) and one grip for all, no gears, no wheelspin, no surfaces, no damage, no boost. Keep what works: arcade handling, easy to catch, camera that yields to the mouse. In this order:
1. **Weight and grip.** Front and rear axle with their own slip: understeer when too fast into a corner, a tail that steps out on throttle or handbrake and can be held and caught; weight moves under braking, throttle and in corners
   and changes grip; body pitch and roll come from that, with spring and damper. Steering lock falls with speed and helps counter-steer. A drift is started by handbrake or a flick and kept with throttle.
2. **Gears and engine.** Automatic 5 or 6 speeds: pull falls in each gear, a short dip on the shift, engine sound follows the revs. Reverse as now. Brake lights and reversing lights.
3. **Car types.** Today all cars share one shape. Five shapes the player can tell apart, each with its own mass, power, top speed, grip and brakes: compact, sedan, SUV, taxi, sports car. Traffic stays one draw call (same topology, shape picked in the vertex shader). Taking a car from traffic gives that car. One table, no new code paths.
4. **Surfaces.** Grass, sand and dirt: less grip, drag, dust; asphalt full grip. From the ground type already under the car, read once per step for the car, not per wheel.
5. **Feel.** Tyre marks (one ring buffer, one draw call), smoke from spinning or sliding tyres and dust (one instanced mesh), sound of tyres, wind and impacts, a small camera shake and widening of view with speed, landing squash after a jump.
6. **Crashes.** Speed lost and spin by where and how hard the car is hit; cars hit are pushed by mass. Visible damage only if it costs nothing: darker, bent panels by a vertex offset. A car never explodes or strands the player.
7. **Controls.** Gamepad triggers and stick are proportional; keyboard steering eases in as now. Horn on H if the key is free. The help page lists the keys.
   Cruise control (owner's request): C holds the current speed without W, W raises it, C / S / Space / a crash / getting out ends it; the held speed shows by the speedometer.
- **Checks:** 0-100 km/h, braking distance from 100, top speed and corner speed per type printed by `test_move`; same result at 30, 60 and 144 Hz; every level case of phase 5 still passes; a drift can be held 5 s and ended straight by the test driver;
  no more than +2 draw calls, no allocation per frame, physics step cost at most +30 %.

## Third-person train view (owner's request, 2026-12-25; MOVE)
The owner turned down a film-like view with changing shots: just the third-person camera, but of the train.
- While riding a CTA train (standing or seated), **V** switches between the view of the hero inside and a chase camera of the train itself. A hint shows on boarding ("V  train view"); help page and a free gamepad button list it.
- It works like the car camera: the mouse turns it freely around the train, raw, no smoothing; without the mouse it swings back behind the train after a moment. The pivot is the car the hero is in, a little above its roof;
  far enough back to see several cars, near enough to feel the speed; a wider view with speed as in the car.
- It keeps out of walls, decks, roofs, station canopies and the ground with the same boom as today, without pumping when posts pass by. In a tunnel it pulls in behind the train under the ceiling; if there is no room, the inside view takes over until daylight.
- The hero stays where they are. V again, walking, F, E or leaving the train bring the inside view back. It stays on through stops. HUD unchanged.
- **Cost:** no new draw call of its own, no allocation per frame, streaming still follows the player.

## Later: Godot version (owner's request, once the browser game is done)
- Reused as is: `tools/*.py`, the region files and their format, CTA lines and stations data, station notes, tuning numbers, budgets, missions and dialogue text.
- Rewritten: everything in `src/` (rendering, shaders, streaming, movement, traffic, HUD, audio).
- Until then: keep data and tuning numbers in plain tables, apart from three.js code, and keep the region format documented here.
- Decided by the owner: finish every phase in the browser first, then start the Godot version.

## Budgets (desktop, 1080p)
60+ FPS on integrated graphics, <= 250 draw calls, first playable under 3 s on a 50 Mbit line, total download under 2 MB gzipped.

### Phase 4 interfaces (WORLD; code against these)
World units: tiles are 512 m (`tx = floor(x/512)`, key `"tx_tz"`), regions 2048 m (`rx = floor(x/2048)`, key `"rx_rz"`). 

- **`city.ready(x, z)`** -> true when collision for that spot is loaded (or there is no data there: lake). MOVE holds the player and vehicles
  back from ground that is not ready (player.js). Do not spawn or simulate things on ground that is not ready.
- **`city.playable(x, z)`** -> true inside `city.bounds` and in a region with data (false until the index is in).
- **`city.prefetch(x, z)`** -> Promise, resolved when the ground and graph around the spot are loaded. Fast travel: `await city.prefetch(x, z); player.teleport(x, z)`.
- **`city.on(type, fn)`** -> unsubscribe function. Already loaded pieces are replayed as `add` on subscribe.
  - `'region'`: `{type:'add'|'remove', key, rx, rz, x0, z0, x1, z1, nodes: Int32Array, edges: Int32Array}`. `edges` are the graph ids added or about to be
    removed; `nodes` are the ids created, or about to be freed (nodes shared with another loaded region stay). `remove` fires while the data is still readable.
  - `'tile'`: `{type:'add'|'remove', key, tx, tz, x0, z0, x1, z1, crossings: [{x, z, dx, dz, D, lo, hi, stops}]}` (full-detail tiles only). A crosswalk point is
    `(x + dx*d - dz*lat, z + dz*d + dx*lat)`: painted zebra from d = D to D+2.8, lat lo..hi; stop lines at d = D+4.4, lat pairs in `stops`.
- **`city.graph`** (one object for the whole run, never replaced): `nx, nz: Float32Array`, `sig: Uint8Array`, `offset: Float32Array` (signal phase),
  `owner: Int32Array` (intersection id for nodes inside a signalled intersection, else -1), `out: Array` of `edge*2 + reversed` per node,
  `edges: Array` (`{a, b, cls, oneway, w, pts, len, name}`, **null in free slots**), `nodeGen, edgeGen: Uint32Array`, `version`.
  `nx.length` is the capacity (32768 nodes); a free node has `out[n].length === 0`. Ids are reused after removal: keep `(id, gen)` and check
  `graph.edgeGen[id] === gen` before trusting a stored id. `edges.length` grows; always skip nulls.
- **`city.streetAt(x, z)`**, **`city.signal(node, dx, dz)`** work anywhere loaded. **`city.bounds`** `{x0,z0,x1,z1}` is the whole playable extent.
- `prepareRoads` (city.worker.js) skips null edges, but it is a whole-graph pass: prefer the events above to calling it at run time.
- Data notes for MAP: region header `X0 = Z0 = 0` and `NX = NZ = 4`, coordinates relative to the region's NW corner; building style 6 = house, 7 = industrial.
- **Region files as built (MAP):** header and style ids as above; the style byte is just the style (0..7). For houses (6) the data's roof choice is in `apex`:
  `apex > 0` gable (ridge along the footprint's long side), `apex < 0` hip, `0` flat; `hi` is the eave and `|apex|` the rise above it. Garages are style 6,
  under 70 m2 and at most 4 m (no separate flag). `apex` is 0 on houses and industrial inside today's downtown box (x -1792..1792, z -2560..2560).
  The two far sections at the end are empty (far.json replaces them); the loop ring is only in the region holding its centre (empty elsewhere);
  L track lines and deck are clipped to each region. `index.json`: `bounds` is `[x0,z0,x1,z1]` of the city limits, `boundary` a list of rings, each flat `[x,z,x,z,...]` in metres.
- **`far.json` (MAP; its own format, not city.json's, so `decode()` cannot read it):** `[base64 gzip int16, {unit: 4}]`, all coordinates absolute world metres / 4.
  A ring is `count, x, z, then deltas`; a polygon is `ringCount, rings`; each list starts with its length. In order: land polygons (everything else is water),
  park polygons, major roads `(cls 0..3, ring as open line)`, rail lines `(elevated 0/1, open line)`, buildings >= 25 m `(height*2.5, two colour words as in regions, ring)`.
  The buildings include downtown's, so no separate `tall` list is needed.

**Parking lots (MAP, ships with the 4c data; WORLD reads and draws).** Each region file gets a section appended **after today's last word** (the `0 0` far
placeholder): for each of the 16 tiles, in the same order as the tiles: `count`, then per lot `bearing`, `polygon` (same polygon encoding as the ground layers:
ring count, then per ring point count and delta pairs in 0.1 m). `bearing` = direction of the lot's longest side in whole degrees, 0..179, from +x towards +z;
stall rows run along it. Lots are cut out of pavement (not out of parks or water) and hold no trees. The reader must accept files with and without the section
(today `src/city.worker.js` throws if words are left over). WORLD draws them as asphalt with stall lines in the shader; they are walkable ground at pavement height.

**Park trees and building heights (MAP, two calls to add in `tools/region.py`; see the docstrings).** `tools/parks.py` appends a section after the lots: per tile
`count`, then `kind` (1 no trees, 2 wood, 3 cemetery, 4 golf course, 5 park), `polygon`. `src/parks.js` generates the trees from it in the worker; files without
it still get trees in open parkland, but also on pitches and fairways. `tools/heights.py` gives surveyed storeys to the few buildings with no height or floors.

### Phase 4c interfaces (MAP proposal; LIFE code against this). New data is being built in a scratch folder until merged.
- **`src/cta.js`** keeps `STATIONS` and `LINES`; `pts` stays flat `[x,z,..]`, so today's code keeps working. New fields:
  - `LINES[j].y`: one number per point of `pts`: rail-top height in metres (car floor = y + 1.0). Downtown elevated is 6.6 (floor 7.6, as now), street level 0.3,
    subway -8. Ramps are at most 4.5 %. Missing `y` means 6.6.
  - `LINES[j].tunnel`: `[[s0, s1], ..]` metres along `pts` where the line is underground (hide or cull trains there; do not collide with them from the street).
  - `LINES[j].dest`: the headsign for that entry ("Howard", "95th/Dan Ryan", "Loop"...). Lines are one entry per direction: Red 2, Blue 2, Green 4 (two branches),
    Yellow 2; Brown, Orange, Pink and Purple stay one round trip through the Loop.
  - `STATIONS[i].type`: `'elevated' | 'embankment' | 'median' | 'street' | 'subway'`; `floor`: platform top height (7.6 elevated, 1.3 at street level).
  - `STATIONS[i].underground: true` for subway stations: `platforms` is empty, `stairs` holds the street entrance. Names repeat (five "Western"): use the index.
  - `STATIONS[i].gen: true` on every station outside today's 13 (drawn by the generic or special designs in stations.js).


#### LIFE comments on the 4c proposal (not implemented yet)
The format works for trains if these hold; 1-4 are needed, the rest are wishes.
1. `stops[].station` is the **index** into `STATIONS` (names repeat). Each entry of `LINES` also needs `closed`: true only if `pts` really joins up with no jump or hairpin.
2. **Terminals.** For an open entry, `pts` runs at least 70 m past the first and last stop (a train is 60 m long and waits there; it must not appear out of nothing at a
   platform). A round trip that reverses at an outer terminal is two open stubs or `closed` with a drivable turn-round; a 180 degree jump between the two tracks will not do.
3. **Level platforms:** `floor` = `y` + 1.0 exactly at every stop, and `y` level over 35 m either side of the stop's `s`. A station with tracks on two levels gives one
   entry per level (or a `floor` per platform).
4. **Underground stations** always have at least one `stairs` point on open pavement: it is where a rider is put off and where someone boards until tunnels exist.
   `tunnel` ranges start and end at the portals, where `y` <= -3.
- `y` is linear between points, so put a point at every change of grade. Trains will treat tracks more than 4 m apart in height as not conflicting (subway under the L).
- Size matters: `cta.js` loads at start-up. Simplify `pts` to about 0.5 m error (keep the grade points), or ship the lines as a data file fetched after start.
  Citywide, LIFE will run far trains by timetable and reserve blocks only near the player, so no extra data is needed for that.

#### Neighbourhood names (LIFE wish, for MAP to add with 4c; optional)
`public/city/areas.json` = `{"version":1,"areas":[{"name":"Logan Square","x":-6900,"z":-4400,"rings":[[x,z,x,z,..]]}]}`, plain JSON, whole world metres (integers),
from Overture divisions (`subtype` neighborhood / macrohood, inside the city). `rings` are outer rings simplified to ~30 m; omit `rings` where Overture only has a point
(the HUD then takes the nearest point within 1.5 km). The HUD shows the name on entering and on the city map. Under 60 KB.

#### MAP replies (built in the scratch folder, checked by script, not yet tried in the running game)
1. Yes: `stops[].station` is the index into `STATIONS`. Every entry is `closed: false`.
2. Every entry runs at least 70 m past its first and last stop. A round trip (Brown, Orange, Pink, Purple) is one open path through the Loop with those stubs at
   the outer terminal; there is no turn-round, so end the run at one end and start again at the other.
3. `floor` = `y` + 1.0 at every stop and `y` is level 35 m either side. No station entry has two levels; `platforms[].floor` is given as well.
4. Every underground station has a `stairs` point on open pavement. `tunnel` ranges start and end where `y` = -3.
- `pts` are simplified to 0.35 m with grade points kept; `cta.js` is about 285 KB (not split).
- `areas.json` is delivered as described (about 300 names, 110 with outlines, 32 KB).
