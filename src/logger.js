'use strict'
const fs = require('fs')
const path = require('path')
const { EventEmitter } = require('events')

class Logger extends EventEmitter {
  constructor (logDir = null, maxEntries = 500) {
    super()
    this.entries = []
    this.maxEntries = maxEntries
    this.logDir = logDir
    if (logDir) fs.mkdirSync(logDir, { recursive: true })
  }

  log (level, scope, message) {
    const entry = { time: new Date().toISOString(), level, scope, message: String(message) }
    this.entries.push(entry)
    if (this.entries.length > this.maxEntries) this.entries.shift()
    console.log(`[${entry.time.slice(11, 19)}] [${level}] [${scope}] ${entry.message}`)
    if (this.logDir) {
      const file = path.join(this.logDir, `${entry.time.slice(0, 10)}.log`)
      fs.appendFileSync(file, `${entry.time} [${level}] [${scope}] ${entry.message}\n`)
    }
    this.emit('entry', entry)
    return entry
  }

  info (scope, message) { return this.log('INFO', scope, message) }
  warn (scope, message) { return this.log('WARN', scope, message) }
  error (scope, message) { return this.log('ERROR', scope, message) }
  recent (limit = 100) { return this.entries.slice(-limit) }
}

module.exports = { Logger }
