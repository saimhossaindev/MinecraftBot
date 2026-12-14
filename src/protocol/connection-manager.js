'use strict'
const { EventEmitter } = require('events')
const { pingServer, describeMotd } = require('./status-ping')
const { MinecraftClient } = require('./client')
const { VERSIONS } = require('./versions')

/**
 * Connection manager: server profiles, status checks, bot login/logout and
 * reconnect backoff. The actual protocol lives in client.js (from scratch).
 */
class ConnectionManager extends EventEmitter {
  constructor ({ config, logger, safety, onSnapshot = () => {}, onPlayerChat = () => {}, getAccessToken = null }) {
    super()
    this.config = config
    this.logger = logger
    this.safety = safety
    this.onSnapshot = onSnapshot
    this.onPlayerChat = onPlayerChat
    this.getAccessToken = getAccessToken
    this.state = 'disconnected' // disconnected | checking | online | connecting | in-game | verification-required
    this.lastStatus = null
    this.reconnectAttempts = 0
    this.reconnectTimer = null
    this.client = null
    this.lastDisconnectReason = null
    this.intentionalDisconnect = false
  }

  async checkServer () {
    const { host, port, protocolVersion } = this.config.server
    if (this.state !== 'in-game' && this.state !== 'connecting') this.state = 'checking'
    this.emit('change', this.status())
    try {
      const status = await pingServer({ host, port, protocolVersion })
      this.lastStatus = status
      if (this.state === 'checking') this.state = 'online'
      this.reconnectAttempts = 0
      this.logger.info('connection',
        `${host}:${port} online — ${status.version?.name || 'unknown version'}, ` +
        `${status.players?.online ?? '?'}/${status.players?.max ?? '?'} players, ` +
        `${status.latencyMs ?? '?'}ms — "${describeMotd(status.description).slice(0, 80)}"`)
      this.emit('change', this.status())
      return status
    } catch (error) {
      if (this.state === 'checking') this.state = 'disconnected'
      this.logger.warn('connection', `Cannot reach ${host}:${port}: ${error.message}`)
      this.emit('change', this.status())
      this.scheduleReconnect()
      throw error
    }
  }

  /**
   * Work out which supported protocol the server speaks.
   * Paper/Purpur report protocol -1 in the status ping when the ping's
   * protocol does not match the server, so: parse the version name first
   * (e.g. "Purpur 1.20.1"), then probe with each supported protocol until
   * the server answers with a real protocol number.
   */
  async detectProtocol (host, port, configured) {
    if (this.knownProtocol && VERSIONS[this.knownProtocol]) return this.knownProtocol
    const byName = {}
    for (const [protocol, info] of Object.entries(VERSIONS)) byName[info.minecraft] = Number(protocol)
    const candidates = [...new Set([configured, 763, 767, 774, 775].filter(Boolean))]
    for (const candidate of candidates) {
      const status = await pingServer({ host, port, protocolVersion: candidate })
      this.lastStatus = status
      const serverProtocol = status.version?.protocol
      if (serverProtocol && VERSIONS[serverProtocol]) { this.knownProtocol = serverProtocol; return serverProtocol }
      const nameMatch = String(status.version?.name || '').match(/(\d+\.\d+(?:\.\d+)?)/)
      if (nameMatch && byName[nameMatch[1]]) { this.knownProtocol = byName[nameMatch[1]]; return this.knownProtocol }
      if (serverProtocol && serverProtocol !== -1) {
        this.logger.warn('connection',
          `Server protocol ${serverProtocol} (${status.version.name}) is not supported yet; ` +
          'trying anyway (works if the server has ViaVersion)')
        return configured || 767
      }
      // protocol -1: ping protocol did not match; try the next candidate.
    }
    return configured || 767
  }

