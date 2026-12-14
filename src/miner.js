'use strict'
const { sleep } = require('./actions')

/**
 * Autonomous mining: ore scanning, vein mining, staircase descent,
 * strip mining, torch placement, lava/falling-block safety, return home.
 *
 * Safety rules enforced before every dig:
 *  - never dig a block touching lava
 *  - never dig the block under your own feet next to lava
 *  - stop when health is low, eat when hungry if food is available
 *  - warn/stop on gravel or sand above the dig target (falling blocks)
 */

const ORE_VALUES = {
  diamond_ore: 100, deepslate_diamond_ore: 100,
  emerald_ore: 90, deepslate_emerald_ore: 90,
  ancient_debris: 95,
  gold_ore: 60, deepslate_gold_ore: 60, nether_gold_ore: 40,
  iron_ore: 50, deepslate_iron_ore: 50,
  lapis_ore: 45, deepslate_lapis_ore: 45,
  redstone_ore: 40, deepslate_redstone_ore: 40,
  copper_ore: 30, deepslate_copper_ore: 30,
  coal_ore: 20, deepslate_coal_ore: 20, nether_quartz_ore: 25
}
const ORE_NAMES = Object.keys(ORE_VALUES)

/** Best Y level to strip-mine for each resource (1.21 ore distribution). */
const BEST_Y = {
  diamond: -58, emerald: 232, gold: -16, iron: 16,
  coal: 48, copper: 48, lapis: 0, redstone: -58
}

const DROP_FOR_ORE = {
  coal_ore: 'coal', deepslate_coal_ore: 'coal',
  iron_ore: 'raw_iron', deepslate_iron_ore: 'raw_iron',
  gold_ore: 'raw_gold', deepslate_gold_ore: 'raw_gold',
  copper_ore: 'raw_copper', deepslate_copper_ore: 'raw_copper',
  diamond_ore: 'diamond', deepslate_diamond_ore: 'diamond',
  emerald_ore: 'emerald', deepslate_emerald_ore: 'emerald',
  lapis_ore: 'lapis_lazuli', deepslate_lapis_ore: 'lapis_lazuli',
  redstone_ore: 'redstone', deepslate_redstone_ore: 'redstone',
  nether_gold_ore: 'gold_nugget', nether_quartz_ore: 'quartz',
  ancient_debris: 'ancient_debris'
}

class Miner {
  constructor ({ client, logger = null }) {
    this.client = client
    this.logger = logger
    this.busy = false
    this.currentJob = null
    this.home = null
  }

  status () {
    return { busy: this.busy, job: this.currentJob, home: this.home }
  }

  setHome (position) {
    this.home = position
      ? { x: position.x, y: position.y, z: position.z }
      : { ...this.client.physics.position }
    return this.home
  }

