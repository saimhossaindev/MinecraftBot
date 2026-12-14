'use strict'

/**
 * Building & base (Phase 11): hut blueprint, perimeter wall, chest storage,
 * farm plot, and base lighting. All placement goes through the verified
 * actions.placeBlock path and counts what actually got placed.
 */

const { build } = require('./protocol/reader')
const { sleep } = require('./actions')

const MATERIALS = ['cobblestone', 'stone', 'dirt', 'oak_planks', 'spruce_planks',
  'birch_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks',
  'mangrove_planks', 'cherry_planks', 'bamboo_planks', 'netherrack', 'sandstone']

class Builder {
  constructor ({ client, logger = null }) {
    this.client = client
    this.logger = logger
    this.busy = false
    this.currentJob = null
  }

  status () { return { busy: this.busy, job: this.currentJob } }

  material (needed) {
    return MATERIALS.find(name => this.client.inventory.countOf(name) >= needed) || null
  }

  async placeCells (cells, material) {
    let placed = 0
    for (const cell of cells) {
      const existing = this.client.world.getBlock(cell.x, cell.y, cell.z)
      if (existing && existing.isSolid) { placed += 1; continue }
      try {
        if (await this.client.actions.placeBlock(cell, material)) placed += 1
      } catch { /* unreachable cell; keep building */ }
    }
    return placed
  }

