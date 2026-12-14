# Kit Minecraft AI

An autonomous Minecraft AI player being built **from scratch in pure Node.js** — no Mineflayer, no runtime dependencies at all. The Minecraft protocol, planner, memory, dashboard and auto-updater in this project are our own code.

> **Honest status: all 13 phases built (v1.0.0).** The bot logs in with our own protocol code (no Mineflayer), understands the world/inventory, moves with its own A* pathfinding, collects, crafts/smelts, mines, fights/flees, guards, shelters, **plays autonomously** (planner loop + optional OpenRouter advice with just `OPENROUTER_API_KEY`, model defaults to `openrouter/free`), remembers explored chunks/danger/resources, builds huts/walls/farms, stores valuables in chests, and shows a live dashboard with world map, manual movement and masked config. Verified in game on a local vanilla 1.21.1 server, including the Phase 13 acceptance run (`node scripts/acceptance-test.js` — all checks passed). Railway-ready — see `RAILWAY.md`. Honest limits: Microsoft online-mode sign-in, protocols 774/775 in-game testing, and public-server rules/anti-cheat are not yet proven.

## Quick start (Windows)

1. Install Node.js 20+ from https://nodejs.org/
2. Unzip this folder.
3. Open `config.json` and set:
   - `server.host` / `server.port` — a server that **permits automated clients**
   - `bot.username` — the bot account name
   - `bot.owner` — your Minecraft username
   - `bot.objective` — e.g. `Start a survival adventure`
4. Double-click `start.bat`.
5. Open the owner dashboard: http://127.0.0.1:8787
6. Click **Connect bot**. Or set `connection.autoConnect` to `true` in `config.json` to log in on startup.

Supported protocols: 1.21.1 (767, tested in game), 1.21.11 (774) and 26.1 (775, login/configuration IDs verified, in-game test pending). Many servers accept an older protocol through ViaVersion. Online-mode servers need a legitimate Microsoft/Minecraft account token; the encryption/session flow is implemented, and the Microsoft sign-in screen is the next sub-step. Without a token the bot stops with a clear message — it never bypasses authentication.

No `npm install` is needed. There are no dependencies.

## What works today

- **Raw protocol status ping** (`src/protocol/`): VarInt framing, handshake, status request, latency ping — written from scratch on a TCP socket. On startup it checks your configured server and reports version, players, latency and MOTD.
- **Login protocol** (`src/protocol/client.js`): handshake → login → configuration → play, with compression, AES encryption + session-server join for online mode (token required), login plugins, cookies, known packs, registry data, keep-alive, teleport confirmation, spawn/health/time/chat events, auto-respawn, and sending chat/commands.
- **World model** (`src/world.js`): paletted chunk-section parsing, block lookup by position, block search by name (logs, ores, crafting table, lava...), nearby-block summary, ground check, block-change updates, block entities, entity/player tracking with movement.
- **Inventory** (`src/inventory.js`): window items/set-slot parsing with 1.21 data components (damage, enchantments, custom names, food), held item, equipment, item counts, empty/full detection.
- **Registry data** (`src/data/registry-767.json`): 1,060 blocks / 26,684 block states, 1,333 items, 130 entity types for 1.21.1, generated from the vanilla server's own reports (`scripts/generate-registry-data.js`). 1.20.1 (protocol 763) registry data is also included and tested in game; other protocols report names as unknown until their data is generated and tested. Set `MC_PROTOCOL=0` to auto-detect the server version before login.
- **Movement** (`src/physics.js`, `src/pathfinder.js`, `src/navigator.js`): vanilla-style physics at 20 ticks/s, A* over standable positions (walk/diagonal/jump/drop, lava avoided), goto/follow with replanning when stuck, sprint when far and fed.
- **Owner chat commands**: the player named in `bot.owner` / `MC_OWNER` can type in game chat: `come`, `follow`, `stop`, `goto x y z`, `collect wood`, `mine stone`, `get food`, `craft <item> [n]`, `smelt <item> [n]`, `upgrade`, `eat`, `pos`, `health`, `inventory`, `help`. Nobody else can command the bot.
- **Actions + collector** (`src/actions.js`, `src/collector.js`, `src/block-data.js`): dig with vanilla break times and tool rules, place blocks against faces, equip from hotbar or main inventory (window clicks, protocol 767), attack, eat best food, walk over drops; collector jobs verify inventory actually grew.
- **Crafter** (`src/crafter.js`, `src/recipes.js`): core survival recipes (tools/armor all tiers, table, furnace, chest, torch, bed, bucket, shield...), recursive intermediates, station finding/placing/opening, furnace smelting (ores, food, charcoal, glass), best-armor equipping, `upgradeEquipment()` progression.
- **Railway hosting**: `railway.toml` + `Procfile`, env-var config (`MC_HOST`, `MC_USERNAME`, `MC_OWNER`, `AUTO_CONNECT`, `DASHBOARD_TOKEN`...), `/healthz` health check, token-protected dashboard. Full steps in `RAILWAY.md`.
- **Hierarchical planner** (`src/planner.js`): long-term goal → strategic objective → tasks → game actions. Survival rules (lava, low health, hunger, night, threats) always outrank progression (wood → stone → iron → armor → diamonds → base).
- **Persistent memory + learning** (`src/memory.js`): objective, base, remembered locations, task success/failure rates. A task that keeps failing changes the planner's recovery advice. State survives restarts (`data/memory.json`).
- **Task scheduler** (`src/task-scheduler.js`): timeouts, bounded retries, recorded outcomes. Missing specialist modules fail honestly with `No module registered yet`.
- **Safety controller** (`src/safety.js`): pause/resume, owner emergency stop (two steps to clear), action rate limiting, and human-verification pause. CAPTCHA/anti-cheat/auth are **never** bypassed — the bot pauses and asks you.
- **Owner dashboard** (`src/dashboard/`): server status, bot state, current plan with explanation, memory, update status, live logs, and controls (set objective, pause, resume, emergency stop, check server/update). Localhost only by default.
- **Auto-updater** (`src/updater.js`): see below.

