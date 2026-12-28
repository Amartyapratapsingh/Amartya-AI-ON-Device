import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'

export function codexExecutable(root) {
  const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
  const path = join(root, 'node_modules', '@openai', `codex-win32-${process.arch}`, 'vendor', triple, 'bin', 'codex.exe')
  if (!existsSync(path)) throw new Error('Codex is missing. Run npm install first. Windows x64 or ARM64 is required.')
  return path
}

// Codex adds about 19,000 tokens of coding instructions and tools to every model call. This is a
// desktop assistant, so leave out what it never uses. Shell, web search, images, hooks and
// approvals stay on.
const lean = {
  baseInstructions: 'You are a fast voice and desktop assistant. Follow the developer instructions. Act with the tools, then reply briefly. Shell commands run in a sandbox; request approval when one needs more access.',
  config: { project_doc_max_bytes: 0, 'skills.include_instructions': false, ...Object.fromEntries(['multi_agent', 'goals', 'browser_use', 'browser_use_external', 'in_app_browser', 'tool_suggest', 'skill_search', 'code_mode_host', 'workspace_dependencies', 'sleep_tool', 'collaboration_modes', 'remote_plugin', 'in_app_local_automation', 'skill_mcp_dependency_install', 'browser_annotation_api'].map(name => [`features.${name}`, false])) },
}

export class CodexClient extends EventEmitter {
  constructor({ root, dataDir, authHome, spawnProcess = spawn }) {
    super()
    Object.assign(this, { root, dataDir, spawnProcess })
    this.authHome = authHome || process.env.CODEX_HOME || join(homedir(), '.codex')
    this.pending = new Map()
    this.nextId = 0
  }
  async start({ browser = false, nodePath = process.execPath, nodeIsElectron = false } = {}) {
    if (this.child) return
    const home = this.authHome
    mkdirSync(home, { recursive: true })
    // Reuse Codex's own supported cache. Do not read/copy tokens, force a logout,
    // or change the user's persistent configuration. Account type is checked before inference.
    const args = ['app-server', '-c', 'features.computer_use=false', '-c', 'features.plugins=false',
      '-c', 'features.apps=false',
      // Codex refuses to start on a server entry without a command, so give one for users who have no node_repl.
      '-c', 'mcp_servers.node_repl.command="node"', '-c', 'mcp_servers.node_repl.enabled=false',
      '-c', 'model_reasoning_effort="medium"']
    if (browser) {
      args.push('-c', `mcp_servers.chrome.command=${JSON.stringify(nodePath)}`,
        '-c', `mcp_servers.chrome.args=${JSON.stringify([join(this.root, 'node_modules', '@playwright', 'mcp', 'cli.js'), '--extension'])}`)
      if (nodeIsElectron) args.push('-c', 'mcp_servers.chrome.env.ELECTRON_RUN_AS_NODE="1"')
    }
    const env = { ...process.env, CODEX_HOME: home }
    // Never accidentally use a metered API key inherited from a terminal.
    for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'CODEX_API_KEY', 'ELECTRON_RUN_AS_NODE']) delete env[key]
    this.child = this.spawnProcess(codexExecutable(this.root), args, {
      cwd: resolve(this.root), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    })
    const child = this.child
    this.lines = createInterface({ input: child.stdout })
    this.lines.on('line', line => {
      try { this.receive(JSON.parse(line)) } catch { this.emit('diagnostic', 'Ignored an invalid Codex protocol line.') }
    })
    child.stderr.on('data', () => {}) // Never forward raw auth or process diagnostics to the renderer.
    child.stdin.on('error', error => this.fail(error))
    child.on('error', error => this.fail(error))
    child.on('exit', (code) => {
      if (this.child === child) this.child = null
      this.fail(new Error(`Codex stopped (${code ?? 'terminated'}). Restart the app to reconnect.`))
      this.emit('disconnected')
    })
    await this.request('initialize', {
      clientInfo: { name: 'personal_ai_windows', title: 'Personal AI', version: '0.1.1' },
      capabilities: { experimentalApi: true },
    })
    this.send({ method: 'initialized', params: {} })
  }
  receive(message) {
    if (message.method) {
      this.emit(message.id != null ? 'request' : 'notification', message)
      return
    }
    const p = this.pending.get(message.id)
    if (!p) return
    clearTimeout(p.timer)
    this.pending.delete(message.id)
    if (message.error) p.reject(new Error(message.error.message || 'Codex request failed'))
    else p.resolve(message.result)
  }
  send(message) {
    if (!this.child?.stdin.writable) throw new Error('Codex is not connected.')
    this.child.stdin.write(JSON.stringify(message) + '\n')
  }
  request(method, params = {}, timeout = 60000) {
    if (method === 'thread/start' || method === 'thread/resume') params = { ...lean, ...params }
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method} timed out. Its outcome may be unknown; do not repeat an action blindly.`))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      try { this.send({ id, method, params }) } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }
  respond(id, result) { this.send({ id, result }) }
  fail(error) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error) }
    this.pending.clear()
  }
  stop() {
    this.lines?.close()
    this.child?.stdin.end()
    const child = this.child
    const timer = setTimeout(() => child?.kill(), 1500)
    timer.unref()
    this.fail(new Error('Codex connection closed.'))
  }
}
