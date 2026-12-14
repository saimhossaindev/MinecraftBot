'use strict'
const { EventEmitter } = require('events')

/**
 * Safety controller: the one place that can stop everything.
 * States: running -> paused -> running; any -> stopped (emergency, owner only to clear).
 * Also rate-limits game actions so the bot never spams a server.
 */
class SafetyController extends EventEmitter {
  constructor ({ maxActionsPerSecond = 10 } = {}) {
    super()
    this.state = 'running'
    this.reason = null
    this.maxActionsPerSecond = maxActionsPerSecond
    this.actionTimes = []
    this.verificationRequired = false
  }

  pause (reason = 'Paused by owner') {
    if (this.state === 'stopped') return this.state
    this.state = 'paused'
    this.reason = reason
    this.emit('change', this.status())
    return this.state
  }

  resume () {
    if (this.state === 'stopped') return this.state // emergency stop needs explicit clear
    this.state = 'running'
    this.reason = null
    this.verificationRequired = false
    this.emit('change', this.status())
    return this.state
  }

  emergencyStop (reason = 'Emergency stop by owner') {
    this.state = 'stopped'
    this.reason = reason
    this.emit('emergency-stop', this.status())
    this.emit('change', this.status())
    return this.state
  }

  clearEmergencyStop () {
    if (this.state !== 'stopped') return this.state
    this.state = 'paused' // owner must still press resume: two deliberate steps
    this.reason = 'Emergency stop cleared; waiting for resume'
    this.emit('change', this.status())
    return this.state
  }

  /** Human verification (CAPTCHA / account check): pause and ask, never bypass. */
  requireHumanVerification (what) {
    this.verificationRequired = true
    return this.pause(`Human verification required: ${what}. Complete it yourself, then resume.`)
  }

  canAct () {
    return this.state === 'running' && !this.verificationRequired
  }

  /** Returns true if an action is allowed now; records it when allowed. */
  allowAction () {
    if (!this.canAct()) return false
    const now = Date.now()
    this.actionTimes = this.actionTimes.filter(t => now - t < 1000)
    if (this.actionTimes.length >= this.maxActionsPerSecond) return false
    this.actionTimes.push(now)
    return true
  }

  /** Auto-update may only apply when nothing important is happening. */
  isSafeToUpdate (snapshot = {}) {
    if (this.state === 'stopped') return { safe: false, reason: 'emergency stop is active' }
    if (snapshot.inCombat) return { safe: false, reason: 'bot is in combat' }
    if (snapshot.currentTask) return { safe: false, reason: `task running: ${snapshot.currentTask}` }
    if (snapshot.health != null && snapshot.health <= 8) return { safe: false, reason: 'health is low' }
    return { safe: true, reason: 'idle and safe' }
  }

  status () {
    return { state: this.state, reason: this.reason, verificationRequired: this.verificationRequired }
  }
}

module.exports = { SafetyController }
