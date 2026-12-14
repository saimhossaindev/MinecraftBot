'use strict'
const { readNbt, textComponentToPlain } = require('./protocol/nbt')

/**
 * Inventory model + Slot parsing (1.21 data-components format).
 *
 * Slot: count VarInt; if count > 0: itemId VarInt, addedComponents VarInt,
 * removedComponents VarInt, then each added component (type VarInt + data),
 * then each removed component type VarInt.
 *
 * We parse the components that matter for survival decisions (damage,
 * enchantments, custom name, food) and skip the rest by format. An unknown
 * component format raises a clear error for that packet instead of silently
 * desynchronising — packet boundaries are known, so later packets still work.
 */

const COMPONENT = {
  custom_data: 0, max_stack_size: 1, max_damage: 2, damage: 3, unbreakable: 4,
  custom_name: 5, item_name: 6, lore: 7, rarity: 8, enchantments: 9,
  can_place_on: 10, can_break: 11, attribute_modifiers: 12, custom_model_data: 13,
  hide_additional_tooltip: 14, hide_tooltip: 15, repair_cost: 16,
  creative_slot_lock: 17, enchantment_glint_override: 18, intangible_projectile: 19,
  food: 20, fire_resistant: 21, tool: 22, stored_enchantments: 23, dyed_color: 24,
  map_color: 25, map_id: 26, map_decorations: 27, map_post_processing: 28,
  charged_projectiles: 29, bundle_contents: 30, potion_contents: 31,
  suspicious_stew_effects: 32, writable_book_content: 33, written_book_content: 34,
  trim: 35, debug_stick_state: 36, entity_data: 37, bucket_entity_data: 38,
  block_entity_data: 39, instrument: 40, ominous_bottle_amplifier: 41,
  jukebox_playable: 42, recipes: 43, lodestone_tracker: 44, firework_explosion: 45,
  fireworks: 46, profile: 47, note_block_sound: 48, banner_patterns: 49,
  base_color: 50, pot_decorations: 51, container: 52, block_state: 53,
  bees: 54, lock: 55, container_loot: 56
}
const COMPONENT_NAMES = Object.fromEntries(Object.entries(COMPONENT).map(([k, v]) => [v, k]))

function readOptionalNbt (reader, payload) {
  // anonOptionalNbt: a single 0 byte means absent; otherwise network NBT.
  if (reader.buffer[reader.offset] === 0) { reader.offset += 1; return null }
  const { value, bytesRead } = readNbt(payload, reader.offset)
  reader.offset += bytesRead
  return value
}

function readNbtField (reader, payload) {
  const { value, bytesRead } = readNbt(payload, reader.offset)
  reader.offset += bytesRead
  return value
}

function skipIdSet (reader) {
  const type = reader.varint()
  if (type === 0) { reader.string() } else { // tag name, or list of ids (count = type-1)
    for (let i = 0; i < type - 1; i++) reader.varint()
  }
}

function skipBlockPredicate (reader, payload) {
  const hasBlocks = reader.bool()
  if (hasBlocks) skipIdSet(reader)
  const propertyCount = reader.varint()
  for (let i = 0; i < propertyCount; i++) {
    reader.string()
    const hasExact = reader.bool()
    if (hasExact) reader.string()
    else { reader.string(); reader.string() } // min/max range, either may be empty
  }
  readOptionalNbt(reader, payload)
}

