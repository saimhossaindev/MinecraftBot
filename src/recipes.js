'use strict'

/**
 * Core survival recipes (shaped patterns) and smelting.
 * Ingredient values can be a name, or an array of acceptable alternatives
 * (e.g. any planks). Patterns are rows of characters; space = empty.
 */

const PLANKS = ['oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks',
  'acacia_planks', 'dark_oak_planks', 'mangrove_planks', 'cherry_planks',
  'pale_oak_planks', 'bamboo_planks', 'crimson_planks', 'warped_planks']
const LOGS = ['oak_log', 'spruce_log', 'birch_log', 'jungle_log', 'acacia_log',
  'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log',
  'crimson_stem', 'warped_stem', 'stripped_oak_log', 'stripped_spruce_log',
  'stripped_birch_log', 'stripped_jungle_log', 'stripped_acacia_log',
  'stripped_dark_oak_log']
const COBBLE = ['cobblestone', 'cobbled_deepslate', 'blackstone']
const WOOL = ['white_wool', 'orange_wool', 'magenta_wool', 'light_blue_wool',
  'yellow_wool', 'lime_wool', 'pink_wool', 'gray_wool', 'light_gray_wool',
  'cyan_wool', 'purple_wool', 'blue_wool', 'brown_wool', 'green_wool',
  'red_wool', 'black_wool']

function toolRecipes (material, prefix) {
  return {
    [`${prefix}_pickaxe`]: { pattern: ['MMM', ' S ', ' S '], key: { M: material, S: 'stick' }, count: 1 },
    [`${prefix}_axe`]: { pattern: ['MM', 'MS', ' S'], key: { M: material, S: 'stick' }, count: 1 },
    [`${prefix}_shovel`]: { pattern: ['M', 'S', 'S'], key: { M: material, S: 'stick' }, count: 1 },
    [`${prefix}_sword`]: { pattern: ['M', 'M', 'S'], key: { M: material, S: 'stick' }, count: 1 },
    [`${prefix}_hoe`]: { pattern: ['MM', ' S', ' S'], key: { M: material, S: 'stick' }, count: 1 }
  }
}

function armorRecipes (material, prefix) {
  return {
    [`${prefix}_helmet`]: { pattern: ['MMM', 'M M'], key: { M: material }, count: 1 },
    [`${prefix}_chestplate`]: { pattern: ['M M', 'MMM', 'MMM'], key: { M: material }, count: 1 },
    [`${prefix}_leggings`]: { pattern: ['MMM', 'M M', 'M M'], key: { M: material }, count: 1 },
    [`${prefix}_boots`]: { pattern: ['M M', 'M M'], key: { M: material }, count: 1 }
  }
}

const RECIPES = {
  oak_planks: { pattern: ['L'], key: { L: LOGS }, count: 4 },
  stick: { pattern: ['P', 'P'], key: { P: PLANKS }, count: 4 },
  crafting_table: { pattern: ['PP', 'PP'], key: { P: PLANKS }, count: 1 },
  furnace: { pattern: ['CCC', 'C C', 'CCC'], key: { C: COBBLE }, count: 1 },
  chest: { pattern: ['PPP', 'P P', 'PPP'], key: { P: PLANKS }, count: 1 },
  torch: { pattern: ['C', 'S'], key: { C: ['coal', 'charcoal'], S: 'stick' }, count: 4 },
  bed: { pattern: ['WWW', 'PPP'], key: { W: WOOL, P: PLANKS }, count: 1 },
  bucket: { pattern: ['I I', ' I '], key: { I: 'iron_ingot' }, count: 1 },
  shield: { pattern: ['PIP', 'PPP', ' P '], key: { P: PLANKS, I: 'iron_ingot' }, count: 1 },
  iron_block: { pattern: ['III', 'III', 'III'], key: { I: 'iron_ingot' }, count: 1 },
  gold_block: { pattern: ['GGG', 'GGG', 'GGG'], key: { G: 'gold_ingot' }, count: 1 },
  diamond_block: { pattern: ['DDD', 'DDD', 'DDD'], key: { D: 'diamond' }, count: 1 },
  ladder: { pattern: ['S S', 'SSS', 'S S'], key: { S: 'stick' }, count: 3 },
  boat: { pattern: ['P P', 'PPP'], key: { P: PLANKS }, count: 1 },
  bowl: { pattern: ['P P', ' P '], key: { P: PLANKS }, count: 4 },
  ...toolRecipes(PLANKS, 'wooden'),
  ...toolRecipes(COBBLE, 'stone'),
  ...toolRecipes('iron_ingot', 'iron'),
  ...toolRecipes('gold_ingot', 'golden'),
  ...toolRecipes('diamond', 'diamond'),
  ...armorRecipes('leather', 'leather'),
  ...armorRecipes('iron_ingot', 'iron'),
  ...armorRecipes('gold_ingot', 'golden'),
  ...armorRecipes('diamond', 'diamond')
}

