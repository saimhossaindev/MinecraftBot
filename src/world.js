'use strict'
const { PacketReader2 } = require('./protocol/reader')
const { readNbt } = require('./protocol/nbt')

/**
 * World model: chunks, blocks, block entities, entities and players.
 *
 * Chunk sections are stored in their paletted form and decoded on demand,
 * so keeping 100+ chunks in memory stays cheap. Block lookup decodes one
 * packed entry; area scans decode only the sections they touch.
 */

const AIR_BLOCKS = new Set(['air', 'cave_air', 'void_air'])
const LIQUID_BLOCKS = new Set(['water', 'lava', 'bubble_column'])
const PASSABLE_BLOCKS = new Set([
  ...AIR_BLOCKS, ...LIQUID_BLOCKS, 'short_grass', 'tall_grass', 'fern', 'large_fern',
  'dead_bush', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'vine', 'glow_lichen',
  'snow', 'fire', 'soul_fire', 'torch', 'wall_torch', 'soul_torch', 'soul_wall_torch',
  'redstone_torch', 'redstone_wall_torch', 'lever', 'tripwire', 'string', 'cobweb',
  'scaffolding', 'ladder', 'rail', 'powered_rail', 'detector_rail', 'activator_rail',
  'wheat', 'carrots', 'potatoes', 'beetroots', 'nether_wart', 'sweet_berry_bush',
  'oak_sapling', 'spruce_sapling', 'birch_sapling', 'jungle_sapling', 'acacia_sapling',
  'dark_oak_sapling', 'mangrove_propagule', 'cherry_sapling', 'bamboo_sapling',
  'dandelion', 'poppy', 'blue_orchid', 'allium', 'azure_bluet', 'red_tulip',
  'orange_tulip', 'white_tulip', 'pink_tulip', 'oxeye_daisy', 'cornflower',
  'lily_of_the_valley', 'sunflower', 'lilac', 'rose_bush', 'peony', 'wither_rose',
  'torchflower', 'pitcher_plant', 'spore_blossom', 'hanging_roots', 'nether_sprouts',
  'crimson_roots', 'warped_roots', 'crimson_fungus', 'warped_fungus', 'brown_mushroom',
  'red_mushroom', 'moss_carpet', 'pink_petals', 'leaf_litter', 'wildflowers'
])

function isAirName (name) { return !name || AIR_BLOCKS.has(name) }
function isLiquidName (name) { return LIQUID_BLOCKS.has(name) }
function isSolidName (name) { return Boolean(name) && !PASSABLE_BLOCKS.has(name) && !name.endsWith('_sign') && !name.endsWith('_button') }

/** Read one paletted container (block states: 4096 entries, biomes: 64). */
function readPalettedContainer (reader, entryCount, indirectMaxBits) {
  const bits = reader.u8()
  let palette = null
  let single = null
  if (bits === 0) {
    single = reader.varint()
  } else if (bits <= indirectMaxBits) {
    const paletteLength = reader.varint()
    palette = []
    for (let i = 0; i < paletteLength; i++) palette.push(reader.varint())
  }
  // Data array: since 1.21 the length prefix is gone; the count is derived.
  // Older servers (<=1.20.6) send a VarInt length first. We detect by trying
  // the derived length and checking the remaining bytes make sense is hard
  // mid-chunk, so the caller passes the format explicitly.
  return { bits, palette, single, entryCount }
}

function readDataArray (reader, bits, entryCount, hasLengthPrefix) {
  if (bits === 0) {
    if (hasLengthPrefix) reader.varint() // length, expected 0
    return []
  }
  const entriesPerLong = Math.floor(64 / bits)
  const longCount = Math.ceil(entryCount / entriesPerLong)
  if (hasLengthPrefix) {
    const declared = reader.varint()
    if (declared !== longCount) {
      // Trust the declared length to stay in sync even if our math differs.
      const longs = []
      for (let i = 0; i < declared; i++) longs.push(reader.i64())
      return longs
    }
  }
  const longs = []
  for (let i = 0; i < longCount; i++) longs.push(reader.i64())
  return longs
}

function containerValue (container, index) {
  if (container.bits === 0) return container.single
  const entriesPerLong = Math.floor(64 / container.bits)
  const longIndex = Math.floor(index / entriesPerLong)
  const offsetInLong = (index % entriesPerLong) * container.bits
  const mask = (1n << BigInt(container.bits)) - 1n
  const raw = Number((BigInt.asUintN(64, container.data[longIndex]) >> BigInt(offsetInLong)) & mask)
  return container.palette ? container.palette[raw] : raw
}

class World {
  constructor ({ registry = null, logger = null } = {}) {
    this.registry = registry
    this.logger = logger
    this.chunks = new Map() // "x,z" -> {x,z,sections,blockEntities,receivedAt}
    this.entities = new Map() // entityId -> entity
    this.players = new Map() // uuid -> player info
    this.dimension = 'minecraft:overworld'
    this.minY = -64
    this.height = 384
    this.spawnPosition = null
    this.viewCenter = null
  }

