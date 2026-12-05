// One harmless authenticated turn: no desktop tools, commands, browser, or file changes.
import { resolve, join } from 'node:path'
import { CodexClient } from '../src/codex.mjs'
import { ClaudeClient } from '../src/claude.mjs'
import { ProviderClient } from '../src/providers.mjs'
import { desktopTools, memoryTools, taskTools } from '../src/tools.mjs'
const client = new ProviderClient({ chatgpt: new CodexClient({ root: resolve('.'), dataDir: resolve('.local') }), claude: new ClaudeClient({ root: resolve('.') }) })
let completed, rejectCompleted, threadId, reply = ''
const done = new Promise((resolve, reject) => { completed = resolve; rejectCompleted = reject })
client.on('request', request => {
  if (request.method.includes('requestApproval')) client.respond(request.id, { decision: 'decline' })
  else client.send({ id: request.id, error: { code: -32601, message: 'No tool execution in smoke test.' } })
})
client.on('notification', ({ method, params }) => {
  if (params?.threadId !== threadId) return
  if (method === 'item/completed' && params.item?.type === 'agentMessage') reply = params.item.text
  if (method === 'turn/completed') params.turn.status === 'completed' ? completed() : rejectCompleted(new Error(params.turn.error?.message || params.turn.status))
})
const timeout = setTimeout(() => rejectCompleted(new Error('Smoke test turn timed out')), 90000)
try {
  await client.start()
  const auth = await client.request('account/read', { refreshToken: false })
  if (auth.account?.type !== 'chatgpt') throw new Error('Existing ChatGPT account not available')
  const models = (await client.request('model/list', { limit: 100 })).data || []
  const model = models.find(m => m.isDefault) || models[0]
  if (!model) throw new Error('No models returned for this account')
  const thread = await client.request('thread/start', { cwd: resolve('.local/workspace'), modelProvider: 'openai', model: model.model || model.id, dynamicTools: [...desktopTools, ...memoryTools, ...taskTools], ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never', developerInstructions: 'This is an integration smoke test. Do not call tools or inspect any files. Reply only: Connected.' })
  threadId = thread.thread.id
  await client.request('turn/start', { threadId, input: [{ type: 'text', text: 'Reply with Connected. Do not use any tools.' }] })
  await done
  console.log(JSON.stringify({ authenticated: 'chatgpt', model: model.model || model.id, completed: true, reply }))
} catch (e) { console.error(e.message); process.exitCode = 1 }
finally { clearTimeout(timeout); client.stop() }
