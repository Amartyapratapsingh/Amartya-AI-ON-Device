import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

// Optional fast engine: BUA Dive (https://github.com/AliSharjeell/BUADive), used through its
// MCP server. Never use `buadive run` here: it performs Send/Buy/Delete clicks without asking,
// while the MCP server shows its own confirmation first.
const str = { type: 'string' }, bool = { type: 'boolean' }, num = { type: 'integer' }
const required = { open_url: 'url', open_app: 'app', switch_tab: 'title', window: 'title', click: 'name', toggle: 'name', select: 'name', expand: 'name', type_text: 'text', hotkey: 'keys', scroll: 'direction', wait: null }

// No 'close': windows_close checks the exact window, process and pid first.
const windowStates = ['focus', 'minimize', 'maximize', 'restore']

export const fastTools = [
  { type: 'function', name: 'desktop_screen', description: 'Read the active window as a short list of open windows, tabs and named controls. Fast and uses few tokens.', inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false } },
  { type: 'function', name: 'desktop_steps', description: `Fast desktop control. Runs up to 12 steps in order, stops at the first failure, and returns each result plus the new screen, so do not read the screen again afterwards. Put every step you are sure of in one call.
Steps: open_url{url} (user's browser), open_app{app}, switch_tab{title}, window{state,title} (use windows_close to close), click{name,double,right}, toggle/select/expand{name}, type_text{text,name,clear,press_enter}, hotkey{keys, e.g. "ctrl+f"}, scroll{direction,amount}, wait{wait_for or wait_gone text, ms}.
name is the control's exact visible text from the last screen, and type_text needs it too. Input stops if another window comes to the front. After open_url, open_app, switch_tab or window, only wait and scroll can follow in the same call; continue from the screen it returns. Use open_url, never the address bar. Direct URLs are fastest: https://www.youtube.com/results?search_query=QUERY, https://www.google.com/search?q=QUERY.`,
    inputSchema: { type: 'object', properties: { steps: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: Object.keys(required) }, url: str, app: str, title: str, state: { type: 'string', enum: windowStates },
      name: str, text: str, clear: bool, press_enter: bool, double: bool, right: bool, keys: str, direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, amount: num, wait_for: str, wait_gone: str, ms: num,
    } } } }, required: ['steps'], additionalProperties: false } },
]

// Allowlists: anything that could reach a command line must go through the approved shell tool.
const safeApps = new Set(['notepad', 'calculator', 'calc', 'chrome', 'google chrome', 'edge', 'microsoft edge', 'firefox', 'brave', 'opera', 'spotify', 'whatsapp', 'telegram', 'discord', 'slack', 'zoom', 'teams', 'microsoft teams', 'word', 'excel', 'powerpoint', 'outlook', 'onenote', 'paint', 'photos', 'camera', 'vlc'])
const safeKeys = /^(?:[a-z0-9]|(?:shift\+)?(?:enter|tab|space|backspace|delete|home|end|pageup|pagedown|up|down|left|right)|ctrl\+(?:[abcfirsuvwxyz0-9]|tab|enter|home|end|left|right|backspace)|ctrl\+shift\+(?:tab|left|right|home|end)|shift\+[npf]|alt\+(?:left|right)|esc|escape|f5|f11)$/
// Terminals, script hosts, Start and Search, which can also be reached by clicking. Explorer is
// the desktop, taskbar, Run dialog and File Explorer: all of them can start programs.
const blockedWindows = /^(?:explorer|startmenuexperiencehost|searchhost|searchapp|searchui|shellexperiencehost|cmd|conhost|openconsole|windowsterminal|wt|powershell|powershell_ise|pwsh|bash|wsl|wslhost|mintty|python|pythonw|node|wscript|cscript|mshta|mmc|regedit|taskmgr|code)$/

const addressBar = /\baddress (?:and search )?(?:bar|field)\b|\benter (?:an? )?(?:web )?address\b/i
const moves = new Set(['open_url', 'open_app', 'switch_tab', 'window_control'])
const fields = fastTools[1].inputSchema.properties.steps.items.properties
// Address bars have other names in other languages, so refuse script and app links in any field.
function isLink(value) {
  const text = value.replace(/[\x00-\x1f]/g, '').trimStart()
  return /^(?:javascript|vbscript|data|file|blob|view-source|chrome|edge|about|ms-[a-z-]+):/i.test(text) || /^(?!https?:)[a-z][a-z0-9+.-]*:\S/i.test(text)
}
// Turn one step into an engine call. The model's arguments are untrusted, so check them here too.
export function engineStep(step) {
  const { action, ...args } = step || {}
  if (!Object.hasOwn(required, action ?? '')) throw new Error(`Unknown step "${action}".`)
  const field = required[action]
  if (field && (typeof args[field] !== 'string' || !args[field].trim())) throw new Error(`${action} needs ${field}.`)
  // Element ids are renumbered on every read, and ids or coordinates would also skip the
  // engine's name-based confirmation for Send, Buy and Delete.
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(fields, key)) throw new Error(`${action} does not accept ${key}. Use the control's visible name.`)
    const { type } = fields[key]
    if (type === 'integer' ? !Number.isSafeInteger(value) : typeof value !== type) throw new Error(`${key} must be ${type}.`)
  }
  if (action === 'type_text' && !args.name?.trim?.()) throw new Error('type_text needs the name of the text field.')
  if (action === 'type_text' && isLink(args.text)) throw new Error('This text cannot be typed with this tool.')
  if (addressBar.test(args.name || '')) throw new Error('Use open_url instead of the address bar.')
  if (action === 'window' && !windowStates.includes(args.state)) throw new Error('Unknown window state. Use windows_close to close a window.')
  if (action === 'open_url' && !/^https?:\/\//i.test(args.url)) throw new Error('Only HTTP(S) URLs are allowed.')
  if (action === 'open_app' && !safeApps.has(args.app.trim().toLowerCase())) throw new Error('This app is not on the fast tool\'s list. Ask the user to open it.')
  if (action === 'hotkey' && !safeKeys.test(args.keys = args.keys.toLowerCase().replace(/\s+/g, ''))) throw new Error('This shortcut is not allowed.')
  if (action === 'switch_tab') return { tool: action, args: { target: args.title } }
  if (action === 'window') return { tool: 'window_control', args: { action: args.state, title: args.title } }
  if (action === 'wait') return { tool: action, args: { ...args, ms: Math.min(Math.max(args.ms || 2000, 50), 10000) } }
  return { tool: action, args }
}

