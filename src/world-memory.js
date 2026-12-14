'use strict'
const fs = require('fs')
const path = require('path')

/**
 * World memory (Phase 10): explored chunks, danger spots, resource spots,
 * named places and a strategy learning report. Pure JSON persistence
 * (zero dependencies); writes are atomic via temp file + rename.
 */

class WorldMemory {
  constructor (filePath) {
    this.filePath = filePath
    this.data = {
      exploredChunks: {}, // "cx,cz" -> {visits, lastAt}
      dangerSpots: [], // {x,y,z,reason,at}
      resourceSpots: [], // {x,y,z,kind,at}
      places: {}, // name -> {x,y,z,at}
      deaths: [] // {x,y,z,cause,at}
    }
    this.load()
  }

  load () {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
        this.data = { ...this.data, ...parsed }
      }
    } catch { /* corrupt memory starts fresh rather than crashing */ }
  }

  save () {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2))
    fs.renameSync(tmp, this.filePath)
  }

  recordPosition (position) {
    if (!position) return
    const key = `${Math.floor(position.x / 16)},${Math.floor(position.z / 16)}`
    const entry = this.data.exploredChunks[key] || { visits: 0 }
    entry.visits += 1
    entry.lastAt = new Date().toISOString()
    this.data.exploredChunks[key] = entry
  }

  recordDanger (position, reason) {
    this.data.dangerSpots.push({
      x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z),
      reason, at: new Date().toISOString()
    })
    this.data.dangerSpots = this.data.dangerSpots.slice(-100)
    this.save()
  }

  recordResource (position, kind) {
    const spot = {
      x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z),
      kind, at: new Date().toISOString()
    }
    const exists = this.data.resourceSpots.some(s =>
      s.kind === kind && Math.hypot(s.x - spot.x, s.z - spot.z) < 8)
    if (!exists) {
      this.data.resourceSpots.push(spot)
      this.data.resourceSpots = this.data.resourceSpots.slice(-200)
      this.save()
    }
    return spot
  }

  recordDeath (position, cause = 'unknown') {
    this.data.deaths.push({
      x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z),
      cause, at: new Date().toISOString()
    })
    this.recordDanger(position, `died here (${cause})`)
    this.save()
  }

  setPlace (name, position) {
    this.data.places[name] = {
      x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z),
      at: new Date().toISOString()
    }
    this.save()
    return this.data.places[name]
  }

  nearestResource (position, kind) {
    return this.data.resourceSpots
      .filter(s => !kind || s.kind === kind)
      .sort((a, b) =>
        Math.hypot(a.x - position.x, a.z - position.z) -
        Math.hypot(b.x - position.x, b.z - position.z))[0] || null
  }

  isDangerous (position, radius = 12) {
    return this.data.dangerSpots.some(s =>
      Math.hypot(s.x - position.x, s.z - position.z) <= radius)
  }

  summary () {
    return {
      exploredChunks: Object.keys(this.data.exploredChunks).length,
      dangerSpots: this.data.dangerSpots.length,
      resourceSpots: this.data.resourceSpots.length,
      places: this.data.places,
      deaths: this.data.deaths.length,
      recentDanger: this.data.dangerSpots.slice(-5),
      recentResources: this.data.resourceSpots.slice(-5)
    }
  }

  /** Strategy learning report from task outcomes + world memory. */
  report (memory) {
    const lines = []
    lines.push(`Explored chunks: ${Object.keys(this.data.exploredChunks).length}`)
    lines.push(`Known resource spots: ${this.data.resourceSpots.length}` +
      (this.data.resourceSpots.length
        ? ` (${[...new Set(this.data.resourceSpots.map(s => s.kind))].join(', ')})` : ''))
    lines.push(`Danger spots: ${this.data.dangerSpots.length}, deaths: ${this.data.deaths.length}`)
    if (memory?.data?.outcomes) {
      for (const [type, outcome] of Object.entries(memory.data.outcomes)) {
        const total = (outcome.success || 0) + (outcome.failure || 0)
        if (!total) continue
        const rate = Math.round((outcome.success || 0) / total * 100)
        lines.push(`Task ${type}: ${rate}% success (${outcome.success || 0}/${total})` +
          (rate < 40 ? ' — strategy: change area/method for this task' : ''))
      }
    }
    return lines.join('\n')
  }
}

module.exports = { WorldMemory }
