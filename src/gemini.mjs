import { EventEmitter } from 'node:events'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { delimiter, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'

// Distinct names, so a server from the user's own Antigravity setup is never auto-approved.
const OWN_SERVERS = ['amartya', 'amartya_chrome']

// Gemini runs through the unmodified Antigravity CLI (`agy acp`), which owns the
// Google sign-in. This app never reads its tokens and never starts a login.
export function antigravityEnvironment(source = process.env) {
  const env = { ...source }
  for (const key of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ELECTRON_RUN_AS_NODE']) delete env[key]
  return env
}
export function antigravityAccount({ code, output }) {
  if (code !== 0 || !/signed in/i.test(output) || /not signed in|api key/i.test(output)) return null
  return { type: 'gemini', email: /[^\s<>()]+@[^\s<>()]+/.exec(output)?.[0], planType: 'Antigravity' }
}
function runCli(executable, args) {
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, { env: antigravityEnvironment(), windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') reject(new Error('Antigravity CLI did not respond.'))
      else resolve({ code: error ? error.code : 0, output: `${stdout}\n${stderr}` })
    })
    child.stdin?.end()
  })
}
function findExecutable() {
  const name = process.platform === 'win32' ? 'agy.exe' : 'agy'
  return [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'agy', 'bin'), ...(process.env.PATH || '').split(delimiter)].filter(Boolean).map(dir => join(dir, name)).find(existsSync)
}

