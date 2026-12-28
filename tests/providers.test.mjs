import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ProviderClient, resolveProvider } from '../src/providers.mjs'
import { ClaudeClient, subscriptionAccount, subscriptionEnvironment } from '../src/claude.mjs'
import { GeminiClient, antigravityAccount, antigravityEnvironment } from '../src/gemini.mjs'
import { Assistant } from '../src/assistant.mjs'
import { Store } from '../src/store.mjs'
import voicePrompts from '../src/voice-question.cjs'

class FakeClient extends EventEmitter {
  constructor(provider, available) { super(); Object.assign(this, { provider, available }); this.calls = []; this.replies = [] }
  async start() {}
  async request(method, params) {
    this.calls.push({ method, params })
    if (method === 'account/read') return { account: this.available ? { type: this.provider } : null }
    if (method === 'model/list') return { data: [] }
    return { routedTo: this.provider }
  }
  respond(id, result) { this.replies.push({ id, result }) }
  send(message) { this.replies.push(message) }
  stop() {}
}
function router(gpt = true, claude = true, gemini = true) {
  return new ProviderClient({ chatgpt: new FakeClient('chatgpt', gpt), claude: new FakeClient('claude', claude), gemini: new FakeClient('gemini', gemini) })
}
for (const [chatgpt, claude, gemini, selected] of [
  [true, true, true, 'chatgpt'], [true, false, true, 'chatgpt'], [false, true, true, 'claude'], [false, false, true, 'gemini'], [false, false, false, null],
]) test(`provider order: ChatGPT=${chatgpt}, Claude=${claude}, Gemini=${gemini}`, () => {
  assert.equal(resolveProvider({ gemini: { available: gemini }, claude: { available: claude }, chatgpt: { available: chatgpt } }), selected)
})
test('the first signed-in provider is used without asking; a manual switch lasts; no login is started', async () => {
  const r = router(); await r.start()
  assert.equal((await r.request('thread/start')).routedTo, 'chatgpt')
  assert.ok(Object.values(r.clients).every(c => !c.calls.some(call => call.method === 'account/login/start')))
  r.select('claude'); assert.equal((await r.request('thread/start')).routedTo, 'claude')
  await r.detect(); assert.equal(r.selected, 'claude')
})
test('checking accounts again follows the same order', async () => {
  const r = router(false, false); await r.start(); assert.equal(r.selected, 'gemini')
  r.clients.claude.available = true; await r.detect(); assert.equal(r.selected, 'claude')
  r.clients.claude.available = r.clients.gemini.available = false; await r.detect()
  assert.equal(r.selected, null); await assert.rejects(r.request('thread/start'), /No signed-in/)
})
test('detection failure in one provider does not disable the other', async () => {
  const r = router(); r.clients.claude.start = async () => { throw new Error('not installed') }
  await r.start(); assert.equal(r.selected, 'chatgpt'); assert.match(r.statuses.claude.detail, /not installed/)
})
test('detection waits for every provider, regardless of response order', async () => {
  const r = router(); let finish
  r.clients.claude.request = async () => new Promise(resolve => { finish = resolve })
  const pending = r.start(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(r.selected, null)
  finish({ account: { type: 'claude' } }); await pending; assert.equal(r.selected, 'chatgpt')
})
test('thread and approval routing remains attached to its original provider', async () => {
  const r = router(); await r.start(); r.select('chatgpt')
  assert.equal((await r.request('turn/interrupt', { threadId: 'claude:abc' })).routedTo, 'claude')
  assert.equal((await r.request('turn/interrupt', { threadId: 'gemini:abc' })).routedTo, 'gemini')
  assert.equal((await r.request('turn/interrupt', { threadId: 'abc' })).routedTo, 'chatgpt')
  const requests = []; r.on('request', m => requests.push(m))
  for (const c of Object.values(r.clients)) c.emit('request', { id: 1, method: 'permission', params: {} })
  assert.notEqual(requests[0].id, requests[1].id)
  r.respond(requests[1].id, { decision: 'decline' })
  assert.equal(r.clients.chatgpt.replies.length, 0)
  assert.deepEqual(r.clients.claude.replies[0], { id: 1, result: { decision: 'decline' } })
})
test('API keys and token overrides are not treated as subscription sign-ins', () => {
  assert.equal(subscriptionAccount({ loggedIn: true, authMethod: 'api_key' }), null)
  assert.equal(subscriptionAccount({ loggedIn: true, authMethod: 'oauth_token' }), null)
  assert.equal(subscriptionAccount({ loggedIn: false, authMethod: 'claude.ai' }), null)
  assert.equal(subscriptionAccount({ loggedIn: true, authMethod: 'claude.ai' }).type, 'claude')
  const env = subscriptionEnvironment({ PATH: 'test', ANTHROPIC_API_KEY: 'not-a-key', CLAUDE_CODE_OAUTH_TOKEN: 'not-a-token' })
  assert.deepEqual(env, { PATH: 'test' })
})
test('Claude streams replies and preserves the session across turns', async () => {
  const options = []
  const c = new ClaudeClient({ root: '.', executable: 'fake.exe', authProbe: async () => ({ loggedIn: true, authMethod: 'claude.ai' }), queryAgent: config => {
    options.push(config.options)
    const stream = (async function* () {
      yield { type: 'system', subtype: 'init' }
      yield { type: 'assistant', uuid: 'm', message: { content: [{ type: 'text', text: 'Done.' }] } }
      yield { type: 'result', subtype: 'success', result: 'Done.' }
    })(); stream.close = () => {}; return stream
  } })
  await c.start(); await c.request('account/read')
  const { thread } = await c.request('thread/start', { cwd: '.', developerInstructions: 'Test', dynamicTools: [] })
  const run = async () => {
    const done = new Promise(resolve => { const listener = event => { if (event.method === 'turn/completed') { c.off('notification', listener); resolve(event) } }; c.on('notification', listener) })
    await c.request('turn/start', { threadId: thread.id, input: [{ text: 'Hello' }] }); return done
  }
  assert.equal((await run()).params.turn.status, 'completed')
  assert.equal((await run()).params.turn.status, 'completed')
  assert.ok(options[0].sessionId); assert.equal(options[1].resume, options[0].sessionId)
})
test('Claude refuses inference when no subscription login is available', async () => {
  const c = new ClaudeClient({ root: '.', executable: 'fake.exe', authProbe: async () => ({ loggedIn: false, authMethod: 'none' }) })
  await c.start(); await c.request('account/read')
  await assert.rejects(c.request('turn/start', { threadId: 'claude:test' }), /No Claude subscription/)
})
test('switching is blocked during work; conversations cannot cross providers', async () => {
  const r = router(); await r.start(); r.select('chatgpt')
  const dataDir = mkdtempSync(join(tmpdir(), 'provider-test-'))
  const a = new Assistant({ client: r, store: new Store(dataDir), desktop: { stop() {} }, speech: { stop() {} }, dataDir })
  await a.connect(); const t = a.newThread(); t.status = 'running'
  await assert.rejects(a.selectProvider('claude'), /stop active work/)
  t.status = 'idle'; await a.selectProvider('claude')
  await assert.rejects(a.send({ threadId: t.id, text: 'Hello' }), /belongs to ChatGPT/)
})
test('Antigravity counts only as an existing Google sign-in, never an API key', () => {
  assert.deepEqual(antigravityAccount({ code: 0, output: 'Signed in as me@example.com (Google OAuth).' }), { type: 'gemini', email: 'me@example.com', planType: 'Antigravity' })
  assert.equal(antigravityAccount({ code: 1, output: 'Not signed in.' }), null)
  assert.equal(antigravityAccount({ code: 0, output: 'Signed in (Gemini API key).' }), null)
  assert.deepEqual(antigravityEnvironment({ PATH: 'test', GEMINI_API_KEY: 'not-a-key' }), { PATH: 'test' })
})
test('Gemini streams a reply, runs app tools without prompting, and asks before other actions', async () => {
  const sent = [], child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new PassThrough(), kill() {} })
  const reply = message => child.stdout.write(JSON.stringify(message) + '\n')
  let server
  createInterface({ input: child.stdin }).on('line', async line => {
    const m = JSON.parse(line); sent.push(m)
    if (m.method === 'initialize') reply({ id: m.id, result: {} })
    if (m.method === 'session/new') { server = m.params.mcpServers[0]; reply({ id: m.id, result: { sessionId: 's', models: { currentModelId: 'claude-x', availableModels: [{ modelId: 'claude-x' }, { modelId: 'gemini-x' }] } } }) }
    if (m.method === 'session/set_model') reply({ id: m.id, result: {} })
    if (m.method === 'session/prompt') {
      const ask = (id, name, rawInput) => reply({ id, method: 'session/request_permission', params: { sessionId: 's', toolCall: { name, title: name, rawInput }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } })
      ask('own', 'call_mcp_tool', { ServerName: 'amartya' }); ask('shell', 'run_command', { CommandLine: 'del x' }); ask('foreign', 'call_mcp_tool', { ServerName: 'other' })
      const post = authorization => fetch(server.url, { method: 'POST', headers: { authorization, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'look', arguments: { a: 1 } } }) })
      assert.equal((await post('Bearer wrong')).status, 401)
      const text = await (await post(server.headers[0].value)).text()
      reply({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text.includes('seen') ? 'Done.' : text } } } })
      reply({ id: m.id, result: { stopReason: 'end_turn' } })
    }
  })
  const c = new GeminiClient({ root: '.', executable: 'fake', cli: async () => ({ code: 0, output: 'Signed in as a@b.c (Google OAuth).' }), spawnAgent: () => child })
  const asked = []
  c.on('request', r => { asked.push(r); c.respond(r.id, r.method === 'item/tool/call' ? { success: true, contentItems: [{ type: 'inputText', text: 'seen' }] } : { decision: 'decline' }) })
  const events = [], done = new Promise(resolve => c.on('notification', e => { events.push(e); if (e.method === 'turn/completed') resolve(e) }))
  try {
    await c.start(); await c.request('account/read')
    const { thread } = await c.request('thread/start', { cwd: '.', dynamicTools: [{ name: 'look', description: '', inputSchema: { type: 'object' } }] })
    await c.request('turn/start', { threadId: thread.id, input: [{ text: 'Hi' }] })
    assert.equal((await done).params.turn.status, 'completed')
    assert.equal(thread.id, 'gemini:s')
    assert.equal(events.find(e => e.method === 'item/agentMessage/delta').params.delta, 'Done.')
    assert.equal(sent.find(m => m.method === 'session/set_model').params.modelId, 'gemini-x')
    assert.deepEqual(['own', 'shell', 'foreign'].map(id => sent.find(m => m.id === id).result.outcome.optionId), ['yes', 'no', 'no'])
    const grantable = text => !!voicePrompts.taskApprovalKey(asked.find(r => r.params.command?.includes(text)))
    assert.equal(grantable('del x'), true)
    assert.equal(grantable('other'), false, 'a foreign MCP call must still ask after Approve task')
    assert.deepEqual(asked.map(r => r.method).sort(), ['item/commandExecution/requestApproval', 'item/commandExecution/requestApproval', 'item/tool/call'])
  } finally { c.stop() }
})
