# Testing — Kit Minecraft AI

## Automated tests (now)

```text
npm test
```

- Protocol: VarInt/string round-trips, incomplete data, split-chunk and
  multi-packet framing.
- Memory: persistence across reload, base/locations, learned success rates.
- Safety: pause/resume, emergency-stop two-step clear, verification pause,
  update safety gate.
- Planner: survival priorities (connect, health, food, night, lava) beat
  progression; geared state plans diamond mining.
- Scheduler: handler success, timeout, honest missing-module failure,
  outcome recording.
- ZIP/updater: CRC32 corruption rejection, version comparison, SHA-256 gate,
  apply with config/data protection, rollback restores files and removes new
  ones, zip-slip refusal.
- Dashboard: page serves, status API, control API changes state.

## Live checks

- Status ping against the configured server on startup (version, players,
  latency, MOTD) — read-only, same as the multiplayer menu.
- **Phase 2 in-game verification (2026-12-14)**: local vanilla 1.21.1 server,
  offline mode, flat world. Bot logged in (compression threshold 256),
  completed configuration (11 registries), spawned at (-6.5, -60, 4.5) with
  health/food 20/20, received 109 chunks, sent chat that appeared in the
  server log, and dashboard connect/chat/disconnect controls worked.
  External public-server pings from the build VM were reset by the network,
  so public-server login still needs a check from the owner's PC.
- **Phase 3 in-game verification (2026-12-14)**: same local 1.21.1 server.
  Chunk layers read exactly (bedrock -64, dirt -63/-62, grass_block -61, air
  at feet). Items given by command were counted (oak_log x12, bread x5,
  diamond x3, iron_pickaxe x1). Placed crafting_table/oak_log/diamond_ore
  were found by name with distances; removing the ore updated the world to
  air. A summoned cow was tracked moving. Dashboard showed inventory/world
  and the planner chose "Craft armor before deep mining" from the real
  inventory. One real bug was found and fixed: 1.21.1 chunk data arrays
  still carry a VarInt length prefix.

## In-game acceptance tests (per phase, local test server)

Do not mark a phase complete until these pass in game for its scope:

1. Connect to a supported local server; authenticate an authorized account.
2. Gather wood; craft planks/sticks/table/pickaxe.
3. Collect and eat food; survive a night in shelter.
4. Mine cobblestone, then iron; smelt; craft iron equipment.
5. Mine diamonds with lava avoidance; return to base.
6. Fight or escape hostile mobs appropriately; retreat at low health.
7. Build shelter; place chest; deposit and retrieve items.
8. Disconnect/reconnect recovery; memory and objective restored after restart.
9. Emergency stop halts actions; human-verification pause works.
10. Auto-update: publish a test manifest, bot updates, config/memory intact,
    broken package rolls back.

## Regression rule

Every bug found in game gets an automated test where possible before the fix
is called done.

- **Phase 4 in-game verification (2026-12-14)**: same local 1.21.1 server.
  Goto 10 blocks arrived in 1.9s (sprint), jumped onto/over a placed
  1-block step, routed around a 2-high stone wall through its gap
  (57 nodes visited), and followed a wandering cow. No kicks or
  rubber-banding. One bug found/fixed: physics position was not synced
  from the server teleport packet, so the first path planned from 0,0,0.

- **Phase 5 in-game verification (2026-12-14)**: same local 1.21.1 server.
  Collected 4 oak logs from a placed trunk (inventory verified), mined 3
  stone into 3 cobblestone with a stone pickaxe, placed a cobblestone block
  (world confirmed), hunted a cow for 3 beef + 1 leather, ate bread with
  food 15 -> 20 (bread consumed). Bugs found/fixed: missing packed-position
  builder, wrong-tool break time for wood, drop pickup pathing to floating
  drop height.

- **Phase 6 in-game verification (2026-12-14)**: same local 1.21.1 server.
  From 6 oak logs the bot crafted planks/sticks/table and a wooden pickaxe,
  mined 11 stone and crafted the full stone tool set (pickaxe/axe/sword/
  shovel), mined more cobblestone to craft+place a furnace, smelted 8 raw
  iron into 8 iron ingots with 1 coal, crafted an iron pickaxe and iron
  helmet, and equipped the helmet. Bugs found/fixed: ContainerID is a
  signed byte on protocol 767 (not VarInt), intermediate crafting eating
  counted ingredients, crafting-table cost not counted, furnace cobble
  shortage now mines stone first.

- **Phase 7 in-game verification (2026-12-14)**: same local 1.21.1 server.
  Scan found iron vein x4 + diamond x1; diamond touching lava was refused
  by the safety check; clean iron vein mined 4/4 raw iron; staircase dug
  3-4 steps to y=-63 placing torches; 6-block strip mine through stone
  collected 4 side coal ore; return-home walked back to the start point.
  Bugs found/fixed: pathfinder goal-radius rounding made 1-step goals
  loop, drop pickup now probes reachability before chasing side pockets.

- **Phase 8 in-game verification (2026-12-14)**: local 1.21.1 server on easy.
  Zombie and skeleton killed in 4 iron-sword hits each at full health;
  guard mode detected an approaching zombie, fought and killed it;
  creeper at close range correctly assessed as flee and escaped;
  emergency shelter placed 10 cobblestone (walls + roof). Night test with
  many natural spawns taught: re-assess before chaining fights, armor score
  counts armor only, guard checks spawned state. 27 tests pass.

- **Phases 9-13 acceptance run (2026-12-14)**: `node scripts/acceptance-test.js`
  on local vanilla 1.21.1 — ALL CHECKS PASSED: login/spawn, hut 71/71 blocks
  with chest, deposit 134 items keeping food/tools/seeds, farm tilled 24 +
  planted 24 wheat, 6 lighting torches, dashboard map data (33x33), manual
  movement, autonomy cycle (base + explore tasks), world memory chunks,
  masked config. Bugs found/fixed during the run: placeBlock now equips the
  named item and verifies the exact block (incl. seed->crop aliases),
  deposit keeps seeds, autonomy respects its interval, planner only chooses
  armor when materials exist. 29 unit tests pass.
- **OpenRouter variables simplified (2026-12-14)**: one API only —
  `OPENROUTER_API_KEY` enables the AI, model defaults to `openrouter/free`;
  generic AI_* variables removed from docs (42 variables total).

- v1.1.0: protocol 763 (Minecraft 1.20.1) verified on a local vanilla 1.20.1 server: login, 109 chunks, exact flat layers (bedrock/dirt/grass), inventory, chat, goto, craft wooden pickaxe, place + dig oak log. Dashboard token login form verified (page public, API 401 without/wrong token, 200 with token). 30 unit tests pass.
