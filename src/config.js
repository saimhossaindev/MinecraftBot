'use strict'
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')

function deepMerge (base, override) {
  if (Array.isArray(base) || Array.isArray(override)) return override ?? base
  if (base && override && typeof base === 'object' && typeof override === 'object') {
    const out = { ...base }
    for (const [key, value] of Object.entries(override)) out[key] = deepMerge(base[key], value)
    return out
  }
  return override ?? base
}

const DEFAULTS = {
  bot: { username: 'KitBot', owner: '', objective: 'Start a survival adventure', viewDistance: 8 },
  server: { host: 'localhost', port: 25565, protocolVersion: 767, auth: 'offline', profileName: 'default' },
  connection: { autoConnect: false, autoReconnect: true, reconnectBaseSeconds: 10, reconnectMaxSeconds: 300 },
  survival: { lowHealth: 6, lowFood: 6, retreatHealth: 8, avoidNightTravel: true },
  ai: {
    enabled: false,
    provider: 'deterministic', // deterministic | openrouter | openai-compatible
    apiKey: '',
    model: '',
    baseUrl: 'https://openrouter.ai/api/v1',
    temperature: 0.3,
    maxTokens: 500,
    decisionIntervalSeconds: 20,
    timeoutSeconds: 30
  },
  autonomy: { enabled: false, intervalSeconds: 30, maxTasksPerRun: 5 },
  dashboard: { enabled: true, host: '127.0.0.1', port: 8787, token: '' },
  update: { enabled: true, autoApply: true, checkIntervalHours: 6, manifestUrl: '', channel: 'stable', keepBackups: 3 },
  logging: { level: 'info' },
  dataDir: '',
  microsoft: { clientId: '', authFlow: 'device-code' }
}

/**
 * Every environment variable the bot understands. This is the single source
 * of truth for Railway Variables, .env files and the docs tables.
 * type: string | number | boolean | secret (secret = never logged/shown)
 */