function readComponent (reader, payload, registry) {
  const typeId = reader.varint()
  const type = COMPONENT_NAMES[typeId] || `unknown_${typeId}`
  const component = { type }
  switch (typeId) {
    case COMPONENT.custom_data:
    case COMPONENT.debug_stick_state:
    case COMPONENT.entity_data:
    case COMPONENT.bucket_entity_data:
    case COMPONENT.block_entity_data:
    case COMPONENT.map_decorations:
    case COMPONENT.recipes:
    case COMPONENT.lock:
    case COMPONENT.container_loot:
      component.data = readNbtField(reader, payload)
      break
    case COMPONENT.custom_name:
    case COMPONENT.item_name:
      component.name = textComponentToPlain(readNbtField(reader, payload))
      break
    case COMPONENT.intangible_projectile:
      readNbtField(reader, payload)
      break
    case COMPONENT.max_stack_size:
    case COMPONENT.max_damage:
    case COMPONENT.damage:
    case COMPONENT.custom_model_data:
    case COMPONENT.repair_cost:
    case COMPONENT.rarity:
    case COMPONENT.map_id:
    case COMPONENT.map_post_processing:
    case COMPONENT.ominous_bottle_amplifier:
    case COMPONENT.base_color:
      component.value = reader.varint()
      break
    case COMPONENT.unbreakable:
    case COMPONENT.enchantment_glint_override:
      component.value = reader.bool()
      break
    case COMPONENT.hide_additional_tooltip:
    case COMPONENT.hide_tooltip:
    case COMPONENT.creative_slot_lock:
    case COMPONENT.fire_resistant:
      break // no data
    case COMPONENT.lore: {
      const lines = reader.varint()
      component.lines = []
      for (let i = 0; i < lines; i++) {
        component.lines.push(textComponentToPlain(readOptionalNbt(reader, payload)))
      }
      break
    }
    case COMPONENT.enchantments:
    case COMPONENT.stored_enchantments: {
      const count = reader.varint()
      component.enchantments = []
      for (let i = 0; i < count; i++) {
        component.enchantments.push({ id: reader.varint(), level: reader.varint() })
      }
      reader.bool() // show tooltip
      break
    }
    case COMPONENT.can_place_on:
    case COMPONENT.can_break: {
      const count = reader.varint()
      for (let i = 0; i < count; i++) skipBlockPredicate(reader, payload)
      reader.bool()
      break
    }
    case COMPONENT.attribute_modifiers: {
      const count = reader.varint()
      for (let i = 0; i < count; i++) {
        reader.varint(); reader.string(); reader.f64(); reader.varint(); reader.varint()
      }
      reader.bool()
      break
    }
    case COMPONENT.food: {
      component.nutrition = reader.varint()
      component.saturation = reader.f32()
      reader.bool() // can always eat
      reader.f32() // seconds to eat
      readSlot(reader, payload, registry) // converts to
      const effects = reader.varint()
      for (let i = 0; i < effects; i++) { reader.varint(); reader.f32() }
      break
    }
    case COMPONENT.tool: {
      const rules = reader.varint()
      for (let i = 0; i < rules; i++) {
        skipIdSet(reader)
        if (reader.bool()) reader.f32()
        if (reader.bool()) reader.bool()
      }
      reader.f32(); reader.varint()
      break
    }
    case COMPONENT.dyed_color:
      component.color = reader.i32()
      reader.bool()
      break
    case COMPONENT.map_color:
      component.color = reader.i32()
      break
    case COMPONENT.charged_projectiles:
    case COMPONENT.bundle_contents:
    case COMPONENT.container: {
      const count = reader.varint()
      component.contents = []
      for (let i = 0; i < count; i++) component.contents.push(readSlot(reader, payload, registry))
      break
    }
    case COMPONENT.potion_contents: {
      if (reader.bool()) reader.varint()
      if (reader.bool()) reader.i32()
      const effects = reader.varint()
      for (let i = 0; i < effects; i++) skipPotionEffect(reader)
      if (reader.bool()) reader.string()
      break
    }
    case COMPONENT.suspicious_stew_effects: {
      const count = reader.varint()
      for (let i = 0; i < count; i++) { reader.varint(); reader.varint() }
      break
    }
    case COMPONENT.writable_book_content: {
      const pages = reader.varint()
      for (let i = 0; i < pages; i++) {
        reader.string()
        if (reader.bool()) reader.string()
      }
      break
    }
    case COMPONENT.written_book_content: {
      reader.string()
      if (reader.bool()) reader.string()
      reader.string(); reader.varint()
      const pages = reader.varint()
      for (let i = 0; i < pages; i++) {
        readNbtField(reader, payload)
        if (reader.bool()) readNbtField(reader, payload)
      }
      reader.bool()
      break
    }
    case COMPONENT.trim: {
      skipHolder(reader, () => { // material
        reader.string(); reader.string(); readNbtField(reader, payload)
      })
      skipHolder(reader, () => { // pattern
        reader.string(); reader.string(); readNbtField(reader, payload)
      })
      reader.bool()
      break
    }
    case COMPONENT.instrument:
      skipHolder(reader, () => {
        reader.string(); reader.f32(); reader.f32(); readNbtField(reader, payload)
      })
      break
    case COMPONENT.jukebox_playable: {
      const hasHolder = reader.bool()
      if (hasHolder) {
        skipHolder(reader, () => {
          readNbtField(reader, payload); reader.string(); reader.f32(); reader.varint()
        })
      } else reader.string()
      reader.bool()
      break
    }
    case COMPONENT.lodestone_tracker: {
      if (reader.bool()) { reader.string(); reader.position() }
      reader.bool()
      break
    }
    case COMPONENT.firework_explosion:
      skipFireworkExplosion(reader)
      break
    case COMPONENT.fireworks: {
      reader.varint()
      const count = reader.varint()
      for (let i = 0; i < count; i++) skipFireworkExplosion(reader)
      break
    }
    case COMPONENT.profile: {
      if (reader.bool()) reader.string()
      if (reader.bool()) reader.uuid()
      const properties = reader.varint()
      for (let i = 0; i < properties; i++) {
        reader.string(); reader.string()
        if (reader.bool()) reader.string()
      }
      break
    }
    case COMPONENT.note_block_sound:
      reader.string()
      break
    case COMPONENT.banner_patterns: {
      const layers = reader.varint()
      for (let i = 0; i < layers; i++) {
        skipHolder(reader, () => { reader.string(); reader.string() })
        reader.varint() // color
      }
      break
    }
    case COMPONENT.pot_decorations: {
      const count = reader.varint()
      for (let i = 0; i < count; i++) reader.varint()
      break
    }
    case COMPONENT.block_state: {
      const count = reader.varint()
      component.properties = {}
      for (let i = 0; i < count; i++) component.properties[reader.string()] = reader.string()
      break
    }
    case COMPONENT.bees: {
      const count = reader.varint()
      for (let i = 0; i < count; i++) {
        readNbtField(reader, payload); reader.varint(); reader.varint()
      }
      break
    }
    default:
      throw new Error(`Unsupported item component type ${typeId} (${type})`)
  }
  return component
}