## Auto-update

The bot can update its own files automatically for future versions:

1. It checks a small JSON **manifest** on startup and then every `update.checkIntervalHours` (default 6).
2. If the manifest version is newer, it downloads the update ZIP.
3. It verifies the ZIP's **SHA-256** against the manifest. A mismatch refuses the update.
4. It **backs up** every file it will change into `.backup/` (keeps the last 3 backups).
5. It applies the update **without touching** `config.json`, `.env`, `data/` (your memory) or `logs/`.
6. It syntax-checks every updated JS/JSON file and **rolls back automatically** if anything is broken.
7. It only auto-applies when safe: not in combat, not mid-task, health not low, no emergency stop.

To enable it, set `update.manifestUrl` in `config.json` to where update manifests are hosted (for example a GitHub release). Manifest format is in `update-manifest.example.json`.

Manual controls:

```text
npm run check-update   check for a newer version
npm run update         download and apply it now
npm run rollback       restore the previous version from backup
```

After an update, restart the bot to run the new version.

## Configuration

All settings live in `config.json`: server profile, reconnect backoff, survival thresholds, AI provider, dashboard host/port, and update behaviour. The optional LLM planner (Phase 9) reads `OPENROUTER_API_KEY` from a local `.env` file (see `.env.example`). Never put your Minecraft/Microsoft password in config, `.env`, or chat.

## Rules this bot follows

- Only connect to servers that permit automated clients; respect server rules and rate limits.
- Legitimate account authentication only. No CAPTCHA bypass, no anti-cheat evasion, no impersonation, no exploits.
- Human verification required → pause and ask the owner.
- Owner emergency stop is always available in the dashboard and with Ctrl+C.

## Configuration (Railway Variables)

Everything is configurable by environment variables — the same names work in
Railway's Variables tab and in a local `.env` file (see `.env.example` for
all of them, including future-phase ones). The essentials:

| Variable | Example |
| --- | --- |
| `MC_HOST` / `MC_PORT` | `play.jartexnetwork.com` / `25565` |
| `MC_USERNAME` / `MC_OWNER` | `KitBot` / your Minecraft username |
| `MC_PROTOCOL` / `MC_AUTH` | `767` / `offline` |
| `AUTO_CONNECT` | `true` |
| `DASHBOARD_TOKEN` | a long secret (required on Railway) |
| `OPENROUTER_API_KEY` | `sk-or-...` (optional; enables the AI advisor) |
| `OPENROUTER_MODEL` | `openrouter/free` (default — you can skip this one) |

Startup logs print active settings with secrets masked, plus warnings for
missing/invalid values. Full table in `RAILWAY.md`.

## Tests

```text
npm test
```

Covers protocol primitives, packet framing (including compression), memory persistence, safety states, planner priorities, scheduler timeout/retry, ZIP CRC, updater checksum/apply/protect/rollback/zip-slip, dashboard API, a full fake-server login flow, online-mode rejection without a token, registry mapping, chunk parsing/block search, inventory components, entity tracking, physics and pathfinding. Phases 2-4 were also verified in game on a local vanilla 1.21.1 server.

## Docs

- `PRD.md` — product requirements
- `ARCHITECTURE.md` — modules and interfaces
- `DESIGN.md` — design decisions and why
- `DEVELOPMENT_PLAN.md` — the 13 phases and current status
- `TESTING.md` — test strategy and in-game acceptance tests
