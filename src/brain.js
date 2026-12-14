'use strict'
/** Minecore independent brain: goal hierarchy, AI recommendation log, learning. */
class Brain {
  constructor ({ memory = null, worldMemory = null } = {}) {
    this.memory = memory
    this.worldMemory = worldMemory
    this.aiLog = []
    this.decisions = []
  }
  hierarchy (plan, situation = {}) {
    const subgoals = [
      { name: 'Basic tools', done: Boolean(situation.hasStonePickaxe || situation.hasIronPickaxe || situation.hasDiamondPickaxe), task: 'gather_wood/craft' },
      { name: 'Food security', done: (situation.foodCount || 0) >= 3, task: 'gather_food' },
      { name: 'Stone/iron equipment', done: Boolean(situation.hasIronPickaxe), task: 'mine_iron/smelt' },
      { name: 'Armor', done: Boolean(situation.hasArmor), task: 'craft_armor' },
      { name: 'Shelter/base', done: Boolean(situation.hasShelter), task: 'shelter/build' },
      { name: 'Diamonds', done: (situation.diamondCount || 0) > 0, task: 'mine_diamonds' }
    ]
    return {
      mainGoal: this.memory?.data?.objective || 'Start a survival adventure',
      currentObjective: plan?.objective || null,
      subgoals,
      activeTasks: (plan?.tasks || []).map(t => ({ type: t.type, title: t.title }))
    }
  }
  recordAi (advice, accepted, reason) {
    this.aiLog.push({ at: new Date().toISOString(), suggestion: advice?.suggestion, task: advice?.task, accepted, reason })
    if (this.aiLog.length > 30) this.aiLog.shift()
  }
  recordDecision (text) {
    this.decisions.push({ at: new Date().toISOString(), text })
    if (this.decisions.length > 30) this.decisions.shift()
  }
  status (plan, situation) {
    return {
      independent: true,
      hierarchy: this.hierarchy(plan, situation),
      aiLog: this.aiLog.slice(-10),
      decisions: this.decisions.slice(-10),
      learning: this.memory?.summary ? this.memory.summary() : null,
      discoveries: this.worldMemory?.summary ? this.worldMemory.summary() : null
    }
  }
}
module.exports = { Brain }
