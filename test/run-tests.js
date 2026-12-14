'use strict'
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const {
  encodeVarInt, decodeVarInt, encodeString, decodeString, framePacket, PacketReader
} = require('../src/protocol/varint')
const { readZip, crc32 } = require('../src/zip')
const { Updater, isNewer, sha256 } = require('../src/updater')
const { Memory } = require('../src/memory')
const { SafetyController } = require('../src/safety')
const { observe } = require('../src/observer')
const { plan } = require('../src/planner')
const { TaskScheduler } = require('../src/task-scheduler')
const { createDashboard } = require('../src/dashboard/server')
const net = require('net')
const { pingServer, describeMotd } = require('../src/protocol/status-ping')
const { framePacket: frame2, Framer } = require('../src/protocol/framing')
const { build } = require('../src/protocol/reader')
const { readNbt, textComponentToPlain } = require('../src/protocol/nbt')
const { MinecraftClient, offlineUuid } = require('../src/protocol/client')
const { loadRegistry } = require('../src/registry')
const { World } = require('../src/world')
const { Inventory, readSlot } = require('../src/inventory')
const { PacketReader2 } = require('../src/protocol/reader')
const { Physics, yawPitchTo } = require('../src/physics')
const { Pathfinder } = require('../src/pathfinder')

let passed = 0
async function test (name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok - ${name}`)
  } catch (error) {
    console.error(`  FAIL - ${name}\n    ${error.stack}`)
    process.exitCode = 1
  }
}

/** Build a stored (uncompressed) ZIP in memory, for updater tests. */
function makeZip (files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name)
    const data = Buffer.from(content)
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const centralSize = centrals.reduce((sum, b) => sum + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(files).length, 8)
  eocd.writeUInt16LE(Object.keys(files).length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...centrals, eocd])
}

async function main () {
  console.log('Kit Minecraft AI tests')

  await test('VarInt round-trips protocol values', () => {
    for (const value of [0, 1, 127, 128, 255, 767, 25565, 2097151, -1, -2147483648]) {
      const encoded = encodeVarInt(value)
      const decoded = decodeVarInt(encoded, 0)
      assert.strictEqual(decoded.value, value, `value ${value}`)
      assert.strictEqual(decoded.bytesRead, encoded.length)
    }
    assert.strictEqual(decodeVarInt(Buffer.from([0x80]), 0), null) // incomplete
  })

  await test('String round-trips and packet reader handles split chunks', () => {
    const packet = framePacket(0x00, encodeString('play.jartexnetwork.com'))
    const reader = new PacketReader()
    let packets = []
    for (const byte of packet) packets = packets.concat(reader.push(Buffer.from([byte])))
    assert.strictEqual(packets.length, 1)
    assert.strictEqual(packets[0].id, 0)
    assert.strictEqual(decodeString(packets[0].payload, 0).value, 'play.jartexnetwork.com')
    // Two packets in one chunk
    const two = reader.push(Buffer.concat([framePacket(1), framePacket(2)]))
    assert.deepStrictEqual(two.map(p => p.id), [1, 2])
  })

  await test('Memory persists locations, base and learned outcomes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-mem-'))
    const file = path.join(dir, 'memory.json')
    const memory = new Memory(file)
    memory.setObjective('Get iron armor')
    memory.setBase({ x: 10, y: 64, z: -20 }, 'starter base')
    memory.rememberLocation('iron', 'Iron cave', { x: 30, y: 40, z: -5 })
    memory.recordOutcome('mine_iron', true, 1000)
    memory.recordOutcome('mine_iron', false, 2000, 'lava')
    const reloaded = new Memory(file)
    assert.strictEqual(reloaded.data.objective, 'Get iron armor')
    assert.strictEqual(reloaded.data.base.x, 10)
    assert.strictEqual(reloaded.nearestLocation('iron', { x: 0, y: 64, z: 0 }).name, 'Iron cave')
    assert.strictEqual(reloaded.successRate('mine_iron'), 0.5)
  })

  await test('Safety: pause, emergency stop needs two steps, update gate', () => {
    const safety = new SafetyController()
    assert.strictEqual(safety.canAct(), true)
    safety.pause()
    assert.strictEqual(safety.canAct(), false)
    safety.resume()
    assert.strictEqual(safety.canAct(), true)
    safety.emergencyStop()
    safety.resume() // must NOT clear an emergency stop
    assert.strictEqual(safety.state, 'stopped')
    safety.clearEmergencyStop()
    assert.strictEqual(safety.state, 'paused')
    safety.resume()
    assert.strictEqual(safety.state, 'running')
    assert.strictEqual(safety.isSafeToUpdate({ inCombat: true }).safe, false)
    assert.strictEqual(safety.isSafeToUpdate({ health: 20 }).safe, true)
    safety.requireHumanVerification('CAPTCHA')
    assert.strictEqual(safety.canAct(), false)
  })

  await test('Planner prioritizes survival over progression', () => {
    const base = { connected: true, health: 20, food: 20, inventory: { bread: 3 }, inventoryKnown: true, entities: [], nearbyBlocks: [] }
    assert.match(plan(observe({ ...base, connected: false }), null, {}).objective, /Connect/)
    assert.match(plan(observe({ ...base, health: 4 }), null, {}).objective, /retreat and recover/)
    assert.match(plan(observe({ ...base, food: 2, inventory: {} }), null, {}).objective, /food/)
    assert.match(plan(observe({ ...base, timeOfDay: 14000 }), null, {}).objective, /night/)
    assert.match(plan(observe(base), null, {}).objective, /wood/)
    const geared = {
      ...base,
      inventory: { bread: 5, iron_pickaxe: 1, torch: 32 },
      equipment: ['iron_pickaxe', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']
    }
    assert.match(plan(observe(geared), null, {}).objective, /diamond/)
    const lava = plan(observe({ ...geared, nearLava: true }), null, {})
    assert.match(lava.objective, /lava/)
  })

  await test('Scheduler runs handlers, times out, and reports missing modules honestly', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-sched-'))
    const memory = new Memory(path.join(dir, 'memory.json'))
    const scheduler = new TaskScheduler({ memory, safety: new SafetyController() })
    scheduler.register('gather_wood', async () => '4 logs')
    scheduler.register('slow', () => new Promise(resolve => setTimeout(resolve, 5000)))
    const ok = await scheduler.runTask({ type: 'gather_wood', title: 'Chop', timeoutSeconds: 5 })
    assert.strictEqual(ok, '4 logs')
    await assert.rejects(
      scheduler.runTask({ type: 'slow', title: 'Slow', timeoutSeconds: 0.05 }), /timed out/)
    await assert.rejects(
      scheduler.runTask({ type: 'mine_diamonds', title: 'Diamonds', timeoutSeconds: 5 }),
      /No module registered yet/)
    assert.strictEqual(memory.successRate('gather_wood'), 1)
  })

  await test('ZIP reader verifies CRC and rejects corruption', () => {
    const zip = makeZip({ 'a.txt': 'hello', 'src/b.js': 'module.exports = 1' })
    const files = readZip(zip)
    assert.strictEqual(files.length, 2)
    assert.strictEqual(files[0].data.toString(), 'hello')
    const corrupt = Buffer.from(zip)
    corrupt[40] ^= 0xff
    assert.throws(() => readZip(corrupt), /CRC32|Corrupt/)
  })

  await test('Updater: version compare, checksum gate, apply, protect config, rollback', async () => {
    assert.strictEqual(isNewer('0.2.0', '0.1.0'), true)
    assert.strictEqual(isNewer('0.1.0', '0.1.0'), false)
    assert.strictEqual(isNewer('1.0.0', '0.9.9'), true)

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-update-'))
    fs.mkdirSync(path.join(root, 'src'), { recursive: true })
    fs.mkdirSync(path.join(root, 'data'), { recursive: true })
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '0.1.0' }))
    fs.writeFileSync(path.join(root, 'src', 'index.js'), '// old')
    fs.writeFileSync(path.join(root, 'config.json'), '{"mine":true}')
    fs.writeFileSync(path.join(root, 'data', 'memory.json'), '{"keep":true}')

    const zip = makeZip({
      'kit-minecraft-ai/package.json': JSON.stringify({ version: '0.2.0' }),
      'kit-minecraft-ai/src/index.js': '// new',
      'kit-minecraft-ai/src/new-module.js': 'module.exports = 42',
      'kit-minecraft-ai/config.json': '{"overwritten":true}',
      'kit-minecraft-ai/data/memory.json': '{"overwritten":true}'
    })
    const zipPath = path.join(root, 'update.zip')
    fs.writeFileSync(zipPath, zip)

    const updater = new Updater({
      rootDir: root,
      config: { update: { enabled: true, autoApply: true, keepBackups: 3 } },
      logger: null,
      safety: new SafetyController()
    })

    await assert.rejects(
      updater.apply({ version: '0.2.0', url: zipPath, sha256: 'deadbeef' }), /SHA-256 mismatch/)

    const result = await updater.apply({ version: '0.2.0', url: zipPath, sha256: sha256(zip) })
    assert.strictEqual(result.applied, true)
    assert.strictEqual(updater.currentVersion(), '0.2.0')
    assert.strictEqual(fs.readFileSync(path.join(root, 'src', 'index.js'), 'utf8'), '// new')
    assert.strictEqual(fs.readFileSync(path.join(root, 'config.json'), 'utf8'), '{"mine":true}')
    assert.strictEqual(fs.readFileSync(path.join(root, 'data', 'memory.json'), 'utf8'), '{"keep":true}')

    updater.rollback(result.backupDir)
    assert.strictEqual(updater.currentVersion(), '0.1.0')
    assert.strictEqual(fs.readFileSync(path.join(root, 'src', 'index.js'), 'utf8'), '// old')
    assert.strictEqual(fs.existsSync(path.join(root, 'src', 'new-module.js')), false)
  })

  await test('Updater refuses unsafe zip paths', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-slip-'))
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '0.1.0' }))
    const zip = makeZip({ '../evil.js': 'bad' })
    const zipPath = path.join(root, 'evil.zip')
    fs.writeFileSync(zipPath, zip)
    const updater = new Updater({
      rootDir: root, config: { update: { enabled: true } }, logger: null
    })
    await assert.rejects(
      updater.apply({ version: '0.2.0', url: zipPath, sha256: sha256(zip) }), /Unsafe path/)
  })

  await test('Dashboard serves state and accepts controls', async () => {
    let paused = false
    const dashboard = createDashboard({
      host: '127.0.0.1',
      port: 0,
      getState: () => ({ version: '0.1.0', paused }),
      control: async action => { if (action === 'pause') paused = true; return action },
      logger: null
    })
    const address = await dashboard.listen()
    try {
      const page = await (await fetch(`http://127.0.0.1:${address.port}/`)).text()
      assert.match(page, /Owner Dashboard/)
      const state = await (await fetch(`http://127.0.0.1:${address.port}/api/status`)).json()
      assert.strictEqual(state.version, '0.1.0')
      const res = await fetch(`http://127.0.0.1:${address.port}/api/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pause' })
      })
      assert.strictEqual((await res.json()).ok, true)
      assert.strictEqual(paused, true)
    } finally {
      await dashboard.close()
    }
  })

  await test('Status ping works end-to-end against a local protocol server', async () => {
    const server = net.createServer(socket => {
      const reader = new PacketReader()
      let stage = 0
      socket.on('data', chunk => {
        for (const packet of reader.push(chunk)) {
          if (stage === 0) { stage = 1; continue } // handshake
          if (stage === 1 && packet.id === 0) {
            stage = 2
            const status = JSON.stringify({
              version: { name: '26.1', protocol: 767 },
              players: { online: 42, max: 100 },
              description: { text: 'Local test server' }
            })
            socket.write(framePacket(0, encodeString(status)))
          } else if (stage === 2 && packet.id === 1) {
            socket.write(framePacket(1, packet.payload)) // pong
          }
        }
      })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const status = await pingServer({ host: '127.0.0.1', port: server.address().port, protocolVersion: 767 })
      assert.strictEqual(status.version.name, '26.1')
      assert.strictEqual(status.players.online, 42)
      assert.strictEqual(describeMotd(status.description), 'Local test server')
      assert.ok(status.latencyMs != null)
    } finally {
      server.close()
    }
  })

  await test('Compression framing round-trips small and large packets', () => {
    const framer = new Framer()
    framer.setCompression(64)
    const small = frame2(0x26, build.i64(123n), 64)
    const largePayload = Buffer.alloc(500, 7)
    const large = frame2(0x27, largePayload, 64)
    const packets = framer.push(Buffer.concat([small, large]))
    assert.strictEqual(packets.length, 2)
    assert.strictEqual(packets[0].id, 0x26)
    assert.strictEqual(packets[1].payload.length, 500)
  })

  await test('Offline UUID is deterministic and NBT text components parse', () => {
    assert.strictEqual(offlineUuid('KitBot'), offlineUuid('KitBot'))
    assert.match(offlineUuid('KitBot'), /^[0-9a-f-]{36}$/)
    // Network NBT compound {text: "Hello", extra: [{text: " world"}]}
    const nbtString = (name, value) => Buffer.concat([
      Buffer.from([8]), Buffer.from([0, name.length]), Buffer.from(name),
      Buffer.from([0, value.length]), Buffer.from(value)
    ])
    const extra = Buffer.concat([
      Buffer.from([9]), Buffer.from([0, 5]), Buffer.from('extra'),
      Buffer.from([10]), Buffer.from([0, 0, 0, 1]),
      nbtString('text', ' world'), Buffer.from([0])
    ])
    const buffer = Buffer.concat([Buffer.from([10]), nbtString('text', 'Hello'), extra, Buffer.from([0])])
    const { value, bytesRead } = readNbt(buffer, 0)
    assert.strictEqual(bytesRead, buffer.length)
    assert.strictEqual(textComponentToPlain(value), 'Hello world')
  })

  await test('Full login flow against a fake protocol server (compression, config, play)', async () => {
    const seen = { loginStart: null, pluginResponse: null, settings: false, brand: null,
      knownPacksResponse: null, configKeepAlive: null, finishAck: false,
      teleportConfirm: null, positionLook: false, playKeepAlive: null, chat: null }
    const nbtText = text => Buffer.concat([
      Buffer.from([10, 8, 0, 4]), Buffer.from('text'),
      Buffer.from([0, text.length]), Buffer.from(text), Buffer.from([0])
    ])

    const server = net.createServer(socket => {
      const framer = new Framer()
      let stage = 'handshake'
      const send = (id, payload = Buffer.alloc(0)) =>
        socket.write(frame2(id, payload, framer.compressionThreshold))
      socket.on('data', chunk => {
        for (const packet of framer.push(chunk)) {
          if (stage === 'handshake') { stage = 'login'; continue }
          if (stage === 'login' && packet.id === 0x00) {
            // Login Start: username + uuid
            const { PacketReader2 } = require('../src/protocol/reader')
            const r = new PacketReader2(packet.payload)
            seen.loginStart = { username: r.string(), uuid: r.uuid() }
            send(0x03, build.varint(64)) // set compression
            framer.setCompression(64)
            send(0x04, Buffer.concat([build.varint(7), build.string('test:channel'), Buffer.from([1, 2, 3])]))
          } else if (stage === 'login' && packet.id === 0x02) {
            seen.pluginResponse = packet.payload
            send(0x02, Buffer.concat([ // login success
              build.uuid('12345678-1234-1234-1234-123456789abc'),
              build.string('KitBot'), build.varint(0), build.bool(true)
            ]))
            stage = 'config'
          } else if (stage === 'config' && packet.id === 0x03 && !seen.finishAck) {
            // Could be login acknowledged (same id) — first one is ack, then settings/brand follow.
            // Distinguish by order flag below.
            if (!seen.ack) { seen.ack = true; continue }
            seen.finishAck = true
            stage = 'play'
            // Play login (767): entity, hardcore, worlds, max, view, sim, 3 bools, SpawnInfo, secure chat
            send(0x2b, Buffer.concat([
              build.i32(42), build.bool(false),
              build.varint(1), build.string('minecraft:overworld'),
              build.varint(20), build.varint(8), build.varint(8),
              build.bool(false), build.bool(true), build.bool(false),
              build.varint(0), build.string('minecraft:overworld'), build.i64(0n),
              build.i8(0), build.i8(-1), build.bool(false), build.bool(false),
              build.bool(false), build.varint(0), build.bool(false)
            ]))
            send(0x40, Buffer.concat([ // position (old format)
              build.f64(10.5), build.f64(64), build.f64(-3.5),
              build.f32(90), build.f32(0), build.u8(0), build.varint(5)
            ]))
            send(0x5d, Buffer.concat([build.f32(20), build.varint(20), build.f32(5)])) // health
            send(0x64, Buffer.concat([build.i64(1000n), build.i64(6000n)])) // time
            send(0x6c, Buffer.concat([nbtText('Welcome KitBot'), build.bool(false)])) // system chat
            send(0x26, build.i64(999n)) // play keep-alive
          } else if (stage === 'config' && packet.id === 0x00) {
            seen.settings = true
            send(0x0e, Buffer.concat([build.varint(1), build.string('minecraft'),
              build.string('core'), build.string('1.21.1')])) // known packs
          } else if (stage === 'config' && packet.id === 0x02) {
            const { PacketReader2 } = require('../src/protocol/reader')
            const r = new PacketReader2(packet.payload)
            if (r.string() === 'minecraft:brand') seen.brand = r.string()
          } else if (stage === 'config' && packet.id === 0x07) {
            seen.knownPacksResponse = packet.payload[0] // count varint
            // Registry data with one NBT entry, feature flags, keep-alive, finish
            send(0x07, Buffer.concat([
              build.string('minecraft:dimension_type'), build.varint(1),
              build.string('minecraft:overworld'), build.bool(true), nbtText('x')
            ]))
            send(0x0c, Buffer.concat([build.varint(1), build.string('minecraft:vanilla')]))
            send(0x04, build.i64(555n))
            send(0x03) // finish configuration
          } else if (stage === 'config' && packet.id === 0x04) {
            seen.configKeepAlive = packet.payload.readBigInt64BE(0)
          } else if (stage === 'play' && packet.id === 0x00) {
            seen.teleportConfirm = packet.payload[0]
          } else if (stage === 'play' && packet.id === 0x1b) {
            seen.positionLook = true
          } else if (stage === 'play' && packet.id === 0x18) {
            seen.playKeepAlive = packet.payload.readBigInt64BE(0)
          } else if (stage === 'play' && packet.id === 0x06) {
            const { PacketReader2 } = require('../src/protocol/reader')
            seen.chat = new PacketReader2(packet.payload).string()
          }
        }
      })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const client = new MinecraftClient({
      host: '127.0.0.1', port: server.address().port,
      username: 'KitBot', protocolVersion: 767
    })
    const chats = []
    client.on('chat', c => chats.push(c.text))
    try {
      await client.connect()
      await new Promise(resolve => setTimeout(resolve, 300))
      client.sendChat('hello from Kit')
      await new Promise(resolve => setTimeout(resolve, 200))

      assert.strictEqual(seen.loginStart.username, 'KitBot')
      assert.ok(seen.pluginResponse)
      assert.strictEqual(seen.settings, true)
      assert.strictEqual(seen.brand, 'KitMinecraftAI')
      assert.strictEqual(seen.knownPacksResponse, 0)
      assert.strictEqual(seen.finishAck, true)
      assert.strictEqual(client.state, 'play')
      assert.strictEqual(client.entityId, 42)
      assert.strictEqual(client.dimension, 'minecraft:overworld')
      assert.deepStrictEqual(
        { x: client.position.x, y: client.position.y, z: client.position.z },
        { x: 10.5, y: 64, z: -3.5 })
      assert.strictEqual(client.spawned, true)
      assert.strictEqual(client.health, 20)
      assert.strictEqual(client.food, 20)
      assert.strictEqual(client.timeOfDay, 6000)
      assert.strictEqual(client.registries['minecraft:dimension_type'].length, 1)
      assert.deepStrictEqual(client.featureFlags, ['minecraft:vanilla'])
      assert.strictEqual(seen.teleportConfirm, 5)
      assert.strictEqual(seen.positionLook, true)
      assert.strictEqual(seen.playKeepAlive, 999n)
      assert.deepStrictEqual(chats, ['Welcome KitBot'])
      assert.strictEqual(seen.chat, 'hello from Kit')
    } finally {
      client.disconnect()
      server.close()
    }
  })

  await test('Online-mode encryption request without a token fails clearly, no bypass', async () => {
    const server = net.createServer(socket => {
      const framer = new Framer()
      let stage = 0
      socket.on('data', chunk => {
        for (const packet of framer.push(chunk)) {
          stage += 1
          if (stage === 2) { // after login start
            socket.write(frame2(0x01, Buffer.concat([
              build.string(''), build.byteArray(Buffer.alloc(32, 1)),
              build.byteArray(Buffer.alloc(4, 2)), build.bool(true)
            ]), -1))
          }
        }
      })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const client = new MinecraftClient({
      host: '127.0.0.1', port: server.address().port,
      username: 'KitBot', protocolVersion: 767
    })
    try {
      await assert.rejects(client.connect(), /online-mode server/)
    } finally {
      client.disconnect()
      server.close()
    }
  })

  await test('Registry data maps block states, items and entities (767)', () => {
    const registry = loadRegistry(767)
    assert.ok(registry)
    assert.strictEqual(registry.blockName(0), 'air')
    assert.strictEqual(registry.blockName(9), 'grass_block')
    assert.strictEqual(registry.itemName(855), 'bread')
    assert.strictEqual(registry.entityName(124), 'zombie')
    assert.strictEqual(loadRegistry(9999), null)
  })

  await test('Chunk parsing: paletted sections, getBlock, findBlocks, block change', () => {
    const registry = loadRegistry(767)
    const world = new World({ registry })
    world.minY = 0
    world.height = 16 // one section for the test

    // Palette: 0=air(state 0), 1=grass_block(9), 2=oak_log(default), 3=diamond_ore(default)
    const palette = [0, 9, registry.defaultState('oak_log'), registry.defaultState('diamond_ore')]
    const entries = new Array(4096).fill(0)
    const set = (x, y, z, paletteIndex) => { entries[(y << 8) | (z << 4) | x] = paletteIndex }
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) set(x, 0, z, 1) // grass floor
    set(3, 1, 3, 2); set(3, 2, 3, 2) // log pillar
    set(5, 1, 5, 3) // diamond ore
    // Pack 2 bits per entry, 32 entries per long.
    const longs = []
    for (let i = 0; i < entries.length; i += 32) {
      let value = 0n
      for (let j = 0; j < 32; j++) value |= BigInt(entries[i + j]) << BigInt(j * 2)
      longs.push(BigInt.asIntN(64, value))
    }
    const section = Buffer.concat([
      Buffer.from([0x01, 0x03]), // block count 259
      build.u8(2), build.varint(palette.length),
      ...palette.map(id => build.varint(id)),
      ...longs.map(v => build.i64(v)),
      build.u8(0), build.varint(0) // biomes: single value 0
    ])
    const heightmaps = Buffer.from([10, 0]) // empty compound NBT
    const payload = Buffer.concat([
      build.i32(0), build.i32(0), heightmaps,
      build.varint(section.length), section,
      build.varint(0) // no block entities
    ])
    world.loadChunkPacket(payload)

    assert.strictEqual(world.getBlock(0, 0, 0).name, 'grass_block')
    assert.strictEqual(world.getBlock(3, 1, 3).name, 'oak_log')
    assert.strictEqual(world.getBlock(3, 5, 3).name, 'air')
    assert.strictEqual(world.getBlock(100, 0, 100), null) // unloaded chunk
    const found = world.findBlocks({ names: ['diamond_ore'], center: { x: 0, y: 1, z: 0 }, radius: 16 })
    assert.strictEqual(found.length, 1)
    assert.deepStrictEqual({ x: found[0].x, y: found[0].y, z: found[0].z }, { x: 5, y: 1, z: 5 })
    assert.strictEqual(world.groundBelow(3, 10, 3).name, 'oak_log')
    // Block change edits the world.
    world.setBlockState(5, 1, 5, 0)
    assert.strictEqual(world.getBlock(5, 1, 5).name, 'air')
    assert.strictEqual(world.findBlocks({ names: ['diamond_ore'], center: { x: 0, y: 1, z: 0 } }).length, 0)
  })

  await test('Inventory slot parsing with components, counts and equipment', () => {
    const registry = loadRegistry(767)
    const nbtText = text => Buffer.concat([
      Buffer.from([10, 8, 0, 4]), Buffer.from('text'),
      Buffer.from([0, text.length]), Buffer.from(text), Buffer.from([0])
    ])
    // Damaged, enchanted, named iron pickaxe
    const pickaxe = Buffer.concat([
      build.varint(1), build.varint(835), // count, itemId
      build.varint(3), build.varint(0), // added, removed components
      build.varint(3), build.varint(100), // damage = 100
      build.varint(9), build.varint(1), build.varint(34), build.varint(3), build.bool(true), // enchantments
      build.varint(5), nbtText('Lucky Pick') // custom_name
    ])
    const item = readSlot(new PacketReader2(pickaxe), pickaxe, registry)
    assert.strictEqual(item.name, 'iron_pickaxe')
    assert.strictEqual(item.damage, 100)
    assert.strictEqual(item.maxDamage, 250)
    assert.strictEqual(item.durabilityLeft, 150)
    assert.strictEqual(item.customName, 'Lucky Pick')
    assert.strictEqual(item.enchantments.length, 1)

    const inventory = new Inventory({ registry })
    const slots = new Array(46).fill(null)
    slots[36] = item // hotbar slot 0
    slots[9] = { itemId: 855, name: 'bread', count: 5, components: [] }
    slots[5] = { itemId: 1, name: 'iron_helmet', count: 1, components: [] }
    inventory.setWindowItems(0, 1, slots, null)
    assert.strictEqual(inventory.known, true)
    assert.strictEqual(inventory.countOf('bread'), 5)
    assert.strictEqual(inventory.heldItem().name, 'iron_pickaxe')
    assert.strictEqual(inventory.equipment().helmet.name, 'iron_helmet')
    assert.strictEqual(inventory.isFull(), false)
    inventory.setSlot(0, 2, 9, null)
    assert.strictEqual(inventory.countOf('bread'), 0)
  })

  await test('Entity tracking: spawn, move, nearest, destroy', () => {
    const world = new World({ registry: loadRegistry(767) })
    world.upsertEntity({ id: 7, name: 'zombie', position: { x: 10, y: 64, z: 0 } })
    world.upsertEntity({ id: 8, name: 'cow', position: { x: 3, y: 64, z: 0 } })
    world.moveEntity(7, -2, 0, 0)
    const nearest = world.nearestEntities({ x: 0, y: 64, z: 0 })
    assert.strictEqual(nearest[0].name, 'cow')
    assert.strictEqual(nearest[1].position.x, 8)
    world.removeEntities([8])
    assert.strictEqual(world.entities.size, 1)
  })

  await test('Physics: gravity lands on ground, walk moves, wall blocks, jump rises', () => {
    const registry = loadRegistry(767)
    const world = new World({ registry })
    world.minY = 0; world.height = 32
    // Fake chunk: grass floor at y=0 everywhere via direct section data.
    // Simpler: stub getBlock.
    const solids = new Set()
    for (let x = -10; x < 20; x++) for (let z = -10; z < 10; z++) solids.add(`${x},0,${z}`)
    solids.add('5,1,0'); solids.add('5,2,0') // 2-high wall
    world.getBlock = (x, y, z) => {
      const solid = solids.has(`${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`)
      return { name: solid ? 'stone' : 'air', isAir: !solid, isSolid: solid, isLiquid: false }
    }
    const physics = new Physics({ world })
    physics.setPosition({ x: 0.5, y: 5, z: 0.5 }, -90, 0) // facing +x
    for (let i = 0; i < 60; i++) physics.tick()
    assert.ok(Math.abs(physics.position.y - 1) < 0.01, `landed at y=${physics.position.y}`)
    assert.strictEqual(physics.onGround, true)

    physics.controls.forward = true
    for (let i = 0; i < 40; i++) physics.tick()
    assert.ok(physics.position.x > 3, `walked to x=${physics.position.x}`)
    assert.ok(physics.position.x < 5, `wall blocked at x=${physics.position.x}`)

    physics.clearControls()
    physics.controls.jump = true
    let maxY = physics.position.y
    for (let i = 0; i < 20; i++) { physics.tick(); maxY = Math.max(maxY, physics.position.y) }
    assert.ok(maxY > 2.1, `jump reached y=${maxY}`)

    const look = yawPitchTo({ x: 0, y: 64, z: 0 }, { x: 10, y: 65.62, z: 0 })
    assert.ok(Math.abs(look.yaw - (-90)) < 0.01, `yaw east = ${look.yaw}`)
  })

  await test('Pathfinder: routes around a wall, jumps one block, rejects lava', () => {
    const registry = loadRegistry(767)
    const world = new World({ registry })
    const solids = new Set()
    for (let x = -5; x < 15; x++) for (let z = -5; z < 10; z++) solids.add(`${x},0,${z}`)
    for (let z = -5; z < 4; z++) { solids.add(`5,1,${z}`); solids.add(`5,2,${z}`) } // wall with gap at z>=4
    solids.add('2,1,0') // one-block step
    world.getBlock = (x, y, z) => {
      const key = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`
      if (key === '8,1,0') return { name: 'lava', isAir: false, isSolid: false, isLiquid: true }
      const solid = solids.has(key)
      return { name: solid ? 'stone' : 'air', isAir: !solid, isSolid: solid, isLiquid: false }
    }
    const pathfinder = new Pathfinder({ world })
    const result = pathfinder.findPath({ x: 0, y: 1, z: 0 }, { x: 10, y: 1, z: 0 })
    assert.strictEqual(result.complete, true)
    assert.ok(result.path.length > 10)
    assert.ok(result.path.some(node => node.z >= 4), 'path goes through the gap')
    assert.ok(!result.path.some(node => node.x === 8 && node.z === 0), 'path avoids lava cell')
    const last = result.path[result.path.length - 1]
    assert.deepStrictEqual(last, { x: 10, y: 1, z: 0 })
  })

  await test('Block breaking times and tool rules', () => {
    const { breakTicks, toolTypeFor } = require('../src/block-data')
    assert.strictEqual(toolTypeFor('oak_log'), 'axe')
    assert.strictEqual(toolTypeFor('stone'), 'pickaxe')
    assert.strictEqual(toolTypeFor('dirt'), 'shovel')
    // Oak log by hand: 2 hardness, 30 divisor -> 60 ticks (3s). Iron axe: 10 ticks.
    assert.strictEqual(breakTicks('oak_log', null), 60)
    assert.strictEqual(breakTicks('oak_log', 'iron_axe'), 10)
    // Stone needs pickaxe for drop; by hand much slower.
    assert.ok(breakTicks('stone', null) > breakTicks('stone', 'wooden_pickaxe'))
    assert.strictEqual(breakTicks('bedrock', 'netherite_pickaxe'), Infinity)
    assert.strictEqual(breakTicks('wheat', null), 1)
  })

  await test('Recipes: needs, grid fit, smelting table', () => {
    const { recipeFor, ingredientNeeds, fitsInventoryGrid, SMELTING } = require('../src/recipes')
    const pickaxe = recipeFor('stone_pickaxe')
    assert.strictEqual(fitsInventoryGrid(pickaxe), false)
    assert.strictEqual(fitsInventoryGrid(recipeFor('crafting_table')), true)
    assert.strictEqual(fitsInventoryGrid(recipeFor('stick')), true)
    const needs = ingredientNeeds(pickaxe)
    assert.strictEqual(needs.find(n => n.names.includes('cobblestone')).count, 3)
    assert.strictEqual(needs.find(n => n.names.includes('stick')).count, 2)
    assert.strictEqual(recipeFor('oak_planks').count, 4)
    assert.strictEqual(SMELTING.raw_iron.output, 'iron_ingot')
  })

  await test('Miner: vein grouping, value order, lava safety', () => {
    const { Miner } = require('../src/miner')
    const blocks = new Map()
    const set = (x, y, z, name) => blocks.set(`${x},${y},${z}`, { x, y, z, name, distance: Math.hypot(x, z) })
    set(2, 0, 0, 'iron_ore'); set(3, 0, 0, 'iron_ore'); set(3, 1, 0, 'iron_ore')
    set(5, 0, 0, 'coal_ore')
    set(2, 0, 3, 'diamond_ore'); set(2, 0, 4, 'lava')
    const client = {
      physics: { position: { x: 0, y: 0, z: 0 } },
      health: 20,
      world: {
        findBlocks: ({ names }) => [...blocks.values()].filter(b => names.includes(b.name)),
        getBlock: (x, y, z) => blocks.get(`${x},${y},${z}`) || { name: 'stone', isAir: false }
      }
    }
    const miner = new Miner({ client })
    const veins = miner.scanOres()
    assert.strictEqual(veins[0].ore, 'iron_ore') // 3 blocks beats 1 diamond by value
    assert.strictEqual(veins[0].blocks.length, 3)
    assert.strictEqual(miner.digSafety({ x: 2, y: 0, z: 3 }).safe, false) // lava next to diamond
    assert.strictEqual(miner.digSafety({ x: 2, y: 0, z: 0 }).safe, true)
  })

  await test('Env config: Railway variables, OpenRouter auto-enable, masking', () => {
    const { DEFAULTS, applyEnvOverrides, validateConfig, maskedSummary, deepMerge } = require('../src/config')
    const config = deepMerge(DEFAULTS, {})
    applyEnvOverrides(config, {
      MC_HOST: 'play.example.com', MC_PORT: '25566', MC_USERNAME: 'RailwayBot',
      MC_OWNER: 'Sam', MC_PROTOCOL: '767', AUTO_CONNECT: 'true',
      DASHBOARD_TOKEN: 'supersecret', OPENROUTER_API_KEY: 'sk-or-test123',
      OPENROUTER_MODEL: 'openai/gpt-4o-mini', PORT: '9999',
      RAILWAY_ENVIRONMENT: 'production', LOW_HEALTH: '8', AUTONOMY_ENABLED: 'false'
    })
    assert.strictEqual(config.server.host, 'play.example.com')
    assert.strictEqual(config.server.port, 25566)
    assert.strictEqual(config.bot.username, 'RailwayBot')
    assert.strictEqual(config.connection.autoConnect, true)
    assert.strictEqual(config.dashboard.port, 9999)
    assert.strictEqual(config.dashboard.host, '0.0.0.0')
    assert.strictEqual(config.update.autoApply, false) // Railway
    assert.strictEqual(config.ai.enabled, true) // key auto-enables
    assert.strictEqual(config.ai.provider, 'openrouter')
    assert.strictEqual(config.ai.model, 'openai/gpt-4o-mini')
    assert.strictEqual(config.survival.lowHealth, 8)
    const summary = JSON.stringify(maskedSummary(config))
    assert.ok(!summary.includes('supersecret'))
    assert.ok(!summary.includes('sk-or-test123'))
    assert.deepStrictEqual(validateConfig(config), [])
  })

  await test('AI advisor: mocked OpenRouter response parsed, key in header', async () => {
    const { AiAdvisor } = require('../src/ai')
    let seenAuth = null
    let seenBody = null
    const advisor = new AiAdvisor({
      config: { ai: { enabled: true, provider: 'openrouter', apiKey: 'sk-or-test', model: 'test/model', baseUrl: 'https://openrouter.ai/api/v1' } },
      fetchImpl: async (url, options) => {
        seenAuth = options.headers.Authorization
        seenBody = JSON.parse(options.body)
        return {
          ok: true,
          json: async () => ({ choices: [{ message: { content: '{"suggestion":"Mine iron next","reason":"Stone tools ready","task":"mine_iron"}' } }] })
        }
      }
    })
    const advice = await advisor.advise({ situation: { health: 20 }, objective: 'Survive' })
    assert.strictEqual(seenAuth, 'Bearer sk-or-test')
    assert.strictEqual(seenBody.model, 'test/model')
    assert.strictEqual(advice.task, 'mine_iron')
    assert.strictEqual(advisor.status().apiKeySet, true)
    assert.ok(!JSON.stringify(advisor.status()).includes('sk-or-test'))
  })

  await test('Combat assess: fight zombie, flee creeper/low health/no weapon', () => {
    const { Combat } = require('../src/combat')
    const client = {
      health: 20,
      physics: { position: { x: 0, y: 0, z: 0 }, controls: {} },
      inventory: {
        slots: [{ name: 'iron_sword' }],
        equipment: () => ({ helmet: { name: 'iron_helmet' } })
      },
      world: { nearestEntities: () => [] }
    }
    const combat = new Combat({ client, config: { survival: { retreatHealth: 8 } } })
    assert.strictEqual(combat.assess([{ name: 'zombie', distance: 5 }]).action, 'fight')
    assert.strictEqual(combat.assess([{ name: 'creeper', distance: 3 }]).action, 'flee')
    assert.strictEqual(combat.assess([{ name: 'warden', distance: 20 }]).action, 'flee')
    client.health = 6
    assert.strictEqual(combat.assess([{ name: 'zombie', distance: 5 }]).action, 'flee')
    client.health = 20
    client.inventory.slots = []
    assert.strictEqual(combat.assess([{ name: 'zombie', distance: 5 }]).action, 'flee')
    assert.strictEqual(combat.assess([]).action, 'none')
  })

  await test('World memory: explored/danger/resources/report', () => {
    const { WorldMemory } = require('../src/world-memory')
    const fs = require('fs')
    const os = require('os')
    const path = require('path')
    const file = path.join(os.tmpdir(), `world-memory-test-${Date.now()}.json`)
    const wm = new WorldMemory(file)
    wm.recordPosition({ x: 10, y: 64, z: 10 })
    wm.recordPosition({ x: 40, y: 64, z: 10 })
    wm.recordResource({ x: 12, y: 60, z: 12 }, 'iron_ore')
    wm.recordDanger({ x: 10, y: 64, z: 10 }, 'creeper close')
    wm.setPlace('base', { x: 10, y: 64, z: 10 })
    assert.strictEqual(wm.summary().exploredChunks, 2)
    assert.strictEqual(wm.nearestResource({ x: 0, y: 64, z: 0 }, 'iron_ore').x, 12)
    assert.strictEqual(wm.isDangerous({ x: 11, y: 64, z: 11 }), true)
    const reloaded = new WorldMemory(file)
    assert.strictEqual(reloaded.data.places.base.x, 10)
    assert.ok(wm.report({ data: { outcomes: { mine_iron: { success: 3, failure: 1 } } } })
      .includes('75% success'))
    fs.unlinkSync(file)
  })

  await test('Autonomy cycle: runs plan tasks, AI suggestion added safely', async () => {
    const { Autonomy } = require('../src/autonomy')
    const { TaskScheduler } = require('../src/task-scheduler')
    const scheduler = new TaskScheduler({})
    const ran = []
    scheduler.register('gather_wood', async () => { ran.push('wood'); return {} })
    scheduler.register('mine_iron', async () => { ran.push('iron'); return {} })
    const autonomy = new Autonomy({
      config: { autonomy: { intervalSeconds: 5, maxTasksPerRun: 5 } },
      logger: null,
      safety: { canAct: () => true, status: () => ({}) },
      scheduler,
      ai: { enabled: true, advise: async () => ({ suggestion: 'Mine iron', task: 'mine_iron' }) },
      getSituation: () => ({ connected: true }),
      getPlan: () => ({ objective: 'Collect wood', tasks: [{ type: 'gather_wood', title: 'Wood', timeoutSeconds: 60 }] }),
      getClient: () => ({ state: 'play', spawned: true, combat: { guardEnabled: true, setGuard() {} } }),
      memory: { data: { objective: 'Survive' } }
    })
    // AI advice is parallel: requested cycle 1, applied cycle 2.
    await autonomy.cycle()
    await new Promise(r => setTimeout(r, 20))
    const result = await autonomy.cycle()
    assert.deepStrictEqual(ran, ['wood', 'wood', 'iron'])
    assert.strictEqual(result.results.length, 2)
  })

  await test('Protocol 763 (1.20.1): registry + old slot format', async () => {
    const { loadRegistry } = require('../src/registry')
    const registry = loadRegistry(763)
    assert.strictEqual(registry.blockName(9), 'grass_block')
    assert.strictEqual(registry.blockName(79), 'bedrock')
    const { readSlot } = require('../src/inventory')
    const { PacketReader2, build } = require('../src/protocol/reader')
    // present=true, itemId=1 (stone), count=5, no NBT
    const payload = Buffer.concat([build.bool(true), build.varint(1), build.i8(5), Buffer.from([0])])
    const item = readSlot(new PacketReader2(payload), payload, registry, 763)
    assert.strictEqual(item.name, 'stone')
    assert.strictEqual(item.count, 5)
    const empty = Buffer.from([0])
    assert.strictEqual(readSlot(new PacketReader2(empty), empty, registry, 763), null)
  })

  console.log(`\n${passed} tests passed${process.exitCode ? ' (with failures above)' : ''}`)
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
