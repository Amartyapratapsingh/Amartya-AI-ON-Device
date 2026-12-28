import { EventEmitter } from 'node:events'

export const providerNames = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini' }

// First signed-in provider in providerNames order, unless the user picked another
// one in Preferences this session. Call only after every probe has finished.
export function resolveProvider(statuses, explicitChoice = null) {
  return [explicitChoice, ...Object.keys(providerNames)].find(key => statuses[key]?.available) || null
}

export class ProviderClient extends EventEmitter {
  constructor(clients) {
    super()
    this.clients = clients
    this.statuses = {}; this.accounts = {}; this.started = new Set(); this.pending = new Map()
    this.selected = null; this.explicitChoice = null; this.detecting = null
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
  providerState() { return { providers: this.statuses, selectedProvider: this.selected } }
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
      this.selected = resolveProvider(this.statuses, this.explicitChoice)
      return { account: this.accounts[this.selected] || null }
    })()
    try { return await this.detecting } finally { this.detecting = null }
  }
  select(provider) {
    if (!Object.hasOwn(this.clients, provider) || !this.statuses[provider]?.available) throw new Error('This provider does not have a detected subscription sign-in.')
    this.explicitChoice = provider; this.selected = provider
  }
  async request(method, params = {}, timeout) {
    if (method === 'account/read') return this.detect()
    const provider = params.provider || (params.threadId ? Object.keys(this.clients).find(key => params.threadId.startsWith(`${key}:`)) || 'chatgpt' : this.selected)
    if (!provider) throw new Error('No signed-in provider is available.')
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
