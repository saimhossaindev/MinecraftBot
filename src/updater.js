'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const vm = require('vm')
const { EventEmitter } = require('events')
const { readZip } = require('./zip')

/**
 * Auto-updater.
 *
 * Flow: check a small JSON manifest -> if a newer version exists, download the
 * update ZIP -> verify its SHA-256 against the manifest -> back up every file
 * that will change -> apply (never touching config.json, .env, data/ or logs/)
 * -> syntax-check every updated JS file -> roll back automatically on failure.
 *
 * Manifest format (host it anywhere, e.g. a GitHub release):
 * {
 *   "version": "0.2.0",
 *   "url": "https://.../kit-minecraft-ai-0.2.0.zip",
 *   "sha256": "<hex sha256 of the zip>",
 *   "notes": "What changed",
 *   "channel": "stable"
 * }
 */

const PROTECTED = ['config.json', '.env']
const PROTECTED_DIRS = ['data/', 'logs/', 'node_modules/', '.backup/']

function parseVersion (version) {
  return String(version || '0.0.0').replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0)
}

function isNewer (candidate, current) {
  const a = parseVersion(candidate)
  const b = parseVersion(current)
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) > (b[i] || 0)) return true
    if ((a[i] || 0) < (b[i] || 0)) return false
  }
  return false
}

