import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ProviderClient, resolveProvider } from '../src/providers.mjs'
import { ClaudeClient, subscriptionAccount, subscriptionEnvironment } from '../src/claude.mjs'
import { Assistant } from '../src/assistant.mjs'
import { Store } from '../src/store.mjs'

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
function router(gpt = true, claude = true) {
  return new ProviderClient({ chatgpt: new FakeClient('chatgpt', gpt), claude: new FakeClient('claude', claude) })
}
for (const [chatgpt, claude, selected, choiceRequired] of [
  [true, false, 'chatgpt', false], [false, true, 'claude', false], [true, true, null, true], [false, false, null, false],
]) test(`provider detection: ChatGPT=${chatgpt}, Claude=${claude}`, () => {
  assert.deepEqual(resolveProvider({ chatgpt: { available: chatgpt }, claude: { available: claude } }), { selected, choiceRequired })
})
test('both providers block inference until the user chooses; no login is started', async () => {
  const r = router(); await r.start()
  await assert.rejects(r.request('thread/start'), /Choose/)
  assert.ok(Object.values(r.clients).every(c => !c.calls.some(call => call.method === 'account/login/start')))
  r.select('claude'); assert.equal((await r.request('thread/start')).routedTo, 'claude')
  await r.detect(); assert.equal(r.selected, 'claude')
})
test('a provider detected later triggers a choice instead of keeping an automatic default', async () => {
  const r = router(true, false); await r.start(); assert.equal(r.selected, 'chatgpt')
  r.clients.claude.available = true; await r.detect()
  assert.equal(r.selected, null); assert.equal(r.choiceRequired, true)
})
test('detection failure in one provider does not disable the other', async () => {
  const r = router(); r.clients.claude.start = async () => { throw new Error('not installed') }
  await r.start(); assert.equal(r.selected, 'chatgpt'); assert.match(r.statuses.claude.detail, /not installed/)
})
test('detection waits for both providers, regardless of response order', async () => {
  const r = router(); let finish
  r.clients.claude.request = async () => new Promise(resolve => { finish = resolve })
  const pending = r.start(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(r.selected, null)
  finish({ account: { type: 'claude' } }); await pending; assert.equal(r.choiceRequired, true)
})
test('thread and approval routing remains attached to its original provider', async () => {
  const r = router(); await r.start(); r.select('chatgpt')
  assert.equal((await r.request('turn/interrupt', { threadId: 'claude:abc' })).routedTo, 'claude')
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
