'use strict'
const { build } = require('./protocol/reader')
const { breakTicks, toolTypeFor, parseTool } = require('./block-data')

/**
 * Direct game actions: dig, place, equip, eat, attack, pick up drops.
 * Each action verifies its result from world/inventory state where possible
 * instead of assuming the server accepted it.
 */

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const FACES = [
  { name: 'bottom', dx: 0, dy: -1, dz: 0 },
  { name: 'top', dx: 0, dy: 1, dz: 0 },
  { name: 'north', dx: 0, dy: 0, dz: -1 },
  { name: 'south', dx: 0, dy: 0, dz: 1 },
  { name: 'west', dx: -1, dy: 0, dz: 0 },
  { name: 'east', dx: 1, dy: 0, dz: 0 }
]

class Actions {
  constructor ({ client, logger = null }) {
    this.client = client
    this.logger = logger
    this.sequence = 0
  }

  nextSequence () { this.sequence += 1; return this.sequence }

  eyePosition () {
    const p = this.client.physics.position
    return { x: p.x, y: p.y + 1.62, z: p.z }
  }

  distanceToBlock (block) {
    const eye = this.eyePosition()
    return Math.hypot(block.x + 0.5 - eye.x, block.y + 0.5 - eye.y, block.z + 0.5 - eye.z)
  }

  swingArm () {
    const S = this.client.version.play.server
    this.client.sendPacket(S.armAnimation, build.varint(0))
  }

  /** Select a hotbar slot (0-8). */
  selectHotbar (slot) {
    const S = this.client.version.play.server
    this.client.sendPacket(S.heldItemSlot, build.i16(slot))
    this.client.inventory.heldSlot = slot
  }

  writeSlot (item) {
    if (this.client.protocolVersion < 766) {
      if (!item) return build.bool(false)
      return Buffer.concat([
        build.bool(true), build.varint(item.itemId),
        build.i8(item.count), Buffer.from([0]) // no NBT
      ])
    }
    if (!item) return build.varint(0)
    return Buffer.concat([
      build.varint(item.count), build.varint(item.itemId),
      build.varint(0), build.varint(0)
    ])
  }

  /**
   * Move an item from main inventory into the hotbar with window clicks
   * (pickup, place, put back). Returns the hotbar slot index or null.
   */
  async moveToHotbar (inventoryIndex) {
    const client = this.client
    const S = client.version.play.server
    if (client.protocolVersion >= 774) {
      this.logger?.warn('actions', 'Window-click item moving is only verified on protocol 767 so far')
      return null
    }
    const inventory = client.inventory
    // Find an empty hotbar slot, else use slot 0 (swap through cursor).
    let hotbarIndex = -1
    for (let i = 36; i <= 44; i++) if (!inventory.slots[i]) { hotbarIndex = i; break }
    if (hotbarIndex === -1) hotbarIndex = 36

    const click = slot => {
      client.sendPacket(S.windowClick, Buffer.concat([
        build.i8(0), // window id (signed byte on protocol 767)
        build.varint(inventory.stateId),
        build.i16(slot),
        build.i8(0), // left button
        build.varint(0), // mode: pickup/place
        build.varint(0), // changed slots (server recomputes)
        this.writeSlot(inventory.carried)
      ]))
    }
    click(inventoryIndex) // pick up
    await sleep(150)
    click(hotbarIndex) // place (swaps if occupied)
    await sleep(150)
    if (inventory.carried) { // put the swapped item back
      click(inventoryIndex)
      await sleep(150)
    }
    return hotbarIndex - 36
  }

  /**
   * Equip an item by name (or predicate). Searches hotbar first, then main
   * inventory. Returns the held item or null.
   */
  async equip (nameOrPredicate) {
    const inventory = this.client.inventory
    const matches = typeof nameOrPredicate === 'function'
      ? nameOrPredicate
      : item => item && item.name === nameOrPredicate.replace(/^minecraft:/, '')
    for (let slot = 0; slot < 9; slot++) {
      const item = inventory.slots[36 + slot]
      if (item && matches(item)) {
        this.selectHotbar(slot)
        await sleep(100)
        return inventory.heldItem()
      }
    }
    for (let index = 9; index <= 35; index++) {
      const item = inventory.slots[index]
      if (item && matches(item)) {
        const slot = await this.moveToHotbar(index)
        if (slot == null) return null
        this.selectHotbar(slot)
        await sleep(100)
        return inventory.heldItem()
      }
    }
    return null
  }

