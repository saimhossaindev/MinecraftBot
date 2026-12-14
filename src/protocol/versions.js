'use strict'

/**
 * Protocol version table. Login and configuration packet IDs are identical
 * across these versions; play-state IDs and a few field formats differ.
 * Add a version here only after testing it against a real server of that
 * version — never guess IDs.
 */
const VERSIONS = {
  763: {
    minecraft: '1.20.1',
    settingsParticleStatus: false,
    positionFormat: 'old',
    movementFlags: 'bool',
    chatChecksum: false,
    hasConfigurationState: false, // added in 1.20.2
    oldSlotFormat: true, // pre data-components
    jsonChat: true, // chat components are JSON strings, not NBT
    play: {
      client: {
        login: 0x28, keepAlive: 0x23, kickDisconnect: 0x1a, position: 0x3c,
        health: 0x57, time: 0x5e, gameStateChange: 0x1f, systemChat: 0x64,
        playerChat: 0x35, profilelessChat: 0x1b, ping: 0x32, abilities: 0x34,
        heldItemSlot: 0x4d, respawn: 0x41, mapChunk: 0x24,
        customPayload: 0x17, difficulty: 0x0c,
        spawnPosition: 0x50, experience: 0x56,
        windowItems: 0x12, setSlot: 0x14, spawnEntity: 0x01, namedEntitySpawn: 0x03,
        entityDestroy: 0x3e,
        entityTeleport: 0x68, relEntityMove: 0x2b, entityMoveLook: 0x2c, entityLook: 0x2d,
        entityEquipment: 0x55, playerInfo: 0x3a, playerRemove: 0x39, blockChange: 0x0a,
        multiBlockChange: 0x43, unloadChunk: 0x1e, openWindow: 0x30, closeWindow: 0x11,
        collect: 0x67, tileEntityData: 0x08, updateViewPosition: 0x4e,
        entityVelocity: 0x54, entityStatus: 0x1c, entityHeadRotation: 0x42
      },
      server: {
        teleportConfirm: 0x00, chatCommand: 0x04, chatMessage: 0x05,
        clientCommand: 0x07, settings: 0x08,
        customPayload: 0x0d, keepAlive: 0x12, position: 0x14,
        positionLook: 0x15, look: 0x16, ground: 0x17, entityAction: 0x1e, pong: 0x20, heldItemSlot: 0x28, armAnimation: 0x2f, blockDig: 0x1d, blockPlace: 0x31, useItem: 0x32, windowClick: 0x0b, useEntity: 0x10, closeWindow: 0x0c
      }
    }
  },
  767: {
    minecraft: '1.21.1',
    settingsParticleStatus: false,
    positionFormat: 'old', // x,y,z,yaw,pitch,flags,teleportId
    movementFlags: 'bool', // onGround boolean
    chatChecksum: false,
    play: {
      client: {
        login: 0x2b, keepAlive: 0x26, kickDisconnect: 0x1d, position: 0x40,
        health: 0x5d, time: 0x64, gameStateChange: 0x22, systemChat: 0x6c,
        playerChat: 0x39, profilelessChat: 0x1e, ping: 0x35, abilities: 0x38,
        heldItemSlot: 0x53, respawn: 0x47, mapChunk: 0x27,
        chunkBatchStart: 0x0d, chunkBatchFinished: 0x0c, customPayload: 0x19,
        cookieRequest: 0x16, storeCookie: 0x6b, difficulty: 0x0b,
        spawnPosition: 0x56, experience: 0x5c,
        windowItems: 0x13, setSlot: 0x15, spawnEntity: 0x01, entityDestroy: 0x42,
        entityTeleport: 0x70, relEntityMove: 0x2e, entityMoveLook: 0x2f, entityLook: 0x30,
        entityEquipment: 0x5b, playerInfo: 0x3e, playerRemove: 0x3d, blockChange: 0x09,
        multiBlockChange: 0x49, unloadChunk: 0x21, openWindow: 0x33, closeWindow: 0x12,
        collect: 0x6f, tileEntityData: 0x07, updateViewPosition: 0x54,
        entityVelocity: 0x5a, entityStatus: 0x1f, entityHeadRotation: 0x48
      },
      server: {
        teleportConfirm: 0x00, chatCommand: 0x04, chatMessage: 0x06,
        chunkBatchReceived: 0x08, clientCommand: 0x09, settings: 0x0a,
        customPayload: 0x12, cookieResponse: 0x11, keepAlive: 0x18, position: 0x1a,
        positionLook: 0x1b, look: 0x1c, ground: 0x1d, entityAction: 0x25, pong: 0x27, heldItemSlot: 0x2f, armAnimation: 0x36, blockDig: 0x24, blockPlace: 0x38, useItem: 0x39, windowClick: 0x0e, useEntity: 0x16, closeWindow: 0x0f
      }
    }
  },
  774: {
    minecraft: '1.21.11',
    settingsParticleStatus: true,
    positionFormat: 'new', // teleportId,x,y,z,dx,dy,dz,yaw,pitch,flags
    movementFlags: 'byte',
    chatChecksum: true,
    play: {
      client: {
        login: 0x30, keepAlive: 0x2b, kickDisconnect: 0x20, position: 0x46,
        health: 0x66, time: 0x6f, gameStateChange: 0x26, systemChat: 0x77,
        playerChat: 0x3f, profilelessChat: 0x21, ping: 0x3b, abilities: 0x3e,
        heldItemSlot: 0x67, respawn: 0x50, mapChunk: 0x2c,
        chunkBatchStart: 0x0c, chunkBatchFinished: 0x0b, customPayload: 0x18,
        cookieRequest: 0x15, storeCookie: 0x76, difficulty: 0x0a,
        spawnPosition: 0x5f, experience: 0x65,
        windowItems: 0x12, setSlot: 0x14, spawnEntity: 0x01, entityDestroy: 0x4b,
        entityTeleport: 0x7b, relEntityMove: 0x33, entityMoveLook: 0x34, entityLook: 0x36,
        entityEquipment: 0x64, playerInfo: 0x44, playerRemove: 0x43, blockChange: 0x08,
        multiBlockChange: 0x52, unloadChunk: 0x25, openWindow: 0x39, closeWindow: 0x11,
        collect: 0x7a, tileEntityData: 0x06, updateViewPosition: 0x5c,
        entityVelocity: 0x63, entityStatus: 0x22, entityHeadRotation: 0x51
      },
      server: {
        teleportConfirm: 0x00, chatCommand: 0x06, chatMessage: 0x08,
        chunkBatchReceived: 0x0a, clientCommand: 0x0b, settings: 0x0d,
        customPayload: 0x15, cookieResponse: 0x14, keepAlive: 0x1b, position: 0x1d,
        positionLook: 0x1e, look: 0x1f, ground: 0x20, entityAction: 0x29, playerInput: 0x2a, pong: 0x2c, heldItemSlot: 0x34, armAnimation: 0x3c, blockDig: 0x28, blockPlace: 0x3f, useItem: 0x40, windowClick: 0x11, useEntity: 0x19, closeWindow: 0x12
      }
    }
  },
  775: {
    minecraft: '26.1',
    settingsParticleStatus: true,
    positionFormat: 'new',
    movementFlags: 'byte',
    chatChecksum: true,
    play: {
      client: {
        login: 0x31, keepAlive: 0x2c, kickDisconnect: 0x20, position: 0x48,
        health: 0x68, time: 0x71, gameStateChange: 0x26, systemChat: 0x78,
        playerChat: 0x41, profilelessChat: 0x21, ping: 0x3d, abilities: 0x40,
        heldItemSlot: 0x69, respawn: 0x52, mapChunk: 0x2d,
        chunkBatchStart: 0x0c, chunkBatchFinished: 0x0b, customPayload: 0x18,
        cookieRequest: 0x15, storeCookie: 0x77, difficulty: 0x0a,
        spawnPosition: 0x61, experience: 0x67,
        windowItems: 0x12, setSlot: 0x14, spawnEntity: 0x01, entityDestroy: 0x4d,
        entityTeleport: 0x7d, relEntityMove: 0x35, entityMoveLook: 0x36, entityLook: 0x38,
        entityEquipment: 0x66, playerInfo: 0x46, playerRemove: 0x45, blockChange: 0x08,
        multiBlockChange: 0x54, unloadChunk: 0x25, openWindow: 0x3b, closeWindow: 0x11,
        collect: 0x7c, tileEntityData: 0x06, updateViewPosition: 0x5e,
        entityVelocity: 0x65, entityStatus: 0x22, entityHeadRotation: 0x53
      },
      server: {
        teleportConfirm: 0x00, chatCommand: 0x07, chatMessage: 0x09,
        chunkBatchReceived: 0x0b, clientCommand: 0x0c, settings: 0x0e,
        customPayload: 0x16, cookieResponse: 0x15, keepAlive: 0x1c, position: 0x1e,
        positionLook: 0x1f, look: 0x20, ground: 0x21, entityAction: 0x2a, playerInput: 0x2b, pong: 0x2d, heldItemSlot: 0x35, armAnimation: 0x3f, blockDig: 0x29, blockPlace: 0x42, useItem: 0x43, windowClick: 0x12, useEntity: 0x1a, closeWindow: 0x13
      }
    }
  }
}