  /** 5x5 hut: walls 3 high, roof, door gap, torch + chest inside. */
  async buildHut () {
    if (this.busy) throw new Error(`Builder busy: ${this.currentJob}`)
    this.busy = true
    this.currentJob = 'hut'
    try {
      const client = this.client
      const position = client.physics.position
      const cx = Math.floor(position.x)
      const cy = Math.floor(position.y)
      const cz = Math.floor(position.z)
      const cells = []
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const edge = Math.abs(dx) === 2 || Math.abs(dz) === 2
          if (edge) {
            for (let dy = 0; dy <= 2; dy++) {
              if (dx === 0 && dz === 2 && dy <= 1) continue // door gap
              cells.push({ x: cx + dx, y: cy + dy, z: cz + dz })
            }
          }
          cells.push({ x: cx + dx, y: cy + 3, z: cz + dz }) // roof
        }
      }
      const material = this.material(Math.min(cells.length, 40))
      if (!material) {
        throw new Error(`Need building blocks (cobblestone/dirt/planks); have ${MATERIALS.map(m => `${m}:${client.inventory.countOf(m)}`).join(' ')}`)
      }
      const placed = await this.placeCells(cells, material)
      // Torch + chest inside if available.
      if (client.inventory.countOf('torch') > 0) {
        await client.actions.placeBlock({ x: cx + 1, y: cy, z: cz + 1 }, 'torch').catch(() => null)
      }
      if (client.inventory.countOf('chest') === 0) {
        await client.crafter.craft('chest', 1).catch(() => null)
      }
      let chestPlaced = false
      if (client.inventory.countOf('chest') > 0) {
        for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [0, -1], [-1, 0]]) {
          chestPlaced = await client.actions.placeBlock(
            { x: cx + dx, y: cy, z: cz + dz }, 'chest').catch(() => false)
          if (chestPlaced) break
        }
      }
      this.logger?.info('builder', `Hut built at ${cx},${cy},${cz}: ${placed}/${cells.length} blocks`)
      return { built: 'hut', blocksPlaced: placed, total: cells.length, chestPlaced, position: { x: cx, y: cy, z: cz } }
    } finally {
      this.busy = false
      this.currentJob = null
    }
  }

  /** Perimeter wall ring radius 4, 2 high, with a gate gap. */
  async buildWall () {
    if (this.busy) throw new Error(`Builder busy: ${this.currentJob}`)
    this.busy = true
    this.currentJob = 'wall'
    try {
      const position = this.client.physics.position
      const cx = Math.floor(position.x)
      const cy = Math.floor(position.y)
      const cz = Math.floor(position.z)
      const cells = []
      for (let dx = -4; dx <= 4; dx++) {
        for (let dz = -4; dz <= 4; dz++) {
          if (Math.abs(dx) !== 4 && Math.abs(dz) !== 4) continue
          if (dx === 0 && dz === 4) continue // gate
          cells.push({ x: cx + dx, y: cy, z: cz + dz })
          cells.push({ x: cx + dx, y: cy + 1, z: cz + dz })
        }
      }
      const material = this.material(20)
      if (!material) throw new Error('Need at least 20 building blocks for a wall')
      // Walk the ring in quarters so every cell is in reach.
      let placed = 0
      for (const [ox, oz] of [[-3, -3], [3, -3], [3, 3], [-3, 3], [0, 0]]) {
        await this.client.goto(
          { x: cx + ox + 0.5, y: cy, z: cz + oz + 0.5 },
          { radius: 1, timeoutMs: 15000 }).catch(() => null)
        placed += await this.placeCells(
          cells.filter(cell => {
            const existing = this.client.world.getBlock(cell.x, cell.y, cell.z)
            return !(existing && existing.isSolid)
          }), material)
      }
      const solid = cells.filter(cell => this.client.world.getBlock(cell.x, cell.y, cell.z)?.isSolid).length
      this.logger?.info('builder', `Wall built: ${solid}/${cells.length} blocks`)
      return { built: 'wall', blocksPlaced: solid, total: cells.length, position: { x: cx, y: cy, z: cz } }
    } finally {
      this.busy = false
      this.currentJob = null
    }
  }

  /** Place torches in a ring around the current position (base lighting). */
  async lightBase () {
    const position = this.client.physics.position
    const cx = Math.floor(position.x)
    const cy = Math.floor(position.y)
    const cz = Math.floor(position.z)
    let placed = 0
    for (const [dx, dz] of [[3, 0], [-3, 0], [0, 3], [0, -3], [3, 3], [-3, -3]]) {
      if (this.client.inventory.countOf('torch') === 0) break
      const ok = await this.client.actions.placeBlock(
        { x: cx + dx, y: cy, z: cz + dz }, 'torch').catch(() => false)
      if (ok) placed += 1
    }
    return { torchesPlaced: placed }
  }

  /** 5x5 farm: till dirt/grass with a hoe, plant seeds. */
  async buildFarm () {
    if (this.busy) throw new Error(`Builder busy: ${this.currentJob}`)
    this.busy = true
    this.currentJob = 'farm'
    try {
      const client = this.client
      const hoes = ['netherite_hoe', 'diamond_hoe', 'iron_hoe', 'stone_hoe', 'wooden_hoe']
      const hoe = hoes.find(name => client.inventory.countOf(name) > 0)
      if (!hoe) throw new Error('Need a hoe to till a farm')
      const seeds = ['wheat_seeds', 'beetroot_seeds', 'carrot', 'potato']
        .find(name => client.inventory.countOf(name) > 0)
      if (!seeds) throw new Error('Need seeds (wheat_seeds/carrot/potato) to plant')
      const position = client.physics.position
      const cx = Math.floor(position.x)
      const cy = Math.floor(position.y)
      const cz = Math.floor(position.z)
      let tilled = 0
      let planted = 0
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          if (dx === 0 && dz === 0) continue
          const ground = { x: cx + dx, y: cy - 1, z: cz + dz }
          const block = client.world.getBlock(ground.x, ground.y, ground.z)
          if (!block || !['dirt', 'grass_block', 'farmland'].includes(block.name)) continue
          if (block.name !== 'farmland') {
            await client.actions.equip(hoe)
            client.physics.lookAt({ x: ground.x + 0.5, y: ground.y + 0.5, z: ground.z + 0.5 })
            const S = client.version.play.server
            const parts = [
              build.varint(0),
              build.position(ground.x, ground.y, ground.z),
              build.varint(1),
              build.f32(0.5), build.f32(1), build.f32(0.5),
              build.bool(false)
            ]
            if (client.protocolVersion >= 774) parts.push(build.bool(false))
            parts.push(build.varint(client.actions.nextSequence()))
            client.sendPacket(S.blockPlace, Buffer.concat(parts))
            await sleep(250)
            if (client.world.getBlock(ground.x, ground.y, ground.z)?.name === 'farmland') tilled += 1
          } else {
            tilled += 1
          }
          if (client.inventory.countOf(seeds) > 0 &&
            client.world.getBlock(ground.x, ground.y, ground.z)?.name === 'farmland') {
            const ok = await client.actions.placeBlock(
              { x: ground.x, y: cy, z: ground.z }, seeds).catch(() => false)
            if (ok) planted += 1
          }
        }
      }
      this.logger?.info('builder', `Farm: tilled ${tilled}, planted ${planted} ${seeds}`)
      return { built: 'farm', tilled, planted, seeds }
    } finally {
      this.busy = false
      this.currentJob = null
    }
  }

  /** Deposit valuables (not tools/food/torches) into a nearby chest. */
  async depositValuables () {
    const client = this.client
    let chest = client.world.findBlocks({
      names: ['chest'], center: client.physics.position, radius: 12, limit: 1
    })[0]
    if (!chest) {
      if (client.inventory.countOf('chest') === 0) {
        await client.crafter.craft('chest', 1).catch(() => null)
      }
      if (client.inventory.countOf('chest') === 0) throw new Error('No chest nearby and none to place')
      const position = client.physics.position
      let placedChest = null
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [0, 2], [-2, 0], [0, -2]]) {
        const target = {
          x: Math.floor(position.x) + dx, y: Math.floor(position.y), z: Math.floor(position.z) + dz
        }
        const existing = client.world.getBlock(target.x, target.y, target.z)
        if (existing && existing.isSolid) continue
        const ok = await client.actions.placeBlock(target, 'chest').catch(() => false)
        if (ok && client.world.getBlock(target.x, target.y, target.z)?.name === 'chest') {
          placedChest = target
          break
        }
      }
      if (!placedChest) throw new Error('Could not place a chest nearby')
      chest = { ...placedChest, name: 'chest' }
    }
    await client.collector.gotoBlockReach(chest).catch(() => null)
    const open = await client.crafter.interactBlock(chest)
    const keep = name => /(_sword|_pickaxe|_axe|_shovel|_hoe|helmet|chestplate|leggings|boots)$/.test(name) ||
      ['torch', 'bread', 'cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'apple', 'shield', 'wheat_seeds', 'beetroot_seeds', 'carrot', 'potato'].includes(name)
    let deposited = 0
    const items = open.slots || []
    for (let playerIndex = 9; playerIndex <= 44; playerIndex++) {
      const slot = playerIndex + 18 // chest window offset
      const item = items[slot]
      if (!item?.name || keep(item.name)) continue
      await client.crafter.clickAndWait(open.windowId, slot, { mode: 1 }) // shift-click
      deposited += item.count || 1
    }
    await client.crafter.closeWindow({ kind: 'chest', windowId: open.windowId })
    this.logger?.info('builder', `Deposited ${deposited} items into chest`)
    return { deposited, chest: { x: chest.x, y: chest.y, z: chest.z } }
  }
}

module.exports = { Builder }
