'use strict'
const { encodeVarInt, encodeString } = require('./varint')

/** Cursor reader for one packet payload. Throws on truncated data. */
class PacketReader2 {
  constructor (buffer) {
    this.buffer = buffer
    this.offset = 0
  }

  remaining () { return this.buffer.length - this.offset }
  eof () { return this.offset >= this.buffer.length }

  varint () {
    let result = 0
    let shift = 0
    for (;;) {
      if (this.offset >= this.buffer.length) throw new Error('Truncated VarInt')
      const byte = this.buffer[this.offset++]
      result |= (byte & 0x7f) << shift
      if ((byte & 0x80) === 0) break
      shift += 7
      if (shift >= 35) throw new Error('VarInt too long')
    }
    return result | 0
  }

  varlong () {
    let result = 0n
    let shift = 0n
    for (;;) {
      if (this.offset >= this.buffer.length) throw new Error('Truncated VarLong')
      const byte = this.buffer[this.offset++]
      result |= BigInt(byte & 0x7f) << shift
      if ((byte & 0x80) === 0) break
      shift += 7n
      if (shift >= 70n) throw new Error('VarLong too long')
    }
    return BigInt.asIntN(64, result)
  }

  bool () { return this.u8() !== 0 }
  u8 () { this.need(1); return this.buffer[this.offset++] }
  i8 () { this.need(1); return this.buffer.readInt8(this.offset++) }
  u16 () { this.need(2); const v = this.buffer.readUInt16BE(this.offset); this.offset += 2; return v }
  i16 () { this.need(2); const v = this.buffer.readInt16BE(this.offset); this.offset += 2; return v }
  i32 () { this.need(4); const v = this.buffer.readInt32BE(this.offset); this.offset += 4; return v }
  i64 () { this.need(8); const v = this.buffer.readBigInt64BE(this.offset); this.offset += 8; return v }
  f32 () { this.need(4); const v = this.buffer.readFloatBE(this.offset); this.offset += 4; return v }
  f64 () { this.need(8); const v = this.buffer.readDoubleBE(this.offset); this.offset += 8; return v }

  need (count) {
    if (this.offset + count > this.buffer.length) throw new Error('Truncated packet')
  }

  bytes (count) {
    this.need(count)
    const value = this.buffer.subarray(this.offset, this.offset + count)
    this.offset += count
    return Buffer.from(value)
  }

  byteArray () { return this.bytes(this.varint()) }

  string () {
    const length = this.varint()
    this.need(length)
    const value = this.buffer.toString('utf8', this.offset, this.offset + length)
    this.offset += length
    return value
  }

  uuid () {
    const bytes = this.bytes(16)
    const hex = bytes.toString('hex')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }

  /** Packed block position: x 26 bits, z 26 bits, y 12 bits. */
  position () {
    const value = this.i64()
    const x = Number(BigInt.asIntN(26, value >> 38n))
    const y = Number(BigInt.asIntN(12, value))
    const z = Number(BigInt.asIntN(26, value >> 12n))
    return { x, y, z }
  }

  rest () {
    const value = this.buffer.subarray(this.offset)
    this.offset = this.buffer.length
    return Buffer.from(value)
  }
}

/** Small builder helpers for outgoing packets. */
const build = {
  varint: encodeVarInt,
  string: encodeString,
  bool: value => Buffer.from([value ? 1 : 0]),
  u8: value => Buffer.from([value & 0xff]),
  i8: value => { const b = Buffer.alloc(1); b.writeInt8(value, 0); return b },
  i32: value => { const b = Buffer.alloc(4); b.writeInt32BE(value | 0, 0); return b },
  i64: value => { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(value), 0); return b },
  f32: value => { const b = Buffer.alloc(4); b.writeFloatBE(value, 0); return b },
  f64: value => { const b = Buffer.alloc(8); b.writeDoubleBE(value, 0); return b },
  i16: value => { const b = Buffer.alloc(2); b.writeInt16BE(value | 0, 0); return b },
  position: (x, y, z) => {
    const packed = (BigInt(x & 0x3ffffff) << 38n) |
      (BigInt(z & 0x3ffffff) << 12n) |
      BigInt(y & 0xfff)
    const b = Buffer.alloc(8)
    b.writeBigInt64BE(BigInt.asIntN(64, packed), 0)
    return b
  },
  byteArray: bytes => Buffer.concat([encodeVarInt(bytes.length), bytes]),
  uuid: uuid => Buffer.from(String(uuid).replace(/-/g, ''), 'hex'),
  concat: (...parts) => Buffer.concat(parts)
}

module.exports = { PacketReader2, build }
