'use strict'
const { EventEmitter } = require('events')

/**
 * Navigator: follows A* paths with the physics controller.
 *
 * goto() plans, walks waypoint to waypoint, jumps up blocks, replans when
 * stuck, and resolves/rejects honestly. follow() keeps replanning toward a
 * moving entity. stop() halts immediately and rejects the pending goto.
 */
class Navigator extends EventEmitter {
  constructor ({ client, logger = null }) {
    super()
    this.client = client
    this.logger = logger
    this.mode = 'idle' // idle | goto | follow
    this.path = []
    this.waypointIndex = 0
    this.goal = null
    this.goalRadius = 0.6
    this.deadline = null
    this.resolve = null
    this.reject = null
    this.followTarget = null // {entityId} or {playerName}
    this.lastReplanAt = 0
    this.replans = 0
    this.lastProgressPosition = null
    this.lastProgressAt = 0
    this.sprint = true
  }

  status () {
    return {
      mode: this.mode,
      goal: this.goal,
      waypoint: this.path[this.waypointIndex] || null,
      waypointsLeft: Math.max(0, this.path.length - this.waypointIndex),
      replans: this.replans,
      followTarget: this.followTarget
    }
  }

  planTo (goal, goalRadius = 0) {
    const result = this.client.pathfinder.findPath(this.client.physics.position, goal, {
      goalRadius: Math.max(0, Math.floor(goalRadius))
    })
    this.path = result.path
    this.waypointIndex = this.path.length > 1 ? 1 : 0
    this.lastReplanAt = Date.now()
    const logKey = `${Math.floor(goal.x)},${Math.floor(goal.y)},${Math.floor(goal.z)}:${result.path.length}:${result.complete}`
    if (logKey !== this.lastPathLogKey) {
      this.lastPathLogKey = logKey
      this.logger?.info('navigator',
        `Path to ${Math.floor(goal.x)},${Math.floor(goal.y)},${Math.floor(goal.z)}: ` +
        `${result.path.length} waypoints, visited ${result.visited}${result.complete ? '' : ' (partial, will replan)'}`)
    }
    return result
  }

  goto (goal, { radius = 0.6, timeoutMs = 120000, sprint = true } = {}) {
    this.stop('Replaced by a new goto', { silent: true })
    this.mode = 'goto'
    this.goal = { x: goal.x, y: goal.y, z: goal.z }
    this.goalRadius = radius
    this.sprint = sprint
    this.deadline = Date.now() + timeoutMs
    this.replans = 0
    this.lastProgressPosition = { ...this.client.physics.position }
    this.lastProgressAt = Date.now()
    const result = this.planTo(this.goal, radius)
    if (result.path.length === 0) {
      this.mode = 'idle'
      return Promise.reject(new Error('No path found to the goal'))
    }
    this.emit('start', this.status())
    return new Promise((resolve, reject) => {
      this.resolve = resolve
      this.reject = reject
    })
  }

  follow (target, { radius = 2.5, sprint = true } = {}) {
    this.stop('Replaced by follow', { silent: true })
    this.mode = 'follow'
    this.followTarget = target
    this.goalRadius = radius
    this.sprint = sprint
    this.replans = 0
    this.lastProgressPosition = { ...this.client.physics.position }
    this.lastProgressAt = Date.now()
    this.emit('start', this.status())
  }

  stop (reason = 'Stopped', { silent = false } = {}) {
    const wasActive = this.mode !== 'idle'
    this.mode = 'idle'
    this.path = []
    this.goal = null
    this.followTarget = null
    this.client.physics.clearControls()
    if (this.reject && !silent) {
      const reject = this.reject
      this.resolve = null
      this.reject = null
      reject(new Error(reason))
    } else if (silent) {
      // A replaced goto never settles from stop(); the new goto owns the promise.
      this.resolve = null
      this.reject = null
    }
    if (wasActive) this.emit('stop', { reason })
  }

  finish (error = null) {
    const resolve = this.resolve
    const reject = this.reject
    this.mode = 'idle'
    this.path = []
    this.resolve = null
    this.reject = null
    this.client.physics.clearControls()
    if (error) {
      this.emit('failed', { error: error.message })
      if (reject) reject(error)
    } else {
      this.emit('arrived', { position: { ...this.client.physics.position } })
      if (resolve) resolve({ position: { ...this.client.physics.position } })
    }
  }

  targetPosition () {
    if (this.mode === 'goto') return this.goal
    if (this.mode !== 'follow' || !this.followTarget) return null
    const world = this.client.world
    if (this.followTarget.entityId != null) {
      return world.entities.get(this.followTarget.entityId)?.position || null
    }
    if (this.followTarget.playerName) {
      const player = [...world.players.values()]
        .find(p => p.name?.toLowerCase() === this.followTarget.playerName.toLowerCase())
      if (!player) return null
      const entity = [...world.entities.values()].find(e => e.uuid === player.uuid)
      return entity?.position || null
    }
    return null
  }