  /** Log the bot into the configured server. Resolves in play state. */
  async connectBot () {
    if (this.client && this.client.state === 'play') return this.client.snapshot()
    if (this.safety && !this.safety.canAct()) {
      throw new Error(`Cannot connect while safety state is ${this.safety.state}: ${this.safety.reason || ''}`)
    }
    const { host, port, auth } = this.config.server
    let protocolVersion = Number(this.config.server.protocolVersion) || 0
    // Auto-detect: ping first and use the server's own protocol when we
    // support it. This fixes "unsupported Minecraft version" kicks when
    // MC_PROTOCOL is left on the wrong version.
    try {
      const detected = await this.detectProtocol(host, port, protocolVersion)
      if (detected && detected !== protocolVersion) {
        this.logger.info('connection',
          `Auto-detected server protocol ${detected} (${VERSIONS[detected].minecraft}); using it instead of ${protocolVersion || 'auto'}`)
        protocolVersion = detected
        this.config.server.protocolVersion = detected
      }
      if (!protocolVersion) protocolVersion = 767
    } catch (error) {
      this.logger.warn('connection', `Pre-connect ping failed (${error.message}); trying login anyway`)
      if (!protocolVersion) protocolVersion = 767
    }
    this.state = 'connecting'
    this.emit('change', this.status())

    this.intentionalDisconnect = false
    const client = new MinecraftClient({
      host,
      port,
      username: this.config.bot.username,
      protocolVersion,
      auth,
      getAccessToken: this.getAccessToken,
      logger: this.logger,
      viewDistance: this.config.bot.viewDistance || 8,
      config: this.config
    })
    this.client = client

    const pushSnapshot = () => {
      const snap = client.snapshot()
      const equipment = client.inventory.equipment()
      const valuable = client.position
        ? client.world.findBlocks({
          center: client.position, radius: 16, yRadius: 12, limit: 24,
          match: block => /_ore$|ancient_debris|_log$|crafting_table|furnace|chest|bed$|lava|water/.test(block.name || '')
        })
        : []
      const lavaNear = client.position
        ? client.world.findBlocks({ names: ['lava'], center: client.position, radius: 4, yRadius: 4, limit: 1 }).length > 0
        : false
      const blockAbove = client.position
        ? client.world.getBlock(client.position.x, Math.floor(client.position.y) + 2, client.position.z)
        : null
      this.onSnapshot({
        connected: snap.connected,
        health: snap.health,
        food: snap.food,
        position: snap.position,
        timeOfDay: snap.timeOfDay,
        chunkCount: snap.chunkCount,
        inventory: client.inventory.countsByName(),
        inventoryKnown: client.inventory.known,
        inventoryFull: client.inventory.isFull(),
        equipment: Object.values(equipment).filter(Boolean).map(item => item.name),
        nearbyBlocks: valuable.map(b => ({ name: b.name, distance: b.distance, position: { x: b.x, y: b.y, z: b.z } })),
        entities: client.position
          ? client.world.nearestEntities(client.position, { maxDistance: 32 })
            .map(e => ({ name: e.name, distance: e.distance, position: e.position }))
          : [],
        nearLava: lavaNear,
        hasShelter: Boolean(blockAbove && blockAbove.isSolid)
      })
      this.emit('change', this.status())
    }
    client.on('spawn', pushSnapshot)
    client.on('health', pushSnapshot)
    client.on('position', pushSnapshot)
    client.on('chunk-batch', pushSnapshot)
    client.on('inventory', pushSnapshot)
    client.on('entity-spawn', pushSnapshot)
    client.on('chat', chat => this.logger.info('chat', `[${chat.kind}] ${chat.text}`))
    client.on('player-chat', chat => this.onPlayerChat(chat))
    client.on('death', () => this.logger.warn('connection', 'Bot died; auto-respawn is on'))
    client.on('auth-required', message => this.onVerificationRequired(message))
    client.on('end', reason => {
      this.lastDisconnectReason = reason
      if (this.state !== 'verification-required') this.state = 'disconnected'
      this.onSnapshot({ connected: false })
      this.emit('change', this.status())
      if (!this.intentionalDisconnect && this.config.connection.autoReconnect && this.config.connection.autoConnect) {
        if (/duplicate/i.test(String(reason))) {
          // Another instance (old Railway deploy) is still logged in.
          // Wait long enough for it to die instead of join/leave looping.
          this.logger.warn('connection', 'Duplicate login: waiting 45s for the other instance to stop')
          this.reconnectAttempts = 4
        }
        this.scheduleReconnect(() => this.connectBot().catch(() => {}))
      }
    })

    try {
      await client.connect()
      this.knownProtocol = protocolVersion
      this.state = 'in-game'
      this.reconnectAttempts = 0
      pushSnapshot()
      return client.snapshot()
    } catch (error) {
      if (this.state === 'connecting') this.state = 'disconnected'
      this.lastDisconnectReason = error.message
      this.emit('change', this.status())
      // Rotate protocol for the next attempt: if the ping failed we may
      // have guessed the wrong version (e.g. 767 against a 1.20.1 server).
      if (/unsupported|version|protocol/i.test(error.message)) {
        this.knownProtocol = null
        const order = [763, 767, 774, 775]
        const current = Number(this.config.server.protocolVersion) || 767
        const next = order[(order.indexOf(current) + 1) % order.length]
        this.config.server.protocolVersion = next
        this.logger.warn('connection',
          `Join failed (${error.message}); next attempt will try protocol ${next} (${VERSIONS[next].minecraft})`)
      } else {
        // Timeout/reset = server/tunnel unreachable. Keep known protocol
        // (763 for Sam's Purpur 1.20.1) instead of guessing wrong versions.
        if (!this.config.server.protocolVersion) this.config.server.protocolVersion = this.knownProtocol || 763
        this.logger.warn('connection',
          `Join failed (${error.message}); server/tunnel unreachable, retrying same protocol ${this.config.server.protocolVersion}`)
      }
      if (!this.intentionalDisconnect) {
        this.scheduleReconnect(() => this.connectBot().catch(() => {}))
      }
      throw error
    }
  }