const ENV_VARS = [
  // Minecraft server + bot identity
  { name: 'MC_HOST', path: ['server', 'host'], type: 'string', example: 'play.jartexnetwork.com', help: 'Minecraft server address' },
  { name: 'MC_PORT', path: ['server', 'port'], type: 'number', example: '25565', help: 'Minecraft server port' },
  { name: 'MC_USERNAME', path: ['bot', 'username'], type: 'string', example: 'KitBot', help: 'Bot in-game username' },
  { name: 'MC_OWNER', path: ['bot', 'owner'], type: 'string', example: 'YourMinecraftName', help: 'Owner username allowed to command the bot in chat' },
  { name: 'MC_PROTOCOL', path: ['server', 'protocolVersion'], type: 'number', example: '767', help: 'Protocol version: 767=1.21.1, 774=1.21.11, 775=26.1' },
  { name: 'MC_AUTH', path: ['server', 'auth'], type: 'string', example: 'offline', help: 'offline (cracked servers) or microsoft (online-mode, future)' },
  { name: 'MC_OBJECTIVE', path: ['bot', 'objective'], type: 'string', example: 'Start a survival adventure', help: 'High-level objective for the planner' },
  { name: 'MC_VIEW_DISTANCE', path: ['bot', 'viewDistance'], type: 'number', example: '8', help: 'Chunks the bot asks the server to send' },
  { name: 'MC_PROFILE', path: ['server', 'profileName'], type: 'string', example: 'default', help: 'Server profile name (future multi-server)' },
  // Connection behaviour
  { name: 'AUTO_CONNECT', path: ['connection', 'autoConnect'], type: 'boolean', example: 'true', help: 'Connect to the server automatically on startup' },
  { name: 'AUTO_RECONNECT', path: ['connection', 'autoReconnect'], type: 'boolean', example: 'true', help: 'Reconnect automatically after a disconnect' },
  { name: 'RECONNECT_BASE_SECONDS', path: ['connection', 'reconnectBaseSeconds'], type: 'number', example: '10', help: 'First reconnect delay (doubles each try)' },
  { name: 'RECONNECT_MAX_SECONDS', path: ['connection', 'reconnectMaxSeconds'], type: 'number', example: '300', help: 'Maximum reconnect delay' },
  // Dashboard
  { name: 'DASHBOARD_ENABLED', path: ['dashboard', 'enabled'], type: 'boolean', example: 'true', help: 'Serve the owner dashboard' },
  { name: 'DASHBOARD_TOKEN', path: ['dashboard', 'token'], type: 'secret', example: 'a-long-random-secret', help: 'REQUIRED on Railway: protects the public dashboard URL' },
  { name: 'DASHBOARD_HOST', path: ['dashboard', 'host'], type: 'string', example: '0.0.0.0', help: 'Dashboard bind host (Railway sets this via PORT)' },
  { name: 'DASHBOARD_PORT', path: ['dashboard', 'port'], type: 'number', example: '8787', help: 'Dashboard port (Railway provides PORT automatically)' },
  // AI / OpenRouter
  { name: 'AI_ENABLED', path: ['ai', 'enabled'], type: 'boolean', example: 'true', help: 'Enable the LLM advisory planner' },
  { name: 'AI_PROVIDER', path: ['ai', 'provider'], type: 'string', example: 'openrouter', help: 'deterministic, openrouter, or openai-compatible' },
  { name: 'OPENROUTER_API_KEY', path: ['ai', 'apiKey'], type: 'secret', example: 'sk-or-...', help: 'OpenRouter API key (from openrouter.ai/keys)' },
  { name: 'OPENROUTER_MODEL', path: ['ai', 'model'], type: 'string', example: 'openai/gpt-4o-mini', help: 'OpenRouter model id' },
  { name: 'OPENROUTER_BASE_URL', path: ['ai', 'baseUrl'], type: 'string', example: 'https://openrouter.ai/api/v1', help: 'OpenRouter API base URL' },
  { name: 'AI_API_KEY', path: ['ai', 'apiKey'], type: 'secret', example: 'sk-...', help: 'Generic AI key (alternative to OPENROUTER_API_KEY)' },
  { name: 'AI_MODEL', path: ['ai', 'model'], type: 'string', example: 'gpt-4o-mini', help: 'Generic AI model (alternative to OPENROUTER_MODEL)' },
  { name: 'AI_BASE_URL', path: ['ai', 'baseUrl'], type: 'string', example: 'https://api.openai.com/v1', help: 'Generic OpenAI-compatible base URL' },
  { name: 'AI_TEMPERATURE', path: ['ai', 'temperature'], type: 'number', example: '0.3', help: 'LLM temperature 0-2' },
  { name: 'AI_MAX_TOKENS', path: ['ai', 'maxTokens'], type: 'number', example: '500', help: 'LLM max reply tokens' },
  { name: 'AI_DECISION_INTERVAL_SECONDS', path: ['ai', 'decisionIntervalSeconds'], type: 'number', example: '20', help: 'How often the AI may advise (future autonomy)' },
  { name: 'AI_TIMEOUT_SECONDS', path: ['ai', 'timeoutSeconds'], type: 'number', example: '30', help: 'LLM request timeout' },
  // Survival / safety
  { name: 'LOW_HEALTH', path: ['survival', 'lowHealth'], type: 'number', example: '6', help: 'Health at/below which the bot retreats/eats' },
  { name: 'LOW_FOOD', path: ['survival', 'lowFood'], type: 'number', example: '6', help: 'Food at/below which the bot eats' },
  { name: 'RETREAT_HEALTH', path: ['survival', 'retreatHealth'], type: 'number', example: '8', help: 'Health at/below which combat retreats' },
  { name: 'AVOID_NIGHT_TRAVEL', path: ['survival', 'avoidNightTravel'], type: 'boolean', example: 'true', help: 'Prefer shelter at night' },
  // Autonomy (future phases use these; safe to set now)
  { name: 'AUTONOMY_ENABLED', path: ['autonomy', 'enabled'], type: 'boolean', example: 'false', help: 'Let the bot run planner tasks by itself' },
  { name: 'AUTONOMY_INTERVAL_SECONDS', path: ['autonomy', 'intervalSeconds'], type: 'number', example: '30', help: 'Autonomy loop interval' },
  { name: 'AUTONOMY_MAX_TASKS', path: ['autonomy', 'maxTasksPerRun'], type: 'number', example: '5', help: 'Max autonomous tasks per run' },
  // Auto-update
  { name: 'UPDATE_ENABLED', path: ['update', 'enabled'], type: 'boolean', example: 'true', help: 'Check for bot updates' },
  { name: 'UPDATE_AUTO_APPLY', path: ['update', 'autoApply'], type: 'boolean', example: 'true', help: 'Auto-apply updates (forced off on Railway)' },
  { name: 'UPDATE_MANIFEST_URL', path: ['update', 'manifestUrl'], type: 'string', example: 'https://raw.githubusercontent.com/saimhossaindev/MinecraftBot/main/update-manifest.json', help: 'Update manifest URL' },
  { name: 'UPDATE_CHECK_INTERVAL_HOURS', path: ['update', 'checkIntervalHours'], type: 'number', example: '6', help: 'Update check interval' },
  { name: 'UPDATE_CHANNEL', path: ['update', 'channel'], type: 'string', example: 'stable', help: 'Update channel' },
  { name: 'UPDATE_KEEP_BACKUPS', path: ['update', 'keepBackups'], type: 'number', example: '3', help: 'Update backups to keep' },
  // Misc / future
  { name: 'LOG_LEVEL', path: ['logging', 'level'], type: 'string', example: 'info', help: 'debug, info, warn, or error' },
  { name: 'DATA_DIR', path: ['dataDir'], type: 'string', example: '/app/data', help: 'Persistent data folder (Railway volume mount)' },
  { name: 'MS_CLIENT_ID', path: ['microsoft', 'clientId'], type: 'string', example: '', help: 'Microsoft app client ID for online-mode login (future phase)' },
  { name: 'MS_AUTH_FLOW', path: ['microsoft', 'authFlow'], type: 'string', example: 'device-code', help: 'Microsoft auth flow (future phase)' }
]

