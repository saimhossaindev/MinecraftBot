'use strict'

/**
 * Survival & combat: threat assessment, fight/flee decisions, guard mode,
 * emergency shelter, and eating under pressure.
 *
 * Decision rules (deterministic, safety first):
 * - Creeper close / warden / many hostiles / low health / no weapon -> flee
 * - Single manageable hostile + weapon + decent health -> fight
 * - Fighting: equip best weapon, keep ~2.5 block spacing, hit on weapon
 *   cooldown, strafe between hits, back off when hurt, eat if safe.
 * - Guard mode watches for hostiles within range and handles them
 *   automatically with the same rules.
 */

const { HOSTILES } = require('./observer')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// Weapon damage + cooldown seconds (vanilla Java).
const WEAPONS = {
  netherite_sword: { damage: 8, cooldown: 0.625 },
  diamond_sword: { damage: 7, cooldown: 0.625 },
  iron_sword: { damage: 6, cooldown: 0.625 },
  stone_sword: { damage: 5, cooldown: 0.625 },
  golden_sword: { damage: 4, cooldown: 0.625 },
  wooden_sword: { damage: 4, cooldown: 0.625 },
  netherite_axe: { damage: 10, cooldown: 1.0 },
  diamond_axe: { damage: 9, cooldown: 1.0 },
  iron_axe: { damage: 9, cooldown: 1.1 },
  stone_axe: { damage: 9, cooldown: 1.25 },
  wooden_axe: { damage: 7, cooldown: 1.25 },
  trident: { damage: 9, cooldown: 1.1 }
}

const MOB_DANGER = {
  warden: 100, creeper: 60, ravager: 55, vindicator: 45, evoker: 45,
  blaze: 40, ghast: 40, piglin_brute: 45, hoglin: 35, zoglin: 35,
  witch: 35, pillager: 30, skeleton: 30, stray: 30, bogged: 30,
  enderman: 30, phantom: 25, zombie: 20, husk: 20, drowned: 20,
  spider: 20, cave_spider: 25, slime: 10, magma_cube: 15,
  silverfish: 5, endermite: 5, breeze: 30
}

const ARMOR_SCORE = { netherite: 20, diamond: 16, iron: 12, golden: 8, chainmail: 8, leather: 5 }

class Combat {
  constructor ({ client, logger = null, config = {} }) {
    this.client = client
    this.logger = logger
    this.survival = config.survival || {}
    this.busy = false
    this.currentJob = null
    this.guardEnabled = false
    this.guardTimer = null
    this.kills = 0
  }

  status () {
    return {
      busy: this.busy,
      job: this.currentJob,
      guard: this.guardEnabled,
      kills: this.kills,
      threats: this.threats(24).map(t => ({ name: t.name, distance: t.distance }))
    }
  }

  threats (radius = 24) {
    return this.client.world.nearestEntities(this.client.physics.position, {
      maxDistance: radius,
      filter: entity => HOSTILES.has(entity.name)
    }).map(entity => ({
      ...entity,
      distance: Math.round(Math.hypot(
        entity.position.x - this.client.physics.position.x,
        entity.position.z - this.client.physics.position.z) * 10) / 10
    }))
  }

  bestWeapon () {
    let best = null
    for (const item of this.client.inventory.slots) {
      if (!item?.name || !WEAPONS[item.name]) continue
      const score = WEAPONS[item.name].damage / WEAPONS[item.name].cooldown
      if (!best || score > best.score) best = { name: item.name, score, ...WEAPONS[item.name] }
    }
    return best
  }

  armorScore () {
    const equipment = this.client.inventory.equipment()
    let score = 0
    for (const item of Object.values(equipment)) {
      if (!item?.name) continue
      if (!/(helmet|chestplate|leggings|boots)$/.test(item.name)) continue
      const tier = item.name.split('_')[0]
      score += ARMOR_SCORE[tier] || 0
    }
    return score
  }

  /** Decide fight or flee for the current threats. Pure, unit-tested. */
  assess (threats = this.threats(16)) {
    const health = this.client.health ?? 20
    const weapon = this.bestWeapon()
    const retreatHealth = this.survival.retreatHealth ?? 8
    if (!threats.length) return { action: 'none', reason: 'no hostiles nearby' }
    const danger = threats.reduce((sum, t) =>
      sum + (MOB_DANGER[t.name] || 20) * (t.distance < 4 ? 1.5 : t.distance < 8 ? 1 : 0.5), 0)
    const creeperClose = threats.some(t => t.name === 'creeper' && t.distance < 6)
    const warden = threats.some(t => t.name === 'warden')
    if (warden) return { action: 'flee', reason: 'warden nearby', danger }
    if (creeperClose) return { action: 'flee', reason: 'creeper too close', danger }
    if (health <= retreatHealth) return { action: 'flee', reason: `health ${health} too low`, danger }
    if (!weapon) return { action: 'flee', reason: 'no weapon', danger }
    const power = health * 2 + weapon.damage * 4 + this.armorScore()
    if (danger > power * 1.2) {
      return { action: 'flee', reason: `outmatched (danger ${Math.round(danger)} vs power ${Math.round(power)})`, danger }
    }
    return { action: 'fight', reason: `manageable (danger ${Math.round(danger)} vs power ${Math.round(power)})`, danger, target: threats[0] }
  }

