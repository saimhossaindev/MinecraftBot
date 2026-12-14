'use strict'

/**
 * Block hardness and tool rules for the blocks a survival bot meets early.
 * Values are vanilla hardness; unknown blocks default to 1.5 and any tool.
 * This table grows as later phases need more blocks.
 */

const HARDNESS = {
  bedrock: -1, barrier: -1, end_portal_frame: -1, command_block: -1,
  air: 0, cave_air: 0, void_air: 0, water: 100, lava: 100, fire: 0,
  dirt: 0.5, coarse_dirt: 0.5, rooted_dirt: 0.5, grass_block: 0.6,
  podzol: 0.5, mycelium: 0.6, mud: 0.5, clay: 0.6, sand: 0.5, red_sand: 0.5,
  gravel: 0.6, snow: 0.1, snow_block: 0.2, soul_sand: 0.5, soul_soil: 0.5,
  stone: 1.5, cobblestone: 2, mossy_cobblestone: 2, stone_bricks: 1.5,
  granite: 1.5, diorite: 1.5, andesite: 1.5, deepslate: 3, cobbled_deepslate: 3.5,
  tuff: 1.5, calcite: 0.75, dripstone_block: 1.5, basalt: 1.25, blackstone: 1.5,
  obsidian: 50, crying_obsidian: 50, netherrack: 0.4, end_stone: 3,
  coal_ore: 3, iron_ore: 3, copper_ore: 3, gold_ore: 3, redstone_ore: 3,
  lapis_ore: 3, diamond_ore: 3, emerald_ore: 3,
  deepslate_coal_ore: 4.5, deepslate_iron_ore: 4.5, deepslate_copper_ore: 4.5,
  deepslate_gold_ore: 4.5, deepslate_redstone_ore: 4.5, deepslate_lapis_ore: 4.5,
  deepslate_diamond_ore: 4.5, deepslate_emerald_ore: 4.5,
  nether_gold_ore: 3, nether_quartz_ore: 3, ancient_debris: 30, gilded_blackstone: 1.5,
  crafting_table: 2.5, furnace: 3.5, blast_furnace: 3.5, smoker: 3.5,
  chest: 2.5, trapped_chest: 2.5, barrel: 2.5, ender_chest: 22.5,
  glass: 0.3, ice: 0.5, packed_ice: 0.5, blue_ice: 2.8,
  leaves: 0.2, oak_leaves: 0.2, spruce_leaves: 0.2, birch_leaves: 0.2,
  jungle_leaves: 0.2, acacia_leaves: 0.2, dark_oak_leaves: 0.2,
  mangrove_leaves: 0.2, cherry_leaves: 0.2, azalea_leaves: 0.2,
  wheat: 0, carrots: 0, potatoes: 0, beetroots: 0, melon: 1, pumpkin: 1,
  sugar_cane: 0, bamboo: 1, cactus: 0.4, cobweb: 4, hay_block: 0.5,
  bookshelf: 1.5, ladder: 0.4, torch: 0, lantern: 3.5, campfire: 2,
  sandstone: 0.8, red_sandstone: 0.8, bricks: 2, terracotta: 1.25,
  iron_block: 5, gold_block: 3, diamond_block: 5, emerald_block: 5,
  copper_block: 3, netherite_block: 50, anvil: 5, enchanting_table: 5,
  brewing_stand: 0.5, cauldron: 2, hopper: 3, dispenser: 3.5, dropper: 3.5,
  piston: 1.5, sticky_piston: 1.5, tnt: 0, sponge: 0.6, wet_sponge: 0.6,
  glowstone: 0.3, sea_lantern: 0.3, shroomlight: 1, magma_block: 0.5,
  bone_block: 2, dried_kelp_block: 0.5, target: 0.5, beehive: 0.6, bee_nest: 0.6
}

function hardnessOf (name) {
  if (!name) return 1.5
  if (HARDNESS[name] != null) return HARDNESS[name]
  if (name.endsWith('_log') || name.endsWith('_wood') || name.endsWith('_stem') ||
    name.endsWith('_hyphae') || name.endsWith('_planks')) return 2
  if (name.endsWith('_leaves')) return 0.2
  if (name.endsWith('_ore')) return 3
  if (name.endsWith('_slab') || name.endsWith('_stairs') || name.endsWith('_wall')) return 1.5
  if (name.endsWith('_fence') || name.endsWith('_fence_gate') || name.endsWith('_door') ||
    name.endsWith('_trapdoor') || name.endsWith('_sign')) return 2
  if (name.endsWith('_bed')) return 0.2
  if (name.endsWith('_wool') || name.endsWith('_carpet')) return 0.8
  if (name.endsWith('_concrete_powder')) return 0.5
  if (name.endsWith('_concrete')) return 1.8
  if (name.endsWith('_terracotta')) return 1.25
  if (name.endsWith('_glass') || name.endsWith('_glass_pane')) return 0.3
  return 1.5
}

