'use strict'

/**
 * A* pathfinding over standable block positions.
 *
 * A node is a feet position (block coords) with solid ground below and two
 * passable blocks for the body. Moves: walk, diagonal (no corner cutting),
 * jump up one block, drop up to four blocks. Lava and unloaded chunks are
 * never entered; water is allowed at a cost (swimming).
 */

const MAX_DROP = 4

function key (x, y, z) { return `${x},${y},${z}` }

class Pathfinder {
  constructor ({ world }) {
    this.world = world
  }

  passable (x, y, z) {
    const block = this.world.getBlock(x, y, z)
    if (!block) return false // unloaded
    if (block.name === 'lava') return false
    return !block.isSolid
  }

  standable (x, y, z) {
    const below = this.world.getBlock(x, y - 1, z)
    if (!below || !below.isSolid) return false
    if (below.name === 'lava' || below.name === 'magma_block' || below.name === 'cactus') return false
    return this.passable(x, y, z) && this.passable(x, y + 1, z)
  }

  inWater (x, y, z) {
    const block = this.world.getBlock(x, y, z)
    return Boolean(block && block.name === 'water')
  }

  nearLava (x, y, z) {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
      const block = this.world.getBlock(x + dx, y + dy, z + dz)
      if (block && block.name === 'lava') return true
    }
    return false
  }

  /** Landing Y when stepping to (x,z) from height y, or null. */
  landingY (x, y, z) {
    // Jump up one.
    if (this.standable(x, y + 1, z) && this.passable(x, y + 2, z)) return y + 1
    // Same level.
    if (this.standable(x, y, z)) return y
    // Drop down, checking the fall column is clear.
    for (let drop = 1; drop <= MAX_DROP; drop++) {
      if (!this.passable(x, y - drop + 1, z)) return null
      if (this.standable(x, y - drop, z)) return y - drop
    }
    return null
  }

  neighbors (node) {
    const result = []
    const directions = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [1, 1], [1, -1], [-1, 1], [-1, -1]
    ]
    for (const [dx, dz] of directions) {
      const x = node.x + dx
      const z = node.z + dz
      if (dx !== 0 && dz !== 0) {
        // No cutting corners through walls.
        if (!this.passable(node.x + dx, node.y, node.z) ||
          !this.passable(node.x, node.y, node.z + dz)) continue
      }
      const y = this.landingY(x, node.y, z)
      if (y == null) continue
      let cost = Math.hypot(dx, dz)
      if (y > node.y) cost += 0.6 // jump
      if (y < node.y) cost += 0.25 * (node.y - y) // drop
      if (this.inWater(x, y, z)) cost += 2
      if (this.nearLava(x, y, z)) cost += 6
      result.push({ x, y, z, cost })
    }
    return result
  }

  /**
   * Find a path from start feet position to goal feet position.
   * Returns { path: [{x,y,z}...], visited, complete } — complete=false when
   * the node/time limit stopped the search; path then leads to the closest
   * node found, so the navigator can replan from there.
   */
  findPath (start, goal, { maxNodes = 20000, timeoutMs = 3000, goalRadius = 0 } = {}) {
    const startNode = {
      x: Math.floor(start.x), y: Math.floor(start.y), z: Math.floor(start.z)
    }
    const goalNode = {
      x: Math.floor(goal.x), y: Math.floor(goal.y), z: Math.floor(goal.z)
    }
    const heuristic = node => Math.hypot(node.x - goalNode.x, node.y - goalNode.y, node.z - goalNode.z)
    const isGoal = node => Math.hypot(node.x - goalNode.x, node.z - goalNode.z) <= goalRadius &&
      Math.abs(node.y - goalNode.y) <= Math.max(1, goalRadius)

    const open = new MinHeap()
    const cameFrom = new Map()
    const gScore = new Map([[key(startNode.x, startNode.y, startNode.z), 0]])
    const closed = new Set()
    open.push({ ...startNode, f: heuristic(startNode) })
    let best = startNode
    let bestHeuristic = heuristic(startNode)
    let visited = 0
    const deadline = Date.now() + timeoutMs

    while (open.size > 0) {
      const current = open.pop()
      const currentKey = key(current.x, current.y, current.z)
      if (closed.has(currentKey)) continue
      closed.add(currentKey)
      visited += 1

      const h = heuristic(current)
      if (h < bestHeuristic) { bestHeuristic = h; best = current }
      if (isGoal(current)) {
        return { path: reconstruct(cameFrom, current), visited, complete: true }
      }
      if (visited >= maxNodes || Date.now() > deadline) break

      const currentG = gScore.get(currentKey) ?? Infinity
      for (const neighbor of this.neighbors(current)) {
        const neighborKey = key(neighbor.x, neighbor.y, neighbor.z)
        if (closed.has(neighborKey)) continue
        const tentativeG = currentG + neighbor.cost
        if (tentativeG < (gScore.get(neighborKey) ?? Infinity)) {
          gScore.set(neighborKey, tentativeG)
          cameFrom.set(neighborKey, current)
          open.push({ x: neighbor.x, y: neighbor.y, z: neighbor.z, f: tentativeG + heuristic(neighbor) })
        }
      }
    }
    return { path: reconstruct(cameFrom, best), visited, complete: false }
  }
}

function reconstruct (cameFrom, end) {
  const path = []
  let current = end
  while (current) {
    path.push({ x: current.x, y: current.y, z: current.z })
    current = cameFrom.get(key(current.x, current.y, current.z))
  }
  return path.reverse()
}

class MinHeap {
  constructor () { this.items = [] }
  get size () { return this.items.length }
  push (item) {
    const items = this.items
    items.push(item)
    let i = items.length - 1
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2)
      if (items[parent].f <= items[i].f) break
      ;[items[parent], items[i]] = [items[i], items[parent]]
      i = parent
    }
  }

  pop () {
    const items = this.items
    const top = items[0]
    const last = items.pop()
    if (items.length > 0) {
      items[0] = last
      let i = 0
      for (;;) {
        const left = i * 2 + 1
        const right = left + 1
        let smallest = i
        if (left < items.length && items[left].f < items[smallest].f) smallest = left
        if (right < items.length && items[right].f < items[smallest].f) smallest = right
        if (smallest === i) break
        ;[items[i], items[smallest]] = [items[smallest], items[i]]
        i = smallest
      }
    }
    return top
  }
}

module.exports = { Pathfinder }
