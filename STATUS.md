# Status

Updated 2026-12-23. Phase 1, downtown.

| Piece | Owner | State |
|---|---|---|
| Plan and interfaces | Opus | done |
| Map converter and `city.json` | MAP | done (639 KB), wrong heights fixed |
| Landmarks | MAP | done, 11 landmarks, 3 draw calls |
| World rendering, worker, collision, main loop | WORLD | done, review fixes in; playable in ~2.4 s on a software GPU |
| Movement, camera, vehicles | MOVE | done, tests pass; needs a real player's feel check |
| Traffic, people, missions, HUD, sound | LIFE | done |
| CTA: 13 stations and 5 line routes | MAP | done |
| CTA: running trains, buses | LIFE | done |
| NPCs: crowd behaviour, 8 named characters | LIFE | done |
| Integration and review | Opus + Sonnet | played through; needs FPS and feel check on real hardware |
| Destination signs, CTA-style trains and buses | LIFE | done |
| Street signs, station name signs | WORLD + MAP | done |
| Stations matched to real photos | MAP | done; remaining differences in docs/stations.md |
| Trains and buses matched to real photos | LIFE | done, live |

## Whole city (phase 4)
| Piece | Owner | State |
|---|---|---|
| 4a Region files for all of Chicago | MAP | built: 204 regions, 39 MB; waiting for the in-game check |
| 4a Streaming, detail rings, neighbourhood look | WORLD | works; removing load spikes (worst 16 ms), lane lines and blank lots |
| 4b Traffic, people, city map everywhere | LIFE | tests pass; fixing cars that sometimes jam a junction (3 of 20 runs) |
| 4b Movement across regions, vehicles, fast travel | MOVE | done, waiting for a test on the real regions |
| Start menu, saves, shortcuts blocked in play | MOVE | started |
| 4c All CTA lines and stations | MAP + LIFE | map data started |
| 4d Landmarks outside downtown | MAP | after 4c |
| 4e Wrigleyville matched to photos | MAP + WORLD | after 4d |

## Known gaps
- Stacked streets (Lower Wacker) are left out; everything is at street level.
- CTA Red and Blue line subways need an underground level (phase 3).
- Station stairs are open straight flights, mezzanines cannot be entered, and a few station houses are missing.
- No police or combat yet (phase 2).
- Real-GPU FPS is unmeasured (built on a machine without a graphics card).
- Pedestrians pass through each other. Train cars are not connected inside.

## Measured (software renderer, local)
Playable 1.5 s, all tiles 3.3 s, 88-143 draw calls, ~1.0 MB download.

## Run it
`npm install`, then `npm run dev` and open the printed address. `?webgl` forces WebGL2, F3 shows FPS.
