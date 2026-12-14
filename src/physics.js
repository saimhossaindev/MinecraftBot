'use strict'

/**
 * Player physics: gravity, jumping, collision, swimming basics.
 *
 * A deliberately faithful-enough model of vanilla player movement for a
 * survival bot: AABB 0.6 x 1.8, gravity 0.08/tick with 0.98 drag, jump
 * velocity 0.42, walk/sprint/sneak speeds matched to vanilla. Blocks are
 * treated as full cubes for collision in this phase; slabs/stairs/fences
 * get exact shapes in a later hardening pass.
 */

const PLAYER_HALF_WIDTH = 0.3
const PLAYER_HEIGHT = 1.8
const EYE_HEIGHT = 1.62
const GRAVITY = 0.08
const VERTICAL_DRAG = 0.98
const JUMP_VELOCITY = 0.42
const STEP_HEIGHT = 0.6

const SPEEDS = {
  walk: 4.317 / 20, // blocks per tick
  sprint: 5.612 / 20,
  sneak: 1.31 / 20,
  swim: 2.2 / 20
}

function yawPitchTo (from, to) {
  const dx = to.x - from.x
  const dy = to.y - (from.y + EYE_HEIGHT)
  const dz = to.z - from.z
  const horizontal = Math.hypot(dx, dz)
  return {
    yaw: Math.atan2(-dx, dz) * 180 / Math.PI,
    pitch: -Math.atan2(dy, horizontal) * 180 / Math.PI
  }
}

function forwardVector (yawDegrees) {
  const yaw = yawDegrees * Math.PI / 180
  return { x: -Math.sin(yaw), z: Math.cos(yaw) }
}

class Physics {
  constructor ({ world }) {
    this.world = world
    this.position = { x: 0, y: 0, z: 0 }
    this.velocity = { x: 0, y: 0, z: 0 }
    this.yaw = 0
    this.pitch = 0
    this.onGround = false
    this.inWater = false
    this.inLava = false
    this.controls = {
      forward: false, back: false, left: false, right: false,
      jump: false, sprint: false, sneak: false
    }
  }

  setPosition (position, yaw = this.yaw, pitch = this.pitch) {
    this.position = { x: position.x, y: position.y, z: position.z }
    this.yaw = yaw
    this.pitch = pitch
  }

  lookAt (point) {
    const { yaw, pitch } = yawPitchTo(this.position, point)
    this.yaw = yaw
    this.pitch = Math.max(-90, Math.min(90, pitch))
  }

  clearControls () {
    for (const key of Object.keys(this.controls)) this.controls[key] = false
  }

  blockSolid (x, y, z) {
    const block = this.world.getBlock(x, y, z)
    // Unloaded chunks: treat as solid so the bot does not fall into void
    // before the world arrives.
    if (!block) return true
    return block.isSolid
  }

