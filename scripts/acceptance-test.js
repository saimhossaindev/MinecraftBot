'use strict'

/**
 * Integration acceptance run (Phase 13) against a controlled local server.
 * Usage: start a vanilla 1.21.1 offline server on 127.0.0.1:25599, then
 *   node scripts/acceptance-test.js
 * Exercises: login, hut building, chest deposit, farm, lighting, map data,
 * manual movement, autonomy cycle, world memory. Prints PASS/FAIL lines.
 */

process.env.MC_HOST = process.env.MC_HOST || '127.0.0.1'
process.env.MC_PORT = process.env.MC_PORT || '25599'
process.env.MC_USERNAME = process.env.MC_USERNAME || 'KitBot'
process.env.MC_OWNER = process.env.MC_OWNER || 'Owner'
process.env.AUTO_CONNECT = 'true'
process.env.DASHBOARD_PORT = process.env.DASHBOARD_PORT || '8899'
process.env.DASHBOARD_TOKEN = process.env.DASHBOARD_TOKEN || 'acceptance-test'

const { createBot } = require('../src/index')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let failures = 0
function check (name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

async function main () {
  const bot = createBot()
  await bot.start()
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const client = bot.connection.client
    if (client && client.state === 'play' && client.spawned) break
    await sleep(500)
  }
  const client = bot.connection.client
  check('login + spawn', Boolean(client && client.spawned), client?.position && JSON.stringify(client.position))
  if (!client?.spawned) throw new Error('Bot did not spawn')

  client.sendCommand('time set 1000')
  client.sendCommand('tp @s 120.5 -60 120.5')
  client.sendCommand('clear @s')
  await sleep(800)
  for (const give of [
    'give @s minecraft:cobblestone 128',
    'give @s minecraft:torch 16',
    'give @s minecraft:chest',
    'give @s minecraft:iron_hoe',
    'give @s minecraft:wheat_seeds 32',
    'give @s minecraft:diamond 5',
    'give @s minecraft:bread 5',
    'give @s minecraft:iron_sword',
    'give @s minecraft:iron_pickaxe'
  ]) client.sendCommand(give)
  await sleep(1500)

  const hut = await client.builder.buildHut()
  check('build hut', hut.blocksPlaced >= 40, `${hut.blocksPlaced}/${hut.total} blocks, chest=${hut.chestPlaced}`)

  const deposit = await client.builder.depositValuables()
  check('deposit valuables', deposit.deposited >= 5, `${deposit.deposited} items`)
  check('kept food/tools', client.inventory.countOf('bread') > 0 && client.inventory.countOf('iron_sword') > 0)

  client.sendCommand('tp @s 135.5 -60 120.5')
  await sleep(1000)
  const farm = await client.builder.buildFarm()
  check('build farm', farm.tilled >= 10 && farm.planted >= 10, `tilled ${farm.tilled}, planted ${farm.planted}`)

  const lighting = await client.builder.lightBase()
  check('base lighting', lighting.torchesPlaced >= 3, `${lighting.torchesPlaced} torches`)

  const map = client.mapData(16)
  check('dashboard map data', Boolean(map && map.cells.length === 33 * 33))

  const before = { ...client.physics.position }
  await bot.control('move', 'forward')
  await sleep(1200)
  const moved = Math.hypot(
    client.physics.position.x - before.x, client.physics.position.z - before.z)
  check('manual movement', moved > 0.5, `moved ${moved.toFixed(1)} blocks`)

  await bot.control('autonomy', 'on')
  await sleep(30000)
  const autonomy = bot.autonomy.status()
  check('autonomy cycle', autonomy.cycles >= 1 && autonomy.tasksRun >= 1,
    `cycles ${autonomy.cycles}, tasks ${autonomy.tasksRun}`)
  await bot.control('autonomy', 'off')

  const state = bot.getState()
  check('world memory', state.worldMemory.exploredChunks >= 1,
    `${state.worldMemory.exploredChunks} chunks`)
  check('config masked', !JSON.stringify(state.config).includes('acceptance-test'))

  bot.connection.disconnectBot('acceptance test done')
  console.log(failures ? `\n${failures} FAILURES` : '\nALL ACCEPTANCE CHECKS PASSED')
  process.exit(failures ? 1 : 0)
}

main().catch(error => {
  console.error(`FAIL acceptance crashed: ${error.stack}`)
  process.exit(1)
})
