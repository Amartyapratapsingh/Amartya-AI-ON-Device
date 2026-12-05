import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { Store } from '../src/store.mjs'
import { Assistant } from '../src/assistant.mjs'
import { periodKey } from '../src/journal.mjs'
import targets from '../src/voice-target.cjs'

test('daily chats survive restart and a saved video can be recalled in a new session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amartya-journal-'))
  const file = join(dir, 'saved video.mp4')
  writeFileSync(file, '')
  const client = new EventEmitter()
  client.selected = 'chatgpt'
  client.providerState = () => ({ selectedProvider: client.selected })
  let sequence = 0, input
  client.request = async (method, params) => {
    if (method === 'thread/start') return { thread: { id: 'test-' + ++sequence } }
    if (method === 'turn/start') { input = params.input[0].text; return { turn: { id: 'turn' } } }
    return {}
  }
  let result
  client.respond = (_, value) => { result = value }
  const fresh = () => {
    const assistant = new Assistant({ client, store: new Store(dir), desktop: { release() {} }, speech: { say() {} }, dataDir: dir })
    assistant.connected = true
    assistant.account = { type: 'chatgpt' }
    return assistant
  }
  let a = fresh()
  const dec31 = new Date(2025, 11, 31, 20).getTime(), jan1 = new Date(2026, 0, 1, 9).getTime()
  const thread = a.dailyThread(dec31)
  assert.equal(thread.id, a.dailyThread(dec31 + 7200000).id)
  await a.send({ threadId: thread.id, text: 'Download my video.' })
  thread.messages[0].at = dec31
  await a.serverRequest({ id: 1, method: 'item/tool/call', params: { threadId: thread.codexId, tool: 'record_artifact', arguments: { path: file + '.missing' } } })
  assert.equal(result.success, false)
  if (process.platform === 'win32') {
    await a.serverRequest({ id: 2, method: 'item/tool/call', params: { threadId: thread.codexId, tool: 'record_artifact', arguments: { path: file } } })
    assert.equal(result.success, true)
  }
  a.notification({ method: 'item/completed', params: { threadId: thread.codexId, item: { type: 'agentMessage', id: 'reply', text: 'Saved to ' + file } } })
  a.notification({ method: 'turn/completed', params: { threadId: thread.codexId, turn: { status: 'completed' } } })
  a = fresh()
  assert.equal(a.dailyThread(dec31).id, thread.id)
  const tomorrow = a.dailyThread(jan1)
  assert.notEqual(tomorrow.id, thread.id)
  await a.send({ threadId: tomorrow.id, text: 'Open the location of that video.' })
  assert.ok(input.includes(JSON.stringify(file).slice(1, -1)))
  const journal = a.journal('day', '2025-12-31')
  assert.equal(journal.tasks.length, 1)
  assert.equal(journal.counts.done, 1)
  assert.ok(journal.highlights[0].result.includes(file))
  a.store.archiveClosedPeriods(new Date(2026, 0, 6).getTime(), true)
  const archive = JSON.parse(readFileSync(a.store.summaryPath, 'utf8')).chatgpt
  for (const [period, key] of Object.entries({ day: '2025-12-31', week: '2025-12-29', month: '2025-12', year: '2025' }))
    assert.equal(archive[period][key].counts.done, 1)
  assert.equal(periodKey('2026-01-01', 'week'), '2025-12-29')
  client.selected = 'claude'
  assert.notEqual(a.dailyThread(dec31).id, thread.id)
  assert.equal(a.journal('year', '2025-12-31').tasks.length, 0)
})

test('here binds to the foreground before the panel, keeps a valid follow-up and drops stale windows', () => {
  const first = { hwnd: '31', pid: 45, title: 'Document', process: 'notepad' }
  const next = { hwnd: '32', pid: 65, title: 'Browser', process: 'chrome' }
  const panel = { hwnd: '33', pid: 1, foreground: true, process: 'Amartya AI' }
  assert.deepEqual(targets.captureTarget([{ ...first, foreground: true }], 1, null, false), first)
  assert.deepEqual(targets.captureTarget([first, panel], 1, first, true), first)
  assert.deepEqual(targets.captureTarget([first, { ...next, foreground: true }], 1, first, false), next)
  assert.equal(targets.captureTarget([panel], 1, first, true), null)
  assert.equal(targets.captureTarget([first], 1, first, false), null)
  assert.match(targets.describeTarget(first, [first]), /Document/)
  assert.match(targets.describeTarget(first, [{ ...first, pid: 90 }]), /could not be identified/)
  assert.equal(targets.referencesWindow('What is here?'), true)
  assert.equal(targets.referencesWindow('Where is the video?'), false)
})