  collidesAt (position) {
    const minX = Math.floor(position.x - PLAYER_HALF_WIDTH)
    const maxX = Math.floor(position.x + PLAYER_HALF_WIDTH)
    const minY = Math.floor(position.y)
    const maxY = Math.floor(position.y + PLAYER_HEIGHT)
    const minZ = Math.floor(position.z - PLAYER_HALF_WIDTH)
    const maxZ = Math.floor(position.z + PLAYER_HALF_WIDTH)
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          if (!this.blockSolid(x, y, z)) continue
          // AABB overlap test against the full block cube.
          if (position.x + PLAYER_HALF_WIDTH > x && position.x - PLAYER_HALF_WIDTH < x + 1 &&
            position.y + PLAYER_HEIGHT > y && position.y < y + 1 &&
            position.z + PLAYER_HALF_WIDTH > z && position.z - PLAYER_HALF_WIDTH < z + 1) {
            return { x, y, z }
          }
        }
      }
    }
    return null
  }

  /** Move along one axis, clamping against blocks. Returns true if blocked. */
  moveAxis (axis, amount) {
    if (amount === 0) return false
    const next = { ...this.position }
    next[axis] += amount
    const hit = this.collidesAt(next)
    if (!hit) {
      this.position = next
      return false
    }
    // Clamp to the block face we hit.
    if (axis === 'y') {
      this.position.y = amount < 0 ? hit.y + 1 : hit.y - PLAYER_HEIGHT
    } else if (axis === 'x') {
      this.position.x = amount > 0 ? hit.x - PLAYER_HALF_WIDTH - 0.001 : hit.x + 1 + PLAYER_HALF_WIDTH + 0.001
    } else {
      this.position.z = amount > 0 ? hit.z - PLAYER_HALF_WIDTH - 0.001 : hit.z + 1 + PLAYER_HALF_WIDTH + 0.001
    }
    // If clamping still collides (corner cases), stay put on this axis.
    if (this.collidesAt(this.position)) {
      this.position[axis] -= amount
      // Restore exact previous coordinate for this axis.
      this.position[axis] = next[axis] - amount
    }
    return true
  }

  updateFluidState () {
    const feet = this.world.getBlock(this.position.x, this.position.y + 0.4, this.position.z)
    const eyes = this.world.getBlock(this.position.x, this.position.y + EYE_HEIGHT, this.position.z)
    this.inWater = Boolean((feet && feet.name === 'water') || (eyes && eyes.name === 'water'))
    this.inLava = Boolean((feet && feet.name === 'lava') || (eyes && eyes.name === 'lava'))
  }

  /** One game tick (1/20s). */
  tick () {
    this.updateFluidState()
    const controls = this.controls

    // Desired horizontal velocity from controls, rotated by yaw.
    const forward = forwardVector(this.yaw)
    const right = { x: -forward.z, z: forward.x }
    let inputX = 0
    let inputZ = 0
    if (controls.forward) { inputX += forward.x; inputZ += forward.z }
    if (controls.back) { inputX -= forward.x; inputZ -= forward.z }
    if (controls.right) { inputX += right.x; inputZ += right.z }
    if (controls.left) { inputX -= right.x; inputZ -= right.z }
    const inputLength = Math.hypot(inputX, inputZ)
    if (inputLength > 0) { inputX /= inputLength; inputZ /= inputLength }

    const speed = this.inWater || this.inLava
      ? SPEEDS.swim
      : controls.sneak ? SPEEDS.sneak : controls.sprint && controls.forward ? SPEEDS.sprint : SPEEDS.walk
    const targetX = inputX * speed
    const targetZ = inputZ * speed

    // Ground: reach target speed quickly. Air: limited control, keep momentum.
    const accel = this.onGround ? 0.6 : 0.12
    this.velocity.x += Math.max(-accel * speed, Math.min(accel * speed, targetX - this.velocity.x))
    this.velocity.z += Math.max(-accel * speed, Math.min(accel * speed, targetZ - this.velocity.z))
    if (this.onGround && inputLength === 0) {
      this.velocity.x *= 0.4
      this.velocity.z *= 0.4
      if (Math.abs(this.velocity.x) < 0.001) this.velocity.x = 0
      if (Math.abs(this.velocity.z) < 0.001) this.velocity.z = 0
    }

    // Vertical.
    if (this.inWater || this.inLava) {
      this.velocity.y += controls.jump ? 0.04 : -0.02
      this.velocity.y *= 0.8
      this.velocity.y = Math.max(-0.15, Math.min(0.15, this.velocity.y))
    } else {
      if (controls.jump && this.onGround) {
        this.velocity.y = JUMP_VELOCITY
        this.onGround = false
      } else {
        this.velocity.y = (this.velocity.y - GRAVITY) * VERTICAL_DRAG
      }
    }

    const wasOnGround = this.onGround
    // Vertical first, then horizontal with step assist.
    const blockedY = this.moveAxis('y', this.velocity.y)
    if (blockedY) {
      this.onGround = this.velocity.y < 0
      this.velocity.y = 0
    } else {
      // Standing exactly on a block: check support below.
      this.onGround = this.velocity.y <= 0 &&
        Boolean(this.collidesAt({ ...this.position, y: this.position.y - 0.01 }))
      if (this.onGround && this.velocity.y < 0) this.velocity.y = 0
    }

    for (const axis of ['x', 'z']) {
      const amount = this.velocity[axis]
      const before = { ...this.position }
      const blocked = this.moveAxis(axis, amount)
      if (blocked && (wasOnGround || this.onGround)) {
        // Step assist for slabs/stairs (<= STEP_HEIGHT).
        const stepped = { ...before, y: before.y + STEP_HEIGHT }
        if (!this.collidesAt(stepped)) {
          this.position = stepped
          if (!this.moveAxis(axis, amount)) {
            // Settle back down onto the step.
            this.moveAxis('y', -STEP_HEIGHT)
            continue
          }
        }
        this.position = before
        this.velocity[axis] = 0
      } else if (blocked) {
        this.velocity[axis] = 0
      }
    }

    return {
      position: { ...this.position },
      velocity: { ...this.velocity },
      yaw: this.yaw,
      pitch: this.pitch,
      onGround: this.onGround,
      inWater: this.inWater,
      inLava: this.inLava
    }
  }
}

module.exports = { Physics, yawPitchTo, forwardVector, SPEEDS, EYE_HEIGHT, PLAYER_HEIGHT }
