'use strict'
const zlib = require('zlib')
const { encodeVarInt, decodeVarInt } = require('./varint')

/**
 * Packet framing with optional compression.
 *
 * Without compression: VarInt(length) + VarInt(packetId) + payload
 * With compression:    VarInt(length) + VarInt(dataLength) + data
 *   dataLength = 0        -> data is the raw packet (below threshold)
 *   dataLength = N (>0)   -> data is zlib-deflated packet of N raw bytes
 */

function framePacket (packetId, payload = Buffer.alloc(0), compressionThreshold = -1) {
  const body = Buffer.concat([encodeVarInt(packetId), payload])
  if (compressionThreshold < 0) {
    return Buffer.concat([encodeVarInt(body.length), body])
  }
  if (body.length < compressionThreshold) {
    const inner = Buffer.concat([encodeVarInt(0), body])
    return Buffer.concat([encodeVarInt(inner.length), inner])
  }
  const compressed = zlib.deflateSync(body)
  const inner = Buffer.concat([encodeVarInt(body.length), compressed])
  return Buffer.concat([encodeVarInt(inner.length), inner])
}

class Framer {
  constructor () {
    this.buffer = Buffer.alloc(0)
    this.compressionThreshold = -1
  }

  setCompression (threshold) {
    this.compressionThreshold = threshold
  }

  append (chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
  }

  /**
   * Parse ONE packet, or return null if incomplete. Parsing one at a time
   * matters: a Set Compression packet changes how the NEXT bytes in the same
   * TCP chunk must be read, so the caller handles each packet before the
   * following one is parsed.
   */
  nextPacket () {
    const length = decodeVarInt(this.buffer, 0)
    if (!length) return null
    if (length.value < 0 || length.value > 2097152 + 1024) {
      throw new Error(`Invalid packet length ${length.value}`)
    }
    const start = length.bytesRead
    const end = start + length.value
    if (this.buffer.length < end) return null
    let raw = this.buffer.subarray(start, end)
    this.buffer = this.buffer.subarray(end)

    if (this.compressionThreshold >= 0) {
      const dataLength = decodeVarInt(raw, 0)
      if (!dataLength) throw new Error('Missing compression data length')
      const data = raw.subarray(dataLength.bytesRead)
      if (dataLength.value === 0) {
        raw = data
      } else {
        raw = zlib.inflateSync(data)
        if (raw.length !== dataLength.value) {
          throw new Error(`Decompressed size mismatch: ${raw.length} != ${dataLength.value}`)
        }
      }
    }
    const id = decodeVarInt(raw, 0)
    if (!id) throw new Error('Missing packet id')
    return { id: id.value, payload: Buffer.from(raw.subarray(id.bytesRead)) }
  }

  /** Feed a TCP chunk; returns whole packets [{id, payload}]. */
  push (chunk) {
    this.append(chunk)
    const packets = []
    let packet
    while ((packet = this.nextPacket()) !== null) packets.push(packet)
    return packets
  }
}

module.exports = { framePacket, Framer }