  disconnectBot (reason = 'Disconnected by owner') {
    this.intentionalDisconnect = true
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null }
    if (this.client) this.client.disconnect(reason)
    this.state = 'disconnected'
    this.emit('change', this.status())
  }

  goto (goal, options) {
    if (!this.client || this.client.state !== 'play') throw new Error('Bot is not in game')
    return this.client.goto(goal, options)
  }

  followOwner () {
    if (!this.client || this.client.state !== 'play') throw new Error('Bot is not in game')
    return this.client.followPlayer(this.config.bot.owner)
  }

  stopMoving () {
    if (this.client) this.client.stopMoving()
  }

  sendChat (message) {
    if (!this.client || this.client.state !== 'play') throw new Error('Bot is not in game')
    return this.client.sendChat(message)
  }

  scheduleReconnect (action = null) {
    if (!this.config.connection.autoReconnect || this.reconnectTimer) return
    if (this.safety && this.safety.state === 'stopped') return
    const base = this.config.connection.reconnectBaseSeconds || 10
    const max = this.config.connection.reconnectMaxSeconds || 300
    const delay = Math.min(max, base * 2 ** this.reconnectAttempts)
    this.reconnectAttempts += 1
    this.logger.info('connection', `Reconnect in ${delay}s (attempt ${this.reconnectAttempts})`)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (action) action()
      else this.connectBot().catch(() => {})
    }, delay * 1000)
    if (this.reconnectTimer.unref) this.reconnectTimer.unref()
  }

  /** Human verification / account login needed: pause, never bypass. */
  onVerificationRequired (what) {
    this.state = 'verification-required'
    this.safety.requireHumanVerification(what)
    this.logger.warn('connection', `Paused for human verification: ${what}. Nothing is bypassed.`)
    this.emit('change', this.status())
  }

  status () {
    return {
      state: this.state,
      host: this.config.server.host,
      port: this.config.server.port,
      profile: this.config.server.profileName,
      auth: this.config.server.auth,
      protocolVersion: this.config.server.protocolVersion,
      version: this.lastStatus?.version || null,
      players: this.lastStatus?.players || null,
      latencyMs: this.lastStatus?.latencyMs ?? null,
      motd: this.lastStatus ? describeMotd(this.lastStatus.description) : null,
      reconnectAttempts: this.reconnectAttempts,
      lastDisconnectReason: this.lastDisconnectReason,
      bot: this.client ? this.client.snapshot() : null
    }
  }
}

module.exports = { ConnectionManager }
