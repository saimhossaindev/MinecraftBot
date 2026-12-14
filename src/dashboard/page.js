'use strict'

/** Owner dashboard page, served by server.js. No external assets. */
const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kit Minecraft AI - Owner Dashboard</title>
<style>
  :root { color-scheme: dark; --bg:#0c0f0d; --card:#151a17; --line:#26302a; --text:#e8f0ea; --muted:#93a69a; --accent:#7ee787; --danger:#ff7b72; }
  * { box-sizing: border-box; }
  body { margin:0; font-family: system-ui, Segoe UI, Roboto, sans-serif; background:var(--bg); color:var(--text); }
  header { padding:20px 24px 8px; display:flex; flex-wrap:wrap; gap:12px; align-items:baseline; }
  h1 { font-size:22px; margin:0; } .sub { color:var(--muted); font-size:14px; }
  main { padding:12px 16px 24px; columns:340px; column-gap:14px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:14px; margin:0 0 14px; break-inside:avoid; }
  .card h2 { font-size:14px; text-transform:uppercase; letter-spacing:.08em; color:var(--muted); margin:0 0 12px; }
  .row { display:flex; justify-content:space-between; gap:12px; padding:4px 0; font-size:14px; }
  .row span:first-child { color:var(--muted); }
  button { background:#1d2620; color:var(--text); border:1px solid var(--line); border-radius:10px; padding:9px 14px; cursor:pointer; font-size:14px; }
  button:hover { border-color:var(--accent); } button.danger { border-color:var(--danger); color:var(--danger); }
  .buttons { display:flex; flex-wrap:wrap; gap:8px; }
  input { width:100%; background:#0f1411; color:var(--text); border:1px solid var(--line); border-radius:10px; padding:10px; margin-bottom:8px; }
  ul { margin:0; padding-left:18px; font-size:14px; } li { padding:2px 0; }
  #logs { font-family:ui-monospace, Consolas, monospace; font-size:13px; height:65vh; min-height:420px; overflow:auto; white-space:pre-wrap; word-break:break-word; background:#0b0f0c; border:1px solid var(--line); border-radius:8px; padding:12px; }
  #login { position:fixed; inset:0; background:rgba(6,9,7,.92); display:none; align-items:center; justify-content:center; z-index:10; padding:20px; }
  #login .box { background:var(--card); border:1px solid var(--line); border-radius:16px; padding:28px; max-width:380px; width:100%; }
  #login h2 { margin:0 0 8px; font-size:20px; } #login p { color:var(--muted); font-size:14px; }
  #loginError { color:var(--danger); font-size:14px; min-height:20px; }
  #btnLogout { margin-left:auto; }
  .bar { height:12px; background:#0f1411; border:1px solid var(--line); border-radius:6px; overflow:hidden; margin:4px 0 8px; }
  .bar > div { height:100%; transition:width .4s; }
  .invGrid { display:grid; grid-template-columns:repeat(9,1fr); gap:4px; margin-top:8px; }
  .slot { position:relative; aspect-ratio:1; background:#0f1411; border:1px solid var(--line); border-radius:6px; display:flex; align-items:center; justify-content:center; }
  .slot.held { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent); }
  .slot img { width:82%; height:82%; image-rendering:pixelated; }
  .slot .count { position:absolute; right:3px; bottom:1px; font-size:11px; font-weight:700; text-shadow:1px 1px 0 #000; }
  .slot .dur { position:absolute; left:3px; right:3px; bottom:2px; height:3px; background:#333; border-radius:2px; }
  .slot .dur > div { height:100%; background:#7ee787; border-radius:2px; }
  .equipRow { display:grid; grid-template-columns:repeat(5,1fr); gap:4px; margin-top:8px; }
  .equipRow .slot::after { content:attr(data-label); position:absolute; top:1px; left:3px; font-size:9px; color:var(--muted); }
</style>
</head>
<body>
<div id="login">
  <div class="box">
    <h2>Dashboard login</h2>
    <p>Enter your dashboard token (the DASHBOARD_TOKEN you set in Railway Variables). It is remembered on this device only.</p>
    <input id="tokenInput" type="password" placeholder="Dashboard token" autocomplete="current-password">
    <div id="loginError"></div>
    <button id="btnLogin" style="width:100%">Open dashboard</button>
  </div>
</div>
<header>
  <h1>Kit Minecraft AI</h1>
  <div class="sub" id="version">loading...</div>
  <button id="btnLogout">Log out</button>
</header>
<main>
  <section class="card"><h2>Server</h2><div id="server"></div></section>
  <section class="card"><h2>Bot</h2><div id="bot"></div></section>
  <section class="card"><h2>Current plan</h2><div id="plan"></div></section>
  <section class="card"><h2>Controls</h2>
    <input id="objective" placeholder="New objective, e.g. Get full iron armor">
    <div class="buttons">
      <button id="btnObjective">Set objective</button>
      <button id="btnPause">Pause</button>
      <button id="btnResume">Resume</button>
      <button id="btnCheckServer">Check server</button>
      <button id="btnConnect">Connect bot</button>
      <button id="btnDisconnect">Disconnect bot</button>
      <button id="btnCheckUpdate">Check update</button>
      <button class="danger" id="btnStop">Emergency stop</button>
      <button id="btnClearStop">Clear stop</button>
    </div>
    <div style="display:flex;gap:6px;margin-top:10px">
      <input id="gotoX" placeholder="X" style="flex:1">
      <input id="gotoY" placeholder="Y" style="flex:1">
      <input id="gotoZ" placeholder="Z" style="flex:1">
    </div>
    <div class="buttons">
      <button id="btnGoto">Go to</button>
      <button id="btnFollow">Follow owner</button>
      <button id="btnStopMoving">Stop moving</button>
    </div>
    <div class="buttons">
      <button id="btnCollectWood">Collect wood</button>
      <button id="btnMineStone">Mine stone</button>
      <button id="btnGatherFood">Gather food</button>
      <button id="btnEat">Eat</button>
      <button id="btnRunPlan">Run plan</button>
      <button id="btnUpgrade">Upgrade equipment</button>
    </div>
    <div class="buttons">
      <input id="craftItem" type="text" placeholder="Item to craft, e.g. stone_pickaxe">
      <button id="btnCraft">Craft</button>
    </div>
    <div class="buttons">
      <input id="mineResource" type="text" placeholder="Resource, e.g. iron">
      <button id="btnMine">Mine</button>
      <button id="btnScanOres">Scan ores</button>
      <button id="btnAiAdvise">Ask AI</button>
      <button id="btnFight">Fight</button>
      <button id="btnFlee">Flee</button>
      <button id="btnGuard">Guard on/off</button>
      <button id="btnShelter">Shelter</button>
      <button id="btnAutonomy">Autonomy on/off</button>
      <button id="btnBuildHut">Build hut</button>
      <button id="btnBuildWall">Build wall</button>
      <button id="btnBuildFarm">Build farm</button>
      <button id="btnDeposit">Deposit valuables</button>
    </div>
    <div class="buttons">
      <button data-move="forward">▲ Forward</button>
      <button data-move="left">◀ Left</button>
      <button data-move="back">▼ Back</button>
      <button data-move="right">Right ▶</button>
      <button data-move="jump">Jump</button>
    </div>
    <input id="chat" placeholder="Chat message for the bot to send in game" style="margin-top:10px">
    <div class="buttons"><button id="btnChat">Send chat</button></div>
    <p class="sub" id="controlResult"></p>
  </section>
  <section class="card"><h2>Inventory</h2><div id="inventory"></div><div class="equipRow" id="equipment"></div><div class="invGrid" id="invGrid"></div></section>
  <section class="card"><h2>World around bot</h2><div id="world"></div></section>
  <section class="card"><h2>Memory</h2><div id="memory"></div></section>
  <section class="card"><h2>World map (bot in center)</h2><canvas id="map" width="330" height="330" style="width:100%;image-rendering:pixelated;border-radius:8px"></canvas><p class="sub" id="mapInfo"></p></section>
  <section class="card"><h2>Minecore Brain</h2><div id="brain"></div></section>
  <section class="card"><h2>Autonomy & AI</h2><div id="autonomy"></div></section>
  <section class="card"><h2>Configuration (Railway Variables)</h2><div id="config"></div><p class="sub">Change values in Railway → Variables, then redeploy. Secrets are masked.</p></section>
  <section class="card"><h2>Auto-update</h2><div id="update"></div></section>
  <section class="card" style="column-span:all"><h2>Logs</h2><div id="logs"></div></section>
</main>
<script>
function el(id) { return document.getElementById(id) }
function iconFallback(img) { img.onerror = null; img.src = img.getAttribute('data-fallback') }
function esc(v) { return String(v == null ? '-' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;') }
function row(k, v) { return '<div class="row"><span>' + esc(k) + '</span><strong>' + esc(v) + '</strong></div>' }
function render(s) {
  el('version').textContent = 'v' + s.version + ' - ' + s.bot.username + ' - objective: ' + (s.objective || '-')
  el('server').innerHTML =
    row('Address', s.connection.host + ':' + s.connection.port) +
    row('State', s.connection.state) +
    row('Version', s.connection.version && s.connection.version.name) +
    row('Players', s.connection.players ? s.connection.players.online + '/' + s.connection.players.max : null) +
    row('Latency', s.connection.latencyMs != null ? s.connection.latencyMs + ' ms' : null) +
    row('MOTD', (s.connection.motd || '').slice(0, 90))
  var botSnap = s.connection.bot || {}
  var hearts = s.situation.health != null ? Math.max(0, Math.min(100, s.situation.health * 5)) : 0
  var hunger = s.situation.food != null ? Math.max(0, Math.min(100, s.situation.food * 5)) : 0
  el('bot').innerHTML =
    row('Safety', s.safety.state + (s.safety.reason ? ' (' + s.safety.reason + ')' : '')) +
    row('Health', s.situation.health != null ? s.situation.health + '/20' : 'not in game yet') +
    '<div class="bar"><div style="width:' + hearts + '%;background:#e5484d"></div></div>' +
    row('Food', s.situation.food != null ? s.situation.food + '/20' : 'not in game yet') +
    '<div class="bar"><div style="width:' + hunger + '%;background:#e8a13d"></div></div>' +
    row('XP level', botSnap.experience ? botSnap.experience.level : null) +
    row('Game mode', ['survival','creative','adventure','spectator'][botSnap.gameMode] || botSnap.gameMode) +
    row('Time of day', botSnap.timeOfDay != null ? botSnap.timeOfDay + (botSnap.timeOfDay > 13000 && botSnap.timeOfDay < 23000 ? ' (night)' : ' (day)') : null) +
    row('Held item', botSnap.inventory && botSnap.inventory.heldItem ? botSnap.inventory.heldItem.name : 'empty hand') +
    row('Autonomy', s.autonomy && s.autonomy.enabled ? 'ON - playing by itself' : 'OFF') +
    row('Threat level', s.situation.threatLevel) +
    row('Position', s.situation.position ? Math.round(s.situation.position.x) + ', ' + Math.round(s.situation.position.y) + ', ' + Math.round(s.situation.position.z) : null) +
    row('Chunks loaded', s.situation.chunkCount) +
    row('Dimension', s.connection.bot && s.connection.bot.dimension) +
    row('Movement', s.connection.bot && s.connection.bot.navigator && s.connection.bot.navigator.mode) +
    row('Current task', (s.tasks.current && s.tasks.current.title) || 'none') +
    row('Queued tasks', s.tasks.queued.length)
  var items = s.plan.tasks.map(function (t) {
    var learned = t.learnedSuccessRate != null ? ' (' + t.learnedSuccessRate + '% success before)' : ''
    return '<li>' + esc(t.title) + esc(learned) + '</li>'
  }).join('')
  el('plan').innerHTML = '<strong>' + esc(s.plan.objective) + '</strong>' +
    '<p class="sub">' + esc(s.plan.explanation) + '</p><ul>' + items + '</ul>'
  var inv = s.connection.bot && s.connection.bot.inventory
  function itemIcon(name) {
    var base = 'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.20.1/assets/minecraft/textures/'
    return '<img alt="" src="' + base + 'item/' + name + '.png" data-fallback="' + base + 'block/' + name + '.png" onerror="iconFallback(this)">'
  }
  function slotHtml(item, held, label) {
    if (!item || !item.name) return '<div class="slot"' + (label ? ' data-label="' + label + '"' : '') + '></div>'
    var dur = item.durabilityLeft != null && item.maxDamage
      ? '<div class="dur"><div style="width:' + Math.round(item.durabilityLeft / item.maxDamage * 100) + '%"></div></div>' : ''
    return '<div class="slot' + (held ? ' held' : '') + '"' + (label ? ' data-label="' + label + '"' : '') +
      ' title="' + esc(item.name) + ' x' + item.count + '">' + itemIcon(item.name) +
      (item.count > 1 ? '<span class="count">' + item.count + '</span>' : '') + dur + '</div>'
  }
  if (inv && inv.known && inv.slots) {
    el('inventory').innerHTML =
      row('Held item', inv.heldItem ? inv.heldItem.name + ' x' + inv.heldItem.count : 'empty hand') +
      row('Empty slots', inv.emptySlots + ' / 36') +
      row('Total items', inv.items.reduce(function (a, i) { return a + i.count }, 0))
    var eq = inv.equipment || {}
    el('equipment').innerHTML =
      slotHtml(eq.helmet, false, 'head') + slotHtml(eq.chestplate, false, 'chest') +
      slotHtml(eq.leggings, false, 'legs') + slotHtml(eq.boots, false, 'feet') +
      slotHtml(eq.offhand, false, 'offhand')
    var order = []
    for (var i = 9; i <= 35; i++) order.push(i)
    for (var j = 36; j <= 44; j++) order.push(j)
    el('invGrid').innerHTML = order.map(function (idx) {
      return slotHtml(inv.slots[idx], idx === 36 + inv.heldSlot)
    }).join('')
  } else {
    el('inventory').innerHTML = '<p class="sub">Not in game yet.</p>'
    el('equipment').innerHTML = ''
    el('invGrid').innerHTML = ''
  }
  var world = s.connection.bot && s.connection.bot.world
  el('world').innerHTML = world
    ? row('Block below', world.blockBelow && world.blockBelow.name) +
      row('Entities nearby', world.entityCount) +
      (world.nearbyBlocks.length
        ? '<ul>' + world.nearbyBlocks.slice(0, 10).map(function (b) { return '<li>' + esc(b.name) + ' x' + b.count + '</li>' }).join('') + '</ul>'
        : '<p class="sub">No blocks loaded yet.</p>') +
      (world.nearestEntities.length
        ? '<p class="sub">Nearest: ' + world.nearestEntities.map(function (e) { return esc(e.name) + ' (' + e.distance + 'm)' }).join(', ') + '</p>'
        : '')
    : '<p class="sub">Not in game yet.</p>'
  el('memory').innerHTML =
    row('Base', s.memory.base ? s.memory.base.x + ', ' + s.memory.base.y + ', ' + s.memory.base.z : 'not set') +
    row('Remembered places', s.memory.locationCount) +
    row('Tasks completed', s.memory.completedCount) +
    row('Tasks failed', s.memory.failedCount)
  el('update').innerHTML =
    row('AI advisor', s.ai && s.ai.enabled ? s.ai.provider + ' / ' + s.ai.model : 'off (set OPENROUTER_API_KEY)') +
    (s.ai && s.ai.lastAdvice ? row('AI advice', s.ai.lastAdvice.suggestion) : '') +
    (s.configWarnings && s.configWarnings.length
      ? '<p class="sub">Config warnings: ' + s.configWarnings.map(esc).join('; ') + '</p>' : '') +
    row('Current version', s.update.currentVersion) +
    row('Auto-update', s.update.enabled ? (s.update.autoApply ? 'on, auto-apply' : 'on, manual apply') : 'off') +
    row('Manifest', s.update.manifestUrl || 'not set yet') +
    row('Last check', s.update.lastCheck || 'never') +
    row('Pending', s.update.pendingUpdate ? s.update.pendingUpdate.version : 'none')
  var map = s.connection.bot && s.connection.bot.map
  if (map) {
    var canvas = el('map')
    var ctx = canvas.getContext('2d')
    var size = map.radius * 2 + 1
    var cell = canvas.width / size
    var colors = { grass_block:'#5a9e3d', dirt:'#8a5f3c', stone:'#7d7d7d', cobblestone:'#6b6b6b',
      sand:'#dcd29b', water:'#3d6fd1', lava:'#e05a1e', oak_log:'#6b4f2a', oak_leaves:'#3f7d2e',
      bedrock:'#2b2b2b', air:'#bfe3f2', farmland:'#5c4028', wheat:'#c9b458', chest:'#a67c2e',
      torch:'#ffd34d', iron_ore:'#c9a18a', diamond_ore:'#6fe3dd', coal_ore:'#3a3a3a' }
    for (var i = 0; i < map.cells.length; i++) {
      var name = map.cells[i]
      ctx.fillStyle = colors[name] || (/_planks$/.test(name) ? '#b08d57' : /_ore$/.test(name) ? '#9a8a7a' : '#8fbf6f')
      ctx.fillRect((i % size) * cell, Math.floor(i / size) * cell, cell + 1, cell + 1)
    }
    ctx.fillStyle = '#ff3355'
    ctx.beginPath()
    ctx.arc(canvas.width / 2, canvas.height / 2, 6, 0, Math.PI * 2)
    ctx.fill()
    el('mapInfo').textContent = 'Center: ' + map.center.x + ', ' + map.center.y + ', ' + map.center.z
  }
  var brain = s.brain || {}
  var hier = brain.hierarchy || {}
  el('brain').innerHTML =
    row('Independent brain', brain.independent ? 'ON (works without AI)' : 'off') +
    row('Main goal', hier.mainGoal) +
    row('Current objective', hier.currentObjective) +
    (hier.subgoals ? '<ul>' + hier.subgoals.map(function (g) { return '<li>' + (g.done ? '✓ ' : '○ ') + esc(g.name) + '</li>' }).join('') + '</ul>' : '') +
    (brain.aiLog && brain.aiLog.length ? '<p class="sub">AI recommendations: ' + brain.aiLog.map(function (a) { return (a.accepted ? 'accepted ' : 'rejected ') + esc(a.task || '') }).join(', ') + '</p>' : '<p class="sub">No AI recommendations yet.</p>')
  el('autonomy').innerHTML =
    row('Autonomy', s.autonomy && s.autonomy.enabled ? 'ON' : 'OFF') +
    row('Cycles / tasks', s.autonomy ? s.autonomy.cycles + ' / ' + s.autonomy.tasksRun : null) +
    row('AI advisor', s.ai && s.ai.enabled ? s.ai.provider + ' / ' + s.ai.model : 'off (set OPENROUTER_API_KEY)') +
    row('AI requests', s.ai ? s.ai.requestCount : 0) +
    (s.ai && s.ai.lastAdvice ? row('Last AI advice', s.ai.lastAdvice.suggestion + ' (' + s.ai.lastAdvice.task + ')') : row('Last AI advice', 'none yet')) +
    (s.ai && s.ai.lastError ? row('AI error', s.ai.lastError.slice(0, 120)) : '') +
    row('Stuck count', s.autonomy ? s.autonomy.stuckCount : 0) +
    row('Explored chunks', s.worldMemory && s.worldMemory.exploredChunks) +
    row('Danger spots', s.worldMemory && s.worldMemory.dangerSpots) +
    row('Resource spots', s.worldMemory && s.worldMemory.resourceSpots)
  el('config').innerHTML = s.config
    ? Object.keys(s.config).map(function (k) { return row(k, s.config[k]) }).join('')
    : '<p class="sub">No config</p>'
  el('logs').textContent = s.logs.map(function (l) {
    return l.time.slice(11, 19) + ' [' + l.level + '] [' + l.scope + '] ' + l.message
  }).join('\\n')
  el('logs').scrollTop = el('logs').scrollHeight
}
var dashboardToken = new URLSearchParams(window.location.search).get('token') ||
  localStorage.getItem('kitDashboardToken') || ''
function tokenQuery() { return dashboardToken ? '?token=' + encodeURIComponent(dashboardToken) : '' }
function showLogin(message) {
  el('login').style.display = 'flex'
  el('loginError').textContent = message || ''
  el('tokenInput').focus()
}
function hideLogin() { el('login').style.display = 'none' }
function tryLogin() {
  var value = el('tokenInput').value.trim()
  if (!value) { showLogin('Enter the token first.'); return }
  dashboardToken = value
  fetch('/api/status' + tokenQuery()).then(function (r) {
    if (r.status === 401) { dashboardToken = ''; showLogin('Wrong token. Check DASHBOARD_TOKEN in Railway Variables.'); return null }
    return r.json()
  }).then(function (data) {
    if (!data) return
    localStorage.setItem('kitDashboardToken', dashboardToken)
    hideLogin(); render(data); startEvents()
  }).catch(function () { showLogin('Could not reach the dashboard. Is the bot deployed and running?') })
}
el('btnLogin').onclick = tryLogin
el('tokenInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') tryLogin() })
el('btnLogout').onclick = function () {
  localStorage.removeItem('kitDashboardToken'); dashboardToken = ''
  if (events) events.close()
  showLogin('Logged out. Enter the token to open the dashboard again.')
}
function refresh() {
  return fetch('/api/status' + tokenQuery()).then(function (r) {
    if (r.status === 401) { showLogin(dashboardToken ? 'Token no longer works. Enter the current token.' : ''); return null }
    hideLogin(); return r.json()
  }).then(function (data) { if (data) render(data) }).catch(function () {})
}
function control(action, value) {
  fetch('/api/control' + tokenQuery(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: action, value: value })
  }).then(function (r) { return r.json() }).then(function (data) {
    el('controlResult').textContent = data.ok ? action + ': done' : action + ': ' + data.error
    refresh()
  })
}
el('btnObjective').onclick = function () { control('set-objective', el('objective').value) }
el('btnPause').onclick = function () { control('pause') }
el('btnResume').onclick = function () { control('resume') }
el('btnCheckServer').onclick = function () { control('check-server') }
el('btnConnect').onclick = function () { control('connect') }
el('btnDisconnect').onclick = function () { control('disconnect') }
el('btnChat').onclick = function () { control('send-chat', el('chat').value) }
el('btnGoto').onclick = function () {
  control('goto', JSON.stringify({ x: el('gotoX').value, y: el('gotoY').value, z: el('gotoZ').value }))
}
el('btnFollow').onclick = function () { control('follow-owner') }
el('btnStopMoving').onclick = function () { control('stop-moving') }
el('btnCollectWood').onclick = function () { control('collect-wood') }
el('btnMineStone').onclick = function () { control('mine-stone') }
el('btnGatherFood').onclick = function () { control('gather-food') }
el('btnEat').onclick = function () { control('eat') }
el('btnRunPlan').onclick = function () { control('run-plan') }
el('btnUpgrade').onclick = function () { control('upgrade-equipment') }
el('btnCraft').onclick = function () { control('craft', el('craftItem').value) }
el('btnMine').onclick = function () { control('mine-resource', el('mineResource').value || 'iron') }
el('btnScanOres').onclick = function () { control('scan-ores') }
el('btnAiAdvise').onclick = function () { control('ai-advise') }
el('btnFight').onclick = function () { control('fight') }
el('btnFlee').onclick = function () { control('flee') }
var guardOn = false
el('btnGuard').onclick = function () { guardOn = !guardOn; control('guard', guardOn ? 'on' : 'off') }
el('btnShelter').onclick = function () { control('shelter') }
var autonomyOn = false
el('btnAutonomy').onclick = function () { autonomyOn = !autonomyOn; control('autonomy', autonomyOn ? 'on' : 'off') }
el('btnBuildHut').onclick = function () { control('build-hut') }
el('btnBuildWall').onclick = function () { control('build-wall') }
el('btnBuildFarm').onclick = function () { control('build-farm') }
el('btnDeposit').onclick = function () { control('deposit') }
document.querySelectorAll('[data-move]').forEach(function (button) {
  button.onclick = function () { control('move', button.getAttribute('data-move')) }
})
el('btnCheckUpdate').onclick = function () { control('check-update') }
el('btnStop').onclick = function () { if (confirm('Emergency stop the bot?')) control('emergency-stop') }
el('btnClearStop').onclick = function () { control('clear-emergency-stop') }
var events = null
function startEvents() {
  if (events) events.close()
  events = new EventSource('/api/events' + tokenQuery())
  events.addEventListener('state', function (e) { render(JSON.parse(e.data)) })
}
refresh().then(function () { startEvents() })
setInterval(refresh, 5000)
</script>
</body>
</html>`

module.exports = { DASHBOARD_HTML }
