'use strict'
const { build } = require('./protocol/reader')
const { sleep } = require('./actions')
const {
  recipeFor, ingredientNeeds, fitsInventoryGrid, SMELTING, FUELS
} = require('./recipes')

/**
 * Crafting and smelting through real window clicks.
 *
 * Ingredients are placed one at a time with right-clicks, the result is
 * shift-clicked into inventory, and every craft is verified by inventory
 * count. Missing intermediate items (planks, sticks, table, furnace) are
 * crafted recursively when the raw materials are available.
 */

class Crafter {
  constructor ({ client, logger = null }) {
    this.client = client
    this.logger = logger
    this.busy = false
    this.currentJob = null
  }

  status () { return { busy: this.busy, job: this.currentJob } }

  countOf (names) {
    const counts = this.client.inventory.countsByName()
    return (Array.isArray(names) ? names : [names])
      .reduce((sum, name) => sum + (counts[name] || 0), 0)
  }

  click (windowId, slot, { button = 0, mode = 0 } = {}) {
    const S = this.client.version.play.server
    this.client.sendPacket(S.windowClick, Buffer.concat([
      this.client.protocolVersion >= 774 ? build.varint(windowId) : build.i8(windowId),
      build.varint(this.client.inventory.stateId),
      build.i16(slot),
      build.i8(button),
      build.varint(mode),
      build.varint(0),
      this.client.actions.writeSlot(this.client.inventory.carried)
    ]))
  }

  async clickAndWait (windowId, slot, options) {
    this.click(windowId, slot, options)
    await sleep(160)
  }

  /** Window slot for a player-inventory index in the given context. */
  inventorySlotIn (context, playerIndex) {
    if (context.kind === 'inventory') return playerIndex
    if (context.kind === 'crafting') {
      if (playerIndex >= 9 && playerIndex <= 35) return playerIndex + 1
      if (playerIndex >= 36 && playerIndex <= 44) return playerIndex + 1
      return null
    }
    if (context.kind === 'chest') {
      if (playerIndex >= 9 && playerIndex <= 44) return playerIndex + 18
      return null
    }
    if (context.kind === 'furnace') {
      if (playerIndex >= 9 && playerIndex <= 35) return playerIndex - 6
      if (playerIndex >= 36 && playerIndex <= 44) return playerIndex - 6
      return null
    }
    return null
  }

  windowItems (context) {
    if (context.kind === 'inventory') return this.client.inventory.slots
    return this.client.inventory.openWindow?.slots || []
  }

  /** Find a stack in the window's player-inventory area matching names. */
  findSourceSlot (context, names) {
    const items = this.windowItems(context)
    for (let playerIndex = 9; playerIndex <= 44; playerIndex++) {
      const slot = this.inventorySlotIn(context, playerIndex)
      if (slot == null) continue
      const item = items[slot]
      if (item && names.includes(item.name)) return slot
    }
    return null
  }

  /** Move exactly one item from a source slot into a grid slot. */
  async placeOne (context, names, gridSlot) {
    const source = this.findSourceSlot(context, names)
    if (source == null) throw new Error(`Missing ingredient: ${names[0]}`)
    await this.clickAndWait(context.windowId, source) // pick up stack
    await this.clickAndWait(context.windowId, gridSlot, { button: 1 }) // place one
    if (this.client.inventory.carried) {
      await this.clickAndWait(context.windowId, source) // put rest back
    }
  }

  async interactBlock (block) {
    const client = this.client
    const S = client.version.play.server
    client.physics.lookAt({ x: block.x + 0.5, y: block.y + 0.5, z: block.z + 0.5 })
    const parts = [
      build.varint(0),
      build.position(block.x, block.y, block.z),
      build.varint(1), // top face
      build.f32(0.5), build.f32(1), build.f32(0.5),
      build.bool(false)
    ]
    if (client.protocolVersion >= 774) parts.push(build.bool(false))
    parts.push(build.varint(client.actions.nextSequence()))
    client.sendPacket(S.blockPlace, Buffer.concat(parts))
    const deadline = Date.now() + 4000
    while (Date.now() < deadline) {
      const open = client.inventory.openWindow
      if (open && open.slots.length > 0) return open
      await sleep(120)
    }
    throw new Error(`Opening ${block.name || 'block'} did not open a window`)
  }

