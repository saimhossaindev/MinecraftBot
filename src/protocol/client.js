'use strict'
const net = require('net')
const crypto = require('crypto')
const { EventEmitter } = require('events')
const { encodeVarInt, encodeString, encodeUnsignedShort } = require('./varint')
const { framePacket, Framer } = require('./framing')
const { PacketReader2, build } = require('./reader')
const { readNbt, textComponentToPlain } = require('./nbt')
const { LOGIN, CONFIGURATION, versionInfo } = require('./versions')
const { loadRegistry } = require('../registry')
const { World } = require('../world')
const { Inventory, readSlot } = require('../inventory')
const { Physics } = require('../physics')
const { Pathfinder } = require('../pathfinder')
const { Navigator } = require('../navigator')
const { Actions } = require('../actions')
const { Collector } = require('../collector')
const { Crafter } = require('../crafter')
const { Miner } = require('../miner')
const { Combat } = require('../combat')
const { Builder } = require('../builder')

/**
 * Minecraft Java client protocol, built from scratch.
 *
 * States: handshaking -> login -> configuration -> play.
 * Handles compression, encryption (online-mode, when an access token is
 * supplied), login plugins, cookies, known packs, registry data, keep-alive,
 * teleport confirmation, health/time/chat events and respawn.
 *
 * It never bypasses authentication: an online-mode server without a valid
 * Microsoft/Minecraft access token produces a clear auth-required error.
 */

