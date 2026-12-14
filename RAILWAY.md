# Running Kit Minecraft AI on Railway

The bot is a normal Node.js app with zero dependencies. Railway builds it
from this GitHub repo and redeploys on every push to `main`.

## Deploy (one time)

1. In Railway: **New Project → Deploy from GitHub repo → `saimhossaindev/MinecraftBot`**.
2. Open the service → **Variables** and add:

   | Variable | Value | Notes |
   | --- | --- | --- |
   | `MC_HOST` | your server address | e.g. `play.jartexnetwork.com` |
   | `MC_PORT` | `25565` | your server port |
   | `MC_USERNAME` | bot name | e.g. `KitBot` |
   | `MC_OWNER` | your Minecraft username | only this player can command the bot in chat |
   | `MC_PROTOCOL` | `767` | 767 = 1.21.1 (tested). 774 = 1.21.11, 775 = 26.1 (untested in game) |
   | `MC_AUTH` | `offline` | for cracked/offline servers. Online-mode needs a Microsoft account token (sign-in flow coming) |
   | `AUTO_CONNECT` | `true` | bot logs in on startup and reconnects after drops |
   | `DASHBOARD_TOKEN` | a long secret you invent | **Required.** Without it anyone with the Railway URL could control the bot |

   Do not set `PORT` — Railway provides it. Do not put tokens or passwords
   in the repo or in chat; Variables only.

3. **Settings → Networking → Generate Domain** to get the dashboard URL.
4. Open `https://your-app.up.railway.app/?token=YOUR_DASHBOARD_TOKEN`
   to see the dashboard and control the bot.

## Notes

- Only run **one** copy of the bot (Railway *or* your PC), or the server will
  kick one for duplicate login.
- Memory (`data/`) is not persistent on Railway without a volume. Add a
  Railway Volume mounted at `/app/data` if you want long-term memory to
  survive redeploys.
- Auto-update is disabled on Railway on purpose: pushing to GitHub is the
  update mechanism there. PC installs can use `UPDATE_MANIFEST_URL` instead.
- Respect the server's rules about automated clients. The bot never bypasses
  CAPTCHA, anti-cheat, or authentication.
