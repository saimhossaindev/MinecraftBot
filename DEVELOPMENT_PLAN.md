# Development Plan — Kit Minecraft AI

Rule for every phase: implement → run tests → inspect → fix → update docs →
verify integration. A feature is not complete because code exists; in-game
behaviour must be tested on a controlled local server before it is claimed.

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Foundation: config, logger, memory, safety, observer, planner, scheduler, raw status protocol, dashboard, auto-updater, docs, unit tests | **Done (v0.1.0)** |
| 2 | Login protocol from scratch: handshake/login/configuration/play states, compression, encryption + session join, keep-alive, teleport confirm, respawn, chat | **Done (v0.2.0)** — verified in game on local vanilla 1.21.1 offline server; Microsoft device-code sign-in screen still to add for online-mode accounts |
| 3 | World model: chunk parsing, block/entity tracking, inventory packets; observer fed by real snapshots | **Done (v0.3.0)** — verified in game on local vanilla 1.21.1 (exact flat layers, placed blocks found, items counted, planner on real inventory) |
| 4 | Movement & physics: position/velocity, collision, own A* pathfinding, follow/come/stop | **Done (v0.4.0)** — verified in game (goto, step jump, wall-with-gap route, follow); Railway-ready + GitHub repo |
| 5 | Resource collection: wood/stone/food gathering, block breaking/placing, drops | **Done (v0.5.0)** — verified in game (logs, cobblestone, placement, hunt, eat) |
| 6 | Crafting & equipment: recipes, crafting table/furnace use, tool progression | **Done (v0.6.0)** — verified in game (logs→wooden pickaxe→stone set→smelted iron→iron pickaxe/helmet worn) |
| 7 | Autonomous mining: ore detection, tool choice, torches, lava safety, return to base | **Done (v0.7.0)** — verified in game (iron vein, lava refusal, staircase, strip mine, return home) |
| 8 | Survival & combat: eating, shelter, threat response, weapon/shield, retreat | **Done (v0.8.0)** — verified in game (zombie/skeleton kills, guard mode, creeper flee, shelter) |
| 9 | AI strategic planning: optional OpenRouter adapter suggesting objectives inside deterministic guardrails | **Done (v1.0.0)** — autonomy loop + OpenRouter advice (key only, `openrouter/free` default), verified in acceptance run |
| 10 | Memory upgrade: explored-area map, route/danger memory, strategy learning reports | **Done (v1.0.0)** — JSON world memory (zero deps instead of SQLite), verified in game + unit tests |
| 11 | Building & base: shelter/base blueprints, chests, farms, lighting, defenses | **Done (v1.0.0)** — hut 71/71 blocks, chest deposit, farm tilled/planted 24, lighting, wall builder |
| 12 | Dashboard completion: inventory/equipment detail, world map view, manual movement, config editor | **Done (v1.0.0)** — canvas world map, manual move buttons, masked config view, autonomy/AI cards |
| 13 | Integration & hardening: local-server survival acceptance run, long-session soak, update-channel release process | **Done (v1.0.0)** — `scripts/acceptance-test.js` all checks passed on local 1.21.1; auto-update verified |

## Version reality

Minecraft protocol changes between releases. Each phase targets a specific
protocol version first (config `server.protocolVersion`), proves it on a local
server of that version, then extends. Compatibility with every server or every
version is never claimed. Servers running newer versions may still accept
older protocols through ViaVersion-style translation, but that is the server's
choice, not a guarantee.

## Update releases

Each release: bump `package.json` version, build the ZIP, compute its SHA-256,
publish ZIP + manifest (see `update-manifest.example.json`), and installed
bots auto-update under the safety rules in `DESIGN.md`.