export class FastDesktop {
  constructor({ executable = join(process.env.LOCALAPPDATA || '', 'Programs', 'BUA Dive', 'buadive.exe'), createTransport = command => new StdioClientTransport({ command, args: ['mcp'], stderr: 'ignore' }) } = {}) {
    Object.assign(this, { executable, createTransport, stops: 0 })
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
  async call(name, args = {}, live = () => true) {
    if (!live()) throw new Error('Stopped by user.') // Never restart the engine for a stopped request.
    const client = await this.connect()
    // Long enough for the user to answer the engine's confirmation window.
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120000 })
    return { ok: !result.isError, text: (result.content || []).map(item => item.text || '').join('\n').slice(0, 24000) }
  }
  async foreground(live) {
    const { ok, text } = await this.call('desktop_status', {}, live)
    try {
      const { hwnd, process_name } = JSON.parse(text).foreground
      return ok && hwnd ? { hwnd: String(hwnd), process: process_name.toLowerCase().replace(/\.exe$/, '') } : {}
    } catch { return {} }
  }
  // Read the screen and remember which window the assistant was shown.
  async look(live) {
    this.target = null
    const before = await this.foreground(live)
    const screen = await this.call('desktop_observe', {}, live)
    const after = await this.foreground(live)
    if (screen.ok && before.hwnd && before.hwnd === after.hwnd) this.target = before.hwnd
    return screen
  }
  // Checked right before each input. Returns why the step must not run, if so.
  async refusal({ tool, args }, live) {
    if (tool === 'wait' || tool === 'scroll') return
    // Whatever comes to the front next has to be shown to the assistant before it gets input.
    if (moves.has(tool)) { this.target = null; return }
    if (!this.target) return 'Nothing was sent, because the window in front has not been shown yet. Continue from the screen below.'
    // The engine types at the current focus when it cannot find the field, so require exactly one.
    if (tool === 'type_text') {
      const screen = await this.call('desktop_observe', {}, live), wanted = args.name.trim().toLowerCase()
      const matches = [...screen.text.matchAll(/^(?:\[[^\]]+\] )?\S+ (?:edit|combo|doc) "(.*?)"(?= |$)(.*)$/gm)].filter(m => m[1].trim().toLowerCase() === wanted)
      if (!screen.ok || matches.length !== 1) return `${matches.length ? 'More than one' : 'No'} text field is named "${args.name}" in the active window, so nothing was typed.`
      const value = / val="(.*?)"(?= |$)/.exec(matches[0][2])?.[1] || ''
      if (/^(?:[a-z-]+:\/\/|localhost\b|[\w-]+(?:\.[\w-]+)+(?:[:/]|$))/i.test(value)) return 'That field holds a web address. Use open_url instead.'
      if (!args.clear && (isLink(value + args.text) || isLink(args.text + value))) return 'That would complete a script or app link, so nothing was typed.' // Typed in two halves.
    }
    // Last check before the input. The engine cannot take a window handle, so a tiny gap remains.
    const { hwnd, process } = await this.foreground(live)
    if (hwnd !== this.target) return 'The active window is not the one last shown, so nothing was sent. Continue from the screen below.'
    if (blockedWindows.test(process)) return `Input to ${process} is not allowed with this tool.`
  }
  async run(name, args, active = () => true) {
    const stops = this.stops, live = () => active() && stops === this.stops
    if (name === 'desktop_screen') return this.look(live)
    if (!Array.isArray(args.steps) || !args.steps.length || args.steps.length > 12) throw new Error('Use 1 to 12 steps.')
    const steps = args.steps.map(engineStep) // Check every step before doing any.
    const lines = []
    let ok = true
    for (const [index, step] of steps.entries()) {
      const refused = await this.refusal(step, live)
      const result = refused ? { ok: false, text: refused } : await this.call('desktop_act', step, live)
      lines.push(`${index + 1}. ${result.ok ? '' : 'FAILED: '}${result.text.slice(0, 600)}`)
      if (!result.ok) { ok = false; lines.push(`Steps after ${index + 1} were not run.`); break }
    }
    return { ok, text: `${lines.join('\n')}\n\nScreen now:\n${(await this.look(live)).text}` }
  }
  stop() {
    this.stops++
    const { transport } = this
    this.connection = this.transport = this.target = null
    if (transport?.pid) try { process.kill(transport.pid) } catch {} // close() alone waits for the current step.
    void transport?.close().catch(() => {})
  }
}
