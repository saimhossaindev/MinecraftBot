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
  ai: { provider: 'deterministic', openRouterModel: '', decisionIntervalSeconds: 20 },
  dashboard: { enabled: true, host: '127.0.0.1', port: 8787 },
  update: { enabled: true, autoApply: true, checkIntervalHours: 6, manifestUrl: '', channel: 'stable', keepBackups: 3 }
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
  const config = deepMerge(DEFAULTS, fileConfig)
  applyEnvOverrides(config)
  if (!config.server.host) throw new Error('config: server.host is required')
  config.server.port = Number(config.server.port) || 25565
  config.server.protocolVersion = Number(config.server.protocolVersion) || 767
  config.dashboard.port = Number(config.dashboard.port) || 8787
  return config
}

/**
 * Environment overrides — this is how Railway (and any host) configures the
 * bot without editing config.json. Railway Variables to set:
 * MC_HOST, MC_PORT, MC_USERNAME, MC_OWNER, MC_PROTOCOL, MC_AUTH,
 * AUTO_CONNECT=true, DASHBOARD_TOKEN=<secret>, PORT is provided by Railway.
 */
function applyEnvOverrides (config) {
  const env = process.env
  const set = (pathParts, value) => {
    if (value == null || value === '') return
    let target = config
    for (const part of pathParts.slice(0, -1)) target = target[part]
    target[pathParts[pathParts.length - 1]] = value
  }
  const bool = value => value == null ? null : ['1', 'true', 'yes'].includes(String(value).toLowerCase())

  set(['server', 'host'], env.MC_HOST)
  set(['server', 'port'], env.MC_PORT ? Number(env.MC_PORT) : null)
  set(['server', 'protocolVersion'], env.MC_PROTOCOL ? Number(env.MC_PROTOCOL) : null)
  set(['server', 'auth'], env.MC_AUTH)
  set(['bot', 'username'], env.MC_USERNAME)
  set(['bot', 'owner'], env.MC_OWNER)
  set(['bot', 'objective'], env.MC_OBJECTIVE)
  set(['connection', 'autoConnect'], bool(env.AUTO_CONNECT))
  set(['update', 'manifestUrl'], env.UPDATE_MANIFEST_URL)

  // Hosted platforms (Railway) inject PORT and expect binding on 0.0.0.0.
  if (env.PORT) {
    config.dashboard.port = Number(env.PORT)
    config.dashboard.host = '0.0.0.0'
  }
  set(['dashboard', 'port'], env.DASHBOARD_PORT ? Number(env.DASHBOARD_PORT) : null)
  set(['dashboard', 'host'], env.DASHBOARD_HOST)
  config.dashboard.token = env.DASHBOARD_TOKEN || config.dashboard.token || ''

  // On Railway, GitHub pushes redeploy the bot; self-updating files would
  // fight the platform, so disable auto-apply there.
  if (env.RAILWAY_ENVIRONMENT || env.RAILWAY_PROJECT_ID) {
    config.update.autoApply = false
    config.hostedOnRailway = true
  }
  return config
}

function loadDotEnv (envPath = path.join(ROOT, '.env')) {
  if (!fs.existsSync(envPath)) return
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i)
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
}

module.exports = { ROOT, DEFAULTS, loadConfig, loadDotEnv, deepMerge }
