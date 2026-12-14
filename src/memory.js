'use strict'
const fs = require('fs')
const path = require('path')

/**
 * Persistent long-term memory.
 * Phase 1 storage is an atomic JSON file (no dependencies). The interface is
 * deliberately storage-shaped so it can move to SQLite later without changing
 * callers: locations, outcomes (learning), objectives and notes.
 */
class Memory {
  constructor (filePath) {
    this.filePath = filePath
    this.data = {
      version: 1,
      createdAt: new Date().toISOString(),
      objective: null,
      base: null,
      locations: [], // {kind, name, x,y,z, note, firstSeen, lastSeen, visits}
      outcomes: {}, // taskType -> {success, failure, lastError, avgMs}
      completedTasks: [],
      failedTasks: [],
      notes: []
    }
    this.load()
  }

  load () {
    if (!fs.existsSync(this.filePath)) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      this.data = { ...this.data, ...parsed }
    } catch {
      // Keep a corrupt memory file for inspection instead of silently deleting it.
      fs.renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`)
    }
  }

  save () {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2))
    fs.renameSync(tmp, this.filePath) // atomic on the same filesystem
  }

  setObjective (objective) {
    this.data.objective = objective
    this.save()
  }

  setBase (pos, note = '') {
    this.data.base = { ...pos, note, setAt: new Date().toISOString() }
    this.rememberLocation('base', 'Base', pos, note)
  }

  rememberLocation (kind, name, pos, note = '') {
    const now = new Date().toISOString()
    const existing = this.data.locations.find(l =>
      l.kind === kind && Math.abs(l.x - pos.x) < 3 && Math.abs(l.y - pos.y) < 3 && Math.abs(l.z - pos.z) < 3)
    if (existing) {
      existing.lastSeen = now
      existing.visits += 1
      if (note) existing.note = note
    } else {
      this.data.locations.push({
        kind, name, x: pos.x, y: pos.y, z: pos.z, note,
        firstSeen: now, lastSeen: now, visits: 1
      })
    }
    this.save()
  }

  locationsOfKind (kind) {
    return this.data.locations.filter(l => l.kind === kind)
  }

  nearestLocation (kind, pos) {
    const list = this.locationsOfKind(kind)
    if (!list.length || !pos) return null
    return list
      .map(l => ({ ...l, distance: Math.hypot(l.x - pos.x, l.y - pos.y, l.z - pos.z) }))
      .sort((a, b) => a.distance - b.distance)[0]
  }

  /** Learning = recorded outcomes that change future choices. Never self-modifying code. */
  recordOutcome (taskType, success, durationMs = null, error = null) {
    const stats = this.data.outcomes[taskType] || { success: 0, failure: 0, lastError: null, avgMs: null, samples: 0 }
    if (success) stats.success += 1
    else { stats.failure += 1; stats.lastError = error ? String(error) : stats.lastError }
    if (durationMs != null) {
      stats.samples += 1
      stats.avgMs = stats.avgMs == null ? durationMs : Math.round(stats.avgMs + (durationMs - stats.avgMs) / stats.samples)
    }
    this.data.outcomes[taskType] = stats
    const record = { taskType, success, durationMs, error: error ? String(error) : null, at: new Date().toISOString() }
    const list = success ? this.data.completedTasks : this.data.failedTasks
    list.push(record)
    if (list.length > 200) list.splice(0, list.length - 200)
    this.save()
    return stats
  }

  successRate (taskType) {
    const stats = this.data.outcomes[taskType]
    if (!stats || stats.success + stats.failure === 0) return null
    return stats.success / (stats.success + stats.failure)
  }

  addNote (note) {
    this.data.notes.push({ note: String(note), at: new Date().toISOString() })
    if (this.data.notes.length > 200) this.data.notes.shift()
    this.save()
  }

  summary () {
    return {
      objective: this.data.objective,
      base: this.data.base,
      locationCount: this.data.locations.length,
      locations: this.data.locations,
      outcomes: this.data.outcomes,
      completedCount: this.data.completedTasks.length,
      failedCount: this.data.failedTasks.length
    }
  }
}

module.exports = { Memory }