  /** Called every physics tick by the client movement loop. */
  tick () {
    if (this.mode === 'idle') return
    const physics = this.client.physics
    const position = physics.position
    const target = this.targetPosition()

    if (!target) {
      if (this.mode === 'follow') {
        physics.clearControls()
        return // wait for the target to appear
      }
      this.finish(new Error('Goal lost'))
      return
    }

    const distanceToGoal = Math.hypot(target.x - position.x, target.z - position.z)
    const yDifference = Math.abs(target.y - position.y)

    if (this.mode === 'goto') {
      if (distanceToGoal <= this.goalRadius && yDifference <= 1.5) {
        this.finish()
        return
      }
      if (Date.now() > this.deadline) {
        this.finish(new Error('Goto timed out'))
        return
      }
    } else if (this.mode === 'follow') {
      if (distanceToGoal <= this.goalRadius && yDifference <= 2) {
        physics.clearControls()
        physics.lookAt({ x: target.x, y: target.y + 1.6, z: target.z })
        return
      }
      // Replan toward the moving target about once a second.
      if (Date.now() - this.lastReplanAt > 1000) {
        this.goal = { ...target }
        this.planTo(target, this.goalRadius)
      }
    }

    // Stuck detection: barely moved while trying for 2 seconds.
    if (Date.now() - this.lastProgressAt > 2000) {
      const moved = Math.hypot(
        position.x - this.lastProgressPosition.x,
        position.z - this.lastProgressPosition.z)
      this.lastProgressPosition = { ...position }
      this.lastProgressAt = Date.now()
      if (moved < 0.25) {
        this.replans += 1
        if (this.replans === 1 || this.replans % 3 === 0) {
          this.logger?.warn('navigator', `Stuck, escaping (${this.replans})`)
        }
        if (this.replans > 8 && this.mode === 'goto') {
          this.finish(new Error('Stuck: could not make progress after escaping'))
          return
        }
        // Escape like a player: face goal, sprint, jump, strafe alternating.
        physics.lookAt({ x: target.x, y: position.y + 1.62, z: target.z })
        physics.pitch = 0
        physics.controls.forward = true
        physics.controls.jump = true
        physics.controls.left = this.replans % 2 === 0
        physics.controls.right = this.replans % 2 === 1
        this.escapeUntil = Date.now() + 1200
        if (this.replans >= 3 && !this.diggingOut) {
          // Likely in a pit/hole: dig the block ahead at head level to
          // make a step out, like a player would.
          this.diggingOut = true
          const dx = Math.sign(Math.round(target.x - position.x)) || 1
          const dz = Math.sign(Math.round(target.z - position.z))
          const ahead = Math.abs(target.x - position.x) >= Math.abs(target.z - position.z)
            ? { x: Math.floor(position.x) + dx, y: Math.floor(position.y) + 1, z: Math.floor(position.z) }
            : { x: Math.floor(position.x), y: Math.floor(position.y) + 1, z: Math.floor(position.z) + dz }
          const block = this.client.world.getBlock(ahead.x, ahead.y, ahead.z)
          if (block && !block.isAir && block.name !== 'bedrock') {
            this.logger?.warn('navigator', `Digging out through ${block.name} at ${ahead.x},${ahead.y},${ahead.z}`)
            this.client.actions.digBlock(ahead)
              .catch(() => null)
              .finally(() => { this.diggingOut = false })
          } else {
            this.diggingOut = false
          }
        }
        this.planTo(target, this.goalRadius)
      }
    }

    if (this.escapeUntil && Date.now() < this.escapeUntil) return
    physics.controls.left = false
    physics.controls.right = false
    // Current waypoint.
    let waypoint = this.path[this.waypointIndex]
    while (waypoint) {
      const wx = waypoint.x + 0.5
      const wz = waypoint.z + 0.5
      const horizontal = Math.hypot(wx - position.x, wz - position.z)
      const isLast = this.waypointIndex >= this.path.length - 1
      const reach = isLast ? 0.45 : 0.55
      if (horizontal <= reach && Math.abs(waypoint.y - position.y) <= 1.2) {
        this.waypointIndex += 1
        waypoint = this.path[this.waypointIndex]
        continue
      }
      break
    }
    if (!waypoint) {
      // Path exhausted: replan if not at the goal yet.
      if (this.mode === 'goto' && distanceToGoal > this.goalRadius) {
        // Direct escape attempt (e.g. standing in a dug pit): face the goal,
        // walk and jump. The replan below still bounds total attempts.
        physics.lookAt({ x: target.x, y: position.y + 1.62, z: target.z })
        physics.pitch = 0
        physics.controls.forward = true
        physics.controls.jump = true
        this.replans += 1
        if (this.replans > 8) {
          this.finish(new Error('Path ended before reaching the goal'))
          return
        }
        this.planTo(target, this.goalRadius)
        return
      }
      physics.clearControls()
      return
    }

    const wx = waypoint.x + 0.5
    const wz = waypoint.z + 0.5
    physics.lookAt({ x: wx, y: waypoint.y + 1.62, z: wz })
    physics.pitch = 0
    physics.controls.forward = true
    physics.controls.back = false
    physics.controls.left = false
    physics.controls.right = false
    physics.controls.sneak = false
    physics.controls.sprint = this.sprint && distanceToGoal > 2 &&
      (this.client.food == null || this.client.food > 6)
    // Jump when the waypoint is a block higher and we are close to it,
    // or when blocked against a block while moving.
    const horizontalToWaypoint = Math.hypot(wx - position.x, wz - position.z)
    physics.controls.jump = Boolean(
      (waypoint.y > position.y + 0.5 && horizontalToWaypoint < 1.4) ||
      physics.inWater)
  }
}

module.exports = { Navigator }