function skipHolder (reader, readInline) {
  const id = reader.varint()
  if (id === 0) readInline()
}

function skipPotionEffect (reader) {
  reader.varint() // effect id
  skipEffectDetails(reader)
}

function skipEffectDetails (reader) {
  reader.varint() // amplifier
  reader.varint() // duration
  reader.bool(); reader.bool(); reader.bool() // ambient, particles, icon
  if (reader.bool()) skipEffectDetails(reader) // hidden effect
}

function skipFireworkExplosion (reader) {
  reader.varint() // shape
  const colors = reader.varint()
  for (let i = 0; i < colors; i++) reader.i32()
  const fade = reader.varint()
  for (let i = 0; i < fade; i++) reader.i32()
  reader.bool(); reader.bool() // trail, twinkle
}

/** Read one Slot. Returns null for empty. */
function readSlot (reader, payload, registry = null, protocolVersion = 767) {
  if (protocolVersion < 766) {
    // Pre-1.20.5 slot: present bool, itemId VarInt, count i8, optional NBT.
    if (!reader.bool()) return null
    const itemId = reader.varint()
    const count = reader.i8()
    let nbt = null
    if (reader.remaining() > 0) {
      const peek = payload[reader.offset]
      if (peek !== 0) {
        const parsed = readNbt(payload, reader.offset, { namedRoot: true })
        nbt = parsed.value
        reader.offset += parsed.bytesRead
      } else {
        reader.offset += 1 // TAG_End = no NBT
      }
    }
    const name = registry ? registry.itemName(itemId) : null
    const damage = nbt?.Damage ?? 0
    const maxDamage = (name && registry?.itemInfo?.[name]?.maxDamage) ?? null
    return {
      itemId, name, count, damage, maxDamage,
      durabilityLeft: maxDamage != null ? maxDamage - damage : null,
      customName: null, enchantments: [], components: [], removedComponents: [], nbt
    }
  }
  const count = reader.varint()
  if (count <= 0) return null
  const itemId = reader.varint()
  const addedCount = reader.varint()
  const removedCount = reader.varint()
  const components = []
  for (let i = 0; i < addedCount; i++) components.push(readComponent(reader, payload, registry))
  const removed = []
  for (let i = 0; i < removedCount; i++) removed.push(COMPONENT_NAMES[reader.varint()] || 'unknown')

  const name = registry ? registry.itemName(itemId) : null
  const damage = components.find(c => c.type === 'damage')?.value ?? 0
  const maxDamage = components.find(c => c.type === 'max_damage')?.value ??
    (name && registry?.itemInfo?.[name]?.maxDamage) ?? null
  return {
    itemId,
    name,
    count,
    damage,
    maxDamage,
    durabilityLeft: maxDamage != null ? maxDamage - damage : null,
    customName: components.find(c => c.type === 'custom_name')?.name || null,
    enchantments: components.find(c => c.type === 'enchantments')?.enchantments || [],
    components,
    removedComponents: removed
  }
}

