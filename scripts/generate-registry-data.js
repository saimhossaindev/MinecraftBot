'use strict'
/**
 * Regenerate src/data/registry-<protocol>.json from a vanilla server's
 * --reports output.
 *
 * Usage:
 *   java -DbundlerMainClass=net.minecraft.data.Main -jar server.jar --reports --output generated
 *   node scripts/generate-registry-data.js <generated/reports folder> <protocol> <minecraftVersion>
 */
const fs = require('fs')
const path = require('path')

const [reportsDir, protocol, minecraft] = process.argv.slice(2)
if (!reportsDir || !protocol || !minecraft) {
  console.error('Usage: node scripts/generate-registry-data.js <reportsDir> <protocol> <minecraftVersion>')
  process.exit(1)
}

const blocks = JSON.parse(fs.readFileSync(path.join(reportsDir, 'blocks.json'), 'utf8'))
const registries = JSON.parse(fs.readFileSync(path.join(reportsDir, 'registries.json'), 'utf8'))
const items = JSON.parse(fs.readFileSync(path.join(reportsDir, 'items.json'), 'utf8'))

const strip = name => name.replace(/^minecraft:/, '')
const blockNames = Object.keys(blocks)
  .sort((a, b) => Math.min(...blocks[a].states.map(s => s.id)) - Math.min(...blocks[b].states.map(s => s.id)))
const nameIndex = new Map(blockNames.map((name, i) => [name, i]))
const maxState = Math.max(...Object.values(blocks).flatMap(b => b.states.map(s => s.id)))
const states = new Array(maxState + 1)
const defaultBlockStates = {}
for (const [name, block] of Object.entries(blocks)) {
  for (const state of block.states) {
    states[state.id] = nameIndex.get(name)
    if (state.default) defaultBlockStates[strip(name)] = state.id
  }
}
const runs = []
for (const value of states) {
  if (runs.length && runs[runs.length - 1][0] === value) runs[runs.length - 1][1] += 1
  else runs.push([value, 1])
}

function registryNames (key) {
  const entries = registries[key].entries
  const out = new Array(Object.keys(entries).length)
  for (const [name, entry] of Object.entries(entries)) out[entry.protocol_id] = strip(name)
  return out
}

const itemInfo = {}
for (const [name, data] of Object.entries(items)) {
  const components = data.components || {}
  const info = {}
  if (components['minecraft:max_stack_size'] != null) info.maxStack = components['minecraft:max_stack_size']
  if (components['minecraft:max_damage'] != null) info.maxDamage = components['minecraft:max_damage']
  if (components['minecraft:food']) info.food = components['minecraft:food'].nutrition
  if (Object.keys(info).length) itemInfo[strip(name)] = info
}

const out = {
  protocol: Number(protocol),
  minecraft,
  source: `Generated from vanilla ${minecraft} server --reports (blocks/registries/items). Names and protocol IDs are factual game data.`,
  blocks: blockNames.map(strip),
  blockStateRuns: runs,
  blockStateCount: states.length,
  defaultBlockStates,
  items: registryNames('minecraft:item'),
  itemInfo,
  entities: registryNames('minecraft:entity_type')
}

const target = path.join(__dirname, '..', 'src', 'data', `registry-${protocol}.json`)
fs.mkdirSync(path.dirname(target), { recursive: true })
fs.writeFileSync(target, JSON.stringify(out))
console.log(`Wrote ${target}: ${out.blocks.length} blocks, ${states.length} states, ${out.items.length} items, ${out.entities.length} entities`)
