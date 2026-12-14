'use strict'

const HOSTILES = new Set([
  'zombie', 'skeleton', 'spider', 'cave_spider', 'creeper', 'enderman', 'witch',
  'pillager', 'vindicator', 'evoker', 'ravager', 'phantom', 'drowned', 'husk',
  'stray', 'slime', 'magma_cube', 'blaze', 'ghast', 'piglin_brute', 'hoglin',
  'zoglin', 'warden', 'breeze', 'bogged', 'silverfish', 'endermite'
])

const VALUABLE_ORES = {
  diamond_ore: 100, deepslate_diamond_ore: 100,
  ancient_debris: 95, emerald_ore: 80, deepslate_emerald_ore: 80,
  gold_ore: 60, deepslate_gold_ore: 60, iron_ore: 50, deepslate_iron_ore: 50,
  lapis_ore: 40, deepslate_lapis_ore: 40, redstone_ore: 35,
  deepslate_redstone_ore: 35, coal_ore: 25, deepslate_coal_ore: 25,
  copper_ore: 20, deepslate_copper_ore: 20
}

const FOOD_ITEMS = new Set([
  'bread', 'cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton',
  'cooked_rabbit', 'cooked_cod', 'cooked_salmon', 'baked_potato', 'carrot',
  'apple', 'golden_apple', 'golden_carrot', 'melon_slice', 'sweet_berries',
  'cookie', 'pumpkin_pie', 'mushroom_stew', 'beetroot_soup', 'rabbit_stew',
  'beef', 'porkchop', 'chicken', 'mutton', 'rabbit', 'cod', 'salmon'
])

/**
 * Turns a raw world snapshot (from the protocol/world layer) into a situation
 * report the planner can reason about: threats, opportunities, needs.
 * Snapshot shape is documented in ARCHITECTURE.md.
 */
function observe (snapshot = {}) {
  const inventory = snapshot.inventory || {}
  const count = name => inventory[name] || 0
  const countMatching = test => Object.entries(inventory)
    .filter(([name]) => test(name)).reduce((sum, [, n]) => sum + n, 0)

  const threats = (snapshot.entities || [])
    .filter(e => HOSTILES.has(e.name))
    .map(e => ({
      name: e.name,
      distance: e.distance ?? null,
      // Closer and more dangerous = higher score. Creeper/warden weighted up.
      score: Math.round(((e.name === 'creeper' || e.name === 'warden') ? 2 : 1) *
        100 / Math.max(1, e.distance ?? 16))
    }))
    .sort((a, b) => b.score - a.score)

  const opportunities = (snapshot.nearbyBlocks || [])
    .filter(b => VALUABLE_ORES[b.name] || /_log$/.test(b.name))
    .map(b => ({
      name: b.name,
      distance: b.distance ?? null,
      position: b.position || null,
      value: VALUABLE_ORES[b.name] || 15
    }))
    .sort((a, b) => b.value - a.value)

  const foodCount = countMatching(name => FOOD_ITEMS.has(name))
  const logCount = countMatching(name => /_log$/.test(name))
  const plankCount = countMatching(name => /_planks$/.test(name))
  const has = name => count(name) > 0 || (snapshot.equipment || []).includes(name)

  return {
    connected: Boolean(snapshot.connected),
    health: snapshot.health ?? null,
    food: snapshot.food ?? null,
    position: snapshot.position || null,
    timeOfDay: snapshot.timeOfDay ?? null, // 0-24000 ticks; night starts ~13000
    isNight: snapshot.timeOfDay != null && snapshot.timeOfDay >= 13000 && snapshot.timeOfDay <= 23000,
    weather: snapshot.weather || 'clear',
    threats,
    threatLevel: threats.reduce((sum, t) => sum + t.score, 0),
    opportunities,
    inventory,
    inventoryKnown: Boolean(snapshot.inventoryKnown),
    chunkCount: snapshot.chunkCount || 0,
    foodCount,
    logCount,
    plankCount,
    hasCraftingTable: has('crafting_table'),
    hasWoodenPickaxe: has('wooden_pickaxe'),
    hasStonePickaxe: has('stone_pickaxe'),
    hasIronPickaxe: has('iron_pickaxe'),
    hasDiamondPickaxe: has('diamond_pickaxe'),
    hasSword: ['wooden_sword', 'stone_sword', 'iron_sword', 'diamond_sword', 'netherite_sword'].some(has),
    hasShield: has('shield'),
    hasArmor: ['helmet', 'chestplate', 'leggings', 'boots']
      .some(part => (snapshot.equipment || []).some(item => item.endsWith(part))),
    torchCount: count('torch'),
    cobblestone: count('cobblestone'),
    ironIngots: count('iron_ingot'),
    diamonds: count('diamond'),
    inventoryFull: Boolean(snapshot.inventoryFull),
    nearLava: Boolean(snapshot.nearLava),
    inWater: Boolean(snapshot.inWater),
    hasShelter: Boolean(snapshot.hasShelter)
  }
}

module.exports = { observe, HOSTILES, VALUABLE_ORES, FOOD_ITEMS }