export class GeminiClient extends EventEmitter {
  constructor({ root, executable, cli = runCli, spawnAgent = (file, env) => spawn(file, ['acp'], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }) }) {
    super(); Object.assign(this, { root, executable, cli, spawnAgent })
    this.threads = new Map(); this.pending = new Map(); this.calls = new Map(); this.nextId = 0
  }
  async start(options = {}) {
    this.options = options
    this.executable ||= findExecutable()
    if (!this.executable) throw new Error('Antigravity CLI is not installed. The Antigravity desktop-app login alone is not enough.')
  }
  async request(method, params = {}) {
    if (method === 'account/read') {
      this.account = antigravityAccount(await this.cli(this.executable, ['login', '--status']))
      return { account: this.account, detail: 'Antigravity CLI is installed but not signed in with Google.' }
    }
    if (method === 'model/list') {
      const { output } = await this.cli(this.executable, ['models'])
      return { data: output.split('\n').map(line => line.trim().split('\t')).filter(([id, name]) => id.startsWith('gemini-') && name).map(([id, displayName]) => ({ id, model: id, displayName })) }
    }
    if (method === 'thread/start' || method === 'thread/resume') return this.open(params, method === 'thread/resume')
    if (method === 'turn/start') {
      const t = this.threads.get(params.threadId)
      if (!this.account) throw new Error('No Antigravity sign-in is available.')
      if (!t) throw new Error('Gemini conversation is not loaded.')
      if (t.turnId) throw new Error('Gemini conversation is busy.')
      const turnId = t.turnId = randomUUID()
      t.abort = new AbortController(); t.declined = t.replied = false
      setImmediate(() => void this.run(t, params))
      return { turn: { id: turnId } }
    }
    if (method === 'turn/interrupt') {
      const t = this.threads.get(params.threadId)
      if (t?.turnId) { t.abort.abort(); this.write({ method: 'session/cancel', params: { sessionId: t.sessionId } }) }
      return {}
    }
    throw new Error(`Gemini does not support ${method}. Use Antigravity to manage its account.`)
  }

  // --- Agent Client Protocol: newline-delimited JSON-RPC over stdio ---
  connect() {
    return this.connection ||= (async () => {
      const child = this.child = this.spawnAgent(this.executable, antigravityEnvironment())
      const closed = () => {
        if (this.child !== child) return
        this.reset(new Error('Antigravity closed unexpectedly. Check accounts to reconnect.'))
        this.emit('disconnected')
      }
      child.on('error', closed); child.on('close', closed); child.stdin.on('error', () => {})
      createInterface({ input: child.stdout }).on('line', line => { try { this.receive(JSON.parse(line)) } catch {} })
      await this.call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'amartya-ai', version: '1.0.0' } })
      await this.listen()
    })().catch(error => { this.stop(); throw error })
  }
  write(message) { this.child?.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n') }
  call(method, params) {
    const id = ++this.nextId
    return new Promise((resolve, reject) => { this.calls.set(id, { resolve, reject }); this.write({ id, method, params }) })
  }
  receive(message) {
    if (!message.method) {
      const call = this.calls.get(message.id)
      this.calls.delete(message.id)
      if (message.error) call?.reject(new Error(message.error.code === -32000 ? 'Antigravity is not signed in. Sign in there, then check accounts.' : message.error.message))
      else call?.resolve(message.result)
      return
    }
    const t = this.threads.get(`gemini:${message.params?.sessionId}`)
    if (message.method === 'session/update') { if (t?.turnId) this.update(t, message.params.update); return }
    if (message.id === undefined) return
    if (message.method === 'session/request_permission') { void this.permission(t, message); return }
    this.write({ id: message.id, error: { code: -32601, message: 'Unsupported client request' } })
  }
  async open(params, resume) {
    await this.connect()
    const token = randomUUID()
    const mcpServers = [{ type: 'http', name: OWN_SERVERS[0], url: `http://127.0.0.1:${this.http.address().port}/mcp`, headers: [{ name: 'Authorization', value: `Bearer ${token}` }] }]
    if (this.options.browser) mcpServers.push({ name: OWN_SERVERS[1], command: this.options.nodePath, args: [join(this.root, 'node_modules/@playwright/mcp/cli.js'), '--extension'], env: this.options.nodeIsElectron ? [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }] : [] })
    const t = { token, tools: params.dynamicTools || [], sessionId: params.threadId?.slice('gemini:'.length) }
    this.tokens.set(token, t) // Before the call: the agent may list tools before it replies.
    const session = await this.call(resume ? 'session/resume' : 'session/new', {
      ...(resume ? { sessionId: t.sessionId } : {}), cwd: params.cwd, mcpServers,
      _meta: { antigravity: { systemPrompt: { append: params.developerInstructions || '' } } },
    })
    t.sessionId ||= session.sessionId
    t.id = `gemini:${t.sessionId}`
    // Prefer a fast model: Antigravity's own default took about twice as long for desktop
    // commands. It also offers other vendors' models; this provider is Gemini only.
    const ids = (session.models?.availableModels || []).map(m => m.modelId).filter(id => id.startsWith('gemini-'))
    t.model = session.models?.currentModelId
    t.automatic = ids.find(id => id === 'gemini-helium-low') || ids.find(id => id.endsWith('-low')) || ids[0]
    this.threads.set(t.id, t)
    return { thread: { id: t.id } }
  }
  async run(t, params) {
    const threadId = t.id, turnId = t.turnId
    let status = 'failed', error
    this.notify('turn/started', { threadId, turn: { id: turnId } })
    try {
      const model = params.model || t.automatic
      if (model && model !== t.model) { await this.call('session/set_model', { sessionId: t.sessionId, modelId: model }); t.model = model }
      if (!t.abort.signal.aborted) {
        const { stopReason } = await this.call('session/prompt', { sessionId: t.sessionId, prompt: params.input.map(i => ({ type: 'text', text: i.text || '' })) })
        if (stopReason === 'end_turn') status = 'completed'
        else error = { message: `Gemini stopped early (${stopReason}).` }
      }
    } catch (e) { error = { message: e.message } }
    if (t.abort.signal.aborted) { status = 'interrupted'; error = undefined }
    // Antigravity ends the turn without text after a declined request.
    if (status === 'completed' && t.declined && !t.replied) this.notify('item/completed', { threadId, item: { type: 'agentMessage', id: randomUUID(), text: 'I stopped because you declined that request.' } })
    t.turnId = null; t.messageId = null
    this.notify('turn/completed', { threadId, turn: { id: turnId, status, error } })
  }
  update(t, update) {
    if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      t.messageId ||= randomUUID(); t.replied = true
      this.notify('item/agentMessage/delta', { threadId: t.id, itemId: t.messageId, delta: update.content.text })
    }
    if (update.sessionUpdate === 'tool_call') {
      t.messageId = null // Text after a tool call is a new reply; only the last one is spoken.
      this.notify('item/started', { threadId: t.id, item: { type: 'dynamicToolCall', tool: update.title } })
    }
  }
  async permission(t, { id, params }) {
    const { name, kind, title, rawInput } = params.toolCall
    let accept = name === 'call_mcp_tool' && OWN_SERVERS.includes(rawInput?.ServerName)
    if (t?.turnId && !accept) {
      // "Approve task" covers commands and file edits only. Without a turnId the request
      // cannot match that grant, so other tools (e.g. the user's own MCP servers) always ask.
      const taskScoped = name === 'run_command' || (kind === 'edit' && name !== 'call_mcp_tool')
      const answer = await this.ask('item/commandExecution/requestApproval', { threadId: t.id, ...(taskScoped ? { turnId: t.turnId } : {}), command: [title, rawInput && JSON.stringify(rawInput, null, 2)].filter(Boolean).join('\n'), reason: 'Gemini requests permission for this operation.' }, t.abort.signal).catch(() => null)
      accept = answer?.decision === 'accept'
      t.declined = !accept
    }
    const option = params.options.find(o => o.kind === (accept ? 'allow_once' : 'reject_once'))
    this.write({ id, result: { outcome: option && !t?.abort.signal.aborted ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } } })
  }
  notify(method, params) { this.emit('notification', { method, params }) }
  ask(method, params, signal) {
    signal.throwIfAborted()
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const abort = () => { this.pending.delete(id); reject(new Error('Stopped by user.')) }
      signal.addEventListener('abort', abort, { once: true })
      const done = settle => value => { signal.removeEventListener('abort', abort); this.pending.delete(id); settle(value) }
      this.pending.set(id, { resolve: done(resolve), reject: done(reject) })
      this.emit('request', { id, method, params })
    })
  }
  respond(id, result) { this.pending.get(id)?.resolve(result) }
  send(message) { this.pending.get(message.id)?.reject(new Error(message.error?.message || 'Unsupported request')) }

  // --- This app's own tools, offered to the agent over loopback MCP ---
  listen() {
    this.tokens = new Map()
    this.http = createServer((req, res) => void this.serve(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end() }))
    return new Promise((resolve, reject) => this.http.once('error', reject).listen(0, '127.0.0.1', resolve))
  }
  async serve(req, res) {
    const t = this.tokens.get(req.headers.authorization?.replace(/^Bearer /, ''))
    if (!t) { res.writeHead(401).end(); return }
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    const server = new Server({ name: 'personal', version: '1.0.0' }, { capabilities: { tools: {} } })
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: t.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }))
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      if (!t.turnId || !t.tools.some(tool => tool.name === params.name)) throw new Error('This tool is not available now.')
      const result = await this.ask('item/tool/call', { threadId: t.id, turnId: t.turnId, tool: params.name, arguments: params.arguments || {} }, t.abort.signal)
      return { isError: !result.success, content: result.contentItems.map(item => {
        const image = item.type === 'inputImage' && /^data:([^;]+);base64,(.*)$/s.exec(item.imageUrl)
        return image ? { type: 'image', mimeType: image[1], data: image[2] } : { type: 'text', text: item.text || '' }
      }) }
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    res.on('close', () => { void transport.close(); void server.close() })
    await server.connect(transport)
    await transport.handleRequest(req, res)
  }
  reset(error) {
    const child = this.child
    this.child = this.connection = null
    child?.kill()
    this.http?.close(); this.http?.closeAllConnections()
    for (const t of this.threads.values()) t.abort?.abort()
    for (const call of this.calls.values()) call.reject(error)
    this.calls.clear(); this.pending.clear(); this.threads.clear()
  }
  stop() { this.reset(new Error('Antigravity connection closed.')) }
}
