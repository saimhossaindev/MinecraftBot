'use strict'
const fs = require('fs')
const path = require('path')

/**
 * Protocol registry data (block states, items, entity types) per version.
 * Generated from the vanilla server's own --reports output; see
 * scripts/generate-registry-data.js. Only versions we have generated and
 * tested are included — other versions report names as unknown rather than
 * guessing IDs.
 */
const cache = new Map()

function loadRegistry (protocolVersion) {
  if (cache.has(protocolVersion)) return cache.get(protocolVersion)
  const file = path.join(__dirname, 'data', `registry-${protocolVersion}.json`)
  let registry = null
  if (fs.existsSync(file)) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    // Expand run-length encoded block states: stateId -> block name index.
    const stateToBlock = new Uint16Array(data.blockStateCount)
    let stateId = 0
    for (const [blockIndex, count] of data.blockStateRuns) {
      stateToBlock.fill(blockIndex, stateId, stateId + count)
      stateId += count
    }
    registry = {
      ...data,
      stateToBlock,
      blockName (state) {
        if (state == null || state < 0 || state >= stateToBlock.length) return null
        return data.blocks[stateToBlock[state]] || null
      },
      itemName (itemId) { return data.items[itemId] || null },
      entityName (typeId) { return data.entities[typeId] || null },
      defaultState (blockName) {
        return data.defaultBlockStates[blockName.replace(/^minecraft:/, '')] ?? null
      }
    }
  }
  cache.set(protocolVersion, registry)
  return registry
}

module.exports = { loadRegistry }
