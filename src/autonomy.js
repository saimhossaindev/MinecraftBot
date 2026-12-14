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
const summary0 = results => results.map(r => `${r.type}:${r.ok ? 'ok' : 'fail'}`).join(' ')

const SURVIVAL_OBJECTIVES = /survive|escape|avoid combat|obtain and eat|connect/i

class Autonomy {
  constructor ({ config, logger, safety, scheduler, ai, getSituation, getPlan, getClient, memory, brain = null }) {
    this.config = config.autonomy || {}
    this.logger = logger
    this.safety = safety
    this.scheduler = scheduler
    this.ai = ai
    this.getSituation = getSituation
    this.getPlan = getPlan
    this.getClient = getClient
    this.memory = memory
    this.brain = brain
    this.enabled = false
    this.running = false
    this.cycles = 0
    this.tasksRun = 0
    this.lastCycleAt = null
    this.lastError = null
    this.history = []
    this.stuckCount = 0
    this.lastObjective = null
  }

  status () {
    return {
      enabled: this.enabled,
      running: this.running,
      cycles: this.cycles,
      tasksRun: this.tasksRun,
      lastCycleAt: this.lastCycleAt,
      lastError: this.lastError,
      stuckCount: this.stuckCount,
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

    // AI advice runs in parallel so a slow free model never slows the bot.
    // Advice from the previous cycle is applied now; this cycle's request
    // will be ready for the next cycle (5s later).
    if (this.pendingAdvice) {
      const advice = this.pendingAdvice
      this.pendingAdvice = null
      const mayExecute = !SURVIVAL_OBJECTIVES.test(currentPlan.objective) || this.stuckCount >= 1
      if (mayExecute && advice.task && advice.task !== 'none' &&
        this.scheduler.handlers.has(advice.task) &&
        !tasks.some(t => t.type === advice.task)) {
        this.brain?.recordAi(advice, true, 'validated task, safe to run')
        this.logger?.info('autonomy',
          `AI ${this.stuckCount >= 1 ? 'unstick ' : ''}suggests ${advice.task}: ${advice.suggestion} — adding after plan tasks`)
        tasks = [...tasks, {
          type: advice.task,
          title: `AI suggestion: ${advice.suggestion}`,
          actions: [],
          timeoutSeconds: 600,
          recovery: 'Re-observe and replan'
        }]
      } else if (advice.task && advice.task !== 'none') {
        this.brain?.recordAi(advice, false, 'survival plan runs first / invalid task')
        this.logger?.info('autonomy',
          `AI suggests ${advice.task} (${advice.suggestion}); survival plan runs first`)
      }
    }
    if (this.ai?.enabled && !this.aiInFlight) {
      this.aiInFlight = true
      this.ai.advise({
        situation,
        currentPlan,
        objective: this.memory?.data?.objective || ''
      }).then(advice => { this.pendingAdvice = advice })
        .catch(error => this.logger?.warn('autonomy', `AI advice unavailable: ${error.message}`))
        .finally(() => { this.aiInFlight = false })
    }

    this.scheduler.enqueue(tasks)
    let results = await this.scheduler.runQueue({}, { maxRetries: 0 })
    this.tasksRun += results.length
    const allFailed = results.length > 0 && results.every(r => !r.ok)
    if (allFailed && currentPlan.objective === this.lastObjective) this.stuckCount += 1
    else if (!allFailed) this.stuckCount = 0
    this.lastObjective = currentPlan.objective
    if (allFailed) {
      // Never stand idle: explore a new area so the next cycle sees new
      // animals/trees/ores, and let AI advice lead the next cycle.
      this.logger?.warn('autonomy',
        `All tasks failed (${summary0(results)}); stuck x${this.stuckCount}. Exploring a new area instead of idling.`)
      if (this.scheduler.handlers.has('explore')) {
        this.scheduler.enqueue([{
          type: 'explore', title: 'Explore to unstick', actions: [],
          timeoutSeconds: 300, recovery: 'Re-observe and replan'
        }])
        const extra = await this.scheduler.runQueue({}, { maxRetries: 0 })
        results = [...results, ...extra]
        this.tasksRun += extra.length
      }
    }
    const summary = results.map(r => `${r.type}:${r.ok ? 'ok' : 'fail'}`).join(' ')
    this.history.push({ cycle: this.cycles, objective: currentPlan.objective, summary, at: this.lastCycleAt })
    this.logger?.info('autonomy', `Cycle ${this.cycles} done: ${summary || 'no tasks'}`)
    return { results }
  }
}

module.exports = { Autonomy }
