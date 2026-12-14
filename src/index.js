'use strict'
const fs = require('fs')
const path = require('path')
const { ROOT, loadConfig, loadDotEnv, maskedSummary } = require('./config')
const { AiAdvisor } = require('./ai')
const { Autonomy } = require('./autonomy')
const { Brain } = require('./brain')
const { WorldMemory } = require('./world-memory')
const { Logger } = require('./logger')
const { Memory } = require('./memory')
const { SafetyController } = require('./safety')
const { observe } = require('./observer')
const { plan } = require('./planner')
const { TaskScheduler } = require('./task-scheduler')
const { ConnectionManager } = require('./protocol/connection-manager')
const { Updater } = require('./updater')
const { createDashboard } = require('./dashboard/server')

/**
 * Kit Minecraft AI — Phase 2: login protocol.
 * Wires together: config, logger, memory, safety, observer, planner,
 * task scheduler, connection manager (raw protocol), auto-updater, dashboard.
 * Specialist in-game modules (movement, mining, combat, crafting) register
 * their task handlers here as each phase lands; until a handler exists the
 * scheduler reports that honestly instead of faking success.
 */

function createBot ({ configPath, dataDir } = {}) {
  loadDotEnv()
  const config = loadConfig(configPath)
  const data = dataDir || config.dataDir || path.join(ROOT, 'data')
  fs.mkdirSync(data, { recursive: true })

  const logger = new Logger(path.join(ROOT, 'logs'))
  const memory = new Memory(path.join(data, 'memory.json'))
  const worldMemory = new WorldMemory(path.join(data, 'world-memory.json'))
  let lastWorldRecordAt = 0
  if (!memory.data.objective && config.bot.objective) memory.setObjective(config.bot.objective)

  for (const warning of config.warnings || []) logger.warn('config', warning)
  logger.info('config', `Settings: ${JSON.stringify(maskedSummary(config))}`)
  const ai = new AiAdvisor({ config, logger })
  if (ai.enabled) logger.info('ai', `AI advisor on: ${config.ai.provider} / ${config.ai.model}`)

  const safety = new SafetyController()
  const scheduler = new TaskScheduler({ memory, safety, logger })

  // Latest world snapshot from the protocol/world layer.
  let snapshot = { connected: false, inventory: {}, entities: [], nearbyBlocks: [] }
  let currentPlan = null
  let lastReplanAt = 0
  let replanTimer = null
  function updateSnapshot (next) {
    const wasConnected = snapshot.connected
    snapshot = { ...snapshot, ...next }
    if (snapshot.connected && snapshot.position && Date.now() - lastWorldRecordAt > 10000) {
      lastWorldRecordAt = Date.now()
      worldMemory.recordPosition(snapshot.position)
      const situationNow = observe(snapshot)
      for (const opportunity of situationNow.opportunities.slice(0, 3)) {
        if (opportunity.position) worldMemory.recordResource(opportunity.position, opportunity.name)
      }
      for (const threat of situationNow.threats) {
        if (threat.distance != null && threat.distance < 6) {
          worldMemory.recordDanger(snapshot.position, `${threat.name} close`)
          break
        }
      }
      worldMemory.save()
    }
    // Connection changes replan immediately; other live events at most every
    // 2 seconds, with a trailing replan so the dashboard never goes stale.
    if (snapshot.connected !== wasConnected || Date.now() - lastReplanAt > 2000) {
      replan('world update')
    } else if (!replanTimer) {
      replanTimer = setTimeout(() => { replanTimer = null; replan('world update') }, 2100)
      if (replanTimer.unref) replanTimer.unref()
    }
  }
  const connection = new ConnectionManager({
    config, logger, safety,
    onSnapshot: next => updateSnapshot(next),
    onPlayerChat: chat => handleOwnerChat(chat)
  })

  // Planner task handlers (Phase 5): real collection modules.
  const requireInGame = () => {
    if (!connection.client || connection.client.state !== 'play') {
      throw new Error('Bot is not in game')
    }
    return connection.client
  }
  scheduler.register('collect_wood', async () => {
    const result = await requireInGame().collector.collectWood(8)
    if (result.collected === 0) throw new Error(result.reason)
    return result
  })
  scheduler.register('mine_stone', async () => {
    const result = await requireInGame().collector.mineStone(16)
    if (result.collected === 0) throw new Error(result.reason)
    return result
  })
  scheduler.register('gather_food', async () => {
    const result = await requireInGame().collector.gatherFood({ count: 3 })
    if (result.collected === 0) throw new Error(result.reason)
    return result
  })
  scheduler.register('eat_food', async () => {
    const eaten = await requireInGame().actions.eat()
    if (!eaten) throw new Error('No food in inventory')
    return { eaten }
  })
  scheduler.register('gather_wood', async () => {
    const client = requireInGame()
    const logs = Object.entries(client.inventory.countsByName())
      .filter(([name]) => /_log$/.test(name)).reduce((a, [, c]) => a + c, 0)
    if (logs >= 6) return { collected: 0, skipped: true, reason: `already have ${logs} logs` }
    const result = await client.collector.collectWood(Math.max(1, 8 - logs))
    if (result.collected === 0 && logs === 0) throw new Error(result.reason)
    return result
  })
  scheduler.register('eat', async () => {
    const eaten = await requireInGame().actions.eat()
    if (!eaten) throw new Error('No food in inventory')
    return { eaten }
  })
  scheduler.register('craft_basics', async () => {
    const client = requireInGame()
    await client.crafter.ensureItem('crafting_table', 1)
    await client.crafter.ensureItem('stick', 4).catch(() => null)
    await client.crafter.ensureItem('wooden_pickaxe', 1)
    return { inventory: client.inventory.summary().items }
  })
  scheduler.register('craft_tool', async () => requireInGame().crafter.upgradeEquipment())
  scheduler.register('craft_armor', async () => {
    const client = requireInGame()
    for (const piece of ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']) {
      if (client.inventory.countOf(piece) === 0) {
        await client.crafter.craft(piece, 1).catch(() => null)
      }
    }
    const equipped = await client.crafter.equipArmor()
    if (!equipped.length) throw new Error('No armor crafted or equipped (need iron/leather)')
    return { equipped }
  })
  scheduler.register('smelt', async () => {
    const client = requireInGame()
    const input = client.inventory.countOf('raw_iron') > 0 ? 'raw_iron' : 'iron_ore'
    const count = Math.min(client.inventory.countOf(input), 8)
    if (count === 0) throw new Error('No iron to smelt')
    const result = await client.crafter.smelt(input, count)
    await client.crafter.ensureItem('iron_pickaxe', 1).catch(() => null)
    return result
  })
  scheduler.register('mine_iron', async () => {
    const client = requireInGame()
    const result = await client.miner.mineFor('iron', 8)
    if (result.collected === 0) throw new Error(result.reason)
    return result
  })
  scheduler.register('mine_diamonds', async () => {
    const client = requireInGame()
    const result = await client.miner.mineFor('diamond', 3)
    if (result.collected === 0) throw new Error(result.reason)
    return result
  })
  scheduler.register('prepare_mining', async () => {
    const client = requireInGame()
    if (client.inventory.countOf('torch') < 8) {
      await client.crafter.craft('torch', 8).catch(() => null)
    }
    await client.actions.eat().catch(() => null)
    return { torches: client.inventory.countOf('torch'), food: client.food }
  })
  scheduler.register('heal', async () => {
    const client = requireInGame()
    const eaten = await client.actions.eat().catch(() => null)
    const deadline = Date.now() + 60000
    while ((client.health ?? 20) < 14 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 2000))
      if ((client.food ?? 20) < 18) await client.actions.eat().catch(() => null)
    }
    return { eaten, health: client.health }
  })
  scheduler.register('escape', async () => requireInGame().combat.flee())
  scheduler.register('defend', async () => requireInGame().combat.defend())
  scheduler.register('fight', async () => requireInGame().combat.fight())
  scheduler.register('shelter', async () => requireInGame().combat.shelter())
  scheduler.register('storage', async () => requireInGame().builder.depositValuables())
  scheduler.register('base', async () => {
    const client = requireInGame()
    const lighting = await client.builder.lightBase().catch(() => ({ torchesPlaced: 0 }))
    const storage = await client.builder.depositValuables().catch(error => ({ error: error.message }))
    return { lighting, storage }
  })
  scheduler.register('explore', async () => {
    const client = requireInGame()
    const position = client.physics.position
    const angle = Math.random() * Math.PI * 2
    const goal = {
      x: position.x + Math.cos(angle) * 48,
      y: position.y,
      z: position.z + Math.sin(angle) * 48
    }
    await client.goto(goal, { radius: 3, timeoutMs: 120000 }).catch(() => null)
    worldMemory.recordPosition(client.physics.position)
    worldMemory.save()
    return { exploredTo: client.physics.position }
  })
  scheduler.register('connect', async () => connection.connectBot())
  scheduler.register('observe_world', async () => {
    const client = requireInGame()
    if (!client.inventory.known || client.world.chunks.size === 0) {
      throw new Error('World/inventory not loaded yet')
    }
    return client.world.summary(client.position)
  })

  function handleOwnerChat ({ senderName, message }) {
    const owner = (config.bot.owner || '').toLowerCase()
    if (!owner || !senderName || senderName.toLowerCase() !== owner) return
    const text = String(message || '').trim()
    const lower = text.toLowerCase()
    const reply = msg => { try { connection.sendChat(msg) } catch { /* not in game */ } }
    logger.info('owner', `Owner chat: ${text}`)
    try {
      if (lower === 'come' || lower === 'come here') {
        const player = [...connection.client.world.players.values()]
          .find(p => p.name?.toLowerCase() === owner)
        const entity = player && [...connection.client.world.entities.values()]
          .find(e => e.uuid === player.uuid)
        if (!entity) { reply('I cannot see you yet.'); return }
        reply('Coming to you.')
        connection.goto(entity.position, { radius: 2 })
          .then(() => reply('I am here.'))
          .catch(error => reply(`Could not reach you: ${error.message}`))
      } else if (lower === 'follow' || lower === 'follow me') {
        connection.followOwner()
        reply('Following you.')
      } else if (lower === 'stop') {
        connection.stopMoving()
        reply('Stopped.')
      } else if (lower.startsWith('goto ')) {
        const parts = lower.split(/\s+/).slice(1).map(Number)
        if (parts.length !== 3 || parts.some(Number.isNaN)) { reply('Use: goto x y z'); return }
        reply(`Going to ${parts.join(', ')}.`)
        connection.goto({ x: parts[0], y: parts[1], z: parts[2] })
          .then(() => reply('Arrived.'))
          .catch(error => reply(`Could not get there: ${error.message}`))
      } else if (lower === 'pos' || lower === 'position' || lower === 'where are you') {
        const pos = connection.client?.position
        reply(pos ? `I am at ${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)}.` : 'Not in game.')
      } else if (lower === 'health') {
        reply(`Health ${connection.client?.health ?? '?'}/20, food ${connection.client?.food ?? '?'}/20.`)
      } else if (lower === 'inventory') {
        const items = connection.client?.inventory.summary().items || []
        reply(items.length ? items.map(i => `${i.name} x${i.count}`).join(', ') : 'My inventory is empty.')
      } else if (lower.startsWith('collect wood') || lower === 'get wood' || lower === 'chop wood') {
        const count = Number(lower.split(/\s+/).pop()) || 8
        reply(`Collecting ${count} wood.`)
        connection.client.collector.collectWood(count)
          .then(r => reply(`Collected ${r.collected} wood. ${r.reason === 'done' ? '' : r.reason}`))
          .catch(error => reply(`Wood failed: ${error.message}`))
      } else if (lower.startsWith('mine stone') || lower === 'get stone') {
        const count = Number(lower.split(/\s+/).pop()) || 16
        reply(`Mining ${count} stone.`)
        connection.client.collector.mineStone(count)
          .then(r => reply(`Mined ${r.collected} stone. ${r.reason === 'done' ? '' : r.reason}`))
          .catch(error => reply(`Stone failed: ${error.message}`))
      } else if (lower === 'get food' || lower === 'gather food' || lower === 'hunt') {
        reply('Hunting for food.')
        connection.client.collector.gatherFood({ count: 3 })
          .then(r => reply(`Got ${r.collected} meat. ${r.reason === 'done' ? '' : r.reason}`))
          .catch(error => reply(`Food failed: ${error.message}`))
      } else if (lower.startsWith('craft ')) {
        const parts = lower.split(/\s+/)
        const item = parts[1]
        const count = Number(parts[2]) || 1
        reply(`Crafting ${count} ${item}.`)
        connection.client.crafter.craft(item, count)
          .then(r => reply(`Crafted ${r.made} ${r.item}. Total ${r.total}.`))
          .catch(error => reply(`Craft failed: ${error.message}`))
      } else if (lower.startsWith('smelt ')) {
        const parts = lower.split(/\s+/)
        const item = parts[1]
        const count = Number(parts[2]) || 1
        reply(`Smelting ${count} ${item}.`)
        connection.client.crafter.smelt(item, count)
          .then(r => reply(`Smelted ${r.made} ${r.output}.`))
          .catch(error => reply(`Smelt failed: ${error.message}`))
      } else if (lower === 'upgrade' || lower === 'upgrade equipment' || lower === 'craft tools') {
        reply('Upgrading equipment.')
        connection.client.crafter.upgradeEquipment()
          .then(r => reply(`Upgraded: ${r.upgraded.join(', ') || 'nothing new'}.`))
          .catch(error => reply(`Upgrade failed: ${error.message}`))
      } else if (/^mine (iron|coal|diamond|gold|copper|lapis|redstone|emerald)/.test(lower)) {
        const parts = lower.split(/\s+/)
        const resource = parts[1]
        const count = Number(parts[2]) || 8
        reply(`Mining ${count} ${resource}.`)
        connection.client.miner.mineFor(resource, count)
          .then(r => reply(`Mined ${r.collected} ${resource}. ${r.reason === 'done' ? '' : r.reason}`))
          .catch(error => reply(`Mining failed: ${error.message}`))
      } else if (lower.startsWith('staircase') || lower.startsWith('dig down')) {
        const targetY = Number(lower.split(/\s+/).pop())
        if (!Number.isFinite(targetY)) { reply('Usage: staircase <y>'); return }
        reply(`Digging staircase down to y=${targetY}.`)
        connection.client.miner.staircaseDown(targetY)
          .then(r => reply(`Staircase: ${r.steps} steps, now y=${r.y}. ${r.reason === 'done' ? '' : r.reason}`))
          .catch(error => reply(`Staircase failed: ${error.message}`))
      } else if (lower.startsWith('strip mine') || lower.startsWith('stripmine')) {
        const length = Number(lower.split(/\s+/).pop()) || 32
        reply(`Strip mining ${length} blocks.`)
        connection.client.miner.stripMine(length)
          .then(r => reply(`Strip mine: ${r.dug} blocks, ${r.oresMined} ore. ${r.reason === 'done' ? '' : r.reason}`))
          .catch(error => reply(`Strip mine failed: ${error.message}`))
      } else if (lower === 'scan ores' || lower === 'ores') {
        const veins = connection.client.miner.scanOres()
        reply(veins.length
          ? veins.slice(0, 5).map(v => `${v.ore} x${v.blocks.length}`).join(', ')
          : 'No ores visible nearby.')
      } else if (lower === 'set home' || lower === 'set base') {
        const home = connection.client.miner.setHome()
        reply(`Home set at ${Math.floor(home.x)}, ${Math.floor(home.y)}, ${Math.floor(home.z)}.`)
      } else if (lower === 'go home' || lower === 'return home' || lower === 'return to base') {
        reply('Returning home.')
        connection.client.miner.returnHome()
          .then(() => reply('Back home.'))
          .catch(error => reply(`Return failed: ${error.message}`))
      } else if (lower === 'fight' || lower === 'attack') {
        reply('Fighting hostiles.')
        connection.client.combat.fight()
          .then(result => reply(`Combat ${result.result}: ${result.hits} hits, ${result.kills} kills.`))
          .catch(error => reply(`Fight failed: ${error.message}`))
      } else if (lower === 'flee' || lower === 'run' || lower === 'retreat') {
        reply('Fleeing!')
        connection.client.combat.flee()
          .then(result => reply(`Escaped. ${result.threats} hostiles still near.`))
          .catch(error => reply(`Flee failed: ${error.message}`))
      } else if (lower === 'defend') {
        connection.client.combat.defend()
          .then(result => reply(`Defend: ${result.action} (${result.reason}).`))
          .catch(error => reply(`Defend failed: ${error.message}`))
      } else if (lower === 'guard' || lower === 'guard on') {
        connection.client.combat.setGuard(true)
        reply('Guard mode ON. I will fight or flee from hostiles automatically.')
      } else if (lower === 'guard off') {
        connection.client.combat.setGuard(false)
        reply('Guard mode OFF.')
      } else if (lower === 'shelter' || lower === 'hide') {
        reply('Building emergency shelter.')
        connection.client.combat.shelter()
          .then(result => reply(`Sheltered (${result.blocksPlaced} blocks).`))
          .catch(error => reply(`Shelter failed: ${error.message}`))
      } else if (lower === 'build hut' || lower === 'build base' || lower === 'hut') {
        reply('Building hut.')
        connection.client.builder.buildHut()
          .then(result => reply(`Hut built: ${result.blocksPlaced}/${result.total} blocks${result.chestPlaced ? ', chest inside' : ''}.`))
          .catch(error => reply(`Build failed: ${error.message}`))
      } else if (lower === 'build wall' || lower === 'wall') {
        reply('Building perimeter wall.')
        connection.client.builder.buildWall()
          .then(result => reply(`Wall built: ${result.blocksPlaced}/${result.total} blocks.`))
          .catch(error => reply(`Wall failed: ${error.message}`))
      } else if (lower === 'build farm' || lower === 'farm') {
        reply('Building farm.')
        connection.client.builder.buildFarm()
          .then(result => reply(`Farm: tilled ${result.tilled}, planted ${result.planted} ${result.seeds}.`))
          .catch(error => reply(`Farm failed: ${error.message}`))
      } else if (lower === 'store' || lower === 'deposit') {
        connection.client.builder.depositValuables()
          .then(result => reply(`Deposited ${result.deposited} items into chest.`))
          .catch(error => reply(`Deposit failed: ${error.message}`))
      } else if (lower === 'light base' || lower === 'lighting') {
        connection.client.builder.lightBase()
          .then(result => reply(`Placed ${result.torchesPlaced} torches.`))
          .catch(error => reply(`Lighting failed: ${error.message}`))
      } else if (lower.startsWith('remember ')) {
        const name = message.slice('remember '.length).trim()
        const place = worldMemory.setPlace(name, connection.client.physics.position)
        reply(`Remembered ${name} at ${place.x}, ${place.y}, ${place.z}.`)
      } else if (lower === 'places') {
        const places = Object.entries(worldMemory.data.places)
        reply(places.length ? places.map(([n, p]) => `${n}: ${p.x},${p.y},${p.z}`).join(' | ') : 'No places remembered yet.')
      } else if (lower === 'report' || lower === 'memory') {
        reply(worldMemory.report(memory).split('\n').slice(0, 4).join(' | '))
      } else if (lower === 'autonomy on' || lower === 'auto on' || lower === 'play') {
        autonomy.setEnabled(true)
        reply('Autonomy ON. I will play by myself: plan, gather, craft, mine, defend.')
      } else if (lower === 'autonomy off' || lower === 'auto off' || lower === 'stop playing') {
        autonomy.setEnabled(false)
        reply('Autonomy OFF.')
      } else if (lower === 'autonomy' || lower === 'status') {
        const status = autonomy.status()
        reply(`Autonomy ${status.enabled ? 'ON' : 'OFF'}, cycles ${status.cycles}, tasks ${status.tasksRun}. Plan: ${currentPlan?.objective || 'none'}`)
      } else if (lower === 'ai' || lower === 'ai plan' || lower === 'advice') {
        reply('Asking AI advisor...')
        ai.advise({ situation: observe(snapshot), currentPlan, objective: memory.data.objective })
          .then(advice => reply(`AI: ${advice.suggestion} (${advice.task})`))
          .catch(error => reply(`AI failed: ${error.message}`))
      } else if (lower === 'eat') {
        connection.client.actions.eat()
          .then(name => reply(name ? `Ate ${name}.` : 'No food in my inventory.'))
          .catch(error => reply(`Eat failed: ${error.message}`))
      } else if (lower === 'help') {
        reply('Commands: come, follow, stop, goto x y z, collect wood, mine <resource>, staircase <y>, strip mine, craft <item>, upgrade, fight, flee, defend, guard on/off, shelter, eat, ai, pos, health, inventory')
      }
    } catch (error) {
      reply(`Error: ${error.message}`)
    }
  }

  let lastPlanLogKey = ''
  function replan (reason = 'state changed') {
    lastReplanAt = Date.now()
    currentPlan = plan(observe(snapshot), memory, config)
    const key = `${currentPlan.objective}|${currentPlan.tasks.map(t => t.type).join(',')}`
    if (key !== lastPlanLogKey) {
      lastPlanLogKey = key
      logger.info('planner', `Plan (${reason}): ${currentPlan.objective} — ${currentPlan.explanation}`)
    }
    return currentPlan
  }

  const updater = new Updater({
    rootDir: ROOT,
    config,
    logger,
    safety,
    getSnapshot: () => ({
      health: snapshot.health ?? null,
      inCombat: observe(snapshot).threatLevel >= 60,
      currentTask: scheduler.current ? scheduler.current.title : null
    })
  })

  const brain = new Brain({ memory, worldMemory })
  const autonomy = new Autonomy({
    brain,
    config, logger, safety, scheduler, ai, memory,
    getSituation: () => observe(snapshot),
    getPlan: () => replan('autonomy cycle'),
    getClient: () => connection.client
  })

  function getState () {
    const situation = observe(snapshot)
    return {
      version: updater.currentVersion(),
      bot: { username: config.bot.username, owner: config.bot.owner },
      objective: memory.data.objective,
      connection: connection.status(),
      safety: safety.status(),
      situation,
      plan: currentPlan,
      tasks: scheduler.status(),
      memory: memory.summary(),
      update: updater.status(),
      ai: ai.status(),
      autonomy: autonomy.status(),
      brain: brain.status(currentPlan, situation),
      worldMemory: worldMemory.summary(),
      config: maskedSummary(config),
      configWarnings: config.warnings || [],
      logs: logger.recent(80)
    }
  }

  async function control (action, value) {
    switch (action) {
      case 'pause':
        logger.warn('control', 'Paused by owner')
        return safety.pause()
      case 'resume':
        logger.info('control', 'Resumed by owner')
        return safety.resume()
      case 'emergency-stop':
        logger.error('control', 'EMERGENCY STOP by owner')
        connection.disconnectBot('Emergency stop by owner')
        return safety.emergencyStop()
      case 'clear-emergency-stop':
        return safety.clearEmergencyStop()
      case 'set-objective': {
        const objective = String(value || '').trim()
        if (!objective) throw new Error('Objective cannot be empty')
        memory.setObjective(objective)
        logger.info('control', `New objective: ${objective}`)
        return replan('new objective')
      }
      case 'check-server':
        return connection.checkServer()
      case 'connect':
        return connection.connectBot()
      case 'disconnect':
        connection.disconnectBot()
        return { disconnected: true }
      case 'send-chat':
        connection.sendChat(String(value || ''))
        return { sent: true }
      case 'goto': {
        const goal = typeof value === 'string' ? JSON.parse(value) : value
        connection.goto({ x: Number(goal.x), y: Number(goal.y), z: Number(goal.z) })
          .catch(error => logger.warn('navigator', `Dashboard goto failed: ${error.message}`))
        return { going: true, goal }
      }
      case 'follow-owner':
        connection.followOwner()
        return { following: config.bot.owner }
      case 'stop-moving':
        connection.stopMoving()
        return { stopped: true }
      case 'collect-wood':
        requireInGame().collector.collectWood(Number(value) || 8)
          .catch(error => logger.warn('collector', `Collect wood failed: ${error.message}`))
        return { collecting: 'wood' }
      case 'mine-stone':
        requireInGame().collector.mineStone(Number(value) || 16)
          .catch(error => logger.warn('collector', `Mine stone failed: ${error.message}`))
        return { collecting: 'stone' }
      case 'gather-food':
        requireInGame().collector.gatherFood({ count: 3 })
          .catch(error => logger.warn('collector', `Gather food failed: ${error.message}`))
        return { collecting: 'food' }
      case 'eat':
        return { eaten: await requireInGame().actions.eat() }
      case 'craft': {
        const item = String(value || '').trim()
        if (!item) throw new Error('Item name required')
        requireInGame().crafter.craft(item, 1)
          .catch(error => logger.warn('crafter', `Craft ${item} failed: ${error.message}`))
        return { crafting: item }
      }
      case 'upgrade-equipment':
        requireInGame().crafter.upgradeEquipment()
          .catch(error => logger.warn('crafter', `Upgrade failed: ${error.message}`))
        return { upgrading: true }
      case 'mine-resource': {
        const resource = String(value || 'iron').trim()
        requireInGame().miner.mineFor(resource, 8)
          .catch(error => logger.warn('miner', `Mine ${resource} failed: ${error.message}`))
        return { mining: resource }
      }
      case 'fight':
        return requireInGame().combat.fight()
      case 'flee':
        return requireInGame().combat.flee()
      case 'defend':
        return requireInGame().combat.defend()
      case 'guard':
        return { guard: requireInGame().combat.setGuard(value !== 'off' && value !== false) }
      case 'shelter':
        return requireInGame().combat.shelter()
      case 'scan-ores':
        return { veins: requireInGame().miner.scanOres().slice(0, 10)
          .map(v => ({ ore: v.ore, blocks: v.blocks.length, value: v.value })) }
      case 'move': {
        const client = requireInGame()
        const direction = String(value || '')
        const controls = client.physics.controls
        if (direction === 'jump') controls.jump = true
        else if (['forward', 'back', 'left', 'right'].includes(direction)) controls[direction] = true
        else throw new Error(`Unknown move direction: ${direction}`)
        setTimeout(() => {
          controls.forward = controls.back = controls.left = controls.right = controls.jump = false
        }, 700)
        return { moving: direction }
      }
      case 'build-hut':
        return requireInGame().builder.buildHut()
      case 'build-wall':
        return requireInGame().builder.buildWall()
      case 'build-farm':
        return requireInGame().builder.buildFarm()
      case 'deposit':
        return requireInGame().builder.depositValuables()
      case 'autonomy':
        return { autonomy: autonomy.setEnabled(value !== 'off' && value !== false) }
      case 'ai-advise': {
        const advice = await ai.advise({
          situation: observe(snapshot),
          currentPlan,
          objective: memory.data.objective
        })
        return { advice }
      }
      case 'run-plan': {
        const planNow = replan('owner requested')
        const task = planNow.tasks[0]
        if (!task) return { plan: planNow.objective, task: null }
        scheduler.runTask(task).catch(error =>
          logger.warn('scheduler', `Task ${task.type} failed: ${error.message}`))
        return { plan: planNow.objective, task: task.type }
      }
      case 'check-update':
        return updater.checkAndMaybeApply()
      default:
        throw new Error(`Unknown control action: ${action}`)
    }
  }

  let dashboard = null
  if (config.dashboard.enabled) {
    dashboard = createDashboard({
      host: config.dashboard.host,
      port: config.dashboard.port,
      token: config.dashboard.token || '',
      getState,
      control,
      logger
    })
    logger.on('entry', () => dashboard.broadcast('state', getState()))
  }

  return {
    config, logger, memory, safety, scheduler, connection, updater, dashboard, autonomy, ai,
    getState, control, replan,
    setSnapshot (next) {
      snapshot = { ...snapshot, ...next }
    if (snapshot.connected && snapshot.position && Date.now() - lastWorldRecordAt > 10000) {
      lastWorldRecordAt = Date.now()
      worldMemory.recordPosition(snapshot.position)
      const situationNow = observe(snapshot)
      for (const opportunity of situationNow.opportunities.slice(0, 3)) {
        if (opportunity.position) worldMemory.recordResource(opportunity.position, opportunity.name)
      }
      for (const threat of situationNow.threats) {
        if (threat.distance != null && threat.distance < 6) {
          worldMemory.recordDanger(snapshot.position, `${threat.name} close`)
          break
        }
      }
      worldMemory.save()
    }
      return replan('world update')
    },
    updateSnapshot,
    async start () {
      logger.info('bot', `Kit Minecraft AI v${updater.currentVersion()} starting (no Mineflayer, pure Node.js)`)
      logger.info('bot', `Objective: ${memory.data.objective}`)
      if (dashboard) await dashboard.listen()
      updater.start()
      replan('startup')
      connection.checkServer().catch(() => {
        logger.warn('bot', 'Server check failed; reconnect checks will keep trying.')
      })
      if (config.autonomy.enabled) autonomy.setEnabled(true)
      if (config.connection.autoConnect) {
        connection.connectBot().catch(error => {
          logger.warn('bot', `Auto-connect failed: ${error.message}`)
        })
      }
    }
  }
}

if (require.main === module) {
  const bot = createBot()
  bot.start().catch(error => {
    console.error(`Fatal: ${error.message}`)
    process.exitCode = 1
  })
  process.on('SIGINT', () => {
    bot.safety.emergencyStop('Stopped with Ctrl+C')
    bot.updater.stop()
    process.exit(0)
  })
}

module.exports = { createBot }