  syncInventoryFromWindow (context) {
    if (context.kind === 'inventory') return
    const items = this.windowItems(context)
    for (let playerIndex = 9; playerIndex <= 44; playerIndex++) {
      const slot = this.inventorySlotIn(context, playerIndex)
      if (slot != null && items[slot] !== undefined) {
        this.client.inventory.slots[playerIndex] = items[slot]
      }
    }
  }

  async closeWindow (context) {
    if (context.kind === 'inventory') return
    this.syncInventoryFromWindow(context)
    const S = this.client.version.play.server
    this.client.sendPacket(S.closeWindow, this.client.protocolVersion >= 774 ? build.varint(context.windowId) : build.i8(context.windowId))
    this.client.inventory.openWindow = null
    await sleep(250)
  }

  /** Find a nearby block of a type, or place one from inventory. */
  async openStation (blockName, itemName) {
    const client = this.client
    let stations = client.world.findBlocks({
      names: [blockName], center: client.physics.position,
      radius: 16, yRadius: 8, limit: 4
    })
    if (stations.length === 0) {
      if (this.countOf(itemName) === 0) {
        await this.craft(itemName, 1)
      }
      if (this.countOf(itemName) === 0) {
        throw new Error(`No ${blockName} nearby and none in inventory`)
      }
      await client.actions.equip(itemName)
      const placed = await this.placeStationBlock()
      if (!placed) throw new Error(`Could not place ${blockName}`)
      stations = [placed]
    }
    const station = stations[0]
    if (client.actions.distanceToBlock(station) > 4.5) {
      const reached = await client.collector.gotoBlockReach(station)
      if (!reached) throw new Error(`Could not reach ${blockName}`)
    }
    const open = await this.interactBlock(station)
    return {
      kind: blockName === 'furnace' ? 'furnace' : 'crafting',
      windowId: open.id,
      station
    }
  }

