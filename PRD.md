# PRD — Kit Minecraft AI

## Product

A modular autonomous Minecraft Java player that, given a high-level objective
("Start a survival adventure"), independently observes its environment, plans,
gathers resources, crafts, mines, defends itself, builds shelter/base, learns
from recorded outcomes, and reports everything to an owner dashboard — with
minimal owner intervention.

Built from scratch in pure Node.js. No Mineflayer. No runtime dependencies.

## Users

- **Owner** (Sam): sets objective and server, watches dashboard, pauses/stops,
  completes any human verification, approves updates policy.

## Functional requirements

1. **Connection**: configurable server profiles; raw protocol implementation;
   reconnect with exponential backoff; graceful disconnect; pause on human
   verification; never bypass CAPTCHA, anti-cheat, authentication or access
   controls; never claim compatibility with every server.
2. **Autonomy**: hierarchical planning (goal → objective → tasks → actions);
   deterministic survival rules outrank progression and any LLM advice; LLM is
   optional, configurable, and never called per game tick.
3. **Survival**: monitor health, hunger, armor, durability, food, hazards,
   time, weather, shelter; emergency behaviours for low health/hunger, night,
   full inventory, dangerous caves.
4. **Mining**: ore value + tool requirements, durability management, lava
   avoidance, torches, escape routes, explored-area memory, version-aware
   strategy (no hardcoded "best level" across versions).
5. **Combat**: threat scoring, weapon/shield choice, safe distance, escape when
   outnumbered or unarmed; survival over unnecessary fights.
6. **Crafting/equipment**: recipes, ingredient checks, tool/armor progression,
   furnace/smelting, storage management.
7. **Navigation/exploration**: own pathfinding, obstacle/fall/water/lava
   awareness, landmark and base memory, return-to-base.
8. **Building/base**: temporary shelter, permanent base, chests, farms,
   lighting, defenses, material-aware plans.
9. **Memory/learning**: persistent locations, routes, dangers, resources,
   objectives, outcomes; restore after restart; learning changes strategy from
   recorded outcomes, never self-modifies source code.
10. **Dashboard**: overview, AI activity with decision explanations, inventory,
    world map data, controls (start/stop/pause/resume/emergency stop/manual
    movement/objective), configuration, logs. Localhost by default.
11. **Auto-update**: manifest check on startup + interval; SHA-256 verified
    ZIP; backup before apply; never overwrite config/secrets/memory/logs;
    self-test after apply with automatic rollback; only auto-apply when safe;
    manual check/apply/rollback commands.
12. **Failure recovery**: every task has preconditions, expected result,
    timeout, failure conditions and recovery strategy; disconnects, blocked
    paths, full inventory, broken tools, death, API/LLM failures all handled
    without crashing.

## Non-goals

- Bypassing server rules, anti-cheat, CAPTCHA or authentication.
- Impersonating other players, exploiting or crashing servers.
- Guaranteeing any specific server accepts automated clients.

## Success criteria

Phase acceptance tests in `TESTING.md`, ending with a controlled local-server
survival run: connect → wood → tools → food → iron → shelter → recover after
disconnect/restart — verified in game, not just in code.
