# Architecture — Kit Minecraft AI

Pure Node.js (>=20), CommonJS, zero runtime dependencies. Each module has one
job and a small interface; `src/index.js` wires them together.

## Modules

| Module | File | Responsibility |
| --- | --- | --- |
| Config | `src/config.js` | Defaults + `config.json` merge, `.env` loading |
| Logger | `src/logger.js` | Structured logs, daily files, live event stream |
| Memory | `src/memory.js` | Persistent objective/base/locations/outcomes (atomic JSON; SQLite-ready interface) |
| Safety | `src/safety.js` | Pause/resume/emergency stop, verification pause, action rate limit, update safety gate |
| Observer | `src/observer.js` | Snapshot → situation: threats, opportunities, needs, equipment state |
| Planner | `src/planner.js` | Hierarchical plan with explanation; survival rules first; learned success rates adjust recovery |
| Task scheduler | `src/task-scheduler.js` | One task at a time, timeout, bounded retry, outcome recording |
| Protocol | `src/protocol/varint.js` | VarInt/string framing, incremental packet reader |
| Status ping | `src/protocol/status-ping.js` | Raw TCP handshake + status + latency |
| Connection | `src/protocol/connection-manager.js` | Profiles, status checks, bot login/logout, reconnect backoff, verification state |
| Client | `src/protocol/client.js` | Login/configuration/play state machine, encryption, keep-alive, teleport confirm, chat, respawn |
| Framing | `src/protocol/framing.js` | Packet framing with compression; one-packet-at-a-time parsing for mid-stream threshold changes |
| Reader/NBT | `src/protocol/reader.js`, `nbt.js` | Packet cursor reader/builders; network NBT + text components |
| Versions | `src/protocol/versions.js` | Per-protocol packet ID tables (767/774/775); add only after real-server tests |
| World | `src/world.js` | Paletted chunks, block lookup/search, block changes, entities, players |
| Inventory | `src/inventory.js` | Slot/data-component parsing, equipment, counts, held item |
| Registry | `src/registry.js`, `src/data/registry-*.json` | Block-state/item/entity names per protocol, generated from vanilla server reports |
| Physics | `src/physics.js` | Gravity/jump/collision/swim, controls, look direction |
| Pathfinder | `src/pathfinder.js` | A* over standable positions; jump/drop/lava rules |
| Navigator | `src/navigator.js` | Waypoint following, goto/follow, stuck detection + replan |
| Actions | `src/actions.js`, `src/block-data.js` | Dig/place/equip/attack/eat/drop pickup; hardness + tool rules |
| Collector | `src/collector.js` | Wood/stone/food jobs with inventory verification |
| Crafter | `src/crafter.js`, `src/recipes.js` | Recursive crafting, station use, smelting, armor, equipment progression |
| Miner | `src/miner.js` | Ore veins, staircase/strip mining, torches, lava safety, return home |
| Combat | `src/combat.js` | Threat assessment, fight/flee, guard mode, shelter |
| AI advisor | `src/ai.js` | Optional OpenRouter advisory planner (key only, free model default) |
| Autonomy | `src/autonomy.js` | Observe-plan-advise-run loop, guard mode, safety-gated |
| World memory | `src/world-memory.js` | Explored chunks, danger/resource spots, places, learning report |
| Builder | `src/builder.js` | Hut/wall/farm blueprints, chest storage, lighting |
| ZIP | `src/zip.js` | From-scratch ZIP reader (store/deflate, CRC32) |
| Updater | `src/updater.js` | Manifest check, SHA-256 verify, backup, apply, self-test, rollback, auto-apply gate |
| Dashboard | `src/dashboard/server.js`, `page.js` | Localhost HTTP API + SSE live state + owner controls |

Planned specialist modules register task handlers with the scheduler as phases
land: movement/pathfinding, mining, combat, crafting, inventory, building,
exploration, LLM planner adapter. A task with no handler fails honestly.

## Data flow

```text
server packets -> world snapshot -> observer -> situation
situation + memory + config -> planner -> objective + tasks (with explanation)
tasks -> scheduler -> specialist handler -> game actions (safety rate-limited)
task outcome -> memory (learning) -> next plan
everything -> logger -> dashboard (SSE) ; owner controls -> safety / objective
updater -> manifest -> verified package -> backup -> apply -> self-test/rollback
```

## Snapshot contract (world layer → observer)

```js
{
  connected, health, food, position: {x,y,z}, timeOfDay, weather,
  inventory: { itemName: count }, equipment: [itemName],
  entities: [{ name, distance }], nearbyBlocks: [{ name, distance, position }],
  inventoryFull, nearLava, inWater, hasShelter
}
```

## Key decisions

- **No Mineflayer, no dependencies**: full control of protocol behaviour and
  updates; cost is building login/world/physics ourselves, phase by phase.
- **Deterministic core, optional LLM**: survival decisions must be fast,
  predictable and testable. An LLM may later suggest objectives; it cannot
  override safety rules.
- **JSON memory first**: zero-install and inspectable; interface is shaped for
  SQLite when query needs grow.
- **SSE instead of WebSocket**: same live dashboard, far less code, no deps.
- **Update safety**: checksum + backup + protected files + self-test +
  rollback + safe-moment gate. An update must never lose memory or config.