/** Login-state packet IDs (same for all supported versions). */
const LOGIN = {
  client: { disconnect: 0x00, encryptionRequest: 0x01, success: 0x02, setCompression: 0x03, pluginRequest: 0x04, cookieRequest: 0x05 },
  server: { loginStart: 0x00, encryptionResponse: 0x01, pluginResponse: 0x02, acknowledged: 0x03, cookieResponse: 0x04 }
}

/** Configuration-state packet IDs (same for all supported versions). */
const CONFIGURATION = {
  client: {
    cookieRequest: 0x00, pluginMessage: 0x01, disconnect: 0x02, finish: 0x03,
    keepAlive: 0x04, ping: 0x05, resetChat: 0x06, registryData: 0x07,
    removeResourcePack: 0x08, addResourcePack: 0x09, storeCookie: 0x0a,
    transfer: 0x0b, featureFlags: 0x0c, tags: 0x0d, knownPacks: 0x0e,
    customReportDetails: 0x0f, serverLinks: 0x10
  },
  server: {
    settings: 0x00, cookieResponse: 0x01, pluginMessage: 0x02, finish: 0x03,
    keepAlive: 0x04, pong: 0x05, resourcePackResponse: 0x06, knownPacks: 0x07
  }
}

function versionInfo (protocolVersion) {
  const info = VERSIONS[protocolVersion]
  if (!info) {
    const supported = Object.entries(VERSIONS)
      .map(([protocol, v]) => `${v.minecraft} (protocol ${protocol})`).join(', ')
    throw new Error(`Protocol ${protocolVersion} is not supported yet. Supported: ${supported}. ` +
      'Many servers accept an older protocol through ViaVersion; set server.protocolVersion to a supported one.')
  }
  return info
}

module.exports = { VERSIONS, LOGIN, CONFIGURATION, versionInfo }