  async placeStationBlock () {
    const client = this.client
    const feet = {
      x: Math.floor(client.physics.position.x),
      y: Math.floor(client.physics.position.y),
      z: Math.floor(client.physics.position.z)
    }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]]) {
      const target = { x: feet.x + dx, y: feet.y, z: feet.z + dz }
      const existing = client.world.getBlock(target.x, target.y, target.z)
      const below = client.world.getBlock(target.x, target.y - 1, target.z)
      if (existing && existing.isAir && below && below.isSolid) {
        const ok = await client.actions.placeBlock(target)
        if (ok) return target
      }
    }
    return null
  }

  /**
   * Make sure at least `count` of an item exist, crafting intermediates
   * (planks from logs, sticks from planks, ...) when possible.
   */
  async ensureItem (name, count, depth = 0) {
    if (this.countOf(name) >= count) return true
    if (depth > 4) return false
    const recipe = recipeFor(name)
    if (!recipe) return false
    const craftsNeeded = Math.ceil((count - this.countOf(name)) / recipe.count)
    for (const need of ingredientNeeds(recipe)) {
      const totalNeeded = need.count * craftsNeeded
      if (this.countOf(need.names) < totalNeeded) {
        // Try crafting the first alternative that has a recipe.
        let ensured = false
        for (const alternative of need.names) {
          if (recipeFor(alternative) &&
            await this.ensureItem(alternative, totalNeeded, depth + 1)) {
            ensured = true
            break
          }
        }
        if (!ensured && this.countOf(need.names) < totalNeeded) return false
      }
    }
    await this.craft(name, count - this.countOf(name), depth + 1)
    return this.countOf(name) >= count
  }

  /** Craft `count` (or more, by recipe yield) of an item. */
  async craft (itemName, count = 1, depth = 0) {
    const name = String(itemName).replace(/^minecraft:/, '')
    const recipe = recipeFor(name)
    if (!recipe) throw new Error(`No recipe known for ${name}`)
    const crafts = Math.ceil(count / recipe.count)
    const startCount = this.countOf(name)
    for (let i = 0; i < crafts; i++) {
      // A crafting table may need to be made first; do that before counting
      // ingredients, since making the table consumes planks too.
      if (!fitsInventoryGrid(recipe) && this.countOf('crafting_table') === 0) {
        const nearby = this.client.world.findBlocks({
          names: ['crafting_table'], center: this.client.physics.position,
          radius: 16, yRadius: 8, limit: 1
        })
        if (nearby.length === 0) await this.ensureItem('crafting_table', 1, depth + 1)
      }
      // Ensure ingredients for one craft. Intermediate crafting can consume
      // an earlier ingredient (sticks eat planks), so loop until stable.
      for (let pass = 0; pass < 4; pass++) {
        let allReady = true
        for (const need of ingredientNeeds(recipe)) {
          if (this.countOf(need.names) < need.count) {
            allReady = false
            let ensured = false
            for (const alternative of need.names) {
              if (recipeFor(alternative) &&
                await this.ensureItem(alternative, need.count, depth + 1)) {
                ensured = true
                break
              }
            }
            if (!ensured && pass === 3) {
              throw new Error(
                `Missing ${need.names[0]} to craft ${name} ` +
                `(have ${this.countOf(need.names)}, need ${need.count})`)
            }
          }
        }
        if (allReady) break
      }
      await this.craftOnce(name, recipe)
    }
    const made = this.countOf(name) - startCount
    this.logger?.info('crafter', `Crafted ${made} ${name}`)
    return { item: name, made, total: this.countOf(name) }
  }

  async craftOnce (name, recipe) {
    let context
    if (fitsInventoryGrid(recipe)) {
      context = { kind: 'inventory', windowId: 0 }
    } else {
      context = await this.openStation('crafting_table', 'crafting_table')
    }
    try {
      const width = context.kind === 'inventory' ? 2 : 3
      const gridStart = 1
      for (let row = 0; row < recipe.pattern.length; row++) {
        const line = recipe.pattern[row]
        for (let col = 0; col < line.length; col++) {
          const char = line[col]
          if (char === ' ') continue
          const ingredient = recipe.key[char]
          const names = Array.isArray(ingredient) ? ingredient : [ingredient]
          const gridSlot = gridStart + row * width + col
          await this.placeOne(context, names, gridSlot)
        }
      }
      await sleep(250)
      const result = this.windowItems(context)[0]
      if (!result) {
        throw new Error(`Crafting ${name} produced no result (recipe mismatch?)`)
      }
      await this.clickAndWait(context.windowId, 0, { mode: 1 }) // shift-click result
      await sleep(250)
    } finally {
      await this.closeWindow(context)
    }
  }

  /** Smelt `count` of an input item in a furnace. */
  async smelt (inputName, count = 1) {
    const name = String(inputName).replace(/^minecraft:/, '')
    const recipe = SMELTING[name]
    if (!recipe) throw new Error(`Cannot smelt ${name}`)
    if (this.countOf(name) < count) {
      throw new Error(`Need ${count} ${name} to smelt, have ${this.countOf(name)}`)
    }
    const fuelName = Object.keys(FUELS).find(fuel => this.countOf(fuel) > 0)
    if (!fuelName) throw new Error('No fuel (coal/charcoal/planks/logs) in inventory')
    const fuelNeeded = Math.ceil(count / FUELS[fuelName])
    if (this.countOf(fuelName) < fuelNeeded) {
      throw new Error(`Need ${fuelNeeded} ${fuelName} fuel, have ${this.countOf(fuelName)}`)
    }
    const startOutput = this.countOf(recipe.output)
    // A furnace takes 8 cobblestone; mine it if we have neither furnace nor cobble.
    const nearbyFurnace = this.client.world.findBlocks({
      names: ['furnace'], center: this.client.physics.position,
      radius: 16, yRadius: 8, limit: 1
    })
    if (nearbyFurnace.length === 0 && this.countOf('furnace') === 0 &&
      this.countOf(['cobblestone', 'cobbled_deepslate']) < 8) {
      await this.client.collector.mineStone(
        8 - this.countOf(['cobblestone', 'cobbled_deepslate'])).catch(() => null)
    }
    const context = await this.openStation('furnace', 'furnace')
    try {
      // Input: place whole stack, leftovers taken back at the end.
      const inputSource = this.findSourceSlot(context, [name])
      await this.clickAndWait(context.windowId, inputSource)
      await this.clickAndWait(context.windowId, 0)
      if (this.client.inventory.carried) {
        await this.clickAndWait(context.windowId, inputSource)
      }
      // Fuel: place exactly the needed units.
      for (let i = 0; i < fuelNeeded; i++) {
        await this.placeOne(context, [fuelName], 1)
      }
      this.logger?.info('crafter',
        `Smelting ${count} ${name} -> ${recipe.output} with ${fuelNeeded} ${fuelName}`)
      const deadline = Date.now() + (recipe.seconds * count + 20) * 1000
      while (Date.now() < deadline) {
        const output = this.windowItems(context)[2]
        if (output && output.count >= count) break
        await sleep(1000)
      }
      const output = this.windowItems(context)[2]
      if (!output || output.count === 0) {
        throw new Error(`Smelting ${name} produced nothing`)
      }
      await this.clickAndWait(context.windowId, 2, { mode: 1 }) // take output
      // Take back leftover input and fuel.
      await this.clickAndWait(context.windowId, 0, { mode: 1 })
      await this.clickAndWait(context.windowId, 1, { mode: 1 })
      await sleep(300)
    } finally {
      await this.closeWindow(context)
    }
    const made = this.countOf(recipe.output) - startOutput
    this.logger?.info('crafter', `Smelted ${made} ${recipe.output}`)
    return { input: name, output: recipe.output, made }
  }

  /** Put on the best armor pieces in inventory. */
  async equipArmor () {
    const client = this.client
    const pieces = [
      { suffix: '_helmet', slot: 5 },
      { suffix: '_chestplate', slot: 6 },
      { suffix: '_leggings', slot: 7 },
      { suffix: '_boots', slot: 8 }
    ]
    const tierRank = name =>
      name.startsWith('netherite') ? 5
        : name.startsWith('diamond') ? 4
          : name.startsWith('iron') ? 3
            : name.startsWith('golden') || name.startsWith('chainmail') ? 2
              : name.startsWith('leather') ? 1 : 0
    const equipped = []
    for (const piece of pieces) {
      let bestIndex = -1
      let bestRank = tierRank(client.inventory.slots[piece.slot]?.name || '')
      for (let index = 9; index <= 44; index++) {
        const item = client.inventory.slots[index]
        if (item && item.name.endsWith(piece.suffix) &&
          tierRank(item.name) > bestRank) {
          bestRank = tierRank(item.name)
          bestIndex = index
        }
      }
      if (bestIndex === -1) continue
      const context = { kind: 'inventory', windowId: 0 }
      await this.clickAndWait(0, bestIndex)
      await this.clickAndWait(0, piece.slot)
      if (client.inventory.carried) {
        await this.clickAndWait(0, bestIndex)
      }
      equipped.push(client.inventory.slots[piece.slot]?.name)
      void context
    }
    return equipped.filter(Boolean)
  }

  /**
   * Equipment progression with what's available:
   * wooden pickaxe -> stone tools -> iron tools/armor when smelted.
   */
  async upgradeEquipment () {
    const client = this.client
    const done = []
    const has = name => this.countOf(name) > 0
    const anyTool = suffix => Object.keys(client.inventory.countsByName())
      .some(name => name.endsWith(suffix))

    if (!anyTool('_pickaxe')) {
      await this.ensureItem('wooden_pickaxe', 1)
      if (has('wooden_pickaxe')) done.push('wooden_pickaxe')
    }
    // Stone tools when cobblestone is available (or mine it).
    if (!has('stone_pickaxe') && !has('iron_pickaxe') && !has('diamond_pickaxe')) {
      if (this.countOf(['cobblestone', 'cobbled_deepslate']) < 3) {
        await client.collector.mineStone(11).catch(() => null)
      }
      for (const tool of ['stone_pickaxe', 'stone_axe', 'stone_sword', 'stone_shovel']) {
        if (!has(tool)) {
          await this.ensureItem(tool, 1).catch(() => null)
          if (has(tool)) done.push(tool)
        }
      }
    }
    // Iron tools/armor when iron is available or smeltable.
    const rawIron = this.countOf(['raw_iron', 'iron_ore', 'deepslate_iron_ore'])
    if (rawIron > 0 && this.countOf('iron_ingot') < 3) {
      await this.smelt(
        this.countOf('raw_iron') > 0 ? 'raw_iron' : 'iron_ore',
        Math.min(rawIron, 8)).catch(() => null)
    }
    if (this.countOf('iron_ingot') >= 3 && !has('iron_pickaxe')) {
      await this.ensureItem('iron_pickaxe', 1).catch(() => null)
      if (has('iron_pickaxe')) done.push('iron_pickaxe')
    }
    if (this.countOf('iron_ingot') >= 2 && !has('iron_sword')) {
      await this.ensureItem('iron_sword', 1).catch(() => null)
      if (has('iron_sword')) done.push('iron_sword')
    }
    const armor = await this.equipArmor()
    if (armor.length) done.push(`armor:${armor.join(',')}`)
    this.logger?.info('crafter', `Equipment upgrade: ${done.join(', ') || 'nothing new'}`)
    return { upgraded: done, inventory: client.inventory.summary().items }
  }
}

module.exports = { Crafter }