  /** Scan loaded chunks for ores, grouped into veins, best first. */
  scanOres ({ radius = 32, yRadius = 24 } = {}) {
    const found = this.client.world.findBlocks({
      names: ORE_NAMES, center: this.client.physics.position,
      radius, yRadius, limit: 500
    })
    const byKey = new Map(found.map(block => [`${block.x},${block.y},${block.z}`, block]))
    const veins = []
    const visited = new Set()
    for (const block of found) {
      const key = `${block.x},${block.y},${block.z}`
      if (visited.has(key)) continue
      // Flood-fill connected ore of the same type.
      const vein = []
      const queue = [block]
      visited.add(key)
      while (queue.length) {
        const current = queue.pop()
        vein.push(current)
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const neighbourKey = `${current.x + dx},${current.y + dy},${current.z + dz}`
          const neighbour = byKey.get(neighbourKey)
          if (neighbour && neighbour.name === block.name && !visited.has(neighbourKey)) {
            visited.add(neighbourKey)
            queue.push(neighbour)
          }
        }
      }
      const nearest = Math.min(...vein.map(b => b.distance ?? 0))
      veins.push({
        ore: block.name,
        drop: DROP_FOR_ORE[block.name],
        blocks: vein,
        value: (ORE_VALUES[block.name] || 10) * vein.length,
        nearestDistance: nearest
      })
    }
    veins.sort((a, b) => (b.value - a.value) || (a.nearestDistance - b.nearestDistance))
    return veins
  }

  /** Is it safe to dig this block? Returns {safe, reason}. */
  digSafety (block) {
    const world = this.client.world
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const neighbour = world.getBlock(block.x + dx, block.y + dy, block.z + dz)
      if (neighbour && neighbour.name === 'lava') {
        return { safe: false, reason: 'lava next to target block' }
      }
    }
    const above = world.getBlock(block.x, block.y + 1, block.z)
    if (above && ['sand', 'red_sand', 'gravel'].includes(above.name)) {
      return { safe: false, reason: `falling block (${above.name}) above target` }
    }
    if (this.client.health != null && this.client.health <= 6) {
      return { safe: false, reason: `health too low (${this.client.health})` }
    }
    return { safe: true }
  }

  async ensureFed () {
    if (this.client.food != null && this.client.food <= 8) {
      await this.client.actions.eat().catch(() => null)
    }
  }

  /** Mine one whole vein. Returns blocks mined. */
  async mineVein (vein) {
    const client = this.client
    let mined = 0
    // Work through the vein; new blocks may be revealed as we dig.
    const queue = [...vein.blocks]
    const seen = new Set(queue.map(b => `${b.x},${b.y},${b.z}`))
    while (queue.length) {
      queue.sort((a, b) =>
        client.actions.distanceToBlock(a) - client.actions.distanceToBlock(b))
      const target = queue.shift()
      const block = client.world.getBlock(target.x, target.y, target.z)
      if (!block || block.isAir || block.name !== vein.ore) continue
      const safety = this.digSafety(target)
      if (!safety.safe) {
        this.logger?.warn('miner', `Skipping ${vein.ore} at ${target.x},${target.y},${target.z}: ${safety.reason}`)
        continue
      }
      if (client.actions.distanceToBlock(target) > 4.5) {
        const reached = await client.collector.gotoBlockReach(target)
        if (!reached) continue
      }
      const ok = await client.actions.digBlock(target)
      if (ok) {
        mined += 1
        // Reveal check: connected ore of same type around the hole.
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const pos = { x: target.x + dx, y: target.y + dy, z: target.z + dz }
          const key = `${pos.x},${pos.y},${pos.z}`
          if (seen.has(key)) continue
          const neighbour = client.world.getBlock(pos.x, pos.y, pos.z)
          if (neighbour && neighbour.name === vein.ore) {
            seen.add(key)
            queue.push(pos)
          }
        }
      }
    }
    await sleep(500)
    await client.actions.collectDrops({ radius: 10, timeoutMs: 12000 })
    // Second pass for drops that fell behind/around the vein.
    const remaining = client.world.nearestEntities(client.physics.position, {
      maxDistance: 10, filter: entity => entity.name === 'item'
    })
    if (remaining.length) {
      await client.actions.collectDrops({ radius: 10, timeoutMs: 8000 })
    }
    return mined
  }

  /**
   * Mine for a resource ('iron', 'coal', 'diamond', ...) until `count`
   * more drops are in inventory, using visible veins first.
   */
  async mineFor (resource, count = 8, { searchRadius = 32 } = {}) {
    if (this.busy) throw new Error(`Already busy: ${this.currentJob}`)
    this.busy = true
    this.currentJob = `mine ${resource}`
    const client = this.client
    if (!this.home) this.setHome()
    try {
      await this.ensureFed()
      const oreNames = ORE_NAMES.filter(name =>
        name.includes(resource) || DROP_FOR_ORE[name] === resource)
      const dropNames = [...new Set(oreNames.map(name => DROP_FOR_ORE[name]))]
      const countDrops = () => dropNames.reduce(
        (sum, name) => sum + client.inventory.countOf(name), 0)
      const startCount = countDrops()
      let veinsMined = 0
      while (countDrops() - startCount < count) {
        const veins = this.scanOres({ radius: searchRadius })
          .filter(vein => oreNames.includes(vein.ore))
        if (veins.length === 0) {
          return {
            resource, collected: countDrops() - startCount, veinsMined,
            reason: `No ${resource} ore visible within ${searchRadius} blocks (best Y for ${resource}: ${BEST_Y[resource] ?? 'unknown'})`
          }
        }
        const mined = await this.mineVein(veins[0])
        veinsMined += 1
        if (mined === 0) {
          return {
            resource, collected: countDrops() - startCount, veinsMined,
            reason: 'Visible vein could not be mined safely'
          }
        }
        await this.ensureFed()
      }
      const collected = countDrops() - startCount
      this.logger?.info('miner', `Mined ${collected} ${resource} from ${veinsMined} vein(s)`)
      return { resource, collected, veinsMined, reason: 'done' }
    } finally {
      this.busy = false
      this.currentJob = null
    }
  }

  directionVector (direction) {
    const directions = {
      north: { x: 0, z: -1 }, south: { x: 0, z: 1 },
      east: { x: 1, z: 0 }, west: { x: -1, z: 0 }
    }
    return directions[direction] || directions.east
  }

  async placeTorch () {
    const client = this.client
    if (client.inventory.countOf('torch') === 0) return false
    const feet = {
      x: Math.floor(client.physics.position.x),
      y: Math.floor(client.physics.position.y),
      z: Math.floor(client.physics.position.z)
    }
    // Torch on the floor beside the bot, or at feet level against a wall.
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0, 0]]) {
      const target = { x: feet.x + dx, y: feet.y, z: feet.z + dz }
      const existing = client.world.getBlock(target.x, target.y, target.z)
      const below = client.world.getBlock(target.x, target.y - 1, target.z)
      if (existing && existing.isAir && below && below.isSolid) {
        await client.actions.equip('torch')
        const ok = await client.actions.placeBlock(target).catch(() => false)
        if (ok) return true
      }
    }
    return false
  }

  /**
   * Dig a staircase down to targetY in a cardinal direction.
   * Each step digs head/feet/floor of the next cell and walks down.
   */
  async staircaseDown (targetY, { direction = 'east', torchEvery = 8 } = {}) {
    if (this.busy) throw new Error(`Already busy: ${this.currentJob}`)
    this.busy = true
    this.currentJob = `staircase to y=${targetY}`
    const client = this.client
    if (!this.home) this.setHome()
    const dir = this.directionVector(direction)
    let steps = 0
    try {
      await this.ensureFed()
      while (Math.floor(client.physics.position.y) > targetY) {
        const feet = {
          x: Math.floor(client.physics.position.x),
          y: Math.floor(client.physics.position.y),
          z: Math.floor(client.physics.position.z)
        }
        const next = { x: feet.x + dir.x, z: feet.z + dir.z }
        // Safety: lava in or under the next step stops the descent.
        for (const y of [feet.y + 1, feet.y, feet.y - 1, feet.y - 2]) {
          const block = client.world.getBlock(next.x, y, next.z)
          if (block && block.name === 'lava') {
            return { steps, y: feet.y, reason: 'lava ahead, staircase stopped' }
          }
        }
        if (client.health != null && client.health <= 6) {
          return { steps, y: feet.y, reason: 'health too low, staircase stopped' }
        }
        for (const y of [feet.y + 1, feet.y, feet.y - 1]) {
          const block = client.world.getBlock(next.x, y, next.z)
          if (block && !block.isAir && !block.isLiquid) {
            const safety = this.digSafety({ x: next.x, y, z: next.z })
            if (!safety.safe && safety.reason.includes('lava')) {
              return { steps, y: feet.y, reason: safety.reason }
            }
            await client.actions.digBlock({ x: next.x, y, z: next.z })
          }
        }
        // Mine any ore revealed in the step walls.
        const veins = this.scanOres({ radius: 4, yRadius: 4 })
        for (const vein of veins) await this.mineVein(vein)
        await client.goto(
          { x: next.x + 0.5, y: feet.y - 1, z: next.z + 0.5 },
          { radius: 0.6, timeoutMs: 10000 })
        steps += 1
        if (torchEvery && steps % torchEvery === 0) await this.placeTorch()
        await client.actions.collectDrops({ radius: 5, timeoutMs: 4000 })
      }
      const y = Math.floor(client.physics.position.y)
      this.logger?.info('miner', `Staircase done: ${steps} steps to y=${y}`)
      return { steps, y, reason: 'done' }
    } finally {
      this.busy = false
      this.currentJob = null
    }
  }

  /**
   * Strip-mine a 1x2 tunnel forward, mining side ores, torching as we go.
   * Stops on lava ahead or low health.
   */
  async stripMine (length = 32, { direction = 'east', torchEvery = 8 } = {}) {
    if (this.busy) throw new Error(`Already busy: ${this.currentJob}`)
    this.busy = true
    this.currentJob = `strip mine ${length}`
    const client = this.client
    if (!this.home) this.setHome()
    const dir = this.directionVector(direction)
    let dug = 0
    let oresMined = 0
    try {
      await this.ensureFed()
      for (let step = 0; step < length; step++) {
        const feet = {
          x: Math.floor(client.physics.position.x),
          y: Math.floor(client.physics.position.y),
          z: Math.floor(client.physics.position.z)
        }
        const next = { x: feet.x + dir.x, z: feet.z + dir.z }
        for (const y of [feet.y + 1, feet.y, feet.y - 1]) {
          const block = client.world.getBlock(next.x, y, next.z)
          if (block && block.name === 'lava') {
            return { dug, oresMined, reason: 'lava ahead, strip mine stopped' }
          }
        }
        if (client.health != null && client.health <= 6) {
          return { dug, oresMined, reason: 'health too low, strip mine stopped' }
        }
        for (const y of [feet.y + 1, feet.y]) {
          const block = client.world.getBlock(next.x, y, next.z)
          if (block && !block.isAir && !block.isLiquid) {
            const safety = this.digSafety({ x: next.x, y, z: next.z })
            if (!safety.safe && safety.reason.includes('lava')) {
              return { dug, oresMined, reason: safety.reason }
            }
            await client.actions.digBlock({ x: next.x, y, z: next.z })
          }
        }
        await client.goto(
          { x: next.x + 0.5, y: feet.y, z: next.z + 0.5 },
          { radius: 0.6, timeoutMs: 10000 })
        dug += 1
        // Side ores revealed by the tunnel.
        const veins = this.scanOres({ radius: 4, yRadius: 4 })
        for (const vein of veins) oresMined += await this.mineVein(vein)
        if (torchEvery && dug % torchEvery === 0) await this.placeTorch()
        if (dug % 4 === 0) {
          await client.actions.collectDrops({ radius: 6, timeoutMs: 5000 })
          await this.ensureFed()
        }
      }
      await client.actions.collectDrops({ radius: 8, timeoutMs: 8000 })
      this.logger?.info('miner', `Strip mine done: ${dug} blocks, ${oresMined} ore blocks`)
      return { dug, oresMined, reason: 'done' }
    } finally {
      this.busy = false
      this.currentJob = null
    }
  }

  /** Walk back to the recorded home/base position. */
  async returnHome () {
    if (!this.home) throw new Error('No home position recorded')
    await this.client.goto(this.home, { radius: 1.5, timeoutMs: 180000 })
    return { home: this.home, position: { ...this.client.physics.position } }
  }
}

module.exports = { Miner, ORE_NAMES, ORE_VALUES, BEST_Y, DROP_FOR_ORE }
