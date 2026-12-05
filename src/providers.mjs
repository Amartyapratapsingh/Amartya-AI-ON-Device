import { EventEmitter } from 'node:events'

// Choose only after both probes finish. A remembered/previous single-provider
// auto-selection must never silently win when the second provider appears.
export function resolveProvider(statuses, explicitChoice = null) {
  const available = Object.keys(statuses).filter(key => statuses[key].available)
  if (explicitChoice && available.includes(explicitChoice)) return { selected: explicitChoice, choiceRequired: false }
  return { selected: available.length === 1 ? available[0] : null, choiceRequired: available.length > 1 }
}

export class ProviderClient extends EventEmitter {
  constructor({ chatgpt, claude }) {
    super()
    this.clients = { chatgpt, claude }
    this.statuses = {}; this.accounts = {}; this.started = new Set(); this.pending = new Map()
    this.selected = null; this.explicitChoice = null; this.choiceRequired = false; this.detecting = null
    for (const [provider, client] of Object.entries(this.clients)) {
      client.on('notification', message => {
        if (message.method === 'turn/completed') for (const [id, request] of this.pending) if (request.provider === provider && request.threadId === message.params?.threadId) this.pending.delete(id)
        if (message.method === 'serverRequest/resolved') message = { ...message, params: { ...message.params, requestId: `${provider}:${message.params.requestId}` } }
        this.emit('notification', message)
      })
      client.on('request', message => {
        const id = `${provider}:${message.id}`
        this.pending.set(id, { provider, id: message.id, threadId: message.params?.threadId })
        this.emit('request', { ...message, id })
      })
      client.on('disconnected', () => {
        this.started.delete(provider)
        this.statuses[provider] = { available: false, detail: 'Connection closed. Check accounts to reconnect.' }
        delete this.accounts[provider]
        if (this.selected === provider) this.emit('disconnected')
      })
    }
  }
  providerState() { return { providers: this.statuses, selectedProvider: this.selected, providerChoiceRequired: this.choiceRequired } }
  async start(options = {}) { this.options = options; await this.detect() }
  async detect() {
    if (this.detecting) return this.detecting
    this.detecting = (async () => {
      await Promise.all(Object.entries(this.clients).map(async ([provider, client]) => {
        try {
          if (!this.started.has(provider)) { await client.start(this.options); this.started.add(provider) }
          const { account, detail } = await client.request('account/read', { refreshToken: false })
          const available = account?.type === provider
          this.accounts[provider] = available ? account : null
          this.statuses[provider] = { available, detail: available ? 'Existing subscription sign-in detected' : detail || 'No supported subscription sign-in found' }
        } catch (e) {
          this.accounts[provider] = null
          this.statuses[provider] = { available: false, detail: e.message }
        }
      }))
      const decision = resolveProvider(this.statuses, this.explicitChoice)
      this.selected = decision.selected; this.choiceRequired = decision.choiceRequired
      return { account: this.accounts[this.selected] || null }
    })()
    try { return await this.detecting } finally { this.detecting = null }
  }
  select(provider) {
    if (!['chatgpt', 'claude'].includes(provider) || !this.statuses[provider]?.available) throw new Error('This provider does not have a detected subscription sign-in.')
    this.explicitChoice = provider; this.selected = provider; this.choiceRequired = false
  }
  async request(method, params = {}, timeout) {
    if (method === 'account/read') return this.detect()
    const provider = params.provider || (params.threadId ? (params.threadId.startsWith('claude:') ? 'claude' : 'chatgpt') : this.selected)
    if (!provider) throw new Error(this.choiceRequired ? 'Choose ChatGPT or Claude first.' : 'No signed-in provider is available.')
    const { provider: _, ...clean } = params
    return this.clients[provider].request(method, clean, timeout)
  }
  respond(id, result) {
    const target = this.pending.get(id)
    if (!target) throw new Error('Provider request is no longer active.')
    this.pending.delete(id)
    this.clients[target.provider].respond(target.id, result)
  }
  send(message) {
    const target = this.pending.get(message.id)
    if (!target) return
    this.pending.delete(message.id)
    this.clients[target.provider].send({ ...message, id: target.id })
  }
  stop() { for (const client of Object.values(this.clients)) client.stop(); this.pending.clear() }
}
