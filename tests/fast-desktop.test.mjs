import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { FastDesktop, engineStep } from '../src/fast-desktop.mjs'
import { WindowsTools } from '../src/tools.mjs'

function engine(reply = () => ({ content: [{ type: 'text', text: 'e1 edit "ok" (5,5)' }] }), foreground = 'chrome.exe') {
  const calls = [], window = { hwnd: 1 }
  const createTransport = () => {
    const [client, remote] = InMemoryTransport.createLinkedPair()
    const server = new Server({ name: 'buadive', version: '3.0.0' }, { capabilities: { tools: {} } })
    server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
      if (params.name === 'desktop_status') return { content: [{ type: 'text', text: JSON.stringify({ foreground: foreground && { process_name: foreground, hwnd: window.hwnd } }) }] }
      calls.push(params); return reply(params)
    })
    void server.connect(remote)
    return client
  }
  const executable = join(mkdtempSync(join(tmpdir(), 'fast-')), 'buadive.exe')
  writeFileSync(executable, '')
  process.env.LOCALAPPDATA ||= tmpdir()
  return { calls, window, fast: new FastDesktop({ executable, createTransport }) }
}

test('steps run in order through the engine and return the new screen in one reply', async () => {
  const { calls, fast } = engine(({ name }) => ({ content: [{ type: 'text', text: name === 'desktop_observe' ? 'WIN: "Reels"' : 'done' }] }))
  const desktop = new WindowsTools('.', fast)
  const result = await desktop.execute('desktop_steps', { steps: [{ action: 'open_url', url: 'https://www.instagram.com/reels/' }, { action: 'switch_tab', title: 'Instagram' }, { action: 'scroll', direction: 'down', amount: 3 }] }, 'a')
  assert.equal(result.success, true)
  assert.match(result.contentItems[0].text, /Screen now:\nWIN: "Reels"/)
  assert.deepEqual(calls.map(c => c.arguments.tool || c.name), ['open_url', 'switch_tab', 'scroll', 'desktop_observe'])
  assert.deepEqual(calls[1].arguments.args, { target: 'Instagram' })
  await assert.rejects(desktop.execute('desktop_screen', {}, 'b'), /Another task owns/)
  desktop.stop()
})
test('a failed or declined step stops the rest', async () => {
  const { calls, fast } = engine(({ arguments: a }) => ({ isError: a?.args?.name === 'Send', content: [{ type: 'text', text: 'denied by user' }] }))
  await fast.run('desktop_screen'); calls.length = 0
  const result = await fast.run('desktop_steps', { steps: [{ action: 'click', name: 'Send' }, { action: 'click', name: 'Close' }] })
  assert.equal(result.ok, false)
  assert.match(result.text, /FAILED: denied by user\nSteps after 1 were not run/)
  assert.deepEqual(calls.map(c => c.name), ['desktop_act', 'desktop_observe'])
  fast.stop()
})
test('unsafe or unclear steps are refused before anything runs', async () => {
  for (const step of [{ action: 'click', id: 'e5', name: 'OK' }, { action: 'click', x: 1, y: 2 }, { action: 'click' }, { action: 'type_text', text: 'hi' }, { action: 'window', state: 'close', title: 'Notepad' }, { action: 'window', state: 'focus' }, { action: 'read_file', path: 'x' }, { action: 'constructor' },
    { action: 'open_url', url: 'file:///c:/x' }, { action: 'open_app', app: 'Windows PowerShell' }, { action: 'open_app', app: 'notepad', args: 'x' }, { action: 'open_app', app: 'C:\\Windows\\System32\\cmd.exe' }, { action: 'open_app', app: 'python' }, { action: 'open_app', app: 'explorer' }, { action: 'type_text', name: 'A', text: 'x', clear: 'false' }, { action: 'scroll', direction: 'down', amount: '3' }, { action: 'type_text', name: 'Adresse', text: '\x01 JavaScript:alert(1)' }, { action: 'type_text', name: 'Adresse', text: 'javascript: alert(1)' }, { action: 'type_text', name: 'Adresse', text: 'ms-settings:x' },
    { action: 'type_text', name: 'Address and search bar', text: 'hi' }, { action: 'click', name: 'Search with Google or enter address' },
    ...['win+r', 'ctrl+esc', 'Ctrl + Escape', 'ctrl+shift+esc', 'lwin', 'alt+space', 'alt+tab', 'ctrl+shift+i', 'ctrl+shift+j', 'ctrl+shift+c', 'f12', 'ctrl+l', 'ctrl+t', 'ctrl+n'].map(keys => ({ action: 'hotkey', keys })), null])
    assert.throws(() => engineStep(step), Error, JSON.stringify(step))
  for (const keys of ['Ctrl+F', 'f', 'enter', 'escape', 'alt+left']) assert.equal(engineStep({ action: 'hotkey', keys }).tool, 'hotkey')
  for (const text of ['Note: buy milk', 'https://x.com', 'hello']) assert.equal(engineStep({ action: 'type_text', name: 'Message', text }).args.text, text)
  const { calls, fast } = engine()
  await assert.rejects(fast.run('desktop_steps', { steps: [{ action: 'click', name: 'OK' }, { action: 'hotkey', keys: 'Win+R' }] }), /shortcut is not allowed/)
  assert.equal(calls.length, 0)
})
test('input never reaches terminals, Start, or File Explorer', async () => {
  const type = { action: 'type_text', name: 'ok', text: 'powershell', press_enter: true }
  for (const [foreground, step, sent] of [['WindowsTerminal.exe', type, 0], ['SearchHost.exe', { action: 'click', name: 'Open' }, 0], ['explorer.exe', type, 0], ['explorer.exe', { action: 'hotkey', keys: 'enter' }, 0], [null, type, 0], ['explorer.exe', { action: 'click', name: 'setup.exe', double: true }, 0], ['chrome.exe', type, 1]]) {
    const { calls, fast } = engine(undefined, foreground)
    await fast.run('desktop_screen')
    const result = await fast.run('desktop_steps', { steps: [step] })
    assert.equal(calls.filter(c => c.name === 'desktop_act').length, sent, `${foreground} ${step.action}`)
    assert.equal(result.ok, sent === 1)
    fast.stop()
  }
})
test('input goes only to the window last shown, and typing only to a field that exists', async () => {
  let screen = 'e1 edit "Find" (5,5)'
  const { calls, window, fast } = engine(() => ({ content: [{ type: 'text', text: screen }] }))
  const acts = () => calls.filter(c => c.name === 'desktop_act').length
  const click = { steps: [{ action: 'click', name: 'A' }] }
  assert.match((await fast.run('desktop_steps', click)).text, /has not been shown yet/) // Nothing shown yet.
  assert.equal((await fast.run('desktop_steps', click)).ok, true) // That reply showed the screen.
  window.hwnd = 2
  assert.equal((await fast.run('desktop_steps', click)).ok, false)
  assert.equal(acts(), 1)
  // Whatever a step opens or switches to must be shown before it gets input.
  assert.equal((await fast.run('desktop_steps', { steps: [{ action: 'open_url', url: 'https://x.com' }, { action: 'wait', ms: 50 }, ...click.steps] })).ok, false)
  assert.equal(acts(), 3)
  const type = async (name, text = 'hi') => (await fast.run('desktop_steps', { steps: [{ action: 'type_text', name, text }] })).text
  assert.match(await type('Search'), /No text field/)
  assert.match(await type('Fin'), /No text field/) // Part of a name is not enough.
  screen = 'e1 btn "Find" (5,5)'; assert.match(await type('Find'), /No text field/)
  screen = 'e1 edit "Find" (5,5)\ne2 edit "Find" (9,9)'; assert.match(await type('Find'), /More than one/)
  assert.equal(acts(), 3)
  screen = '[MENU] e1 edit "Find" (5,5)'; await type('Find'); assert.equal(acts(), 4)
  screen = 'e1 edit "Adresse" val="example.com/a" (5,5)'; assert.match(await type('Adresse'), /holds a web address/)
  screen = 'e1 edit "Adresse" val="localhost:80" *FOCUS* (5,5)'; assert.match(await type('Adresse'), /holds a web address/)
  screen = 'e1 edit "Adresse" val="javascript" *FOCUS* (5,5)'; assert.match(await type('Adresse', ':alert(1)'), /complete a script/)
  screen = 'e1 edit "Adresse" val=":alert(1)" *FOCUS* (5,5)'; assert.match(await type('Adresse', 'javascript'), /complete a script/)
  assert.equal(acts(), 4)
  fast.stop()
})
test('Stop ends the remaining steps, and the engine reconnects for the next request', async () => {
  let desktop
  const { calls, fast } = engine(({ name }) => { if (name === 'desktop_act' && calls.length === 1) desktop.stop(); return { content: [{ type: 'text', text: 'ok' }] } })
  desktop = new WindowsTools('.', fast)
  await desktop.execute('desktop_screen', {}, 'a'); calls.length = 0
  await assert.rejects(desktop.execute('desktop_steps', { steps: [{ action: 'click', name: 'A' }, { action: 'click', name: 'B' }] }, 'a'))
  assert.equal(calls.length, 1)
  assert.equal(fast.connection, null) // Stop must not start the engine again.
  assert.equal((await desktop.execute('desktop_screen', {}, 'a')).success, true)
  desktop.stop()
})
test('opening a page also returns the new screen when the engine is installed', async () => {
  const { fast } = engine()
  const desktop = new WindowsTools('.', fast)
  desktop.run = async () => ({ foregroundVerified: true })
  const { contentItems } = await desktop.execute('windows_open', { app: 'chrome', url: 'https://x.com' }, 'a')
  assert.match(contentItems[1].text, /^Screen now:\ne1 edit/)
  assert.equal(fast.target, '1')
  desktop.stop()
})
test('without the engine installed, its tools are unavailable', async () => {
  const desktop = new WindowsTools('.', new FastDesktop({ executable: join(tmpdir(), 'missing', 'buadive.exe') }))
  await assert.rejects(desktop.execute('desktop_screen', {}, 'a'), /Unknown Windows tool/)
})