  /** Equip the best tool for a block type, if the bot has one. */
  async equipBestToolFor (blockName) {
    const type = toolTypeFor(blockName)
    if (!type) return this.client.inventory.heldItem()
    let best = null
    for (const item of this.client.inventory.slots) {
      if (!item) continue
      const tool = parseTool(item.name)
      if (tool && tool.type === type && (!best || tool.speed > best.speed)) {
        best = { ...tool, name: item.name }
      }
    }
    if (!best) return null
    return this.equip(best.name)
  }

  faceToward (block) {
    // Face index pointing from the bot toward the block (for dig packets).
    const p = this.client.physics.position
    const dx = block.x + 0.5 - p.x
    const dy = block.y + 0.5 - (p.y + 1.62)
    const dz = block.z + 0.5 - p.z
    const abs = [Math.abs(dx), Math.abs(dy), Math.abs(dz)]
    if (abs[1] >= abs[0] && abs[1] >= abs[2]) return dy > 0 ? 0 : 1
    if (abs[0] >= abs[2]) return dx > 0 ? 4 : 5
    return dz > 0 ? 2 : 3
  }

  /**
   * Break a block. Must already be within reach (~4.5 blocks).
   * Resolves true when the world confirms the block is gone.
   */
  async digBlock (block, { timeoutMs = 30000 } = {}) {
    const client = this.client
    const S = client.version.play.server
    const current = client.world.getBlock(block.x, block.y, block.z)
    if (!current || current.isAir) return true
    if (this.distanceToBlock(block) > 5) {
      throw new Error(`Block ${current.name} is out of reach (${this.distanceToBlock(block).toFixed(1)}m)`)
    }
    await this.equipBestToolFor(current.name)
    const held = client.inventory.heldItem()
    const ticks = breakTicks(current.name, held?.name)
    if (!Number.isFinite(ticks)) throw new Error(`${current.name} is unbreakable`)

    client.physics.lookAt({ x: block.x + 0.5, y: block.y + 0.5, z: block.z + 0.5 })
    const face = this.faceToward(block)
    const location = build.position(block.x, block.y, block.z)
    client.sendPacket(S.blockDig, Buffer.concat([
      build.varint(0), location, build.i8(face), build.varint(this.nextSequence())
    ]))
    const startedAt = Date.now()
    const breakMs = ticks * 50
    while (Date.now() - startedAt < breakMs) {
      this.swingArm()
      await sleep(Math.min(250, Math.max(0, breakMs - (Date.now() - startedAt))))
      const now = client.world.getBlock(block.x, block.y, block.z)
      if (!now || now.isAir) return true // instant-break blocks
    }
    client.sendPacket(S.blockDig, Buffer.concat([
      build.varint(2), location, build.i8(face), build.varint(this.nextSequence())
    ]))
    const deadline = Date.now() + Math.min(timeoutMs, 3000)
    while (Date.now() < deadline) {
      const now = client.world.getBlock(block.x, block.y, block.z)
      if (!now || now.isAir) {
        this.logger?.info('actions', `Broke ${current.name} at ${block.x},${block.y},${block.z}`)
        return true
      }
      await sleep(100)
    }
    // One retry: servers sometimes reject a finish sent a tick early.
    client.sendPacket(S.blockDig, Buffer.concat([
      build.varint(0), location, build.i8(face), build.varint(this.nextSequence())
    ]))
    await sleep(breakMs + 200)
    client.sendPacket(S.blockDig, Buffer.concat([
      build.varint(2), location, build.i8(face), build.varint(this.nextSequence())
    ]))
    await sleep(500)
    const final = client.world.getBlock(block.x, block.y, block.z)
    return Boolean(!final || final.isAir)
  }

