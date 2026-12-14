'use strict'
const http = require('http')
const { DASHBOARD_HTML } = require('./page')

/**
 * Owner dashboard: pure Node http server, no dependencies.
 * Binds to 127.0.0.1 by default so only your own PC can open it.
 * Live updates use Server-Sent Events (simpler than WebSocket, same result).
 */
function createDashboard ({ host = '127.0.0.1', port = 8787, token = '', getState, control, logger }) {
  const clients = new Set()

  function sendJson (res, status, value) {
    const body = JSON.stringify(value)
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
    res.end(body)
  }

  function broadcast (event, data) {
    const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const res of clients) res.write(line)
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)

    // Health check for hosted platforms (Railway) — no auth, no data.
    if (req.method === 'GET' && url.pathname === '/healthz') {
      sendJson(res, 200, { ok: true })
      return
    }
    // The page itself is public so it can show a token login form; it
    // contains no data. Every API route needs the token when one is set:
    // ?token=... or x-dashboard-token header.
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(DASHBOARD_HTML) })
      res.end(DASHBOARD_HTML)
      return
    }
    if (token) {
      const supplied = url.searchParams.get('token') || req.headers['x-dashboard-token']
      if (supplied !== token) {
        sendJson(res, 401, { ok: false, error: 'Dashboard token required' })
        return
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      sendJson(res, 200, getState())
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      res.write(`event: state\ndata: ${JSON.stringify(getState())}\n\n`)
      clients.add(res)
      req.on('close', () => clients.delete(res))
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/control') {
      let body = ''
      req.on('data', chunk => { body += chunk; if (body.length > 10000) req.destroy() })
      req.on('end', async () => {
        try {
          const { action, value } = JSON.parse(body || '{}')
          const result = await control(action, value)
          broadcast('state', getState())
          sendJson(res, 200, { ok: true, result })
        } catch (error) {
          sendJson(res, 400, { ok: false, error: error.message })
        }
      })
      return
    }
    sendJson(res, 404, { ok: false, error: 'Not found' })
  })

  return {
    server,
    broadcast,
    listen () {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          logger?.info('dashboard', `Owner dashboard: http://${host}:${port}`)
          resolve(server.address())
        })
      })
    },
    close () {
      for (const res of clients) res.end()
      return new Promise(resolve => server.close(resolve))
    }
  }
}

module.exports = { createDashboard }