function sha256 (buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

async function fetchBuffer (url) {
  if (/^file:\/\//.test(url)) return fs.readFileSync(new URL(url))
  if (!/^https?:\/\//.test(url) && fs.existsSync(url)) return fs.readFileSync(url) // local path (testing/offline)
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status} for ${url}`)
  return Buffer.from(await response.arrayBuffer())
}

function isProtected (relativePath) {
  const normalized = relativePath.replace(/\\/g, '/')
  return PROTECTED.includes(normalized) || PROTECTED_DIRS.some(dir => normalized.startsWith(dir))
}

/** Strip a single shared top folder (kit-minecraft-ai/src/... -> src/...) */
function stripCommonRoot (files) {
  const roots = new Set(files.map(f => f.name.split('/')[0]))
  if (roots.size !== 1) return files
  const root = [...roots][0]
  if (!files.every(f => f.name.startsWith(`${root}/`))) return files
  // Only strip when the package clearly wraps the project (has package.json inside).
  if (!files.some(f => f.name === `${root}/package.json`)) return files
  return files.map(f => ({ ...f, name: f.name.slice(root.length + 1) })).filter(f => f.name)
}

class Updater extends EventEmitter {
  constructor ({ rootDir, config, logger, safety = null, getSnapshot = () => ({}) }) {
    super()
    this.rootDir = rootDir
    this.config = config.update || {}
    this.logger = logger
    this.safety = safety
    this.getSnapshot = getSnapshot
    this.timer = null
    this.lastCheck = null
    this.pendingUpdate = null
  }

  currentVersion () {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.rootDir, 'package.json'), 'utf8')).version
    } catch {
      return '0.0.0'
    }
  }

  async check () {
    this.lastCheck = new Date().toISOString()
    if (!this.config.enabled) return { status: 'disabled' }
    if (!this.config.manifestUrl) {
      return { status: 'no-manifest', message: 'Set update.manifestUrl in config.json to enable auto-update checks.' }
    }
    const manifest = JSON.parse((await fetchBuffer(this.config.manifestUrl)).toString('utf8'))
    if (manifest.channel && this.config.channel && manifest.channel !== this.config.channel) {
      return { status: 'wrong-channel', manifest }
    }
    const current = this.currentVersion()
    if (!isNewer(manifest.version, current)) {
      this.pendingUpdate = null
      return { status: 'up-to-date', current, latest: manifest.version }
    }
    this.pendingUpdate = manifest
    this.logger?.info('updater', `Update available: ${current} -> ${manifest.version}. ${manifest.notes || ''}`)
    this.emit('update-available', manifest)
    return { status: 'update-available', current, manifest }
  }

  backupDirFor (version) {
    return path.join(this.rootDir, '.backup', `before-${version}-${Date.now()}`)
  }

  /** Apply a manifest's update package. Returns {applied, version, files, backupDir}. */
  async apply (manifest = this.pendingUpdate) {
    if (!manifest) throw new Error('No update to apply. Run check() first.')
    if (!manifest.url || !manifest.sha256) throw new Error('Manifest must contain url and sha256.')

    const zipBuffer = await fetchBuffer(manifest.url)
    const actualHash = sha256(zipBuffer)
    if (actualHash !== String(manifest.sha256).toLowerCase()) {
      throw new Error(`SHA-256 mismatch: manifest ${manifest.sha256}, downloaded ${actualHash}. Update refused.`)
    }

    const files = stripCommonRoot(readZip(zipBuffer))
      .filter(f => !isProtected(f.name))
    if (!files.length) throw new Error('Update package contains no applicable files.')

    // Validate every target path stays inside the project (zip-slip guard).
    for (const file of files) {
      const target = path.resolve(this.rootDir, file.name)
      if (!target.startsWith(path.resolve(this.rootDir) + path.sep)) {
        throw new Error(`Unsafe path in update package: ${file.name}`)
      }
    }

    // Back up everything that will be overwritten, plus a file list for rollback.
    const backupDir = this.backupDirFor(manifest.version)
    fs.mkdirSync(backupDir, { recursive: true })
    const backedUp = []
    const created = []
    for (const file of files) {
      const target = path.join(this.rootDir, file.name)
      if (fs.existsSync(target)) {
        const backupTarget = path.join(backupDir, file.name)
        fs.mkdirSync(path.dirname(backupTarget), { recursive: true })
        fs.copyFileSync(target, backupTarget)
        backedUp.push(file.name)
      } else {
        created.push(file.name)
      }
    }
    fs.writeFileSync(path.join(backupDir, 'backup.json'), JSON.stringify({
      fromVersion: this.currentVersion(), toVersion: manifest.version,
      at: new Date().toISOString(), backedUp, created
    }, null, 2))

    try {
      for (const file of files) {
        const target = path.join(this.rootDir, file.name)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, file.data)
      }
      this.selfTest(files)
    } catch (error) {
      this.logger?.error('updater', `Update failed self-test, rolling back: ${error.message}`)
      this.rollback(backupDir)
      throw error
    }

    this.pendingUpdate = null
    this.pruneBackups()
    this.logger?.info('updater', `Updated to ${manifest.version} (${files.length} files). Restart to run the new version.`)
    this.emit('updated', { version: manifest.version, files: files.length, backupDir })
    return { applied: true, version: manifest.version, files: files.length, backupDir, restartRequired: true }
  }

  /** Compile (do not run) every updated JS file; also validate updated JSON. */
  selfTest (files) {
    for (const file of files) {
      if (file.name.endsWith('.js')) new vm.Script(file.data.toString('utf8'), { filename: file.name })
      if (file.name.endsWith('.json')) JSON.parse(file.data.toString('utf8'))
    }
  }

  rollback (backupDir = this.latestBackup()) {
    if (!backupDir || !fs.existsSync(path.join(backupDir, 'backup.json'))) {
      throw new Error('No backup found to roll back to.')
    }
    const info = JSON.parse(fs.readFileSync(path.join(backupDir, 'backup.json'), 'utf8'))
    for (const name of info.backedUp) {
      const target = path.join(this.rootDir, name)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(path.join(backupDir, name), target)
    }
    for (const name of info.created) {
      fs.rmSync(path.join(this.rootDir, name), { force: true })
    }
    this.logger?.warn('updater', `Rolled back to ${info.fromVersion} from ${path.basename(backupDir)}`)
    this.emit('rolled-back', info)
    return info
  }

  latestBackup () {
    const dir = path.join(this.rootDir, '.backup')
    if (!fs.existsSync(dir)) return null
    const entries = fs.readdirSync(dir)
      .map(name => ({ name, full: path.join(dir, name), time: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.time - a.time)
    return entries[0]?.full || null
  }

  pruneBackups () {
    const keep = this.config.keepBackups ?? 3
    const dir = path.join(this.rootDir, '.backup')
    if (!fs.existsSync(dir)) return
    const entries = fs.readdirSync(dir)
      .map(name => ({ full: path.join(dir, name), time: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.time - a.time)
    for (const entry of entries.slice(keep)) fs.rmSync(entry.full, { recursive: true, force: true })
  }

  /** Check, and apply automatically only when enabled, allowed and safe. */
  async checkAndMaybeApply () {
    const result = await this.check()
    if (result.status !== 'update-available') return result
    if (!this.config.autoApply) return { ...result, applied: false, reason: 'autoApply is off in config.json' }
    if (this.safety) {
      const gate = this.safety.isSafeToUpdate(this.getSnapshot())
      if (!gate.safe) {
        this.logger?.info('updater', `Update ${result.manifest.version} downloaded later: not safe now (${gate.reason}). Will retry next check.`)
        return { ...result, applied: false, reason: gate.reason }
      }
    }
    const applied = await this.apply(result.manifest)
    return { ...result, ...applied }
  }

  start () {
    if (!this.config.enabled || !this.config.manifestUrl) {
      this.logger?.info('updater', 'Auto-update is ready but no manifestUrl is set yet (see README).')
      return
    }
    const hours = this.config.checkIntervalHours || 6
    this.checkAndMaybeApply().catch(error => this.logger?.warn('updater', `Update check failed: ${error.message}`))
    this.timer = setInterval(() => {
      this.checkAndMaybeApply().catch(error => this.logger?.warn('updater', `Update check failed: ${error.message}`))
    }, hours * 3600 * 1000)
    if (this.timer.unref) this.timer.unref()
    this.logger?.info('updater', `Auto-update on: checking every ${hours}h, auto-apply ${this.config.autoApply ? 'on' : 'off'}.`)
  }

  stop () {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  status () {
    return {
      currentVersion: this.currentVersion(),
      enabled: Boolean(this.config.enabled),
      autoApply: Boolean(this.config.autoApply),
      manifestUrl: this.config.manifestUrl || null,
      lastCheck: this.lastCheck,
      pendingUpdate: this.pendingUpdate
        ? { version: this.pendingUpdate.version, notes: this.pendingUpdate.notes || '' }
        : null
    }
  }
}

module.exports = { Updater, isNewer, parseVersion, sha256, isProtected }