  /**
   * Place the held block item at a target position by clicking an adjacent
   * solid block face. Resolves true when the world confirms placement.
   */
  async placeBlock (target, itemName = null) {
    const client = this.client
    const S = client.version.play.server
    const existing = client.world.getBlock(target.x, target.y, target.z)
    if (existing && !existing.isAir && !existing.isLiquid) {
      const aliases = { wheat_seeds: 'wheat', beetroot_seeds: 'beetroots', carrot: 'carrots', potato: 'potatoes' }
      return itemName ? existing.name === (aliases[itemName] || itemName) : true
    }
    if (itemName) {
      const equipped = await this.equip(itemName)
      if (!equipped) return false
    }
    // Find a solid neighbour to click.
    let clicked = null
    for (let face = 0; face < FACES.length; face++) {
      const f = FACES[face]
      const neighbour = {
        x: target.x - f.dx, y: target.y - f.dy, z: target.z - f.dz
      }
      const block = client.world.getBlock(neighbour.x, neighbour.y, neighbour.z)
      if (block && block.isSolid) { clicked = { neighbour, face }; break }
    }
    if (!clicked) throw new Error('No solid block next to the target to place against')
    if (this.distanceToBlock(clicked.neighbour) > 5) {
      throw new Error('Placement target is out of reach')
    }
    client.physics.lookAt({
      x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5
    })
    const parts = [
      build.varint(0), // main hand
      build.position(clicked.neighbour.x, clicked.neighbour.y, clicked.neighbour.z),
      build.varint(clicked.face),
      build.f32(0.5), build.f32(0.5), build.f32(0.5),
      build.bool(false)
    ]
    if (client.protocolVersion >= 774) parts.push(build.bool(false)) // world border hit
    parts.push(build.varint(this.nextSequence()))
    client.sendPacket(S.blockPlace, Buffer.concat(parts))
    this.swingArm()
    await sleep(400)
    const placed = client.world.getBlock(target.x, target.y, target.z)
    const aliases = {
      wheat_seeds: 'wheat', beetroot_seeds: 'beetroots',
      carrot: 'carrots', potato: 'potatoes', torch: 'torch'
    }
    const expected = aliases[itemName] || itemName
    return Boolean(placed && !placed.isAir && (!itemName || placed.name === expected))
  }

  /** Attack an entity once. */
  attackEntity (entityId) {
    const S = this.client.version.play.server
    const entity = this.client.world.entities.get(entityId)
    if (entity) {
      this.client.physics.lookAt({
        x: entity.position.x, y: entity.position.y + 0.8, z: entity.position.z
      })
    }
    this.client.sendPacket(S.useEntity, Buffer.concat([
      build.varint(entityId),
      build.varint(1), // attack
      build.bool(false) // sneaking
    ]))
    this.swingArm()
  }

  /** Eat the best food in inventory. Returns the food name or null. */
  async eat () {
    const client = this.client
    const registry = client.registry
    let best = null
    for (const item of client.inventory.slots) {
      if (!item || !item.name) continue
      const nutrition = registry?.itemInfo?.[item.name]?.food
      if (nutrition != null && (!best || nutrition > best.nutrition)) {
        best = { name: item.name, nutrition }
      }
    }
    if (!best) return null
    const equipped = await this.equip(best.name)
    if (!equipped) return null
    const foodBefore = client.food
    const S = client.version.play.server
    client.physics.pitch = 0
    client.sendPacket(S.useItem, client.protocolVersion < 766
      ? Buffer.concat([build.varint(0), build.varint(this.nextSequence())])
      : Buffer.concat([
        build.varint(0),
        build.varint(this.nextSequence()),
        build.f32(client.physics.yaw), build.f32(client.physics.pitch)
      ]))
    await sleep(1800) // eating takes 1.6s
    this.logger?.info('actions',
      `Ate ${best.name} (food ${foodBefore} -> ${client.food})`)
    return best.name
  }

  /**
   * Walk over nearby dropped items to pick them up.
   * Returns how many item entities disappeared near the bot.
   */
  async collectDrops ({ radius = 8, timeoutMs = 15000 } = {}) {
    const client = this.client
    const deadline = Date.now() + timeoutMs
    let collected = 0
    while (Date.now() < deadline) {
      const drops = client.world.nearestEntities(client.physics.position, {
        maxDistance: radius,
        filter: entity => entity.name === 'item'
      })
      if (drops.length === 0) break
      const drop = drops[0]
      const before = client.world.entities.size
      const dropDistance = Math.hypot(
        drop.position.x - client.physics.position.x,
        drop.position.z - client.physics.position.z)
      if (dropDistance > 1.4) {
        // Skip drops with no reachable path (side pockets, behind walls)
        // instead of burning the whole timeout on partial paths.
        const probe = client.pathfinder.findPath(client.physics.position,
          { x: drop.position.x, y: client.physics.position.y, z: drop.position.z },
          { maxNodes: 2000, timeoutMs: 500, goalRadius: 1 })
        if (!probe.complete) break
        try {
          await client.goto(
            { x: drop.position.x, y: client.physics.position.y, z: drop.position.z },
            { radius: 1.2, timeoutMs: 8000 })
        } catch { break }
      }
      await sleep(400)
      if (!client.world.entities.has(drop.id)) collected += 1
      if (client.world.entities.size >= before && drops.length === 1) break
    }
    return collected
  }
}

module.exports = { Actions, sleep, FACES }