function offlineUuid (username) {
  const hash = crypto.createHash('md5').update(`OfflinePlayer:${username}`, 'utf8').digest()
  hash[6] = (hash[6] & 0x0f) | 0x30 // version 3
  hash[8] = (hash[8] & 0x3f) | 0x80 // IETF variant
  const hex = hash.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Java's signed big-integer hex digest used by the session server. */
function serverHash (serverId, sharedSecret, publicKey) {
  const hash = crypto.createHash('sha1')
    .update(serverId, 'utf8').update(sharedSecret).update(publicKey).digest()
  const negative = (hash[0] & 0x80) !== 0
  let value = BigInt(`0x${hash.toString('hex')}`)
  if (negative) value -= 1n << BigInt(hash.length * 8)
  return value.toString(16)
}

class MinecraftClient extends EventEmitter {
  constructor (options = {}) {
    super()
    this.host = options.host || 'localhost'
    this.port = options.port || 25565
    this.username = options.username || 'KitBot'
    this.protocolVersion = options.protocolVersion || 767
    this.version = versionInfo(this.protocolVersion) // throws for unsupported
    this.auth = options.auth || 'offline'
    this.getAccessToken = options.getAccessToken || null // async () => ({accessToken, uuid, username})
    this.onLoginPluginRequest = options.onLoginPluginRequest || null
    this.logger = options.logger || null
    this.viewDistance = options.viewDistance || 8
    this.locale = options.locale || 'en_US'
    this.brand = options.brand || 'KitMinecraftAI'
    this.autoRespawn = options.autoRespawn !== false
    this.connectTimeoutMs = options.connectTimeoutMs || 30000

    this.state = 'disconnected'
    this.socket = null
    this.framer = new Framer()
    this.cipher = null
    this.decipher = null
    this.uuid = null
    this.entityId = null
    this.position = null
    this.health = null
    this.food = null
    this.timeOfDay = null
    this.gameMode = null
    this.dimension = null
    this.registries = {}
    this.featureFlags = []
    this.cookies = new Map()
    this.chunkCount = 0
    this.spawned = false
    this.registry = loadRegistry(this.protocolVersion)
    this.world = new World({ registry: this.registry, logger: this.logger })
    this.inventory = new Inventory({ registry: this.registry })
    this.experience = null
    this.abilities = null
    this.physics = new Physics({ world: this.world })
    this.pathfinder = new Pathfinder({ world: this.world })
    this.navigator = new Navigator({ client: this, logger: this.logger })
    this.actions = new Actions({ client: this, logger: this.logger })
    this.collector = new Collector({ client: this, logger: this.logger })
    this.crafter = new Crafter({ client: this, logger: this.logger })
    this.miner = new Miner({ client: this, logger: this.logger })
    this.combat = new Combat({ client: this, logger: this.logger, config: options.config || {} })
    this.builder = new Builder({ client: this, logger: this.logger })
    this.movementTimer = null
    this.lastSprint = false
    this.lastSneak = false
    this.disconnectReason = null
    this._connectSettle = null
  }

  log (level, message) {
    if (this.logger) this.logger[level]('client', message)
  }

  setState (state) {
    this.state = state
    this.emit('state', state)
  }

  /** Connect and log in. Resolves when the play-state login packet arrives. */
  connect () {
    if (this.socket) return Promise.reject(new Error('Already connecting/connected'))
    return new Promise((resolve, reject) => {
      this._connectSettle = { resolve, reject }
      this.setState('handshaking')
      const timer = setTimeout(() => {
        this.failConnect(new Error(`Timed out after ${this.connectTimeoutMs}ms connecting to ${this.host}:${this.port}`))
        this.destroySocket()
      }, this.connectTimeoutMs)
      this._connectTimer = timer

      this.socket = net.createConnection({ host: this.host, port: this.port })
      this.socket.on('connect', () => {
        this.log('info', `Connected to ${this.host}:${this.port}, logging in as ${this.username} (${this.version.minecraft}, protocol ${this.protocolVersion})`)
        const handshake = Buffer.concat([
          build.varint(this.protocolVersion),
          build.string(this.host),
          encodeUnsignedShort(this.port),
          build.varint(2) // next state: login
        ])
        this.sendRaw(framePacket(0x00, handshake, -1))
        this.setState('login')
        this.uuid = offlineUuid(this.username)
        this.sendPacket(LOGIN.server.loginStart, this.protocolVersion < 766
          ? Buffer.concat([build.string(this.username), build.bool(true), build.uuid(this.uuid)])
          : Buffer.concat([build.string(this.username), build.uuid(this.uuid)]))
      })
      this.socket.on('data', chunk => {
        try {
          const plain = this.decipher ? this.decipher.update(chunk) : chunk
          this.framer.append(plain)
          let packet
          while ((packet = this.framer.nextPacket()) !== null) this.handlePacket(packet)
        } catch (error) {
          this.log('error', `Protocol error: ${error.message}`)
          this.failConnect(error)
          this.destroySocket()
        }
      })
      this.socket.on('error', error => {
        this.log('warn', `Socket error: ${error.message}`)
        this.failConnect(error)
      })
      this.socket.on('close', () => {
        const wasState = this.state
        this.setState('disconnected')
        this.socket = null
        this.cipher = null
        this.decipher = null
        this.spawned = false
        if (this._connectSettle) {
          this.failConnect(new Error(this.disconnectReason ||
            `Connection closed during ${wasState} before login completed`))
        }
        this.emit('end', this.disconnectReason)
      })
    })
  }

  failConnect (error) {
    if (this._connectTimer) clearTimeout(this._connectTimer)
    if (this._connectSettle) {
      const { reject } = this._connectSettle
      this._connectSettle = null
      reject(error)
    }
  }

  succeedConnect () {
    if (this._connectTimer) clearTimeout(this._connectTimer)
    if (this._connectSettle) {
      const { resolve } = this._connectSettle
      this._connectSettle = null
      resolve(this)
    }
  }

  destroySocket () {
    if (this.socket) this.socket.destroy()
  }

  startMovementLoop () {
    if (this.movementTimer) return
    this.movementTimer = setInterval(() => {
      if (this.state !== 'play' || !this.spawned) return
      try {
        this.navigator.tick()
        const state = this.physics.tick()
        this.position = {
          x: state.position.x, y: state.position.y, z: state.position.z,
          yaw: state.yaw, pitch: state.pitch
        }
        this.sendMovement(state)
      } catch (error) {
        this.log('warn', `Movement tick failed: ${error.message}`)
      }
    }, 50)
    if (this.movementTimer.unref) this.movementTimer.unref()
  }

  stopMovementLoop () {
    if (this.movementTimer) clearInterval(this.movementTimer)
    this.movementTimer = null
    this.navigator.stop('Disconnected', { silent: true })
    this.physics.clearControls()
  }

  sendMovement (state) {
    const S = this.version.play.server
    const onGround = state.onGround
    // Sprint/sneak state changes.
    const sprint = this.physics.controls.sprint && this.physics.controls.forward
    const sneak = this.physics.controls.sneak
    if (this.protocolVersion >= 774 && S.playerInput) {
      const c = this.physics.controls
      const inputs = (c.forward ? 1 : 0) | (c.back ? 2 : 0) | (c.left ? 4 : 0) |
        (c.right ? 8 : 0) | (c.jump ? 16 : 0) | (c.sneak ? 32 : 0) | (sprint ? 64 : 0)
      this.sendPacket(S.playerInput, build.u8(inputs))
    } else if (S.entityAction) {
      if (sprint !== this.lastSprint) {
        this.sendPacket(S.entityAction, Buffer.concat([
          build.varint(this.entityId || 0), build.varint(sprint ? 3 : 4), build.varint(0)
        ]))
        this.lastSprint = sprint
      }
      if (sneak !== this.lastSneak) {
        this.sendPacket(S.entityAction, Buffer.concat([
          build.varint(this.entityId || 0), build.varint(sneak ? 0 : 1), build.varint(0)
        ]))
        this.lastSneak = sneak
      }
    }
    if (this.protocolVersion >= 774) {
      // Movement flags byte: bit0 onGround, bit1 horizontal collision.
      this.sendPacket(S.positionLook, Buffer.concat([
        build.f64(state.position.x), build.f64(state.position.y), build.f64(state.position.z),
        build.f32(state.yaw), build.f32(state.pitch),
        build.u8(onGround ? 1 : 0)
      ]))
    } else {
      this.sendPacket(S.positionLook, Buffer.concat([
        build.f64(state.position.x), build.f64(state.position.y), build.f64(state.position.z),
        build.f32(state.yaw), build.f32(state.pitch),
        build.bool(onGround)
      ]))
    }
  }

  /** Movement API used by dashboard, chat commands and later modules. */
  goto (goal, options) { return this.navigator.goto(goal, options) }
  followPlayer (playerName) { return this.navigator.follow({ playerName }) }
  followEntity (entityId) { return this.navigator.follow({ entityId }) }
  stopMoving (reason = 'Stopped by owner') { this.navigator.stop(reason) }

  disconnect (reason = 'Disconnected by owner') {
    this.stopMovementLoop()
    this.disconnectReason = reason
    this.destroySocket()
  }

  sendRaw (buffer) {
    if (!this.socket || this.socket.destroyed) return false
    const data = this.cipher ? this.cipher.update(buffer) : buffer
    this.socket.write(data)
    return true
  }

  sendPacket (packetId, payload = Buffer.alloc(0)) {
    return this.sendRaw(framePacket(packetId, payload, this.framer.compressionThreshold))
  }

  handlePacket ({ id, payload }) {
    if (this.state === 'login') return this.handleLoginPacket(id, payload)
    if (this.state === 'configuration') return this.handleConfigurationPacket(id, payload)
    if (this.state === 'play') return this.handlePlayPacket(id, payload)
    this.log('warn', `Packet 0x${id.toString(16)} received in state ${this.state}, ignored`)
  }

  // ---------------- Login state ----------------

  handleLoginPacket (id, payload) {
    const reader = new PacketReader2(payload)
    switch (id) {
      case LOGIN.client.disconnect: {
        const reason = textComponentToPlain(reader.string())
        this.disconnectReason = `Login rejected: ${reason}`
        this.log('warn', this.disconnectReason)
        this.emit('disconnect', this.disconnectReason)
        this.destroySocket()
        break
      }
      case LOGIN.client.encryptionRequest:
        this.handleEncryptionRequest(reader).catch(error => {
          this.disconnectReason = error.message
          this.log('warn', error.message)
          this.emit('auth-required', error.message)
          this.destroySocket()
        })
        break
      case LOGIN.client.success: {
        this.uuid = reader.uuid()
        this.username = reader.string()
        const propertyCount = reader.varint()
        const properties = []
        for (let i = 0; i < propertyCount; i++) {
          const name = reader.string()
          const value = reader.string()
          const hasSignature = reader.bool()
          properties.push({ name, value, signature: hasSignature ? reader.string() : null })
        }
        this.log('info', `Login success: ${this.username} (${this.uuid})`)
        this.emit('login-success', { uuid: this.uuid, username: this.username, properties })
        if (this.version.hasConfigurationState === false) {
          // 1.20.1 and older: no configuration state, straight to play.
          this.setState('play')
          // Settings/brand are sent after the play login packet arrives;
          // sending them during login state gets the connection reset.
        } else {
          this.sendPacket(LOGIN.server.acknowledged)
          this.setState('configuration')
          this.sendClientSettings(CONFIGURATION.server.settings)
          this.sendBrand(CONFIGURATION.server.pluginMessage)
        }
        break
      }
      case LOGIN.client.setCompression: {
        const threshold = reader.varint()
        this.framer.setCompression(threshold)
        this.log('info', `Compression enabled (threshold ${threshold})`)
        break
      }
      case LOGIN.client.pluginRequest: {
        const messageId = reader.varint()
        const channel = reader.string()
        const data = reader.rest()
        this.log('info', `Login plugin request on ${channel} (${data.length} bytes)`)
        let response = null
        if (this.onLoginPluginRequest) {
          try { response = this.onLoginPluginRequest(channel, data) } catch { response = null }
        }
        this.sendPacket(LOGIN.server.pluginResponse, Buffer.concat([
          build.varint(messageId),
          build.bool(Boolean(response)),
          response || Buffer.alloc(0)
        ]))
        break
      }
      case LOGIN.client.cookieRequest:
        this.answerCookieRequest(reader.string(), LOGIN.server.cookieResponse)
        break
      default:
        this.log('warn', `Unknown login packet 0x${id.toString(16)} (${payload.length} bytes)`)
    }
  }

  async handleEncryptionRequest (reader) {
    const serverId = reader.string()
    const publicKey = reader.byteArray()
    const verifyToken = reader.byteArray()
    const shouldAuthenticate = reader.remaining() > 0 ? reader.bool() : true

    if (shouldAuthenticate && !this.getAccessToken) {
      throw new Error(
        'This is an online-mode server. It needs a legitimate Microsoft/Minecraft ' +
        'account login (access token), which is not set up yet. Nothing was bypassed.')
    }

    const sharedSecret = crypto.randomBytes(16)
    if (shouldAuthenticate) {
      const account = await this.getAccessToken()
      if (!account || !account.accessToken) throw new Error('No Minecraft access token available')
      if (account.uuid) this.uuid = account.uuid
      const hash = serverHash(serverId, sharedSecret, publicKey)
      const response = await fetch('https://sessionserver.mojang.com/session/minecraft/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accessToken: account.accessToken,
          selectedProfile: this.uuid.replace(/-/g, ''),
          serverId: hash
        })
      })
      if (!response.ok) {
        throw new Error(`Session server rejected the join (HTTP ${response.status}). ` +
          'The account token may be expired; sign in again.')
      }
    }

    const keyObject = crypto.createPublicKey({ key: publicKey, format: 'der', type: 'spki' })
    const encrypt = data => crypto.publicEncrypt(
      { key: keyObject, padding: crypto.constants.RSA_PKCS1_PADDING }, data)
    this.sendPacket(LOGIN.server.encryptionResponse, Buffer.concat([
      build.byteArray(encrypt(sharedSecret)),
      build.byteArray(encrypt(verifyToken))
    ]))
    // Everything after this packet is AES-128-CFB8 encrypted.
    this.cipher = crypto.createCipheriv('aes-128-cfb8', sharedSecret, sharedSecret)
    this.decipher = crypto.createDecipheriv('aes-128-cfb8', sharedSecret, sharedSecret)
    this.log('info', 'Encryption enabled')
  }

  answerCookieRequest (key, responsePacketId) {
    const value = this.cookies.get(key)
    this.sendPacket(responsePacketId, Buffer.concat([
      build.string(key),
      build.bool(Boolean(value)),
      value ? build.byteArray(value) : Buffer.alloc(0)
    ]))
  }

  sendClientSettings (packetId) {
    const parts = [
      build.string(this.locale),
      build.i8(this.viewDistance),
      build.varint(0), // chat enabled
      build.bool(true), // chat colors
      build.u8(0x7f), // all skin parts
      build.varint(1), // main hand: right
      build.bool(false), // text filtering off
      build.bool(true) // allow server listing
    ]
    if (this.version.settingsParticleStatus) parts.push(build.varint(0)) // particles: all
    this.sendPacket(packetId, Buffer.concat(parts))
  }

  sendBrand (packetId) {
    this.sendPacket(packetId, Buffer.concat([
      build.string('minecraft:brand'),
      build.string(this.brand)
    ]))
  }

  // ---------------- Configuration state ----------------

  handleConfigurationPacket (id, payload) {
    const reader = new PacketReader2(payload)
    const C = CONFIGURATION.client
    const S = CONFIGURATION.server
    switch (id) {
      case C.cookieRequest:
        this.answerCookieRequest(reader.string(), S.cookieResponse)
        break
      case C.pluginMessage: {
        const channel = reader.string()
        const data = reader.rest()
        this.emit('plugin-message', { state: 'configuration', channel, data })
        break
      }
      case C.disconnect: {
        const { value } = readNbt(payload, 0)
        this.disconnectReason = `Disconnected during configuration: ${textComponentToPlain(value)}`
        this.log('warn', this.disconnectReason)
        this.emit('disconnect', this.disconnectReason)
        this.destroySocket()
        break
      }
      case C.finish:
        this.sendPacket(S.finish)
        this.setState('play')
        this.log('info', 'Configuration finished, entering play state')
        break
      case C.keepAlive:
        this.sendPacket(S.keepAlive, build.i64(reader.i64()))
        break
      case C.ping:
        this.sendPacket(S.pong, build.i32(reader.i32()))
        break
      case C.registryData: {
        const registryId = reader.string()
        const count = reader.varint()
        const entries = []
        for (let i = 0; i < count; i++) {
          const key = reader.string()
          const hasData = reader.bool()
          let data = null
          if (hasData) {
            const nbt = readNbt(payload, reader.offset)
            data = nbt.value
            reader.offset += nbt.bytesRead
          }
          entries.push({ key, data })
        }
        this.registries[registryId] = entries
        this.emit('registry', { id: registryId, count })
        break
      }
      case C.featureFlags: {
        const count = reader.varint()
        this.featureFlags = []
        for (let i = 0; i < count; i++) this.featureFlags.push(reader.string())
        this.emit('feature-flags', this.featureFlags)
        break
      }
      case C.knownPacks: {
        const count = reader.varint()
        const packs = []
        for (let i = 0; i < count; i++) {
          packs.push({ namespace: reader.string(), id: reader.string(), version: reader.string() })
        }
        this.emit('known-packs', packs)
        // Reply with no known packs: the server then sends full registry
        // data, which the world layer needs. Honest and always accepted.
        this.sendPacket(S.knownPacks, build.varint(0))
        break
      }
      case C.addResourcePack: {
        const uuid = reader.uuid()
        const url = reader.string()
        this.log('info', `Server offers a resource pack: ${url}`)
        this.emit('resource-pack', { uuid, url })
        // Decline honestly; the bot does not render textures.
        this.sendPacket(S.resourcePackResponse, Buffer.concat([build.uuid(uuid), build.varint(1)]))
        break
      }
      case C.storeCookie: {
        const key = reader.string()
        this.cookies.set(key, reader.byteArray())
        break
      }
      case C.transfer: {
        const host = reader.string()
        const port = reader.varint()
        this.disconnectReason = `Server asked to transfer to ${host}:${port}; not following automatically`
        this.log('warn', this.disconnectReason)
        this.emit('transfer', { host, port })
        this.destroySocket()
        break
      }
      case C.resetChat:
      case C.removeResourcePack:
      case C.tags:
      case C.customReportDetails:
      case C.serverLinks:
        this.emit('configuration-packet', { id, bytes: payload.length })
        break
      default:
        this.log('warn', `Unknown configuration packet 0x${id.toString(16)} (${payload.length} bytes)`)
    }
  }

  // ---------------- Play state ----------------

  readContainerId (reader) {
    // ContainerID was a signed byte before 1.21.2, a VarInt after.
    return this.protocolVersion >= 774 ? reader.varint() : reader.i8()
  }

  handlePlayPacket (id, payload) {
    const reader = new PacketReader2(payload)
    const C = this.version.play.client
    const S = this.version.play.server
    switch (id) {
      case C.login: {
        if (this.protocolVersion < 766) {
          this.entityId = reader.i32()
          const isHardcore = reader.bool()
          this.gameMode = reader.u8()
          const previousGameMode = reader.i8()
          const worldCount = reader.varint()
          const worlds = []
          for (let i = 0; i < worldCount; i++) worlds.push(reader.string())
          readNbt(payload, reader.offset) // dimension codec, not needed
          // Remaining fields are best-effort; dimension name follows codec in
          // newer layout, but 1.20.1 order is codec, worldType, worldName.
          this.dimension = worlds[0] || 'minecraft:overworld'
          this.world.setDimension(this.dimension, null)
          this.log('info', `In game (1.20.1): entity ${this.entityId}, dimension ${this.dimension}, gamemode ${this.gameMode}`)
          this.emit('play-login', { entityId: this.entityId, isHardcore, worlds, dimension: this.dimension, gameMode: this.gameMode, previousGameMode })
          this.sendClientSettings(this.version.play.server.settings)
          this.sendBrand(this.version.play.server.customPayload)
          this.succeedConnect()
          break
        }
        this.entityId = reader.i32()
        const isHardcore = reader.bool()
        const worldCount = reader.varint()
        const worlds = []
        for (let i = 0; i < worldCount; i++) worlds.push(reader.string())
        const maxPlayers = reader.varint()
        const viewDistance = reader.varint()
        const simulationDistance = reader.varint()
        reader.bool(); reader.bool(); reader.bool() // reduced debug, respawn screen, limited crafting
        const dimensionType = reader.varint()
        this.dimension = reader.string()
        reader.i64() // hashed seed
        this.gameMode = reader.i8()
        const previousGameMode = reader.i8()
        const dimensionTypes = this.registries['minecraft:dimension_type'] || []
        this.world.setDimension(this.dimension, dimensionTypes[dimensionType] || null)
        this.log('info',
          `In game: entity ${this.entityId}, dimension ${this.dimension}, gamemode ${this.gameMode}, ` +
          `view distance ${viewDistance}, max players ${maxPlayers}`)
        this.emit('play-login', {
          entityId: this.entityId, isHardcore, worlds, maxPlayers, viewDistance,
          simulationDistance, dimensionType, dimension: this.dimension,
          gameMode: this.gameMode, previousGameMode
        })
        this.succeedConnect()
        break
      }
      case C.keepAlive:
        this.sendPacket(S.keepAlive, build.i64(reader.i64()))
        break
      case C.ping:
        this.sendPacket(S.pong, build.i32(reader.i32()))
        break
      case C.position: {
        let teleportId; let x; let y; let z; let yaw; let pitch
        if (this.version.positionFormat === 'old') {
          x = reader.f64(); y = reader.f64(); z = reader.f64()
          yaw = reader.f32(); pitch = reader.f32()
          reader.u8() // relative flags
          teleportId = reader.varint()
        } else {
          teleportId = reader.varint()
          x = reader.f64(); y = reader.f64(); z = reader.f64()
          reader.f64(); reader.f64(); reader.f64() // velocity
          yaw = reader.f32(); pitch = reader.f32()
          reader.i32() // relative flags
        }
        this.position = { x, y, z, yaw, pitch }
        this.physics.setPosition({ x, y, z }, yaw, pitch)
        this.physics.velocity = { x: 0, y: 0, z: 0 }
        this.sendPacket(S.teleportConfirm, build.varint(teleportId))
        this.sendPositionLook(x, y, z, yaw, pitch, true)
        if (!this.spawned) {
          this.spawned = true
          this.log('info', `Spawned at ${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}`)
          this.startMovementLoop()
          this.emit('spawn', this.position)
        }
        this.emit('position', this.position)
        break
      }
      case C.health: {
        this.health = reader.f32()
        this.food = reader.varint()
        const saturation = reader.f32()
        this.emit('health', { health: this.health, food: this.food, saturation })
        if (this.health <= 0) {
          this.log('warn', 'Bot died')
          this.navigator.stop('Bot died')
          this.collector.busy = false
          this.collector.currentJob = null
          this.emit('death')
          if (this.autoRespawn) {
            setTimeout(() => { if (this.state === 'play') this.respawn() }, 1000)
          }
        }
        break
      }
      case C.time: {
        const age = reader.i64()
        if (this.protocolVersion >= 775) {
          const updates = reader.varint()
          for (let i = 0; i < updates; i++) {
            reader.varint(); reader.varlong(); reader.f32(); reader.f32()
          }
          this.timeOfDay = null
        } else {
          const time = reader.i64()
          this.timeOfDay = Number(((time % 24000n) + 24000n) % 24000n)
        }
        this.emit('time', { age: age.toString(), timeOfDay: this.timeOfDay })
        break
      }
      case C.gameStateChange: {
        const reason = reader.u8()
        const value = reader.f32()
        if (reason === 3) this.gameMode = Math.round(value)
        this.emit('game-state-change', { reason, value })
        break
      }
      case C.systemChat: {
        const text = this.version.jsonChat
          ? textComponentToPlain(reader.string())
          : textComponentToPlain(readNbt(payload, 0).value)
        this.emit('chat', { kind: 'system', text })
        break
      }
      case C.playerChat: {
        try {
          const senderUuid = reader.uuid()
          reader.varint() // message index
          if (reader.bool()) reader.bytes(256) // signature
          const message = reader.string()
          const sender = this.world.players.get(senderUuid)
          this.emit('player-chat', {
            senderUuid, senderName: sender?.name || null, message
          })
          this.emit('chat', { kind: 'player', text: `<${sender?.name || '?'}> ${message}` })
        } catch (error) {
          this.log('warn', `Player chat parse failed: ${error.message}`)
        }
        break
      }
      case C.profilelessChat: {
        try {
          if (this.version.jsonChat) {
            const message = reader.string()
            const chatType = reader.varint()
            const name = reader.string()
            this.emit('chat', { kind: 'profileless', text: textComponentToPlain(message), chatType, senderName: textComponentToPlain(name) })
            this.emit('player-chat', { senderName: textComponentToPlain(name), message: textComponentToPlain(message) })
            break
          }
          const { value, bytesRead } = readNbt(payload, 0)
          const rest = new PacketReader2(payload.subarray(bytesRead))
          const chatType = rest.varint()
          this.emit('chat', { kind: 'profileless', text: textComponentToPlain(value), chatType })
        } catch {
          this.emit('chat', { kind: 'profileless', text: '' })
        }
        break
      }
      case C.kickDisconnect: {
        const reason = this.version.jsonChat
          ? textComponentToPlain(reader.string())
          : textComponentToPlain(readNbt(payload, 0).value)
        this.disconnectReason = `Kicked: ${reason}`
        this.log('warn', this.disconnectReason)
        this.emit('disconnect', this.disconnectReason)
        this.destroySocket()
        break
      }
      case C.mapChunk: {
        try {
          const chunk = this.world.loadChunkPacket(payload, { hasLengthPrefix: this.protocolVersion <= 768, namedNbt: this.protocolVersion < 766 })
          this.chunkCount = this.world.chunks.size
          this.emit('chunk', { x: chunk.x, z: chunk.z, total: this.chunkCount, bytes: payload.length })
        } catch (error) {
          this.log('warn', `Chunk parse failed: ${error.message}`)
          this.emit('chunk-error', error)
        }
        break
      }
      case C.unloadChunk: {
        let chunkX; let chunkZ
        if (this.protocolVersion < 766) {
          chunkX = reader.i32(); chunkZ = reader.i32()
        } else {
          chunkZ = reader.i32(); chunkX = reader.i32()
        }
        this.world.unloadChunk(chunkX, chunkZ)
        this.chunkCount = this.world.chunks.size
        break
      }
      case C.blockChange: {
        const location = reader.position()
        const state = reader.varint()
        this.world.setBlockState(location.x, location.y, location.z, state)
        this.emit('block-change', { ...location, state, block: this.world.getBlock(location.x, location.y, location.z) })
        break
      }
      case C.multiBlockChange: {
        const packed = reader.i64()
        const sectionX = Number(BigInt.asIntN(22, packed >> 42n))
        const sectionZ = Number(BigInt.asIntN(22, packed >> 20n))
        const sectionY = Number(BigInt.asIntN(20, packed))
        const count = reader.varint()
        for (let i = 0; i < count; i++) {
          const record = reader.varlong()
          const state = Number(record >> 12n)
          const local = Number(record & 0xfffn)
          const x = sectionX * 16 + ((local >> 8) & 0xf)
          const z = sectionZ * 16 + ((local >> 4) & 0xf)
          const y = sectionY * 16 + (local & 0xf)
          this.world.setBlockState(x, y, z, state)
        }
        this.emit('multi-block-change', { sectionX, sectionY, sectionZ, count })
        break
      }
      case C.windowItems: {
        try {
          const windowId = this.readContainerId(reader)
          const stateId = reader.varint()
          const count = reader.varint()
          const items = []
          for (let i = 0; i < count; i++) items.push(readSlot(reader, payload, this.registry, this.protocolVersion))
          const carried = readSlot(reader, payload, this.registry, this.protocolVersion)
          this.inventory.setWindowItems(windowId, stateId, items, carried)
          this.emit('inventory', this.inventory.summary())
        } catch (error) {
          this.log('warn', `Window items parse failed: ${error.message}`)
        }
        break
      }
      case C.setSlot: {
        try {
          const windowId = this.readContainerId(reader)
          const stateId = reader.varint()
          const slotIndex = reader.buffer.readInt16BE(reader.offset); reader.offset += 2
          const item = readSlot(reader, payload, this.registry, this.protocolVersion)
          this.inventory.setSlot(windowId, stateId, slotIndex, item)
          this.emit('inventory', this.inventory.summary())
        } catch (error) {
          this.log('warn', `Set slot parse failed: ${error.message} payload=${payload.toString('hex')}`)
        }
        break
      }
      case C.openWindow: {
        const windowId = this.readContainerId(reader)
        const type = reader.varint()
        const title = this.version.jsonChat
          ? textComponentToPlain(reader.string())
          : textComponentToPlain(readNbt(payload, reader.offset).value)
        this.inventory.openWindow = { id: windowId, type, title, slots: [] }
        this.emit('window-open', this.inventory.openWindow)
        break
      }
      case C.closeWindow: {
        const windowId = this.readContainerId(reader)
        if (this.inventory.openWindow?.id === windowId) this.inventory.openWindow = null
        this.emit('window-close', { windowId })
        break
      }
      case C.heldItemSlot:
        this.inventory.heldSlot = reader.i8()
        this.emit('held-item', this.inventory.heldItem())
        break
      case C.abilities: {
        const flags = reader.i8()
        this.abilities = {
          invulnerable: Boolean(flags & 0x01),
          flying: Boolean(flags & 0x02),
          allowFlying: Boolean(flags & 0x04),
          creative: Boolean(flags & 0x08),
          flyingSpeed: reader.f32(),
          walkingSpeed: reader.f32()
        }
        this.emit('abilities', this.abilities)
        break
      }
      case C.experience:
        this.experience = {
          bar: reader.f32(), level: reader.varint(), total: reader.varint()
        }
        this.emit('experience', this.experience)
        break
      case C.spawnEntity: {
        const entityId = reader.varint()
        const uuid = reader.uuid()
        const typeId = reader.varint()
        const entity = this.world.upsertEntity({
          id: entityId,
          uuid,
          typeId,
          name: this.registry ? this.registry.entityName(typeId) : null,
          position: { x: reader.f64(), y: reader.f64(), z: reader.f64() },
          pitch: reader.i8() * 360 / 256,
          yaw: reader.i8() * 360 / 256,
          headYaw: reader.i8() * 360 / 256,
          data: reader.varint(),
          velocity: {
            x: reader.buffer.readInt16BE(reader.offset) / 8000,
            y: reader.buffer.readInt16BE(reader.offset + 2) / 8000,
            z: reader.buffer.readInt16BE(reader.offset + 4) / 8000
          }
        })
        reader.offset += 6
        this.emit('entity-spawn', entity)
        break
      }
      case C.namedEntitySpawn: {
        const entityId = reader.varint()
        const uuid = reader.uuid()
        const position = { x: reader.f64(), y: reader.f64(), z: reader.f64() }
        const yaw = reader.i8() * 360 / 256
        const pitch = reader.i8() * 360 / 256
        const player = this.world.players.get(uuid)
        const entity = this.world.upsertEntity({
          id: entityId, uuid, name: 'player', playerName: player?.name || null, position, yaw, pitch
        })
        this.emit('entity-spawn', entity)
        break
      }
      case C.entityDestroy: {
        const count = reader.varint()
        const ids = []
        for (let i = 0; i < count; i++) ids.push(reader.varint())
        this.world.removeEntities(ids)
        this.emit('entity-destroy', ids)
        break
      }
      case C.entityTeleport: {
        const entityId = reader.varint()
        const position = { x: reader.f64(), y: reader.f64(), z: reader.f64() }
        let yaw; let pitch
        if (this.protocolVersion >= 774) {
          reader.f64(); reader.f64(); reader.f64() // velocity
          yaw = reader.f32(); pitch = reader.f32()
          reader.i32() // relative flags
          reader.bool() // on ground
        } else {
          yaw = reader.i8() * 360 / 256
          pitch = reader.i8() * 360 / 256
          reader.bool()
        }
        const entity = this.world.upsertEntity({ id: entityId, position, yaw, pitch })
        this.emit('entity-move', entity)
        break
      }
      case C.relEntityMove:
      case C.entityMoveLook: {
        const entityId = reader.varint()
        const dx = reader.buffer.readInt16BE(reader.offset) / 4096
        const dy = reader.buffer.readInt16BE(reader.offset + 2) / 4096
        const dz = reader.buffer.readInt16BE(reader.offset + 4) / 4096
        reader.offset += 6
        let yaw; let pitch
        if (id === C.entityMoveLook) {
          yaw = reader.i8() * 360 / 256
          pitch = reader.i8() * 360 / 256
        }
        reader.bool() // on ground
        const entity = this.world.moveEntity(entityId, dx, dy, dz, yaw, pitch)
        if (entity) this.emit('entity-move', entity)
        break
      }
      case C.entityLook: {
        const entityId = reader.varint()
        const yaw = reader.i8() * 360 / 256
        const pitch = reader.i8() * 360 / 256
        reader.bool()
        const entity = this.world.entities.get(entityId)
        if (entity) { entity.yaw = yaw; entity.pitch = pitch }
        break
      }
      case C.entityEquipment: {
        try {
          const entityId = reader.varint()
          const equipment = {}
          for (;;) {
            const raw = reader.u8()
            const slot = raw & 0x7f
            equipment[slot] = readSlot(reader, payload, this.registry, this.protocolVersion)
            if (!(raw & 0x80)) break
          }
          const entity = this.world.upsertEntity({ id: entityId, equipment })
          this.emit('entity-equipment', entity)
        } catch (error) {
          this.log('warn', `Entity equipment parse failed: ${error.message}`)
        }
        break
      }
      case C.collect: {
        const collectedId = reader.varint()
        const collectorId = reader.varint()
        const count = reader.varint()
        this.world.removeEntities([collectedId])
        this.emit('collect', { collectedId, collectorId, count })
        break
      }
      case C.playerInfo: {
        try {
          const actions = reader.u8()
          const count = reader.varint()
          for (let i = 0; i < count; i++) {
            const uuid = reader.uuid()
            const player = { ...(this.world.players.get(uuid) || {}), uuid }
            if (actions & 0x01) { // add player
              player.name = reader.string()
              const properties = reader.varint()
              player.properties = []
              for (let j = 0; j < properties; j++) {
                const name = reader.string()
                const value = reader.string()
                const signature = reader.bool() ? reader.string() : null
                player.properties.push({ name, value, signature })
              }
            }
            if (actions & 0x02) { // initialize chat session
              const hasSession = reader.bool()
              if (hasSession) {
                reader.uuid()
                reader.i64() // key expiry
                const keyLength = reader.varint(); reader.bytes(keyLength)
                const sigLength = reader.varint(); reader.bytes(sigLength)
              }
            }
            if (actions & 0x04) player.gameMode = reader.varint()
            if (actions & 0x08) player.listed = reader.bool()
            if (actions & 0x10) player.latency = reader.varint()
            if (actions & 0x20) {
              if (reader.bool()) {
                const nbt = readNbt(payload, reader.offset)
                reader.offset += nbt.bytesRead
                player.displayName = textComponentToPlain(nbt.value)
              } else {
                player.displayName = null
              }
            }
            this.world.players.set(uuid, player)
          }
          this.emit('players', [...this.world.players.values()])
        } catch (error) {
          this.log('warn', `Player info parse failed: ${error.message}`)
        }
        break
      }
      case C.playerRemove: {
        const count = reader.varint()
        for (let i = 0; i < count; i++) this.world.players.delete(reader.uuid())
        break
      }
      case C.spawnPosition: {
        this.world.spawnPosition = reader.position()
        this.emit('spawn-position', this.world.spawnPosition)
        break
      }
      case C.updateViewPosition:
        this.world.viewCenter = { chunkX: reader.varint(), chunkZ: reader.varint() }
        break
      case C.chunkBatchFinished: {
        const batchSize = reader.varint()
        // Tell the server we can accept chunks at a steady rate.
        this.sendPacket(S.chunkBatchReceived, build.f32(10))
        this.emit('chunk-batch', { batchSize, totalChunks: this.chunkCount })
        break
      }
      case C.customPayload: {
        const channel = reader.string()
        const data = reader.rest()
        this.emit('plugin-message', { state: 'play', channel, data })
        break
      }
      case C.cookieRequest:
        this.answerCookieRequest(reader.string(), S.cookieResponse)
        break
      case C.storeCookie: {
        const key = reader.string()
        this.cookies.set(key, reader.byteArray())
        break
      }
      case C.respawn: {
        try {
          if (this.protocolVersion < 766) {
            this.dimension = reader.string()
            this.world.setDimension(this.dimension, null)
            this.chunkCount = 0
            this.spawned = false
            this.emit('respawn-packet', { dimension: this.dimension })
            break
          }
          const dimensionType = reader.varint()
          this.dimension = reader.string()
          const dimensionTypes = this.registries['minecraft:dimension_type'] || []
          this.world.setDimension(this.dimension, dimensionTypes[dimensionType] || null)
          this.chunkCount = 0
        } catch { /* keep previous dimension */ }
        this.spawned = false
        this.emit('respawn-packet', { dimension: this.dimension })
        break
      }
      default:
        this.emit('play-packet', { id, bytes: payload.length })
    }
  }

  // ---------------- Actions ----------------

  sendPositionLook (x, y, z, yaw, pitch, onGround = true) {
    const parts = [build.f64(x), build.f64(y), build.f64(z), build.f32(yaw), build.f32(pitch)]
    parts.push(this.version.movementFlags === 'byte'
      ? build.u8(onGround ? 1 : 0)
      : build.bool(onGround))
    this.position = { x, y, z, yaw, pitch }
    return this.sendPacket(this.version.play.server.positionLook, Buffer.concat(parts))
  }

  sendChat (message) {
    const parts = [
      build.string(String(message).slice(0, 256)),
      build.i64(BigInt(Date.now())),
      build.i64(0n), // salt
      build.bool(false), // no signature (unsigned chat)
      build.varint(0), // acknowledged offset
      Buffer.alloc(3) // acknowledged bitset
    ]
    if (this.version.chatChecksum) parts.push(build.u8(0))
    return this.sendPacket(this.version.play.server.chatMessage, Buffer.concat(parts))
  }

  sendCommand (command) {
    const clean = String(command).replace(/^\//, '')
    if (this.protocolVersion < 766) {
      return this.sendPacket(this.version.play.server.chatCommand, Buffer.concat([
        build.string(clean),
        build.i64(BigInt(Date.now())),
        build.i64(0n),
        build.varint(0), // argument signatures
        build.varint(0), // message count
        Buffer.alloc(3) // acknowledged bitset
      ]))
    }
    return this.sendPacket(this.version.play.server.chatCommand, build.string(clean))
  }

  respawn () {
    return this.sendPacket(this.version.play.server.clientCommand, build.varint(0))
  }

  getBlock (x, y, z) { return this.world.getBlock(x, y, z) }

  findBlocks (options) {
    return this.world.findBlocks({ center: this.position, ...options })
  }

  /** Top-down block map around the bot for the dashboard. */
  mapData (radius = 16) {
    if (!this.position) return null
    const cx = Math.floor(this.position.x)
    const cy = Math.floor(this.position.y)
    const cz = Math.floor(this.position.z)
    const cells = []
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dx = -radius; dx <= radius; dx++) {
        let name = 'air'
        for (let y = cy + 6; y >= cy - 4; y--) {
          const block = this.world.getBlock(cx + dx, y, cz + dz)
          if (block && !block.isAir) { name = block.name; break }
        }
        cells.push(name)
      }
    }
    return { radius, center: { x: cx, y: cy, z: cz }, cells }
  }

  snapshot () {
    return {
      connected: this.state === 'play',
      state: this.state,
      username: this.username,
      uuid: this.uuid,
      entityId: this.entityId,
      position: this.position,
      health: this.health,
      food: this.food,
      timeOfDay: this.timeOfDay,
      gameMode: this.gameMode,
      dimension: this.dimension,
      chunkCount: this.chunkCount,
      spawned: this.spawned,
      registryCount: Object.keys(this.registries).length,
      experience: this.experience,
      abilities: this.abilities,
      navigator: this.navigator.status(),
      collector: this.collector.status(),
      crafter: this.crafter.status(),
      miner: this.miner.status(),
      combat: this.combat.status(),
      builder: this.builder.status(),
      onGround: this.physics.onGround,
      inventory: this.inventory.summary(),
      world: this.world.summary(this.position),
      map: this.mapData(16)
    }
  }
}

module.exports = { MinecraftClient, offlineUuid, serverHash }
