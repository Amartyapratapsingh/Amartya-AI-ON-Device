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
name is the control's exact visible text from the last screen, and type_text needs it too. Input stops if another window comes to the front. Make switch_tab or window the last step of a call, then continue from the screen it returns. Use open_url, never the address bar. Direct URLs are fastest: https://www.youtube.com/results?search_query=QUERY, https://www.google.com/search?q=QUERY.`,
    inputSchema: { type: 'object', properties: { steps: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: Object.keys(required) }, url: str, app: str, title: str, state: { type: 'string', enum: windowStates },
      name: str, text: str, clear: bool, press_enter: bool, double: bool, right: bool, keys: str, direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, amount: num, wait_for: str, wait_gone: str, ms: num,
    } } } }, required: ['steps'], additionalProperties: false } },
]

// Allowlists: anything that could reach a command line must go through the approved shell tool.
// Each app maps to the programs that may own its window; a window title proves nothing.
const safeApps = new Map(Object.entries({
  notepad: 'notepad', calculator: 'calculatorapp applicationframehost', calc: 'calculatorapp applicationframehost', chrome: 'chrome', 'google chrome': 'chrome', edge: 'msedge', 'microsoft edge': 'msedge',
  firefox: 'firefox', brave: 'brave', opera: 'opera', spotify: 'spotify', whatsapp: 'whatsapp whatsapp.root applicationframehost', telegram: 'telegram', discord: 'discord', slack: 'slack', zoom: 'zoom',
  teams: 'ms-teams teams', 'microsoft teams': 'ms-teams teams', word: 'winword', excel: 'excel', powerpoint: 'powerpnt', outlook: 'outlook olk', onenote: 'onenote', paint: 'mspaint', photos: 'photos applicationframehost', camera: 'windowscamera applicationframehost', vlc: 'vlc',
}).map(([app, processes]) => [app, processes.split(' ')]))
const safeKeys = /^(?:[a-z0-9]|(?:shift\+)?(?:enter|tab|space|backspace|delete|home|end|pageup|pagedown|up|down|left|right)|ctrl\+(?:[abcfinrstuvwxyz0-9]|tab|enter|home|end|left|right|backspace)|ctrl\+shift\+(?:t|tab|left|right|home|end)|shift\+[npf]|alt\+(?:left|right)|esc|escape|f5|f11)$/
// Terminals, script hosts, Start and Search, which can also be reached by clicking. Explorer is
// the desktop, taskbar, Run dialog and File Explorer: all of them can start programs.
const blockedWindows = /^(?:explorer|startmenuexperiencehost|searchhost|searchapp|searchui|shellexperiencehost|cmd|conhost|openconsole|windowsterminal|wt|powershell|powershell_ise|pwsh|bash|wsl|wslhost|mintty|python|pythonw|node|wscript|cscript|mshta|mmc|regedit|taskmgr|code)$/

const browsers = ['chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'arc', 'dia', 'helium']
const addressBar = /\baddress (?:and search )?(?:bar|field)\b|\benter (?:an? )?(?:web )?address\b/i
const moves = new Set(['open_url', 'open_app', 'switch_tab', 'window_control'])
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
  if (action === 'type_text' && !args.name?.trim?.()) throw new Error('type_text needs the name of the text field.')
  // Address bars have other names in other languages, so refuse javascript:, file: and similar anywhere.
  if (action === 'type_text' && /^[\s\x00-\x1f]*(?!https?:)[a-z][a-z0-9+.-]*:\S/i.test(args.text)) throw new Error('This text cannot be typed with this tool.')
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
  constructor({ executable = join(process.env.LOCALAPPDATA || '', 'Programs', 'BUA Dive', 'buadive.exe'), createTransport = command => new StdioClientTransport({ command, args: ['mcp'], stderr: 'ignore' }), settleMs = 2000 } = {}) {
    Object.assign(this, { executable, createTransport, settleMs })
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
  async foreground() {
    try {
      const { hwnd, process_name } = JSON.parse((await this.call('desktop_status')).text).foreground
      return { hwnd: String(hwnd || ''), process: process_name.toLowerCase().replace(/\.exe$/, '') }
    } catch { return {} }
  }
  // Read the screen and remember which window the assistant was shown.
  async look() {
    const before = await this.foreground()
    const screen = await this.call('desktop_observe')
    this.target = before.hwnd && before.hwnd === (await this.foreground()).hwnd ? before.hwnd : null
    return screen
  }
  // Checked right before each input, because an earlier step can change the active window.
  async checkWindow({ tool, args }) {
    if (moves.has(tool) || tool === 'wait' || tool === 'scroll') return
    // The engine types at the current focus when it cannot find the field, so require exactly one.
    if (tool === 'type_text') {
      const screen = await this.call('desktop_observe'), wanted = args.name.trim().toLowerCase()
      const fields = [...screen.text.matchAll(/^(?:\[[^\]]+\] )?\S+ (?:edit|combo|doc) "(.*?)"(?= |$)/gm)].filter(m => m[1].trim().toLowerCase() === wanted)
      if (!screen.ok || fields.length !== 1) return `${fields.length ? 'More than one' : 'No'} text field is named "${args.name}" in the active window, so nothing was typed.`
    }
    // Last check before the input. The engine cannot take a window handle, so a tiny gap remains.
    const { hwnd, process } = await this.foreground()
    if (!process || !hwnd) return 'The active window could not be checked, so nothing was sent.'
    if (this.target !== hwnd) return 'The active window is not the one last shown, so nothing was sent. Check the screen below and continue from there.'
    if (blockedWindows.test(process)) return `Input to ${process} is not allowed with this tool.`
  }
  async act(step) {
    const moving = moves.has(step.tool)
    if (moving) this.target = null
    const result = await this.call('desktop_act', step)
    // Later steps may use the window this opened once the right program is in front. A tab or
    // window found by its title could be a lookalike, so the assistant has to see it first.
    const expected = step.tool === 'open_url' ? browsers : step.tool === 'open_app' && safeApps.get(step.args.app.trim().toLowerCase())
    if (result.ok && expected) for (const end = Date.now() + this.settleMs; ;) {
      const { hwnd, process } = await this.foreground()
      if (hwnd && expected.includes(process)) { this.target = hwnd; break }
      if (Date.now() >= end) break
      await new Promise(resolve => setTimeout(resolve, 150))
    }
    return result
  }
  async run(name, args, active = () => true) {
    if (name === 'desktop_screen') return this.look()
    if (!Array.isArray(args.steps) || !args.steps.length || args.steps.length > 12) throw new Error('Use 1 to 12 steps.')
    const steps = args.steps.map(engineStep) // Check every step before doing any.
    const lines = []
    let ok = true
    for (const [index, step] of steps.entries()) {
      if (!active()) throw new Error('Stopped by user.')
      const blocked = await this.checkWindow(step)
      if (!active()) throw new Error('Stopped by user.')
      const result = blocked ? { ok: false, text: blocked } : await this.act(step)
      lines.push(`${index + 1}. ${result.ok ? '' : 'FAILED: '}${result.text.slice(0, 600)}`)
      if (!result.ok) { ok = false; lines.push(`Steps after ${index + 1} were not run.`); break }
    }
    if (!active()) throw new Error('Stopped by user.')
    return { ok, text: `${lines.join('\n')}\n\nScreen now:\n${(await this.look()).text}` }
  }
  stop() {
    const { transport } = this
    this.connection = this.transport = this.target = null
    if (transport?.pid) try { process.kill(transport.pid) } catch {} // close() alone waits for the current step.
    void transport?.close().catch(() => {})
  }
}