/** Which tool type mines this block correctly (drops + speed). */
function toolTypeFor (name) {
  if (!name) return null
  if (name.endsWith('_log') || name.endsWith('_wood') || name.endsWith('_planks') ||
    name.endsWith('_stem') || name.endsWith('_hyphae') || name.endsWith('_fence') ||
    name.endsWith('_fence_gate') || name.endsWith('_door') || name.endsWith('_trapdoor') ||
    ['crafting_table', 'chest', 'trapped_chest', 'barrel', 'bookshelf', 'ladder',
      'pumpkin', 'melon', 'bamboo', 'beehive', 'bee_nest', 'campfire'].includes(name)) return 'axe'
  if (['dirt', 'coarse_dirt', 'rooted_dirt', 'grass_block', 'podzol', 'mycelium',
    'mud', 'clay', 'sand', 'red_sand', 'gravel', 'snow', 'snow_block', 'soul_sand',
    'soul_soil', 'farmland', 'dirt_path'].includes(name)) return 'shovel'
  if (name.endsWith('_leaves') || ['hay_block', 'sponge', 'wet_sponge', 'target',
    'shroomlight', 'nether_wart_block', 'warped_wart_block'].includes(name)) return 'hoe'
  if (name.endsWith('_ore') || name.endsWith('_stone') ||
    ['stone', 'cobblestone', 'mossy_cobblestone', 'deepslate', 'cobbled_deepslate',
      'granite', 'diorite', 'andesite', 'tuff', 'calcite', 'dripstone_block', 'basalt',
      'blackstone', 'obsidian', 'crying_obsidian', 'netherrack', 'end_stone',
      'furnace', 'blast_furnace', 'smoker', 'anvil', 'enchanting_table', 'hopper',
      'dispenser', 'dropper', 'iron_block', 'gold_block', 'diamond_block',
      'emerald_block', 'copper_block', 'netherite_block', 'ancient_debris',
      'sandstone', 'red_sandstone', 'bricks', 'terracotta', 'bone_block',
      'magma_block', 'lantern', 'ender_chest', 'cauldron', 'brewing_stand'].includes(name)) return 'pickaxe'
  return null
}

/** Minimum pickaxe tier needed for a drop, or null. */
function requiredPickaxeTier (name) {
  if (['diamond_ore', 'deepslate_diamond_ore', 'emerald_ore', 'deepslate_emerald_ore',
    'gold_ore', 'deepslate_gold_ore', 'redstone_ore', 'deepslate_redstone_ore',
    'diamond_block', 'emerald_block', 'gold_block'].includes(name)) return 'iron'
  if (['iron_ore', 'deepslate_iron_ore', 'copper_ore', 'deepslate_copper_ore',
    'lapis_ore', 'deepslate_lapis_ore', 'iron_block', 'copper_block'].includes(name)) return 'stone'
  if (['obsidian', 'crying_obsidian', 'ancient_debris', 'netherite_block'].includes(name)) return 'diamond'
  return null
}

const TOOL_TIERS = {
  wooden: { speed: 2, level: 0 },
  stone: { speed: 4, level: 1 },
  iron: { speed: 6, level: 2 },
  diamond: { speed: 8, level: 3 },
  netherite: { speed: 9, level: 4 },
  golden: { speed: 12, level: 0 }
}
const TIER_LEVEL = { wooden: 0, stone: 1, iron: 2, diamond: 3, netherite: 4 }

function parseTool (itemName) {
  if (!itemName) return null
  const match = itemName.match(/^(wooden|stone|iron|diamond|netherite|golden)_(pickaxe|axe|shovel|hoe|sword)$/)
  if (!match) return null
  return { tier: match[1], type: match[2], speed: TOOL_TIERS[match[1]].speed, level: TOOL_TIERS[match[1]].level }
}

/**
 * Ticks needed to break a block with the given held item (vanilla formula).
 * Returns Infinity for unbreakable blocks.
 */
function breakTicks (blockName, heldItemName) {
  const hardness = hardnessOf(blockName)
  if (hardness < 0) return Infinity
  if (hardness === 0) return 1
  const neededType = toolTypeFor(blockName)
  const tool = parseTool(heldItemName)
  const correctTool = !neededType || (tool && tool.type === neededType)
  const requiredTier = requiredPickaxeTier(blockName)
  // Wood/dirt drop with any tool (or hand); stone/ores need a pickaxe,
  // and some ores need a minimum pickaxe tier.
  const canHarvest = requiredTier
    ? Boolean(tool && tool.type === 'pickaxe' && tool.level >= TIER_LEVEL[requiredTier])
    : neededType === 'pickaxe'
      ? Boolean(tool && tool.type === 'pickaxe')
      : true
  const speed = correctTool && tool ? tool.speed : 1
  const damagePerTick = speed / hardness / (canHarvest ? 30 : 100)
  return Math.max(1, Math.ceil(1 / damagePerTick))
}

module.exports = { hardnessOf, toolTypeFor, requiredPickaxeTier, parseTool, breakTicks, TOOL_TIERS }
