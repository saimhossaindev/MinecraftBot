'use strict'

/**
 * Autonomy loop (Phase 9): the bot plays by itself.
 *
 * Cycle: observe -> deterministic plan -> (optional OpenRouter advice) ->
 * run plan tasks through the scheduler -> re-observe -> repeat.
 * Deterministic survival rules always outrank AI advice: the AI may suggest
 * a task, but only when the plan is not a survival emergency, and only
 * tasks with real registered handlers ever run.
 */

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const SURVIVAL_OBJECTIVES = /survive|escape|avoid combat|obtain and eat|connect/i

class Autonomy {
  constructor ({ config, logger, safety, scheduler, ai, getSituation, getPlan, getClient, memory }) {
    this.config = config.autonomy || {}
    this.logger = logger
    this.safety = safety
    this.scheduler = scheduler
    this.ai = ai
    this.getSituation = getSituation
    this.getPlan = getPlan
    this.getClient = getClient
    this.memory = memory
    this.enabled = false
    this.running = false
    this.cycles = 0
    this.tasksRun = 0
    this.lastCycleAt = null
    this.lastError = null
    this.history = []
  }

  status () {
    return {
      enabled: this.enabled,
      running: this.running,
      cycles: this.cycles,
      tasksRun: this.tasksRun,
      lastCycleAt: this.lastCycleAt,
      lastError: this.lastError,
      history: this.history.slice(-10)
    }
  }

  setEnabled (enabled) {
    this.enabled = Boolean(enabled)
    this.logger?.info('autonomy', `Autonomy ${this.enabled ? 'ON' : 'OFF'}`)
    if (this.enabled && !this.running) {
      this.loop().catch(error => {
        this.lastError = error.message
        this.logger?.error('autonomy', `Loop crashed: ${error.message}`)
      })
    }
    return this.enabled
  }

  async loop () {
    this.running = true
    try {
      while (this.enabled) {
        const intervalMs = (this.config.intervalSeconds || 30) * 1000
        try {
          await this.cycle()
        } catch (error) {
          this.lastError = error.message
          this.logger?.warn('autonomy', `Cycle failed: ${error.message}`)
        }
        if (!this.enabled) break
        // Wait the configured interval, waking early if disabled.
        const waitUntil = Date.now() + intervalMs
        while (this.enabled && Date.now() < waitUntil) await sleep(1000)
      }
    } finally {
      this.running = false
    }
  }

  async cycle () {
    this.cycles += 1
    this.lastCycleAt = new Date().toISOString()
    if (this.safety && !this.safety.canAct()) {
      this.logger?.warn('autonomy', `Paused by safety: ${this.safety.status().reason || this.safety.state}`)
      return { skipped: 'safety' }
    }
    const client = this.getClient()
    if (!client || client.state !== 'play' || !client.spawned) {
      this.logger?.info('autonomy', 'Waiting for connection/spawn')
      return { skipped: 'not-connected' }
    }
    // Guard mode while autonomous: hostiles get handled between tasks.
    if (!client.combat.guardEnabled) client.combat.setGuard(true)

    const situation = this.getSituation()
    const currentPlan = this.getPlan()
    this.logger?.info('autonomy',
      `Cycle ${this.cycles}: ${currentPlan.objective} (${currentPlan.tasks.map(t => t.type).join(', ')})`)

    let tasks = currentPlan.tasks.slice(0, this.config.maxTasksPerRun || 5)

    // Optional AI advice: only outside survival emergencies, only real tasks.
    if (this.ai?.enabled && !SURVIVAL_OBJECTIVES.test(currentPlan.objective)) {
      try {
        const advice = await this.ai.advise({
          situation,
          currentPlan,
          objective: this.memory?.data?.objective || ''
        })
        if (advice.task && advice.task !== 'none' &&
          this.scheduler.handlers.has(advice.task) &&
          !tasks.some(t => t.type === advice.task)) {
          this.logger?.info('autonomy',
            `AI suggests ${advice.task}: ${advice.suggestion} — adding after plan tasks`)
          tasks = [...tasks, {
            type: advice.task,
            title: `AI suggestion: ${advice.suggestion}`,
            actions: [],
            timeoutSeconds: 600,
            recovery: 'Re-observe and replan'
          }]
        }
      } catch (error) {
        this.logger?.warn('autonomy', `AI advice unavailable: ${error.message}`)
      }
    }

    this.scheduler.enqueue(tasks)
    const results = await this.scheduler.runQueue({}, { maxRetries: 0 })
    this.tasksRun += results.length
    const summary = results.map(r => `${r.type}:${r.ok ? 'ok' : 'fail'}`).join(' ')
    this.history.push({ cycle: this.cycles, objective: currentPlan.objective, summary, at: this.lastCycleAt })
    this.logger?.info('autonomy', `Cycle ${this.cycles} done: ${summary || 'no tasks'}`)
    return { results }
  }
}

module.exports = { Autonomy }
