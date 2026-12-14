'use strict'

/**
 * Minecraft protocol primitives, written from scratch.
 * VarInt: 7 bits per byte, little-endian groups, high bit = continue.
 * Strings: VarInt byte-length prefix + UTF-8 bytes.
 */

function encodeVarInt (value) {
  let v = value >>> 0 // protocol VarInts are signed 32-bit, sent as two's complement
  const bytes = []
  do {
    let byte = v & 0x7f
    v >>>= 7
    if (v !== 0) byte |= 0x80
    bytes.push(byte)
  } while (v !== 0)
  return Buffer.from(bytes)
}

function decodeVarInt (buffer, offset = 0) {
  let result = 0
  let shift = 0
  let pos = offset
  for (;;) {
    if (pos >= buffer.length) return null // incomplete, caller waits for more bytes
    const byte = buffer[pos]
    pos += 1
    result |= (byte & 0x7f) << shift
    if ((byte & 0x80) === 0) break
    shift += 7
    if (shift >= 35) throw new Error('VarInt is too long (protocol error)')
  }
  return { value: result | 0, bytesRead: pos - offset }
}

function encodeString (text) {
  const bytes = Buffer.from(String(text), 'utf8')
  return Buffer.concat([encodeVarInt(bytes.length), bytes])
}

function decodeString (buffer, offset = 0) {
  const length = decodeVarInt(buffer, offset)
  if (!length) return null
  const start = offset + length.bytesRead
  const end = start + length.value
  if (end > buffer.length) return null
  return { value: buffer.toString('utf8', start, end), bytesRead: length.bytesRead + length.value }
}

function encodeUnsignedShort (value) {
  const buffer = Buffer.alloc(2)
  buffer.writeUInt16BE(value & 0xffff, 0)
  return buffer
}

/** Frame a packet: VarInt(total length) + VarInt(packet id) + payload. */
function framePacket (packetId, payload = Buffer.alloc(0)) {
  const body = Buffer.concat([encodeVarInt(packetId), payload])
  return Buffer.concat([encodeVarInt(body.length), body])
}

/**
 * Incremental packet reader for a TCP stream: feed chunks, get whole packets.
 * Handles packets split across chunks and several packets in one chunk.
 */
class PacketReader {
  constructor () {
    this.buffer = Buffer.alloc(0)
  }

  push (chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    const packets = []
    for (;;) {
      const length = decodeVarInt(this.buffer, 0)
      if (!length) break
      const packetStart = length.bytesRead
      const packetEnd = packetStart + length.value
      if (this.buffer.length < packetEnd) break
      const raw = this.buffer.subarray(packetStart, packetEnd)
      const id = decodeVarInt(raw, 0)
      packets.push({ id: id.value, payload: raw.subarray(id.bytesRead) })
      this.buffer = this.buffer.subarray(packetEnd)
    }
    return packets
  }
}

module.exports = { encodeVarInt, decodeVarInt, encodeString, decodeString, encodeUnsignedShort, framePacket, PacketReader }
