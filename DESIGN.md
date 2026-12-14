# Design — Kit Minecraft AI

## Principles

1. **Honest capability**: never fake a feature. Unimplemented tasks say so.
   The dashboard shows real state, including "not in game yet".
2. **Survival first**: lava, health, hunger, night and threats outrank every
   progression goal and any AI suggestion.
3. **Owner in control**: pause, emergency stop and objective changes are one
   click; emergency stop needs two deliberate steps to clear.
4. **Respect the server**: only servers that permit automated clients,
   legitimate auth only, rate-limited actions, pause for human verification.
5. **Learn from outcomes, not self-editing**: success rates and remembered
   places change future plans; source code changes only through verified
   updates the owner configured.
6. **Explain decisions**: every plan carries a plain-language reason, shown in
   logs and dashboard.

## Planner design

Hierarchical: Level 1 goal (owner objective) → Level 2 strategic objective →
Level 3 tasks (preconditions, expected result, timeout, recovery) → Level 4
game actions executed by specialist modules.

Rule order: connect → lava escape → low health → unarmed vs threats → food →
night shelter → full inventory → wood → stone tools → iron → armor → diamonds
→ base expansion/exploration. Learned failure rates append recovery advice
("change area or method") instead of repeating a failing approach.

## Dashboard design

Dark, calm, one screen: server, bot, current plan, controls, memory,
auto-update, logs. Localhost-only by default; live via Server-Sent Events;
no external assets so it works offline.

## Auto-update design

Manifest → newer version? → download ZIP → SHA-256 must match → backup →
apply skipping `config.json`, `.env`, `data/`, `logs/` → compile-check JS and
parse JSON → automatic rollback on failure → restart to run new version.
Auto-apply only when idle and safe. Manual `check` / `apply` / `rollback`
always available. Zip-slip paths are refused; CRC32 is verified per file.
