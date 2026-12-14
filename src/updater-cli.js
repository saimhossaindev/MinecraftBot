'use strict'
const path = require('path')
const { ROOT, loadConfig } = require('./config')
const { Logger } = require('./logger')
const { Updater } = require('./updater')

async function main () {
  const command = process.argv[2] || 'check'
  const config = loadConfig()
  const logger = new Logger()
  const updater = new Updater({ rootDir: ROOT, config, logger })

  if (command === 'check') {
    console.log(JSON.stringify(await updater.check(), null, 2))
  } else if (command === 'apply') {
    const result = await updater.check()
    if (result.status !== 'update-available') {
      console.log(`Nothing to apply: ${result.status}${result.message ? ` — ${result.message}` : ''}`)
      return
    }
    console.log(JSON.stringify(await updater.apply(result.manifest), null, 2))
    console.log('Restart the bot to run the new version.')
  } else if (command === 'rollback') {
    const info = updater.rollback(process.argv[3] ? path.resolve(process.argv[3]) : undefined)
    console.log(`Rolled back to ${info.fromVersion}. Restart the bot.`)
  } else {
    console.log('Usage: node src/updater-cli.js check | apply | rollback [backup-folder]')
    process.exitCode = 1
  }
}

main().catch(error => {
  console.error(`Updater error: ${error.message}`)
  process.exitCode = 1
})
