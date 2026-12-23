# Status

Updated 2026-12-23. Phase 1, downtown.

| Piece | Owner | State |
|---|---|---|
| Plan and interfaces | Opus | done |
| Map converter and `city.bin` | MAP | done (639 KB), wrong heights fixed |
| Landmarks | MAP | done, 11 landmarks, 3 draw calls |
| World rendering, worker, collision, main loop | WORLD | done, review fixes in; playable in ~2.4 s on a software GPU |
| Movement, camera, vehicles | MOVE | done, tests pass; needs a real player's feel check |
| Traffic, people, L train, missions, HUD, sound | LIFE | started |
| CTA: 13 stations and 5 line routes | MAP | done |
| CTA: running trains, buses | LIFE | in progress |
| NPCs: crowd behaviour, named characters | LIFE | added to plan, started |
| Integration, numbers, review | Opus + Sonnet | waiting |

## Known gaps
- Stacked streets (Lower Wacker) are left out; everything is at street level.
- CTA Red and Blue line subways need an underground level (phase 3).
- Roosevelt station has side platforms instead of its real island platform; CTA stairs have no handrails.
- No police or combat yet (phase 2).
