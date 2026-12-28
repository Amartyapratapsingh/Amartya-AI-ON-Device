import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

// Optional fast engine: BUA Dive (https://github.com/AliSharjeell/BUADive), used through its
// MCP server. Never use `buadive run` here: it performs Send/Buy/Delete clicks without asking,
// while the MCP server shows its own confirmation first.
const str = { type: 'string' }, bool = { type: 'boolean' }, num = { type: 'integer' }
const required = { open_url: 'url', open_app: 'app', switch_tab: 'title', window: 'state', click: 'name', toggle: 'name', select: 'name', expand: 'name', type_text: 'text', hotkey: 'keys', scroll: 'direction', wait: null }

export const fastTools = [
  { type: 'function', name: 'desktop_screen', description: 'Read the active window as a short list of open windows, tabs and named controls. Fast and uses few tokens.', inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false } },
  { type: 'function', name: 'desktop_steps', description: `Fast desktop control. Runs up to 12 steps in order, stops at the first failure, and returns each result plus the new screen, so do not read the screen again afterwards. Put every step you are sure of in one call.
Steps: open_url{url} (user's browser), open_app{app}, switch_tab{title}, window{state,title}, click{name,double,right}, toggle/select/expand{name}, type_text{text,name,clear,press_enter}, hotkey{keys, e.g. "ctrl+l"}, scroll{direction,amount}, wait{wait_for or wait_gone text, ms}.
name is the control's exact visible text from the last screen. Direct URLs are fastest: https://www.youtube.com/results?search_query=QUERY, https://www.google.com/search?q=QUERY.`,
    inputSchema: { type: 'object', properties: { steps: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: Object.keys(required) }, url: str, app: str, title: str, state: { type: 'string', enum: ['focus', 'minimize', 'maximize', 'restore', 'close'] },
      name: str, text: str, clear: bool, press_enter: bool, double: bool, right: bool, keys: str, direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, amount: num, wait_for: str, wait_gone: str, ms: num,
    } } } }, required: ['steps'], additionalProperties: false } },
]

const allowed = new Set(['action', ...Object.keys(fastTools[1].inputSchema.properties.steps.items.properties)])
// Turn one step into an engine call. The model's arguments are untrusted, so check them here too.
export function engineStep(step) {
  const { action, ...args } = step || {}
  if (!Object.hasOwn(required, action ?? '')) throw new Error(`Unknown step "${action}".`)
  const field = required[action]
  if (field && (typeof args[field] !== 'string' || !args[field].trim())) throw new Error(`${action} needs ${field}.`)
  // Element ids are renumbered on every read, and ids or coordinates would also skip the
  // engine's name-based confirmation for Send, Buy and Delete.
  for (const key of Object.keys(args)) if (!allowed.has(key)) throw new Error(`${action} does not accept ${key}. Use the control's visible name.`)
  if (action === 'open_url' && !/^https?:\/\//i.test(args.url)) throw new Error('Only HTTP(S) URLs are allowed.')
  if (action === 'open_app' && /\b(?:cmd|command|powershell|pwsh|terminal|wt|run|regedit|registry|wscript|mshta|bash|wsl)\b/i.test(args.app)) throw new Error('Command windows cannot be opened with this tool.')
  if (action === 'hotkey' && /\b(?:win|windows|super|meta|cmd|command)\b/i.test(args.keys)) throw new Error('Windows-key shortcuts are not allowed.')
  if (action === 'switch_tab') return { tool: action, args: { target: args.title } }
  if (action === 'window') return { tool: 'window_control', args: { action: args.state, title: args.title || '' } }
  if (action === 'wait') return { tool: action, args: { ...args, ms: Math.min(Math.max(args.ms || 2000, 50), 10000) } }
  return { tool: action, args }
}

export class FastDesktop {
  constructor({ executable = join(process.env.LOCALAPPDATA || '', 'Programs', 'BUA Dive', 'buadive.exe'), createTransport = command => new StdioClientTransport({ command, args: ['mcp'], stderr: 'ignore' }) } = {}) {
    Object.assign(this, { executable, createTransport })
  }
  get available() { return !!process.env.LOCALAPPDATA && existsSync(this.executable) }
  connect() {
    if (this.connection) return this.connection
    const transport = this.transport = this.createTransport(this.executable)
    const client = new Client({ name: 'amartya-ai', version: '1.0.0' })
    const connection = client.connect(transport, { timeout: 15000 }).then(() => client)
    const reset = () => { if (this.connection === connection) this.connection = this.transport = null }
    client.onclose = reset
    connection.catch(reset)
    return this.connection = connection
  }
  async call(name, args = {}) {
    const client = await this.connect()
    // Long enough for the user to answer the engine's confirmation window.
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120000 })
    return { ok: !result.isError, text: (result.content || []).map(item => item.text || '').join('\n').slice(0, 24000) }
  }
  async run(name, args, active = () => true) {
    if (name === 'desktop_screen') return this.call('desktop_observe')
    if (!Array.isArray(args.steps) || !args.steps.length || args.steps.length > 12) throw new Error('Use 1 to 12 steps.')
    const steps = args.steps.map(engineStep) // Check every step before doing any.
    const lines = []
    let ok = true
    for (const [index, step] of steps.entries()) {
      if (!active()) throw new Error('Stopped by user.')
      const result = await this.call('desktop_act', step)
      lines.push(`${index + 1}. ${result.ok ? '' : 'FAILED: '}${result.text.slice(0, 600)}`)
      if (!result.ok) { ok = false; lines.push(`Steps after ${index + 1} were not run.`); break }
    }
    if (!active()) throw new Error('Stopped by user.')
    return { ok, text: `${lines.join('\n')}\n\nScreen now:\n${(await this.call('desktop_observe')).text}` }
  }
  stop() {
    const { transport } = this
    this.connection = this.transport = null
    if (transport?.pid) try { process.kill(transport.pid) } catch {} // close() alone waits for the current step.
    void transport?.close().catch(() => {})
  }
}