  async fight (entityId = null, { timeoutMs = 60000 } = {}) {
    if (this.busy) throw new Error(`Combat busy: ${this.currentJob}`)
    this.busy = true
    this.currentJob = 'fight'
    try {
      const weapon = this.bestWeapon()
      if (weapon) await this.client.actions.equip(weapon.name)
      const cooldownMs = (weapon?.cooldown || 0.625) * 1000
      const deadline = Date.now() + timeoutMs
      let targetId = entityId
      let hits = 0
      let lastTargetName = null
      while (Date.now() < deadline) {
        let target = targetId ? this.client.world.entities.get(targetId) : null
        if (!target && targetId && hits > 0) {
          this.kills += 1
          this.logger?.info('combat', `Killed ${lastTargetName || 'hostile'} (${hits} hits)`)
          targetId = null
          await this.client.actions.collectDrops({ radius: 6, timeoutMs: 4000 })
        }
        if (!target) {
          const threatsNow = this.threats(16)
          if (!threatsNow.length) break
          // Don't chain into endless fights: re-assess before each new target.
          if (hits > 0) {
            const decision = this.assess(threatsNow)
            if (decision.action === 'flee') {
              this.logger?.warn('combat', `Not chaining fight: ${decision.reason}`)
              await this.fleeInternal()
              return { result: 'fled', hits, kills: this.kills }
            }
          }
          target = threatsNow[0]
          targetId = target.id
          lastTargetName = target.name
        }
        // Re-assess: flee if the situation turned bad.
        const decision = this.assess(this.threats(16))
        if (decision.action === 'flee' && (this.client.health ?? 20) <= (this.survival.retreatHealth ?? 8)) {
          this.logger?.warn('combat', `Breaking off fight: ${decision.reason}`)
          await this.fleeInternal()
          return { result: 'fled', hits, kills: this.kills }
        }
        const position = this.client.physics.position
        const distance = Math.hypot(
          target.position.x - position.x, target.position.z - position.z)
        this.client.physics.lookAt({
          x: target.position.x, y: target.position.y + 0.8, z: target.position.z
        })
        const controls = this.client.physics.controls
        if (distance > 2.6) {
          controls.forward = true
          controls.back = false
          controls.sprint = distance > 6
          await sleep(120)
          continue
        }
        controls.forward = false
        controls.sprint = false
        // Hit, then strafe/back off during cooldown (kiting).
        this.client.actions.attackEntity(targetId)
        hits += 1
        const strafeLeft = hits % 2 === 0
        controls.back = true
        controls.left = strafeLeft
        controls.right = !strafeLeft
        await sleep(cooldownMs)
        controls.back = false
        controls.left = false
        controls.right = false
        if (!this.client.world.entities.get(targetId)) {
          this.kills += 1
          this.logger?.info('combat', `Killed ${target.name} (${hits} hits)`)
          targetId = null
          await this.client.actions.collectDrops({ radius: 6, timeoutMs: 4000 })
        }
      }
      const remaining = this.threats(16).length
      return { result: remaining ? 'timeout' : 'cleared', hits, kills: this.kills }
    } finally {
      this.stopMoving()
      this.busy = false
      this.currentJob = null
    }
  }

  stopMoving () {
    const controls = this.client.physics.controls
    for (const key of Object.keys(controls)) controls[key] = false
    this.client.navigator.stop('combat done')
  }

  async fleeInternal ({ distance = 24 } = {}) {
    const threats = this.threats(24)
    const position = this.client.physics.position
    let awayX = 0
    let awayZ = 0
    for (const threat of threats) {
      const dx = position.x - threat.position.x
      const dz = position.z - threat.position.z
      const length = Math.max(1, Math.hypot(dx, dz))
      awayX += dx / length
      awayZ += dz / length
    }
    if (!awayX && !awayZ) { awayX = 1 }
    const length = Math.hypot(awayX, awayZ)
    const goal = {
      x: position.x + (awayX / length) * distance,
      y: position.y,
      z: position.z + (awayZ / length) * distance
    }
    this.logger?.warn('combat',
      `Fleeing to ${Math.round(goal.x)},${Math.round(goal.z)} from ${threats.map(t => t.name).join(', ') || 'danger'}`)
    try {
      await this.client.goto(goal, { radius: 2, timeoutMs: 30000, sprint: true })
    } catch {
      // Path failed: run blindly away with jump for a few seconds.
      const controls = this.client.physics.controls
      this.client.physics.lookAt({ x: goal.x, y: position.y + 1.6, z: goal.z })
      controls.forward = true
      controls.sprint = true
      controls.jump = true
      await sleep(4000)
      this.stopMoving()
    }
    // Eat once there's breathing room.
    if ((this.client.food ?? 20) < 18 || (this.client.health ?? 20) < 16) {
      await this.client.actions.eat().catch(() => null)
    }
    return { result: 'fled', position: this.client.physics.position, threats: this.threats(16).length }
  }

