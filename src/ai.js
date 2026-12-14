'use strict'

/**
 * Optional LLM advisory planner (OpenRouter or any OpenAI-compatible API).
 *
 * The deterministic planner stays in charge of safety and execution. The AI
 * only *advises*: given the bot's situation and current plan, it suggests
 * the next objective/task and explains why. Nothing the AI returns is
 * executed automatically until a future autonomy phase explicitly allows it,
 * and even then only through the same task handlers and safety checks.
 *
 * Configure with Railway Variables:
 *   OPENROUTER_API_KEY=sk-or-...
 *   OPENROUTER_MODEL=openrouter/free       (default; any OpenRouter model id works)
 * Setting the key enables the AI automatically.
 */

class AiAdvisor {
  constructor ({ config, logger = null, fetchImpl = null }) {
    this.config = config.ai || {}
    this.logger = logger
    this.fetchImpl = fetchImpl || globalThis.fetch
    this.lastAdvice = null
    this.lastError = null
    this.requestCount = 0
  }

  get enabled () {
    return Boolean(this.config.enabled &&
      this.config.provider !== 'deterministic' &&
      this.config.apiKey && this.config.model)
  }

  status () {
    return {
      enabled: this.enabled,
      provider: this.config.provider,
      model: this.config.model || null,
      apiKeySet: Boolean(this.config.apiKey),
      requestCount: this.requestCount,
      lastAdvice: this.lastAdvice,
      lastError: this.lastError
    }
  }

  /**
   * Ask the model for advice. `situation` is the observer snapshot,
   * `currentPlan` the deterministic plan. Returns
   * { suggestion, reason, task } or throws with a clear message.
   */
  async advise ({ situation = {}, currentPlan = null, objective = '' } = {}) {
    if (!this.enabled) {
      throw new Error('AI is not enabled: set OPENROUTER_API_KEY (and optionally OPENROUTER_MODEL) in Railway Variables')
    }
    const baseUrl = String(this.config.baseUrl || 'https://openrouter.ai/api/v1')
      .replace(/\/+$/, '')
    const system = [
      'You advise an autonomous Minecraft survival bot.',
      'Reply with ONLY a JSON object: {"suggestion":"...","reason":"...","task":"..."}',
      'task must be one of: gather_wood, craft_basics, craft_tool, mine_stone,',
      'mine_iron, mine_diamonds, gather_food, eat, shelter, explore, smelt, craft_armor, none.',
      'Safety first: low health/food or nearby hostiles outrank progression.',
      'Keep suggestion under 20 words.'
    ].join(' ')
    const user = JSON.stringify({
      objective,
      situation,
      currentPlan: currentPlan
        ? { objective: currentPlan.objective, tasks: (currentPlan.tasks || []).map(t => t.type) }
        : null
    })

    const controller = new AbortController()
    const timeout = setTimeout(
      () => controller.abort(), (this.config.timeoutSeconds || 30) * 1000)
    this.requestCount += 1
    try {
      const response = await this.fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://github.com/saimhossaindev/MinecraftBot',
          'X-Title': 'Kit Minecraft AI'
        },
        body: JSON.stringify({
          model: this.config.model,
          temperature: this.config.temperature ?? 0.3,
          max_tokens: Math.max(1000, this.config.maxTokens ?? 1000),
          reasoning: { exclude: true },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user }
          ]
        })
      })
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(`AI request failed: HTTP ${response.status} ${text.slice(0, 200)}`)
      }
      const data = await response.json()
      const msg = data?.choices?.[0]?.message || {}
      const content = msg.content || msg.reasoning || ''
      if (!String(content).trim()) {
        throw new Error(`AI returned empty advice (model ${this.config.model}); will retry next cycle`)
      }
      const advice = this.parseAdvice(content)
      this.lastAdvice = { ...advice, at: new Date().toISOString(), model: this.config.model }
      this.lastError = null
      this.logger?.info('ai', `Advice: ${advice.suggestion} (${advice.task})`)
      return this.lastAdvice
    } catch (error) {
      this.lastError = error.message
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }

  parseAdvice (content) {
    const text = String(content || '').trim()
    const jsonMatch = text.match(/\{[\s\S]*\}/)
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0])
        return {
          suggestion: String(parsed.suggestion || '').slice(0, 200),
          reason: String(parsed.reason || '').slice(0, 300),
          task: String(parsed.task || 'none')
        }
      } catch { /* fall through to plain text */ }
    }
    return { suggestion: text.slice(0, 200), reason: '', task: 'none' }
  }
}

module.exports = { AiAdvisor }
