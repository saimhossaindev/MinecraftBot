# Running Kit Minecraft AI on Railway

The bot is a normal Node.js app with zero dependencies. Railway builds it
from this GitHub repo and redeploys on every push to `main`.

## Deploy (one time)

1. In Railway: **New Project → Deploy from GitHub repo → `saimhossaindev/MinecraftBot`**.
2. Open the service → **Variables** and add at least these:

   | Variable | Value |
   | --- | --- |
   | `MC_HOST` | your server address, e.g. `play.jartexnetwork.com` |
   | `MC_PORT` | `25565` (your server port) |
   | `MC_USERNAME` | bot name, e.g. `KitBot` |
   | `MC_OWNER` | your Minecraft username (only this player can command the bot in chat) |
   | `MC_PROTOCOL` | `767` (1.21.1, tested). `774` = 1.21.11, `775` = 26.1 (untested in game) |
   | `MC_AUTH` | `offline` for cracked/offline servers |
   | `AUTO_CONNECT` | `true` |
   | `DASHBOARD_TOKEN` | a long secret you invent — **required**, it protects your public dashboard URL |

3. **Settings → Networking → Generate Domain** to get the dashboard URL.
4. Open `https://your-app.up.railway.app/?token=YOUR_DASHBOARD_TOKEN`.

Do not set `PORT` — Railway provides it automatically. Never put API keys,
tokens or passwords in the repo or in chat; Railway Variables only.

## OpenRouter AI (optional)

The bot works fully without AI (deterministic planner). To enable the LLM
advisory planner, add two more Variables:

| Variable | Value |
| --- | --- |
| `OPENROUTER_API_KEY` | your key from https://openrouter.ai/keys |
| `OPENROUTER_MODEL` | e.g. `openai/gpt-4o-mini` (any OpenRouter model id) |

Setting the key turns the AI on automatically. The AI only *advises*
(dashboard "Ask AI" button, or type `ai` in game chat as owner); the
deterministic planner and safety rules stay in charge of execution.
Any OpenAI-compatible API also works via `AI_PROVIDER=openai-compatible`,
`AI_API_KEY`, `AI_MODEL`, `AI_BASE_URL`.

## All variables

Every variable the bot understands, including future-phase ones that are
safe to set now. Startup logs print the active settings with secrets masked,
plus warnings for anything missing or invalid.

| Variable | Example | What it does |
|---|---|---|
| `MC_HOST` | `play.jartexnetwork.com` | Minecraft server address |
| `MC_PORT` | `25565` | Minecraft server port |
| `MC_USERNAME` | `KitBot` | Bot in-game username |
| `MC_OWNER` | `YourMinecraftName` | Owner username allowed to command the bot in chat |
| `MC_PROTOCOL` | `767` | Protocol version: 767=1.21.1, 774=1.21.11, 775=26.1 |
| `MC_AUTH` | `offline` | offline (cracked servers) or microsoft (online-mode, future) |
| `MC_OBJECTIVE` | `Start a survival adventure` | High-level objective for the planner |
| `MC_VIEW_DISTANCE` | `8` | Chunks the bot asks the server to send |
| `MC_PROFILE` | `default` | Server profile name (future multi-server) |
| `AUTO_CONNECT` | `true` | Connect to the server automatically on startup |
| `AUTO_RECONNECT` | `true` | Reconnect automatically after a disconnect |
| `RECONNECT_BASE_SECONDS` | `10` | First reconnect delay (doubles each try) |
| `RECONNECT_MAX_SECONDS` | `300` | Maximum reconnect delay |
| `DASHBOARD_ENABLED` | `true` | Serve the owner dashboard |
| `DASHBOARD_TOKEN` | `a-long-random-secret` | REQUIRED on Railway: protects the public dashboard URL |
| `DASHBOARD_HOST` | `0.0.0.0` | Dashboard bind host (Railway sets this via PORT) |
| `DASHBOARD_PORT` | `8787` | Dashboard port (Railway provides PORT automatically) |
| `AI_ENABLED` | `true` | Enable the LLM advisory planner |
| `AI_PROVIDER` | `openrouter` | deterministic, openrouter, or openai-compatible |
| `OPENROUTER_API_KEY` | `sk-or-...` | OpenRouter API key (from openrouter.ai/keys) |
| `OPENROUTER_MODEL` | `openai/gpt-4o-mini` | OpenRouter model id |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | OpenRouter API base URL |
| `AI_API_KEY` | `sk-...` | Generic AI key (alternative to OPENROUTER_API_KEY) |
| `AI_MODEL` | `gpt-4o-mini` | Generic AI model (alternative to OPENROUTER_MODEL) |
| `AI_BASE_URL` | `https://api.openai.com/v1` | Generic OpenAI-compatible base URL |
| `AI_TEMPERATURE` | `0.3` | LLM temperature 0-2 |
| `AI_MAX_TOKENS` | `500` | LLM max reply tokens |
| `AI_DECISION_INTERVAL_SECONDS` | `20` | How often the AI may advise (future autonomy) |
| `AI_TIMEOUT_SECONDS` | `30` | LLM request timeout |
| `LOW_HEALTH` | `6` | Health at/below which the bot retreats/eats |
| `LOW_FOOD` | `6` | Food at/below which the bot eats |
| `RETREAT_HEALTH` | `8` | Health at/below which combat retreats |
| `AVOID_NIGHT_TRAVEL` | `true` | Prefer shelter at night |
| `AUTONOMY_ENABLED` | `false` | Let the bot run planner tasks by itself |
| `AUTONOMY_INTERVAL_SECONDS` | `30` | Autonomy loop interval |
| `AUTONOMY_MAX_TASKS` | `5` | Max autonomous tasks per run |
| `UPDATE_ENABLED` | `true` | Check for bot updates |
| `UPDATE_AUTO_APPLY` | `true` | Auto-apply updates (forced off on Railway) |
| `UPDATE_MANIFEST_URL` | `https://raw.githubusercontent.com/saimhossaindev/MinecraftBot/main/update-manifest.json` | Update manifest URL |
| `UPDATE_CHECK_INTERVAL_HOURS` | `6` | Update check interval |
| `UPDATE_CHANNEL` | `stable` | Update channel |
| `UPDATE_KEEP_BACKUPS` | `3` | Update backups to keep |
| `LOG_LEVEL` | `info` | debug, info, warn, or error |
| `DATA_DIR` | `/app/data` | Persistent data folder (Railway volume mount) |
| `MS_CLIENT_ID` | `—` | Microsoft app client ID for online-mode login (future phase) |
| `MS_AUTH_FLOW` | `device-code` | Microsoft auth flow (future phase) |

## Notes

- Only run **one** copy of the bot (Railway *or* your PC), or the server will
  kick one for duplicate login.
- Memory (`data/`) is not persistent on Railway without a volume. Add a
  Railway Volume mounted at `/app/data` (or set `DATA_DIR` to your mount
  path) if you want long-term memory to survive redeploys.
- Auto-update is disabled on Railway on purpose: pushing to GitHub is the
  update mechanism there. PC installs can use `UPDATE_MANIFEST_URL` instead.
- Respect the server's rules about automated clients. The bot never bypasses
  CAPTCHA, anti-cheat, or authentication.
