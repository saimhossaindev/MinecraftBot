'use strict'
const { sleep } = require('./actions')

/**
 * Resource collection: wood, stone, food.
 *
 * Each job finds the nearest target, walks to a standable spot within reach,
 * breaks/attacks, picks up drops, and verifies the inventory actually grew.
 * Jobs stop honestly when targets run out instead of wandering forever.
 */

const LOG_NAMES = [
  'oak_log', 'spruce_log', 'birch_log', 'jungle_log', 'acacia_log',
  'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log',
  'crimson_stem', 'warped_stem'
]
const FOOD_ANIMALS = ['cow', 'pig', 'chicken', 'sheep', 'rabbit']

class Collector {
  constructor ({ client, logger = null }) {
    this.client = client
    this.logger = logger
    this.busy = false
    this.currentJob = null
  }

  status () {
    return { busy: this.busy, job: this.currentJob }
  }

  inventoryCount (names) {
    const counts = this.client.inventory.countsByName()
    return names.reduce((sum, name) => sum + (counts[name] || 0), 0)
  }

  /**
   * Walk to a standable position within reach of a block.
   * Tries the block's own column neighbours first, then the goal itself.
   */
  async gotoBlockReach (block) {
    const client = this.client
    const candidates = []
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
      for (const dy of [0, -1, 1, -2, 2]) {
        const x = block.x + dx
        const y = block.y + dy
        const z = block.z + dz
        if (client.pathfinder.standable(x, y, z)) {
          candidates.push({
            x: x + 0.5, y, z: z + 0.5,
            distance: Math.hypot(x - client.physics.position.x, z - client.physics.position.z)
          })
        }
      }
    }
    candidates.sort((a, b) => a.distance - b.distance)
    for (const candidate of candidates.slice(0, 4)) {
      try {
        await client.goto(candidate, { radius: 0.7, timeoutMs: 30000 })
        if (client.actions.distanceToBlock(block) <= 4.8) return true
      } catch { /* try next candidate */ }
    }
    return client.actions.distanceToBlock(block) <= 4.8
  }

  /**
   * Collect blocks by name until `count` more are in inventory.
   * Returns { collected, reason }.
   */
  async collectBlocks ({ names, count = 1, searchRadius = 32, jobName = 'collect' }) {
    if (this.busy) throw new Error(`Already busy: ${this.currentJob}`)
    this.busy = true
    this.currentJob = jobName
    const client = this.client
    const startCount = this.inventoryCount(names)
    // Drops may be a different item (stone -> cobblestone); track both.
    const dropNames = [...new Set(names.flatMap(name =>
      name === 'stone' ? ['stone', 'cobblestone'] : [name]))]
    const startDropCount = this.inventoryCount(dropNames)
    let broken = 0
    let exploreLegs = 0
    try {
      while (this.inventoryCount(dropNames) - startDropCount < count) {
        const targets = client.world.findBlocks({
          names, center: client.physics.position,
          radius: searchRadius, yRadius: 16, limit: 8
        })
        if (targets.length === 0) {
          if (exploreLegs >= 4) {
            return { collected: this.inventoryCount(dropNames) - startDropCount, reason: `No ${names[0]} found after exploring 4 areas` }
          }
          exploreLegs += 1
          const angle = (exploreLegs * 1.7) + Math.random()
          const target = {
            x: client.physics.position.x + Math.cos(angle) * 40,
            y: client.physics.position.y,
            z: client.physics.position.z + Math.sin(angle) * 40
          }
          this.logger?.info('collector',
            `No ${names[0]} within ${searchRadius} blocks; exploring leg ${exploreLegs}/4`)
          await client.goto(target, { radius: 3, timeoutMs: 60000 }).catch(() => null)
          continue
        }
        let progressed = false
        for (const target of targets) {
          const block = client.world.getBlock(target.x, target.y, target.z)
          if (!block || block.isAir) continue
          if (client.actions.distanceToBlock(target) > 4.5) {
            const reached = await this.gotoBlockReach(target)
            if (!reached) continue
          }
          const ok = await client.actions.digBlock(target)
          if (ok) {
            broken += 1
            progressed = true
            await sleep(120)
            await client.actions.collectDrops({ radius: 6, timeoutMs: 6000 })
            break
          }
        }
        if (!progressed) {
          return { collected: this.inventoryCount(dropNames) - startDropCount, reason: 'Could not reach or break any target block' }
        }
        if (broken > count * 3 + 10) break // safety bound
      }
      const collected = this.inventoryCount(dropNames) - startDropCount
      this.logger?.info('collector', `${jobName}: collected ${collected} (broke ${broken} blocks)`)
      return { collected, reason: 'done' }
    } finally {
      this.busy = false
      this.currentJob = null
    }
  }

  collectWood (count = 8) {
    return this.collectBlocks({ names: LOG_NAMES, count, jobName: 'collect wood' })
  }

  mineStone (count = 16) {
    return this.collectBlocks({
      names: ['stone', 'cobblestone', 'deepslate', 'cobbled_deepslate'],
      count, jobName: 'mine stone'
    })
  }

  /** Harvest nearby food blocks: sweet berries, crops, melons, apples from leaves. */
  async harvestFoodBlocks () {
    const client = this.client
    const names = ['sweet_berry_bush', 'wheat', 'carrots', 'potatoes', 'beetroots', 'melon']
    let harvested = 0
    for (let attempt = 0; attempt < 6; attempt++) {
      const blocks = client.world.findBlocks({
        names, center: client.physics.position, radius: 24, yRadius: 8, limit: 1
      })
      if (!blocks.length) break
      const block = blocks[0]
      try {
        if (client.actions.distanceToBlock(block) > 4.5) {
          const reached = await this.gotoBlockReach(block)
          if (!reached) break
        }
        if (await client.actions.digBlock(block)) harvested += 1
        else break
      } catch { break }
    }
    if (harvested) await client.actions.collectDrops({ radius: 8, timeoutMs: 6000 })
    return harvested
  }

  /**
   * Gather food: hunt passive animals, collect the meat.
   * Returns { collected, reason } counting raw/cooked meat gained.
   */
  async gatherFood ({ count = 3, searchRadius = 32 } = {}) {
    if (this.busy) throw new Error(`Already busy: ${this.currentJob}`)
    this.busy = true
    this.currentJob = 'gather food'
    const client = this.client
    const meatNames = ['beef', 'porkchop', 'chicken', 'mutton', 'rabbit',
      'cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton', 'cooked_rabbit']
    const startCount = this.inventoryCount(meatNames)
    const foodCount = () => this.inventoryCount([...meatNames, 'sweet_berries', 'bread', 'apple', 'carrot', 'potato', 'baked_potato', 'beetroot', 'melon_slice', 'cookie', 'pumpkin_pie'])
    const startFood = foodCount()
    let exploreLegs = 0
    try {
      while (this.inventoryCount(meatNames) - startCount < count) {
        const animals = client.world.nearestEntities(client.physics.position, {
          maxDistance: searchRadius,
          filter: entity => FOOD_ANIMALS.includes(entity.name)
        })
        if (animals.length === 0) {
          // No animals here: try crops/berries, then explore instead of
          // standing idle. Each leg walks ~40 blocks in a new direction.
          const harvested = await this.harvestFoodBlocks()
          if (foodCount() > startFood) {
            return { collected: foodCount() - startFood, reason: 'harvested crops/berries' }
          }
          if (exploreLegs >= 4) {
            return { collected: foodCount() - startFood, reason: 'No food animals or crops found after exploring 4 areas' }
          }
          exploreLegs += 1
          const angle = (exploreLegs * 1.7) + Math.random()
          const target = {
            x: client.physics.position.x + Math.cos(angle) * 40,
            y: client.physics.position.y,
            z: client.physics.position.z + Math.sin(angle) * 40
          }
          this.logger?.info('collector',
            `No food animals nearby; exploring leg ${exploreLegs}/4 toward ${Math.round(target.x)}, ${Math.round(target.z)}`)
          await client.goto(target, { radius: 3, timeoutMs: 60000 }).catch(() => null)
          continue
        }
        const animal = animals[0]
        // Chase and attack until it dies or escapes.
        const deadline = Date.now() + 30000
        let lastAttackAt = 0
        while (Date.now() < deadline && client.world.entities.has(animal.id)) {
          const current = client.world.entities.get(animal.id)
          const distance = Math.hypot(
            current.position.x - client.physics.position.x,
            current.position.z - client.physics.position.z)
          if (distance > 2.8) {
            client.followEntity(animal.id)
            await sleep(200)
          } else {
            client.stopMoving('attacking')
            if (Date.now() - lastAttackAt >= 600) {
              // Equip a sword/axe if available for faster kills.
              await client.actions.equip(item => item && /_(sword|axe)$/.test(item.name || ''))
                .catch(() => null)
              client.actions.attackEntity(animal.id)
              lastAttackAt = Date.now()
            }
            await sleep(200)
          }
        }
        client.stopMoving('hunt done')
        await sleep(250)
        await client.actions.collectDrops({ radius: 8, timeoutMs: 8000 })
      }
      const collected = this.inventoryCount(meatNames) - startCount
      this.logger?.info('collector', `gather food: collected ${collected} meat`)
      return { collected, reason: 'done' }
    } finally {
      this.busy = false
      this.currentJob = null
    }
  }
}

module.exports = { Collector, LOG_NAMES, FOOD_ANIMALS }
