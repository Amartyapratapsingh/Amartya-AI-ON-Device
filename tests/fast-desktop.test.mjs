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

function engine(reply = () => ({ content: [{ type: 'text', text: 'ok' }] })) {
  const calls = []
  const createTransport = () => {
    const [client, remote] = InMemoryTransport.createLinkedPair()
    const server = new Server({ name: 'buadive', version: '3.0.0' }, { capabilities: { tools: {} } })
    server.setRequestHandler(CallToolRequestSchema, ({ params }) => { calls.push(params); return reply(params) })
    void server.connect(remote)
    return client
  }
  const executable = join(mkdtempSync(join(tmpdir(), 'fast-')), 'buadive.exe')
  writeFileSync(executable, '')
  process.env.LOCALAPPDATA ||= tmpdir()
  return { calls, fast: new FastDesktop({ executable, createTransport }) }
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
  const result = await fast.run('desktop_steps', { steps: [{ action: 'click', name: 'Send' }, { action: 'click', name: 'Close' }] })
  assert.equal(result.ok, false)
  assert.match(result.text, /FAILED: denied by user\nSteps after 1 were not run/)
  assert.deepEqual(calls.map(c => c.name), ['desktop_act', 'desktop_observe'])
  fast.stop()
})
test('unsafe or unclear steps are refused before anything runs', async () => {
  for (const step of [{ action: 'click', id: 'e5', name: 'OK' }, { action: 'click', x: 1, y: 2 }, { action: 'click' }, { action: 'read_file', path: 'x' }, { action: 'constructor' },
    { action: 'open_url', url: 'file:///c:/x' }, { action: 'open_app', app: 'Windows PowerShell' }, { action: 'open_app', app: 'notepad', args: 'x' }, { action: 'hotkey', keys: 'win+r' }, null])
    assert.throws(() => engineStep(step), Error, JSON.stringify(step))
  const { calls, fast } = engine()
  await assert.rejects(fast.run('desktop_steps', { steps: [{ action: 'click', name: 'OK' }, { action: 'hotkey', keys: 'Win+R' }] }), /Windows-key/)
  assert.equal(calls.length, 0)
})
test('Stop ends the remaining steps, and the engine reconnects for the next request', async () => {
  let desktop
  const { calls, fast } = engine(({ name }) => { if (name === 'desktop_act' && calls.length === 1) desktop.stop(); return { content: [{ type: 'text', text: 'ok' }] } })
  desktop = new WindowsTools('.', fast)
  await assert.rejects(desktop.execute('desktop_steps', { steps: [{ action: 'click', name: 'A' }, { action: 'click', name: 'B' }] }, 'a'))
  assert.equal(calls.length, 1)
  assert.equal((await desktop.execute('desktop_screen', {}, 'a')).success, true)
  desktop.stop()
})
test('without the engine installed, its tools are unavailable', async () => {
  const desktop = new WindowsTools('.', new FastDesktop({ executable: join(tmpdir(), 'missing', 'buadive.exe') }))
  await assert.rejects(desktop.execute('desktop_screen', {}, 'a'), /Unknown Windows tool/)
})