function coerce (value, type) {
  if (type === 'number') {
    const number = Number(value)
    return Number.isFinite(number) ? number : null
  }
  if (type === 'boolean') {
    return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase())
  }
  return value
}

function setPath (config, pathParts, value) {
  let target = config
  for (const part of pathParts.slice(0, -1)) {
    if (!target[part] || typeof target[part] !== 'object') target[part] = {}
    target = target[part]
  }
  target[pathParts[pathParts.length - 1]] = value
}

function getPath (config, pathParts) {
  let target = config
  for (const part of pathParts) target = target?.[part]
  return target
}

/**
 * Environment overrides — how Railway (and any host) configures the bot
 * without editing config.json. See ENV_VARS for the full list.
 */
function applyEnvOverrides (config, env = process.env) {
  for (const variable of ENV_VARS) {
    const raw = env[variable.name]
    if (raw == null || raw === '') continue
    const value = coerce(raw, variable.type)
    if (value == null) continue
    setPath(config, variable.path, value)
  }

  // Convenience: setting an OpenRouter key turns the AI on unless the owner
  // explicitly disabled it, and picks the openrouter provider by default.
  if (env.OPENROUTER_API_KEY) {
    if (env.AI_ENABLED == null) config.ai.enabled = true
    if (!env.AI_PROVIDER) config.ai.provider = 'openrouter'
    if (!config.ai.model) config.ai.model = 'openai/gpt-4o-mini'
  }
  if (config.ai.enabled && config.ai.provider === 'deterministic' && config.ai.apiKey) {
    config.ai.provider = 'openrouter'
  }

  // Hosted platforms (Railway) inject PORT and expect binding on 0.0.0.0.
  if (env.PORT) {
    config.dashboard.port = Number(env.PORT)
    config.dashboard.host = '0.0.0.0'
  }

  // On Railway, GitHub pushes redeploy the bot; self-updating files would
  // fight the platform, so disable auto-apply there.
  if (env.RAILWAY_ENVIRONMENT || env.RAILWAY_PROJECT_ID) {
    config.update.autoApply = false
    config.hostedOnRailway = true
  }
  return config
}

