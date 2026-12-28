import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { FastDesktop, fastTools } from './fast-desktop.mjs'

const str = { type: 'string' }
const num = { type: 'integer' }
const ref = { type: 'object', properties: { hwnd: str, path: { type: 'array', items: num }, runtimeId: str }, required: ['hwnd', 'path', 'runtimeId'], additionalProperties: false }
const tool = (name, description, properties = {}, required = []) => ({ type: 'function', name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } })
export const desktopTools = [
  tool('windows_open_location', 'Open an existing local folder in File Explorer. If given a saved file path, open its containing folder. Use the recorded absolute path when the user asks where something was saved.', { path: str }, ['path']),
  tool('windows_list', 'List visible Windows application windows, returning handles, titles, process names and process IDs. Identify the requested app before closing it.'),
  tool('windows_close', 'Normally close one explicitly requested application window, after windows_list. Pass its exact hwnd, pid and process. Does not force-kill processes or discard unsaved changes. Inspect any remaining dialog and verify closure.', { hwnd: str, pid: num, process: str }, ['hwnd', 'pid', 'process']),
  tool('windows_inspect', 'Inspect a window accessibility tree. Use returned refs for actions; re-inspect after changes. Password field values are omitted.', { hwnd: str }, ['hwnd']),
  tool('windows_invoke', 'Invoke a button or select an accessible control by its fresh ref. Prefer this over coordinate clicks.', { ref }, ['ref']),
  tool('windows_set_text', 'Set an accessible editable control to literal text. Does not submit it.', { ref, text: str }, ['ref', 'text']),
  tool('windows_screenshot', 'Capture one selected window. Returns image and captureId. Coordinates for windows_click are pixels in that image.', { hwnd: str }, ['hwnd']),
  tool('windows_click', 'Click within a fresh window screenshot. Fails if the window moved or the capture expired. Inspect the result afterwards.', { captureId: str, x: num, y: num }, ['captureId', 'x', 'y']),
  tool('windows_key', 'Bring a selected window forward and press a supported shortcut: PAGEUP, PAGEDOWN, UP, DOWN, HOME, END, ENTER, TAB, ESC, BACKSPACE, DELETE, CTRL+A, CTRL+C, CTRL+V, CTRL+L, CTRL+F, ALT+LEFT, or ALT+RIGHT.', { hwnd: str, key: str }, ['hwnd', 'key']),
  tool('windows_type', 'Type literal Unicode text into the selected foreground window. No shortcut interpretation. Verify focus with inspect first.', { hwnd: str, text: str }, ['hwnd', 'text']),
  tool('windows_open', 'Open an app directly. chrome launches the verified Google Chrome executable, never Helium or the default browser. Use this first for requests to open Chrome (including speech spelling crome). Optionally supply an HTTP(S) URL.', { app: { type: 'string', enum: ['chrome', 'edge', 'whatsapp', 'notepad', 'calculator', 'explorer'] }, url: str }, ['app']),
]
export const memoryTools = [tool('remember', 'Replace saved personal preferences with a concise updated memory. Never store passwords or tokens.', { text: str }, ['text'])]
memoryTools.push(tool('save_instagram_video', 'After a user requests a download and you find a direct Instagram MP4 media URL through normal browsing, save it locally and record the verified path. A reel page URL is not a media URL. Use the visible download action when only that is available. Never guess URLs or extract credentials.', { url: str }, ['url']))
memoryTools.push(
  tool('list_folder', 'List names and types in one local folder using its absolute drive path. Use for requests about files, including folders outside the workspace. Pass nextOffset for more entries. Returns names only.', { path: str, offset: num }, ['path']),
  tool('record_artifact', 'Record the absolute local file or folder path produced by this request after saving or downloading. Checks that the path exists.', { path: str }, ['path']),
  tool('read_activity', 'Read recorded outcomes and locations for a local day, Monday-based week, month, or year. Use for recaps and older references. Offset pages for additional tasks.', { date: str, period: { type: 'string', enum: ['day','week','month','year'] }, offset: num }, ['date','period'])
)
export const taskTools = [tool('start_task', 'Start a separate background task for substantial work and return its ID. Include complete instructions. The app reports completion to the user; only one task may control the desktop at a time.', { title: str, instructions: str }, ['title', 'instructions'])]