// Planks of any wood share the oak_planks recipe shape; map requests.
const RECIPE_ALIASES = Object.fromEntries(
  PLANKS.filter(name => name !== 'oak_planks').map(name => [name, 'oak_planks']))

function recipeFor (itemName) {
  const name = String(itemName).replace(/^minecraft:/, '')
  return RECIPES[name] || RECIPES[RECIPE_ALIASES[name]] || null
}

/** Ingredient counts needed for one craft: [{names:[...], count}] */
function ingredientNeeds (recipe) {
  const needs = new Map()
  for (const row of recipe.pattern) {
    for (const char of row) {
      if (char === ' ') continue
      const ingredient = recipe.key[char]
      const names = Array.isArray(ingredient) ? ingredient : [ingredient]
      const key = names.join('|')
      if (!needs.has(key)) needs.set(key, { names, count: 0 })
      needs.get(key).count += 1
    }
  }
  return [...needs.values()]
}

function fitsInventoryGrid (recipe) {
  return recipe.pattern.length <= 2 &&
    recipe.pattern.every(row => row.length <= 2)
}

/** input name -> {output, seconds} */
const SMELTING = {
  raw_iron: { output: 'iron_ingot', seconds: 10 },
  iron_ore: { output: 'iron_ingot', seconds: 10 },
  deepslate_iron_ore: { output: 'iron_ingot', seconds: 10 },
  raw_gold: { output: 'gold_ingot', seconds: 10 },
  gold_ore: { output: 'gold_ingot', seconds: 10 },
  deepslate_gold_ore: { output: 'gold_ingot', seconds: 10 },
  raw_copper: { output: 'copper_ingot', seconds: 10 },
  copper_ore: { output: 'copper_ingot', seconds: 10 },
  deepslate_copper_ore: { output: 'copper_ingot', seconds: 10 },
  sand: { output: 'glass', seconds: 10 },
  red_sand: { output: 'glass', seconds: 10 },
  cobblestone: { output: 'stone', seconds: 10 },
  clay_ball: { output: 'brick', seconds: 10 },
  netherrack: { output: 'nether_brick', seconds: 10 },
  oak_log: { output: 'charcoal', seconds: 10 },
  spruce_log: { output: 'charcoal', seconds: 10 },
  birch_log: { output: 'charcoal', seconds: 10 },
  jungle_log: { output: 'charcoal', seconds: 10 },
  acacia_log: { output: 'charcoal', seconds: 10 },
  dark_oak_log: { output: 'charcoal', seconds: 10 },
  beef: { output: 'cooked_beef', seconds: 10 },
  porkchop: { output: 'cooked_porkchop', seconds: 10 },
  chicken: { output: 'cooked_chicken', seconds: 10 },
  mutton: { output: 'cooked_mutton', seconds: 10 },
  rabbit: { output: 'cooked_rabbit', seconds: 10 },
  potato: { output: 'baked_potato', seconds: 10 },
  cod: { output: 'cooked_cod', seconds: 10 },
  salmon: { output: 'cooked_salmon', seconds: 10 }
}

/** Fuel burn time in items smelted per unit. */
const FUELS = {
  coal: 8, charcoal: 8, coal_block: 80, lava_bucket: 100,
  oak_planks: 1.5, spruce_planks: 1.5, birch_planks: 1.5, jungle_planks: 1.5,
  acacia_planks: 1.5, dark_oak_planks: 1.5, oak_log: 1.5, spruce_log: 1.5,
  birch_log: 1.5, jungle_log: 1.5, acacia_log: 1.5, dark_oak_log: 1.5,
  stick: 0.5, crafting_table: 1.5, chest: 1.5, wooden_pickaxe: 1,
  wooden_axe: 1, wooden_shovel: 1, wooden_sword: 1, wooden_hoe: 1
}

module.exports = {
  RECIPES, recipeFor, ingredientNeeds, fitsInventoryGrid,
  SMELTING, FUELS, PLANKS, LOGS, COBBLE
}