/** Validate config; returns a list of human-readable warnings. */
function validateConfig (config) {
  const warnings = []
  if (!config.server.host) warnings.push('MC_HOST is empty: set your Minecraft server address')
  if (!(config.server.port >= 1 && config.server.port <= 65535)) {
    warnings.push(`MC_PORT ${config.server.port} is not a valid port (1-65535)`)
  }
  if (!/^[A-Za-z0-9_]{3,16}$/.test(config.bot.username || '')) {
    warnings.push(`MC_USERNAME "${config.bot.username}" should be 3-16 letters/numbers/underscore`)
  }
  if (!config.bot.owner || config.bot.owner === 'YOUR_MINECRAFT_USERNAME') {
    warnings.push('MC_OWNER is not set: nobody can command the bot in game chat')
  }
  if (![767, 774, 775].includes(Number(config.server.protocolVersion))) {
    warnings.push(`MC_PROTOCOL ${config.server.protocolVersion} is untested (767=1.21.1, 774=1.21.11, 775=26.1)`)
  }
  if (!['offline', 'microsoft'].includes(config.server.auth)) {
    warnings.push(`MC_AUTH "${config.server.auth}" should be offline or microsoft`)
  }
  if (config.ai.enabled && config.ai.provider !== 'deterministic' && !config.ai.apiKey) {
    warnings.push('AI is enabled but no API key: set OPENROUTER_API_KEY')
  }
  if (config.ai.enabled && !config.ai.model) {
    warnings.push('AI is enabled but no model: set OPENROUTER_MODEL')
  }
  if (config.hostedOnRailway && !config.dashboard.token) {
    warnings.push('DASHBOARD_TOKEN is not set: your Railway dashboard URL is public and unprotected')
  }
  return warnings
}

/** Config summary safe to show/log: secrets are masked. */
function maskedSummary (config) {
  const summary = {}
  for (const variable of ENV_VARS) {
    const value = getPath(config, variable.path)
    if (value == null || value === '') continue
    summary[variable.name] = variable.type === 'secret' ? '•••••• (set)' : value
  }
  summary.hostedOnRailway = Boolean(config.hostedOnRailway)
  return summary
}

function loadConfig (configPath = path.join(ROOT, 'config.json')) {
  let fileConfig = {}
  if (fs.existsSync(configPath)) {
    try {
      fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    } catch (error) {
      throw new Error(`config.json is not valid JSON: ${error.message}`)
    }
  }
  // Back-compat: old config.json used ai.openRouterModel.
  if (fileConfig.ai?.openRouterModel && !fileConfig.ai.model) {
    fileConfig.ai.model = fileConfig.ai.openRouterModel
  }
  const config = deepMerge(DEFAULTS, fileConfig)
  applyEnvOverrides(config)
  if (!config.server.host) throw new Error('config: server.host is required (set MC_HOST)')
  config.server.port = Number(config.server.port) || 25565
  config.server.protocolVersion = Number(config.server.protocolVersion) || 767
  config.dashboard.port = Number(config.dashboard.port) || 8787
  config.warnings = validateConfig(config)
  return config
}

function loadDotEnv (envPath = path.join(ROOT, '.env')) {
  if (!fs.existsSync(envPath)) return
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i)
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
}

module.exports = {
  ROOT, DEFAULTS, ENV_VARS, loadConfig, loadDotEnv, deepMerge,
  applyEnvOverrides, validateConfig, maskedSummary
}
