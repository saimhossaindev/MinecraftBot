'use strict'
const net = require('net')
const {
  encodeVarInt, encodeString, encodeUnsignedShort, framePacket, PacketReader, decodeString
} = require('./varint')

/**
 * Server List Ping, implemented directly on a TCP socket.
 * This is the same handshake Minecraft uses in the multiplayer menu:
 * Handshake (next state = status) -> Status Request -> Status Response (JSON)
 * -> Ping -> Pong (latency). No Mineflayer, no libraries.
 */
function pingServer ({ host, port = 25565, protocolVersion = 767, timeoutMs = 5000 }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port })
    const reader = new PacketReader()
    let status = null
    let pingSentAt = null
    let settled = false

    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (error) reject(error)
      else resolve(value)
    }

    const timer = setTimeout(
      () => finish(new Error(`Timed out after ${timeoutMs}ms pinging ${host}:${port}`)), timeoutMs)

    socket.on('error', error => finish(error))
    socket.on('connect', () => {
      const handshake = framePacket(0x00, Buffer.concat([
        encodeVarInt(protocolVersion),
        encodeString(host),
        encodeUnsignedShort(port),
        encodeVarInt(1) // next state: status
      ]))
      const statusRequest = framePacket(0x00)
      socket.write(Buffer.concat([handshake, statusRequest]))
    })

    socket.on('data', chunk => {
      let packets
      try {
        packets = reader.push(chunk)
      } catch (error) {
        finish(error)
        return
      }
      for (const packet of packets) {
        if (!status && packet.id === 0x00) {
          const json = decodeString(packet.payload, 0)
          if (!json) continue
          try {
            status = JSON.parse(json.value)
          } catch {
            finish(new Error('Server returned invalid status JSON'))
            return
          }
          const payload = Buffer.alloc(8)
          pingSentAt = Date.now()
          payload.writeBigInt64BE(BigInt(pingSentAt), 0)
          socket.write(framePacket(0x01, payload))
        } else if (status && packet.id === 0x01) {
          finish(null, {
            host,
            port,
            latencyMs: Date.now() - pingSentAt,
            version: status.version || null,
            players: status.players || null,
            description: status.description || null,
            favicon: Boolean(status.favicon),
            raw: status
          })
          return
        }
      }
    })

    socket.on('close', () => {
      if (!settled) {
        if (status) {
          finish(null, {
            host, port, latencyMs: null,
            version: status.version || null,
            players: status.players || null,
            description: status.description || null,
            favicon: Boolean(status.favicon),
            raw: status
          })
        } else {
          finish(new Error(`Connection closed before status response from ${host}:${port}`))
        }
      }
    })
  })
}

function describeMotd (description) {
  if (!description) return ''
  if (typeof description === 'string') return description.replace(/§./g, '')
  let text = description.text || ''
  for (const part of description.extra || []) text += describeMotd(part)
  return text.replace(/§./g, '')
}

module.exports = { pingServer, describeMotd }