  async flee (options = {}) {
    if (this.busy) throw new Error(`Combat busy: ${this.currentJob}`)
    this.busy = true
    this.currentJob = 'flee'
    try {
      return await this.fleeInternal(options)
    } finally {
      this.stopMoving()
      this.busy = false
      this.currentJob = null
    }
  }

  /**
   * Emergency shelter: box in with blocks (or dig a 1x2 hole and cover it)
   * so hostiles/night can't reach the bot. Returns blocks placed.
   */
  async shelter () {
    if (this.busy) throw new Error(`Combat busy: ${this.currentJob}`)
    this.busy = true
    this.currentJob = 'shelter'
    try {
      const client = this.client
      const position = client.physics.position
      const bx = Math.floor(position.x)
      const by = Math.floor(position.y)
      const bz = Math.floor(position.z)
      const blockItems = ['cobblestone', 'dirt', 'stone', 'oak_planks', 'spruce_planks',
        'birch_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks',
        'mangrove_planks', 'cherry_planks', 'bamboo_planks', 'netherrack', 'sandstone']
      const material = blockItems.find(name => client.inventory.countOf(name) >= 6)
      let placed = 0
      if (material) {
        await client.actions.equip(material)
        // Walls around feet+head, then roof.
        const cells = []
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          cells.push({ x: bx + dx, y: by, z: bz + dz })
          cells.push({ x: bx + dx, y: by + 1, z: bz + dz })
        }
        // Corner pillar first so the roof has a solid neighbour to place against.
        cells.push({ x: bx + 1, y: by + 2, z: bz })
        cells.push({ x: bx, y: by + 2, z: bz })
        for (const cell of cells) {
          const existing = client.world.getBlock(cell.x, cell.y, cell.z)
          if (existing && existing.isSolid) { placed += 1; continue }
          try {
            if (await client.actions.placeBlock(cell, material)) placed += 1
          } catch { /* one cell failed; keep building the rest */ }
        }
      } else {
        // No blocks: dig straight down 2 and hope the hole hides us.
        // (Digging down is risky; only used with no material at all.)
        this.logger?.warn('combat', 'No blocks for shelter walls; digging a hole')
        for (let depth = 0; depth < 2; depth++) {
          const feetY = Math.floor(client.physics.position.y)
          const belowBlock = client.world.getBlock(bx, feetY - 1, bz)
          if (!belowBlock || belowBlock.name === 'bedrock' || belowBlock.isLiquid) break
          await client.actions.digBlock({ x: bx, y: feetY - 1, z: bz })
          await sleep(600)
        }
        placed = 0
      }
      // Eat while sheltered if needed.
      if ((client.food ?? 20) <= 14) await client.actions.eat().catch(() => null)
      this.logger?.info('combat', `Sheltered at ${bx},${by},${bz} (${placed} blocks)`)
      return { sheltered: true, blocksPlaced: placed, position: { x: bx, y: by, z: bz } }
    } finally {
      this.busy = false
      this.currentJob = null
    }
  }

  /** Guard mode: watch for hostiles and fight/flee automatically. */
  setGuard (enabled) {
    this.guardEnabled = Boolean(enabled)
    if (this.guardTimer) {
      clearInterval(this.guardTimer)
      this.guardTimer = null
    }
    if (this.guardEnabled) {
      this.logger?.info('combat', 'Guard mode ON')
      this.guardTimer = setInterval(() => {
        if (this.busy || this.client.state !== 'play' || !this.client.spawned) return
        const threats = this.threats(12)
        if (!threats.length) return
        const decision = this.assess(threats)
        this.logger?.warn('combat',
          `Guard: ${threats.map(t => `${t.name} ${t.distance}m`).join(', ')} -> ${decision.action} (${decision.reason})`)
        const job = decision.action === 'fight' ? this.fight() : this.flee()
        job.catch(error => this.logger?.warn('combat', `Guard action failed: ${error.message}`))
      }, 1000)
      if (this.guardTimer.unref) this.guardTimer.unref()
    } else {
      this.logger?.info('combat', 'Guard mode OFF')
    }
    return this.guardEnabled
  }

  /** One survival decision: assess threats and act. Used by planner. */
  async defend () {
    const threats = this.threats(16)
    if (!threats.length) return { action: 'none', reason: 'no hostiles nearby' }
    const decision = this.assess(threats)
    if (decision.action === 'fight') {
      const result = await this.fight()
      return { action: 'fight', reason: decision.reason, ...result }
    }
    const result = await this.flee()
    return { action: 'flee', reason: decision.reason, ...result }
  }
}

module.exports = { Combat, WEAPONS, MOB_DANGER }
