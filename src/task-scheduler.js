'use strict'
const { EventEmitter } = require('events')

/**
 * Runs Level-3 tasks one at a time through registered specialist handlers.
 * Every task gets a timeout, bounded retries and a recorded outcome, so a
 * failure becomes memory the planner can learn from instead of a crash.
 */
class TaskScheduler extends EventEmitter {
  constructor ({ memory = null, safety = null, logger = null } = {}) {
    super()
    this.memory = memory
    this.safety = safety
    this.logger = logger
    this.handlers = new Map()
    this.queue = []
    this.current = null
    this.running = false
  }

  register (taskType, handler) {
    this.handlers.set(taskType, handler)
    return this
  }

  enqueue (tasks) {
    for (const t of tasks) this.queue.push(t)
    this.emit('queue', this.status())
    return this.queue.length
  }

  status () {
    return {
      current: this.current ? { type: this.current.type, title: this.current.title } : null,
      queued: this.queue.map(t => ({ type: t.type, title: t.title }))
    }
  }

  async runTask (task, context = {}) {
    const handler = this.handlers.get(task.type)
    const started = Date.now()
    if (!handler) {
      const error = new Error(`No module registered yet for task "${task.type}" (${task.title})`)
      error.code = 'NOT_IMPLEMENTED'
      if (this.memory) this.memory.recordOutcome(task.type, false, 0, error.message)
      throw error
    }
    const timeoutMs = (task.timeoutSeconds || 300) * 1000
    let timer
    try {
      const result = await Promise.race([
        handler(task, context),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Task timed out after ${task.timeoutSeconds}s: ${task.title}`)), timeoutMs)
        })
      ])
      if (this.memory) this.memory.recordOutcome(task.type, true, Date.now() - started)
      this.emit('task-complete', { task, result })
      return result
    } catch (error) {
      if (this.memory) this.memory.recordOutcome(task.type, false, Date.now() - started, error.message)
      this.emit('task-failed', { task, error })
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  /** Drain the queue. Stops cleanly on pause/emergency stop between tasks. */
  async runQueue (context = {}, { maxRetries = 1 } = {}) {
    if (this.running) return { alreadyRunning: true }
    this.running = true
    const results = []
    try {
      while (this.queue.length) {
        if (this.safety && !this.safety.canAct()) {
          this.logger?.warn('scheduler', `Stopped before next task: ${this.safety.status().reason || this.safety.state}`)
          break
        }
        const task = this.queue.shift()
        this.current = task
        let attempt = 0
        for (;;) {
          try {
            const result = await this.runTask(task, context)
            results.push({ type: task.type, ok: true, result })
            break
          } catch (error) {
            attempt += 1
            if (error.code === 'NOT_IMPLEMENTED' || attempt > maxRetries) {
              results.push({ type: task.type, ok: false, error: error.message, recovery: task.recovery })
              break
            }
            this.logger?.warn('scheduler', `Retrying ${task.title} (${attempt}/${maxRetries}): ${error.message}`)
          }
        }
        this.current = null
      }
    } finally {
      this.current = null
      this.running = false
      this.emit('queue', this.status())
    }
    return results
  }
}

module.exports = { TaskScheduler }