  setDimension (dimension, dimensionTypeEntry = null) {
    this.dimension = dimension
    const data = dimensionTypeEntry?.data
    if (data && data.min_y != null && data.height != null) {
      this.minY = Number(data.min_y)
      this.height = Number(data.height)
    } else if (dimension.includes('nether')) {
      this.minY = 0; this.height = 256
    } else if (dimension.includes('end')) {
      this.minY = 0; this.height = 256
    } else {
      this.minY = -64; this.height = 384
    }
    this.chunks.clear()
    this.entities.clear()
  }

  sectionCount () { return Math.floor(this.height / 16) }

  /**
   * Parse a map_chunk payload (after packet id).
   * hasLengthPrefix: chunk data arrays carry a VarInt length in 1.21.1
   * (verified against a real server); newer versions removed it. The client
   * passes the right format for its protocol version.
   */
  loadChunkPacket (payload, { hasLengthPrefix = false, namedNbt = false } = {}) {
    const reader = new PacketReader2(payload)
    const chunkX = reader.i32()
    const chunkZ = reader.i32()
    const heightmaps = readNbt(payload, reader.offset, { namedRoot: namedNbt })
    reader.offset += heightmaps.bytesRead
    const dataLength = reader.varint()
    const dataEnd = reader.offset + dataLength

    const sections = []
    for (let i = 0; i < this.sectionCount(); i++) {
      const blockCount = reader.i16()
      const blocks = readPalettedContainer(reader, 4096, 8)
      blocks.data = readDataArray(reader, blocks.bits, 4096, hasLengthPrefix)
      const biomes = readPalettedContainer(reader, 64, 3)
      biomes.data = readDataArray(reader, biomes.bits, 64, hasLengthPrefix)
      sections.push({ blockCount, blocks, biomes })
    }
    if (reader.offset !== dataEnd) {
      // Some servers pad the chunk data buffer with trailing zero bytes;
      // only warn when the leftover is not just padding.
      const leftover = payload.subarray(Math.min(reader.offset, dataEnd), dataEnd)
      if (reader.offset > dataEnd || leftover.some(b => b !== 0)) {
        this.logger?.warn('world',
          `Chunk ${chunkX},${chunkZ} data length mismatch: parsed ${reader.offset}, expected ${dataEnd}`)
      }
      reader.offset = dataEnd
    }

    const blockEntityCount = reader.varint()
    const blockEntities = []
    for (let i = 0; i < blockEntityCount; i++) {
      const packedXZ = reader.u8()
      const y = reader.i16()
      const type = reader.varint()
      const nbt = readNbt(payload, reader.offset, { namedRoot: namedNbt })
      reader.offset += nbt.bytesRead
      blockEntities.push({
        x: chunkX * 16 + (packedXZ >> 4),
        y,
        z: chunkZ * 16 + (packedXZ & 0x0f),
        type,
        data: nbt.value
      })
    }
    // Light data follows; the bot does not need it yet.

    const chunk = { x: chunkX, z: chunkZ, sections, blockEntities, receivedAt: Date.now() }
    this.chunks.set(`${chunkX},${chunkZ}`, chunk)
    return chunk
  }

  unloadChunk (chunkX, chunkZ) {
    return this.chunks.delete(`${chunkX},${chunkZ}`)
  }

  getChunk (chunkX, chunkZ) {
    return this.chunks.get(`${chunkX},${chunkZ}`) || null
  }

