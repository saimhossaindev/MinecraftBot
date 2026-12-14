'use strict'

/**
 * Hierarchical planner.
 * Level 1 long-term goal -> Level 2 strategic objective -> Level 3 tasks -> Level 4 actions.
 * Deterministic survival rules always outrank the objective and any LLM advice:
 * the LLM (optional, Phase 9) may suggest objectives, it never overrides safety.
 */

function task (type, title, actions, extra = {}) {
  return {
    type,
    title,
    actions, // Level 4 game actions, executed by specialist modules
    preconditions: extra.preconditions || [],
    expectedResult: extra.expectedResult || title,
    timeoutSeconds: extra.timeoutSeconds || 300,
    recovery: extra.recovery || 'Re-observe the world and replan'
  }
}

function plan (situation, memory = null, config = {}) {
  const survival = config.survival || {}
  const lowHealth = survival.lowHealth ?? 6
  const lowFood = survival.lowFood ?? 6
  const goal = (memory && memory.data && memory.data.objective) || 'Start a survival adventure'
  const why = []
  let objective
  let tasks

  const learned = type => {
    if (!memory || typeof memory.successRate !== 'function') return null
    const rate = memory.successRate(type)
    return rate == null ? null : Math.round(rate * 100)
  }

  if (!situation.connected) {
    objective = 'Connect to the authorized server'
    tasks = [task('connect', 'Connect and spawn safely', ['connect', 'wait_for_spawn', 'observe_surroundings'],
      { timeoutSeconds: 120, recovery: 'Back off and reconnect; pause if human verification is required' })]
    why.push('Not connected yet, so nothing else can happen.')
  } else if (situation.nearLava) {
    objective = 'Escape lava danger immediately'
    tasks = [task('escape', 'Move away from lava to solid ground', ['find_safe_ground', 'move_to_safety'],
      { timeoutSeconds: 60, recovery: 'Jump and move toward the nearest non-lava block' })]
    why.push('Lava nearby is an immediate death risk.')
  } else if (situation.health != null && situation.health <= lowHealth) {
    objective = 'Survive: retreat and recover health'
    tasks = [
      task('escape', 'Retreat from threats', ['break_line_of_sight', 'move_to_safety'], { timeoutSeconds: 120 }),
      task('heal', 'Eat and wait for health regeneration', ['eat_best_food', 'wait_until_health_above_14'],
        { timeoutSeconds: 300, recovery: 'If no food, gather food only in a safe area' })
    ]
    why.push(`Health is ${situation.health}/20, below the safe limit of ${lowHealth}.`)
  } else if (situation.threatLevel >= 60 && !situation.hasSword) {
    objective = 'Avoid combat while unarmed'
    tasks = [task('escape', 'Keep distance from hostile mobs', ['move_away_from_threats', 'find_lit_area'],
      { timeoutSeconds: 180 })]
    why.push(`Threat level ${situation.threatLevel} with no sword: fighting is a bad trade.`)
  } else if ((situation.food != null && situation.food <= Math.max(lowFood, 10)) ||
    (situation.inventoryKnown && situation.foodCount === 0 &&
      situation.food != null && situation.food < 16 &&
      (situation.hasWoodenPickaxe || situation.hasStonePickaxe ||
       situation.hasIronPickaxe || situation.hasDiamondPickaxe))) {
    objective = 'Obtain and eat food'
    tasks = [
      task('gather_food', 'Find a safe food source', ['scan_for_animals_and_crops', 'collect_food'],
        { timeoutSeconds: 180, recovery: 'Try a different area; remember this area had no food' }),
      task('eat', 'Eat until hunger is safe', ['eat_best_food'])
    ]
    why.push(situation.foodCount === 0
      ? 'No food in inventory. Hunger will stop health regeneration.'
      : `Hunger is ${situation.food}/20, below the safe limit of ${lowFood}.`)
  } else if (situation.isNight && !situation.hasShelter && survival.avoidNightTravel !== false) {
    objective = 'Survive the night in shelter'
    tasks = [
      task('shelter', 'Build or enter a lit temporary shelter',
        ['find_shelter_spot', 'place_blocks_and_torches', 'wait_until_morning'],
        { timeoutSeconds: 240, recovery: 'Dig a 2-block hole and seal it until morning' })
    ]
    why.push('Night without shelter means hostile mobs. Waiting is safer than travelling.')
  } else if (!situation.inventoryKnown) {
    objective = 'Observe the world and inventory'
    tasks = [task('observe_world', 'Load chunks, inventory and nearby blocks/entities',
      ['wait_for_chunks', 'read_inventory', 'scan_surroundings'], { timeoutSeconds: 180 })]
    why.push('In game, but the world/inventory layer has not reported yet, so progression decisions would be guesses.')
  } else if (situation.inventoryFull) {
    objective = 'Free inventory space'
    tasks = [task('storage', 'Deposit valuables in a chest at base',
      ['return_to_base', 'deposit_valuables', 'keep_food_tools_torches'],
      { timeoutSeconds: 180, recovery: 'Craft and place a chest where it is safe' })]
    why.push('A full inventory wastes every new resource found.')
  } else if (situation.logCount < 4 && situation.plankCount < 16 &&
    !situation.hasWoodenPickaxe && !situation.hasStonePickaxe &&
    !situation.hasIronPickaxe && !situation.hasDiamondPickaxe) {
    objective = 'Collect wood and start tool progression'
    tasks = [
      task('gather_wood', 'Chop at least 4 logs', ['find_tree', 'chop_logs', 'collect_drops'],
        { timeoutSeconds: 180, recovery: 'Explore in a spiral until trees are found; remember the spot' }),
      task('craft_basics', 'Craft planks, sticks and a crafting table',
        ['craft_planks', 'craft_sticks', 'craft_table'])
    ]
    why.push('Wood unlocks every later tool. Nothing else progresses without it.')
  } else if (!situation.hasWoodenPickaxe && !situation.hasStonePickaxe && !situation.hasIronPickaxe) {
    objective = 'Craft a wooden pickaxe, then upgrade to stone'
    tasks = [
      task('craft_tool', 'Craft a wooden pickaxe', ['use_crafting_table', 'craft_wooden_pickaxe']),
      task('mine_stone', 'Mine at least 8 cobblestone', ['find_stone', 'mine_cobblestone', 'collect_drops'],
        { timeoutSeconds: 180 }),
      task('craft_tool', 'Craft stone pickaxe and sword', ['craft_stone_pickaxe', 'craft_stone_sword'])
    ]
    why.push('Stone tools mine faster and a sword makes night and caves survivable.')
  } else if (!situation.hasIronPickaxe && situation.ironIngots < 3) {
    objective = 'Obtain iron equipment'
    tasks = [
      task('prepare_mining', 'Prepare food, torches and a spare pickaxe',
        ['check_food', 'craft_torches', 'craft_spare_pickaxe']),
      task('mine_iron', 'Explore a cave or strip-mine for iron ore',
        ['find_cave_or_mine', 'place_torches', 'mine_iron_ore', 'avoid_lava', 'collect_drops'],
        { timeoutSeconds: 1800, recovery: 'Retreat along torch trail if health, food or tools run low' }),
      task('smelt', 'Smelt iron and craft an iron pickaxe', ['craft_furnace', 'smelt_iron', 'craft_iron_pickaxe'])
    ]
    why.push('Iron pickaxe is required for diamond, gold and redstone ores.')
  } else if (!situation.hasArmor && situation.ironIngots >= 5) {
    objective = 'Craft armor before deep mining'
    tasks = [task('craft_armor', 'Craft the best armor available materials allow',
      ['check_materials', 'craft_armor_pieces', 'equip_armor'])]
    why.push('Armor turns fatal mistakes into survivable ones.')
  } else if (situation.diamonds < 3 && !situation.hasDiamondPickaxe) {
    objective = 'Mine diamonds safely'
    tasks = [
      task('prepare_mining', 'Prepare full food, torches, shield and spare tools',
        ['check_food', 'craft_torches', 'equip_shield']),
      task('mine_diamonds', 'Mine at a version-appropriate deep level, avoiding lava',
        ['descend_safely', 'branch_mine', 'place_torches', 'mine_diamond_ore', 'collect_drops'],
        { timeoutSeconds: 3600, recovery: 'Return to base when food, health, durability or space runs low' }),
      task('craft_tool', 'Craft a diamond pickaxe', ['return_to_base', 'craft_diamond_pickaxe'])
    ]
    why.push('Equipment, food and armor are ready, so diamond mining is now a good risk.')
  } else {
    objective = 'Expand the base and long-term resources'
    tasks = [
      task('base', 'Improve base: storage, lighting, farm',
        ['organize_chests', 'place_lighting', 'plant_farm'], { timeoutSeconds: 1800 }),
      task('explore', 'Explore and remember useful locations',
        ['explore_new_direction', 'record_landmarks', 'return_before_night'], { timeoutSeconds: 1800 })
    ]
    why.push('Core survival and equipment goals are met; growth is the best use of time.')
  }

  for (const t of tasks) {
    const rate = learned(t.type)
    if (rate != null) {
      t.learnedSuccessRate = rate
      if (rate < 40) t.recovery += ` (learned: this task succeeded only ${rate}% before, so change area or method)`
    }
  }

  return {
    goal,
    objective,
    tasks,
    explanation: why.join(' '),
    situationSummary: {
      health: situation.health, food: situation.food,
      threatLevel: situation.threatLevel, isNight: situation.isNight,
      foodCount: situation.foodCount, diamonds: situation.diamonds
    },
    plannedAt: new Date().toISOString()
  }
}

module.exports = { plan }
