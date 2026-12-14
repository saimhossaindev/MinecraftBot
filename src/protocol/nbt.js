'use strict'

/**
 * Minimal NBT reader for the network format (1.20.2+: root tag has a type
 * byte and no name). Enough to read text components (disconnect reasons,
 * chat) and to skip registry entry data correctly.
 */

const TAG = {
  END: 0, BYTE: 1, SHORT: 2, INT: 3, LONG: 4, FLOAT: 5, DOUBLE: 6,
  BYTE_ARRAY: 7, STRING: 8, LIST: 9, COMPOUND: 10, INT_ARRAY: 11, LONG_ARRAY: 12
}

function readNbt (buffer, offset = 0, { namedRoot = false } = {}) {
  let pos = offset
  const need = count => { if (pos + count > buffer.length) throw new Error('Truncated NBT') }

  function readString () {
    need(2)
    const length = buffer.readUInt16BE(pos)
    pos += 2
    need(length)
    const value = buffer.toString('utf8', pos, pos + length)
    pos += length
    return value
  }

  function readPayload (type) {
    switch (type) {
      case TAG.BYTE: need(1); return buffer.readInt8(pos++)
      case TAG.SHORT: need(2); { const v = buffer.readInt16BE(pos); pos += 2; return v }
      case TAG.INT: need(4); { const v = buffer.readInt32BE(pos); pos += 4; return v }
      case TAG.LONG: need(8); { const v = buffer.readBigInt64BE(pos); pos += 8; return v }
      case TAG.FLOAT: need(4); { const v = buffer.readFloatBE(pos); pos += 4; return v }
      case TAG.DOUBLE: need(8); { const v = buffer.readDoubleBE(pos); pos += 8; return v }
      case TAG.BYTE_ARRAY: {
        need(4); const length = buffer.readInt32BE(pos); pos += 4
        need(length); const value = [...buffer.subarray(pos, pos + length)]; pos += length; return value
      }
      case TAG.STRING: return readString()
      case TAG.LIST: {
        need(5)
        const itemType = buffer[pos++]
        const length = buffer.readInt32BE(pos); pos += 4
        const list = []
        for (let i = 0; i < length; i++) list.push(readPayload(itemType))
        return list
      }
      case TAG.COMPOUND: {
        const object = {}
        for (;;) {
          need(1)
          const childType = buffer[pos++]
          if (childType === TAG.END) break
          const name = readString()
          object[name] = readPayload(childType)
        }
        return object
      }
      case TAG.INT_ARRAY: {
        need(4); const length = buffer.readInt32BE(pos); pos += 4
        const list = []
        for (let i = 0; i < length; i++) { need(4); list.push(buffer.readInt32BE(pos)); pos += 4 }
        return list
      }
      case TAG.LONG_ARRAY: {
        need(4); const length = buffer.readInt32BE(pos); pos += 4
        const list = []
        for (let i = 0; i < length; i++) { need(8); list.push(buffer.readBigInt64BE(pos)); pos += 8 }
        return list
      }
      default:
        throw new Error(`Unknown NBT tag type ${type}`)
    }
  }

  need(1)
  const rootType = buffer[pos++]
  if (rootType === TAG.END) return { value: null, bytesRead: pos - offset }
  if (namedRoot) readString() // pre-1.20.2 NBT roots carry a name
  const value = readPayload(rootType)
  return { value, bytesRead: pos - offset }
}

/** Flatten a Minecraft text component (NBT or JSON) to plain text. */
function textComponentToPlain (component) {
  if (component == null) return ''
  if (typeof component === 'string') {
    try { return textComponentToPlain(JSON.parse(component)) } catch { return component.replace(/§./g, '') }
  }
  if (Array.isArray(component)) return component.map(textComponentToPlain).join('')
  let text = component.text || ''
  if (component.translate) text += component.translate
  if (component.extra) text += textComponentToPlain(component.extra)
  if (component.with) text += ` ${textComponentToPlain(component.with)}`
  return String(text).replace(/§./g, '')
}

module.exports = { readNbt, textComponentToPlain, TAG }
