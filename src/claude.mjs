import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { query, createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'

export function subscriptionEnvironment(source = process.env) {
  const env = { ...source }
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'ELECTRON_RUN_AS_NODE', 'CLAUDECODE']) delete env[key]
  return env
}
export function subscriptionAccount(status) {
  return status.loggedIn === true && status.authMethod === 'claude.ai'
    ? { type: 'claude', email: status.email, planType: status.subscriptionType || 'Claude' } : null
}
function runStatus(executable, env) {
  return new Promise((resolve, reject) => execFile(executable, ['auth', 'status'], { env, windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
    try { resolve(JSON.parse(stdout)) } catch { reject(new Error(error?.code === 'ENOENT' ? 'Claude Code is not installed.' : 'Claude Code account status could not be read.')) }
  }))
}

export class ClaudeClient extends EventEmitter {
  constructor({ root, queryAgent = query, authProbe = runStatus, executable }) {
    super(); Object.assign(this, { root, queryAgent, authProbe, executable })
    this.threads = new Map(); this.pending = new Map()
  }
  async start(options = {}) {
    this.options = options
    if (!this.executable) {
      const candidates = [join(homedir(), '.local', 'bin', 'claude.exe'), ...(process.env.PATH || '').split(';').map(p => join(p, 'claude.exe'))]
      this.executable = candidates.find(existsSync)
    }
    if (!this.executable) throw new Error('Claude Code is not installed. Its desktop-app login alone is not enough.')
  }
  async request(method, params = {}) {
    if (method === 'account/read') {
      const status = await this.authProbe(this.executable, subscriptionEnvironment())
      this.account = subscriptionAccount(status)
      return { account: this.account, detail: status.loggedIn ? 'Claude Code is not using a Claude subscription login.' : 'Claude Code is installed but not signed in.' }
    }
    if (method === 'model/list') return { data: [] } // Use Claude Code's subscription default rather than guessing entitlements.
    if (method === 'thread/start' || method === 'thread/resume') {
      const id = params.threadId || `claude:${randomUUID()}`
      const old = this.threads.get(id)
      this.threads.set(id, { ...old, params, sessionId: id.slice(7), resume: method === 'thread/resume' || old?.resume || false })
      return { thread: { id } }
    }
    if (method === 'turn/start') {
      if (!this.account) throw new Error('No Claude subscription sign-in is available.')
      const t = this.threads.get(params.threadId)
      if (!t) throw new Error('Claude conversation is not loaded.')
      if (t.active) throw new Error('Claude conversation is busy.')
      t.active = true; t.turnId = randomUUID(); t.abort = new AbortController()
      const turnId = t.turnId
      setImmediate(() => void this.run(t, params).catch(() => {}))
      return { turn: { id: turnId } }
    }
    if (method === 'turn/interrupt') {
      const t = this.threads.get(params.threadId)
      if (t) { t.abort?.abort(); t.query?.close() }
      return {}
    }
    throw new Error(`Claude does not support ${method}. Use Claude Code to manage its account.`)
  }
  notify(method, params) { this.emit('notification', { method, params }) }
  ask(method, params, signal) {
    if (signal?.aborted) return Promise.reject(new Error('Stopped by user.'))
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const abort = () => { this.pending.delete(id); reject(new Error('Stopped by user.')) }
      signal?.addEventListener('abort', abort, { once: true })
      this.pending.set(id, { resolve: value => { signal?.removeEventListener('abort', abort); resolve(value) }, reject })
      this.emit('request', { id, method, params })
    })
  }
  respond(id, result) { const pending = this.pending.get(id); this.pending.delete(id); pending?.resolve(result) }
  send(message) { const p = this.pending.get(message.id); this.pending.delete(message.id); p?.reject(new Error(message.error?.message || 'Unsupported request')) }
  async run(t, params) {
    const threadId = params.threadId, turnId = t.turnId
    let status = 'failed', error, lastText = '', receivedResult = false
    this.notify('turn/started', { threadId, turn: { id: turnId } })
    try {
      if (t.abort.signal.aborted) throw new Error('Stopped by user.')
      const specs = t.params.dynamicTools || []
      const tools = specs.map(spec => tool(spec.name, spec.description, z.fromJSONSchema(spec.inputSchema).shape, async args => {
        const result = await this.ask('item/tool/call', { threadId, turnId, tool: spec.name, arguments: args }, t.abort.signal)
        return { isError: !result.success, content: result.contentItems.map(item => {
          if (item.type === 'inputImage') {
            const match = /^data:([^;]+);base64,(.*)$/s.exec(item.imageUrl)
            if (!match) throw new Error('Invalid tool image')
            return { type: 'image', mimeType: match[1], data: match[2] }
          }
          return { type: 'text', text: item.text || '' }
        }) }
      }))
      const mcpServers = { personal: createSdkMcpServer({ name: 'personal', version: '1.0.0', tools }) }
      if (this.options.browser) mcpServers.chrome = { command: this.options.nodePath, args: [join(this.root, 'node_modules/@playwright/mcp/cli.js'), '--extension'], env: this.options.nodeIsElectron ? { ELECTRON_RUN_AS_NODE: '1' } : {} }
      const options = {
        cwd: t.params.cwd, pathToClaudeCodeExecutable: this.executable,
        env: subscriptionEnvironment(), permissionMode: 'default', effort: 'low', abortController: t.abort,
        ...(t.resume ? { resume: t.sessionId } : { sessionId: t.sessionId }),
        systemPrompt: { type: 'preset', preset: 'claude_code', append: t.params.developerInstructions },
        mcpServers, mcpServersDelivery: 'argv', strictMcpConfig: true,
        allowedTools: specs.map(s => `mcp__personal__${s.name}`),
        canUseTool: async (name, input, context) => {
          if (name.startsWith('mcp__personal__') || name.startsWith('mcp__chrome__')) return { behavior: 'allow', updatedInput: input }
          const answer = await this.ask('item/commandExecution/requestApproval', { threadId, turnId, command: `${name}\n${JSON.stringify(input, null, 2)}`, reason: 'Claude requests permission for this operation.' }, context.signal)
          return answer.decision === 'accept' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'Declined by user.' }
        },
      }
      t.query = this.queryAgent({ prompt: params.input.map(i => i.text || '').join('\n'), options })
      for await (const message of t.query) {
        if (t.abort.signal.aborted) break
        if (message.type === 'system' && message.subtype === 'init') t.resume = true
        if (message.type === 'assistant' && !message.parent_tool_use_id) {
          for (const [index, block] of message.message.content.entries()) {
            if (block.type === 'text') { lastText = block.text; this.notify('item/completed', { threadId, item: { type: 'agentMessage', id: `${message.uuid || message.message.id}-${index}`, text: block.text } }) }
            if (block.type === 'tool_use') this.notify('item/started', { threadId, item: { type: 'dynamicToolCall', tool: block.name } })
          }
        }
        if (message.type === 'result') {
          receivedResult = true
          status = message.subtype === 'success' && !message.is_error ? 'completed' : 'failed'
          if (message.result && message.result !== lastText) this.notify('item/completed', { threadId, item: { type: 'agentMessage', id: `${turnId}-final`, text: message.result } })
          if (status === 'failed') error = { message: message.errors?.join('; ') || 'Claude could not complete this request.' }
        }
      }
      if (!receivedResult && !t.abort.signal.aborted) error = { message: 'Claude ended without a completion result.' }
    } catch (e) { error = { message: e.message } }
    finally {
      if (t.abort.signal.aborted) { status = 'interrupted'; error = undefined }
      try { t.query?.close() } catch {}
      t.query = null; t.active = false
      this.notify('turn/completed', { threadId, turn: { id: turnId, status, error } })
    }
  }
  stop() {
    for (const t of this.threads.values()) { t.abort?.abort(); t.query?.close() }
    for (const p of this.pending.values()) p.reject(new Error('Claude connection closed.'))
    this.pending.clear()
  }
}