const PLAYER_SLOTS = {
  craftingResult: 0,
  crafting: [1, 2, 3, 4],
  helmet: 5, chestplate: 6, leggings: 7, boots: 8,
  mainStart: 9, mainEnd: 35,
  hotbarStart: 36, hotbarEnd: 44,
  offhand: 45
}

class Inventory {
  constructor ({ registry = null } = {}) {
    this.registry = registry
    this.slots = new Array(46).fill(null) // player inventory window 0
    this.carried = null
    this.heldSlot = 0 // 0-8 hotbar index
    this.openWindow = null // {id, type, title, slots: []}
    this.known = false
    this.stateId = 0
  }

  setWindowItems (windowId, stateId, items, carried) {
    this.stateId = stateId
    this.carried = carried
    if (windowId === 0) {
      this.slots = items.slice(0, 46)
      while (this.slots.length < 46) this.slots.push(null)
      this.known = true
    } else if (this.openWindow && this.openWindow.id === windowId) {
      this.openWindow.slots = items
    } else {
      this.openWindow = { id: windowId, type: null, title: null, slots: items }
    }
  }

  setSlot (windowId, stateId, slotIndex, item) {
    this.stateId = stateId
    if (windowId === 0 || windowId === -2) {
      // -2 = player inventory addressed directly (creative / some servers)
      if (slotIndex >= 0 && slotIndex < 46) this.slots[slotIndex] = item
      this.known = true
    } else if (windowId === -1) {
      this.carried = item
    } else if (this.openWindow && this.openWindow.id === windowId) {
      this.openWindow.slots[slotIndex] = item
    }
  }

  heldItem () {
    return this.slots[PLAYER_SLOTS.hotbarStart + this.heldSlot] || null
  }

  equipment () {
    return {
      helmet: this.slots[PLAYER_SLOTS.helmet],
      chestplate: this.slots[PLAYER_SLOTS.chestplate],
      leggings: this.slots[PLAYER_SLOTS.leggings],
      boots: this.slots[PLAYER_SLOTS.boots],
      offhand: this.slots[PLAYER_SLOTS.offhand],
      mainHand: this.heldItem()
    }
  }

  countsByName () {
    const counts = {}
    for (const item of this.slots) {
      if (!item || !item.name) continue
      counts[item.name] = (counts[item.name] || 0) + item.count
    }
    return counts
  }

  countOf (name) {
    return this.countsByName()[name.replace(/^minecraft:/, '')] || 0
  }

  findSlots (name) {
    const clean = name.replace(/^minecraft:/, '')
    const found = []
    this.slots.forEach((item, index) => {
      if (item && item.name === clean) found.push({ index, item })
    })
    return found
  }

  emptySlotCount () {
    // Main + hotbar space is what matters for collecting.
    let empty = 0
    for (let i = PLAYER_SLOTS.mainStart; i <= PLAYER_SLOTS.hotbarEnd; i++) {
      if (!this.slots[i]) empty += 1
    }
    return empty
  }

  isFull () { return this.known && this.emptySlotCount() === 0 }

  summary () {
    const counts = this.countsByName()
    const equipment = this.equipment()
    const describe = item => item
      ? { name: item.name, count: item.count, durabilityLeft: item.durabilityLeft, maxDamage: item.maxDamage, customName: item.customName }
      : null
    return {
      known: this.known,
      heldSlot: this.heldSlot,
      heldItem: describe(this.heldItem()),
      equipment: Object.fromEntries(Object.entries(equipment).map(([k, v]) => [k, describe(v)])),
      items: Object.entries(counts)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count),
      slots: this.slots.map(describe),
      emptySlots: this.emptySlotCount(),
      full: this.isFull(),
      openWindow: this.openWindow
        ? { id: this.openWindow.id, type: this.openWindow.type, title: this.openWindow.title, slotCount: this.openWindow.slots.length }
        : null
    }
  }
}

module.exports = { Inventory, readSlot, PLAYER_SLOTS, COMPONENT }