export class WindowsTools {
  constructor(root, fast = new FastDesktop()) { this.root = root; this.fast = fast; this.children = new Set(); this.captures = new Map(); this.owner = null; this.generation = 0 }
  async execute(name, args, threadId) {
    const fast = this.fast.available && fastTools.some(t => t.name === name)
    if (!fast && !desktopTools.some(t => t.name === name)) throw new Error('Unknown Windows tool')
    if (this.owner && this.owner !== threadId) throw new Error('Another task owns the desktop. Wait for it to finish; do not use shell tools to bypass this lock.')
    this.owner = threadId
    const generation = this.generation
    if (fast) {
      const { ok, text } = await this.fast.run(name, args, () => generation === this.generation)
      if (generation !== this.generation) throw new Error('Stopped by user.')
      return { contentItems: [{ type: 'inputText', text }], success: ok }
    }
    if (name === 'windows_click') {
      const capture = this.captures.get(args.captureId)
      if (!capture || capture.threadId !== threadId || Date.now() - capture.at > 30000) throw new Error('Screenshot expired; take another screenshot.')
      if (!Number.isInteger(args.x) || !Number.isInteger(args.y) || args.x < 0 || args.y < 0 || args.x >= capture.width || args.y >= capture.height) throw new Error('Click is outside the captured window.')
      args = { ...args, hwnd: capture.hwnd, bounds: capture.bounds }
      this.captures.delete(args.captureId)
    }
    const result = await this.run({ action: name, ...args })
    if (generation !== this.generation) throw new Error('Stopped by user.')
    if (name === 'windows_screenshot') {
      const captureId = randomUUID()
      this.captures.set(captureId, { ...result, image: undefined, hwnd: args.hwnd, threadId, at: Date.now() })
      for (const [id, c] of this.captures) if (Date.now() - c.at > 30000) this.captures.delete(id)
      return { contentItems: [{ type: 'inputText', text: JSON.stringify({ ...result, image: undefined, captureId }) }, { type: 'inputImage', imageUrl: result.image }], success: true }
    }
    const contentItems = [{ type: 'inputText', text: JSON.stringify(result) }]
    // Include the new screen, so the assistant can go on without another round trip.
    if (name === 'windows_open' && this.fast.available) try {
      const live = () => generation === this.generation
      if (args.url) await this.fast.call('desktop_act', { tool: 'wait', args: { ms: 700 } }, live)
      contentItems.push({ type: 'inputText', text: `Screen now:\n${(await this.fast.look(live)).text}` })
    } catch {}
    if (generation !== this.generation) throw new Error('Stopped by user.')
    return { contentItems, success: true }
  }
  run(payload) {
    return new Promise((resolve, reject) => {
      const child = spawn(join(this.root, 'native', 'bin', 'WindowsBridge.exe'), [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      this.children.add(child)
      let output = ''
      const timeout = setTimeout(() => { child.kill(); reject(new Error('Windows action timed out. Inspect before retrying.')) }, 15000)
      child.stdout.on('data', data => { output += data; if (output.length > 35000000) child.kill() })
      child.stderr.on('data', () => {})
      child.stdin.on('error', () => {})
      child.on('error', error => { clearTimeout(timeout); this.children.delete(child); reject(new Error(`Windows helper unavailable: ${error.message}. Run npm run build:native.`)) })
      child.on('close', () => {
        clearTimeout(timeout); this.children.delete(child)
        try { const result = JSON.parse(output); if (!result.ok) throw new Error(result.error); resolve(result.result) } catch (e) { reject(e) }
      })
      child.stdin.end(JSON.stringify(payload))
    })
  }
  release(id) { if (this.owner === id) this.owner = null }
  stop() { this.generation++; this.fast.stop(); for (const child of this.children) child.kill(); this.children.clear(); this.captures.clear(); this.owner = null }
}