  /** Block state ID at a position, or null if that chunk is not loaded. */
  getBlockState (x, y, z) {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z)
    if (y < this.minY || y >= this.minY + this.height) return 0 // air outside world
    const chunk = this.getChunk(Math.floor(x / 16), Math.floor(z / 16))
    if (!chunk) return null
    const sectionIndex = Math.floor((y - this.minY) / 16)
    const section = chunk.sections[sectionIndex]
    if (!section) return null
    const localX = ((x % 16) + 16) % 16
    const localY = ((y % 16) + 16) % 16
    const localZ = ((z % 16) + 16) % 16
    const index = (localY << 8) | (localZ << 4) | localX
    return containerValue(section.blocks, index)
  }

  getBlock (x, y, z) {
    const state = this.getBlockState(x, y, z)
    if (state == null) return null
    const name = this.registry ? this.registry.blockName(state) : null
    return {
      x: Math.floor(x), y: Math.floor(y), z: Math.floor(z),
      state, name,
      isAir: isAirName(name),
      isLiquid: isLiquidName(name),
      isSolid: isSolidName(name)
    }
  }

  setBlockState (x, y, z, state) {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z)
    const chunk = this.getChunk(Math.floor(x / 16), Math.floor(z / 16))
    if (!chunk) return false
    const sectionIndex = Math.floor((y - this.minY) / 16)
    const section = chunk.sections[sectionIndex]
    if (!section) return false
    // Convert the section to a direct mutable form on first edit.
    if (!section.decoded) {
      const decoded = new Uint16Array(4096)
      for (let i = 0; i < 4096; i++) decoded[i] = containerValue(section.blocks, i)
      section.decoded = decoded
    }
    const localX = ((x % 16) + 16) % 16
    const localY = ((y % 16) + 16) % 16
    const localZ = ((z % 16) + 16) % 16
    section.decoded[(localY << 8) | (localZ << 4) | localX] = state
    // Re-pack as a direct container so normal reads see the edit.
    section.blocks = {
      bits: 16, palette: null, single: null, entryCount: 4096,
      data: packDirect(section.decoded)
    }
    return true
  }

  /**
   * Find blocks by name (or predicate) near a center, nearest first.
   * Scans loaded chunks only; radius is horizontal, yRange vertical.
   */
  findBlocks ({ names = null, match = null, center, radius = 16, yRadius = 16, limit = 20 }) {
    if (!center) return []
    const nameSet = names ? new Set(names.map(n => n.replace(/^minecraft:/, ''))) : null
    const results = []
    const cx = Math.floor(center.x); const cy = Math.floor(center.y); const cz = Math.floor(center.z)
    for (let x = cx - radius; x <= cx + radius; x++) {
      for (let z = cz - radius; z <= cz + radius; z++) {
        if ((x - cx) ** 2 + (z - cz) ** 2 > radius * radius) continue
        for (let y = cy - yRadius; y <= cy + yRadius; y++) {
          const block = this.getBlock(x, y, z)
          if (!block || block.isAir) continue
          const matches = match ? match(block) : nameSet.has(block.name)
          if (!matches) continue
          results.push({
            ...block,
            distance: Math.hypot(x + 0.5 - center.x, y + 0.5 - center.y, z + 0.5 - center.z)
          })
        }
      }
    }
    return results.sort((a, b) => a.distance - b.distance).slice(0, limit)
  }

  /** Count block names in a box around center (for observer/opportunities). */
  nearbyBlockSummary (center, radius = 8, yRadius = 8) {
    const counts = new Map()
    if (!center) return []
    const cx = Math.floor(center.x); const cy = Math.floor(center.y); const cz = Math.floor(center.z)
    for (let x = cx - radius; x <= cx + radius; x++) {
      for (let y = cy - yRadius; y <= cy + yRadius; y++) {
        for (let z = cz - radius; z <= cz + radius; z++) {
          const block = this.getBlock(x, y, z)
          if (!block || block.isAir || !block.name) continue
          counts.set(block.name, (counts.get(block.name) || 0) + 1)
        }
      }
    }
    return [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
  }

  /** Highest solid block at x,z at or below startY (simple ground check). */
  groundBelow (x, startY, z) {
    for (let y = Math.floor(startY); y >= this.minY; y--) {
      const block = this.getBlock(x, y, z)
      if (block && block.isSolid) return block
    }
    return null
  }

  // ---- Entities & players ----

  upsertEntity (entity) {
    const existing = this.entities.get(entity.id) || {}
    const merged = { ...existing, ...entity, updatedAt: Date.now() }
    this.entities.set(entity.id, merged)
    return merged
  }

  removeEntities (ids) {
    for (const id of ids) this.entities.delete(id)
  }

  moveEntity (id, dx, dy, dz, yaw, pitch) {
    const entity = this.entities.get(id)
    if (!entity) return null
    entity.position = {
      x: entity.position.x + dx,
      y: entity.position.y + dy,
      z: entity.position.z + dz
    }
    if (yaw != null) entity.yaw = yaw
    if (pitch != null) entity.pitch = pitch
    entity.updatedAt = Date.now()
    return entity
  }

  nearestEntities (center, { maxDistance = 32, filter = null } = {}) {
    if (!center) return []
    return [...this.entities.values()]
      .map(entity => ({
        ...entity,
        distance: Math.hypot(
          entity.position.x - center.x,
          entity.position.y - center.y,
          entity.position.z - center.z)
      }))
      .filter(entity => entity.distance <= maxDistance && (!filter || filter(entity)))
      .sort((a, b) => a.distance - b.distance)
  }

  summary (center = null) {
    return {
      dimension: this.dimension,
      minY: this.minY,
      height: this.height,
      chunkCount: this.chunks.size,
      entityCount: this.entities.size,
      playerCount: this.players.size,
      blockBelow: center ? this.getBlock(center.x, Math.floor(center.y) - 1, center.z) : null,
      nearbyBlocks: center ? this.nearbyBlockSummary(center, 6, 6).slice(0, 12) : [],
      nearestEntities: center
        ? this.nearestEntities(center, { maxDistance: 32 }).slice(0, 10)
          .map(e => ({ id: e.id, name: e.name, distance: Math.round(e.distance * 10) / 10, position: e.position }))
        : []
    }
  }
}

function packDirect (values) {
  // 16 bits per entry, 4 entries per long.
  const longs = []
  for (let i = 0; i < values.length; i += 4) {
    let value = 0n
    for (let j = 0; j < 4; j++) value |= BigInt(values[i + j] || 0) << BigInt(j * 16)
    longs.push(BigInt.asIntN(64, value))
  }
  return longs
}

module.exports = { World, isAirName, isLiquidName, isSolidName, containerValue }
